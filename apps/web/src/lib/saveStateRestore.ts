import {
  appendRevision,
  createCheckpoint,
  recordDocumentEdit,
  restoreFromSaveState
} from '@openzcad/document-core';
import type { ProjectDocument, UserId } from '@openzcad/shared';
import { isEncryptedProject } from './api';
import { referenceEmbeddedImports } from './embeddedImports';
import { saveLocalProject, saveLocalSaveStates } from './localProjectStore';

/**
 * Store the way back before the caller applies one undoable model edit.
 *
 * A save state this device kept from before the project was encrypted can
 * still embed an import's file, which the project's next save would refuse.
 */
export async function prepareSaveStateRestore(
  current: ProjectDocument,
  snapshot: ProjectDocument,
  reason: string,
  deviceOnlyHistory = false,
  actorUserId: UserId = current.ownerUserId
): Promise<ProjectDocument> {
  const restorable = isEncryptedProject(current.projectId)
    ? await referenceEmbeddedImports(snapshot)
    : snapshot;
  const guarded = createCheckpoint(
    appendRevision(current, 'Before restore'),
    'Before restore'
  );
  if (deviceOnlyHistory) await saveLocalSaveStates([guarded]);
  else await saveLocalProject(guarded);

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
