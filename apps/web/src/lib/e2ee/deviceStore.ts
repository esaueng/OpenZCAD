import type {
  AgreementPrivateKey,
  Bytes,
  DeviceListPin,
  SigningPrivateKey,
  VerifiedDeviceList
} from '@openzcad/crypto';
import { realmStorageName } from '../deploymentRealm';

/**
 * This device's key material for one account, and the device-list pin.
 *
 * The private halves are non-extractable `CryptoKey`s: IndexedDB stores them
 * by structured clone, and script can never read their bytes (ADR-024,
 * Unlock and devices). The desktop app keeps them in the macOS Keychain
 * instead and signs and derives natively; there the private halves are
 * external keys (`keychainDeviceKeys.ts`).
 */
export interface DeviceSigningKeys {
  readonly privateKey: SigningPrivateKey;
  readonly publicKey: CryptoKey;
}

export interface DeviceUnlockKeys {
  readonly privateKey: AgreementPrivateKey;
  readonly publicKey: CryptoKey;
}

export interface StoredDevice {
  readonly userId: string;
  readonly deviceId: string;
  readonly label: string;
  /** ECDSA P-256; signs versions once certified. */
  readonly signing: DeviceSigningKeys;
  /** ECDH P-256; the account key is sealed to its public half. */
  readonly unlock: DeviceUnlockKeys;
  readonly signingPublicKey: Bytes;
  readonly unlockPublicKey: Bytes;
  readonly createdAt: number;
  /** An approval request this device is waiting on, and its secret nonce. */
  readonly approval: {
    readonly id: string;
    readonly nonce: Bytes | null;
    /** Pin when this approval was requested; anchors an identity change. */
    readonly pinAtRequest?: DeviceListPin | null;
    /**
     * The approver key whose six digits the user confirmed on this device.
     * In the compare form a grant is accepted only from that key, so a
     * server answering in the approver's place gains nothing.
     */
    readonly confirmedApproverKey?: string | null;
    /**
     * A version 3 request's post-quantum public keys, base64url (ADR-024,
     * After the floor): the exchange binds all four keys and accepts only a
     * version 3 grant. Absent for a classical request.
     */
    readonly pq?: {
      readonly mlKemKey: string;
      readonly mlDsaKey: string;
    } | null;
    /** Present only when this request can pin its responder before reveal. */
    readonly comparison?: {
      readonly commitment: string;
      readonly responder: {
        readonly key: string;
        readonly nonce: string;
      } | null;
      readonly confirmed: boolean;
    };
  } | null;
  /**
   * This device joins by approval and has not finished it (#2618): until
   * the grant verifies and this device adopts the approver's contacts
   * head, it stays pending even once a certifying entry lists it, and
   * never unlocks by device. Cleared with the request when the grant is
   * accepted, or when a recovery key or passkey enrolls it instead.
   * Absent on records from before it existed: such a record with an open
   * request counts as waiting too (`deviceAwaitsGrant`), and clearing
   * that request records it so.
   */
  readonly awaitingGrant?: boolean;
  /**
   * The listed device this one replaced because it lost its post-quantum
   * keys (#2618): this browser's previous device id, whose entry the user
   * removes once this one is certified. Informational only.
   */
  readonly replacesDeviceId?: string | null;
  /**
   * The Keychain key id of the device this one replaced (desktop): kept,
   * keys and all, while that device is still listed, and removed once its
   * entry is gone (`forgetReplacedDeviceKeys`). Null in browsers.
   */
  readonly replacedKeychainKeyId?: string | null;
}

/**
 * Whether this device still waits for an approval grant (#2618): marked
 * so, or a record from before the mark with a request open. Default-deny:
 * a request a previous build left open may already have certified this
 * device without a grant.
 */
export function deviceAwaitsGrant(
  device: Pick<StoredDevice, 'awaitingGrant' | 'approval'>
): boolean {
  return (
    device.awaitingGrant === true ||
    (device.awaitingGrant === undefined && (device.approval ?? null) !== null)
  );
}

/**
 * `device` without its request. A record from before `awaitingGrant` keeps
 * waiting for a grant (`deviceAwaitsGrant`): only an accepted grant or a
 * credential enrolment clears that, never a withdrawn request.
 */
