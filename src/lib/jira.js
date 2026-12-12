import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';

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
