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
  BodyRepresentation,
  EdgeTopology,
  EdgeTopologyReferenceV5,
  FaceTopology,
  FeatureId,
  FeatureNode,
  FeatureWarning,
  ParamValue,
  ProjectDocument
} from '@openzcad/shared';

import { namesBlendWallTravelLimit } from '../refusalLanguage';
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
 * an edit it would change.
 *
 * An edge the offset moves is published again under the new row, so a blend
 * that picked it no longer finds its edge. {@link followMovedEdges} rewrites
 * such a pick, in the same command, when the rebuilt body proves which edge
 * it is (docs/plans/face-moves-through-blends-plan-2026-12-06.md).
 */
export interface OffsetBeforeBlends {
  /**
   * Adds the offset on the source body, places it before `before`, and
   * rewrites the blend picks in `picks`.
   */
  command: AnyCommand;
  /** The feature the command adds. */
  featureId: FeatureId;
  /** The first of the trailing fillets and chamfers; the row lands above it. */
  before: FeatureNode;
  /** The body those blends were cut from, which the offset edits. */
  sourceBodyId: BodyId;
  /** Edge picks rewritten to follow edges the offset moved, by blend. */
  picks: ReadonlyMap<FeatureId, BlendPicks>;
  /**
   * The new row's ids. Passed back with `picks` for the next value of the
   * same drag (`OffsetBeforeBlendsInput.reuse`), they keep the followed
   * picks valid from frame to frame.
   */
  ids: OffsetBeforeBlendsIds;
}

/** A fillet's or chamfer's edge picks, index for index. */
export interface BlendPicks {
  edgeReferences: EdgeTopologyReferenceV5[];
  edgeHashes: number[];
}

export type OffsetBeforeBlendsIds = NonNullable<
  Parameters<typeof commandFactories.directEditBody>[0]['ids']
>;

export interface OffsetBeforeBlendsReuse {
  ids: OffsetBeforeBlendsIds;
  picks: ReadonlyMap<FeatureId, BlendPicks>;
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
  /**
   * The row ids and followed picks of an earlier value of the same drag, on
   * the same document.
   */
  reuse?: OffsetBeforeBlendsReuse;
  /**
   * The typed warnings of `document.derived`, when the document no longer
   * carries them. A committed document has them stripped
   * (`attachDerivedState`) and the session holds them beside it
   * (`typedFeatureWarningsOf` in App); without them every warning, an
   * approximate fillet's advisory included, could be a failing row's, and
   * no route is offered.
   */
  featureWarnings?: readonly FeatureWarning[];
}

type BlendFeature = FeatureNode & {
  data: Extract<FeatureNode['data'], { featureKind: 'fillet' | 'chamfer' }>;
};

const isBlend = (feature: FeatureNode | undefined): feature is BlendFeature =>
  feature !== undefined &&
  !isFeatureSuppressed(feature) &&
  (feature.data.featureKind === 'fillet' ||
    feature.data.featureKind === 'chamfer');

/**
 * Tells whether a feature reads one of `bodies`: names it anywhere in its
 * data (the body it edits, one of several, a datum on one of its faces, a
 * pattern source), or names a sketch that stands on one of its faces or
 * holds a projection of its edges. A sketch's plane and projections are
 * stored on the sketch, not on the rows that use it.
 */
