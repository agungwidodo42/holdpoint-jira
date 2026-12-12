// Saved-state normalization — pure and unit-testable.
// Older saved states may hold the raw intake form (lots as a comma string,
// quantities as strings) or miss fields added later. Everything the UI or
// resolvers read goes through here so a legacy/partial state can never
// crash the panel: unknown shapes become safe defaults, never exceptions.
import { normalizeIntake, blastRadius, costExposure } from './engine.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v, fallback = '') => (v === null || v === undefined ? fallback : String(v));
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const strArr = (v) => arr(v).map((x) => str(x)).filter(Boolean);

function normalizeAssessment(raw) {
  if (!isObj(raw)) return null;
  const score = Math.min(100, Math.max(0, Math.round(num(raw.score))));
  return {
    score,
    verdict: str(raw.verdict) || (score >= 65 ? 'HOLD' : score >= 40 ? 'SORT & SHIP' : 'SHIP WITH ACTION'),
    factors: arr(raw.factors).filter(isObj).map((f) => ({
      factor: str(f.factor, 'Factor'),
      points: num(f.points),
      max: num(f.max),
      reason: str(f.reason),
    })),
    hardRules: strArr(raw.hardRules),
  };
}

function normalizeBlast(raw, intake) {
  if (!isObj(raw)) {
    return intake
      ? blastRadius(intake)
      : { lotsToQuarantine: [], shipmentsAffected: [], qtyAffected: 0, qtyShipped: 0, qtyToSort: 0, relatedIssueKeys: [] };
  }
  return {
    lotsToQuarantine: strArr(raw.lotsToQuarantine),
    shipmentsAffected: strArr(raw.shipmentsAffected),
    qtyAffected: Math.max(0, Math.round(num(raw.qtyAffected))),
    qtyShipped: Math.max(0, Math.round(num(raw.qtyShipped))),
    qtyToSort: Math.max(0, Math.round(num(raw.qtyToSort))),
    relatedIssueKeys: strArr(raw.relatedIssueKeys),
  };
}

function normalizeCost(raw, intake, assessment) {
  if (!isObj(raw)) {
    return intake && assessment
      ? costExposure(intake, assessment)
      : { currency: 'USD', sortingCost: 0, expectedEscapeCost: 0, totalExposure: 0, assumptions: [] };
  }
  return {
    currency: str(raw.currency, 'USD'),
    sortingCost: num(raw.sortingCost),
    expectedEscapeCost: num(raw.expectedEscapeCost),
    totalExposure: num(raw.totalExposure),
    assumptions: strArr(raw.assumptions),
  };
}

function normalizeRecurring(raw) {
  if (!isObj(raw)) return { issues: [], source: 'none' };
  return {
    issues: arr(raw.issues).filter(isObj).map((i) => ({
      key: str(i.key),
      summary: str(i.summary),
      created: str(i.created),
      status: str(i.status),
    })).filter((i) => i.key),
    source: str(raw.source, 'none'),
  };
}

function normalizeDecisions(raw) {
  return arr(raw).filter(isObj).map((d) => ({
    verdict: str(d.verdict),
    approver: str(d.approver),
    rationale: str(d.rationale),
    decidedAt: str(d.decidedAt),
    accountId: d.accountId ?? null,
    scoreAtDecision: num(d.scoreAtDecision),
    recommendedVerdict: str(d.recommendedVerdict),
  }));
}

/**
 * Normalize any saved HoldPoint state (current, legacy, partial, garbage).
 * Returns null only when there is no state object at all.
 */
export function normalizeSavedState(raw) {
  if (!isObj(raw)) return null;
  // normalizeIntake accepts lots as comma string OR array, qty as string OR
  // number — this is what repairs states saved from the raw intake form.
  const intake = isObj(raw.intake) ? normalizeIntake(raw.intake) : null;
  const assessment = normalizeAssessment(raw.assessment);
  return {
    intake,
    assessment,
    blast: normalizeBlast(raw.blast, intake),
    cost: normalizeCost(raw.cost, intake, assessment),
    recurring: normalizeRecurring(raw.recurring),
    decisions: normalizeDecisions(raw.decisions),
    updatedAt: str(raw.updatedAt),
    seed: raw.seed === true,
  };
}

/**
 * Seed idempotency plan: given the seed entries already recorded in KVS and
 * the seed definitions, which seeds still need creating? A second click
 * after a complete seed yields remaining=[] and alreadySeeded=true; a
 * partial seed (interrupted midway) resumes only the missing ones.
 */
export function seedPlan(existingEntries, seeds) {
  const existing = arr(existingEntries).filter((e) => isObj(e) && e.key && e.summary);
  const doneSummaries = new Set(existing.map((e) => e.summary));
  const remaining = arr(seeds).filter((s) => !doneSummaries.has(s.summary));
  return {
    existing,
    remaining,
    alreadySeeded: existing.length > 0 && remaining.length === 0,
  };
}
