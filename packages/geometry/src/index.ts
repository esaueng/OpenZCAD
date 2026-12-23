import {
  GEOMETRY_LINEAR_TOLERANCE,
  GEOMETRY_RELATIVE_TOLERANCE,
  geometryTolerance
} from './tolerance';
import { boundedPolygonSides } from './regions';
import type {
  CanonicalPlaneBasisRevision,
  ParamValue,
  PlaneId,
  SketchPlaneRef
} from '@openzcad/shared';

export {
  GEOMETRY_LINEAR_TOLERANCE,
  GEOMETRY_RELATIVE_TOLERANCE,
  geometryTolerance,
  isNearlyZero
} from './tolerance';
export {
  axisFaceDirection,
  dominantNormalAxis,
  type AxisFaceDirection
} from './face-direction';
export {
  chainPathCurves,
  pathPatternCurves,
  pathPatternFitProblem,
  pathPatternFitWarning,
  pathStationAt,
  pathTurnDeg,
  type PathChain,
  type PathCurve2,
  type PathPoint2,
  type PathStation
} from './path-stations';
export {
  resolveBoundaryProfileReference,
  type BoundaryProfileCandidate,
  type BoundaryProfileReference
} from './boundary-profile-reference';
export {
  computeSketchProfileAnalysis,
  computeSketchRegions,
  boundedArcSweepDegrees,
  boundedPolygonSides,
  mergeAdjacentProfiles,
  profileBoundarySignatures,
  profileContainsPoint,
  profilesShareBoundary,
  regionAtPoint,
  regionFingerprintOf,
  regionLoopSignedArea,
  ellipseRegionSweep,
  type BezierControlPoints,
  type BezierRegionCurve,
  type EllipseRegionCurve,
  type RegionCurve,
  type SplineRegionCurve,
  type RegionLoop,
  type SketchProfile,
  type SketchProfileAnalysis,
  type SketchProfileAnalysisOptions,
  type SketchProfileDiagnostic,
  type SketchProfileSource,
  type SketchRegion,
  type SketchRegionObject,
  type Vec2Like
} from './regions';
export {
  controlSpline,
  curveObjectPolyline,
  ellipseAreaTerm,
  ellipseDerivatives,
  ellipsePoint,
  ellipticalArcSweepDegrees,
  fitSplineThrough,
  isFullEllipse,
  resolveEllipseGeometry,
  resolveSplineGeometry,
  reverseSpline,
  sampleEllipse,
  sampleSpline,
  splineAreaTerm,
  splineBezierSegments,
  splineBreakpoints,
  splineDegreeOf,
  splineDerivatives,
  splineDomain,
  splinePoint,
  splineSecondDerivativeBound,
  splineSelfIntersection,
  splineSubcurve,
  type CurvePoint,
  type EllipseGeometry,
  type SplineGeometry
} from './sketch-curves';
export {
  SKETCH_PROJECTION_TOLERANCE,
  bsplineFromPublished,
  followingConic,
  orientLikeStored,
  projectAnalyticEdgeToSketch,
  projectPointToSketch,
  projectableCurveFromTopology,
  sameProjectedGeometry,
  type ProjectableEdgeCurve,
  type SketchProjectionGeometry,
  type SketchProjectionOutcome
} from './sketch-projection';
export {
  SKETCH_PROJECTION_APPROXIMATION_TOLERANCE,
  evaluateProjectedBSpline,
  projectEdgeToSketch,
  projectedBSplineToSketch
} from './sketch-projection-curves';
export {
  isSilhouetteSurfaceType,
  projectFaceSilhouette,
  edgeBoundsRegion,
  seamConnectedPatches,
  silhouetteFaceFromTopology,
  sphereSiblingFaces,
  type SilhouetteFace,
  type SilhouetteOutcome,
  type SilhouettePart,
  type SilhouetteSurface
} from './sketch-silhouette';
export {
  DEFAULT_FONT_FAMILY_ID,
  DEFAULT_FONT_STYLE,
  DEFAULT_LINE_HEIGHT,
  FONT_ASSET_BASE,
  FONT_FAMILIES,
  TextGeometryError,
  buildTextProfileSet,
  clearTextProfileCache,
  findFontFace,
  findFontFamily,
  flattenLoop,
  fontAssetUrl,
  layoutText,
  localPolygonUnion2d,
  loopSignedArea,
  orientLoop,
  resolveFontStyle,
  setTextFontProvider,
  textDisplayLoops,
  textFontProvider,
  textProfileSet,
  textProfilesFromFont,
  textSketchProfiles,
  type FontDataSource,
  type FontFaceAsset,
  type FontFamilyEntry,
  type FontLibraryOptions,
  type FontLicense,
  type FontStyle,
  type LoadedFont,
  type PlacedGlyph,
  type PolygonUnion2d,
  type TextAlign,
  type TextBoundingBox,
  type TextFontProvider,
  type TextLayout,
  type TextLoop,
  type TextObjectParameters,
  type TextPoint,
  type TextProfileOptions,
  type TextProfileSet,
  type TextRegion,
  type TextRequest,
  type TextSegment,
  type TextWinding
} from './text';

/**
 * Document-side geometry.
 *
 * OpenZCAD models with one exact B-rep kernel; solids, booleans and sweeps all
 * live inside it. What remains here is the geometry the *document* owns and the
 * kernel consumes: sketch-plane frames, closed 2D profiles, sketch regions,
 * shared tolerances, and the mesh welding used to check imported triangle soup.
 * Nothing in this package constructs or modifies a solid body.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * A welded triangle mesh with shared vertices, used to inspect imported mesh
 * data (closure, orientation, enclosed volume) before it reaches a kernel.
 * Faces are index loops into `vertices`.
 */
export interface Solid {
  vertices: Vec3[];
  faces: number[][];
}

/** Default tessellation density for circular profiles. */
export const CIRCLE_SEGMENTS = 48;

export class GeometryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeometryError';
  }
}

