import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { extractIssueTypes, pickSubtaskIssueType, subtaskFields } from './automation.mjs';

const stateKey = (issueKey) => `holdpoint:${issueKey}`;

export async function getState(issueKey) {
  return (await kvs.get(stateKey(issueKey))) || null;
}

export async function saveState(issueKey, state) {
  await kvs.set(stateKey(issueKey), state);
  return state;
}

/**
 * Recurrence via real JQL search. Matches issues whose summary carries the
 * same part number or defect marker. Falls back to seed index in KVS when
 * JQL returns nothing (fresh demo sites), and says so in the result.
 */
export async function findRecurring({ partNumber, defectType, excludeKey }) {
  const terms = [partNumber, defectType].filter(Boolean);
  if (!terms.length) return { issues: [], source: 'none' };
  const textQuery = terms.map((t) => `text ~ "${String(t).replace(/"/g, '')}"`).join(' OR ');
  const jql = `(${textQuery}) AND created >= -90d ORDER BY created DESC`;
  try {
    const res = await api.asApp().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jql, maxResults: 20, fields: ['summary', 'created', 'status'] }),
    });
    if (res.ok) {
      const data = await res.json();
      const issues = (data.issues || [])
        .filter((i) => i.key !== excludeKey)
        .map((i) => ({
          key: i.key,
          summary: i.fields?.summary || '',
          created: i.fields?.created || '',
          status: i.fields?.status?.name || '',
        }));
      if (issues.length) return { issues, source: 'jql' };
    }
  } catch (e) {
    // fall through to seed fallback
  }
  const seed = (await kvs.get('holdpoint:seed-index')) || [];
  const issues = (Array.isArray(seed) ? seed : [])
    .filter((s) => s && s.key !== excludeKey
      && (s.intake?.partNumber === partNumber || s.intake?.defectType === defectType))
    .map((s) => ({ key: s.key, summary: s.summary, created: s.createdAt, status: 'Seed data', lots: s.intake?.lots, shipmentRef: s.intake?.shipmentRef }));
  return { issues, source: issues.length ? 'seed-fallback' : 'none' };
}

export async function addComment(issueKey, text) {
  const adf = {
    type: 'doc', version: 1,
    content: text.split('\n').map((line) => ({
      type: 'paragraph',
      content: line ? [{ type: 'text', text: line }] : [],
    })),
  };
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: adf }),
  });
  if (!res.ok) throw new Error(`Comment failed (${res.status}): ${await res.text()}`);
  return res.json();
}

export async function createIssue(projectKey, summary, descriptionText) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        project: { key: projectKey },
        summary,
        issuetype: { name: 'Task' },
        description: {
          type: 'doc', version: 1,
          content: [{ type: 'paragraph', content: [{ type: 'text', text: descriptionText }] }],
        },
      },
    }),
  });
  if (!res.ok) throw new Error(`Create issue failed (${res.status}): ${await res.text()}`);
  return res.json();
}

const DECISION_INDEX_KEY = 'holdpoint:decision-index';

export async function getDecisionIndex() {
  const index = await kvs.get(DECISION_INDEX_KEY);
  return Array.isArray(index) ? index : [];
}

export async function saveDecisionIndex(index) {
  await kvs.set(DECISION_INDEX_KEY, index);
  return index;
}

/**
 * Discover the subtask issue type valid for THIS project, dynamically.
 * Hardcoding issuetype name 'Subtask' fails 400 in team-managed/localized
 * projects. createmeta is authoritative for what can be created in the
 * project; fall back to the project resource. asApp first (same identity
 * that creates the subtask), asUser for discovery if the app identity
 * cannot read createmeta. Returns the issue type or null.
 */
export async function findSubtaskIssueType(projectKey) {
  const attempts = [
    () => api.asApp().requestJira(
      route`/rest/api/3/issue/createmeta?projectKeys=${projectKey}&expand=projects.issuetypes`,
      { method: 'GET' }),
    () => api.asUser().requestJira(
      route`/rest/api/3/issue/createmeta?projectKeys=${projectKey}&expand=projects.issuetypes`,
      { method: 'GET' }),
    () => api.asApp().requestJira(
      route`/rest/api/3/project/${projectKey}`, { method: 'GET' }),
  ];
  for (const attempt of attempts) {
    try {
      const res = await attempt();
      if (!res.ok) continue;
      const picked = pickSubtaskIssueType(extractIssueTypes(await res.json()));
      if (picked) return picked;
    } catch (e) { /* try next discovery route */ }
  }
  return null;
}

/** Create a containment subtask under the incident issue. */
export async function createSubtask(parentKey, projectKey, summary, descriptionText, { assigneeAccountId, dueDate, issueType } = {}) {
  const post = (fields) => api.asApp().requestJira(route`/rest/api/3/issue`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields }),
  });
  let res = await post(subtaskFields({
    parentKey, projectKey, summary, descriptionText, issueType, assigneeAccountId, dueDate,
  }));
  if (!res.ok && res.status === 400) {
    // Some project screens reject optional fields (assignee/duedate/labels
    // not on the create screen). Retry once with required fields only;
    // assignment/due date remain recorded in HoldPoint state.
    const firstError = await res.text();
    res = await post(subtaskFields({
      parentKey, projectKey, summary, descriptionText, issueType, minimal: true,
    }));
    if (!res.ok) {
      throw new Error(`Create subtask failed (${res.status}): ${await res.text()} (first attempt: ${firstError})`);
    }
    return res.json();
  }
  if (!res.ok) throw new Error(`Create subtask failed (${res.status}): ${await res.text()}`);
  return res.json();
}

/** Add labels without overwriting labels the team already put on the issue. */
export async function addIssueLabels(issueKey, labelsToAdd) {
  const getRes = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}?fields=labels`, { method: 'GET' },
  );
  if (!getRes.ok) throw new Error(`Read labels failed (${getRes.status})`);
  const data = await getRes.json();
  const current = data.fields?.labels || [];
  // One current-decision label at a time: drop stale HoldPoint verdict labels.
  const kept = current.filter((l) => !['holdpoint-hold', 'holdpoint-sort', 'holdpoint-ship', 'andon-running', 'andon-call', 'andon-wait', 'andon-stop'].includes(l));
  const labels = [...new Set([...kept, ...labelsToAdd])];
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueKey}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { labels } }),
  });
  if (!res.ok) throw new Error(`Update labels failed (${res.status}): ${await res.text()}`);
  return labels;
}

/** Store the automation event where Jira Automation rules can read/forward it. */
export async function setIssueProperty(issueKey, propertyKey, value) {
  const res = await api.asApp().requestJira(
    route`/rest/api/3/issue/${issueKey}/properties/${propertyKey}`,
    {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(value),
    },
  );
  if (!res.ok) throw new Error(`Set issue property failed (${res.status}): ${await res.text()}`);
  return true;
}
