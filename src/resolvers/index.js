import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import {
  assessRisk, blastRadius, costExposure, evidencePack, containmentChecklist, SEED_INCIDENTS,
} from '../lib/engine.mjs';
import {
  getState, saveState, findRecurring, addComment, createIssue, createSubtask,
  findSubtaskIssueType,
  addIssueLabels, setIssueProperty, getDecisionIndex, saveDecisionIndex,
} from '../lib/jira.js';
import {
  buildAutomationEvent, labelForVerdict, subtaskPlan, dueDateForVerdict,
  decisionIndexEntry, upsertDecisionIndex, activeHolds, AUTOMATION_PROPERTY_KEY,
} from '../lib/automation.mjs';
import { normalizeSavedState, seedPlan } from '../lib/state.mjs';
import {
  applyTraceabilityUpdate, normalizeTraceability, traceabilitySummary,
  normalizeAndon, requiredAndonState, escalateAndon, applyAndonTransition,
  canReturnToRunning, andonLabel, andonSummary, sampleTraceabilityFor,
} from '../lib/traceability.mjs';
import { planDecisionSync, applyDecisionSync } from '../lib/sync.mjs';

const resolver = new Resolver();

function issueKeyOf(context) {
  return context?.extension?.issue?.key || null;
}

async function fullAssessment(issueKey, intake) {
  const recurring = await findRecurring({
    partNumber: intake.partNumber, defectType: intake.defectType, excludeKey: issueKey,
  });
  const enriched = { ...intake, recurrenceCount90d: Math.max(Number(intake.recurrenceCount90d) || 0, recurring.issues.length) };
  const assessment = assessRisk(enriched);
  // Store the NORMALIZED intake (lots array, numeric quantities), never the
  // raw form values — raw lots is a comma string and crashed the panel on
  // reload when the UI expected an array.
  const normalizedIntake = assessment.intake;
  const blast = blastRadius(normalizedIntake, recurring.issues);
  const cost = costExposure(normalizedIntake, assessment);
  return { intake: normalizedIntake, assessment, blast, cost, recurring };
}

/**
 * Emit the automation/andon event: verdict + andon labels, structured issue
 * property, and panel log. A Jira Automation webhook forwards it to the
 * MES/andon-board gateway. Best-effort — failure never loses the decision,
 * and delivery status says exactly what happened (never fake machine control).
 */
async function emitAutomationEvent(issueKey, state, decision, type) {
  const event = buildAutomationEvent({ issueKey, state, decision, type });
  try {
    const labels = [andonLabel(state.andon?.state)];
    if (decision?.verdict || state.assessment?.verdict) {
      labels.push(labelForVerdict(decision?.verdict || state.assessment.verdict));
    }
    await addIssueLabels(issueKey, labels);
    await setIssueProperty(issueKey, AUTOMATION_PROPERTY_KEY, event);
    event.delivery.status = 'queued-for-jira-automation';
    event.delivery.label = labels.join(', ');
  } catch (e) {
    event.delivery.status = 'logged-only';
    event.delivery.note = `Label/property update failed (${e?.message || e}); event kept in HoldPoint log only.`;
  }
  state.automationEvents = [...(state.automationEvents || []), event];
  return event;
}

async function refreshDecisionIndex(issueKey, state) {
  const latest = state.decisions?.[state.decisions.length - 1];
  if (!latest) return;
  try {
    const index = await getDecisionIndex();
    await saveDecisionIndex(upsertDecisionIndex(index, decisionIndexEntry({ issueKey, state, decision: latest })));
  } catch (e) { /* index is a convenience; issue state is the record */ }
}

/**
 * Synchronize a decision signed before andon/automation/active-holds
 * existed: raise andon, label + queue event, index for active holds.
 * Recorded as system sync in syncLog/andon history — never a new decision.
 * Idempotent; safe to run on every panel load.
 */
async function syncExistingDecision(issueKey, state, { force = false, source = 'panel-load' } = {}) {
  if (!issueKey || !state?.decisions?.length) return { state, sync: null };
  const index = await getDecisionIndex();
  const entry = index.find((e) => e.issueKey === issueKey) || null;
  const plan = planDecisionSync(state, entry, { force });
  if (!plan.needed) return { state, sync: { performed: false, alreadySynced: plan.alreadySynced } };
  const applied = applyDecisionSync(state, plan, { source });
  let next = applied.state;
  let event = null;
  if (plan.eventNeeded) {
    event = await emitAutomationEvent(issueKey, next, plan.latest, 'holdpoint.decision.synced');
  }
  next.decisionSync = {
    ...next.decisionSync,
    status: event ? event.delivery.status : 'synced',
  };
  await saveState(issueKey, next);
  await refreshDecisionIndex(issueKey, next);
  try {
    await addComment(issueKey,
      `HoldPoint system sync (${source}): existing signed decision ${plan.latest.verdict} by ${plan.latest.approver} at ${plan.latest.decidedAt} synchronized — ${applied.actions.join('; ')}. No new decision was created.\n`
      + `${andonSummary(next.andon)}\n`
      + traceabilitySummary(next.intake || {}, next.traceability));
  } catch (e) { /* sync state is saved; comment is best-effort evidence */ }
  return {
    state: next,
    sync: {
      performed: true, actions: applied.actions, reasons: plan.reasons,
      andonState: next.andon.state,
      deliveryStatus: event?.delivery?.status || 'synced',
    },
  };
}

