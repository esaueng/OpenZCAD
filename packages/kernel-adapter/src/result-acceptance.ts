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
import {
  edgeToFaceMapOf,
  surfaceTypeOf,
  type EdgeToFaceMap
} from './exact-sync-memo';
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
  p: ArrayLike<number>,
  a: ArrayLike<number>,
  b: ArrayLike<number>,
  c: ArrayLike<number>
): number {
  const sub = (u: ArrayLike<number>, v: ArrayLike<number>) => [
    u[0]! - v[0]!,
    u[1]! - v[1]!,
    u[2]! - v[2]!
  ];
  const dot = (u: ArrayLike<number>, v: ArrayLike<number>) =>
    u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  // The point `a + s·u` on an edge leaving `a`.
  const along = (s: number, u: readonly number[]) => [
    a[0]! + s * u[0]!,
    a[1]! + s * u[1]!,
    a[2]! + s * u[2]!
  ];
  const distanceTo = (q: ArrayLike<number>) => Math.hypot(...sub(p, q));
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

/** The faces of a solid's grouped mesh: each one's box, area and triangles. */
interface GroupedFaces {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  /** Where each face's triangles start in `indices`, and where the last ends. */
  readonly offsets: Uint32Array;
  readonly boxes: number[][];
  readonly areas: number[];
}

/** The grouped mesh of `solid`'s `faceCount` faces, or null. */
function groupedFacesOf(
  kernel: RemusKernel,
  solid: number,
  faceCount: number,
  deflection: number
): GroupedFaces | null {
  let mesh: ReturnType<RemusKernel['tessellateSolidGroupedPositions']>;
  try {
    mesh = kernel.tessellateSolidGroupedPositions(solid, deflection);
  } catch {
    return null;
  }
  try {
    const positions = mesh.positions.slice();
    const indices = mesh.indices.slice();
    const offsets = mesh.faceOffsets.slice();
    if (offsets.length !== faceCount + 1) return null;
    const boxes: number[][] = [];
    const areas: number[] = [];
    for (let face = 0; face < faceCount; face += 1) {
      const box = [
        Infinity,
        Infinity,
        Infinity,
        -Infinity,
        -Infinity,
        -Infinity
      ];
      let area = 0;
      for (let at = offsets[face]!; at < offsets[face + 1]!; at += 1) {
        const vertex = indices[at]! * 3;
        for (let axis = 0; axis < 3; axis += 1) {
          const value = positions[vertex + axis]!;
          if (value < box[axis]!) box[axis] = value;
          if (value > box[axis + 3]!) box[axis + 3] = value;
        }
      }
      for (let at = offsets[face]!; at + 2 < offsets[face + 1]!; at += 3) {
        const a = indices[at]! * 3;
        const b = indices[at + 1]! * 3;
        const c = indices[at + 2]! * 3;
        const ux = positions[b]! - positions[a]!;
        const uy = positions[b + 1]! - positions[a + 1]!;
        const uz = positions[b + 2]! - positions[a + 2]!;
        const vx = positions[c]! - positions[a]!;
        const vy = positions[c + 1]! - positions[a + 1]!;
        const vz = positions[c + 2]! - positions[a + 2]!;
        area +=
          Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) /
          2;
      }
      boxes.push(box);
      areas.push(area);
    }
    return { positions, indices, offsets, boxes, areas };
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
 * Whether the segment between the points at `p` and `q` of `points` passes
 * through the triangle at `at` of `corners` (Möller–Trumbore). A segment in
 * the triangle's own plane does not: the distances answer for that contact.
 */
function segmentMeetsTriangle(
  points: ArrayLike<number>,
  p: number,
  q: number,
  corners: ArrayLike<number>,
  at: number
): boolean {
  const e1x = corners[at + 3]! - corners[at]!;
  const e1y = corners[at + 4]! - corners[at + 1]!;
  const e1z = corners[at + 5]! - corners[at + 2]!;
  const e2x = corners[at + 6]! - corners[at]!;
  const e2y = corners[at + 7]! - corners[at + 1]!;
  const e2z = corners[at + 8]! - corners[at + 2]!;
  const dx = points[q]! - points[p]!;
  const dy = points[q + 1]! - points[p + 1]!;
  const dz = points[q + 2]! - points[p + 2]!;
  const hx = dy * e2z - dz * e2y;
  const hy = dz * e2x - dx * e2z;
  const hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (!(Math.abs(det) > 0)) return false;
  const sx = points[p]! - corners[at]!;
  const sy = points[p + 1]! - corners[at + 1]!;
  const sz = points[p + 2]! - corners[at + 2]!;
  const u = (sx * hx + sy * hy + sz * hz) / det;
  if (!(u >= 0 && u <= 1)) return false;
  const qx = sy * e1z - sz * e1y;
  const qy = sz * e1x - sx * e1z;
  const qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) / det;
  if (!(v >= 0 && u + v <= 1)) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) / det;
  return t >= 0 && t <= 1;
}

/**
 * The distance between the segment `p1`–`q1` of `first` and the segment
 * `p2`–`q2` of `second` (Ericson, Real-Time Collision Detection 5.1.9).
 */
