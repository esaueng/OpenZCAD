import { fromHex, toHex, type Bytes } from '@openzcad/crypto';
import { realmStorageName } from '../deploymentRealm';

/**
 * This device's post-quantum keys and the account's PQ floor marker
 * (ADR-024, post-quantum migration, stage (b): Per-account switch and the
 * PQ floor). Storage only: no ML-KEM or ML-DSA code is reached from here,
 * so the device-record paths that clean it up stay out of the
 * post-quantum chunk.
 *
 * A separate IndexedDB database, not a field of the device record:
 *
 * - The device record is written by compare-and-swap from snapshots taken
 *   in many flows (`replaceDeviceIfCurrent`); a field added beside them
 *   would be dropped by any writer holding an older snapshot.
 * - A new object store in `openzcad-e2ee` would need a database version
 *   bump, which an open tab of the previous build cannot open.
 *
 * Each record is bound to the device it was made for (device id and the
 * hash of its signing key); a record for another device is stale and is
 * replaced, never used.
 */

/** Where a device's PQ private keys live. */
export type StoredPqSecret =
  /**
   * Browser: the 64-byte ML-KEM-768 seed and the 32-byte ML-DSA-65 seed,
   * concatenated and encrypted under a non-extractable AES-GCM key kept
   * beside them (ADR-024, Browser source). A storage dump alone reveals
   * neither; executing script can use them, as it can today's
   * non-extractable keys.
   */
  | {
      readonly kind: 'sealed';
      readonly key: CryptoKey;
      readonly iv: Bytes;
      readonly sealed: Bytes;
    }
  /**
   * Desktop: the seeds are Keychain items under the device's key id
   * (`<key id>.ml-kem`, `<key id>.ml-dsa`); nothing secret is stored here.
   */
  | { readonly kind: 'keychain'; readonly keychainKeyId: string };

export interface PqDeviceKeyRecord {
  readonly userId: string;
  readonly deviceId: string;
  /** Hex `publicKeyHash` of the device signing key these keys belong to. */
  readonly signingKeyHash: string;
  readonly mlKemPublicKey: Bytes;
  readonly mlDsaPublicKey: Bytes;
  readonly secret: StoredPqSecret;
  /**
   * Hex identity key hash of the account these keys were announced under,
   * or null until an announcement was stored. Announcing again under the
   * same identity is skipped; a replaced identity announces again.
   */
  readonly announcedFor: string | null;
  readonly createdAt: number;
}

/**
 * A client's per-account record of the PQ floor it has seen (ADR-024,
 * Anti-downgrade): user id, the floor's sequence and entry hash, and the
 * identity's two key hashes. Hex strings, so it compares and clones as is.
 */
export interface StoredPqFloorMarker {
  readonly userId: string;
  readonly floorSequence: number;
  readonly floorEntryHash: string;
  readonly identityKeyHash: string;
  readonly identityMlDsaKeyHash: string;
}

/** The byte form `@openzcad/crypto/post-quantum` takes (`PqFloorMarker`). */
export interface PqFloorMarkerBytes {
  readonly userId: string;
  readonly floorSequence: number;
  readonly floorEntryHash: Uint8Array;
  readonly identityKeyHash: Uint8Array;
  readonly identityMlDsaKeyHash: Uint8Array;
}

export function storedMarker(marker: PqFloorMarkerBytes): StoredPqFloorMarker {
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: toHex(marker.floorEntryHash),
    identityKeyHash: toHex(marker.identityKeyHash),
    identityMlDsaKeyHash: toHex(marker.identityMlDsaKeyHash)
  };
}

export function markerBytes(marker: StoredPqFloorMarker): PqFloorMarkerBytes {
  return {
    userId: marker.userId,
    floorSequence: marker.floorSequence,
    floorEntryHash: fromHex(marker.floorEntryHash),
    identityKeyHash: fromHex(marker.identityKeyHash),
    identityMlDsaKeyHash: fromHex(marker.identityMlDsaKeyHash)
  };
}

export class PqFloorMarkerConflict extends Error {
  constructor() {
    super(
      'This device saw a different post-quantum upgrade for this account. Reload and try again.'
    );
    this.name = 'PqFloorMarkerConflict';
  }
}

export interface PqKeyStore {
  loadKeys(userId: string): Promise<PqDeviceKeyRecord | null>;
  /**
   * Writes `next` only if the stored record is still `expected` (null: none
   * stored). False when another tab wrote first; the caller reloads.
   */
  replaceKeysIfCurrent(
    expected: PqDeviceKeyRecord | null,
    next: PqDeviceKeyRecord
  ): Promise<boolean>;
  deleteKeys(userId: string): Promise<void>;
  loadMarker(userId: string): Promise<StoredPqFloorMarker | null>;
  /**
   * Persists the floor a verified list or grant showed. Kept apart from the
   * device-list pin, so losing one does not clear the other. A different
   * floor for the same identity is refused (`PqFloorMarkerConflict`); a
   * different identity replaces the marker only when `replaceIdentityFrom`
   * names the stored one (an identity replacement whose genesis is itself
   * version 4 and hybrid signed, which the caller verified).
   */
  saveMarker(
    marker: StoredPqFloorMarker,
    options?: { readonly replaceIdentityFrom?: StoredPqFloorMarker }
  ): Promise<void>;
}

