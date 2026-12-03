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
   * Whether this browser holds a marker for any account: what a decision
   * that cannot tell which account is signed in asks (#2618). Storage that
   * throws while it is listed reads as yes, so the caller fails closed.
   */
  any(): boolean;
  /**
   * Keeps `marker`. The caller has checked it against a verified list
   * (`checkPqFloorMarker`), which only accepts the same floor or the floor
   * of a replacement identity, so a save never moves an account back to
   * unswitched. There is deliberately no way to delete a marker here.
   */
  save(marker: StoredPqFloorMarker): void;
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
 */
export function localStoragePqFloorMarkers(
  storage:
    | (Pick<Storage, 'getItem' | 'setItem'> &
        Partial<Pick<Storage, 'key' | 'length'>>)
    | null = typeof window === 'undefined' ? null : window.localStorage
): PqFloorMarkerStore {
  const memory = new Map<string, StoredPqFloorMarker>();
  return {
    any() {
      if (memory.size > 0) return true;
      // A store that cannot list its keys holds only what it was given.
      if (!storage || typeof storage.key !== 'function') return false;
      try {
        const length = storage.length ?? 0;
        for (let index = 0; index < length; index += 1) {
          const key = storage.key(index);
          if (key?.startsWith(`${MARKER_PREFIX}:`)) {
            const userId = key.slice(MARKER_PREFIX.length + 1);
            if (parseMarker(userId, storage.getItem(key))) return true;
          }
        }
        return false;
      } catch {
        // Blocked storage cannot say no.
        return true;
      }
    },
    load(userId) {
      try {
        const stored = parseMarker(
          userId,
          storage?.getItem(markerKey(userId)) ?? null
        );
        if (stored) return stored;
      } catch {
        // Blocked storage: this page's own copy still holds.
      }
      return memory.get(userId) ?? null;
    },
    save(marker) {
      if (!parseMarker(marker.userId, JSON.stringify(marker))) {
        throw new Error('Not a PQ floor marker');
      }
      memory.set(marker.userId, marker);
      try {
        storage?.setItem(markerKey(marker.userId), JSON.stringify(marker));
      } catch {
        // Best effort: see above.
      }
    }
  };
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