function withoutApproval(device: StoredDevice): StoredDevice {
  return {
    ...device,
    approval: null,
    awaitingGrant: device.awaitingGrant ?? true
  };
}

/** The parts of a device record that hold its private keys. */
export type DeviceCandidateKeys = Pick<
  StoredDevice,
  'userId' | 'signing' | 'unlock'
>;

export interface DeviceKeyStore {
  loadDevice(userId: string): Promise<StoredDevice | null>;
  saveDevice(device: StoredDevice): Promise<void>;
  /** Keep the existing private keys when setup races or a response is lost. */
  getOrCreateDevice(candidate: StoredDevice): Promise<StoredDevice>;
  /** Serialize setup, enrollment, approval and teardown through their server boundary. */
  withDeviceLock<T>(userId: string, run: () => Promise<T>): Promise<T>;
  /**
   * Runs `run` holding the account's trust lock (#2660), across tabs: every
   * write of the device-list pin with its post-quantum floor marker, and
   * the user's reset (`forgetEarlierAccountTrust`), which checks, deletes
   * and forgets under it, so a list adopted in another tab never lands
   * between the reset's check and its deletion.
   *
   * Separate from `withDeviceLock`, which is not reentrant and which many
   * pin writers already hold: a holder of the trust lock never asks for the
   * device lock, so the two never wait on each other in a cycle.
   */
  withTrustLock<T>(userId: string, run: () => Promise<T>): Promise<T>;
  /** Refuse to overwrite keys or approval state changed by another context. */
  replaceDeviceIfCurrent(
    expected: StoredDevice | null,
    candidate: StoredDevice,
    options?: {
      /**
       * Keep the replaced device's native keys (a Keychain item) although
       * no record holds them any more: a device replaced while still
       * listed (`replaceThisDevice`). The candidate names them instead.
       */
      readonly keepReplacedKeys?: boolean;
    }
  ): Promise<boolean>;
  deleteDevice(userId: string): Promise<void>;
  /**
   * Discard the keys of a device candidate the store was never handed (a
   * setup, enrollment or approval abandoned before it saved the device).
   * Non-extractable WebCrypto keys need nothing; native keys are removed
   * unless the stored record holds them. Never fails the flow.
   */
  discardCandidate(candidate: DeviceCandidateKeys): Promise<void>;
  /** Clear only the canceled request, preserving a newer request or device. */
  clearApprovalIfCurrent(userId: string, approvalId: string): Promise<void>;
  /** The newest device-list entry this browser accepted for the account. */
  loadPin(userId: string): Promise<DeviceListPin | null>;
  /** Atomically accept only a verified descendant of the currently stored pin. */
  savePin(
    userId: string,
    list: VerifiedDeviceList,
    options?: PinUpdateOptions
  ): Promise<void>;
  /**
   * The user's explicit reset of what this browser remembers of the
   * account (`forgetEarlierAccountTrust`): drops the pin record only while the stored pin is exactly `expected`
   * (null: no pin), so a pin another tab moved since is kept. Nothing a
   * server answers calls it.
   */
  forgetPinIfCurrent(
    userId: string,
    expected: DeviceListPin | null
  ): Promise<boolean>;
}

/**
 * The stored pin record. `erasedIdentities` is what an account erasure
 * retired before #2618. An erasure answer no longer retires anything, and
 * nothing a server answers clears what was retired: a list of a retired
 * identity is still refused (as a fork, `DeviceListPinConflict('chain')`),
 * so a stale signed list of an erased identity is never pinned silently
 * (#2660 final re-check). Only the user's reset (`forgetPinIfCurrent`)
 * drops the record, retired identities included, so a false erasure answer
 * never keeps the live account out of this browser for good.
 */
interface StoredPin {
  pin: DeviceListPin | null;
  erasedIdentities: Uint8Array[];
}

function storedPin(value?: StoredPin | DeviceListPin): StoredPin {
  return value && 'pin' in value
    ? value
    : { pin: value ?? null, erasedIdentities: [] };
}

