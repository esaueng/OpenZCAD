import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectAccessRole } from '@openzcad/shared';
import {
  commentPanelRole,
  sharingDialogRole,
  useProjectOwnership,
  type ProjectOwnershipInput
} from './projectOwnership';

// The account's verified role, as `useEncryptedMemberRole` reads it.
const encryptedMemberRole = vi.hoisted(() => vi.fn());
vi.mock('./e2ee/memberships', () => ({ encryptedMemberRole }));
const isEncryptedProject = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ isEncryptedProject }));

const OWNER = 'user_owner';
const EDITOR = 'user_editor';
const LOCAL = 'user_local_browser';
const PROJECT = 'project_forged';

/** A document an editor signed, or an earlier build cached, naming them. */
const forged = { projectId: PROJECT, ownerUserId: EDITOR };

function input(
  overrides: Partial<ProjectOwnershipInput> = {}
): ProjectOwnershipInput {
  return {
    document: forged,
    sessionUserId: EDITOR,
    shareSession: false,
    inAccount: true,
    cloudAvailable: true,
    localUserId: LOCAL,
    // The owner the comments client merged with, from the MLS roles.
    comments: { projectId: PROJECT, verifiedOwnerUserId: OWNER },
    ...overrides
  };
}

/** What the page derives, as `App.tsx` derives it. */
function page(
  overrides: Partial<ProjectOwnershipInput>,
  collaborationRole: ProjectAccessRole | null = null
) {
  const hook = renderHook(() => useProjectOwnership(input(overrides)));
  const view = () => {
    const ownership = hook.result.current;
    return {
      encryptedRole: ownership.encryptedRole,
      owns: ownership.ownsProject,
      ownsOpen: ownership.ownsOpenProject,
      member: ownership.encryptedMemberProject,
      comments: commentPanelRole(
        ownership,
        overrides.sessionUserId === undefined
          ? EDITOR
          : overrides.sessionUserId,
        collaborationRole
      ),
      sharing: sharingDialogRole(ownership, collaborationRole)
    };
  };
  return { hook, view };
}

beforeEach(() => {
  isEncryptedProject.mockImplementation((id: string) => id === PROJECT);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('useProjectOwnership (#2618)', () => {
  it('gives an editor with a forged document neither ownership nor owner controls', async () => {
    encryptedMemberRole.mockResolvedValue('editor');
    // The room may even say owner; an encrypted member's role is its MLS one.
    const { view } = page({}, 'owner');
    await vi.waitFor(() => expect(view().encryptedRole).toBe('editor'));
    expect(view()).toEqual({
      encryptedRole: 'editor',
      owns: false,
      ownsOpen: false,
      member: true,
      comments: 'viewer',
      sharing: 'editor'
    });
    expect(encryptedMemberRole).toHaveBeenCalledWith(PROJECT, EDITOR);
  });

  it('holds the project as a member’s copy while the role is not read', () => {
    encryptedMemberRole.mockReturnValue(new Promise(() => undefined));
    const { view } = page({ sessionUserId: OWNER, comments: null });
    expect(view()).toEqual({
      encryptedRole: null,
      owns: false,
      ownsOpen: false,
      member: true,
      comments: 'viewer',
      sharing: null
    });
  });

  it('keeps the owner’s controls, whatever the document names', async () => {
    encryptedMemberRole.mockResolvedValue('owner');
    const { view } = page({ sessionUserId: OWNER });
    await vi.waitFor(() => expect(view().owns).toBe(true));
    expect(view()).toEqual({
      encryptedRole: 'owner',
      owns: true,
      ownsOpen: true,
      member: false,
      comments: 'owner',
      sharing: 'owner'
    });
  });

  it('gives the comments panel no owner until the comments name one', async () => {
    encryptedMemberRole.mockResolvedValue('owner');
    const { view } = page({
      sessionUserId: OWNER,
      comments: { projectId: PROJECT, verifiedOwnerUserId: null }
    });
    await vi.waitFor(() => expect(view().owns).toBe(true));
    expect(view().comments).toBe('viewer');
  });

  it('keeps a plaintext project’s ownership as its document’s', () => {
    isEncryptedProject.mockReturnValue(false);
    const plain = { projectId: 'project_plain', ownerUserId: OWNER };
    const owned = page({
      document: plain,
      sessionUserId: OWNER,
      comments: null
    });
    expect(owned.view()).toMatchObject({
      encryptedRole: null,
      owns: true,
      member: false,
      comments: 'owner',
      sharing: null
    });
    const shared = page(
      { document: plain, sessionUserId: EDITOR, comments: null },
      'editor'
    );
    expect(shared.view()).toMatchObject({
      owns: false,
      member: false,
      comments: 'editor',
      sharing: 'editor'
    });
    expect(encryptedMemberRole).not.toHaveBeenCalled();
  });

  it('keeps a signed-out browser’s own local project, never an encrypted one', () => {
    isEncryptedProject.mockReturnValue(false);
    const local = page({
      document: { projectId: 'project_local', ownerUserId: LOCAL },
      sessionUserId: null,
      inAccount: false,
      cloudAvailable: false,
      comments: null
    });
    expect(local.view().ownsOpen).toBe(true);
    isEncryptedProject.mockReturnValue(true);
    const encrypted = page({
      document: { projectId: PROJECT, ownerUserId: LOCAL },
      sessionUserId: null,
      inAccount: false,
      cloudAvailable: false,
      comments: null
    });
    expect(encrypted.view().ownsOpen).toBe(false);
  });
});
