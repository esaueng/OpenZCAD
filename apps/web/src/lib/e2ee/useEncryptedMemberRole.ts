/**
 * The signed-in account's role in an end-to-end encrypted project (ADR-024
 * Phase 5, slice 5-4), for the page's edit guards and owner-only controls:
 * the owner's own project, an editor edits and autosaves through the
 * encrypted store, a viewer gets the read-only UI. The role comes from the
 * project's MLS roles or the owner this device pinned (`memberships.ts`),
 * never the server's mirror and never the document's `ownerUserId`, which
 * any editor writes (#2618). It is read when the project opens, when the window
 * regains focus or the tab becomes visible, every `REFRESH_MS` while the tab
 * is visible, and whenever something here learns the role may have moved
 * (`refreshEncryptedMemberRole`: a write the browser or the Worker refused as
 * read-only). A hidden tab skips the timer, since each read costs account
 * requests and nobody can edit there; the Worker still refuses a demoted
 * account's writes. The crypto loads only for such a project.
 */
import { useEffect, useState } from 'react';
import type { ProjectAccessRole } from '@openzcad/shared';

/**
 * Judgment: a demotion reaches an open, visible page within this, at the
 * latest. A hidden page reads it as soon as it is shown again.
 */
export const REFRESH_MS = 20_000;

const listeners = new Set<(projectId: string) => void>();

/**
 * Projects this page read the account as the owner of, by account: shown
 * at once when the project opens again. Only `owner` is kept, since it
 * never moves on an encrypted project; a member's role, which may have,
 * is read afresh each time.
 */
const knownOwners = new Set<string>();
const ownerKey = (accountId: string, projectId: string) =>
  `${accountId}\n${projectId}`;

/** Ask every page guard showing `projectId` to read its role again. */
export function refreshEncryptedMemberRole(projectId: string): void {
  for (const listener of listeners) listener(projectId);
}

/**
 * The account's role in `projectId` while `enabled`, null until known (the
 * page then shows "Waiting for project access"). A read that fails keeps
 * the last answer. With `accountId`, an owner this page already read is
 * known at once.
 */
export function useEncryptedMemberRole(
  projectId: string | null,
  enabled: boolean,
  accountId?: string | null
): ProjectAccessRole | null {
  const [known, setKnown] = useState<{
    projectId: string;
    accountId: string | null;
    role: ProjectAccessRole | null;
  } | null>(null);
  const account = accountId ?? null;
  useEffect(() => {
    if (!enabled || !projectId) return;
    let cancelled = false;
    let running = false;
    let again = false;
    const read = async (): Promise<void> => {
      if (running) {
        again = true;
        return;
      }
      running = true;
      try {
        const { encryptedMemberRole } = await import('./memberships');
        // Bound to the account it was started for: a read that outlives an
        // account switch is refused there, and one this effect abandoned
        // records nothing (#2618 review).
        const role = await encryptedMemberRole(projectId, account ?? undefined);
        if (cancelled) return;
        if (account && role === 'owner')
          knownOwners.add(ownerKey(account, projectId));
        setKnown({ projectId, accountId: account, role });
      } catch {
        // Keep the last answer; the next read tries again.
      } finally {
        running = false;
        if (again && !cancelled) {
          again = false;
          void read();
        }
      }
    };
    void read();
    const onFocus = () => void read();
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') void read();
    };
    const onTick = () => {
      if (document.visibilityState !== 'hidden') void read();
    };
    const listener = (id: string) => {
      if (id === projectId) void read();
    };
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibilityChange);
    listeners.add(listener);
    const timer = window.setInterval(onTick, REFRESH_MS);
    return () => {
      cancelled = true;
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibilityChange);
      listeners.delete(listener);
      window.clearInterval(timer);
    };
  }, [projectId, enabled, account]);
  if (!enabled || !projectId) return null;
  if (known && known.projectId === projectId && known.accountId === account)
    return known.role;
  return account && knownOwners.has(ownerKey(account, projectId))
    ? 'owner'
    : null;
}
