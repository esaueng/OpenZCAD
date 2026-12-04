/**
 * Who owns the open project, as the workspace decides it: the owner's own
 * project or a member's copy, the owner-only paths (rename outside Build,
 * sharing, mesh cleanup), and the roles the comments panel and the sharing
 * dialog act with. `App.tsx` takes every one of these from here.
 *
 * An encrypted project's owner is the account whose verified role is
 * `owner` (`useEncryptedMemberRole`: the owner this device pinned, or the
 * project's MLS roles), never the document's `ownerUserId`: any editor
 * writes that, and a copy cached by an earlier build may still name them
 * (#2618). Until the role is read, nobody owns it, so the page holds it as
 * a member's copy whose role is not known yet ("Waiting for project
 * access"). A plaintext project's owner is the account's own document's.
 */
import type { ProjectAccessRole } from '@openzcad/shared';
import { isEncryptedProject } from './api';
import { useEncryptedMemberRole } from './e2ee/useEncryptedMemberRole';

/**
 * Judgment: how long the comments panel waits before reading the comments
 * again while an encrypted project's owner could not be verified.
 */
export const COMMENT_OWNER_RETRY_MS = 20_000;

/** What the page knows when it decides ownership. */
export interface ProjectOwnershipInput {
  readonly document: {
    readonly projectId: string;
    readonly ownerUserId: string;
  } | null;
  readonly sessionUserId: string | null;
  /** Opened through a share link rather than the account. */
  readonly shareSession: boolean;
  /** The account holds the project (`activeProjectIsCloud`). */
  readonly inAccount: boolean;
  readonly cloudAvailable: boolean;
  /** The signed-out browser's own user id. */
  readonly localUserId: string;
  /** The comments as last loaded, with the owner they were merged with. */
  readonly comments: {
    readonly projectId: string;
    readonly verifiedOwnerUserId?: string | null;
  } | null;
}

export interface ProjectOwnership {
  readonly encrypted: boolean;
  /** An encrypted project in the account, whose role the page reads. */
  readonly encryptedAccountProject: boolean;
  /** This account's verified role in it; null until read, or not one. */
  readonly encryptedRole: ProjectAccessRole | null;
  /** The signed-in account owns the project. */
  readonly ownsProject: boolean;
  /** {@link ownsProject}, or a signed-out browser's own local project. */
  readonly ownsOpenProject: boolean;
  /**
   * A member's copy of someone else's encrypted project (ADR-024 slice
   * 5-4), or the owner's own while its role is not read yet.
   */
  readonly encryptedMemberProject: boolean;
  /** An encrypted project's owner the open comments were merged with. */
  readonly commentsOwnerUserId: string | null | undefined;
}

/** Whether the page reads this account's role in the project. */
export function isEncryptedAccountProject(
  input: ProjectOwnershipInput,
  encrypted: boolean
): boolean {
  return (
    encrypted &&
    !input.shareSession &&
    input.inAccount &&
    input.sessionUserId !== null &&
    input.document !== null
  );
}

/** The ownership decision, given this account's verified role. */
export function projectOwnership(
  input: ProjectOwnershipInput,
  encrypted: boolean,
  /** `useEncryptedMemberRole` for the project; ignored when not read. */
  verifiedRole: ProjectAccessRole | null
): ProjectOwnership {
  const { document, sessionUserId } = input;
  const encryptedAccountProject = isEncryptedAccountProject(input, encrypted);
  const encryptedRole = encryptedAccountProject ? verifiedRole : null;
  const ownsProject =
    sessionUserId !== null &&
    document !== null &&
    (encrypted
      ? encryptedRole === 'owner'
      : document.ownerUserId === sessionUserId);
  return {
    encrypted,
    encryptedAccountProject,
    encryptedRole,
    ownsProject,
    ownsOpenProject:
      ownsProject ||
      (document !== null &&
        !encrypted &&
        !input.cloudAvailable &&
        document.ownerUserId === input.localUserId),
    encryptedMemberProject: encryptedAccountProject && !ownsProject,
    commentsOwnerUserId:
      encrypted && document && input.comments?.projectId === document.projectId
        ? input.comments.verifiedOwnerUserId
        : undefined
  };
}

/**
 * The page's ownership decision for the open project: reads this account's
 * role in an encrypted one (`useEncryptedMemberRole`) and decides from it.
 */
export function useProjectOwnership(
  input: ProjectOwnershipInput
): ProjectOwnership {
  const encrypted =
    input.document !== null && isEncryptedProject(input.document.projectId);
  const read = isEncryptedAccountProject(input, encrypted);
  const role = useEncryptedMemberRole(
    read ? input.document!.projectId : null,
    read,
    input.sessionUserId
  );
  return projectOwnership(input, encrypted, role);
}

/**
 * The role the review comments panel (L08) acts with: which threads it
 * offers to resolve and which comments to delete. An encrypted project's
 * owner is the one the comments were merged with, as the comments client
 * read it from the project's MLS roles (#2618); until then nobody is, and
 * a member who is not the owner is offered no more than a viewer (an
 * encrypted thread is resolved by its author or the owner,
 * `mergeCommentLogs`). A plaintext project keeps the role the account
 * states for it, or its owner's.
 */
export function commentPanelRole(
  ownership: ProjectOwnership,
  sessionUserId: string | null,
  collaborationRole: ProjectAccessRole | null
): ProjectAccessRole {
  if (ownership.encrypted)
    return sessionUserId !== null &&
      ownership.commentsOwnerUserId === sessionUserId
      ? 'owner'
      : 'viewer';
  return collaborationRole ?? (ownership.ownsProject ? 'owner' : 'viewer');
}

/**
 * The role the sharing dialog acts with. A member's role in an encrypted
 * project is its verified MLS role (slice 5-4), not the room's; its owner
 * manages sharing through the MLS group (slice 5-3b) even while no room
 * confirms the role.
 */
export function sharingDialogRole(
  ownership: ProjectOwnership,
  collaborationRole: ProjectAccessRole | null
): ProjectAccessRole | null {
  if (ownership.encryptedMemberProject) return ownership.encryptedRole;
  return (
    collaborationRole ??
    (ownership.encrypted && ownership.ownsProject ? 'owner' : null)
  );
}