function segmentDistance(
  first: ArrayLike<number>,
  p1: number,
  q1: number,
  second: ArrayLike<number>,
  p2: number,
  q2: number
): number {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  const d1 = [0, 1, 2].map((axis) => first[q1 + axis]! - first[p1 + axis]!);
  const d2 = [0, 1, 2].map((axis) => second[q2 + axis]! - second[p2 + axis]!);
  const r = [0, 1, 2].map((axis) => first[p1 + axis]! - second[p2 + axis]!);
  const dot = (u: readonly number[], v: readonly number[]) =>
    u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, r);
  let s = 0;
  let t = 0;
  if (a > 0 && e > 0) {
    const b = dot(d1, d2);
    const c = dot(d1, r);
    const denominator = a * e - b * b;
    s = denominator > 0 ? clamp((b * f - c * e) / denominator) : 0;
    t = (b * s + f) / e;
    if (t < 0) {
      t = 0;
      s = clamp(-c / a);
    } else if (t > 1) {
      t = 1;
      s = clamp((b - c) / a);
    }
  } else if (a > 0) {
    s = clamp(-dot(d1, r) / a);
  } else if (e > 0) {
    t = clamp(f / e);
  }
  return Math.hypot(
    ...[0, 1, 2].map((axis) => r[axis]! + d1[axis]! * s - d2[axis]! * t)
  );
}

/**
 * The distance between the triangle at `a` of `first` and the one at `b` of
 * `second`, nine coordinates each: 0 where an edge of either passes through
 * the other, and otherwise the nearest of their corners and edges.
 */
function triangleDistance(
  first: Float64Array,
  a: number,
  second: Float64Array,
  b: number
): number {
  for (let edge = 0; edge < 3; edge += 1) {
    const from = edge * 3;
    const to = ((edge + 1) % 3) * 3;
    if (
      segmentMeetsTriangle(first, a + from, a + to, second, b) ||
      segmentMeetsTriangle(second, b + from, b + to, first, a)
    ) {
      return 0;
    }
  }
  const corner = (corners: Float64Array, at: number, k: number) =>
    corners.subarray(at + k * 3, at + k * 3 + 3);
  let best = Infinity;
  for (let k = 0; k < 3; k += 1) {
    best = Math.min(
      best,
      pointTriangleDistance(
        corner(first, a, k),
        corner(second, b, 0),
        corner(second, b, 1),
        corner(second, b, 2)
      ),
      pointTriangleDistance(
        corner(second, b, k),
        corner(first, a, 0),
        corner(first, a, 1),
        corner(first, a, 2)
      )
    );
    for (let other = 0; other < 3; other += 1) {
      best = Math.min(
        best,
        segmentDistance(
          first,
          a + k * 3,
          a + ((k + 1) % 3) * 3,
          second,
          b + other * 3,
          b + ((other + 1) % 3) * 3
        )
      );
    }
  }
  return best;
}

/** A closed mesh with its triangles laid out for distance queries. */
interface TriangleSet {
  readonly mesh: ClosedMesh;
  /** Nine coordinates a triangle. */
  readonly corners: Float64Array;
  /** `[minX, minY, minZ, maxX, maxY, maxZ]` a triangle. */
  readonly boxes: Float64Array;
  readonly count: number;
}

function triangleSetOf(mesh: ClosedMesh): TriangleSet {
  const count = Math.floor(mesh.indices.length / 3);
  const corners = new Float64Array(count * 9);
  const boxes = new Float64Array(count * 6);
  for (let triangle = 0; triangle < count; triangle += 1) {
    for (let axis = 0; axis < 3; axis += 1) {
      let low = Infinity;
      let high = -Infinity;
      for (let k = 0; k < 3; k += 1) {
        const value =
          mesh.positions[mesh.indices[triangle * 3 + k]! * 3 + axis]!;
        corners[triangle * 9 + k * 3 + axis] = value;
        if (value < low) low = value;
        if (value > high) high = value;
      }
      boxes[triangle * 6 + axis] = low;
      boxes[triangle * 6 + axis + 3] = high;
    }
  }
  return { mesh, corners, boxes, count };
}

/**
 * Triangle pairs the ranking may weigh across one search, at most: a pair
 * dismissed by its boxes counts once, a pair measured sixteen times.
 */
const GAINED_RANKING_BUDGET = 1_000_000;

/**
 * The chord deflections the ranking's meshes are tried at, finest first, as
 * multiples of the measurement deflection ({@link rankingMeshesFor}).
 */
const GAINED_RANKING_COARSENINGS = [1, 2, 4, 8, 16, 32] as const;

/**
 * The share of {@link GAINED_RANKING_BUDGET} the pairs every candidate is
 * certain to cost may take; the rest is for the pairs that are measured.
 * Measured on a torus and three spheres over the block of 20 slots: a
 * ranking spent between 0.79 and 1.03 times its certain pairs, the faces
 * that end early at the tool making up for the pairs that are measured.
 */
const GAINED_RANKING_CERTAIN_SHARE = 0.75;

/**
 * The distance from face `index` of `grouped` to the tool itself rather than
 * to its box, measured mesh to mesh: 0 where the face enters or crosses the
 * tool. Null once `budget` is spent, or for a face with no triangles.
 */
