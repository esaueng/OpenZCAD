/**
 * What a refused exact boolean's own operands establish about the refusal.
 *
 * The kernel answers a boolean it cannot build with one code,
 * `exact_only_unattainable`, whatever stopped it, and the sentence written
 * for that code can only say "an approximate result was declined;
 * repositioning the overlap sometimes clears it". Three configurations that
 * refuse on the pin are readable from the operands themselves, and each has
 * a truer sentence (issues #2333, #2161 and #2175):
 *
 * - the tool of a Subtract lies wholly inside the target, so the body asked
 *   for is the target with a sealed internal cavity;
 * - a cylindrical face of one operand lies on a cylindrical face of the
 *   other, same axis and radius;
 * - one operand's boundary passes through a free-form (spline) face of the
 *   other.
 *
 * Each is recorded only on proof, and a check that cannot decide records
 * nothing: the refusal then keeps the words it had. Proof means the kernel's
 * own exact answers (its containment classifier, its analytic surface
 * records, its point classifier confirmed by the independent dual-method
 * one), never a volume cutoff and never a mesh standing in for a surface.
 * Meshes are used for one thing only, to pick points that lie on a face.
 *
 * This is diagnosis on the failure path, never a rescue: nothing here builds
 * the body the boolean refused.
 */
import { RemusKernel } from './remus-runtime';
import { MEASUREMENT_DEFLECTION } from './measurement-deflection';
import { surfaceTypeOf } from './exact-sync-memo';
import {
  COINCIDENT_CURVED_FACES_REASON,
  CREATES_SEALED_CAVITY_REASON,
  FREEFORM_FACE_CROSSED_REASON,
  kernelDetailString
} from './kernel-refusal';

/** The causes this module can establish for a refused boolean. */
export type EstablishedBooleanCause =
  | typeof CREATES_SEALED_CAVITY_REASON
  | typeof COINCIDENT_CURVED_FACES_REASON
  | typeof FREEFORM_FACE_CROSSED_REASON;

/** What a caller already knows about the operands of a refused boolean. */
export interface BooleanCauseOptions {
  /**
   * Operands the caller built from planes alone, such as a slab or a mask
   * box. None of their faces is a cylinder or free-form, so none is read:
   * a probe that runs inside a document sync would otherwise spend six
   * surface-class reads per refusal on a box it made itself.
   */
  planar?: readonly number[];
}

type Point = readonly [number, number, number];

/** The surface types the kernel holds analytically; anything else is free-form. */
const ANALYTIC_SURFACE_TYPES = new Set([
  'plane',
  'cylinder',
  'cone',
  'sphere',
  'torus'
]);

/**
 * How closely two cylinders' axes and radii must agree, as a fraction of
 * their own radius, to be the same surface. The kernel's records for two
 * faces cut from one cylinder agree to rounding, and a deliberate difference
 * is not coincidence however small: the R4 cutter on an R4.000001 cap
 * (2.5e-7 of the radius) builds. The bar is the surfaces' own size, never
 * the model's: on a lug blank 1,000 mm long, a bar scaled to the blank
 * (1e-6 mm) read the R5.000001 cutter as lying on the R5 boss.
 */
const SAME_SURFACE_RATIO = 1e-9;

/**
 * How far off the other operand's boundary a point of a coincident face may
 * lie, as a fraction of the face's own radius: well inside the 1e-6 mm a
 * deliberate R5.000001 cutter stands off the R5 boss, well outside the
 * rounding of a point moved analytically onto the cylinder.
 */
const ON_SURFACE_RATIO = 1e-8;

/** Points of one face tried as witnesses, at most. */
const FACE_SAMPLES = 96;

/** Faces of one operand examined for a cause, at most. */
const FACE_LIMIT = 256;

/** Points of a contained tool's boundary that must lie strictly inside. */
const CONTAINMENT_SAMPLES = 256;

