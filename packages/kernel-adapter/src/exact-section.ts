/**
 * Exact kernel section geometry — and the witness that decides whether to
 * trust it.
 *
 * The viewport's section view is a display approximation: three.js clips the
 * disposable tessellation and `sectionCaps` fills the closed contours it can
 * assemble. That is fast enough to drag, and it is not geometry anyone should
 * export. This module asks the kernel for the real thing instead —
 * `section(solid, plane)` returns cross-section FACE handles, whose wires and
 * area are the kernel's own.
 *
 * The kernel's section is candidate evidence, not proof. Measured against the
 * earlier kernel releases, it had three failure modes that all looked like a
 * perfectly ordinary answer:
 *
 * - A plane that misses the body returns an EMPTY handle array, not an error.
 * - A plane flush with a planar face returns that face — full area, nothing
 *   cut. The display cap draws nothing there, and a "section" of a body that
 *   is not sectioned is not a drawing anyone asked for.
 * - A plane parallel to a through-hole's wall can come back as the outer
 *   rectangle with the hole silently missing (a 20x10x6 bar with a 4 mm bore
 *   sections to 120 mm^2 at the bore axis, where the true area is 96 mm^2).
 *   Current releases refuse this case without authoritative cap clipping;
 *   the independent witness still guards against incorrect successful answers.
 *
 * So every exact section is checked against an independent witness computed
 * from the solid's own tessellation: the signed cross-section area obtained by
 * walking the plane-crossing triangle segments. Displacing a contour by at
 * most the tessellation deflection changes its area by at most
 * `deflection * perimeter`, which is the tolerance this module allows. A
 * disagreement larger than that is refused with a named reason — never drawn,
 * never exported.
 *
 * That witness is itself a tessellation, so it cannot tell a curve from a
 * polygon inscribed in it, and the kernel's section does hand back such
 * polygons: where the plane crosses a cylinder, cone, sphere or torus it
 * returns straight chords (64 round a cylinder, 1024 round a sphere), and a
 * NURBS face comes back as sampled chords too. A plate with two 3 mm holes
 * sections to 3143.5421 mm^2 where the true area is 3143.4513 — well inside
 * the witness tolerance. So the boundary is checked a second way, against
 * the solid's own surfaces: a point in the middle of every boundary edge has
 * to lie ON the solid. A chord's does not, and a section holding one is
 * reported as `approximate` rather than as exact.
 *
 * That is a verdict and deliberately not a measurement. How far a chord
 * strays from its curve, and what that costs the area, are not reported:
 * nothing this module can ask the kernel certifies either figure (see
 * {@link sectionBoundaryCheck}), and a tolerance that can understate is
 * worse than none.
 */

import type { DxfEntity } from '@openzcad/io-dxf';
import {
  dxfSampleDeflection,
  edgeDxfEntities,
  type DxfEdgeKernel,
  type DxfPlaneFrame
} from './exact-dxf';
import { displayTessellationForExtents } from './display-tessellation';

export type SectionPoint3 = readonly [number, number, number];

/** An unbounded cutting plane in document space. */
export interface ExactSectionPlane {
  readonly origin: SectionPoint3;
  readonly normal: SectionPoint3;
}

/** A triangle mesh as the kernel hands it back. */
export interface SectionKernelMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
  free(): void;
}

/** The query surface an exact section needs from the kernel. */
export interface ExactSectionKernel extends DxfEdgeKernel {
  section(
    solid: number,
    px: number,
    py: number,
    pz: number,
    nx: number,
    ny: number,
    nz: number
  ): Uint32Array;
  boundingBox(solid: number): Float64Array;
  /** Every face of the solid, cavity shells included. */
  getSolidFaces(solid: number): Uint32Array | number[];
  /** `[distance, x, y, z]` to the nearest point of the solid's boundary. */
  pointToSolidDistance(
    px: number,
    py: number,
    pz: number,
    solid: number
  ): Float64Array | number[];
  getSurfaceType(face: number): string;
  faceArea(face: number, deflection: number): number;
  getFaceWires(face: number): Uint32Array;
  getWireEdges(wire: number): Uint32Array;
  tessellateFace(
    face: number,
    deflection: number,
    angularTolerance?: number | null
  ): SectionKernelMesh;
  tessellateSolid(
    solid: number,
    deflection: number,
    angularTolerance?: number | null
  ): SectionKernelMesh;
}

/**
 * Why an exact section was refused. Each one is a case the kernel answers
 * with something that would otherwise pass for geometry.
 */
