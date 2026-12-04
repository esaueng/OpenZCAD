# Post-quantum switch rollout runbook

This runbook opens the per-account post-quantum switch (ADR-024, amendment
2026-12-02, stage (b)) to accounts one group at a time. The switch is
**one way**: once an account writes its PQ floor it never returns to
classical keys. So the rollout controls only who may _start_ the switch.
Pausing never undoes a switch.

The approvals below are separate. Approving one does not approve the next:
the D1 migrations, each deployment, each change to the canary secret, each
widening of the rollout, and promotion to stable.

## 1. Controls

Two settings decide whether an account may switch. Both must allow it.

| Setting                        | Kind          | Where                                                        | Values                                                                                                        |
| ------------------------------ | ------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `E2EE_PQ_SWITCH_ENABLED`       | var           | `wrangler.jsonc` (beta) and `wrangler.stable.jsonc` (stable) | `"false"` (the committed default) or `"true"`                                                                 |
| `E2EE_PQ_SWITCH_CANARY_EMAILS` | Worker secret | `wrangler secret put` per Worker                             | comma-separated emails, or exactly `*` for every account; unset, empty, or `*` mixed with emails means nobody |

The key routes must be open to the account too (`E2EE_KEYS_ENABLED`, which
is on in beta, or `E2EE_CANARY_EMAILS`).

- **Semantics.** An account may switch only when
  `E2EE_PQ_SWITCH_ENABLED` is on **and** the canary secret lists its email or
  is exactly `*`. Emails are compared case-insensitively, ignoring surrounding
  spaces. Unlike `E2EE_CANARY_EMAILS`, this list only narrows the flag. It
  never opens anything while the flag is off, and an unset list opens the
  switch to nobody.
- **`*` must be the whole value.** A list that mixes `*` with anything else
  (`*, tester@example.test`, `*,`) is treated as a misconfiguration and
  admits **nobody**, not even the named accounts. To narrow an all-account
  rollout, replace `*` with the list; never append to it.
- **Where it is enforced.** `isE2eePqSwitchEnabled`
  (`packages/cloudflare-adapters`) decides per account. `/api/e2ee/config`
  reports the answer as `pqSwitchEnabled`, and the UI offers the switch only
  then. The Worker enforces the same rule itself: every write that would
  create a PQ floor answers `403 E2EE_PQ_SWITCH_CLOSED` for an account it is
  not open to (`requirePqSwitchOpen`, `apps/web/worker/e2eePqSwitchGate.ts`).
  Those writes are a version 4 device-list append, a version 4 first setup,
  a version 4 replacement identity, a device's PQ key announcement, and a
  version 3 device-approval request (one that carries the new device's PQ
  keys).
- **Never commit identifiers.** Account emails go only in the secret. The
  deployment preflight (`scripts/validate-deployment-config.mjs`) refuses
  the canary list in `vars` unless its value is exactly `*`.

### What "off" means for an account that already switched

Turning the flag off, deleting the secret, or removing an email from the
list stops **new** switches only:

- No new PQ floor: the floor append, a version 4 setup or replacement
  identity, new PQ key announcements and version 3 approval requests are
  refused for accounts that have not switched.
- A **switched** account keeps every path it has. The Worker recognises it
  by its floor (a version 4 entry in any identity generation) and never
  refuses it for the rollout. Its paths are:
  - version 4 device-list appends: adding, approving, upgrading and removing
    devices, and rotations;
  - Seal 2 deliveries and hybrid approvals;
  - hybrid contacts records;
  - **credential migration** (`migratePqCredential`), so its un-migrated
    passkeys and recovery key are never stranded;
  - a version 4 replacement identity.
- A switched account is never pushed back to classical writes. The client's
  floor marker and the Worker both refuse classical account-scoped writes
  after the floor, whatever the flag says.
- `/api/e2ee/config` stops reporting `pqSwitchEnabled` for it. A switched
  account's own paths do not read that field.

