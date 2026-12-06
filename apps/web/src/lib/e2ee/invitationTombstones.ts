/**
 * The invitations this account cancelled, for its own devices only (L11
 * plan of 2026-11-25, §3.4; ADR-024 amendment 2026-11-25). The Worker says
 * which invitations are pending, accepted or revoked, and an actively
 * malicious one could keep listing a cancelled invitation as pending. So a
 * cancellation also lands here, in one account record sealed under the
 * account key (`INVITATION_TOMBSTONES_RECORD`, the sealed-records layout),
 * and the account's devices renew, and add an acceptance of, no invitation
 * named here (`invitationRenewal.ts`, `addInvitedMember`). A device that
 * cannot read the record (keys locked, an altered record, one older than
 * the newest sequence this device saw, or none where it saw one) renews
 * and adds nothing: it fails closed.
 *
 * After a rotation of the account key, a record under the replaced key
 * counts only when it is exactly the one this device accepted, which it
 * then seals under the new key (#2618). Any other such record vouches for
 * nothing: this device answers from its own copy, which holds every record
 * it accepted, and its next write replaces the record. A device whose copy
 * is all a removed device left is never stuck on it.
 *
 * What remains is the limit every sealed record has: the server can
 * withhold or roll back the record for a device that never saw the newer
 * one. Every statement's renewal chain ends 30 days after it began
 * (`MAX_PROJECT_INVITATION_CHAIN_MS`), so that is the most a server can
 * keep a cancelled invitation alive. Tombstones older than
 * `INVITATION_TOMBSTONE_KEEP_MS` are dropped when the record is sealed: no
 * statement of theirs is valid any more.
 */
import {
  accountKeyCommitment,
  fromBase64Url,
  INVITATION_TOMBSTONES_RECORD,
  MAX_PROJECT_INVITATION_CHAIN_MS,
  openRecord,
  readSealedRecordHeader,
  sealRecord,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import {
  E2eeInvitationApiError,
  type E2eeInvitationTombstonesSnapshot,
  type E2eeInvitationsApi
} from '@openzcad/shared';
import {
  localStorageTombstonePins,
  type TombstoneSequencePins
} from './invitationTombstonePins';
import {
  acceptedRecords,
  recordDigest,
  type AcceptedRecords
} from './acceptedRecords';
import { declineInvitation, type InvitationContext } from './invitations';
import type { InvitationStore } from './invitationStore';

/** How long a tombstone is kept: past every statement it could stop. */
export const INVITATION_TOMBSTONE_KEEP_MS =
  MAX_PROJECT_INVITATION_CHAIN_MS + 30 * 24 * 60 * 60 * 1000;

export interface InvitationTombstones {
  /**
   * The invitation ids this account cancelled. Throws when the record
   * cannot be read here: callers then renew and add nothing.
   */
  cancelled(): Promise<ReadonlySet<string>>;
  /** Records a cancellation; throws when it could not be stored. */
  cancel(invitationId: string): Promise<void>;
}

export class InvitationTombstonesUnavailable extends Error {
  override readonly name = 'InvitationTombstonesUnavailable';
}

interface Book {
  readonly version: 1;
  /** Invitation id → when it was cancelled (Unix ms). */
  readonly invitations: Readonly<Record<string, number>>;
}

function parseBook(value: unknown): Book | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const book = value as { version?: unknown; invitations?: unknown };
  if (book.version !== 1) return null;
  const entries = book.invitations;
  if (!entries || typeof entries !== 'object' || Array.isArray(entries))
    return null;
  const invitations: Record<string, number> = {};
  for (const [id, at] of Object.entries(entries)) {
    if (
      id.length > 0 &&
      id.length <= 128 &&
      typeof at === 'number' &&
      Number.isSafeInteger(at) &&
      at >= 0
    ) {
      invitations[id] = at;
    }
  }
  return { version: 1, invitations };
}