function boundsOf(kernel: RemusKernel, solid: number): number[] | null {
  try {
    const box = Array.from(kernel.boundingBox(solid));
    return box.length === 6 && box.every(Number.isFinite) ? box : null;
  } catch {
    return null;
  }
}

function diagonal(box: readonly number[]): number {
  return Math.hypot(box[3]! - box[0]!, box[4]! - box[1]!, box[5]! - box[2]!);
}

/** Whether two boxes overlap or touch once each is grown by `slack`. */
function boxesMeet(
  a: readonly number[],
  b: readonly number[],
  slack: number
): boolean {
  return [0, 1, 2].every(
    (axis) =>
      a[axis]! <= b[axis + 3]! + slack && b[axis]! <= a[axis + 3]! + slack
  );
}

interface FaceSamples {
  /** Points on the face, strided over its mesh. */
  points: Point[];
  bounds: number[];
}

/**
 * Points on `face` and the box of its mesh, or null where the kernel cannot
 * mesh it.
 *
 * With `onto`, the points are the centroids of the mesh's triangles moved
 * onto the face's surface by the caller, who knows it analytically: a
 * centroid sits inside the face's boundary, but off a curved surface by up
 * to the chord deflection. Without it they are the mesh's own vertices,
 * which the kernel evaluates on the exact face; a centroid would not do
 * there, because a point 0.08 mm off a wall can be inside a body the wall
 * itself clears (the issue's bore, 0.026 mm from the spline wall).
 */
function sampleFace(
  kernel: RemusKernel,
  face: number,
  onto?: (point: Point) => Point | null
): FaceSamples | null {
  let mesh: ReturnType<RemusKernel['tessellateFace']>;
  try {
    mesh = kernel.tessellateFace(face, MEASUREMENT_DEFLECTION);
  } catch {
    return null;
  }
  try {
    const positions = mesh.positions;
    const indices = mesh.indices;
    const triangles = Math.floor(indices.length / 3);
    if (triangles === 0) return null;
    const bounds = [
      Infinity,
      Infinity,
      Infinity,
      -Infinity,
      -Infinity,
      -Infinity
    ];
    for (let offset = 0; offset + 2 < positions.length; offset += 3) {
      for (let axis = 0; axis < 3; axis += 1) {
        const value = positions[offset + axis]!;
        bounds[axis] = Math.min(bounds[axis]!, value);
        bounds[axis + 3] = Math.max(bounds[axis + 3]!, value);
      }
    }
    if (!bounds.every(Number.isFinite)) return null;
    const points: Point[] = [];
    if (!onto) {
      const vertices = Math.floor(positions.length / 3);
      const step = Math.max(1, Math.ceil(vertices / FACE_SAMPLES));
      for (let vertex = 0; vertex < vertices; vertex += step) {
        points.push([
          positions[vertex * 3]!,
          positions[vertex * 3 + 1]!,
          positions[vertex * 3 + 2]!
        ]);
      }
      return { points, bounds };
    }
    const stride = Math.max(1, Math.ceil(triangles / FACE_SAMPLES));
    for (let triangle = 0; triangle < triangles; triangle += stride) {
      const corner = (k: number): number => indices[triangle * 3 + k]! * 3;
      const [a, b, c] = [corner(0), corner(1), corner(2)];
      const centroid: Point = [
        (positions[a]! + positions[b]! + positions[c]!) / 3,
        (positions[a + 1]! + positions[b + 1]! + positions[c + 1]!) / 3,
        (positions[a + 2]! + positions[b + 2]! + positions[c + 2]!) / 3
      ];
      const point = onto(centroid);
      if (point && point.every(Number.isFinite)) points.push(point);
    }
    return { points, bounds };
  } finally {
    mesh.free();
  }
}

/**
 * Where `point` is relative to `solid` when both of the kernel's classifiers
 * agree, and null when they disagree, land on the boundary, or throw. The
 * exact B-rep classifier decides; the dual-method one (winding number and
 * ray casting) is an independent second opinion, so an answer here is never
 * one method's mistake.
 */
