# Release channels

The hosted app runs as two Cloudflare Workers that share code but nothing
else.

|                                 | Beta                                                                 | Stable (production)                            |
| ------------------------------- | -------------------------------------------------------------------- | ---------------------------------------------- |
| Worker                          | `openzcad-beta` (`wrangler.jsonc`)                                   | `openzcad-stable` (`wrangler.stable.jsonc`)    |
| Address                         | `beta.zcad.app`                                                      | `zcad.app` (also `stable.zcad.app`)            |
| D1 and R2                       | `openzcad-beta`, `openzcad-beta-artifacts`                           | `openzcad-stable`, `openzcad-stable-artifacts` |
| Email sender                    | `noreply@beta.zcad.app`                                              | `noreply@zcad.app`                             |
| Email-code Turnstile widget     | OpenZCAD beta email-code (also used by Previews)                     | OpenZCAD stable email-code                     |
| Deploys from                    | `main`, on every merge                                               | `stable`, only when promoted                   |
| Deploy command (Workers Builds) | `pnpm run deploy:beta`                                               | `pnpm run deploy:stable`                       |
| Signed-in API reads             | 3,000 per account per minute                                         | 3,000 per account per minute                   |
| Previews                        | `<branch>.dev.zcad.app` on staging data ([previews.md](previews.md)) | none                                           |

Accounts, projects, secrets, sessions, rate-limit budgets and
collaboration rooms are separate. A user of one channel has no account on
the other. Glimpse's OpenZCAD channel filter reads the distinct analytics
partitions written by `OpenZCADIngest` (beta) and `OpenZCADStableIngest`
(stable).

`scripts/validate-deployment-config.mjs` checks each config against its
channel (`--target official` for beta, `--target stable`). It refuses a
stable config that names a beta resource, shares a rate-limit namespace,
binds an unexpected service, points Glimpse at the beta entrypoint, defines
Previews, or uses another channel's Turnstile site key, sender or origin.
CI dry-runs both deploys on every PR.

## The brand's channel tag

The word beside the OpenZCAD wordmark names the channel the page runs on
(`apps/web/src/lib/releaseChannel.ts`): **Stable** in green on `zcad.app`,
`stable.zcad.app` and the desktop app; **Beta** in the accent blue on
`beta.zcad.app` and self-hosted deployments; **Dev** in orange on a Vite
development server, a local build (`localhost`, loopback) and Worker
Previews (`*.dev.zcad.app`).

## Realms: each channel's state in the browser

The same email signs in as the same user id on both channels, with a
different account behind it. A browser keeps per-account state under that
id, so each channel is a realm (`apps/web/src/lib/deploymentRealm.ts`):

- The page takes its realm from its own hostname: `beta.zcad.app` is
  `beta`; `zcad.app` and `stable.zcad.app` are `stable`. The desktop app
  takes the realm of the hosted API it calls. Previews, development and
  self-hosted deployments have none.
- Encryption databases and per-account local state (device keys and
  device-list pins, contact, version and preference pins, sealed-settings
  and folder sequences, the sealed shelf, settings merge state) are named
  per realm. Beta keeps the names they had before realms, because zcad.app
  and beta.zcad.app both served beta until the stable cutover; stable's
  are `<name>@stable`.
- A new identity's device list names its realm in its first entry (device
  list format version 3), and a browser refuses a list made for another
  realm. Lists made before realms name none and verify everywhere.

Moving an address to another Worker changes which realm its pages are
in: update `HOSTED_REALMS` with the routes. `test/deployment-realms.test.ts`
fails until they agree. Without that, a browser reads the old channel's
state as the new channel's: when zcad.app moved to stable, beta's
device-list pin made stable's empty key store look like a rollback, and
encryption could not be set up there.

## Promoting stable

`stable` only fast-forwards to a commit already on `main`, so it never
drifts. The **Promote stable** workflow moves it:

- **Daily**, at 10:00 UTC, to the `main` commit the run started at. A day
  with nothing new pushes nothing.
- **By hand**, to the latest `main` or to any commit on it:

```bash
pnpm promote:stable <sha>                                      # commits and new D1 migrations
gh workflow run promote-stable.yml --ref main                  # the latest main, now
gh workflow run promote-stable.yml --ref main -f commit=<sha>  # a chosen commit
gh workflow run promote-stable.yml --ref main -f dry_run=true  # plan only
```

The workflow has two jobs, so that no repository code runs where the
deploy key is:

1. **`plan`** checks out the commit the run started at and runs
   `scripts/promote-stable.mjs`, which lists the commits and the D1
   migrations the stable deploy will apply and resolves the target to a
   full SHA. It holds no secret, its token is read-only and not persisted,
   and it never pushes. A dry run stops here.
