import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Box, Button, Heading, Inline, Label, Lozenge, ProgressBar, SectionMessage,
  Select, Spinner, Stack, Text, TextArea, Textfield,
} from '@forge/react';
import { invoke } from '@forge/bridge';
import { normalizeSavedState } from '../lib/state.mjs';
import { containmentChecklist } from '../lib/engine.mjs';

const DEFECT_OPTIONS = [
  ['crack', 'Crack'], ['porosity', 'Porosity'],
  ['dimension-out-of-spec', 'Dimension out of spec'],
  ['surface-defect', 'Surface defect'], ['torque-failure', 'Torque failure'],
  ['weld-defect', 'Weld defect'], ['missing-component', 'Missing component'],
  ['wrong-part', 'Wrong part'], ['contamination', 'Contamination'],
  ['labeling-error', 'Labeling error'], ['other', 'Other'],
].map(([value, label]) => ({ label, value }));

const SEVERITY_OPTIONS = [
  { label: 'S — Safety / regulatory', value: 'S' },
  { label: 'A — Functional failure', value: 'A' },
  { label: 'B — Degraded performance', value: 'B' },
  { label: 'C — Cosmetic / minor', value: 'C' },
];

const DETECTION_OPTIONS = [
  { label: 'At customer', value: 'customer' },
  { label: 'Final inspection', value: 'final-inspection' },
  { label: 'In-process', value: 'in-process' },
  { label: 'Incoming inspection', value: 'incoming' },
];

const VERDICT_OPTIONS = ['HOLD', 'SORT & SHIP', 'SHIP WITH ACTION']
  .map((v) => ({ label: v, value: v }));

const verdictAppearance = (v) => (v === 'HOLD' ? 'removed' : v === 'SORT & SHIP' ? 'inprogress' : 'success');
const verdictMessage = (v) => (v === 'HOLD' ? 'error' : v === 'SORT & SHIP' ? 'warning' : 'success');
const verdictExplanation = (v) => ({
  HOLD: 'Do not ship suspect lots. Quarantine, sort, and get a named sign-off before release.',
  'SORT & SHIP': 'Ship only certified-good lots after 100% sorting. Attach the sorting record.',
  'SHIP WITH ACTION': 'Shipment may proceed with documented monitoring and corrective action.',
}[v] || '');
const recurrenceSourceLabel = (source) => ({
  jql: 'Live JQL search, last 90 days',
  'seed-fallback': 'Sample-data index (no matching Jira issues found yet)',
  none: 'No related issues found',
}[source] || 'No related issues found');
const fmtDate = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? String(iso || '') : d.toLocaleString();
};

