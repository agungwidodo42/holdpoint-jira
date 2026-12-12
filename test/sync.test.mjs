import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planDecisionSync, applyDecisionSync, decisionRef } from '../src/lib/sync.mjs';
import {
  extractIssueTypes, pickSubtaskIssueType, subtaskFields,
  decisionIndexEntry, buildAutomationEvent,
} from '../src/lib/automation.mjs';
import { normalizeSavedState } from '../src/lib/state.mjs';
import { sampleTraceabilityFor, traceabilityLooksEmpty, canReturnToRunning } from '../src/lib/traceability.mjs';

// PLAT-33510-shaped legacy state: HOLD severity S signed before andon /
// automation / active-holds existed, traceability fields empty.
const legacyState = () => normalizeSavedState({
  intake: {
    defectType: 'crack', severity: 'S', partNumber: 'LS-48210',
    lots: ['LS-2601', 'LS-2602'], qtyAffected: 250, qtyShipped: 40,
    detectionPoint: 'final-inspection', shipmentRef: 'SHIP-2601',
  },
  assessment: { score: 85, verdict: 'HOLD', factors: [], hardRules: [] },
  decisions: [{
    verdict: 'HOLD', approver: 'Agung Widodo', decisionMaker: 'Agung Widodo',
    rationale: 'Hold pending sort', decidedAt: '2026-12-12T01:30:00.000Z',
    scoreAtDecision: 85, recommendedVerdict: 'HOLD',
  }],
});

test('legacy HOLD severity S: sync raises andon STOP, queues event, indexes', () => {
  const state = legacyState();
  assert.equal(state.andon.state, 'RUNNING');
  const plan = planDecisionSync(state, null);
  assert.equal(plan.needed, true);
  assert.equal(plan.requiredAndon, 'STOP');
  assert.equal(plan.andonNeeded, true);
  assert.equal(plan.eventNeeded, true);
  assert.equal(plan.indexNeeded, true);

  const { state: synced, actions } = applyDecisionSync(state, plan, { now: '2026-12-12T07:00:00.000Z' });
  assert.equal(synced.andon.state, 'STOP');
  assert.equal(synced.andon.history.at(-1).source, 'system-sync');
  assert.equal(synced.decisions.length, 1, 'sync must not create a new decision');
  assert.equal(synced.syncLog.length, 1);
  assert.equal(synced.syncLog[0].type, 'system-sync');
  assert.ok(actions.some((a) => a.includes('STOP')));

  // Simulate resolver completing event + index, then re-plan: no-op.
  const event = buildAutomationEvent({
    issueKey: 'PLAT-33510', state: synced, decision: synced.decisions[0],
    type: 'holdpoint.decision.synced',
  });
  assert.equal(event.decisionRef, decisionRef(synced.decisions[0]));
  assert.equal(event.andonState, 'STOP');
  assert.equal(event.machineAction, 'STOP_LINE_AND_QUARANTINE_LOTS');
  synced.automationEvents = [{ ...event, delivery: { ...event.delivery, status: 'queued-for-jira-automation' } }];
  synced.decisionSync = { decisionRef: plan.decisionRef, status: 'queued-for-jira-automation', syncedAt: '2026-12-12T07:00:00.000Z', source: 'panel-load' };
  const entry = decisionIndexEntry({ issueKey: 'PLAT-33510', state: synced, decision: synced.decisions[0] });
  assert.equal(entry.andonState, 'STOP');
  const replan = planDecisionSync(normalizeSavedState(synced), entry);
  assert.equal(replan.needed, false);
  assert.equal(replan.alreadySynced, true);
});

test('logged-only delivery: auto-sync does not spam, explicit force retries', () => {
  const state = legacyState();
  const plan = planDecisionSync(state, null);
  const { state: synced } = applyDecisionSync(state, plan, { now: '2026-12-12T07:00:00.000Z' });
  synced.automationEvents = [{
    type: 'holdpoint.decision.synced', verdict: 'HOLD',
    decidedAt: synced.decisions[0].decidedAt, decisionRef: plan.decisionRef,
    delivery: { status: 'logged-only' },
  }];
  synced.decisionSync = { decisionRef: plan.decisionRef, status: 'logged-only', syncedAt: '2026-12-12T07:00:00.000Z', source: 'panel-load' };
  const entry = decisionIndexEntry({ issueKey: 'PLAT-33510', state: synced, decision: synced.decisions[0] });
  const normalized = normalizeSavedState(synced);
  assert.equal(planDecisionSync(normalized, entry).needed, false);
  const forced = planDecisionSync(normalized, entry, { force: true });
  assert.equal(forced.needed, true);
  assert.equal(forced.eventNeeded, true);
});

test('no decision: nothing to sync', () => {
  const plan = planDecisionSync(normalizeSavedState({ assessment: { score: 85, verdict: 'HOLD' } }), null);
  assert.equal(plan.needed, false);
});

