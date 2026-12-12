// Legacy-decision synchronization — pure and unit-testable.
// Decisions signed before the andon / automation / active-holds features
// existed have an audit-log entry but no andon escalation, no labels/event,
// and no cross-issue index entry. Sync repairs that WITHOUT creating a new
// decision: it indexes the existing decision, raises andon to the level the
// verdict+severity demand, and queues the automation event, recorded in
// syncLog as a system sync. Idempotent: a synced decision is a no-op.
import {
  normalizeAndon, requiredAndonState, escalateAndon, ANDON_STATES,
} from './traceability.mjs';

export function decisionRef(decision) {
  if (!decision) return '';
  return [decision.decidedAt || '', decision.verdict || '', decision.approver || ''].join('|');
}

function eventExistsFor(state, decision) {
  const ref = decisionRef(decision);
  return (state?.automationEvents || []).some((e) => e && (
    (e.decisionRef && e.decisionRef === ref)
    || ((e.type === 'holdpoint.decision.recorded' || e.type === 'holdpoint.decision.synced')
      && e.decidedAt === decision.decidedAt && e.verdict === decision.verdict)
  ));
}

/**
 * What does syncing this state need? `indexEntry` is the current
 * cross-issue index row for this issue (or null). `force` (explicit button)
 * retries label/event delivery even if a previous sync was logged-only.
 */
export function planDecisionSync(state, indexEntry, { force = false } = {}) {
  const decisions = state?.decisions || [];
  const latest = decisions[decisions.length - 1] || null;
  if (!latest) {
    return {
      needed: false, latest: null, reasons: [], requiredAndon: 'RUNNING',
      andonNeeded: false, eventNeeded: false, indexNeeded: false, alreadySynced: false,
    };
  }
  const requiredAndon = requiredAndonState({
    verdict: latest.verdict, severity: state.intake?.severity,
  });
  const andon = normalizeAndon(state.andon);
  const andonNeeded = ANDON_STATES[requiredAndon].rank > ANDON_STATES[andon.state].rank;
  const targetAndon = andonNeeded ? requiredAndon : andon.state;
  const marker = state.decisionSync;
  const markerMatches = marker?.decisionRef === decisionRef(latest);
  const eventNeeded = !eventExistsFor(state, latest)
    || (force && markerMatches && marker.status === 'logged-only');
  const indexNeeded = !indexEntry
    || indexEntry.decidedAt !== latest.decidedAt
    || indexEntry.verdict !== latest.verdict
    || indexEntry.andonState !== targetAndon
    || (indexEntry.productionLine || '') !== (state.intake?.productionLine || '')
    || (indexEntry.quarantineLocation || '') !== (state.traceability?.quarantineLocation || '');
  const reasons = [];
  if (andonNeeded) reasons.push(`andon ${andon.state} below required ${requiredAndon} for ${latest.verdict} severity ${state.intake?.severity || '-'}`);
  if (eventNeeded) reasons.push('no automation event/labels for existing decision');
  if (indexNeeded) reasons.push('decision missing or stale in active-holds index');
  // Auto-sync on panel load must not retry a failing label/property write
  // on every load (event-log spam); that retry is the explicit button.
  const autoNeeded = andonNeeded || indexNeeded
    || (eventNeeded && !markerMatches);
  return {
    needed: force ? reasons.length > 0 : autoNeeded,
    latest,
    decisionRef: decisionRef(latest),
    reasons,
    requiredAndon,
    targetAndon,
    andonNeeded,
    eventNeeded,
    indexNeeded,
    alreadySynced: reasons.length === 0,
  };
}

/**
 * Apply the state-side sync (andon escalation + syncLog audit entry).
 * Returns a new state object; decisions are never touched.
 */
export function applyDecisionSync(state, plan, { now, source = 'panel-load' } = {}) {
  const at = now || new Date().toISOString();
  const next = { ...state };
  const actions = [];
  if (plan.andonNeeded) {
    next.andon = escalateAndon(state.andon, plan.requiredAndon, {
      changedBy: 'HoldPoint system sync',
      reason: `Existing signed decision ${plan.latest.verdict} by ${plan.latest.approver} at ${plan.latest.decidedAt} predates andon sync; raising andon to ${plan.requiredAndon} (severity ${state.intake?.severity || '-'}). Not a new decision.`,
      source: 'system-sync',
      now: at,
    });
    actions.push(`andon raised to ${plan.requiredAndon}`);
  } else {
    next.andon = normalizeAndon(state.andon);
  }
  if (plan.eventNeeded) actions.push('automation labels + event queued for existing decision');
  if (plan.indexNeeded) actions.push('existing decision indexed for active holds');
  next.syncLog = [...(state.syncLog || []), {
    type: 'system-sync',
    decisionRef: plan.decisionRef,
    source,
    actions,
    syncedAt: at,
    note: 'Synchronized an existing signed decision; no new decision was created.',
  }];
  next.decisionSync = {
    decisionRef: plan.decisionRef, status: 'pending', syncedAt: at, source,
  };
  next.updatedAt = at;
  return { state: next, actions };
}
