/**
 * Keeping the sources of a copy between checking them and saving the project
 * that names them. Until then only the original names them, and another tab
 * deleting it for good would take them with it.
 */
import type { ProjectDocument } from '@openzcad/shared';
import {
  loadSourceBlob,
  scopedTransaction,
  settled,
  sha256Hex
} from './localProjectStore';
import { LOCAL_PROJECT_CLAIM_STORE as CLAIM_STORE } from './localProjectSchema';
import {
  cacheCopyPictures,
  cacheCopySources,
  importSourceChecksums,
  type SourceBlobClaim
} from './sourceBlobClaims';

export interface CopySourceHold {
  /** Claims every source `document` names; rejects when it cannot. */
  claim(document: ProjectDocument): Promise<void>;
  /** {@link cacheCopySources}, claimed before any is looked for. */
  cache(document: ProjectDocument): Promise<void>;
  /** {@link cacheCopyPictures}, likewise. */
  cachePictures(document: ProjectDocument): Promise<void>;
  /**
   * Lets go, once the copy is saved or given up. Never rejects: like the
   * claims of a tab that closed, any left lapse after a day.
   */
  release(): Promise<void>;
}

/** With `projectId`, deleting the copy lets go of what is still held for it. */
export function holdCopySources(projectId?: string): CopySourceHold {
  const claimId = `copy:${crypto.randomUUID()}`;
  const held = new Set<string>();
  // One import shared by many saves is loaded and hashed once.
  const verified = new Set<string>();
  const claimKey = (checksumSha256: string) => `${checksumSha256}:${claimId}`;
  async function claim(document: ProjectDocument): Promise<void> {
    const checksums = [...importSourceChecksums(document)].filter(
      (checksum) => !held.has(checksum)
    );
    if (checksums.length === 0) return;
    const createdAt = new Date().toISOString();
    await scopedTransaction('readwrite', [CLAIM_STORE], async (store) => {
      for (const checksumSha256 of checksums)
        await settled(
          store(CLAIM_STORE).put({
            claimKey: claimKey(checksumSha256),
            checksumSha256,
            claimId,
            createdAt,
            ...(projectId ? { projectId } : {})
          } satisfies SourceBlobClaim & { claimKey: string })
        );
    });
    for (const checksum of checksums) held.add(checksum);
  }
  return {
    claim,
    async cache(document) {
      await claim(document);
      await cacheCopySources(document, loadSourceBlob, sha256Hex, verified);
    },
    async cachePictures(document) {
      await claim(document);
      await cacheCopyPictures(document, loadSourceBlob, sha256Hex, verified);
    },
    async release() {
      if (held.size === 0) return;
      const keys = [...held].map(claimKey);
      held.clear();
      await scopedTransaction('readwrite', [CLAIM_STORE], async (store) => {
        for (const key of keys) await settled(store(CLAIM_STORE).delete(key));
      }).catch(() => undefined);
    }
  };
}