function agreedSide(
  kernel: RemusKernel,
  solid: number,
  point: Point,
  tolerance: number
): 'inside' | 'outside' | null {
  try {
    const exact = kernel.classifyPoint(
      solid,
      point[0],
      point[1],
      point[2],
      tolerance
    );
    if (exact !== 'inside' && exact !== 'outside') return null;
    return kernel.classifyPointRobust(
      solid,
      point[0],
      point[1],
      point[2],
      tolerance
    ) === exact
      ? exact
      : null;
  } catch {
    return null;
  }
}

interface CylinderSurface {
  origin: Point;
  axis: Point;
  radius: number;
}

function finitePoint(value: unknown): Point | null {
  if (Array.isArray(value)) {
    const [x, y, z] = value as unknown[];
    return value.length === 3 &&
      typeof x === 'number' &&
      typeof y === 'number' &&
      typeof z === 'number' &&
      [x, y, z].every(Number.isFinite)
      ? [x, y, z]
      : null;
  }
  if (value && typeof value === 'object') {
    const { x, y, z } = value as Record<string, unknown>;
    return typeof x === 'number' &&
      typeof y === 'number' &&
      typeof z === 'number' &&
      [x, y, z].every(Number.isFinite)
      ? [x, y, z]
      : null;
  }
  return null;
}

/** The kernel's own record of a cylindrical face's surface, or null. */
function cylinderOf(kernel: RemusKernel, face: number): CylinderSurface | null {
  try {
    if (surfaceTypeOf(kernel, face) !== 'cylinder') return null;
    const record: unknown = JSON.parse(kernel.getAnalyticSurfaceParams(face));
    if (!record || typeof record !== 'object') return null;
    const { origin, axis, radius } = record as Record<string, unknown>;
    const at = finitePoint(origin);
    const along = finitePoint(axis);
    if (!at || !along || typeof radius !== 'number') return null;
    const length = Math.hypot(...along);
    if (!(length > 0) || !(radius > 0) || !Number.isFinite(radius)) return null;
    return {
      origin: at,
      axis: [along[0] / length, along[1] / length, along[2] / length],
      radius
    };
  } catch {
    return null;
  }
}

/** The distance from `point` to the axis line of `cylinder`. */
function axisDistance(cylinder: CylinderSurface, point: Point): number {
  const offset = [0, 1, 2].map((axis) => point[axis]! - cylinder.origin[axis]!);
  const along =
    offset[0]! * cylinder.axis[0] +
    offset[1]! * cylinder.axis[1] +
    offset[2]! * cylinder.axis[2];
  return Math.hypot(
    ...[0, 1, 2].map((axis) => offset[axis]! - along * cylinder.axis[axis]!)
  );
}

/** `point` moved along its radius onto the surface of `cylinder`. */
function ontoCylinder(cylinder: CylinderSurface, point: Point): Point | null {
  const offset = [0, 1, 2].map((axis) => point[axis]! - cylinder.origin[axis]!);
  const along =
    offset[0]! * cylinder.axis[0] +
    offset[1]! * cylinder.axis[1] +
    offset[2]! * cylinder.axis[2];
  const foot = [0, 1, 2].map(
    (axis) => cylinder.origin[axis]! + along * cylinder.axis[axis]!
  );
  const radial = [0, 1, 2].map((axis) => point[axis]! - foot[axis]!);
  const length = Math.hypot(...radial);
  if (!(length > 0)) return null;
  const scale = cylinder.radius / length;
  return [
    foot[0]! + radial[0]! * scale,
    foot[1]! + radial[1]! * scale,
    foot[2]! + radial[2]! * scale
  ];
}

