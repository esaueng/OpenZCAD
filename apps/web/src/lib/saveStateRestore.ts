import {
  appendRevision,
  createCheckpoint,
  recordDocumentEdit,
  restoreFromSaveState
} from '@openzcad/document-core';
import type { ProjectDocument, UserId } from '@openzcad/shared';
import {
  importsStayReferenced,
  referenceEmbeddedImports
} from './embeddedImports';
import {
  LocalProjectWriteFencedError,
  saveLocalProject,
  saveLocalSaveStates
} from './localProjectStore';
import {
  writeOwnedProjectStorage,
  type ProjectStorageOwnership
} from './projectTabOwnership';

export interface SaveStateRestoreOptions {
  /** This tab's claim on the project's device storage. */
  claim: () => ProjectStorageOwnership | null;
  /** Whether the editor still shows `current`; must not have side effects. */
  isCurrent: () => boolean;
  /** Keep both restore points on this device only (a room member's copy). */
  deviceOnlyHistory?: boolean;
  actorUserId?: UserId;
}

/**
 * Store the way back before the caller applies one undoable model edit. Null,
 * with nothing written, once the project was edited or another tab holds it.
 *
 * A save state this device kept from before the project was encrypted can
 * still embed an import's file, which the project's next save would refuse.
 * Referencing it takes a while for a large file, so the claim is confirmed
 * after it: `current` must not land on top of what another tab saved since.
 */
export async function prepareSaveStateRestore(
  current: ProjectDocument,
  snapshot: ProjectDocument,
  reason: string,
  {
    claim,
    isCurrent,
    deviceOnlyHistory = false,
    actorUserId = current.ownerUserId
  }: SaveStateRestoreOptions
): Promise<ProjectDocument | null> {
  let restorable = importsStayReferenced(current.projectId)
    ? await referenceEmbeddedImports(snapshot)
    : snapshot;
  const guarded = createCheckpoint(
    appendRevision(current, 'Before restore'),
    'Before restore'
  );
  if (deviceOnlyHistory) {
    if (!isCurrent()) return null;
    await saveLocalSaveStates([guarded]);
  } else {
    try {
      const written = await writeOwnedProjectStorage(
        claim,
        current.projectId,
        (held) =>
          saveLocalProject(guarded, { fence: () => held() && isCurrent() })
      );
      if (!written) return null;
    } catch (error) {
      if (error instanceof LocalProjectWriteFencedError) return null;
      throw error;
    }
  }
  // A save to an encrypted account can have begun during that write.
  if (restorable === snapshot && importsStayReferenced(current.projectId))
    restorable = await referenceEmbeddedImports(snapshot);

  const marked = createCheckpoint(
    restoreFromSaveState(guarded, restorable, reason),
    reason
  );
  if (!deviceOnlyHistory) return marked;

  // Ordinary member room writes store the model, not revision bodies. Keep
  // both restore points on this device rather than advertise unrestorable
  // checkpoint IDs to collaborators. The live command manager records the
  // same undoable model edit while retaining only acknowledged save points.
  await saveLocalSaveStates([
    recordDocumentEdit(current, marked, reason, actorUserId)
  ]);
  return {
    ...marked,
    revisions: current.revisions,
    checkpoints: current.checkpoints
  };
}