function faceToolDistance(
  grouped: GroupedFaces,
  index: number,
  tool: TriangleSet,
  budget: { left: number }
): number | null {
  const { positions, indices, offsets } = grouped;
  const from = offsets[index]!;
  const to = offsets[index + 1]!;
  if (!(from + 2 < to)) return null;
  if ((budget.left -= tool.count) < 0) return null;
  const first = indices[from]! * 3;
  // A face no triangle of the tool crosses is wholly inside it or wholly
  // outside, and one corner says which.
  if (
    meshWindingNumber(tool.mesh, [
      positions[first]!,
      positions[first + 1]!,
      positions[first + 2]!
    ]) > 0.5
  ) {
    return 0;
  }
  const triangle = new Float64Array(9);
  const low = [0, 0, 0];
  const high = [0, 0, 0];
  let best = Infinity;
  for (let at = from; at + 2 < to; at += 3) {
    if ((budget.left -= tool.count) < 0) return null;
    for (let axis = 0; axis < 3; axis += 1) {
      low[axis] = Infinity;
      high[axis] = -Infinity;
      for (let k = 0; k < 3; k += 1) {
        const value = positions[indices[at + k]! * 3 + axis]!;
        triangle[k * 3 + axis] = value;
        if (value < low[axis]!) low[axis] = value;
        if (value > high[axis]!) high[axis] = value;
      }
    }
    // Two triangles are no farther apart than a corner of each. The nearest
    // such pair bounds the distance before any pair is measured, so the
    // boxes dismiss all but the tool's triangles around the face. Without
    // it every pair is measured until one happens to be near.
    let nearest = best * best;
    for (let other = 0; other < tool.count; other += 1) {
      const corner = other * 9;
      const dx = triangle[0]! - tool.corners[corner]!;
      const dy = triangle[1]! - tool.corners[corner + 1]!;
      const dz = triangle[2]! - tool.corners[corner + 2]!;
      const squared = dx * dx + dy * dy + dz * dz;
      if (squared < nearest) nearest = squared;
    }
    best = Math.sqrt(nearest);
    if (best === 0) return 0;
    for (let other = 0; other < tool.count; other += 1) {
      const box = other * 6;
      // The boxes' gap is the least the two triangles can stand apart.
      if (
        low[0]! - tool.boxes[box + 3]! >= best ||
        tool.boxes[box]! - high[0]! >= best ||
        low[1]! - tool.boxes[box + 4]! >= best ||
        tool.boxes[box + 1]! - high[1]! >= best ||
        low[2]! - tool.boxes[box + 5]! >= best ||
        tool.boxes[box + 2]! - high[2]! >= best
      ) {
        continue;
      }
      if ((budget.left -= 15) < 0) return null;
      best = Math.min(
        best,
        triangleDistance(triangle, 0, tool.corners, other * 9)
      );
      if (best === 0) return 0;
    }
  }
  return best;
}

/** The meshes one ranking measures on, and the coarser deflection of the two. */
interface RankingMeshes {
  readonly faces: GroupedFaces;
  readonly tool: TriangleSet;
  readonly deflection: number;
}

/**
 * The meshes to measure the `meeting` faces against the tool on: the finest
 * of {@link GAINED_RANKING_COARSENINGS} at which every one of them fits
 * {@link GAINED_RANKING_BUDGET}, or null where the tool cannot be meshed.
 *
 * A face costs the tool's triangles once for the corner that says whether it
 * is inside, and once more for each of its own triangles, whatever the
 * boxes dismiss. Where that outruns the budget the meshes are built
 * coarser: a distance read off a coarser mesh is off by its deflection and
 * still ranks, while a face never measured has no rank at all. Measured: a
 * torus of 8,700 triangles at the measurement deflection against 105 faces
 * of 336 triangles is 3.8 million pairs before one is measured, and the
 * budget ran out 30 faces in; at 0.64 mm the torus is 1,116 triangles and
 * all 105 faces are measured for 0.42 million.
 *
 * `fine` is the target's mesh at the measurement deflection. The target is
 * meshed coarser only where the tool's mesh alone is not enough, and kept
 * only where that leaves every face a triangle and fewer of them. The
 * kernel's meshes do not shrink steadily (an R21 sphere is 2,550 triangles
 * at 0.08 mm, 1,224 at 0.16 and 6,400 at 0.32), so each deflection is
 * judged by what it returns, and the search ends at the first that gains
 * nothing. No deflection past a sixteenth of the tool's size is tried: a
 * mesh that coarse no longer says where the tool is. Where none fits, the
 * smallest meshes found are returned and the budget stops the ranking part
 * way ({@link facesNearestTool}).
 */