2. **`promote`** runs in the `stable-release` environment, the only place
   the deploy key exists. It checks out nothing, installs nothing and uses
   no action. Its inline shell fetches `main` and `stable` (no tags) into an
   empty bare repository, resolves the target from the run's own input (or
   the commit the run started at) by object name only, and refuses a ref
   instead of a SHA, a commit not on `main`, anything but a fast-forward of
   `stable`, and a target that differs from the one `plan` resolved. Then it
   writes the key to a private temporary file, pushes
   `<sha>:refs/heads/stable` without force, and deletes the file. A
   repository change cannot reach the key except by changing this workflow
   file, or another workflow that names the same environment, on `main`;
   see the settings below.

`test/promote-stable-workflow.test.ts` keeps the `promote` job free of
actions, scripts and installs, and runs its two steps verbatim against
scratch repositories: a commit off `main`, a non-fast-forward, a rollback, a
ref or option for a SHA, a tag shadowing a short SHA and a plan mismatch
are all refused.

Once `stable` moves, Workers Builds deploys it: the stable deploy applies that range's D1
migrations to `openzcad-stable` before publishing (including on the daily
run), then checks `https://zcad.app/api/health` and `build-meta.json` for
the promoted commit. It also checks that both stable hostnames advertise
email sign-in with the stable Turnstile site key.

Only that workflow can move `stable`:

- The `Stable channel: fast-forward only` ruleset blocks deletion and
  force-pushes, and restricts updates to deploy keys. It has no other
  bypass actors, so neither an admin nor an agent session can push
  `stable` directly.
- The only deploy key with write access is the workflow's, stored as the
  `STABLE_PROMOTION_DEPLOY_KEY` secret of the `stable-release`
  environment. That environment accepts runs from `main` only. Its branch
  policy limits the run's ref, not the workflow file: any workflow on
  `main` that names `stable-release` gets the key once the environment's
  protection rules pass, so every workflow file on `main` is inside this
  trust boundary, not only `promote-stable.yml`.
- With a required reviewer on the environment, every run, the daily one
  included, waits after `plan` until someone approves the push. The `plan`
  summary comes from repository code and is a convenience, not evidence:
  the `promote` job corroborates only the target SHA. Before approving,
  read the SQL of the migrations yourself at the target the run names, for
  example `git diff <stable>..<sha> -- apps/web/migrations`, and compare it
  with `wrangler d1 migrations list openzcad-stable --remote`: a migration
  already on `stable` that a failed deploy never applied runs too.

### Repository settings the workflow relies on

A pull request cannot change these; the owner keeps them in GitHub's
settings:

- [ ] **Rotate the deploy key into a new environment.** Until this
      workflow's split, the key was persisted in a checkout that then ran
      `scripts/promote-stable.mjs` from `main`, so treat it as exposed. Do
      not put the replacement in the old `stable-promotion` environment: a
      rerun of a pre-split run keeps that run's workflow and reads the
      environment's secrets when the job starts, so it would hand the new
      key to repository code. Instead, before this change merges: first
      delete the old deploy key (Settings → Deploy keys), which is what
      invalidates any copy already taken, and the `stable-promotion`
      environment with its secret; then create the `stable-release`
      environment (deployment branch policy `main` only, required reviewer
      below), add a new write deploy key and store it there as
      `STABLE_PROMOTION_DEPLOY_KEY`. Until `stable-release` holds the key,
      the push step fails without pushing.
- [ ] **One write deploy key only.** The ruleset's bypass is the
      `DeployKey` actor type with bypass mode `always`: every write deploy
      key on the repository may update `stable`, and the bypass also
      exempts it from the ruleset's deletion and non-fast-forward rules.
      The workflow never forces or deletes, but the key could. Keep no other
      write deploy key.
- [ ] **Required reviewer on `stable-release`** (Settings →
      Environments), with "Prevent self-review" if more than one person can
      approve, keeping the deployment branch policy at `main` only. This
      makes the daily run wait for approval.
- [ ] **Review workflow changes.** A change to
      `.github/workflows/promote-stable.yml` on `main` changes what the
      privileged job runs, and any other workflow on `main` can name the
      `stable-release` environment. Require a code-owner review for
      `.github/workflows/` (`CODEOWNERS` plus "Require review from Code
      Owners" on `main`) so that such a change cannot merge unreviewed.

Later, to take the policy and the credential out of this repository
altogether: run the promotion from a separate release repository, or
replace the deploy key with a GitHub App installed only on this repository
with `contents: write`, minting a short-lived token with
`actions/create-github-app-token` (pinned by SHA) in the `promote` job, and
make that App the ruleset's only bypass actor instead of `DeployKey`.

Promotion does not change the app version; a stable build reports the
version of the commit it was promoted from ([App versioning](versioning.md)).

An urgent fix merges to `main` like any change and is then promoted. There
is no direct path onto `stable`: shipping a fix without the commits before
it means editing the ruleset by hand, which should stay a rare,
deliberate act.

## Deploying by hand

`pnpm deploy:beta` and `pnpm deploy:stable` run the same steps as Workers
Builds: build, release-build check, migrations, deploy, verification.
Both need Cloudflare credentials and are production actions.
