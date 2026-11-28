/**
 * Consumer-side acceptance gates for results the kernel reports as built.
 *
 * Some kernel operations return `ok` with geometry that contradicts their own
 * inputs: a subtract that hands back the target untouched although the tool
 * provably overlaps it, or a wall resize that leaves the blend along the wall
 * behind and caps it off with a new face. Every structural check passes on
 * such a body — it is closed, valid and exact — so nothing downstream can see
 * the defect. These gates compare the result against what the operation is
 * defined to do, and refuse by name when it did not.
 *
 * Each gate only refuses on proof: a point the kernel itself classifies
 * inside both operands, a point the operands' own tessellations enclose with
 * a margin of several chord deflections, or a face census the kernel itself
 * reports. A gate that cannot decide accepts, so the gates never guess a
 * nearest face and never turn an unmeasurable case into a refusal.
 *
 * The refusals are typed ({@link ResultAcceptanceRefusal}) so a consumer can
 * tell "the kernel's result failed our acceptance check" from prose. The
 * adapter's own code stands in for the kernel's, which gave none: the kernel
 * reported success.
 *
 * Measured in the K10 combination matrix
 * (docs/plans/kernel-robustness-plan-2026-11-05.md, "Matrix results").
 */
import type { Vec3 } from '@openzcad/geometry';
import { KernelRefusal, type KernelRefusalCategory } from './kernel-refusal';
import type { RemusKernel } from './remus-runtime';
import { measureFaceGeometry } from './exact-measure';
import { edgeToFaceMapOf, surfaceTypeOf } from './exact-sync-memo';
import { MEASUREMENT_DEFLECTION } from './exact-witnesses';

/** The adapter's codes for a result it refused after the kernel built it. */
export type ResultAcceptanceCode =
  | 'cut_gained_material'
  | 'cut_kept_tool_material'
  | 'intersect_kept_outside_material'
  | 'resize_left_blend_behind'
  | 'resize_volume_mismatch';

/**
 * A result the kernel reported as built and the adapter refused.
 *
 * `family` is `validation`: the operation ran, and the body it produced
 * failed a check made after it. `category` follows the kernel's taxonomy so
 * the web app's sentence table can answer for it like any other refusal.
 */
export class ResultAcceptanceRefusal extends KernelRefusal {
  readonly acceptanceCode: ResultAcceptanceCode;

  constructor(init: {
    code: ResultAcceptanceCode;
    category: KernelRefusalCategory;
    /** The whole product sentence, starting with its own heading. */
    headline: string;
    /** What the check measured, kept behind the headline as detail. */
    detail: string;
  }) {
    super({
      family: 'validation',
      category: init.category,
      kernelCode: init.code,
      kernelMessage: init.detail,
      reason: init.headline,
      message: `${init.headline}\nAcceptance check ${init.code}: ${init.detail}`
    });
    this.name = 'ResultAcceptanceRefusal';
    this.acceptanceCode = init.code;
  }
}

/** Grid points per axis searched for a shared-material witness. */
const WITNESS_GRID = 8;

function formatPoint(point: readonly number[]): string {
  return `(${point.map((value) => Number(value.toPrecision(6))).join(', ')})`;
}

/**
 * A point the kernel classifies strictly inside the target, the tool and the
 * cut result — proof that the cut kept material it was asked to remove — or
 * null when the search finds none.
 *
 * Only for a subtract whose overlap could not be measured (the exact
 * intersect refused): with a measured overlap the removed-volume gate in the
 * Boolean builder already answers. The search is a deterministic grid over
 * the two bounding boxes' overlap, so it can miss a thin overlap; missing one
 * accepts the result, it never refuses one. A strictly interior point of
 * both operands has a neighbourhood of shared material, which a correct cut
 * removes entirely, so a single such point still inside the result settles
 * it.
 */
export function cutRetainedToolMaterialWitness(
  kernel: RemusKernel,
  target: number,
  tool: number,
  result: number
): readonly [number, number, number] | null {
  const a = kernel.boundingBox(target);
  const b = kernel.boundingBox(tool);
  const low = [0, 1, 2].map((axis) => Math.max(a[axis]!, b[axis]!));
  const high = [0, 1, 2].map((axis) => Math.min(a[axis + 3]!, b[axis + 3]!));
  const spans = low.map((value, axis) => high[axis]! - value);
  if (spans.some((span) => !(span > 0))) return null;
  // Classification tolerance at one part per billion of the overlap, the
  // same relative floor the shared-volume measurement uses.
  const tolerance = Math.max(Math.hypot(...spans) * 1e-9, 1e-12);
  const inside = (solid: number, point: readonly number[]): boolean => {
    try {
      return (
        kernel.classifyPoint(
          solid,
          point[0]!,
          point[1]!,
          point[2]!,
          tolerance
        ) === 'inside'
      );
    } catch {
      return false;
    }
  };
  for (let i = 0; i < WITNESS_GRID; i += 1) {
    for (let j = 0; j < WITNESS_GRID; j += 1) {
      for (let k = 0; k < WITNESS_GRID; k += 1) {
        const point = [i, j, k].map(
          (step, axis) =>
            low[axis]! + ((step + 0.5) / WITNESS_GRID) * spans[axis]!
        ) as [number, number, number];
        if (
          inside(tool, point) &&
          inside(target, point) &&
          inside(result, point)
        ) {
          return point;
        }
      }
    }
  }
  return null;
}

/** The refusal for a cut that kept material its tool overlaps. */
export function cutKeptToolMaterialRefusal(
  operation: 'subtract' | 'cut',
  point: readonly number[]
): ResultAcceptanceRefusal {
  return new ResultAcceptanceRefusal({
    code: 'cut_kept_tool_material',
    category: 'internal',
    headline:
      `${operation === 'subtract' ? 'Subtract' : 'Cut'} refused: the exact ` +
      'kernel returned the target without removing the material the tool ' +
      'overlaps. The target and tools were left unchanged.',
    detail:
      `the kernel reported the cut as built, but point ${formatPoint(point)} ` +
      'lies inside the target, the tool and the result.'
  });
}

