import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTraceability, applyTraceabilityUpdate, segregationChecklist,
  traceabilitySummary,
} from '../src/lib/traceability.mjs';
import { normalizeIntake, containmentChecklist, evidencePack, assessRisk, blastRadius, costExposure, SEED_INCIDENTS } from '../src/lib/engine.mjs';
import { normalizeSavedState } from '../src/lib/state.mjs';
import { buildAutomationEvent, decisionIndexEntry } from '../src/lib/automation.mjs';

test('intake carries line, machine, area, PIC, and detected-at', () => {
  const i = normalizeIntake(SEED_INCIDENTS[0].intake);
  assert.equal(i.productionLine, 'Leaf Spring Line 2');
  assert.equal(i.machineStation, 'Eye forming press EF-03');
  assert.equal(i.area, 'final');
  assert.match(i.reportedBy, /Rina/);
  assert.equal(i.detectedAt, '2026-12-12T00:10:00.000Z');
  // Legacy intake without traceability fields derives area, never throws.
  const legacy = normalizeIntake({ detectionPoint: 'in-process', detectedAt: 'junk' });
  assert.equal(legacy.area, 'in-process');
  assert.equal(legacy.detectedAt, '');
  assert.equal(legacy.productionLine, '');
});

test('seed incidents carry realistic traceability', () => {
  for (const seed of SEED_INCIDENTS) {
    const t = normalizeTraceability(seed.traceability);
    assert.ok(t.quarantineLocation, seed.summary);
    assert.ok(t.segregationTag, seed.summary);
    assert.ok(t.lotStatusHistory.length >= 1, seed.summary);
    assert.ok(t.correctiveAction.action, seed.summary);
    assert.ok(t.correctiveAction.pic, seed.summary);
    assert.match(t.correctiveAction.dueDate, /^\d{4}-\d{2}-\d{2}$/);
  }
});

test('lot status history is append-only across updates', () => {
  let t = applyTraceabilityUpdate(null, {
    lotStatus: 'quarantined', quarantineLocation: 'Q-2 Rack A', segregationTag: 'HP-1',
  }, { changedBy: 'Rina (QC)', now: '2026-12-12T07:15:00+07:00', note: 'Stopped before loading' });
  assert.equal(t.lotStatusHistory.length, 1);
  t = applyTraceabilityUpdate(t, {
    lotStatus: 'segregated', segregationVerifiedBy: 'Production PIC — Dedi',
  }, { changedBy: 'Production PIC — Dedi', now: '2026-12-12T07:35:00+07:00', note: 'Count verified' });
  assert.equal(t.lotStatusHistory.length, 2);
  assert.equal(t.lotStatusHistory[0].status, 'quarantined');
  assert.equal(t.segregationVerifiedAt, '2026-12-12T00:35:00.000Z');
  // No-change save without a note appends nothing.
  const again = applyTraceabilityUpdate(t, { lotStatus: 'segregated' }, { changedBy: 'Dedi' });
  assert.equal(again.lotStatusHistory.length, 2);
  // Corrective action + disposition + effectiveness verification.
  const done = applyTraceabilityUpdate(t, {
    lotStatus: 'released',
    correctiveAction: {
      action: '100% sort complete', pic: 'QA Supervisor', dueDate: '2026-12-13',
      effectiveness: 'effective', verifiedBy: 'QA Manager', disposition: 'release',
    },
  }, { changedBy: 'QA Supervisor', now: '2026-12-13T09:00:00+07:00' });
  assert.equal(done.lotStatusHistory.length, 3);
  assert.equal(done.correctiveAction.disposition, 'release');
  assert.equal(done.correctiveAction.verifiedAt, '2026-12-13T02:00:00.000Z');
});

test('segregation checklist keeps suspect lots apart from OK parts', () => {
  const steps = segregationChecklist(SEED_INCIDENTS[0].intake, SEED_INCIDENTS[0].traceability);
  assert.ok(steps.some((s) => /separate from OK parts/.test(s)));
  assert.ok(steps.some((s) => /Quarantine Cage Q-2/.test(s)));
  assert.ok(steps.some((s) => /Production PIC verifies/.test(s)));
  const checklist = containmentChecklist('HOLD', SEED_INCIDENTS[0].intake, SEED_INCIDENTS[0].traceability);
  assert.match(checklist[0], /STOP shipment/);
  assert.ok(checklist.some((s) => /separate from OK parts/.test(s)));
});

