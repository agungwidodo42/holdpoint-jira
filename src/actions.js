// Rovo Agent + MCP actions. One implementation, two bonus surfaces:
// the same actions are referenced by rovo:agent and exposed via rovo:mcp.
import { assessRisk, blastRadius, costExposure, containmentChecklist } from './lib/engine.mjs';
import { getState, findRecurring, getDecisionIndex } from './lib/jira.js';
import { activeHolds } from './lib/automation.mjs';
import { normalizeSavedState } from './lib/state.mjs';
import { normalizeTraceability, traceabilitySummary, requiredAndonState, normalizeAndon, andonSummary, machineActionForAndon } from './lib/traceability.mjs';

// Forge caps action inputs at 10, so traceability arrives as one
// pipe-separated lineContext: line | machine/station | area | PIC | detectedAt.
export function expandLineContext(intake = {}) {
  if (!intake.lineContext) return intake;
  const [productionLine, machineStation, area, reportedBy, detectedAt] =
    String(intake.lineContext).split('|').map((part) => part.trim());
  return {
    ...intake,
    productionLine: intake.productionLine || productionLine || '',
    machineStation: intake.machineStation || machineStation || '',
    area: intake.area || area || '',
    reportedBy: intake.reportedBy || reportedBy || '',
    detectedAt: intake.detectedAt || detectedAt || '',
  };
}

export async function assessShipmentRisk(payload = {}) {
  const intake = expandLineContext(payload.intake || payload);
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
    traceability: {
      productionLine: assessment.intake.productionLine,
      machineStation: assessment.intake.machineStation,
      area: assessment.intake.area,
      reportedBy: assessment.intake.reportedBy,
      detectedAt: assessment.intake.detectedAt,
      ...normalizeTraceability(payload.traceability),
    },
    andon: {
      requiredState: requiredAndonState({ verdict: assessment.verdict, severity: assessment.intake.severity }),
      machineAction: machineActionForAndon(requiredAndonState({ verdict: assessment.verdict, severity: assessment.intake.severity })),
      note: 'STOP-CALL-WAIT: HOLD severity S raises STOP, A raises WAIT, other HOLD raises CALL. Physical trigger goes via andon label + Jira Automation webhook to MES/andon board.',
    },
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
    checklist: containmentChecklist(payload.verdict || assessment.verdict, intake, payload.traceability),
    traceability: normalizeTraceability(payload.traceability),
    note: 'Checklist includes physical segregation of suspect lots from OK parts and production PIC verification. A named human still decides and signs off.',
  };
}

export async function getDecisionHistory(payload = {}) {
  if (!payload.issueKey) return { error: 'issueKey is required' };
  const state = normalizeSavedState(await getState(payload.issueKey));
  if (!state) return { issueKey: payload.issueKey, found: false, decisions: [] };
  return {
    issueKey: payload.issueKey,
    found: true,
    currentVerdict: state.assessment?.verdict || null,
    score: state.assessment?.score ?? null,
    decisions: state.decisions || [],
    intake: state.intake,
    traceability: state.traceability,
    traceabilitySummary: traceabilitySummary(state.intake || {}, state.traceability),
    andon: normalizeAndon(state.andon),
    andonSummary: andonSummary(state.andon),
    subtasks: state.subtasks || [],
    automationEvents: state.automationEvents || [],
  };
}

export async function listActiveHolds(payload = {}) {
  const index = await getDecisionIndex();
  const result = activeHolds(index, {
    verdict: payload.verdict || 'HOLD',
    limit: payload.limit || 20,
  });
  return {
    ...result,
    note: result.count === 0
      ? 'No recorded decisions match yet. Decisions appear here after a named human signs off in the HoldPoint panel.'
      : 'Latest signed decision per issue, newest first. The HoldPoint panel audit log on each issue is the full record.',
  };
}
