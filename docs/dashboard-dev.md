# Dashboard: developer notes

How the dashboard is built and tested. The owner guide is [dashboard.md](dashboard.md).

## Look, layout and workflow charts

The owner dashboard uses a small set of locally owned Radix-based components
(`dashboard/ui`), Tailwind semantic colour tokens, Lucide, and Recharts, with no
page stylesheet. Appearance follows the system by default; Light, Dark, or Match device
is persisted locally (`dashboard/lib/theme.ts`), chosen from the sidebar or Settings › General. The sidebar lists each page's tabs under it (from
`dashboard/lib/page-tabs.ts`, which the pages read too); the open page's tabs show,
and the chevron beside a page shows or hides its tabs, remembered locally. The
desktop sidebar collapses to icons, and below 1024px navigation opens in a
keyboard-accessible drawer. Refresh updates data without remounting
the page. Hermes keeps its native interface and integration link.

Background work retains global running, waiting, failed, last confirmed success and
unpublished backlog totals, independent of table pagination and chart filters.
Workflow history is paginated; its details drawer holds receipts, publication,
revision-aware retry/cancel, and source links. A task's recorded reason shows
there under **Waiting for** while the task is open, and under **Note** once it
completed, failed, was skipped, cancelled or denied. Status combines words,
icons and color. Stale worker observations are uncertainty, not proof of a failed service.

Owner-authenticated `GET /api/nocheh/workflows/metrics?range=24h|7d&family=…`
(and the legacy `/api/plugins/nocheh` alias) proxies `/v1/workflows/metrics`.
The default 24-hour range uses hourly UTC buckets; seven days uses six-hour
UTC buckets. The response includes `from`, `to`, `observed_at`, `bucket_seconds`,
`range`, `family`, and bounded `buckets`. Each bucket includes `start`, `end`,
`admitted`, `completed`, `terminal_failed`, `completion_samples`,
`completion_ms_p50`, and `completion_ms_p95`. A rolling window can have a partial
first and last bucket (at most 25 or 29); start is inclusive and end exclusive.
The browser explicitly labels its display timezone.

Admissions use registry creation time. Confirmed completed/failed registry
outcomes use confirmation update time; domain completion alone is excluded.
Registry identity prevents repeated requests or retries from double counting.
Completion duration is admission to confirmed completion, including waits and
retries. It can exceed the selected chart window. Invalid negative durations
have no sample; empty duration buckets are null, not zero. Reconciled outcomes
can move between buckets because the registry is not a historical transition log.

Current status refreshes every ten seconds, aggregates every sixty seconds, and
manual Refresh updates both. Failed refreshes retain successful observations
with a stale warning. Unavailable counts are not shown as zero. Chart legends,
keyboard tooltips and Show as a table provide alternative inspection paths.
Current workload-by-family uses health counts, never historical queue depth.
Workflow summary values and label icons use blue for running, amber for waiting
and backlog, red for failures, and green for a recorded confirmed completion.
Missing or unavailable values are neutral in both themes. Zero is an observed
count in the labeled category, rather than an unavailable observation.
No sampling service, uptime claim, or provider analytics collection is added.

Page implementations live under `dashboard/pages/` (one file per page, its tabs
in a folder of the same name). Shared components live in `dashboard/ui/`: `core.tsx`
(buttons, cards, fields, badges, tables), `overlay.tsx` (dialogs, side panels,
confirmations, toasts), `page.tsx` (page frame and tabs) and `save-bar.tsx`. The
owner API client (`dashboard/lib/api.ts`), data subscriptions (`resource.ts`), routes,
the shared settings draft store (`settings.ts`) and other draft sources (`drafts.ts`)
live in `dashboard/lib/`. All browser code is TypeScript/TSX checked with
`tsconfig.dashboard.json` and formatted with Prettier (`npm run format:dashboard`,
`npm run check:dashboard-format`). The build removes obsolete chunks and emits a
separate chart bundle. `npm run test:dashboard` covers routes, request
handoff/cancellation and small presentation helpers.

