import {
  MAX_SKETCH_ARC_SWEEP_DEGREES,
  MAX_SKETCH_POLYGON_SIDES,
  canonicalBoundaryProvenance,
  isSketchBoundaryEntityId,
  makeSketchCompositeBoundaryToken,
  makeSketchPrimitiveBoundaryToken,
  parseSketchBoundaryToken,
  textSketchBudgetError,
  type BoundaryProvenance,
  type ParamValue,
  type SketchObjectData
} from '@openzcad/shared';
import { geometryTolerance } from './tolerance';
import {
  ellipseAreaTerm,
  ellipseDerivatives,
  ellipsePoint,
  isFullEllipse,
  resolveEllipseGeometry,
  resolveSplineGeometry,
  reverseSpline,
  splineAreaTerm,
  splineBreakpoints,
  splineDerivatives,
  splineDomain,
  splinePoint,
  splineSecondDerivativeBound,
  splineSelfIntersection,
  splineSubcurve,
  type EllipseGeometry,
  type SplineGeometry
} from './sketch-curves';
// Value import, and deliberately one-way: `text/sketchProfiles` imports only
// *types* from this module, so there is no runtime cycle. It also avoids
// `text/loader`, which is the sole `opentype.js` import site — computing
// sketch regions must not drag a font parser into the bundle.
import { textSketchProfiles } from './text/sketchProfiles';

/**
 * Planar region detection for sketches.
 *
 * Sketch objects are resolved to primitive curves (segments and arcs), split
 * at their mutual intersections, and stitched into a half-edge planar
 * arrangement. Tracing the arrangement yields every closed region the curves
 * bound — including regions with holes (the ring between concentric circles)
 * and regions created by open curves cutting through closed ones (the two
 * pieces of a circle split by a chord). The viewport uses the sampled
 * polylines for hover fills and picking; the kernel adapters rebuild the same
 * loops as exact wires.
 */

export interface Vec2Like {
  x: number;
  y: number;
}

/**
 * The interior control points of a non-rational bezier: exactly one for a
 * quadratic, exactly two for a cubic.
 *
 * A tuple union rather than `Vec2Like[]` on purpose. Degree is not a free
 * parameter here — `bezierSignedAreaTerm`, `bezierPointAt` and the kernel
 * adapter's `bezierNurbsParams` each re-derive it from the array length, and
 * before this was a tuple they disagreed about the out-of-range cases (crash,
 * silent truncation to cubic, and a thrown error respectively). The compiler
 * now rejects those inputs at the single construction site instead.
 */
export type BezierControlPoints =
  readonly [Vec2Like] | readonly [Vec2Like, Vec2Like];

export type RegionCurve = (
  | { kind: 'line'; a: Vec2Like; b: Vec2Like; sourceObjectId: string }
  | {
      kind: 'arc';
      center: Vec2Like;
      radius: number;
      /** Radians. The loop travels from startAngle to endAngle; ccw says in which direction. */
      startAngle: number;
      endAngle: number;
      ccw: boolean;
      sourceObjectId: string;
    }
  | {
      /**
       * A non-rational bezier. Glyph outlines are quadratic (TrueType) or
       * cubic (PostScript) beziers and are kept exact all the way to the
       * kernel — see `docs/plans/text-feature-plan.md`, design decision 4.
       * Nothing in the half-edge arrangement produces one; they only reach
       * here through the text fast path.
       */
      kind: 'bezier';
      a: Vec2Like;
      b: Vec2Like;
      /** Interior control points: one for a quadratic, two for a cubic. */
      controls: BezierControlPoints;
      sourceObjectId: string;
    }
  | {
      /**
       * A piece of an I01 ellipse (or the whole of one). Same conventions as
       * `arc`: the loop travels from `startParam` to `endParam` (radians of
       * the ellipse parameter, not polar angles), counter-clockwise in the
       * parameter when `ccw`.
       */
      kind: 'ellipse';
      center: Vec2Like;
      radiusX: number;
      radiusY: number;
      /** Radians from the sketch x axis to the ellipse's own x axis. */
      rotation: number;
      startParam: number;
      endParam: number;
      ccw: boolean;
      sourceObjectId: string;
    }
  | {
      /**
       * A piece of an I01 spline as an exact clamped B-spline, already
       * oriented in the loop's direction: it starts at `a` (its first control
       * point) and ends at `b` (its last), over the parameter range
       * `[knots[0], knots[knots.length - 1]]`.
       */
      kind: 'spline';
      a: Vec2Like;
      b: Vec2Like;
      degree: number;
      knots: number[];
      controls: Vec2Like[];
      sourceObjectId: string;
    }
) & { boundaryToken?: string };

export type EllipseRegionCurve = Extract<RegionCurve, { kind: 'ellipse' }>;
export type SplineRegionCurve = Extract<RegionCurve, { kind: 'spline' }>;

export type BezierRegionCurve = Extract<RegionCurve, { kind: 'bezier' }>;

export interface RegionLoop {
  curves: RegionCurve[];
  /** Sampled closed boundary (first point is not repeated at the end). */
  polyline: Vec2Like[];
}

export interface SketchProfileDiagnostic {
  code:
    | 'construction-excluded'
    | 'duplicate-entity'
    | 'overlapping-segments'
    | 'self-intersection'
    | 'degenerate-entity'
    | 'open-endpoint'
    | 'gap-within-tolerance'
    | 'unresolved-parameter'
    /** An object that carries its own outlines could not produce them. */
    | 'unresolved-outline';
  severity: 'info' | 'warning' | 'error';
  message: string;
  sourceEntityIds: string[];
  points: Vec2Like[];
}

export interface SketchProfile {
  /**
   * Stable identity for an unchanged bounded cell. It is derived from the
   * canonical source entities, loop topology, and exact boundary signature;
   * it never depends on array order, tessellation indices, or render objects.
   */
  profileId: string;
  /**
   * FNV-1a hash of the region's quantized boundary geometry, independent of
   * object order and loop traversal direction. Stable across rebuilds while
   * the boundary geometry is unchanged; any curve edit changes it, and
   * consumers fall back to samplePoint + area matching.
   */
  regionFingerprint: number;
  /** Canonical ids of every sketch entity contributing boundary geometry. */
  sourceEntityIds: string[];
  outer: RegionLoop;
  /** Complete ordered authored boundaries; absent for primitive-only profiles. */
  sourceBoundaryLoops?: BoundaryProvenance;
  holes: RegionLoop[];
  /** Positive signed area of the bounded cell after subtracting holes. */
  signedArea: number;
  area: number;
  centroid: Vec2Like;
  boundingBox: { min: Vec2Like; max: Vec2Like };
  validity: 'valid';
  diagnostics: SketchProfileDiagnostic[];
  /** A point strictly inside the region (outside all holes). */
  samplePoint: Vec2Like;
  /**
   * Present only on profiles supplied by an object that carries its own
   * outlines — today text, and only text. Absent means the profile came out
   * of the half-edge arrangement.
   *
   * Two consumers depend on it. Resolution: an outline profile is matched by
   * entity id (`SketchEntityProfileReference`), never by geometry, so the
   * tolerant area + sample-point tier must skip it or a broken hand-drawn
   * reference could silently land on a glyph. Build: `fidelity` says whether
   * the loops are the authored curves or a polyline approximation of them, so
   * the adapter can report a faceted result instead of shipping it silently.
   */
  outline?: {
    /**
     * `'flattened'` means the loops are line segments approximating curves
     * that the font actually draws as beziers — glyphs resolved through the
     * overlap union come back this way, because the union works on polygons.
     * Those walls extrude faceted and export faceted.
     */
    fidelity: 'exact' | 'flattened';
  };
}

/** Backward-compatible name retained for kernel and command consumers. */
export type SketchRegion = SketchProfile;

export interface SketchProfileAnalysis {
  profiles: SketchProfile[];
  diagnostics: SketchProfileDiagnostic[];
  /** Model-unit tolerance used for this regeneration. */
  tolerance: number;
  /** Largest resolved local-coordinate span or radius. */
  modelScale: number;
}

export interface SketchRegionObject {
  id: string;
  data: SketchObjectData;
}

/**
 * Supplies profiles for sketch objects the planar arrangement cannot derive.
 *
 * Today that is text, and only text. Glyph outlines need parsed font data,
 * which is fetched asynchronously; this analyzer is synchronous and pure, so
 * the font-backed expansion is injected by the caller rather than reached from
 * in here. Returning `null` (or omitting the source) means the object
 * contributes no profiles — it never falls back to the arrangement, which
 * would be the O(n²) path the text plan exists to avoid.
 */
export type SketchProfileSource = (
  object: SketchRegionObject,
  resolve: (value: ParamValue) => number
) => SketchProfile[] | null;

export interface SketchProfileAnalysisOptions {
  profileSource?: SketchProfileSource;
  /** Explicit legacy-promotion aliases, validated before curve expansion. */
  promotionBoundaryTokens?: ReadonlyMap<string, string>;
}

// ---------------------------------------------------------------------------
// Primitive curves
// ---------------------------------------------------------------------------

interface SegCurve {
  kind: 'seg';
  ax: number;
  ay: number;
  bx: number;
  by: number;
  sourceObjectId: string;
}

interface ArcCurve {
  kind: 'arc';
  cx: number;
  cy: number;
  r: number;
  /** Start angle in radians. */
  a0: number;
  /** CCW sweep in radians; 2π for a full circle. */
  sweep: number;
  sourceObjectId: string;
}

/** An I01 ellipse; positions are parameter offsets from `ellipse.start`. */
interface EllCurve {
  kind: 'ell';
  ellipse: EllipseGeometry;
  /** Same as `ellipse.sweep`: 2π for a full ellipse. */
  sweep: number;
  sourceObjectId: string;
}

/** An I01 spline; positions are its own parameter in `[t0, t1]`. */
interface SplCurve {
  kind: 'spl';
  spline: SplineGeometry;
  t0: number;
  t1: number;
  sourceObjectId: string;
}

type Curve = (SegCurve | ArcCurve | EllCurve | SplCurve) & {
  boundaryToken?: string;
};
type ParamCurve = EllCurve | SplCurve;

const TWO_PI = Math.PI * 2;
/** Samples for a full circle when producing polylines. */
const CIRCLE_POLYLINE_SEGMENTS = 64;
/** Chord deviation a sampled bezier may keep, as a fraction of its extent. */
const BEZIER_SAMPLE_RATIO = 1 / 400;
/** Ceiling on the sampled-polyline cost of a single bezier. */
const MAX_BEZIER_POLYLINE_SEGMENTS = 32;
/** Fingerprints are identity hints, not geometric comparisons. */
const FINGERPRINT_QUANTUM = 1e-6;

export function boundedPolygonSides(value: number): number {
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 3 ||
    value > MAX_SKETCH_POLYGON_SIDES
  ) {
    throw new Error(
      `Polygon sides must be an integer from 3 to ${MAX_SKETCH_POLYGON_SIDES}.`
    );
  }
  return value;
}

export function boundedArcSweepDegrees(start: number, end: number): number {
  const delta = end - start;
  if (
    !Number.isFinite(delta) ||
    delta === 0 ||
    Math.abs(delta) > MAX_SKETCH_ARC_SWEEP_DEGREES
  ) {
    throw new Error(
      `Arc sweep must be non-zero and at most ${MAX_SKETCH_ARC_SWEEP_DEGREES} degrees.`
    );
  }
  const sweep = delta < 0 ? delta + MAX_SKETCH_ARC_SWEEP_DEGREES : delta;
  if (sweep <= 0) {
    throw new Error('Arc sweep must be non-zero.');
  }
  return sweep;
}

function normalizeAngle(angle: number): number {
  const wrapped = angle % TWO_PI;
  return wrapped < 0 ? wrapped + TWO_PI : wrapped;
}

function closedPolyCurves(
  points: Vec2Like[],
  sourceObjectId: string,
  topologyKind: 'rectangle' | 'regular-polygon'
): Curve[] {
  const curves: Curve[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    curves.push({
      kind: 'seg',
      ax: a.x,
      ay: a.y,
      bx: b.x,
      by: b.y,
      sourceObjectId,
      ...(isSketchBoundaryEntityId(sourceObjectId)
        ? {
            boundaryToken: makeSketchCompositeBoundaryToken(
              sourceObjectId,
              { kind: topologyKind, version: 1, count: points.length },
              i
            )
          }
        : {})
    });
  }
  return curves;
}

function curvesForObject(
  object: SketchRegionObject,
  resolve: (value: ParamValue) => number
): Curve[] {
  const data = object.data;
  switch (data.objectKind) {
    case 'line': {
      return [
        {
          kind: 'seg',
          ax: resolve(data.x1),
          ay: resolve(data.y1),
          bx: resolve(data.x2),
          by: resolve(data.y2),
          sourceObjectId: object.id
        }
      ];
    }
    case 'rectangle': {
      const width = resolve(data.width);
      const height = resolve(data.height);
      const cx = resolve(data.centerX);
      const cy = resolve(data.centerY);
      const x = width / 2;
      const y = height / 2;
      return closedPolyCurves(
        [
          { x: cx - x, y: cy - y },
          { x: cx + x, y: cy - y },
          { x: cx + x, y: cy + y },
          { x: cx - x, y: cy + y }
        ],
        object.id,
        'rectangle'
      );
    }
    case 'polygon': {
      const sides = boundedPolygonSides(resolve(data.sides));
      const radius = resolve(data.radius);
      const cx = resolve(data.centerX);
      const cy = resolve(data.centerY);
      const points: Vec2Like[] = [];
      for (let i = 0; i < sides; i += 1) {
        // Same top-first orientation as polygonProfile.
        const angle = (i / sides) * TWO_PI + Math.PI / 2;
        points.push({
          x: cx + Math.cos(angle) * radius,
          y: cy + Math.sin(angle) * radius
        });
      }
      return closedPolyCurves(points, object.id, 'regular-polygon');
    }
    case 'circle': {
      return [
        {
          kind: 'arc',
          cx: resolve(data.centerX),
          cy: resolve(data.centerY),
          r: resolve(data.radius),
          a0: 0,
          sweep: TWO_PI,
          sourceObjectId: object.id
        }
      ];
    }
    case 'arc': {
      const startDegrees = resolve(data.startAngleDeg);
      const endDegrees = resolve(data.endAngleDeg);
      const start = (startDegrees * Math.PI) / 180;
      const sweep =
        (boundedArcSweepDegrees(startDegrees, endDegrees) * Math.PI) / 180;
      return [
        {
          kind: 'arc',
          cx: resolve(data.centerX),
          cy: resolve(data.centerY),
          r: resolve(data.radius),
          a0: normalizeAngle(start),
          sweep,
          sourceObjectId: object.id
        }
      ];
    }
    case 'ellipse': {
      const ellipse = resolveEllipseGeometry(data, resolve);
      return [
        {
          kind: 'ell',
          ellipse,
          sweep: ellipse.sweep,
          sourceObjectId: object.id
        }
      ];
    }
    case 'spline': {
      const spline = resolveSplineGeometry(data, resolve);
      const [t0, t1] = splineDomain(spline);
      return [{ kind: 'spl', spline, t0, t1, sourceObjectId: object.id }];
    }
    case 'text': {
      // Text never enters the half-edge arrangement. A word is thousands of
      // curves and this pipeline is quadratic in curve count in several
      // places; fonts also already encode which contour is an outer boundary
      // and which is a counter, so the arrangement has nothing to discover.
      // Text profiles arrive fully formed through `profileSource` instead
      // (`docs/plans/text-feature-plan.md`, design decision 4).
      return [];
    }
    case 'point':
      // I01: a sketch point is a position, not a curve; it bounds nothing.
      return [];
  }
}

