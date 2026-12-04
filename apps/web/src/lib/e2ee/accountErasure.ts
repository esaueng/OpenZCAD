import type { DeviceKeyStore } from './deviceStore';
import { deviceKeyStore } from './keychainDeviceKeys';
import * as mlsStores from './mls/sessionStore';
import { lockAccount } from './unlockedKeys';
import { confirmKeySessionEnded } from './keySession';
import { shareWorkStore } from './shareWorkStore';
import { projectAuthorityStore } from './projectAuthorityStore';
import { forgetShelfNames } from '../projectShelfNames';
import { forgetAccountShelf } from '../sealedShelfCore';
import { forgetShareLinkNames } from './sealedShareLinkNames';
import { forgetInvitationTombstones } from './invitationTombstonePins';
import { pqFloorMarkers, type PqFloorMarkerStore } from './pqFloorMarker';

const hex = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** Only the successful, explicitly requested erasure may reset local trust. */
export async function eraseAccountWithKeyCleanup<
  T extends { signedOut: boolean }
>(input: {
  userId: string | null;
  isCurrentSession(): boolean;
  erase(): Promise<T>;
  onSignedOut(): void;
  store?: DeviceKeyStore;
  markers?: PqFloorMarkerStore;
}): Promise<T> {
  const requireCurrent = () => {
    if (!input.isCurrentSession())
      throw new Error('The signed-in account changed. Try deleting again.');
  };
  requireCurrent();
  const store = input.store ?? deviceKeyStore();
  const markers = input.markers ?? pqFloorMarkers();
  const pin = input.userId ? await store.loadPin(input.userId) : null;
  // The identities this erasure retires, captured before the request like
  // the pin: a marker a newer session records later names another one.
  const marker = input.userId ? markers.load(input.userId) : null;
  requireCurrent();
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
      // The erased identities' post-quantum floor goes with their pin, or a
      // new setup of this (stable) user id would be refused as a downgrade.
      markers.forgetErasedIdentities(
        input.userId,
        [marker?.identityKeyHash, pin && hex(pin.identityKeyHash)].filter(
          (hash): hash is string => Boolean(hash)
        )
      );
    }
    confirmKeySessionEnded();
    let cleanup: PromiseSettledResult<void>[] = [];
    try {
      if (input.isCurrentSession()) input.onSignedOut();
    } finally {
      // Independent cleanups: one failing must not skip the others.
      if (input.userId) {
        const userId = input.userId;
        cleanup = await Promise.allSettled([
          store.forgetErasedIdentity(userId, pin),
          mlsStores.indexedDbMlsSessionStore().deleteAccount(userId),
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
          store.withDeviceLock(userId, async () => {
            await store.deleteDevice(userId);
            const { pqKeyStore } = await import('./pqKeyStore');
            await pqKeyStore().deleteKeys(userId);
          })
        ]);
      }
    }
    for (const outcome of cleanup)
      if (outcome.status === 'rejected') throw outcome.reason;
  }
  return result;
}