function rankingMeshesFor(
  kernel: RemusKernel,
  target: number,
  tool: number,
  fine: GroupedFaces,
  meeting: readonly number[],
  toolBox: ArrayLike<number>
): RankingMeshes | null {
  const toolSize = Math.hypot(
    ...[0, 1, 2].map((axis) => toolBox[axis + 3]! - toolBox[axis]!)
  );
  const trianglesOf = (grouped: GroupedFaces): number[] =>
    meeting.map((index) =>
      Math.floor((grouped.offsets[index + 1]! - grouped.offsets[index]!) / 3)
    );
  const sum = (counts: readonly number[]): number =>
    counts.reduce((total, count) => total + count, 0);
  const allowed = GAINED_RANKING_BUDGET * GAINED_RANKING_CERTAIN_SHARE;
  // The smallest mesh of each found so far, and the deflection it is from.
  let toolMesh: { mesh: ClosedMesh; count: number; deflection: number } | null =
    null;
  let faces = { grouped: fine, deflection: MEASUREMENT_DEFLECTION };
  let triangles = sum(trianglesOf(fine));
  for (const multiple of GAINED_RANKING_COARSENINGS) {
    const deflection = MEASUREMENT_DEFLECTION * multiple;
    if (multiple > 1 && !(deflection <= toolSize / 16)) break;
    let gained = false;
    const mesh = meshOf(kernel, tool, deflection);
    const count = mesh ? Math.floor(mesh.indices.length / 3) : 0;
    if (mesh && count > 0 && (!toolMesh || count < toolMesh.count)) {
      toolMesh = { mesh, count, deflection };
      gained = true;
    }
    if (!toolMesh) continue;
    // The target is meshed again only where this mesh of the tool could fit
    // and the target's own triangles are what keeps it from fitting.
    if (
      multiple > 1 &&
      toolMesh.count * (meeting.length + triangles) > allowed &&
      toolMesh.count * meeting.length * 2 <= allowed
    ) {
      const coarse = groupedFacesOf(
        kernel,
        target,
        fine.boxes.length,
        deflection
      );
      const counts = coarse && trianglesOf(coarse);
      if (
        coarse &&
        counts &&
        counts.every((each) => each > 0) &&
        sum(counts) < triangles
      ) {
        faces = { grouped: coarse, deflection };
        triangles = sum(counts);
        gained = true;
      }
    }
    if (toolMesh.count * (meeting.length + triangles) <= allowed) break;
    if (multiple > 1 && !gained) break;
  }
  return (
    toolMesh && {
      faces: faces.grouped,
      tool: triangleSetOf(toolMesh.mesh),
      deflection: Math.max(toolMesh.deflection, faces.deflection)
    }
  );
}

/**
 * The faces of the target to examine for gained material, in the order they
 * are examined: at most {@link GAINED_FACE_LIMIT}, picked from one grouped
 * mesh of the target before any face is meshed on its own.
 *
 * Only faces whose box meets the tool's are candidates. The grouped mesh is
 * single precision and a chord off its faces, so its boxes are admitted with
 * that much `slack`, and ranked by how far they stand from the tool's box:
 * the faces it overlaps come first, and the ones only the slack admits fill
 * what is left of the budget. Measured: a pocket the tool crosses, behind 17
 * slots ending 0.04 mm short of the tool, was dropped for the slots' walls
 * taken in face order, none of which the tool's box reaches.
 *
 * The rank is the same however the target was built, so nothing is left to
 * the order its faces happen to be stored in. Faces as near the tool's box
 * as each other are taken nearest the tool itself first
 * ({@link faceToolDistance}), then largest first, then by where they are.
 * Measured: with the same pocket cut before the 17 slots, and the cutter
 * raised through them, 89 faces met the tool's box; taken in stored order
 * the slots' 85 used the budget and the filled pocket went unseen, while the
 * same plate with the pocket cut last refused.
 *
 * The distance to the tool is measured only when the faces meeting its box
 * outnumber the budget, and then for every one of them, on meshes coarse
 * enough for {@link GAINED_RANKING_BUDGET} to cover them all
 * ({@link rankingMeshesFor}). A face is never left at the distance 0 it
 * would have if it touched the tool: one the budget did not reach ranks
 * after every face that was measured. Measured: a torus cutter on the block
 * of 20 slots was measured against 30 of 105 faces before the budget ran
 * out; the 75 left at 0 went ahead of the measured ones, the slots' faces
 * among them took the 64 places, and the filled pocket on the torus's wall
 * went unseen.
 */
