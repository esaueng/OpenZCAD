/**
 * Sign-out from Settings: drains both cloud queues, revokes the session
 * (resuming cloud autosave when that fails), then clears every account
 * trace on this device and puts the shelf back to device projects.
 *
 * This lived inline in `App.tsx`. Only the Sign out action reaches it, and
 * it already loaded `e2ee/signOut` and needs the network before anything
 * else, so it loads with that action instead of with the app: the entry
 * chunk stays under its size budget (scripts/report-bundle-sizes.mjs) by
 * moving gesture-only code out, not by raising the budget again. The
 * workspace keeps the guard, the busy state and the failure message, so a
 * chunk that cannot load reads "Sign-out failed" as before.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { CommandManager } from '@openzcad/command-system';
import type { AuthSession, ProjectSummary } from '@openzcad/shared';
import { clearAssistantHistory } from './assistant/historyStorage';
import { api } from './api';
import type { CloudProjectAutosave } from './cloudProjectAutosave';
import type { CloudSettingsAutosave } from './cloudSettingsAutosave';
import type { DeviceKeySignOutChoice } from './e2ee/signOut';
import { lockAccountsExcept } from './e2ee/unlockedKeys';
import {
  clearAllLastSyncedVersions,
  loadLocalProject
} from './localProjectStore';

/** The workspace's account state that a sign-out reads and ends. */
export interface SignOutHost<Listing> {
  /** The signed-in session now; compared by identity. */
  session(): AuthSession | null;
  projectAutosave(): CloudProjectAutosave | null;
  settingsAutosave(): CloudSettingsAutosave | null;
  manager(): CommandManager | null;
  cloudFunctionsEnabled(): boolean;
  inShareSession(): boolean;
  /** The project whose account copy could not be read, if any. */
  accountUnavailableProjectId(): string | null;
  clearAccountUnavailable(): void;
  /** The account version each project was last read or saved at. */
  readonly remoteVersions: Map<string, number>;
  /** The organization mirror: nothing more is sent for this account. */
  confirmSignedOut(): void;
  listProjects(accountId: null): Promise<Listing>;
  keepingLandedCopies(
    listed: Listing,
    accountId: null
  ): { projects(): (current: ProjectSummary[]) => ProjectSummary[] } | null;
  endCloudSettingsAutosave(): void;
  /** Forgets the session, its account settings and collaboration rollout. */
  endSession(): void;
  clearPendingInvitation(): void;
  /** An invitation waiting for the right account, if any. */
  readonly pendingInvitationToken: string | null;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setCloudProjectIds(ids: ReadonlySet<string>): void;
  setAccountProjectListReached(reached: boolean): void;
  setSaveState(state: 'local'): void;
  setStatus(message: string): void;
  setSettingsMessage(message: string): void;
}

/**
 * Signs `departingSession` out as `choice` says. Returns early, changing
 * nothing more, once `isCurrentSession` turns false; rejects when saving or
 * revoking fails, leaving the workspace to say so.
 */
export async function signOut<Listing>(
  host: SignOutHost<Listing>,
  choice: DeviceKeySignOutChoice,
  departingSession: AuthSession | null,
  isCurrentSession: () => boolean
): Promise<void> {
  // Both queues drain before the session goes away, or their contents
  // become unsendable the moment the cookie does.
  const { signOutAfterSaving } = await import('./e2ee/signOut');
  await signOutAfterSaving({
    userId: choice.userId,
    keepDevice: choice.keepDevice,
    isCurrentSession,
    savePending: async () => {
      await host.projectAutosave()?.flushPending();
      if (!isCurrentSession()) {
        throw new Error(
          'The signed-in account changed. Try signing out again.'
        );
      }
      await host.settingsAutosave()?.flushPending();
    },
    revokeSession: async () => {
      const controller = host.projectAutosave();
      const projectId = host.manager()?.document.projectId;
      const wasHalted = controller?.isHalted ?? false;
      controller?.closeProject();
      try {
        await api.logout();
      } catch (error) {
        const canResume = () =>
          Boolean(
            controller &&
            controller === host.projectAutosave() &&
            host.cloudFunctionsEnabled() &&
            departingSession &&
            host.session() === departingSession &&
            !host.inShareSession() &&
            projectId &&
            host.manager()?.document.projectId === projectId &&
            host.manager()?.document.ownerUserId === departingSession.userId &&
            host.accountUnavailableProjectId() !== projectId
          );
        if (canResume() && projectId && wasHalted) {
          // Reopening must not clear a pre-existing conflict/refusal.
          host.setStatus(
            'Cloud autosave remains paused after sign-out failed. Reopen this project to retry syncing.'
          );
        } else if (canResume() && projectId) {
          try {
            const durable = await loadLocalProject(projectId);
            const baseline = host.remoteVersions.get(projectId);
            if (canResume() && baseline !== undefined) {
              controller!.openProject(projectId, baseline);
              if (
                durable &&
                !controller!.hasPendingChanges &&
                durable.version > baseline
              ) {
                controller!.schedule(durable);
              }
            }
          } catch {
            host.setStatus(
              'Cloud autosave could not resume after sign-out failed. Reopen this project to retry syncing.'
            );
          }
        }
        throw error;
      }
    }
  });
  if (!isCurrentSession()) return;
  host.confirmSignedOut();
  // The server session is gone: no unlocked key outlives it, even if the
  // local cleanup below fails.
  lockAccountsExcept(null);
  clearAssistantHistory();
  const listed = await host.listProjects(null);
  if (!isCurrentSession()) return;
  host.remoteVersions.clear();
  host.clearAccountUnavailable();
  host.endCloudSettingsAutosave();
  // The next sign-in on this device may be a different account. Awaited so
  // it cannot be cut short by whatever navigation follows sign-out, and a
  // failure is reported rather than left for a later reconciliation to
  // resolve against a baseline belonging to the account that just left.
  let baselinesCleared = true;
  try {
    await clearAllLastSyncedVersions();
  } catch {
    baselinesCleared = false;
  }
  if (!isCurrentSession()) return;
  host.endSession();
  // Signed out just above: the session is the listing's (none).
  const kept = host.keepingLandedCopies(listed, null);
  if (kept) host.setProjects(kept.projects());
  // Nothing is in "the account" once there is no account in session, so the
  // shelf must stop claiming otherwise.
  host.setCloudProjectIds(new Set());
  host.setAccountProjectListReached(false);
  host.setSaveState('local');
  host.clearPendingInvitation();
  host.setSettingsMessage(
    !baselinesCleared
      ? 'Signed out · this account’s sync baselines could not be cleared, so check which copy you keep if one of its projects is opened again here.'
      : host.pendingInvitationToken
        ? 'Signed out · sign in with the email address that received the project invitation.'
        : 'Signed out · device settings remain active.'
  );
}
