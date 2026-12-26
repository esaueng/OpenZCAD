import type { DeviceKeyStore } from './deviceStore';
import { deviceKeyStore } from './keychainDeviceKeys';
import * as mlsStores from './mls/sessionStore';
import { lockAccount } from './unlockedKeys';
import { confirmKeySessionEnded } from './keySession';
import { shareWorkStore } from './shareWorkStore';
import { projectAuthorityStore } from './projectAuthorityStore';
import { invitationStore } from './invitationStore';
import { forgetShelfNames } from '../projectShelfNames';
import { forgetAccountShelf } from '../sealedShelfCore';
import { forgetShareLinkNames } from './sealedShareLinkNames';
import { forgetInvitationTombstones } from './invitationTombstonePins';

/**
 * Erases the account and, on the answer that signed this browser out, its
 * keys, MLS state and device here. It forgets no anti-downgrade trust (the
 * pin and floor marker): only the user's reset does (#2618).
 */
export async function eraseAccountWithKeyCleanup<
  T extends { signedOut: boolean }
>(input: {
  userId: string | null;
  isCurrentSession(): boolean;
  erase(): Promise<T>;
  onSignedOut(): void;
  store?: DeviceKeyStore;
}): Promise<T> {
  const requireCurrent = () => {
    if (!input.isCurrentSession())
      throw new Error('The signed-in account changed. Try deleting again.');
  };
  requireCurrent();
  const store = input.store ?? deviceKeyStore();
  const result = await input.erase();
  if (result.signedOut) {
    // Synchronous: neither a failed IndexedDB write nor a failed library read
    // may leave the erased account's raw key in this page.
    if (input.userId) {
      lockAccount(input.userId);
      forgetShelfNames(input.userId);
      forgetAccountShelf(input.userId, { erased: true });
      // The erased account's link names and ids, readable on this device.
      forgetShareLinkNames(input.userId);
      // A fresh account of this id starts its tombstones afresh.
      forgetInvitationTombstones(input.userId);
    }
    confirmKeySessionEnded();
    let cleanup: PromiseSettledResult<void>[] = [];
    try {
      if (input.isCurrentSession()) input.onSignedOut();
    } finally {
      // Independent cleanups: one failing must not skip the others.
      if (input.userId) {
        const userId = input.userId;
        // The device-list pin and the post-quantum floor marker stay: an
        // erasure answer is the server's word, and a false one must leave
        // the live account verifiable here. Only the user's reset in
        // Settings forgets them (`forgetEarlierAccountTrust`, #2618).
        // Settles once the device record is gone, or could not be removed.
        // State that a tab can still make or save while the record is there
        // is deleted after it: the MLS state and the invited addresses.
        let recordSettled!: () => void;
        const afterRecord = new Promise<void>((resolve) => {
          recordSettled = resolve;
        });
        const removedKeys = store.withDeviceLock(userId, async () => {
          await store.deleteDevice(userId).finally(recordSettled);
          const { pqKeyStore } = await import('./pqKeyStore');
          await pqKeyStore().deleteKeys(userId);
        });
        removedKeys.then(recordSettled, recordSettled);
        cleanup = await Promise.allSettled([
          afterRecord.then(() =>
            mlsStores.indexedDbMlsSessionStore().deleteAccount(userId)
          ),
          shareWorkStore().deleteAccount(userId),
          projectAuthorityStore().deleteAccount(userId),
          // The erased account's device keys open nothing any more. On
          // desktop the Keychain keys go before the record, so a refused
          // native removal keeps the record and its key id. User ids are
          // stable per email, so the account's own later flows reach it:
          // another erasure or signing out without keeping the device
          // retries the removal, and a new setup reuses the keys.
          //
          // Then the account's post-quantum keys (ADR-024), by user id and
          // whatever device they were made for: a sign-out whose bounded PQ
          // cleanup failed or timed out may have left them with no device
          // record. Erasure waits for this deletion, and a failure rejects
          // the erasure so it can be retried.
          removedKeys,
          // The invited addresses only: the marks of cancelled invitations
          // and removed members stay, as the pins above do.
          afterRecord.then(() => invitationStore().forgetEmails(userId))
        ]);
      }
    }
    for (const outcome of cleanup)
      if (outcome.status === 'rejected') throw outcome.reason;
  }
  return result;
}
