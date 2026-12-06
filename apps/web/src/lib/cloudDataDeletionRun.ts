/**
 * Settings → Delete cloud data: erases the account's projects, its profile,
 * or both, then brings the shelf and the open project's save state in line
 * with what the account still holds. Local copies always remain.
 *
 * This lived inline in `App.tsx`. Only that confirmed Settings action
 * reaches it, and it needs the network anyway, so it loads with the action
 * instead of with the app: the entry chunk stays under its size budget
 * (scripts/report-bundle-sizes.mjs) by moving gesture-only code out, not by
 * raising the budget again. The workspace reports a chunk that cannot load
 * as the stale-chunk or offline notice, before anything is closed or erased.
 */
import type { Dispatch, SetStateAction } from 'react';
import type {
  AccountDeletionScope,
  AuthSession,
  ProjectSummary
} from '@openzcad/shared';
import { api } from './api';
import type { CloudProjectAutosave } from './cloudProjectAutosave';
import type { CloudSettingsAutosave } from './cloudSettingsAutosave';
import { errorMessage } from './errors';
import { clearLastSyncedVersion } from './localProjectStore';
import { forgetShelfProjectNames } from './projectShelfNames';
import { countLabel } from './toasts';

/** What a project listing tells the deletion about the account. */
export interface DeletionListing {
  readonly cloudProjectIds: ReadonlySet<string>;
  readonly remoteReached: boolean;
}

/** The workspace's shelf, account state and Settings message. */
export interface CloudDataDeletionHost<Listing extends DeletionListing> {
  /** The signed-in session now; compared by identity. */
  session(): AuthSession | null;
  projectAutosave(): CloudProjectAutosave | null;
  settingsAutosave(): CloudSettingsAutosave | null;
  endCloudSettingsSession(): void;
  /** Forgets copies noted as landed, so a listing under way drops them. */
  forgetLandedCopies(projectIds: readonly string[], fromDevice: boolean): void;
  /** The organization mirror: nothing more is sent for this account. */
  confirmSignedOut(): void;
  listProjects(accountId: string | null): Promise<Listing>;
  /** The listing with the copies landed meanwhile, or null for another account. */
  keepingLandedCopies(
    listed: Listing,
    accountId: string | null
  ): {
    projects(): (current: ProjectSummary[]) => ProjectSummary[];
    cloudProjectIds(): Set<string>;
  } | null;
  /** The account version each project was last read or saved at. */
  readonly remoteVersions: Map<string, number>;
  /** The project open in the workspace, if any. */
  readonly currentProjectId: string | undefined;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setCloudProjectIds(ids: ReadonlySet<string>): void;
  setAccountProjectListReached(reached: boolean): void;
  setCloudAvailable(available: boolean): void;
  setSaveState(state: 'local' | 'synced'): void;
  setSettingsBusy(busy: boolean): void;
  setSettingsMessage(message: string): void;
}

/**
 * Erases `scope` for `departingSession`, the account signed in when the
 * action was confirmed. Rejects (after saying so in Settings) when the
 * erase fails or the account changed meanwhile.
 */
