import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { encryptedMemberRole } from './memberships';
import { projectAuthorityStore } from './projectAuthorityStore';

// Opening the page's encrypted context refreshes `/api/session` first;
// here it fails, as it does offline.
const encryptedInvitations = vi.hoisted(() => vi.fn());
vi.mock('./encryptedProjects', () => ({ encryptedInvitations }));

const OWNER = 'user_pinned_owner';
const EDITOR = 'user_pinned_editor';
const pin = (userId: string, projectId: string, owner: string) =>
  projectAuthorityStore().update(userId, projectId, (current) => ({
    ...current,
    owner: { userId: owner, identityKeyHash: 'a'.repeat(64) }
  }));

let fetchSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  encryptedInvitations.mockRejectedValue(new TypeError('Failed to fetch'));
  fetchSpy = vi.fn(() => Promise.reject(new TypeError('Failed to fetch')));
  vi.stubGlobal('fetch', fetchSpy);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

// #2618 review: an owner offline was held at "Waiting for project access"
// because the session refresh came before the local owner pin.
it('answers the owner from this device’s pin, offline, with no request', async () => {
  await pin(OWNER, 'project_offline_owner', OWNER);
  await expect(
    encryptedMemberRole('project_offline_owner', OWNER)
  ).resolves.toBe('owner');
  expect(encryptedInvitations).not.toHaveBeenCalled();
  expect(fetchSpy).not.toHaveBeenCalled();
});

it('reads anyone else’s role from the account, bound to their session', async () => {
  // The editor's device pinned the real owner; the cached document is not
  // consulted at all.
  await pin(EDITOR, 'project_offline_member', OWNER);
  await expect(
    encryptedMemberRole('project_offline_member', EDITOR)
  ).rejects.toThrow('Failed to fetch');
  expect(encryptedInvitations).toHaveBeenCalledWith(EDITOR);
});