function readersOf(
  document: ProjectDocument,
  bodies: readonly BodyId[]
): (feature: FeatureNode) => boolean {
  const ids = bodies.map((bodyId) => JSON.stringify(bodyId));
  const names = (value: unknown, quoted: readonly string[]): boolean => {
    const text = JSON.stringify(value) ?? '';
    return quoted.some((id) => text.includes(id));
  };
  const sketches = Object.values(document.nodes).flatMap((node) =>
    node.kind === 'sketch' &&
    (names(node, ids) ||
      node.objectIds.some((objectId) =>
        names(ownEntry(document.nodes, objectId), ids)
      ))
      ? [JSON.stringify(node.sketchId)]
      : []
  );
  return (feature) => names(feature.data, [...ids, ...sketches]);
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
 * Whether every plane facing the picked face's way still lies where it lay
 * on the body the last blend produced. Blends never move a plane. Of the
 * features that follow them, only a planar face offset facing another way is
 * known to leave those planes alone: it moves its own face and re-trims the
 * rest. Anything else that names the body (a move, a group offset, an offset
 * the same way, a feature that only reads a face) is taken to have moved
 * them, because a stepped part slid along its own height puts one ledge
 * exactly where another was.
 */
function planesStandStill(
  features: readonly FeatureNode[],
  last: FeatureNode,
  reads: (feature: FeatureNode) => boolean,
  picked: PlanarFace
): boolean {
  const n = picked.geometry.normal;
  return features.slice(features.indexOf(last) + 1).every((feature) => {
    if (isFeatureSuppressed(feature) || !reads(feature)) return true;
    const data = feature.data;
    if (
      data.featureKind !== 'direct-edit' ||
      data.operation.kind !== 'offset-face' ||
      data.operation.sourceSurfaceType !== 'plane'
    )
      return false;
    const m = data.operation.sourceNormal;
    return n.x * m.x + n.y * m.y + n.z * m.z <= 1 - 1e-9;
  });
}

/**
 * The picked face as it stands on the body the blends were cut from: the one
 * face there that carries the same lineage name, else, where `byPlane`
 * allows, the one face on the same plane when the picked body also has
 * exactly one. Blends trim a face but never move its plane, so a unique
 * plane is the same face; two faces on one plane on either body prove
 * nothing and give no answer.
 */
function faceOnSourceBody(
  picked: PlanarFace,
  pickedFaces: readonly FaceTopology[],
  sourceFaces: readonly FaceTopology[],
  byPlane: boolean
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
  if (!byPlane) return null;
  const coplanar = planar.filter((face) => samePlane(face, picked));
  const pickedCoplanar = pickedFaces
    .filter(isPlanar)
    .filter((face) => samePlane(face, picked));
  return coplanar.length === 1 && pickedCoplanar.length === 1
    ? coplanar[0]!
    : null;
}

/** What a route is assembled from, kept to assemble its successor. */
interface RouteParts {
  name: string;
  add: AnyCommand;
  place: AnyCommand;
  /** The trailing blends, in history order. */
  blends: readonly BlendFeature[];
  /**
   * `OffsetBeforeBlendsInput.featureWarnings`, for `followMovedEdges` on a
   * base that carries none.
   */
  featureWarnings?: readonly FeatureWarning[];
}

const partsOf = new WeakMap<OffsetBeforeBlends, RouteParts>();

function assemble(
  parts: RouteParts,
  route: Omit<OffsetBeforeBlends, 'command' | 'picks'>,
  picks: ReadonlyMap<FeatureId, BlendPicks>
): OffsetBeforeBlends {
  const assembled: OffsetBeforeBlends = {
    ...route,
    picks,
    command: composeCommands(parts.name, [
      parts.add,
      parts.place,
      ...[...picks].map(([featureId, data]) =>
        commandFactories.updateFeature(
          { featureId, data },
          'Follow the moved edges'
        )
      )
    ])
  };
  partsOf.set(assembled, parts);
  return assembled;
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
  const blends: BlendFeature[] = [last];
  let before: BlendFeature = last;
  // Walk back through blends cut one straight after another. A body that
  // anything else reads between two blends (a direct edit, a pattern, a
  // datum or a sketch on one of its faces) ends the run: the offset must
  // land after that feature, not under it.
  for (;;) {
    const sourceBodyId = before.data.targetBodyId;
    const earlier = producerOf.get(sourceBodyId);
    const reads = readersOf(document, [sourceBodyId]);
    if (
      !isBlend(earlier) ||
      features.some(
        (feature) =>
          feature !== before && !isFeatureSuppressed(feature) && reads(feature)
      )
    )
      break;
    before = earlier;
    blends.unshift(earlier);
  }
  const sourceBodyId = before.data.targetBodyId;
  const toIndex = features.indexOf(before);
  // From the new row on, history replays on the moved face. That is the same
  // edit only for the blends themselves and for the direct edits made on the
  // picked body after them. Anything else that reads one of these bodies
  // from there on (a sketch on a face, a datum, a move of the body the
  // blends were cut from, a cut) would be rebuilt somewhere a move made at
  // the end of history leaves it alone, and the bodies as last built would
  // no longer be the bodies the blends read.
  const reads = readersOf(document, [
    sourceBodyId,
    ...blends.flatMap((blend) => (blend.bodyId ? [blend.bodyId] : []))
  ]);
  // A row that does not build today is not replayed either: on the moved
  // face its stale pick could start to resolve, and its change would ride
  // along with this one.
  // The document's own record wins, as in `followMovedEdges`; the session's
  // stands in only for a committed document, which carries none.
  const attributed = document.derived.featureWarnings ?? input.featureWarnings;
  const failing = failed(attributed);
  const unattributed = !attributed && document.derived.warnings.length > 0;
  for (const feature of features.slice(toIndex)) {
    if (isFeatureSuppressed(feature)) continue;
    const replayed =
      blends.some((blend) => blend.featureId === feature.featureId) ||
      (feature.data.featureKind === 'direct-edit' &&
        feature.data.targetBodyId === bodyId);
    if (
      replayed ? unattributed || failing.has(feature.featureId) : reads(feature)
    )
      return null;
  }
  const sourceFaces = ownEntry(
    document.derived.bodyRepresentations,
    sourceBodyId
  )?.topology?.faces;
  const pickedFaces = ownEntry(document.derived.bodyRepresentations, bodyId)
    ?.topology?.faces;
  if (!sourceFaces || !pickedFaces) return null;
  const source = faceOnSourceBody(
    face,
    pickedFaces,
    sourceFaces,
    planesStandStill(features, last, readersOf(document, [bodyId]), face)
  );
  if (!source) return null;
  const add = commandFactories.directEditBody({
    name: input.name,
    targetBodyId: sourceBodyId,
    ...(input.reuse ? { ids: input.reuse.ids } : {}),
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
  const ids = add.payload.ids;
  if (!ids) return null;
  const { featureId } = ids;
  // A row id the document already holds is not this drag's to take again.
  if (features.some((feature) => feature.featureId === featureId)) return null;
  const known = new Set(blends.map((blend) => blend.featureId));
  return assemble(
    {
      name: input.name,
      add,
      place: commandFactories.moveFeature(
        { featureId, toIndex },
        `Place before ${before.name}`
      ),
      blends,
      ...(attributed ? { featureWarnings: attributed } : {})
    },
    { featureId, before, sourceBodyId, ids },
    new Map(
      [...(input.reuse?.picks ?? [])].filter(([blendId]) => known.has(blendId))
    )
  );
}

type Topology = NonNullable<BodyRepresentation['topology']>;

/** What {@link followMovedEdges} reads of a rebuild. */
export interface RebuiltForFollowing {
  bodyRepresentations: Readonly<
    Record<string, Pick<BodyRepresentation, 'topology'> | undefined>
  >;
  featureWarnings?: readonly FeatureWarning[];
}

const failed = (warnings: readonly FeatureWarning[] | undefined) =>
  new Set(
    (warnings ?? [])
      .filter((warning) => warning.kind !== 'advisory')
      .map((warning) => warning.featureId)
  );

/**
 * The edge a stored pick names, on the body as the offset rebuilt it.
 *
 * `'kept'` when the pick still resolves as stored. Otherwise the pick is
 * followed only on topological proof, never on its name alone: on the body
 * as it stood, the picked edge was the one edge between two faces that each
 * carry a name of their own; on the rebuilt body those two faces are still
 * there, exactly one edge runs between them, and the new row is what
 * published it. Two edges between one pair of faces (a boundary a slot cuts
 * in two) prove nothing, and give null.
 */
function followedEdge(
  stored: EdgeTopologyReferenceV5,
  was: Topology,
  now: Topology,
  publisher: FeatureId
): EdgeTopology | 'kept' | null {
  const named = (edge: EdgeTopology) =>
    edge.reference?.producingFeatureId === stored.producingFeatureId &&
    edge.reference.lineageName === stored.lineageName;
  const picked = was.edges.filter(named);
  if (picked.length !== 1) return null;
  const still = now.edges.filter(named);
  if (still.length === 1) return 'kept';
  if (still.length > 1) return null;
  const sides = picked[0]!.adjacentFaceHashes;
  if (sides?.length !== 2 || sides[0] === sides[1]) return null;
  const between = (topology: Topology, hashes: readonly number[]) =>
    topology.edges.filter((edge) =>
      hashes.every((hash) => edge.adjacentFaceHashes?.includes(hash))
    );
  if (between(was, sides).length !== 1) return null;
  const rebuiltSides: number[] = [];
  for (const hash of sides) {
    const faces = was.faces.filter((face) => face.hash === hash);
    const reference = faces[0]?.reference;
    if (faces.length !== 1 || !reference) return null;
    const sameFace = (face: FaceTopology) =>
      face.reference?.producingFeatureId === reference.producingFeatureId &&
      face.reference.lineageName === reference.lineageName;
    const after = now.faces.filter(sameFace);
    if (was.faces.filter(sameFace).length !== 1 || after.length !== 1)
      return null;
    const rebuilt = after[0]!.hash;
    if (now.faces.filter((face) => face.hash === rebuilt).length !== 1)
      return null;
    rebuiltSides.push(rebuilt);
  }
  if (rebuiltSides[0] === rebuiltSides[1]) return null;
  const moved = between(now, rebuiltSides);
  return moved.length === 1 &&
    moved[0]!.reference?.producingFeatureId === publisher
    ? moved[0]!
    : null;
}

/** A blend whose size reads off its edges' own directions or ends. */
const sizedAlongEdges = (data: BlendFeature['data']): boolean =>
  data.featureKind === 'fillet'
    ? data.endRadius !== undefined ||
      data.radiusLaw !== undefined ||
      data.vertexRadii !== undefined ||
      data.radiusStations !== undefined
    : data.angleDeg !== undefined || data.distance2 !== undefined;

/**
 * The same route with the picks of its first failing blend rewritten to
 * follow the edges the offset moved, for one more rebuild; null when the
 * rebuild failed for anything else, or the proof {@link followedEdge} asks
 * for is missing. `'needs-topology'` asks for the same rebuild with its
 * topology: a drag frame defers it.
 *
 * One blend a round. A later blend picks on the body the earlier one
 * produced, which is not known until that one builds.
 */
export function followMovedEdges(
  route: OffsetBeforeBlends,
  base: ProjectDocument,
  rebuilt: RebuiltForFollowing
): OffsetBeforeBlends | 'needs-topology' | null {
  const parts = partsOf.get(route);
  if (!parts || !rebuilt.featureWarnings) return null;
  // A committed `base` carries no typed warnings; the route keeps the ones
  // it was planned with.
  const already = failed(base.derived.featureWarnings ?? parts.featureWarnings);
  const broke = failed(rebuilt.featureWarnings);
  for (const id of already) broke.delete(id);
  if (broke.has(route.featureId)) return null;
  const first = listFeaturesInOrder(base).find((feature) =>
    broke.has(feature.featureId)
  );
  const blend =
    isBlend(first) &&
    parts.blends.some((candidate) => candidate.featureId === first.featureId)
      ? first
      : null;
  if (!blend || sizedAlongEdges(blend.data)) return null;
  const { edgeReferences: stored, edgeHashes, targetBodyId } = blend.data;
  if (
    !stored ||
    stored.length !== edgeHashes.length ||
    stored.some(
      (reference, index) => reference.currentHash !== edgeHashes[index]
    )
  )
    return null;
  const was = ownEntry(
    base.derived.bodyRepresentations,
    targetBodyId
  )?.topology;
  if (!was) return null;
  const now = ownEntry(rebuilt.bodyRepresentations, targetBodyId)?.topology;
  if (!now) return 'needs-topology';
  const followed: BlendPicks = { edgeReferences: [], edgeHashes: [] };
  let moved = false;
  for (const reference of stored) {
    const edge = followedEdge(reference, was, now, route.featureId);
    if (!edge) return null;
    if (edge !== 'kept' && !edge.reference) return null;
    moved ||= edge !== 'kept';
    followed.edgeReferences.push(edge === 'kept' ? reference : edge.reference!);
    followed.edgeHashes.push(
      edge === 'kept' ? reference.currentHash : edge.hash
    );
  }
  const previous = route.picks.get(blend.featureId);
  if (
    !moved ||
    (previous && JSON.stringify(previous) === JSON.stringify(followed))
  )
    return null;
  return assemble(
    parts,
    route,
    new Map([...route.picks, [blend.featureId, followed]])
  );
}

/**
 * What a drag keeps of a route that built: the pick and the document it
 * built on, the smallest value it was needed at, and the row ids and
 * followed picks the next frame takes with it.
 *
 * It only ever orders a preview's two attempts. A release tries the local
 * move first whatever a drag found, and a pick put down forgets it.
 */
export interface RememberedOffsetBeforeBlends {
  /** `faceOffsetPlanKey` of the pick. */
  key: string;
  projectId: ProjectDocument['projectId'];
  version: number;
  offset: number;
  reuse: OffsetBeforeBlendsReuse;
}

/** `remembered` when it is of this pick on this document, else null. */
export function rememberedOffsetBeforeBlends(
  remembered: RememberedOffsetBeforeBlends | null,
  at: Pick<RememberedOffsetBeforeBlends, 'key' | 'projectId' | 'version'>
): RememberedOffsetBeforeBlends | null {
  return remembered?.key === at.key &&
    remembered.projectId === at.projectId &&
    remembered.version === at.version
    ? remembered
    : null;
}

/**
 * Whether a preview of `offset` tries the route before the local move: the
 * same way as the value it was needed at, and at least as far. A smaller
 * move, or one the other way, may well be one the local move can make.
 */
export function previewsOffsetBeforeBlendsFirst(
  remembered: RememberedOffsetBeforeBlends | null,
  offset: number
): boolean {
  return (
    remembered !== null &&
    Math.sign(offset) === Math.sign(remembered.offset) &&
    Math.abs(offset) >= Math.abs(remembered.offset)
  );
}

/** What the drag keeps once `route` built at `built.offset`. */
export function rememberOffsetBeforeBlends(
  earlier: RememberedOffsetBeforeBlends | null,
  built: Pick<
    RememberedOffsetBeforeBlends,
    'key' | 'projectId' | 'version' | 'offset'
  >,
  route: OffsetBeforeBlends
): RememberedOffsetBeforeBlends {
  const known = rememberedOffsetBeforeBlends(earlier, built);
  // A frame that took the route first says nothing about smaller values:
  // the smallest value the route was needed at stands.
  const smaller =
    known !== null &&
    Math.sign(known.offset) === Math.sign(built.offset) &&
    Math.abs(known.offset) < Math.abs(built.offset);
  return {
    key: built.key,
    projectId: built.projectId,
    version: built.version,
    offset: smaller ? known.offset : built.offset,
    reuse: { ids: route.ids, picks: route.picks }
  };
}

/**
 * Whether a refused local face move is worth a second attempt before the
 * blends: the kernel refused to carry or re-limit a blend beside the moved
 * face. A collision, a collapsed face, a stale pick, a question the user
 * must answer (an ambiguous rim) or a measured limit on the move (the blend
 * would collapse or reverse, or run off the wall it meets, past a stated
 * travel) are about the move itself,
 * and the same move earlier in history would only be refused again or
 * answer for them.
 */
export function refusalInvitesOffsetBeforeBlends(
  rejection: Pick<CommandDiagnostic, 'message' | 'detail' | 'code'>
): boolean {
  if (rejection.code === 'ambiguous_rim_chamfer') return false;
  const text = `${rejection.detail ?? ''}\n${rejection.message}`;
  if (/would (?:collapse|reverse): a move of /.test(text)) return false;
  // The fillet beside the face has no place past the travel the kernel
  // measured: rebuilt after the move it would find no round touching both
  // faces either. The limit is the answer, as for a collapse.
  if (namesBlendWallTravelLimit(text)) return false;
  return (
    /(?:^|[\n:] ?)resize blend: /.test(text) ||
    /move-face does not support face [^:]*\((?:nurbs|bspline|torus|sphere|cone|cylinder)\): face is adjacent/.test(
      text
    )
  );
}
