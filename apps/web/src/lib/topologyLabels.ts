import type {
  GeometryBodyRepresentation,
  EdgeTopology,
  FaceTopology,
  TopologySelection,
  Vector3
} from '@openzcad/shared';
import { GEOMETRY_LINEAR_TOLERANCE } from '@openzcad/geometry';
import { formatNumber } from './model';
import { resolveEdge, resolveFace } from './topologyResolution';

/**
 * Human-readable names for picked topology. Raw fingerprints like
 * `face:2298710382` are stable identity for the kernel, not something a person
 * should have to read; every user-facing surface goes through here.
 */

const AXIS_TOLERANCE = 0.999;

function dominantAxis(
  normal: Vector3
): { axis: 'x' | 'y' | 'z'; sign: 1 | -1 } | null {
  const magnitude = Math.hypot(normal.x, normal.y, normal.z);
  if (magnitude < 1e-9) {
    return null;
  }
  const x = Math.abs(normal.x / magnitude);
  const y = Math.abs(normal.y / magnitude);
  const z = Math.abs(normal.z / magnitude);
  if (x >= AXIS_TOLERANCE) {
    return { axis: 'x', sign: normal.x >= 0 ? 1 : -1 };
  }
  if (y >= AXIS_TOLERANCE) {
    return { axis: 'y', sign: normal.y >= 0 ? 1 : -1 };
  }
  if (z >= AXIS_TOLERANCE) {
    return { axis: 'z', sign: normal.z >= 0 ? 1 : -1 };
  }
  return null;
}

/** Directional planar names assume the app's Z-up world. */
const PLANAR_DIRECTIONS: Record<string, string> = {
  'z:1': 'Top',
  'z:-1': 'Bottom',
  'x:1': 'Right',
  'x:-1': 'Left',
  'y:1': 'Back',
  'y:-1': 'Front'
};

/**
 * Both lookups go through the same fail-closed resolver the measurement tape
 * uses, so the two can never disagree about what a pick refers to.
 *
 * That mattered in practice: a sphere's two faces carry one ADR-011 hash, and
 * while the tape refused to measure either, the selection chip went on
 * confidently printing an area for "Face 1" — two answers to one pick, which
 * is exactly the divergence a single shared derivation exists to prevent.
 */
function findFace(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId: string | undefined
): { face: FaceTopology; index: number } | null {
  const found = resolveFace(body, { hash, topologyId });
  return found.ok ? { face: found.entry, index: found.index } : null;
}

function findEdge(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId: string | undefined
): { edge: EdgeTopology; index: number } | null {
  const found = resolveEdge(body, { hash, topologyId });
  return found.ok ? { edge: found.entry, index: found.index } : null;
}

/** Which way an axis-aligned planar face points, if it is one. */
function planarDirection(
  geometry: FaceTopology['geometry'] | undefined
): string | undefined {
  if (geometry?.surfaceType !== 'plane' || !geometry.normal) {
    return undefined;
  }
  const axis = dominantAxis(geometry.normal);
  return axis ? PLANAR_DIRECTIONS[`${axis.axis}:${axis.sign}`] : undefined;
}

/**
 * A name split into the pieces a live drag can rewrite. Only a `diameter`
 * segment carries a value that a cylinder-radius drag changes; everything
 * around it is opaque text. Rewording a name therefore cannot stop its live
 * value from moving — the two used to be coupled through a regex run over the
 * already-rendered label.
 */
export type LabelSegment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'diameter'; readonly diameter: number };

/** The one spelling of a diameter value, shared by every renderer. */
export function formatDiameter(diameter: number): string {
  return `Ø${formatNumber(diameter)}`;
}

/** The plain-text form of a segmented name. */
export function labelSegmentsText(segments: readonly LabelSegment[]): string {
  return segments
    .map((segment) =>
      segment.kind === 'diameter'
        ? formatDiameter(segment.diameter)
        : segment.text
    )
    .join('');
}