/**
 * Whether two cylinder records hold one radius, at the radius's own scale.
 *
 * A radius is a length the kernel records as it was given, wherever the
 * cylinder sits, so where it sits allows it nothing: moved 1e10 mm from the
 * origin, the R5 boss is still recorded as 5 and the R5.000001 cutter as
 * 5.000001907348633, and a bar widened by the rounding of their coordinates
 * (1.8e-5 mm there) read the two as one surface.
 */
function sameRadius(a: CylinderSurface, b: CylinderSurface): boolean {
  return (
    Math.abs(a.radius - b.radius) <=
    Math.max(a.radius, b.radius) * SAME_SURFACE_RATIO
  );
}

/**
 * The bar two cylinders' axis lines must agree to, in model units: their
 * own radius's share, and no finer than the rounding of where they sit. An
 * axis is a position, and a position far from the origin is only held to
 * the spacing of the numbers there.
 */
function sameAxisTolerance(a: CylinderSurface, b: CylinderSurface): number {
  const placement = Math.max(
    ...a.origin.map(Math.abs),
    ...b.origin.map(Math.abs)
  );
  return Math.max(
    Math.max(a.radius, b.radius) * SAME_SURFACE_RATIO,
    placement * 8 * Number.EPSILON
  );
}

/**
 * Whether two records describe one cylinder: one axis line, one radius.
 * `reach` is the length of the face being matched, along which the two axes
 * must stay together.
 */
function sameCylinder(
  a: CylinderSurface,
  b: CylinderSurface,
  reach: number
): boolean {
  if (!sameRadius(a, b)) return false;
  const tolerance = sameAxisTolerance(a, b);
  // Two points of `b`'s axis a face length apart must both lie on `a`'s.
  const far: Point = [
    b.origin[0] + b.axis[0] * reach,
    b.origin[1] + b.axis[1] * reach,
    b.origin[2] + b.axis[2] * reach
  ];
  return (
    axisDistance(a, b.origin) <= tolerance && axisDistance(a, far) <= tolerance
  );
}

/**
 * Whether a cylindrical face of one operand lies on a cylindrical face of
 * the other over a shared stretch.
 *
 * Two faces on one cylinder (the kernel's own axis, origin and radius agree
 * to rounding) need not overlap: a bore and a boss further along one axis
 * share a surface and no area. So the faces must also share points. A point
 * of one face, moved exactly onto the common cylinder, that both classifiers
 * place on the other operand's boundary lies on a face of that operand, and
 * of that operand's faces only the one on this cylinder can hold more than
 * a curve's worth of such points; two distinct points settle it.
 *
 * Measured on the pin (issue #2161): the R4 cutter on the R4 cap of a
 * capsule, and a cylinder cut out of the lug it was fused into, both refuse
 * as `exact_only_unattainable`. The same-domain pass pairs the two faces
 * and the assembly then keeps both, so the result is rejected as
 * non-manifold.
 */
function coincidentCylinders(
  kernel: RemusKernel,
  a: number,
  b: number,
  planar: readonly number[]
): boolean {
  if (planar.includes(a) || planar.includes(b)) return false;
  const cylinders = (solid: number) =>
    Array.from(kernel.getSolidFaces(solid))
      .slice(0, FACE_LIMIT)
      .map((face) => ({ face, surface: cylinderOf(kernel, face) }))
      .filter(
        (entry): entry is { face: number; surface: CylinderSurface } =>
          entry.surface !== null
      );
  const onBoundary = (
    solid: number,
    point: Point,
    tolerance: number
  ): boolean => {
    try {
      return (
        kernel.classifyPoint(solid, point[0], point[1], point[2], tolerance) ===
          'boundary' &&
        kernel.classifyPointRobust(
          solid,
          point[0],
          point[1],
          point[2],
          tolerance
        ) === 'boundary'
      );
    } catch {
      return false;
    }
  };
  const ofA = cylinders(a);
  const ofB = cylinders(b);
  for (const [own, otherSolid, others] of [
    [ofA, b, ofB],
    [ofB, a, ofA]
  ] as const) {
    for (const { face, surface } of own) {
      // The radii first, before the face is meshed for its length.
      const candidates = others.filter((other) =>
        sameRadius(surface, other.surface)
      );
      if (candidates.length === 0) continue;
      const samples = sampleFace(kernel, face, (point) =>
        ontoCylinder(surface, point)
      );
      if (!samples) continue;
      const reach = Math.max(diagonal(samples.bounds), surface.radius);
      if (
        !candidates.some((other) => sameCylinder(surface, other.surface, reach))
      ) {
        continue;
      }
      const tolerance = surface.radius * ON_SURFACE_RATIO;
      let shared = 0;
      for (const point of samples.points) {
        if (onBoundary(otherSolid, point, tolerance)) shared += 1;
        if (shared >= 2) return true;
      }
    }
  }
  return false;
}

