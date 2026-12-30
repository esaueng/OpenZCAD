# Working agreements

Complete the requested work. Infer scope from context, make reasonable
implementation choices, and continue until finished or genuinely blocked.
Keep investigation-only requests read-only.

An explicit request or prior approval authorizes that action. Do not ask
again. Ask only when consequential ambiguity remains or an additional action
falls outside the authorized scope. Complete independent work while waiting.

Follow repository conventions. Keep changes focused. Preserve units,
tolerances, defaults, formats, and public contracts unless changes are
required. Label approximations and flag breaking changes or new dependencies.

Run required checks and tests proportional to the change. Add regression
coverage for bug fixes. Do not weaken assertions or bypass protections.
Attempt routine recovery from missing tools or Git refs before reporting a
blocker. Distinguish local validation from production verification.

Keep secrets, private instructions, and identifying information out of shared
artifacts. Inspect staged content and metadata before committing. Use the
approved repository Git identity.

## Delivery

- Use a branch and a ready-for-review pull request for repository changes.
- A merge request authorizes the identified pull request’s merge and its
  existing automatic deployment. Mention that consequence and proceed
  without another confirmation.
- The owner standing-authorizes an agent session to arm auto-merge on a pull
  request it opened once that PR is done, as defined in
  [Pull request lifecycle](#pull-request-lifecycle), unless the PR carries the
  `hold` label.
- Before merging, verify the current head, mergeability, reviews, and required
  checks. Wait for pending checks. Existing approval remains valid for the
  authorized change.
- Bypassing CI requires explicit authorization for the specific pull request.
  Disclose affected checks and risks; preserve review requirements.
- Standalone production deployments and manual migrations require
  authorization. An explicit request to perform them is sufficient.
- Resolve the target repository, environment, and account from configuration
  and context. Ask only if the target remains ambiguous.

Report the outcome briefly, followed by verification, actual blockers, and
relevant links. Never claim an unverified result passed.

---

# OpenZCAD Agent Guide

## Project

OpenZCAD is a browser-first parametric CAD application with replayable feature
history, exact solid modeling, local persistence, and optional cloud services.
This pnpm monorepo contains the React/Three.js/Cloudflare web application, a
Tauri macOS host, and shared TypeScript packages for its CAD model and runtime.

## Planning

[ROADMAP.md](ROADMAP.md) is the only priority and delivery-status ledger.
Select a master ID, read its supporting specification, and record the
implementation PR's evidence as a fragment in
[docs/roadmap-evidence/](docs/roadmap-evidence/README.md), not by editing the
row. Rows are single-line table cells, so two PRs appending to one row always
conflict; fragments are separate files and never do. Edit ROADMAP.md directly
only to add or restructure rows. `node scripts/roadmap-evidence.mjs --fold`
appends every fragment to its row and deletes the files; run it in a
standalone `docs(roadmap): fold evidence` PR. Older plans retain
design/history, not independent work queues.

## Required verification

Run commands from the repository root. A cold clone first needs:

```bash
pnpm install --frozen-lockfile
```

That install needs network access because `pnpm-lock.yaml` pins a GitHub-hosted
`remus-wasm` tarball. Pull requests, merge groups, and manual dispatches run
these gates, which the required `checks / validate` check aggregates:

```bash
pnpm lint
pnpm typecheck
pnpm test
pnpm test:parity-corpus
pnpm build
```

A required `plan` job runs the kernel-pin declaration; beside it `quality`
(lint, in two partitions), `typecheck`, `unit` (the root Vitest project in
four duration-balanced partitions) and `validation` (the web Vitest project, the parity corpus,
the build) run in parallel, each selecting its own tests. Together `unit` and `validation` are `pnpm test`.
Root and web Vitest run the critical manifest plus the files a change affects;
unknown inputs, dependency or configuration changes and kernel (Remus)
updates select the complete suites. Merge-queue candidates always run the
complete root and web suites: "affected" follows imports only, so a test that
reads a source file as text runs in a routine pull-request selection only if
the manifest lists it, and the queue catches it before main. Local runs remain full. `pnpm test:full` explicitly runs both
complete projects even with `CI` set (`test:unit:full` and `test:web:full` run
either one). See [Unit test suites](docs/unit-test-suites.md) for the manifest,
coverage tradeoff. The separate parity
corpus and policy assertions remain required. Routine pull requests run
the core browser list in `test/e2e/pr-critical.json` plus every case of the
browser specs they change, on three shards that start after `plan`
(`e2e-tests-pr`). When the plan asks for complete unit suites, or a shared
browser helper changes, they run the whole tagged Playwright smoke suite on
seven shards instead; deleting a browser spec, the `ci:full` label and manual
dispatches (`e2e-tests`) run the full browser suite. A newer push cancels a
superseded run's shards. Merge-queue candidates run five tagged save/history canaries
against the combined tree (`e2e-queue`), or the full shard set when the plan
asks for it; prior PR success does not stand in for them. Each shard takes the
spec files `scripts/e2e-shards.mjs` assigns it (every shard runs
`pnpm exec playwright install chromium` first, browser binaries only), and an
`e2e` gate job aggregates the shards for branch protection and fails when no
selected browser set ran and passed. Shards are balanced by the
per-file seconds in `test/e2e/smoke-shard-weights.json`. In files a pull
request does not change, CI selects only `@ci-smoke` cases; an untagged
regression otherwise runs only in the full suite.
Each shard uploads its Playwright JSON report as an `e2e-report-N` artifact.
After smoke timings drift, download those and run
`node scripts/e2e-shards.mjs --suite smoke --update <reports>` to rebalance;
reports from several runs give each file its median. Root unit shards
rebalance the same way from the `unit-root-report-N` artifacts of full-suite
runs with `node scripts/run-ci-units.mjs --update-weights <reports>`.
`pnpm test:e2e:full` runs the complete suite even with `CI` set. Its separate
`test/e2e/shard-weights.json` is refreshed with `--suite full`; reports from
the wrong suite are rejected. See [Browser test suites](docs/browser-test-suites.md)
for selection, explicit full runs and performance probes.

The Playwright install downloads Chromium; do not run it where network or system changes are unavailable. `pnpm test:e2e`
builds and serves the web app, using the full suite locally and smoke coverage
in CI. CI intentionally does not rerun after merge while the product is in beta.
Validate the pull-request head
before enqueueing, then verify the separate `merge_group` run on the queue
candidate. Use the manual dispatch when a pull-request CI rerun is needed; a
manual run does not replace the queue candidate’s required checks.

The Apple Silicon workflow is manual while the browser beta is the active
delivery target, and deliberately expensive to run — dispatch it only when
asked (see the merge-gate section below). Its package-specific checks are:

```bash
pnpm --filter @openzcad/web lint
pnpm --filter @openzcad/web exec vitest run src/lib/desktopBridge.test.ts
(
  cd apps/desktop/src-tauri
  cargo fmt --all -- --check
  cargo clippy --locked --target aarch64-apple-darwin --all-targets --all-features -- -D warnings
  cargo test --locked --target aarch64-apple-darwin --all-features
)
pnpm --filter @openzcad/desktop test:e2e
pnpm build:desktop
```

Those native checks require macOS, the Apple Silicon Rust target, and the Tauri
toolchain. CI additionally inspects the generated app and DMG architecture,
icon, signature, and disk-image validity; the authoritative commands are inline
in `.github/workflows/macos-desktop.yml`.

## Test and build gotchas

- Root Vitest and web Vitest are separate projects. `pnpm test` runs both;
  invoking root Vitest directly does not cover the web happy-dom suites.
- `ci.yml` calls `.github/workflows/checks.yml` from the same commit, so a
  PR that edits the checks is validated by its own edit and lands in one
  step. Keep the call a local path: a repository path pinned to a PR branch
  commit stops resolving when GitHub deletes the branch at merge, and every
  `ci` run then fails at startup. Keep the caller's job named `checks`; it
  is part of both required contexts.
- The base app version (`YYYY.RELEASE.PATCH`, the Remus scheme) lives in the
  root `package.json` and is repeated by the web, desktop, Tauri and Cargo
  manifests. Builds add one patch per `feat`/`fix`/`perf`/`revert` merge
  since the base was set, so PR titles' types decide the version and nobody
  bumps it per merge. Change the base only with
  `pnpm version:app --bump release` (or `--set` for a new year), in a
  standalone PR; every Vite build fails when a copy disagrees or without the
  git history back to the base. See [App versioning](docs/versioning.md).
- Parity files intentionally use `test/parity/**/*.spec.ts`. Renaming one to
  `*.test.ts` silently moves it into the root pool instead of the serial parity
  job configured by `test/parity/vitest.corpus.config.ts`.
- The top-level `pnpm build` is more than a Vite build: it also runs
  `scripts/report-bundle-sizes.mjs --check`. Do not substitute the filtered web
  build when validating a change.
- `pnpm deploy:beta` is not a validation command. It applies remote D1
  migrations before deploying the Worker and therefore needs credentials and
  explicit deployment authorization.
- `packages/kernel-adapter/package.json` pins the paired Remus packages, and
  frozen installs use their shared immutable commit in `pnpm-lock.yaml`.
  `.github/workflows/update-remus.yml` checks for the latest paired package
  release when Remus publishes it, with a five-minute schedule and manual
  dispatch as fallbacks. It opens a review PR for a targeted manifest and
  lockfile update; do not hand-edit the
  resolved SHA. Any kernel update still needs the full CI matrix, especially
  `pnpm test:parity-corpus` and Playwright.
- Every Vite build (root, filtered web and desktop) checks the installed
  Remus files against `remus-checksums.json` and fails on any mismatch; dev
  and preview servers only warn. Building with `REMUS_WASM_PKG` /
  `REMUS_WASM_IO_PKG` overlays needs `OZ_ALLOW_LOCAL_REMUS=1`, and that
  `+local` output cannot be deployed: `deploy:beta`, `deploy:selfhost` and
  Wrangler's custom build step (`pnpm check:release-build`) refuse it. The
  build stamps `build-meta.json` with each Remus module's emitted path and a
  digest of every output file, so the check also refuses output changed,
  removed or added after the build; any edit to `apps/web/dist` after
  `pnpm build` needs a rebuild before a deploy or `wrangler deploy --dry-run`.
  Both deploy scripts rebuild before checking. Recording a Remus bump refuses
  packaging rules beyond a plain `files` list (globs, `bin`, `.npmignore`,
  unlisted README/LICENSE files and the like) for manual review.

## Enforced boundaries

TypeScript strictness is enforced by `pnpm typecheck`, and ESLint enforces the
rules in `eslint.config.mjs`. There is currently no dependency-boundary lint
rule: package-direction claims are design intent, not an automated CI gate.

Markup keeps its styling contract through `test/css-class-coverage.test.ts`,
which fails when an element carries only class names no stylesheet defines —
the defect that shipped an unstyled Hole face list, three dead export spinners
and a bare viewport fallback in one release, none of which a type or unit test
can see. `node scripts/check-css-classes.mjs` runs the same check on its own.
It also fails an element styled only by a stylesheet that components import
(`encryption.css`, `models.css`) when some way to render it does not load that
file, as when Share opened the encryption dialogs unstyled.
An element styled entirely from a parent, a child, or a wrapper component
belongs in `UNSTYLED_ALLOWANCES` in that script together with the reason; an
entry that stops matching fails as stale, so the list cannot quietly rot.

## Pull request lifecycle

Many agent sessions (Claude and Codex) open PRs in parallel, and a session
usually ends when its PR opens. These rules keep PRs from piling up green but
unmergeable.

- **Done means mergeable, not opened.** Before ending, the session that opened
  a PR confirms CI is green on its exact head, the PR has no conflict, and
  every review thread is answered. Read threads from the review-comments API
  (an empty `gh pr view --comments` does not mean none): bot findings
  included, fix the real ones, reply with the traced reason for the rest, and
  resolve each thread. Main requires conversation resolution, so one
  unanswered bot thread blocks the merge.
- **Beta branch previews are disabled.** See [Worker Previews](docs/previews.md)
  for the owner cutover and requirements for isolated previews.
- **Then arm auto-merge (see [Merge gate](#merge-gate)) as the session's last
  action.** Any later push lands once green, so finish pushing first, and
  disarm before reopening work. Instead of arming, add the `hold` label when
  the PR needs an owner decision: legal or policy text, product direction, a
  security-posture choice, or a body that asks the owner something.
- **Schema versions are claimed, not assumed.** Before bumping
  `PROJECT_DOCUMENT_SCHEMA_VERSION`, check open PRs for bumps in flight and
  take the next unclaimed number; state the version you build on and the one
  you introduce in the PR description. If another PR lands the same number
  first, merge main and renumber yours. New or edited tests and e2e specs
  read the constant instead of a version literal, so a bump does not have to
  touch them (older suites still pin literals).
- **Do not stack on another session's branch.** If you must stack, retarget
  the child PR to `main` before the parent merges: GitHub deletes the parent
  branch at merge, which closes the child irreversibly.

## Merge gate

Main uses the active `Bounded merge queue` ruleset: five concurrent queue
builds, `SQUASH`, `ALLGREEN`, one to five PRs per merge, no minimum-group wait,
a 180-minute check timeout, and no bypass actors. Squash is the only enabled
merge method; commit titles use the PR title and bodies use its description.
See [.github/merge-queue.md](.github/merge-queue.md) for the enqueue procedure.

Branch protection requires `checks / validate`, `checks / e2e`,
`commit-privacy`, `history-privacy`, `dependency-review`, and Cloudflare `verify` (the `verify` job in the
`Cloudflare version` workflow), with both privacy checks bound to the dedicated Esau History Privacy App and
the other checks bound to GitHub Actions. Review
requirements remain unchanged (currently zero required approvals), and
conversation resolution is required. The queue validates candidates against current main, so strict
status checks are disabled: a branch behind main does not need a manual
merge or rebase solely to enter the queue. Resolve actual conflicts and
rerun checks on any changed PR head.

- **Arm auto-merge on authorized PRs; GitHub enqueues them.** With the
  merge queue, auto-merge adds the PR to the queue once its required
  contexts pass, so there is no polling for green or manual
  `enqueuePullRequest` call. Before arming it, address reviews, comments
  and threads, and confirm the head you are authorizing. Arm it with that
  head pinned: `enablePullRequestAutoMerge` with `expectedHeadOid` and
  `mergeMethod: SQUASH`, or `gh pr merge <n> --auto --squash
  --match-head-commit <sha>`. Where GraphQL is unavailable (Claude Code
  cloud sessions), the REST auto-merge route does not enforce a pinned
  head: read the head SHA immediately before and after arming, and disarm
  if it moved. Never use a direct/admin merge, a bypass
  actor, or `jump`. Queue configuration is not authorization to arm
  unrelated PRs. An authorized merge still triggers the existing automatic
  deployment workflows; standalone deployment or migration needs its own
  authorization.
- **Auto-merge stays armed across later pushes.** Pushes from users with
  write access keep it enabled, and the queue then takes the new head once
  its required contexts pass. Before pushing a change outside the authorized
  scope, disable auto-merge. Advisory checks (Workers Builds, dependency
  audits on manifest or lockfile changes, public commit metadata) do not
  gate the queue: if one fails before the merge, disable auto-merge and
  address it. A passing check suite alone is still not evidence of a green
  head; read the individual runs when reporting.
- **Verify the separate queue run.** Match the `merge_group` run’s head SHA
  to the candidate reported by the queue, not the original PR head. The
  six required checks, including Cloudflare `verify`, must pass on that
  candidate before GitHub merges it. A pending or failing `verify` blocks
  the queue merge. Confirm Cloudflare `upload` is skipped. Verify
  the final merged PR and squash commit; do not report enqueueing as a
  completed merge. If the queue removes an entry after a required-check
  failure, inspect and repair or retry it before re-enqueueing.
- **Preserve every protection.** Keep required contexts and app bindings,
  reviews, and conversation resolution. The queue ruleset has no bypass
  actors, and classic protection also enforces administrators. Keep
  Cloudflare `verify` required on both the PR head and merge-group candidate.
  When restoring queue configuration, activate and verify the queue before
  disabling strict status checks; keep all other protections in place.
- **Recover missing CI without deploying.** A conflicting PR has no merge
  ref for `pull_request` workflows; resolve the conflict first. If the exact
  PR head has no CI run, dispatch `ci.yml` and wait for its results. Do not
  dispatch `Cloudflare version` as a check rerun: manual dispatch permits a
  real version upload. Its `verify` job already runs for pull requests and
  merge groups, while `upload` is restricted to main pushes and manual
  dispatches. A manual CI run cannot substitute for a missing `merge_group`
  run; inspect the queue event and workflow triggers before retrying.

**Never dispatch `apple-silicon` unless it is explicitly asked for.** It is
macOS-runner time and costs real money, so it is `workflow_dispatch`-only and
stays that way: it does not run on pull requests, and its absence never blocks
a merge. Do not trigger it to be thorough, and do not report a PR as unverified
for want of it.

What it covers, for when someone does ask: it is the only check that exercises
the desktop shell, and `apps/desktop/e2e/cad-smoke.mjs` drives the real
WKWebView workspace — camera, wheel, selection. Neither Vitest nor Playwright
can see that surface, so a viewport or input change can pass every other suite
and still break the desktop app. That makes it worth requesting before desktop
distribution, or when a navigation or viewport change needs real WKWebView
evidence — but that call is the maintainer's to make, not an agent's.