function vec(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

function crossProduct(a: Vec3, b: Vec3): Vec3 {
  return vec(
    a.y * b.z - a.z * b.y,
    a.z * b.x - a.x * b.z,
    a.x * b.y - a.y * b.x
  );
}

function dotProduct(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function requirePositive(value: number, label: string): number {
  if (!Number.isFinite(value) || value <= 0) {
    throw new GeometryError(`${label} must be a positive number.`);
  }
  return value;
}

function clampSegments(
  value: number,
  minimum: number,
  maximum: number
): number {
  return Math.min(maximum, Math.max(minimum, Math.round(value)));
}

// ---------------------------------------------------------------------------
// Sketch planes and 2D profiles.
// ---------------------------------------------------------------------------

export interface Vec2 {
  x: number;
  y: number;
}

export interface PlaneBasis {
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
}

/**
 * Sketch-plane frames. Bases are right-handed (u × v = normal) so an extrude
 * along +normal of a counter-clockwise profile yields outward-facing walls.
 */
export const PLANE_BASES: Record<'XY' | 'XZ' | 'YZ', PlaneBasis> = {
  XY: {
    origin: vec(0, 0, 0),
    u: vec(1, 0, 0),
    v: vec(0, 1, 0),
    normal: vec(0, 0, 1)
  },
  XZ: {
    origin: vec(0, 0, 0),
    u: vec(1, 0, 0),
    v: vec(0, 0, -1),
    normal: vec(0, 1, 0)
  },
  YZ: {
    origin: vec(0, 0, 0),
    u: vec(0, 1, 0),
    v: vec(0, 0, 1),
    normal: vec(1, 0, 0)
  }
};

/**
 * Revision 2 of the XZ basis: the same plane, turned to face the Front view
 * (which looks along +Y from -Y). Revision 1's XZ has its normal on +Y, so a
 * sketch entered head-on views it from behind the model, where +u runs left
 * and +v runs down and text reads upside down; no camera roll fixes that
 * without turning the model upside down. Here u × v = normal still holds, so
 * a counter-clockwise profile still extrudes outward, toward the viewer, as
 * it does on XY and YZ. See {@link canonicalPlaneBasis}.
 */
export const FRONT_FACING_XZ_BASIS: PlaneBasis = {
  origin: vec(0, 0, 0),
  u: vec(1, 0, 0),
  v: vec(0, 0, 1),
  normal: vec(0, -1, 0)
};

/** The revision new sketches on a canonical plane are written with. */
export const CURRENT_CANONICAL_BASIS_REVISION: CanonicalPlaneBasisRevision = 2;

/**
 * The basis a canonical plane resolves to under a basis revision; absent is
 * revision 1, {@link PLANE_BASES}. Only XZ differs between revisions.
 */
export function canonicalPlaneBasis(
  plane: PlaneId,
  revision?: CanonicalPlaneBasisRevision
): PlaneBasis {
  return plane === 'XZ' && revision === 2
    ? FRONT_FACING_XZ_BASIS
    : PLANE_BASES[plane];
}

/**
 * The plane reference a new sketch on a canonical plane is written with. It
 * carries the current basis revision only where that changes the basis, so
 * XY and YZ refs stay byte-identical to the ones written before revisions.
 */
export function newCanonicalPlaneRef(
  plane: PlaneId,
  offset: ParamValue
): Extract<SketchPlaneRef, { type: 'canonical' }> {
  const basisRevision = CURRENT_CANONICAL_BASIS_REVISION;
  return canonicalPlaneBasis(plane, basisRevision) === PLANE_BASES[plane]
    ? { type: 'canonical', plane, offset }
    : { type: 'canonical', plane, offset, basisRevision };
}

/**
 * Authoring only: preserve a saved basis on the same plane, use the current
 * basis when changing planes. Historical command replay keeps its stored ref.
 */
export function canonicalPlaneRefForEdit(
  previous: SketchPlaneRef,
  plane: PlaneId,
  offset: ParamValue
): Extract<SketchPlaneRef, { type: 'canonical' }> {
  return previous.type === 'canonical' && previous.plane === plane
    ? { ...previous, offset }
    : newCanonicalPlaneRef(plane, offset);
}

/**
 * Pure construction rules for R01 datum planes. Both the production kernel
 * build and the parity reference resolve source frames first and then call
 * these, so a datum means the same plane wherever it is rebuilt.
 *
 * Frames are right-handed: u × v = normal. They live in this barrel rather
 * than a module of their own: the bundler placed a separate module in the
 * worker's exact chunk, and this barrel's re-export then made every geometry
 * import load that chunk (and its mesh-payload split) eagerly.
 */

type DatumVector = PlaneBasis['origin'];

const datumAdd = (a: DatumVector, b: DatumVector): DatumVector => ({
  x: a.x + b.x,
  y: a.y + b.y,
  z: a.z + b.z
});
const datumSub = (a: DatumVector, b: DatumVector): DatumVector => ({
  x: a.x - b.x,
  y: a.y - b.y,
  z: a.z - b.z
});
const datumScale = (a: DatumVector, s: number): DatumVector => ({
  x: a.x * s,
  y: a.y * s,
  z: a.z * s
});
const datumDot = (a: DatumVector, b: DatumVector): number =>
  a.x * b.x + a.y * b.y + a.z * b.z;
const datumCross = (a: DatumVector, b: DatumVector): DatumVector => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x
});
const datumLength = (a: DatumVector): number => Math.sqrt(datumDot(a, a));

function requireFrame(frame: PlaneBasis, role: string): void {
  const values = [frame.origin, frame.u, frame.v, frame.normal].flatMap(
    (vector) => [vector.x, vector.y, vector.z]
  );
  if (!values.every(Number.isFinite)) {
    throw new Error(`The ${role} plane has a non-finite frame.`);
  }
  if (Math.abs(datumLength(frame.normal) - 1) > 1e-9) {
    throw new Error(`The ${role} plane has no unit normal.`);
  }
}

/** Reverses the result normal and v, keeping the origin and a right-handed frame. */
function flipped(frame: PlaneBasis): PlaneBasis {
  return {
    origin: frame.origin,
    u: frame.u,
    v: datumScale(frame.v, -1),
    normal: datumScale(frame.normal, -1)
  };
}

/**
 * The source plane moved `offset` along its own normal: positive follows the
 * visible source normal, zero is the source itself. `reverseNormal` flips the
 * result's orientation without moving it.
 */
export function offsetDatumPlane(
  source: PlaneBasis,
  offset: number,
  reverseNormal = false
): PlaneBasis {
  requireFrame(source, 'source');
  if (!Number.isFinite(offset)) {
    throw new Error('The plane offset must be a finite distance.');
  }
  const frame: PlaneBasis = {
    origin: datumAdd(source.origin, datumScale(source.normal, offset)),
    u: source.u,
    v: source.v,
    normal: source.normal
  };
  return reverseNormal ? flipped(frame) : frame;
}

/**
 * The plane halfway between two parallel planes A and B (normals may oppose),
 * keeping A's in-plane origin and axes so that sliding B along itself does
 * not move the result. Nonparallel or coincident sources are refused; no
 * angular bisector is guessed.
 */
export function midDatumPlane(
  a: PlaneBasis,
  b: PlaneBasis,
  reverseNormal = false
): PlaneBasis {
  requireFrame(a, 'first');
  requireFrame(b, 'second');
  if (
    datumLength(datumCross(a.normal, b.normal)) > GEOMETRY_RELATIVE_TOLERANCE
  ) {
    throw new Error(
      'A midplane needs two parallel planes; these are not parallel.'
    );
  }
  const separation = datumDot(datumSub(b.origin, a.origin), a.normal);
  if (
    Math.abs(separation) <=
    geometryTolerance(Math.max(datumLength(a.origin), datumLength(b.origin)))
  ) {
    throw new Error('A midplane needs two separate planes; these coincide.');
  }
  const frame: PlaneBasis = {
    origin: datumAdd(a.origin, datumScale(a.normal, separation / 2)),
    u: a.u,
    v: a.v,
    normal: a.normal
  };
  return reverseNormal ? flipped(frame) : frame;
}