function facesNearestTool(
  kernel: RemusKernel,
  target: number,
  tool: number,
  faces: readonly number[],
  toolBox: ArrayLike<number>,
  slack: number,
  resolution: number
): number[] {
  const grouped = groupedFacesOf(
    kernel,
    target,
    faces.length,
    MEASUREMENT_DEFLECTION
  );
  if (!grouped) return faces.slice(0, GAINED_FACE_LIMIT);
  // Readings closer than the mesh can tell apart are the same reading, so a
  // last bit that differs with the build order decides nothing.
  const apart = (a: number, b: number, tolerance: number): number =>
    a === b || Math.abs(a - b) <= tolerance ? 0 : a - b;
  const byPlace = (a: readonly number[], b: readonly number[]): number => {
    for (let slot = 0; slot < 6; slot += 1) {
      const order = apart(a[slot]!, b[slot]!, resolution);
      if (order !== 0) return order;
    }
    return 0;
  };
  const admitted = faces
    .map((face, index) => ({
      face,
      index,
      box: grouped.boxes[index]!,
      area: grouped.areas[index]!,
      gap: boxGap(grouped.boxes[index]!, toolBox),
      distance: 0
    }))
    .filter(({ gap }) => gap <= slack)
    // Largest first, then by place: the order the tool's distance is
    // measured in, and the order that settles what the distance leaves tied.
    .sort(
      (a, b) =>
        apart(b.area, a.area, Math.max(a.area, b.area) * 1e-6) ||
        byPlace(a.box, b.box) ||
        a.index - b.index
    );
  const meeting = admitted.filter(({ gap }) => gap <= resolution);
  if (meeting.length > GAINED_FACE_LIMIT) {
    // Unmeasured is not touching: a face keeps the last rank until its
    // distance is read.
    for (const entry of admitted) entry.distance = Infinity;
    const meshes = rankingMeshesFor(
      kernel,
      target,
      tool,
      grouped,
      meeting.map(({ index }) => index),
      toolBox
    );
    if (meshes) {
      const budget = { left: GAINED_RANKING_BUDGET };
      // Touching is judged at the measurement deflection, however coarse
      // the meshes the budget took: at 0.64 mm, 63 of the top 64 distances
      // rounded to touching and larger slot faces pushed a filled pocket
      // past the cap. A coarser mesh orders faces less finely; it must not
      // erase the order.
      const touching =
        resolution + Math.min(meshes.deflection, MEASUREMENT_DEFLECTION);
      for (const entry of meeting) {
        const distance = faceToolDistance(
          meshes.faces,
          entry.index,
          meshes.tool,
          budget
        );
        if (distance === null) {
          if (budget.left < 0) break;
          continue;
        }
        entry.distance = distance <= touching ? 0 : distance;
      }
    }
  }
  // `sort` is stable, so the order above stands wherever these two tie.
  return admitted
    .sort(
      (a, b) =>
        apart(a.gap, b.gap, resolution) ||
        apart(a.distance, b.distance, resolution)
    )
    .slice(0, GAINED_FACE_LIMIT)
    .map(({ face }) => face);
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
 *
 * The two readings fail apart. A projection that succeeded is kept when the
 * surface's normal there cannot be read: the foot is on the exact face
 * either way, and the triangle's normal, a chord's turn off the surface's,
 * points the candidates the same way. Measured: on the R10 boss of a
 * 2,000 mm plate, falling back to the centroid as well put every candidate
 * of the cut's scale inside the wall, and the half millimetre gained on it
 * went unseen.
 */
function ontoExactFace(
  kernel: RemusKernel,
  face: number,
  point: readonly number[],
  outward: readonly number[],
  deflection: number
): { point: readonly number[]; normal: readonly number[] } {
  let projected: ArrayLike<number>;
  try {
    projected = kernel.projectPointOnSurface(
      face,
      point[0]!,
      point[1]!,
      point[2]!
    );
  } catch {
    return { point, normal: outward };
  }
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
  try {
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
    return { point: foot, normal: outward };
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
 * It runs for every cut, whatever the volumes say: a cut that removed as
 * much as its measured overlap can still have gained material in one place
 * and lost as much in another ({@link cutGainedMaterialRefusalFor}).
 *
 * Material can only be gained where the target has a boundary, so the
 * candidates are points just off the target's faces on their open side: the
 * faces whose box meets the tool's (the filled bore reaches 14 mm past the
 * tool, on a face the tool crosses), a few points each. The faces are taken
 * nearest the tool first, in an order that does not depend on how the
 * target was built ({@link facesNearestTool}), so a face the tool crosses
 * is never crowded out of the budget by faces that only stand close to it,
 * or by faces that happen to be stored ahead of it. Each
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
        // The result is asked first: a correct cut holds nothing off its
        // target's faces, so nearly every candidate ends at that one call.
        gained: (point: readonly number[]): boolean =>
          side('classifyPoint', result, point, band) === 'inside' &&
          side('classifyPoint', target, point, band) === 'outside' &&
          side('classifyPointRobust', result, point, band) === 'inside' &&
          side('classifyPointRobust', target, point, band) === 'outside' &&
          meshesAgree(point)
      };
    }
  );
  const band = Math.max(size * GAINED_WITNESS_BAND, 1e-12);
  // What the single-precision grouped mesh can tell apart where the target
  // sits: the witness band, and the spacing of its numbers that far out.
  const resolution =
    band +
    Math.max(
      ...[0, 1, 2].flatMap((axis) => [
        Math.abs(targetBox[axis]!),
        Math.abs(targetBox[axis + 3]!)
      ])
    ) *
      2 ** -20;
  faces = facesNearestTool(
    kernel,
    target,
    tool,
    faces,
    toolBox,
    resolution + MEASUREMENT_DEFLECTION,
    resolution
  );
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

/** A point of a cut's result that lies outside its target's bounding box. */
export interface BeyondTargetBoxWitness {
  readonly point: readonly [number, number, number];
  /** How far past the target's box the point lies, model units. */
  readonly excess: number;
}

/**
 * The chord deflection {@link cutResultBeyondTargetBox} meshes the result
 * at.
 *
 * A mesh at deflection `d` has a vertex within `d` of the body's extreme
 * along every axis, so it shows any excess larger than `d`. It is built at
 * a quarter of the excess the kernel's own box `claimed`, so that excess is
 * shown if it is there, and no coarser than the nearer offset the search
 * places its candidates at for the cut's `local` scale
 * ({@link GAINED_OFFSETS}): a box that overstates one trimmed face must not
 * coarsen the mesh for a smaller excess beside it.
 * Never coarser than the measurement deflection, and never finer than 2e-5
 * of the target's `size`, which bounds the mesh of a large body with a
 * small cut in it.
 */
function beyondBoxDeflection(
  claimed: number,
  local: number,
  size: number
): number {
  return Math.min(
    MEASUREMENT_DEFLECTION,
    Math.max(Math.min(claimed / 4, local * GAINED_OFFSETS[0]), size * 2e-5)
  );
}

