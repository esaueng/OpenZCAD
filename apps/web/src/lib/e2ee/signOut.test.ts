import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  exportPublicKey,
  generateEncryptionKeyPair,
  generateSigningKeyPair
} from '@openzcad/crypto';
import * as deviceStores from './deviceStore';
import * as e2eeApis from './e2eeApi';
import * as mlsStores from './mls/sessionStore';
import { sentInvitationEmails } from './invitationEmails';
import { invitationStore } from './invitationStore';
import { shareWorkStore } from './shareWorkStore';
import { signOutAfterSaving } from './signOut';
import { SHELF_NAMES_PREFIX } from '../projectShelfNames';
import { accountRowsKey, shelfEditsKey } from '../sealedShelfState';
import {
  allowKeySession,
  announceKeySessionChange,
  getKeySessionRevision
} from './keySession';
import {
  keyOperationGuard,
  lockAccountsExcept,
  rememberUnlockedAccount,
  unlockedAccount
} from './unlockedKeys';

afterEach(() => {
  lockAccountsExcept(null);
  vi.restoreAllMocks();
});

async function fixture() {
  const userId = 'user_sign_out';
  const store = deviceStores.memoryDeviceStore();
  const signing = await generateSigningKeyPair(false);
  const unlock = await generateEncryptionKeyPair(false);
  await store.saveDevice({
    userId,
    deviceId: 'sign_out_device',
    label: 'Browser',
    signing,
    unlock,
    signingPublicKey: await exportPublicKey(signing.publicKey),
    unlockPublicKey: await exportPublicKey(unlock.publicKey),
    createdAt: 1,
    approval: null
  });
  const accountKey = new Uint8Array(32).fill(0x71);
  // A signed-in page: an earlier test's sign-out ended the key session, and
  // no key enters the cache until the next sign-in reopens it.
  allowKeySession(getKeySessionRevision());
  rememberUnlockedAccount(userId, {
    generation: 1,
    commitment: 'test',
    accountKey,
    encryptionPrivateKey: unlock.privateKey
  });
  vi.spyOn(deviceStores, 'indexedDbDeviceStore').mockReturnValue(store);
  const mls = mlsStores.memoryMlsSessionStore();
  await mls.getOrCreateStateKey(
    userId,
    await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, [
      'encrypt',
      'decrypt'
    ])
  );
  vi.spyOn(mlsStores, 'indexedDbMlsSessionStore').mockReturnValue(mls);
  return { userId, store, accountKey, mls };
}