export interface SealedTombstonesDeps {
  readonly userId: string;
  readonly api: Pick<E2eeInvitationsApi, 'tombstones' | 'saveTombstones'>;
  /** A copy of the current account key, or null while locked. */
  currentKey(): Uint8Array | null;
  /**
   * Which account key is current now (its commitment), read at once, or
   * null while locked. A read that classified the record against one key
   * accepts nothing, and answers nothing, when another became current while
   * it awaited (#2618): the record it took as current-key content may be
   * under the key a rotation just replaced, and one it took as under a
   * replaced key may be the new key's own. It is synchronous on purpose: a
   * check that awaits (hashing the key again) leaves the same gap open
   * (#2661 re-check).
   */
  keyEpoch(): string | null;
  /**
   * An account key of this account by its commitment
   * (`accountKeyByCommitment`, every identity generation): null for a key
   * this account never had (or a newer one this page has not caught up
   * with); throws when it cannot tell.
   */
  keyFor(commitment: Uint8Array): Promise<Uint8Array | null>;
  /**
   * The key this page held until a rotation, tried before `keyFor` for the
   * record this device accepted. A key source only: it vouches for nothing.
   */
  readonly previousKey?: Uint8Array | null;
  /**
   * This device's own copy (`InvitationStore`, IndexedDB): what it
   * cancelled and what any record it opened named. Every answer is the
   * union of it and the account's record.
   */
  readonly local: Pick<InvitationStore, 'rememberCancelled' | 'cancelledHere'>;
  readonly pins?: TombstoneSequencePins;
  /** The record this device last accepted (`acceptedRecords.ts`). */
  readonly accepted?: AcceptedRecords;
  readonly now?: () => number;
}

const unavailable = (why: string): never => {
  throw new InvitationTombstonesUnavailable(
    `Cancelled invitations cannot be read on this device: ${why}`
  );
};

/** The account's record as this device may use it. */
interface ReadRecord {
  readonly snapshot: E2eeInvitationTombstonesSnapshot;
  readonly book: Book;
  readonly sequence: number;
  /**
   * Sealed under a replaced account key. When it is the record this device
   * accepted, `book` is its content, to be sealed again under the current
   * key; otherwise (`superseded`) it vouches for nothing and `book` is
   * empty: this device answers from its own copy, as for no record, and its
   * next write replaces it.
   */
  readonly replaced: boolean;
  readonly superseded: boolean;
}

export type SealedInvitationTombstones = InvitationTombstones & {
  /**
   * After a rotation (`accountRecordRotation.ts`): seals the record under
   * the current key when it is still under a replaced one and this device
   * vouches for it, or when this device holds a cancellation it lacks.
   * Throws when that write failed, so the carry-over is tried again.
   */
  carryOver(): Promise<void>;
};

