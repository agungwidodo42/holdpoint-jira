import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import {
  assessRisk, blastRadius, costExposure, evidencePack, SEED_INCIDENTS,
} from '../lib/engine.mjs';
import { getState, saveState, findRecurring, addComment, createIssue } from '../lib/jira.js';
import { normalizeSavedState, seedPlan } from '../lib/state.mjs';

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

resolver.define('getState', async ({ context }) => {
  const issueKey = issueKeyOf(context);
  const state = issueKey ? normalizeSavedState(await getState(issueKey)) : null;
  return { issueKey, state };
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
    updatedAt: new Date().toISOString(),
  };
  if (issueKey) await saveState(issueKey, state);
  return { issueKey, state };
});

resolver.define('recordDecision', async ({ payload, context }) => {
  const issueKey = issueKeyOf(context);
  if (!issueKey) throw new Error('No issue context');
  const state = normalizeSavedState(await getState(issueKey));
  if (!state?.assessment) throw new Error('Run an assessment before recording a decision');
  const decision = {
    verdict: payload.verdict,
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
  await saveState(issueKey, state);
  await addComment(issueKey,
    `HoldPoint decision: ${decision.verdict} (risk ${decision.scoreAtDecision}/100, recommended ${decision.recommendedVerdict})\n`
    + `Approved by: ${decision.approver} at ${decision.decidedAt}\nRationale: ${decision.rationale}`);
  return { state };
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
  });
  await addComment(issueKey, text);
  return { published: true, evidence: text };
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