export type ExactSectionRefusalReason =
  /** The plane does not pass through the body, or only grazes its surface. */
  | 'plane-misses-body'
  /** The kernel could not assemble a cross-section (it raised). */
  | 'kernel-refused'
  /** The plane cuts the body but the kernel returned no faces. */
  | 'empty-section'
  /** A cross-section face is not planar; a section curve must be flat. */
  | 'non-planar-section'
  /** The kernel's area disagrees with the tessellated witness. */
  | 'area-mismatch'
  /** The kernel's wire order does not put the outer boundary first. */
  | 'wire-order-unverified'
  /**
   * The named body has no geometry in the document being sectioned.
   *
   * This one is not the kernel's: it is raised by the document-level section
   * when a caller's body list and the document it is sectioning have come
   * apart — the viewport showing a preview document's bodies while the live
   * document is the one being cut, say. It is a refusal rather than a throw
   * so that one stale id cannot take the whole section down with it: every
   * body that does section is still drawn and measured, and because this is
   * not `plane-misses-body` it still shuts the export.
   */
  | 'unknown-body';

export interface ExactSectionRefusal {
  readonly status: 'refused';
  readonly reason: ExactSectionRefusalReason;
  readonly message: string;
}

export interface ExactSectionLoop {
  /** The outer boundary of a section region, or one of its holes. */
  readonly kind: 'outer' | 'inner';
  /** Closed document-space polyline; the closing point is not repeated. */
  readonly points: readonly SectionPoint3[];
}

/**
 * Whether a section's boundary is the solid's own intersection curves.
 *
 * `exact`: every boundary edge lies on the solid, to the kernel's tolerance.
 * `approximate`: at least one edge is a chord standing in for a curve (or
 * could not be checked), so the outline and the area are those of a polygon
 * inscribed in or around the true section.
 */
export type SectionBoundaryFidelity = 'exact' | 'approximate';

export interface ExactSectionSuccess {
  readonly status: 'ok';
  /** Kernel face handles of the cross-section, valid until the build unwinds. */
  readonly faces: readonly number[];
  /**
   * The area of the kernel's cross-section faces, in document units squared.
   * The true area only where `boundary` is `exact`; otherwise a polygon's,
   * off by an amount this module does not bound.
   */
  readonly area: number;
  /** Whether the outline is the solid's own curves or chords across them. */
  readonly boundary: SectionBoundaryFidelity;
  /** The independent tessellated area the kernel's had to agree with. */
  readonly witnessArea: number;
  /** How far the two were allowed to differ at this tessellation. */
  readonly areaTolerance: number;
  readonly loops: readonly ExactSectionLoop[];
  /** Display triangles for the cut surface, in document space. */
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /**
   * With `deferBoundaryCheck`, what the deferred check needs; `boundary` is
   * then `approximate` until {@link sectionBoundaryVerdict} says otherwise.
   */
  readonly boundaryProbes?: SectionBoundaryProbes;
}

export type ExactSectionOutcome = ExactSectionSuccess | ExactSectionRefusal;

export interface ExactSectionOptions {
  /**
   * Chord tolerance for the witness tessellation and for sampled section
   * curves, in document units. Defaults to the viewport's own display
   * tessellation for the solid's extents, so the exact section is graded
   * against the same mesh quality the clipped preview is drawn from.
   */
  readonly deflection?: number;
  /**
   * Absolute area slack added to `deflection * perimeter`, for the rounding
   * of a large cross-section. Defaults to a square micrometre.
   */
  readonly areaEpsilon?: number;
  /**
   * Leave the boundary unchecked, for a caller that only wants the faces —
   * the DXF writer draws each edge as the kernel holds it either way. The
   * result then reports `approximate`: a boundary nobody checked is not an
   * exact one.
   */
  readonly skipBoundaryCheck?: boolean;
  /**
   * Leave the boundary check for later, for a caller that wants the outline
   * on screen first: the result reports `approximate`, as an unchecked
   * boundary is, and carries the probes the check needs
   * (`boundaryProbes`), which {@link sectionBoundaryVerdict} settles while
   * the solid is still the one these were taken from. Ignored with
   * `skipBoundaryCheck`.
   */
  readonly deferBoundaryCheck?: boolean;
  /**
   * Witness tessellations kept per solid and chord tolerance, so a solid
   * sectioned again in the same build is not tessellated again. Without
   * one, every call tessellates.
   */
  readonly witnessMeshes?: SectionWitnessMeshCache;
}

const DEFAULT_AREA_EPSILON = 1e-6;