function curveEndpoints(curve: Curve): Vec2Like[] {
  if (curve.kind === 'seg') {
    return [
      { x: curve.ax, y: curve.ay },
      { x: curve.bx, y: curve.by }
    ];
  }
  if (curve.kind === 'ell' || curve.kind === 'spl') {
    if (curveClosed(curve)) {
      return [];
    }
    const [from, to] = curveRange(curve);
    return [curveAt(curve, from), curveAt(curve, to)];
  }
  if (Math.abs(curve.sweep - TWO_PI) <= 1e-9) {
    return [];
  }
  return [arcPoint(curve, 0), arcPoint(curve, curve.sweep)];
}

function modelScaleFor(curves: Curve[]): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let largestRadius = 0;
  for (const curve of curves) {
    if (curve.kind === 'seg') {
      minX = Math.min(minX, curve.ax, curve.bx);
      minY = Math.min(minY, curve.ay, curve.by);
      maxX = Math.max(maxX, curve.ax, curve.bx);
      maxY = Math.max(maxY, curve.ay, curve.by);
    } else if (curve.kind === 'ell') {
      const reach = Math.max(curve.ellipse.radiusX, curve.ellipse.radiusY);
      minX = Math.min(minX, curve.ellipse.center.x - reach);
      minY = Math.min(minY, curve.ellipse.center.y - reach);
      maxX = Math.max(maxX, curve.ellipse.center.x + reach);
      maxY = Math.max(maxY, curve.ellipse.center.y + reach);
      largestRadius = Math.max(largestRadius, reach);
    } else if (curve.kind === 'spl') {
      // The control polygon's hull contains the curve.
      for (const control of curve.spline.controls) {
        minX = Math.min(minX, control.x);
        minY = Math.min(minY, control.y);
        maxX = Math.max(maxX, control.x);
        maxY = Math.max(maxY, control.y);
      }
    } else {
      minX = Math.min(minX, curve.cx - curve.r);
      minY = Math.min(minY, curve.cy - curve.r);
      maxX = Math.max(maxX, curve.cx + curve.r);
      maxY = Math.max(maxY, curve.cy + curve.r);
      largestRadius = Math.max(largestRadius, Math.abs(curve.r));
    }
  }
  const span =
    Number.isFinite(minX) && Number.isFinite(minY)
      ? Math.max(maxX - minX, maxY - minY)
      : 0;
  return Math.max(span, largestRadius, 1);
}

function toleranceKey(point: Vec2Like, tolerance: number): string {
  return `${Math.round(point.x / tolerance)},${Math.round(point.y / tolerance)}`;
}

function undirectedSegmentKey(curve: SegCurve, tolerance: number): string {
  const a = toleranceKey({ x: curve.ax, y: curve.ay }, tolerance);
  const b = toleranceKey({ x: curve.bx, y: curve.by }, tolerance);
  return a <= b ? `L:${a}:${b}` : `L:${b}:${a}`;
}

function primitiveCurveKey(curve: Curve, tolerance: number): string {
  if (curve.kind === 'seg') {
    return undirectedSegmentKey(curve, tolerance);
  }
  if (curve.kind === 'ell' && isFullEllipse(curve.ellipse)) {
    // A full ellipse is the same curve whatever its parameter origin or
    // which radius is named first: key its centre, axes and axis direction.
    const { radiusX, radiusY, rotation } = curve.ellipse;
    const major = Math.max(radiusX, radiusY);
    const minor = Math.min(radiusX, radiusY);
    const axis =
      ((((radiusX >= radiusY ? rotation : rotation + Math.PI / 2) % Math.PI) +
        Math.PI) %
        Math.PI) /
      1e-9;
    return [
      'E',
      toleranceKey(curve.ellipse.center, tolerance),
      Math.round(major / tolerance),
      Math.round(minor / tolerance),
      Math.abs(major - minor) <= tolerance ? 0 : Math.round(axis)
    ].join(':');
  }
  if (curve.kind === 'ell' || curve.kind === 'spl') {
    // Direction-agnostic samples: the same curve drawn either way collides.
    const [from, to] = curveRange(curve);
    const samples = [0, 0.25, 0.5, 0.75, 1].map((fraction) =>
      toleranceKey(curveAt(curve, from + (to - from) * fraction), tolerance)
    );
    const forward = samples.join(':');
    const backward = [...samples].reverse().join(':');
    return `P:${forward <= backward ? forward : backward}`;
  }
  const start = toleranceKey(arcPoint(curve, 0), tolerance);
  const end = toleranceKey(arcPoint(curve, curve.sweep), tolerance);
  const ends = start <= end ? `${start}:${end}` : `${end}:${start}`;
  const midpoint = toleranceKey(arcPoint(curve, curve.sweep / 2), tolerance);
  return [
    'A',
    toleranceKey({ x: curve.cx, y: curve.cy }, tolerance),
    Math.round(curve.r / tolerance),
    Math.round(curve.sweep / 1e-9),
    ends,
    midpoint
  ].join(':');
}

function collinearOverlap(
  a: SegCurve,
  b: SegCurve,
  tolerance: number
): boolean {
  const adx = a.bx - a.ax;
  const ady = a.by - a.ay;
  const bdx = b.bx - b.ax;
  const bdy = b.by - b.ay;
  const lengthA = Math.hypot(adx, ady);
  const lengthB = Math.hypot(bdx, bdy);
  if (lengthA <= tolerance || lengthB <= tolerance) {
    return false;
  }
  // Judged against the longer segment's line (equal lengths: the one with
  // the smaller coordinates), so the verdict is the same whichever segment
  // is passed first. Overlaps are split and merged, so an order-dependent
  // verdict would give a sketch a different arrangement in another order.
  const coordinates = (seg: SegCurve) => [seg.ax, seg.ay, seg.bx, seg.by];
  const aFirst =
    lengthA !== lengthB
      ? lengthA > lengthB
      : (() => {
          const left = coordinates(a);
          const right = coordinates(b);
          const index = left.findIndex((value, at) => value !== right[at]);
          return index < 0 || left[index]! < right[index]!;
        })();
  // Both directions must agree too: a short segment crossing the other at a
  // steep angle can keep both its ends within the tolerance of the line.
  // The cross product and the longer length are symmetric in a and b.
  if (
    Math.abs(adx * bdy - ady * bdx) >
    tolerance * Math.max(lengthA, lengthB)
  ) {
    return false;
  }
  const reference = aFirst ? a : b;
  const other = aFirst ? b : a;
  const length = aFirst ? lengthA : lengthB;
  const ux = (reference.bx - reference.ax) / length;
  const uy = (reference.by - reference.ay) / length;
  const offsetOf = (x: number, y: number): number =>
    Math.abs((x - reference.ax) * uy - (y - reference.ay) * ux);
  if (
    offsetOf(other.ax, other.ay) > tolerance ||
    offsetOf(other.bx, other.by) > tolerance
  ) {
    return false;
  }
  const along = (x: number, y: number): number =>
    (x - reference.ax) * ux + (y - reference.ay) * uy;
  const start = along(other.ax, other.ay);
  const end = along(other.bx, other.by);
  return (
    Math.min(length, Math.max(start, end)) - Math.max(0, Math.min(start, end)) >
    tolerance
  );
}

/**
 * Whether `candidate` should stand for a stretch of boundary that `current`
 * also covers: the smaller source id wins, then the smaller boundary token,
 * so coincident geometry resolves the same way whatever the object order.
 */
function preferredSource(
  candidate: { sourceObjectId: string; boundaryToken?: string },
  current: { sourceObjectId: string; boundaryToken?: string }
): boolean {
  if (candidate.sourceObjectId !== current.sourceObjectId) {
    return candidate.sourceObjectId < current.sourceObjectId;
  }
  return (candidate.boundaryToken ?? '') < (current.boundaryToken ?? '');
}

/**
 * Where each segment must be cut so that the stretch it shares with an
 * overlapping collinear segment becomes a piece of its own: the other
 * segment's endpoints, projected onto it. Endpoints outside the segment (or
 * at its ends) are dropped by `splitPositions`.
 */
function collinearOverlapCuts(
  a: SegCurve,
  b: SegCurve
): { onA: number[]; onB: number[] } {
  const parameterOn = (seg: SegCurve, x: number, y: number): number => {
    const dx = seg.bx - seg.ax;
    const dy = seg.by - seg.ay;
    return ((x - seg.ax) * dx + (y - seg.ay) * dy) / (dx * dx + dy * dy);
  };
  return {
    onA: [parameterOn(a, b.ax, b.ay), parameterOn(a, b.bx, b.by)],
    onB: [parameterOn(b, a.ax, a.ay), parameterOn(b, a.bx, a.by)]
  };
}

interface ResolvedSketchCurves {
  curves: Curve[];
  diagnostics: SketchProfileDiagnostic[];
  invalidEntityIds: Set<string>;
  tolerance: number;
  modelScale: number;
}

function resolveSketchCurves(
  objects: SketchRegionObject[],
  resolve: (value: ParamValue) => number,
  requestedTolerance?: number,
  promotionBoundaryTokens?: ReadonlyMap<string, string>
): ResolvedSketchCurves {
  const rawCurves: Curve[] = [];
  const diagnostics: SketchProfileDiagnostic[] = [];
  const invalidEntityIds = new Set<string>();
  for (const object of objects) {
    if (object.data.construction === true) {
      diagnostics.push({
        code: 'construction-excluded',
        severity: 'info',
        message: 'Construction geometry is excluded from profile boundaries.',
        sourceEntityIds: [object.id],
        points: []
      });
      continue;
    }
    try {
      const curves = curvesForObject(object, resolve);
      if (
        isSketchBoundaryEntityId(object.id) &&
        object.data.objectKind !== 'rectangle' &&
        object.data.objectKind !== 'polygon' &&
        object.data.objectKind !== 'text' &&
        object.data.objectKind !== 'point'
      )
        for (const curve of curves)
          curve.boundaryToken = makeSketchPrimitiveBoundaryToken(
            object.id,
            object.data.objectKind
          );
      const alias = promotionBoundaryTokens?.get(object.id);
      if (alias !== undefined)
        for (const curve of curves) curve.boundaryToken = alias;
      rawCurves.push(...curves);
    } catch {
      invalidEntityIds.add(object.id);
      diagnostics.push({
        code: 'unresolved-parameter',
        severity: 'error',
        message: 'A sketch entity has an unresolved dimension.',
        sourceEntityIds: [object.id],
        points: []
      });
    }
  }

  const modelScale = modelScaleFor(rawCurves);
  const tolerance = Math.max(
    requestedTolerance ?? geometryTolerance(modelScale),
    Number.EPSILON * modelScale * 16
  );
  const curves: Curve[] = [];
  // Keys bucket candidates. An analytic key (segment, arc, full ellipse) is
  // exact; a sampled one (spline, elliptical arc) is confirmed against the
  // whole curve before anything is called a duplicate.
  const byGeometry = new Map<string, Curve[]>();
  for (const curve of rawCurves) {
    const endpoints = curveEndpoints(curve);
    const degenerate =
      curve.kind === 'seg'
        ? Math.hypot(curve.bx - curve.ax, curve.by - curve.ay) <= tolerance
        : curve.kind === 'ell'
          ? Math.min(curve.ellipse.radiusX, curve.ellipse.radiusY) <=
              tolerance || curve.sweep <= 1e-9
          : curve.kind === 'spl'
            ? splineExtent(curve.spline) <= tolerance
            : !Number.isFinite(curve.r) ||
              curve.r <= tolerance ||
              curve.sweep <= 1e-9;
    if (degenerate) {
      invalidEntityIds.add(curve.sourceObjectId);
      diagnostics.push({
        code: 'degenerate-entity',
        severity: 'error',
        message: 'A zero-length or zero-radius entity cannot bound a profile.',
        sourceEntityIds: [curve.sourceObjectId],
        points: endpoints
      });
      continue;
    }
    const key = primitiveCurveKey(curve, tolerance);
    const bucket = byGeometry.get(key) ?? [];
    const existing = bucket.find(
      (candidate) =>
        !key.startsWith('P:') || curvesCoincide(candidate, curve, tolerance)
    );
    if (existing) {
      // One copy bounds the profile; the other adds nothing. The kept copy
      // is the canonical (smallest) source id, so the result does not
      // depend on object order.
      if (preferredSource(curve, existing)) {
        curves[curves.indexOf(existing)] = curve;
        bucket[bucket.indexOf(existing)] = curve;
      }
      diagnostics.push({
        code: 'duplicate-entity',
        severity: 'warning',
        message:
          'Duplicate sketch entities overlap exactly; one copy bounds the profile.',
        sourceEntityIds: [existing.sourceObjectId, curve.sourceObjectId].sort(),
        points: endpoints
      });
      continue;
    }
    byGeometry.set(key, [...bucket, curve]);
    curves.push(curve);
  }

  // Overlapping collinear segments are split where they overlap and the
  // shared stretch becomes a single boundary edge (see `buildSubCurves` and
  // the edge merge in `extractSketchProfiles`). The diagnostic stays so
  // editing tools can still tell a new line landed on an existing one.
  const overlapPartners = new Map<Curve, SegCurve[]>();
  for (let left = 0; left < curves.length; left += 1) {
    const a = curves[left]!;
    if (a.kind !== 'seg') {
      continue;
    }
    for (let right = left + 1; right < curves.length; right += 1) {
      const b = curves[right]!;
      if (
        b.kind !== 'seg' ||
        a.sourceObjectId === b.sourceObjectId ||
        !collinearOverlap(a, b, tolerance)
      ) {
        continue;
      }
      overlapPartners.set(a, [...(overlapPartners.get(a) ?? []), b]);
      overlapPartners.set(b, [...(overlapPartners.get(b) ?? []), a]);
      diagnostics.push({
        code: 'overlapping-segments',
        severity: 'warning',
        message:
          'Overlapping collinear segments are merged into one boundary edge.',
        sourceEntityIds: [a.sourceObjectId, b.sourceObjectId].sort(),
        points: curveEndpoints(a)
      });
    }
  }

  for (let left = 0; left < curves.length; left += 1) {
    const a = curves[left]!;
    if (a.kind !== 'seg') {
      continue;
    }
    for (let right = left + 1; right < curves.length; right += 1) {
      const b = curves[right]!;
      if (b.kind !== 'seg' || a.sourceObjectId !== b.sourceObjectId) {
        continue;
      }
      const hit = segSegIntersections(a, b, tolerance)[0];
      const lengthA = Math.hypot(a.bx - a.ax, a.by - a.ay);
      const lengthB = Math.hypot(b.bx - b.ax, b.by - b.ay);
      const interior =
        hit &&
        hit.ta > tolerance / lengthA &&
        hit.ta < 1 - tolerance / lengthA &&
        hit.tb > tolerance / lengthB &&
        hit.tb < 1 - tolerance / lengthB;
      if (!interior) {
        continue;
      }
      const point = segPoint(a, hit.ta);
      invalidEntityIds.add(a.sourceObjectId);
      diagnostics.push({
        code: 'self-intersection',
        severity: 'error',
        message: 'A self-intersecting sketch entity cannot bound a profile.',
        sourceEntityIds: [a.sourceObjectId],
        points: [point]
      });
    }
  }

  for (const curve of curves) {
    if (curve.kind !== 'spl' || invalidEntityIds.has(curve.sourceObjectId)) {
      continue;
    }
    const crossing = splineSelfIntersection(curve.spline, tolerance);
    if (!crossing) {
      continue;
    }
    invalidEntityIds.add(curve.sourceObjectId);
    diagnostics.push({
      code: 'self-intersection',
      severity: 'error',
      message: 'A self-intersecting sketch entity cannot bound a profile.',
      sourceEntityIds: [curve.sourceObjectId],
      points: [crossing]
    });
  }

  const endpoints = curves.flatMap((curve) =>
    curveEndpoints(curve).map((point) => ({
      point,
      curve,
      sourceObjectId: curve.sourceObjectId
    }))
  );
  // An end inside a stretch it shares with an overlapping segment is joined
  // there once the overlap is merged: it is not open.
  const onOverlapPartner = (endpoint: (typeof endpoints)[number]): boolean =>
    (overlapPartners.get(endpoint.curve) ?? []).some(
      (partner) =>
        pointSegmentDistance(
          endpoint.point,
          { x: partner.ax, y: partner.ay },
          { x: partner.bx, y: partner.by }
        ) <= tolerance
    );
  const endpointDegrees = endpoints.map(
    (endpoint, index) =>
      endpoints.filter(
        (candidate, candidateIndex) =>
          candidateIndex !== index &&
          Math.hypot(
            candidate.point.x - endpoint.point.x,
            candidate.point.y - endpoint.point.y
          ) <= tolerance
      ).length
  );
  endpoints.forEach((endpoint, index) => {
    if ((endpointDegrees[index] ?? 0) > 0 || onOverlapPartner(endpoint)) {
      return;
    }
    const near = endpoints.find((candidate, candidateIndex) => {
      if (candidateIndex === index) {
        return false;
      }
      const distance = Math.hypot(
        candidate.point.x - endpoint.point.x,
        candidate.point.y - endpoint.point.y
      );
      return distance > tolerance && distance <= tolerance * 4;
    });
    diagnostics.push({
      code: near ? 'gap-within-tolerance' : 'open-endpoint',
      severity: near ? 'warning' : 'info',
      message: near
        ? 'A small endpoint gap is close to, but outside, the healing tolerance.'
        : 'Open endpoint — close the boundary or use Thin Extrude.',
      sourceEntityIds: near
        ? [endpoint.sourceObjectId, near.sourceObjectId].sort()
        : [endpoint.sourceObjectId],
      points: near ? [endpoint.point, near.point] : [endpoint.point]
    });
  });

  return { curves, diagnostics, invalidEntityIds, tolerance, modelScale };
}

