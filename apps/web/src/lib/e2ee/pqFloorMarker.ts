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
 *
 * The one way a marker leaves is a confirmed account erasure
 * (`accountErasure.ts`), which retires the identities the erased account
 * held, like the device-list pin's `forgetErasedIdentity`: user ids are
 * stable per email, so without it the same browser would refuse the fresh
 * classical identity a new setup of that account creates. A marker of any
 * other identity, such as one a newer session recorded for the new account,
 * stays. Retirement is final: a retired identity's marker is never saved
 * again, and the account's device list under it is refused
 * (`refuseErasedIdentity`).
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
   * unswitched. There is deliberately no general way to delete a marker:
   * only `forgetErasedIdentities` retires one, after a confirmed erasure.
   */
  save(marker: StoredPqFloorMarker): void;
  /**
   * Retires the identities (identity key hashes, lowercase hex) of an
   * account whose erasure the server confirmed: the stored marker goes only
   * when it names one of them, and a marker naming one is refused from then
   * on, so an in-flight response of the erased account cannot restore it.
   * Not a general delete: a marker of any other identity is kept.
   */
  forgetErasedIdentities(
    userId: string,
    identityKeyHashes: readonly string[]
  ): void;
  /**
   * Whether an erasure on this browser retired this identity (lowercase
   * hex identity key hash) of `userId`. Retirement is final: the account's
   * own device list under that identity is refused from then on
   * (`refuseErasedIdentity`).
   */
  isErasedIdentity(userId: string, identityKeyHash: string): boolean;
}

const MARKER_PREFIX = realmStorageName('openzcad:e2ee-pq-floor-marker:v1');
const markerKey = (userId: string) => `${MARKER_PREFIX}:${userId}`;
const ERASED_PREFIX = realmStorageName(
  'openzcad:e2ee-pq-floor-marker-erased:v1'
);
const erasedKey = (userId: string) => `${ERASED_PREFIX}:${userId}`;
const HEX_HASH = /^[0-9a-f]{64}$/;

/** A refused save of a marker whose identity an erasure retired. */
export class PqFloorMarkerErasedError extends Error {
  constructor() {
    super("This identity's account was erased on this device.");
    this.name = 'PqFloorMarkerErasedError';
  }
}

function parseErased(text: string | null): string[] {
  if (!text) return [];
  try {
    const value: unknown = JSON.parse(text);
    return Array.isArray(value)
      ? value.filter(
          (hash): hash is string =>
            typeof hash === 'string' && HEX_HASH.test(hash)
        )
      : [];
  } catch {
    return [];
  }
}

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
  storage: Pick<
    Storage,
    'getItem' | 'setItem' | 'removeItem'
  > | null = typeof window === 'undefined' ? null : window.localStorage
): PqFloorMarkerStore {
  const memory = new Map<string, StoredPqFloorMarker>();
  const memoryErased = new Map<string, Set<string>>();
  // The retired identities: this page's own and the stored ones, so a
  // blocked or cleared list still refuses what this page retired.
  const erased = (userId: string): Set<string> => {
    const all = new Set(memoryErased.get(userId));
    try {
      for (const hash of parseErased(
        storage?.getItem(erasedKey(userId)) ?? null
      ))
        all.add(hash);
    } catch {
      // Blocked storage: this page's own list still holds.
    }
    return all;
  };
  return {
    load(userId) {
      const retired = erased(userId);
      const live = (marker: StoredPqFloorMarker | null | undefined) =>
        marker && !retired.has(marker.identityKeyHash) ? marker : null;
      try {
        const stored = live(
          parseMarker(userId, storage?.getItem(markerKey(userId)) ?? null)
        );
        if (stored) return stored;
      } catch {
        // Blocked storage: this page's own copy still holds.
      }
      return live(memory.get(userId));
    },
    save(marker) {
      if (!parseMarker(marker.userId, JSON.stringify(marker))) {
        throw new Error('Not a PQ floor marker');
      }
      if (erased(marker.userId).has(marker.identityKeyHash)) {
        throw new PqFloorMarkerErasedError();
      }
      memory.set(marker.userId, marker);
      try {
        storage?.setItem(markerKey(marker.userId), JSON.stringify(marker));
      } catch {
        // Best effort: see above.
      }
    },
    isErasedIdentity(userId, identityKeyHash) {
      return erased(userId).has(identityKeyHash);
    },
    forgetErasedIdentities(userId, identityKeyHashes) {
      const retiring = identityKeyHashes.filter((hash) => HEX_HASH.test(hash));
      if (retiring.length === 0) return;
      const retired = erased(userId);
      for (const hash of retiring) retired.add(hash);
      // This page refuses them from here on, whatever storage does below.
      memoryErased.set(userId, retired);
      const held = memory.get(userId);
      if (held && retired.has(held.identityKeyHash)) memory.delete(userId);
      try {
        storage?.setItem(erasedKey(userId), JSON.stringify([...retired]));
      } catch {
        // A full or blocked store: the removal below must still happen, so a
        // reload does not bring the erased floor back.
      }
      try {
        // Compare and retire, in one synchronous block: remove only the
        // exact value just read, when it names a retired identity, so a
        // floor another tab wrote for a new identity is never removed.
        const text = storage?.getItem(markerKey(userId)) ?? null;
        const stored = parseMarker(userId, text);
        if (
          stored &&
          retired.has(stored.identityKeyHash) &&
          storage?.getItem(markerKey(userId)) === text
        ) {
          storage?.removeItem(markerKey(userId));
        }
      } catch {
        // Blocked storage: `load` still reads a retired marker as absent.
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
 * Refuses the account's own device list when its identity was retired by an
 * erasure on this browser (ADR-024, Anti-downgrade). An erasure answer is
 * the server's word, and the server is not trusted: one that claimed an
 * erasure it did not perform, to clear the floor, can then show only a
 * fresh identity, as a real erasure leads to, never the old one's
 * pre-floor list.
 */
export function refuseErasedIdentity(
  userId: string,
  identityKeyHash: Uint8Array,
  store: PqFloorMarkerStore = pqFloorMarkers()
): void {
  if (store.isErasedIdentity(userId, hex(identityKeyHash))) {
    throw new PqDowngradeError(
      'The server showed the encryption keys of an account erased on this device.'
    );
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
