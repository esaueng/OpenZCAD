/**
 * Encrypted projects this page knows the signed-in account owns, by
 * account, so the page's edit guards (`useEncryptedMemberRole`) show the
 * owner's project editable at once instead of "Waiting for project
 * access". Only `owner` is kept, since ownership never moves on an
 * encrypted project (`memberships.ts`); a member's role, which may have,
 * is read afresh each time.
 *
 * Every entry is a role this page read from the owner this device pinned
 * or the project's MLS roles: a role read that answered `owner`, or the
 * pin a creation on this page just wrote (`encryptedProjectStore`, #2912).
 * Nothing here comes from the server's mirror or a document's
 * `ownerUserId`, which any editor writes (#2618). Kept apart from the hook
 * so the encrypted store records a creation without loading React.
 */
const owned = new Set<string>();
const key = (accountId: string, projectId: string) =>
  `${accountId}\n${projectId}`;

/** Record that `accountId` owns the encrypted project `projectId`. */
export function rememberKnownProjectOwner(
  accountId: string,
  projectId: string
): void {
  owned.add(key(accountId, projectId));
}

/** Whether this page recorded `accountId` as `projectId`'s owner. */
export function isKnownProjectOwner(
  accountId: string,
  projectId: string
): boolean {
  return owned.has(key(accountId, projectId));
}
