/**
 * The account-record carry-over itself (ADR-024, Account-key rotation;
 * #2618): reads every record kind, opens one under a replaced key only when
 * it is the record this device accepted, and writes it under the current
 * key. `accountRecordRotation.ts` explains when it runs and why.
 *
 * It lived in `accountRecordRotation.ts`, which the page installs at launch.
 * Only a change of account key reaches this half, and its first step reads
 * the account's encryption config over the network, so it loads when a
 * rotation needs it instead of with the app: the entry chunk stays under its
 * size budget (scripts/report-bundle-sizes.mjs) by moving code that one
 * event reaches out of it. Its callers go through `carryOverAccountRecords`
 * there, which reports a module that cannot load as "try again".
 */
import type { E2eeConfigResponse } from '@openzcad/shared';
import { unlockedAccount, type UnlockedAccount } from './unlockedKeys';

/** A route closed to this account for now (501). */
function closedRoute(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 501;
}

/** A 404: on its own it says nothing about whether the route exists. */
function notFound(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 404;
}

async function readConfig(): Promise<E2eeConfigResponse> {
  const { createE2eeApi } = await import('./e2eeApi');
  return createE2eeApi().config();
}

/**
 * Link names and assistant consents live behind encrypted projects: their
 * routes answer 501 while those are closed to this account. That is a
 * rollout flag, so a closed route may open again over records that are
 * already there: closed means "not now", never "nothing to carry".
 */
const projectsOpen = (config: E2eeConfigResponse): boolean =>
  config.enabled && config.projectsEnabled === true;

/**
 * This deployment has no cancelled-invitations route at all (a Worker from
 * before it): one that has it says so in its config. A 404 alone is not
 * enough (#2661 re-check): the route answers an account with no record
 * `200 record: null`, so a 404 from a deployment that has it is a failure
 * to retry, not "nothing to carry".
 */
const tombstoneRouteAbsent = (config: E2eeConfigResponse): boolean =>
  config.invitationTombstones !== true;

/**
 * Carries every record kind over to the current key, opening one under a
 * replaced key with `previousKey` (when this page held it) or the history,
 * only when it is the record this device accepted. Before a rotation
 * commits (`onBeforeAccountKeyRotation`, with `replacing`, the commitment
 * of the key about to be replaced), the same pass reads and accepts each
 * record under that key: this device's own evidence or not, that is the
 * account's current content.
 *
 * One kind that fails leaves the others. Resolves true once every kind is
 * done, false when one should be tried again: a failure, or a route closed
 * to this account for now, which is not asked (no 501s) and stays pending
 * until a later unlock finds it open.
 */
export async function carryAccountRecords(
  userId: string,
  previousKey?: Uint8Array | null,
  replacing?: string | null
): Promise<boolean> {
  const accountApi = import('../api');
  // Only link names and consents wait on it, and a cancelled-invitations
  // 404; a failure leaves those pending, not the others.
  const config = readConfig();
  config.catch(() => undefined);
  let complete = true;
  /** Only while encrypted projects are open; closed, or a 501, is pending. */
  const projectRecord =
    (carry: () => Promise<unknown>) => async (): Promise<unknown> => {
      if (!projectsOpen(await config)) {
        complete = false;
        return;
      }
      try {
        await carry();
      } catch (error) {
        if (!closedRoute(error)) throw error;
        complete = false;
      }
    };
  /**
   * The page's current account key, and its commitment: before a rotation
   * only while it is still the key that rotation replaces, so a read that
   * outlived the rotation's wait accepts nothing as current-key content.
   */
  const current = (): UnlockedAccount | null => {
    const account = unlockedAccount(userId);
    if (!account) return null;
    if (replacing && account.commitment !== replacing) return null;
    return account;
  };
  const kinds: (() => Promise<unknown>)[] = [
    async () => {
      const { carryOverAccountSettings } = await accountApi;
      await carryOverAccountSettings(userId, previousKey);
    },
    projectRecord(async () => {
      const { carryOverPageShareLinkNames } =
        await import('./sealedShareLinkNames');
      await carryOverPageShareLinkNames(userId, previousKey);
    }),
    // Cancelled invitations: the Worker serves the record to read whatever
    // the account's rollout flags, so this kind waits on no config. Read
    // whatever this device holds of it: before a rotation, the record
    // under the key about to be replaced is the account's own, and a device
    // that never opened it (another device cancelled) accepts it here, or
    // the cancellation would read as superseded once the key is replaced.
    async () => {
      const [
        { sealedInvitationTombstones },
        { createE2eeInvitationsApi },
        { desktopFetch },
        { invitationStore },
        { accountKeyByCommitment }
      ] = await Promise.all([
        import('./invitationTombstones'),
        import('@openzcad/shared'),
        import('../desktopBridge'),
        import('./invitationStore'),
        import('./sealedSettings')
      ]);
      const api = createE2eeInvitationsApi(desktopFetch);
      /** The route answered here: a later 404 is a failure, whatever the config. */
      let reached = false;
      try {
        await sealedInvitationTombstones({
          userId,
          api: {
            tombstones: async () => {
              const snapshot = await api.tombstones();
              reached = true;
              return snapshot;
            },
            saveTombstones: (request) => api.saveTombstones(request)
          },
          local: invitationStore(),
          currentKey: () => current()?.accountKey.slice() ?? null,
          keyEpoch: () => current()?.commitment ?? null,
          keyFor: (commitment) => accountKeyByCommitment(userId, commitment),
          previousKey
        }).carryOver();
      } catch (error) {
        // No such route on this deployment: no record to carry. Its config
        // decides that, never the 404 alone, and never once the route has
        // answered (a Worker from before the config field still serves it).
        if (notFound(error) && !reached && tombstoneRouteAbsent(await config))
          return;
        // A write while sharing is closed: pending until it opens.
        if (closedRoute(error)) {
          complete = false;
          return;
        }
        throw error;
      }
    },
    projectRecord(async () => {
      const consent = await import('./assistantConsent');
      const ctx = consent.assistantConsentContext(userId);
      if (!ctx) throw new Error('Unlock encryption first.');
      if (!(await consent.resealConsentsAfterRotation(ctx, previousKey)))
        throw new Error('A consent is still to be carried over.');
    }),
    // A live local agent's consents (L21 B5): records of their own kind.
    projectRecord(async () => {
      const consent = await import('./assistantConsent');
      const ctx = consent.liveAgentConsentContext(userId);
      if (!ctx) throw new Error('Unlock encryption first.');
      if (!(await consent.resealConsentsAfterRotation(ctx, previousKey)))
        throw new Error('A live agent consent is still to be carried over.');
    })
  ];
  // All at once: each reads and writes a record of its own. Before a
  // rotation the time does matter (`BEFORE_ROTATION_MS`): one kind that
  // waits, on the config or a slow route, must not hold back another's
  // read until the rotation has committed without it (#2661 re-check).
  await Promise.all(
    kinds.map((kind) =>
      kind().catch(() => {
        complete = false;
      })
    )
  );
  return complete;
}