function requirePoint(point: DatumVector, role: string): void {
  if (![point.x, point.y, point.z].every(Number.isFinite)) {
    throw new Error(`The ${role} point is not a finite position.`);
  }
}

const POINT_ROLES = ['first', 'second', 'third'] as const;

/**
 * The plane through three points: the origin is the first, u points at the
 * second, and the normal follows the right-hand rule (first → second →
 * third), so counter-clockwise points seen from above give +Z. Two points
 * closer than the linear tolerance, or a third point within it of the line
 * through the other two, are refused; no plane is guessed.
 */
export function threePointDatumPlane(
  first: DatumVector,
  second: DatumVector,
  third: DatumVector,
  reverseNormal = false
): PlaneBasis {
  const points = [first, second, third];
  points.forEach((point, index) => requirePoint(point, POINT_ROLES[index]!));
  // Scaled by the triangle, not its distance from the origin, so moving the
  // same points elsewhere neither refuses nor accepts them; floored at the
  // rounding noise the coordinates themselves carry far from the origin.
  const span = Math.max(
    datumLength(datumSub(second, first)),
    datumLength(datumSub(third, first)),
    datumLength(datumSub(third, second))
  );
  const magnitude = Math.max(...points.map((point) => datumLength(point)));
  const tolerance = Math.max(
    geometryTolerance(span),
    magnitude * 8 * Number.EPSILON
  );
  for (const [a, b] of [
    [0, 1],
    [0, 2],
    [1, 2]
  ] as const) {
    if (datumLength(datumSub(points[b]!, points[a]!)) <= tolerance) {
      throw new Error(
        `A three-point plane needs three separate points; the ${POINT_ROLES[a]} and ${POINT_ROLES[b]} coincide.`
      );
    }
  }
  const along = datumSub(second, first);
  const across = datumSub(third, first);
  const normal = datumCross(along, across);
  // The third point's distance from the line through the first two.
  if (datumLength(normal) / datumLength(along) <= tolerance) {
    throw new Error(
      'A three-point plane needs points that are not in a line; these are collinear.'
    );
  }
  const unitNormal = datumScale(normal, 1 / datumLength(normal));
  const u = datumScale(along, 1 / datumLength(along));
  const frame: PlaneBasis = {
    origin: first,
    u,
    v: datumCross(unitNormal, u),
    normal: unitNormal
  };
  return reverseNormal ? flipped(frame) : frame;
}

/**
 * The plane parallel to `source` through `point`, keeping the source's axes
 * and normal: the source slid along its normal until it meets the point,
 * with the origin on the point. A point already on the source gives the
 * source plane itself, which is valid (as a zero offset is).
 */
export function parallelDatumPlane(
  source: PlaneBasis,
  point: DatumVector,
  reverseNormal = false
): PlaneBasis {
  requireFrame(source, 'source');
  requirePoint(point, 'through');
  const frame: PlaneBasis = {
    origin: point,
    u: source.u,
    v: source.v,
    normal: source.normal
  };
  return reverseNormal ? flipped(frame) : frame;
}

/** Why two straight edges give no single plane. */
export type EdgePairPlaneRefusal = 'collinear' | 'skew';

/** The plane two straight edges lie in, or why they lie in none or many. */
export type EdgePairPlane =
  | { ok: true; origin: DatumVector; normal: DatumVector }
  | { ok: false; code: EdgePairPlaneRefusal };

/** Lexicographic order of two points by x, then y, then z. */
function comparePoints(a: DatumVector, b: DatumVector): number {
  return a.x - b.x || a.y - b.y || a.z - b.z;
}

/**
 * An edge with its ends in lexicographic order, and a pair of such edges in
 * lexicographic order of their ends: the same two edges give the same pair
 * whichever was picked first and whichever way each runs.
 */
function canonicalEdgePair(
  first: readonly [DatumVector, DatumVector],
  second: readonly [DatumVector, DatumVector]
): [[DatumVector, DatumVector], [DatumVector, DatumVector]] {
  const sorted = (
    edge: readonly [DatumVector, DatumVector]
  ): [DatumVector, DatumVector] =>
    comparePoints(edge[0], edge[1]) <= 0
      ? [edge[0], edge[1]]
      : [edge[1], edge[0]];
  const a = sorted(first);
  const b = sorted(second);
  const order = comparePoints(a[0], b[0]) || comparePoints(a[1], b[1]);
  return order <= 0 ? [a, b] : [b, a];
}

/**
 * The eigenvalues and unit eigenvectors of a symmetric 3 × 3 matrix, by
 * cyclic Jacobi rotations, largest value first (index order on a tie). The
 * rotations are orthogonal, so the vectors stay orthonormal to rounding.
 */