export async function deleteCloudData<Listing extends DeletionListing>(
  host: CloudDataDeletionHost<Listing>,
  departingSession: AuthSession | null,
  scope: AccountDeletionScope,
  confirmation: string,
  acknowledgedEncryptedProjectCount?: number
): Promise<void> {
  host.setSettingsBusy(true);
  host.setSettingsMessage(
    scope === 'projects'
      ? 'Permanently deleting cloud projects…'
      : scope === 'profile'
        ? 'Permanently deleting cloud profile…'
        : 'Permanently deleting all cloud data…'
  );
  try {
    const projectController = host.projectAutosave();
    if (scope === 'profile') {
      await projectController?.flushPending();
      projectController?.closeProject();
    } else {
      // The device copy is already authoritative and safe. Discard a queued
      // cloud mirror before erasure instead of recreating data the user just
      // confirmed they want gone, then wait for any request already in flight.
      projectController?.closeProject();
      await projectController?.whenIdle();
    }
    if (host.session() !== departingSession)
      throw new Error('The signed-in account changed. Try deleting again.');
    const erase = () =>
      api.deleteAccountData(
        scope,
        confirmation,
        acknowledgedEncryptedProjectCount
      );
    const eraseProfile = () =>
      import('./e2ee/accountErasure').then(({ eraseAccountWithKeyCleanup }) =>
        eraseAccountWithKeyCleanup({
          userId: departingSession?.userId ?? null,
          isCurrentSession: () => host.session() === departingSession,
          erase,
          onSignedOut: () => {
            host.endCloudSettingsSession();
            projectController?.closeProject();
          }
        })
      );
    const settingsController = host.settingsAutosave();
    const deleted =
      scope === 'projects'
        ? await (async () => {
            await settingsController?.flushPending();
            if (host.session() !== departingSession)
              throw new Error(
                'The signed-in account changed. Try deleting again.'
              );
            return erase();
          })()
        : settingsController
          ? await settingsController.withProfileErasure(eraseProfile)
          : await eraseProfile();
    if (scope === 'projects' && departingSession)
      forgetShelfProjectNames(
        departingSession.userId,
        deleted.deletedProjectIds
      );
    // Gone from the account, kept on this device: a listing already under
    // way must not list them as the account's again.
    host.forgetLandedCopies(deleted.deletedProjectIds, false);
    if (deleted.signedOut) {
      if (host.session() !== null) return;
      host.confirmSignedOut();
      projectController?.closeProject();
      const listed = await host.listProjects(null);
      if (host.session() !== null) return;
      host.remoteVersions.clear();
      host.setCloudAvailable(false);
      // Still signed out (checked above), as the listing was.
      const kept = host.keepingLandedCopies(listed, null);
      if (kept) host.setProjects(kept.projects());
      host.setCloudProjectIds(new Set());
      host.setAccountProjectListReached(false);
      host.setSaveState('local');
      host.setSettingsMessage(
        scope === 'all'
          ? 'All cloud data deleted permanently · local data remains on this device.'
          : 'Cloud profile deleted permanently · cloud projects and local data remain.'
      );
      return;
    }

    await Promise.all(
      deleted.deletedProjectIds.map(async (projectId) => {
        host.remoteVersions.delete(projectId);
        await clearLastSyncedVersion(projectId).catch(() => undefined);
      })
    );
    const listed = await host.listProjects(host.session()?.userId ?? null);
    // A sign-out or another account since leaves the shelf to its own
    // listing.
    const kept = host.keepingLandedCopies(
      listed,
      host.session()?.userId ?? null
    );
    if (kept) {
      host.setProjects(kept.projects());
      host.setCloudProjectIds(kept.cloudProjectIds());
      host.setAccountProjectListReached(listed.remoteReached);
      const currentProjectId = host.currentProjectId;
      const currentIsCloud = Boolean(
        currentProjectId && listed.cloudProjectIds.has(currentProjectId)
      );
      host.setCloudAvailable(currentIsCloud);
      host.setSaveState(currentIsCloud ? 'synced' : 'local');
      const currentVersion = currentProjectId
        ? host.remoteVersions.get(currentProjectId)
        : undefined;
      if (currentProjectId && currentVersion !== undefined) {
        projectController?.openProject(currentProjectId, currentVersion);
      }
    }
    host.setSettingsMessage(
      `${countLabel(deleted.deletedProjectIds.length, 'cloud project', 'cloud projects')} deleted permanently · local copies remain.`
    );
  } catch (error) {
    host.setSettingsMessage(errorMessage(error, 'Cloud data deletion failed.'));
    throw error;
  } finally {
    host.setSettingsBusy(false);
  }
}