/** A name with nothing live in it. */
export function textLabelSegments(text: string): readonly LabelSegment[] {
  return [{ kind: 'text', text }];
}

/**
 * A name whose diameter is the one measured beside it. A pick named from
 * the committed face but measured from a live preview — a cylinder radius
 * drag — kept the committed size in its name ("Cylindrical face Ø12 ·
 * Ø 23 mm"). The diameter node takes the measured value instead; with no
 * measured value, the name drops its number rather than show a stale one.
 */
export function labelWithDiameter(
  segments: readonly LabelSegment[],
  diameter: number | undefined
): readonly LabelSegment[] {
  if (!segments.some((segment) => segment.kind === 'diameter')) {
    return segments;
  }
  if (diameter !== undefined && Number.isFinite(diameter)) {
    return segments.map((segment) =>
      segment.kind === 'diameter' ? { kind: 'diameter', diameter } : segment
    );
  }
  const kept = segments.filter((segment) => segment.kind === 'text');
  const last = kept.at(-1);
  // The space that stood before the number goes with it.
  return last?.kind === 'text'
    ? [...kept.slice(0, -1), { kind: 'text', text: last.text.trimEnd() }]
    : kept;
}

/**
 * The diameter a resizing cylinder's name carries: the preview's measured
 * one, but only while that preview answers for the radius the hand holds.
 * The drag rewrites the name's number in place as the hand moves, and the
 * card is rebuilt from the preview whenever the interaction steps; a
 * refused or pending value rebuilt it with the last frame that built, so a
 * drag held at a refused Ø42 read "Cylindrical face Ø24 · Ø 42 mm". With
 * the hand elsewhere the name drops its number, and the measured line
 * beside it, which follows the hand, is the one figure shown.
 */
export function resizedFaceNameDiameter(
  measuredDiameter: number | undefined,
  previewRadius: number | undefined,
  handRadius: number | null
): number | undefined {
  if (handRadius === null) return measuredDiameter;
  return previewRadius === handRadius ? measuredDiameter : undefined;
}

/**
 * The name of a face the hand is resizing: its diameter dropped.
 *
 * The name once followed the drag (a "Cylindrical face Ø85" chip read Ø95,
 * Ø100, … beside the "Ø 95 mm" value), so the chip rewrote its own name on
 * every frame and, whenever the hand held a size the preview had not built
 * yet, lost the number for a frame and put it back (beta recording,
 * 2026-12). Before that it kept the committed size, which contradicted the
 * value beside it ("Cylindrical face Ø12 · Ø 23 mm"). The value beside the
 * name is the one live figure, so for as long as the hand holds the handle
 * the name says only what the face is; released, it is measured again
 * ({@link labelWithDiameter}).
 */
export function sizingFaceName(
  segments: readonly LabelSegment[]
): readonly LabelSegment[] {
  if (!segments.some((segment) => segment.kind === 'diameter')) {
    return segments;
  }
  const kept = segments.filter((segment) => segment.kind === 'text');
  const last = kept.at(-1);
  // The space that stood before the number goes with it.
  return last?.kind === 'text'
    ? [...kept.slice(0, -1), { kind: 'text', text: last.text.trimEnd() }]
    : kept;
}

/**
 * Names a picked face from its exact surface measurements: directional names
 * for axis-aligned planes, feature names for holes/cylinders, and a stable
 * ordinal as the last resort. Never leaks the raw fingerprint.
 */