function acceptPin(
  current: StoredPin,
  next: ReturnType<typeof pinUpdate>
): StoredPin {
  if (
    current.erasedIdentities.some((hash) =>
      sameBytes(hash, next.pin.identityKeyHash)
    )
  )
    throw new DeviceListPinConflict('chain');
  if (next.verifiedAgainstPin && !current.pin)
    throw new DeviceListPinConflict('chain');
  checkPinUpdate(current.pin, next);
  return {
    pin: next.pin,
    erasedIdentities: current.erasedIdentities.map(
      (hash) => new Uint8Array(hash)
    )
  };
}

export interface PinUpdateOptions {
  /**
   * An identity change authorized by recovery/setup or a verified approval
   * grant. It may replace only this exact persistence snapshot. Undefined
   * never authorizes replacement; null means the browser had no pin.
   */
  readonly replaceIdentityFrom?: DeviceListPin | null;
  /**
   * The pin the list was verified against. While it is set and no pin is
   * stored, the user's reset forgot that pin after the verification, so
   * the list is refused as a fork instead of pinned on first sight: a
   * reset is never undone by a list verified against the trust it forgot
   * (#2660 final re-check).
   */
  readonly verifiedAgainst?: DeviceListPin | null;
}

export class DeviceListPinConflict extends Error {
  constructor(readonly reason: 'identity' | 'chain') {
    super(
      'The pinned device list changed in another tab. Reload and try again.'
    );
    this.name = 'DeviceListPinConflict';
  }
}

function copyPin(pin: DeviceListPin): DeviceListPin {
  return {
    sequence: pin.sequence,
    identityKeyHash: new Uint8Array(pin.identityKeyHash),
    entryHash: new Uint8Array(pin.entryHash)
  };
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index]);
const samePin = (a: DeviceListPin | null, b: DeviceListPin | null) =>
  a === null || b === null
    ? a === b
    : a.sequence === b.sequence &&
      sameBytes(a.identityKeyHash, b.identityKeyHash) &&
      sameBytes(a.entryHash, b.entryHash);

function sameComparison(
  a: NonNullable<StoredDevice['approval']>['comparison'],
  b: NonNullable<StoredDevice['approval']>['comparison']
): boolean {
  if (!a || !b) return a === b;
  return (
    a.commitment === b.commitment &&
    a.confirmed === b.confirmed &&
    (a.responder === null || b.responder === null
      ? a.responder === b.responder
      : a.responder.key === b.responder.key &&
        a.responder.nonce === b.responder.nonce)
  );
}

function samePqRequest(
  a: NonNullable<StoredDevice['approval']>['pq'],
  b: NonNullable<StoredDevice['approval']>['pq']
): boolean {
  if (!a || !b) return !a === !b;
  return a.mlKemKey === b.mlKemKey && a.mlDsaKey === b.mlDsaKey;
}

function sameDeviceState(
  a: StoredDevice | null,
  b: StoredDevice | null
): boolean {
  if (!a || !b) return a === b;
  if (
    a.userId !== b.userId ||
    a.deviceId !== b.deviceId ||
    a.label !== b.label ||
    a.createdAt !== b.createdAt ||
    (a.awaitingGrant === true) !== (b.awaitingGrant === true) ||
    (a.replacesDeviceId ?? null) !== (b.replacesDeviceId ?? null) ||
    (a.replacedKeychainKeyId ?? null) !== (b.replacedKeychainKeyId ?? null) ||
    !sameBytes(a.signingPublicKey, b.signingPublicKey) ||
    !sameBytes(a.unlockPublicKey, b.unlockPublicKey)
  )
    return false;
  if (!a.approval || !b.approval) return a.approval === b.approval;
  return (
    a.approval.id === b.approval.id &&
    a.approval.confirmedApproverKey === b.approval.confirmedApproverKey &&
    sameComparison(a.approval.comparison, b.approval.comparison) &&
    samePqRequest(a.approval.pq, b.approval.pq) &&
    (a.approval.nonce === null || b.approval.nonce === null
      ? a.approval.nonce === b.approval.nonce
      : sameBytes(a.approval.nonce, b.approval.nonce)) &&
    samePin(a.approval.pinAtRequest ?? null, b.approval.pinAtRequest ?? null)
  );
}

