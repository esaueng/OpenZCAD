import { listFeaturesInOrder } from '@openzcad/document-core';
import {
  commandFactories,
  composeCommands,
  type AnyCommand
} from '@openzcad/command-system';
import {
  MODEL_LENGTH_TOLERANCE,
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  ownEntry
} from '@openzcad/shared';
import type {
  BodyId,
  FaceTopology,
  FeatureId,
  FeatureNode,
  ParamValue,
  ProjectDocument
} from '@openzcad/shared';

import { createdFeatureId } from '../directEdit';
import type { CommandDiagnostic } from './machine';

/**
 * The same planar face offset, placed before the fillets and chamfers that
 * round the picked body.
 *
 * A local push/pull has to carry every blend that touches the moved face,
 * and the kernel refuses the bands it cannot carry (a band ending on a
 * freeform junction blend, a band whose supports are partial). Those bands
 * are features of the history: moving the face on the body they were cut
 * from and letting them rebuild is the same edit, built by the route that
 * made the bands in the first place.
 *
 * It is offered only as the second attempt, after the local move has been
 * refused for its blends ({@link refusalInvitesOffsetBeforeBlends}), and it
 * commits only when every feature downstream of the new row still builds.
 *
 * The row lands above the last fillet or chamfer that built the picked body
 * and the blends cut straight before it. Direct edits made after that last
 * blend edit the same body in place and replay on the moved face; a direct
 * edit between two blends ends the walk back, so the row never lands under
 * an edit it would change. The blends' own edge picks must still resolve
 * after the move, which they do when they are boundary names (ADR-013,
 * 2026-12-06 amendment) and may not when an operation named them
 * (docs/plans/face-moves-through-blends-plan-2026-12-06.md).
 */
export interface OffsetBeforeBlends {
  /** Adds the offset on the source body and places it before `before`. */
  command: AnyCommand;
  /** The feature the command adds. */
  featureId: FeatureId;
  /** The first of the trailing fillets and chamfers; the row lands above it. */
  before: FeatureNode;
  /** The body those blends were cut from, which the offset edits. */
  sourceBodyId: BodyId;
}

export interface OffsetBeforeBlendsInput {
  document: ProjectDocument;
  /** The picked body: the result of the last fillet or chamfer. */
  bodyId: BodyId;
  /** The picked face, on that body. */
  face: FaceTopology;
  /** The offset as the local edit would store it. */
  offset: ParamValue;
  ambiguousRim?: 'chamfer' | 'draft';
  name: string;
}

type BlendFeature = FeatureNode & {
  data: Extract<FeatureNode['data'], { featureKind: 'fillet' | 'chamfer' }>;
};

const isBlend = (feature: FeatureNode | undefined): feature is BlendFeature =>
  feature !== undefined &&
  !isFeatureSuppressed(feature) &&
  (feature.data.featureKind === 'fillet' ||
    feature.data.featureKind === 'chamfer');

/** Body ids a feature reads as its input. */
function inputBodyIds(feature: FeatureNode): readonly BodyId[] {
  const data = feature.data as {
    targetBodyId?: BodyId;
    targetBodyIds?: readonly BodyId[];
  };
  return [
    ...(data.targetBodyId ? [data.targetBodyId] : []),
    ...(data.targetBodyIds ?? [])
  ];
}

type PlanarFace = FaceTopology & {
  geometry: NonNullable<FaceTopology['geometry']> & {
    normal: NonNullable<NonNullable<FaceTopology['geometry']>['normal']>;
  };
};

const isPlanar = (face: FaceTopology): face is PlanarFace =>
  face.geometry?.surfaceType === 'plane' && Boolean(face.geometry.normal);

/** Signed distance of a planar face's plane from the origin, along its normal. */
function planeDistance(face: PlanarFace): number {
  const { normal, center } = face.geometry;
  return normal.x * center.x + normal.y * center.y + normal.z * center.z;
}

function sameDirection(a: PlanarFace, b: PlanarFace): boolean {
  const n = a.geometry.normal;
  const m = b.geometry.normal;
  return n.x * m.x + n.y * m.y + n.z * m.z > 1 - 1e-9;
}

const samePlane = (a: PlanarFace, b: PlanarFace): boolean =>
  sameDirection(a, b) &&
  Math.abs(planeDistance(a) - planeDistance(b)) <= MODEL_LENGTH_TOLERANCE;

/**
 * The picked face as it stands on the body the blends were cut from: the one
 * face there that carries the same lineage name, else the one face on the
 * same plane when the picked body also has exactly one. Blends trim a face
 * but never move its plane, so a unique plane is the same face; two faces on
 * one plane on either body prove nothing and give no answer.
 */
