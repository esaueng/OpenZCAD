import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as PqKeyStoreModule from './pqKeyStore';
import {
  accountKeyCommitment,
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  generateSymmetricKey,
  nextDeviceListEntry,
  signDeviceListEntry,
  verifyDeviceList,
  type DeviceListEntry,
  type SignedDeviceListEntry,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type { DeviceKeyStore, StoredDevice } from './deviceStore';

const USER = 'pin_user';
beforeEach(() => {
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.resetModules();
});
afterEach(async () => {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase('openzcad-e2ee');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(new Error('Test database did not close'));
  });
  vi.unstubAllGlobals();
});

async function stores(
  backend: 'memory' | 'indexeddb'
): Promise<[DeviceKeyStore, DeviceKeyStore]> {
  const first = await import('./deviceStore');
  if (backend === 'memory') {
    const store = first.memoryDeviceStore();
    return [store, store];
  }
  const left = first.indexedDbDeviceStore();
  await left.loadPin(USER);
  // A separate module has its own open connection, as another tab would.
  vi.resetModules();
  const second = await import('./deviceStore');
  const right = second.indexedDbDeviceStore();
  await right.loadPin(USER);
  return [left, right];
}

async function fixture() {
  const identity = await generateSigningKeyPair(false);
  const identityKey = await exportPublicKey(identity.publicKey);
  const key = async () =>
    exportPublicKey((await generateEncryptionKeyPair()).publicKey);
  const genesis: DeviceListEntry = {
    userId: USER,
    sequence: 0,
    previousEntryHash: null,
    previousIdentityKeyHash: null,
    issuedAt: 1,
    encryptionKey: await key(),
    accountKeyCommitment: await accountKeyCommitment(generateSymmetricKey()),
    devices: [
      {
        deviceId: 'dev_1',
        label: 'Browser',
        signingKey: await exportPublicKey(
          (await generateSigningKeyPair()).publicKey
        ),
        unlockKey: await key(),
        addedAt: 1
      }
    ],
    unlockTargets: [
      {
        kind: 'recovery-key',
        targetId: 'rk_1',
        publicKey: await key(),
        addedAt: 1
      }
    ],
    revoked: []
  };
  const chain = [await signDeviceListEntry(identity.privateKey, genesis)];
  const list = await verifyDeviceList(identityKey, chain);
  const extend = async (
    before: VerifiedDeviceList,
    prefix: SignedDeviceListEntry[],
    issuedAt: number
  ) => {
    const entry = nextDeviceListEntry(before, { issuedAt });
    const next = [
      ...prefix,
      await signDeviceListEntry(identity.privateKey, entry)
    ];
    return { list: await verifyDeviceList(identityKey, next), chain: next };
  };
  return { list, chain, extend };
}

