# Worker Previews

OpenZCAD's beta Worker does not build PR branches. A commit trailer is a
request from branch code and cannot authorize a build. The beta Wrangler
configuration leaves its Preview base empty and disables Preview URLs.
Production beta builds from `main` continue through the existing release
workflow.

## Cloudflare cutover

Before merging, select **Workers & Pages → openzcad-beta → Settings → Build →
Branch control** and turn **Enable Preview Builds** off. Cancel queued and
running Preview builds. Leave the production branch and its build and deploy
settings as configured.

Clear the Preview build command and replace the Preview deploy command with
`echo 'Worker Preview branch builds are disabled'`. Disable Preview dependency
installation with `SKIP_DEPENDENCY_INSTALL=1`. If using the Builds API, update
`previews_base_config` with
`PATCH /accounts/{account}/builds/workers/{worker_tag}?patch_existing_previews=true`
so existing Previews also stop calling branch code. Remove Preview build
credentials and secret variables. Keep production credentials scoped to
production builds.

Remove the shared D1, R2 and email bindings from **Settings → Previews Base**.
Clear the Base secret names `AUTH_OTP_PEPPER`, `SETTINGS_ENCRYPTION_KEY`,
`AI_IDENTITY_PEPPER`, `TURNSTILE_SECRET_KEY`, and `OPENROUTER_API_KEY` there.
Retire the existing Previews because each has its own copy of the Base
settings, and revoke or rotate each credential the old Previews could read,
including any credential also used on beta. Keep existing test data until
its owner confirms it can be retired.

## Restoring isolated previews

Use a separately scoped Preview deployment once the owner provisions it.
Keep branch builds disabled on the beta Worker. The Preview workflow must run
from protected `main`, take an exact commit SHA, and require trusted approval
before any branch-controlled dependency install or build. Build without
deployment credentials. Upload from a separate job using the approved artifact
and a trusted uploader and Wrangler configuration from `main`. Keep
production settings and resources outside the deployment credential's scope.

Provision fresh D1 and R2 resources for each approved preview and apply
migrations only to its own database. Give each preview a distinct, revocable
provider credential with the shortest supported expiry. Use synthetic data,
preview-only encryption material when needed, and a test mail sink if email
is in scope. Keep the production sender and shared credentials out of both
the build and the runtime. Check Access before publishing a URL, then verify
two approved previews use distinct resources and credentials and an
unapproved head never reaches build or deployment. Revoke credentials and
remove preview resources at teardown.

See [Cloudflare build branch settings](https://developers.cloudflare.com/workers/ci-cd/builds/build-branches/)
and [Preview configuration](https://developers.cloudflare.com/workers/previews/configuration/).

## Build watch paths

**Settings → Builds → Build watch paths** decides whether a push builds at
all, production included. The include list is `*`; the exclude list is
`node scripts/workers-builds.mjs watch-paths`. It skips docs, tests, CI
configuration and desktop sources, and keeps everything a Vite build or the
Worker deploy reads, including the desktop version manifests that every
build cross-checks. `test/workers-builds.test.ts` fails when an exclude
would skip a tracked file the build reads. A skipped push leaves no Workers
Builds check on the commit; that means skipped, not pending. Cloudflare
ignores the paths for a push of 20 or more commits or of no files.

`scripts/workers-builds-evidence.mjs` (usage in its header) replays merged
PRs against these rules and reports the builds and minutes they save, and
any push it would skip that touched a path the build reads.
