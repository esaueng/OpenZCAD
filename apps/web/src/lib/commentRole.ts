import type { ProjectAccessRole } from '@openzcad/shared';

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
