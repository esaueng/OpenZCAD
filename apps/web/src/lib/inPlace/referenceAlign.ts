import {
  commandFactories,
  composeCommands,
  type AnyCommand
} from '@openzcad/command-system';
import { createFeatureOnlyIds } from '@openzcad/document-core';
import type {
  BodyId,
  DatumAxisDefinition,
  DatumPlaneDefinition,
  DatumPointDefinition,
  FeatureId,
  TransformReferenceAlign,
  Vector3
} from '@openzcad/shared';
import type { RefKind, RefPick } from './datums';

/**
 * M10 (schema v168): Align by references. The first pick is a face, a
 * straight edge or a corner on the body to move; the second is the same
 * kind of thing on another body, or a datum plane, axis or point. Done
 * stores one Move whose `referenceAlign` names a datum for each pick (an
 * existing datum as it is; a face, edge or corner as a new datum added in the
 * same step), so the placement is re-solved from them at every rebuild: an
 * upstream edit that moves either pick moves the body with it, and a pick
 * that disappears or stops being the right shape refuses the Move by name.
 *
 * - Face to face: the faces end up in one plane, facing each other (the same
 *   way with Flip), plus a signed Offset gap out of the target.
 * - Edge to edge: the edges end up collinear, turned the shorter way (the
 *   other way with Flip).
 * - Point to point: the corners coincide.
 */

/** What an Align brings together. */
export type ReferenceAlignKind = TransformReferenceAlign['kind'];

/** One side of the Align, as the request carries it to App. */
export type InPlaceAlignDatum =
  | { type: 'datum'; featureId: FeatureId }
  | { type: 'new-plane'; definition: DatumPlaneDefinition }
  | { type: 'new-axis'; definition: DatumAxisDefinition }
  | { type: 'new-point'; definition: DatumPointDefinition };

export interface InPlaceReferenceAlign {
  kind: ReferenceAlignKind;
  moving: InPlaceAlignDatum;
  target: InPlaceAlignDatum;
  flip?: true;
  offset?: number;
}

/** The picks an Align by references takes. */
export const REFERENCE_ALIGN_REF_KINDS: readonly RefKind[] = [
  'plane',
  'edge',
  'point',
  'datum-axis'
];

/** Why the picks cannot be aligned; each code has one plain sentence. */
export type ReferenceAlignRefusal =
  'moving-off-body' | 'mixed-kinds' | 'same-body' | 'not-live';

export const REFERENCE_ALIGN_REFUSALS: Record<ReferenceAlignRefusal, string> = {
  'moving-off-body':
    'Pick a face, edge or corner on the body to move first · a datum can only be the target.',
  'mixed-kinds':
    'Align a face to a face or plane, an edge to an edge or axis, a corner to a corner or point · pick a target of the same kind.',
  'same-body':
    'The target is on the body being moved · pick it on another body or a datum.',
  'not-live': 'That body is used up by a later feature · pick one in the model.'
};

/** The kind of thing a pick is, for an Align; null when it is none. */
export function referenceAlignKindOf(ref: RefPick): ReferenceAlignKind | null {
  switch (ref.kind) {
    case 'plane':
      return 'plane';
    case 'edge':
    case 'datum-axis':
      return 'axis';
    case 'point':
      return 'point';
    default:
      return null;
  }
}

/** The body a pick lies on, or null for a datum or a principal plane. */
export function referenceAlignBodyOf(ref: RefPick): BodyId | null {
  switch (ref.kind) {
    case 'plane':
      return ref.source.type === 'face' ? ref.source.bodyId : null;
    case 'edge':
      return ref.source.bodyId;
    case 'point':
      return ref.source.type === 'edge-vertex' ? ref.source.bodyId : null;
    default:
      return null;
  }
}

/**
 * The kinds a click may give now: anything while nothing is picked, then
 * only the moving pick's kind, so a click near an edge's end reads as a
 * corner after a corner and the edge itself after an edge.
 */
export function referenceAlignPickKinds(
  refs: readonly RefPick[]
): readonly RefKind[] {
  const moving = refs[0];
  if (!moving) return REFERENCE_ALIGN_REF_KINDS;
  switch (referenceAlignKindOf(moving)) {
    case 'plane':
      return ['plane'];
    case 'axis':
      return ['edge', 'datum-axis'];
    case 'point':
      return ['point'];
    default:
      return REFERENCE_ALIGN_REF_KINDS;
  }
}

