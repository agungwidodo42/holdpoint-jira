import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSavedState, seedPlan } from '../src/lib/state.mjs';
import { SEED_INCIDENTS } from '../src/lib/engine.mjs';

test('legacy state from raw intake form is repaired (lots string, qty strings)', () => {
  // Shape saved by v2.1.0 for a manually assessed issue: intake is the raw
  // form, so lots is a comma string — the panel crashed on reload calling
  // .join() on it.
  const legacy = {
    intake: {
      defectType: 'crack', severity: 'S', partNumber: 'LS-48210', process: 'Eye forming',
      lots: 'LS-2601, LS-2602', qtyAffected: '420', qtyShipped: '0',
      detectionPoint: 'final-inspection', supplier: 'Internal',
      shipmentRef: 'SHP-8841', customer: 'OEM Truck Plant', recurrenceCount90d: 2,
    },
    assessment: {
      score: 85, verdict: 'HOLD',
      factors: [{ factor: 'Severity', points: 34, max: 34, reason: 'S' }],
      hardRules: ['Severity S forces HOLD.'],
    },
    blast: { lotsToQuarantine: ['LS-2601'], shipmentsAffected: ['SHP-8841'], qtyToSort: 420 },
    cost: { totalExposure: 9000, sortingCost: 357, expectedEscapeCost: 8643, assumptions: ['x'] },
    recurring: { issues: [{ key: 'PLAT-1' }], source: 'jql' },
    decisions: [{ verdict: 'HOLD', approver: 'QA Supervisor', rationale: 'Safety', decidedAt: '2026-12-12T01:00:00Z' }],
  };
  const s = normalizeSavedState(legacy);
  assert.deepEqual(s.intake.lots, ['LS-2601', 'LS-2602']);
  assert.equal(s.intake.qtyAffected, 420);
  assert.equal(s.intake.qtyShipped, 0);
  assert.equal(s.assessment.score, 85);
  assert.equal(s.decisions.length, 1);
  assert.equal(s.recurring.issues[0].key, 'PLAT-1');
});

test('partial state gets safe defaults instead of crashing', () => {
  const s = normalizeSavedState({ assessment: { score: 85 } });
  assert.equal(s.assessment.verdict, 'HOLD');
  assert.deepEqual(s.assessment.factors, []);
  assert.deepEqual(s.assessment.hardRules, []);
  assert.deepEqual(s.blast.lotsToQuarantine, []);
  assert.equal(s.cost.totalExposure, 0);
  assert.deepEqual(s.recurring, { issues: [], source: 'none' });
  assert.deepEqual(s.decisions, []);
  assert.equal(s.intake, null);
});

test('garbage state normalizes to null or defaults, never throws', () => {
  assert.equal(normalizeSavedState(null), null);
  assert.equal(normalizeSavedState(undefined), null);
  assert.equal(normalizeSavedState('nope'), null);
  assert.equal(normalizeSavedState([1, 2]), null);
  const s = normalizeSavedState({
    intake: 'junk', assessment: 42, blast: [], cost: 'x',
    recurring: { issues: 'x' }, decisions: [null, 'x', { verdict: 'HOLD' }],
  });
  assert.equal(s.intake, null);
  assert.equal(s.assessment, null);
  assert.deepEqual(s.recurring.issues, []);
  assert.equal(s.decisions.length, 1);
  assert.equal(s.decisions[0].approver, '');
});

test('missing blast/cost are derived from intake + assessment', () => {
  const s = normalizeSavedState({
    intake: SEED_INCIDENTS[0].intake,
    assessment: { score: 85, verdict: 'HOLD', factors: [], hardRules: [] },
  });
  assert.deepEqual(s.blast.lotsToQuarantine.sort(), ['LS-2601', 'LS-2602']);
  assert.ok(s.cost.totalExposure > 0);
  assert.ok(s.cost.assumptions.length >= 3);
});

test('seedPlan: first click creates all, second click creates none', () => {
  const first = seedPlan([], SEED_INCIDENTS);
  assert.equal(first.remaining.length, SEED_INCIDENTS.length);
  assert.equal(first.alreadySeeded, false);

  const existing = SEED_INCIDENTS.map((seed, n) => ({ key: `PLAT-${n + 1}`, summary: seed.summary }));
  const second = seedPlan(existing, SEED_INCIDENTS);
  assert.equal(second.remaining.length, 0);
  assert.equal(second.alreadySeeded, true);
});

test('seedPlan: interrupted seed resumes only the missing incidents', () => {
  const existing = [{ key: 'PLAT-1', summary: SEED_INCIDENTS[0].summary }, null, { junk: true }];
  const plan = seedPlan(existing, SEED_INCIDENTS);
  assert.equal(plan.existing.length, 1);
  assert.equal(plan.remaining.length, SEED_INCIDENTS.length - 1);
  assert.equal(plan.alreadySeeded, false);
});