function symmetricEigen3(matrix: readonly (readonly number[])[]): {
  values: number[];
  vectors: DatumVector[];
} {
  const a = matrix.map((row) => [...row]);
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1]
  ];
  const pairs = [
    [0, 1],
    [0, 2],
    [1, 2]
  ] as const;
  for (let sweep = 0; sweep < 64; sweep += 1) {
    if (a[0]![1] === 0 && a[0]![2] === 0 && a[1]![2] === 0) break;
    for (const [p, q] of pairs) {
      const apq = a[p]![q]!;
      if (apq === 0) continue;
      const theta = (a[q]![q]! - a[p]![p]!) / (2 * apq);
      const t =
        (theta >= 0 ? 1 : -1) /
        (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k += 1) {
        const akp = a[k]![p]!;
        const akq = a[k]![q]!;
        a[k]![p] = c * akp - s * akq;
        a[k]![q] = s * akp + c * akq;
      }
      for (let k = 0; k < 3; k += 1) {
        const apk = a[p]![k]!;
        const aqk = a[q]![k]!;
        a[p]![k] = c * apk - s * aqk;
        a[q]![k] = s * apk + c * aqk;
      }
      // Exactly zero, as the rotation makes it, so the sweep ends.
      a[p]![q] = 0;
      a[q]![p] = 0;
      for (let k = 0; k < 3; k += 1) {
        const vkp = v[k]![p]!;
        const vkq = v[k]![q]!;
        v[k]![p] = c * vkp - s * vkq;
        v[k]![q] = s * vkp + c * vkq;
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => a[j]![j]! - a[i]![i]! || i - j);
  return {
    values: order.map((i) => a[i]![i]!),
    vectors: order.map((i) => ({ x: v[0]![i]!, y: v[1]![i]!, z: v[2]![i]! }))
  };
}

/**
 * A plane normal's sign, fixed by its largest component (positive), the
 * first of x, y, z within a relative 1e-9 of the largest on a tie. Near an
 * axis, the commonest CAD normal, that component is near 1 and cannot flip;
 * the sign can change only where two components are nearly equal in size.
 */
function signedByLargest(normal: DatumVector): DatumVector {
  const parts = [normal.x, normal.y, normal.z];
  const largest = Math.max(...parts.map(Math.abs));
  const lead = parts.find((part) => Math.abs(part) >= largest * (1 - 1e-9))!;
  return lead < 0 ? datumScale(normal, -1) : normal;
}

/**
 * M11 (owner decision D2): the plane through two straight edges, each given
 * by its two ends, for a Split plane picked as a pair of edges. The result is
 * plain numbers, computed once at pick time; nothing links it to the edges.
 *
 * The plane is fitted to the four ends: through their centroid, its normal
 * the scatter matrix's eigenvector of least spread. Every test reads that
 * fit, which turns with the edges, so a rigid motion of both edges moves the
 * result with them and never changes the outcome (beyond rounding at a
 * threshold). With `t` the linear tolerance:
 *
 * - `collinear`: every end lies within `t` of the fitted line (through the
 *   centroid along the direction of most spread). Then every plane through
 *   that line holds all four ends within `t`, so none is the plane: two
 *   edges on one line, coincident or overlapping, but also a short edge
 *   whose ends stay within `t` of a long edge's line whatever its
 *   direction. An edge no longer than `t` has no line of its own and is
 *   refused the same way.
 * - `skew`: some end lies farther than `t` from the fitted plane. This is
 *   the three-point plane's point-to-plane tolerance; for two edges that
 *   cross a distance `d` apart, the fit puts each end `d / 2` off the
 *   plane, so lines up to `2t` apart are taken as meeting.
 *
 * `t` is the three-point plane's: {@link geometryTolerance} of the ends'
 * span, floored at the rounding noise of their coordinates.
 *
 * The edges are taken in a canonical order first ({@link canonicalEdgePair})
 * only so that sums run in one order: either pick order and either edge
 * direction then give a bit-identical result. The origin is the centroid;
 * the normal's largest component is positive ({@link signedByLargest}).
 */
export function edgePairPlane(
  first: readonly [DatumVector, DatumVector],
  second: readonly [DatumVector, DatumVector]
): EdgePairPlane {
  [...first, ...second].forEach((point, index) =>
    requirePoint(point, index < 2 ? 'first edge' : 'second edge')
  );
  const [p, q] = canonicalEdgePair(first, second);
  const points = [p[0], p[1], q[0], q[1]];
  let span = 0;
  for (let a = 0; a < points.length; a += 1) {
    for (let b = a + 1; b < points.length; b += 1) {
      span = Math.max(span, datumLength(datumSub(points[b]!, points[a]!)));
    }
  }
  const magnitude = Math.max(...points.map((point) => datumLength(point)));
  const tolerance = Math.max(
    geometryTolerance(span),
    magnitude * 8 * Number.EPSILON
  );
  if (
    datumLength(datumSub(p[1], p[0])) <= tolerance ||
    datumLength(datumSub(q[1], q[0])) <= tolerance
  ) {
    return { ok: false, code: 'collinear' };
  }
  const centroid = datumScale(
    datumAdd(datumAdd(p[0], p[1]), datumAdd(q[0], q[1])),
    0.25
  );
  const offsets = points.map((point) => datumSub(point, centroid));
  const scatter = [0, 1, 2].map((row) =>
    [0, 1, 2].map((column) =>
      offsets.reduce((sum, offset) => {
        const parts = [offset.x, offset.y, offset.z];
        return sum + parts[row]! * parts[column]!;
      }, 0)
    )
  );
  const {
    vectors: [line, , normal]
  } = symmetricEigen3(scatter);
  const offLine = (offset: DatumVector) =>
    datumLength(datumSub(offset, datumScale(line!, datumDot(offset, line!))));
  if (offsets.every((offset) => offLine(offset) <= tolerance)) {
    return { ok: false, code: 'collinear' };
  }
  if (
    offsets.some((offset) => Math.abs(datumDot(offset, normal!)) > tolerance)
  ) {
    return { ok: false, code: 'skew' };
  }
  // `+ 0` turns a negative zero into zero, so the stored plane reads and
  // round-trips the same whichever way the edges were drawn.
  const plain = (vector: DatumVector): DatumVector => ({
    x: vector.x + 0,
    y: vector.y + 0,
    z: vector.z + 0
  });
  return {
    ok: true,
    origin: plain(centroid),
    normal: plain(signedByLargest(normal!))
  };
}

/**
 * Schema v108: the in-plane u a plane with this unit normal takes when its
 * construction names none: the world axis least aligned with the normal
 * (X, then Y, then Z on a tie within the direction quantum), projected into
 * the plane. Kernel-neutral, so both builds agree.
 */
export function canonicalInPlaneU(normal: DatumVector): DatumVector {
  const axes: DatumVector[] = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 }
  ];
  let best = axes[0]!;
  let bestDot = Infinity;
  for (const axis of axes) {
    const dot = Math.abs(datumDot(axis, normal));
    if (dot < bestDot - 1e-6) {
      best = axis;
      bestDot = dot;
    }
  }
  const projected = datumSub(best, datumScale(normal, datumDot(best, normal)));
  return datumScale(projected, 1 / datumLength(projected));
}

/**
 * Schema v108: the plane square to an edge at `origin`, its normal the edge's
 * `tangent` there (end 0 toward end 1). Its u runs toward `centre` when the
 * edge is an arc, and is {@link canonicalInPlaneU} otherwise. A tangent with
 * no direction is refused.
 */
export function normalToEdgeDatumPlane(
  origin: DatumVector,
  tangent: DatumVector,
  centre: DatumVector | undefined,
  reverseNormal = false
): PlaneBasis {
  requirePoint(origin, 'edge');
  const length = datumLength(tangent);
  if (!(length > GEOMETRY_RELATIVE_TOLERANCE) || !Number.isFinite(length)) {
    throw new Error(
      'A plane square to an edge needs an edge with a direction at that point.'
    );
  }
  const normal = datumScale(tangent, 1 / length);
  let u: DatumVector | undefined;
  if (centre) {
    requirePoint(centre, 'arc centre');
    const inward = datumSub(centre, origin);
    const across = datumSub(
      inward,
      datumScale(normal, datumDot(inward, normal))
    );
    const size = datumLength(across);
    if (size > geometryTolerance(datumLength(inward)))
      u = datumScale(across, 1 / size);
  }
  u ??= canonicalInPlaneU(normal);
  const frame: PlaneBasis = {
    origin,
    u,
    v: datumCross(normal, u),
    normal
  };
  return reverseNormal ? flipped(frame) : frame;
}