const App = () => {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState(null);
  const [state, setState] = useState(null);
  const [form, setForm] = useState({
    defectType: 'crack', severity: 'S', partNumber: '', process: '',
    lots: '', qtyAffected: '', qtyShipped: '0', detectionPoint: 'final-inspection',
    supplier: '', shipmentRef: '', customer: '',
  });
  const [decision, setDecision] = useState({ verdict: 'HOLD', approver: '', rationale: '' });

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e?.value ?? e }));
  const setD = (k) => (e) => setDecision((d) => ({ ...d, [k]: e?.target ? e.target.value : e?.value ?? e }));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await invoke('getState');
        if (cancelled) return;
        // Normalize whatever came back (legacy raw-form intake, partial or
        // missing fields) so rendering below can never crash on shape.
        const s = normalizeSavedState(res?.state);
        if (s) {
          setState(s);
          if (s.intake) {
            setForm({
              defectType: s.intake.defectType,
              severity: s.intake.severity,
              partNumber: s.intake.partNumber,
              process: s.intake.process,
              lots: (Array.isArray(s.intake.lots) ? s.intake.lots : []).join(', '),
              qtyAffected: String(s.intake.qtyAffected ?? ''),
              qtyShipped: String(s.intake.qtyShipped ?? '0'),
              detectionPoint: s.intake.detectionPoint,
              supplier: s.intake.supplier,
              shipmentRef: s.intake.shipmentRef,
              customer: s.intake.customer,
            });
          }
        }
      } catch (e) {
        if (!cancelled) setError(`Could not load saved HoldPoint state: ${e?.message || e}`);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const run = async (fn, okMsg) => {
    setBusy(true); setError(null); setNotice(null);
    try {
      const res = await fn();
      if (res?.state) setState(normalizeSavedState(res.state));
      if (okMsg) setNotice(okMsg);
      return res;
    } catch (e) {
      setError(e?.message || String(e));
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <Spinner />;

  const a = state?.assessment;
  const qtyAffected = Number(form.qtyAffected);
  const qtyShipped = Number(form.qtyShipped);
  const intakeErrors = [];
  if (form.qtyAffected !== '' && (!Number.isFinite(qtyAffected) || qtyAffected < 0)) intakeErrors.push('Qty affected must be a number of 0 or more.');
  if (form.qtyShipped !== '' && (!Number.isFinite(qtyShipped) || qtyShipped < 0)) intakeErrors.push('Qty already shipped must be a number of 0 or more.');
  if (Number.isFinite(qtyAffected) && Number.isFinite(qtyShipped) && qtyShipped > qtyAffected && qtyAffected > 0) {
    intakeErrors.push('Qty already shipped is larger than qty affected — check the numbers (affected = total suspect pcs).');
  }
  const decisionReady = decision.approver.trim() && decision.rationale.trim();
  const checklist = a ? containmentChecklist(a.verdict, state.intake || {}) : [];

  return (
    <Stack space="space.200">
      <Heading as="h3">HoldPoint — ship / hold decision</Heading>
      <Text>When a defect is found: hold the shipment or let it go? Connected context in, auditable decision out. HoldPoint recommends; a named human decides.</Text>
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {notice && <SectionMessage appearance="success"><Text>{notice}</Text></SectionMessage>}
      {!a && (
        <SectionMessage appearance="info">
          <Text>No assessment yet on this issue. Fill the intake below and choose “Assess ship / hold risk”, or load the sample defects to explore with realistic data first.</Text>
        </SectionMessage>
      )}

      <Stack space="space.100">
        <Text weight="bold">1 · Incident intake</Text>
        <Label labelFor="hp-defect">Defect type</Label>
        <Select options={DEFECT_OPTIONS} value={DEFECT_OPTIONS.find((o) => o.value === form.defectType)} onChange={set('defectType')} />
        <Label labelFor="hp-severity">Severity</Label>
        <Select options={SEVERITY_OPTIONS} value={SEVERITY_OPTIONS.find((o) => o.value === form.severity)} onChange={set('severity')} />
        <Label labelFor="hp-detection">Detection point</Label>
        <Select options={DETECTION_OPTIONS} value={DETECTION_OPTIONS.find((o) => o.value === form.detectionPoint)} onChange={set('detectionPoint')} />
        <Label labelFor="hp-part">Part number</Label>
        <Textfield id="hp-part" placeholder="e.g. LS-48210" value={form.partNumber} onChange={set('partNumber')} />
        <Label labelFor="hp-process">Process / line</Label>
        <Textfield id="hp-process" placeholder="e.g. Eye forming" value={form.process} onChange={set('process')} />
        <Label labelFor="hp-lots">Suspect lots (comma separated)</Label>
        <Textfield id="hp-lots" placeholder="e.g. LS-2601, LS-2602" value={form.lots} onChange={set('lots')} />
        <Inline space="space.100">
          <Stack space="space.050">
            <Label labelFor="hp-qty-affected">Qty affected (total suspect pcs)</Label>
            <Textfield id="hp-qty-affected" type="number" min="0" placeholder="e.g. 420" value={form.qtyAffected} onChange={set('qtyAffected')} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="hp-qty-shipped">Qty already shipped</Label>
            <Textfield id="hp-qty-shipped" type="number" min="0" placeholder="0" value={form.qtyShipped} onChange={set('qtyShipped')} />
          </Stack>
        </Inline>
        <Label labelFor="hp-supplier">Supplier (if supplier-related)</Label>
        <Textfield id="hp-supplier" placeholder="Supplier name" value={form.supplier} onChange={set('supplier')} />
        <Inline space="space.100">
          <Stack space="space.050">
            <Label labelFor="hp-shipment">Shipment reference</Label>
            <Textfield id="hp-shipment" placeholder="e.g. SHP-8841" value={form.shipmentRef} onChange={set('shipmentRef')} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="hp-customer">Customer</Label>
            <Textfield id="hp-customer" placeholder="Customer / plant" value={form.customer} onChange={set('customer')} />
          </Stack>
        </Inline>
        {intakeErrors.map((e) => (
          <SectionMessage key={e} appearance="warning"><Text>{e}</Text></SectionMessage>
        ))}
        <Inline space="space.100">
          <Button appearance="primary" isDisabled={busy || intakeErrors.length > 0}
            onClick={() => run(() => invoke('assess', { intake: form }), 'Assessment saved to this issue.')}>
            Assess ship / hold risk
          </Button>
          <Button isDisabled={busy}
            onClick={async () => {
              const res = await run(() => invoke('seedDemo'));
              if (res?.alreadySeeded) {
                setNotice(`Sample defects already exist (${(res.existing || []).join(', ')}) — no duplicates created.`);
              } else if (res?.created?.length) {
                setNotice(`Seed incidents created: ${res.created.join(', ')}`);
              }
            }}>
            Load sample defects
          </Button>
        </Inline>
        <Text>Sample defects create four realistic automotive incidents in this project (once only — repeat clicks create no duplicates).</Text>
      </Stack>

      {a && (
        <Stack space="space.100">
          <Text weight="bold">2 · Assessment</Text>
          <SectionMessage appearance={verdictMessage(a.verdict)}>
            <Text weight="bold">Recommended verdict: {a.verdict} — Escape Risk {a.score}/100</Text>
            <Text>{verdictExplanation(a.verdict)}</Text>
          </SectionMessage>
          <ProgressBar value={a.score / 100} ariaLabel={`Escape Risk Score ${a.score} out of 100`} />
          <Text weight="bold">Why this score (transparent factors)</Text>
          {(a.factors || []).map((f) => (
            <Stack key={f.factor} space="space.050">
              <Text>{f.factor}: {f.points}/{f.max} — {f.reason}</Text>
              <ProgressBar value={f.max ? f.points / f.max : 0} ariaLabel={`${f.factor} ${f.points} of ${f.max} points`} />
            </Stack>
          ))}
          {(a.hardRules || []).map((r) => (
            <SectionMessage key={r} appearance="warning"><Text>Hard rule: {r}</Text></SectionMessage>
          ))}
          <Inline space="space.050" shouldWrap>
            <Text weight="bold">Blast radius:</Text>
            <Text>quarantine lots {(state.blast?.lotsToQuarantine || []).join(', ') || '—'} · shipments affected {(state.blast?.shipmentsAffected || []).join(', ') || '—'} · {state.blast?.qtyToSort ?? 0} pcs to sort</Text>
          </Inline>
          <Inline space="space.050" shouldWrap>
            <Text weight="bold">Recurrence:</Text>
            <Text>
              {(state.recurring?.issues?.length || 0) > 0
                ? `occurrence #${(state.recurring.issues.length) + 1} in 90 days — related: ${state.recurring.issues.map((i) => i.key).join(', ')}`
                : 'first occurrence in 90 days'}
              {' '}· source: {recurrenceSourceLabel(state.recurring?.source)}
            </Text>
          </Inline>
          <Inline space="space.050" shouldWrap>
            <Text weight="bold">Cost exposure estimate:</Text>
            <Text>${state.cost?.totalExposure ?? 0} (sorting ${state.cost?.sortingCost ?? 0} + expected escape ${state.cost?.expectedEscapeCost ?? 0})</Text>
          </Inline>
          {(state.cost?.assumptions || []).map((s) => <Text key={s}>* {s}</Text>)}
          <Text weight="bold">Containment checklist for {a.verdict}</Text>
          {checklist.map((step, n) => <Text key={step}>{n + 1}. {step}</Text>)}
          {state.updatedAt && <Text>Assessment saved {fmtDate(state.updatedAt)}.</Text>}
        </Stack>
      )}

      {a && (
        <Stack space="space.100">
          <Text weight="bold">3 · Decision gate — human sign-off (append-only audit log)</Text>
          <Text>Recommended: {a.verdict}. Choosing a different verdict is allowed, but the rationale must say why — the override stays visible in the audit log.</Text>
          <Label labelFor="hp-decision-verdict">Decision</Label>
          <Select options={VERDICT_OPTIONS} value={VERDICT_OPTIONS.find((o) => o.value === decision.verdict)} onChange={setD('verdict')} />
          {decision.verdict !== a.verdict && (
            <SectionMessage appearance="warning">
              <Text>This overrides the recommended verdict ({a.verdict}). Make sure the rationale explains the override for customer/auditor review.</Text>
            </SectionMessage>
          )}
          <Label labelFor="hp-approver">Approver name / role (required)</Label>
          <Textfield id="hp-approver" placeholder="e.g. QA Supervisor" value={decision.approver} onChange={setD('approver')} />
          <Label labelFor="hp-rationale">Rationale (required for audit)</Label>
          <TextArea id="hp-rationale" placeholder="Why this decision? What happens next, by when?" value={decision.rationale} onChange={setD('rationale')} />
          <Inline space="space.100">
            <Button appearance="primary" isDisabled={busy || !decisionReady}
              onClick={() => run(() => invoke('recordDecision', decision), 'Decision recorded and posted as comment.')}>
              Sign off decision
            </Button>
            <Button isDisabled={busy}
              onClick={() => run(() => invoke('publishEvidence'), 'Evidence pack posted as comment.')}>
              Publish evidence pack
            </Button>
          </Inline>
          {!decisionReady && <Text>Sign-off unlocks when approver and rationale are filled.</Text>}
          {(state.decisions || []).length > 0 && <Text weight="bold">Audit log ({state.decisions.length})</Text>}
          {(state.decisions || []).map((d, n) => (
            <Box key={n}>
              <Inline space="space.100" alignBlock="center">
                <Lozenge appearance={verdictAppearance(d.verdict)}>{d.verdict}</Lozenge>
                <Text>{fmtDate(d.decidedAt)} — by {d.approver} (risk {d.scoreAtDecision ?? '—'}/100{d.recommendedVerdict && d.recommendedVerdict !== d.verdict ? `, recommended ${d.recommendedVerdict}` : ''}): {d.rationale}</Text>
              </Inline>
            </Box>
          ))}
        </Stack>
      )}
    </Stack>
  );
};

class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null, retryCount: 0 };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <Stack space="space.100">
          <SectionMessage appearance="error">
            <Text>HoldPoint hit a display problem: {String(this.state.error?.message || this.state.error)}</Text>
          </SectionMessage>
          <Button onClick={() => this.setState((st) => ({ error: null, retryCount: st.retryCount + 1 }))}>
            Retry
          </Button>
        </Stack>
      );
    }
    return <React.Fragment key={this.state.retryCount}>{this.props.children}</React.Fragment>;
  }
}

ForgeReconciler.render(
  <React.StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </React.StrictMode>,
);