// ---------------------------------------------------------------------------
// Intersections
// ---------------------------------------------------------------------------

/** Split positions along a curve: segment parameter t in (0,1) or arc angle offset in (0,sweep). */
function segPoint(seg: SegCurve, t: number): Vec2Like {
  return {
    x: seg.ax + (seg.bx - seg.ax) * t,
    y: seg.ay + (seg.by - seg.ay) * t
  };
}

function arcPoint(arc: ArcCurve, offset: number): Vec2Like {
  const angle = arc.a0 + offset;
  return {
    x: arc.cx + Math.cos(angle) * arc.r,
    y: arc.cy + Math.sin(angle) * arc.r
  };
}

/** The position range of a curve: segment t, arc/ellipse offset, or spline parameter. */
function curveRange(curve: Curve): [number, number] {
  switch (curve.kind) {
    case 'seg':
      return [0, 1];
    case 'arc':
    case 'ell':
      return [0, curve.sweep];
    case 'spl':
      return [curve.t0, curve.t1];
  }
}

function curveClosed(curve: Curve): boolean {
  switch (curve.kind) {
    case 'seg':
      return false;
    case 'arc':
    case 'ell':
      return Math.abs(curve.sweep - TWO_PI) < 1e-9;
    case 'spl':
      return curve.spline.closed;
  }
}

function curveAt(curve: Curve, position: number): Vec2Like {
  switch (curve.kind) {
    case 'seg':
      return segPoint(curve, Math.min(position, 1));
    case 'arc':
      return arcPoint(curve, position);
    case 'ell':
      return ellipsePoint(curve.ellipse, curve.ellipse.start + position);
    case 'spl':
      return splinePoint(
        curve.spline,
        curve.spline.closed && position > curve.t1
          ? position - (curve.t1 - curve.t0)
          : position
      );
  }
}

function curveDerivatives(
  curve: Curve,
  position: number
): { d1: Vec2Like; d2: Vec2Like } {
  switch (curve.kind) {
    case 'seg':
      return {
        d1: { x: curve.bx - curve.ax, y: curve.by - curve.ay },
        d2: { x: 0, y: 0 }
      };
    case 'arc': {
      const angle = curve.a0 + position;
      return {
        d1: { x: -Math.sin(angle) * curve.r, y: Math.cos(angle) * curve.r },
        d2: { x: -Math.cos(angle) * curve.r, y: -Math.sin(angle) * curve.r }
      };
    }
    case 'ell':
      return ellipseDerivatives(curve.ellipse, curve.ellipse.start + position);
    case 'spl':
      return splineDerivatives(
        curve.spline,
        curve.spline.closed && position > curve.t1
          ? position - (curve.t1 - curve.t0)
          : position
      );
  }
}

function splineExtent(spline: SplineGeometry): number {
  let extent = 0;
  const first = spline.controls[0]!;
  for (const control of spline.controls) {
    extent = Math.max(
      extent,
      Math.hypot(control.x - first.x, control.y - first.y)
    );
  }
  return extent;
}

/** Polyline samples of a curve with the position of each sample. */
function curveSamples(
  curve: Curve,
  density = 1
): { positions: number[]; points: Vec2Like[] } {
  const [from, to] = curveRange(curve);
  let steps: number;
  if (curve.kind === 'seg') {
    steps = 1;
  } else if (curve.kind === 'spl') {
    steps = Math.max(
      8,
      (splineBreakpoints(curve.spline).length - 1) * Math.ceil(24 * density)
    );
  } else {
    steps = Math.max(
      8,
      Math.ceil(
        ((to - from) / TWO_PI) * (curve.kind === 'ell' ? 128 : 64) * density
      )
    );
  }
  const positions: number[] = [];
  const points: Vec2Like[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const position = from + ((to - from) * index) / steps;
    positions.push(position);
    points.push(curveAt(curve, position));
  }
  return { positions, points };
}

/** Wraps a position on a closed curve back into its range; clamps otherwise. */
function settlePosition(curve: Curve, position: number): number {
  const [from, to] = curveRange(curve);
  if (curveClosed(curve)) {
    const period = to - from;
    const wrapped = (((position - from) % period) + period) % period;
    return from + wrapped;
  }
  return Math.min(Math.max(position, from), to);
}

/** Newton refinement of `A(s) = B(t)` from a seed; null when it misses. */
function refineCrossing(
  a: Curve,
  b: Curve,
  seedA: number,
  seedB: number,
  tolerance: number
): { pa: number; pb: number } | null {
  let s = seedA;
  let t = seedB;
  for (let iteration = 0; iteration < 32; iteration += 1) {
    const pa = curveAt(a, s);
    const pb = curveAt(b, t);
    const fx = pa.x - pb.x;
    const fy = pa.y - pb.y;
    if (Math.hypot(fx, fy) <= tolerance * 1e-3) {
      break;
    }
    const da = curveDerivatives(a, s).d1;
    const db = curveDerivatives(b, t).d1;
    // J = [da, -db]; solve J·[ds, dt] = -F.
    const det = da.x * -db.y - -db.x * da.y;
    if (Math.abs(det) < 1e-18) {
      break;
    }
    const ds = (-fx * -db.y - -db.x * -fy) / det;
    const dt = (da.x * -fy - -fx * da.y) / det;
    s = settlePosition(a, s + ds);
    t = settlePosition(b, t + dt);
    if (Math.abs(ds) + Math.abs(dt) < 1e-15) {
      break;
    }
  }
  const pa = curveAt(a, s);
  const pb = curveAt(b, t);
  return Math.hypot(pa.x - pb.x, pa.y - pb.y) <= tolerance
    ? { pa: s, pb: t }
    : null;
}

/** Closest position on `curve` to `point`, refined from the nearest sample. */
function projectOntoCurve(
  curve: Curve,
  samples: { positions: number[]; points: Vec2Like[] },
  point: Vec2Like
): { position: number; distance: number } {
  let best = 0;
  let bestDistance = Infinity;
  samples.points.forEach((sample, index) => {
    const distance = Math.hypot(sample.x - point.x, sample.y - point.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  });
  let position = samples.positions[best]!;
  for (let iteration = 0; iteration < 24; iteration += 1) {
    const at = curveAt(curve, position);
    const { d1, d2 } = curveDerivatives(curve, position);
    const ex = at.x - point.x;
    const ey = at.y - point.y;
    const gradient = ex * d1.x + ey * d1.y;
    const hessian = d1.x * d1.x + d1.y * d1.y + ex * d2.x + ey * d2.y;
    if (!(Math.abs(hessian) > 1e-300)) {
      break;
    }
    const next = settlePosition(curve, position - gradient / hessian);
    if (Math.abs(next - position) < 1e-15) {
      position = next;
      break;
    }
    position = next;
  }
  const at = curveAt(curve, position);
  return { position, distance: Math.hypot(at.x - point.x, at.y - point.y) };
}

/**
 * Whether two curves with the same sampled key are the same point set: the
 * same spline pieces forward or reversed, or failing that every point of a
 * dense sampling of each lying on the other. Five matching samples alone
 * are not enough — a spline with many control points can meet another at
 * all five and still part between them.
 */
function curvesCoincide(a: Curve, b: Curve, tolerance: number): boolean {
  if (a.kind === 'spl' && b.kind === 'spl') {
    const same = (left: SplineGeometry, right: SplineGeometry): boolean =>
      left.degree === right.degree &&
      left.knots.length === right.knots.length &&
      left.controls.every(
        (point, index) =>
          Math.hypot(
            point.x - right.controls[index]!.x,
            point.y - right.controls[index]!.y
          ) <= tolerance
      ) &&
      left.knots.every(
        (knot, index) => Math.abs(knot - right.knots[index]!) <= 1e-12
      );
    if (same(a.spline, b.spline) || same(a.spline, reverseSpline(b.spline))) {
      return true;
    }
  }
  const sa = curveSamples(a, 3);
  const sb = curveSamples(b, 3);
  const onOther = (
    samples: { points: Vec2Like[] },
    other: Curve,
    otherSamples: { positions: number[]; points: Vec2Like[] }
  ) =>
    samples.points.every(
      (point) =>
        projectOntoCurve(other, otherSamples, point).distance <= tolerance * 4
    );
  return onOther(sa, b, sb) && onOther(sb, a, sa);
}

/** An upper bound on |C''| along a curve, per unit of its own position. */
function curveSecondBound(curve: Curve): number {
  switch (curve.kind) {
    case 'seg':
      return 0;
    case 'arc':
      return curve.r;
    case 'ell':
      return Math.max(curve.ellipse.radiusX, curve.ellipse.radiusY);
    case 'spl':
      return splineSecondDerivativeBound(curve.spline);
  }
}

function pointSegmentDistance(
  point: Vec2Like,
  a: Vec2Like,
  b: Vec2Like
): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSquared = dx * dx + dy * dy;
  const t =
    lengthSquared > 0
      ? Math.min(
          Math.max(
            ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared,
            0
          ),
          1
        )
      : 0;
  return Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t));
}

