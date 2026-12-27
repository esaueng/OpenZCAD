import {
  createSavedRevision,
  localizeImportedSourceArtifacts,
  normalizeDocumentHistory
} from '@openzcad/document-core';
import {
  ownEntry,
  documentNodesWithHistory,
  duplicateProjectName,
  toProjectId,
  referenceImagesWithHistory,
  withUnverifiedHistoryKinds,
  type ProjectDocument,
  type UserId
} from '@openzcad/shared';
import { holdCopySources } from './copySourceHold';

/**
 * An ordinary local copy owned by its creator, including when the source is
 * shared. The caller saves it, so its sources stay claimed as an import's do
 * after its commit, until the claim lapses a day later.
 */
export async function localConflictCopy(
  source: ProjectDocument,
  existingNames: Iterable<string>,
  ownerUserId: UserId
): Promise<ProjectDocument> {
  // Unlike a plain duplicate, Keep both retains undo/redo. Cache pictures in
  // that retained history as well as every STEP/mesh source before detaching
  // the original project's artifact identities. A failed fetch leaves both
  // sides of the conflict in place and never creates a partial copy.
  const projectId = toProjectId(`proj_local_${crypto.randomUUID()}`);
  const sources = holdCopySources(projectId);
  try {
    await sources.cache({
      ...source,
      referenceImages: { images: [...referenceImagesWithHistory(source)] }
    });
  } catch (error) {
    await sources.release();
    throw error;
  }
  const copy = structuredClone(source);
  const name = duplicateProjectName(source.name, existingNames);
  copy.projectId = projectId;
  copy.ownerUserId = ownerUserId;
  if (copy.editHistory) {
    // The copy's owner may not be the source's (a shared project): its
    // history claims no more than its commands show (F06).
    copy.editHistory = withUnverifiedHistoryKinds(copy.editHistory);
    copy.editHistory.projectId = projectId;
    copy.editHistory.actorUserId = ownerUserId;
    for (const historical of documentNodesWithHistory(copy)) {
      if (historical.kind === 'project') historical.projectId = projectId;
    }
  }
  const beforeRename = structuredClone(copy);
  copy.name = name;
  copy.revisions = [];
  copy.checkpoints = [];
  copy.derived.updatedAt = new Date().toISOString();
  const root = ownEntry(copy.nodes, copy.rootNodeId);
  if (root?.kind === 'project') {
    root.projectId = projectId;
    root.name = name;
    root.revisionId = null;
  }
  // The source's save points stay with the source; the copy starts its own
  // record. Born with none at all, it could not be saved: every Save,
  // including Save to my account, refused for want of a revision to name.
  return localizeImportedSourceArtifacts(
    createSavedRevision(
      normalizeDocumentHistory(beforeRename, copy),
      `Copied from ${source.name}`
    )
  );
}
