// HoldPoint decision engine — pure, transparent, unit-testable.
// No black box: every point of the Escape Risk Score is explained per factor.

export const DEFECT_TYPES = [
  'crack', 'porosity', 'dimension-out-of-spec', 'surface-defect',
  'torque-failure', 'weld-defect', 'missing-component', 'wrong-part',
  'contamination', 'labeling-error', 'other',
];

export const SEVERITIES = {
  S: { label: 'S — Safety / regulatory', points: 34 },
  A: { label: 'A — Functional failure', points: 26 },
  B: { label: 'B — Degraded performance', points: 16 },
  C: { label: 'C — Cosmetic / minor', points: 7 },
};

export const DETECTION_POINTS = {
  customer: { label: 'At customer', points: 24 },
  'final-inspection': { label: 'Final inspection', points: 16 },
  'in-process': { label: 'In-process', points: 9 },
  incoming: { label: 'Incoming inspection', points: 4 },
};

// Transparent cost assumptions (USD). Shown to the user, editable in intake.
export const DEFAULT_COSTS = {
  sortingPerUnit: 0.85,        // 100% sorting labour per piece
  freightPerShipment: 420,     // expedited freight / return logistics
  claimAdmin: 650,             // customer claim handling + 8D effort
  lineStopPerHour: 4500,       // customer line-stop exposure per hour
  lineStopHours: 2,            // assumed exposure window if escape reaches customer
};

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};

export function normalizeIntake(raw = {}) {
  const lots = String(raw.lots || raw.lot || '')
    .split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
  return {
    defectType: DEFECT_TYPES.includes(raw.defectType) ? raw.defectType : 'other',
    severity: SEVERITIES[raw.severity] ? raw.severity : 'B',
    partNumber: String(raw.partNumber || '').trim(),
    process: String(raw.process || '').trim(),
    lots,
    qtyAffected: Math.max(0, Math.round(num(raw.qtyAffected))),
    qtyShipped: Math.max(0, Math.round(num(raw.qtyShipped))),
    detectionPoint: DETECTION_POINTS[raw.detectionPoint] ? raw.detectionPoint : 'final-inspection',
    supplier: String(raw.supplier || '').trim(),
    shipmentRef: String(raw.shipmentRef || '').trim(),
    customer: String(raw.customer || '').trim(),
    recurrenceCount90d: Math.max(0, Math.round(num(raw.recurrenceCount90d))),
    costs: { ...DEFAULT_COSTS, ...(raw.costs || {}) },
  };
}

/**
 * Escape Risk Score 0-100 with per-factor explanation.
 * Verdict: HOLD (>=65), SORT & SHIP (40-64), SHIP WITH ACTION (<40).
 * Hard rules: severity S detected at customer/final => HOLD regardless.
 */
export function assessRisk(rawIntake) {
  const i = normalizeIntake(rawIntake);
  const factors = [];

  const sev = SEVERITIES[i.severity];
  factors.push({ factor: 'Severity', points: sev.points, max: 34, reason: sev.label });

  const det = DETECTION_POINTS[i.detectionPoint];
  factors.push({ factor: 'Detection point', points: det.points, max: 24, reason: det.label });

  // Quantity: log-scaled so 10 vs 10,000 pieces matters but does not swamp severity.
  const qtyPoints = i.qtyAffected <= 0 ? 0
    : clamp(Math.round(4 + Math.log10(i.qtyAffected) * 5), 4, 18);
  factors.push({
    factor: 'Quantity affected', points: qtyPoints, max: 18,
    reason: `${i.qtyAffected} pcs suspect (${i.qtyShipped} already shipped)`,
  });

  const shippedPoints = i.qtyShipped > 0 ? 10 : 0;
  factors.push({
    factor: 'Already shipped', points: shippedPoints, max: 10,
    reason: i.qtyShipped > 0 ? `${i.qtyShipped} pcs already left the plant` : 'Nothing shipped yet — containment still possible',
  });

  const recPoints = clamp(i.recurrenceCount90d * 5, 0, 14);
  factors.push({
    factor: 'Recurrence (90 days)', points: recPoints, max: 14,
    reason: i.recurrenceCount90d === 0
      ? 'First occurrence in 90 days'
      : `Occurrence #${i.recurrenceCount90d + 1} in 90 days — corrective action is not holding`,
  });

  let score = clamp(factors.reduce((s, f) => s + f.points, 0), 0, 100);
  const hardRules = [];
  if (i.severity === 'S' && ['customer', 'final-inspection'].includes(i.detectionPoint)) {
    score = Math.max(score, 85);
    hardRules.push('Severity S (safety/regulatory) found at final/customer stage forces HOLD.');
  }
  if (i.detectionPoint === 'customer' && i.qtyShipped > 0) {
    score = Math.max(score, 75);
    hardRules.push('Defect already reached the customer with shipped quantity — containment decision required.');
  }

  const verdict = score >= 65 ? 'HOLD' : score >= 40 ? 'SORT & SHIP' : 'SHIP WITH ACTION';
  return { score, verdict, factors, hardRules, intake: i };
}