/** Shortest distance between two segments; zero when they cross. */
function chordDistance(
  a0: Vec2Like,
  a1: Vec2Like,
  b0: Vec2Like,
  b1: Vec2Like
): number {
  const orient = (p: Vec2Like, q: Vec2Like, r: Vec2Like) =>
    (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  const d1 = orient(a0, a1, b0);
  const d2 = orient(a0, a1, b1);
  const d3 = orient(b0, b1, a0);
  const d4 = orient(b0, b1, a1);
  if (d1 * d2 < 0 && d3 * d4 < 0) {
    return 0;
  }
  return Math.min(
    pointSegmentDistance(a0, b0, b1),
    pointSegmentDistance(a1, b0, b1),
    pointSegmentDistance(b0, a0, a1),
    pointSegmentDistance(b1, a0, a1)
  );
}

/** Work cap for one pair's subdivision; far above any real sketch. */
const SUBDIVISION_BUDGET = 200_000;

/**
 * Newton seeds for every transverse crossing of two curves, by recursive
 * subdivision rather than a fixed sampling. A piece over `[t0, t1]` lies
 * within `(t1 − t0)² / 8 · max|C''|` of its chord, so a piece's chord box
 * grown by that bound contains it: pairs whose grown boxes miss are pruned,
 * and the rest split, the less straight one first, until both chords are
 * within the tolerance of their curves. Only then are the chords crossed.
 * Two crossings between the same pair of sample points are therefore both
 * found, which a polyline of fixed chords can miss entirely.
 */
function subdivisionSeeds(
  a: Curve,
  b: Curve,
  tolerance: number
): { pa: number; pb: number }[] {
  interface Piece {
    t0: number;
    t1: number;
    p0: Vec2Like;
    p1: Vec2Like;
    /** How far the curve may stray from the chord. */
    bound: number;
  }
  const piece = (curve: Curve, m: number, t0: number, t1: number): Piece => ({
    t0,
    t1,
    p0: curveAt(curve, t0),
    p1: curveAt(curve, t1),
    bound: ((t1 - t0) * (t1 - t0) * m) / 8
  });
  const ma = curveSecondBound(a);
  const mb = curveSecondBound(b);
  const [a0, a1] = curveRange(a);
  const [b0, b1] = curveRange(b);
  const flat = Math.max(tolerance, 1e-12);
  const seeds: { pa: number; pb: number }[] = [];
  const stack: [Piece, Piece, number][] = [
    [piece(a, ma, a0, a1), piece(b, mb, b0, b1), 0]
  ];
  let budget = SUBDIVISION_BUDGET;
  while (stack.length > 0 && budget > 0) {
    budget -= 1;
    const [pa, pb, depth] = stack.pop()!;
    const growA = pa.bound + tolerance;
    const growB = pb.bound + tolerance;
    // Each piece lies within its bound of its chord, so chords farther
    // apart than both bounds together cannot meet. A box test alone keeps
    // every piece inside a long slanted line's box, however far it is from
    // the line itself.
    if (chordDistance(pa.p0, pa.p1, pb.p0, pb.p1) > growA + growB) {
      continue;
    }
    if ((pa.bound <= flat && pb.bound <= flat) || depth >= 60) {
      const rx = pa.p1.x - pa.p0.x;
      const ry = pa.p1.y - pa.p0.y;
      const qx = pb.p1.x - pb.p0.x;
      const qy = pb.p1.y - pb.p0.y;
      const denominator = rx * qy - ry * qx;
      if (Math.abs(denominator) < 1e-300) {
        continue;
      }
      const wx = pb.p0.x - pa.p0.x;
      const wy = pb.p0.y - pa.p0.y;
      const r = (wx * qy - wy * qx) / denominator;
      const q = (wx * ry - wy * rx) / denominator;
      const lengthA = Math.hypot(rx, ry) || 1;
      const lengthB = Math.hypot(qx, qy) || 1;
      const slackA = tolerance / lengthA;
      const slackB = tolerance / lengthB;
      if (r >= -slackA && r <= 1 + slackA && q >= -slackB && q <= 1 + slackB) {
        seeds.push({
          pa: pa.t0 + (pa.t1 - pa.t0) * Math.min(Math.max(r, 0), 1),
          pb: pb.t0 + (pb.t1 - pb.t0) * Math.min(Math.max(q, 0), 1)
        });
      }
      continue;
    }
    if (pa.bound >= pb.bound) {
      const middle = (pa.t0 + pa.t1) / 2;
      stack.push(
        [piece(a, ma, pa.t0, middle), pb, depth + 1],
        [piece(a, ma, middle, pa.t1), pb, depth + 1]
      );
    } else {
      const middle = (pb.t0 + pb.t1) / 2;
      stack.push(
        [pa, piece(b, mb, pb.t0, middle), depth + 1],
        [pa, piece(b, mb, middle, pb.t1), depth + 1]
      );
    }
  }
  return seeds;
}

/**
 * Crossings of two curves when either is an I01 ellipse or spline. Neither
 * has a closed-form intersection with every other kind, so this seeds
 * Newton from an exhaustive subdivision of both (`subdivisionSeeds`), and
 * also projects each curve's endpoints onto the other so a T-junction or a
 * shared endpoint is found whatever the chords do. A tangential touch that
 * never crosses is not detected — draw a line to the tangent point instead.
 */
function numericIntersections(
  a: Curve,
  b: Curve,
  tolerance: number
): { pa: number; pb: number }[] {
  const sa = curveSamples(a);
  const sb = curveSamples(b);
  const hits: { pa: number; pb: number; point: Vec2Like }[] = [];
  const record = (hit: { pa: number; pb: number } | null): void => {
    if (!hit) {
      return;
    }
    const point = curveAt(a, hit.pa);
    if (
      hits.some(
        (existing) =>
          Math.hypot(existing.point.x - point.x, existing.point.y - point.y) <=
          tolerance * 4
      )
    ) {
      return;
    }
    hits.push({ ...hit, point });
  };
  for (const seed of subdivisionSeeds(a, b, tolerance)) {
    record(refineCrossing(a, b, seed.pa, seed.pb, tolerance));
  }
  for (const [curve, samples, other, otherSamples, swap] of [
    [a, sa, b, sb, false],
    [b, sb, a, sa, true]
  ] as const) {
    if (curveClosed(curve)) {
      continue;
    }
    const [from, to] = curveRange(curve);
    for (const position of [from, to]) {
      const point = curveAt(curve, position);
      const projected = projectOntoCurve(other, otherSamples, point);
      if (projected.distance <= tolerance) {
        record(
          swap
            ? { pa: projected.position, pb: position }
            : { pa: position, pb: projected.position }
        );
      }
    }
    void samples;
  }
  return hits.map(({ pa, pb }) => ({ pa, pb }));
}

function segSegIntersections(
  a: SegCurve,
  b: SegCurve,
  tolerance: number
): { ta: number; tb: number }[] {
  const rx = a.bx - a.ax;
  const ry = a.by - a.ay;
  const sx = b.bx - b.ax;
  const sy = b.by - b.ay;
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < tolerance * tolerance) {
    // Parallel (collinear overlap is not resolved in v1).
    return [];
  }
  const qpx = b.ax - a.ax;
  const qpy = b.ay - a.ay;
  const ta = (qpx * sy - qpy * sx) / denominator;
  const tb = (qpx * ry - qpy * rx) / denominator;
  const slack = tolerance;
  const lenA = Math.hypot(rx, ry) || 1;
  const lenB = Math.hypot(sx, sy) || 1;
  if (
    ta < -slack / lenA ||
    ta > 1 + slack / lenA ||
    tb < -slack / lenB ||
    tb > 1 + slack / lenB
  ) {
    return [];
  }
  return [
    { ta: Math.min(Math.max(ta, 0), 1), tb: Math.min(Math.max(tb, 0), 1) }
  ];
}

/** Angle offsets (relative to arc.a0, within [0, sweep]) where the arc meets the full line through the segment. */
function arcOffsetsOnArc(arc: ArcCurve, angle: number): number | null {
  const offset = normalizeAngle(angle - arc.a0);
  if (offset <= arc.sweep + 1e-9) {
    return Math.min(offset, arc.sweep);
  }
  // Endpoints may re-wrap on to the arc within tolerance.
  if (offset - TWO_PI >= -1e-9) {
    return 0;
  }
  return null;
}

function segArcIntersections(
  seg: SegCurve,
  arc: ArcCurve,
  tolerance: number
): { tSeg: number; arcOffset: number }[] {
  const dx = seg.bx - seg.ax;
  const dy = seg.by - seg.ay;
  const fx = seg.ax - arc.cx;
  const fy = seg.ay - arc.cy;
  const a = dx * dx + dy * dy;
  if (a < tolerance * tolerance) {
    return [];
  }
  const b = 2 * (fx * dx + fy * dy);
  const c = fx * fx + fy * fy - arc.r * arc.r;
  const discriminant = b * b - 4 * a * c;
  if (discriminant < 0) {
    return [];
  }
  const root = Math.sqrt(Math.max(discriminant, 0));
  const results: { tSeg: number; arcOffset: number }[] = [];
  const length = Math.sqrt(a);
  for (const t of discriminant === 0
    ? [-b / (2 * a)]
    : [(-b - root) / (2 * a), (-b + root) / (2 * a)]) {
    if (t < -tolerance / length || t > 1 + tolerance / length) {
      continue;
    }
    const clamped = Math.min(Math.max(t, 0), 1);
    const point = segPoint(seg, clamped);
    const angle = Math.atan2(point.y - arc.cy, point.x - arc.cx);
    const offset = arcOffsetsOnArc(arc, angle);
    if (offset !== null) {
      results.push({ tSeg: clamped, arcOffset: offset });
    }
  }
  return results;
}

function arcArcIntersections(
  a: ArcCurve,
  b: ArcCurve,
  tolerance: number
): { offsetA: number; offsetB: number }[] {
  const dx = b.cx - a.cx;
  const dy = b.cy - a.cy;
  const distance = Math.hypot(dx, dy);
  if (distance < tolerance) {
    // Concentric: either disjoint or identical radius (overlap unsupported).
    return [];
  }
  if (
    distance > a.r + b.r + tolerance ||
    distance < Math.abs(a.r - b.r) - tolerance
  ) {
    return [];
  }
  const along = (distance * distance + a.r * a.r - b.r * b.r) / (2 * distance);
  const perpSquared = a.r * a.r - along * along;
  const perp = Math.sqrt(Math.max(perpSquared, 0));
  const baseX = a.cx + (dx / distance) * along;
  const baseY = a.cy + (dy / distance) * along;
  const offsets: { offsetA: number; offsetB: number }[] = [];
  const candidates =
    perp < tolerance
      ? [{ x: baseX, y: baseY }]
      : [
          {
            x: baseX + (-dy / distance) * perp,
            y: baseY + (dx / distance) * perp
          },
          {
            x: baseX - (-dy / distance) * perp,
            y: baseY - (dx / distance) * perp
          }
        ];
  for (const point of candidates) {
    const offsetA = arcOffsetsOnArc(
      a,
      Math.atan2(point.y - a.cy, point.x - a.cx)
    );
    const offsetB = arcOffsetsOnArc(
      b,
      Math.atan2(point.y - b.cy, point.x - b.cx)
    );
    if (offsetA !== null && offsetB !== null) {
      offsets.push({ offsetA, offsetB });
    }
  }
  return offsets;
}

// ---------------------------------------------------------------------------
// Arrangement
// ---------------------------------------------------------------------------

interface SubCurve {
  curve: Curve;
  /** Segment t range or arc offset range of the piece. */
  from: number;
  to: number;
  start: Vec2Like;
  end: Vec2Like;
}

interface HalfEdge {
  id: number;
  twin: number;
  origin: number;
  target: number;
  sub: SubCurve;
  /** True when the half-edge travels the sub-curve from `from` to `to`. */
  forward: boolean;
  departAngle: number;
  departCurvature: number;
  next: number;
  visited: boolean;
}

interface NodeRecord {
  outgoing: number[];
}

function splitPositions(
  curve: Curve,
  cuts: number[],
  /** Shortest piece kept, as a fraction of the curve's range. */
  minimumFraction = 1e-9
): SubCurve[] {
  const [begin, end] = curveRange(curve);
  const period = end - begin;
  const closed = curveClosed(curve);
  let settled = cuts.map((cut) => Math.min(Math.max(cut, begin), end));
  if (curve.kind === 'spl' && closed && settled.length > 0) {
    // A spline piece is extracted by knot insertion inside the domain, so
    // no piece may run across the seam: cut there too, and read a cut at
    // the domain's end as the seam itself.
    settled = [
      begin,
      ...settled.map((cut) => (cut >= end - 1e-9 * period ? begin : cut))
    ];
  }
  const sorted = [...new Set(settled)]
    .filter((cut) =>
      closed
        ? true
        : cut > begin + minimumFraction * period &&
          cut < end - minimumFraction * period
    )
    .sort((left, right) => left - right);
  const bounds: number[] = closed
    ? sorted.length > 0
      ? [...sorted, sorted[0]! + period]
      : [begin, end]
    : [begin, ...sorted, end];
  const pieces: SubCurve[] = [];
  for (let i = 0; i + 1 < bounds.length; i += 1) {
    const from = bounds[i]!;
    const to = bounds[i + 1]!;
    if (to - from < minimumFraction * Math.max(period, 1e-300)) {
      continue;
    }
    pieces.push({
      curve,
      from,
      to,
      start: curveAt(curve, from),
      end: curveAt(curve, to)
    });
  }
  return pieces;
}

function buildSubCurves(curves: Curve[], tolerance: number): SubCurve[] {
  const cuts: number[][] = curves.map(() => []);
  const overlapping = new Set<number>();
  for (let i = 0; i < curves.length; i += 1) {
    for (let j = i + 1; j < curves.length; j += 1) {
      const a = curves[i]!;
      const b = curves[j]!;
      if (a.kind === 'seg' && b.kind === 'seg') {
        if (
          a.sourceObjectId !== b.sourceObjectId &&
          collinearOverlap(a, b, tolerance)
        ) {
          const { onA, onB } = collinearOverlapCuts(a, b);
          cuts[i]!.push(...onA);
          cuts[j]!.push(...onB);
          overlapping.add(i);
          overlapping.add(j);
          continue;
        }
        for (const hit of segSegIntersections(a, b, tolerance)) {
          cuts[i]!.push(hit.ta);
          cuts[j]!.push(hit.tb);
        }
      } else if (a.kind === 'seg' && b.kind === 'arc') {
        for (const hit of segArcIntersections(a, b, tolerance)) {
          cuts[i]!.push(hit.tSeg);
          cuts[j]!.push(hit.arcOffset);
        }
      } else if (a.kind === 'arc' && b.kind === 'seg') {
        for (const hit of segArcIntersections(b, a, tolerance)) {
          cuts[i]!.push(hit.arcOffset);
          cuts[j]!.push(hit.tSeg);
        }
      } else if (a.kind === 'arc' && b.kind === 'arc') {
        for (const hit of arcArcIntersections(a, b, tolerance)) {
          cuts[i]!.push(hit.offsetA);
          cuts[j]!.push(hit.offsetB);
        }
      } else {
        for (const hit of numericIntersections(a, b, tolerance)) {
          cuts[i]!.push(hit.pa);
          cuts[j]!.push(hit.pb);
        }
      }
    }
  }
  // The 1e-9 parameter cutoff is wider than the node-merge tolerance on a
  // segment longer than about a metre, so it could swallow the cut that ends
  // a short overlap and leave its two ends on separate nodes. On an
  // overlapping segment, keep any cut the node merge can tell apart; a piece
  // shorter than that merges into one node and is dropped as a sliver.
  const mergeTolerance = Math.max(tolerance, 1e-7);
  return curves.flatMap((curve, index) =>
    splitPositions(
      curve,
      cuts[index]!,
      curve.kind === 'seg' && overlapping.has(index)
        ? Math.min(
            1e-9,
            mergeTolerance /
              2 /
              Math.hypot(curve.bx - curve.ax, curve.by - curve.ay)
          )
        : undefined
    )
  );
}

function departure(
  sub: SubCurve,
  forward: boolean
): { angle: number; curvature: number } {
  if (sub.curve.kind === 'seg') {
    const dx = forward
      ? sub.curve.bx - sub.curve.ax
      : sub.curve.ax - sub.curve.bx;
    const dy = forward
      ? sub.curve.by - sub.curve.ay
      : sub.curve.ay - sub.curve.by;
    return { angle: Math.atan2(dy, dx), curvature: 0 };
  }
  if (sub.curve.kind === 'ell' || sub.curve.kind === 'spl') {
    return paramDeparture(sub.curve, sub, forward);
  }
  const arc = sub.curve;
  if (forward) {
    // Traveling CCW: tangent leads the radius by 90°, curving left.
    const angle = arc.a0 + sub.from + Math.PI / 2;
    return {
      angle: Math.atan2(Math.sin(angle), Math.cos(angle)),
      curvature: 1 / arc.r
    };
  }
  const angle = arc.a0 + sub.to - Math.PI / 2;
  return {
    angle: Math.atan2(Math.sin(angle), Math.cos(angle)),
    curvature: -1 / arc.r
  };
}

function paramDeparture(
  curve: ParamCurve,
  sub: SubCurve,
  forward: boolean
): { angle: number; curvature: number } {
  const position = forward ? sub.from : sub.to;
  let { d1, d2 } = curveDerivatives(curve, position);
  let speed = Math.hypot(d1.x, d1.y);
  if (speed < 1e-12) {
    // A stationary point (a spline cusp): step inside the piece and read
    // the direction from there.
    const inside = forward
      ? sub.from + (sub.to - sub.from) * 1e-6
      : sub.to - (sub.to - sub.from) * 1e-6;
    ({ d1, d2 } = curveDerivatives(curve, inside));
    speed = Math.hypot(d1.x, d1.y) || 1;
  }
  const sign = forward ? 1 : -1;
  const curvature = (d1.x * d2.y - d1.y * d2.x) / (speed * speed * speed);
  return {
    angle: Math.atan2(sign * d1.y, sign * d1.x),
    curvature: sign * curvature
  };
}

