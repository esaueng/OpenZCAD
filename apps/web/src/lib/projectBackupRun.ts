/**
 * File → Export project: writes the project, its sources and its save
 * states as one `.openzcad` backup and downloads it.
 *
 * This lived inline in `App.tsx`. Its first step was already loading
 * `projectBackupTransfer`, which this module imports, so it loads at that
 * same point instead of with the app: the entry chunk stays under its size
 * budget (scripts/report-bundle-sizes.mjs) by moving gesture-only code out.
 * The workspace keeps the guard, the busy state, the progress card's start
 * and the failure message, so a module that cannot load reads as before.
 */
import type { ProjectDocument } from '@openzcad/shared';
import {
  durationBucket,
  trackDetail,
  trackSize,
  trackUsage
} from './analytics';
import type { ImportProgressSink } from './importProgress';
import type { StoredMeasurementRecord } from './measurementRecord';
import {
  backupRetentionNote,
  createProjectBackup,
  downloadBackupFile
} from './projectBackupTransfer';

/** What an export reads from, and reports to, the workspace. */
export interface ProjectBackupHost {
  setStatus(message: string): void;
  /** The open project's measurements, when they are this project's. */
  measurementRecord(): StoredMeasurementRecord | undefined;
}

/**
 * Builds and downloads the backup, and settles `sink`. Throws for the
 * workspace to report as "Project export failed".
 */
export async function exportProjectBackup(
  host: ProjectBackupHost,
  input: {
    snapshot: ProjectDocument;
    /** The account holds this project. */
    inAccount: boolean;
    /** Only what this device holds. */
    localOnly: boolean;
    fileName: string;
    sink: ImportProgressSink;
    /** When the export began, if analytics are on. */
    analyticsStarted: number | null;
  }
): Promise<void> {
  const { snapshot, inAccount, localOnly, fileName, sink, analyticsStarted } =
    input;
  const text = await createProjectBackup(
    snapshot,
    inAccount,
    host.measurementRecord(),
    localOnly ? { localOnly: true } : {}
  );
  sink.update({ phase: 'writing', fraction: null });
  downloadBackupFile(fileName, new Blob([text], { type: 'application/json' }));
  trackUsage('export_completed');
  if (analyticsStarted !== null) {
    trackSize('project_size', new Blob([text]).size);
    const bucket = durationBucket(performance.now() - analyticsStarted);
    if (bucket) trackDetail('export_latency', bucket);
  }
  if (localOnly) {
    // Only what this device holds: files kept only in the account
    // (archived exports, save states never opened here) are not in it.
    host.setStatus(
      `Exported this device’s copy of ${snapshot.name}. Files stored only in your account are not included.${backupRetentionNote(snapshot)}`
    );
    sink.finish({
      tone: 'ok',
      message: 'this device’s copy',
      landed: true
    });
  } else {
    host.setStatus(
      `Exported complete project ${snapshot.name}.${backupRetentionNote(snapshot)}`
    );
    sink.finish({ tone: 'ok', message: 'complete project', landed: true });
  }
}
