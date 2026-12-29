import {
  documentNodesWithHistory,
  importedSourceReferenceOf,
  referenceImagesWithHistory
} from '@openzcad/shared';
import type { ProjectDocument } from '@openzcad/shared';

/**
 * Every source checksum the document needs: STEP sources and mesh payloads
 * its imports rebuild from, and the pictures behind its reference images, in
 * the model and in undo/redo history. Cleanup keeps any blob listed here.
 */
export function importSourceChecksums(document: ProjectDocument): Set<string> {
  const checksums = new Set<string>();
  for (const image of referenceImagesWithHistory(document)) {
    const checksum = image.source?.checksumSha256;
    if (typeof checksum === 'string') checksums.add(checksum);
  }
  for (const node of documentNodesWithHistory(document)) {
    if (node.kind !== 'feature') {
      continue;
    }
    const checksum = importedSourceReferenceOf(node.data)?.checksumSha256;
    if (checksum !== undefined) {
      checksums.add(checksum);
    }
  }
  return checksums;
}

/** A device-wide note that one import run is working with source bytes. */
export interface SourceBlobClaim {
  checksumSha256: string;
  /** Unique per import run, so a run never blocks its own cleanup. */
  claimId: string;
  createdAt: string;
  /** The project the import is for; deleting that project drops the claim. */
  projectId?: string;
  /**
   * A page showing a shared link's project, which no document on this device
   * names. The page holds the {@link SOURCE_VIEW_LOCK_PREFIX} Web Lock for as
   * long as it is open, and the claim holds with it past the usual expiry.
   */
  view?: true;
  /** The bytes were not on this device until that view fetched them. */
  fetched?: true;
  /** A missing source reserved for a preview, or still held by another preview. */
  previewBytes?: number;
  /** The unique lock was acquired before this claim was published. */
  lockedView?: true;
}

/** The Web Lock a shared view holds: this, then its claim id. */
export const SOURCE_VIEW_LOCK_PREFIX = 'openzcad-source-view:';

/**
 * How long a claim keeps bytes safe from another tab's cleanup.
 *
 * Imports release their claim when they finish, except for a successful commit:
 * that claim bridges the short interval before autosave persists the document
 * reference. A day comfortably outlasts a real 250 MB rebuild while ensuring a
 * tab closed mid-import cannot make the blob permanently unreclaimable.
 *
 * After expiry, persisted documents and their durable undo/redo references
 * protect source bytes. Cleanup still belongs to the tab that created or
 * remembered abandoning the key, avoiding cross-tab data loss.
 */
export const SOURCE_BLOB_CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

export function sourceBlobClaimExpired(
  claim: { createdAt: string },
  now: number
): boolean {
  // A malformed timestamp must not become an eternal lock. Such a value cannot
  // have been written by this code, so expiry is the conservative repair.
  return !(Date.parse(claim.createdAt) + SOURCE_BLOB_CLAIM_TTL_MS > now);
}

/** Whether `claim` is another import's live hold on this checksum. */
export function sourceBlobClaimHolds(
  claim: SourceBlobClaim,
  scope: {
    checksumSha256: string;
    ownClaimId: string | null;
    now: number;
  }
): boolean {
  return (
    claim.checksumSha256 === scope.checksumSha256 &&
    claim.claimId !== scope.ownClaimId &&
    !sourceBlobClaimExpired(claim, scope.now)
  );
}
