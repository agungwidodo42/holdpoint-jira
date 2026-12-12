import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Badge, Box, Button, Heading, Inline, Label, Lozenge, ProgressBar, SectionMessage, Tag,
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

const AREA_OPTIONS = [
  { label: 'Incoming inspection', value: 'incoming' },
  { label: 'In-process / production line', value: 'in-process' },
  { label: 'Final inspection', value: 'final' },
  { label: 'Outgoing / warehouse before shipment', value: 'outgoing' },
];
const LOT_STATUS_OPTIONS = [
  { label: 'Quarantined — held, awaiting decision/sorting', value: 'quarantined' },
  { label: 'Segregated — physically separated from OK parts', value: 'segregated' },
  { label: 'Sorting — 100% sort in progress', value: 'sorting' },
  { label: 'Released — certified OK', value: 'released' },
  { label: 'Scrapped — destroyed/disposed', value: 'scrapped' },
  { label: 'Reworked — repaired and re-inspected', value: 'reworked' },
];
const DISPOSITION_OPTIONS = [
  { label: 'Pending disposition', value: 'pending' },
  { label: 'Release', value: 'release' },
  { label: 'Sort (100%)', value: 'sort' },
  { label: 'Rework', value: 'rework' },
  { label: 'Scrap', value: 'scrap' },
  { label: 'Return to supplier', value: 'return-to-supplier' },
];
const EFFECTIVENESS_OPTIONS = [
  { label: 'Pending verification', value: 'pending' },
  { label: 'Verified effective', value: 'effective' },
  { label: 'Verified NOT effective — reopen', value: 'not-effective' },
];
const lotStatusLabel = (v) => LOT_STATUS_OPTIONS.find((o) => o.value === v)?.label || v || 'quarantined';
const ANDON_META = {
  STOP: { appearance: 'error', lozenge: 'removed', title: 'STOP — line stopped', text: 'STOP-CALL-WAIT: line stopped. Quarantine suspect lots; do not load shipment.' },
  WAIT: { appearance: 'warning', lozenge: 'inprogress', title: 'WAIT — waiting for QA decision', text: 'STOP-CALL-WAIT: production waits for the ship/hold decision; suspect lot is held and segregated.' },
  CALL: { appearance: 'warning', lozenge: 'inprogress', title: 'CALL — QA/supervisor help requested', text: 'STOP-CALL-WAIT: help requested from QA/supervisor while production is running.' },
  RUNNING: { appearance: 'success', lozenge: 'success', title: 'RUNNING — normal production', text: 'STOP-CALL-WAIT: line running normally. A HOLD assessment raises CALL/WAIT/STOP automatically by severity.' },
};
const nowLocalInput = () => {
  const d = new Date();
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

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
    productionLine: '', machineStation: '', area: 'final',
    reportedBy: '', detectedAt: nowLocalInput(),
  });
  const [decision, setDecision] = useState({ verdict: 'HOLD', decisionMaker: '', approver: '', rationale: '' });
  const [trace, setTrace] = useState({
    lotStatus: 'quarantined', quarantineLocation: '', segregationTag: '',
    segregationVerifiedBy: '', correctiveAction: '', correctivePic: '',
    correctiveDueDate: '', effectiveness: 'pending', correctiveVerifiedBy: '',
    disposition: 'pending', changedBy: '', note: '',
  });
  const syncTrace = (st) => {
    const t = st?.traceability;
    if (!t) return;
    setTrace((prev) => ({
      ...prev,
      lotStatus: t.lotStatus, quarantineLocation: t.quarantineLocation,
      segregationTag: t.segregationTag, segregationVerifiedBy: t.segregationVerifiedBy,
      correctiveAction: t.correctiveAction?.action || '',
      correctivePic: t.correctiveAction?.pic || '',
      correctiveDueDate: t.correctiveAction?.dueDate || '',
      effectiveness: t.correctiveAction?.effectiveness || 'pending',
      correctiveVerifiedBy: t.correctiveAction?.verifiedBy || '',
      disposition: t.correctiveAction?.disposition || 'pending',
    }));
  };
  const [activeHolds, setActiveHolds] = useState(null);
  const [andonForm, setAndonForm] = useState({ changedBy: '', reason: '' });
  const setA = (k) => (e) => setAndonForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e?.value ?? e }));

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e?.target ? e.target.value : e?.value ?? e }));
  const setD = (k) => (e) => setDecision((d) => ({ ...d, [k]: e?.target ? e.target.value : e?.value ?? e }));
  const setT = (k) => (e) => setTrace((t) => ({ ...t, [k]: e?.target ? e.target.value : e?.value ?? e }));

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await invoke('getState');
        if (cancelled) return;
        // Normalize whatever came back (legacy raw-form intake, partial or
        // missing fields) so rendering below can never crash on shape.
        const s = normalizeSavedState(res?.state);
        if (res?.sync?.performed) {
          setNotice(`Existing signed decision synced automatically: ${(res.sync.actions || []).join('; ')}. No new decision was created.`);
        }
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
              productionLine: s.intake.productionLine || '',
              machineStation: s.intake.machineStation || '',
              area: s.intake.area || 'final',
              reportedBy: s.intake.reportedBy || '',
              detectedAt: s.intake.detectedAt ? s.intake.detectedAt.slice(0, 16) : nowLocalInput(),
            });
            syncTrace(s);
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
      if (res?.state) {
        const normalized = normalizeSavedState(res.state);
        setState(normalized);
        syncTrace(normalized);
      }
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
  const checklist = a ? containmentChecklist(a.verdict, state.intake || {}, state.traceability) : [];

  return (
    <Stack space="space.200">
      <Box xcss={{ padding: 'space.200', backgroundColor: 'color.background.neutral', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
        <Stack space="space.100">
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Heading as="h3">HoldPoint</Heading>
            <Lozenge appearance="inprogress">Ship / hold decision</Lozenge>
            {a && <Lozenge appearance={verdictAppearance(a.verdict)}>{a.verdict} · {a.score}/100</Lozenge>}
          </Inline>
          <Text>When a defect is found: hold the shipment or let it go? Connected context in, auditable decision out. HoldPoint recommends; a named human decides.</Text>
          {a && (
            <Inline space="space.100" shouldWrap>
              <Tag text={`Lots: ${(state.blast?.lotsToQuarantine || []).join(', ') || '—'}`} />
              <Tag text={`${state.blast?.qtyToSort ?? 0} pcs to sort`} />
              <Tag text={`Exposure $${state.cost?.totalExposure ?? 0}`} />
              <Tag text={`${(state.subtasks || []).length} containment subtasks`} />
              <Tag text={`Lot: ${state.traceability?.lotStatus || 'quarantined'}`} />
              {state.intake?.productionLine && <Tag text={`${state.intake.productionLine} · ${state.intake.machineStation || '—'}`} />}
            </Inline>
          )}
        </Stack>
      </Box>
      {(() => {
        const andonState = state?.andon?.state || 'RUNNING';
        const meta = ANDON_META[andonState] || ANDON_META.RUNNING;
        const canRun = (state?.decisions || []).length > 0 && Boolean(state?.traceability?.segregationVerifiedBy);
        return (
          <SectionMessage appearance={meta.appearance}>
            <Stack space="space.100">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Heading as="h2">ANDON · {meta.title}</Heading>
                <Lozenge appearance={meta.lozenge}>{andonState}</Lozenge>
              </Inline>
              <Text>{meta.text}</Text>
              <Text>
                {state?.intake?.productionLine || 'Line —'} · {state?.intake?.machineStation || 'Machine/station —'}
                {state?.andon?.changedAt ? ` · since ${fmtDate(state.andon.changedAt)} by ${state.andon.changedBy || '—'}` : ''}
                {state?.andon?.reason ? ` · ${state.andon.reason}` : ''}
              </Text>
              <Text>Physical trigger: andon label + structured event are forwarded by a Jira Automation webhook to the MES/andon-board gateway. HoldPoint does not directly control the machine without that integration.</Text>
              <Inline space="space.100">
                <Stack space="space.050">
                  <Label labelFor="hp-andon-by">PIC changing andon (required)</Label>
                  <Textfield id="hp-andon-by" placeholder="e.g. Production PIC — Dedi" value={andonForm.changedBy} onChange={setA('changedBy')} />
                </Stack>
                <Stack space="space.050">
                  <Label labelFor="hp-andon-reason">Reason (required)</Label>
                  <Textfield id="hp-andon-reason" placeholder="Why is the line state changing?" value={andonForm.reason} onChange={setA('reason')} />
                </Stack>
              </Inline>
              <Inline space="space.100" shouldWrap>
                {['CALL', 'WAIT', 'STOP'].map((target) => (
                  <Button key={target} appearance={target === 'STOP' ? 'danger' : 'default'}
                    isDisabled={busy || !andonForm.changedBy.trim() || !andonForm.reason.trim() || andonState === target}
                    onClick={() => run(() => invoke('updateAndon', { state: target, ...andonForm }), `Andon set to ${target}; trigger queued for Jira Automation webhook.`)}>
                    {target}
                  </Button>
                ))}
                <Button appearance="primary"
                  isDisabled={busy || !andonForm.changedBy.trim() || !andonForm.reason.trim() || andonState === 'RUNNING' || !canRun}
                  onClick={() => run(() => invoke('updateAndon', { state: 'RUNNING', ...andonForm }), 'Andon returned to RUNNING.')}>
                  Return to RUNNING
                </Button>
              </Inline>
              {andonState !== 'RUNNING' && !canRun && (
                <Text>Return to RUNNING unlocks only after a signed decision AND production PIC segregation verification (section 5).</Text>
              )}
              {(state?.andon?.history || []).length > 0 && (
                <Text>Andon history: {state.andon.history.map((h) => `${h.state} ${fmtDate(h.changedAt)} by ${h.changedBy}`).join(' → ')}</Text>
              )}
            </Stack>
          </SectionMessage>
        );
      })()}
      {error && <SectionMessage appearance="error"><Text>{error}</Text></SectionMessage>}
      {notice && <SectionMessage appearance="success"><Text>{notice}</Text></SectionMessage>}
      {!a && (
        <SectionMessage appearance="info">
          <Text>No assessment yet on this issue. Fill the intake below and choose “Assess ship / hold risk”, or load the sample defects to explore with realistic data first.</Text>
        </SectionMessage>
      )}

      <Box xcss={{ padding: 'space.150', backgroundColor: 'color.background.neutral.subtle', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
        <Stack space="space.050">
          <Text weight="bold">How it works on the line</Text>
          <Text>1. The inspector or supervisor who finds the defect records it here — line, machine/station, area, PIC, date-time, lots, quantities. Detection is human (or a future MES/inspection-machine webhook creating the issue); HoldPoint is not a sensor and never claims to detect rejects by itself.</Text>
          <Text>2. HoldPoint assesses escape risk, blast radius, recurrence, and cost, then recommends HOLD / SORT & SHIP / SHIP WITH ACTION.</Text>
          <Text>3. A named human decides and signs off. The decision labels the issue and queues a structured event that Jira Automation forwards to the plant MES/machine webhook, while the STOP-CALL-WAIT andon banner, containment + segregation subtasks tell production exactly which lots are stopped, where they are quarantined, and how they stay separate from OK parts. A HOLD assessment raises andon automatically: severity S = STOP, A = WAIT, other HOLD = CALL.</Text>
          <Text>4. Lot status, corrective action, effectiveness verification, and final disposition are recorded append-only until release, rework, scrap, or return to supplier.</Text>
        </Stack>
      </Box>

      <Stack space="space.100">
        <Text weight="bold">1 · Incident intake — where, who, when</Text>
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
        <Inline space="space.100">
          <Stack space="space.050">
            <Label labelFor="hp-line">Production line</Label>
            <Textfield id="hp-line" placeholder="e.g. Leaf Spring Line 2" value={form.productionLine} onChange={set('productionLine')} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="hp-machine">Machine / station</Label>
            <Textfield id="hp-machine" placeholder="e.g. Eye forming press EF-03" value={form.machineStation} onChange={set('machineStation')} />
          </Stack>
        </Inline>
        <Label labelFor="hp-area">Area where reject was found</Label>
        <Select options={AREA_OPTIONS} value={AREA_OPTIONS.find((o) => o.value === form.area)} onChange={set('area')} />
        <Inline space="space.100">
          <Stack space="space.050">
            <Label labelFor="hp-reported-by">PIC who found / reported the defect</Label>
            <Textfield id="hp-reported-by" placeholder="e.g. Final inspector — Rina (QC)" value={form.reportedBy} onChange={set('reportedBy')} />
          </Stack>
          <Stack space="space.050">
            <Label labelFor="hp-detected-at">Date-time reject detected</Label>
            <Textfield id="hp-detected-at" type="datetime-local" value={form.detectedAt} onChange={set('detectedAt')} />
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
          <Inline space="space.050" shouldWrap>
            <Text weight="bold">Traceability:</Text>
            <Text>line {state.intake?.productionLine || '—'} · machine/station {state.intake?.machineStation || '—'} · area {state.intake?.area || '—'} · found by {state.intake?.reportedBy || '—'} at {state.intake?.detectedAt ? fmtDate(state.intake.detectedAt) : '—'} · lot status {state.traceability?.lotStatus || 'quarantined'} · quarantine {state.traceability?.quarantineLocation || '—'} · tag {state.traceability?.segregationTag || '—'}</Text>
          </Inline>
          <Text weight="bold">Containment & segregation checklist for {a.verdict}</Text>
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
          <Label labelFor="hp-decision-maker">Decision maker name / role (if different from approver)</Label>
          <Textfield id="hp-decision-maker" placeholder="e.g. QA Supervisor (defaults to approver)" value={decision.decisionMaker} onChange={setD('decisionMaker')} />
          <Label labelFor="hp-approver">Approver sign-off name / role (required)</Label>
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
                <Text>{fmtDate(d.decidedAt)} — decided by {d.decisionMaker || d.approver}, approved by {d.approver} (risk {d.scoreAtDecision ?? '—'}/100{d.recommendedVerdict && d.recommendedVerdict !== d.verdict ? `, recommended ${d.recommendedVerdict}` : ''}): {d.rationale}</Text>
              </Inline>
            </Box>
          ))}
        </Stack>
      )}
      {a && (
        <Stack space="space.100">
          <Text weight="bold">4 · Operations & automation</Text>
          <Box xcss={{ padding: 'space.150', backgroundColor: 'color.background.neutral.subtle', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
            <Stack space="space.100">
              <Inline space="space.100" alignBlock="center" shouldWrap>
                <Text weight="bold">Containment work</Text>
                <Badge>{(state.subtasks || []).length}</Badge>
              </Inline>
              <Text>Turn the checklist into assigned Jira subtasks with due dates. Repeat clicks never create duplicates.</Text>
              <Button appearance="primary" isDisabled={busy}
                onClick={async () => {
                  const res = await run(() => invoke('createContainmentSubtasks'));
                  if (res?.alreadyCreated) setNotice('Containment subtasks already exist — no duplicates created.');
                  else if (res?.created?.length) setNotice(`Containment subtasks created: ${res.created.join(', ')}`);
                }}>
                Create containment subtasks
              </Button>
              {(state.subtasks || []).map((t) => (
                <Inline key={t.key} space="space.100" alignBlock="center" shouldWrap>
                  <Lozenge appearance="inprogress">{t.key}</Lozenge>
                  <Text>{t.step}{t.dueDate ? ` · due ${t.dueDate}` : ''}</Text>
                </Inline>
              ))}
            </Stack>
          </Box>
          <Box xcss={{ padding: 'space.150', backgroundColor: 'color.background.neutral.subtle', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
            <Stack space="space.100">
              <Text weight="bold">Machine / MES automation trigger</Text>
              {(state.automationEvents || []).length === 0 && (
                <Text>No automation event yet. When a decision is signed off, HoldPoint labels this issue (andon-stop / andon-wait / andon-call plus holdpoint-hold / holdpoint-sort / holdpoint-ship), writes the structured event to the holdpoint-automation issue property, and logs it here for a Jira Automation rule to forward to your MES/andon-board gateway webhook.</Text>
              )}
              {(state.automationEvents || []).slice(-3).map((e) => (
                <Stack key={e.eventId} space="space.050">
                  <Inline space="space.100" alignBlock="center" shouldWrap>
                    <Lozenge appearance={verdictAppearance(e.verdict)}>{e.verdict}</Lozenge>
                    <Text weight="bold">{e.machineAction}</Text>
                    {e.andonState && <Tag text={`Andon ${e.andonState}`} />}
                    <Tag text={e.delivery?.status || 'logged'} />
                  </Inline>
                  <Text>Lots {(e.lots || []).join(', ') || '—'} · shipments {(e.shipmentsAffected || []).join(', ') || '—'} · {fmtDate(e.decidedAt)}</Text>
                </Stack>
              ))}
              {(state.decisions || []).length > 0 && (
                <Button isDisabled={busy}
                  onClick={async () => {
                    const res = await run(() => invoke('syncExistingDecision'));
                    if (res?.message) setNotice(res.message);
                  }}>
                  Sync existing decision
                </Button>
              )}
              <Text>Decisions signed before andon/active-holds existed are synced automatically on panel load (andon raised, labels + event queued, indexed for active holds) and recorded as a system sync — never as a new decision. Use the button to retry label/event delivery.</Text>
              <Text>Setup (site admin, once): Jira Automation → trigger “Issue updated” with label andon-stop (and andon-wait / andon-call) → action “Send web request” to your MES/andon-board webhook, body from the holdpoint-automation issue property (andonState, machineAction, line, machine, lots). HoldPoint never claims direct machine control until that integration runs.</Text>
            </Stack>
          </Box>
          <Box xcss={{ padding: 'space.150', backgroundColor: 'color.background.neutral.subtle', borderRadius: 'border.radius.200', borderWidth: 'border.width', borderStyle: 'solid', borderColor: 'color.border' }}>
            <Stack space="space.100">
              <Text weight="bold">Active holds across issues</Text>
              <Button isDisabled={busy}
                onClick={async () => {
                  const res = await run(() => invoke('getActiveHolds', { verdict: 'HOLD', limit: 20 }));
                  if (res) setActiveHolds(res);
                }}>
                Show active holds
              </Button>
              {activeHolds && (
                <Stack space="space.050">
                  <Text>{activeHolds.count} active HOLD decision(s) · {activeHolds.countsByVerdict?.['SORT & SHIP'] ?? 0} sort & ship · {activeHolds.countsByVerdict?.['SHIP WITH ACTION'] ?? 0} ship with action</Text>
                  {(activeHolds.holds || []).map((h) => (
                    <Text key={h.issueKey}>{h.issueKey} — {h.partNumber || h.defectType} · {h.productionLine || '—'}/{h.machineStation || '—'} · lots {(h.lots || []).join(', ') || '—'} ({h.lotStatus || 'quarantined'} @ {h.quarantineLocation || '—'}) · andon {h.andonState || '—'} · risk {h.score ?? '—'}/100 · decided by {h.decisionMaker || h.approver}, approved by {h.approver}, {fmtDate(h.decidedAt)}</Text>
                  ))}
                  {activeHolds.count === 0 && <Text>No active holds recorded yet. Sign off a HOLD decision and it will appear here and in Rovo/MCP “list active holds”.</Text>}
                </Stack>
              )}
            </Stack>
          </Box>
        </Stack>
      )}
      {a && (
        <Stack space="space.100">
          <Text weight="bold">5 · Lot segregation & corrective-action traceability</Text>
          <Text>Suspect lots must be physically identified and kept apart from OK parts. Every status change below is appended to the audit history — never edited or deleted.</Text>
          {state.traceability?.sampleData && (
            <SectionMessage appearance="warning">
              <Text>Sample traceability (demo data) is loaded on this issue. Values marked (sample) are for evaluation only — replace them with real plant records. Segregation verification was not sample-filled.</Text>
            </SectionMessage>
          )}
          {(!state.intake?.productionLine || !state.intake?.machineStation || !state.traceability?.quarantineLocation || !state.traceability?.segregationTag) && (
            <Inline space="space.100" alignBlock="center" shouldWrap>
              <Button isDisabled={busy}
                onClick={async () => {
                  const res = await run(() => invoke('loadSampleTraceability'));
                  if (res?.message) setNotice(res.message);
                  if (res?.state?.intake) {
                    const i = res.state.intake;
                    setForm((f) => ({
                      ...f,
                      productionLine: i.productionLine || f.productionLine,
                      machineStation: i.machineStation || f.machineStation,
                      reportedBy: i.reportedBy || f.reportedBy,
                      detectedAt: i.detectedAt ? i.detectedAt.slice(0, 16) : f.detectedAt,
                    }));
                  }
                }}>
                Load sample traceability (demo data)
              </Button>
              <Text>Fills only empty line/machine/PIC/quarantine/tag fields with clearly labelled sample values for demo. Real records are never overwritten.</Text>
            </Inline>
          )}
          <Inline space="space.100" alignBlock="center" shouldWrap>
            <Lozenge appearance={state.traceability?.lotStatus === 'released' ? 'success' : 'inprogress'}>{lotStatusLabel(state.traceability?.lotStatus)}</Lozenge>
            <Tag text={`Quarantine: ${state.traceability?.quarantineLocation || '—'}`} />
            <Tag text={`Tag: ${state.traceability?.segregationTag || '—'}`} />
            <Tag text={`Disposition: ${state.traceability?.correctiveAction?.disposition || 'pending'}`} />
          </Inline>
          <Label labelFor="hp-lot-status">Lot status</Label>
          <Select options={LOT_STATUS_OPTIONS} value={LOT_STATUS_OPTIONS.find((o) => o.value === trace.lotStatus)} onChange={setT('lotStatus')} />
          <Inline space="space.100">
            <Stack space="space.050">
              <Label labelFor="hp-quarantine-location">Quarantine location</Label>
              <Textfield id="hp-quarantine-location" placeholder="e.g. Quarantine Cage Q-2, Rack A" value={trace.quarantineLocation} onChange={setT('quarantineLocation')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="hp-segregation-tag">Segregation tag / marking</Label>
              <Textfield id="hp-segregation-tag" placeholder="e.g. Red HOLD tag HP-2601" value={trace.segregationTag} onChange={setT('segregationTag')} />
            </Stack>
          </Inline>
          <Label labelFor="hp-segregation-verified-by">Segregation verified by (production PIC)</Label>
          <Textfield id="hp-segregation-verified-by" placeholder="Name/role who checked count, tag, and location on the floor" value={trace.segregationVerifiedBy} onChange={setT('segregationVerifiedBy')} />
          {state.traceability?.segregationVerifiedAt && <Text>Segregation verified {fmtDate(state.traceability.segregationVerifiedAt)} by {state.traceability.segregationVerifiedBy}.</Text>}
          <Label labelFor="hp-corrective-action">Corrective action</Label>
          <TextArea id="hp-corrective-action" placeholder="What repair/prevention will be done?" value={trace.correctiveAction} onChange={setT('correctiveAction')} />
          <Inline space="space.100">
            <Stack space="space.050">
              <Label labelFor="hp-corrective-pic">Corrective-action PIC</Label>
              <Textfield id="hp-corrective-pic" placeholder="Owner name/role" value={trace.correctivePic} onChange={setT('correctivePic')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="hp-corrective-due">Due date (YYYY-MM-DD)</Label>
              <Textfield id="hp-corrective-due" placeholder="2026-12-13" value={trace.correctiveDueDate} onChange={setT('correctiveDueDate')} />
            </Stack>
          </Inline>
          <Label labelFor="hp-effectiveness">Effectiveness verification</Label>
          <Select options={EFFECTIVENESS_OPTIONS} value={EFFECTIVENESS_OPTIONS.find((o) => o.value === trace.effectiveness)} onChange={setT('effectiveness')} />
          <Label labelFor="hp-corrective-verified-by">Effectiveness verified by</Label>
          <Textfield id="hp-corrective-verified-by" placeholder="Name/role" value={trace.correctiveVerifiedBy} onChange={setT('correctiveVerifiedBy')} />
          <Label labelFor="hp-disposition">Final lot disposition after repair</Label>
          <Select options={DISPOSITION_OPTIONS} value={DISPOSITION_OPTIONS.find((o) => o.value === trace.disposition)} onChange={setT('disposition')} />
          <Inline space="space.100">
            <Stack space="space.050">
              <Label labelFor="hp-trace-changed-by">Your name / role (required for audit)</Label>
              <Textfield id="hp-trace-changed-by" placeholder="e.g. Production PIC — Dedi" value={trace.changedBy} onChange={setT('changedBy')} />
            </Stack>
            <Stack space="space.050">
              <Label labelFor="hp-trace-note">Change note</Label>
              <Textfield id="hp-trace-note" placeholder="e.g. Count verified, separate pallet, ERP blocked" value={trace.note} onChange={setT('note')} />
            </Stack>
          </Inline>
          <Button appearance="primary" isDisabled={busy || !trace.changedBy.trim()}
            onClick={() => run(() => invoke('updateTraceability', {
              changedBy: trace.changedBy,
              note: trace.note,
              traceability: {
                lotStatus: trace.lotStatus,
                quarantineLocation: trace.quarantineLocation,
                segregationTag: trace.segregationTag,
                segregationVerifiedBy: trace.segregationVerifiedBy,
                correctiveAction: {
                  action: trace.correctiveAction, pic: trace.correctivePic,
                  dueDate: trace.correctiveDueDate, effectiveness: trace.effectiveness,
                  verifiedBy: trace.correctiveVerifiedBy, disposition: trace.disposition,
                },
              },
            }), 'Traceability updated and posted as comment.')}>
            Save traceability update
          </Button>
          {!trace.changedBy.trim() && <Text>Enter your name/role to unlock the traceability update.</Text>}
          {(state.traceability?.lotStatusHistory || []).length > 0 && (
            <Text weight="bold">Lot status history (append-only, {state.traceability.lotStatusHistory.length})</Text>
          )}
          {(state.traceability?.lotStatusHistory || []).map((h, n) => (
            <Text key={n}>{fmtDate(h.changedAt)} — {h.status} by {h.changedBy} · location {h.location || '—'} · tag {h.tag || '—'} · disposition {h.disposition}{h.note ? ` · ${h.note}` : ''}</Text>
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
