// HoldPoint operations + automation helpers — pure and unit-testable.
// Automation design (honest, no fake machine delivery): Forge apps may only
// call external URLs declared in the manifest egress permissions, and a
// customer MES endpoint differs per plant, so HoldPoint does NOT hardcode a
// webhook domain. Instead, on sign-off it (1) labels the issue
// holdpoint-hold / holdpoint-sort / holdpoint-ship, (2) writes the structured
// event below to the `holdpoint-automation` issue property, and (3) logs the
// event in app storage. A Jira Automation rule ("Issue updated / label added"
// -> "Send web request") then forwards the payload to the plant MES/PLC
// gateway webhook configured by the site admin. Until that rule exists the
// event is truthfully shown as queued/logged, never "sent to machine".

import { machineActionForAndon, andonLabel, normalizeAndon } from './traceability.mjs';
import { decisionRef } from './sync.mjs';

export const AUTOMATION_PROPERTY_KEY = 'holdpoint-automation';

export const VERDICT_LABELS = {
  HOLD: 'holdpoint-hold',
  'SORT & SHIP': 'holdpoint-sort',
  'SHIP WITH ACTION': 'holdpoint-ship',
};

const MACHINE_ACTIONS = {
  HOLD: 'STOP_SHIPMENT_AND_QUARANTINE_LOTS',
  'SORT & SHIP': 'ROUTE_LOTS_TO_100_PERCENT_SORTING',
  'SHIP WITH ACTION': 'RELEASE_WITH_MONITORING',
};

export function labelForVerdict(verdict) {
  return VERDICT_LABELS[verdict] || 'holdpoint-decision';
}

/** Structured event a Jira Automation rule forwards to the MES webhook. */
export function buildAutomationEvent({ issueKey, state, decision, now, type }) {
  const intake = state?.intake || {};
  const blast = state?.blast || {};
  const decidedAt = decision?.decidedAt || now || new Date().toISOString();
  const andon = normalizeAndon(state?.andon);
  return {
    eventId: `holdpoint-${issueKey || 'issue'}-${decidedAt}-${andon.state}`,
    type: type || 'holdpoint.decision.recorded',
    version: 1,
    issueKey: issueKey || null,
    verdict: decision?.verdict || state?.assessment?.verdict || null,
    // STOP-CALL-WAIT drives the physical line action when an andon state is
    // set; verdict action remains the fallback for legacy states.
    andonState: andon.state,
    andonLabel: andonLabel(andon.state),
    andonChangedBy: andon.changedBy,
    andonChangedAt: andon.changedAt,
    andonReason: andon.reason,
    machineAction: state?.andon ? machineActionForAndon(andon.state) : (MACHINE_ACTIONS[decision?.verdict] || 'REVIEW_DECISION'),
    partNumber: intake.partNumber || '',
    defectType: intake.defectType || '',
    severity: intake.severity || '',
    lots: blast.lotsToQuarantine?.length ? blast.lotsToQuarantine : (intake.lots || []),
    shipmentsAffected: blast.shipmentsAffected?.length
      ? blast.shipmentsAffected
      : (intake.shipmentRef ? [intake.shipmentRef] : []),
    qtyAffected: intake.qtyAffected ?? blast.qtyAffected ?? 0,
    qtyShipped: intake.qtyShipped ?? blast.qtyShipped ?? 0,
    qtyToSort: blast.qtyToSort ?? 0,
    escapeRiskScore: decision?.scoreAtDecision ?? state?.assessment?.score ?? null,
    // Traceability so production/MES know exactly which line, machine, and
    // segregated lot the trigger refers to — never a bare "stop" signal.
    productionLine: intake.productionLine || '',
    machineStation: intake.machineStation || '',
    area: intake.area || '',
    reportedBy: intake.reportedBy || '',
    detectedAt: intake.detectedAt || '',
    lotStatus: state?.traceability?.lotStatus || '',
    quarantineLocation: state?.traceability?.quarantineLocation || '',
    segregationTag: state?.traceability?.segregationTag || '',
    disposition: state?.traceability?.correctiveAction?.disposition || 'pending',
    decisionMaker: decision?.decisionMaker || decision?.approver || '',
    approver: decision?.approver || '',
    decisionRef: decision ? decisionRef(decision) : '',
    sampleTraceability: state?.traceability?.sampleData === true,
    decidedAt,
    delivery: {
      mode: 'jira-automation-webhook',
      status: 'queued',
      label: labelForVerdict(decision?.verdict),
      issueProperty: AUTOMATION_PROPERTY_KEY,
      note: 'Forward with a Jira Automation rule (andon-stop/andon-wait/andon-call label added -> Send web request) to your MES/andon-board gateway. HoldPoint does not claim direct machine control or delivery until that integration runs.',
    },
  };
}

const normStep = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Idempotent subtask plan: which checklist steps still need a subtask?
 * Existing subtasks are matched by their source step text, so repeat clicks
 * (or a resumed partial run) never create duplicates.
 */
export function subtaskPlan(checklist, existingSubtasks) {
  const existing = (Array.isArray(existingSubtasks) ? existingSubtasks : [])
    .filter((s) => s && s.key && s.step);
  const done = new Set(existing.map((s) => normStep(s.step)));
  const remaining = (Array.isArray(checklist) ? checklist : [])
    .filter((step) => step && !done.has(normStep(step)));
  return {
    existing,
    remaining,
    alreadyCreated: existing.length > 0 && remaining.length === 0,
  };
}