/**
 * The picks after `ref` is clicked: the first is the moving pick, the second
 * the target. The moving pick clicked again clears both; the target clicked
 * again clears it; another pick replaces the target.
 */
export function takeReferenceAlignRef(
  refs: readonly RefPick[],
  ref: RefPick
): RefPick[] {
  const [moving, target] = refs;
  if (!moving) return [ref];
  if (moving.key === ref.key) return [];
  if (target?.key === ref.key) return [moving];
  return [moving, ref];
}

/** Why the picks cannot be aligned, or null. */
export function referenceAlignRefusal(
  refs: readonly RefPick[],
  liveBodyIds?: readonly BodyId[]
): ReferenceAlignRefusal | null {
  const [moving, target] = refs;
  if (!moving) return null;
  const movingBody = referenceAlignBodyOf(moving);
  if (!movingBody) return 'moving-off-body';
  const live = liveBodyIds && liveBodyIds.length > 0 ? liveBodyIds : null;
  if (live && !live.includes(movingBody)) return 'not-live';
  if (!target) return null;
  if (referenceAlignKindOf(target) !== referenceAlignKindOf(moving))
    return 'mixed-kinds';
  const targetBody = referenceAlignBodyOf(target);
  if (targetBody === movingBody) return 'same-body';
  if (targetBody && live && !live.includes(targetBody)) return 'not-live';
  return null;
}

/** The datum a pick stands for: an existing one, or one to add first. */
export function referenceAlignDatumOf(ref: RefPick): InPlaceAlignDatum | null {
  switch (ref.kind) {
    case 'plane':
      if (ref.source.type === 'datum')
        return { type: 'datum', featureId: ref.source.datumFeatureId };
      return {
        type: 'new-plane',
        definition: { kind: 'offset', source: ref.source, offset: 0 }
      };
    case 'edge':
      return {
        type: 'new-axis',
        definition: { kind: 'edge', source: ref.source }
      };
    case 'datum-axis':
      return { type: 'datum', featureId: ref.datumFeatureId };
    case 'point':
      if (ref.source.type === 'datum-point')
        return { type: 'datum', featureId: ref.source.datumFeatureId };
      return {
        type: 'new-point',
        definition: {
          kind: 'offset',
          from: ref.source,
          offset: { x: 0, y: 0, z: 0 }
        }
      };
    default:
      return null;
  }
}

