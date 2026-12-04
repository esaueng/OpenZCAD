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
 *   kind whose route is closed to this account for now (encrypted projects
 *   or sharing off) is not asked, and keeps the carry-over pending: the
 *   flag may come back over records that are still there.
 */
import type * as AccountApi from '../api';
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

/** Which record routes are open to this account now. */
interface OpenRoutes {
  /** Link names, cancelled invitations and assistant consents. */
  readonly projects: boolean;
  /** Cancelled invitations, which also need project sharing. */
  readonly sharing: boolean;
}

/**
 * Link names, cancelled invitations and assistant consents live behind
 * encrypted projects, and cancelled invitations behind sharing too: their
 * routes answer 501 while those are closed to this account. Both are
 * rollout flags, so a closed route may open again over records that are
 * already there: closed means "not now", never "nothing to carry".
 */
async function openRoutes(
  accountApi: Promise<typeof AccountApi>
): Promise<OpenRoutes> {
  const [{ createE2eeApi }, { api }] = await Promise.all([
    import('./e2eeApi'),
    accountApi
  ]);
  const config = await createE2eeApi().config();
  const projects = config.enabled && config.projectsEnabled === true;
  if (!projects) return { projects, sharing: false };
  const { sharingEnabled } = await api.collaborationCapabilities();
  return { projects, sharing: sharingEnabled === true };
}

/**
 * Carries every record kind over to the current key, opening one under a
 * replaced key with `previousKey` (when this page held it) or the history,
 * only when it is the record this device accepted. Before a rotation
 * commits, the same pass reads and accepts each record under the key about
 * to be replaced (`onBeforeAccountKeyRotation`): this device's own
 * evidence or not, that is the account's current content.
 *
 * One kind that fails leaves the others. Resolves true once every kind is
 * done, false when one should be tried again: a failure, or a route closed
 * to this account for now, which is not asked (no 501s) and stays pending
 * until a later unlock finds it open.
 */
export async function carryOverAccountRecords(
  userId: string,
  previousKey?: Uint8Array | null
): Promise<boolean> {
  const accountApi = import('../api');
  const routes = openRoutes(accountApi);
  // Awaited by each project kind below; a failure fails those, not the page.
  routes.catch(() => undefined);
  let complete = true;
  /** Only while its route is open; closed, or a 501, leaves it pending. */
  const projectRecord =
    (open: (routes: OpenRoutes) => boolean, carry: () => Promise<unknown>) =>
    async (): Promise<unknown> => {
      if (!open(await routes)) {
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
  const kinds: (() => Promise<unknown>)[] = [
    async () => {
      const { carryOverAccountSettings } = await accountApi;
      await carryOverAccountSettings(userId, previousKey);
    },
    projectRecord(
      (routes) => routes.projects,
      async () => {
        const { carryOverPageShareLinkNames } =
          await import('./sealedShareLinkNames');
        await carryOverPageShareLinkNames(userId, previousKey);
      }
    ),
    projectRecord(
      (routes) => routes.sharing,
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
        // Read whatever this device holds of it: before a rotation, the
        // record under the key about to be replaced is the account's own,
        // and a device that never opened it (it cancelled nothing, another
        // device did) accepts it here, or the cancellation would read as
        // superseded once the key is replaced.
        await sealedInvitationTombstones({
          userId,
          api: createE2eeInvitationsApi(desktopFetch),
          local: invitationStore(),
          currentKey: () => unlockedAccount(userId)?.accountKey.slice() ?? null,
          keyFor: (commitment) => accountKeyByCommitment(userId, commitment),
          previousKey
        }).carryOver();
      }
    ),
    projectRecord(
      (routes) => routes.projects,
      async () => {
        const consent = await import('./assistantConsent');
        const ctx = consent.assistantConsentContext(userId);
        if (!ctx) throw new Error('Unlock encryption first.');
        if (!(await consent.resealConsentsAfterRotation(ctx, previousKey)))
          throw new Error('A consent is still to be carried over.');
      }
    )
  ];
  // One after another: each reads and writes the account, and a rotation
  // is rare enough that the time does not matter.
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
