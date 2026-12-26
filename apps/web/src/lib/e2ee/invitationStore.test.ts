import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { eraseAccountWithKeyCleanup } from './accountErasure';
import { memoryDeviceStore } from './deviceStore';
import {
  indexedDbInvitationStore,
  invitationStore,
  memoryInvitationStore,
  type InvitationStore
} from './invitationStore';

const USER = 'user_inviter';

async function fill(store: InvitationStore, userId: string) {
  await store.rememberEmail(userId, {
    projectId: 'proj_a',
    invitationId: 'inv_a',
    email: 'guest@example.com'
  });
  await store.saveClaim(userId, {
    projectId: 'proj_a',
    invitationId: 'inv_a',
    keyPackages: []
  });
  await store.rememberCancelled(userId, {
    invitationId: 'inv_b',
    cancelledAt: 1
  });
  await store.rememberRemoved(userId, {
    projectId: 'proj_a',
    userId: 'user_removed',
    removedAt: 1
  });
  await store.beginRemovalCheck(userId, {
    projectId: 'proj_a',
    checkId: 'check_a',
    startedAt: 1
  });
  await store.establishRemovalHistory(userId, {
    projectId: 'proj_a',
    since: 1
  });
}

async function expectSafetyMarks(store: InvitationStore, userId: string) {
  expect(await store.claim(userId, 'inv_a')).not.toBeNull();
  expect(await store.cancelledHere(userId)).toHaveLength(1);
  expect(await store.removedMembers(userId)).toHaveLength(1);
  expect(await store.removalChecks(userId)).toHaveLength(1);
  expect(await store.removalHistory(userId)).toHaveLength(1);
}

describe('forgetting invited addresses', () => {
  it.each([
    ['memory', memoryInvitationStore],
    ['IndexedDB', indexedDbInvitationStore]
  ])('removes only this account’s addresses (%s)', async (_, open) => {
    const store = open();
    const other = `${USER}_2`;
    await fill(store, USER);
    await fill(store, other);
    await store.forgetEmails(USER);
    expect(await store.emails(USER)).toEqual([]);
    await expectSafetyMarks(store, USER);
    expect(await store.emails(other)).toHaveLength(1);
  });

  it('goes with an erased account, whose safety marks stay', async () => {
    const userId = 'user_inviter_erased';
    const store = invitationStore();
    await fill(store, userId);
    await eraseAccountWithKeyCleanup({
      userId,
      isCurrentSession: () => true,
      store: memoryDeviceStore(),
      erase: async () => ({ signedOut: true }),
      onSignedOut: () => {}
    });
    expect(await store.emails(userId)).toEqual([]);
    await expectSafetyMarks(store, userId);
  });

  it('takes an address another tab saved before the erased device was gone', async () => {
    const userId = 'user_inviter_other_tab';
    const store = invitationStore();
    const devices = memoryDeviceStore();
    const remove = devices.deleteDevice.bind(devices);
    vi.spyOn(devices, 'deleteDevice').mockImplementation(async (id) => {
      // Long enough for an erasure that does not wait for the record.
      await new Promise((resolve) => setTimeout(resolve, 20));
      await store.rememberEmail(id, {
        projectId: 'proj_a',
        invitationId: 'inv_late',
        email: 'late@example.com'
      });
      await remove(id);
    });
    await eraseAccountWithKeyCleanup({
      userId,
      isCurrentSession: () => true,
      store: devices,
      erase: async () => ({ signedOut: true }),
      onSignedOut: () => {}
    });
    expect(await store.emails(userId)).toEqual([]);
  });
});
