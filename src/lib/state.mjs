// Saved-state normalization — pure and unit-testable.
// Older saved states may hold the raw intake form (lots as a comma string,
// quantities as strings) or miss fields added later. Everything the UI or
// resolvers read goes through here so a legacy/partial state can never
// crash the panel: unknown shapes become safe defaults, never exceptions.
import { normalizeIntake, blastRadius, costExposure } from './engine.mjs';
import { normalizeTraceability, normalizeAndon } from './traceability.mjs';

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
    decisionMaker: str(d.decisionMaker) || str(d.approver),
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
    subtasks: arr(raw.subtasks).filter(isObj).map((t) => ({
      key: str(t.key), step: str(t.step), status: str(t.status, 'Created'),
      assignee: str(t.assignee), dueDate: str(t.dueDate), createdAt: str(t.createdAt),
    })).filter((t) => t.key),
    automationEvents: arr(raw.automationEvents).filter(isObj).map((e) => ({
      eventId: str(e.eventId), type: str(e.type), verdict: str(e.verdict),
      machineAction: str(e.machineAction), decidedAt: str(e.decidedAt),
      andonState: str(e.andonState), andonLabel: str(e.andonLabel),
      decisionRef: str(e.decisionRef), source: str(e.source),
      delivery: isObj(e.delivery) ? {
        mode: str(e.delivery.mode), status: str(e.delivery.status),
        label: str(e.delivery.label), issueProperty: str(e.delivery.issueProperty),
        note: str(e.delivery.note),
      } : { mode: '', status: '', label: '', issueProperty: '', note: '' },
      lots: strArr(e.lots), shipmentsAffected: strArr(e.shipmentsAffected),
      productionLine: str(e.productionLine), machineStation: str(e.machineStation),
      area: str(e.area), reportedBy: str(e.reportedBy), detectedAt: str(e.detectedAt),
      decisionMaker: str(e.decisionMaker), approver: str(e.approver),
      lotStatus: str(e.lotStatus), quarantineLocation: str(e.quarantineLocation),
      segregationTag: str(e.segregationTag), disposition: str(e.disposition),
    })),
    traceability: normalizeTraceability(raw.traceability),
    // Andon MUST survive normalization — dropping it here made the panel
    // show RUNNING for a signed HOLD severity-S decision (live-test bug).
    andon: normalizeAndon(raw.andon),
    syncLog: arr(raw.syncLog).filter(isObj).map((e) => ({
      type: str(e.type), decisionRef: str(e.decisionRef), source: str(e.source),
      actions: strArr(e.actions), syncedAt: str(e.syncedAt), note: str(e.note),
    })),
    decisionSync: isObj(raw.decisionSync) ? {
      decisionRef: str(raw.decisionSync.decisionRef),
      status: str(raw.decisionSync.status),
      syncedAt: str(raw.decisionSync.syncedAt),
      source: str(raw.decisionSync.source),
    } : null,
    sampleTraceability: raw.sampleTraceability === true,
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