function sampleSub(sub: SubCurve): Vec2Like[] {
  if (sub.curve.kind === 'seg') {
    return [sub.start, sub.end];
  }
  if (sub.curve.kind === 'ell' || sub.curve.kind === 'spl') {
    const [from, to] = curveRange(sub.curve);
    const fraction = (sub.to - sub.from) / (to - from);
    const steps =
      sub.curve.kind === 'ell'
        ? Math.max(2, Math.ceil(fraction * CIRCLE_POLYLINE_SEGMENTS))
        : Math.max(
            4,
            Math.ceil(
              fraction * (splineBreakpoints(sub.curve.spline).length - 1) * 12
            )
          );
    const points: Vec2Like[] = [sub.start];
    for (let i = 1; i < steps; i += 1) {
      points.push(
        curveAt(sub.curve, sub.from + ((sub.to - sub.from) * i) / steps)
      );
    }
    points.push(sub.end);
    return points;
  }
  const arc = sub.curve;
  const span = sub.to - sub.from;
  const steps = Math.max(
    2,
    Math.ceil((span / TWO_PI) * CIRCLE_POLYLINE_SEGMENTS)
  );
  const points: Vec2Like[] = [];
  for (let i = 0; i <= steps; i += 1) {
    points.push(arcPoint(arc, sub.from + (span * i) / steps));
  }
  return points;
}

function pointInPolyline(point: Vec2Like, polyline: Vec2Like[]): boolean {
  let inside = false;
  for (let i = 0, j = polyline.length - 1; i < polyline.length; j = i, i += 1) {
    const a = polyline[i]!;
    const b = polyline[j]!;
    if (
      a.y > point.y !== b.y > point.y &&
      point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

function distanceToPolyline(point: Vec2Like, polyline: Vec2Like[]): number {
  let best = Infinity;
  for (let i = 0; i < polyline.length; i += 1) {
    const a = polyline[i]!;
    const b = polyline[(i + 1) % polyline.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSquared = dx * dx + dy * dy;
    const t =
      lengthSquared > 0
        ? Math.min(
            Math.max(
              ((point.x - a.x) * dx + (point.y - a.y) * dy) / lengthSquared,
              0
            ),
            1
          )
        : 0;
    best = Math.min(
      best,
      Math.hypot(point.x - (a.x + dx * t), point.y - (a.y + dy * t))
    );
  }
  return best;
}

interface TracedLoop {
  halfEdges: HalfEdge[];
  polyline: Vec2Like[];
  area: number;
}

/**
 * Exact signed loop area: shoelace over the sub-curve chords plus the
 * circular-segment correction for each arc piece. Polyline areas drift by
 * ~(2π/n)²/6 per circle, which is enough to break the ±1% area matching used
 * for extrude re-resolution; this stays exact regardless of sampling.
 */
function loopExactArea(loopEdges: HalfEdge[]): number {
  let area = 0;
  for (const edge of loopEdges) {
    const curve = edge.sub.curve;
    if (curve.kind === 'ell' || curve.kind === 'spl') {
      const term =
        curve.kind === 'ell'
          ? ellipseAreaTerm(
              curve.ellipse,
              curve.ellipse.start + edge.sub.from,
              curve.ellipse.start + edge.sub.to
            )
          : splineAreaTerm(curve.spline, edge.sub.from, edge.sub.to);
      area += edge.forward ? term : -term;
      continue;
    }
    const start = edge.forward ? edge.sub.start : edge.sub.end;
    const end = edge.forward ? edge.sub.end : edge.sub.start;
    area += (start.x * end.y - end.x * start.y) / 2;
    if (edge.sub.curve.kind === 'arc') {
      const sweep = edge.sub.to - edge.sub.from;
      const signedSweep = edge.forward ? sweep : -sweep;
      area +=
        ((edge.sub.curve.r * edge.sub.curve.r) / 2) *
        (signedSweep - Math.sin(signedSweep));
    }
  }
  return area;
}

// ---------------------------------------------------------------------------
// Fingerprint
// ---------------------------------------------------------------------------

function quantize(value: number): number {
  const quantized =
    Math.round(value / FINGERPRINT_QUANTUM) * FINGERPRINT_QUANTUM;
  // Avoid -0 producing a different string than 0.
  return Object.is(quantized, -0) ? 0 : Number(quantized.toFixed(6));
}

function curveSignature(curve: RegionCurve): string {
  if (curve.kind === 'line') {
    const forward = [
      quantize(curve.a.x),
      quantize(curve.a.y),
      quantize(curve.b.x),
      quantize(curve.b.y)
    ];
    const backward = [forward[2], forward[3], forward[0], forward[1]];
    const canonical =
      forward.join(',') <= backward.join(',') ? forward : backward;
    return `L${canonical.join(',')}`;
  }
  if (curve.kind === 'bezier') {
    // Direction-canonical like the line case: the same bezier traced either
    // way must sign identically, or `mergeAdjacentProfiles` would fail to
    // cancel a shared boundary piece.
    const points = [curve.a, ...curve.controls, curve.b];
    const forward = points.flatMap((point) => [
      quantize(point.x),
      quantize(point.y)
    ]);
    const backward = [...points]
      .reverse()
      .flatMap((point) => [quantize(point.x), quantize(point.y)]);
    const canonical =
      forward.join(',') <= backward.join(',') ? forward : backward;
    return `B${curve.controls.length + 1},${canonical.join(',')}`;
  }
  if (curve.kind === 'spline') {
    // Direction-canonical: the reversed piece has reversed control points
    // and reflected knots, so compare normalized knot spacing with them.
    const [k0, k1] = [curve.knots[0]!, curve.knots[curve.knots.length - 1]!];
    const span = k1 - k0 || 1;
    const forward = [
      ...curve.knots.map((knot) => quantize((knot - k0) / span)),
      ...curve.controls.flatMap((point) => [
        quantize(point.x),
        quantize(point.y)
      ])
    ];
    const reversed = reverseSpline({
      degree: curve.degree,
      knots: curve.knots,
      controls: curve.controls,
      closed: false
    });
    const backward = [
      ...reversed.knots.map((knot) => quantize((knot - k0) / span)),
      ...reversed.controls.flatMap((point) => [
        quantize(point.x),
        quantize(point.y)
      ])
    ];
    const canonical =
      forward.join(',') <= backward.join(',') ? forward : backward;
    return `S${curve.degree},${canonical.join(',')}`;
  }
  if (curve.kind === 'ellipse') {
    const major = Math.max(curve.radiusX, curve.radiusY);
    const minor = Math.min(curve.radiusX, curve.radiusY);
    const axis =
      (((curve.radiusX >= curve.radiusY
        ? curve.rotation
        : curve.rotation + Math.PI / 2) %
        Math.PI) +
        Math.PI) %
      Math.PI;
    const base = `${quantize(curve.center.x)},${quantize(curve.center.y)},${quantize(major)},${quantize(minor)},${quantize(major - minor < 1e-9 ? 0 : axis)}`;
    const sweep = ellipseRegionSweep(curve);
    if (Math.abs(Math.abs(sweep) - TWO_PI) < 1e-9) {
      return `EC${base}`;
    }
    const geometry = ellipseGeometryOf(curve);
    const pointKey = (point: Vec2Like): string =>
      `${quantize(point.x)},${quantize(point.y)}`;
    const ends = [
      pointKey(ellipsePoint(geometry, curve.startParam)),
      pointKey(ellipsePoint(geometry, curve.endParam))
    ].sort();
    const middle = pointKey(
      ellipsePoint(geometry, curve.startParam + sweep / 2)
    );
    return `E${base},${ends.join(',')},${middle}`;
  }
  const forwardSweep = normalizeAngle(curve.endAngle - curve.startAngle);
  const span = curve.ccw
    ? forwardSweep || TWO_PI
    : TWO_PI - forwardSweep || TWO_PI;
  const isFullCircle = Math.abs(span - TWO_PI) < 1e-9;
  const base = `${quantize(curve.center.x)},${quantize(curve.center.y)},${quantize(curve.radius)}`;
  if (isFullCircle) {
    return `C${base}`;
  }
  const angles = [
    quantize(normalizeAngle(curve.startAngle)),
    quantize(normalizeAngle(curve.endAngle))
  ].sort((a, b) => a - b);
  const signedSpan = curve.ccw ? span : -span;
  const midpoint = quantize(normalizeAngle(curve.startAngle + signedSpan / 2));
  return `A${base},${angles.join(',')},${quantize(span)},${midpoint}`;
}

function loopSignature(loop: RegionLoop): string {
  return loop.curves.map(curveSignature).sort().join('|');
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  const result = hash >>> 0;
  return result === 0 ? 1 : result;
}

function fnv1a64(text: string): string {
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= BigInt(text.charCodeAt(index));
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, '0');
}

export function regionFingerprintOf(
  outer: RegionLoop,
  holes: RegionLoop[]
): number {
  const holeSignatures = holes.map(loopSignature).sort();
  return fnv1a([loopSignature(outer), ...holeSignatures].join('#'));
}

function profileIdOf(
  outer: RegionLoop,
  holes: RegionLoop[],
  fingerprint: number
): string {
  const topologyOf = (loop: RegionLoop): string =>
    loop.curves
      .map(
        (curve) =>
          `${curve.sourceObjectId}:${curve.kind}:${curveSignature(curve)}`
      )
      .sort()
      .join('|');
  const topology = [
    topologyOf(outer),
    ...holes.map(topologyOf).sort(),
    String(fingerprint)
  ].join('#');
  return `profile_${fnv1a64(topology)}`;
}

/**
 * Every canonical boundary-piece signature a profile carries, outer and holes.
 *
 * Exported so callers can bucket profiles by shared signature in a single
 * pass rather than comparing every pair with `profilesShareBoundary`, which
 * rebuilds one profile's whole signature set per comparison. Text puts one
 * profile per glyph region into that set — none of which can ever share a
 * boundary — so the pairwise sweep was quadratic overhead that grew with the
 * length of the string.
 */
export function profileBoundarySignatures(profile: SketchProfile): string[] {
  return [profile.outer, ...profile.holes].flatMap((loop) =>
    loop.curves.map(curveSignature)
  );
}

/** True when two bounded cells share an exact arrangement boundary piece. */
export function profilesShareBoundary(
  left: SketchProfile,
  right: SketchProfile
): boolean {
  const signatures = new Set(
    [left.outer, ...left.holes].flatMap((loop) =>
      loop.curves.map(curveSignature)
    )
  );
  return [right.outer, ...right.holes].some((loop) =>
    loop.curves.some((curve) => signatures.has(curveSignature(curve)))
  );
}

function ellipseGeometryOf(curve: EllipseRegionCurve): EllipseGeometry {
  return {
    center: curve.center,
    radiusX: curve.radiusX,
    radiusY: curve.radiusY,
    rotation: curve.rotation,
    start: 0,
    sweep: TWO_PI
  };
}

/** Signed parameter sweep of an ellipse piece in its loop's direction. */
export function ellipseRegionSweep(curve: EllipseRegionCurve): number {
  const forward = normalizeAngle(curve.endParam - curve.startParam);
  return curve.ccw ? forward || TWO_PI : forward - TWO_PI || -TWO_PI;
}

function regionCurveStart(curve: RegionCurve): Vec2Like {
  // Endpoints are returned by reference, never recomputed: the whole text
  // pipeline depends on adjacent segments sharing one point object so the
  // doubles `makeWire` welds are bit-identical on both sides of a joint.
  if (
    curve.kind === 'line' ||
    curve.kind === 'bezier' ||
    curve.kind === 'spline'
  ) {
    return curve.a;
  }
  if (curve.kind === 'ellipse') {
    return ellipsePoint(ellipseGeometryOf(curve), curve.startParam);
  }
  return {
    x: curve.center.x + Math.cos(curve.startAngle) * curve.radius,
    y: curve.center.y + Math.sin(curve.startAngle) * curve.radius
  };
}

function regionCurveEnd(curve: RegionCurve): Vec2Like {
  if (
    curve.kind === 'line' ||
    curve.kind === 'bezier' ||
    curve.kind === 'spline'
  ) {
    return curve.b;
  }
  if (curve.kind === 'ellipse') {
    return ellipsePoint(ellipseGeometryOf(curve), curve.endParam);
  }
  return {
    x: curve.center.x + Math.cos(curve.endAngle) * curve.radius,
    y: curve.center.y + Math.sin(curve.endAngle) * curve.radius
  };
}

function reverseRegionCurve(curve: RegionCurve): RegionCurve {
  if (curve.kind === 'line') {
    return { ...curve, a: curve.b, b: curve.a };
  }
  if (curve.kind === 'bezier') {
    // Written out rather than `[...controls].reverse()`: `reverse()` widens a
    // tuple back to an array, which is exactly the invariant this type exists
    // to keep.
    const controls: BezierControlPoints =
      curve.controls.length === 1
        ? [curve.controls[0]]
        : [curve.controls[1], curve.controls[0]];
    return { ...curve, a: curve.b, b: curve.a, controls };
  }
  if (curve.kind === 'spline') {
    const reversed = reverseSpline({
      degree: curve.degree,
      knots: curve.knots,
      controls: curve.controls,
      closed: false
    });
    return {
      ...curve,
      a: curve.b,
      b: curve.a,
      knots: reversed.knots,
      controls: reversed.controls
    };
  }
  if (curve.kind === 'ellipse') {
    return {
      ...curve,
      startParam: curve.endParam,
      endParam: curve.startParam,
      ccw: !curve.ccw
    };
  }
  return {
    ...curve,
    startAngle: curve.endAngle,
    endAngle: curve.startAngle,
    ccw: !curve.ccw
  };
}

function regionCurveSweep(
  curve: Extract<RegionCurve, { kind: 'arc' }>
): number {
  const forward = normalizeAngle(curve.endAngle - curve.startAngle);
  return curve.ccw ? forward || TWO_PI : forward - TWO_PI || -TWO_PI;
}

/**
 * Bernstein evaluation of a non-rational bezier of degree 1–3. Kept explicit
 * rather than de Casteljau so the endpoint values at t = 0 and t = 1 are the
 * control points themselves, bit for bit.
 */
function bezierPointAt(curve: BezierRegionCurve, t: number): Vec2Like {
  const u = 1 - t;
  const p0 = curve.a;
  if (curve.controls.length === 1) {
    const p1 = curve.controls[0];
    const p2 = curve.b;
    return {
      x: u * u * p0.x + 2 * u * t * p1.x + t * t * p2.x,
      y: u * u * p0.y + 2 * u * t * p1.y + t * t * p2.y
    };
  }
  const [p1, p2] = curve.controls;
  const p3 = curve.b;
  return {
    x:
      u * u * u * p0.x +
      3 * u * u * t * p1.x +
      3 * u * t * t * p2.x +
      t * t * t * p3.x,
    y:
      u * u * u * p0.y +
      3 * u * u * t * p1.y +
      3 * u * t * t * p2.y +
      t * t * t * p3.y
  };
}

/**
 * Samples needed to keep a bezier's chord deviation under
 * `BEZIER_SAMPLE_RATIO` of its own control-polygon extent. Scale-relative so
 * a 3 mm glyph and a 300 mm one sample alike, and deterministic — the count
 * is a pure function of the control points.
 */
function bezierSampleCount(curve: BezierRegionCurve): number {
  const points = [curve.a, ...curve.controls, curve.b];
  let deviation = 0;
  const dx = curve.b.x - curve.a.x;
  const dy = curve.b.y - curve.a.y;
  const chord = Math.hypot(dx, dy);
  for (const control of curve.controls) {
    deviation = Math.max(
      deviation,
      chord > 0
        ? Math.abs(
            (control.x - curve.a.x) * dy - (control.y - curve.a.y) * dx
          ) / chord
        : Math.hypot(control.x - curve.a.x, control.y - curve.a.y)
    );
  }
  let extent = 0;
  for (const point of points) {
    extent = Math.max(
      extent,
      Math.hypot(point.x - curve.a.x, point.y - curve.a.y)
    );
  }
  if (extent === 0) {
    return 1;
  }
  // Chord error of an n-segment subdivision falls off as 1/n²; solving
  // deviation / n² ≤ ratio · extent gives the count below.
  const target = Math.sqrt(deviation / (BEZIER_SAMPLE_RATIO * extent));
  return Math.min(
    MAX_BEZIER_POLYLINE_SEGMENTS,
    Math.max(2, Math.ceil(Number.isFinite(target) ? target : 2))
  );
}

function sampleRegionCurve(curve: RegionCurve): Vec2Like[] {
  if (curve.kind === 'line') {
    return [curve.a, curve.b];
  }
  if (curve.kind === 'bezier') {
    const steps = bezierSampleCount(curve);
    const samples: Vec2Like[] = [curve.a];
    for (let index = 1; index < steps; index += 1) {
      samples.push(bezierPointAt(curve, index / steps));
    }
    // The shared endpoint object, not a re-evaluation at t = 1.
    samples.push(curve.b);
    return samples;
  }
  if (curve.kind === 'spline') {
    const spline: SplineGeometry = {
      degree: curve.degree,
      knots: curve.knots,
      controls: curve.controls,
      closed: false
    };
    const [from, to] = splineDomain(spline);
    const steps = Math.max(4, (splineBreakpoints(spline).length - 1) * 12);
    const samples: Vec2Like[] = [curve.a];
    for (let index = 1; index < steps; index += 1) {
      samples.push(splinePoint(spline, from + ((to - from) * index) / steps));
    }
    samples.push(curve.b);
    return samples;
  }
  if (curve.kind === 'ellipse') {
    const sweep = ellipseRegionSweep(curve);
    const steps = Math.max(
      2,
      Math.ceil((Math.abs(sweep) / TWO_PI) * CIRCLE_POLYLINE_SEGMENTS)
    );
    const geometry = ellipseGeometryOf(curve);
    return Array.from({ length: steps + 1 }, (_, index) =>
      ellipsePoint(geometry, curve.startParam + (sweep * index) / steps)
    );
  }
  const sweep = regionCurveSweep(curve);
  const steps = Math.max(
    2,
    Math.ceil((Math.abs(sweep) / TWO_PI) * CIRCLE_POLYLINE_SEGMENTS)
  );
  return Array.from({ length: steps + 1 }, (_, index) => {
    const angle = curve.startAngle + (sweep * index) / steps;
    return {
      x: curve.center.x + Math.cos(angle) * curve.radius,
      y: curve.center.y + Math.sin(angle) * curve.radius
    };
  });
}

/**
 * `∫₀¹ (x y' − y x') dt` for one bezier — twice its Green's-theorem area
 * contribution. Both coordinates are cubic polynomials, so the integrand is
 * degree 4 and integrates exactly. This is the same integral
 * `text/loops.ts` computes; it is duplicated rather than imported so
 * `regions.ts` keeps no runtime dependency on the text module's internals.
 */
function bezierSignedAreaTerm(curve: BezierRegionCurve): number {
  const controls = curve.controls;
  const coefficients = (axis: 'x' | 'y'): [number, number, number, number] => {
    const p0 = curve.a[axis];
    const p3 = curve.b[axis];
    if (controls.length === 1) {
      const c = controls[0][axis];
      return [p0, 2 * (c - p0), p0 - 2 * c + p3, 0];
    }
    const c1 = controls[0][axis];
    const c2 = controls[1][axis];
    return [
      p0,
      3 * (c1 - p0),
      3 * (p0 - 2 * c1 + c2),
      -p0 + 3 * c1 - 3 * c2 + p3
    ];
  };
  const x = coefficients('x');
  const y = coefficients('y');
  const dx = [x[1], 2 * x[2], 3 * x[3]];
  const dy = [y[1], 2 * y[2], 3 * y[3]];
  const integrand = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 4; i += 1) {
    for (let j = 0; j < 3; j += 1) {
      integrand[i + j] = integrand[i + j]! + (x[i]! * dy[j]! - y[i]! * dx[j]!);
    }
  }
  let total = 0;
  for (let k = 0; k < integrand.length; k += 1) {
    total += integrand[k]! / (k + 1);
  }
  return total;
}

function exactAreaForRegionCurves(curves: RegionCurve[]): number {
  let area = 0;
  for (const curve of curves) {
    if (curve.kind === 'bezier') {
      area += bezierSignedAreaTerm(curve) / 2;
      continue;
    }
    if (curve.kind === 'spline') {
      area += splineAreaTerm(
        {
          degree: curve.degree,
          knots: curve.knots,
          controls: curve.controls,
          closed: false
        },
        curve.knots[0]!,
        curve.knots[curve.knots.length - 1]!
      );
      continue;
    }
    if (curve.kind === 'ellipse') {
      area += ellipseAreaTerm(
        ellipseGeometryOf(curve),
        curve.startParam,
        curve.startParam + ellipseRegionSweep(curve)
      );
      continue;
    }
    const start = regionCurveStart(curve);
    const end = regionCurveEnd(curve);
    area += (start.x * end.y - end.x * start.y) / 2;
    if (curve.kind === 'arc') {
      const sweep = regionCurveSweep(curve);
      area += ((curve.radius * curve.radius) / 2) * (sweep - Math.sin(sweep));
    }
  }
  return area;
}

/**
 * Exact signed area of a closed loop — positive counter-clockwise. Arcs
 * contribute their circular segment and beziers their Green's-theorem
 * integral, so nothing here depends on how finely the loop samples.
 */
export function regionLoopSignedArea(loop: RegionLoop): number {
  return exactAreaForRegionCurves(loop.curves);
}

function loopFromCurves(curves: RegionCurve[]): RegionLoop {
  const polyline: Vec2Like[] = [];
  for (const curve of curves) {
    const samples = sampleRegionCurve(curve);
    polyline.push(...samples.slice(0, -1));
  }
  return { curves, polyline };
}

/** Qualify whole loops together; never drop an unqualified curve from a loop. */
function sourceBoundaryLoopsFor(
  outer: RegionLoop,
  holes: readonly RegionLoop[]
): BoundaryProvenance | undefined {
  const loops = [outer, ...holes];
  if (
    !loops.some((loop) =>
      loop.curves.some(
        (curve) =>
          parseSketchBoundaryToken(curve.boundaryToken)?.kind === 'composite'
      )
    )
  )
    return undefined;
  if (
    loops.some((loop) =>
      loop.curves.some(
        (curve) => parseSketchBoundaryToken(curve.boundaryToken) === null
      )
    )
  )
    return undefined;
  return canonicalBoundaryProvenance({
    outer: outer.curves.map((curve) => curve.boundaryToken!),
    holes: holes.map((loop) => loop.curves.map((curve) => curve.boundaryToken!))
  });
}

/**
 * Exact union of face-adjacent arrangement cells.
 *
 * Selected cells do not overlap: shared arrangement edges appear once in each
 * direction. Canceling those pairs leaves the union's outer/hole wires, which
 * avoids a solid boolean and guarantees no internal extrusion wall.
 */
export function mergeAdjacentProfiles(
  profiles: SketchProfile[]
): SketchProfile {
  if (profiles.length === 0) {
    throw new Error('Cannot merge an empty profile selection.');
  }
  if (profiles.length === 1) {
    return profiles[0]!;
  }
  const buckets = new Map<string, RegionCurve[]>();
  for (const profile of profiles) {
    for (const loop of [profile.outer, ...profile.holes]) {
      for (const curve of loop.curves) {
        const key = curveSignature(curve);
        buckets.set(key, [...(buckets.get(key) ?? []), curve]);
      }
    }
  }
  const boundary = [...buckets.values()].flatMap((curves) =>
    curves.length % 2 === 0 ? [] : [curves[0]!]
  );
  if (boundary.length === 0) {
    throw new Error('Selected profile cells have no exterior boundary.');
  }

  const scale = Math.max(
    ...profiles.flatMap((profile) => [
      Math.abs(profile.boundingBox.min.x),
      Math.abs(profile.boundingBox.min.y),
      Math.abs(profile.boundingBox.max.x),
      Math.abs(profile.boundingBox.max.y)
    ]),
    1
  );
  const tolerance = geometryTolerance(scale);
  const samePoint = (left: Vec2Like, right: Vec2Like): boolean =>
    Math.hypot(left.x - right.x, left.y - right.y) <= tolerance;
  const remaining = [...boundary];
  const loops: RegionLoop[] = [];
  while (remaining.length > 0) {
    const first = remaining.shift()!;
    const ordered = [first];
    const start = regionCurveStart(first);
    let end = regionCurveEnd(first);
    let guard = 0;
    while (!samePoint(end, start) && guard <= boundary.length) {
      const nextIndex = remaining.findIndex(
        (curve) =>
          samePoint(regionCurveStart(curve), end) ||
          samePoint(regionCurveEnd(curve), end)
      );
      if (nextIndex < 0) {
        throw new Error('Selected profiles do not form a closed merged wire.');
      }
      let next = remaining.splice(nextIndex, 1)[0]!;
      if (!samePoint(regionCurveStart(next), end)) {
        next = reverseRegionCurve(next);
      }
      ordered.push(next);
      end = regionCurveEnd(next);
      guard += 1;
    }
    if (!samePoint(end, start)) {
      throw new Error('Selected profiles do not form a closed merged wire.');
    }
    loops.push(loopFromCurves(ordered));
  }

  const classified = loops
    .map((loop) => ({ loop, area: exactAreaForRegionCurves(loop.curves) }))
    .sort((left, right) => right.area - left.area);
  const outerValue = classified.find((candidate) => candidate.area > 0);
  if (!outerValue) {
    throw new Error('Selected profiles have no positive outer boundary.');
  }
  const holes = classified
    .filter((candidate) => candidate !== outerValue && candidate.area < 0)
    .map((candidate) => candidate.loop);
  const area = profiles.reduce((total, profile) => total + profile.area, 0);
  const centroid = profiles.reduce(
    (total, profile) => ({
      x: total.x + profile.centroid.x * profile.area,
      y: total.y + profile.centroid.y * profile.area
    }),
    { x: 0, y: 0 }
  );
  centroid.x /= area;
  centroid.y /= area;
  const sourceEntityIds = [
    ...new Set(profiles.flatMap((profile) => profile.sourceEntityIds))
  ].sort();
  const regionFingerprint = regionFingerprintOf(outerValue.loop, holes);
  const sourceBoundaryLoops = sourceBoundaryLoopsFor(outerValue.loop, holes);
  return {
    profileId: profileIdOf(outerValue.loop, holes, regionFingerprint),
    regionFingerprint,
    sourceEntityIds,
    ...(sourceBoundaryLoops ? { sourceBoundaryLoops } : {}),
    outer: outerValue.loop,
    holes,
    signedArea: area,
    area,
    centroid,
    boundingBox: profileBounds(outerValue.loop),
    validity: 'valid',
    diagnostics: [],
    samplePoint: profiles[0]!.samplePoint
  };
}

// ---------------------------------------------------------------------------
// Sample point
// ---------------------------------------------------------------------------

function samplePointFor(
  outer: Vec2Like[],
  holes: Vec2Like[][]
): Vec2Like | null {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const point of outer) {
    minY = Math.min(minY, point.y);
    maxY = Math.max(maxY, point.y);
  }
  if (!Number.isFinite(minY) || maxY - minY <= 0) {
    return null;
  }
  const boundaries = [outer, ...holes];
  let best: { width: number; point: Vec2Like } | null = null;
  const rows = 12;
  for (let row = 1; row < rows; row += 1) {
    // Irrational-ish spacing dodges vertices sitting exactly on the scanline.
    const y = minY + ((maxY - minY) * (row + 0.377)) / rows;
    const crossings: number[] = [];
    for (const polyline of boundaries) {
      for (
        let i = 0, j = polyline.length - 1;
        i < polyline.length;
        j = i, i += 1
      ) {
        const a = polyline[i]!;
        const b = polyline[j]!;
        if (a.y > y !== b.y > y) {
          crossings.push(a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y));
        }
      }
    }
    crossings.sort((left, right) => left - right);
    for (let i = 0; i + 1 < crossings.length; i += 2) {
      const width = crossings[i + 1]! - crossings[i]!;
      if (width > (best?.width ?? 0)) {
        best = {
          width,
          point: { x: (crossings[i]! + crossings[i + 1]!) / 2, y }
        };
      }
    }
  }
  return best?.point ?? null;
}