/** The account's sealed tombstones over the invitation routes. */
export function sealedInvitationTombstones(
  deps: SealedTombstonesDeps
): SealedInvitationTombstones {
  const pins = deps.pins ?? localStorageTombstonePins(deps.userId);
  const accepted =
    deps.accepted ?? acceptedRecords('invitation-tombstones', deps.userId);
  const now = deps.now ?? Date.now;

  /**
   * The account's record and, in `union`, it together with this device's
   * copy, which takes whatever the record names. The record alone is not
   * enough: two devices that seal from the same revision write the same
   * sequence, and the server could serve either to both.
   */
  async function read(): Promise<
    ReadRecord & { union: Record<string, number> }
  > {
    // The answer stands only while the key it was read under is still
    // current, through the local copy's awaits too, and with no record
    // (#2661 re-check): a newer key may come with a cancellation sealed
    // under it.
    const epoch = deps.keyEpoch();
    const record = await readRecord();
    const union: Record<string, number> = {};
    for (const { invitationId, cancelledAt } of await deps.local.cancelledHere(
      deps.userId
    )) {
      union[invitationId] = cancelledAt;
    }
    for (const [id, at] of Object.entries(record.book.invitations)) {
      if (union[id] === undefined) {
        union[id] = at;
        await deps.local
          .rememberCancelled(deps.userId, { invitationId: id, cancelledAt: at })
          .catch(() => undefined);
      } else union[id] = Math.min(union[id], at);
    }
    if (deps.keyEpoch() !== epoch)
      unavailable('your account key changed while it was read.');
    return { ...record, union };
  }

  /** The commitment of the current account key, or null while locked. */
  async function currentCommitment(): Promise<string | null> {
    const key = deps.currentKey();
    if (!key) return null;
    try {
      return toHex(await accountKeyCommitment(key));
    } finally {
      key.fill(0);
    }
  }

  /** `keyFor`, with a failure to reach the history read as unavailable. */
  async function historyKey(
    commitment: Uint8Array
  ): Promise<Uint8Array | null> {
    try {
      return await deps.keyFor(commitment);
    } catch {
      return unavailable('your earlier account keys could not be reached.');
    }
  }

  async function readRecord(): Promise<ReadRecord> {
    const snapshot = await deps.api.tombstones();
    const floor = pins.read();
    if (!snapshot.record) {
      if (floor > 0) unavailable('the server no longer holds the record.');
      return {
        snapshot,
        book: { version: 1, invitations: {} },
        sequence: 0,
        replaced: false,
        superseded: false
      };
    }
    const sealed = fromBase64Url(snapshot.record);
    const header = readSealedRecordHeader(INVITATION_TOMBSTONES_RECORD, sealed);
    if (header.sequence < floor) {
      unavailable('the server answered with an older record.');
    }
    const commitment = toHex(header.commitment);
    // Read together, before any await: `current` is the key `epoch` names.
    const epoch = deps.keyEpoch();
    const current = await currentCommitment();
    if (epoch === null || current === null)
      return unavailable('unlock encryption first.');
    /**
     * Whatever this read concluded holds only while the key it classified
     * the record against is still the current one. Checked with no await
     * between it and what the read then does.
     */
    const keyChanged = () =>
      deps.keyEpoch() !== epoch
        ? unavailable('your account key changed while it was read.')
        : undefined;
    const digest = await recordDigest(snapshot.record);
    const replaced = commitment !== current;
    let key: Uint8Array | null;
    if (!replaced) {
      key = await deps.keyFor(header.commitment);
    } else if (
      deps.previousKey &&
      commitment === toHex(await accountKeyCommitment(deps.previousKey))
    ) {
      key = deps.previousKey.slice();
    } else {
      key = await historyKey(header.commitment);
    }
    if (!key) {
      // A key this account never had, or a newer one this page has not
      // caught up with: leave it to a device that holds it.
      return unavailable('no account key of yours opens it.');
    }
    if (replaced && accepted.read() !== digest) {
      // Under a key this account replaced, and not the record this device
      // accepted: whatever it says may come from a removed device, or from
      // a K₁ recovered from a Seal 1 copy (#2618). This device answers from
      // its own copy, which holds every record it did accept, as the server
      // could already make it by serving the last of those. Only while the
      // key it was classified against is still current: after a rotation
      // during the lookup it may be the new key's record, which this
      // device would otherwise answer without (#2661 re-check).
      key.fill(0);
      keyChanged();
      return {
        snapshot,
        book: { version: 1, invitations: {} },
        sequence: header.sequence,
        replaced: true,
        superseded: true
      };
    }
    let plaintext: Uint8Array;
    try {
      ({ plaintext } = await openRecord(
        INVITATION_TOMBSTONES_RECORD,
        key,
        deps.userId,
        sealed
      ));
    } finally {
      key.fill(0);
    }
    let book: Book | null;
    try {
      book = parseBook(JSON.parse(new TextDecoder().decode(plaintext)));
    } catch {
      book = null;
    }
    if (!book) return unavailable('it is not a tombstones record.');
    // Classified against `current` before every await above: accept only
    // while that key is still the current one.
    keyChanged();
    pins.write(header.sequence);
    accepted.write(digest);
    return {
      snapshot,
      book,
      sequence: header.sequence,
      replaced,
      superseded: false
    };
  }

  /** The union's entries still worth keeping. */
  function kept(union: Record<string, number>): Record<string, number> {
    const at = now();
    const invitations: Record<string, number> = {};
    for (const [id, cancelledAt] of Object.entries(union)) {
      if (at - cancelledAt <= INVITATION_TOMBSTONE_KEEP_MS) {
        invitations[id] = cancelledAt;
      }
    }
    return invitations;
  }

  /**
   * Seals the union under the current key, until `done` says the account's
   * record no longer needs it.
   */
  async function store(
    done: (
      record: ReadRecord & { invitations: Record<string, number> }
    ) => boolean
  ): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const record = await read();
      // The union is sealed, so the record names every cancellation this
      // device knows of.
      const invitations = kept(record.union);
      if (done({ ...record, invitations })) return;
      const key = deps.currentKey();
      if (!key) return unavailable('unlock encryption first.');
      const next =
        Math.max(record.sequence, record.snapshot.sequence, pins.read()) + 1;
      let sealed: Uint8Array;
      try {
        sealed = await sealRecord(
          INVITATION_TOMBSTONES_RECORD,
          key,
          deps.userId,
          next,
          new TextEncoder().encode(
            JSON.stringify({ version: 1, invitations } satisfies Book)
          )
        );
      } finally {
        key.fill(0);
      }
      const written = toBase64Url(sealed);
      try {
        await deps.api.saveTombstones({
          expectedRevision: record.snapshot.revision,
          record: written
        });
        pins.write(next);
        accepted.write(await recordDigest(written));
        return;
      } catch (error) {
        // Another device wrote meanwhile: merge its copy and seal again.
        if (
          !(error instanceof E2eeInvitationApiError) ||
          error.code !== 'E2EE_INVITATION_TOMBSTONES_CONFLICT'
        ) {
          throw error;
        }
      }
    }
    unavailable('other devices kept writing it. Try again.');
  }

  /**
   * Nothing to carry: the record names every cancellation kept here, and is
   * under the current key or one this device does not vouch for (whose
   * book reads as empty, so only a device with none of its own leaves it).
   */
  const carried = (
    record: ReadRecord & { invitations: Record<string, number> }
  ) =>
    (!record.replaced || record.superseded) &&
    Object.keys(record.invitations).every(
      (id) => record.book.invitations[id] !== undefined
    );

  return {
    async cancelled() {
      const { union, replaced, superseded } = await read();
      // The record this device accepted, under a replaced account key:
      // seal it under the current one. A failed write keeps the answer,
      // and the next read retries.
      if (replaced && !superseded)
        await store((record) => !record.replaced).catch(() => undefined);
      return new Set(Object.keys(union));
    },
    async cancel(invitationId) {
      // This device's copy first: whatever the server acknowledges or
      // serves later, this device does not forget its own cancellation.
      await deps.local.rememberCancelled(deps.userId, {
        invitationId,
        cancelledAt: now()
      });
      await store(
        (record) =>
          !record.superseded &&
          record.book.invitations[invitationId] !== undefined
      );
    },
    async carryOver() {
      await store(carried);
    }
  };
}

/**
 * The owner cancels (or declines) an invitation: the tombstone first, so a
 * cancellation is never sent that this account's devices could forget,
 * then the Worker's revocation. Without a tombstone store (an older
 * context) only the revocation.
 */
export async function cancelInvitation(
  ctx: InvitationContext,
  projectId: string,
  invitationId: string
): Promise<void> {
  await ctx.tombstones?.cancel(invitationId);
  await declineInvitation(ctx, projectId, invitationId);
}

/** In memory, for tests and contexts with no account record. */
export function memoryInvitationTombstones(
  initial: readonly string[] = []
): InvitationTombstones & { failing: boolean } {
  const ids = new Set(initial);
  const store = {
    failing: false,
    async cancelled() {
      if (store.failing) unavailable('the record is unavailable.');
      return new Set(ids);
    },
    async cancel(invitationId: string) {
      if (store.failing) unavailable('the record is unavailable.');
      ids.add(invitationId);
    }
  };
  return store;
}
