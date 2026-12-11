import {
  authoredDirectEdit,
  findFeature,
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

/**
 * Significant digits a folded offset keeps. A sum of two doubles is good to
 * about 16 of them, so this drops only its last-bit noise (5 - 1.9 reads
 * 3.1, not 3.0999999999999996), never a length: at any magnitude it is
 * orders of magnitude finer than the model tolerance. Rounding the sum to
 * the planner's 0.001 step instead erased a real 0.00037 in residual in an
 * inch document.
 */
const FOLDED_OFFSET_DIGITS = 15;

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
 * The drag must also start from the face that feature left: the picked
 * face's plane sits the feature's offset along its normal from where the
 * feature found it. The document does not keep build failures (they are
 * session-only), but a failed Offset face leaves its face where it was,
 * under the same name, and adding a drag from there to its offset would
 * move the face by the failed amount too; this check catches it, and any
 * other face that is not where the feature put it (an earlier edit moved
 * it since, or the drag was planned on an older document).
 *
 * Anything unproven appends as before: a feature after it, a suppressed or
 * rolled-back tip, another body, a face set, a face whose v5 name is absent
 * or shared by another face of the body, an opposite normal, a different
 * rim policy, a symbolic value on either side, or a face not where the
 * feature put it. A feature still waiting past the rollback marker for its
 * place before it (a transaction or composed command that adds one and
 * then pushes: placement runs after the whole edit) counts as following
 * it. A sum within model tolerance of zero removes the feature: the kernel
 * refuses a zero offset, and the face is then back where that feature found
 * it. It is removed only when nothing at all follows it, rolled back or
 * not; otherwise it appends.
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
  // Placed before the marker once the edit ends (`rollbackPlacementCommands`).
  if (ordered.slice(insertAt).some((feature) => !isFeatureSuppressed(feature)))
    return null;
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
  // Where the feature put the face, along its normal. Centres are exact
  // vertex centroids, so this is the kernel's own same-face tolerance
  // (`removeFaceFeature`), kept under half the feature's offset so a face
  // left where it was can never pass for one that moved.
  const from = operation.sourceCenter;
  const to = picked.sourceCenter;
  const travelled =
    (to.x - from.x) * a.x + (to.y - from.y) * a.y + (to.z - from.z) * a.z;
  const slack = Math.min(
    Math.abs(operation.offset) / 2,
    Math.sqrt(Math.max(picked.sourceArea, 1)) * MODEL_LENGTH_TOLERANCE
  );
  if (!(Math.abs(travelled - operation.offset) <= slack)) return null;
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
  const total = Number(
    (operation.offset + picked.offset).toPrecision(FOLDED_OFFSET_DIGITS)
  );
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

/**
 * The offset a drag folded into `featureId` starts from: what that Offset
 * face already holds. A kernel limit on the folded feature is on its total
 * offset; the drag's own limit is that less this. Zero for anything else.
 */
export function foldedFaceOffset(
  document: ProjectDocument,
  featureId: FeatureId | null | undefined
): number {
  const data = featureId ? findFeature(document, featureId)?.data : undefined;
  return data?.featureKind === 'direct-edit' &&
    data.operation.kind === 'offset-face' &&
    typeof data.operation.offset === 'number'
    ? data.operation.offset
    : 0;
}