Regression tests: `test/e2ee-pq-switch-canary.test.ts` (the semantics, the
config, the Worker gate and switched accounts while closed) and
`test/e2ee-pq-switch.test.ts`. That file covers a server refusal during the
commit and credential migration while closed.

## 2. Preconditions

Check every item and record the evidence (a PR link or command output)
before section 3 opens the switch to anyone.

### Prerequisites on `main`

The Worker gate and this runbook ship ahead of the client flows that use
them. As of this runbook's first version, **no production caller runs the
switch or credential migration**: `commitPqSwitch` and
`migratePqCredential` exist and are tested, but nothing in the app calls
them, and the shipped device-approval client still sends classical-only
requests. A canary account could therefore neither switch nor upgrade a
device. Do not name any account in `E2EE_PQ_SWITCH_CANARY_EMAILS`, and do
not turn the flag on, until **all** of these are merged to `main` and
deployed to the target:

- **#2619** (wave 4C): per-device PQ keys, version 3 device approval, and
  the Settings entry that runs the switch.
- **Wave 6B**: the post-floor client flows, including fresh-browser
  enrollment of a switched account. It has no PR yet.
- **Wave 6C**: the desktop Keychain bridge for host-held PQ device keys. It
  has no PR yet.
- **#2622**: the refusal of plaintext project creates after the PQ floor.
- **Issue #2618 is empty**: every release blocker listed there is closed.

Record each PR's merge commit, and the deployed `build-meta.json` commit
that contains them all, with the evidence for the items below.

### Release checks

1. **Every release blocker in issue #2618 is closed**, and with them **all
   five ADR-024 "Open issues for stage (b)"**, each by a merged PR with its
   regression test:
   1. the contacts fence predicate;
   2. the epoch-wrap fence on every path;
   3. gaps the readback cannot repair;
   4. historical-unlock reach by K₁ reachability;
   5. recovery key first.

   The ADR text must say "Resolved" for each item and cite its PR. Do not
   start while any item still reads `PR #PR_NUMBER` or is unresolved. The
   ADR forbids writing any Seal 2 record before then.

2. **The ADR's "Required tests" for stage (b) exist and pass on `main`.**
   Check each bullet under "Stage (b) — proposed" against a named test, and
   confirm the latest `main` CI (`checks / validate`, `checks / e2e`) is
   green. A bullet without a test blocks the rollout.