describe('saving before device-key sign-out', () => {
  it.each([undefined, false, true])(
    'removes cached titles when signing out with keepDevice %s',
    async (keepDevice) => {
      const { userId } = await fixture();
      const key = SHELF_NAMES_PREFIX + userId;
      localStorage.setItem(
        key,
        JSON.stringify([['proj_title', 'Verified name', '2026-10-28']])
      );
      await signOutAfterSaving({
        userId,
        keepDevice,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession: async () => {}
      });
      expect(localStorage.getItem(key)).toBeNull();
    }
  );
  it.each([undefined, false, true])(
    'forgets listed shelf rows but keeps unsynced shelf edits when signing out with keepDevice %s',
    async (keepDevice) => {
      const { userId } = await fixture();
      const edits = JSON.stringify({
        proj_a: {
          before: { pinned: false, sortOrder: 0, archived: false },
          after: { pinned: true, sortOrder: 0, archived: false }
        }
      });
      localStorage.setItem(
        accountRowsKey(userId),
        JSON.stringify({ proj_a: { s: 'a', o: 7 } })
      );
      localStorage.setItem(shelfEditsKey(userId), edits);
      await signOutAfterSaving({
        userId,
        keepDevice,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession: async () => {}
      });
      expect(localStorage.getItem(accountRowsKey(userId))).toBeNull();
      expect(localStorage.getItem(shelfEditsKey(userId))).toBe(edits);
      localStorage.removeItem(shelfEditsKey(userId));
    }
  );
  it('keeps device keys available for retry if the share journal cannot be erased', async () => {
    const { userId, store } = await fixture();
    vi.spyOn(shareWorkStore(), 'deleteAccount').mockRejectedValueOnce(
      new Error('Share work busy')
    );
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession
      })
    ).rejects.toThrow('Share work busy');
    expect(await store.loadDevice(userId)).not.toBeNull();
    expect(revokeSession).not.toHaveBeenCalled();
  });
  it.each([false, true])(
    'discards pending share work only when keepDevice is %s',
    async (keepDevice) => {
      const { userId } = await fixture();
      const work = shareWorkStore();
      await work.update(userId, 'project', (current) => ({
        ...current,
        notice: 'saved'
      }));
      await signOutAfterSaving({
        userId,
        keepDevice,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession: async () => {}
      });
      expect((await work.read(userId, 'project')).notice).toBe(
        keepDevice ? 'saved' : null
      );
    }
  );
  async function pendingApproval() {
    const current = await fixture();
    const device = (await current.store.loadDevice(current.userId))!;
    await current.store.saveDevice({
      ...device,
      approval: { id: 'sign_out_pending_approval', nonce: new Uint8Array(32) }
    });
    const api = e2eeApis.createE2eeApi(async () =>
      Response.json({ state: 'pending' })
    );
    const readLiveApproval = api.getApproval;
    const get = vi
      .spyOn(api, 'getApproval')
      .mockRejectedValue(
        new e2eeApis.E2eeApiError(404, 'Approval unavailable')
      );
    const cancel = vi.fn(async () => ({ ok: true as const }));
    vi.spyOn(e2eeApis, 'createE2eeApi').mockReturnValue({
      ...api,
      cancelApproval: cancel
    });
    return { ...current, cancel, get, readLiveApproval };
  }

  it('cancels the pending server approval before its only device keys disappear', async () => {
    const { userId, store, cancel } = await pendingApproval();
    let requestLive = true;
    cancel.mockImplementation(async () => {
      expect(await store.loadDevice(userId)).not.toBeNull();
      requestLive = false;
      return { ok: true };
    });
    const remove = store.deleteDevice.bind(store);
    vi.spyOn(store, 'deleteDevice').mockImplementation(async (id) => {
      // A previously scanned approval must already be unusable at key removal.
      expect(requestLive).toBe(false);
      await remove(id);
    });
    const revokeSession = vi.fn(async () => {
      expect(requestLive).toBe(false);
      expect(await store.loadDevice(userId)).toBeNull();
    });
    await signOutAfterSaving({
      userId,
      keepDevice: false,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession
    });
    expect(cancel).toHaveBeenCalledExactlyOnceWith('sign_out_pending_approval');
    expect(revokeSession).toHaveBeenCalledOnce();
  });

  it('keeps another key writer behind deletion and server revocation', async () => {
    const { userId, store, cancel } = await pendingApproval();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    cancel.mockImplementation(async () => {
      entered();
      await held;
      return { ok: true };
    });
    let sessionLive = true;
    let writerStartedBeforeLogout: boolean | undefined;
    const signingOut = signOutAfterSaving({
      userId,
      keepDevice: false,
      isCurrentSession: () => sessionLive,
      savePending: async () => {},
      revokeSession: async () => {
        sessionLive = false;
      }
    });
    await started;
    const writing = store.withDeviceLock(userId, async () => {
      writerStartedBeforeLogout = sessionLive;
      if (sessionLive)
        throw new Error('A key writer ran before sign-out finished');
    });
    const outcome = writing.then(
      () => null,
      (error: unknown) => error
    );
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(writerStartedBeforeLogout).toBeUndefined();
    } finally {
      release();
      await signingOut;
    }
    expect(await outcome).toBeNull();
    expect(writerStartedBeforeLogout).toBe(false);
    expect(await store.loadDevice(userId)).toBeNull();
  });

  it('keeps the approval ID and keys for retry when cancellation fails', async () => {
    const { userId, store, cancel } = await pendingApproval();
    cancel.mockRejectedValueOnce(new Error('Cancellation unavailable'));
    const revokeSession = vi.fn();
    const input = {
      userId,
      keepDevice: false,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession
    };
    await expect(signOutAfterSaving(input)).rejects.toThrow(
      'Cancellation unavailable'
    );
    expect((await store.loadDevice(userId))?.approval?.id).toBe(
      'sign_out_pending_approval'
    );
    expect(revokeSession).not.toHaveBeenCalled();
    await signOutAfterSaving(input);
    expect(await store.loadDevice(userId)).toBeNull();
    expect(revokeSession).toHaveBeenCalledOnce();
  });

  it('retains a pending approval when keeping the device unlocked', async () => {
    const { userId, store, cancel } = await pendingApproval();
    await signOutAfterSaving({
      userId,
      keepDevice: true,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession: async () => {}
    });
    expect(cancel).not.toHaveBeenCalled();
    expect((await store.loadDevice(userId))?.approval?.id).toBe(
      'sign_out_pending_approval'
    );
  });

  it('retains keys when an idempotent cancellation leaves the request readable', async () => {
    const { userId, store, cancel, get, readLiveApproval } =
      await pendingApproval();
    get.mockImplementation(readLiveApproval);
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession
      })
    ).rejects.toThrow('could not be canceled');
    expect(cancel).toHaveBeenCalledOnce();
    expect((await store.loadDevice(userId))?.approval?.id).toBe(
      'sign_out_pending_approval'
    );
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('retains keys when authorization is revoked before cancellation can be confirmed', async () => {
    const { userId, store, get } = await pendingApproval();
    get.mockRejectedValue(new e2eeApis.E2eeApiError(401, 'Session revoked'));
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession
      })
    ).rejects.toThrow('Session revoked');
    expect((await store.loadDevice(userId))?.approval?.id).toBe(
      'sign_out_pending_approval'
    );
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('stops removing keys or revoking a new session if the account changes during cancellation', async () => {
    const { userId, store, cancel } = await pendingApproval();
    let current = true;
    cancel.mockImplementation(async () => {
      current = false;
      return { ok: true };
    });
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => current,
        savePending: async () => {},
        revokeSession
      })
    ).rejects.toThrow('signed-in account changed');
    expect(await store.loadDevice(userId)).not.toBeNull();
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('does not drain or revoke a session that replaced the inspected account', async () => {
    const savePending = vi.fn(async () => {});
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId: 'user_sign_out',
        isCurrentSession: () => false,
        savePending,
        revokeSession
      })
    ).rejects.toThrow('signed-in account changed');
    expect(savePending).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
  });

  it('preserves device keys and the new session when the account changes during saving', async () => {
    const { userId, store, accountKey } = await fixture();
    let current = true;
    const remove = vi.spyOn(store, 'deleteDevice');
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => current,
        savePending: async () => {
          current = false;
        },
        revokeSession
      })
    ).rejects.toThrow('signed-in account changed');
    expect(remove).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
    expect(await store.loadDevice(userId)).not.toBeNull();
    expect(unlockedAccount(userId)?.accountKey).toBe(accountKey);
  });

  it('does not remove keys or revoke the session when saving fails', async () => {
    const { userId, store, accountKey } = await fixture();
    const remove = vi.spyOn(store, 'deleteDevice');
    const revokeSession = vi.fn();
    await expect(
      signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => true,
        savePending: async () => {
          throw new Error('Save failed');
        },
        revokeSession
      })
    ).rejects.toThrow('Save failed');
    expect(remove).not.toHaveBeenCalled();
    expect(revokeSession).not.toHaveBeenCalled();
    expect(await store.loadDevice(userId)).not.toBeNull();
    expect(unlockedAccount(userId)?.accountKey).toBe(accountKey);
    expect(accountKey.some((byte) => byte !== 0)).toBe(true);
  });

  it('keeps the device record when its MLS state cannot be forgotten', async () => {
    const { userId, store, mls } = await fixture();
    vi.spyOn(mls, 'deleteAccount').mockRejectedValueOnce(
      new Error('MLS state busy')
    );
    const revokeSession = vi.fn(async () => {});
    const input = {
      userId,
      keepDevice: false,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession
    };
    await expect(signOutAfterSaving(input)).rejects.toThrow('MLS state busy');
    expect(revokeSession).not.toHaveBeenCalled();
    expect(await store.loadDevice(userId)).not.toBeNull();
    await signOutAfterSaving(input);
    expect(await mls.loadStateKey(userId)).toBeNull();
    expect(await store.loadDevice(userId)).toBeNull();
  });

  it('lets no queued project operation run between the MLS state and the device record going', async () => {
    const { userId, store, mls } = await fixture();
    const remove = store.deleteDevice.bind(store);
    let seen: Promise<unknown> | undefined;
    vi.spyOn(store, 'deleteDevice').mockImplementation(async (id) => {
      expect(await mls.loadStateKey(userId)).toBeNull();
      seen = mls.withAccountLock(userId, 'shared', () =>
        store.loadDevice(userId)
      );
      await new Promise((resolve) => setTimeout(resolve, 20));
      await remove(id);
    });
    await signOutAfterSaving({
      userId,
      keepDevice: false,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession: async () => {}
    });
    expect(seen).toBeDefined();
    expect(await seen).toBeNull();
  });

  it('blocks session revocation on deletion failure, locks cached keys and allows retry', async () => {
    const { userId, store, accountKey } = await fixture();
    const pendingKeyOperation = keyOperationGuard(userId);
    const remove = vi
      .spyOn(store, 'deleteDevice')
      .mockRejectedValueOnce(new Error('Deletion aborted'));
    const savePending = vi.fn(async () => {});
    const revokeSession = vi.fn(async () => {
      expect(await store.loadDevice(userId)).toBeNull();
    });
    const input = {
      userId,
      keepDevice: false,
      isCurrentSession: () => true,
      savePending,
      revokeSession
    };
    await expect(signOutAfterSaving(input)).rejects.toThrow('Deletion aborted');
    expect(revokeSession).not.toHaveBeenCalled();
    expect(await store.loadDevice(userId)).not.toBeNull();
    expect(unlockedAccount(userId)).toBeUndefined();
    expect(accountKey.every((byte) => byte === 0)).toBe(true);
    expect(pendingKeyOperation).toThrow(DOMException);
    await signOutAfterSaving(input);
    expect(savePending).toHaveBeenCalledTimes(2);
    expect(remove).toHaveBeenCalledTimes(2);
    expect(revokeSession).toHaveBeenCalledOnce();
  });

  it.each([true, false, undefined])(
    'saves before applying the %s choice and revoking the session',
    async (keepDevice) => {
      const { userId, store, mls } = await fixture();
      const remove = vi.spyOn(store, 'deleteDevice');
      const order: string[] = [];
      await signOutAfterSaving({
        userId,
        keepDevice,
        isCurrentSession: () => true,
        savePending: async () => {
          expect(await store.loadDevice(userId)).not.toBeNull();
          expect(unlockedAccount(userId)).toBeDefined();
          order.push('saved');
        },
        revokeSession: async () => {
          expect((await store.loadDevice(userId)) !== null).toBe(
            keepDevice !== false
          );
          expect(unlockedAccount(userId)).toBeUndefined();
          order.push('revoked');
        }
      });
      expect(order).toEqual(['saved', 'revoked']);
      expect(remove).toHaveBeenCalledTimes(keepDevice === false ? 1 : 0);
      // Not keeping the device also forgets its MLS state, so a later
      // sign-in cannot reopen projects without unlocking again.
      expect((await mls.loadStateKey(userId)) !== null).toBe(
        keepDevice !== false
      );
    }
  );

  it('forgets state left without a device record when there is no key choice', async () => {
    const { userId, store, mls } = await fixture();
    await store.deleteDevice(userId);
    const invitations = invitationStore();
    await invitations.rememberEmail(userId, {
      projectId: 'proj_a',
      invitationId: 'inv_a',
      email: 'guest@example.com'
    });
    await invitations.beginRemovalCheck(userId, {
      projectId: 'proj_a',
      checkId: 'check_a',
      startedAt: 1
    });
    const revokeSession = vi.fn(async () => {
      expect(await mls.loadStateKey(userId)).toBeNull();
    });
    await signOutAfterSaving({
      userId,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession
    });
    expect(revokeSession).toHaveBeenCalledOnce();
    expect(await invitations.emails(userId)).toEqual([]);
    expect(await invitations.removalChecks(userId)).toHaveLength(1);
  });

  it('still signs out when state without a device record cannot be forgotten', async () => {
    const { userId, store, mls } = await fixture();
    await store.deleteDevice(userId);
    vi.spyOn(mls, 'deleteAccount').mockRejectedValueOnce(
      new Error('MLS state busy')
    );
    const revokeSession = vi.fn(async () => {});
    await signOutAfterSaving({
      userId,
      isCurrentSession: () => true,
      savePending: async () => {},
      revokeSession
    });
    expect(revokeSession).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    'forgets invited addresses only when keepDevice is %s',
    async (keepDevice) => {
      const { userId } = await fixture();
      const invitations = invitationStore();
      await invitations.rememberEmail(userId, {
        projectId: 'proj_a',
        invitationId: 'inv_a',
        email: 'guest@example.com'
      });
      await signOutAfterSaving({
        userId,
        keepDevice,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession: async () => {}
      });
      expect(await invitations.emails(userId)).toHaveLength(keepDevice ? 1 : 0);
    }
  );

  describe('an invitation still being sent', () => {
    const sent = (invitationId: string) => ({
      projectId: 'proj_a',
      invitationId,
      email: `${invitationId}@example.com`
    });
    /** The page's writer of sent addresses, opened now for `deviceId`. */
    const writer = (
      userId: string,
      store: deviceStores.DeviceKeyStore,
      deviceId = 'sign_out_device'
    ) =>
      sentInvitationEmails({
        userId,
        deviceId,
        revision: getKeySessionRevision(),
        devices: store,
        store: invitationStore()
      });
    const saved = async (userId: string) =>
      (await invitationStore().emails(userId)).map((e) => e.invitationId);
    const signIn = () => allowKeySession(getKeySessionRevision());

    it('writes no address back after the keys were removed, and a later sign-in keeps its own', async () => {
      const { userId, store } = await fixture();
      const invitations = invitationStore();
      const old = (await store.loadDevice(userId))!;
      await writer(userId, store)(sent('inv_before'));
      expect(await saved(userId)).toContain('inv_before');
      await invitations.rememberCancelled(userId, {
        invitationId: 'inv_cancelled',
        cancelledAt: 1
      });
      await invitations.beginRemovalCheck(userId, {
        projectId: 'proj_a',
        checkId: 'check_in_flight',
        startedAt: 1
      });

      const inFlight = writer(userId, store);
      let queued: Promise<void> | undefined;
      await signOutAfterSaving({
        userId,
        keepDevice: false,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession: async () => {
          // One answer arrives while the sign-out still holds the lock.
          queued = inFlight(sent('inv_queued'));
        }
      });
      await queued;
      await inFlight(sent('inv_late'));
      expect(await saved(userId)).toEqual([]);

      // Signed in again, with a new device: the old answer stays out.
      await store.saveDevice({ ...old, deviceId: 'next_device' });
      signIn();
      await inFlight(sent('inv_late'));
      expect(await saved(userId)).toEqual([]);
      await writer(userId, store, 'next_device')(sent('inv_next'));
      expect(await saved(userId)).toEqual(['inv_next']);
      expect(await invitations.cancelledHere(userId)).toContainEqual({
        invitationId: 'inv_cancelled',
        cancelledAt: 1
      });
      expect(
        (await invitations.removalChecks(userId)).map((c) => c.checkId)
      ).toContain('check_in_flight');
      await invitations.forgetEmails(userId);
    });

    it('saves nothing for a session that signed out keeping its device', async () => {
      const { userId, store } = await fixture();
      await writer(userId, store)(sent('inv_kept'));
      const inFlight = writer(userId, store);
      await signOutAfterSaving({
        userId,
        keepDevice: true,
        isCurrentSession: () => true,
        savePending: async () => {},
        revokeSession: async () => {}
      });
      await inFlight(sent('inv_late'));
      expect(await saved(userId)).toEqual(['inv_kept']);
      signIn();
      await inFlight(sent('inv_late'));
      await writer(userId, store)(sent('inv_next'));
      expect((await saved(userId)).sort()).toEqual(['inv_kept', 'inv_next']);
      await invitationStore().forgetEmails(userId);
    });

    it('saves nothing once another account took over the page', async () => {
      const { userId, store } = await fixture();
      const inFlight = writer(userId, store);
      const next = 'user_next_account';
      await store.saveDevice({
        ...(await store.loadDevice(userId))!,
        userId: next,
        deviceId: 'next_account_device'
      });
      allowKeySession(announceKeySessionChange());
      await inFlight(sent('inv_late'));
      expect(await saved(userId)).toEqual([]);
      await writer(next, store, 'next_account_device')(sent('inv_next'));
      expect(await saved(next)).toEqual(['inv_next']);
      expect(await saved(userId)).toEqual([]);
      await invitationStore().forgetEmails(next);
    });
  });
});
