/**
 * Keeping the sources of a copy between checking them and saving the project
 * that names them. Until then only the original names them, and another tab
 * deleting it for good would take them with it.
 */
import type { ProjectDocument } from '@openzcad/shared';
import { listLocalOnlyImportSources } from './importArchival';
import {
  listLocalSaveStateIds,
  loadLocalSaveState,
  loadSourceBlob,
  saveLocalProject,
  scopedTransaction,
  settled,
  sha256Hex
} from './localProjectStore';
import { LOCAL_PROJECT_CLAIM_STORE as CLAIM_STORE } from './localProjectSchema';
import { cacheCopyPictures, cacheCopySources } from './copySourceCache';
import {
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
   * Claims every source `copy` names and checks the ones only this device
   * can hold (`artifact_local_*`), rejecting when one is missing or damaged.
   * The others stay with the account, so none is fetched. Deleting the copy
   * lets go of them.
   */
  cacheLocalOnly(copy: ProjectDocument): Promise<void>;
  /**
   * The account has the copy, or may, and nothing shows it has these of its
   * sources: until a document {@link saved} here names them,
   * {@link release} leaves their claims to lapse after a day. Replaces what
   * an earlier call named.
   */
  expectSave(checksums: Iterable<string>): void;
  /**
   * This device saved `document`, which now names its sources itself.
   * Whether any that {@link expectSave} named is still named by none.
   */
  saved(document: ProjectDocument): boolean;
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
  let awaitingSave = new Set<string>();
  const claimKey = (checksumSha256: string) => `${checksumSha256}:${claimId}`;
  async function claim(
    document: ProjectDocument,
    forProject = projectId
  ): Promise<void> {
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
            ...(forProject ? { projectId: forProject } : {})
          } satisfies SourceBlobClaim & { claimKey: string })
        );
    });
    for (const checksum of checksums) held.add(checksum);
  }
  return {
    claim: (document) => claim(document),
    async cache(document) {
      await claim(document);
      await cacheCopySources(document, loadSourceBlob, sha256Hex, verified);
    },
    async cachePictures(document) {
      await claim(document);
      await cacheCopyPictures(document, loadSourceBlob, sha256Hex, verified);
    },
    async cacheLocalOnly(copy) {
      await claim(copy, copy.projectId);
      for (const source of listLocalOnlyImportSources(copy)) {
        const bytes = await loadSourceBlob(source.checksumSha256);
        if (!bytes)
          throw new Error(
            `The file "${source.sourceName}" was never uploaded and is not on this device. The copy was not created.`
          );
        if (
          bytes.byteLength !== source.logicalBytes ||
          (await sha256Hex(bytes)) !== source.checksumSha256
        )
          throw new Error(
            `The file "${source.sourceName}" failed its integrity check. The copy was not created.`
          );
      }
    },
    expectSave(checksums) {
      awaitingSave = new Set(checksums);
    },
    saved(document) {
      for (const checksum of importSourceChecksums(document))
        awaitingSave.delete(checksum);
      return awaitingSave.size > 0;
    },
    async release() {
      const done = [...held].filter((checksum) => !awaitingSave.has(checksum));
      if (done.length === 0) return;
      const keys = done.map(claimKey);
      for (const checksum of done) held.delete(checksum);
      await scopedTransaction('readwrite', [CLAIM_STORE], async (store) => {
        for (const key of keys) await settled(store(CLAIM_STORE).delete(key));
      }).catch(() => undefined);
    }
  };
}

/**
 * Saves a copy this device made, then its save states, and only then has
 * `sources` let go of what they name: an account copy that failed before it
 * may have left some held for a day. The save states are read back, since
 * storing them is best effort and one may name a file the copy no longer
 * does. A failure leaves held what nothing stored here names.
 */
export async function saveDeviceCopy(
  sources: Pick<CopySourceHold, 'saved'>,
  copy: ProjectDocument,
  options: Parameters<typeof saveLocalProject>[1],
  copySaveStates: () => Promise<void>
): Promise<void> {
  await saveLocalProject(copy, options);
  await copySaveStates();
  if (!sources.saved(copy)) return;
  const saveStates = await listLocalSaveStateIds(copy.projectId).catch(
    () => new Set<string>()
  );
  for (const checkpointId of saveStates) {
    const saveState = await loadLocalSaveState(
      copy.projectId,
      checkpointId
    ).catch(() => null);
    if (saveState && !sources.saved(saveState)) return;
  }
}