/** Which operand an intersect witness lies outside of. */
export type IntersectWitnessOperand = 'target' | 'tool';

export interface IntersectOutsideMaterialWitness {
  point: readonly [number, number, number];
  outside: IntersectWitnessOperand;
}

/**
 * Boundary band, as a fraction of the searched box's diagonal, inside which
 * a classification is not a witness. A part per million is far above the
 * kernel's own precision and far below any material a defect keeps.
 */
const INTERSECT_WITNESS_BAND = 1e-6;

/**
 * A point the kernel classifies inside an intersect result but outside one of
 * its operands — proof that the intersection kept material it is defined to
 * exclude — or null when the search finds none.
 *
 * Measured on Remus 2026.1.122 (issue #1244): a torus R 7, r 3 intersected
 * with a holed block (24 × 18 × 12, r 3 through-hole, scaled 0.82, moved to
 * (6, 1, 0.5)) came back `ok` in both orders, closed and valid, holding
 * (6, 1, 0.5): inside the torus, inside the block's hole. Every structural
 * check passes on such a body; only a classification against the operands
 * sees it. Remus 2026.1.130 (remus d9d51f52) partitions that case exactly and
 * refuses the layouts it cannot certify; this gate stays as the consumer's
 * own check, as `cutRetainedToolMaterialWitness` does for cuts.
 *
 * The search is a deterministic grid over the RESULT's bounding box, the
 * only place kept material can be. A candidate must be clear of every
 * boundary by {@link INTERSECT_WITNESS_BAND} of the box diagonal under
 * `classifyPoint`, and is then confirmed by the kernel's independent
 * dual-method `classifyPointRobust`; a classification that throws or lands
 * on a boundary is not a witness. Like the cut gate it can miss material
 * between grid points; missing it accepts, it never refuses a correct body.
 */
export function intersectKeptOutsideMaterialWitness(
  kernel: RemusKernel,
  target: number,
  tool: number,
  result: number
): IntersectOutsideMaterialWitness | null {
  let bounds: ArrayLike<number>;
  try {
    bounds = kernel.boundingBox(result);
  } catch {
    return null;
  }
  const low = [0, 1, 2].map((axis) => bounds[axis]!);
  const spans = low.map((value, axis) => bounds[axis + 3]! - value);
  if (spans.some((span) => !(span > 0) || !Number.isFinite(span))) {
    return null;
  }
  const band = Math.max(Math.hypot(...spans) * INTERSECT_WITNESS_BAND, 1e-12);
  const classify = (
    method: 'classifyPoint' | 'classifyPointRobust',
    solid: number,
    point: readonly number[]
  ): string | null => {
    try {
      return kernel[method](solid, point[0]!, point[1]!, point[2]!, band);
    } catch {
      return null;
    }
  };
  const operands: ReadonlyArray<[IntersectWitnessOperand, number]> = [
    ['target', target],
    ['tool', tool]
  ];
  for (let i = 0; i < WITNESS_GRID; i += 1) {
    for (let j = 0; j < WITNESS_GRID; j += 1) {
      for (let k = 0; k < WITNESS_GRID; k += 1) {
        const point = [i, j, k].map(
          (step, axis) =>
            low[axis]! + ((step + 0.5) / WITNESS_GRID) * spans[axis]!
        ) as [number, number, number];
        if (classify('classifyPoint', result, point) !== 'inside') continue;
        for (const [outside, solid] of operands) {
          if (
            classify('classifyPoint', solid, point) === 'outside' &&
            classify('classifyPointRobust', solid, point) === 'outside' &&
            classify('classifyPointRobust', result, point) === 'inside'
          ) {
            return { point, outside };
          }
        }
      }
    }
  }
  return null;
}

/** The refusal for an intersect that kept material outside an operand. */
export function intersectKeptOutsideMaterialRefusal(
  witness: IntersectOutsideMaterialWitness,
  operandNames?: readonly [string, string]
): ResultAcceptanceRefusal {
  const index = witness.outside === 'target' ? 0 : 1;
  const operand = operandNames?.[index]
    ? `"${operandNames[index]}"`
    : `the ${witness.outside}`;
  return new ResultAcceptanceRefusal({
    code: 'intersect_kept_outside_material',
    category: 'internal',
    headline:
      'Intersect refused: the exact kernel returned material that lies ' +
      `outside ${operand}. The target and tools were left unchanged.`,
    detail:
      'the kernel reported the intersection as built, but point ' +
      `${formatPoint(witness.point)} lies inside the result and outside ` +
      `the ${witness.outside}.`
  });
}

/**
 * A closed triangle mesh, held as plain arrays so the witness search below
 * never asks the kernel's point classifier anything.
 */
export interface ClosedMesh {
  readonly positions: Float64Array;
  readonly indices: Uint32Array;
}

function meshOf(
  kernel: RemusKernel,
  solid: number,
  deflection: number
): ClosedMesh | null {
  try {
    const mesh = kernel.tessellateSolid(solid, deflection);
    try {
      return {
        positions: mesh.positions.slice(),
        indices: mesh.indices.slice()
      };
    } finally {
      mesh.free();
    }
  } catch {
    return null;
  }
}

/**
 * The generalized winding number of a closed mesh about `point`: 1 inside,
 * 0 outside (Van Oosterom–Strackee solid angles, summed and divided by 4π).
 */
