import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair
} from '@openzcad/crypto';
import { eraseAccountWithKeyCleanup } from './accountErasure';
import { indexedDbDeviceStore, memoryDeviceStore } from './deviceStore';
import type * as PqKeyStoreModule from './pqKeyStore';
import { SHELF_NAMES_PREFIX } from '../projectShelfNames';
import { accountRowsKey, shelfEditsKey } from '../sealedShelfState';
import {
  EMPTY_SHARE_LINK_NAME_BOOK,
  localStorageShareLinkNameCopy,
  setShareLinkName
} from './sealedShareLinkNames';

const cleanup = vi.hoisted(() => ({
  removeMls: vi.fn(async () => {}),
  removeSharing: vi.fn(async () => {}),
  removeAuthority: vi.fn(async () => {})
}));
vi.mock('./mls/sessionStore', () => ({
  indexedDbMlsSessionStore: () => ({ deleteAccount: cleanup.removeMls })
}));
vi.mock('./shareWorkStore', () => ({
  shareWorkStore: () => ({ deleteAccount: cleanup.removeSharing })
}));
vi.mock('./projectAuthorityStore', () => ({
  projectAuthorityStore: () => ({ deleteAccount: cleanup.removeAuthority })
}));
// The PQ key store's deletions fail while `pq.fail` is set (an open
// another tab blocks, or a quota error); otherwise they reach IndexedDB.
const pq = vi.hoisted(() => ({ fail: false }));
vi.mock('./pqKeyStore', async (original) => {
  const real = await original<typeof PqKeyStoreModule>();
  return {
    ...real,
    pqKeyStore: () => {
      const store = real.pqKeyStore();
      return {
        ...store,
        deleteKeys: (...args: Parameters<typeof store.deleteKeys>) =>
          pq.fail
            ? Promise.reject(new Error('The PQ database is blocked.'))
            : store.deleteKeys(...args)
      };
    }
  };
});
const userId = 'user_erasure_names';
const cacheKey = SHELF_NAMES_PREFIX + userId;
const names = JSON.stringify([['proj_title', 'Verified title', '2026-10-28']]);
afterEach(() => {
  localStorage.removeItem(cacheKey);
  vi.clearAllMocks();
});

describe('erased account title cleanup', () => {
  it.each(['profile', 'all'])(
    'clears title hints synchronously for successful %s erasure',
    async (scope) => {
      localStorage.setItem(cacheKey, names);
      await eraseAccountWithKeyCleanup({
        userId,
        isCurrentSession: () => true,
        store: memoryDeviceStore(),
        erase: async () => ({ signedOut: true, scope }),
        onSignedOut: () => expect(localStorage.getItem(cacheKey)).toBeNull()
      });
      expect(localStorage.getItem(cacheKey)).toBeNull();
    }
  );

  it('forgets the MLS state only once the device record is gone, or cannot go', async () => {
    const order: string[] = [];
    cleanup.removeMls.mockImplementation(async () => {
      order.push('mls');
    });
    for (const fails of [false, true]) {
      order.length = 0;
      const store = memoryDeviceStore();
      const erasing = eraseAccountWithKeyCleanup({
        userId,
        isCurrentSession: () => true,
        store: {
          ...store,
          deleteDevice: async () => {
            await new Promise((resolve) => setTimeout(resolve, 20));
            order.push('device');
            if (fails) throw new Error('IndexedDB unavailable');
          }
        },
        erase: async () => ({ signedOut: true }),
        onSignedOut: () => {}
      });
      if (fails) await expect(erasing).rejects.toThrow('IndexedDB unavailable');
      else await erasing;
      expect(order).toEqual(['device', 'mls']);
    }
    cleanup.removeMls.mockImplementation(async () => {});
  });

  it('still clears names when an independent key-store cleanup fails', async () => {
    localStorage.setItem(cacheKey, names);
    cleanup.removeMls.mockRejectedValueOnce(new Error('MLS cleanup failed'));
    await expect(
      eraseAccountWithKeyCleanup({
        userId,
        isCurrentSession: () => true,
        store: memoryDeviceStore(),
        erase: async () => ({ signedOut: true }),
        onSignedOut: () => {}
      })
    ).rejects.toThrow('MLS cleanup failed');
    expect(localStorage.getItem(cacheKey)).toBeNull();
    expect(cleanup.removeSharing).toHaveBeenCalledWith(userId);
  });

  // PR 1921 review: the names and ids of the erased account's share links
  // must not stay readable in this browser.
  it('forgets the erased account’s share-link names', async () => {
    localStorageShareLinkNameCopy(userId).write(
      setShareLinkName(
        EMPTY_SHARE_LINK_NAME_BOOK,
        'proj_x',
        'shr_a',
        'Client review',
        1
      )
    );
    await eraseAccountWithKeyCleanup({
      userId,
      isCurrentSession: () => true,
      store: memoryDeviceStore(),
      erase: async () => ({ signedOut: true }),
      onSignedOut: () => {}
    });
    expect(localStorageShareLinkNameCopy(userId).read()).toEqual(
      EMPTY_SHARE_LINK_NAME_BOOK
    );
    expect(
      Object.keys(localStorage).some((key) =>
        key.includes('shareLinkNames.device')
      )
    ).toBe(false);
  });

  it('forgets the erased account’s listed rows and its unsynced shelf edits', async () => {
    localStorage.setItem(
      accountRowsKey(userId),
      JSON.stringify({ proj_a: { p: 1 } })
    );
    localStorage.setItem(shelfEditsKey(userId), JSON.stringify({}));
    localStorage.setItem(accountRowsKey('user_other'), '{}');
    await eraseAccountWithKeyCleanup({
      userId,
      isCurrentSession: () => true,
      store: memoryDeviceStore(),
      erase: async () => ({ signedOut: true }),
      onSignedOut: () => {}
    });
    expect(localStorage.getItem(accountRowsKey(userId))).toBeNull();
    expect(localStorage.getItem(shelfEditsKey(userId))).toBeNull();
    expect(localStorage.getItem(accountRowsKey('user_other'))).toBe('{}');
    localStorage.removeItem(accountRowsKey('user_other'));
  });

  it('retains names when the server erasure fails so the user can retry', async () => {
    localStorage.setItem(cacheKey, names);
    await expect(
      eraseAccountWithKeyCleanup({
        userId,
        isCurrentSession: () => true,
        store: memoryDeviceStore(),
        erase: async () => {
          throw new Error('erase unavailable');
        },
        onSignedOut: () => {}
      })
    ).rejects.toThrow('erase unavailable');
    expect(localStorage.getItem(cacheKey)).toBe(names);
    expect(cleanup.removeMls).not.toHaveBeenCalled();
  });
});

