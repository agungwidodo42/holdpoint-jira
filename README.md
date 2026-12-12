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
   severity S/A/B/C, part, process/line, lots, quantities, detection point,
   supplier, shipment, customer.
2. **Blast radius** — lots to quarantine and shipments affected, merged from
   the intake and related issues.
3. **Escape Risk Score (0–100), transparent per factor** — severity, detection
   point, quantity, already-shipped, recurrence; hard rules for safety defects.
   Verdict: **HOLD / SORT & SHIP / SHIP WITH ACTION**.
4. **Cost exposure estimate** with open assumptions (sorting, freight, claim
   admin, customer line-stop) — labelled an estimate, never a black box.
5. **Recurrence context** from real JQL search over the last 90 days
   ("3rd occurrence in 90 days"), with a seed-data fallback on fresh sites.
6. **Decision gate with append-only audit log** — verdict, approver, rationale,
   timestamp, score at decision; posted to the issue as a comment.
7. **Evidence pack** — one click posts a formatted decision record (intake,
   score factors, blast radius, cost assumptions, containment checklist, 8D
   starter) for customer/auditor review.
8. **Seed data in one click** — four realistic automotive incidents so judges
   can evaluate immediately after installing.

## Rovo Agent + MCP (same actions, two surfaces)

**HoldPoint Assistant** (`rovo:agent`) and **HoldPoint MCP** (`rovo:mcp`)
expose the same four actions:

- `assess-shipment-risk` — score, verdict, blast radius, cost exposure
- `find-recurring-defects` — 90-day recurrence from JQL
- `draft-containment-plan` — checklist per verdict
- `get-decision-history` — the audit log for an issue

Ask in Rovo Chat: *"Which shipments are on hold today and why?"* — the agent
answers from the same data the panel shows. External agents can call the same
tools via Atlassian MCP.

## Architecture

- **Forge UI Kit** (`@forge/react`, `render: native`) issue panel — native Jira look.
- **Forge functions** (Node 24): resolver for the panel, action handlers for
  Rovo/MCP. Pure decision engine in `src/lib/engine.mjs`, unit-tested.
- **Storage:** Forge KVS (`storage:app`) — assessment + append-only decisions per issue.
- **Jira REST** via `@forge/api`: JQL recurrence search, comments (decision +
  evidence pack), seed issue creation. Scopes: `read:jira-work`,
  `write:jira-work`, `storage:app` — nothing else.
- No external database, no Forge LLM, no paid APIs.

## Install / try it (judges)

1. Open the installation link (provided in the Devpost submission) as a site
   admin and install HoldPoint on your Jira site. Rovo must be enabled for the
   agent/MCP surfaces; the panel works without it.
2. Open any issue in a project → hexagon **View app actions** menu (top-right of the issue) → **HoldPoint**. The panel opens below the issue activity.
3. Click **Load sample defects** to create four seed incidents in the project.
4. Open the seed crack incident → **Assess ship / hold risk** → review score,
   blast radius, recurrence, cost exposure.
5. Record a decision with approver + rationale → **Sign off decision**, then
   **Publish evidence pack** to see the audit record as a comment.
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

## Honest scope

- Cost figures are **estimates with stated assumptions**, meant to be replaced
  with plant/customer numbers — HoldPoint makes the trade-off visible, it does
  not price your claim.
- Blast radius is only as complete as the lots/shipments entered or found in
  related issues; it does not read your ERP.
- A human approver signs every decision. HoldPoint recommends; people decide.

## Why this exists

Designed from 10+ years of automotive QA supervision in Indonesia, where the
ship/hold call is the most expensive decision of the morning — and the least
documented. HoldPoint gives it context, a score you can argue with, and a
record you can defend.

## Privacy & license

- [Privacy Policy](PRIVACY.md) — what the app stores in Forge storage, and what it never does (no external egress, no analytics).
- [MIT License](LICENSE)