export function meshWindingNumber(
  mesh: ClosedMesh,
  point: readonly number[]
): number {
  const { positions, indices } = mesh;
  const [px, py, pz] = point as [number, number, number];
  let total = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t]! * 3;
    const b = indices[t + 1]! * 3;
    const c = indices[t + 2]! * 3;
    const ax = positions[a]! - px;
    const ay = positions[a + 1]! - py;
    const az = positions[a + 2]! - pz;
    const bx = positions[b]! - px;
    const by = positions[b + 1]! - py;
    const bz = positions[b + 2]! - pz;
    const cx = positions[c]! - px;
    const cy = positions[c + 1]! - py;
    const cz = positions[c + 2]! - pz;
    const la = Math.hypot(ax, ay, az);
    const lb = Math.hypot(bx, by, bz);
    const lc = Math.hypot(cx, cy, cz);
    const det =
      ax * (by * cz - bz * cy) -
      ay * (bx * cz - bz * cx) +
      az * (bx * cy - by * cx);
    const denominator =
      la * lb * lc +
      (ax * bx + ay * by + az * bz) * lc +
      (bx * cx + by * cy + bz * cz) * la +
      (cx * ax + cy * ay + cz * az) * lb;
    total += 2 * Math.atan2(det, denominator);
  }
  return total / (4 * Math.PI);
}

/** The distance from `point` to the nearest triangle of `mesh`. */
export function meshDistance(
  mesh: ClosedMesh,
  point: readonly number[]
): number {
  const { positions, indices } = mesh;
  let best = Infinity;
  for (let t = 0; t < indices.length; t += 3) {
    const corner = (k: number): [number, number, number] => {
      const i = indices[t + k]! * 3;
      return [positions[i]!, positions[i + 1]!, positions[i + 2]!];
    };
    best = Math.min(
      best,
      pointTriangleDistance(point, corner(0), corner(1), corner(2))
    );
  }
  return best;
}

/** Euclidean point–triangle distance (Ericson, Real-Time Collision Detection 5.1.5). */
function pointTriangleDistance(
  p: readonly number[],
  a: readonly number[],
  b: readonly number[],
  c: readonly number[]
): number {
  const sub = (u: readonly number[], v: readonly number[]) => [
    u[0]! - v[0]!,
    u[1]! - v[1]!,
    u[2]! - v[2]!
  ];
  const dot = (u: readonly number[], v: readonly number[]) =>
    u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  // The point `a + s·u` on an edge leaving `a`.
  const along = (s: number, u: readonly number[]) => [
    a[0]! + s * u[0]!,
    a[1]! + s * u[1]!,
    a[2]! + s * u[2]!
  ];
  const distanceTo = (q: readonly number[]) => Math.hypot(...sub(p, q));
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return distanceTo(a);
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return distanceTo(b);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    return distanceTo(along(d1 / (d1 - d3), ab));
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return distanceTo(c);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    return distanceTo(along(d2 / (d2 - d6), ac));
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return distanceTo([
      b[0]! + w * (c[0]! - b[0]!),
      b[1]! + w * (c[1]! - b[1]!),
      b[2]! + w * (c[2]! - b[2]!)
    ]);
  }
  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator;
  const w = vc * denominator;
  return distanceTo([
    a[0]! + ab[0]! * v + ac[0]! * w,
    a[1]! + ab[1]! * v + ac[1]! * w,
    a[2]! + ab[2]! * v + ac[2]! * w
  ]);
}

/** Chord deflections a tessellated witness must clear on every boundary. */
const TESSELLATED_WITNESS_MARGIN = 4;

/** A cut that kept tool material, proved on the operands' tessellations. */
export interface TessellatedCutWitness {
  readonly point: readonly [number, number, number];
  /** The distance the point clears every mesh boundary by, model units. */
  readonly clearance: number;
  /** The chord deflection the three meshes were built at. */
  readonly deflection: number;
}

/**
 * {@link cutRetainedToolMaterialWitness} without the kernel's point
 * classifier: a point enclosed by the target's, the tool's and the result's
 * tessellations, clear of all three boundaries by several chord deflections.
 *
 * Issue #1242 filed a subtract whose result kept the overlap while the
 * kernel's own classifier misplaced that overlap for all four recipes, so a
 * gate built on the classifier alone accepted the unchanged target. Winding
 * numbers and point-to-triangle distances on the meshes are independent of
 * it. The meshes approximate the exact faces to a chord deflection, so a
 * point is only trusted when it clears every mesh by
 * {@link TESSELLATED_WITNESS_MARGIN} deflections: then the exact boundary
 * cannot lie between it and the mesh. A correct cut leaves such a point
 * outside the result by the same margin, so it never refuses one. Missing a
 * thin overlap accepts, as for the classifier search.
 */