test('legacy PLAT-33510-shaped state gains traceability defaults', () => {
  const s = normalizeSavedState({
    intake: {
      defectType: 'crack', severity: 'S', partNumber: 'LS-48210', lots: 'LS-2601, LS-2602',
      qtyAffected: '250', qtyShipped: '40', detectionPoint: 'final-inspection',
    },
    assessment: { score: 85, verdict: 'HOLD', factors: [], hardRules: [] },
    decisions: [{ verdict: 'HOLD', approver: 'Agung Widodo', rationale: 'Hold pending sort.', decidedAt: '2026-12-12T01:30:28.822Z' }],
  });
  assert.equal(s.intake.area, 'final');
  assert.equal(s.traceability.lotStatus, 'quarantined');
  assert.deepEqual(s.traceability.lotStatusHistory, []);
  assert.equal(s.traceability.correctiveAction.disposition, 'pending');
  assert.equal(s.decisions[0].decisionMaker, 'Agung Widodo');
});

test('evidence pack and automation event carry traceability', () => {
  const seed = SEED_INCIDENTS[0];
  const assessment = assessRisk(seed.intake);
  const decision = {
    verdict: 'HOLD', decisionMaker: 'QA Supervisor', approver: 'Agung Widodo',
    rationale: 'Safety crack', decidedAt: '2026-12-12T01:30:28.822Z', scoreAtDecision: 85,
  };
  const text = evidencePack({
    issueKey: 'PLAT-33510', intake: seed.intake, assessment,
    blast: blastRadius(seed.intake), cost: costExposure(seed.intake, assessment),
    decision, decisions: [decision], traceability: seed.traceability,
  });
  assert.match(text, /Leaf Spring Line 2/);
  assert.match(text, /Eye forming press EF-03/);
  assert.match(text, /decided by QA Supervisor, approved\/signed off by Agung Widodo/);
  assert.match(text, /Quarantine Cage Q-2/);
  assert.match(text, /Lot status segregated/);
  assert.match(text, /separate from OK parts/);

  const state = {
    intake: normalizeIntake(seed.intake),
    blast: blastRadius(seed.intake),
    assessment,
    traceability: normalizeTraceability(seed.traceability),
  };
  const event = buildAutomationEvent({ issueKey: 'PLAT-33510', state, decision });
  assert.equal(event.productionLine, 'Leaf Spring Line 2');
  assert.equal(event.machineStation, 'Eye forming press EF-03');
  assert.equal(event.lotStatus, 'segregated');
  assert.equal(event.quarantineLocation, 'Quarantine Cage Q-2, Rack A');
  assert.equal(event.decisionMaker, 'QA Supervisor');
  const entry = decisionIndexEntry({ issueKey: 'PLAT-33510', state, decision });
  assert.equal(entry.lotStatus, 'segregated');
  assert.equal(entry.correctiveActionPic, 'QA Supervisor');
  assert.match(traceabilitySummary(state.intake, state.traceability), /Segregation verified by Production PIC/);
});

import {
  requiredAndonState, escalateAndon, applyAndonTransition, canReturnToRunning,
  machineActionForAndon, andonLabel, normalizeAndon,
} from '../src/lib/traceability.mjs';

test('andon escalation by verdict and severity: S=STOP, A=WAIT, other HOLD=CALL', () => {
  assert.equal(requiredAndonState({ verdict: 'HOLD', severity: 'S' }), 'STOP');
  assert.equal(requiredAndonState({ verdict: 'HOLD', severity: 'A' }), 'WAIT');
  assert.equal(requiredAndonState({ verdict: 'HOLD', severity: 'B' }), 'CALL');
  assert.equal(requiredAndonState({ verdict: 'HOLD', severity: 'C' }), 'CALL');
  assert.equal(requiredAndonState({ verdict: 'SORT & SHIP', severity: 'B' }), 'CALL');
  assert.equal(requiredAndonState({ verdict: 'SHIP WITH ACTION', severity: 'C' }), 'RUNNING');
  assert.equal(machineActionForAndon('STOP'), 'STOP_LINE_AND_QUARANTINE_LOTS');
  assert.equal(machineActionForAndon('WAIT'), 'WAIT_FOR_QA_DECISION');
  assert.equal(machineActionForAndon('CALL'), 'CALL_QA_SUPERVISOR');
  assert.equal(andonLabel('STOP'), 'andon-stop');
  assert.equal(andonLabel('WAIT'), 'andon-wait');
  assert.equal(andonLabel('CALL'), 'andon-call');
});

