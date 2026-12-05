import { observeWorker } from './diagnosticSignal';
import type { UserId } from '@openzcad/shared';
import { MAX_PROJECT_BACKUP_BYTES, type ProjectBackup } from './projectBackup';
import type { ProjectBackupWorkerResult } from '../worker/projectBackupWorker';
import { carryEncryptionRequirement } from './api';
import { recordVerifiedSourceBody } from './verifiedSourceBodies';
export interface RestoredProjectBackup {
  backup: ProjectBackup;
  /**
   * Source bytes the worker decoded and verified, by checksum, for
   * `saveImportedProject`. A source missing here is decoded there instead.
   */
  sourceBodies: ReadonlyMap<string, Blob>;
}

/** The worker's decoded sources, keeping only well-formed entries. */
export function readSourceBodies(value: unknown): Map<string, Blob> {
  const bodies = new Map<string, Blob>();
  if (!Array.isArray(value)) return bodies;
  for (const entry of value as unknown[]) {
    if (
      entry &&
      typeof entry === 'object' &&
      typeof (entry as { sha256?: unknown }).sha256 === 'string' &&
      (entry as { body?: unknown }).body instanceof Blob
    ) {
      const { sha256, body } = entry as { sha256: string; body: Blob };
      recordVerifiedSourceBody(sha256, body);
      bodies.set(sha256, body);
    }
  }
  return bodies;
}

/**
 * Restore parsing and cloning run away from the UI, with a hard termination
 * deadline. The copy comes back under a new project id: when this device
 * keeps the backup's own project encrypted, the copy keeps that requirement,
 * recorded durably before it resolves (so before the page saves it), or the
 * restore is refused (PR #1418).
 */
export function restoreProjectInWorker(
  file: File,
  ownerUserId: UserId
): Promise<RestoredProjectBackup> {
  if (file.size > MAX_PROJECT_BACKUP_BYTES)
    return Promise.reject(
      new Error('Project backup exceeds the 256 MB limit.')
    );
  const worker = observeWorker(
    new Worker(new URL('../worker/projectBackupWorker.ts', import.meta.url), {
      type: 'module'
    })
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      worker.terminate();
      callback();
    };
    const timeout = setTimeout(
      () =>
        finish(() =>
          reject(
            new Error('Project restore exceeded the 120 second time limit.')
          )
        ),
      120_000
    );
    worker.onerror = () =>
      finish(() => reject(new Error('Project restore worker failed.')));
    worker.onmessageerror = () =>
      finish(() =>
        reject(new Error('Project restore returned unreadable data.'))
      );
    worker.onmessage = (event: MessageEvent<ProjectBackupWorkerResult>) =>
      finish(() => {
        const result = event.data;
        if (!result.ok) {
          reject(new Error(result.error));
          return;
        }
        if (typeof result.sourceProjectId !== 'string') {
          reject(new Error('Project restore returned unreadable data.'));
          return;
        }
        try {
          carryEncryptionRequirement(
            result.sourceProjectId,
            result.backup.document.projectId,
            { account: false }
          );
        } catch (error) {
          reject(
            error instanceof Error
              ? error
              : new Error('Project restore could not be saved.')
          );
          return;
        }
        resolve({
          backup: result.backup,
          sourceBodies: readSourceBodies(result.sourceBodies)
        });
      });
    try {
      worker.postMessage({ file, ownerUserId });
    } catch (error) {
      finish(() =>
        reject(
          error instanceof Error
            ? error
            : new Error('Project restore could not start.')
        )
      );
    }
  });
}
