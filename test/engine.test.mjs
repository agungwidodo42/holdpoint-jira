import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  assessRisk, blastRadius, costExposure, containmentChecklist, evidencePack, SEED_INCIDENTS,
} from '../src/lib/engine.mjs';

test('severity S crack at final inspection forces HOLD', () => {
  const a = assessRisk(SEED_INCIDENTS[0].intake);
  assert.equal(a.verdict, 'HOLD');
  assert.ok(a.score >= 85);
  assert.ok(a.hardRules.length >= 1);
});

test('cosmetic in-process defect ships with action', () => {
  const a = assessRisk(SEED_INCIDENTS[2].intake);
  assert.equal(a.verdict, 'SHIP WITH ACTION');
  assert.ok(a.score < 40);
});

test('customer escape with shipped qty is HOLD', () => {
  const a = assessRisk(SEED_INCIDENTS[1].intake);
  assert.equal(a.verdict, 'HOLD');
});

test('score is transparent: factors sum to score (before hard rules)', () => {
  const a = assessRisk({
    defectType: 'porosity', severity: 'B', qtyAffected: 50, qtyShipped: 0,
    detectionPoint: 'in-process', recurrenceCount90d: 1,
  });
  assert.equal(a.factors.reduce((s, f) => s + f.points, 0), a.score);
});

test('blast radius merges lots and shipments from related issues', () => {
  const b = blastRadius(
    { lots: 'LS-1, LS-2', qtyAffected: 100, qtyShipped: 30, shipmentRef: 'SHP-1' },
    [{ key: 'QA-1', lots: ['LS-3'], shipmentRef: 'SHP-2' }],
  );
  assert.deepEqual(b.lotsToQuarantine.sort(), ['LS-1', 'LS-2', 'LS-3']);
  assert.equal(b.qtyToSort, 70);
});

test('cost exposure exposes assumptions', () => {
  const intake = SEED_INCIDENTS[3].intake;
  const c = costExposure(intake, assessRisk(intake));
  assert.ok(c.totalExposure > 0);
  assert.ok(c.assumptions.length >= 3);
});

test('evidence pack contains verdict, decision and checklist', () => {
  const intake = SEED_INCIDENTS[0].intake;
  const assessment = assessRisk(intake);
  const text = evidencePack({
    issueKey: 'QA-1', intake, assessment,
    blast: blastRadius(intake), cost: costExposure(intake, assessment),
    decision: { verdict: 'HOLD', approver: 'QA Supervisor', rationale: 'Safety crack', decidedAt: '2026-12-12T00:10:00Z' },
  });
  assert.match(text, /HOLD/);
  assert.match(text, /QA Supervisor/);
  assert.match(text, /STOP shipment/);
});

test('checklists differ by verdict', () => {
  assert.notDeepEqual(
    containmentChecklist('HOLD', {}),
    containmentChecklist('SHIP WITH ACTION', {}),
  );
});