/** Blast radius: lots/shipments that must be quarantined or sorted. */
export function blastRadius(rawIntake, relatedIssues = []) {
  const i = normalizeIntake(rawIntake);
  const lots = new Set(i.lots);
  const shipments = new Set(i.shipmentRef ? [i.shipmentRef] : []);
  for (const issue of relatedIssues) {
    for (const lot of issue.lots || []) lots.add(lot);
    if (issue.shipmentRef) shipments.add(issue.shipmentRef);
  }
  return {
    lotsToQuarantine: [...lots],
    shipmentsAffected: [...shipments],
    qtyAffected: i.qtyAffected,
    qtyShipped: i.qtyShipped,
    qtyToSort: Math.max(0, i.qtyAffected - i.qtyShipped),
    relatedIssueKeys: relatedIssues.map((r) => r.key).filter(Boolean),
  };
}

/** Cost exposure estimate with open assumptions. Not a quote — labelled estimate. */
export function costExposure(rawIntake, assessment) {
  const i = normalizeIntake(rawIntake);
  const c = i.costs;
  const sorting = Math.round(Math.max(0, i.qtyAffected - i.qtyShipped) * c.sortingPerUnit);
  const escapeProbability = (assessment?.score ?? 50) / 100;
  const escapeCost = Math.round(
    (c.freightPerShipment + c.claimAdmin + c.lineStopPerHour * c.lineStopHours) * escapeProbability,
  );
  return {
    currency: 'USD',
    sortingCost: sorting,
    expectedEscapeCost: escapeCost,
    totalExposure: sorting + escapeCost,
    assumptions: [
      `Sorting $${c.sortingPerUnit}/pc on ${Math.max(0, i.qtyAffected - i.qtyShipped)} pcs still in plant`,
      `Escape cost = (freight $${c.freightPerShipment} + claim admin $${c.claimAdmin} + line-stop $${c.lineStopPerHour}/h × ${c.lineStopHours}h) × ${Math.round(escapeProbability * 100)}% escape probability (from risk score)`,
      'Estimate only — replace assumptions with your plant/customer figures.',
    ],
  };
}

export function containmentChecklist(verdict, intake) {
  const i = normalizeIntake(intake);
  const base = [
    `Quarantine suspect lots: ${i.lots.join(', ') || '(record lot numbers)'}`,
    'Tag and segregate suspect stock; block in ERP/WMS',
    'Notify QA Supervisor and production planning',
  ];
  if (verdict === 'HOLD') {
    return [
      'STOP shipment immediately — do not load suspect lots',
      ...base,
      '100% sorting of quarantined lots with agreed boundary sample',
      i.qtyShipped > 0
        ? 'Notify customer quality contact about shipped suspect quantity; agree containment at customer'
        : 'Confirm no suspect quantity has shipped (shipping record check)',
      'Open 8D / corrective action with owner and due date',
    ];
  }
  if (verdict === 'SORT & SHIP') {
    return [
      ...base,
      '100% sorting before shipment; only certified-good lots may ship',
      'Attach sorting record / certification label to shipment',
      'Increase inspection frequency on this process for next 3 lots',
      'Open corrective action with owner and due date',
    ];
  }
  return [
    ...base,
    'Ship with documented action: monitor next lots, tighten sampling',
    'Record decision rationale for audit',
    'Open corrective action if recurrence appears',
  ];
}

