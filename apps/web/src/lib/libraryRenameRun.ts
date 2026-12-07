/**
 * Library → Rename: renames a project on this device and, when the account
 * holds it, in the account, then updates its card.
 *
 * This lived inline in `App.tsx`. Its first step was already loading
 * `libraryProjectRename`, which this module imports, so it loads at that
 * same point instead of with the app: the entry chunk stays under its size
 * budget (scripts/report-bundle-sizes.mjs) by moving gesture-only code out.
 * The workspace keeps the unchanged-name and unreachable-account refusals,
 * which load nothing, and the busy state.
 */
import type { Dispatch, SetStateAction } from 'react';
import type {
  ProjectSummary,
  SaveProjectDocumentRequest,
  UserId
} from '@openzcad/shared';
import { ApiError, api } from './api';
import {
  LibraryRenameRefusal,
  renameLibraryProject
} from './libraryProjectRename';
import {
  loadLocalProject,
  saveLastSyncedVersion,
  saveLocalProject
} from './localProjectStore';
import { measuredDocumentBytes, withSavedVersion } from './projectShelf';

/** What a rename reports to, and changes in, the workspace. */
export interface LibraryRenameRunHost {
  setStatus(message: string, options?: { refusal?: boolean }): void;
  announce(
    message: string,
    action: undefined,
    options: { tone: 'warning' }
  ): void;
  reportLibraryFailure(error: unknown, fallback: string): void;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  /** The account version each project was last read or saved at. */
  readonly remoteVersions: Map<string, number>;
}

/**
 * Renames `project` to `name`. Resolves true once renamed, false when it was
 * refused or failed, having said why.
 */
export async function renameInLibrary(
  host: LibraryRenameRunHost,
  input: {
    project: ProjectSummary;
    name: string;
    /** The account holds this project. */
    inAccount: boolean;
    actorUserId: UserId;
  }
): Promise<boolean> {
  const { project, name, inAccount, actorUserId } = input;
  try {
    const stored = await renameLibraryProject(project.projectId, name, {
      actorUserId,
      loadLocal: loadLocalProject,
      saveLocal: saveLocalProject,
      ...(inAccount
        ? {
            account: {
              load: (projectId: string) => api.loadProject(projectId),
              save: (request: SaveProjectDocumentRequest) =>
                api.saveProjectDocument(request),
              markSynced: saveLastSyncedVersion
            }
          }
        : {})
    });
    if (inAccount) {
      host.remoteVersions.set(project.projectId, stored.version);
    }
    const storedBytes = measuredDocumentBytes(stored);
    host.setProjects((current) =>
      current.map((candidate) =>
        candidate.projectId === project.projectId
          ? {
              ...withSavedVersion(candidate, stored, storedBytes),
              name: stored.name
            }
          : candidate
      )
    );
    host.setStatus(`Renamed ${project.name} to ${stored.name}.`);
    return true;
  } catch (error) {
    if (error instanceof LibraryRenameRefusal) {
      host.setStatus(error.message, { refusal: true });
      host.announce(error.message, undefined, { tone: 'warning' });
    } else if (error instanceof ApiError && error.status === 409) {
      const message = `${project.name} changed in your account since this list was loaded. Open it to rename it.`;
      host.setStatus(message);
      host.announce(message, undefined, { tone: 'warning' });
    } else {
      host.reportLibraryFailure(error, `Could not rename ${project.name}.`);
    }
    return false;
  }
}