/**
 * Whether the boundary of one operand passes through a free-form face of
 * the other.
 *
 * A face is connected, so one that holds a point strictly inside the other
 * operand and a point strictly outside it is crossed by that operand's
 * boundary somewhere between them. Both points are placed by both
 * classifiers. A face the samples do not straddle proves nothing and
 * records nothing.
 *
 * Measured on the pin (issue #2175): an R6 bore that breaks out through the
 * wall extruded from a cubic spline refuses as `exact_only_unattainable`
 * ("incomplete chart partition" natively), as do a box notch and a blind
 * slot through the same wall, while the same bore builds with the wall
 * 0.026 mm clear of it.
 */
function crossesFreeformFace(
  kernel: RemusKernel,
  a: number,
  b: number,
  boxes: readonly [readonly number[], readonly number[]],
  size: number,
  planar: readonly number[]
): boolean {
  const tolerance = size * 1e-7;
  for (const [owner, other, otherBox] of [
    [a, b, boxes[1]],
    [b, a, boxes[0]]
  ] as const) {
    if (planar.includes(owner)) continue;
    let faces: number[];
    try {
      faces = Array.from(kernel.getSolidFaces(owner)).slice(0, FACE_LIMIT);
    } catch {
      continue;
    }
    for (const face of faces) {
      let type: string;
      try {
        type = surfaceTypeOf(kernel, face);
      } catch {
        continue;
      }
      if (ANALYTIC_SURFACE_TYPES.has(type)) continue;
      const samples = sampleFace(kernel, face);
      if (!samples || !boxesMeet(samples.bounds, otherBox, tolerance)) continue;
      let inside = false;
      let outside = false;
      for (const point of samples.points) {
        const side = agreedSide(kernel, other, point, tolerance);
        inside ||= side === 'inside';
        outside ||= side === 'outside';
        if (inside && outside) return true;
      }
    }
  }
  return false;
}

/**
 * The kernel's wording for a subtraction that leaves nothing because its
 * target lies wholly inside its tool, measured on the pin: `empty result:
 * Cut with target fully contained in tool`. The same wording the refusal
 * module reads; identical solids are answered differently (`Cut of identical
 * solids`) and are not containment of one body in a larger one.
 */
const FULLY_CONTAINED = /^empty result\b.*\bfully contained\b/i;

/**
 * Whether the tool of a refused Subtract lies wholly inside its target, so
 * the body it should build is the target with a sealed internal cavity.
 *
 * Containment is the kernel's own exact answer: the subtraction the other
 * way round, tool minus target, comes back as "target fully contained in
 * tool". That holds for a tool lying against the target's wall from inside
 * as well, and a cut there opens a pocket, not a cavity. So no sampled point
 * of the tool's boundary may reach the target's: every one must be placed
 * strictly inside the target by both classifiers. The samples are the tool's
 * own mesh vertices, which lie on its exact faces.
 *
 * The reverse subtraction runs in a kernel of its own, fed by the operands'
 * serialized form and freed afterwards, so the document's arena is only read
 * (as for the sealed-cavity diagnosis in `exact-boolean-refusal.ts`).
 *
 * Measured on Remus 2026.3.25 (issue #2333): a sphere or box inside a torus
 * refuses as `exact_only_unattainable`, while a sphere or torus inside a
 * sphere (refused through 2026.3.8), a torus inside a box, a cylinder or
 * another torus and a sphere inside a cone build. Torus R20 r3 minus the coaxial
 * r1.8 torus, the issue's case, refused the same way through Remus
 * 2026.1.210, its two untouched toroidal faces discarded as "degenerate
 * slivers"; Remus c1aa1cd (esaueng/remus#2319) keeps the inner one as a
 * shell of its own.
 */
