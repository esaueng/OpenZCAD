/**
 * File → Import project… (and a backup dropped on the viewport or the start
 * screen): the picked `.openzcad` file restored as a separate project on
 * this device, opened when the user is still where they started.
 *
 * This lived inline in `App.tsx`. Only restoring a backup reaches it, and
 * that already loaded `projectBackupWorkerClient` before doing anything
 * with the file, so this module is that client's only loader and the two
 * load together: the entry chunk stays under its size budget
 * (scripts/report-bundle-sizes.mjs) by moving gesture-only code out. The
 * workspace keeps the busy guard, the progress card's start and the
 * failure message, so a module that cannot load reads "Project import
 * failed" as before.
 */
import type { Dispatch, SetStateAction } from 'react';
import {
  compareProjectSummaries,
  DEFAULT_PROJECT_ORGANIZATION,
  type ProjectDocument,
  type ProjectSummary,
  type UserId
} from '@openzcad/shared';
import type { ImportProgressSink } from './importProgress';
import { saveImportedProject } from './localProjectStore';
import { restoreProjectInWorker } from './projectBackupWorkerClient';
import { summarizeLocalDocument } from './projectShelf';

/** The workspace state a restore reads and the actions it takes. */
export interface ProjectRestoreHost {
  readonly ownerUserId: UserId;
  /** False once the user has navigated since the restore began. */
  isCurrent(): boolean;
  /** Still current, and the project on screen is the one it began over. */
  stillOrigin(): boolean;
  flushPendingLocalSave(): Promise<void>;
  /** Opens the restored project in place of the one on screen. */
  open(document: ProjectDocument): void;
  setProjects: Dispatch<SetStateAction<ProjectSummary[]>>;
  setStatus(text: string): void;
}

/** Restores `file`, reporting on `sink`; throws for the workspace to say. */
export async function restoreProject(
  host: ProjectRestoreHost,
  file: File,
  sink: ImportProgressSink
): Promise<void> {
  let opened = false;
  const { backup, sourceBodies } = await restoreProjectInWorker(
    file,
    host.ownerUserId
  );
  sink.update({ phase: 'saving', fraction: null });
  await saveImportedProject(backup, sourceBodies);
  if (host.stillOrigin()) {
    await host.flushPendingLocalSave();
    if (host.stillOrigin()) {
      host.open(backup.document);
      opened = true;
    }
  }
  host.setProjects((current) =>
    [
      ...current,
      summarizeLocalDocument(backup.document, DEFAULT_PROJECT_ORGANIZATION)
    ].sort(compareProjectSummaries)
  );
  if (host.isCurrent())
    host.setStatus(
      `Imported ${backup.document.name} as a separate local project.`
    );
  sink.finish({
    tone: 'ok',
    message: opened
      ? `opened as ${backup.document.name}`
      : 'saved on this device',
    landed: opened
  });
}