export function cutRetainedToolMaterialMeshWitness(
  kernel: RemusKernel,
  target: number,
  tool: number,
  result: number
): TessellatedCutWitness | null {
  const a = kernel.boundingBox(target);
  const b = kernel.boundingBox(tool);
  const low = [0, 1, 2].map((axis) => Math.max(a[axis]!, b[axis]!));
  const high = [0, 1, 2].map((axis) => Math.min(a[axis + 3]!, b[axis + 3]!));
  const spans = low.map((value, axis) => high[axis]! - value);
  if (spans.some((span) => !(span > 0))) return null;
  // Fine against the overlap, bounded against the whole pair so a small
  // overlap of two large bodies does not tessellate them without limit.
  const pairSpan = Math.hypot(
    ...[0, 1, 2].map(
      (axis) =>
        Math.max(a[axis + 3]!, b[axis + 3]!) - Math.min(a[axis]!, b[axis]!)
    )
  );
  const deflection = Math.max(
    Math.min(Math.hypot(...spans) * 2e-3, MEASUREMENT_DEFLECTION),
    pairSpan * 2e-4
  );
  const margin = deflection * TESSELLATED_WITNESS_MARGIN;
  const targetMesh = meshOf(kernel, target, deflection);
  const toolMesh = meshOf(kernel, tool, deflection);
  if (!targetMesh || !toolMesh) return null;
  let resultMesh: ClosedMesh | null | undefined;
  const enclosedBy = (mesh: ClosedMesh, point: readonly number[]) =>
    meshWindingNumber(mesh, point) > 0.5 && meshDistance(mesh, point) > margin;
  for (let i = 0; i < WITNESS_GRID; i += 1) {
    for (let j = 0; j < WITNESS_GRID; j += 1) {
      for (let k = 0; k < WITNESS_GRID; k += 1) {
        const point = [i, j, k].map(
          (step, axis) =>
            low[axis]! + ((step + 0.5) / WITNESS_GRID) * spans[axis]!
        ) as [number, number, number];
        if (!enclosedBy(toolMesh, point) || !enclosedBy(targetMesh, point)) {
          continue;
        }
        // Only built once the operands demonstrably share material.
        resultMesh ??= meshOf(kernel, result, deflection);
        if (!resultMesh) return null;
        if (enclosedBy(resultMesh, point)) {
          return {
            point,
            clearance: Math.min(
              meshDistance(targetMesh, point),
              meshDistance(toolMesh, point),
              meshDistance(resultMesh, point)
            ),
            deflection
          };
        }
      }
    }
  }
  return null;
}

/** {@link cutKeptToolMaterialRefusal} for a tessellated witness. */
export function cutKeptToolMaterialMeshRefusal(
  operation: 'subtract' | 'cut',
  witness: TessellatedCutWitness
): ResultAcceptanceRefusal {
  const refusal = cutKeptToolMaterialRefusal(operation, witness.point);
  return new ResultAcceptanceRefusal({
    code: 'cut_kept_tool_material',
    category: 'internal',
    headline: refusal.reason,
    detail:
      `the kernel reported the cut as built, but the tessellated target, ` +
      `tool and result all enclose point ${formatPoint(witness.point)} by ` +
      `at least ${Number(witness.clearance.toPrecision(3))} ` +
      `(chord deflection ${Number(witness.deflection.toPrecision(3))}).`
  });
}

/**
 * Faces of the target examined for gained material, at most. Applied before
 * any face is meshed on its own: the faces are picked from one grouped mesh
 * of the target, so a target of thousands of faces costs one tessellation
 * and at most this many more.
 */
const GAINED_FACE_LIMIT = 64;

/** Points tried on one face of the target, at most. */
const GAINED_FACE_SAMPLES = 12;

/**
 * How far off a face of the target a candidate is placed, as fractions of
 * each of the search's two scales: the cut's local size (the diagonal of the
 * target and tool boxes' overlap) and the target's own diagonal. The nearer
 * one stays inside a narrow void; the farther one reaches across a wide one.
 *
 * Neither scale stands in for the other. Scaled to the whole target, the
 * #2075 bore in stock widened from 36 to 2,100 mm put the nearer point
 * 2.1 mm into an Ø8 bore and the mesh margin beyond it, and the filled bore
 * went unseen. Scaled to the cut alone, a 0.3 mm cube clipping the side of
 * an R10 cylinder put both points within 5 µm of the wall, and a result
 * 0.5 mm fatter all round went unseen as well.
 */
const GAINED_OFFSETS = [1e-3, 1e-2] as const;

/**
 * Boundary band, as a fraction of the scale a candidate was placed at,
 * inside which a classification is not a witness: the intersect gate's own
 * bar.
 */
const GAINED_WITNESS_BAND = 1e-6;

/** Per-face mesh boxes of `solid`'s `faceCount` faces, or null. */
function groupedFaceBoxes(
  kernel: RemusKernel,
  solid: number,
  faceCount: number,
  deflection: number
): number[][] | null {
  let mesh: ReturnType<RemusKernel['tessellateSolidGroupedPositions']>;
  try {
    mesh = kernel.tessellateSolidGroupedPositions(solid, deflection);
  } catch {
    return null;
  }
  try {
    const { positions, indices, faceOffsets } = mesh;
    if (faceOffsets.length !== faceCount + 1) return null;
    return Array.from({ length: faceCount }, (_, face) => {
      const box = [
        Infinity,
        Infinity,
        Infinity,
        -Infinity,
        -Infinity,
        -Infinity
      ];
      for (let at = faceOffsets[face]!; at < faceOffsets[face + 1]!; at += 1) {
        const vertex = indices[at]! * 3;
        for (let axis = 0; axis < 3; axis += 1) {
          const value = positions[vertex + axis]!;
          if (value < box[axis]!) box[axis] = value;
          if (value > box[axis + 3]!) box[axis + 3] = value;
        }
      }
      return box;
    });
  } catch {
    return null;
  } finally {
    mesh.free();
  }
}

/** How far apart two boxes stand along their widest gap; 0 where they meet. */
function boxGap(a: ArrayLike<number>, b: ArrayLike<number>): number {
  return Math.max(
    0,
    ...[0, 1, 2].map((axis) =>
      Math.max(a[axis]! - b[axis + 3]!, b[axis]! - a[axis + 3]!)
    )
  );
}

/**
 * `point`, the centroid of a triangle of `face`'s mesh, moved onto the
 * face's exact surface, with the surface's normal there on the side
 * `outward` (the triangle's own normal) points to.
 *
 * A chord of a convex wall sags inside it by up to the deflection the face
 * was meshed at, so a candidate placed a smaller offset off the centroid is
 * still inside the wall, and no candidate of that face is ever outside the
 * target. Where the kernel cannot project the point, or lands it somewhere
 * a chord could not have been, the centroid and the triangle's normal stand.
 */
