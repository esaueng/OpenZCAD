/**
 * Keeping a shared link's sources while its page is open, and only then.
 *
 * Opening a link puts the shared project's source files, decrypted for an
 * encrypted link, into this device's blob store, where the geometry workers
 * read them. No document here names them, so without a claim the deletion of
 * another project using the same file could take them from under the page,
 * and without an end they would stay after it closes. Each page therefore
 * claims what it shows and holds a Web Lock for its own lifetime; once the
 * lock is gone and the claim is a day old, a sweep (`sourceBlobCleanup.ts`)
 * deletes the files only the link brought here. A copy the visitor made
 * names its sources like any project and keeps them.
 */
import type { ProjectDocument } from '@openzcad/shared';
import { scopedTransaction, settled } from './localProjectStore';
import {
  LOCAL_PROJECT_BLOB_STORE,
  LOCAL_PROJECT_CLAIM_STORE
} from './localProjectSchema';
import {
  importSourceChecksums,
  SOURCE_VIEW_LOCK_PREFIX,
  type SourceBlobClaim
} from './sourceBlobClaims';

let pageView: string | undefined;

/** This page's claim id; the lock is let go by the browser with the page. */
function viewClaimId(): string {
  if (pageView) return pageView;
  const claimId = `view:${crypto.randomUUID()}`;
  pageView = claimId;
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  void locks
    ?.request(
      `${SOURCE_VIEW_LOCK_PREFIX}${claimId}`,
      () => new Promise<never>(() => undefined)
    )
    .catch(() => undefined);
  return claimId;
}

/**
 * Claims every source `document` names, before the caller looks for or
 * fetches any of them. Never rejects: storage that cannot take a claim does
 * not stop a link from opening.
 */
export async function holdSharedSources(
  document: ProjectDocument
): Promise<void> {
  try {
    const checksums = importSourceChecksums(document);
    if (checksums.size === 0) return;
    const claimId = viewClaimId();
    const createdAt = new Date().toISOString();
    await scopedTransaction(
      'readwrite',
      [LOCAL_PROJECT_BLOB_STORE, LOCAL_PROJECT_CLAIM_STORE],
      async (store) => {
        const claims = store(LOCAL_PROJECT_CLAIM_STORE);
        for (const checksumSha256 of checksums) {
          const claimKey = `${checksumSha256}:${claimId}`;
          const earlier = (await settled(claims.get(claimKey))) as
            SourceBlobClaim | undefined;
          // What a closed link brought, still waiting to be swept, stays
          // this one's to bring: nothing but a link ever needed it.
          const due = (await settled(
            claims.get(`release:${checksumSha256}`)
          )) as { due?: boolean } | undefined;
          const here = await settled(
            store(LOCAL_PROJECT_BLOB_STORE).count(checksumSha256)
          );
          claims.put({
            claimKey,
            checksumSha256,
            claimId,
            createdAt,
            view: true,
            ...(earlier?.fetched || due?.due || here === 0
              ? { fetched: true }
              : {})
          } satisfies SourceBlobClaim & { claimKey: string });
        }
      }
    );
  } catch {
    // See above.
  }
  // A visitor may never reach the library, whose refresh sweeps otherwise.
  void import('./sourceBlobCleanup')
    .then((cleanup) => cleanup.sweepOrphanedSources())
    .catch(() => undefined);
}