/**
 * Schema v108: the plane through the straight edge `start` → `end`, turned
 * `angleDeg` about it (right hand about the edge) from the plane through
 * the edge parallel to `reference`. Its origin is `start` and its u the
 * edge. An edge that is not parallel to the reference plane is refused: no
 * plane through it is parallel to the reference.
 */
export function edgeAngleDatumPlane(
  start: DatumVector,
  end: DatumVector,
  reference: PlaneBasis,
  angleDeg: number,
  reverseNormal = false
): PlaneBasis {
  requirePoint(start, 'edge start');
  requirePoint(end, 'edge end');
  requireFrame(reference, 'reference');
  if (!Number.isFinite(angleDeg)) {
    throw new Error('The plane angle must be a finite number of degrees.');
  }
  const along = datumSub(end, start);
  const length = datumLength(along);
  if (length <= geometryTolerance(datumLength(start))) {
    throw new Error(
      'A plane through an edge needs an edge of non-zero length.'
    );
  }
  const u = datumScale(along, 1 / length);
  // The edge leaves the reference's direction by at most the linear
  // tolerance over its own length.
  if (Math.abs(datumDot(along, reference.normal)) > geometryTolerance(length)) {
    throw new Error(
      'A plane through an edge at an angle needs an edge parallel to the reference plane; this edge is not.'
    );
  }
  // The reference normal made exactly square to the edge, then turned.
  const base = datumSub(
    reference.normal,
    datumScale(u, datumDot(reference.normal, u))
  );
  const n0 = datumScale(base, 1 / datumLength(base));
  const w = datumCross(u, n0);
  const radians = (angleDeg * Math.PI) / 180;
  const normal = datumAdd(
    datumScale(n0, Math.cos(radians)),
    datumScale(w, Math.sin(radians))
  );
  const frame: PlaneBasis = {
    origin: start,
    u,
    v: datumCross(normal, u),
    normal
  };
  return reverseNormal ? flipped(frame) : frame;
}

/**
 * Schema v108: the axis square to a face at `foot` (the point carried onto
 * the face), along the face's outward `normal` there.
 */
export function faceNormalDatumAxis(
  foot: DatumVector,
  normal: DatumVector,
  reverseDirection = false
): DatumAxis {
  requirePoint(foot, 'face');
  const length = datumLength(normal);
  if (!(length > GEOMETRY_RELATIVE_TOLERANCE) || !Number.isFinite(length)) {
    throw new Error(
      'An axis square to a face needs a face normal at that point.'
    );
  }
  return axisResult(foot, normal, reverseDirection);
}

/** A resolved datum axis: a point on the line and its unit direction. */
export interface DatumAxis {
  origin: DatumVector;
  direction: DatumVector;
}

function axisResult(
  origin: DatumVector,
  direction: DatumVector,
  reverseDirection: boolean
): DatumAxis {
  const unit = datumScale(direction, 1 / datumLength(direction));
  return {
    origin,
    direction: reverseDirection ? datumScale(unit, -1) : unit
  };
}

/**
 * The axis from the first point toward the second, with its origin on the
 * first. Points closer than the linear tolerance (scaled as a three-point
 * plane's are) are refused: they name no direction.
 */
export function twoPointDatumAxis(
  first: DatumVector,
  second: DatumVector,
  reverseDirection = false
): DatumAxis {
  requirePoint(first, 'first');
  requirePoint(second, 'second');
  const along = datumSub(second, first);
  const magnitude = Math.max(datumLength(first), datumLength(second));
  const tolerance = Math.max(
    geometryTolerance(datumLength(along)),
    magnitude * 8 * Number.EPSILON
  );
  if (datumLength(along) <= tolerance) {
    throw new Error(
      'An axis through two points needs two separate points; these coincide.'
    );
  }
  return axisResult(first, along, reverseDirection);
}

/**
 * The axis along a straight edge, from its end 0 toward its end 1. The
 * caller has already checked that the edge is a line; a zero-length one is
 * refused like coincident points.
 */
export function edgeDatumAxis(
  start: DatumVector,
  end: DatumVector,
  reverseDirection = false
): DatumAxis {
  requirePoint(start, 'edge start');
  requirePoint(end, 'edge end');
  const along = datumSub(end, start);
  if (datumLength(along) <= geometryTolerance(datumLength(start))) {
    throw new Error('An axis along an edge needs an edge of non-zero length.');
  }
  return axisResult(start, along, reverseDirection);
}

/**
 * Components at or below this are treated as zero when choosing a surface
 * axis's canonical sense: the ADR-011 direction quantum, so float noise on a
 * near-axis-aligned direction cannot pick a different sign in either kernel.
 */
const AXIS_SENSE_QUANTUM = 1e-6;

/**
 * A surface axis (cylinder or cone) has no preferred sense, and two kernels
 * may report it either way round, so it is made canonical: the first
 * component beyond the direction quantum is positive.
 */
export function canonicalAxisDirection(direction: DatumVector): DatumVector {
  const length = datumLength(direction);
  if (!(length > 0) || !Number.isFinite(length)) {
    throw new Error('The surface axis has no direction.');
  }
  const unit = datumScale(direction, 1 / length);
  for (const component of [unit.x, unit.y, unit.z]) {
    if (Math.abs(component) > AXIS_SENSE_QUANTUM) {
      return component < 0 ? datumScale(unit, -1) : unit;
    }
  }
  return unit;
}

/**
 * The axis of a cylindrical or conical face through `origin` (the middle of
 * a cylinder's axial span, or a cone's apex), in its canonical sense.
 */
export function surfaceDatumAxis(
  origin: DatumVector,
  direction: DatumVector,
  reverseDirection = false
): DatumAxis {
  requirePoint(origin, 'axis');
  return axisResult(
    origin,
    canonicalAxisDirection(direction),
    reverseDirection
  );
}

/**
 * The line where planes A and B meet, running along nA × nB with its origin
 * at the point of the line nearest A's origin. Parallel planes (antiparallel
 * included) are refused with the midplane's parallelism tolerance, on both
 * sides of which the result is tested: there is no line to guess.
 */
export function planeIntersectionDatumAxis(
  a: PlaneBasis,
  b: PlaneBasis,
  reverseDirection = false
): DatumAxis {
  requireFrame(a, 'first');
  requireFrame(b, 'second');
  const direction = datumCross(a.normal, b.normal);
  if (datumLength(direction) <= GEOMETRY_RELATIVE_TOLERANCE) {
    throw new Error(
      'An axis where two planes meet needs planes that are not parallel; these are parallel.'
    );
  }
  // Step from A's origin within plane A, perpendicular to the line, until
  // plane B is reached: that point is the line's nearest to A's origin.
  const within = datumCross(direction, a.normal);
  const step =
    (datumDot(b.normal, b.origin) - datumDot(b.normal, a.origin)) /
    datumDot(b.normal, within);
  return axisResult(
    datumAdd(a.origin, datumScale(within, step)),
    direction,
    reverseDirection
  );
}

