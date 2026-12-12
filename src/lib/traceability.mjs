// HoldPoint traceability — pure and unit-testable.
// Real-plant rule behind this module: a suspect lot that is not physically
// segregated, tagged, and traceable will mix back into OK parts. Every lot
// status change is append-only so QA, production, customer, and auditor can
// reconstruct who found the reject, where, who decided, where the lot went,
// and what repair was verified before release.

export const AREAS = {
  incoming: 'Incoming inspection',
  'in-process': 'In-process / production line',
  final: 'Final inspection',
  outgoing: 'Outgoing / warehouse before shipment',
};

export const LOT_STATUSES = {
  quarantined: 'Quarantined — held, awaiting decision/sorting',
  segregated: 'Segregated — physically separated from OK parts',
  sorting: 'Sorting — 100% sort in progress',
  released: 'Released — certified OK for shipment/use',
  scrapped: 'Scrapped — destroyed / disposed',
  reworked: 'Reworked — repaired and re-inspected',
};

export const LOT_DISPOSITIONS = {
  pending: 'Pending disposition',
  release: 'Release',
  sort: 'Sort (100%)',
  rework: 'Rework',
  scrap: 'Scrap',
  'return-to-supplier': 'Return to supplier',
};

export const EFFECTIVENESS = {
  pending: 'Pending verification',
  effective: 'Verified effective',
  'not-effective': 'Verified NOT effective — reopen action',
};

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v, fallback = '') => (v === null || v === undefined ? fallback : String(v).trim());
const pick = (v, allowed, fallback) => (allowed[v] ? v : fallback);

export function normalizeArea(v, detectionPoint) {
  if (AREAS[v]) return v;
  // Legacy states only had detectionPoint; derive the plant area from it.
  return {
    incoming: 'incoming',
    'in-process': 'in-process',
    'final-inspection': 'final',
    customer: 'outgoing',
  }[detectionPoint] || 'final';
}