resolver.define('getState', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  let state = issueKey ? normalizeSavedState(await getState(issueKey)) : null;
  let sync = null;
  if (state?.decisions?.length) {
    try {
      ({ state, sync } = await syncExistingDecision(issueKey, state, { source: 'panel-load' }));
    } catch (e) {
      sync = { performed: false, error: e?.message || String(e) };
    }
  }
  return { issueKey, state, sync };
});

resolver.define('syncExistingDecision', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) throw new Error('No issue context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.decisions?.length) throw new Error('No signed decision on this issue to sync yet');
  const result = await syncExistingDecision(issueKey, state, { force: true, source: 'manual-button' });
  return {
    state: result.state,
    sync: result.sync,
    message: result.sync?.performed
      ? `Existing decision synced: ${result.sync.actions.join('; ')}.`
      : 'Existing decision already synced — nothing to do.',
  };
});

resolver.define('loadSampleTraceability', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) throw new Error('No issue context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.assessment) throw new Error('Run an assessment before loading sample traceability');
  const sample = sampleTraceabilityFor(state);
  if (sample.alreadyLoaded || sample.changedFields.length === 0) {
    return { state, alreadyLoaded: true, message: 'Sample traceability already loaded (or real traceability already recorded) — nothing overwritten.' };
  }
  state.intake = { ...(state.intake || {}), ...sample.intakePatch };
  state.traceability = sample.traceability;
  state.sampleTraceability = true;
  state.updatedAt = new Date().toISOString();
  await saveState(issueKey, state);
  await refreshDecisionIndex(issueKey, state);
  try {
    await addComment(issueKey,
      'HoldPoint SAMPLE traceability loaded explicitly for demo/evaluation (empty fields only; no real records overwritten; segregation verification NOT sample-filled). Replace with real plant records.\n'
      + traceabilitySummary(state.intake, state.traceability));
  } catch (e) { /* state saved; comment best-effort */ }
  return {
    state, alreadyLoaded: false, changedFields: sample.changedFields,
    message: `Sample traceability loaded for demo (${sample.changedFields.join(', ')}). Values are labelled (sample); segregation still needs production PIC verification.`,
  };
});

resolver.define('assess', async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  const result = await fullAssessment(issueKey, payload.intake || {});
  const prev = (issueKey && normalizeSavedState(await getState(issueKey))) || {};
  const state = {
    ...prev,
    intake: result.intake,
    assessment: result.assessment,
    blast: result.blast,
    cost: result.cost,
    recurring: result.recurring,
    decisions: prev.decisions || [],
    subtasks: prev.subtasks || [],
    automationEvents: prev.automationEvents || [],
    traceability: normalizeTraceability(payload.traceability || prev.traceability),
    andon: normalizeAndon(prev.andon),
    updatedAt: new Date().toISOString(),
  };
  // STOP-CALL-WAIT: a HOLD assessment raises the andon immediately
  // (S=STOP, A=WAIT, other=CALL) so production sees it while running.
  const required = requiredAndonState({
    verdict: result.assessment.verdict, severity: result.intake.severity,
  });
  const escalated = escalateAndon(state.andon, required, {
    changedBy: result.intake.reportedBy || 'HoldPoint assessment',
    reason: `Assessment ${result.assessment.verdict} (Escape Risk ${result.assessment.score}/100, severity ${result.intake.severity}) on ${result.intake.productionLine || 'line'} / ${result.intake.machineStation || 'station'}`,
    source: 'assessment',
  });
  const andonChanged = escalated.state !== state.andon.state;
  state.andon = escalated;
  let automationEvent = null;
  if (issueKey && andonChanged) {
    automationEvent = await emitAutomationEvent(issueKey, state, null, 'holdpoint.andon.changed');
  }
  if (issueKey) await saveState(issueKey, state);
  return { issueKey, state, automationEvent };
});