/** Largest |axis · sketch normal| a revolve axis may have (small-angle radians). */
const REVOLVE_AXIS_TILT_TOLERANCE = 1e-9;

/**
 * R01: a revolve turns its profile about an axis in the profile's own plane.
 * A datum axis that tilts out of the sketch plane, or runs parallel to it
 * off the plane, is refused by name rather than projected onto it.
 */
export function requireRevolveAxisInPlane(
  axis: DatumAxis,
  basis: PlaneBasis,
  sketchName: string
): void {
  const tilt = Math.abs(datumDot(axis.direction, basis.normal));
  const offset = Math.abs(
    datumDot(datumSub(axis.origin, basis.origin), basis.normal)
  );
  const scale = Math.max(datumLength(axis.origin), datumLength(basis.origin));
  if (tilt > REVOLVE_AXIS_TILT_TOLERANCE || offset > geometryTolerance(scale)) {
    throw new Error(
      `The datum axis does not lie in the plane of sketch "${sketchName}"; a revolve needs an axis in its profile's plane.`
    );
  }
}

/**
 * The row-major 3×4 rigid transform turning `angleDeg` degrees about the
 * line through `origin` along unit `direction`, right-handed (Rodrigues).
 * Points on the line stay fixed.
 */
export function axisRotationMatrix(
  axis: DatumAxis,
  angleDeg: number
): number[] {
  const { x, y, z } = axis.direction;
  const angle = (angleDeg * Math.PI) / 180;
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const t = 1 - c;
  const r = [
    [t * x * x + c, t * x * y - s * z, t * x * z + s * y],
    [t * x * y + s * z, t * y * y + c, t * y * z - s * x],
    [t * x * z - s * y, t * y * z + s * x, t * z * z + c]
  ] as const;
  const o = axis.origin;
  const shift = (row: readonly [number, number, number], p: number) =>
    p - (row[0] * o.x + row[1] * o.y + row[2] * o.z);
  return [
    ...r[0],
    shift(r[0], o.x),
    ...r[1],
    shift(r[1], o.y),
    ...r[2],
    shift(r[2], o.z)
  ];
}

/**
 * R01 (schema v99): a point at `offset` from `from`. A zero offset is the
 * source itself.
 */
export function offsetDatumPoint(
  from: DatumVector,
  offset: DatumVector
): DatumVector {
  requirePoint(from, 'source');
  requirePoint(offset, 'offset');
  return datumAdd(from, offset);
}

/** R01 (schema v99): halfway along a straight edge. */
export function edgeMidpointDatumPoint(
  start: DatumVector,
  end: DatumVector
): DatumVector {
  requirePoint(start, 'edge start');
  requirePoint(end, 'edge end');
  if (
    datumLength(datumSub(end, start)) <= geometryTolerance(datumLength(start))
  ) {
    throw new Error('A midpoint needs an edge of non-zero length.');
  }
  return datumScale(datumAdd(start, end), 0.5);
}

/**
 * R01 (schema v99): where an axis pierces a plane. An axis parallel to the
 * plane (within the midplane's parallelism tolerance) meets it nowhere, or
 * everywhere, and is refused.
 */
export function axisPlaneDatumPoint(
  axis: DatumAxis,
  plane: PlaneBasis
): DatumVector {
  requirePoint(axis.origin, 'axis');
  requireFrame(plane, 'plane');
  const along = datumDot(axis.direction, plane.normal);
  if (Math.abs(along) <= GEOMETRY_RELATIVE_TOLERANCE) {
    throw new Error(
      'A point where an axis meets a plane needs an axis that crosses the plane; this one runs parallel to it.'
    );
  }
  const t = datumDot(datumSub(plane.origin, axis.origin), plane.normal) / along;
  return datumAdd(axis.origin, datumScale(axis.direction, t));
}

/** R01 (schema v99): a resolved coordinate system, right-handed and orthonormal. */
export interface DatumCsys {
  origin: DatumVector;
  x: DatumVector;
  y: DatumVector;
  z: DatumVector;
}

/**
 * Origin at the first point, X toward the second, Y in the plane of the
 * three on the third's side, Z = X × Y: the three-point plane's frame, so
 * the same coincident and collinear refusals apply.
 */
export function threePointDatumCsys(
  origin: DatumVector,
  onX: DatumVector,
  inXY: DatumVector
): DatumCsys {
  const frame = threePointDatumPlane(origin, onX, inXY);
  return { origin: frame.origin, x: frame.u, y: frame.v, z: frame.normal };
}

/**
 * A plane's own frame as a coordinate system (u as X, v as Y, normal as Z),
 * with its origin moved to `origin`'s foot on the plane when one is given.
 */
export function planeDatumCsys(
  plane: PlaneBasis,
  origin?: DatumVector
): DatumCsys {
  requireFrame(plane, 'source');
  let at = plane.origin;
  if (origin) {
    requirePoint(origin, 'origin');
    const height = datumDot(datumSub(origin, plane.origin), plane.normal);
    at = datumSub(origin, datumScale(plane.normal, height));
  }
  return { origin: at, x: plane.u, y: plane.v, z: plane.normal };
}

/**
 * At `origin`, turned from the world axes by `rotationDeg`: about world X
 * first, then world Y, then world Z (right-handed, degrees).
 */
export function placementDatumCsys(
  origin: DatumVector,
  rotationDeg: DatumVector
): DatumCsys {
  requirePoint(origin, 'origin');
  requirePoint(rotationDeg, 'rotation');
  const turn = (v: DatumVector): DatumVector => {
    let out = v;
    for (const [axis, angle] of [
      [{ x: 1, y: 0, z: 0 }, rotationDeg.x],
      [{ x: 0, y: 1, z: 0 }, rotationDeg.y],
      [{ x: 0, y: 0, z: 1 }, rotationDeg.z]
    ] as const) {
      const m = axisRotationMatrix(
        { origin: { x: 0, y: 0, z: 0 }, direction: axis },
        angle
      );
      out = {
        x: m[0]! * out.x + m[1]! * out.y + m[2]! * out.z,
        y: m[4]! * out.x + m[5]! * out.y + m[6]! * out.z,
        z: m[8]! * out.x + m[9]! * out.y + m[10]! * out.z
      };
    }
    return out;
  };
  return {
    origin,
    x: turn({ x: 1, y: 0, z: 0 }),
    y: turn({ x: 0, y: 1, z: 0 }),
    z: turn({ x: 0, y: 0, z: 1 })
  };
}

/**
 * A principal plane of a coordinate system: XY keeps X as u and Y as v
 * (normal Z), YZ takes Y and Z (normal X), ZX takes Z and X (normal Y), each
 * through the system's origin, so u × v = normal stays right-handed.
 */