function sameRecord(
  a: PqDeviceKeyRecord | null,
  b: PqDeviceKeyRecord | null
): boolean {
  if (!a || !b) return a === b;
  return (
    a.userId === b.userId &&
    a.deviceId === b.deviceId &&
    a.signingKeyHash === b.signingKeyHash &&
    a.createdAt === b.createdAt &&
    a.announcedFor === b.announcedFor &&
    sameBytes(a.mlKemPublicKey, b.mlKemPublicKey) &&
    sameBytes(a.mlDsaPublicKey, b.mlDsaPublicKey)
  );
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

export function sameMarker(
  a: StoredPqFloorMarker | null,
  b: StoredPqFloorMarker | null
): boolean {
  if (!a || !b) return a === b;
  return (
    a.userId === b.userId &&
    a.floorSequence === b.floorSequence &&
    a.floorEntryHash === b.floorEntryHash &&
    a.identityKeyHash === b.identityKeyHash &&
    a.identityMlDsaKeyHash === b.identityMlDsaKeyHash
  );
}

/** The marker to store after `current`, or a conflict. */
function nextMarker(
  current: StoredPqFloorMarker | null,
  marker: StoredPqFloorMarker,
  replaceIdentityFrom: StoredPqFloorMarker | undefined
): StoredPqFloorMarker {
  if (!current || sameMarker(current, marker)) return { ...marker };
  if (
    current.identityKeyHash !== marker.identityKeyHash &&
    replaceIdentityFrom &&
    sameMarker(current, replaceIdentityFrom)
  )
    return { ...marker };
  throw new PqFloorMarkerConflict();
}

export function memoryPqKeyStore(): PqKeyStore {
  const keys = new Map<string, PqDeviceKeyRecord>();
  const markers = new Map<string, StoredPqFloorMarker>();
  return {
    loadKeys: async (userId) => keys.get(userId) ?? null,
    replaceKeysIfCurrent: async (expected, next) => {
      if (!sameRecord(keys.get(next.userId) ?? null, expected)) return false;
      keys.set(next.userId, next);
      return true;
    },
    deleteKeys: async (userId) => {
      keys.delete(userId);
    },
    loadMarker: async (userId) => {
      const marker = markers.get(userId);
      return marker ? { ...marker } : null;
    },
    saveMarker: async (marker, options = {}) => {
      markers.set(
        marker.userId,
        nextMarker(
          markers.get(marker.userId) ?? null,
          marker,
          options.replaceIdentityFrom
        )
      );
    }
  };
}

export const E2EE_PQ_DATABASE = realmStorageName('openzcad-e2ee-pq');
const KEYS = 'device-keys';
const MARKERS = 'floor-markers';

let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(E2EE_PQ_DATABASE, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(KEYS))
        db.createObjectStore(KEYS, { keyPath: 'userId' });
      if (!db.objectStoreNames.contains(MARKERS))
        db.createObjectStore(MARKERS, { keyPath: 'userId' });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        opening = null;
      };
      resolve(db);
    };
    request.onerror = () => {
      opening = null;
      reject(request.error ?? new Error('IndexedDB did not open'));
    };
  });
  return opening;
}

/** One read-modify-write transaction; `step` runs inside it. */
async function transact<T>(
  store: string,
  mode: IDBTransactionMode,
  step: (
    objects: IDBObjectStore,
    done: (value: T) => void,
    fail: (error: unknown) => void
  ) => void
): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    let result: T;
    let failure: unknown;
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () =>
      reject(
        failure ?? tx.error ?? new Error('IndexedDB transaction did not finish')
      );
    const fail = (error: unknown) => {
      failure = error;
      tx.abort();
    };
    try {
      step(
        tx.objectStore(store),
        (value) => {
          result = value;
        },
        fail
      );
    } catch (error) {
      fail(error);
    }
  });
}

/** Whether the PQ database exists, without creating it. */
async function databaseExists(): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases !== 'function') return true;
  return (await indexedDB.databases()).some(
    (database) => database.name === E2EE_PQ_DATABASE
  );
}

export function indexedDbPqKeyStore(): PqKeyStore {
  return {
    loadKeys: async (userId) => {
      if (!(await databaseExists())) return null;
      return transact<PqDeviceKeyRecord | null>(KEYS, 'readonly', (s, done) => {
        const read = s.get(userId);
        read.onsuccess = () =>
          done((read.result as PqDeviceKeyRecord | undefined) ?? null);
      });
    },
    replaceKeysIfCurrent: async (expected, next) => {
      const value = structuredClone(next);
      return transact<boolean>(KEYS, 'readwrite', (s, done) => {
        done(false);
        const read = s.get(value.userId);
        read.onsuccess = () => {
          if (
            sameRecord(
              (read.result as PqDeviceKeyRecord | undefined) ?? null,
              expected
            )
          ) {
            s.put(value);
            done(true);
          }
        };
      });
    },
    deleteKeys: async (userId) => {
      if (!(await databaseExists())) return;
      await transact<void>(KEYS, 'readwrite', (s, done) => {
        s.delete(userId);
        done(undefined);
      });
    },
    loadMarker: async (userId) => {
      if (!(await databaseExists())) return null;
      return transact<StoredPqFloorMarker | null>(
        MARKERS,
        'readonly',
        (s, done) => {
          const read = s.get(userId);
          read.onsuccess = () =>
            done((read.result as StoredPqFloorMarker | undefined) ?? null);
        }
      );
    },
    saveMarker: async (marker, options = {}) => {
      const value = { ...marker };
      const replaceIdentityFrom = options.replaceIdentityFrom
        ? { ...options.replaceIdentityFrom }
        : undefined;
      await transact<void>(MARKERS, 'readwrite', (s, done, fail) => {
        const read = s.get(value.userId);
        read.onsuccess = () => {
          try {
            s.put(
              nextMarker(
                (read.result as StoredPqFloorMarker | undefined) ?? null,
                value,
                replaceIdentityFrom
              )
            );
            done(undefined);
          } catch (error) {
            fail(error);
          }
        };
      });
    }
  };
}

/** This app's PQ key store. */
export function pqKeyStore(): PqKeyStore {
  return indexedDbPqKeyStore();
}