resolver.define('recordDecision', async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) throw new Error('No issue context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.assessment) throw new Error('Run an assessment before recording a decision');
  const decision = {
    verdict: payload.verdict,
    decisionMaker: String(payload.decisionMaker || payload.approver || '').trim(),
    approver: String(payload.approver || '').trim(),
    rationale: String(payload.rationale || '').trim(),
    decidedAt: new Date().toISOString(),
    accountId: context?.accountId || null,
    scoreAtDecision: state.assessment.score,
    recommendedVerdict: state.assessment.verdict,
  };
  if (!decision.approver || !decision.rationale) {
    throw new Error('Approver and rationale are required for an auditable sign-off');
  }
  // Append-only audit log: decisions are never edited or deleted by the app.
  state.decisions = [...(state.decisions || []), decision];
  // Sign-off HOLD raises andon by severity; SHIP never auto-resumes the line
  // (return to RUNNING is a gated manual PIC action after segregation).
  state.andon = escalateAndon(state.andon, requiredAndonState({
    verdict: decision.verdict, severity: state.intake?.severity,
  }), {
    changedBy: decision.approver,
    reason: `Signed decision ${decision.verdict}: ${decision.rationale}`,
    source: 'decision',
    now: decision.decidedAt,
  });
  const event = await emitAutomationEvent(issueKey, state, decision, 'holdpoint.decision.recorded');
  await saveState(issueKey, state);
  await refreshDecisionIndex(issueKey, state);
  await addComment(issueKey,
    `HoldPoint decision: ${decision.verdict} (risk ${decision.scoreAtDecision}/100, recommended ${decision.recommendedVerdict})\n`
    + `Decided by: ${decision.decisionMaker}\nApproved/signed off by: ${decision.approver} at ${decision.decidedAt}\nRationale: ${decision.rationale}\n`
    + `${andonSummary(state.andon)}\n`
    + traceabilitySummary(state.intake || {}, state.traceability));
  return { state, automationEvent: event };
});

resolver.define('publishEvidence', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  const state = issueKey ? normalizeSavedState(await getState(issueKey)) : null;
  if (!state?.assessment) throw new Error('Run an assessment first');
  const text = evidencePack({
    issueKey,
    intake: state.intake,
    assessment: state.assessment,
    blast: state.blast,
    cost: state.cost,
    decision: state.decisions?.[state.decisions.length - 1] || null,
    decisions: state.decisions || [],
    traceability: state.traceability,
    andon: state.andon,
  });
  await addComment(issueKey, text);
  return { published: true, evidence: text };
});

resolver.define('createContainmentSubtasks', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  const projectKey = context?.extension?.project?.key;
  if (!issueKey || !projectKey) throw new Error('No issue/project context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.assessment) throw new Error('Run an assessment first');
  const latest = state.decisions?.[state.decisions.length - 1];
  const verdict = latest?.verdict || state.assessment.verdict;
  const checklist = containmentChecklist(verdict, state.intake || {}, state.traceability);
  const plan = subtaskPlan(checklist, state.subtasks || []);
  if (plan.alreadyCreated) {
    return { state, created: [], alreadyCreated: true,
      message: 'Containment subtasks already exist — no duplicates created.' };
  }
  const issueType = await findSubtaskIssueType(projectKey);
  if (!issueType) {
    throw new Error(`Project ${projectKey} does not allow subtasks (no subtask issue type found via createmeta). `
      + 'Ask a Jira admin to add a subtask issue type to this project / issue type scheme, then retry. '
      + 'Until then use the containment checklist in section 2 — no subtasks were created.');
  }
  const dueDate = dueDateForVerdict(verdict);
  const subtasks = [...plan.existing];
  const created = [];
  for (const step of plan.remaining) {
    const issue = await createSubtask(
      issueKey, projectKey,
      `[HoldPoint ${verdict}] ${step}`,
      `Containment action from HoldPoint decision on ${issueKey} (${verdict}, Escape Risk ${state.assessment.score}/100). Lots: ${(state.blast?.lotsToQuarantine || []).join(', ') || '-'}.\n${traceabilitySummary(state.intake || {}, state.traceability)}\nAndon: ${andonSummary(state.andon)}. Complete and record evidence before release. Suspect lots must stay segregated from OK parts.`,
      { assigneeAccountId: context?.accountId || null, dueDate, issueType },
    );
    subtasks.push({ key: issue.key, step, status: 'Created', assignee: context?.accountId || '', dueDate, createdAt: new Date().toISOString() });
    created.push(issue.key);
    state.subtasks = subtasks;
    await saveState(issueKey, state); // persist per subtask: resume, not duplicate
  }
  return { state, created, alreadyCreated: false };
});

