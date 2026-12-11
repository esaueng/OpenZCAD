import {
  authoredDirectEdit,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  MODEL_LENGTH_TOLERANCE,
  ownEntry,
  type DirectEditOperation,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import type { DirectEditInput } from '@openzcad/document-core';

type OffsetFaceOperation = Extract<
  DirectEditOperation,
  { kind: 'offset-face' }
>;

/**
 * What a face offset does to the newest feature when it moves that
 * feature's face again: rewrites its offset, or removes it when the two
 * moves cancel out.
 */
export type FaceOffsetFold =
  | { kind: 'amend'; featureId: FeatureId; operation: OffsetFaceOperation }
  | { kind: 'remove'; featureId: FeatureId };

/** Stored offsets are rounded to this step (`planFaceOffset`). */
const OFFSET_STEP = 1000;

/**
 * The Offset face a new push/pull of the same face should rewrite rather
 * than follow, judged on the document the edit is applied to.
 *
 * Dragging a face, letting go and dragging it again is one adjustment: each
 * release used to append another "Offset face", and a long session of small
 * corrections to one face piled up dozens of rows that every exact rebuild
 * replays. When the feature just before the insertion point (the end of
 * history, or the rollback marker) is an active Offset face of this body
 * and the picked face carries that feature's face name, the new move is
 * added to its offset instead.
 *
 * Anything unproven appends as before: a feature after it, a suppressed or
 * rolled-back tip, another body, a face set, a face whose v5 name is absent
 * or shared by another face of the body, an opposite normal, a different
 * rim policy, or a symbolic value on either side. A sum that returns to
 * zero removes the feature: the kernel refuses a zero offset, and the face
 * is then back where that feature found it. It is removed only when nothing
 * at all follows it, rolled back or not; otherwise it appends.
 */
export function faceOffsetFold(
  document: ProjectDocument,
  input: DirectEditInput
): FaceOffsetFold | null {
  // Compared as it would be stored: an unstated rim rule is 'refuse'.
  const picked = authoredDirectEdit(input).operation;
  if (
    picked.kind !== 'offset-face' ||
    typeof picked.offset !== 'number' ||
    !picked.faceReference
  )
    return null;
  const ordered = listFeaturesInOrder(document);
  const paused = ordered.findIndex(isFeatureRollbackSuppressed);
  const insertAt = paused < 0 ? ordered.length : paused;
  const tip = ordered[insertAt - 1];
  if (!tip || isFeatureSuppressed(tip)) return null;
  const data = tip.data;
  if (data.featureKind !== 'direct-edit') return null;
  if (data.targetBodyId !== input.targetBodyId) return null;
  const operation = data.operation;
  if (
    operation.kind !== 'offset-face' ||
    typeof operation.offset !== 'number' ||
    !operation.faceReference ||
    (operation.ambiguousRim ?? null) !== (picked.ambiguousRim ?? null)
  )
    return null;
  const stored = operation.faceReference;
  const name = picked.faceReference;
  if (
    name.producingFeatureId !== stored.producingFeatureId ||
    name.lineageName !== stored.lineageName
  )
    return null;
  const { sourceNormal: a } = operation;
  const { sourceNormal: b } = picked;
  if (a.x * b.x + a.y * b.y + a.z * b.z < 1 - 1e-6) return null;
  // The name must pick out one face of the body: a face split in two can
  // leave both halves with it, and the feature moves only one of them.
  const faces = ownEntry(
    document.derived.bodyRepresentations,
    input.targetBodyId
  )?.topology?.faces;
  const named =
    faces?.filter(
      (face) =>
        face.reference?.producingFeatureId === name.producingFeatureId &&
        face.reference.lineageName === name.lineageName
    ).length ?? 0;
  if (named !== 1) return null;
  const total =
    Math.round((operation.offset + picked.offset) * OFFSET_STEP) / OFFSET_STEP;
  if (Math.abs(total) <= MODEL_LENGTH_TOLERANCE) {
    return insertAt === ordered.length
      ? { kind: 'remove', featureId: tip.featureId }
      : null;
  }
  return {
    kind: 'amend',
    featureId: tip.featureId,
    operation: { ...operation, offset: total }
  };
}
