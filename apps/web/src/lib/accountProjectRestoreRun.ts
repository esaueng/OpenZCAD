/**
 * Restoring an unreadable account copy from the copy saved on this device
 * (the save-state "repair" path): verifies the account record is not newer,
 * asks, then archives local sources and replaces the account's current copy.
 * Existing revisions are not changed.
 *
 * This lived inline in `App.tsx`. Only an account copy that cannot be read
 * reaches it, and every step needs the network, so it loads with that rare
 * repair instead of with the app: the entry chunk stays under its size budget
 * (scripts/report-bundle-sizes.mjs) by moving gesture-only code out, not by
 * raising the budget again. The workspace has already marked the project for
 * repair before loading it, and reports a chunk that cannot load the way it
 * reports an account it cannot reach.
 */
import type { CommandManager } from '@openzcad/command-system';
import type { ProjectDocument, ProjectSummary } from '@openzcad/shared';
import { api, ApiError } from './api';
import { errorMessage } from './errors';

/** What the restore reads from, and reports to, the workspace. */
export interface AccountProjectRestoreHost {
  /** The account version each project was last read or saved at. */
  readonly remoteVersions: Map<string, number>;
  endCloudSettingsSession(): void;
  setStatus(message: string): void;
  setSaveState(state: 'saving' | 'repair'): void;
  setCloudAvailable(available: boolean): void;
  confirmInPage(request: {
    title: string;
    body: string;
    confirmLabel: string;
    tone: 'default';
  }): Promise<boolean>;
  /** The workspace's active manager now. */
  manager(): CommandManager | null;
  /** Archives the project's local-only import sources first. */
  archiveLocalSources(): Promise<unknown>;
  acceptAccountDocument(
    remote: ProjectDocument,
    local: ProjectDocument,
    summary: ProjectSummary
  ): Promise<ProjectDocument>;
}

/**
 * Restores the account copy of `localDocument` from this device, once the
 * account record is verified and the user agrees; says how it went.
 */
export async function restoreUnavailableAccountProject(
  host: AccountProjectRestoreHost,
  localDocument: ProjectDocument
): Promise<void> {
  let summary: ProjectSummary | undefined;
  try {
    summary = (await api.listProjects()).projects.find(
      (project) => project.projectId === localDocument.projectId
    );
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      host.remoteVersions.clear();
      host.endCloudSettingsSession();
    }
    host.setStatus(
      `${errorMessage(error, 'Could not verify the account record.')} Your work remains saved on this device.`
    );
    return;
  }
  if (summary?.documentVersion === undefined) {
    host.setStatus(
      'The account record could not be verified, so nothing was replaced. Your work remains saved on this device.'
    );
    return;
  }
  if (localDocument.version < summary.documentVersion) {
    host.setStatus(
      `The account record is newer than this device (version ${summary.documentVersion} vs ${localDocument.version}), so nothing was replaced. Your work remains saved on this device.`
    );
    return;
  }
  if (
    !(await host.confirmInPage({
      title: `Restore ${localDocument.name} in your account from the copy saved on this device?`,
      body: 'The unreadable current account copy will be replaced. Existing revisions are not changed.',
      confirmLabel: 'Restore from this device',
      tone: 'default'
    }))
  ) {
    host.setStatus(
      'Account restore canceled. Your work remains saved on this device.'
    );
    return;
  }

  host.setSaveState('saving');
  host.setStatus('Restoring the account copy from this device…');
  try {
    const originatingManager = host.manager();
    const { restoreAccountProjectFromDevice } =
      await import('./projectIdentityTransfer');
    const restored = await restoreAccountProjectFromDevice(
      localDocument,
      summary,
      {
        archive: () => host.archiveLocalSources(),
        currentDocument: () =>
          host.manager() === originatingManager
            ? (originatingManager?.document ?? null)
            : null,
        remoteVersions: host.remoteVersions
      }
    );
    await host.acceptAccountDocument(
      restored.document,
      localDocument,
      restored.project
    );
    host.setStatus('Restored the account copy from this device.');
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) {
      host.setSaveState('repair');
      host.setStatus(
        'The account record changed during restore, so nothing was overwritten. Retry after checking the other device.'
      );
      return;
    }
    if (error instanceof ApiError && error.status === 401) {
      host.remoteVersions.clear();
      host.endCloudSettingsSession();
    }
    host.setCloudAvailable(false);
    host.setSaveState('repair');
    host.setStatus(
      `${errorMessage(error, 'Could not restore the account copy.')} Your work remains saved on this device.`
    );
  }
}
