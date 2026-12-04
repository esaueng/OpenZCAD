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
 *   again, through the account-key history, until every kind succeeds.
 */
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

/** A route closed to this account (501): nothing there to carry. */
function closedRoute(error: unknown): boolean {
  return (error as { status?: unknown } | null)?.status === 501;
}

/**
 * Whether encrypted projects are open to this account: link names,
 * cancelled invitations and assistant consents exist only then, and their
 * routes answer 501 otherwise.
 */
async function projectRecordsOpen(): Promise<boolean> {
  const { createE2eeApi } = await import('./e2eeApi');
  const config = await createE2eeApi().config();
  return config.enabled && config.projectsEnabled === true;
}

/**
 * Carries every record kind over to the current key, opening one under a
 * replaced key with `previousKey` (when this page held it) or the history,
 * only when it is the record this device accepted. One kind that fails
 * leaves the others. Resolves true once every kind is done, false when one
 * should be tried again.
 */
export async function carryOverAccountRecords(
  userId: string,
  previousKey?: Uint8Array | null
): Promise<boolean> {
  const open = projectRecordsOpen();
  // Awaited by each project kind below; a failure fails those, not the page.
  open.catch(() => undefined);
  // Only where encrypted projects are open; a closed route has nothing.
  const projectRecord =
    (carry: () => Promise<unknown>) => async (): Promise<unknown> => {
      if (!(await open)) return;
      try {
        await carry();
      } catch (error) {
        if (!closedRoute(error)) throw error;
      }
    };
  const kinds: (() => Promise<unknown>)[] = [
    async () => {
      const { carryOverAccountSettings } = await import('../api');
      await carryOverAccountSettings(userId, previousKey);
    },
    projectRecord(async () => {
      const { carryOverPageShareLinkNames } =
        await import('./sealedShareLinkNames');
      await carryOverPageShareLinkNames(userId, previousKey);
    }),
    projectRecord(async () => {
      const [
        { sealedInvitationTombstones },
        { createE2eeInvitationsApi },
        { desktopFetch },
        { invitationStore },
        { accountKeyByCommitment },
        { localStorageTombstonePins },
        { acceptedRecords }
      ] = await Promise.all([
        import('./invitationTombstones'),
        import('@openzcad/shared'),
        import('../desktopBridge'),
        import('./invitationStore'),
        import('./sealedSettings'),
        import('./invitationTombstonePins'),
        import('./acceptedRecords')
      ]);
      const local = invitationStore();
      // A device that never saw the record and cancelled nothing vouches
      // for nothing and has nothing to add: no request (the route is also
      // closed where sharing is).
      if (
        localStorageTombstonePins(userId).read() === 0 &&
        acceptedRecords('invitation-tombstones', userId).read() === null &&
        (await local.cancelledHere(userId)).length === 0
      )
        return;
      await sealedInvitationTombstones({
        userId,
        api: createE2eeInvitationsApi(desktopFetch),
        local,
        currentKey: () => unlockedAccount(userId)?.accountKey.slice() ?? null,
        keyFor: (commitment) => accountKeyByCommitment(userId, commitment),
        previousKey
      }).carryOver();
    }),
    projectRecord(async () => {
      const consent = await import('./assistantConsent');
      const ctx = consent.assistantConsentContext(userId);
      if (!ctx) throw new Error('Unlock encryption first.');
      if (!(await consent.resealConsentsAfterRotation(ctx, previousKey)))
        throw new Error('A consent is still to be carried over.');
    })
  ];
  // One after another: each reads and writes the account, and a rotation
  // is rare enough that the time does not matter.
  let complete = true;
  for (const kind of kinds) {
    try {
      await kind();
    } catch {
      complete = false;
    }
  }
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
    carryOverAccountRecords(userId)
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