`npm run test:dashboard-browser` opens every page and tab in Chromium against the
synthetic preview below and checks headings, navigation, old bookmarks, the save
bar (save, apply, discard, edits kept across tabs), adding a custom provider, Usage,
phone-width layout, and that no page logs an error. It needs `npm run build`, a
disposable PostgreSQL reachable through the usual `PG*` variables, and Chromium
(`PLAYWRIGHT_CHROMIUM_EXECUTABLE`, or the browser Playwright manages). It starts and
stops its own preview server on a free port.

Messages and conversation history use list/detail views that stack on mobile.
Original sources remain read-only; guarded copies are explicitly editable, and
notes carry generated-content labels. Settings and guarded drafts keep the
revision where editing started, so Refresh cannot silently bypass a conflict.
Import consent belongs to the selected job and stays fixed when it resumes.
Maintenance reviews use focus-restoring dialogs before backup, restart or restore.

## Hermes page script rules

Hermes's own pages under `/hermes/` (Sessions, Files and the assistant console) carry a `Content-Security-Policy-Report-Only` header: scripts only from
the dashboard's address and the inline scripts named by a nonce that is new for
each response. There is no `connect-src`, `default-src` or `style-src`. The rules are reported, not enforced, for now. The browser posts
what they would block to `/api/nocheh/csp-report`; the dashboard keeps only a count
and, per kind, the rule, the blocked site and the page path, never page text, in
`admin/dashboard/csp-reports.json`. `./bin/nocheh diagnose` shows them under
`hermes_page_script_reports`, and the tester fails on any report. Any other HTML
from Hermes gets `script-src 'none'; sandbox`, enforced, and neither Hermes's
session token nor the dashboard's CSRF value.

## Hermes administration pages

The native page now reads actual Hermes profiles and sessions from the running
runtime. Its separate administration process owns no Telegram poller, scheduler
or agent. Nocheh proxies its authenticated API separately from
the presentation assets. The internal API binds on loopback at archive port + 5
(8785 by default); restored installations derive their own port.

Native Config and Nocheh Settings share the same writer for the five current agent
and memory preferences. Config revisions include inherited policy state: a stale
native form or CLI writer is rejected after either a profile or global change.
Unknown native fields are retained; credentials are redacted and managed routing,
tools, provider authentication and scope bindings cannot be changed by native forms.
Raw YAML inspection is read-only. Nocheh Settings retains the deployment model,
Telegram and guard/trust settings with its existing save/apply behavior.

Pass `--revision REVISION` to conditional CLI writes. Hermes's own Profiles page
only reads, like its Cron page: making, renaming or retiring a profile there answers
`profiles_read_only`, since the agent login cannot save profiles in Nocheh
([ADR-0295](adr/0295-agent-login-replaces-the-master-key-in-hermes.md)). Its
listing, the active profile and the preference pages stay. Session inspection and changes stay within the
selected profile. Native file browsing/uploads are confined to that profile's
workspace, including symlink checks. These workspace files are not chat imports;
chat attachment capture is part of P4. Native session imports remain gated: use
Messages › Import to preserve originals and provenance.

Inspection does not bootstrap, migrate or auto-archive a session database. SQLite
can create its normal WAL/locking sidecars during a read-only connection. It does
not change session contents, notes or configuration. Missing stores list as empty.
Unintegrated native operations return an explicit unavailable result until their
managed execution phase passes acceptance.

## Honcho inspection

Honcho lifecycle (`init`, `up`, `down`, `status`, `login`) targets the installation
Compose project. Initialize its pinned source before starting Honcho. Inspection uses official
`honcho-cli==0.4.0` / `honcho-ai==2.8.0`, pinned dependencies and an internal-only
Compose runner with a fresh CLI config directory. Ambient Honcho accounts are
ignored. A narrow transport changes SDK get-or-create lookups into exact-ID list
queries and rejects writes, model-backed search/chat and unexpected endpoints.
Missing resources remain missing. Stored representation retrieval has no search
query; it does not request embeddings. Native list commands walk pages; the
wrapper caps at 100 pages and reports failure rather than silently exporting an
incomplete collection. `complete` refers to the requested command/limit, with
server pagination metadata retained. Inspect is a summary, not a full export.