/**
 * The least distance past the target's box that a corner of the result's
 * mesh must reach to prove gained material, whatever the part's size.
 */
const CORNER_PLACEMENT_MM = 1e-3;

/**
 * Samples per edge, and how many times the largest sampled standoff of an
 * edge from the surfaces it joins a point of it must lie past the target's
 * box to prove gained material ({@link edgeStandoff}). The edge points read
 * on valid cuts reach up to 0.76 of the standoff, so eight times it leaves
 * them ten times short.
 */
const TRIM_SAMPLES = 32;
const TRIM_DEVIATION_FACTOR = 8;

/**
 * The least excess, in units of the box check's slack (a part per million
 * of the target), that a point of an edge with exact curves must show.
 * Measured on valid cuts whose result the kernel boxes past the target's
 * (spheres, cylinders and cones through the faces of cubes and of a
 * 2,500 mm block, R80 to R640 bores through bars up to 9.6 m, at the origin
 * and 100 km off it): no point of such an edge lay past the box at all.
 */
const BEYOND_BOX_SLACKS = 4;

/** The largest mesh of the result the edge-by-edge reading of the box reads. */
const BEYOND_BOX_TRIANGLES = 250_000;

/**
 * Golden-section steps that refine an edge's farthest sample toward a side
 * between its neighbours: each keeps 0.618 of the interval, so 40 leave
 * four billionths of it.
 */
const EDGE_REFINEMENT_STEPS = 40;

/** How many of an edge's farthest sampled peaks toward a side are refined. */
const EDGE_PEAKS = 3;

/**
 * The largest distance from `points`, which lie on `edge`, to the exact
 * surface of each face the edge bounds; Infinity where the kernel cannot
 * say.
 *
 * Where a boolean fits an intersection curve, the edge stands off the
 * surfaces it joins, and a point of it can lie past the target's box by
 * about that much on a valid cut. Measured, sampled at 33 points an edge:
 * R4 and R6 bores at 20° to 35° through an R10 × 60 bar left edge points
 * up to 0.23 um past the box, and at most 0.76 of their edge's standoff
 * (0.076 um past, standoff 0.0995 um); an R80 bore at 22° through an
 * R200 × 1,200 bar 4.5 um past, standoff 16.7 um. Lines and circles that
 * meet planes and cylinders exactly stand off them by 1e-12 or less. A
 * sampled maximum, so an approximation of the largest standoff.
 */
