# HoldPoint for Jira

**When a defect is found, a QA supervisor has hours to decide: hold the shipment or let it go.**

HoldPoint connects defect history, affected lots, supplier context, and cost
exposure inside Jira, then turns that connected context into an auditable
ship/hold decision — with a Rovo agent and MCP tools that can run the same
assessment anywhere.

Built for Atlassian Codegeist 2026, *Apps for Specialized Industries*
(manufacturing / automotive). Theme: **Build with context. Ship with confidence.**

## The problem

07:10 — an inspector finds a crack on a leaf spring. A truck leaves for the
customer at 09:00. In real plants this decision is made over phone calls,
WhatsApp, and spreadsheets: Which lots are suspect? Has any shipped? Is this
the third occurrence this quarter? What does an escape cost if it stops the
customer's line? Who approved shipping anyway?

Jira tracks the issue, but it does not speak QA: severity, containment, blast
radius, recurrence, escape risk. HoldPoint adds that language — and the
decision record an auditor or customer will ask for later.

## What it does

1. **Incident intake panel** on the Jira issue — defect taxonomy (automotive),
   severity S/A/B/C, part, process, lots, quantities, detection point,
   supplier, shipment, customer, plus traceability: production line,
   machine/station, area (incoming / in-process / final / outgoing), PIC who
   found the reject, and date-time detected.
2. **Blast radius** — lots to quarantine and shipments affected, merged from
   the intake and related issues.
3. **Escape Risk Score (0–100), transparent per factor** — severity, detection
   point, quantity, already-shipped, recurrence; hard rules for safety defects.
   Verdict: **HOLD / SORT & SHIP / SHIP WITH ACTION**.
4. **Cost exposure estimate** with open assumptions (sorting, freight, claim
   admin, customer line-stop) — labelled an estimate, never a black box.
5. **Recurrence context** from real JQL search over the last 90 days
   ("3rd occurrence in 90 days"), with a seed-data fallback on fresh sites.
6. **Decision gate with append-only audit log** — verdict, decision maker,
   approver sign-off, rationale, timestamp, score at decision; posted to the
   issue as a comment.
7. **STOP-CALL-WAIT (andon)** — a large colored banner shows the line state:
   RUNNING (green), CALL (QA/supervisor help requested), WAIT (production
   waiting for the QA decision, lot held), STOP (line stopped). A HOLD
   assessment/sign-off raises andon automatically by severity (S = STOP,
   A = WAIT, other HOLD = CALL); production/QA PICs can change it manually
   with name + reason, append-only. Return to RUNNING is gated: signed
   decision AND verified lot segregation. The andon label
   (`andon-stop` / `andon-wait` / `andon-call`) plus the structured event
   (`STOP_LINE_AND_QUARANTINE_LOTS` / `WAIT_FOR_QA_DECISION` /
   `CALL_QA_SUPERVISOR`, line, machine, lots) are forwarded by a Jira
   Automation webhook to the plant MES/andon-board gateway — HoldPoint does
   not claim direct machine control without that integration.
8. **Evidence pack** — one click posts a formatted decision record (intake
   with line/machine/PIC/detected-at, score factors, blast radius, cost
   assumptions, andon history, lot segregation + corrective-action
   traceability, checklist, 8D starter) for customer/auditor review.
9. **Containment & segregation subtasks** — one click turns the checklist
   (including physical segregation of suspect lots from OK parts and
   production PIC verification) into assigned Jira subtasks with due dates
   (idempotent: repeat clicks create no duplicates). The subtask issue
   type is discovered dynamically per project via createmeta — team-managed
   and localized projects name/id it differently, so nothing is hardcoded;
   if a project allows no subtasks, HoldPoint says so clearly instead of
   failing with a raw 400.
10. **Lot segregation & corrective-action traceability** — lot status
   (quarantined / segregated / sorting / released / scrapped / reworked),
   quarantine location, segregation tag, verified-by PIC + timestamp,
   corrective action with PIC + due date, effectiveness verification, final
   disposition (release / sort / rework / scrap / return to supplier), and
   an append-only lot-status history.
11. **Machine / MES automation trigger** — on assessment, sign-off, or manual
   andon change, HoldPoint labels the issue (`andon-stop` / `andon-wait` /
   `andon-call` plus verdict label), writes the structured event (andon
   state, machine action, line, machine, lots, shipments, score, decision
   maker, approver, lot status, quarantine location) to the
   `holdpoint-automation` issue property, and logs it in the panel. A Jira
   Automation rule forwards it to the plant MES/andon-board gateway webhook
   (setup below). HoldPoint never claims direct machine control until that
   integration runs — the panel shows the event as queued/logged.
12. **Active holds across issues** — every signed decision updates a
    cross-issue index, so the panel and Rovo/MCP can answer "which shipments
    are on hold today and why?" Decisions signed before andon/active-holds existed are
    synchronized automatically on panel load (andon raised, labels + event
    queued, indexed) and recorded as a system sync — never as a new
    decision; a **Sync existing decision** button retries delivery. Legacy
    issues with empty traceability can load clearly labelled sample
    traceability for demo (empty fields only, segregation verification is
    never sample-filled).
13. **Seed data in one click** — four realistic automotive incidents so judges
   can evaluate immediately after installing.

## Rovo Agent + MCP (same actions, two surfaces)

**HoldPoint Assistant** (`rovo:agent`) and **HoldPoint MCP** (`rovo:mcp`)
expose the same five actions:

- `assess-shipment-risk` — score, verdict, blast radius, cost exposure
- `find-recurring-defects` — 90-day recurrence from JQL
- `draft-containment-plan` — checklist per verdict
- `get-decision-history` — decision audit log + andon + lot segregation /
  corrective-action traceability for an issue
- `list-active-holds` — latest signed decision per issue, active HOLDs first,
  with line/machine, andon state, lot status, and quarantine location

Ask in Rovo Chat: *"Which shipments are on hold today and why?"* or
*"Where is lot LS-2601 segregated and who verified it?"* — the agent
answers from the same data the panel shows. External agents can call the same
tools via Atlassian MCP.

## How it works on the line

1. The inspector or supervisor who finds the defect records it in the panel
   — line, machine/station, area, PIC, date-time, lots, quantities.
   Detection is human today; an inspection machine/MES webhook creating the
   Jira issue is the integration path. HoldPoint is the decision layer, not
   a sensor, and never claims to detect rejects by itself.
2. HoldPoint assesses escape risk, blast radius, recurrence, and cost, and
   raises the STOP-CALL-WAIT andon state by severity so production sees the
   stopped/held lot while the line is running.
3. A named human decides and signs off. The decision + andon labels and the
   structured event are forwarded by Jira Automation to the MES/andon-board
   webhook; containment/segregation subtasks tell production exactly which
   lots are stopped, where they are quarantined, and how they stay separate
   from OK parts.
4. Lot status, corrective action, effectiveness verification, and final
   disposition are recorded append-only until release, rework, scrap, or
   return to supplier. Return to RUNNING requires the signed decision plus
   verified segregation.

## Architecture

- **Forge UI Kit** (`@forge/react`, `render: native`) issue panel — native Jira look.
- **Forge functions** (Node 24): resolver for the panel, action handlers for
  Rovo/MCP. Pure decision engine in `src/lib/engine.mjs`, unit-tested.
- **Storage:** Forge KVS (`storage:app`) — assessment + append-only decisions per issue.
- **Jira REST** via `@forge/api`: JQL recurrence search, comments (decision +
  evidence pack), seed issue creation. Scopes: `read:jira-work`,
  `write:jira-work`, `storage:app` — nothing else.
- No external database, no Forge LLM, no paid APIs, no external egress.
- **Automation:** label + issue property + event log on sign-off, forwarded
  to MES by Jira Automation (see setup). Pure helpers in
  `src/lib/automation.mjs`, unit-tested.

## Install / try it (judges)

1. Open the installation link (provided in the Devpost submission) as a site
   admin and install HoldPoint on your Jira site. Rovo must be enabled for the
   agent/MCP surfaces; the panel works without it.
2. Open any issue in a project → hexagon **View app actions** menu (top-right of the issue) → **HoldPoint**. The panel opens below the issue activity.
3. Click **Load sample defects** to create four seed incidents in the project.
4. Open the seed crack incident → **Assess ship / hold risk** → review score,
   blast radius, recurrence, cost exposure.
5. Record a decision with approver + rationale → **Sign off decision**, then
   **Publish evidence pack** to see the audit record as a comment. In
   **4 · Operations & automation**, create the containment subtasks and check
   the automation event + active holds.
6. In Rovo Chat, ask the **HoldPoint Assistant**:
   *"Assess this defect: crack, severity S, 420 pcs, final inspection"* or
   *"Get decision history for <issue key>"*.

## Develop

```bash
npm install
npm test          # decision-engine unit tests (no Atlassian account needed)
forge login       # your Atlassian email + API token
forge site provision   # free 90-day demo site with Rovo
forge deploy
forge install --demo-site
```

> Note: this app is registered under the developer's Atlassian account; if you
> fork it, run `forge register <name>` once to get your own `app.id` — never
> reuse another developer's app ID.

## MES / machine automation setup (site admin, once)

Forge apps may only call external URLs declared in the manifest, and every
plant's MES endpoint differs — so HoldPoint ships no hardcoded webhook.
Instead, connect your gateway with Jira Automation:

1. Jira settings → Automation → Create rule.
2. Trigger: **Issue updated** (or Field value changed: Labels) with condition
   label = `andon-stop` (add parallel rules for `andon-wait` / `andon-call`
   if your board distinguishes them).
3. Action: **Send web request** to your MES/andon-board gateway URL (POST,
   JSON), body from the `holdpoint-automation` issue property (andon state,
   machine action, production line, machine/station, area, reported-by PIC,
   detected-at, lots, shipments, quantities, score, decision maker,
   approver, lot status, quarantine location, segregation tag, disposition,
   timestamp).
4. Test with a signed HOLD decision; the gateway acknowledges by its own
   process. Until the rule exists, events stay visibly queued in the panel.

## Honest scope

- Cost figures are **estimates with stated assumptions**, meant to be replaced
  with plant/customer numbers — HoldPoint makes the trade-off visible, it does
  not price your claim.
- Blast radius is only as complete as the lots/shipments entered or found in
  related issues; it does not read your ERP.
- A human approver signs every decision. HoldPoint recommends; people decide.
- Detection is recorded by the inspector/supervisor who found the defect;
  automatic detection needs an MES/inspection-machine integration creating
  the issue. The andon trigger reaches physical boards/machines only through
  the Jira Automation webhook you configure.

## Why this exists

Designed from 10+ years of automotive QA supervision in Indonesia, where the
ship/hold call is the most expensive decision of the morning — and the least
documented. HoldPoint gives it context, a score you can argue with, and a
record you can defend.

## Privacy & license

- [Privacy Policy](PRIVACY.md) — what the app stores in Forge storage, and what it never does (no external egress, no analytics).
- [MIT License](LICENSE)