/** A line pick's direction, as its datum axis will run. */
function lineDirection(ref: RefPick): Vector3 | null {
  if (ref.kind === 'edge') {
    const [a, b] = ref.ends;
    return { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  }
  if (ref.kind === 'datum-axis') return ref.direction;
  return null;
}

/**
 * Whether the edge Align is stored flipped: the stored turn takes the
 * moving axis onto the target's own direction, which an edge's datum runs
 * from its end 0 (an arbitrary sense), so the shorter turn is stored and
 * Flip asks for the other one. Read once, at the pick, and stored: a later
 * rebuild never decides the sense again.
 */
export function referenceAlignAxisFlip(
  moving: RefPick,
  target: RefPick,
  flip: boolean
): boolean {
  const a = lineDirection(moving);
  const b = lineDirection(target);
  const against = a && b ? a.x * b.x + a.y * b.y + a.z * b.z < 0 : false;
  return against !== flip;
}

/** The reference Align two picks ask for, or null. */
export function referenceAlignFromRefs(
  refs: readonly RefPick[],
  flip: boolean,
  offset: number,
  liveBodyIds?: readonly BodyId[]
): { targetBodyId: BodyId; align: InPlaceReferenceAlign } | null {
  const [moving, target] = refs;
  if (!moving || !target || refs.length !== 2) return null;
  if (referenceAlignRefusal(refs, liveBodyIds)) return null;
  const kind = referenceAlignKindOf(moving);
  const bodyId = referenceAlignBodyOf(moving);
  const from = referenceAlignDatumOf(moving);
  const onto = referenceAlignDatumOf(target);
  if (!kind || !bodyId || !from || !onto) return null;
  const flipped =
    kind === 'axis'
      ? referenceAlignAxisFlip(moving, target, flip)
      : kind === 'plane' && flip;
  const gap = kind === 'plane' && Number.isFinite(offset) ? offset : 0;
  return {
    targetBodyId: bodyId,
    align: {
      kind,
      moving: from,
      target: onto,
      ...(flipped ? { flip: true as const } : {}),
      ...(gap !== 0 ? { offset: gap } : {})
    }
  };
}

/** The datums a request adds before its Move, in order, with their roles. */
export function referenceAlignNewDatums(align: InPlaceReferenceAlign): {
  role: 'moving' | 'target';
  datum: Exclude<InPlaceAlignDatum, { type: 'datum' }>;
}[] {
  return (['moving', 'target'] as const).flatMap((role) => {
    const datum = align[role];
    return datum.type === 'datum' ? [] : [{ role, datum }];
  });
}

/**
 * The stored Align once the datums it adds have ids: `ids` names the new
 * datum for each role that adds one.
 */
export function resolveReferenceAlign(
  align: InPlaceReferenceAlign,
  ids: Partial<Record<'moving' | 'target', FeatureId>>
): TransformReferenceAlign | null {
  const id = (role: 'moving' | 'target'): FeatureId | null => {
    const datum = align[role];
    return datum.type === 'datum' ? datum.featureId : (ids[role] ?? null);
  };
  const moving = id('moving');
  const target = id('target');
  if (!moving || !target) return null;
  switch (align.kind) {
    case 'plane':
      return {
        kind: 'plane',
        moving: { type: 'datum', datumFeatureId: moving },
        target: { type: 'datum', datumFeatureId: target },
        ...(align.flip ? { flip: true as const } : {}),
        ...(align.offset ? { offset: align.offset } : {})
      };
    case 'axis':
      return {
        kind: 'axis',
        moving: { type: 'datum-axis', datumFeatureId: moving },
        target: { type: 'datum-axis', datumFeatureId: target },
        ...(align.flip ? { flip: true as const } : {})
      };
    case 'point':
      return {
        kind: 'point',
        moving: { type: 'datum-point', datumFeatureId: moving },
        target: { type: 'datum-point', datumFeatureId: target }
      };
  }
}

/** The status line while the picks are being made. */
export function referenceAlignHint(
  refs: readonly RefPick[],
  liveBodyIds?: readonly BodyId[]
): string {
  const code = referenceAlignRefusal(refs, liveBodyIds);
  if (code) return REFERENCE_ALIGN_REFUSALS[code];
  const [moving, target] = refs;
  if (!moving) return 'Click a face, edge or corner on the body to move';
  if (!target) {
    switch (referenceAlignKindOf(moving)) {
      case 'plane':
        return 'Click the face or datum plane to align it to';
      case 'axis':
        return 'Click the edge or datum axis to line it up with';
      default:
        return 'Click the corner or datum point to bring it to';
    }
  }
  return referenceAlignKindOf(moving) === 'plane'
    ? 'Drag the offset, or click it to type · follows both picks'
    : 'Done places it · follows both picks';
}

/**
 * The default name of each datum an Align adds, by its role, before
 * numbering: distinct, so the two datums of one step never share a name.
 */
export const REFERENCE_ALIGN_DATUM_NAMES = {
  moving: 'Align from 1',
  target: 'Align to 1'
} as const;

/**
 * What Done commits for an Align by references: the datums its picks name
 * (a face, edge or corner), then the Move that aligns by them, as one step,
 * so one Undo removes them all. `datumName` numbers each new datum's name.
 */
export function referenceAlignCommand(
  targetBodyId: BodyId,
  align: InPlaceReferenceAlign,
  name: string,
  datumName: (base: string) => string
): AnyCommand {
  const ids: Partial<Record<'moving' | 'target', FeatureId>> = {};
  const datums = referenceAlignNewDatums(align).map(({ role, datum }) => {
    const featureIds = createFeatureOnlyIds();
    ids[role] = featureIds.featureId;
    const featureName = datumName(REFERENCE_ALIGN_DATUM_NAMES[role]);
    switch (datum.type) {
      case 'new-plane':
        return commandFactories.addDatumPlane({
          name: featureName,
          definition: datum.definition,
          ids: featureIds
        });
      case 'new-axis':
        return commandFactories.addDatumAxis({
          name: featureName,
          definition: datum.definition,
          ids: featureIds
        });
      case 'new-point':
        return commandFactories.addDatumPoint({
          name: featureName,
          definition: datum.definition,
          ids: featureIds
        });
    }
  });
  const stored = resolveReferenceAlign(align, ids);
  if (!stored) throw new Error('The Align could not name its datums.');
  const move = commandFactories.transformBody({
    name,
    targetBodyId,
    translation: { x: 0, y: 0, z: 0 },
    referenceAlign: stored
  });
  return datums.length > 0
    ? composeCommands(move.label, [...datums, move])
    : move;
}