function ontoExactFace(
  kernel: RemusKernel,
  face: number,
  point: readonly number[],
  outward: readonly number[],
  deflection: number
): { point: readonly number[]; normal: readonly number[] } {
  try {
    const projected = kernel.projectPointOnSurface(
      face,
      point[0]!,
      point[1]!,
      point[2]!
    );
    const foot = [projected[2]!, projected[3]!, projected[4]!];
    if (
      !foot.every(Number.isFinite) ||
      !(
        Math.hypot(...foot.map((value, axis) => value - point[axis]!)) <=
        4 * deflection
      )
    ) {
      return { point, normal: outward };
    }
    const normal = Array.from(
      kernel.evaluateSurfaceNormal(face, projected[0]!, projected[1]!)
    );
    const length = Math.hypot(...normal);
    const along =
      (normal[0]! * outward[0]! +
        normal[1]! * outward[1]! +
        normal[2]! * outward[2]!) /
      length;
    // The mesh's winding says which side is open; the surface says exactly
    // where its normal points. A normal far off the triangle's is not this
    // triangle's surface.
    if (!(Math.abs(along) > 0.5)) return { point: foot, normal: outward };
    const sign = Math.sign(along) / length;
    return { point: foot, normal: normal.map((value) => value * sign) };
  } catch {
    return { point, normal: outward };
  }
}

/**
 * A point outside the target and inside the cut's result (proof that the
 * cut returned material the target never had), or null when the search
 * finds none.
 *
 * A subtraction can only remove, so its result lies inside its target.
 * Measured on the pin (issue #2075): a 96 × 36 × 56 block with a blind Ø8
 * bore 1 mm from its side, cross-cut by a Ø12 groove that breaks out through
 * that side, refuses in the bore's default orientation; with the bore turned
 * 90° about its own axis before it is cut, which changes no point of it, the
 * same subtraction is reported `ok`, closed and valid, with the bore above
 * the groove filled back in: 187,159.389 mm³ where the body is
 * 186,437.824 mm³. No structural check and no volume bound sees that; a
 * point in the bore, above the groove, does.
 *
 * Callers run it only where a measured overlap does not already account
 * for what the cut removed ({@link cutRemovalAccountsForOverlap}): here the
 * kernel refused to measure the overlap at all.
 *
 * Material can only be gained where the target has a boundary, so the
 * candidates are points just off the target's faces on their open side: the
 * faces whose box meets the tool's (the filled bore reaches 14 mm past the
 * tool, on a face the tool crosses), a few points each. The faces are taken
 * nearest the tool first, so a face the tool's box overlaps is never
 * crowded out of the budget by faces that only stand close to it. Each
 * point starts on the face's exact surface and is tried at two scales, the
 * cut's and the target's ({@link GAINED_OFFSETS}): a witness at either
 * refuses.
 *
 * A candidate counts only when three independent readings agree that it is
 * outside the target and inside the result: the exact classifier and the
 * dual-method one, clear of every boundary by {@link GAINED_WITNESS_BAND},
 * and the two bodies' own tessellations, which must enclose or exclude it by
 * {@link TESSELLATED_WITNESS_MARGIN} chord deflections. The classifier has
 * misplaced points of curved bodies before (issue #1242), and a refusal of a
 * correct cut costs more than a missed defect, so no one method refuses on
 * its own. A candidate that lands in material across a narrow slot, or that
 * any method cannot place, is no witness. Like the other gates it can miss a
 * defect between samples; missing one accepts, it never refuses a correct
 * body.
 */