function toolInsideTarget(
  kernel: RemusKernel,
  target: number,
  tool: number,
  size: number
): boolean {
  let scratch: RemusKernel | null = null;
  try {
    const isolated = new RemusKernel();
    scratch = isolated;
    const own = isolated.deserializeSolids(
      kernel.serializeSolids(Uint32Array.of(target, tool))
    );
    const [ownTarget, ownTool] = [own[0], own[1]];
    if (own.length !== 2 || ownTarget === undefined || ownTool === undefined) {
      return false;
    }
    const reverse = isolated.cutDetailed(ownTool, ownTarget);
    if (
      reverse.status === 'ok' ||
      !FULLY_CONTAINED.test(
        kernelDetailString(reverse.details ?? {}, 'message') ?? ''
      )
    ) {
      return false;
    }
  } catch {
    return false;
  } finally {
    scratch?.free();
  }

  const tolerance = size * 1e-7;
  let mesh: ReturnType<RemusKernel['tessellateSolid']>;
  try {
    mesh = kernel.tessellateSolid(tool, MEASUREMENT_DEFLECTION);
  } catch {
    return false;
  }
  try {
    const positions = mesh.positions;
    const vertices = Math.floor(positions.length / 3);
    if (vertices === 0) return false;
    const stride = Math.max(1, Math.ceil(vertices / CONTAINMENT_SAMPLES));
    for (let vertex = 0; vertex < vertices; vertex += stride) {
      const point: Point = [
        positions[vertex * 3]!,
        positions[vertex * 3 + 1]!,
        positions[vertex * 3 + 2]!
      ];
      if (agreedSide(kernel, target, point, tolerance) !== 'inside') {
        return false;
      }
    }
    return true;
  } finally {
    mesh.free();
  }
}

/**
 * What the operands of a refused boolean establish about why it refused, or
 * null where they establish nothing.
 *
 * Coincident faces are read first: a tool lying against its target from
 * inside is contained as well, and the coincidence is the truer account of
 * it. `a` is the target of a Subtract and `b` its tool.
 */
export function establishedBooleanCause(
  kernel: RemusKernel,
  operation: 'cut' | 'fuse' | 'intersect',
  a: number,
  b: number,
  options: BooleanCauseOptions = {}
): EstablishedBooleanCause | null {
  const planar = options.planar ?? [];
  try {
    const boxA = boundsOf(kernel, a);
    const boxB = boundsOf(kernel, b);
    if (!boxA || !boxB) return null;
    const size = Math.max(diagonal(boxA), diagonal(boxB));
    if (!(size > 0) || !boxesMeet(boxA, boxB, size * 1e-7)) return null;
    if (
      operation !== 'intersect' &&
      coincidentCylinders(kernel, a, b, planar)
    ) {
      return COINCIDENT_CURVED_FACES_REASON;
    }
    if (operation === 'cut' && toolInsideTarget(kernel, a, b, size)) {
      return CREATES_SEALED_CAVITY_REASON;
    }
    if (crossesFreeformFace(kernel, a, b, [boxA, boxB], size, planar)) {
      return FREEFORM_FACE_CROSSED_REASON;
    }
    return null;
  } catch {
    // The diagnosis could not run; the refusal it was explaining stands.
    return null;
  }
}
