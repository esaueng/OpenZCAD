import { createElement } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toUserId, type ProjectSharingResponse } from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OwnerInvitation } from '../lib/e2ee/invitations';

const runner = vi.hoisted(() => ({
  passes: new Set<() => void>(),
  sync: vi.fn(async () => null)
}));
vi.mock('../lib/e2ee/invitationRunner', () => ({
  syncInvitationsNow: runner.sync,
  subscribeInvitationPasses: (listener: () => void) => {
    runner.passes.add(listener);
    return () => runner.passes.delete(listener);
  }
}));
vi.mock('../lib/e2ee/encryptedProjects', () => ({
  encryptedInvitations: vi.fn(async () => ({}))
}));
const projectInvitations = vi.hoisted(() => vi.fn());
vi.mock('../lib/e2ee/invitations', () => ({ projectInvitations }));

const { pageEncryptedSharingClient, ProjectSharingDialog, SHARING_POLL_MS } =
  await import('./ProjectSharingDialog');

const pass = () => {
  for (const listener of runner.passes) listener();
};

describe('the open sharing dialog’s watch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    runner.sync.mockClear();
    projectInvitations.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('asks for a pass only while it waits, on a visible page, until it stops', () => {
    let waiting = true;
    const visibility = vi
      .spyOn(document, 'visibilityState', 'get')
      .mockReturnValue('visible');
    const stop = pageEncryptedSharingClient.watch!('proj', {
      waiting: () => waiting,
      heard: vi.fn()
    });
    vi.advanceTimersByTime(SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(1);
    visibility.mockReturnValue('hidden');
    vi.advanceTimersByTime(SHARING_POLL_MS);
    visibility.mockReturnValue('visible');
    waiting = false;
    vi.advanceTimersByTime(SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(1);
    waiting = true;
    vi.advanceTimersByTime(SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(2);
    stop();
    vi.advanceTimersByTime(3 * SHARING_POLL_MS);
    expect(runner.sync).toHaveBeenCalledTimes(2);
    expect(runner.passes.size).toBe(0);
  });

  it('says when a pass ends, with a read that asks for no other', async () => {
    const heard = vi.fn<(read: () => Promise<OwnerInvitation[]>) => void>();
    const stop = pageEncryptedSharingClient.watch!('proj', {
      waiting: () => false,
      heard
    });
    pass();
    expect(heard).toHaveBeenCalledOnce();
    projectInvitations.mockResolvedValueOnce(['left']);
    expect(await heard.mock.calls[0]![0]()).toEqual(['left']);
    expect(projectInvitations).toHaveBeenCalledWith({}, 'proj');
    expect(runner.sync).not.toHaveBeenCalled();
    stop();
    pass();
    expect(heard).toHaveBeenCalledOnce();
  });
});

// The owner's own refresh runs a pass, whose newer read replaces this one,
// unless that pass fails: then only the panel can tell the read is old.
it('drops what a pass left when the owner acted before it was read', async () => {
  const owner = toUserId('user_owner');
  const invitee = toUserId('user_invitee');
  const accepted: OwnerInvitation = {
    record: {
      invitationId: 'inv_late',
      projectId: 'proj',
      inviterUserId: owner,
      role: 'editor',
      emailHash: 'ab'.repeat(32),
      statement: 'AA',
      signature: 'AA',
      signerDeviceId: 'dev_owner',
      createdAt: '2026-10-24T00:00:00.000Z',
      expiresAt: Date.now() + 3 * 86_400_000,
      acceptedByUserId: invitee,
      acceptedAt: null,
      completedAt: null,
      completedEpoch: null,
      revokedAt: null
    },
    state: 'confirm-add',
    email: null,
    statement: {
      projectId: 'proj',
      role: 'editor'
    } as OwnerInvitation['statement'],
    acceptor: {
      userId: invitee,
      identityKeyHash: 'dd'.repeat(32),
      code: '77777 88888',
      email: null,
      verified: false,
      pinned: true
    }
  };
  const sharing: ProjectSharingResponse = {
    projectId: 'proj',
    ownerUserId: owner,
    members: [],
    invitations: []
  };
  const list = vi.fn(async () => [accepted]);
  const nothing = async () => undefined;
  render(
    createElement(ProjectSharingDialog, {
      projectId: 'proj',
      role: 'owner',
      collaborationStatus: 'live',
      lease: null,
      currentUserId: owner,
      client: {
        getProjectSharing: async () => sharing
      } as unknown as Parameters<typeof ProjectSharingDialog>[0]['client'],
      encrypted: true,
      encryptedClient: {
        watch: pageEncryptedSharingClient.watch!,
        list,
        confirmAdd: nothing,
        invite: nothing,
        revoke: nothing,
        changeRole: nothing,
        remove: nothing,
        leave: nothing
      },
      encryptedShareLinkClient: {
        list: async () => ({
          links: [],
          needsConfirmation: false,
          retired: []
        }),
        create: async () => ({ url: '', shareId: '' }),
        revoke: nothing,
        confirm: nothing,
        reissue: nothing,
        subscribeRemovals: () => () => undefined
      },
      onClose: () => undefined
    })
  );
  const row = await screen.findByRole('group', { name: 'Confirm this person' });

  let late: (value: OwnerInvitation[]) => void = () => undefined;
  projectInvitations.mockReset();
  projectInvitations.mockImplementationOnce(
    () => new Promise((done) => (late = done))
  );
  act(pass);
  await waitFor(() => expect(projectInvitations).toHaveBeenCalledOnce());
  list.mockResolvedValue([]);
  await userEvent.click(within(row).getByRole('button', { name: 'Add' }));
  await waitFor(() =>
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  );
  await waitFor(() =>
    expect(screen.queryByText('Working…')).not.toBeInTheDocument()
  );
  await act(async () => late([accepted]));
  expect(screen.queryByRole('group')).not.toBeInTheDocument();
});
