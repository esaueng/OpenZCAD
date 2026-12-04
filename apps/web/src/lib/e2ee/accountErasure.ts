import type { DeleteAccountDataResponse } from '@openzcad/shared';
import type { DeviceListPin } from '@openzcad/crypto';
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

/**
 * The erasure route's own success answer for a profile or full erasure
 * (`worker/accountDeletion.ts`), and nothing looser: a stray truthy
 * `signedOut` resets no trust. The server is still not trusted to have
 * erased anything; what an answer can retire stays refused for good
 * (`refuseErasedIdentity`), so a false one gains it nothing.
 */
function confirmedErasure(result: { signedOut: boolean }): boolean {
  const answer = result as Partial<DeleteAccountDataResponse>;
  return (
    answer.ok === true &&
    answer.signedOut === true &&
    (answer.scope === 'profile' || answer.scope === 'all') &&
    Array.isArray(answer.deletedProjectIds)
  );
}

const sameIdentity = (a: DeviceListPin, b: DeviceListPin | null) =>
  b !== null && hex(a.identityKeyHash) === hex(b.identityKeyHash);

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
  if (result.signedOut && !confirmedErasure(result)) {
    throw new Error(
      'The server’s answer did not confirm the erasure. Nothing was reset on this device; try deleting again.'
    );
  }
  if (result.signedOut) {
    // Every identity this browser held for the account up to the answer:
    // the snapshot, and one another tab adopted while the request ran (a
    // replacement the Worker erased with the account). Read at once, as
    // the answer arrives; an identity first seen later is the new
    // account's. The pin read after the answer follows in the cleanup.
    const markerAtAnswer = input.userId ? markers.load(input.userId) : null;
    // Requested now, before any later write another tab makes; awaited in
    // the cleanup, where a failure rejects the erasure for a retry.
    const pinAtAnswer = input.userId ? store.loadPin(input.userId) : null;
    pinAtAnswer?.catch(() => undefined);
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
        [
          marker?.identityKeyHash,
          markerAtAnswer?.identityKeyHash,
          pin && hex(pin.identityKeyHash)
        ].filter((hash): hash is string => Boolean(hash))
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
          (async () => {
            const atAnswer = await pinAtAnswer;
            await store.forgetErasedIdentity(userId, pin);
            if (atAnswer && (!pin || !sameIdentity(atAnswer, pin))) {
              markers.forgetErasedIdentities(userId, [
                hex(atAnswer.identityKeyHash)
              ]);
              await store.forgetErasedIdentity(userId, atAnswer);
            }
          })(),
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