resolver.define('updateTraceability', async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) throw new Error('No issue context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.assessment) throw new Error('Run an assessment before updating traceability');
  const changedBy = String(payload.changedBy || '').trim();
  if (!changedBy) throw new Error('Your name/role (changed by) is required for the traceability audit log');
  state.traceability = applyTraceabilityUpdate(state.traceability, payload.traceability || {}, {
    changedBy, note: payload.note || '',
  });
  state.updatedAt = new Date().toISOString();
  await saveState(issueKey, state);
  // Keep the cross-issue index current so active holds show lot status.
  const latest = state.decisions?.[state.decisions.length - 1];
  if (latest) {
    try {
      const index = await getDecisionIndex();
      await saveDecisionIndex(upsertDecisionIndex(index, decisionIndexEntry({ issueKey, state, decision: latest })));
    } catch (e) { /* index is a convenience; issue state is the record */ }
  }
  await addComment(issueKey,
    `HoldPoint traceability update by ${changedBy} at ${state.updatedAt}\n`
    + traceabilitySummary(state.intake || {}, state.traceability)
    + (payload.note ? `\nNote: ${payload.note}` : ''));
  return { state };
});

resolver.define('updateAndon', async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) throw new Error('No issue context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.assessment) throw new Error('Run an assessment before changing andon state');
  const changedBy = String(payload.changedBy || '').trim();
  const reason = String(payload.reason || '').trim();
  if (!changedBy || !reason) throw new Error('PIC name/role and reason are required for an andon change');
  const target = String(payload.state || '').trim().toUpperCase();
  if (!['RUNNING', 'CALL', 'WAIT', 'STOP'].includes(target)) throw new Error('Andon state must be RUNNING, CALL, WAIT, or STOP');
  if (target === 'RUNNING') {
    const gate = canReturnToRunning(state);
    if (!gate.allowed) {
      throw new Error(`Cannot return to RUNNING yet: ${gate.reasons.join('; ')}.`);
    }
  }
  const before = state.andon.state;
  state.andon = applyAndonTransition(state.andon, target, { changedBy, reason, source: 'manual' });
  state.updatedAt = new Date().toISOString();
  const latest = state.decisions?.[state.decisions.length - 1] || null;
  const event = state.andon.state !== before
    ? await emitAutomationEvent(issueKey, state, latest, 'holdpoint.andon.changed')
    : null;
  await saveState(issueKey, state);
  await refreshDecisionIndex(issueKey, state);
  if (event) {
    await addComment(issueKey,
      `HoldPoint andon ${before} -> ${state.andon.state} by ${changedBy} at ${state.andon.changedAt}\nReason: ${reason}\n`
      + `Line ${state.intake?.productionLine || '-'} · Machine/station ${state.intake?.machineStation || '-'} · Lots ${(state.blast?.lotsToQuarantine || []).join(', ') || '-'}\n`
      + 'Trigger queued via andon label + holdpoint-automation issue property for Jira Automation webhook to MES/andon board.');
  }
  return { state, automationEvent: event };
});

resolver.define('getActiveHolds', async ({ payload }) => {
  const index = await getDecisionIndex();
  return activeHolds(index, { verdict: payload?.verdict || 'HOLD', limit: payload?.limit || 20 });
});

resolver.define('seedDemo', async ({ context }) => {
  const projectKey = context?.extension?.project?.key;
  if (!projectKey) throw new Error('No project context for seed data');
  // Idempotent: a per-project KVS marker records the seed set. The legacy
  // global index (written by earlier versions) is honoured too, so sites
  // seeded before this fix do not get a duplicate set on the next click.
  const markerKey = `holdpoint:seed-index:${projectKey}`;
  const existing = (await kvs.get(markerKey)) || (await kvs.get('holdpoint:seed-index')) || [];
  const plan = seedPlan(existing, SEED_INCIDENTS);
  if (plan.alreadySeeded) {
    return {
      created: [], alreadySeeded: true,
      existing: plan.existing.map((e) => e.key),
      message: 'Sample defects already exist in this project — no duplicates created.',
    };
  }
  const entries = [...plan.existing];
  const created = [];
  for (const seed of plan.remaining) {
    const issue = await createIssue(projectKey, seed.summary,
      'Seed incident created by HoldPoint for evaluation. Open the HoldPoint panel to assess ship/hold risk.');
    const result = await fullAssessment(issue.key, seed.intake);
    await saveState(issue.key, {
      intake: result.intake, assessment: result.assessment, blast: result.blast,
      cost: result.cost, recurring: result.recurring, decisions: [],
      subtasks: [], automationEvents: [],
      traceability: normalizeTraceability(seed.traceability),
      andon: normalizeAndon(seed.andon),
      updatedAt: new Date().toISOString(), seed: true,
    });
    entries.push({ key: issue.key, summary: seed.summary, intake: result.intake, createdAt: new Date().toISOString() });
    created.push(issue.key);
    // Persist after each issue so an interrupted seed resumes, not duplicates.
    await kvs.set(markerKey, entries);
    await kvs.set('holdpoint:seed-index', entries);
  }
  return { created, alreadySeeded: false, existing: entries.map((e) => e.key) };
});

export const handler = resolver.getDefinitions();