export function faceLabelSegments(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId?: string
): readonly LabelSegment[] {
  const match = findFace(body, hash, topologyId);
  if (!match) {
    return textLabelSegments('Face');
  }
  const { face, index } = match;
  const geometry = face.geometry;
  if (
    geometry?.featureType === 'blend' &&
    geometry.blendRadius !== undefined &&
    Number.isFinite(geometry.blendRadius) &&
    geometry.blendRadius > GEOMETRY_LINEAR_TOLERANCE
  ) {
    return textLabelSegments(
      `Blend face R${formatNumber(geometry.blendRadius)}`
    );
  }
  if (
    geometry?.featureType === 'through-hole' &&
    geometry.diameter !== undefined
  ) {
    return [
      { kind: 'text', text: 'Through hole ' },
      { kind: 'diameter', diameter: geometry.diameter }
    ];
  }
  if (geometry?.surfaceType === 'plane' && geometry.normal) {
    const direction = planarDirection(geometry);
    return textLabelSegments(direction ? `${direction} face` : 'Planar face');
  }
  if (geometry?.surfaceType === 'cylinder') {
    return geometry.diameter !== undefined
      ? [
          { kind: 'text', text: 'Cylindrical face ' },
          { kind: 'diameter', diameter: geometry.diameter }
        ]
      : textLabelSegments('Cylindrical face');
  }
  return textLabelSegments(`Face ${index + 1}`);
}

/** The rendered form of {@link faceLabelSegments}. */
export function faceLabel(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId?: string
): string {
  return labelSegmentsText(faceLabelSegments(body, hash, topologyId));
}

/**
 * The faces an edge bounds, deduplicated.
 *
 * `adjacentFaceHashes` keeps multiplicity — a seam edge names its one face
 * twice — and on a sphere two patches share one hash, so this narrows to
 * distinct faces and gives up entirely if any of them fails to resolve.
 */
function adjacentFaces(
  body: GeometryBodyRepresentation | undefined,
  edge: EdgeTopology
): FaceTopology[] {
  const byHash = new Map<number, FaceTopology>();
  for (const faceHash of edge.adjacentFaceHashes ?? []) {
    const found = resolveFace(body, { hash: faceHash });
    if (!found.ok) {
      return [];
    }
    byHash.set(faceHash, found.entry);
  }
  return [...byHash.values()];
}

/**
 * Names a picked edge by what it is, falling back to its stable ordinal.
 *
 * An ordinal is identity, not a description: "Edge 25" and "Edge 28" tell the
 * user which edge only by elimination. The kernel already publishes the faces
 * an edge bounds and the circle it runs on, which is enough to say what most
 * edges actually are.
 */
export function edgeLabel(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId?: string
): string {
  const match = findEdge(body, hash, topologyId);
  if (!match) {
    return 'Edge';
  }
  const neighbours = adjacentFaces(body, match.edge);
  const radius = match.edge.curve?.circle?.radius;
  if (
    radius !== undefined &&
    Number.isFinite(radius) &&
    radius > GEOMETRY_LINEAR_TOLERANCE
  ) {
    // A rim reads in the notation of the feature it belongs to: a hole and a
    // cylinder are diameters, a blend is the radius that was filleted.
    if (neighbours.some((face) => face.geometry?.featureType === 'blend')) {
      return `Blend edge R${formatNumber(radius)}`;
    }
    const hole = neighbours.some(
      (face) => face.geometry?.featureType === 'through-hole'
    );
    return `${hole ? 'Hole' : 'Circular'} edge Ø${formatNumber(radius * 2)}`;
  }
  // Two axis-aligned planes meeting is the most specific thing a straight edge
  // is, and the only pairing that names itself well: "Cylindrical face Ø40"
  // does not belong in the middle of an edge's name.
  const directions = neighbours.flatMap(
    (face) => planarDirection(face.geometry) ?? []
  );
  if (directions.length === 2 && neighbours.length === 2) {
    return `${directions[0]} · ${directions[1]} edge`;
  }
  return `Edge ${match.index + 1}`;
}

/** Between an owner and the face or edge it owns: "Box 1 · Top face". */
const OWNER_SEPARATOR = ' · ';

