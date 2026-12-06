/**
 * Account records sealed or MAC'd under the account key, carried across a
 * rotation of that key (ADR-024, Account-key rotation; #2618). A device or
 * passkey removal, a recovery-key replacement and the post-quantum switch
 * each replace the key: the account's settings, its link names, its
 * cancelled invitations and its assistant consents. The project preference
 * has its own path (`projectPreferences.ts`). Library folders are not
 * carried: a device rebuilds them from its own copy.
 *
 * A record under a replaced key is carried over only when it is exactly the
 * one this device accepted (`acceptedRecords.ts`; consents keep theirs in
 * `ConsentPinStore.seen`): the replaced key vouches for nothing else, since
 * a removed device, or a K₁ recovered from a Seal 1 copy, can write any
 * other record under it, at any sequence. Readers apply the same rule, so
 * a device that missed the carry-over opens what it accepted itself, and a
 * record no device vouches for is replaced by the next save of any device
 * rather than holding it up.
 *
 * Three steps make that hold when a page closes at the wrong moment:
 * - Before a rotation commits, the page reads every record kind under the
 *   key it is about to replace (`onBeforeAccountKeyRotation`), so it
 *   accepts what the account holds, not only what it last saw.
 * - Once the key in this page's cache changes, it carries each kind over,
 *   opening the old records with the key it held until then.
 * - The commitment it last carried the records to is kept in device
 *   storage. An unlock under any other key (the page closed before the
 *   carry-over finished, or another device rotated) carries them over
 *   again, through the account-key history, until every kind succeeds. A
 *   kind whose route is closed to this account for now (link names and
 *   consents while encrypted projects are off) is not asked, and keeps the
 *   carry-over pending: the flag may come back over records that are still
 *   there. Cancelled invitations are readable whatever the flags; only
 *   their write waits for sharing.
 */
import type { E2eeConfigResponse } from '@openzcad/shared';
import { realmStorageName } from '../deploymentRealm';
import {
  onAccountKeyRemembered,
  onBeforeAccountKeyRotation,
  unlockedAccount,
  type UnlockedAccount
} from './unlockedKeys';

const CARRIED_PREFIX = realmStorageName('openzcad.e2ee.recordsCarriedTo.v1');
/** This visit's copy, for a browser that refuses device storage. */
const carriedThisVisit = new Map<string, string>();

/** The account-key commitment this device last carried its records to. */
export function recordsCarriedTo(userId: string): string | null {
  try {
    const stored = globalThis.localStorage?.getItem(
      `${CARRIED_PREFIX}:${userId}`
    );
    if (stored) return stored;
  } catch {
    // This visit's copy below.
  }
  return carriedThisVisit.get(userId) ?? null;
}

function recordCarriedTo(userId: string, commitment: string): void {
  carriedThisVisit.set(userId, commitment);
  try {
    globalThis.localStorage?.setItem(`${CARRIED_PREFIX}:${userId}`, commitment);
  } catch {
    // This visit's copy still holds it.
  }
}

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
export async function carryOverAccountRecords(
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

/** One carry-over at a time per account, in the order unlocks happened. */
const queues = new Map<string, Promise<void>>();

function carryOver(
  userId: string,
  next: UnlockedAccount,
  previous: Uint8Array | null
): void {
  const run = async () => {
    try {
      // Only while that key is still this page's, and still not carried.
      if (unlockedAccount(userId) !== next) return;
      if (recordsCarriedTo(userId) === next.commitment) return;
      const complete = await carryOverAccountRecords(userId, previous);
      if (complete && unlockedAccount(userId) === next)
        recordCarriedTo(userId, next.commitment);
    } finally {
      previous?.fill(0);
    }
  };
  const queued = (queues.get(userId) ?? Promise.resolve())
    .then(run)
    .catch(() => undefined);
  queues.set(userId, queued);
  void queued.finally(() => {
    if (queues.get(userId) === queued) queues.delete(userId);
  });
}

let installed: (() => void) | null = null;

/**
 * Listens for account keys entering this page's cache, and for rotations
 * about to commit. The page installs it once.
 */
export function installAccountRecordRotation(): () => void {
  installed?.();
  const removeRemembered = onAccountKeyRemembered((userId, next, previous) => {
    const carried = recordsCarriedTo(userId);
    if (carried === next.commitment || (carried === null && !previous)) {
      // Nothing replaced since this device last carried its records (or the
      // first unlock it keeps a mark for): note the key and move on.
      previous?.accountKey.fill(0);
      if (carried === null) recordCarriedTo(userId, next.commitment);
      return;
    }
    carryOver(userId, next, previous?.accountKey ?? null);
  });
  const removeBefore = onBeforeAccountKeyRotation((userId) =>
    carryOverAccountRecords(
      userId,
      undefined,
      // The key the rotation is about to replace: a read accepts nothing
      // once another key is current.
      unlockedAccount(userId)?.commitment ?? null
    )
  );
  const remove = () => {
    removeRemembered();
    removeBefore();
  };
  installed = remove;
  return () => {
    remove();
    if (installed === remove) installed = null;
  };
}