function polylineAreaAndCentroid(polyline: Vec2Like[]): {
  area: number;
  centroid: Vec2Like;
} {
  let twiceArea = 0;
  let x = 0;
  let y = 0;
  for (let index = 0; index < polyline.length; index += 1) {
    const current = polyline[index]!;
    const next = polyline[(index + 1) % polyline.length]!;
    const cross = current.x * next.y - next.x * current.y;
    twiceArea += cross;
    x += (current.x + next.x) * cross;
    y += (current.y + next.y) * cross;
  }
  const area = twiceArea / 2;
  if (Math.abs(twiceArea) <= Number.EPSILON) {
    return { area: 0, centroid: polyline[0] ?? { x: 0, y: 0 } };
  }
  return {
    area,
    centroid: { x: x / (3 * twiceArea), y: y / (3 * twiceArea) }
  };
}

function profileCentroid(outer: RegionLoop, holes: RegionLoop[]): Vec2Like {
  const outerValue = polylineAreaAndCentroid(outer.polyline);
  let weight = Math.abs(outerValue.area);
  let x = outerValue.centroid.x * weight;
  let y = outerValue.centroid.y * weight;
  for (const hole of holes) {
    const value = polylineAreaAndCentroid(hole.polyline);
    const holeWeight = Math.abs(value.area);
    weight -= holeWeight;
    x -= value.centroid.x * holeWeight;
    y -= value.centroid.y * holeWeight;
  }
  return weight > Number.EPSILON
    ? { x: x / weight, y: y / weight }
    : outerValue.centroid;
}

function profileBounds(outer: RegionLoop): {
  min: Vec2Like;
  max: Vec2Like;
} {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const point of outer.polyline) {
    minX = Math.min(minX, point.x);
    minY = Math.min(minY, point.y);
    maxX = Math.max(maxX, point.x);
    maxY = Math.max(maxY, point.y);
  }
  return {
    min: { x: minX, y: minY },
    max: { x: maxX, y: maxY }
  };
}