3. **The stage (b) code is merged and deployed.** That means the Worker
   routes (waves 3A, 3B and 6A), the client switch (waves 4A and 4B), the
   [prerequisites above](#prerequisites-on-main) and this gate. Confirm with
   the deployed `build-meta.json` commit.
4. **D1 migrations 0074 and 0075 are applied to the target database**
   (`0074_e2ee_pq_account_records.sql`,
   `0075_e2ee_pq_approvals_transitions.sql`). These are manual, owner-approved
   steps. For beta:

   ```bash
   pnpm --filter @openzcad/web exec wrangler d1 migrations list openzcad-beta --remote --config ../../wrangler.jsonc
   ```

   Both must be listed as applied. Until they are, the PQ routes answer
   `503 E2EE_PQ_UNAVAILABLE` and nothing can switch. Stable
   (`openzcad-stable`) needs the same check before section 5.

5. **The macOS desktop app is verified on real hardware by the owner.** The
   `apple-silicon` workflow runs only on the owner's request. The owner runs
   a switch, unlock, device approval and credential migration in the Tauri
   app (WKWebView, host-held PQ device keys). Agents do not dispatch that
   workflow or claim this item.
6. **The independent reviews of each stage (b) PR are recorded** in those
   PRs.

## 3. Canary sequence

Each step needs the owner's go-ahead. Wait at least the watch period before
the next step.

1. **Owner's own test account.** Do this in beta, never with the owner's
   main account.
   1. Set the secret to that one email first:

      ```bash
      pnpm --filter @openzcad/web exec wrangler secret put E2EE_PQ_SWITCH_CANARY_EMAILS --config ../../wrangler.jsonc
      ```

   2. Then land a PR that sets `E2EE_PQ_SWITCH_ENABLED` to `"true"` in
      `wrangler.jsonc` (`vars` only; `previews.vars` stays `"false"`). The
      same PR must update `test/e2ee-pq-switch-flag.test.ts`, whose "is off
      in every official config" test otherwise fails it:
      - expect `"true"` for `wrangler.jsonc` `vars` only, and keep `"false"`
        for `wrangler.stable.jsonc` until section 7;
      - keep the `previews.vars` assertion at `"false"`;
      - keep the assertions that `vars` holds no
        `E2EE_PQ_SWITCH_CANARY_EMAILS` and that `isE2eePqSwitchEnabled` on
        the committed `vars` alone is false (the secret is not in the file).

      Merge it through the queue.

   3. Signed in as the test account, check that `/api/e2ee/config` reports
      `pqSwitchEnabled: true`. Signed in as any other account, check that it
      does not.
   4. Run the switch on a browser **and** on the desktop app, with at least
      one shared encrypted project and one device left offline.
   5. Then exercise each flow and check it works:
      - unlock with each credential;
      - migrate the remaining passkey;
      - approve the offline device when it returns (it must arrive pending
        and upgrade, never receive K₂ by Seal 1);
      - open projects, save versions and share;
      - replace the recovery key.

   Watch period: 2 days.

2. **Small canary.** Add a handful of consenting beta accounts (internal
   first) to the secret, comma-separated. Prefer accounts with several
   devices and shared projects. Watch period: 1 week.
3. **Wider.** Grow the list in steps. Then set the secret to exactly `*` to
   open the switch to every beta account the key routes are open to. Replace
   the whole value; a list that mixes `*` with emails admits nobody. Watch period:
   2 weeks before stable is considered.

## 4. What to watch

Use only the observability that already exists. Add no logging, metrics or
analytics that carry user identifiers (emails, user IDs, device IDs) for
this rollout.

- **Refusal codes from the PQ waves.** The Worker returns these in response
  bodies. It does not log them, so they reach you through canary users'
  reports and the browser's network panel:

  | Code                            | Status | Meaning                                                                 | Expected?                                                                               |
  | ------------------------------- | ------ | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
  | `E2EE_PQ_SWITCH_CLOSED`         | 403    | A floor write for an account the rollout does not include               | Only after a pause, from a page loaded before it                                        |
  | `E2EE_PQ_UNAVAILABLE`           | 503    | Migrations 0074 and 0075 are missing, or a PQ key record is unavailable | Never once the preconditions hold: stop and check D1                                    |
  | `E2EE_PQ_UPGRADE_REQUIRED`      | 409    | A pending device tried to wrap an epoch or Commit                       | Occasional; it clears when the device is approved                                       |
  | `E2EE_PQ_SEAL_REQUIRED`         | 409    | A Seal 1 delivery after the floor                                       | Never from current clients: investigate as a client bug                                 |
  | `E2EE_PQ_FLOOR_HYBRID_REQUIRED` | 400    | A classical signature after the floor                                   | Never from current clients: investigate                                                 |
  | `E2EE_PQ_SWITCHED`              | 409    | A classical approval request for a switched account                     | Old page or client; the user approves from another device                               |
  | `E2EE_ACCOUNT_KEY_STALE`        | 409    | An epoch wrap under a replaced account key (K₁ after the floor)         | Retryable, and the client retries; repeated reports from one user mean a stuck catch-up |
  | `E2EE_HISTORICAL_WRAP_CONFLICT` | 409    | The account changed under the floor append                              | The client restages; repeated reports mean a race worth investigating                   |
  | `E2EE_CONTACTS_CONFLICT`        | 409    | The contacts list moved during the floor append                         | The client restages up to three times                                                   |

- **Worker health.** Use the Cloudflare dashboard for the Worker: the error
  rate, 5xx counts and Workers Observability "issues" (already enabled in
  `wrangler.jsonc`; invocation logs stay off). A rise in 5xx or new uncaught
  exceptions after a step is a reason to pause.
- **Aggregate D1 state.** Read-only queries with counts only, never row
  contents:

  ```bash
  # Accounts that have switched (a version 4 entry in any generation):
  pnpm --filter @openzcad/web exec wrangler d1 execute openzcad-beta --remote \
    --config ../../wrangler.jsonc --command "SELECT COUNT(DISTINCT user_id) AS switched FROM e2ee_device_list_entries WHERE substr(entry, 1, 5) = 'T1pEB'"
  ```

  The count must never exceed the number of accounts the canary has
  included so far. It must never fall: a switched account cannot go back.
  The `T1pEB` prefix is the stored text of every version 4 entry
  (`PQ_DEVICE_LIST_ENTRY_PREFIX`, `apps/web/worker/e2eePqFloor.ts`).

- **The canary users themselves.**
  - A device that cannot unlock.
  - A project that will not open.
  - A share that fails.
  - A device that stays pending after its approval.

## 5. Pausing

Pause on any unexplained `E2EE_PQ_SEAL_REQUIRED`,
`E2EE_PQ_FLOOR_HYBRID_REQUIRED` or `E2EE_PQ_UNAVAILABLE` report, on a
lockout report, or on a 5xx rise.

- **Fastest: change the secret.** Each command deploys a new Worker version
  with the secret straight away, without a PR.
  - Remove the affected emails with `wrangler secret put` and a shorter
    list.
  - Or stop all new switches with:

    ```bash
    pnpm --filter @openzcad/web exec wrangler secret delete E2EE_PQ_SWITCH_CANARY_EMAILS --config ../../wrangler.jsonc
    ```

- **Durable: turn the flag off.** Deleting the secret above is still the
  immediate pause; this follows it. Land a PR that sets
  `E2EE_PQ_SWITCH_ENABLED` back to `"false"` in the paused channel's config
  (`wrangler.jsonc` for beta, `wrangler.stable.jsonc` for stable). Use it
  when the pause will last, so a later secret change cannot reopen the
  switch by accident. The same PR reverses that channel's edit to
  `test/e2ee-pq-switch-flag.test.ts` from section 3 or 7: "is off in every
  official config" expects `"false"` for that file's `vars` again, keeping
  the `previews.vars` and no-canary-in-`vars` assertions. Without it the
  PR fails CI.
  - Beta deploys from `main` on every merge, so the beta flag is off once
    the PR merges.
  - Stable picks the change up only when it is next promoted (section 7).
    Until then the stable secret deletion is the pause, so delete it with
    `--config ../../wrangler.stable.jsonc`, then promote the flag PR's
    commit by hand as in section 7.

**What pausing does:**

- No account that has not switched can start or prepare a switch.
- `/api/e2ee/config` stops offering the switch.
- A switch in progress on an open page is refused at its floor append with
  `E2EE_PQ_SWITCH_CLOSED`, which the client reports as "not available". The
  account stays classical and nothing was stored.

**What pausing does not do:**

- It does not un-switch any account. Switched accounts keep their PQ keys
  and every path listed in [section 1](#what-off-means-for-an-account-that-already-switched),
  including credential migration.
- It does not delete or rewrite any record.
- There is no rollback to classical keys for a switched account. The ADR
  forbids it (Anti-downgrade), and nothing in this runbook attempts it. A
  defect that affects switched accounts is fixed forward, in code.

## 6. Support: a user who lost their recovery key

An account without its recovery key **cannot switch**. This is by design
(ADR-024, "Access preservation and limits", and open issue 5, "Recovery key
first").

- The prepare phase verifies the recovery key end to end before it touches
  anything. Without the key it refuses with `wrong-recovery-key` and
  changes no project state.
- That account stays classical. It keeps working exactly as before the
  rollout. Nothing is lost by not switching.
- To switch later, the user first gets a new recovery key. Identity
  replacement ("Replace recovery key" in Settings › Encryption) is that
  separate path. It issues a new recovery key while the user still has a
  working device or passkey. After
  that, the switch can be run again.
- If the user has no device, passkey or recovery key left, the account's
  encrypted data cannot be recovered by anyone. There is no escrow. This is
  unrelated to the switch.
- Support never asks for a recovery key, and never adds a user to the
  canary list as a workaround. The list does not bypass the recovery check.

## 7. Promotion to stable (owner only)

Stable is a separate, owner-authorised step. An agent may prepare it but
never performs it.

1. Beta has completed section 3 through the `*` step and its watch period
   with no open pause reason.
2. The owner applies migrations 0074 and 0075 to `openzcad-stable`, and
   confirms them:

   ```bash
   pnpm --filter @openzcad/web exec wrangler d1 migrations list openzcad-stable --remote --config ../../wrangler.stable.jsonc
   ```

3. The owner promotes the stage (b) code with the **Promote stable**
   workflow (`docs/release-channels.md`); Workers Builds then runs
   `deploy:stable` from `stable`. `E2EE_PQ_SWITCH_ENABLED` stays `"false"` in
   `wrangler.stable.jsonc` for that promotion.
4. **How promotion is held.** Merging to `main` never changes stable;
   moving `stable` does, and only `promote-stable.yml` can move it. That
   workflow runs **daily at 10:00 UTC** on the latest `main`, as well as by
   hand. Its `promote` job runs in the `stable-release` environment, whose
   required reviewer (the owner) must approve every run's push, the daily
   one included; until then the run waits after `plan` and nothing moves.
   So a stable flag change reaches users exactly when the owner approves a
   promotion run whose target includes it, whether that run is daily or
   manual.
   - Before relying on this, confirm in Settings → Environments that
     `stable-release` still has its required reviewer. Without one, the
     daily run promotes whatever `main` holds.
   - While `main` holds a stable flag change the owner has not approved for
     release, the owner **rejects** each promotion run whose `plan` summary
     lists it, the daily ones included. Other work can still go out by hand
     to the commit just before it:
     `gh workflow run promote-stable.yml --ref main -f commit=<sha>`.
     Promotion only fast-forwards, so once `stable` passes the flag commit,
     the flag is live.
   - `gh workflow run promote-stable.yml --ref main -f dry_run=true` (or
     `pnpm promote:stable <sha>`) lists the commits a promotion would take,
     to check for the flag commit.
5. **The stable flag PR.** It sets `E2EE_PQ_SWITCH_ENABLED` to `"true"` in
   `wrangler.stable.jsonc` `vars`, and updates
   `test/e2ee-pq-switch-flag.test.ts` to expect `"true"` for that file's
   `vars`, keeping the `previews.vars` and no-canary-in-`vars` assertions as
   in section 3. Open it with the `hold` label, so no agent arms
   auto-merge. **Do not merge it** until the owner has done both of these:
   1. set the stable canary secret to the owner's test account and
      confirmed it is in place:

      ```bash
      pnpm --filter @openzcad/web exec wrangler secret put E2EE_PQ_SWITCH_CANARY_EMAILS --config ../../wrangler.stable.jsonc
      pnpm --filter @openzcad/web exec wrangler secret list --config ../../wrangler.stable.jsonc
      ```

      The flag is still off on stable, so the secret alone opens nothing.

   2. approved the stable release of the flag, meaning the owner will
      approve the promotion run that carries it.

   Then merge the PR, and promote its merge commit by hand
   (`-f commit=<sha>`) or approve the next daily run. Until then, reject
   any other run whose plan includes it, as in step 4.

6. The stable canary then repeats section 3 against the stable Worker
   (`--config ../../wrangler.stable.jsonc` for the secret):
   - the owner's test account;
   - a small list;
   - then exactly `*`.