export function csysPlaneFrame(
  csys: DatumCsys,
  plane: 'XY' | 'YZ' | 'ZX'
): PlaneBasis {
  switch (plane) {
    case 'XY':
      return { origin: csys.origin, u: csys.x, v: csys.y, normal: csys.z };
    case 'YZ':
      return { origin: csys.origin, u: csys.y, v: csys.z, normal: csys.x };
    case 'ZX':
      return { origin: csys.origin, u: csys.z, v: csys.x, normal: csys.y };
  }
}

/** One of a coordinate system's axes through its origin. */
export function csysDatumAxis(
  csys: DatumCsys,
  axis: 'X' | 'Y' | 'Z',
  reverseDirection = false
): DatumAxis {
  const direction = axis === 'X' ? csys.x : axis === 'Y' ? csys.y : csys.z;
  return axisResult(csys.origin, direction, reverseDirection);
}

/** The world axes as a coordinate system. */
export const WORLD_CSYS: DatumCsys = {
  origin: { x: 0, y: 0, z: 0 },
  x: { x: 1, y: 0, z: 0 },
  y: { x: 0, y: 1, z: 0 },
  z: { x: 0, y: 0, z: 1 }
};

/**
 * The row-major 3×4 rigid transform carrying coordinate system `from` onto
 * `to`: a point at (a, b, c) in `from` lands at (a, b, c) in `to`.
 */
export function csysAlignMatrix(from: DatumCsys, to: DatumCsys): number[] {
  // R = [to.x to.y to.z] · [from.x from.y from.z]ᵀ
  const f = [from.x, from.y, from.z];
  const t = [to.x, to.y, to.z];
  const key = ['x', 'y', 'z'] as const;
  const r = key.map((row) =>
    key.map((col) =>
      [0, 1, 2].reduce((sum, k) => sum + t[k]![row] * f[k]![col], 0)
    )
  );
  const shift = (i: number) =>
    to.origin[key[i]!] -
    (r[i]![0]! * from.origin.x +
      r[i]![1]! * from.origin.y +
      r[i]![2]! * from.origin.z);
  return [...r[0]!, shift(0), ...r[1]!, shift(1), ...r[2]!, shift(2)];
}

/**
 * M10 (schema v168): below this sine of the angle between two directions an
 * Align counts them as parallel: no turn when they already point the wanted
 * way, the deterministic half turn when they point exactly against it. The
 * same threshold as the in-place Align by numbers.
 */
export const REFERENCE_ALIGN_PARALLEL_SINE = 1e-9;

/**
 * The axis of the half turn when two directions point exactly against each
 * other: `unit(n × X)`, or `unit(n × Y)` when |n·X| ≥ 0.9. It is square to
 * `n` and does not jump for a direction a hair off a principal one.
 */
export function referenceAlignHalfTurnAxis(n: DatumVector): DatumVector {
  const e: DatumVector =
    Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const c = datumCross(n, e);
  return datumScale(c, 1 / datumLength(c));
}

type Rows3 = [DatumVector, DatumVector, DatumVector];

function turnRows(k: DatumVector, cos: number, sin: number): Rows3 {
  const t = 1 - cos;
  return [
    {
      x: cos + k.x * k.x * t,
      y: k.x * k.y * t - k.z * sin,
      z: k.x * k.z * t + k.y * sin
    },
    {
      x: k.y * k.x * t + k.z * sin,
      y: cos + k.y * k.y * t,
      z: k.y * k.z * t - k.x * sin
    },
    {
      x: k.z * k.x * t - k.y * sin,
      y: k.z * k.y * t + k.x * sin,
      z: cos + k.z * k.z * t
    }
  ];
}

/**
 * The smallest turn (rows of a 3×3 rotation) taking unit `from` onto unit
 * `to`. Its axis is the part of `to` across `from`, so `from`'s image is
 * exact even when the two are nearly opposite; parallel within
 * {@link REFERENCE_ALIGN_PARALLEL_SINE} is no turn, or the half turn about
 * {@link referenceAlignHalfTurnAxis}.
 */