function edgeStandoff(
  kernel: RemusKernel,
  map: EdgeToFaceMap,
  edge: number,
  points: readonly (readonly number[])[]
): number {
  try {
    let worst = 0;
    for (const point of points) {
      for (const face of map[String(edge)] ?? []) {
        worst = Math.max(
          worst,
          kernel.projectPointOnSurface(
            face,
            point[0]!,
            point[1]!,
            point[2]!
          )[5]!
        );
      }
    }
    return worst;
  } catch {
    return Infinity;
  }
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
 * corner of a triangle of the result's own mesh, which the kernel evaluates
 * on the exact face, that lies past the target's box and that both
 * classifiers place outside the target. The kernel's box of the target errs
 * outward if at all, which only hides a defect; it never makes one.
 *
 * Only the corners of triangles are read. The mesh also lists vertices no
 * triangle uses, and those are not points of the body. Measured: an R10 × 60
 * bar less an R6 cylinder through it at 20°, a correct cut, is meshed with
 * such vertices, one of them 1,480 mm past the bar's end; read as a point of
 * the result it refused the cut.
 *
 * A mesh stands inside a convex face by up to its chord deflection, so it
 * is built finer than what it has to show ({@link beyondBoxDeflection}).
 * Measured: an R10 cylinder whose seam is turned 0.1 rad, handed back
 * 0.04 mm along x. The body reaches x = 10.04; its mesh at the 0.08 mm
 * measurement deflection stops at 9.99004, inside the target's box, and the
 * check found nothing. Null means only that this check proved nothing: the
 * search for gained material runs either way.
 *
 * A gain under that corner margin is read edge by edge, along the edges of
 * the faces whose mesh comes near a side. A point evaluated on an edge of
 * the result proves it when it lies past the box by eight times the edge's
 * standoff from the surfaces it joins (lines and circles stand on them; a
 * fitted intersection curve stands off them) and by four parts per million
 * of the target, and both classifiers place it outside the target. A gain
 * whose farthest point lies inside a face, away from every edge (a sphere's
 * pole, say, where no seam passes), is left to the search, as are edges
 * standing off further and a result whose mesh outgrows
 * {@link BEYOND_BOX_TRIANGLES}.
 *
 * `tool`, where given, sets the cut's own scale; without it the target's
 * stands in.
 */
export function cutResultBeyondTargetBox(
  kernel: RemusKernel,
  target: number,
  result: number,
  tool?: number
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
  // The least the kernel's own box of the result claims past any side.
  const claimed = Math.min(
    ...[0, 1, 2]
      .flatMap((axis) => [
        outer[axis]! - inner[axis]!,
        inner[axis + 3]! - outer[axis + 3]!
      ])
      .filter((excess) => excess > slack)
  );
  let local = size;
  if (tool !== undefined) {
    try {
      const toolBox = kernel.boundingBox(tool);
      const overlap = Math.hypot(
        ...[0, 1, 2].map((axis) =>
          Math.max(
            0,
            Math.min(outer[axis + 3]!, toolBox[axis + 3]!) -
              Math.max(outer[axis]!, toolBox[axis]!)
          )
        )
      );
      if (overlap > 0 && overlap < size) local = overlap;
    } catch {
      // The target's own scale stands.
    }
  }
  const deflection = beyondBoxDeflection(claimed, local, size);
  const mesh =
    meshOf(kernel, result, deflection) ??
    (deflection < MEASUREMENT_DEFLECTION
      ? meshOf(kernel, result, MEASUREMENT_DEFLECTION)
      : null);
  if (!mesh) return null;
  // A mesh corner is a point the kernel placed on the exact surface, to its
  // own tolerance, and along a fitted trim that tolerance grows with the
  // part: an R4 bore tilted 22 degrees through an R10 bar left a corner
  // 0.22 um past the bar's box, and an R80 bore at 22 degrees through an
  // R200 × 1,200 bar 4.4 um past it (35 um on a 9.6 m bar), all valid cuts
  // main builds. So a corner proves gained material only past a
  // micrometre and past twenty parts per million of the target, five times
  // the largest overrun measured. A smaller gain is read edge by edge
  // below, against the trims of the face it lies on.
  const proof = Math.max(slack, CORNER_PLACEMENT_MM, size * 2e-5);
  // The farthest corner of a triangle past each of the box's six sides.
  const farthest: (BeyondTargetBoxWitness | null)[] = Array.from(
    { length: 6 },
    () => null
  );
  const { positions, indices } = mesh;
  for (const vertex of indices) {
    const offset = vertex * 3;
    for (let axis = 0; axis < 3; axis += 1) {
      const value = positions[offset + axis]!;
      for (const [slot, excess] of [
        [axis, outer[axis]! - value],
        [axis + 3, value - outer[axis + 3]!]
      ] as const) {
        if (excess > proof && excess > (farthest[slot]?.excess ?? 0)) {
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
  const side = (
    method: 'classifyPoint' | 'classifyPointRobust',
    solid: number,
    point: readonly number[]
  ): string | null => {
    try {
      return kernel[method](solid, point[0]!, point[1]!, point[2]!, slack);
    } catch {
      return null;
    }
  };
  const outside = (point: readonly number[]): boolean =>
    side('classifyPoint', target, point) === 'outside' &&
    side('classifyPointRobust', target, point) === 'outside';
  const proved = farthest
    .filter((witness): witness is BeyondTargetBoxWitness => witness !== null)
    .sort((a, b) => b.excess - a.excess)
    .find(({ point }) => outside(point));
  // The body is meshed again below, grouped by face, at a cost that grows
  // with its mesh: an R4,000 sphere cut by an R400 one meshes as 1.97
  // million triangles in 10.5 s.
  if (proved || indices.length > 3 * BEYOND_BOX_TRIANGLES) {
    return proved ?? null;
  }
  // Below `proof`, edge by edge (#2476). The overrun above follows a fitted
  // trim, so an edge that stands off the surfaces it joins by less than an
  // eighth of how far a point of it lies past the box cannot account for
  // that point ({@link edgeStandoff}). Measured: a pocket cut in stock moved
  // 0.04 mm along a 2,500 mm block, and 0.09 mm along a 10,000 mm one,
  // under the 54 and 201 um `proof` there; stock moved 1.2 um under an
  // R10 × 20 cylinder's top pocket, and 75 um under an R1000 × 10,000
  // one's, which the 0.08 mm mesh above showed nowhere past the box. Every
  // edge past the box is a line or a circle, and each shows 1.8 to 8.7
  // times its bar.
  const sides = [0, 1, 2, 3, 4, 5].filter((slot) =>
    slot < 3
      ? outer[slot]! - inner[slot]! > slack
      : inner[slot]! - outer[slot]! > slack
  );
  const least = BEYOND_BOX_SLACKS * slack;
  let found: BeyondTargetBoxWitness | null = null;
  let faces: number[];
  let map: EdgeToFaceMap;
  try {
    faces = Array.from(kernel.getSolidFaces(result));
    // Read from the kernel, not a sync's memo: the result is not accepted
    // yet, and its handle may be freed and reused.
    map = JSON.parse(kernel.edgeToFaceMap(result)) as EdgeToFaceMap;
  } catch {
    return null;
  }
  // The body's mesh grouped by face says which faces come near a side. Its
  // positions are single precision, so its reach is widened by their
  // rounding where the body sits. No face is meshed on its own: alone, the
  // kernel meshed a face of 6,288 triangles in the body's mesh as 493,240.
  const grouped = groupedFacesOf(kernel, result, faces.length, deflection);
  if (!grouped) return null;
  const rounding = reach * 2 ** -22;
  // The edges of every face whose mesh comes near a side. A face stands
  // outside its convex chords by up to the deflection.
  const edges = new Set<number>();
  for (const [index, face] of faces.entries()) {
    let best = -Infinity;
    for (
      let at = grouped.offsets[index]!;
      at < grouped.offsets[index + 1]!;
      at += 1
    ) {
      const vertex = grouped.indices[at]! * 3;
      for (const slot of sides) {
        const value = grouped.positions[vertex + (slot % 3)]!;
        best = Math.max(
          best,
          slot < 3 ? outer[slot]! - value : value - outer[slot]!
        );
      }
    }
    if (!(best > least - deflection - rounding)) continue;
    try {
      for (const edge of kernel.getFaceEdges(face)) edges.add(edge);
    } catch {
      // The face's edges prove nothing.
    }
  }
  // An edge of the result is a curve of the result: a point evaluated on it
  // is the result's own, which no point of a face's surface is. Projected
  // onto a face's surface, a point can land on surface a trim took away,
  // and neither the classifiers nor the kernel's distance to the trimmed
  // face tell it apart: both classifiers called the discarded pole of an
  // R0.05 pocket cut in a cube's side the result's boundary, and the
  // distance put a point of a cone's discarded surface 15.6 um past a
  // 1,200 mm cube's side at 0 from the cone's face.
  for (const edge of edges) {
    let from: number;
    let to: number;
    const at = (t: number): number[] => {
      const point = kernel.evaluateEdgeCurve(edge, t);
      return [point[0]!, point[1]!, point[2]!];
    };
    const samples: number[][] = [];
    try {
      [from, to] = Array.from(kernel.getEdgeParamSpan(edge)) as [
        number,
        number
      ];
      for (let step = 0; step <= TRIM_SAMPLES; step += 1) {
        samples.push(at(from + ((to - from) * step) / TRIM_SAMPLES));
      }
    } catch {
      continue;
    }
    if (!samples.flat().every(Number.isFinite)) continue;
    for (const slot of sides) {
      const excessAt = (point: readonly number[]): number =>
        slot < 3
          ? outer[slot]! - point[slot]!
          : point[slot - 3]! - outer[slot]!;
      // The farthest samples among those no neighbour passes, each refined
      // between its neighbours: a closed edge's two ends are one point, and
      // its farthest point may lie beside either. Whatever the refinement
      // finds is the edge's own point.
      const excesses = samples.map(excessAt);
      const peaks = excesses
        .map((value, step) => ({ value, step }))
        .filter(
          ({ value, step }) =>
            value >= (excesses[step - 1] ?? -Infinity) &&
            value >= (excesses[step + 1] ?? -Infinity)
        )
        .sort((a, b) => b.value - a.value)
        .slice(0, EDGE_PEAKS);
      let point = samples[peaks[0]?.step ?? 0]!;
      for (const { step: top } of peaks) {
        let low = from + ((to - from) * Math.max(0, top - 1)) / TRIM_SAMPLES;
        let high =
          from + ((to - from) * Math.min(TRIM_SAMPLES, top + 1)) / TRIM_SAMPLES;
        try {
          const ratio = (Math.sqrt(5) - 1) / 2;
          for (let step = 0; step < EDGE_REFINEMENT_STEPS; step += 1) {
            const left = high - ratio * (high - low);
            const right = low + ratio * (high - low);
            const [l, r] = [at(left), at(right)];
            if (excessAt(l) >= excessAt(r)) high = right;
            else low = left;
            for (const candidate of [l, r]) {
              if (
                candidate.every(Number.isFinite) &&
                excessAt(candidate) > excessAt(point)
              ) {
                point = candidate;
              }
            }
          }
        } catch {
          // The samples stand.
        }
      }
      const excess = excessAt(point);
      if (!(excess > least && excess > (found?.excess ?? 0))) continue;
      const bar = Math.max(
        least,
        TRIM_DEVIATION_FACTOR *
          edgeStandoff(kernel, map, edge, [...samples, point])
      );
      if (excess > bar && outside(point)) {
        found = { point: [point[0]!, point[1]!, point[2]!], excess };
      }
    }
  }
  return found;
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

/**
 * The refusal for a cut whose result holds material its target never had,
 * or null where no check proves any.
 *
 * A subtraction can only remove. The result's reach past the target's box
 * is checked first ({@link cutResultBeyondTargetBox}); whether or not that
 * proves anything, the target's faces are then searched at the cut's scale
 * and at the target's ({@link cutGainedMaterialWitness}).
 *
 * The search is not skipped where the removed volume matches the overlap
 * measured before the cut. Equal volumes say only that what was gained
 * equals what was lost. Measured: a 20 mm cube with a 2 mm³ pocket in one
 * side, less a sphere R5 centred on that side, handed back with the pocket
 * filled and 0.005 mm off the far end, removes the overlap to the last
 * digit; and the kernel boxes even the correct body 5 mm past that side, so
 * the box check proves nothing either. Only the search sees the pocket.
 */
export function cutGainedMaterialRefusalFor(
  kernel: RemusKernel,
  operation: 'subtract' | 'cut',
  target: number,
  tool: number,
  result: number,
  targetName?: string
): ResultAcceptanceRefusal | null {
  const beyond = cutResultBeyondTargetBox(kernel, target, result, tool);
  if (beyond) return cutBeyondTargetBoxRefusal(operation, beyond, targetName);
  const gained = cutGainedMaterialWitness(kernel, target, tool, result);
  return gained
    ? cutGainedMaterialRefusal(operation, gained, targetName)
    : null;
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
    if (surfaceTypeOf(kernel, handle) !== 'cylinder') return false;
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