/** Due date (YYYY-MM-DD) for containment subtasks by verdict urgency. */
export function dueDateForVerdict(verdict, now = new Date()) {
  const days = verdict === 'HOLD' ? 1 : verdict === 'SORT & SHIP' ? 3 : 7;
  const d = new Date(now);
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

/** One index entry per issue: its latest recorded decision. */
export function decisionIndexEntry({ issueKey, state, decision }) {
  const intake = state?.intake || {};
  return {
    issueKey,
    verdict: decision.verdict,
    approver: decision.approver,
    rationale: decision.rationale,
    decidedAt: decision.decidedAt,
    score: decision.scoreAtDecision ?? state?.assessment?.score ?? null,
    partNumber: intake.partNumber || '',
    defectType: intake.defectType || '',
    severity: intake.severity || '',
    lots: state?.blast?.lotsToQuarantine?.length ? state.blast.lotsToQuarantine : (intake.lots || []),
    shipmentRef: intake.shipmentRef || '',
    customer: intake.customer || '',
    productionLine: intake.productionLine || '',
    machineStation: intake.machineStation || '',
    area: intake.area || '',
    reportedBy: intake.reportedBy || '',
    detectedAt: intake.detectedAt || '',
    decisionMaker: decision.decisionMaker || decision.approver,
    lotStatus: state?.traceability?.lotStatus || '',
    quarantineLocation: state?.traceability?.quarantineLocation || '',
    segregationTag: state?.traceability?.segregationTag || '',
    disposition: state?.traceability?.correctiveAction?.disposition || 'pending',
    correctiveActionPic: state?.traceability?.correctiveAction?.pic || '',
    correctiveActionDueDate: state?.traceability?.correctiveAction?.dueDate || '',
    andonState: normalizeAndon(state?.andon).state,
    andonChangedBy: normalizeAndon(state?.andon).changedBy,
    andonChangedAt: normalizeAndon(state?.andon).changedAt,
    andonReason: normalizeAndon(state?.andon).reason,
    sampleTraceability: state?.traceability?.sampleData === true,
  };
}

export function upsertDecisionIndex(index, entry) {
  const rest = (Array.isArray(index) ? index : [])
    .filter((e) => e && e.issueKey && e.issueKey !== entry.issueKey);
  return [entry, ...rest].slice(0, 200);
}

/**
 * Active holds across issues: latest decision per issue is HOLD (or the
 * requested verdict), newest first.
 */
export function activeHolds(index, { verdict = 'HOLD', limit = 20 } = {}) {
  const all = (Array.isArray(index) ? index : []).filter((e) => e && e.issueKey);
  const filtered = verdict === 'ALL' ? all : all.filter((e) => e.verdict === verdict);
  const sorted = [...filtered].sort((a, b) => String(b.decidedAt).localeCompare(String(a.decidedAt)));
  const capped = Math.min(50, Math.max(1, Math.round(Number(limit)) || 20));
  return {
    verdict,
    count: sorted.length,
    holds: sorted.slice(0, capped),
    countsByVerdict: {
      HOLD: all.filter((e) => e.verdict === 'HOLD').length,
      'SORT & SHIP': all.filter((e) => e.verdict === 'SORT & SHIP').length,
      'SHIP WITH ACTION': all.filter((e) => e.verdict === 'SHIP WITH ACTION').length,
    },
  };
}

/**
 * Extract issue types from the shapes Jira returns:
 * createmeta ({projects:[{issuetypes:[...]}]}), project ({issueTypes:[...]}),
 * or a bare array. Pure so discovery logic is unit-testable.
 */
export function extractIssueTypes(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.projects)) {
    return payload.projects.flatMap((pr) => pr?.issuetypes || pr?.issueTypes || []);
  }
  if (Array.isArray(payload?.issueTypes)) return payload.issueTypes;
  if (Array.isArray(payload?.issuetypes)) return payload.issuetypes;
  if (Array.isArray(payload?.values)) return payload.values;
  return [];
}

/**
 * Pick the project's subtask issue type dynamically. Team-managed and
 * localized projects name/id it differently, so never hardcode 'Subtask':
 * the API flags subtask types with subtask:true (hierarchyLevel -1 in
 * newer payloads). Returns null when the project allows no subtasks.
 */
export function pickSubtaskIssueType(issueTypes) {
  const types = (Array.isArray(issueTypes) ? issueTypes : [])
    .filter((t) => t && (t.id || t.name));
  const subtasks = types.filter((t) => t.subtask === true || t.hierarchyLevel === -1);
  if (!subtasks.length) return null;
  // Prefer an exact-ish subtask name when several subtask types exist.
  return subtasks.find((t) => /sub.?task/i.test(t.name || '')) || subtasks[0];
}

/** Fields for creating one containment subtask with a discovered type id. */
export function subtaskFields({ parentKey, projectKey, summary, descriptionText, issueType, assigneeAccountId, dueDate, minimal = false }) {
  const fields = {
    project: { key: projectKey },
    parent: { key: parentKey },
    summary,
    issuetype: issueType?.id ? { id: String(issueType.id) } : { name: issueType?.name },
    description: {
      type: 'doc', version: 1,
      content: [{ type: 'paragraph', content: [{ type: 'text', text: descriptionText }] }],
    },
  };
  if (!minimal) {
    fields.labels = ['holdpoint-containment'];
    if (assigneeAccountId) fields.assignee = { id: assigneeAccountId };
    if (dueDate) fields.duedate = dueDate;
  }
  return fields;
}