function faceOnSourceBody(
  picked: PlanarFace,
  pickedFaces: readonly FaceTopology[],
  sourceFaces: readonly FaceTopology[]
): PlanarFace | null {
  const planar = sourceFaces.filter(isPlanar);
  const reference = picked.reference;
  if (reference) {
    const named = planar.filter(
      (face) =>
        face.reference?.producingFeatureId === reference.producingFeatureId &&
        face.reference.lineageName === reference.lineageName
    );
    if (named.length === 1 && sameDirection(named[0]!, picked))
      return named[0]!;
    if (named.length > 0) return null;
  }
  const coplanar = planar.filter((face) => samePlane(face, picked));
  const pickedCoplanar = pickedFaces
    .filter(isPlanar)
    .filter((face) => samePlane(face, picked));
  return coplanar.length === 1 && pickedCoplanar.length === 1
    ? coplanar[0]!
    : null;
}

export function offsetBeforeBlends(
  input: OffsetBeforeBlendsInput
): OffsetBeforeBlends | null {
  const { document, bodyId, face } = input;
  if (!isPlanar(face)) return null;
  const features = listFeaturesInOrder(document);
  // A rolled-back history places new features at its marker; a second
  // placement rule on top of that one is not worth its corner cases.
  if (features.some(isFeatureRollbackSuppressed)) return null;
  const producerOf = new Map(
    features.flatMap((feature) =>
      feature.bodyId ? [[feature.bodyId, feature] as const] : []
    )
  );
  const last = producerOf.get(bodyId);
  if (!isBlend(last)) return null;
  let before: BlendFeature = last;
  // Walk back through blends cut one straight after another. A body that
  // anything else reads between two blends (a direct edit, a pattern) ends
  // the run: the offset must land after that feature, not under it.
  for (;;) {
    const sourceBodyId = before.data.targetBodyId;
    const earlier = producerOf.get(sourceBodyId);
    if (
      !isBlend(earlier) ||
      features.some(
        (feature) =>
          feature !== before &&
          !isFeatureSuppressed(feature) &&
          inputBodyIds(feature).includes(sourceBodyId)
      )
    )
      break;
    before = earlier;
  }
  const sourceBodyId = before.data.targetBodyId;
  const sourceFaces = ownEntry(
    document.derived.bodyRepresentations,
    sourceBodyId
  )?.topology?.faces;
  const pickedFaces = ownEntry(document.derived.bodyRepresentations, bodyId)
    ?.topology?.faces;
  if (!sourceFaces || !pickedFaces) return null;
  const source = faceOnSourceBody(face, pickedFaces, sourceFaces);
  if (!source) return null;
  const toIndex = features.indexOf(before);
  const add = commandFactories.directEditBody({
    name: input.name,
    targetBodyId: sourceBodyId,
    operation: {
      kind: 'offset-face',
      ...(input.ambiguousRim ? { ambiguousRim: input.ambiguousRim } : {}),
      faceHash: source.hash,
      ...(source.reference ? { faceReference: source.reference } : {}),
      sourceSurfaceType: 'plane',
      sourceArea: source.geometry.area,
      sourceCenter: source.geometry.center,
      sourceNormal: source.geometry.normal,
      offset: input.offset
    }
  });
  const featureId = createdFeatureId(add);
  if (!featureId) return null;
  return {
    command: composeCommands(input.name, [
      add,
      commandFactories.moveFeature(
        { featureId, toIndex },
        `Place before ${before.name}`
      )
    ]),
    featureId,
    before,
    sourceBodyId
  };
}

/**
 * Whether a refused local face move is worth a second attempt before the
 * blends: the kernel refused to carry or re-limit a blend beside the moved
 * face. A collision, a collapsed face, a stale pick or a question the user
 * must answer (an ambiguous rim) are about the move itself, and the same
 * move earlier in history would only be refused again or answer for them.
 */
export function refusalInvitesOffsetBeforeBlends(
  rejection: Pick<CommandDiagnostic, 'message' | 'detail' | 'code'>
): boolean {
  if (rejection.code === 'ambiguous_rim_chamfer') return false;
  const text = `${rejection.detail ?? ''}\n${rejection.message}`;
  return (
    /(?:^|[\n:] ?)resize blend: /.test(text) ||
    /move-face does not support face [^:]*\((?:nurbs|bspline|torus|sphere|cone|cylinder)\): face is adjacent/.test(
      text
    )
  );
}
