# Glimpse integration

OpenZCAD uses its own `GLIMPSE` service binding and fixed app entrypoint in [Glimpse](https://github.com/esaueng/glimpse). See the service's [setup](https://github.com/esaueng/glimpse/blob/main/docs/SETUP.md) and [privacy/consent review](https://github.com/esaueng/glimpse/blob/main/docs/PRIVACY.md).

## Collection and controls

Optional usage collection is browser-only. The packaged desktop app displays an explanation instead of a consent control and sends no optional usage requests. Turning off the browser's **Cloud features** switch also suppresses new sends and aborts in-flight requests without changing the saved consent choice.

Basic statistics count backend API requests, HTTP 5xx failures and response time buckets. They exclude health probes, static assets and the optional-analytics relay. Hosted OpenZCAD also counts one workspace session on the first visible startup per page instance, including reloads and signed-out use. The browser sends an empty same-origin POST with credentials and referrer omitted, no retries or stored flags. It skips the count with DNT/GPC, Cloud features off, or in the packaged desktop app. Workspace sessions estimate app starts, not unique visitors. Since exports and solves run locally, those appear only under Optional analytics.

The hourly Worker job publishes three Basic counts from its own D1 database independently of both opt-ins: registered cloud accounts (excluding profiles being erased), distinct accounts with at least one unexpired web login, and the number of those web sign-in sessions. These are point-in-time counts. A valid login can belong to a person who has left the app. Glimpse receives numeric aggregates and a sequence number; identifiers, tokens and individual histories stay out of the payload.

Optional analytics default off. Consent is an explicit checkbox at **Settings → Privacy & data → Optional usage analytics**. The choice is per browser and app origin, never synced to an account or across apps. The new versioned `granted-v2` preference is not a visitor identifier. Older default-on analytics choices do not grant Glimpse consent. Withdrawal stops future sends immediately, aborts pending requests, and follows cross-tab storage changes. DNT/GPC suppress collection. Already received aggregates cannot be attributed or removed; no per-person history exists. If browser storage blocks withdrawal, the current page stops collection and explains how to clear the older saved grant.

The browser sends exactly `event` and a fixed `bucket`, omitting credentials and referrer. The Worker relay accepts only same-origin, bounded POST JSON, rejects extra keys, and forwards a freshly constructed metric over the app's service binding. Glimpse immediately increments daily aggregate counters; it has no raw event store. Neither payload contains model contents, geometry, filenames, project names, emails, URLs, error text/stacks, IP, user agent, accounts, sessions, device or visitor identifiers. Feature actions and workflow steps are independent counts, not individual sequences. Backend and optional levels stay separate. Optional totals represent **opted-in users only**.

`worker/glimpse.ts` is the relay/backend allowlist; `src/lib/analytics.ts` is the client. Fixed durations are `<100 ms`, `100 ms–1 s`, `1–10 s`, `10–60 s`, `≥60 s`; exact timings are never sent. A constant app-wide rate-limit key bounds optional ingress without fingerprinting/IP keys. This can drop valid events and cannot prevent a custom client from spoofing allowed counts. Metrics are best effort, not billing or business records.

## Configuration and rollout

Hosted beta and stable enable `GLIMPSE_BASIC_ENABLED` and `GLIMPSE_USAGE_ENABLED` with fixed `OpenZCADIngest` (beta) and `OpenZCADStableIngest` (stable) service entrypoints. Deploy Glimpse with migration `0007_openzcad_channels.sql` first. Glimpse preserves the beta history and keeps all stable counters and snapshots in a separate partition. OpenZCAD requires no new migration. Enabling the deployment switches does not grant browser or account consent. Self-hosted and preview configurations must deliberately configure their own collector or remain disabled. The two switches are independent; the Optional switch additionally requires the browser's explicit opt-in. Missing/unavailable collectors do not affect app operations. Self-hosted/static configurations stay unconfigured unless deliberately connected to a separately protected service.

Deploy and configure the Glimpse Worker/D1/Access application first; then deploy this integration with its service binding. Confirm the intended audience, jurisdictions, lawful basis where relevant, notices and metadata retention before enabling Basic. Optional remains opt-in even if a jurisdiction offers an analytics exemption. Cookieless does not automatically mean consent-free. Edge/Access/existing app security logs still need separate review: the network necessarily processes IP and headers, although analytics stores neither. Dashboard authentication uses its own Access identity/cookies, not analytics identifiers.

The prior production approval covers the existing API counters and opt-in collection. Review the updated privacy notice before activating basic adoption collection. Browser diagnostics and the separate cloud project statistics permission each require an explicit grant. Roll back by setting both deployment switches to false and redeploying; users may withdraw independently through the same UI.

## Validation

Regression tests cover new-browser/legacy defaults, explicit opt-in, payload minimization, no cookies/referrer, immediate and cross-tab withdrawal, blocked storage, DNT/GPC, strict relay validation, streamed-body size enforcement, rate limits, kill switches and failure isolation. See the PR for the exact commands/results and any browser/CI limitations. Local tests and synthetic dashboard data do not prove production delivery, Access configuration or consent compliance for the eventual deployment.


## Expanded diagnostics (v2)

The updated notice requires a fresh browser choice; `granted-v1` is no longer a
valid grant. All expanded statistics require opt-in. Fixed diagnostic codes,
feature categories, size/part ranges and operation timing buckets are validated
by the mirrored `glimpseContract.ts` vocabulary in the client, relay and service.
Raw errors, stacks, names, content, geometry and identifiers are never forwarded.
Report counters live only in the current opted-in page, without time/order/IDs.
Withdrawal clears them and aborts sends. The user may explicitly download a
bounded JSON report, review it, then share it themselves. No automatic upload.
The Glimpse owner can inspect a strict report locally, using a file or pasted JSON.

Successful transactions contribute operation-kind observations for their
committed commands and one feature-use observation per commit. Part-count
observations wait for the committed rebuild, include hidden parts and exclude
consumed replay sources. Rapid edits can coalesce into the latest completed
part-count observation.

The complete [measurement definitions and limits](https://github.com/esaueng/glimpse/blob/codex/diagnostics-overhaul/docs/EXPANDED-ANALYTICS.md)
explain repeatable observations versus account/project stocks and the consent
review. Size observations are not unique projects, parts are not a per-part
inventory, and diagnostic signals are not distinct bugs. No unique anonymous
user count or cross-app identity exists. Transfer download observations measure successfully parsed JSON response bodies
as uncompressed UTF-8 bytes, including both project and revision loads.
Project/revision metadata listings are excluded. Pruned revision 404s retain
their normal null result and do not contribute cloud-failure observations.
Startup and library opens skip the account document request for a device-only
project when a successful account listing confirms there is no cloud copy.
Previously synced projects, listed account projects, cloud-only opens and
unreachable listings still use the normal load path and retain genuine failure
observations. This prevents expected local-only 404 probes from appearing as
cloud-load errors without suppressing missing account documents or outages.
Already published anonymous event totals remain historical observations.
Failed or malformed downloads do not contribute a size observation.
Delivery is best effort and can drop
counts; reports' page-local counts need not equal delivered service counts.

OpenZCAD separately offers an expiring **Cloud account statistics for 30 days**
choice under Settings → Privacy. It covers this account's retained owned projects
(including trash), revisions and numeric stored/logical byte metadata, across
its devices, and since permission version 3 its save activity (see
[below](#runtime-diagnostics-and-account-activity-13-nov-2026-review)). Only this explicit grant enrolls the account; neither sign-in nor
browser analytics does. The account preference's existing user key and expiry
stay in OpenZCAD. Erasing accounts are excluded; deletion cascades the grant.
DNT/GPC suppresses browser analytics but does not revoke the separate account
permission: withdraw it with its own checkbox. The UI reads server state,
displays expiry and explains failed changes. A failed/offline request has an unconfirmed outcome: refresh to read the server
permission. Until withdrawal is confirmed, assume an existing grant may remain
active until its 30-day expiry.

The hourly existing cron and consent changes publish aggregate snapshots with
an app-wide monotonic generation. No account/project key leaves this app, and
Glimpse discards late/replayed generations. The dashboard shows the latest stock
inside the selected date range, never the sum of daily stocks. Stored bytes use
R2 objects/assets/artifacts and fallback D1 document bytes without double counting
R2 projections; logical document-size buckets exclude external assets. Shared
projects count under their consenting owner, not members. Backend never reads
model contents to derive analytics.

**Rollout dependency:** reviewed, separately authorized production migrations
Glimpse `0003_census.sql` and OpenZCAD `0028_glimpse_consent.sql`, then service
before app code. Both migrations must be present before enabling production collection; activation verifies the live migration ledgers. Browser and account permission checks remain required.

Local v2 verification: root 4,629 passed / 8 skipped; web 2,956 passed; parity
185 passed / 1 skipped. Typecheck, production build/bundle gate and Wrangler
dry-run passed. Lint: zero errors, 16 existing hook warnings. Settings browser
suite: 29 passed, plus three repeated cloud-off cold-reload probes. Focused
consent/API/census checks: 99 root and 62 web passed. The full unrelated browser
suite was not rerun. The master cloud switch is rechecked from persisted storage
on every send, including startup and other-tab changes; regression coverage
protects this boundary. Hosted checks and production verification are separate.

## Runtime diagnostics and account activity (13 Nov 2026 review)

The Glimpse owner approved four more diagnostic codes and three census
activity counts on 13 November 2026 ([review](https://github.com/esaueng/glimpse/blob/main/docs/PRIVACY.md#review-additional-diagnostic-codes-and-account-activity)).
Glimpse accepts them from esaueng/glimpse#32; deploy that first. Older Glimpse
versions reject the new codes (the relay answers 400, the browser drops it)
and reject a snapshot carrying activity counts as an invalid census, after
which OpenZCAD resends that generation once without them.

**Diagnostic codes.** Failure sites raise a fixed code through the import-free
`src/lib/diagnosticSignal.ts` (so lazy chunks do not pull in the analytics
client), and `src/lib/runtimeDiagnostics.ts`, installed at startup, forwards it
through `trackDetail`, the same opt-in path as every other diagnostic: consent, DNT/GPC, the cloud switch and the desktop check are
rechecked per send, withdrawal aborts pending sends and clears report counts,
and the existing four-request cap applies. Only the code is sent, with bucket
`none`; messages, stacks, URLs, GPU or driver names, memory sizes, worker
script names and durations stay in the page. The v2 notice already describes
"diagnostic codes", so there is no consent-version change (owner decision).

| Code | Where the app decides it |
| --- | --- |
| `error_unresponsive` | Main thread blocked 5 s or more while the page is visible. Chromium long-task entries where reported; elsewhere a 1 s heartbeat at least 5 s late (gaps over hidden time or of 60 s or more are taken as throttling or sleep). Runs only while this browser holds an analytics grant |
| `error_gpu_lost` | The viewport's WebGL `webglcontextlost`, not in a hidden page (browsers reclaim background GPU memory by design) and not the app's own teardown `forceContextLoss`. The app has no WebGPU device today |
| `error_out_of_memory` | Engine out-of-memory wording (`Array buffer allocation failed`, Wasm memory growth, `out of memory`, Rust/Emscripten allocation aborts) in uncaught page errors and rejections, worker error events, worker-reported failures through `describeWorkerFailure`, and geometry rebuild failures. Only the classification leaves the page |
| `error_worker` | Every uncaught error event of an app Web Worker (`observeWorker` around each `new Worker`), a geometry worker the watchdog terminates as wedged, and a geometry worker that cannot start |

One failure can produce several codes (for example `error_worker` and
`error_out_of_memory`, or `error_runtime` and `error_out_of_memory`).

**Account activity.** The census adds `active7d` (consenting accounts that
saved a project in the last 7 days), `active30d` (last 30 days) and `idle90d`
(no save for 90 days or more; an account that never saved counts from its
creation). A save is the latest document save of a project the account owns,
Trash included and whoever saved it, or a revision the account saved on any
project, shared ones included. Purged projects leave no trace. The counts are
computed in SQL (`ACTIVITY_CENSUS_SQL` in `worker/glimpseCensus.ts`) and no
per-account row, date or identifier leaves the Worker.

Before sending, `activityCounts` applies Glimpse's k-rule (K = 5): a count is
sent as `null` when it is below 5 or leaves fewer than 5 accounts outside it,
judged against both the census `accounts` and the activity population, so
with fewer than 10 consenting accounts all three are `null`. The three are
always sent together, satisfy `active7d ≤ active30d` and
`active30d + idle90d ≤ accounts`, and are all withheld if raw counts ever broke
that. `snapshot()` now resolves `{ accepted }`; `false` (Glimpse already holds
a newer generation) reports the publication as pending, and an older Glimpse's
`undefined` counts as delivered. Nothing is logged.

**Permission version 3.** The version 2 text of **Cloud account statistics**
named account, project, revision and storage totals only, not save activity.
Version 3 (`ACCOUNT_STATISTICS_VERSION`) adds it, and migration
`0047_glimpse_account_consent_version.sql` records which version each grant
accepted (existing rows default to 2). Activity counts cover version 3 grants
only; version 2 grants keep counting toward the totals until they expire, and
the setting tells their holders to switch it off and on to accept the new
text. Granting requires version 3; withdrawal is accepted from either. Before
the migration is applied, grants are stored without a version (read as 2) and
snapshots carry no activity counts. The account data export includes the
version.

**Rollout dependency:** Glimpse esaueng/glimpse#32 deployed and its migration
`0005_census_activity.sql` applied (without it Glimpse stores the census but
drops the activity counts), then OpenZCAD migration `0047` and this code.

## Kernel refusal harvest (WS3)

Kernel refusals are not counted or sent. An earlier version sent an opted-in
`kernel_refused` event: the refusing operation, the kernel's family, category
and code, and the surface types around the picked face. The consent text and
the privacy policy never named it, and Glimpse never reviewed or stored it, so
it was removed. The client has no code for it, the relay never forwards it from
a tab that still sends it, and it cannot appear in a diagnostic report. Bringing it
back needs a Glimpse privacy review, a consent text and privacy policy that
name it, and a fresh consent version, in that order, before any send.

The harvester remains, in page memory only, for **Save reproduction**.
Background copy/demo, baseline, lineage and assistant-analysis rebuilds do not
enter the harvester and cannot replace or clear a user edit's capture. Replies
from superseded edits, a prior project or a prior document version are ignored.

**Save reproduction** is separate and never automatic. Beside a refusal's
**View details** (operation card, selection chip and Parameters row; not Tweak
mode or share links), and only on the parameter row or operation showing the
latest user edit's captured refusal in the current project. A later user edit
that builds, a commit or a project switch
withdraws it — it downloads an `openzcad-direct-edit-fixture` (format 2, `feature-build` op): the
feature history up to and including the refused feature, the kernel pin and
the refusal record. Project, part, body, feature and sketch names become
neutral labels (also inside the refusal text), user ids and project ids are
replaced, and later features, the command log, revisions, assets, parameter
descriptions, drawings, folders, reference images, assemblies and branch
provenance are removed. Parameter names, sketch geometry (including sketch
text) and generated feature/body ids remain because the rebuild reads them.
Imported STEP/mesh documents are saved without the model. The file can be
dropped into `test/direct-edit-corpus/fixtures/` and replayed.
Name replacement covers unquoted text, all quoting styles and kernel details,
including names of trimmed features and documents whose model is omitted.

## Model library

The separate **Share anonymous library counts** checkbox below the catalog
and model pages starts off. The existing settings grant does not enable it,
and library consent does not enable general usage analytics. The browser
stores only this choice and the last library UTC day for these metrics.
Withdrawal clears both and aborts pending sends.

See **Usage → Model library** for the selected channel in Glimpse. A view
counts once on a visible page, including when the visitor opts in there.
Printables counts arrivals with a recognized referrer origin. A return is
the first visit on a later UTC day. Either count can be incomplete.
Edited counts the first successfully built change from the landing settings.
Edited exports count each successful save with changed settings, already
included in STL or STEP. Editor opens count successful handoffs. Esau Labs
clicks indicate interest only. Fixed groups distinguish the two generators,
six Esau Labs designs, the catalog and all other models combined. The relay
never receives dimensions, URLs, referrer text, visit days or identifiers.

## Optional web visits

**Count visits** is a separate, default-off choice on each hosted origin. A prior usage grant never enables it.
With permission, the visible app sends one fixed pageview (`/`) per page load to
`https://glimpse.esau.app/t/event`. The public site key selects the site. The request omits
cookies, credentials and referrer. The real path, query, fragment and project data stay local.
Glimpse uses a daily per-site hash of the network address and user agent to count visitors
and visits, and aggregates country and browser/device totals. No visitor identifier is stored
on the device. The server deletes the code in the first hour of the next UTC day and keeps
aggregate web totals for 25 months. Do Not Track and Global Privacy Control suppress sends. Revoking the choice
cancels pending requests, including from other tabs. Existing totals cannot be withdrawn.
Previews and self-hosted copies send nothing. The Visits policy and pause switch in Glimpse
control acceptance separately from the app's service binding.