export function cutGainedMaterialWitness(
  kernel: RemusKernel,
  target: number,
  tool: number,
  result: number
): readonly [number, number, number] | null {
  let targetBox: ArrayLike<number>;
  let toolBox: ArrayLike<number>;
  let faces: number[];
  try {
    targetBox = kernel.boundingBox(target);
    toolBox = kernel.boundingBox(tool);
    faces = Array.from(kernel.getSolidFaces(target));
  } catch {
    return null;
  }
  const size = Math.hypot(
    ...[0, 1, 2].map((axis) => targetBox[axis + 3]! - targetBox[axis]!)
  );
  if (!(size > 0) || !Number.isFinite(size)) return null;
  // The cut's own size: where the tool meets the target. A bore in a block
  // is searched at the bore's scale however wide the stock around it, and
  // at the block's as well.
  const local = Math.hypot(
    ...[0, 1, 2].map((axis) =>
      Math.max(
        0,
        Math.min(targetBox[axis + 3]!, toolBox[axis + 3]!) -
          Math.max(targetBox[axis]!, toolBox[axis]!)
      )
    )
  );
  const side = (
    method: 'classifyPoint' | 'classifyPointRobust',
    solid: number,
    point: readonly number[],
    band: number
  ): string | null => {
    try {
      return kernel[method](solid, point[0]!, point[1]!, point[2]!, band);
    } catch {
      return null;
    }
  };
  // One search per scale; the meshes of each are built only for a candidate
  // both classifiers already agree on.
  const searches = (local > 0 && local < size ? [local, size] : [size]).map(
    (scale) => {
      const band = Math.max(scale * GAINED_WITNESS_BAND, 1e-12);
      const deflection = scale * 2e-4;
      const margin = deflection * TESSELLATED_WITNESS_MARGIN;
      let meshes: { target: ClosedMesh; result: ClosedMesh } | null | undefined;
      const meshesAgree = (point: readonly number[]): boolean => {
        if (meshes === undefined) {
          const targetMesh = meshOf(kernel, target, deflection);
          const resultMesh = targetMesh && meshOf(kernel, result, deflection);
          meshes =
            targetMesh && resultMesh
              ? { target: targetMesh, result: resultMesh }
              : null;
        }
        return (
          meshes !== null &&
          meshWindingNumber(meshes.target, point) < 0.5 &&
          meshDistance(meshes.target, point) > margin &&
          meshWindingNumber(meshes.result, point) > 0.5 &&
          meshDistance(meshes.result, point) > margin
        );
      };
      return {
        scale,
        gained: (point: readonly number[]): boolean =>
          side('classifyPoint', target, point, band) === 'outside' &&
          side('classifyPoint', result, point, band) === 'inside' &&
          side('classifyPointRobust', target, point, band) === 'outside' &&
          side('classifyPointRobust', result, point, band) === 'inside' &&
          meshesAgree(point)
      };
    }
  );
  const band = Math.max(size * GAINED_WITNESS_BAND, 1e-12);
  // The faces whose box meets the tool's, picked before any face is meshed
  // on its own. The grouped mesh is single precision and a chord off its
  // faces, so its boxes are admitted with that much slack, and ranked by how
  // far they stand from the tool's box: the faces it overlaps come first,
  // and the ones only the slack admits fill what is left of the budget.
  // Measured: a pocket the tool crosses, behind 17 slots ending 0.04 mm
  // short of the tool, was dropped for the slots' walls taken in face
  // order, none of which the tool's box reaches.
  const boxes = groupedFaceBoxes(
    kernel,
    target,
    faces.length,
    MEASUREMENT_DEFLECTION
  );
  if (boxes) {
    const reach = Math.max(
      ...[0, 1, 2].flatMap((axis) => [
        Math.abs(targetBox[axis]!),
        Math.abs(targetBox[axis + 3]!)
      ])
    );
    const slack = band + MEASUREMENT_DEFLECTION + reach * 2 ** -20;
    faces = faces
      .map((face, index) => ({ face, gap: boxGap(boxes[index]!, toolBox) }))
      .filter(({ gap }) => gap <= slack)
      .sort((a, b) => a.gap - b.gap)
      .map(({ face }) => face);
  }
  faces = faces.slice(0, GAINED_FACE_LIMIT);
  for (const face of faces) {
    let mesh: ReturnType<RemusKernel['tessellateFace']>;
    try {
      mesh = kernel.tessellateFace(face, MEASUREMENT_DEFLECTION);
    } catch {
      continue;
    }
    try {
      const positions = mesh.positions;
      const indices = mesh.indices;
      const low = [Infinity, Infinity, Infinity];
      const high = [-Infinity, -Infinity, -Infinity];
      for (let offset = 0; offset + 2 < positions.length; offset += 3) {
        for (let axis = 0; axis < 3; axis += 1) {
          low[axis] = Math.min(low[axis]!, positions[offset + axis]!);
          high[axis] = Math.max(high[axis]!, positions[offset + axis]!);
        }
      }
      if (!(boxGap([...low, ...high], toolBox) <= band)) continue;
      const triangles = Math.floor(indices.length / 3);
      const stride = Math.max(1, Math.ceil(triangles / GAINED_FACE_SAMPLES));
      for (let triangle = 0; triangle < triangles; triangle += stride) {
        const corner = (k: number): number => indices[triangle * 3 + k]! * 3;
        const [a, b, c] = [corner(0), corner(1), corner(2)];
        const u = [0, 1, 2].map(
          (axis) => positions[b + axis]! - positions[a + axis]!
        );
        const v = [0, 1, 2].map(
          (axis) => positions[c + axis]! - positions[a + axis]!
        );
        // The face mesh is wound to the face's open side.
        const cross = [
          u[1]! * v[2]! - u[2]! * v[1]!,
          u[2]! * v[0]! - u[0]! * v[2]!,
          u[0]! * v[1]! - u[1]! * v[0]!
        ];
        const length = Math.hypot(...cross);
        if (!(length > 0)) continue;
        const { point: base, normal } = ontoExactFace(
          kernel,
          face,
          [0, 1, 2].map(
            (axis) =>
              (positions[a + axis]! +
                positions[b + axis]! +
                positions[c + axis]!) /
              3
          ),
          cross.map((value) => value / length),
          MEASUREMENT_DEFLECTION
        );
        for (const { scale, gained } of searches) {
          for (const fraction of GAINED_OFFSETS) {
            const point = [0, 1, 2].map(
              (axis) => base[axis]! + normal[axis]! * scale * fraction
            ) as [number, number, number];
            if (gained(point)) return point;
          }
        }
      }
    } finally {
      mesh.free();
    }
  }
  return null;
}

/**
 * Whether the volume a cut removed accounts for the overlap measured before
 * it ran, to a part per million either way.
 *
 * Material gained anywhere leaves the result heavier, so the cut then
 * removed less than the overlap; material removed outside the tool leaves
 * it lighter, and can hide material gained as well. Where the two agree
 * there is little for {@link cutGainedMaterialWitness} to find, and its
 * search (tens of milliseconds on a plate with a hundred holes, against a
 * millisecond for the cut) is skipped. Volumes alone cannot rule out a gain
 * that a loss elsewhere exactly cancels; {@link cutResultBeyondTargetBox}
 * catches the part of that which leaves the target's box. A measure that is
 * itself wrong only runs the search, which refuses on its own proof and
 * never on these volumes.
 */
export function cutRemovalAccountsForOverlap(
  removed: number,
  overlap: number
): boolean {
  return (
    Number.isFinite(removed) &&
    Number.isFinite(overlap) &&
    removed >= overlap * (1 - 1e-6) - 1e-9 &&
    removed <= overlap * (1 + 1e-6) + 1e-9
  );
}

/** A point of a cut's result that lies outside its target's bounding box. */
export interface BeyondTargetBoxWitness {
  readonly point: readonly [number, number, number];
  /** How far past the target's box the point lies, model units. */
  readonly excess: number;
}

