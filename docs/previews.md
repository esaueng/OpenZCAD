# Worker Previews

The beta Worker (`openzcad-beta`, see [release-channels.md](release-channels.md))
serves `beta.zcad.app` and Worker Previews at `<preview-name>.dev.zcad.app`. A Preview runs a branch's code
against staging resources, never production data. Cloudflare Access protects
Preview hostnames, so opening one asks for an Access sign-in first.

## What a Preview binds

A Preview inherits only `assets`, the compatibility settings and the Durable
Object classes and migrations from the top level of `wrangler.jsonc`. Every
binding and var it reads comes from the `previews` block:

| Binding | Preview resource |
| --- | --- |
| `DB` (D1) | `openzcad-preview`, shared by all Previews |
| `ARTIFACTS` (R2) | `openzcad-preview-artifacts`, shared by all Previews |
| `PROJECT_ROOM` (Durable Object) | A new namespace per Preview, created by Cloudflare |
| `EMAIL` | The production sender, so sign-in codes arrive |
| Rate limits | Standard limits in their own namespaces. Signed-in reads allow 1,200 per account per minute. |
| `GLIMPSE` (service) | None; Preview analytics are off |

`PUBLIC_APP_ORIGIN` is unset in Previews, so invitation email answers 503
rather than linking people to production. Cron triggers never run in a
Preview, so expired upload sessions are not swept there.

`node scripts/validate-deployment-config.mjs --target official` (run by
`deploy:beta` and the unit tests) refuses a `previews` block that names the
production database, bucket or rate-limit namespaces, binds a service, turns
Glimpse on, points `PUBLIC_APP_ORIGIN` at production or weakens sign-in.
Other vars may differ from production on purpose, for example to try a flag
in a Preview first.

## Secrets

Previews do not see production secrets. The Preview base config holds its own
`AUTH_OTP_PEPPER`, `SETTINGS_ENCRYPTION_KEY`, `AI_IDENTITY_PEPPER` (random,
staging-only), `TURNSTILE_SECRET_KEY` (the production widget's secret) and
`OPENROUTER_API_KEY` for the built-in assistant.
The Worker checks the Turnstile hostname against the request's own host, so
the widget lists `dev.zcad.app` among its hostnames to accept Preview hosts.
A new Preview copies the base secrets when it is created; changing one later
reaches only Previews created after.

```bash
pnpm --filter @openzcad/web exec wrangler preview base-config secret list --config ../../wrangler.jsonc
pnpm --filter @openzcad/web exec wrangler preview base-config secret put NAME --config ../../wrangler.jsonc
```

## D1 migrations

`wrangler.preview-migrations.jsonc` names the same database as
`previews.d1_databases` (a unit test keeps them equal). Apply migrations
before deploying a Preview that adds one:

```bash
pnpm migrate:preview
```

All Previews share the database, so a migration applied from an unmerged
branch stays applied. Do not rename or rewrite a migration after it has
reached the staging database.

## Deploying a Preview

Workers Builds runs the Preview command for non-production branches when
**Settings → Builds → Builds for Preview branches** is on. A branch push
publishes a Preview only when its head commit carries the trailer
`Preview: yes` (last paragraph of the message). Every other push stops in
seconds, before anything is installed or built, and its Workers Builds check
says so. Pushes cost build minutes, and a reviewer needs one Preview at the
end, so add the trailer to the push you want reviewed:

```bash
git commit -m "fix(web): ..." -m "Preview: yes"
# or, after the fact, without touching any file:
git commit --allow-empty -m "chore: request a Preview" -m "Preview: yes"
```

Push that empty commit on its own. Pushed together with unpushed changes
that the watch paths skip (docs, tests), the push is skipped as a whole
before the gate ever reads the trailer; push those changes first. A push of
the empty commit alone has no files, which always builds.

A Preview stays at the last commit that requested it. A preview review of a
later head may use it when the commits since then touch only paths the
watch paths below skip; otherwise request a new one.

The dashboard holds the settings, copied from `scripts/workers-builds.mjs`:

| Setting | Value |
| --- | --- |
| Preview build command | empty |
| Preview command | `if [ -f scripts/workers-builds.mjs ]; then node scripts/workers-builds.mjs preview -- 'pnpm install --frozen-lockfile && <the Preview build>'; else echo 'No Preview: merge main to use the Preview gate.'; fi` |
| Preview build variable | `SKIP_DEPENDENCY_INSTALL=1` (the gated command installs) |
| Production commands | unchanged: every push to `main` deploys |

Keep the gated command in one quoted argument; the gate refuses anything
else. Unquoted, the dashboard's shell would split it at `&&` and run the
build after the gate even when the gate skips. The `if` covers branches cut
before the gate existed: they skip until they merge main.

Each existing Preview keeps a copy of the base settings from when it was
created, so a change to the Preview settings must also reach them: in the
API, `PATCH /accounts/{account}/builds/workers/{worker_tag}?patch_existing_previews=true`.

### Build watch paths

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

A local Preview needs a release build first:

```bash
pnpm build
pnpm --filter @openzcad/web exec wrangler preview --config ../../wrangler.jsonc --name my-branch
pnpm --filter @openzcad/web exec wrangler preview delete --config ../../wrangler.jsonc --name my-branch
```