function pinUpdate(
  userId: string,
  list: VerifiedDeviceList,
  options: PinUpdateOptions
) {
  if (list.userId !== userId) throw new DeviceListPinConflict('chain');
  // Snapshot before the first await. Neither a caller nor a memory-store
  // reader may mutate bytes that the acceptance decision later relies on.
  return {
    pin: copyPin(list.pin),
    hashes: list.entries.map((entry) => new Uint8Array(entry.hash)),
    verifiedAgainstPin: !!options.verifiedAgainst,
    replaceIdentityFrom:
      options.replaceIdentityFrom === undefined
        ? undefined
        : options.replaceIdentityFrom === null
          ? null
          : copyPin(options.replaceIdentityFrom)
  };
}

function checkPinUpdate(
  current: DeviceListPin | null,
  next: ReturnType<typeof pinUpdate>
): void {
  if (current && sameBytes(current.identityKeyHash, next.pin.identityKeyHash)) {
    const ancestor = next.hashes[current.sequence];
    if (!ancestor || !sameBytes(ancestor, current.entryHash)) {
      throw new DeviceListPinConflict('chain');
    }
  } else if (current || next.replaceIdentityFrom !== undefined) {
    if (
      next.replaceIdentityFrom === undefined ||
      !samePin(current, next.replaceIdentityFrom)
    ) {
      throw new DeviceListPinConflict('identity');
    }
  }
}

/** An exclusive per-account lock within one page: each run after the last. */
function pageLock() {
  const locks = new Map<string, Promise<void>>();
  return <T>(userId: string, run: () => Promise<T>): Promise<T> => {
    const active = (locks.get(userId) ?? Promise.resolve()).then(run);
    const settled = active.then(
      () => {},
      () => {}
    );
    locks.set(userId, settled);
    return active.finally(() => {
      if (locks.get(userId) === settled) locks.delete(userId);
    });
  };
}

export function memoryDeviceStore(): DeviceKeyStore {
  const devices = new Map<string, StoredDevice>();
  const pins = new Map<string, StoredPin>();
  const locks = new Map<string, Promise<void>>();
  const trustLock = pageLock();
  return {
    loadDevice: async (userId) => devices.get(userId) ?? null,
    saveDevice: async (device) => {
      devices.set(device.userId, device);
    },
    getOrCreateDevice: async (candidate) => {
      const existing = devices.get(candidate.userId);
      if (existing) return existing;
      devices.set(candidate.userId, candidate);
      return candidate;
    },
    withDeviceLock: (userId, run) => {
      const active = (locks.get(userId) ?? Promise.resolve()).then(run);
      const settled = active.then(
        () => {},
        () => {}
      );
      locks.set(userId, settled);
      return active.finally(() => {
        if (locks.get(userId) === settled) locks.delete(userId);
      });
    },
    withTrustLock: trustLock,
    replaceDeviceIfCurrent: async (expected, candidate) => {
      if (!sameDeviceState(devices.get(candidate.userId) ?? null, expected))
        return false;
      devices.set(candidate.userId, candidate);
      return true;
    },
    deleteDevice: async (userId) => {
      devices.delete(userId);
    },
    discardCandidate: async () => {},
    clearApprovalIfCurrent: async (userId, approvalId) => {
      const device = devices.get(userId);
      if (device?.approval?.id === approvalId)
        devices.set(userId, withoutApproval(device));
    },
    loadPin: async (userId) => {
      const pin = pins.get(userId)?.pin;
      return pin ? copyPin(pin) : null;
    },
    savePin: async (userId, list, options = {}) => {
      const next = pinUpdate(userId, list, options);
      pins.set(userId, acceptPin(storedPin(pins.get(userId)), next));
    },
    forgetPinIfCurrent: async (userId, expected) => {
      if (!samePin(storedPin(pins.get(userId)).pin, expected)) return false;
      pins.delete(userId);
      return true;
    }
  };
}

export const E2EE_DATABASE = realmStorageName('openzcad-e2ee');
const DEVICES = 'devices';
const PINS = 'pins';

function promised<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB request failed'));
  });
}

