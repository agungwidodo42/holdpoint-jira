// Rovo Agent + MCP actions. One implementation, two bonus surfaces:
// the same actions are referenced by rovo:agent and exposed via rovo:mcp.
import { assessRisk, blastRadius, costExposure, containmentChecklist } from './lib/engine.mjs';
import { getState, findRecurring } from './lib/jira.js';

export async function assessShipmentRisk(payload = {}) {
  const intake = payload.intake || payload;
  const recurring = await findRecurring({
    partNumber: intake.partNumber, defectType: intake.defectType, excludeKey: payload.issueKey,
  });
  const enriched = { ...intake, recurrenceCount90d: Math.max(intake.recurrenceCount90d || 0, recurring.issues.length) };
  const assessment = assessRisk(enriched);
  const blast = blastRadius(enriched, recurring.issues);
  const cost = costExposure(enriched, assessment);
  return {
    score: assessment.score,
    verdict: assessment.verdict,
    factors: assessment.factors,
    hardRules: assessment.hardRules,
    blastRadius: blast,
    costExposure: cost,
    recurrence: { count90d: recurring.issues.length, source: recurring.source, issues: recurring.issues },
  };
}

export async function findRecurringDefects(payload = {}) {
  const recurring = await findRecurring({
    partNumber: payload.partNumber, defectType: payload.defectType, excludeKey: payload.issueKey,
  });
  return {
    count90d: recurring.issues.length,
    source: recurring.source,
    issues: recurring.issues,
    note: recurring.source === 'seed-fallback'
      ? 'JQL returned no matches; showing HoldPoint seed incidents so the demo still works on a fresh site.'
      : undefined,
  };
}

export async function draftContainmentPlan(payload = {}) {
  const intake = payload.intake || payload;
  const assessment = assessRisk(intake);
  return {
    verdict: payload.verdict || assessment.verdict,
    score: assessment.score,
    checklist: containmentChecklist(payload.verdict || assessment.verdict, intake),
  };
}

export async function getDecisionHistory(payload = {}) {
  if (!payload.issueKey) return { error: 'issueKey is required' };
  const state = await getState(payload.issueKey);
  if (!state) return { issueKey: payload.issueKey, found: false, decisions: [] };
  return {
    issueKey: payload.issueKey,
    found: true,
    currentVerdict: state.assessment?.verdict || null,
    score: state.assessment?.score ?? null,
    decisions: state.decisions || [],
  };
}