/**
 * The one spelling of a named face or edge: its owner, then the viewport's
 * own name for it — "Box 1 · Top face", "Hole · Through hole Ø6",
 * "Box 1 · Front · Top edge".
 *
 * The Hole card's face list said "Box 1 · top" while the viewport tag on the
 * same face said "Box 1 · Top face", and faces the lineage could not place
 * read a bare "Bottom face" in the same list. Every surface that names a
 * pick — face lists, the selection tag, the select-other list, the
 * measurement tape, the fillet card's edge list — goes through here.
 *
 * Which owner depends on what the surface is for. The viewport's tags name
 * the body that was clicked, as the Parts list does. A face list inside a
 * card is already about one body, so it names the feature that made each
 * face when the lineage says ("Box 2 · Top face" on a union of two boxes,
 * see `faceProducerName`) and the body otherwise.
 */
export function ownedTopologyName(owner: string, entity: string): string {
  return `${owner}${OWNER_SEPARATOR}${entity}`;
}

/** The six box directions, in the order a face list shows them. */
const DIRECTION_FACE_ORDER = [
  'Top face',
  'Bottom face',
  'Front face',
  'Back face',
  'Left face',
  'Right face'
];

/** Where a face name sorts in a list: the six box directions first. */
export function faceNameRank(entity: string): number {
  const index = DIRECTION_FACE_ORDER.indexOf(entity);
  return index < 0 ? DIRECTION_FACE_ORDER.length : index;
}

/**
 * One complete pick name for the measurement tape, selection summaries, and
 * select-other list. Keeping the body prefix here prevents those surfaces
 * from growing subtly different naming vocabularies.
 */
export function topologySelectionLabelSegments(
  body: GeometryBodyRepresentation | undefined,
  selection: Pick<TopologySelection, 'kind' | 'hash' | 'topologyId'>
): readonly LabelSegment[] {
  if (selection.kind === 'body') {
    return textLabelSegments(body?.name ?? 'Body');
  }
  const entity =
    selection.kind === 'edge'
      ? textLabelSegments(edgeLabel(body, selection.hash, selection.topologyId))
      : faceLabelSegments(body, selection.hash, selection.topologyId);
  return body
    ? [{ kind: 'text', text: ownedTopologyName(body.name, '') }, ...entity]
    : entity;
}

/** The rendered form of {@link topologySelectionLabelSegments}. */
export function topologySelectionLabel(
  body: GeometryBodyRepresentation | undefined,
  selection: Pick<TopologySelection, 'kind' | 'hash' | 'topologyId'>
): string {
  return labelSegmentsText(topologySelectionLabelSegments(body, selection));
}

/**
 * `exact-kernel` rather than the old `kernel-integrated`: `kernel.edgeLength`
 * takes no deflection parameter, and is exact for LINE and for the CIRCLE a
 * fillet blend turns out to be — the only two curve types this build's
 * primitives, booleans and blends produce. Measured in
 * `test/measurement-provenance.test.ts`, which also declines to grade
 * BSPLINE_CURVE and ELLIPSE because it did not measure them.
 */
export type EdgeLengthQuality = 'exact-kernel' | 'sampled';

/**
 * Length of an edge in document units, with the provenance needed to present
 * it honestly. New projections publish the kernel measurement; sampled
 * display points remain a backwards-compatible approximate fallback.
 */
export function edgeLengthMeasurement(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId?: string
): { value: number; quality: EdgeLengthQuality } | null {
  const match = findEdge(body, hash, topologyId);
  if (!match) {
    return null;
  }
  if (match.edge.length !== undefined && Number.isFinite(match.edge.length)) {
    return { value: match.edge.length, quality: 'exact-kernel' };
  }
  const points = match.edge.points;
  let length = 0;
  for (let index = 3; index + 2 < points.length; index += 3) {
    length += Math.hypot(
      points[index]! - points[index - 3]!,
      points[index + 1]! - points[index - 2]!,
      points[index + 2]! - points[index - 1]!
    );
  }
  return { value: length, quality: 'sampled' };
}

/** Length-only compatibility helper for selection labels and older callers. */
export function edgeLength(
  body: GeometryBodyRepresentation | undefined,
  hash: number | undefined,
  topologyId?: string
): number | null {
  return edgeLengthMeasurement(body, hash, topologyId)?.value ?? null;
}
