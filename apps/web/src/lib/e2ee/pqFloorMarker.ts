/**
 * The per-account PQ floor marker (ADR-024 amendment 2026-12-02,
 * Anti-downgrade): once this browser has seen an account's floor it keeps
 * the user id, the floor's sequence and entry hash, the identity key hash
 * and the identity ML-DSA key hash, and from then on refuses, for that
 * account, any Seal 1 record (except the historical unlock), any version 1
 * signature of an account-scoped kind over post-floor data, and any device
 * list that does not extend the floor.
 *
 * - Kept apart from the device-list pin (`deviceStore.ts`, IndexedDB): its
 *   own localStorage key, so losing or resetting one never clears the other.
 * - Keyed by user id, not identity: an identity replacement keeps the
 *   account marked, and its new genesis must itself be a floor.
 * - Free of any crypto import, like `preferencePins.ts`, so the key paths
 *   can ask "has this account switched?" without loading ML-DSA.
 *
 * Storage that is blocked or cleared loses the marker, which weakens
 * downgrade detection back to the device-list pin (ADR-024, A replayed
 * pre-floor list); it never makes a forged record verify.
 */

import { realmStorageName } from '../deploymentRealm';

/** `PqFloorMarker` of `@openzcad/crypto/post-quantum`, as hex. */
export interface StoredPqFloorMarker {
  readonly userId: string;
  readonly floorSequence: number;
  /** Lowercase hex, 64 digits. */
  readonly floorEntryHash: string;
  readonly identityKeyHash: string;
  readonly identityMlDsaKeyHash: string;
}

export interface PqFloorMarkerStore {
  load(userId: string): StoredPqFloorMarker | null;
  /**
   * Keeps `marker`. The caller has checked it against a verified list
   * (`checkPqFloorMarker`), which only accepts the same floor or the floor
   * of a replacement identity, so a save never moves an account back to
   * unswitched. There is deliberately no general way to delete a marker.
   */
  save(marker: StoredPqFloorMarker): void;
  /**
   * The user's explicit reset of what this browser remembers of the
   * account (`forgetEarlierAccountTrust`), and nothing else: removes the
   * marker only while the one `load` reads is exactly `expected`, the one
   * the user's reset was offered for, comparing and removing in one
   * synchronous step, so a floor another tab recorded since is kept.
   * Nothing a server answers calls it (ADR-024, Anti-downgrade).
   */
  forgetIfCurrent(userId: string, expected: StoredPqFloorMarker): boolean;
  /**
   * The reset's rollback, and nothing else: puts back the marker
   * `forgetIfCurrent` removed when the reset then finds the pin moved,
   * only while no marker is held, so a floor another tab recorded since is
   * kept. The restored marker was in force a moment before.
   */
  restoreIfAbsent(marker: StoredPqFloorMarker): void;
  /**
   * Whether the account's marker is one only this page holds: its write
   * never reached storage (a full quota). No other tab's reset can see or
   * clear it, so it may be stale against one (#2660 final re-check), and
   * the user's reset is never offered or run from it. A reload drops it.
   */
  heldOnlyByThisPage?(userId: string): boolean;
}

const MARKER_PREFIX = realmStorageName('openzcad:e2ee-pq-floor-marker:v1');
const markerKey = (userId: string) => `${MARKER_PREFIX}:${userId}`;
const HEX_HASH = /^[0-9a-f]{64}$/;

function parseMarker(
  userId: string,
  text: string | null
): StoredPqFloorMarker | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<StoredPqFloorMarker>;
    if (
      value.userId !== userId ||
      !Number.isSafeInteger(value.floorSequence) ||
      (value.floorSequence as number) < 0 ||
      !HEX_HASH.test(String(value.floorEntryHash)) ||
      !HEX_HASH.test(String(value.identityKeyHash)) ||
      !HEX_HASH.test(String(value.identityMlDsaKeyHash))
    ) {
      return null;
    }
    return {
      userId,
      floorSequence: value.floorSequence as number,
      floorEntryHash: value.floorEntryHash as string,
      identityKeyHash: value.identityKeyHash as string,
      identityMlDsaKeyHash: value.identityMlDsaKeyHash as string
    };
  } catch {
    return null;
  }
}

/**
 * Markers in localStorage. A marker that does not parse reads as present
 * but unknown would be safer than absent; it cannot be known which floor it
 * named, so it reads as absent and the device-list pin still refuses a
 * rollback.
 *
 * localStorage is shared by every tab, and the user's reset in one tab
 * removes the marker there; so whenever storage can be read it is the
 * only source. This page's own copy stands in only for a marker storage
 * cannot hold: storage blocked or absent, or this page's write of it
 * refused (a full quota). Another tab never saw such a copy, so its reset
 * cannot clear it, while that reset and a new setup do replace the pin and
 * device every tab shares: the copy may be stale. It still refuses an old
 * list here, but the user's reset is never offered or run from it
 * (`heldOnlyByThisPage`, #2660 final re-check); a reload drops it.
 */