/**
 * Distances below this fraction of the body extent count as "on the plane".
 * The plane test floors the extent at one document unit; see
 * {@link ON_SOLID_RATIO} for why the boundary check may not.
 */
const GRAZE_RATIO = 1e-9;

/**
 * A boundary edge's midpoint within this fraction of the body's largest
 * extent of the solid counts as "on the solid".
 *
 * Purely relative, with no floor in document units. A floor of one unit
 * made the tolerance 1e-9 of whatever the unit was, so the same 0.5 mm
 * sphere was approximate modelled in millimetres and exact modelled in
 * metres, where its chords' 5.9e-10 sagitta fell under the floor. A fraction
 * of the extent gives one verdict for one shape in any unit.
 *
 * A true edge's midpoint measures about 1e-16 of the extent from the solid
 * (rounding, at every scale tried); the chords the kernel cuts a circle into
 * miss by 1.2e-3 of its radius at 64 to the turn and 1.2e-6 at 2048. So this
 * separates the two for any radius above a thousandth of the body's size.
 */
const ON_SOLID_RATIO = 1e-9;

function refuse(
  reason: ExactSectionRefusalReason,
  message: string
): ExactSectionRefusal {
  return { status: 'refused', reason, message };
}

const sub = (a: SectionPoint3, b: SectionPoint3): SectionPoint3 => [
  a[0] - b[0],
  a[1] - b[1],
  a[2] - b[2]
];
const cross = (a: SectionPoint3, b: SectionPoint3): SectionPoint3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0]
];
const dot = (a: SectionPoint3, b: SectionPoint3): number =>
  a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a: SectionPoint3): number => Math.hypot(a[0], a[1], a[2]);

function unitNormal(normal: SectionPoint3): SectionPoint3 {
  const length = norm(normal);
  if (!(length > 1e-12)) {
    throw new Error('Section plane normal is degenerate.');
  }
  return [normal[0] / length, normal[1] / length, normal[2] / length];
}

/**
 * The in-plane frame every section shares: deterministic from the normal, so
 * two exports of the same plane land on the same coordinates, and one frame
 * covers every face of a multi-region cut.
 *
 * The drawing's up axis is world +Z wherever the plane allows it, which is
 * what a sectional view is expected to look like — a vertical cut comes out
 * standing up, and a horizontal one (where +Z is the view direction) falls
 * back to +Y so that the plan keeps world X running to the right.
 */
export function sectionPlaneFrame(
  plane: ExactSectionPlane,
  millimeterScale = 1,
  modelUnitMm: number = millimeterScale
): DxfPlaneFrame {
  const normal = unitNormal(plane.normal);
  const up: SectionPoint3 = Math.abs(normal[2]) < 0.9 ? [0, 0, 1] : [0, 1, 0];
  const along = dot(up, normal);
  const v = unitNormal([
    up[0] - normal[0] * along,
    up[1] - normal[1] * along,
    up[2] - normal[2] * along
  ]);
  // u x v = normal, so the 2D frame is right-handed about the cut direction.
  return {
    origin: plane.origin,
    u: cross(v, normal),
    v,
    scale: millimeterScale,
    sampleDeflection: dxfSampleDeflection(modelUnitMm)
  };
}

export interface SectionWitness {
  /** Signed cross-section area; material sits to the left of each segment. */
  readonly area: number;
  /** Total length of the plane-crossing segments. */
  readonly perimeter: number;
  /** Signed distance range of the mesh from the plane. */
  readonly minDistance: number;
  readonly maxDistance: number;
}

/**
 * Cross-section area of a closed triangle mesh, measured independently of the
 * kernel's own section.
 *
 * Each triangle that straddles the plane contributes one segment, directed
 * `planeNormal x triangleNormal` so that material lies to its left. Summing
 * the shoelace term of those directed segments gives the enclosed area
 * directly: hole boundaries are traced the other way round and subtract
 * themselves, with no contour assembly, no welding tolerance, and no
 * dependence on the kernel's topology.
 */
