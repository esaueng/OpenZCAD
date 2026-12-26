import { lockAccount } from './unlockedKeys';
import type { DeviceKeyStore } from './deviceStore';
import { deviceKeyStore } from './keychainDeviceKeys';
import * as mlsStores from './mls/sessionStore';
import { createE2eeApi } from './e2eeApi';
import { confirmApprovalCancellation } from './approvalCancellation';
import { shareWorkStore } from './shareWorkStore';
import { projectAuthorityStore } from './projectAuthorityStore';
import { invitationStore } from './invitationStore';
import { forgetShelfNames } from '../projectShelfNames';
import { forgetShareLinkNames } from './sealedShareLinkNames';
import { forgetAccountShelf } from '../sealedShelfCore';
import {
  beginKeySessionTeardown,
  finishKeySessionTeardown
} from './keySession';

export interface DeviceKeySignOutChoice {
  readonly userId: string;
  readonly keepDevice?: boolean;
}

/**
 * Ends this page's hold on the account's keys at sign-out. Keeping the
 * device unlocked leaves its device key in this browser for the next
 * sign-in; declining deletes it with the session (ADR-024, Key lifecycle),
 * together with the account's MLS state key and sealed project sessions.
 * The device stays listed until another device removes it.
 */
export async function endKeySession(
  userId: string,
  keepDevice: boolean,
  requireCurrentSession: () => void
): Promise<void> {
  const store = deviceKeyStore();
  await store.withDeviceLock(userId, () =>
    clearDeviceUnderLock(store, userId, keepDevice, requireCurrentSession)
  );
}

async function clearDeviceUnderLock(
  store: DeviceKeyStore,
  userId: string,
  keepDevice: boolean,
  requireCurrentSession: () => void
): Promise<void> {
  requireCurrentSession();
  lockAccount(userId);
  forgetShelfNames(userId);
  forgetShareLinkNames(userId);
  // Unsynced shelf edits stay journaled for the account's return.
  forgetAccountShelf(userId, { erased: false });
  if (!keepDevice) {
    const device = await store.loadDevice(userId);
    requireCurrentSession();
    if (device?.approval) {
      // Keep the request ID and keys if cancellation cannot finish; the user
      // can retry without leaving an approvable request for discarded keys.
      await confirmApprovalCancellation(
        createE2eeApi(),
        device.approval.id,
        requireCurrentSession
      );
    }
    requireCurrentSession();
    // Remove journals and MLS state before the device keys. A failed cleanup
    // keeps the device record so signing out can be retried.
    await shareWorkStore().deleteAccount(userId);
    requireCurrentSession();
    await projectAuthorityStore().deleteAccount(userId);
    requireCurrentSession();
    await invitationStore().forgetEmails(userId);
    requireCurrentSession();
    // Both under the MLS account lock: a project operation still queued in
    // any tab then finds no device to make new state for.
    await mlsStores
      .indexedDbMlsSessionStore()
      .deleteAccount(userId, async (forget) => {
        requireCurrentSession();
        await forget();
        requireCurrentSession();
        await store.deleteDevice(userId);
      });
  }
}

/**
 * MLS state left for an account this browser holds no device for (its keys
 * were removed before that also removed the state). Sign-out asks nothing
 * then, since there is no device to keep, so the leftovers go with it. A
 * device record found under the lock (another tab enrolled one) keeps
 * everything. Best effort: nobody chose a removal that has to be retried,
 * and a failure must not keep the user signed in.
 */
async function clearStateWithoutDevice(
  userId: string,
  requireCurrentSession: () => void
): Promise<void> {
  const store = deviceKeyStore();
  try {
    await store.withDeviceLock(userId, async () => {
      requireCurrentSession();
      if (await store.loadDevice(userId)) return;
      requireCurrentSession();
      await mlsStores.indexedDbMlsSessionStore().deleteAccount(userId);
      requireCurrentSession();
      await invitationStore().forgetEmails(userId);
    });
  } catch {
    // Tried again at the next sign-out, or by the next enrollment's joins.
  }
}

/** Save with the live session, then finish its key choice before revoking it. */
export async function signOutAfterSaving(input: {
  userId: string | null;
  keepDevice?: boolean;
  isCurrentSession(): boolean;
  savePending(): Promise<void>;
  revokeSession(): Promise<unknown>;
}): Promise<void> {
  const requireCurrentSession = () => {
    if (!input.isCurrentSession()) {
      throw new Error('The signed-in account changed. Try signing out again.');
    }
  };
  requireCurrentSession();
  await input.savePending();
  requireCurrentSession();
  const teardown = beginKeySessionTeardown();
  try {
    if (input.userId && input.keepDevice !== undefined) {
      const store = deviceKeyStore();
      const userId = input.userId;
      const keepDevice = input.keepDevice;
      await store.withDeviceLock(userId, async () => {
        await clearDeviceUnderLock(
          store,
          userId,
          keepDevice,
          requireCurrentSession
        );
        requireCurrentSession();
        await input.revokeSession();
        // Invalidate queued writers before releasing the shared device lock.
        finishKeySessionTeardown(teardown.operation, true);
      });
    } else {
      if (input.userId)
        await clearStateWithoutDevice(input.userId, requireCurrentSession);
      requireCurrentSession();
      await input.revokeSession();
      if (input.userId) {
        forgetShelfNames(input.userId);
        forgetShareLinkNames(input.userId);
        forgetAccountShelf(input.userId, { erased: false });
      }
      finishKeySessionTeardown(teardown.operation, true);
    }
  } catch (error) {
    finishKeySessionTeardown(teardown.operation, false);
    throw error;
  }
}