test('andon survives state normalization (RUNNING-while-HOLD regression)', () => {
  const s = normalizeSavedState({
    assessment: { score: 85, verdict: 'HOLD' },
    andon: {
      state: 'STOP', changedBy: 'HoldPoint system sync', changedAt: '2026-12-12T07:00:00.000Z',
      reason: 'sync', history: [{ state: 'STOP', changedBy: 'HoldPoint system sync', changedAt: '2026-12-12T07:00:00.000Z', reason: 'sync', source: 'system-sync' }],
    },
    automationEvents: [{ eventId: 'e1', type: 'holdpoint.decision.synced', verdict: 'HOLD', andonState: 'STOP', decisionRef: 'x|HOLD|y', delivery: { status: 'queued-for-jira-automation' } }],
  });
  assert.equal(s.andon.state, 'STOP');
  assert.equal(s.andon.history[0].source, 'system-sync');
  assert.equal(s.automationEvents[0].andonState, 'STOP');
  assert.equal(s.automationEvents[0].decisionRef, 'x|HOLD|y');
});

test('subtask issue type is discovered dynamically, never hardcoded', () => {
  // Team-managed / localized project: subtask type has a custom name + id.
  const createmeta = {
    projects: [{
      key: 'PLAT',
      issuetypes: [
        { id: '10001', name: 'Task', subtask: false },
        { id: '10002', name: 'Sub-tugas', subtask: true },
        { id: '10003', name: 'Bug', subtask: false },
      ],
    }],
  };
  const picked = pickSubtaskIssueType(extractIssueTypes(createmeta));
  assert.equal(picked.id, '10002');
  assert.equal(picked.name, 'Sub-tugas');

  // Project resource shape + hierarchyLevel flag.
  const project = { issueTypes: [{ id: '7', name: 'Child work', hierarchyLevel: -1 }] };
  assert.equal(pickSubtaskIssueType(extractIssueTypes(project)).id, '7');

  // No subtask type in project: null -> resolver shows a clear message.
  assert.equal(pickSubtaskIssueType([{ id: '1', name: 'Task', subtask: false }]), null);
  assert.equal(pickSubtaskIssueType([]), null);
  assert.deepEqual(extractIssueTypes(null), []);

  const fields = subtaskFields({
    parentKey: 'PLAT-33510', projectKey: 'PLAT', summary: 'Quarantine lots',
    descriptionText: 'desc', issueType: picked,
    assigneeAccountId: 'acc-1', dueDate: '2026-12-13',
  });
  assert.deepEqual(fields.issuetype, { id: '10002' });
  assert.deepEqual(fields.parent, { key: 'PLAT-33510' });
  assert.equal(fields.assignee.id, 'acc-1');
  const minimal = subtaskFields({
    parentKey: 'PLAT-33510', projectKey: 'PLAT', summary: 'x',
    descriptionText: 'd', issueType: picked, minimal: true,
  });
  assert.equal(minimal.assignee, undefined);
  assert.equal(minimal.duedate, undefined);
  assert.equal(minimal.labels, undefined);
});

test('sample traceability fills only empty fields and stays labelled', () => {
  const state = legacyState();
  assert.equal(traceabilityLooksEmpty(state), true);
  const sample = sampleTraceabilityFor(state, { now: '2026-12-12T07:00:00.000Z' });
  assert.match(sample.intakePatch.productionLine, /\(sample\)/);
  assert.match(sample.intakePatch.machineStation, /\(sample\)/);
  assert.match(sample.traceability.quarantineLocation, /\(sample\)/);
  assert.match(sample.traceability.segregationTag, /LS-2601/);
  assert.equal(sample.traceability.sampleData, true);
  // Never invents segregation verification: RUNNING gate stays closed.
  assert.equal(sample.traceability.segregationVerifiedBy, '');
  const merged = { ...state, intake: { ...state.intake, ...sample.intakePatch }, traceability: sample.traceability };
  assert.equal(canReturnToRunning(merged).allowed, false);
  assert.match(sample.traceability.lotStatusHistory.at(-1).note, /SAMPLE/);

  // Real values are never overwritten.
  const real = legacyState();
  real.intake.productionLine = 'Real Line 9';
  real.traceability = { ...real.traceability, quarantineLocation: 'Real Cage R-1' };
  const sample2 = sampleTraceabilityFor(real, { now: '2026-12-12T07:00:00.000Z' });
  assert.equal(sample2.intakePatch.productionLine, undefined);
  assert.equal(sample2.traceability.quarantineLocation, 'Real Cage R-1');

  // Second load is a no-op.
  const again = sampleTraceabilityFor(merged, { now: '2026-12-12T08:00:00.000Z' });
  assert.equal(again.alreadyLoaded, true);
  assert.equal(again.changedFields.length, 0);
});
