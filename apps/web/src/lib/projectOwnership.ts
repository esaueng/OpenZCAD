import type { ProjectAccessRole } from '@openzcad/shared';

/**
 * Judgment: how long the comments panel waits before reading the comments
 * again while an encrypted project's owner could not be verified.
 */
export const COMMENT_OWNER_RETRY_MS = 20_000;

/**
 * Whether the signed-in account owns the open project, for the workspace's
 * owner-only paths (rename outside Build, sharing, mesh cleanup) and for
 * telling the owner's own project from a member's copy.
 *
 * An encrypted project's owner is the account whose verified role is
 * `owner` (`useEncryptedMemberRole`: the project's MLS roles, or the owner
 * this device pinned), never the document's `ownerUserId`: any editor
 * writes that, and a copy cached by an earlier build may still name them
 * (#2618). Until the role is read, nobody owns it, so the page holds it
 * as a member's copy whose role is not known yet. A plaintext project's
 * owner is the account's own document's.
 */
export function ownsProject({
  encrypted,
  sessionUserId,
  encryptedRole,
  documentOwnerUserId
}: {
  readonly encrypted: boolean;
  readonly sessionUserId: string | null;
  /** The account's verified role in an encrypted project; null unknown. */
  readonly encryptedRole: ProjectAccessRole | null;
  readonly documentOwnerUserId: string | null;
}): boolean {
  if (sessionUserId === null) return false;
  if (encrypted) return encryptedRole === 'owner';
  return documentOwnerUserId === sessionUserId;
}

/**
 * The role the review comments panel (L08) acts with: which threads it
 * offers to resolve and which comments to delete.
 *
 * An encrypted project's owner is the one its MLS roles name, as the
 * comments client read them when it last merged the comments
 * (`verifiedOwnerUserId`), never the document's `ownerUserId`, which any
 * editor writes (#2618). Until that has been read, nobody is the owner. A
 * member who is not the owner is offered no more than a viewer: an
 * encrypted thread is resolved by its author or the owner
 * (`mergeCommentLogs`). A plaintext project keeps the role the account
 * states for it, or the owner by the account's own document.
 */
export function commentPanelRole({
  encrypted,
  sessionUserId,
  verifiedOwnerUserId,
  collaborationRole,
  documentOwnerUserId
}: {
  readonly encrypted: boolean;
  readonly sessionUserId: string | null;
  /** From the comments as last loaded for this project; undefined before. */
  readonly verifiedOwnerUserId: string | null | undefined;
  readonly collaborationRole: ProjectAccessRole | null;
  readonly documentOwnerUserId: string | null;
}): ProjectAccessRole {
  if (encrypted)
    return sessionUserId !== null && verifiedOwnerUserId === sessionUserId
      ? 'owner'
      : 'viewer';
  return (
    collaborationRole ??
    (sessionUserId !== null && documentOwnerUserId === sessionUserId
      ? 'owner'
      : 'viewer')
  );
}