/**
 * Assigns each endpoint a graph node, returning one node id per point.
 *
 * Two endpoints share a node when a chain of endpoints links them with every
 * step at most `mergeTolerance` long: the nodes are the connected components
 * of the "within tolerance" graph (single linkage) — except that the two ends
 * of a sub-curve longer than the tolerance (a `links` pair) never share one.
 * Without that exception a stray end near the middle of a short edge chains
 * the edge's two ends together, the edge is dropped, and the cells either
 * side no longer stitch into one wire. A component holding such a pair is
 * rebuilt pair by pair, closest first (ties by coordinate order), skipping
 * any join that would bring a pair together. The nodes depend only on the
 * points and links, never on the order the sketch lists its objects in.
 *
 * The earlier first-come rule joined a point to the first node it met within
 * tolerance, so with A–B and B–C within tolerance the result depended on
 * which of them came first (#2837). Joining in coordinate order instead, or
 * only into a node the point is within tolerance of throughout, is
 * order-independent too, but depends on rotation or splits a corner whose
 * ends a crossing joins (a bottom end and a stub end 1.13 tolerances apart,
 * each within tolerance of the crossing between them). Where every point
 * within tolerance of another is within it of all of them — ordinary
 * coincident ends — every rule agrees.
 *
 * Node ids number the components by their first point, so they are stable
 * for a given order; the arrangement only uses them as identities.
 *
 * Exported for tests only; the package index does not re-export it.
 */
export function mergeEndpointNodes(
  points: Vec2Like[],
  mergeTolerance: number,
  /** Counts distance comparisons, for cost tests. */
  stats?: { distanceChecks: number },
  /**
   * Pairs of indices into `points`, such as a sub-curve's two ends, that
   * must not share a node when they are farther apart than the tolerance.
   */
  links: readonly (readonly [number, number])[] = []
): number[] {
  // Coincident endpoints are the common case: give them one entry first. A
  // non-finite point is never within tolerance of anything, itself included.
  const distinct: Vec2Like[] = [];
  const distinctOf = new Map<string, number>();
  const pointDistinct = points.map((point) => {
    const finite = Number.isFinite(point.x) && Number.isFinite(point.y);
    const key = `${point.x},${point.y}`;
    let index = finite ? distinctOf.get(key) : undefined;
    if (index === undefined) {
      index = distinct.length;
      distinct.push(point);
      if (finite) distinctOf.set(key, index);
    }
    return index;
  });

  const parent = distinct.map((_, index) => index);
  const find = (index: number): number => {
    let root = index;
    while (parent[root] !== root) root = parent[root]!;
    while (parent[index] !== root) {
      const up = parent[index]!;
      parent[index] = root;
      index = up;
    }
    return root;
  };
  const union = (left: number, right: number): void => {
    const a = find(left);
    const b = find(right);
    if (a !== b) parent[Math.max(a, b)] = Math.min(a, b);
  };
  const within = (left: number, right: number): boolean => {
    if (stats) stats.distanceChecks += 1;
    const a = distinct[left]!;
    const b = distinct[right]!;
    return Math.hypot(b.x - a.x, b.y - a.y) <= mergeTolerance;
  };

  // Cells a little under tolerance/√2 wide, so the points sharing a cell
  // are all within tolerance of each other (a clique) and join in one pass.
  // That keeps a dense cluster — many crossings inside one tolerance — linear
  // rather than comparing every pair. Two points within tolerance are then at
  // most two cells apart on each axis.
  const cellSize = (mergeTolerance / Math.SQRT2) * 0.99;
  const reach = 2;
  // Box tests decide only with a margin: `Math.hypot` is not monotonic in
  // its last bit, so a box corner can measure just beyond the tolerance
  // while a point past it measures just within. Anything in the margin goes
  // to the pairwise check itself.
  const clearlyBeyond = mergeTolerance * (1 + 1e-9);
  const clearlyWithin = mergeTolerance * (1 - 1e-9);
  const boxGap = (
    a: { minX: number; minY: number; maxX: number; maxY: number },
    b: { minX: number; minY: number; maxX: number; maxY: number }
  ): number =>
    Math.hypot(
      Math.max(0, b.minX - a.maxX, a.minX - b.maxX),
      Math.max(0, b.minY - a.maxY, a.minY - b.maxY)
    );
  interface Cell {
    x: number;
    y: number;
    members: number[];
    /** Every member checked within tolerance of the first. */
    clique: boolean;
    minX: number;
    minY: number;
    maxX: number;
    maxY: number;
  }
  const cells = new Map<string, Cell>();
  distinct.forEach((point, index) => {
    const x = Math.floor(point.x / cellSize);
    const y = Math.floor(point.y / cellSize);
    const key = `${x},${y}`;
    const cell = cells.get(key);
    if (!cell) {
      cells.set(key, {
        x,
        y,
        members: [index],
        clique: true,
        minX: point.x,
        minY: point.y,
        maxX: point.x,
        maxY: point.y
      });
      return;
    }
    cell.members.push(index);
    cell.minX = Math.min(cell.minX, point.x);
    cell.minY = Math.min(cell.minY, point.y);
    cell.maxX = Math.max(cell.maxX, point.x);
    cell.maxY = Math.max(cell.maxY, point.y);
    // Rounding in the division can, at the edge, put a point slightly
    // beyond tolerance into a cell: confirm against the cell's first point.
    if (within(cell.members[0]!, index)) union(cell.members[0]!, index);
    else cell.clique = false;
  });
  /**
   * Some pair, one point from each set, within tolerance, or null.
   *
   * Two dense clusters a cell apart can have bounding boxes within tolerance
   * while every pair is just beyond it, so the sets are split at the median
   * of the wider one's longer axis and each half is tried again: a pair of
   * pieces whose boxes are farther apart than the tolerance is dropped, and
   * one whose boxes lie wholly within it links without a search.
   */
  const linkBetween = (
    left: number[],
    right: number[]
  ): [number, number] | null => {
    if (left.length * right.length <= 16) {
      for (const a of left)
        for (const b of right) if (within(a, b)) return [a, b];
      return null;
    }
    const boundsOf = (members: number[]) => {
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const member of members) {
        const point = distinct[member]!;
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
      }
      return { minX, minY, maxX, maxY };
    };
    const a = boundsOf(left);
    const b = boundsOf(right);
    if (stats) stats.distanceChecks += 1;
    if (boxGap(a, b) > clearlyBeyond) return null;
    const far = Math.hypot(
      Math.max(a.maxX, b.maxX) - Math.min(a.minX, b.minX),
      Math.max(a.maxY, b.maxY) - Math.min(a.minY, b.minY)
    );
    if (far <= clearlyWithin) return [left[0]!, right[0]!];
    const widthA = Math.max(a.maxX - a.minX, a.maxY - a.minY);
    const widthB = Math.max(b.maxX - b.minX, b.maxY - b.minY);
    const splitLeft = left.length > 1 && (widthA >= widthB || right.length < 2);
    const members = splitLeft ? left : right;
    const box = splitLeft ? a : b;
    const alongX = box.maxX - box.minX >= box.maxY - box.minY;
    const sorted = [...members].sort((p, q) => {
      const first = distinct[p]!;
      const second = distinct[q]!;
      return alongX
        ? first.x - second.x || first.y - second.y
        : first.y - second.y || first.x - second.x;
    });
    const half = sorted.length >> 1;
    const pieces = [sorted.slice(0, half), sorted.slice(half)];
    for (const piece of pieces) {
      const link = splitLeft
        ? linkBetween(piece, right)
        : linkBetween(left, piece);
      if (link) return link;
    }
    return null;
  };

  /**
   * Rebuilds each component that holds both ends of a link pair farther
   * apart than the tolerance, joining its within-tolerance pairs closest
   * first and skipping any join that would bring a link pair together.
   */
  const separateLinkedEnds = (): void => {
    const partners = new Map<number, number[]>();
    let conflicted = false;
    for (const [left, right] of links) {
      const a = pointDistinct[left];
      const b = pointDistinct[right];
      if (a === undefined || b === undefined || a === b || within(a, b))
        continue;
      partners.set(a, [...(partners.get(a) ?? []), b]);
      partners.set(b, [...(partners.get(b) ?? []), a]);
      if (find(a) === find(b)) conflicted = true;
    }
    if (!conflicted) return;
    const membersOf = new Map<number, number[]>();
    distinct.forEach((_, index) => {
      const root = find(index);
      membersOf.set(root, [...(membersOf.get(root) ?? []), index]);
    });
    const conflictedRoots = new Set<number>();
    for (const [point, others] of partners)
      for (const other of others)
        if (find(point) === find(other)) conflictedRoots.add(find(point));
    for (const root of conflictedRoots) {
      const members = membersOf.get(root)!;
      // Coordinate order breaks distance ties, so the result does not
      // depend on input order.
      const rank = new Map<number, number>();
      [...members]
        .sort((p, q) => {
          const a = distinct[p]!;
          const b = distinct[q]!;
          return a.x - b.x || a.y - b.y;
        })
        .forEach((member, position) => rank.set(member, position));
      const pairs: { a: number; b: number; distance: number }[] = [];
      const grid = new Map<string, number[]>();
      const cellOf = (point: Vec2Like): [number, number] => [
        Math.floor(point.x / mergeTolerance),
        Math.floor(point.y / mergeTolerance)
      ];
      for (const member of members) {
        const [x, y] = cellOf(distinct[member]!);
        const key = `${x},${y}`;
        grid.set(key, [...(grid.get(key) ?? []), member]);
      }
      for (const member of members) {
        const point = distinct[member]!;
        const [x, y] = cellOf(point);
        for (let dx = -2; dx <= 2; dx += 1)
          for (let dy = -2; dy <= 2; dy += 1)
            for (const other of grid.get(`${x + dx},${y + dy}`) ?? []) {
              if (rank.get(other)! <= rank.get(member)!) continue;
              if (stats) stats.distanceChecks += 1;
              const peer = distinct[other]!;
              const distance = Math.hypot(peer.x - point.x, peer.y - point.y);
              if (distance <= mergeTolerance)
                pairs.push({ a: member, b: other, distance });
            }
      }
      pairs.sort(
        (p, q) =>
          p.distance - q.distance ||
          rank.get(p.a)! - rank.get(q.a)! ||
          rank.get(p.b)! - rank.get(q.b)!
      );
      for (const member of members) parent[member] = member;
      /** Members with link partners, per current root. */
      const linked = new Map<number, number[]>();
      for (const member of members)
        if (partners.has(member)) linked.set(member, [member]);
      for (const { a, b } of pairs) {
        const rootA = find(a);
        const rootB = find(b);
        if (rootA === rootB) continue;
        const listA = linked.get(rootA) ?? [];
        const listB = linked.get(rootB) ?? [];
        const [small, otherRoot] =
          listA.length <= listB.length ? [listA, rootB] : [listB, rootA];
        const clash = small.some((point) =>
          partners.get(point)!.some((partner) => find(partner) === otherRoot)
        );
        if (clash) continue;
        union(rootA, rootB);
        const root = find(rootA);
        linked.delete(rootA);
        linked.delete(rootB);
        if (listA.length + listB.length > 0)
          linked.set(root, [...listA, ...listB]);
      }
    }
  };

  for (const cell of cells.values()) {
    if (cell.clique) continue;
    // Rare: settle every pair inside the cell.
    cell.members.forEach((left, position) => {
      for (const right of cell.members.slice(position + 1))
        if (within(left, right)) union(left, right);
    });
  }

  for (const cell of cells.values()) {
    for (let dx = -reach; dx <= reach; dx += 1) {
      for (let dy = -reach; dy <= reach; dy += 1) {
        // Each unordered pair of cells once.
        if (dx < 0 || (dx === 0 && dy <= 0)) continue;
        const other = cells.get(`${cell.x + dx},${cell.y + dy}`);
        if (!other) continue;
        const bothCliques = cell.clique && other.clique;
        if (bothCliques && find(cell.members[0]!) === find(other.members[0]!))
          continue;
        if (bothCliques) {
          // One link joins two cliques whole.
          const link = linkBetween(cell.members, other.members);
          if (link) union(link[0], link[1]);
          continue;
        }
        // Rare: a cell rounding left unconfirmed; settle every pair.
        if (boxGap(cell, other) > clearlyBeyond) continue;
        for (const left of cell.members)
          for (const right of other.members)
            if (within(left, right)) union(left, right);
      }
    }
  }

  separateLinkedEnds();

  const nodeOfRoot = new Map<number, number>();
  return pointDistinct.map((index) => {
    const root = find(index);
    let node = nodeOfRoot.get(root);
    if (node === undefined) {
      node = nodeOfRoot.size;
      nodeOfRoot.set(root, node);
    }
    return node;
  });
}

// ---------------------------------------------------------------------------
// Main entry
// ---------------------------------------------------------------------------