describe.each(['memory', 'indexeddb'] as const)(
  '%s atomic device-list pins',
  (backend) => {
    if (backend === 'indexeddb')
      it('reads legacy pin records, and refuses an identity an erasure retired until the user’s reset (#2660)', async () => {
        const [left, right] = await stores(backend);
        const a = await fixture(),
          b = await fixture();
        const put = async (value: unknown, key: string) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('openzcad-e2ee', 1);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () =>
              reject(
                new Error(
                  request.error?.message ?? 'Legacy pin fixture did not open'
                )
              );
          });
          try {
            await new Promise<void>((resolve, reject) => {
              const tx = db.transaction('pins', 'readwrite');
              tx.objectStore('pins').put(value, key);
              tx.oncomplete = () => resolve();
              tx.onabort = tx.onerror = () =>
                reject(
                  new Error(
                    tx.error?.message ?? 'Legacy pin fixture write failed'
                  )
                );
            });
          } finally {
            db.close();
          }
        };
        const get = async (key: string) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('openzcad-e2ee', 1);
            request.onsuccess = () => resolve(request.result);
            request.onerror = () =>
              reject(new Error('Pin fixture did not open'));
          });
          try {
            return await new Promise<unknown>((resolve, reject) => {
              const read = db
                .transaction('pins', 'readonly')
                .objectStore('pins')
                .get(key);
              read.onsuccess = () => resolve(read.result);
              read.onerror = () => reject(new Error('Pin fixture read failed'));
            });
          } finally {
            db.close();
          }
        };
        await put(a.list.pin, USER);
        expect(await left.loadPin(USER)).toEqual(a.list.pin);
        // Before #2618 an erasure answer retired the identity. Nothing a
        // server answers clears that now: its list reads as a fork, and
        // only the user's reset forgets the record (#2660 final re-check).
        const retired = {
          pin: null,
          erasedIdentities: [new Uint8Array(b.list.pin.identityKeyHash)]
        };
        await put(retired, USER);
        expect(await right.loadPin(USER)).toBeNull();
        await expect(right.savePin(USER, b.list)).rejects.toMatchObject({
          reason: 'chain'
        });
        // Another identity is pinned, and the retired one stays retired.
        await right.savePin(USER, a.list);
        expect(await left.loadPin(USER)).toEqual(a.list.pin);
        expect(await left.forgetPinIfCurrent(USER, a.list.pin)).toBe(true);
        await put(retired, USER);
        await right.savePin(USER, a.list);
        const advanced = await a.extend(a.list, a.chain, 2);
        await left.savePin(USER, advanced.list);
        expect(await get(USER)).toMatchObject({
          erasedIdentities: [new Uint8Array(b.list.pin.identityKeyHash)]
        });
        // The user's reset forgets the record, retired identities included.
        expect(await left.forgetPinIfCurrent(USER, advanced.list.pin)).toBe(
          true
        );
        await right.savePin(USER, b.list);
        expect(await left.loadPin(USER)).toEqual(b.list.pin);
        await put(retired, USER);
        expect(await left.forgetPinIfCurrent(USER, null)).toBe(true);
        await right.savePin(USER, b.list);
        expect(await left.loadPin(USER)).toEqual(b.list.pin);
      });

    // #2660 final re-check: a list verified against a pin the user's reset
    // forgot since is never pinned on first sight.
    it('refuses a list verified against a pin that is no longer stored', async () => {
      const [left, right] = await stores(backend);
      const a = await fixture();
      await left.savePin(USER, a.list);
      const verifiedAgainst = await left.loadPin(USER);
      const advanced = await a.extend(a.list, a.chain, 2);
      expect(await right.forgetPinIfCurrent(USER, verifiedAgainst)).toBe(true);
      await expect(
        left.savePin(USER, advanced.list, { verifiedAgainst })
      ).rejects.toMatchObject({ reason: 'chain' });
      expect(await right.loadPin(USER)).toBeNull();
      // A list verified on first sight is pinned as before, and one verified
      // against the stored pin advances it.
      await left.savePin(USER, a.list, { verifiedAgainst: null });
      await left.savePin(USER, advanced.list, {
        verifiedAgainst: await left.loadPin(USER)
      });
      expect(await right.loadPin(USER)).toEqual(advanced.list.pin);
    });

    // #2618: the user's explicit reset forgets the pin record, but only
    // the pin it judged.
    it('forgets only the exact pin the user’s reset judged, then trusts afresh', async () => {
      const [left, right] = await stores(backend);
      const a = await fixture();
      await left.savePin(USER, a.list);
      const snapshot = await left.loadPin(USER);
      const advanced = await a.extend(a.list, a.chain, 2);
      await right.savePin(USER, advanced.list);
      // Another tab moved the pin since: nothing is forgotten.
      expect(await left.forgetPinIfCurrent(USER, snapshot)).toBe(false);
      expect(await right.loadPin(USER)).toEqual(advanced.list.pin);
      expect(await left.forgetPinIfCurrent(USER, null)).toBe(false);
      expect(
        await left.forgetPinIfCurrent(USER, await right.loadPin(USER))
      ).toBe(true);
      expect(await right.loadPin(USER)).toBeNull();
      // Afterwards any list is accepted as on first sight.
      await left.savePin(USER, a.list);
      expect(await right.loadPin(USER)).toEqual(a.list.pin);
    });

    it('atomically retains one non-extractable device across connections and retries', async () => {
      const [left, right] = await stores(backend);
      const candidate = async (deviceId: string): Promise<StoredDevice> => {
        const signing = await generateSigningKeyPair(false);
        const unlock = await generateEncryptionKeyPair(false);
        return {
          userId: USER,
          deviceId,
          label: deviceId,
          signing,
          unlock,
          signingPublicKey: await exportPublicKey(signing.publicKey),
          unlockPublicKey: await exportPublicKey(unlock.publicKey),
          createdAt: 1,
          approval: null
        };
      };
      const a = await candidate('a');
      const b = await candidate('b');
      const accepted = await Promise.all([
        left.getOrCreateDevice(a),
        right.getOrCreateDevice(b)
      ]);
      expect(accepted.map((device) => device.deviceId)).toEqual(['a', 'a']);
      const stored = (await right.loadDevice(USER))!;
      expect(stored.signingPublicKey).toEqual(a.signingPublicKey);
      expect(stored.unlockPublicKey).toEqual(a.unlockPublicKey);
      expect((stored.signing.privateKey as CryptoKey).extractable).toBe(false);
      expect((stored.unlock.privateKey as CryptoKey).extractable).toBe(false);
      await left.saveDevice({
        ...stored,
        label: 'Updated',
        approval: { id: 'request', nonce: null }
      });
      expect(await right.getOrCreateDevice(b)).toMatchObject({
        deviceId: 'a',
        label: 'Updated',
        approval: { id: 'request' }
      });
      await right.saveDevice({
        ...stored,
        approval: { id: 'new_request', nonce: null }
      });
      await left.clearApprovalIfCurrent(USER, 'request');
      expect((await right.loadDevice(USER))?.approval?.id).toBe('new_request');
      await left.clearApprovalIfCurrent(USER, 'new_request');
      expect((await right.loadDevice(USER))?.approval).toBeNull();
      // A request from before `awaitingGrant` keeps waiting for its grant
      // once withdrawn (#2618); a recorded answer is kept as it is.
      expect((await right.loadDevice(USER))?.awaitingGrant).toBe(true);
      await right.saveDevice({
        ...stored,
        awaitingGrant: false,
        approval: { id: 'confirm', nonce: null }
      });
      await left.clearApprovalIfCurrent(USER, 'confirm');
      expect((await right.loadDevice(USER))?.awaitingGrant).toBe(false);
      expect((await right.loadDevice(USER))?.signingPublicKey).toEqual(
        a.signingPublicKey
      );
      const snapshot = (await left.loadDevice(USER))!;
      const saved = await Promise.all([
        left.replaceDeviceIfCurrent(snapshot, {
          ...snapshot,
          approval: { id: 'left', nonce: new Uint8Array([1]) }
        }),
        right.replaceDeviceIfCurrent(snapshot, {
          ...snapshot,
          approval: { id: 'right', nonce: new Uint8Array([2]) }
        })
      ]);
      expect(saved).toEqual([true, false]);
      expect((await right.loadDevice(USER))?.approval?.id).toBe('left');
      const pending = (await right.loadDevice(USER))!;
      await left.saveDevice({
        ...pending,
        approval: {
          ...pending.approval!,
          confirmedApproverKey: 'new confirmation'
        }
      });
      expect(await right.replaceDeviceIfCurrent(pending, snapshot)).toBe(false);
      expect(
        (await left.loadDevice(USER))?.approval?.confirmedApproverKey
      ).toBe('new confirmation');
      const comparison = {
        commitment: 'original commitment',
        responder: { key: 'original key', nonce: 'original nonce' },
        confirmed: false
      };
      for (const next of [
        comparison,
        { ...comparison, commitment: 'changed commitment' },
        {
          ...comparison,
          responder: { ...comparison.responder, key: 'changed key' }
        },
        {
          ...comparison,
          responder: { ...comparison.responder, nonce: 'changed nonce' }
        },
        { ...comparison, confirmed: true },
        undefined
      ]) {
        const before = (await right.loadDevice(USER))!;
        await left.saveDevice({
          ...before,
          approval: { ...before.approval!, comparison: next }
        });
        expect(await right.replaceDeviceIfCurrent(before, snapshot)).toBe(
          false
        );
      }
      await left.deleteDevice(USER);
      expect(await right.replaceDeviceIfCurrent(pending, snapshot)).toBe(false);
      expect(await left.loadDevice(USER)).toBeNull();
    });

    it('accepts first sight, identical heads and descendants, refusing a stale head', async () => {
      const [left, right] = await stores(backend);
      const f = await fixture();
      const newer = await f.extend(f.list, f.chain, 2);
      const newest = await f.extend(newer.list, newer.chain, 3);
      await left.savePin(USER, f.list);
      await right.savePin(USER, newer.list);
      await expect(left.savePin(USER, f.list)).rejects.toHaveProperty(
        'reason',
        'chain'
      );
      await left.savePin(USER, newer.list);
      await left.savePin(USER, newest.list);
      expect(await right.loadPin(USER)).toEqual(newest.list.pin);
    });

    it('refuses both equal-height and longer signed sibling forks', async () => {
      const [left, right] = await stores(backend);
      const f = await fixture();
      const accepted = await f.extend(f.list, f.chain, 2);
      const fork = await f.extend(f.list, f.chain, 3);
      const longerFork = await f.extend(fork.list, fork.chain, 4);
      await left.savePin(USER, accepted.list);
      for (const candidate of [fork.list, longerFork.list]) {
        await expect(right.savePin(USER, candidate)).rejects.toHaveProperty(
          'reason',
          'chain'
        );
        expect(await left.loadPin(USER)).toEqual(accepted.list.pin);
      }
    });

    it('requires exact snapshot authorization for a different identity', async () => {
      const [left, right] = await stores(backend);
      const a = await fixture();
      const b = await fixture();
      await left.savePin(USER, a.list);
      await expect(right.savePin(USER, b.list)).rejects.toHaveProperty(
        'reason',
        'identity'
      );
      await expect(
        right.savePin(USER, b.list, { replaceIdentityFrom: null })
      ).rejects.toHaveProperty('reason', 'identity');
      await right.savePin(USER, b.list, { replaceIdentityFrom: a.list.pin });
      await expect(left.savePin(USER, a.list)).rejects.toHaveProperty(
        'reason',
        'identity'
      );
      expect(await left.loadPin(USER)).toEqual(b.list.pin);
    });

    it('serializes competing first-sight writes from independent connections', async () => {
      const [left, right] = await stores(backend);
      const a = await fixture();
      const b = await fixture();
      const results = await Promise.allSettled([
        left.savePin(USER, a.list),
        right.savePin(USER, b.list)
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(await right.loadPin(USER)).toEqual(a.list.pin);
    });

    it('allows only one of two replacements authorized against the same snapshot', async () => {
      const [left, right] = await stores(backend);
      const a = await fixture();
      const b = await fixture();
      const c = await fixture();
      await left.savePin(USER, a.list);
      const options = { replaceIdentityFrom: a.list.pin };
      const results = await Promise.allSettled([
        left.savePin(USER, b.list, options),
        right.savePin(USER, c.list, options)
      ]);
      expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
      expect(await right.loadPin(USER)).toEqual(b.list.pin);
    });

    it('does not let replacement permission bypass same-identity ancestry checks', async () => {
      const [left, right] = await stores(backend);
      const f = await fixture();
      const accepted = await f.extend(f.list, f.chain, 2);
      const fork = await f.extend(f.list, f.chain, 3);
      await left.savePin(USER, accepted.list);
      await expect(
        right.savePin(USER, fork.list, {
          replaceIdentityFrom: accepted.list.pin
        })
      ).rejects.toHaveProperty('reason', 'chain');
      expect(await left.loadPin(USER)).toEqual(accepted.list.pin);
    });

    it('snapshots caller bytes and returns independent pin copies', async () => {
      const [left, right] = await stores(backend);
      const f = await fixture();
      const expected = structuredClone(f.list.pin);
      const writing = left.savePin(USER, f.list);
      f.list.pin.entryHash.fill(0);
      f.list.pin.identityKeyHash.fill(0);
      await writing;
      const loaded = (await left.loadPin(USER))!;
      expect(loaded).toEqual(expected);
      loaded.entryHash.fill(0);
      expect(await right.loadPin(USER)).toEqual(expected);
    });

    it('refuses a list for a different account', async () => {
      const [left] = await stores(backend);
      const f = await fixture();
      await expect(left.savePin('other_user', f.list)).rejects.toHaveProperty(
        'reason',
        'chain'
      );
      expect(await left.loadPin('other_user')).toBeNull();
    });
  }
);