let opening: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(E2EE_DATABASE, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(DEVICES)) {
        db.createObjectStore(DEVICES, { keyPath: 'userId' });
      }
      if (!db.objectStoreNames.contains(PINS)) {
        db.createObjectStore(PINS);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading must not be blocked by this one.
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

async function inStore<T>(
  store: string,
  mode: IDBTransactionMode,
  run: (objects: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const db = await openDatabase();
  const transaction = db.transaction(store, mode);
  const result = promised(run(transaction.objectStore(store)));
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    const failed = () =>
      reject(transaction.error ?? new Error('IndexedDB transaction failed'));
    transaction.onerror = failed;
    transaction.onabort = failed;
  });
  return result;
}

/** How long a device deletion waits for its post-quantum keys to go. */
const PQ_CLEANUP_BUDGET_MS = 1500;

/** Waits for `work` up to `ms`, ignoring its outcome either way. */
async function settleWithin(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    })
  ]);
  clearTimeout(timer);
}

/** This page's stand-in where the browser has no Web Locks. */
const pageTrustLock = pageLock();

export function indexedDbDeviceStore(): DeviceKeyStore {
  return {
    loadDevice: async (userId) =>
      ((await inStore(DEVICES, 'readonly', (s) => s.get(userId))) as
        StoredDevice | undefined) ?? null,
    saveDevice: async (device) => {
      await inStore(DEVICES, 'readwrite', (s) => s.put(device));
    },
    getOrCreateDevice: async (candidate) => {
      const db = await openDatabase();
      return new Promise<StoredDevice>((resolve, reject) => {
        const tx = db.transaction(DEVICES, 'readwrite');
        const objects = tx.objectStore(DEVICES);
        let device: StoredDevice;
        tx.oncomplete = () => resolve(device);
        tx.onabort = tx.onerror = () =>
          reject(tx.error ?? new Error('IndexedDB device transaction failed'));
        const read = objects.get(candidate.userId);
        read.onsuccess = () => {
          device = (read.result as StoredDevice | undefined) ?? candidate;
          if (!read.result) objects.add(device);
        };
      });
    },
    withDeviceLock: async (userId, run) => {
      if (typeof navigator === 'undefined' || !navigator.locks)
        throw new Error(
          'This browser cannot safely coordinate device approvals.'
        );
      return navigator.locks.request(
        `openzcad-e2ee-device:${userId}`,
        { mode: 'exclusive' },
        async () => run()
      );
    },
    withTrustLock: async (userId, run) => {
      // Without Web Locks the reset cannot run at all (`withDeviceLock`
      // refuses), so a pin write only needs this page's own order.
      if (typeof navigator === 'undefined' || !navigator.locks)
        return pageTrustLock(userId, run);
      return navigator.locks.request(
        `openzcad-e2ee-trust:${userId}`,
        { mode: 'exclusive' },
        async () => run()
      );
    },
    replaceDeviceIfCurrent: async (expected, candidate) => {
      const snapshot = expected ? structuredClone(expected) : null;
      const value = structuredClone(candidate);
      const db = await openDatabase();
      return new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(DEVICES, 'readwrite');
        const objects = tx.objectStore(DEVICES);
        let replaced = false;
        tx.oncomplete = () => resolve(replaced);
        tx.onabort = tx.onerror = () =>
          reject(tx.error ?? new Error('IndexedDB device update failed'));
        const read = objects.get(value.userId);
        read.onsuccess = () => {
          if (
            sameDeviceState(
              (read.result as StoredDevice | undefined) ?? null,
              snapshot
            )
          ) {
            objects.put(value);
            replaced = true;
          }
        };
      });
    },
    deleteDevice: async (userId) => {
      // Every way a device's keys are discarded (sign-out without keeping
      // it, account erasure, "Forget this device") ends here. The record
      // goes first and never waits on the post-quantum database (ADR-024):
      // a failed deletion keeps the record with its keys, so the caller can
      // retry. Its PQ keys follow, best effort and for a bounded time: an
      // open another tab blocks may never settle, and sign-out waits on
      // this under the device lock.
      //
      // That cleanup may land after the lock is released, when a
      // replacement device may already have written its own PQ keys, so it
      // deletes only the record made for the device deleted here (its id,
      // read in the deleting transaction; a new device never reuses one).
      // A record left there names a device that no longer exists and opens
      // nothing without its ECDH and ECDSA halves; the account's next
      // device replaces it (`getOrCreatePqDeviceKeys` matches the device
      // and its signing key).
      const db = await openDatabase();
      const deviceId = await new Promise<string | null>((resolve, reject) => {
        const tx = db.transaction(DEVICES, 'readwrite');
        const objects = tx.objectStore(DEVICES);
        let deleted: string | null = null;
        tx.oncomplete = () => resolve(deleted);
        tx.onabort = tx.onerror = () =>
          reject(tx.error ?? new Error('IndexedDB device deletion failed'));
        const read = objects.get(userId);
        read.onsuccess = () => {
          deleted = (read.result as StoredDevice | undefined)?.deviceId ?? null;
          objects.delete(userId);
        };
      });
      if (deviceId === null) return;
      await settleWithin(
        import('./pqKeyStore').then(({ pqKeyStore }) =>
          pqKeyStore().deleteKeys(userId, deviceId)
        ),
        PQ_CLEANUP_BUDGET_MS
      );
    },
    discardCandidate: async () => {},
    clearApprovalIfCurrent: async (userId, approvalId) => {
      const db = await openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DEVICES, 'readwrite');
        const objects = tx.objectStore(DEVICES);
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () =>
          reject(tx.error ?? new Error('IndexedDB approval update failed'));
        const read = objects.get(userId);
        read.onsuccess = () => {
          const device = read.result as StoredDevice | undefined;
          if (device?.approval?.id === approvalId)
            objects.put(withoutApproval(device));
        };
      });
    },
    loadPin: async (userId) => {
      const value: unknown = await inStore(PINS, 'readonly', (s) =>
        s.get(userId)
      );
      const pin = storedPin(value as StoredPin | DeviceListPin | undefined).pin;
      return pin ? copyPin(pin) : null;
    },
    forgetPinIfCurrent: async (userId, expected) => {
      const snapshot = expected ? copyPin(expected) : null;
      const db = await openDatabase();
      return new Promise<boolean>((resolve, reject) => {
        const tx = db.transaction(PINS, 'readwrite');
        const objects = tx.objectStore(PINS);
        let forgot = false;
        tx.oncomplete = () => resolve(forgot);
        tx.onabort = tx.onerror = () =>
          reject(tx.error ?? new Error('IndexedDB pin reset failed'));
        const read = objects.get(userId);
        read.onsuccess = () => {
          // One transaction: compare the stored pin and delete it together.
          const current = storedPin(
            read.result as StoredPin | DeviceListPin | undefined
          ).pin;
          if (!samePin(current, snapshot)) return;
          forgot = true;
          objects.delete(userId);
        };
      });
    },
    savePin: async (userId, list, options = {}) => {
      const next = pinUpdate(userId, list, options);
      const db = await openDatabase();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(PINS, 'readwrite');
        const objects = tx.objectStore(PINS);
        let conflict: Error | undefined;
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () =>
          reject(
            conflict ??
              tx.error ??
              new Error('IndexedDB pin transaction failed')
          );
        const read = objects.get(userId);
        read.onsuccess = () => {
          try {
            // IndexedDB serializes readwrite transactions across connections
            // and tabs. Check the actual pin and write in this one transaction;
            // crypto verification has already finished outside it.
            objects.put(
              acceptPin(
                storedPin(read.result as StoredPin | DeviceListPin | undefined),
                next
              ),
              userId
            );
          } catch (error) {
            conflict =
              error instanceof Error
                ? error
                : new Error('Invalid device-list pin update');
            tx.abort();
          }
        };
      });
    }
  };
}

/**
 * Whether this browser holds device keys for the account, without opening
 * (and so creating) the database when it has never been used.
 */
export async function hasStoredDevice(userId: string): Promise<boolean> {
  if (typeof indexedDB === 'undefined') return false;
  if (typeof indexedDB.databases === 'function') {
    const databases = await indexedDB.databases();
    if (!databases.some((database) => database.name === E2EE_DATABASE)) {
      return false;
    }
  }
  return (await indexedDbDeviceStore().loadDevice(userId)) !== null;
}