function extractSketchProfiles(
  curves: Curve[],
  tolerance: number,
  invalidEntityIds: Set<string>
): SketchProfile[] {
  if (curves.length === 0) {
    return [];
  }

  const subCurves = buildSubCurves(curves, tolerance);

  // Merge endpoints within the tolerance into shared nodes.
  const mergeTolerance = Math.max(tolerance, 1e-7);
  // A sub-curve's two ends never share a node when they are farther apart
  // than the tolerance: that would drop a real edge.
  const endpointNodes = mergeEndpointNodes(
    subCurves.flatMap((sub) => [sub.start, sub.end]),
    mergeTolerance,
    undefined,
    subCurves.map((_, index) => [2 * index, 2 * index + 1] as const)
  );
  const nodes: NodeRecord[] = Array.from(
    {
      length: endpointNodes.reduce(
        (count, node) => Math.max(count, node + 1),
        0
      )
    },
    () => ({ outgoing: [] })
  );

  // Pieces of overlapping collinear segments run between the same two nodes
  // once `buildSubCurves` has cut them at each other's ends. A straight edge
  // is fixed by its ends, so those pieces are one edge: keep the canonical
  // source's piece, or the twin edges would trace zero-area slivers and leave
  // the cells on either side unclosed.
  const ends = subCurves.map((_, index) => ({
    start: endpointNodes[index * 2]!,
    end: endpointNodes[index * 2 + 1]!
  }));
  const straightEdges = new Map<string, SubCurve>();
  subCurves.forEach((sub, index) => {
    const { start, end } = ends[index]!;
    if (sub.curve.kind !== 'seg' || start === end) return;
    const key = start < end ? `${start}:${end}` : `${end}:${start}`;
    const kept = straightEdges.get(key);
    if (!kept || preferredSource(sub.curve, kept.curve)) {
      straightEdges.set(key, sub);
    }
  });

  const halfEdges: HalfEdge[] = [];
  for (const [index, sub] of subCurves.entries()) {
    const { start: startNode, end: endNode } = ends[index]!;
    if (
      sub.curve.kind === 'seg' &&
      startNode !== endNode &&
      straightEdges.get(
        startNode < endNode
          ? `${startNode}:${endNode}`
          : `${endNode}:${startNode}`
      ) !== sub
    ) {
      continue;
    }
    const isClosedCircle =
      sub.curve.kind === 'arc' &&
      startNode === endNode &&
      Math.abs(sub.to - sub.from - TWO_PI) < 1e-9;
    if (startNode === endNode && !isClosedCircle && sub.curve.kind === 'seg') {
      // Degenerate sliver.
      continue;
    }
    const forwardDeparture = departure(sub, true);
    const backwardDeparture = departure(sub, false);
    const forwardId = halfEdges.length;
    const backwardId = forwardId + 1;
    halfEdges.push({
      id: forwardId,
      twin: backwardId,
      origin: startNode,
      target: endNode,
      sub,
      forward: true,
      departAngle: forwardDeparture.angle,
      departCurvature: forwardDeparture.curvature,
      next: -1,
      visited: false
    });
    halfEdges.push({
      id: backwardId,
      twin: forwardId,
      origin: endNode,
      target: startNode,
      sub,
      forward: false,
      departAngle: backwardDeparture.angle,
      departCurvature: backwardDeparture.curvature,
      next: -1,
      visited: false
    });
    nodes[startNode]!.outgoing.push(forwardId);
    nodes[endNode]!.outgoing.push(backwardId);
  }

  // Angular order (CCW) with curvature breaking ties between tangent curves.
  for (const node of nodes) {
    node.outgoing.sort((left, right) => {
      const a = halfEdges[left]!;
      const b = halfEdges[right]!;
      if (Math.abs(a.departAngle - b.departAngle) > 1e-9) {
        return a.departAngle - b.departAngle;
      }
      return a.departCurvature - b.departCurvature;
    });
  }

  // next(h): at h's target, step clockwise from h's reversed direction — the
  // classic face-with-interior-on-the-left traversal.
  for (const halfEdge of halfEdges) {
    const twin = halfEdges[halfEdge.twin]!;
    const outgoing = nodes[halfEdge.target]!.outgoing;
    const position = outgoing.indexOf(twin.id);
    const next = outgoing[(position - 1 + outgoing.length) % outgoing.length]!;
    halfEdge.next = next;
  }

  // Trace loops.
  const loops: TracedLoop[] = [];
  for (const seed of halfEdges) {
    if (seed.visited) {
      continue;
    }
    const loopEdges: HalfEdge[] = [];
    let cursor = seed;
    let guard = 0;
    while (!cursor.visited && guard <= halfEdges.length) {
      cursor.visited = true;
      loopEdges.push(cursor);
      cursor = halfEdges[cursor.next]!;
      guard += 1;
    }
    if (loopEdges.length === 0) {
      continue;
    }
    const polyline: Vec2Like[] = [];
    for (const edge of loopEdges) {
      const samples = sampleSub(edge.sub);
      const ordered = edge.forward ? samples : [...samples].reverse();
      for (let i = 0; i < ordered.length - 1; i += 1) {
        polyline.push(ordered[i]!);
      }
    }
    if (polyline.length < 3) {
      continue;
    }
    loops.push({
      halfEdges: loopEdges,
      polyline,
      area: loopExactArea(loopEdges)
    });
  }

  const minimumArea = Math.max(mergeTolerance * mergeTolerance * 16, 1e-10);
  const faces = loops.filter((loop) => loop.area > minimumArea);
  const holeLoops = loops.filter((loop) => loop.area < -minimumArea);

  const loopCurves = (loop: TracedLoop): RegionCurve[] =>
    loop.halfEdges.map((edge) => {
      const sub = edge.sub;
      if (sub.curve.kind === 'seg') {
        return {
          kind: 'line',
          a: edge.forward ? sub.start : sub.end,
          b: edge.forward ? sub.end : sub.start,
          sourceObjectId: sub.curve.sourceObjectId,
          ...(sub.curve.boundaryToken
            ? { boundaryToken: sub.curve.boundaryToken }
            : {})
        } satisfies RegionCurve;
      }
      if (sub.curve.kind === 'ell') {
        const ellipse = sub.curve.ellipse;
        return {
          kind: 'ellipse',
          center: { ...ellipse.center },
          radiusX: ellipse.radiusX,
          radiusY: ellipse.radiusY,
          rotation: ellipse.rotation,
          startParam: ellipse.start + (edge.forward ? sub.from : sub.to),
          endParam: ellipse.start + (edge.forward ? sub.to : sub.from),
          ccw: edge.forward,
          sourceObjectId: sub.curve.sourceObjectId,
          ...(sub.curve.boundaryToken
            ? { boundaryToken: sub.curve.boundaryToken }
            : {})
        } satisfies RegionCurve;
      }
      if (sub.curve.kind === 'spl') {
        const piece = splineSubcurve(sub.curve.spline, sub.from, sub.to);
        const oriented = edge.forward ? piece : reverseSpline(piece);
        const controls = oriented.controls.map((point) => ({ ...point }));
        // The arrangement's node points, by value: the joints with the
        // neighbouring pieces then agree exactly rather than to float noise.
        const a = edge.forward ? sub.start : sub.end;
        const b = edge.forward ? sub.end : sub.start;
        controls[0] = a;
        controls[controls.length - 1] = b;
        return {
          kind: 'spline',
          a,
          b,
          degree: oriented.degree,
          knots: oriented.knots,
          controls,
          sourceObjectId: sub.curve.sourceObjectId,
          ...(sub.curve.boundaryToken
            ? { boundaryToken: sub.curve.boundaryToken }
            : {})
        } satisfies RegionCurve;
      }
      const startAngle = sub.curve.a0 + (edge.forward ? sub.from : sub.to);
      const endAngle = sub.curve.a0 + (edge.forward ? sub.to : sub.from);
      return {
        kind: 'arc',
        center: { x: sub.curve.cx, y: sub.curve.cy },
        radius: sub.curve.r,
        startAngle,
        endAngle,
        ccw: edge.forward,
        sourceObjectId: sub.curve.sourceObjectId,
        ...(sub.curve.boundaryToken
          ? { boundaryToken: sub.curve.boundaryToken }
          : {})
      } satisfies RegionCurve;
    });

  // Assign each hole loop to the smallest face strictly containing it.
  const holesByFace = new Map<TracedLoop, TracedLoop[]>();
  for (const hole of holeLoops) {
    const probe = hole.polyline[0]!;
    let bestFace: TracedLoop | null = null;
    for (const face of faces) {
      if (distanceToPolyline(probe, face.polyline) <= mergeTolerance * 4) {
        // The candidate shares this boundary; the hole is not inside it.
        continue;
      }
      if (!pointInPolyline(probe, face.polyline)) {
        continue;
      }
      if (!bestFace || face.area < bestFace.area) {
        bestFace = face;
      }
    }
    if (bestFace) {
      const existing = holesByFace.get(bestFace) ?? [];
      existing.push(hole);
      holesByFace.set(bestFace, existing);
    }
  }

  const regions: SketchProfile[] = [];
  for (const face of faces) {
    const holes = holesByFace.get(face) ?? [];
    const outerLoop: RegionLoop = {
      curves: loopCurves(face),
      polyline: face.polyline
    };
    const holeRegionLoops: RegionLoop[] = holes.map((hole) => ({
      curves: loopCurves(hole),
      polyline: hole.polyline
    }));
    const area =
      face.area + holes.reduce((total, hole) => total + hole.area, 0);
    if (area <= minimumArea) {
      continue;
    }
    const samplePoint = samplePointFor(
      face.polyline,
      holes.map((hole) => hole.polyline)
    );
    if (!samplePoint) {
      continue;
    }
    const sourceEntityIds = [
      ...new Set(
        [outerLoop, ...holeRegionLoops].flatMap((loop) =>
          loop.curves.map((curve) => curve.sourceObjectId)
        )
      )
    ].sort();
    if (sourceEntityIds.some((entityId) => invalidEntityIds.has(entityId))) {
      continue;
    }
    const regionFingerprint = regionFingerprintOf(outerLoop, holeRegionLoops);
    const sourceBoundaryLoops = sourceBoundaryLoopsFor(
      outerLoop,
      holeRegionLoops
    );
    regions.push({
      profileId: profileIdOf(outerLoop, holeRegionLoops, regionFingerprint),
      regionFingerprint,
      sourceEntityIds,
      ...(sourceBoundaryLoops ? { sourceBoundaryLoops } : {}),
      outer: outerLoop,
      holes: holeRegionLoops,
      signedArea: area,
      area,
      centroid: profileCentroid(outerLoop, holeRegionLoops),
      boundingBox: profileBounds(outerLoop),
      validity: 'valid',
      diagnostics: [],
      samplePoint
    });
  }

  // Deterministic order: largest first, fingerprint as tie-break.
  regions.sort(
    (left, right) =>
      right.area - left.area || left.regionFingerprint - right.regionFingerprint
  );
  return regions;
}

/**
 * The built-in expansion for a text object.
 *
 * Text takes a dedicated fast path: the font already encodes which contour is
 * an outer boundary and which is a counter, so the glyph pipeline emits
 * finished outer-plus-holes regions and none of it enters `buildSubCurves`.
 * That is not only a shortcut — a word is 1,500–3,000 segments and this
 * arrangement is quadratic in curve count in several places, on the UI thread
 * and the worker, on every keystroke.
 */
function textProfilesFor(
  object: SketchRegionObject,
  resolve: (value: ParamValue) => number
): SketchProfile[] {
  const data = object.data;
  if (data.objectKind !== 'text') {
    return [];
  }
  return textSketchProfiles(object.id, {
    text: data.text,
    fontFamily: data.fontFamily,
    fontStyle: data.fontStyle,
    size: resolve(data.size),
    x: resolve(data.x),
    y: resolve(data.y),
    rotationDeg: data.rotation === undefined ? 0 : resolve(data.rotation),
    align: data.align
  });
}

/**
 * Profiles contributed by objects that bypass the arrangement, in sketch
 * order. They are appended rather than merged into the area sort so a text
 * object's regions stay in reading order across rebuilds.
 *
 * A caller-supplied `profileSource` wins when it returns an array; returning
 * `null` (or supplying no source at all) falls through to the built-in text
 * expansion. Failures become diagnostics rather than aborting the whole
 * analysis, so a sketch with one unresolvable text object still yields the
 * regions of everything else — and the extrude that consumed the text still
 * fails closed, with this diagnostic's message attached.
 */
function sourcedProfiles(
  objects: SketchRegionObject[],
  resolve: (value: ParamValue) => number,
  diagnostics: SketchProfileDiagnostic[],
  profileSource: SketchProfileSource | undefined
): SketchProfile[] {
  const profiles: SketchProfile[] = [];
  // Preflight the entire text collection before any supplied/built-in source
  // runs. Otherwise many small objects (or repeated ids) bypass the per-object
  // budget. Keep other sketch geometry and attach refusals to every text id.
  const textBudgetError = textSketchBudgetError(
    (function* () {
      for (const object of objects) {
        if (object.data.objectKind === 'text') yield object.data.text;
      }
    })()
  );
  for (const object of objects) {
    try {
      if (object.data.objectKind === 'text' && textBudgetError) {
        throw new Error(textBudgetError);
      }
      if (object.data.construction === true) {
        continue;
      }
      // Inside the try, not before it: a caller-supplied source is as capable
      // of throwing as the built-in expansion, and one unresolvable object
      // must not take the whole sketch's regions with it.
      const supplied = profileSource?.(object, resolve) ?? null;
      profiles.push(...(supplied ?? textProfilesFor(object, resolve)));
    } catch (error) {
      diagnostics.push({
        code: 'unresolved-outline',
        severity: 'error',
        message:
          error instanceof Error
            ? error.message
            : 'This sketch object could not be expanded into outlines.',
        sourceEntityIds: [object.id],
        points: []
      });
    }
  }
  return profiles;
}

export function computeSketchProfileAnalysis(
  objects: SketchRegionObject[],
  resolve: (value: ParamValue) => number,
  requestedTolerance?: number,
  options?: SketchProfileAnalysisOptions
): SketchProfileAnalysis {
  const aliases = options?.promotionBoundaryTokens;
  if (aliases) {
    const byId = new Map(objects.map((object) => [object.id, object.data]));
    const assigned = new Set<string>();
    const owners = new Map<
      string,
      {
        kind: 'rectangle' | 'regular-polygon';
        count: number;
        indices: Set<number>;
      }
    >();
    for (const [id, token] of aliases) {
      const parsed = parseSketchBoundaryToken(token);
      if (
        byId.get(id)?.objectKind !== 'line' ||
        parsed?.kind !== 'composite' ||
        assigned.has(token)
      )
        throw new Error(
          'Sketch promotion boundary aliases are missing, malformed or ambiguous.'
        );
      assigned.add(token);
      const owner = owners.get(parsed.objectId);
      if (
        owner &&
        (owner.count !== parsed.topology.count ||
          owner.kind !== parsed.topology.kind)
      )
        throw new Error('Sketch promotion boundary topology is ambiguous.');
      const group = owner ?? {
        kind: parsed.topology.kind,
        count: parsed.topology.count,
        indices: new Set<number>()
      };
      group.indices.add(parsed.edgeIndex);
      owners.set(parsed.objectId, group);
    }
    for (const owner of owners.values())
      if (owner.indices.size !== owner.count)
        throw new Error('Sketch promotion boundary aliases are partial.');
  }
  const resolved = resolveSketchCurves(
    objects,
    resolve,
    requestedTolerance,
    aliases
  );
  const profiles = extractSketchProfiles(
    resolved.curves,
    resolved.tolerance,
    resolved.invalidEntityIds
  );
  const diagnostics = [...resolved.diagnostics];
  profiles.push(
    ...sourcedProfiles(objects, resolve, diagnostics, options?.profileSource)
  );
  return {
    profiles,
    diagnostics,
    tolerance: resolved.tolerance,
    modelScale: resolved.modelScale
  };
}

export function computeSketchRegions(
  objects: SketchRegionObject[],
  resolve: (value: ParamValue) => number,
  tolerance?: number,
  options?: SketchProfileAnalysisOptions
): SketchRegion[] {
  return computeSketchProfileAnalysis(objects, resolve, tolerance, options)
    .profiles;
}

/** Finds the region a point lies in (smallest containing region wins). */
export function regionAtPoint(
  regions: SketchRegion[],
  point: Vec2Like
): SketchRegion | null {
  let best: SketchRegion | null = null;
  for (const region of regions) {
    if (!pointInPolyline(point, region.outer.polyline)) {
      continue;
    }
    if (region.holes.some((hole) => pointInPolyline(point, hole.polyline))) {
      continue;
    }
    if (!best || region.area < best.area) {
      best = region;
    }
  }
  return best;
}

export function profileContainsPoint(
  profile: {
    boundingBox: { min: Vec2Like; max: Vec2Like };
    outer: { polyline: Vec2Like[] };
    holes: { polyline: Vec2Like[] }[];
  },
  point: Vec2Like
): boolean {
  return (
    point.x >= profile.boundingBox.min.x &&
    point.x <= profile.boundingBox.max.x &&
    point.y >= profile.boundingBox.min.y &&
    point.y <= profile.boundingBox.max.y &&
    pointInPolyline(point, profile.outer.polyline) &&
    !profile.holes.some((hole) => pointInPolyline(point, hole.polyline))
  );
}