export function tessellatedSectionWitness(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  plane: ExactSectionPlane
): SectionWitness {
  const normal = unitNormal(plane.normal);
  const frame = sectionPlaneFrame({ origin: plane.origin, normal });
  const origin = plane.origin;
  const pointOf = (index: number): SectionPoint3 => [
    positions[index * 3]!,
    positions[index * 3 + 1]!,
    positions[index * 3 + 2]!
  ];
  let area = 0;
  let perimeter = 0;
  let minDistance = Infinity;
  let maxDistance = -Infinity;
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const points = [
      pointOf(indices[i]!),
      pointOf(indices[i + 1]!),
      pointOf(indices[i + 2]!)
    ];
    const distances = points.map((point) => dot(sub(point, origin), normal));
    for (const distance of distances) {
      minDistance = Math.min(minDistance, distance);
      maxDistance = Math.max(maxDistance, distance);
    }
    const crossings: SectionPoint3[] = [];
    for (let j = 0; j < 3; j += 1) {
      const k = (j + 1) % 3;
      const a = distances[j]!;
      const b = distances[k]!;
      // Half-open classification: a vertex exactly on the plane counts as
      // positive, so a plane through a shared vertex or edge never yields the
      // same segment twice.
      if (a > 0 === b > 0) {
        continue;
      }
      const t = a / (a - b);
      const p = points[j]!;
      const q = points[k]!;
      crossings.push([
        p[0] + (q[0] - p[0]) * t,
        p[1] + (q[1] - p[1]) * t,
        p[2] + (q[2] - p[2]) * t
      ]);
    }
    if (crossings.length !== 2) {
      continue;
    }
    const triangleNormal = cross(
      sub(points[1]!, points[0]!),
      sub(points[2]!, points[0]!)
    );
    // The direction that keeps material to the left of the segment.
    const forward = cross(normal, triangleNormal);
    const [first, second] = crossings as [SectionPoint3, SectionPoint3];
    const oriented =
      dot(sub(second, first), forward) >= 0 ? [first, second] : [second, first];
    const p = oriented[0]!;
    const q = oriented[1]!;
    const pu = dot(sub(p, origin), frame.u);
    const pv = dot(sub(p, origin), frame.v);
    const qu = dot(sub(q, origin), frame.u);
    const qv = dot(sub(q, origin), frame.v);
    area += (pu * qv - qu * pv) / 2;
    perimeter += norm(sub(q, p));
  }
  return { area, perimeter, minDistance, maxDistance };
}

function sectionLoops(
  kernel: ExactSectionKernel,
  face: number,
  deflection: number
): { loops: ExactSectionLoop[] } | ExactSectionRefusal {
  const loops: ExactSectionLoop[] = [];
  for (const [index, wire] of kernel.getFaceWires(face).entries()) {
    const points: SectionPoint3[] = [];
    for (const edge of kernel.getWireEdges(wire)) {
      const flat = kernel.sampleEdge(edge, deflection);
      // Each edge's last sample is the next edge's first; dropping it keeps
      // the loop a clean closed polyline with no repeated point.
      for (let i = 0; i * 3 < flat.length - 3; i += 1) {
        points.push([flat[i * 3]!, flat[i * 3 + 1]!, flat[i * 3 + 2]!]);
      }
    }
    if (points.length < 3) {
      return refuse(
        'empty-section',
        'A cross-section boundary has fewer than three points.'
      );
    }
    loops.push({ kind: index === 0 ? 'outer' : 'inner', points });
  }
  if (loops.length === 0) {
    return refuse('empty-section', 'A cross-section face has no boundary.');
  }
  return { loops };
}

/** Enclosed area of one loop in the plane frame, sign discarded. */
function loopArea(
  loop: ExactSectionLoop,
  plane: ExactSectionPlane,
  frame: DxfPlaneFrame
): number {
  let total = 0;
  for (let i = 0; i < loop.points.length; i += 1) {
    const p = sub(loop.points[i]!, plane.origin);
    const q = sub(loop.points[(i + 1) % loop.points.length]!, plane.origin);
    total +=
      (dot(p, frame.u) * dot(q, frame.v) - dot(q, frame.u) * dot(p, frame.v)) /
      2;
  }
  return Math.abs(total);
}

/** A point partway along one boundary edge, away from its vertices. */
function edgeProbe(
  kernel: ExactSectionKernel,
  edge: number,
  deflection: number
): SectionPoint3 | null {
  if (kernel.getEdgeCurveType(edge) === 'LINE') {
    const ends = kernel.getEdgeVertices(edge);
    const a: SectionPoint3 = [ends[0]!, ends[1]!, ends[2]!];
    const b: SectionPoint3 = [ends[3]!, ends[4]!, ends[5]!];
    return norm(sub(b, a)) > 0
      ? [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]
      : null;
  }
  // A curved edge: the kernel's own samples lie on its curve, so the middle
  // one is a point of the edge well away from the vertices it shares.
  const flat = kernel.sampleEdge(edge, deflection);
  const count = Math.floor(flat.length / 3);
  if (count < 2) {
    return null;
  }
  const middle = Math.floor(count / 2);
  return [flat[middle * 3]!, flat[middle * 3 + 1]!, flat[middle * 3 + 2]!];
}