/**
 * A point of the cut's result outside the target's bounding box by more
 * than a part per million of the target's size, or null.
 *
 * A subtraction can only remove, so its result lies inside its target and
 * so inside its box: a point of the result past the box is material the
 * target never had, whatever the volumes say and wherever the tool is. No
 * search is needed, and none near the tool finds it. Measured: a pocket cut
 * handed back in stock 1 mm along from the target removes the same 500 mm³,
 * and the millimetre of added stock is at the far end from the tool.
 *
 * The kernel's box of the result is only the first reading. Its box of a
 * trimmed curved face reaches over surface the trim took away (a 20 mm cube
 * less a sphere R5 centred on a face is boxed 5 mm past that face, on a
 * correct body), so it says where to look and proves nothing. The proof is a
 * vertex of the result's own mesh, which the kernel evaluates on the exact
 * face, that lies past the target's box and that both classifiers place
 * outside the target. The kernel's box of the target errs outward if at
 * all, which only hides a defect; it never makes one.
 */
export function cutResultBeyondTargetBox(
  kernel: RemusKernel,
  target: number,
  result: number
): BeyondTargetBoxWitness | null {
  let outer: ArrayLike<number>;
  let inner: ArrayLike<number>;
  try {
    outer = kernel.boundingBox(target);
    inner = kernel.boundingBox(result);
  } catch {
    return null;
  }
  const size = Math.hypot(
    ...[0, 1, 2].map((axis) => outer[axis + 3]! - outer[axis]!)
  );
  if (!(size > 0) || !Number.isFinite(size)) return null;
  // A part per million of the target, and no finer than the rounding of
  // where it sits: far from the origin a vertex and a box of the same face
  // differ by the spacing of the numbers there.
  const reach = Math.max(...Array.from(outer, Math.abs));
  const slack = Math.max(size * 1e-6, reach * 64 * Number.EPSILON, 1e-9);
  if (
    [0, 1, 2].every(
      (axis) =>
        inner[axis]! >= outer[axis]! - slack &&
        inner[axis + 3]! <= outer[axis + 3]! + slack
    )
  ) {
    return null;
  }
  const mesh = meshOf(kernel, result, MEASUREMENT_DEFLECTION);
  if (!mesh) return null;
  // The farthest vertex past each of the box's six sides.
  const farthest: (BeyondTargetBoxWitness | null)[] = Array.from(
    { length: 6 },
    () => null
  );
  const { positions } = mesh;
  for (let offset = 0; offset + 2 < positions.length; offset += 3) {
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[offset + axis]!;
      for (const [slot, excess] of [
        [axis, outer[axis]! - value],
        [axis + 3, value - outer[axis + 3]!]
      ] as const) {
        if (excess > slack && excess > (farthest[slot]?.excess ?? 0)) {
          farthest[slot] = {
            point: [
              positions[offset]!,
              positions[offset + 1]!,
              positions[offset + 2]!
            ],
            excess
          };
        }
      }
    }
  }
  const outside = (
    method: 'classifyPoint' | 'classifyPointRobust',
    point: readonly number[]
  ): boolean => {
    try {
      return (
        kernel[method](target, point[0]!, point[1]!, point[2]!, slack) ===
        'outside'
      );
    } catch {
      return false;
    }
  };
  return (
    farthest
      .filter((witness): witness is BeyondTargetBoxWitness => witness !== null)
      .sort((a, b) => b.excess - a.excess)
      .find(
        ({ point }) =>
          outside('classifyPoint', point) &&
          outside('classifyPointRobust', point)
      ) ?? null
  );
}

/** The sentence for a cut whose result holds material its target never had. */
function cutGainedMaterialHeadline(
  operation: 'subtract' | 'cut',
  targetName?: string
): string {
  const target = targetName ? `"${targetName}"` : 'the target';
  return (
    `${operation === 'subtract' ? 'Subtract' : 'Cut'} refused: the exact ` +
    `kernel returned material that lies outside ${target}. The target ` +
    'and tools were left unchanged.'
  );
}

/** The refusal for a cut whose result holds material its target never had. */
export function cutGainedMaterialRefusal(
  operation: 'subtract' | 'cut',
  point: readonly number[],
  targetName?: string
): ResultAcceptanceRefusal {
  return new ResultAcceptanceRefusal({
    code: 'cut_gained_material',
    category: 'internal',
    headline: cutGainedMaterialHeadline(operation, targetName),
    detail:
      `the kernel reported the cut as built, but point ${formatPoint(point)} ` +
      'lies inside the result and outside the target.'
  });
}

/** {@link cutGainedMaterialRefusal} for a result that leaves the target's box. */
export function cutBeyondTargetBoxRefusal(
  operation: 'subtract' | 'cut',
  witness: BeyondTargetBoxWitness,
  targetName?: string
): ResultAcceptanceRefusal {
  return new ResultAcceptanceRefusal({
    code: 'cut_gained_material',
    category: 'internal',
    headline: cutGainedMaterialHeadline(operation, targetName),
    detail:
      'the kernel reported the cut as built, but the result reaches point ' +
      `${formatPoint(witness.point)}, ` +
      `${Number(witness.excess.toPrecision(3))} outside the target's ` +
      'bounding box.'
  });
}

/** The faces sharing an edge with `face` in `solid`, `face` excluded. */
function neighbourFaces(
  kernel: RemusKernel,
  solid: number,
  face: number
): Set<number> {
  const map = edgeToFaceMapOf(kernel, solid);
  const neighbours = new Set<number>();
  for (const edge of kernel.getFaceEdges(face)) {
    for (const other of map[String(edge)] ?? []) {
      if (other !== face) neighbours.add(other);
    }
  }
  return neighbours;
}