## Evidence graph

Graph defaults to all private knowledge; you can select one archive scope. It pages
through 20 messages at a time. The aggregate `All private knowledge` root is a
`Collection` navigation node, separate from conversation groups and their counts.
The source-backed node types are users, projects, groups, and messages. It includes
recorded authorship, replies to original source IDs, same-source revisions, and
explicit group-to-project assignments. Actions, events,
runtime context, files, generated artifacts, Hermes profiles, and memory notes are
excluded from the graph and its JSON export. Messages without display
text use their source kind and a stable short message ID instead of sharing an
indistinguishable placeholder. Telegram users use their recorded `@username` or
display name, groups use their recorded chat title, and private conversations are
shown as type `Private chat`, never `Group`. They are labeled `Private chat · @username`,
the recorded display name, or the numeric Telegram ID when the original observation
contains no name.
Original chat identity remains part of an imported message's identity even when
multiple Desktop exports are mapped into one scope. Group-scoped API credentials
cannot request a different scope. Citations outside the current page or scope do
not create an edge; uncited memory has no verified source provenance. This is a
deterministic evidence view, not semantic entity extraction.

## Isolated UI acceptance preview

`deploy/acceptance/dashboard-preview-compose.yml` is a separate synthetic fixture,
not an overlay for the installation Compose file. Assign a unique project/image,
an unused localhost port, and new random credentials in a private environment file:
`NOCHEH_FIXTURE_PROJECT`, `NOCHEH_FIXTURE_IMAGE`, `NOCHEH_DASHBOARD_PORT`,
`POSTGRES_PASSWORD`, and `SERVICE_TOKEN`. Never copy installation credentials.
The fixture's `AGENT_KEY` is a fixed synthetic value in its Compose file, and it has
no `NOCHEH_HERMES_SESSION_TOKEN`, since it runs no Hermes.
The fixture owns its database volume and internal database network; only its
HTTP preview bridge publishes the chosen loopback port. It has no poller,
scheduler, provider credentials, or external-effect executor.

From the session worktree, with `FIXTURE_ENV` pointing to that private file:

```sh
docker compose --env-file "$FIXTURE_ENV" -f deploy/acceptance/dashboard-preview-compose.yml build preview
docker compose --env-file "$FIXTURE_ENV" -f deploy/acceptance/dashboard-preview-compose.yml up --no-build preview
```

Keep the second command in the persistent preview terminal. The fixture uses real
PostgreSQL workflow aggregates and synthetic page data. Its action/settings/import
controls change only synthetic state; integration links show a fixture boundary.
For injected browser failures, `/tmp/nocheh-ui-scenario` inside that preview
container accepts `offline`, `unavailable`, `conflict`, `fresh`, `no-provider`, `slow-apply` or `lost-apply`; `normal`
restores normal behavior; `unavailable` also shows machine control as not running.
Never apply these probes to installation containers.

For the existing native inspection and database bootstrap tests, combine the
preview file with `deploy/acceptance/dashboard-native-checks-compose.yml`, enable the
`native-checks` profile, and assign fresh 64-character hexadecimal
`INNGEST_POSTGRES_PASSWORD`, `INNGEST_EVENT_KEY`, and `INNGEST_SIGNING_KEY` values.
It starts pinned Inngest and Redis only on the private fixture network, without
registered runtime workers or published ports. The `checks` service runs against
that same fixture. The container-dashboard boundary test additionally requires a
separate network-isolated container with `nocheh-app` and `hermes`
mapped to loopback and `NOCHEH_CONTAINER_TEST=1`.