export function evidencePack({ issueKey, intake, assessment, blast, cost, decision }) {
  const i = normalizeIntake(intake);
  const lines = [
    `HoldPoint evidence pack — ${issueKey || 'issue'}`,
    `Generated: ${new Date().toISOString()}`,
    '',
    `Defect: ${i.defectType} | Severity ${i.severity} | Part ${i.partNumber || '-'} | Process ${i.process || '-'}`,
    `Detection: ${DETECTION_POINTS[i.detectionPoint].label} | Supplier: ${i.supplier || '-'} | Customer: ${i.customer || '-'}`,
    `Lots: ${blast.lotsToQuarantine.join(', ') || '-'} | Shipments: ${blast.shipmentsAffected.join(', ') || '-'}`,
    `Quantity: ${i.qtyAffected} suspect, ${i.qtyShipped} shipped, ${blast.qtyToSort} to sort`,
    '',
    `Escape Risk Score: ${assessment.score}/100 → Recommended verdict: ${assessment.verdict}`,
    ...assessment.factors.map((f) => `  - ${f.factor}: ${f.points}/${f.max} — ${f.reason}`),
    ...assessment.hardRules.map((r) => `  ! ${r}`),
    '',
    `Cost exposure estimate: $${cost.totalExposure} (sorting $${cost.sortingCost} + expected escape $${cost.expectedEscapeCost})`,
    ...cost.assumptions.map((a) => `  * ${a}`),
    '',
    decision
      ? `Decision: ${decision.verdict} — approved by ${decision.approver} at ${decision.decidedAt}. Rationale: ${decision.rationale}`
      : 'Decision: pending sign-off.',
    '',
    'Containment checklist:',
    ...containmentChecklist(decision?.verdict || assessment.verdict, i).map((s, n) => `  ${n + 1}. ${s}`),
    '',
    '8D starter: D1 team, D2 problem (5W2H from intake above), D3 containment (checklist), D4 root cause (Ishikawa 4M: Man/Machine/Material/Method), D5 corrective action, D6 validation, D7 prevention, D8 closure.',
  ];
  return lines.join('\n');
}

export const SEED_INCIDENTS = [
  {
    summary: '[HoldPoint] Crack on leaf spring eye — Lot LS-2601',
    intake: {
      defectType: 'crack', severity: 'S', partNumber: 'LS-48210', process: 'Eye forming',
      lots: ['LS-2601', 'LS-2602'], qtyAffected: 420, qtyShipped: 0,
      detectionPoint: 'final-inspection', supplier: 'Internal', shipmentRef: 'SHP-8841',
      customer: 'OEM Truck Plant', recurrenceCount90d: 2,
    },
  },
  {
    summary: '[HoldPoint] Dimension out of spec — center bolt hole, Lot LS-2518',
    intake: {
      defectType: 'dimension-out-of-spec', severity: 'A', partNumber: 'LS-48210', process: 'Drilling',
      lots: ['LS-2518'], qtyAffected: 180, qtyShipped: 120,
      detectionPoint: 'customer', supplier: 'Internal', shipmentRef: 'SHP-8790',
      customer: 'OEM Truck Plant', recurrenceCount90d: 1,
    },
  },
  {
    summary: '[HoldPoint] Surface rust spots after painting — Lot LS-2605',
    intake: {
      defectType: 'surface-defect', severity: 'C', partNumber: 'LS-51770', process: 'Painting',
      lots: ['LS-2605'], qtyAffected: 65, qtyShipped: 0,
      detectionPoint: 'in-process', supplier: 'Paint supplier', shipmentRef: '',
      customer: 'Aftermarket distributor', recurrenceCount90d: 0,
    },
  },
  {
    summary: '[HoldPoint] Torque failure on U-bolt assembly — Lot UB-114',
    intake: {
      defectType: 'torque-failure', severity: 'A', partNumber: 'UB-2204', process: 'Assembly',
      lots: ['UB-114', 'UB-115'], qtyAffected: 900, qtyShipped: 300,
      detectionPoint: 'final-inspection', supplier: 'Fastener supplier', shipmentRef: 'SHP-8855',
      customer: 'OEM Truck Plant', recurrenceCount90d: 3,
    },
  },
];
