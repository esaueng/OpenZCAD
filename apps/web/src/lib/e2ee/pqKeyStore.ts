import type { Bytes } from '@openzcad/crypto';
import { realmStorageName } from '../deploymentRealm';

/**
 * This device's post-quantum keys (ADR-024, post-quantum migration,
 * Per-device PQ keys; the account's PQ floor marker is `pqFloorMarker.ts`).
 * Storage only: no ML-KEM or ML-DSA code is reached from here,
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

export interface PqKeyStore {
  loadKeys(userId: string): Promise<PqDeviceKeyRecord | null>;
  /**
   * Writes `next` only if the stored record is still `expected` (null: none
   * stored). False when another tab wrote first; the caller reloads.
   * `assertActive`, the caller's operation guard, runs in the same step as
   * the write, after the comparison: what it throws writes nothing and
   * rejects with that error (#2646 final re-check).
   */
  replaceKeysIfCurrent(
    expected: PqDeviceKeyRecord | null,
    next: PqDeviceKeyRecord,
    assertActive?: () => void
  ): Promise<boolean>;
  /**
   * Deletes the account's record; with `deviceId`, only a record made for
   * that device, checked in the deleting transaction. A deletion that may
   * land late (`deleteDevice`) names the device it was meant for, so it
   * never removes a replacement device's keys written meanwhile.
   */
  deleteKeys(userId: string, deviceId?: string): Promise<void>;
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

export function memoryPqKeyStore(): PqKeyStore {
  const keys = new Map<string, PqDeviceKeyRecord>();
  return {
    loadKeys: async (userId) => keys.get(userId) ?? null,
    replaceKeysIfCurrent: async (expected, next, assertActive) => {
      if (!sameRecord(keys.get(next.userId) ?? null, expected)) return false;
      assertActive?.();
      keys.set(next.userId, next);
      return true;
    },
    deleteKeys: async (userId, deviceId) => {
      if (deviceId === undefined || keys.get(userId)?.deviceId === deviceId)
        keys.delete(userId);
    }
  };
}

export const E2EE_PQ_DATABASE = realmStorageName('openzcad-e2ee-pq');
const KEYS = 'device-keys';

let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(E2EE_PQ_DATABASE, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(KEYS))
        db.createObjectStore(KEYS, { keyPath: 'userId' });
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
  step: (objects: IDBObjectStore, done: (value: T) => void) => void
): Promise<T> {
  const db = await openDatabase();
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    let result: T;
    tx.oncomplete = () => resolve(result);
    tx.onabort = tx.onerror = () =>
      reject(tx.error ?? new Error('IndexedDB transaction did not finish'));
    try {
      step(tx.objectStore(store), (value) => {
        result = value;
      });
    } catch (error) {
      tx.abort();
      throw error;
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
    replaceKeysIfCurrent: async (expected, next, assertActive) => {
      const value = structuredClone(next);
      let stopped: { readonly error: unknown } | null = null;
      try {
        return await transact<boolean>(KEYS, 'readwrite', (s, done) => {
          done(false);
          const read = s.get(value.userId);
          read.onsuccess = () => {
            if (
              !sameRecord(
                (read.result as PqDeviceKeyRecord | undefined) ?? null,
                expected
              )
            )
              return;
            // In the callback that writes: no await between the check and
            // the write.
            try {
              assertActive?.();
            } catch (error) {
              stopped = { error };
              s.transaction.abort();
              return;
            }
            s.put(value);
            done(true);
          };
        });
      } catch (error) {
        if (stopped) throw (stopped as { readonly error: unknown }).error;
        throw error;
      }
    },
    deleteKeys: async (userId, deviceId) => {
      if (!(await databaseExists())) return;
      await transact<void>(KEYS, 'readwrite', (s, done) => {
        done(undefined);
        if (deviceId === undefined) {
          s.delete(userId);
          return;
        }
        const read = s.get(userId);
        read.onsuccess = () => {
          const stored = read.result as PqDeviceKeyRecord | undefined;
          if (stored?.deviceId === deviceId) s.delete(userId);
        };
      });
    }
  };
}

/** This app's PQ key store. */
export function pqKeyStore(): PqKeyStore {
  return indexedDbPqKeyStore();
}