export function localStoragePqFloorMarkers(
  storage: Pick<
    Storage,
    'getItem' | 'setItem' | 'removeItem'
  > | null = typeof window === 'undefined' ? null : window.localStorage
): PqFloorMarkerStore {
  /** Markers only this page holds: their write did not reach storage. */
  const pageOnly = new Map<string, StoredPqFloorMarker>();
  const read = (userId: string): StoredPqFloorMarker | null => {
    try {
      return parseMarker(userId, storage?.getItem(markerKey(userId)) ?? null);
    } catch {
      return null; // Blocked storage.
    }
  };
  const load = (userId: string) => read(userId) ?? pageOnly.get(userId) ?? null;
  const save = (marker: StoredPqFloorMarker) => {
    if (!parseMarker(marker.userId, JSON.stringify(marker))) {
      throw new Error('Not a PQ floor marker');
    }
    try {
      if (!storage) throw new Error('No storage');
      storage.setItem(markerKey(marker.userId), JSON.stringify(marker));
      pageOnly.delete(marker.userId);
    } catch {
      // Best effort: this page keeps its own copy (see above).
      pageOnly.set(marker.userId, marker);
    }
  };
  return {
    load,
    save,
    forgetIfCurrent(userId, expected) {
      // Synchronous from the read to the removal: no other script of this
      // page runs between them.
      const stored = read(userId);
      const current = stored ?? pageOnly.get(userId) ?? null;
      if (!current || !sameMarker(current, expected)) return false;
      pageOnly.delete(userId);
      if (stored) storage?.removeItem(markerKey(userId));
      return true;
    },
    restoreIfAbsent(marker) {
      if (load(marker.userId) === null) save(marker);
    },
    heldOnlyByThisPage(userId) {
      return read(userId) === null && pageOnly.has(userId);
    }
  };
}

function sameMarker(a: StoredPqFloorMarker, b: StoredPqFloorMarker): boolean {
  return (
    a.userId === b.userId &&
    a.floorSequence === b.floorSequence &&
    a.floorEntryHash === b.floorEntryHash &&
    a.identityKeyHash === b.identityKeyHash &&
    a.identityMlDsaKeyHash === b.identityMlDsaKeyHash
  );
}

let shared: PqFloorMarkerStore | null = null;

/** This browser's marker store. */
export function pqFloorMarkers(): PqFloorMarkerStore {
  shared ??= localStoragePqFloorMarkers();
  return shared;
}

/** Test hook: a store over fresh memory. */
export function setPqFloorMarkersForTesting(
  store: PqFloorMarkerStore | null
): void {
  shared = store;
}

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/**
 * Records the floor a device list carries, when this browser adopts that
 * list: only after it passed every check the adoption needs (the pin and
 * the marker, and on an approval the grant), together with the pin it
 * moves. Verifying a list never records its floor by itself, so a read that
 * only found another identity, or a candidate list an approval then
 * rejects, leaves the marker as it was (ADR-024, Anti-downgrade).
 */
export function recordPqFloorMarker(
  list: object,
  store: PqFloorMarkerStore = pqFloorMarkers()
): void {
  const marker = (
    list as {
      readonly marker?: {
        readonly userId: string;
        readonly floorSequence: number;
        readonly floorEntryHash: Uint8Array;
        readonly identityKeyHash: Uint8Array;
        readonly identityMlDsaKeyHash: Uint8Array;
      } | null;
    }
  ).marker;
  if (!marker) return;
  store.save({
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: hex(marker.floorEntryHash),
    identityKeyHash: hex(marker.identityKeyHash),
    identityMlDsaKeyHash: hex(marker.identityMlDsaKeyHash)
  });
}

/**
 * The floor that applies to an account: the one its verified list carries,
 * or, for a list this browser verified before the floor (a stale view),
 * the marked one. Null for an account that has not switched as far as this
 * browser knows.
 */
export function floorSequenceOf(
  userId: string,
  list: { readonly floor?: { readonly sequence: number } | null },
  store: PqFloorMarkerStore = pqFloorMarkers()
): number | null {
  if (list.floor) return list.floor.sequence;
  return store.load(userId)?.floorSequence ?? null;
}

/**
 * A device list, record or signature this browser's marker forbids: a list
 * that does not extend the marked floor, or a classical record of a
 * switched account. Crypto-free so the key paths can test for it.
 */
export class PqDowngradeError extends Error {
  readonly code = 'downgrade';
  constructor(message: string) {
    super(message);
    this.name = 'PqDowngradeError';
  }
}

/**
 * Whether this browser knows `userId` has switched: its verified list
 * carries a floor, or the marker says so (a stale or replayed view).
 */
export function isPqSwitchedAccount(
  userId: string,
  list?: object | null,
  store: PqFloorMarkerStore = pqFloorMarkers()
): boolean {
  return (
    Boolean(list && (list as { floor?: unknown }).floor) ||
    store.load(userId) !== null
  );
}

/**
 * Refuses a classical (version 1 signature or Seal 1) account-scoped write
 * for a switched account (ADR-024, After the floor): device-list entries,
 * Seal 1 deliveries, identity transitions, approval grants and contacts.
 * Project-scoped records stay version 1 in stage (b).
 */
export function refuseClassicalAfterFloor(
  userId: string,
  what: string,
  list?: object | null,
  store: PqFloorMarkerStore = pqFloorMarkers()
): void {
  if (isPqSwitchedAccount(userId, list, store)) {
    throw new PqDowngradeError(
      `This account uses post-quantum keys: ${what} needs the post-quantum flow.`
    );
  }
}