test('andon transitions are append-only and escalation never lowers state', () => {
  let a = escalateAndon(null, 'WAIT', { changedBy: 'Joko (QC)', reason: 'Torque failure', source: 'assessment', now: '2026-12-12T05:55:00+07:00' });
  assert.equal(a.state, 'WAIT');
  assert.equal(a.history.length, 1);
  // Lower required state does not lower a raised andon.
  a = escalateAndon(a, 'CALL', { changedBy: 'system', reason: 'reassess' });
  assert.equal(a.state, 'WAIT');
  assert.equal(a.history.length, 1);
  a = escalateAndon(a, 'STOP', { changedBy: 'QA Supervisor', reason: 'Severity upgraded to S', source: 'decision' });
  assert.equal(a.state, 'STOP');
  assert.equal(a.history.length, 2);
  // Manual same-state save appends nothing.
  a = applyAndonTransition(a, 'STOP', { changedBy: 'Dedi', reason: 'still stopped' });
  assert.equal(a.history.length, 2);
  a = applyAndonTransition(a, 'RUNNING', { changedBy: 'Production PIC — Dedi', reason: 'Segregation verified, decision signed', source: 'manual' });
  assert.equal(a.state, 'RUNNING');
  assert.equal(a.history.length, 3);
  assert.equal(normalizeAndon({ state: 'junk' }).state, 'RUNNING');
});

test('return to RUNNING requires signed decision and verified segregation', () => {
  assert.equal(canReturnToRunning({ decisions: [], traceability: {} }).allowed, false);
  assert.equal(canReturnToRunning({
    decisions: [{ verdict: 'HOLD', approver: 'Agung' }], traceability: {},
  }).allowed, false);
  const ok = canReturnToRunning({
    decisions: [{ verdict: 'HOLD', approver: 'Agung' }],
    traceability: { segregationVerifiedBy: 'Production PIC — Dedi' },
  });
  assert.equal(ok.allowed, true);
  assert.deepEqual(ok.reasons, []);
});

test('automation event and evidence pack carry andon state', () => {
  const seed = SEED_INCIDENTS[0];
  const state = {
    intake: normalizeIntake(seed.intake), blast: blastRadius(seed.intake),
    assessment: assessRisk(seed.intake), traceability: normalizeTraceability(seed.traceability),
    andon: normalizeAndon(seed.andon),
  };
  const decision = { verdict: 'HOLD', decisionMaker: 'QA Supervisor', approver: 'Agung Widodo', rationale: 'Safety', decidedAt: '2026-12-12T01:30:00Z', scoreAtDecision: 85 };
  const event = buildAutomationEvent({ issueKey: 'PLAT-33510', state, decision });
  assert.equal(event.andonState, 'STOP');
  assert.equal(event.andonLabel, 'andon-stop');
  assert.equal(event.machineAction, 'STOP_LINE_AND_QUARANTINE_LOTS');
  const text = evidencePack({
    issueKey: 'PLAT-33510', intake: seed.intake, assessment: state.assessment,
    blast: state.blast, cost: costExposure(seed.intake, state.assessment),
    decision, decisions: [decision], traceability: seed.traceability, andon: seed.andon,
  });
  assert.match(text, /STOP-CALL-WAIT \(andon\)/);
  assert.match(text, /Andon STOP/);
  assert.match(text, /does not directly control the machine/);
  const entry = decisionIndexEntry({ issueKey: 'PLAT-33510', state, decision });
  assert.equal(entry.andonState, 'STOP');
});