/**
 * Whether the section's boundary is the solid's own intersection curves, or
 * chords across them.
 *
 * A plane meets a solid's faces in curves that lie on those faces, so every
 * point of a true boundary edge is on the solid. The midpoint of a chord
 * across a curved face is not: it sits a sagitta inside the hole or the
 * material. One sample per edge is enough to tell — a straight line through
 * three points of a cylinder, cone or sphere lies in it — and unlike the
 * tessellated witness it is measured against the solid's analytic surfaces,
 * so no chord tolerance can hide it. `tolerance` is how far from the solid
 * still counts as on it, in document units.
 *
 * It reads what the kernel RETURNED rather than assuming how it sections a
 * curved face: a kernel that hands back circle edges for the same cut passes
 * this unchanged, and its section is exact.
 *
 * It answers exact or approximate and puts no number on the difference. Two
 * were tried and both understated. The distance from a chord's midpoint to
 * the solid runs along the surface normal, and where the surface leans away
 * from the plane the gap within the plane is longer by the sine of the angle
 * between them. Walking within the plane until the kernel says "on the
 * solid" finds the NEAREST boundary, which need not be the arc the chord
 * replaces: with a thin wall just inside an outer chord the walk stops at
 * that wall, a thousandth of a unit away, while the arc is twelve times
 * farther and the area eight times further out than the figure claimed.
 * Bounding a chord against its own curve needs the curve, and that is the
 * kernel's to return.
 */
export function sectionBoundaryCheck(
  kernel: ExactSectionKernel,
  solid: number,
  faces: readonly number[],
  deflection: number,
  tolerance: number
): SectionBoundaryFidelity {
  // Taken in full, then measured: the same points against the same
  // tolerance whether the verdict is wanted now or deferred.
  return sectionBoundaryVerdict(
    kernel,
    solid,
    sectionBoundaryProbes(kernel, solid, faces, deflection, tolerance)
  );
}

/**
 * What {@link sectionBoundaryCheck} reads of a section, taken so that its
 * verdict can be settled later (see `deferBoundaryCheck`):
 *
 * - `planar`: the solid has no curved face, so the boundary is exact and
 *   there is nothing to check.
 * - `unverifiable`: a probe could not be taken, so the boundary cannot be
 *   shown exact — the deferred verdict is `approximate`.
 * - `probes`: one point per boundary edge, as the immediate check takes
 *   them, each of which has to lie within `tolerance` of the solid.
 */
export type SectionBoundaryProbes =
  | { readonly kind: 'planar' }
  | { readonly kind: 'unverifiable' }
  | {
      readonly kind: 'probes';
      /** Flat `[x, y, z, ...]`, in document space. */
      readonly points: Float64Array;
      readonly tolerance: number;
    };

/** The probes of {@link sectionBoundaryCheck}, without measuring them. */
export function sectionBoundaryProbes(
  kernel: ExactSectionKernel,
  solid: number,
  faces: readonly number[],
  deflection: number,
  tolerance: number
): SectionBoundaryProbes {
  // Planes meet planes in straight lines, so a solid with no curved face has
  // no curve for a chord to stand in for. (Cavity shells are listed too.)
  const curved = Array.from(kernel.getSolidFaces(solid)).some(
    (face) => kernel.getSurfaceType(face) !== 'plane'
  );
  if (!curved) {
    return { kind: 'planar' };
  }
  const points: number[] = [];
  try {
    for (const face of faces) {
      for (const wire of kernel.getFaceWires(face)) {
        for (const edge of kernel.getWireEdges(wire)) {
          const point = edgeProbe(kernel, edge, deflection);
          if (point) {
            points.push(point[0], point[1], point[2]);
          }
        }
      }
    }
  } catch {
    // An edge that cannot even be probed cannot be shown to lie on the
    // solid; the verdict that follows is never `exact`.
    return { kind: 'unverifiable' };
  }
  return { kind: 'probes', points: new Float64Array(points), tolerance };
}

/**
 * The deferred half of {@link sectionBoundaryCheck}: `exact` only when
 * every probe lies on `solid`, which must be the solid the probes were taken
 * from — the caller proves that, by handle identity in the same kernel.
 */
