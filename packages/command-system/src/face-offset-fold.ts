import {
  authoredDirectEdit,
  findFeature,
  listFeaturesInOrder,
  sameJson
} from '@openzcad/document-core';
import {
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  MODEL_LENGTH_TOLERANCE,
  ownEntry,
  type DirectEditOperation,
  type FeatureId,
  type FeatureNode,
  type FeatureWarning,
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
 * The feature a push/pull would fold into on `document`: the one just
 * before the insertion point (the end of history, or the rollback marker),
 * when it is active and nothing waits past the marker to be placed before
 * it (a transaction or composed command that adds one and then pushes:
 * placement runs after the whole edit). `last` says nothing at all follows
 * it, rolled back or not.
 */
function foldTip(
  document: ProjectDocument
): { tip: FeatureNode; last: boolean } | null {
  const ordered = listFeaturesInOrder(document);
  const paused = ordered.findIndex(isFeatureRollbackSuppressed);
  const insertAt = paused < 0 ? ordered.length : paused;
  const tip = ordered[insertAt - 1];
  if (!tip || isFeatureSuppressed(tip)) return null;
  // Placed before the marker once the edit ends (`rollbackPlacementCommands`).
  if (ordered.slice(insertAt).some((feature) => !isFeatureSuppressed(feature)))
    return null;
  return { tip, last: insertAt === ordered.length };
}

/**
 * The feature a push/pull planned on `document` may fold into: the newest
 * feature, when `featureWarnings` (the session's typed record for exactly
 * `document.derived`) is known and names no failure or refusal of it.
 *
 * Build failures are session-only: the document does not keep them, and a
 * failed Offset face passes its body through with its face unmoved, under
 * the same name. Where that face sits proves nothing: an earlier edit can
 * put it exactly where the failed offset would have (a box narrowed to
 * 3 mm under a failed -7 mm push of its 10 mm face), and folding a drag
 * from there would delete or rewrite a feature that never moved anything.
 * Only the build that ran on the document can vouch for it, so the planner,
 * which holds that build's record, decides here and passes the answer to
 * `commandFactories.offsetFace`. Unknown warnings never permit a fold.
 *
 * The record vouches for that model and no other, so the permission names
 * it (`FaceOffsetFoldPermission`): an edit anywhere before the feature, an
 * undo, or a step earlier in the same transaction can make it fail while
 * it stays at the tip with its face where it put it.
 */
export function faceOffsetFoldTarget(
  document: ProjectDocument,
  featureWarnings: readonly FeatureWarning[] | undefined
): FaceOffsetFoldPermission | undefined {
  const tip = featureWarnings && foldTip(document)?.tip;
  if (
    !tip ||
    tip.data.featureKind !== 'direct-edit' ||
    tip.data.operation.kind !== 'offset-face'
  )
    return undefined;
  return featureWarnings.some(
    (warning) =>
      warning.featureId === tip.featureId &&
      (warning.kind === 'build-failed' || warning.kind === 'refusal')
  )
    ? undefined
    : {
        featureId: tip.featureId,
        projectId: document.projectId,
        version: document.version,
        nodes: document.nodes,
        featureOrder: document.featureOrder
      };
}

/**
 * A planner's word that `featureId` built cleanly, and the model it was
 * given for: the project and version, and that version's feature records
 * and order (where rollback and suppression live too).
 */
export interface FaceOffsetFoldPermission {
  readonly featureId: FeatureId;
  readonly projectId: ProjectDocument['projectId'];
  readonly version: number;
  readonly nodes: ProjectDocument['nodes'];
  readonly featureOrder: ProjectDocument['featureOrder'];
}

/**
 * Whether `permission` was given for the model `document` holds.
 *
 * A commit or an undo bumps the version. A step earlier in the same
 * transaction keeps it but changes the model, so the records must match
 * too: by reference when the document is the one planned on, otherwise by
 * content. An account save that lands during the check installs the same
 * model, freshly deserialized, at the same version; the app keeps it as
 * the same model (its geometry and checks are keyed by version), and so
 * must this, or the commit would resolve differently from the check that
 * passed it. Too large to compare is treated as another model.
 */
function grantedFor(
  permission: FaceOffsetFoldPermission,
  document: ProjectDocument
): boolean {
  if (
    permission.projectId !== document.projectId ||
    permission.version !== document.version
  )
    return false;
  if (
    permission.nodes === document.nodes &&
    permission.featureOrder === document.featureOrder
  )
    return true;
  try {
    return (
      sameJson(permission.featureOrder, document.featureOrder) &&
      sameJson(permission.nodes, document.nodes)
    );
  } catch {
    return false;
  }
}

/**
 * The Offset face a new push/pull of the same face should rewrite rather
 * than follow, judged on the document the edit is applied to.
 *
 * Dragging a face, letting go and dragging it again is one adjustment: each
 * release used to append another "Offset face", and a long session of small
 * corrections to one face piled up dozens of rows that every exact rebuild
 * replays. When the feature just before the insertion point (the end of
 * history, or the rollback marker) is the Offset face `foldInto` says the
 * planner saw build cleanly on this very model (`faceOffsetFoldTarget`;
 * given for any other model, the push appends) — and the picked face
 * carries that feature's face name, the new move is added to its offset
 * instead.
 *
 * The drag must also start from the face that feature left: the picked
 * face's plane sits the feature's offset along its normal from where the
 * feature found it. This does not prove the feature built (a face can sit
 * there by coincidence, which is why the permission is needed); it catches
 * a drag planned on another state of that feature, as when the document
 * changed between the plan and the commit.
 *
 * Anything unproven appends as before: no permission or another feature
 * at the tip, a feature after it, a suppressed or rolled-back tip, another
 * body, a face set, a face whose v5 name is absent or shared by another
 * face of the body, an opposite normal, a different rim policy, a symbolic
 * value on either side, or a face not where the feature put it. A feature
 * still waiting past the rollback marker for its place before it counts as
 * following it. A sum within model tolerance of zero removes the feature:
 * the kernel refuses a zero offset, and the face is then back where that
 * feature found it. It is removed only when nothing at all follows it,
 * rolled back or not; otherwise it appends.
 */
export function faceOffsetFold(
  document: ProjectDocument,
  input: DirectEditInput,
  foldInto: FaceOffsetFoldPermission | undefined
): FaceOffsetFold | null {
  // Given for another model, it vouches for nothing here.
  if (!foldInto || !grantedFor(foldInto, document)) return null;
  // Compared as it would be stored: an unstated rim rule is 'refuse'.
  const picked = authoredDirectEdit(input).operation;
  if (
    picked.kind !== 'offset-face' ||
    typeof picked.offset !== 'number' ||
    !picked.faceReference
  )
    return null;
  const found = foldTip(document);
  if (!found || found.tip.featureId !== foldInto.featureId) return null;
  const { tip, last } = found;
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
    return last ? { kind: 'remove', featureId: tip.featureId } : null;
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