/** The cylindrical faces of `solid` on one axis at one radius. */
export function coaxialCylinderFacesAt(
  kernel: RemusKernel,
  solid: number,
  axisPoint: Vec3,
  axisDirection: Vec3,
  radius: number,
  axisTolerance: number,
  radiusTolerance: number
): number[] {
  return Array.from(kernel.getSolidFaces(solid)).filter((handle) => {
    const measured = measureFaceGeometry(kernel, handle);
    if (
      measured?.surfaceType !== 'cylinder' ||
      measured.radius === undefined ||
      !measured.axisStart ||
      Math.abs(measured.radius - radius) > radiusTolerance
    ) {
      return false;
    }
    const toAxis = {
      x: measured.axisStart.x - axisPoint.x,
      y: measured.axisStart.y - axisPoint.y,
      z: measured.axisStart.z - axisPoint.z
    };
    const along =
      toAxis.x * axisDirection.x +
      toAxis.y * axisDirection.y +
      toAxis.z * axisDirection.z;
    return (
      Math.hypot(
        toAxis.x - axisDirection.x * along,
        toAxis.y - axisDirection.y * along,
        toAxis.z - axisDirection.z * along
      ) <= axisTolerance
    );
  });
}

/**
 * How many faces of each curved surface type meet the wall faces.
 *
 * Planar neighbours are left out: caps and the faces a wall stands on are
 * re-trimmed by a resize, and a plane can legitimately appear where a wall
 * meets a stepped face. A curved neighbour of a cylindrical wall is a blend
 * band, a chamfer cone or another wall the boolean met, and every one of
 * them must still meet the wall after it moves: the move re-intersects or
 * rebuilds it, it does not leave it where it was.
 */
function curvedNeighbourCensus(
  kernel: RemusKernel,
  solid: number,
  walls: readonly number[]
): Map<string, number> {
  const wallSet = new Set(walls);
  const neighbours = new Set<number>();
  for (const wall of walls) {
    for (const face of neighbourFaces(kernel, solid, wall)) {
      if (!wallSet.has(face)) neighbours.add(face);
    }
  }
  const census = new Map<string, number>();
  for (const face of neighbours) {
    const type = surfaceTypeOf(kernel, face);
    if (type === 'plane') continue;
    census.set(type, (census.get(type) ?? 0) + 1);
  }
  return census;
}

/** Ratio the measured volume change may differ from the sleeve estimate by. */
const RESIZE_VOLUME_RATIO = 3;

export interface WallResizeAcceptance {
  sourceSolid: number;
  sourceWall: number;
  sourceRadius: number;
  output: number;
  newRadius: number;
  axisPoint: Vec3;
  axisDirection: Vec3;
  axisTolerance: number;
  radiusTolerance: number;
}

/**
 * Refuses a wall resize the kernel built without carrying the wall's
 * neighbours along, or whose volume change is far from the sleeve it swept.
 *
 * Measured on the pin: a box/boss union with an r 2 seam fillet, the boss
 * wall resized from r 6 to r 7, comes back closed and valid with the fillet
 * band untouched at r 6 and a new downward annulus capping it at the band's
 * top. The groove under that annulus is 46.9 mm³ of missing material, and
 * the volume change equals the bare sleeve exactly, so only the census can
 * see it: the band no longer meets the wall.
 *
 * The volume bound is deliberately loose. The swept sleeve is estimated
 * from the wall's own area, θ·L·|r₁² − r₀²|/2 for a wall of angular span θ
 * and length L, which blends that follow the wall change only by a fraction
 * of. A change outside [estimate/3, 3·estimate] means the kernel did not do
 * the resize it reports — notably the untouched original, a change of zero.
 */
export function assertWallResizeAccepted(
  kernel: RemusKernel,
  input: WallResizeAcceptance
): void {
  const headline = `The wall could not be resized to radius ${Number(input.newRadius.toPrecision(6))}`;
  const before = curvedNeighbourCensus(kernel, input.sourceSolid, [
    input.sourceWall
  ]);
  const walls = coaxialCylinderFacesAt(
    kernel,
    input.output,
    input.axisPoint,
    input.axisDirection,
    input.newRadius,
    input.axisTolerance,
    input.radiusTolerance
  );
  if (walls.length === 0) return;
  const after = curvedNeighbourCensus(kernel, input.output, walls);
  const lost = [...before].filter(
    ([type, count]) => (after.get(type) ?? 0) < count
  );
  if (lost.length > 0) {
    const describe = (census: Map<string, number>) =>
      [...census].map(([type, count]) => `${count} ${type}`).join(', ') ||
      'none';
    throw new ResultAcceptanceRefusal({
      code: 'resize_left_blend_behind',
      category: 'unsupported',
      headline:
        `${headline}: the blend or chamfer along its edge would be left ` +
        'behind at the old size. Remove the blend, resize the wall, then ' +
        'add the blend again.',
      detail:
        `curved faces meeting the wall before the resize: ${describe(before)}; ` +
        `after: ${describe(after)}.`
    });
  }
  const area = kernel.faceArea(input.sourceWall, MEASUREMENT_DEFLECTION);
  const expected =
    (area * Math.abs(input.newRadius ** 2 - input.sourceRadius ** 2)) /
    (2 * input.sourceRadius);
  if (!(expected > 0) || !Number.isFinite(expected)) return;
  const change = Math.abs(
    kernel.volume(input.output, MEASUREMENT_DEFLECTION) -
      kernel.volume(input.sourceSolid, MEASUREMENT_DEFLECTION)
  );
  if (
    change < expected / RESIZE_VOLUME_RATIO ||
    change > expected * RESIZE_VOLUME_RATIO
  ) {
    throw new ResultAcceptanceRefusal({
      code: 'resize_volume_mismatch',
      category: 'internal',
      headline: `${headline}: the exact kernel returned a body whose volume does not match the resize.`,
      detail:
        `the volume changed by ${Number(change.toPrecision(6))}; the swept ` +
        `wall implies about ${Number(expected.toPrecision(6))} ` +
        `(accepted ${RESIZE_VOLUME_RATIO}× either way).`
    });
  }
}
