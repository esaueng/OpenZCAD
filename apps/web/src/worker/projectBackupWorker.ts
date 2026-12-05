import type { UserId } from '@openzcad/shared';
import {
  parseProjectBackup,
  readProjectBackupText,
  importProjectCopy,
  type ProjectBackup
} from '../lib/projectBackup';
export type ProjectBackupWorkerResult =
  | {
      ok: true;
      backup: ProjectBackup;
      /**
       * The project the backup was exported from: the copy is rekeyed to a
       * new id here, and the page carries any encryption requirement this
       * device keeps for the source to it before saving (PR #1418).
       */
      sourceProjectId: string;
      /**
       * Each source's bytes, already decoded from base64 (and gzip) and
       * checked against its checksum while the backup was validated. The
       * page stores these as they are: decoding a large import's source
       * again on the page's own thread held it for about 400 ms.
       */
      sourceBodies: { sha256: string; body: Blob }[];
    }
  | { ok: false; error: string };
self.onmessage = async (
  event: MessageEvent<{ file: File; ownerUserId: UserId }>
) => {
  try {
    const { file, ownerUserId } = event.data;
    const decodedSources = new Map<string, Uint8Array<ArrayBuffer>>();
    const parsed = await parseProjectBackup(await readProjectBackupText(file), {
      decodedSources
    });
    const sourceProjectId: string = parsed.document.projectId;
    const backup = importProjectCopy(parsed, ownerUserId);
    const sourceBodies = (backup.sources ?? []).flatMap((source) => {
      const bytes = decodedSources.get(source.sha256);
      return bytes ? [{ sha256: source.sha256, body: new Blob([bytes]) }] : [];
    });
    self.postMessage({
      ok: true,
      backup,
      sourceProjectId,
      sourceBodies
    } satisfies ProjectBackupWorkerResult);
  } catch (error) {
    self.postMessage({
      ok: false,
      error: error instanceof Error ? error.message : 'Invalid project backup.'
    } satisfies ProjectBackupWorkerResult);
  }
};