export function sectionBoundaryVerdict(
  kernel: Pick<ExactSectionKernel, 'pointToSolidDistance'>,
  solid: number,
  probes: SectionBoundaryProbes
): SectionBoundaryFidelity {
  const steps = boundaryVerdictSteps(kernel, solid, probes);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/**
 * {@link sectionBoundaryVerdict}, awaiting `between` before each probe, so
 * that a check of many curved edges can let a caller read its messages
 * and stop it — `between` throws to stop it. The verdict is the same.
 */
export async function sectionBoundaryVerdictCooperatively(
  kernel: Pick<ExactSectionKernel, 'pointToSolidDistance'>,
  solid: number,
  probes: SectionBoundaryProbes,
  between: () => Promise<void> | void
): Promise<SectionBoundaryFidelity> {
  const steps = boundaryVerdictSteps(kernel, solid, probes);
  for (;;) {
    const paused = between();
    if (paused) await paused;
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** The verdict, one probe per step. */
function* boundaryVerdictSteps(
  kernel: Pick<ExactSectionKernel, 'pointToSolidDistance'>,
  solid: number,
  probes: SectionBoundaryProbes
): Generator<void, SectionBoundaryFidelity, void> {
  if (probes.kind === 'planar') {
    return 'exact';
  }
  if (probes.kind === 'unverifiable') {
    return 'approximate';
  }
  const { points, tolerance } = probes;
  for (let i = 0; i + 2 < points.length; i += 3) {
    if (i > 0) yield;
    let distance: number;
    try {
      distance = kernel.pointToSolidDistance(
        points[i]!,
        points[i + 1]!,
        points[i + 2]!,
        solid
      )[0]!;
    } catch {
      return 'approximate';
    }
    // Written so that a NaN is a failure to show it, not a pass.
    if (!(distance <= tolerance)) {
      return 'approximate';
    }
  }
  return 'exact';
}

/** A solid's witness tessellation, copied out of the kernel. */
export interface SectionWitnessMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
}

/** Default byte budget of a {@link SectionWitnessMeshCache}. */
export const SECTION_WITNESS_MESH_CACHE_BYTES = 64 * 1024 * 1024;

/**
 * Witness tessellations by solid handle and chord tolerance, for one
 * kernel. A solid sectioned again — the slider released somewhere else on
 * an unchanged model — reuses its tessellation instead of meshing it again.
 *
 * Keyed by handle identity, the same proof of unchanged geometry the
 * adapter's measured-shape cache rests on: within one kernel a handle is
 * never reused for a different entity. Each hit is still checked against
 * the solid's live face handles, and an entry from another kernel is never
 * served. The owner clears it whenever its history kernel is rebuilt or
 * dropped.
 */
export class SectionWitnessMeshCache {
  private kernel: object | null = null;
  private readonly entries = new Map<
    string,
    { faces: string; mesh: SectionWitnessMesh; bytes: number }
  >();
  private bytes = 0;
  /** Tessellations served from the cache, and taken from the kernel. */
  hits = 0;
  misses = 0;

  constructor(private readonly maxBytes = SECTION_WITNESS_MESH_CACHE_BYTES) {}

  mesh(
    kernel: Pick<ExactSectionKernel, 'tessellateSolid' | 'getSolidFaces'>,
    solid: number,
    deflection: number
  ): SectionWitnessMesh {
    if (this.kernel !== kernel) {
      this.clear();
      this.kernel = kernel;
    }
    const key = `${solid}:${deflection}`;
    const faces = Array.from(kernel.getSolidFaces(solid)).join(',');
    const held = this.entries.get(key);
    if (held && held.faces === faces) {
      // Most recently used last.
      this.entries.delete(key);
      this.entries.set(key, held);
      this.hits += 1;
      return held.mesh;
    }
    if (held) {
      this.drop(key);
    }
    this.misses += 1;
    const tessellated = kernel.tessellateSolid(solid, deflection);
    let mesh: SectionWitnessMesh;
    try {
      mesh = {
        positions: Float64Array.from(tessellated.positions),
        indices: Uint32Array.from(tessellated.indices)
      };
    } finally {
      tessellated.free();
    }
    const bytes = mesh.positions.byteLength + mesh.indices.byteLength;
    if (bytes <= this.maxBytes) {
      this.entries.set(key, { faces, mesh, bytes });
      this.bytes += bytes;
      for (const oldest of this.entries.keys()) {
        if (this.bytes <= this.maxBytes) break;
        this.drop(oldest);
      }
    }
    return mesh;
  }

  /**
   * Keep only the tessellations of `solids` in `kernel`: the others are of
   * solids a rebuild has replaced, or of another kernel altogether.
   */
  retain(kernel: object, solids: ReadonlySet<number>): void {
    if (this.kernel !== kernel) {
      this.clear();
      return;
    }
    for (const key of [...this.entries.keys()]) {
      if (!solids.has(Number(key.slice(0, key.indexOf(':'))))) this.drop(key);
    }
  }

  /** Forget every tessellation: the kernel's solids are not these any more. */
  clear(): void {
    this.entries.clear();
    this.bytes = 0;
    this.kernel = null;
  }

  get size(): number {
    return this.entries.size;
  }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.bytes -= entry.bytes;
  }
}

/**
 * Compute the kernel's section of one solid, or refuse with a named reason.
 *
 * A success is not yet a claim of exactness: `boundary` says whether the
 * outline is the solid's own curves or a polygon across them.
 *
 * The returned face handles live in the kernel arena and stay valid only as
 * long as the caller's build does; the loops and triangles are copies and
 * outlive it.
 */
export function exactSolidSection(
  kernel: ExactSectionKernel,
  solid: number,
  requestedPlane: ExactSectionPlane,
  options: ExactSectionOptions = {}
): ExactSectionOutcome {
  const plane: ExactSectionPlane = {
    origin: requestedPlane.origin,
    normal: unitNormal(requestedPlane.normal)
  };
  const box = kernel.boundingBox(solid);
  const extents: [number, number, number] = [
    box[3]! - box[0]!,
    box[4]! - box[1]!,
    box[5]! - box[2]!
  ];
  const deflection =
    options.deflection ??
    displayTessellationForExtents(...extents).linearDeflection;
  const grazeTolerance = Math.max(...extents.map(Math.abs), 1) * GRAZE_RATIO;

  let witness: SectionWitness;
  if (options.witnessMeshes) {
    const mesh = options.witnessMeshes.mesh(kernel, solid, deflection);
    witness = tessellatedSectionWitness(mesh.positions, mesh.indices, plane);
  } else {
    const solidMesh = kernel.tessellateSolid(solid, deflection);
    try {
      witness = tessellatedSectionWitness(
        solidMesh.positions,
        solidMesh.indices,
        plane
      );
    } finally {
      solidMesh.free();
    }
  }
  // A plane flush with a face has material on one side only. The kernel
  // answers that with the face itself — a full outline of an uncut body.
  if (
    witness.minDistance >= -grazeTolerance ||
    witness.maxDistance <= grazeTolerance
  ) {
    return refuse(
      'plane-misses-body',
      'The section plane does not pass through this body.'
    );
  }

  let faces: number[];
  try {
    faces = Array.from(
      kernel.section(
        solid,
        plane.origin[0],
        plane.origin[1],
        plane.origin[2],
        plane.normal[0],
        plane.normal[1],
        plane.normal[2]
      )
    );
  } catch (error) {
    return refuse(
      'kernel-refused',
      error instanceof Error
        ? `The kernel could not section this body: ${error.message}`
        : 'The kernel could not section this body.'
    );
  }
  if (faces.length === 0) {
    return refuse(
      'empty-section',
      'The kernel returned no cross-section for a plane that cuts this body.'
    );
  }

  const frame = sectionPlaneFrame(plane);
  let area = 0;
  const loops: ExactSectionLoop[] = [];
  const positions: number[] = [];
  const indices: number[] = [];
  for (const face of faces) {
    const surface = kernel.getSurfaceType(face);
    if (surface !== 'plane') {
      return refuse(
        'non-planar-section',
        `The kernel returned a ${surface} cross-section face; a section curve must be planar.`
      );
    }
    area += kernel.faceArea(face, deflection);
    const faceLoops = sectionLoops(kernel, face, deflection);
    if ('status' in faceLoops) {
      return faceLoops;
    }
    // The kernel documents "outer wire first, then inner/hole wires". Verify
    // it rather than assume it: a hole taken for the outer boundary would
    // export a plausible, wrong outline.
    const areas = faceLoops.loops.map((loop) => loopArea(loop, plane, frame));
    if (areas.some((value, index) => index > 0 && value > areas[0]!)) {
      return refuse(
        'wire-order-unverified',
        'The kernel did not return the outer cross-section boundary first.'
      );
    }
    loops.push(...faceLoops.loops);
    const mesh = kernel.tessellateFace(face, deflection);
    try {
      const base = positions.length / 3;
      for (const value of mesh.positions) {
        positions.push(value);
      }
      for (const index of mesh.indices) {
        indices.push(base + index);
      }
    } finally {
      mesh.free();
    }
  }

  const areaTolerance =
    deflection * witness.perimeter +
    (options.areaEpsilon ?? DEFAULT_AREA_EPSILON);
  const witnessArea = Math.abs(witness.area);
  if (Math.abs(area - witnessArea) > areaTolerance) {
    return refuse(
      'area-mismatch',
      `The kernel's cross-section area (${area.toFixed(4)}) disagrees with the tessellated witness (${witnessArea.toFixed(4)}) by more than ${areaTolerance.toFixed(4)}.`
    );
  }

  // The body's own size, in its own units — not `grazeTolerance`, whose
  // one-unit floor would make this verdict depend on them.
  const onSolidTolerance = Math.max(...extents.map(Math.abs)) * ON_SOLID_RATIO;
  const deferred =
    !options.skipBoundaryCheck && options.deferBoundaryCheck
      ? sectionBoundaryProbes(
          kernel,
          solid,
          faces,
          deflection,
          onSolidTolerance
        )
      : undefined;
  return {
    status: 'ok',
    faces,
    area,
    witnessArea,
    areaTolerance,
    boundary: options.skipBoundaryCheck
      ? 'approximate'
      : deferred
        ? // Nothing to check (no curved face) is settled now; anything
          // else is unchecked, and an unchecked boundary is not exact.
          deferred.kind === 'planar'
          ? 'exact'
          : 'approximate'
        : sectionBoundaryCheck(
            kernel,
            solid,
            faces,
            deflection,
            onSolidTolerance
          ),
    loops,
    positions: new Float32Array(positions),
    indices: new Uint32Array(indices),
    ...(deferred && deferred.kind !== 'planar'
      ? { boundaryProbes: deferred }
      : {})
  };
}

/**
 * The section's boundary as 2D DXF entities, in millimetres: each kernel edge
 * as the kernel holds it, so a boundary reported `approximate` is written as
 * the straight segments it is.
 *
 * Every face shares one frame derived from the cutting plane itself, so the
 * regions of a multi-region cut stay in register with each other — a per-face
 * frame would scatter them around their own local origins.
 */
export function sectionDxfEntities(
  kernel: ExactSectionKernel,
  faces: readonly number[],
  plane: ExactSectionPlane,
  millimeterScale: number,
  /** Millimetres per model unit; differs from the scale for a non-mm export. */
  modelUnitMm: number = millimeterScale
): DxfEntity[] {
  if (!(millimeterScale > 0) || !Number.isFinite(millimeterScale)) {
    throw new Error(`DXF export: invalid unit scale ${millimeterScale}.`);
  }
  const frame = sectionPlaneFrame(plane, millimeterScale, modelUnitMm);
  const entities: DxfEntity[] = [];
  for (const face of faces) {
    for (const wire of kernel.getFaceWires(face)) {
      for (const edge of kernel.getWireEdges(wire)) {
        entities.push(...edgeDxfEntities(kernel, edge, frame));
      }
    }
  }
  if (entities.length === 0) {
    throw new Error('DXF export: the section produced no drawable entities.');
  }
  return entities;
}

/** One body's cross-section, as it crosses out of the kernel build. */
export interface SectionOutlineRegion {
  readonly bodyId: string;
  /** The true area only where `boundary` is `exact`. */
  readonly area: number;
  /** Whether the outline is the solid's own curves or chords across them. */
  readonly boundary: SectionBoundaryFidelity;
  readonly loops: readonly ExactSectionLoop[];
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /**
   * The boundary check was deferred (`deferBoundaryCheck`): `boundary` says
   * `approximate` until the check the report's `boundaryCheck` names says
   * otherwise.
   */
  readonly boundaryPending?: true;
}

/** A body the plane could not be sectioned through, and why. */
export interface SectionOutlineRefusal {
  readonly bodyId: string;
  readonly reason: ExactSectionRefusalReason;
  readonly message: string;
}

/**
 * The kernel's section of a whole document at one plane. Face handles stay
 * behind in the kernel arena: everything here is a copy the viewport and the
 * exporter can keep.
 */
export interface SectionOutlineReport {
  readonly plane: ExactSectionPlane;
  readonly regions: readonly SectionOutlineRegion[];
  readonly refusals: readonly SectionOutlineRefusal[];
  /**
   * Present when a region's boundary check was deferred: the token to settle
   * it with (`checkSectionBoundary`).
   */
  readonly boundaryCheck?: { readonly token: string };
}

/**
 * The settled boundary of each region of a report whose check was deferred,
 * in the report's region order. `null` when the check could not be run on
 * the solids the report was cut from — a newer section replaced it, or the
 * model changed — and the boundary stays unverified.
 */
export type SectionBoundaryReport = readonly SectionBoundaryFidelity[] | null;
