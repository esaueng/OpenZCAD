import type { BodyId, FeatureId, ProjectDocument } from '@openzcad/shared';
import type { AffectedFeatureTarget } from '../affectedFeatureTargets';
import { faceOffsetPlanKey, type InteractionState } from './machine';

export function blendPreviewSelectionKey(
  state: InteractionState
): string | null {
  if (state.mode === 'edges') {
    return JSON.stringify([state.mode, state.op, state.edges]);
  }
  if (state.mode === 'face' && state.op === 'edit-fillet') {
    return JSON.stringify([state.mode, state.op, state.target]);
  }
  return null;
}

/**
 * The selection a disposable geometry preview (no volume, no distance
 * proofs) is shown for. Blend drags are keyed by their edges or blend face;
 * face drags by the dragged face (and a face set's offset by its other
 * faces too, as its previews are keyed). A preview published under one key
 * never shows while the interaction reads as another.
 */
export function geometryPreviewSelectionKey(
  state: InteractionState
): string | null {
  const blend = blendPreviewSelectionKey(state);
  if (blend !== null) return blend;
  if (state.mode !== 'face') return null;
  return (
    faceOffsetPlanKey(state) ??
    `${state.op}:${state.target.bodyId}:${state.target.topologyId}:${Boolean(state.target.localFaceOffset)}`
  );
}

export interface BlendPreviewIdentity {
  baseProjectId: ProjectDocument['projectId'];
  baseVersion: number;
  selectionKey: string;
  size: number;
}

export function canReuseBlendPreview(
  candidate: BlendPreviewIdentity,
  document: ProjectDocument | undefined,
  selection: InteractionState,
  size: number
): boolean {
  return (
    document !== undefined &&
    candidate.baseProjectId === document.projectId &&
    candidate.baseVersion === document.version &&
    candidate.selectionKey === blendPreviewSelectionKey(selection) &&
    candidate.size === size
  );
}

/**
 * The feature a new fillet or chamfer creates, as the kernel names it. The
 * command's label is the generic "Fillet edges"; the kernel attributes a
 * refusal to the new feature's own name ("Fillet 4"), so the preview
 * and the commit both judge against that. Null for a command that reserves
 * no new blend feature.
 */
export function newBlendValidationTarget(command: {
  label: string;
  payload: unknown;
}): AffectedFeatureTarget | null {
  // Fillet and chamfer payloads both reserve their result ids up front; the
  // structural read keeps this independent of which one.
  const payload = command.payload as {
    ids?: { bodyId?: BodyId; featureId?: FeatureId };
    name?: string;
    edgeHashes?: readonly number[];
  };
  if (!payload.edgeHashes || !payload.ids?.bodyId || !payload.ids.featureId) {
    return null;
  }
  return {
    featureId: payload.ids.featureId,
    featureName: payload.name ?? command.label,
    resultBodyId: payload.ids.bodyId
  };
}

/**
 * Where a new fillet's or chamfer's committed size came from: a viewport
 * drag, a typed entry, or a stored size committed as it is (a proved size
 * put in by Try, or the last size that built, kept).
 */
export type EdgeCommitSource = 'drag' | 'typed' | 'stored';

/**
 * The size a new fillet or chamfer commits. A drag lands on a pointer-noise
 * value, so it is rounded to a thousandth of the stored unit. A typed entry
 * keeps every digit typed, with only a unit conversion's float noise
 * stripped (12 significant digits, as `fieldNumberText`): "0.3 in" in a
 * millimetre model is 7.62, not 7.619999999999999. A stored size is
 * committed exactly: rounding a proved 0.049999 to 0.05 commits the size
 * that was refused.
 */
export function edgeCommitSize(size: number, source: EdgeCommitSource): number {
  if (source === 'drag') return Math.round(size * 1000) / 1000;
  if (source === 'typed') return Number(size.toPrecision(12));
  return size;
}