export function referenceAlignTurn(from: DatumVector, to: DatumVector): Rows3 {
  const along = datumDot(from, to);
  const cos = Math.max(-1, Math.min(1, along));
  const across = datumSub(to, datumScale(from, along));
  const sin = datumLength(across);
  if (sin < REFERENCE_ALIGN_PARALLEL_SINE) {
    if (cos > 0)
      return [
        { x: 1, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
        { x: 0, y: 0, z: 1 }
      ];
    return turnRows(referenceAlignHalfTurnAxis(from), -1, 0);
  }
  const k = datumCross(from, datumScale(across, 1 / sin));
  return turnRows(datumScale(k, 1 / datumLength(k)), cos, sin);
}

/** What a reference Align brings together, resolved to numbers. */
export type ReferenceAlignGeometry =
  | {
      kind: 'plane';
      moving: { origin: DatumVector; normal: DatumVector };
      target: { origin: DatumVector; normal: DatumVector };
      flip: boolean;
      offset: number;
    }
  | { kind: 'axis'; moving: DatumAxis; target: DatumAxis; flip: boolean }
  | { kind: 'point'; moving: DatumVector; target: DatumVector };

function unitOrRefuse(v: DatumVector, what: string): DatumVector {
  const length = datumLength(v);
  if (!Number.isFinite(length) || length < 1e-12) {
    throw new Error(
      `The ${what} has no direction, so nothing can be aligned to it.`
    );
  }
  return datumScale(v, 1 / length);
}

/**
 * M10 (schema v168): the row-major 3×4 rigid transform a reference Align
 * applies (see `TransformReferenceAlign`): a turn about the moving datum's
 * origin `p`, then a move `t`, so x′ = R(x − p) + p + t.
 */
export function referenceAlignMatrix(align: ReferenceAlignGeometry): number[] {
  let rows: Rows3 = [
    { x: 1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: 0, z: 1 }
  ];
  let pivot: DatumVector = { x: 0, y: 0, z: 0 };
  let move: DatumVector;
  switch (align.kind) {
    case 'plane': {
      const from = unitOrRefuse(align.moving.normal, 'moving plane');
      const target = unitOrRefuse(align.target.normal, 'target plane');
      rows = referenceAlignTurn(
        from,
        align.flip ? target : datumScale(target, -1)
      );
      pivot = align.moving.origin;
      // The pivot stays put under the turn and lies in the turned plane, so
      // carrying it onto the target plane (plus the gap) lands the planes.
      const distance =
        datumDot(datumSub(align.target.origin, pivot), target) + align.offset;
      move = datumScale(target, distance);
      break;
    }
    case 'axis': {
      const from = unitOrRefuse(align.moving.direction, 'moving axis');
      const target = unitOrRefuse(align.target.direction, 'target axis');
      rows = referenceAlignTurn(
        from,
        align.flip ? datumScale(target, -1) : target
      );
      pivot = align.moving.origin;
      // Square to the target only: the turned line through the pivot is
      // carried onto the target line without sliding along it.
      const delta = datumSub(align.target.origin, pivot);
      move = datumSub(delta, datumScale(target, datumDot(delta, target)));
      break;
    }
    case 'point':
      move = datumSub(align.target, align.moving);
      break;
  }
  const shift = (row: DatumVector, p: number, t: number) =>
    p + t - datumDot(row, pivot);
  const [r0, r1, r2] = rows;
  return [
    r0.x,
    r0.y,
    r0.z,
    shift(r0, pivot.x, move.x),
    r1.x,
    r1.y,
    r1.z,
    shift(r1, pivot.y, move.y),
    r2.x,
    r2.y,
    r2.z,
    shift(r2, pivot.z, move.z)
  ];
}

/**
 * Resolves a sketch plane reference to a concrete basis. This is the single
 * shared resolution path — the kernel adapter and the viewport must agree on
 * where a sketch plane sits. Canonical refs carry a parametric offset, so the
 * caller supplies the evaluator; frame and face refs embed a fully resolved
 * frame snapshot.
 */
export function frameForPlaneRef(
  ref: SketchPlaneRef,
  resolveOffset: (value: ParamValue) => number
): PlaneBasis {
  if (ref.type === 'canonical') {
    const base = canonicalPlaneBasis(ref.plane, ref.basisRevision);
    const offset = resolveOffset(ref.offset);
    return {
      origin: vec(
        base.origin.x + base.normal.x * offset,
        base.origin.y + base.normal.y * offset,
        base.origin.z + base.normal.z * offset
      ),
      u: base.u,
      v: base.v,
      normal: base.normal
    };
  }
  if (ref.type === 'datum') {
    // A datum resolves once, at its own history position, in the exact
    // build; nothing here can re-derive it without that context.
    throw new Error(
      'A datum-attached plane resolves in the exact build, not from its reference alone.'
    );
  }
  const frame = ref.frame;
  return {
    origin: vec(frame.origin.x, frame.origin.y, frame.origin.z),
    u: vec(frame.xAxis.x, frame.xAxis.y, frame.xAxis.z),
    v: vec(frame.yAxis.x, frame.yAxis.y, frame.yAxis.z),
    normal: vec(frame.zAxis.x, frame.zAxis.y, frame.zAxis.z)
  };
}

export function rectangleProfile(
  width: number,
  height: number,
  centerX = 0,
  centerY = 0
): Vec2[] {
  requirePositive(width, 'Rectangle width');
  requirePositive(height, 'Rectangle height');
  const x = width / 2;
  const y = height / 2;
  return [
    { x: centerX - x, y: centerY - y },
    { x: centerX + x, y: centerY - y },
    { x: centerX + x, y: centerY + y },
    { x: centerX - x, y: centerY + y }
  ];
}

export function circleProfile(
  radius: number,
  centerX = 0,
  centerY = 0,
  segments = CIRCLE_SEGMENTS
): Vec2[] {
  requirePositive(radius, 'Circle radius');
  const n = clampSegments(segments, 8, 128);
  const points: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const angle = (i / n) * Math.PI * 2;
    points.push({
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius
    });
  }
  return points;
}

export function polygonProfile(
  sides: number,
  radius: number,
  centerX = 0,
  centerY = 0
): Vec2[] {
  requirePositive(radius, 'Polygon radius');
  const n = boundedPolygonSides(sides);
  const points: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    // Start at the top so flats sit symmetric about the vertical axis.
    const angle = (i / n) * Math.PI * 2 + Math.PI / 2;
    points.push({
      x: centerX + Math.cos(angle) * radius,
      y: centerY + Math.sin(angle) * radius
    });
  }
  return points;
}

// ---------------------------------------------------------------------------
// Mesh welding and inspection.
// ---------------------------------------------------------------------------

function weldKey(p: Vec3): string {
  const f = (value: number) =>
    String(Math.round(value / GEOMETRY_LINEAR_TOLERANCE));
  return `${f(p.x)},${f(p.y)},${f(p.z)}`;
}

export interface SolidValidation {
  closed: boolean;
  openEdgeCount: number;
  nonManifoldEdgeCount: number;
}

/** A closed mesh uses every undirected edge exactly twice, once per direction. */
export function validateSolid(solid: Solid): SolidValidation {
  const counts = new Map<string, { forward: number; backward: number }>();
  for (const face of solid.faces) {
    for (let i = 0; i < face.length; i++) {
      const a = face[i]!;
      const b = face[(i + 1) % face.length]!;
      if (a === b) {
        continue;
      }
      const key = a < b ? `${a}:${b}` : `${b}:${a}`;
      const entry = counts.get(key) ?? { forward: 0, backward: 0 };
      if (a < b) {
        entry.forward += 1;
      } else {
        entry.backward += 1;
      }
      counts.set(key, entry);
    }
  }
  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;
  for (const entry of counts.values()) {
    const total = entry.forward + entry.backward;
    if (total === 2 && entry.forward === 1 && entry.backward === 1) {
      continue;
    }
    if (total < 2) {
      openEdgeCount += 1;
    } else {
      nonManifoldEdgeCount += 1;
    }
  }
  return {
    closed: openEdgeCount === 0 && nonManifoldEdgeCount === 0,
    openEdgeCount,
    nonManifoldEdgeCount
  };
}

/** Signed enclosed volume; negative means the mesh is wound inside-out. */
export function solidVolume(solid: Solid): number {
  let volume = 0;
  for (const face of solid.faces) {
    const origin = solid.vertices[face[0]!]!;
    for (let i = 1; i < face.length - 1; i++) {
      const b = solid.vertices[face[i]!]!;
      const c = solid.vertices[face[i + 1]!]!;
      volume += dotProduct(origin, crossProduct(b, c)) / 6;
    }
  }
  return volume;
}

/** Welds raw triangle soup (e.g. an imported STL mesh) into shared vertices. */
export function solidFromTriangles(
  vertices: number[],
  indices: number[]
): Solid {
  const points: Vec3[] = [];
  const lookup = new Map<string, number>();
  const remap: number[] = [];
  for (let i = 0; i < vertices.length; i += 3) {
    const p = vec(vertices[i]!, vertices[i + 1]!, vertices[i + 2]!);
    const key = weldKey(p);
    let index = lookup.get(key);
    if (index === undefined) {
      index = points.push(p) - 1;
      lookup.set(key, index);
    }
    remap.push(index);
  }
  const faces: number[][] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const a = remap[indices[i]!]!;
    const b = remap[indices[i + 1]!]!;
    const c = remap[indices[i + 2]!]!;
    if (a !== b && b !== c && c !== a) {
      faces.push([a, b, c]);
    }
  }
  return { vertices: points, faces };
}