describe('deleting the device record (#2619 review 4)', () => {
  it('deletes this account’s post-quantum keys with it, and no one else’s', async () => {
    const { pqKeyStore } = await import('./pqKeyStore');
    const pq = pqKeyStore();
    const record = (userId: string) => ({
      userId,
      deviceId: 'dev_1',
      signingKeyHash: 'ab'.repeat(32),
      mlKemPublicKey: new Uint8Array(1184),
      mlDsaPublicKey: new Uint8Array(1952),
      secret: { kind: 'keychain' as const, keychainKeyId: 'dk_1' },
      announcedFor: null,
      createdAt: 1
    });
    expect(await pq.replaceKeysIfCurrent(null, record(USER))).toBe(true);
    expect(await pq.replaceKeysIfCurrent(null, record('other_user'))).toBe(
      true
    );
    const { indexedDbDeviceStore } = await import('./deviceStore');
    const store = indexedDbDeviceStore();
    // The device the keys were made for (`dev_1`).
    await store.getOrCreateDevice(await storedDevice());
    // Sign-out without keeping the device, account erasure and "Forget
    // this device" all end here.
    await store.deleteDevice(USER);
    expect(await pq.loadKeys(USER)).toBeNull();
    expect(await pq.loadKeys('other_user')).not.toBeNull();
  });

  it('deletes only the record made for the device it names (#2619 final round 2, 2)', async () => {
    const { pqKeyStore } = await import('./pqKeyStore');
    const pq = pqKeyStore();
    const replacement = {
      userId: USER,
      deviceId: 'dev_2',
      signingKeyHash: 'cd'.repeat(32),
      mlKemPublicKey: new Uint8Array(1184),
      mlDsaPublicKey: new Uint8Array(1952),
      secret: { kind: 'keychain' as const, keychainKeyId: 'dk_2' },
      announcedFor: null,
      createdAt: 2
    };
    const before = await pq.loadKeys(USER);
    expect(await pq.replaceKeysIfCurrent(before, replacement)).toBe(true);
    // A late cleanup for the old device leaves the replacement's keys.
    await pq.deleteKeys(USER, 'dev_1');
    expect((await pq.loadKeys(USER))?.deviceId).toBe('dev_2');
    await pq.deleteKeys(USER, 'dev_2');
    expect(await pq.loadKeys(USER)).toBeNull();
  });

  it('writes no record once the operation guard stops it in the writing step (#2646 final re-check)', async () => {
    const { pqKeyStore } = await import('./pqKeyStore');
    const pq = pqKeyStore();
    const record = {
      userId: USER,
      deviceId: 'dev_3',
      signingKeyHash: 'ef'.repeat(32),
      mlKemPublicKey: new Uint8Array(1184),
      mlDsaPublicKey: new Uint8Array(1952),
      secret: { kind: 'keychain' as const, keychainKeyId: 'dk_3' },
      announcedFor: null,
      createdAt: 3
    };
    const stop = new Error('The encryption session ended.');
    await expect(
      pq.replaceKeysIfCurrent(null, record, () => {
        throw stop;
      })
    ).rejects.toBe(stop);
    expect(await pq.loadKeys(USER)).toBeNull();
    // A guard that holds writes it.
    expect(await pq.replaceKeysIfCurrent(null, record, () => {})).toBe(true);
    expect((await pq.loadKeys(USER))?.deviceId).toBe('dev_3');
    await pq.deleteKeys(USER);
  });

  const storedDevice = async (): Promise<StoredDevice> => {
    const signing = await generateSigningKeyPair(false);
    const unlock = await generateEncryptionKeyPair(false);
    return {
      userId: USER,
      deviceId: 'dev_1',
      label: 'Browser',
      signing,
      unlock,
      signingPublicKey: await exportPublicKey(signing.publicKey),
      unlockPublicKey: await exportPublicKey(unlock.publicKey),
      createdAt: 1,
      approval: null
    };
  };

  it('deletes the record when the post-quantum database fails (#2619 re-check 5)', async () => {
    vi.doMock('./pqKeyStore', () => ({
      pqKeyStore: () => ({
        deleteKeys: () => Promise.reject(new Error('The database is blocked.'))
      })
    }));
    try {
      const { indexedDbDeviceStore } = await import('./deviceStore');
      const store = indexedDbDeviceStore();
      await store.getOrCreateDevice(await storedDevice());
      await store.deleteDevice(USER);
      expect(await store.loadDevice(USER)).toBeNull();
    } finally {
      vi.doUnmock('./pqKeyStore');
    }
  });

  /** Settles within `ms`, or reports that it never did. */
  const within = <T>(promise: Promise<T>, ms = 1000) =>
    Promise.race([
      promise.then(() => 'settled' as const),
      new Promise<'stalled'>((resolve) =>
        setTimeout(() => resolve('stalled'), ms)
      )
    ]);

  it('signs out while the post-quantum database never opens (#2619 final 4)', async () => {
    // An upgrade blocked by another tab: the open never settles.
    vi.doMock('./pqKeyStore', () => ({
      pqKeyStore: () => ({ deleteKeys: () => new Promise<void>(() => {}) })
    }));
    try {
      const { indexedDbDeviceStore } = await import('./deviceStore');
      const store = indexedDbDeviceStore();
      await store.getOrCreateDevice(await storedDevice());
      expect(await within(store.deleteDevice(USER), 5000)).toBe('settled');
      expect(await store.loadDevice(USER)).toBeNull();
      const { allowKeySession, getKeySessionRevision } =
        await import('./keySession');
      allowKeySession(getKeySessionRevision());
      await store.getOrCreateDevice(await storedDevice());
      // One tab: the device lock is held for the sign-out's duration.
      vi.stubGlobal('navigator', {
        ...navigator,
        locks: {
          request: (
            _name: string,
            _options: unknown,
            run: () => Promise<unknown>
          ) => run()
        }
      });
      const { signOutAfterSaving } = await import('./signOut');
      let revoked = false;
      expect(
        await within(
          signOutAfterSaving({
            userId: USER,
            keepDevice: false,
            isCurrentSession: () => true,
            savePending: async () => {},
            revokeSession: async () => {
              revoked = true;
            }
          }),
          5000
        )
      ).toBe('settled');
      expect(revoked).toBe(true);
      expect(await store.loadDevice(USER)).toBeNull();
    } finally {
      vi.doUnmock('./pqKeyStore');
    }
  });

  it('keeps a replacement device’s post-quantum keys when the old cleanup lands late (#2619 final round 2, 2)', async () => {
    const real = await vi.importActual<typeof PqKeyStoreModule>('./pqKeyStore');
    const keys = real.memoryPqKeyStore();
    let release!: () => void;
    const stalled = new Promise<void>((resolve) => {
      release = resolve;
    });
    const late: { cleanup: Promise<void> | null } = { cleanup: null };
    // The open is blocked past the deletion's budget, then goes through.
    vi.doMock('./pqKeyStore', () => ({
      pqKeyStore: () => ({
        ...keys,
        deleteKeys: (...args: Parameters<typeof keys.deleteKeys>) =>
          (late.cleanup = stalled.then(() => keys.deleteKeys(...args)))
      })
    }));
    const record = (deviceId: string) => ({
      userId: USER,
      deviceId,
      signingKeyHash: 'ab'.repeat(32),
      mlKemPublicKey: new Uint8Array(1184),
      mlDsaPublicKey: new Uint8Array(1952),
      secret: { kind: 'keychain' as const, keychainKeyId: `dk_${deviceId}` },
      announcedFor: null,
      createdAt: 1
    });
    try {
      const { indexedDbDeviceStore } = await import('./deviceStore');
      const store = indexedDbDeviceStore();
      await store.getOrCreateDevice(await storedDevice());
      const old = record('dev_1');
      expect(await keys.replaceKeysIfCurrent(null, old)).toBe(true);
      // Sign-out: the record goes, the PQ cleanup outlasts its budget.
      expect(await within(store.deleteDevice(USER), 5000)).toBe('settled');
      expect(late.cleanup).not.toBeNull();
      // A replacement device is provisioned in the gap; its PQ keys
      // replace the old device's record.
      await store.getOrCreateDevice({
        ...(await storedDevice()),
        deviceId: 'dev_2'
      });
      const replacement = record('dev_2');
      expect(await keys.replaceKeysIfCurrent(old, replacement)).toBe(true);
      // The old cleanup completes.
      release();
      await late.cleanup;
      expect((await keys.loadKeys(USER))?.deviceId).toBe('dev_2');
    } finally {
      vi.doUnmock('./pqKeyStore');
    }
  });

  it('deletes the post-quantum keys only once the record is gone (#2619 re-check 5)', async () => {
    const seen: (StoredDevice | null)[] = [];
    vi.doMock('./pqKeyStore', () => ({
      pqKeyStore: () => ({
        deleteKeys: async (userId: string) => {
          const { indexedDbDeviceStore } = await import('./deviceStore');
          seen.push(await indexedDbDeviceStore().loadDevice(userId));
        }
      })
    }));
    try {
      const { indexedDbDeviceStore } = await import('./deviceStore');
      const store = indexedDbDeviceStore();
      await store.getOrCreateDevice(await storedDevice());
      await store.deleteDevice(USER);
      // A record kept by a failed deletion still has its keys.
      expect(seen).toEqual([null]);
    } finally {
      vi.doUnmock('./pqKeyStore');
    }
  });
});
