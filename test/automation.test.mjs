import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAutomationEvent, labelForVerdict, subtaskPlan, dueDateForVerdict,
  decisionIndexEntry, upsertDecisionIndex, activeHolds,
} from '../src/lib/automation.mjs';
import { normalizeSavedState } from '../src/lib/state.mjs';

const state = {
  intake: { partNumber: 'LS-48210', defectType: 'crack', severity: 'S', lots: ['LS-2601', 'LS-2602'], qtyAffected: 250, qtyShipped: 40, shipmentRef: 'SHIP-2601', customer: 'OEM' },
  blast: { lotsToQuarantine: ['LS-2601', 'LS-2602'], shipmentsAffected: ['SHIP-2601'], qtyToSort: 210 },
  assessment: { score: 85, verdict: 'HOLD' },
};
const decision = { verdict: 'HOLD', approver: 'Agung Widodo', rationale: 'Hold pending sort.', decidedAt: '2026-12-12T01:30:28.822Z', scoreAtDecision: 85 };

test('automation event is structured and honest about delivery', () => {
  const e = buildAutomationEvent({ issueKey: 'PLAT-33510', state, decision });
  assert.equal(e.type, 'holdpoint.decision.recorded');
  assert.equal(e.machineAction, 'STOP_SHIPMENT_AND_QUARANTINE_LOTS');
  assert.deepEqual(e.lots, ['LS-2601', 'LS-2602']);
  assert.equal(e.delivery.mode, 'jira-automation-webhook');
  assert.equal(e.delivery.status, 'queued');
  assert.equal(e.delivery.label, 'holdpoint-hold');
  assert.match(e.delivery.note, /does not claim direct machine control/);
});

test('verdict labels', () => {
  assert.equal(labelForVerdict('HOLD'), 'holdpoint-hold');
  assert.equal(labelForVerdict('SORT & SHIP'), 'holdpoint-sort');
  assert.equal(labelForVerdict('SHIP WITH ACTION'), 'holdpoint-ship');
});

test('subtask plan is idempotent and resumable', () => {
  const checklist = ['STOP shipment', 'Quarantine lots', '100% sorting'];
  assert.equal(subtaskPlan(checklist, []).remaining.length, 3);
  const partial = subtaskPlan(checklist, [{ key: 'PLAT-1', step: 'STOP shipment' }]);
  assert.deepEqual(partial.remaining, ['Quarantine lots', '100% sorting']);
  const done = subtaskPlan(checklist, checklist.map((step, i) => ({ key: `PLAT-${i}`, step })));
  assert.equal(done.alreadyCreated, true);
  assert.equal(done.remaining.length, 0);
});

test('due dates by urgency', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  assert.equal(dueDateForVerdict('HOLD', now), '2026-12-13');
  assert.equal(dueDateForVerdict('SORT & SHIP', now), '2026-12-15');
  assert.equal(dueDateForVerdict('SHIP WITH ACTION', now), '2026-12-19');
});

test('decision index upsert keeps latest per issue; active holds filters', () => {
  let index = upsertDecisionIndex([], decisionIndexEntry({ issueKey: 'PLAT-33510', state, decision }));
  index = upsertDecisionIndex(index, decisionIndexEntry({
    issueKey: 'PLAT-33511', state,
    decision: { ...decision, verdict: 'SORT & SHIP', decidedAt: '2026-12-12T02:00:00Z' },
  }));
  index = upsertDecisionIndex(index, decisionIndexEntry({
    issueKey: 'PLAT-33510', state,
    decision: { ...decision, verdict: 'SHIP WITH ACTION', decidedAt: '2026-12-13T02:00:00Z' },
  }));
  assert.equal(index.length, 2);
  const holds = activeHolds(index, {});
  assert.equal(holds.count, 0);
  assert.equal(holds.countsByVerdict['SORT & SHIP'], 1);
  assert.equal(activeHolds(index, { verdict: 'ALL' }).count, 2);
});

test('normalizeSavedState carries subtasks and automation events safely', () => {
  const s = normalizeSavedState({
    intake: state.intake, assessment: state.assessment, decisions: [decision],
    subtasks: [{ key: 'PLAT-9', step: 'STOP shipment', dueDate: '2026-12-13' }, { bad: true }],
    automationEvents: [buildAutomationEvent({ issueKey: 'PLAT-33510', state, decision })],
  });
  assert.equal(s.subtasks.length, 1);
  assert.equal(s.automationEvents[0].machineAction, 'STOP_SHIPMENT_AND_QUARANTINE_LOTS');
  assert.deepEqual(normalizeSavedState({}).subtasks, []);
  assert.deepEqual(normalizeSavedState({}).automationEvents, []);
});
