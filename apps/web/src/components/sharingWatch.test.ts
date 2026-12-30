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

describe('the open sharing dialog, as passes end', () => {
  const owner = toUserId('user_owner');
  const invitee = toUserId('user_invitee');
  const standing = (state: OwnerInvitation['state']): OwnerInvitation => ({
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
    state,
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
  });
  const sharing: ProjectSharingResponse = {
    projectId: 'proj',
    ownerUserId: owner,
    members: [],
    invitations: []
  };
  const nothing = async () => undefined;
  const list = vi.fn<(projectId: string) => Promise<OwnerInvitation[]>>();
  const peopleTrust = vi.fn(async () => []);
  /** Each background read, answered by hand. */
  const reads: ((left: OwnerInvitation[]) => void)[] = [];
  const passEnds = async () => {
    const begun = reads.length;
    act(pass);
    await waitFor(() => expect(reads).toHaveLength(begun + 1));
  };
  const confirmRow = () => screen.queryByRole('group');
  const open = () =>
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
          peopleTrust,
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

  beforeEach(() => {
    reads.length = 0;
    projectInvitations.mockReset();
    projectInvitations.mockImplementation(
      () => new Promise((done) => reads.push(done))
    );
    list.mockReset();
    peopleTrust.mockReset();
    peopleTrust.mockResolvedValue([]);
  });

  // The owner's own refresh runs a pass, whose newer read replaces this one,
  // unless that pass fails: then only the panel can tell the read is old.
  it('drops what a pass left when the owner acted before it was read', async () => {
    list.mockResolvedValue([standing('confirm-add')]);
    open();
    const row = await screen.findByRole('group', {
      name: 'Confirm this person'
    });
    await passEnds();
    list.mockResolvedValue([]);
    await userEvent.click(within(row).getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(confirmRow()).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.queryByText('Working…')).not.toBeInTheDocument()
    );
    await act(async () => reads[0]!([standing('confirm-add')]));
    expect(confirmRow()).not.toBeInTheDocument();
  });

  it('shows a slow read though passes go on ending, then reads once more', async () => {
    list.mockResolvedValue([standing('waiting-for-keys')]);
    open();
    expect(await screen.findByText(/^Waiting for keys/)).toBeVisible();
    await passEnds();
    act(pass);
    act(pass);
    await act(async () => reads[0]!([standing('confirm-add')]));
    expect(confirmRow()).toBeVisible();
    // Never two at once, so no older answer can follow a newer one.
    await waitFor(() => expect(reads).toHaveLength(2));
    await act(async () => reads[1]!([]));
    expect(confirmRow()).not.toBeInTheDocument();
    expect(reads).toHaveLength(2);
  });

  it('goes on after a read that fails', async () => {
    list.mockResolvedValue([standing('confirm-add')]);
    open();
    expect(await screen.findByRole('group')).toBeVisible();
    projectInvitations.mockRejectedValueOnce(new Error('Offline.'));
    act(pass);
    await waitFor(() => expect(projectInvitations).toHaveBeenCalledOnce());
    expect(confirmRow()).toBeVisible();
    await passEnds();
    await act(async () => reads[0]!([]));
    expect(confirmRow()).not.toBeInTheDocument();
  });

  it('reads what a pass left while the panel was still opening', async () => {
    list.mockResolvedValue([standing('confirm-add')]);
    let trusted: () => void = () => undefined;
    peopleTrust.mockImplementationOnce(
      () => new Promise((done) => (trusted = () => done([])))
    );
    open();
    expect(await screen.findByRole('group')).toBeVisible();
    // Another device adds them now, after the panel read its list.
    act(pass);
    await act(async () => trusted());
    await waitFor(() => expect(reads).toHaveLength(1));
    await act(async () => reads[0]!([]));
    expect(confirmRow()).not.toBeInTheDocument();
  });
});