/** ISO timestamp or '' — never throws on junk input. */
export function normalizeTimestamp(v) {
  const s = str(v);
  if (!s) return '';
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

export function normalizeLotStatusHistory(raw) {
  return arr(raw).filter(isObj).map((h) => ({
    status: pick(h.status, LOT_STATUSES, 'quarantined'),
    location: str(h.location),
    tag: str(h.tag),
    disposition: pick(h.disposition, LOT_DISPOSITIONS, 'pending'),
    changedBy: str(h.changedBy),
    changedAt: normalizeTimestamp(h.changedAt) || str(h.changedAt),
    note: str(h.note),
  }));
}

export function normalizeCorrectiveAction(raw) {
  const c = isObj(raw) ? raw : {};
  return {
    action: str(c.action),
    pic: str(c.pic),
    dueDate: /^\d{4}-\d{2}-\d{2}$/.test(str(c.dueDate)) ? str(c.dueDate) : '',
    effectiveness: pick(c.effectiveness, EFFECTIVENESS, 'pending'),
    verifiedBy: str(c.verifiedBy),
    verifiedAt: normalizeTimestamp(c.verifiedAt),
    disposition: pick(c.disposition, LOT_DISPOSITIONS, 'pending'),
    note: str(c.note),
  };
}

/** Safe defaults for new, legacy, partial, or garbage traceability data. */
export function normalizeTraceability(raw) {
  const t = isObj(raw) ? raw : {};
  return {
    lotStatus: pick(t.lotStatus, LOT_STATUSES, 'quarantined'),
    quarantineLocation: str(t.quarantineLocation),
    segregationTag: str(t.segregationTag),
    segregationVerifiedBy: str(t.segregationVerifiedBy),
    segregationVerifiedAt: normalizeTimestamp(t.segregationVerifiedAt),
    lotStatusHistory: normalizeLotStatusHistory(t.lotStatusHistory),
    correctiveAction: normalizeCorrectiveAction(t.correctiveAction),
    // True when values came from the explicit "Load sample traceability"
    // demo action — sample data is always labelled, never passed off as
    // real plant records.
    sampleData: t.sampleData === true,
  };
}

/**
 * Apply a traceability update append-only: if lot status, quarantine
 * location, segregation tag, or disposition changed (or this is the first
 * record), a history entry is appended. History entries are never edited
 * or removed by the app.
 */
export function applyTraceabilityUpdate(prevRaw, nextRaw, { changedBy, note, now } = {}) {
  const prev = normalizeTraceability(prevRaw);
  const next = normalizeTraceability({ ...prev, ...(isObj(nextRaw) ? nextRaw : {}) });
  const at = normalizeTimestamp(now) || new Date().toISOString();
  const who = str(changedBy) || str(nextRaw?.changedBy) || 'Not recorded';
  const entryNote = str(note) || str(nextRaw?.note);

  if (next.segregationVerifiedBy && !next.segregationVerifiedAt) {
    next.segregationVerifiedAt = at;
  }
  const ca = next.correctiveAction;
  if (ca.verifiedBy && ca.effectiveness !== 'pending' && !ca.verifiedAt) {
    ca.verifiedAt = at;
  }

  const changed = prev.lotStatusHistory.length === 0
    || prev.lotStatus !== next.lotStatus
    || prev.quarantineLocation !== next.quarantineLocation
    || prev.segregationTag !== next.segregationTag
    || prev.correctiveAction.disposition !== next.correctiveAction.disposition
    || Boolean(entryNote);
  if (changed) {
    next.lotStatusHistory = [...prev.lotStatusHistory, {
      status: next.lotStatus,
      location: next.quarantineLocation,
      tag: next.segregationTag,
      disposition: next.correctiveAction.disposition,
      changedBy: who,
      changedAt: at,
      note: entryNote,
    }];
  } else {
    next.lotStatusHistory = prev.lotStatusHistory;
  }
  return next;
}

/** Segregation steps production must complete so suspect lots never mix with OK parts. */
export function segregationChecklist(intake = {}, traceabilityRaw) {
  const t = normalizeTraceability(traceabilityRaw);
  const lots = (Array.isArray(intake.lots) ? intake.lots : String(intake.lots || '').split(','))
    .map((s) => String(s).trim()).filter(Boolean);
  const where = t.quarantineLocation || 'the marked quarantine area';
  const tag = t.segregationTag || 'a red HOLD tag with issue key, lot, qty, and date';
  return [
    `Move suspect lots (${lots.join(', ') || 'record lot numbers'}) to ${where}; keep physically separate from OK parts — no shared pallet, rack, or trolley`,
    `Apply segregation marking: ${tag}; block the lots in ERP/WMS so they cannot be picked for shipment`,
    'Production PIC verifies segregation on the floor (count, tag, location) and records name + time in HoldPoint traceability',
    'Any suspect quantity already moved downstream must be traced and pulled back to quarantine before release',
  ];
}

/** One-line traceability summary for comments, Rovo answers, and active holds. */
export function traceabilitySummary(intake = {}, traceabilityRaw) {
  const t = normalizeTraceability(traceabilityRaw);
  const ca = t.correctiveAction;
  return [
    `Line ${intake.productionLine || '-'} · Machine/station ${intake.machineStation || '-'} · Area ${AREAS[normalizeArea(intake.area, intake.detectionPoint)]}`,
    `Reject found by ${intake.reportedBy || '-'} at ${intake.detectedAt || '-'}`,
    `Lot status ${t.lotStatus} · Quarantine ${t.quarantineLocation || '-'} · Tag ${t.segregationTag || '-'}`,
    `Segregation verified by ${t.segregationVerifiedBy || '-'}${t.segregationVerifiedAt ? ` at ${t.segregationVerifiedAt}` : ''}`,
    `Corrective action: ${ca.action || '-'} · PIC ${ca.pic || '-'} · Due ${ca.dueDate || '-'} · Effectiveness ${ca.effectiveness}${ca.verifiedBy ? ` (verified by ${ca.verifiedBy})` : ''} · Disposition ${ca.disposition}`,
    ...(t.sampleData ? ['NOTE: traceability values are SAMPLE demo data loaded explicitly in HoldPoint — replace with real plant records.'] : []),
  ].join('\n');
}

// --- STOP-CALL-WAIT (andon) -------------------------------------------------
// Production must see the line state while it is running, not after the
// shift. RUNNING = normal production. CALL = help requested from
// QA/supervisor. WAIT = production waits for the ship/hold decision, suspect
// lot held. STOP = line stopped. Physical trigger is honest: HoldPoint sets
// the andon label + structured event; a Jira Automation webhook forwards it
// to the plant MES/andon-board gateway. Without that integration HoldPoint
// does not claim to control the machine directly.

export const ANDON_STATES = {
  RUNNING: { label: 'RUNNING — normal production', machineAction: 'RESUME_LINE_AFTER_VERIFIED_RELEASE', jiraLabel: 'andon-running', rank: 0 },
  CALL: { label: 'CALL — QA/supervisor help requested', machineAction: 'CALL_QA_SUPERVISOR', jiraLabel: 'andon-call', rank: 1 },
  WAIT: { label: 'WAIT — production waiting for QA decision, lot held', machineAction: 'WAIT_FOR_QA_DECISION', jiraLabel: 'andon-wait', rank: 2 },
  STOP: { label: 'STOP — line stopped, quarantine suspect lots', machineAction: 'STOP_LINE_AND_QUARANTINE_LOTS', jiraLabel: 'andon-stop', rank: 3 },
};

export function normalizeAndon(raw) {
  const a = isObj(raw) ? raw : {};
  const history = arr(a.history).filter(isObj).map((h) => ({
    state: ANDON_STATES[h.state] ? h.state : 'RUNNING',
    changedBy: str(h.changedBy),
    changedAt: normalizeTimestamp(h.changedAt) || str(h.changedAt),
    reason: str(h.reason),
    source: str(h.source),
  }));
  const last = history[history.length - 1];
  return {
    state: ANDON_STATES[a.state] ? a.state : (last?.state || 'RUNNING'),
    changedBy: str(a.changedBy) || last?.changedBy || '',
    changedAt: normalizeTimestamp(a.changedAt) || last?.changedAt || '',
    reason: str(a.reason) || last?.reason || '',
    history,
  };
}

/** Minimum andon state an assessment/decision demands. */
export function requiredAndonState({ verdict, severity } = {}) {
  if (verdict === 'HOLD') {
    if (severity === 'S') return 'STOP';
    if (severity === 'A') return 'WAIT';
    return 'CALL';
  }
  if (verdict === 'SORT & SHIP') return 'CALL';
  return 'RUNNING';
}

export function machineActionForAndon(state) {
  return ANDON_STATES[state]?.machineAction || 'REVIEW_DECISION';
}

export function andonLabel(state) {
  return ANDON_STATES[state]?.jiraLabel || 'andon-call';
}

/** Append-only andon transition. Same-state saves append nothing. */
export function applyAndonTransition(prevRaw, nextState, { changedBy, reason, now, source } = {}) {
  const prev = normalizeAndon(prevRaw);
  const target = ANDON_STATES[nextState] ? nextState : prev.state;
  if (target === prev.state && prev.history.length > 0) return prev;
  const at = normalizeTimestamp(now) || new Date().toISOString();
  const entry = {
    state: target,
    changedBy: str(changedBy) || 'Not recorded',
    changedAt: at,
    reason: str(reason),
    source: str(source) || 'manual',
  };
  return { state: target, changedBy: entry.changedBy, changedAt: at, reason: entry.reason, history: [...prev.history, entry] };
}

/** Automatic escalation only ever raises the andon state, never lowers it. */
export function escalateAndon(prevRaw, requiredState, opts = {}) {
  const prev = normalizeAndon(prevRaw);
  const required = ANDON_STATES[requiredState] ? requiredState : 'RUNNING';
  if (ANDON_STATES[required].rank <= ANDON_STATES[prev.state].rank) return prev;
  return applyAndonTransition(prev, required, opts);
}

/**
 * Return to RUNNING is gated: a named human decision must be signed off AND
 * lot segregation must be verified on the floor. Anything else keeps the
 * line in CALL/WAIT/STOP so suspect lots cannot mix back into OK flow.
 */
export function canReturnToRunning(state = {}) {
  const reasons = [];
  if (!(state.decisions || []).length) reasons.push('no signed ship/hold decision yet');
  const t = normalizeTraceability(state.traceability);
  if (!t.segregationVerifiedBy) reasons.push('lot segregation not verified by production PIC');
  return { allowed: reasons.length === 0, reasons };
}

export function andonSummary(andonRaw) {
  const a = normalizeAndon(andonRaw);
  return `Andon ${a.state} (${ANDON_STATES[a.state].label}) since ${a.changedAt || '-'} by ${a.changedBy || '-'}${a.reason ? `: ${a.reason}` : ''}`;
}

/**
 * Explicit demo sample traceability for legacy states recorded before the
 * traceability fields existed. Fills ONLY empty fields, never overwrites
 * real records, never invents segregation verification (that stays a real
 * production-PIC action, so the RUNNING gate cannot be faked by sample
 * data), and marks everything sampleData so UI/evidence label it honestly.
 */
export function sampleTraceabilityFor(state = {}, { now } = {}) {
  const intake = isObj(state.intake) ? state.intake : {};
  const prev = normalizeTraceability(state.traceability);
  const lots = (Array.isArray(intake.lots) ? intake.lots : String(intake.lots || '').split(','))
    .map((x) => String(x).trim()).filter(Boolean);
  const changedFields = [];
  const intakePatch = {};
  const sampleIntake = {
    productionLine: 'Leaf Spring Line 2 (sample)',
    machineStation: 'Eye forming press EF-03 (sample)',
    reportedBy: 'Final inspector — Rina (QC) (sample)',
  };
  for (const [k, v] of Object.entries(sampleIntake)) {
    if (!str(intake[k])) { intakePatch[k] = v; changedFields.push(k); }
  }
  if (!str(intake.detectedAt)) {
    intakePatch.detectedAt = normalizeTimestamp(state.decisions?.[state.decisions.length - 1]?.decidedAt)
      || normalizeTimestamp(now) || new Date().toISOString();
    changedFields.push('detectedAt');
  }
  const next = { ...prev, correctiveAction: { ...prev.correctiveAction }, sampleData: true };
  if (!str(next.quarantineLocation)) { next.quarantineLocation = 'Quarantine Cage Q-2, Rack A (sample)'; changedFields.push('quarantineLocation'); }
  if (!str(next.segregationTag)) {
    next.segregationTag = `Red HOLD tag HP-${lots[0] || 'SAMPLE'} (sample — issue key + lot + qty + date)`;
    changedFields.push('segregationTag');
  }
  if (!str(next.correctiveAction.action)) {
    next.correctiveAction.action = '100% sort quarantined lots; check process parameters at the station (sample)';
    changedFields.push('correctiveAction');
  }
  if (!str(next.correctiveAction.pic)) { next.correctiveAction.pic = 'QA Supervisor (sample)'; changedFields.push('correctiveActionPic'); }
  if (next.correctiveAction.disposition === 'pending') { next.correctiveAction.disposition = 'sort'; changedFields.push('disposition'); }
  // lotStatus stays as-is (quarantined by default): sample data must not
  // claim physical segregation happened. Verification fields untouched.
  const at = normalizeTimestamp(now) || new Date().toISOString();
  if (changedFields.length && !prev.sampleData) {
    next.lotStatusHistory = [...prev.lotStatusHistory, {
      status: next.lotStatus,
      location: next.quarantineLocation,
      tag: next.segregationTag,
      disposition: next.correctiveAction.disposition,
      changedBy: 'HoldPoint sample data (demo)',
      changedAt: at,
      note: 'SAMPLE traceability loaded explicitly for demo/evaluation — replace with real plant records. Segregation still requires production PIC verification.',
    }];
  }
  return {
    intakePatch,
    traceability: next,
    changedFields,
    alreadyLoaded: prev.sampleData === true && changedFields.length === 0,
  };
}

/** True when traceability/line fields are missing enough to offer sample data. */
export function traceabilityLooksEmpty(state = {}) {
  const intake = isObj(state.intake) ? state.intake : {};
  const t = normalizeTraceability(state.traceability);
  return !str(intake.productionLine) || !str(intake.machineStation)
    || !str(t.quarantineLocation) || !str(t.segregationTag);
}
