# HoldPoint for Jira — Privacy Policy

_Last updated: 12 December 2026_

HoldPoint is a Forge app for Jira that helps manufacturing quality teams
record auditable ship/hold decisions for defect incidents. This policy
describes exactly what data the app stores and why. It is written to match
the app's actual code.

## Data the app stores

All app data is stored in **Forge app storage (KVS)** inside Atlassian's
platform, under the `storage:app` scope, on the Jira site where the app is
installed. The app has no external database and sends no data to any server
operated by the developer.

Per Jira issue where HoldPoint is used, the app stores:

- **Incident intake** entered by the user in the HoldPoint panel: defect
  type, severity, part number, process/line, lot numbers, quantities,
  detection point, supplier name, shipment reference, and customer name.
- **Assessment results** calculated by the app: Escape Risk Score and its
  per-factor breakdown, recommended verdict, blast radius (affected lots and
  shipments), cost-exposure estimate, and recurrence context (related issue
  keys found by JQL search).
- **Decision audit log** (append-only): for each recorded decision — the
  verdict, the **approver name/role as typed by the user**, the rationale,
  the timestamp, the risk score at decision time, and the **Atlassian
  accountId** of the user who recorded the decision.

The app also stores a **seed-data index**: the keys, summaries, and intake
values of the sample defect issues it creates when a user clicks
"Load sample defects", so repeated clicks do not create duplicates.

## Data written to Jira

With the `write:jira-work` scope, the app posts decision records and
evidence packs as **comments on the issue**, and creates the sample defect
issues described above. These are ordinary Jira content on your site,
visible to anyone who can view the issue, and governed by your site's
permissions.

## What the app does not do

- **No external egress.** The app makes no calls to any third-party or
  developer-operated service. Its only API calls are to Jira itself
  (JQL search, comments, issue creation) via the Forge platform.
- **No analytics, tracking, or advertising.** The app collects no usage
  telemetry and sets no cookies.
- **No sale or sharing.** Data stored by the app is never sold, rented, or
  shared with third parties. The developer does not receive or access your
  site's data.
- **Rovo/MCP actions** return the same stored assessment and decision data
  to the user or agent invoking them within your Atlassian site; they do
  not export data elsewhere.

## Purpose

Stored data is used only to display the assessment and audit history in the
HoldPoint panel, to answer HoldPoint Assistant / MCP tool calls, and to
produce the evidence pack comment — i.e., to keep the ship/hold decision
record available for the quality team, customers, and auditors.

## Retention and deletion

Data is retained in Forge app storage for as long as the app remains
installed on the site. Uninstalling the app removes its access; Forge app
storage for an uninstalled app is deleted by Atlassian in line with the
Forge platform's data-retention behavior. Decision and evidence-pack
comments remain as Jira issue content until a site administrator deletes
them through Jira.

To request deletion of specific data, or with any privacy question, contact
the developer at **agungwidodo42@gmail.com**.

## Contact

Agung Widodo — agungwidodo42@gmail.com