describe('erasing the account’s post-quantum keys (#2619 final round 3)', () => {
  const pqUser = 'user_erasure_pq';
  const pqRecord = (deviceId: string) => ({
    userId: pqUser,
    deviceId,
    signingKeyHash: 'ab'.repeat(32),
    mlKemPublicKey: new Uint8Array(1184),
    mlDsaPublicKey: new Uint8Array(1952),
    secret: { kind: 'keychain' as const, keychainKeyId: `dk_${deviceId}` },
    announcedFor: null,
    createdAt: 1
  });
  const device = async (deviceId: string) => {
    const signing = await generateSigningKeyPair(false);
    const unlock = await generateEncryptionKeyPair(false);
    return {
      userId: pqUser,
      deviceId,
      label: 'Browser',
      signing,
      unlock,
      signingPublicKey: await exportPublicKey(signing.publicKey),
      unlockPublicKey: await exportPublicKey(unlock.publicKey),
      createdAt: 1,
      approval: null
    };
  };
  const erase = (store = indexedDbDeviceStore()) =>
    eraseAccountWithKeyCleanup({
      userId: pqUser,
      isCurrentSession: () => true,
      store,
      erase: async () => ({ signedOut: true }),
      onSignedOut: () => {}
    });
  beforeEach(() => {
    // One tab: erasure takes the device lock.
    vi.stubGlobal('navigator', {
      ...navigator,
      locks: {
        request: (_name: string, _options: unknown, run: () => unknown) => run()
      }
    });
  });
  afterEach(() => {
    pq.fail = false;
    vi.unstubAllGlobals();
  });

  it('removes the PQ row a failed sign-out cleanup left behind', async () => {
    const { pqKeyStore } = await import('./pqKeyStore');
    const keys = pqKeyStore();
    const store = indexedDbDeviceStore();
    await store.getOrCreateDevice(await device('dev_1'));
    expect(await keys.replaceKeysIfCurrent(null, pqRecord('dev_1'))).toBe(true);
    // Sign-out without keeping the device: the record goes, its PQ
    // cleanup fails.
    pq.fail = true;
    await store.deleteDevice(pqUser);
    pq.fail = false;
    expect(await store.loadDevice(pqUser)).toBeNull();
    expect(await keys.loadKeys(pqUser)).not.toBeNull();
    // A later erasure removes the orphaned row.
    await erase(store);
    expect(await keys.loadKeys(pqUser)).toBeNull();
  });

  it('rejects when the PQ keys could not be deleted', async () => {
    const { pqKeyStore } = await import('./pqKeyStore');
    const keys = pqKeyStore();
    const store = indexedDbDeviceStore();
    await store.getOrCreateDevice(await device('dev_2'));
    expect(
      await keys.replaceKeysIfCurrent(
        await keys.loadKeys(pqUser),
        pqRecord('dev_2')
      )
    ).toBe(true);
    pq.fail = true;
    await expect(erase(store)).rejects.toThrow('The PQ database is blocked.');
    pq.fail = false;
    expect(await keys.loadKeys(pqUser)).not.toBeNull();
    // Erasing again succeeds and removes them.
    await erase(store);
    expect(await keys.loadKeys(pqUser)).toBeNull();
  });
});
