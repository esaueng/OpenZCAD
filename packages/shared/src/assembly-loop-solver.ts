import type { Vector3 } from './index';
import {
  ASSEMBLY_JOINT_DOFS,
  type AssemblyCouplingEnd,
  type AssemblyJoint,
  type AssemblySet
} from './assembly';
import {
  assemblyJointForest,
  type AssemblyForestLink,
  type AssemblyLoopBlock,
  type AssemblyLoopClosure
} from './assembly-forest';
import {
  clampJointValues,
  clampToLimit,
  composeTransforms,
  cross3,
  dot3,
  frameToTransform,
  invertTransform,
  jointMotion,
  multiplyQuaternions,
  rotateVector,
  solveAssembly,
  type RigidTransform
} from './assembly-kinematics';

/**
 * AS09 slice 2: closed-loop solving for qualified planar blocks, over joint
 * values only (docs/plans/assembly-closed-loop-solving.md, "Formulation",
 * "Modes, drivers and rollback" and "Diagnostics and coupling").
 *
 * Each closing joint contributes the error transform
 *
 *   E = inverse(Pc Fc) · Pp Fp M(q)
 *
 * with Pp, Pc its ends' poses from the shared forest. A block's unknowns are
 * the free coordinates of the joints on its cycles, less the driver and any
 * zero-width limit. A bounded Levenberg–Marquardt solve (SVD, deterministic
 * rank cutoff) drives the planar residual (two in-plane translation
 * components and the turn about the plane normal) to zero; acceptance then
 * re-reads every closure in full 3D through the tree solve, never through
 * this file's residual. A driver moves by bounded continuation from the
 * accepted pose (tangent predictor, corrector), keeping the assembly mode:
 * the sign of the passive Jacobian's determinant may not change, and no
 * accepted pose lies inside the singularity band. A refused request returns
 * the last accepted pose separately (`reached`) and never a wrong one.
 *
 * Units: joint values in degrees and the document's length unit at this
 * boundary; radians and lengths over a block's characteristic length
 * inside. Tolerances below are stated in millimetres and converted with the
 * document's millimetres per unit.
 */

/** Closure acceptance: translation gap per closing joint (mm). */
export const LOOP_CLOSURE_LINEAR_TOLERANCE_MM = 1e-3;
/** Closure acceptance: full relative rotation per closing joint (rad). */
export const LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD = 1e-5;
/** Floor for a block's characteristic length (mm). */
export const LOOP_CHARACTERISTIC_LENGTH_FLOOR_MM = 1;
/** First-slice size envelope per block. */
export const LOOP_MAX_BLOCK_COORDINATES = 16;
export const LOOP_MAX_BLOCK_CLOSURES = 4;
/**
 * Work caps per call, independent of wall-clock time: corrector iterations
 * per step, accepted continuation steps per request, and rejected (halved)
 * attempts per request. The design proposes four continuation steps per
 * pointer sample; a rejected attempt also costs at most eight iterations,
 * and eight halvings bring a stop within 1/256 of a step of a fold.
 */
export const LOOP_MAX_ITERATIONS = 8;
export const LOOP_MAX_CONTINUATION_STEPS = 4;
export const LOOP_MAX_REJECTED_STEPS = 8;
/** Largest driver change per continuation step: degrees, or block lengths. */
export const LOOP_MAX_STEP_DEG = 10;
export const LOOP_MAX_STEP_LENGTHS = 0.25;
/**
 * Singularity band: the passive Jacobian's smallest kept singular value
 * over its largest (scaled units). A pose below it is never accepted. At a
 * four-bar fold the ratio goes as the sine of the transmission angle, so
 * 1e-3 stops within about 1e-6 rad of driver travel of the fold.
 */
export const LOOP_SINGULAR_BAND = 1e-3;
/**
 * Relative singular-value cutoff for rank and for the damped step, on the
 * undamped scaled Jacobian. Far below the band and far above the finite-
 * difference noise (about 1e-10 with the step below).
 */
export const LOOP_RANK_TOLERANCE = 1e-8;
/**
 * Axis qualification: revolute axes parallel to the plane normal and slider
 * directions perpendicular to it, within this sine (rad). Ten times
 * tighter than the angular closure tolerance.
 */
export const LOOP_PLANAR_AXIS_TOLERANCE = 1e-6;

/** Central-difference step in scaled units (rad, or block lengths). */
const DIFF_STEP = 1e-6;
/** Largest corrector move of one coordinate per iteration (scaled units). */
const TRUST_RADIUS = 0.5;
/**
 * Largest change of a passive coordinate over one accepted continuation
 * step (scaled units). A larger move means the corrector left the branch.
 */
const BRANCH_JUMP = 1;
/**
 * Largest predicted move of a passive coordinate per continuation step
 * (scaled units). Near a fold the tangent grows without bound, so the
 * driver step shrinks to keep the prediction inside this radius: steps
 * slow down approaching a fold and grow again leaving it.
 */
const PREDICT_RADIUS = 0.25;
/** A stop this close to singular is reported as a singular stop. */
const SINGULAR_NEAR = 0.05;
/** A passive coordinate this close to its bound (scaled units) rests on it. */
const LIMIT_CONTACT = 1e-9;
/**
 * A passive coordinate moving this fast (scaled units per scaled unit of
 * driver) towards its bound is pushed into it; slower is taken as still.
 */
const LIMIT_PUSH = 1e-6;
/** How far (scaled units) the row probe moves every coordinate. */
const LOOP_ROW_PROBE = 0.01;
/**
 * Redundancy proof by travel: the rest of the block (without the closure
 * under test) is marched in steps of LOOP_REDUNDANT_STEP scaled units
 * (rad, or block lengths) along every direction it can move, both senses,
 * up to LOOP_REDUNDANT_TRAVEL or a fold or limit; at every step the
 * closure's own motions must close it again to LOOP_REDUNDANT_AGREEMENT of
 * the acceptance tolerances (1e-5 mm and 1e-7 rad). A closure that only
 * depends on the rest at one pose, or that holds the rest to a slightly
 * different path (a third crank 0.03 mm short of a parallelogram's), opens
 * by more than that within the travel; one that stays inside it over the
 * whole travel is redundant to that fraction of the tolerance there. This
 * is numerical evidence, not a symbolic proof.
 */
const LOOP_REDUNDANT_STEP = 0.1;
const LOOP_REDUNDANT_TRAVEL = 1;
const LOOP_REDUNDANT_AGREEMENT = 1e-2;
/**
 * Closures proven redundant, per assembly (its geometry and limits) and
 * per closing joint. A proof covers the travel around the pose it started
 * from, so it is kept for the same assembly and reused rather than marched
 * again on every view.
 */
const PROVEN_REDUNDANT = new WeakMap<AssemblySet, Set<string>>();
const DEG = Math.PI / 180;

export type AssemblyLoopDiagnosticCode =
  | 'loop:unsupported'
  | 'loop:redundant'
  | 'loop:over-constrained'
  | 'loop:locked'
  | 'loop:singular'
  | 'loop:driver-unavailable'
  | 'loop:no-closure'
  | 'loop:budget';

export interface AssemblyLoopBound {
  jointId: string;
  dof: number;
  side: 'min' | 'max';
}

export interface AssemblyLoopDiagnostic {
  code: AssemblyLoopDiagnosticCode;
  /** One plain sentence for the person driving the mechanism. */
  message: string;
  /** Closing joints of the block, in saved order. */
  closures: string[];
  /** Every joint on the block's cycles, in saved order. */
  joints: string[];
  driver?: AssemblyCouplingEnd;
  /** The limit that blocked the motion, when one did. */
  bound?: AssemblyLoopBound;
  /** Worst closure gap at the refused pose (document length unit). */
  linearResidual?: number;
  /** Worst closure rotation at the refused pose (rad). */
  angularResidual?: number;
  /** Local internal DOF at the accepted pose, driver included. */
  mobility?: number;
}

export interface AssemblyLoopBlockReport {
  closures: string[];
  joints: string[];
  /**
   * Solved: qualified and closed within tolerance at the returned values.
   * Always false for a refused block, whatever its geometry.
   */
  closed: boolean;
  diagnostic: AssemblyLoopDiagnostic | null;
  /** Local internal DOF: free coordinates less the closure rank. */
  mobility: number | null;
  /**
   * Assembly-mode witness: the sign of the passive Jacobian's determinant
   * when it is square. For a four-bar driven at its crank it has the sign
   * of the coupler–rocker triangle's signed area (up to one fixed sign per
   * layout); for an in-line slider-crank, of the connecting rod's
   * projection on the slide.
   */
  witness: 1 | -1 | null;
  /** Passive Jacobian's kept singular-value ratio at the pose. */
  singularity: number | null;
  /** Worst full-3D closure gap (document length unit) and rotation (rad). */
  linearResidual: number;
  angularResidual: number;
  /**
   * Closing joints proven implied by the rest of the block, in saved
   * order: at a regular closed pose, removing one leaves the closure rank
   * unchanged, and the block without it stays closed by it at nearby
   * closed samples along every direction the block can move. Reported as
   * `loop:redundant` on a closed block, which still solves and moves.
   * Each listed joint is implied by the others; removing all of them at
   * once may not be. Empty for an open block.
   */
  redundant: string[];
  /**
   * Closing joints whose equations depend on the others at this pose
   * without that proof: a fold, a limit in the way of a sample, or a
   * sample the others close and this one does not. Reported only, with no
   * claim of redundancy.
   */
  dependent: string[];
}

export interface AssemblyLoopSolveRequest {
  /** Seed values (the accepted pose); default the saved joint values. */
  values?: ReadonlyMap<string, readonly number[]>;
  /** The driven coordinate and its target (deg or document length). */
  driver?: AssemblyCouplingEnd & { value: number };
  /** Millimetres per document length unit (1 for mm documents). */
  millimetresPerUnit?: number;
  staleComponents?: ReadonlySet<string>;
  maxSteps?: number;
  maxRejectedSteps?: number;
  maxIterations?: number;
}

export type AssemblyLoopSolveResult =
  | {
      ok: true;
      /** Every joint's values, closed blocks solved. */
      values: Map<string, number[]>;
      /**
       * True when every loop in the assembly closes at `values`. A driver
       * outside a loop still moves (the request succeeds) while another
       * loop stays open; that loop is listed in `open` and its block report
       * says why. Export, interference and anything else that treats the
       * poses as authoritative must require `closed`.
       */
      closed: boolean;
      /** Closing joints of blocks that do not close, in saved order. */
      open: string[];
      blocks: AssemblyLoopBlockReport[];
    }
  | {
      ok: false;
      diagnostic: AssemblyLoopDiagnostic;
      /**
       * The last accepted pose on the way to the target, when the driver
       * moved at all: what a drag may hold at its soft stop. Null when
       * nothing was accepted beyond the seed. Never the refused pose.
       */
      reached: Map<string, number[]> | null;
      blocks: AssemblyLoopBlockReport[];
    };

// ── Small dense linear algebra ──────────────────────────────────────────

/** Row-major dense matrix. */
interface Matrix {
  rows: number;
  cols: number;
  d: Float64Array;
}

function matrix(rows: number, cols: number): Matrix {
  return { rows, cols, d: new Float64Array(rows * cols) };
}

function at(m: Matrix, i: number, j: number): number {
  return m.d[i * m.cols + j] as number;
}

function put(m: Matrix, i: number, j: number, value: number): void {
  m.d[i * m.cols + j] = value;
}

function columns(m: Matrix, keep: readonly number[]): Matrix {
  const out = matrix(m.rows, keep.length);
  for (let i = 0; i < m.rows; i += 1)
    keep.forEach((j, k) => put(out, i, k, at(m, i, j)));
  return out;
}

interface Svd {
  /** rows × cols, unit columns where the singular value is non-zero. */
  u: Matrix;
  /** Descending, one per column. */
  s: number[];
  /** cols × cols, orthonormal columns. */
  v: Matrix;
}

/**
 * One-sided Jacobi SVD. Deterministic: fixed sweep order, fixed stopping
 * rule. Accurate for the small matrices here (at most 12 × 16).
 */
function svd(a: Matrix): Svd {
  const m = a.rows;
  const n = a.cols;
  const u = { rows: m, cols: n, d: Float64Array.from(a.d) };
  const v = matrix(n, n);
  for (let j = 0; j < n; j += 1) put(v, j, j, 1);
  for (let sweep = 0; sweep < 60; sweep += 1) {
    let rotated = false;
    for (let p = 0; p < n - 1; p += 1) {
      for (let q = p + 1; q < n; q += 1) {
        let alpha = 0;
        let beta = 0;
        let gamma = 0;
        for (let i = 0; i < m; i += 1) {
          const up = at(u, i, p);
          const uq = at(u, i, q);
          alpha += up * up;
          beta += uq * uq;
          gamma += up * uq;
        }
        if (gamma === 0 || Math.abs(gamma) <= 1e-15 * Math.sqrt(alpha * beta))
          continue;
        rotated = true;
        const zeta = (beta - alpha) / (2 * gamma);
        const t =
          (zeta >= 0 ? 1 : -1) / (Math.abs(zeta) + Math.sqrt(1 + zeta * zeta));
        const c = 1 / Math.sqrt(1 + t * t);
        const s = c * t;
        for (let i = 0; i < m; i += 1) {
          const up = at(u, i, p);
          const uq = at(u, i, q);
          put(u, i, p, c * up - s * uq);
          put(u, i, q, s * up + c * uq);
        }
        for (let i = 0; i < n; i += 1) {
          const vp = at(v, i, p);
          const vq = at(v, i, q);
          put(v, i, p, c * vp - s * vq);
          put(v, i, q, s * vp + c * vq);
        }
      }
    }
    if (!rotated) break;
  }
  const norms = Array.from({ length: n }, (_, j) => {
    let sum = 0;
    for (let i = 0; i < m; i += 1) sum += at(u, i, j) ** 2;
    return Math.sqrt(sum);
  });
  const order = norms
    .map((value, j) => ({ value, j }))
    .sort((x, y) => y.value - x.value || x.j - y.j)
    .map((entry) => entry.j);
  const su = matrix(m, n);
  const sv = matrix(n, n);
  order.forEach((j, k) => {
    const norm = norms[j] as number;
    for (let i = 0; i < m; i += 1)
      put(su, i, k, norm > 0 ? at(u, i, j) / norm : 0);
    for (let i = 0; i < n; i += 1) put(sv, i, k, at(v, i, j));
  });
  return { u: su, s: order.map((j) => norms[j] as number), v: sv };
}

/** Numerical rank: singular values above the relative cutoff. */
function rankOf(s: readonly number[]): number {
  const top = s[0] ?? 0;
  if (!(top > 0)) return 0;
  return s.filter((value) => value > LOOP_RANK_TOLERANCE * top).length;
}

/** Determinant by Gaussian elimination with partial pivoting. */
function determinant(a: Matrix): number {
  const n = a.rows;
  const w = Float64Array.from(a.d);
  let det = 1;
  for (let k = 0; k < n; k += 1) {
    let pivot = k;
    for (let i = k + 1; i < n; i += 1)
      if (
        Math.abs(w[i * n + k] as number) > Math.abs(w[pivot * n + k] as number)
      )
        pivot = i;
    const p = w[pivot * n + k] as number;
    if (p === 0) return 0;
    if (pivot !== k) {
      det = -det;
      for (let j = 0; j < n; j += 1) {
        const tmp = w[k * n + j] as number;
        w[k * n + j] = w[pivot * n + j] as number;
        w[pivot * n + j] = tmp;
      }
    }
    det *= p;
    for (let i = k + 1; i < n; i += 1) {
      const f = (w[i * n + k] as number) / p;
      for (let j = k; j < n; j += 1)
        w[i * n + j] = (w[i * n + j] as number) - f * (w[k * n + j] as number);
    }
  }
  return det;
}

/**
 * Damped least-squares step −Σ σ/(σ² + λ) (uᵀr) v over the kept singular
 * directions: a Levenberg–Marquardt step, and the minimum-norm Gauss–Newton
 * step at λ = 0.
 */
function dampedStep(f: Svd, r: readonly number[], lambda: number): number[] {
  const n = f.v.rows;
  const step = new Array<number>(n).fill(0);
  const kept = rankOf(f.s);
  for (let k = 0; k < kept; k += 1) {
    const sigma = f.s[k] as number;
    let ur = 0;
    for (let i = 0; i < f.u.rows; i += 1)
      ur += at(f.u, i, k) * (r[i] as number);
    const scale = -(sigma / (sigma * sigma + lambda)) * ur;
    for (let j = 0; j < n; j += 1)
      step[j] = (step[j] as number) + scale * at(f.v, j, k);
  }
  return step;
}

// ── Block model ─────────────────────────────────────────────────────────

/** One free coordinate of a block joint. */
interface Coordinate {
  jointId: string;
  dof: number;
  unit: 'deg' | 'mm';
  min: number;
  max: number;
}

interface BlockModel {
  block: AssemblyLoopBlock;
  closures: AssemblyLoopClosure[];
  /** Components whose poses relative to the anchor are needed, parents first. */
  components: string[];
  anchor: string;
  /** Characteristic length (document units). */
  length: number;
  /** Plane normal in anchor coordinates. */
  normal: Vector3;
  /** In-plane basis in anchor coordinates. */
  inPlane: [Vector3, Vector3];
  /** Free coordinates: every block joint motion not pinned by a zero-width limit. */
  coordinates: Coordinate[];
}

type Values = Map<string, number[]>;

function copyValues(values: ReadonlyMap<string, readonly number[]>): Values {
  return new Map([...values].map(([id, v]) => [id, [...v]]));
}

/** Depth of each component below its root, from the forest links. */
function depthOf(
  links: ReadonlyMap<string, AssemblyForestLink>,
  id: string
): number {
  let depth = 0;
  for (let at = links.get(id); at; at = links.get(at.upstreamId)) depth += 1;
  return depth;
}

function lowestCommonAncestor(
  links: ReadonlyMap<string, AssemblyForestLink>,
  a: string,
  b: string
): string | null {
  let x = a;
  let y = b;
  let dx = depthOf(links, x);
  let dy = depthOf(links, y);
  while (dx > dy) {
    x = (links.get(x) as AssemblyForestLink).upstreamId;
    dx -= 1;
  }
  while (dy > dx) {
    y = (links.get(y) as AssemblyForestLink).upstreamId;
    dy -= 1;
  }
  while (x !== y) {
    const lx = links.get(x);
    const ly = links.get(y);
    if (!lx || !ly) return null;
    x = lx.upstreamId;
    y = ly.upstreamId;
  }
  return x;
}

/** The transform from a link's upstream component to its downstream one. */
function linkTransform(
  joint: AssemblyJoint,
  forward: boolean,
  values: readonly number[]
): RigidTransform {
  const fp = frameToTransform(joint.parent.frame);
  const fc = frameToTransform(joint.child.frame);
  const motion = jointMotion(joint.kind, values);
  return forward
    ? composeTransforms(composeTransforms(fp, motion), invertTransform(fc))
    : composeTransforms(
        composeTransforms(fc, invertTransform(motion)),
        invertTransform(fp)
      );
}

/** Poses of the block's components relative to its anchor. */
function relativePoses(
  model: BlockModel,
  links: ReadonlyMap<string, AssemblyForestLink>,
  joints: ReadonlyMap<string, AssemblyJoint>,
  values: ReadonlyMap<string, readonly number[]>
): Map<string, RigidTransform> {
  const poses = new Map<string, RigidTransform>();
  poses.set(model.anchor, {
    t: { x: 0, y: 0, z: 0 },
    q: { x: 0, y: 0, z: 0, w: 1 }
  });
  for (const id of model.components) {
    if (id === model.anchor) continue;
    const link = links.get(id) as AssemblyForestLink;
    const joint = joints.get(link.jointId) as AssemblyJoint;
    poses.set(
      id,
      composeTransforms(
        poses.get(link.upstreamId) as RigidTransform,
        linkTransform(joint, link.forward, values.get(joint.id) ?? [])
      )
    );
  }
  return poses;
}

/** World frames of a closing joint's two sides: Pp Fp M(q) and Pc Fc. */
function closureFrames(
  joint: AssemblyJoint,
  poses: ReadonlyMap<string, RigidTransform>,
  values: readonly number[]
): { parent: RigidTransform; child: RigidTransform } | null {
  const pp = poses.get(joint.parent.componentId);
  const pc = poses.get(joint.child.componentId);
  if (!pp || !pc) return null;
  return {
    parent: composeTransforms(
      composeTransforms(pp, frameToTransform(joint.parent.frame)),
      jointMotion(joint.kind, values)
    ),
    child: composeTransforms(pc, frameToTransform(joint.child.frame))
  };
}

/** Full 3D gap: translation length and relative rotation angle (rad). */
function frameGap(
  parent: RigidTransform,
  child: RigidTransform
): { linear: number; angular: number } {
  const dx = parent.t.x - child.t.x;
  const dy = parent.t.y - child.t.y;
  const dz = parent.t.z - child.t.z;
  const rel = multiplyQuaternions(
    { x: -child.q.x, y: -child.q.y, z: -child.q.z, w: child.q.w },
    parent.q
  );
  return {
    linear: Math.hypot(dx, dy, dz),
    angular: 2 * Math.atan2(Math.hypot(rel.x, rel.y, rel.z), Math.abs(rel.w))
  };
}

/**
 * The planar residual, three rows per closure: in-plane gap over the
 * characteristic length, and the relative turn about the normal (rad).
 */
function planarResidual(
  model: BlockModel,
  links: ReadonlyMap<string, AssemblyForestLink>,
  joints: ReadonlyMap<string, AssemblyJoint>,
  values: ReadonlyMap<string, readonly number[]>
): number[] {
  const poses = relativePoses(model, links, joints, values);
  const rows: number[] = [];
  const [u, v] = model.inPlane;
  for (const closure of model.closures) {
    const joint = joints.get(closure.jointId) as AssemblyJoint;
    const frames = closureFrames(joint, poses, values.get(joint.id) ?? []) as {
      parent: RigidTransform;
      child: RigidTransform;
    };
    const gap = {
      x: frames.parent.t.x - frames.child.t.x,
      y: frames.parent.t.y - frames.child.t.y,
      z: frames.parent.t.z - frames.child.t.z
    };
    const c = frames.child.q;
    const rel = multiplyQuaternions(
      { x: -c.x, y: -c.y, z: -c.z, w: c.w },
      frames.parent.q
    );
    const n = rotateVector({ x: -c.x, y: -c.y, z: -c.z, w: c.w }, model.normal);
    let turn = 2 * Math.atan2(rel.x * n.x + rel.y * n.y + rel.z * n.z, rel.w);
    if (turn > Math.PI) turn -= 2 * Math.PI;
    if (turn <= -Math.PI) turn += 2 * Math.PI;
    rows.push(dot3(gap, u) / model.length, dot3(gap, v) / model.length, turn);
  }
  return rows;
}

function norm(values: readonly number[]): number {
  return Math.hypot(...values);
}

function normalized(v: Vector3): Vector3 {
  const length = Math.hypot(v.x, v.y, v.z);
  return { x: v.x / length, y: v.y / length, z: v.z / length };
}

/**
 * The free coordinates of a block's joints: every motion not pinned by a
 * zero-width limit, bounded by its limit. `relax` frees a motion of its
 * limit (and a pinned one of its pin), for isolating which hard input
 * keeps a loop from closing.
 */
function blockCoordinates(
  block: AssemblyLoopBlock,
  joints: ReadonlyMap<string, AssemblyJoint>,
  relax: (jointId: string, dof: number) => boolean = () => false
): Coordinate[] {
  const coordinates: Coordinate[] = [];
  for (const id of block.joints) {
    const joint = joints.get(id) as AssemblyJoint;
    ASSEMBLY_JOINT_DOFS[joint.kind].forEach((unit, dof) => {
      const limit = relax(id, dof) ? null : (joint.limits[dof] ?? null);
      if (limit && limit.min === limit.max) return;
      coordinates.push({
        jointId: id,
        dof,
        unit,
        min: limit?.min ?? -Infinity,
        max: limit?.max ?? Infinity
      });
    });
  }
  return coordinates;
}

/** Why a block is outside the first slice's envelope, or a model of it. */
function blockModel(
  set: AssemblySet,
  forest: ReturnType<typeof assemblyJointForest>,
  block: AssemblyLoopBlock,
  joints: ReadonlyMap<string, AssemblyJoint>,
  values: ReadonlyMap<string, readonly number[]>,
  millimetresPerUnit: number
): BlockModel | string {
  if (block.groundInduced)
    return 'it closes through two grounded parts; ground one of them only';
  if (block.couplings.length > 0) return 'a coupled loop is not solved yet';
  if (block.closures.length > LOOP_MAX_BLOCK_CLOSURES)
    return `it has more than ${LOOP_MAX_BLOCK_CLOSURES} closing joints`;
  let count = 0;
  for (const id of block.joints) {
    const joint = joints.get(id) as AssemblyJoint;
    if (
      joint.kind !== 'revolute' &&
      joint.kind !== 'slider' &&
      joint.kind !== 'rigid'
    )
      return `${joint.name} is a ${joint.kind} joint; only revolute, slider and rigid joints close a loop yet`;
    count += ASSEMBLY_JOINT_DOFS[joint.kind].length;
  }
  const coordinates = blockCoordinates(block, joints);
  if (count > LOOP_MAX_BLOCK_COORDINATES)
    return `it has more than ${LOOP_MAX_BLOCK_COORDINATES} joint motions`;

  const closures = forest.closures.filter((c) =>
    block.closures.includes(c.jointId)
  );
  // The block hangs from the common ancestor of its closures' anchors.
  let anchor = closures[0]?.anchor ?? null;
  for (const closure of closures.slice(1))
    anchor =
      anchor && closure.anchor
        ? lowestCommonAncestor(forest.links, anchor, closure.anchor)
        : null;
  if (!anchor) return 'its loops do not share a part to solve from';
  const needed = new Set<string>([anchor]);
  for (const closure of closures) {
    const joint = joints.get(closure.jointId) as AssemblyJoint;
    for (const end of [joint.parent.componentId, joint.child.componentId])
      for (let at: string = end; at !== anchor && !needed.has(at);) {
        needed.add(at);
        at = (forest.links.get(at) as AssemblyForestLink).upstreamId;
      }
  }
  const components = forest.order.filter((id) => needed.has(id));

  // Characteristic length: the largest separation of joint frames on one
  // part of the block, floored at 1 mm.
  const origins = new Map<string, Vector3[]>();
  for (const id of block.joints) {
    const joint = joints.get(id) as AssemblyJoint;
    for (const end of [joint.parent, joint.child]) {
      const list = origins.get(end.componentId) ?? [];
      list.push(end.frame.origin);
      origins.set(end.componentId, list);
    }
  }
  let length = LOOP_CHARACTERISTIC_LENGTH_FLOOR_MM / millimetresPerUnit;
  for (const list of origins.values())
    for (let i = 0; i < list.length; i += 1)
      for (let j = i + 1; j < list.length; j += 1) {
        const a = list[i] as Vector3;
        const b = list[j] as Vector3;
        length = Math.max(length, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z));
      }

  // Planar qualification at the seed: revolute axes parallel to one normal,
  // slider directions perpendicular to it.
  const partial: BlockModel = {
    block,
    closures,
    components,
    anchor,
    length,
    normal: { x: 0, y: 0, z: 1 },
    inPlane: [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 }
    ],
    coordinates
  };
  const poses = relativePoses(partial, forest.links, joints, values);
  const axes: { joint: AssemblyJoint; axis: Vector3 }[] = [];
  for (const id of block.joints) {
    const joint = joints.get(id) as AssemblyJoint;
    if (joint.kind === 'rigid') continue;
    const pose = poses.get(joint.parent.componentId) as RigidTransform;
    axes.push({
      joint,
      axis: rotateVector(pose.q, joint.parent.frame.zAxis)
    });
  }
  const first = axes.find((entry) => entry.joint.kind === 'revolute');
  if (!first) return 'it has no revolute joint to set its plane';
  const normal = normalized(first.axis);
  for (const { joint, axis } of axes) {
    if (joint.kind === 'revolute') {
      const c = cross3(axis, normal);
      if (Math.hypot(c.x, c.y, c.z) > LOOP_PLANAR_AXIS_TOLERANCE)
        return `${joint.name} does not turn about the same axis direction as the rest of the loop`;
    } else if (Math.abs(dot3(axis, normal)) > LOOP_PLANAR_AXIS_TOLERANCE)
      return `${joint.name} does not slide in the loop's plane`;
  }
  const seed =
    Math.abs(normal.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 };
  const u = normalized(cross3(normal, seed));
  const v = cross3(normal, u);
  return { ...partial, normal, inPlane: [u, v] };
}

// ── Solving one block ───────────────────────────────────────────────────

interface Context {
  model: BlockModel;
  links: ReadonlyMap<string, AssemblyForestLink>;
  joints: ReadonlyMap<string, AssemblyJoint>;
  /** Indices into model.coordinates that the corrector moves. */
  passive: number[];
  /** Index of the driver coordinate, or −1. */
  driver: number;
  linearTolerance: number;
  maxIterations: number;
}

function toScaled(c: Coordinate, value: number, length: number): number {
  return c.unit === 'deg' ? value * DEG : value / length;
}

function fromScaled(c: Coordinate, x: number, length: number): number {
  return c.unit === 'deg' ? x / DEG : x * length;
}

function readCoordinates(
  ctx: Context,
  values: ReadonlyMap<string, readonly number[]>
): number[] {
  return ctx.model.coordinates.map((c) =>
    toScaled(c, values.get(c.jointId)?.[c.dof] ?? 0, ctx.model.length)
  );
}

function writeCoordinates(
  ctx: Context,
  base: Values,
  x: readonly number[]
): Values {
  const out = new Map(base);
  ctx.model.coordinates.forEach((c, index) => {
    const current = [...(out.get(c.jointId) ?? [])];
    current[c.dof] = fromScaled(c, x[index] as number, ctx.model.length);
    out.set(c.jointId, current);
  });
  return out;
}

function residualAt(
  ctx: Context,
  base: Values,
  x: readonly number[]
): number[] {
  return planarResidual(
    ctx.model,
    ctx.links,
    ctx.joints,
    writeCoordinates(ctx, base, x)
  );
}

/** Central differences, one-sided against a bound. Columns: every coordinate. */
function jacobian(
  ctx: Context,
  base: Values,
  x: readonly number[],
  rows: number
): Matrix {
  const n = ctx.model.coordinates.length;
  const j = matrix(rows, n);
  for (let col = 0; col < n; col += 1) {
    const c = ctx.model.coordinates[col] as Coordinate;
    const lo = toScaled(c, c.min, ctx.model.length);
    const hi = toScaled(c, c.max, ctx.model.length);
    const xi = x[col] as number;
    const plus = Math.min(xi + DIFF_STEP, hi);
    const minus = Math.max(xi - DIFF_STEP, lo);
    if (!(plus > minus)) continue;
    const xp = [...x];
    const xm = [...x];
    xp[col] = plus;
    xm[col] = minus;
    const rp = residualAt(ctx, base, xp);
    const rm = residualAt(ctx, base, xm);
    for (let row = 0; row < rows; row += 1)
      put(
        j,
        row,
        col,
        ((rp[row] as number) - (rm[row] as number)) / (plus - minus)
      );
  }
  return j;
}

/**
 * The corrector polishes to this fraction of the acceptance tolerances
 * while its iteration cap allows, so a closed pose is not left at the edge
 * of tolerance; acceptance itself uses the full tolerances.
 */
const POLISH = 1e-3;

function withinPlanarTolerance(
  ctx: Context,
  r: readonly number[],
  fraction = 1
): boolean {
  for (let k = 0; k < r.length; k += 3) {
    const linear =
      Math.hypot(r[k] as number, r[k + 1] as number) * ctx.model.length;
    if (linear > ctx.linearTolerance * fraction) return false;
    if (
      Math.abs(r[k + 2] as number) >
      LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD * fraction
    )
      return false;
  }
  return true;
}

/** Bound in scaled units. */
function bounds(ctx: Context, index: number): [number, number] {
  const c = ctx.model.coordinates[index] as Coordinate;
  return [
    toScaled(c, c.min, ctx.model.length),
    toScaled(c, c.max, ctx.model.length)
  ];
}

interface Corrected {
  x: number[];
  converged: boolean;
  /** A passive coordinate the projection holds at a bound. */
  bound: AssemblyLoopBound | null;
}

/**
 * Bounded Levenberg–Marquardt over the passive coordinates, starting from
 * `x` with the driver held. Every proposal is projected into the limits and
 * its residual recomputed; a rejected proposal raises the damping and
 * retries with a shorter step.
 */
function correct(
  ctx: Context,
  base: Values,
  start: readonly number[]
): Corrected {
  let x = [...start];
  for (const index of ctx.passive) {
    const [lo, hi] = bounds(ctx, index);
    x[index] = Math.min(hi, Math.max(lo, x[index] as number));
  }
  let r = residualAt(ctx, base, x);
  let cost = norm(r);
  let lambda = 0;
  for (let iteration = 0; iteration < ctx.maxIterations; iteration += 1) {
    if (withinPlanarTolerance(ctx, r, POLISH))
      return { x, converged: true, bound: null };
    const jp = columns(jacobian(ctx, base, x, r.length), ctx.passive);
    const f = svd(jp);
    const top = f.s[0] ?? 0;
    if (!(top > 0)) break;
    let accepted = false;
    for (let attempt = 0; attempt < 6 && !accepted; attempt += 1) {
      const step = dampedStep(f, r, lambda * top * top);
      const largest = Math.max(...step.map(Math.abs), 0);
      const shrink = largest > TRUST_RADIUS ? TRUST_RADIUS / largest : 1;
      const proposal = [...x];
      ctx.passive.forEach((index, k) => {
        const [lo, hi] = bounds(ctx, index);
        proposal[index] = Math.min(
          hi,
          Math.max(lo, (x[index] as number) + (step[k] as number) * shrink)
        );
      });
      const rp = residualAt(ctx, base, proposal);
      const cp = norm(rp);
      if (cp < cost) {
        x = proposal;
        r = rp;
        cost = cp;
        lambda = lambda / 10;
        accepted = true;
      } else lambda = lambda === 0 ? 1e-6 : lambda * 10;
    }
    if (!accepted) break;
  }
  if (withinPlanarTolerance(ctx, r)) return { x, converged: true, bound: null };
  let bound: AssemblyLoopBound | null = null;
  for (const index of ctx.passive) {
    const [lo, hi] = bounds(ctx, index);
    const c = ctx.model.coordinates[index] as Coordinate;
    const xi = x[index] as number;
    if (xi <= lo || xi >= hi) {
      bound = {
        jointId: c.jointId,
        dof: c.dof,
        side: xi <= lo ? 'min' : 'max'
      };
      break;
    }
  }
  return { x, converged: false, bound };
}

interface PoseQuality {
  /** σ_k / σ_1 of the passive Jacobian, k its rank at the start pose. */
  singularity: number;
  witness: 1 | -1 | null;
  mobility: number;
  passiveRank: number;
  rank: number;
  jacobian: Matrix;
}

/** Euclidean norm of each Jacobian row. */
function rowNorms(m: Matrix): number[] {
  return Array.from({ length: m.rows }, (_, i) => {
    let sum = 0;
    for (let j = 0; j < m.cols; j += 1) sum += at(m, i, j) ** 2;
    return Math.sqrt(sum);
  });
}

/**
 * Closure rows the block's coordinates act on anywhere: a row with a norm
 * above the rank cutoff (relative to the largest row) at this pose or at a
 * fixed nearby one, LOOP_ROW_PROBE away in every coordinate (scaled units).
 * The second pose keeps a row that only vanishes at this pose (one of a
 * scissor lift's rows at zero span); a row no coordinate moves anywhere
 * (the angular row of a loop of sliders) stays out.
 */
function effectiveRowCount(
  ctx: Context,
  base: Values,
  x: readonly number[],
  rows: number,
  here: Matrix
): number {
  return liveRows(ctx, base, x, rows, here).filter(Boolean).length;
}

/** Per row, whether effectiveRowCount counts it. */
function liveRows(
  ctx: Context,
  base: Values,
  x: readonly number[],
  rows: number,
  here: Matrix
): boolean[] {
  const probe = x.map((xi, col) => {
    const c = ctx.model.coordinates[col] as Coordinate;
    const lo = toScaled(c, c.min, ctx.model.length);
    const hi = toScaled(c, c.max, ctx.model.length);
    // Alternate the sense and vary the size so no symmetry survives.
    const offset = LOOP_ROW_PROBE * (col % 2 === 0 ? 1 : -1) * (1 + col / 7);
    return Math.min(Math.max(xi + offset, lo), hi);
  });
  const a = rowNorms(here);
  const b = rowNorms(jacobian(ctx, base, probe, rows));
  const topA = Math.max(0, ...a);
  const topB = Math.max(0, ...b);
  return Array.from(
    { length: rows },
    (_, row) =>
      (a[row] as number) > LOOP_RANK_TOLERANCE * topA ||
      (b[row] as number) > LOOP_RANK_TOLERANCE * topB
  );
}

function quality(
  ctx: Context,
  base: Values,
  x: readonly number[],
  rows: number,
  keptRank?: number
): PoseQuality {
  const full = jacobian(ctx, base, x, rows);
  const all = svd(full);
  const rank = rankOf(all.s);
  const jp = columns(full, ctx.passive);
  const fp = svd(jp);
  const passiveRank = rankOf(fp.s);
  const k = Math.max(1, keptRank ?? passiveRank);
  const top = fp.s[0] ?? 0;
  const singularity = top > 0 ? (fp.s[k - 1] ?? 0) / top : 0;
  let witness: 1 | -1 | null = null;
  if (jp.rows === jp.cols && jp.rows > 0) {
    const det = determinant(jp);
    witness = det > 0 ? 1 : det < 0 ? -1 : null;
  }
  return {
    singularity,
    witness,
    mobility: ctx.model.coordinates.length - rank,
    passiveRank,
    rank,
    jacobian: full
  };
}

/** The rows of `m` other than `skip`. */
function rowsExcept(m: Matrix, skip: readonly number[]): Matrix {
  const keep = Array.from({ length: m.rows }, (_, i) => i).filter(
    (i) => !skip.includes(i)
  );
  const out = matrix(keep.length, m.cols);
  keep.forEach((i, k) => {
    for (let j = 0; j < m.cols; j += 1) put(out, k, j, at(m, i, j));
  });
  return out;
}

/**
 * Which closing joints the rest of the block already implies, at a closed
 * pose `x` with quality `q` (docs/plans/assembly-closed-loop-solving.md,
 * `loop:redundant`). Removing a closure takes away its three rows and the
 * motions only its own cycle uses (the third crank of a double
 * parallelogram; nothing for a pin repeated on another's axis). Counting
 * equations, a closure adds `q.rank − rank(rest)` independent ones. It is a
 * candidate when that equals its own motions (the rest moves as it did
 * without it) and is fewer than its three rows (some of its equations
 * repeat the rest), and some of the block remains (otherwise there is no
 * rest to imply it). A dyad or a rigid triangle adds three for three rows
 * and is not one. A candidate is proven redundant at a regular pose when
 * the travel described at LOOP_REDUNDANT_STEP keeps it closed; otherwise
 * it is only dependent and claims nothing.
 */
function redundancy(
  ctx: Context,
  base: Values,
  x: readonly number[],
  q: PoseQuality,
  set: AssemblySet,
  /** Worst full-3D gap of `ids` at `values` (document unit, rad). */
  gaps: (
    values: Values,
    ids: readonly string[]
  ) => { linear: number; angular: number },
  staleComponents: ReadonlySet<string> | undefined
): { redundant: string[]; dependent: string[] } {
  const redundant: string[] = [];
  const dependent: string[] = [];
  const { model } = ctx;
  const cycles = model.closures.map(
    (closure) =>
      new Set<string>([
        closure.jointId,
        ...closure.path.flatMap((step) => (step.jointId ? [step.jointId] : []))
      ])
  );
  const proven = PROVEN_REDUNDANT.get(set) ?? new Set<string>();
  // A proof holds for one block: the same assembly with the same parts
  // left out.
  // JSON keeps distinct sets of part ids distinct, whatever they contain.
  const scope = JSON.stringify([...(staleComponents ?? [])].sort());
  model.closures.forEach((closure, ci) => {
    const own: number[] = [];
    const rest: number[] = [];
    model.coordinates.forEach((c, k) =>
      (cycles[ci]?.has(c.jointId) &&
      !cycles.some((cycle, cj) => cj !== ci && cycle.has(c.jointId))
        ? own
        : rest
      ).push(k)
    );
    const skip = [3 * ci, 3 * ci + 1, 3 * ci + 2];
    // A block of one closure leaves no rows: a zero row keeps every
    // direction free.
    const kept = rowsExcept(columns(q.jacobian, rest), skip);
    const reduced = kept.rows > 0 ? kept : matrix(1, rest.length);
    const f = svd(reduced);
    const rank = rankOf(f.s);
    const added = q.rank - rank;
    if (added !== own.length || added >= 3) return;
    // Nothing else to imply it, or a limit on its own motions, which may
    // bind somewhere the proof's travel did not reach: dependent only. A
    // pin of zero width has no motion to bind, and the travel checks the
    // closure itself, so it stays a candidate (issue #2811).
    const limited = own.some((k) => {
      const c = model.coordinates[k] as Coordinate;
      return Number.isFinite(c.min) || Number.isFinite(c.max);
    });
    if ((model.closures.length < 2 && rest.length === 0) || limited) {
      dependent.push(closure.jointId);
      return;
    }
    const key = JSON.stringify([scope, closure.jointId]);
    if (proven.has(key)) {
      redundant.push(closure.jointId);
      return;
    }
    const ok =
      q.singularity >= LOOP_SINGULAR_BAND &&
      marchesClosed(ctx, base, x, ci, own, rest, f, rank, gaps);
    if (ok) {
      proven.add(key);
      PROVEN_REDUNDANT.set(set, proven);
    }
    (ok ? redundant : dependent).push(closure.jointId);
  });
  return { redundant, dependent };
}

/**
 * The travel proof for closure `ci`: marches the rest of the block from `x`
 * along each direction it can move (the null space of `f`, the rest's
 * Jacobian without this closure, of rank `rank`), both senses, by
 * LOOP_REDUNDANT_STEP up to LOOP_REDUNDANT_TRAVEL. The march of one sense
 * ends early, without failing, where the rest stops converging, stalls on
 * a limit or changes rank (a fold); it fails where the rest stops closing
 * in full 3D. At each step the closure's own motions,
 * continued from the step before, must close it to
 * LOOP_REDUNDANT_AGREEMENT of the tolerances without jumping branch.
 * False when a step opens it, or when no sense of some direction moves.
 */
function marchesClosed(
  ctx: Context,
  base: Values,
  x: readonly number[],
  ci: number,
  own: readonly number[],
  rest: readonly number[],
  f: Svd,
  rank: number,
  gaps: (
    values: Values,
    ids: readonly string[]
  ) => { linear: number; angular: number }
): boolean {
  const { model } = ctx;
  const closure = model.closures[ci] as AssemblyLoopClosure;
  const otherIds = model.closures
    .filter((_, k) => k !== ci)
    .map((c) => c.jointId);
  const within = (
    worst: { linear: number; angular: number },
    fraction: number
  ) =>
    worst.linear <= ctx.linearTolerance * fraction &&
    worst.angular <= LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD * fraction;
  const others: BlockModel = {
    ...model,
    closures: model.closures.filter((_, k) => k !== ci)
  };
  const budget = Math.max(ctx.maxIterations, LOOP_MAX_ITERATIONS);
  // The rest of the block, its own motions held.
  const sampling: Context = {
    ...ctx,
    model: others,
    passive: [...rest],
    driver: -1,
    maxIterations: budget
  };
  // This closure alone, closed by its own motions.
  const closing: Context = {
    ...ctx,
    model: { ...model, closures: [closure] },
    passive: [...own],
    driver: -1,
    maxIterations: budget
  };
  const restRank = (at: readonly number[]) => {
    if (others.closures.length === 0) return { rank: 0, null: null };
    const m = columns(
      jacobian(sampling, base, at, others.closures.length * 3),
      rest
    );
    const g = svd(m);
    return { rank: rankOf(g.s), null: g };
  };
  // Whether this closure's own motions, continued from `from`, close it
  // again on the rest at `there` without jumping branch.
  const follows = (there: readonly number[], from: readonly number[]) => {
    const followed = correct(closing, base, there);
    const jump = Math.max(
      0,
      ...own.map((index) =>
        Math.abs((followed.x[index] as number) - (from[index] as number))
      )
    );
    const ok =
      jump <= BRANCH_JUMP &&
      withinPlanarTolerance(
        closing,
        residualAt(closing, base, followed.x),
        LOOP_REDUNDANT_AGREEMENT
      ) &&
      within(
        gaps(writeCoordinates(closing, base, followed.x), [closure.jointId]),
        LOOP_REDUNDANT_AGREEMENT
      );
    return ok ? followed.x : null;
  };
  // Step zero: the rest settled on its own from `x`, where the closure must
  // already agree. A rest that cannot move takes no step below, and a pose
  // accepted within tolerance may only split a small disagreement.
  const settled = correct(sampling, base, x);
  if (
    !settled.converged ||
    !within(gaps(writeCoordinates(sampling, base, settled.x), otherIds), 1) ||
    !follows(settled.x, x)
  )
    return false;
  for (let k = rank; k < rest.length; k += 1) {
    let moved = false;
    for (const sense of [1, -1]) {
      let current = [...x];
      let direction = rest.map((_, j) => sense * at(f.v, j, k));
      for (
        let travelled = 0;
        travelled < LOOP_REDUNDANT_TRAVEL - 1e-12;
        travelled += LOOP_REDUNDANT_STEP
      ) {
        const start = [...current];
        rest.forEach((index, j) => {
          start[index] =
            (current[index] as number) +
            LOOP_REDUNDANT_STEP * (direction[j] as number);
        });
        const sample = correct(sampling, base, start);
        if (!sample.converged) break;
        const step = Math.max(
          ...rest.map((index) =>
            Math.abs((sample.x[index] as number) - (current[index] as number))
          )
        );
        // No movement at all: the rest is held (a limit, the band).
        if (!(step > 1e-9)) break;
        // The rest itself must close in full 3D there. Where it does not
        // (an axis inside the planar tolerance but off the plane), the
        // travel past it is unproven, so the proof fails rather than stop.
        if (
          !within(gaps(writeCoordinates(sampling, base, sample.x), otherIds), 1)
        )
          return false;
        const there = restRank(sample.x);
        if (there.rank !== rank) break;
        const followed = follows(sample.x, current);
        if (!followed) return false;
        moved = true;
        // A short step that converged reached a limit or a fold of the
        // rest: tested above, it ends the travel.
        if (step < LOOP_REDUNDANT_STEP / 4) break;
        // The next direction: the last one, kept in the rest's null space.
        if (there.null) {
          const g = there.null;
          const next = new Array<number>(rest.length).fill(0);
          for (let a = rank; a < rest.length; a += 1) {
            let dot = 0;
            for (let j = 0; j < rest.length; j += 1)
              dot += at(g.v, j, a) * (direction[j] as number);
            for (let j = 0; j < rest.length; j += 1)
              next[j] = (next[j] as number) + dot * at(g.v, j, a);
          }
          const size = norm(next);
          if (!(size > 0.5)) break;
          direction = next.map((value) => value / size);
        }
        current = followed;
      }
    }
    if (!moved) return false;
  }
  return true;
}

/**
 * The mode check for every block, square or not: the passive Jacobian at
 * the new pose, projected on the kept singular directions of the one at the
 * accepted pose, must keep a positive determinant. At the accepted pose the
 * projection is diag(σ) > 0; a step across a toggle (a rank-k fold in those
 * directions) changes its sign. For a square block this agrees with the
 * absolute witness; it also guards a rectangular one, which has none.
 *
 * Each direction must also keep its own sign (a positive diagonal). Two
 * directions that cross zero together leave the determinant's sign as it
 * was, so a step jumping over such a point would pass the determinant
 * test: a scissor lift driven from its pin through zero span, where both
 * links line up, is one. The diagonal is σ_i plus the change of the
 * Jacobian along that direction, so it turns negative only when the step
 * changes the Jacobian by as much as σ_i; far from a singularity it stays
 * positive, and a step it refuses is halved and retried.
 */
function keepsOrientation(
  before: Matrix,
  after: Matrix,
  rank: number
): boolean {
  const basis = svd(before);
  const k = Math.min(rank, basis.s.length);
  if (k === 0) return true;
  const w = matrix(k, k);
  for (let a = 0; a < k; a += 1)
    for (let b = 0; b < k; b += 1) {
      let sum = 0;
      for (let i = 0; i < after.rows; i += 1)
        for (let j = 0; j < after.cols; j += 1)
          sum += at(basis.u, i, a) * at(after, i, j) * at(basis.v, j, b);
      put(w, a, b, sum);
    }
  for (let a = 0; a < k; a += 1) if (!(at(w, a, a) > 0)) return false;
  return determinant(w) > 0;
}

/** Full-3D closure gaps through the tree solve, independent of this file's residual. */
export function assemblyLoopClosureGaps(
  set: AssemblySet,
  values: ReadonlyMap<string, readonly number[]>,
  closingJoints: readonly string[],
  staleComponents?: ReadonlySet<string>
): Map<string, { linear: number; angular: number }> {
  const solution = solveAssembly(set, values, undefined, staleComponents);
  const out = new Map<string, { linear: number; angular: number }>();
  for (const id of closingJoints) {
    const joint = set.joints.find((j) => j.id === id);
    if (!joint) continue;
    const frames = closureFrames(
      joint,
      solution.poses,
      solution.values.get(id) ?? joint.values
    );
    if (frames) out.set(id, frameGap(frames.parent, frames.child));
  }
  return out;
}

function worstGap(
  gaps: ReadonlyMap<string, { linear: number; angular: number }>
): { linear: number; angular: number } {
  let linear = 0;
  let angular = 0;
  for (const gap of gaps.values()) {
    linear = Math.max(linear, gap.linear);
    angular = Math.max(angular, gap.angular);
  }
  return { linear, angular };
}

/** "a", "a and b", "a, b and c" (or "or"). */
function listNames(names: readonly string[], word: 'and' | 'or'): string {
  if (names.length <= 1) return names[0] ?? '';
  return `${names.slice(0, -1).join(', ')} ${word} ${names[names.length - 1]}`;
}

function formatValue(value: number, unit: 'deg' | 'mm'): string {
  const rounded = Number(value.toFixed(unit === 'deg' ? 2 : 3));
  return unit === 'deg' ? `${rounded}°` : `${rounded}`;
}

// ── Public entry ────────────────────────────────────────────────────────

/**
 * Solves every closed loop of an assembly at the seed values, moving one
 * driver if given. Blocks without the driver are only closed from their
 * seed (a legacy file's values, or values another block left). The driver's
 * block decides the result; other blocks that cannot close are reported
 * in `blocks` and refuse the request only when no driver is given.
 */
export function solveAssemblyLoops(
  set: AssemblySet,
  request: AssemblyLoopSolveRequest = {}
): AssemblyLoopSolveResult {
  const millimetresPerUnit = request.millimetresPerUnit ?? 1;
  const linearTolerance = LOOP_CLOSURE_LINEAR_TOLERANCE_MM / millimetresPerUnit;
  const forest = assemblyJointForest(set, request.staleComponents);
  const joints = new Map(set.joints.map((j) => [j.id, j]));
  let values: Values = new Map(
    set.joints.map((j) => [
      j.id,
      clampJointValues(j, request.values?.get(j.id) ?? j.values)
    ])
  );
  const driver = request.driver;
  const driverJoint = driver ? joints.get(driver.jointId) : undefined;
  if (driver && driverJoint) {
    const own = [...(values.get(driver.jointId) ?? [])];
    own[driver.dof] = clampToLimit(
      driver.value,
      driverJoint.limits[driver.dof]
    );
    // Applied below by the block that owns it; outside any block it is
    // just a tree value.
    if (!forest.blocks.some((b) => b.joints.includes(driver.jointId)))
      values.set(driver.jointId, own);
  }

  const reports: AssemblyLoopBlockReport[] = [];
  let failure: {
    diagnostic: AssemblyLoopDiagnostic;
    /** The driver's block's reached values, and that block's joints. */
    reached: { values: Values; joints: readonly string[] } | null;
  } | null = null;
  for (const block of forest.blocks) {
    const owns = !!driver && block.joints.includes(driver.jointId);
    const outcome = solveBlock({
      set,
      forest,
      block,
      joints,
      values,
      driver: owns ? driver : undefined,
      millimetresPerUnit,
      linearTolerance,
      maxSteps: request.maxSteps ?? LOOP_MAX_CONTINUATION_STEPS,
      maxRejectedSteps: request.maxRejectedSteps ?? LOOP_MAX_REJECTED_STEPS,
      maxIterations: request.maxIterations ?? LOOP_MAX_ITERATIONS,
      staleComponents: request.staleComponents
    });
    reports.push(outcome.report);
    if (outcome.ok) values = outcome.values;
    else if (owns || !driver)
      failure ??= {
        diagnostic: outcome.diagnostic,
        reached:
          owns && outcome.reached
            ? { values: outcome.reached, joints: block.joints }
            : null
      };
  }
  if (failure) {
    // The reached pose is the final values (every other block as solved
    // after the driver's block stopped) with only the driver's block taken
    // from where it stopped. Blocks share no coordinates, so the two never
    // overwrite each other.
    let reached: Values | null = null;
    if (failure.reached) {
      reached = copyValues(values);
      for (const id of failure.reached.joints) {
        const own = failure.reached.values.get(id);
        if (own) reached.set(id, [...own]);
      }
    }
    return {
      ok: false,
      diagnostic: failure.diagnostic,
      reached,
      blocks: reports
    };
  }
  const order = new Map(set.joints.map((j, index) => [j.id, index]));
  const open = reports
    .filter((r) => !r.closed)
    .flatMap((r) => r.closures)
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
  return {
    ok: true,
    values: copyValues(values),
    closed: open.length === 0,
    open,
    blocks: reports
  };
}

type BlockOutcome =
  | { ok: true; values: Values; report: AssemblyLoopBlockReport }
  | {
      ok: false;
      diagnostic: AssemblyLoopDiagnostic;
      reached: Values | null;
      report: AssemblyLoopBlockReport;
    };

function solveBlock(input: {
  set: AssemblySet;
  forest: ReturnType<typeof assemblyJointForest>;
  block: AssemblyLoopBlock;
  joints: ReadonlyMap<string, AssemblyJoint>;
  values: Values;
  driver: (AssemblyCouplingEnd & { value: number }) | undefined;
  millimetresPerUnit: number;
  linearTolerance: number;
  maxSteps: number;
  maxRejectedSteps: number;
  maxIterations: number;
  staleComponents: ReadonlySet<string> | undefined;
}): BlockOutcome {
  const { set, block, joints, driver, linearTolerance } = input;
  const base: Values = input.values;
  const closures = [...block.closures];
  const blockJoints = [...block.joints];
  const gapsAt = (values: Values) =>
    assemblyLoopClosureGaps(set, values, closures, input.staleComponents);
  const describe = (
    code: AssemblyLoopDiagnosticCode,
    message: string,
    extra: Partial<AssemblyLoopDiagnostic> = {}
  ): AssemblyLoopDiagnostic => ({
    code,
    message,
    closures,
    joints: blockJoints,
    ...(driver ? { driver: { jointId: driver.jointId, dof: driver.dof } } : {}),
    ...extra
  });
  const refuse = (
    diagnostic: AssemblyLoopDiagnostic,
    reached: Values | null,
    at: Values,
    q: PoseQuality | null
  ): BlockOutcome => {
    // The diagnostic measures the refused pose; the report measures what
    // the caller is handed back (the reached pose, else the seed).
    const refused = worstGap(gapsAt(at));
    const worst = worstGap(gapsAt(reached ?? base));
    return {
      ok: false,
      diagnostic: {
        ...diagnostic,
        linearResidual: diagnostic.linearResidual ?? refused.linear,
        angularResidual: diagnostic.angularResidual ?? refused.angular,
        ...(q ? { mobility: q.mobility } : {})
      },
      reached,
      report: {
        closures,
        joints: blockJoints,
        closed: false,
        diagnostic,
        mobility: q?.mobility ?? null,
        witness: q?.witness ?? null,
        singularity: q?.singularity ?? null,
        linearResidual: worst.linear,
        angularResidual: worst.angular,
        redundant: [],
        dependent: []
      }
    };
  };

  const model = blockModel(
    set,
    input.forest,
    block,
    joints,
    base,
    input.millimetresPerUnit
  );
  if (typeof model === 'string')
    return refuse(
      describe('loop:unsupported', `This loop is not solved: ${model}.`),
      null,
      base,
      null
    );
  const driverIndex = driver
    ? model.coordinates.findIndex(
        (c) => c.jointId === driver.jointId && c.dof === driver.dof
      )
    : -1;
  const passive = model.coordinates
    .map((_, index) => index)
    .filter((index) => index !== driverIndex);
  const ctx: Context = {
    model,
    links: input.forest.links,
    joints,
    passive,
    driver: driverIndex,
    linearTolerance,
    maxIterations: input.maxIterations
  };
  const rows = model.closures.length * 3;
  const accepts = (values: Values) => {
    const worst = worstGap(gapsAt(values));
    return {
      ok:
        worst.linear <= linearTolerance &&
        worst.angular <= LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD,
      worst
    };
  };

  /**
   * Why a seed that does not close cannot. Freeing the block's hard inputs
   * (limits, and motions pinned by a zero-width limit; never the driver's)
   * one at a time from the same seed isolates the ones whose release alone
   * closes it nearby, in full 3D and past that input. A local correction
   * proves nothing about the rest of the travel (the loop may close within
   * its limits elsewhere), so that is reported as `loop:no-closure` naming
   * what would close it nearby. Only when nothing in the loop can move
   * (every motion pinned, or the driver's) is the conflict proven:
   * `loop:over-constrained`. Runs with a full corrector budget even for a
   * status check, and only for a block that is open.
   */
  const unclosed = (): AssemblyLoopDiagnostic => {
    const plain = describe(
      'loop:no-closure',
      'This loop does not close from its saved values.'
    );
    const hard: { jointId: string; dof: number; pinned: boolean }[] = [];
    for (const id of blockJoints) {
      const joint = joints.get(id) as AssemblyJoint;
      ASSEMBLY_JOINT_DOFS[joint.kind].forEach((_, dof) => {
        const limit = joint.limits[dof] ?? null;
        const isDriver = driver?.jointId === id && driver.dof === dof;
        if (limit && !isDriver)
          hard.push({ jointId: id, dof, pinned: limit.min === limit.max });
      });
    }
    if (hard.length === 0) return plain;
    const budget = Math.max(input.maxIterations, LOOP_MAX_ITERATIONS);
    const attempt = (relax: (jointId: string, dof: number) => boolean) => {
      const coordinates = blockCoordinates(block, joints, relax);
      const at = driver
        ? coordinates.findIndex(
            (c) => c.jointId === driver.jointId && c.dof === driver.dof
          )
        : -1;
      const freed: Context = {
        ...ctx,
        model: { ...model, coordinates },
        passive: coordinates.map((_, k) => k).filter((k) => k !== at),
        driver: at,
        maxIterations: budget
      };
      const result = correct(freed, base, readCoordinates(freed, base));
      if (!result.converged) return null;
      const closed = writeCoordinates(freed, base, result.x);
      // Re-read in full 3D through the tree solve, which clamps to limits:
      // with the freed ones lifted.
      const lifted: AssemblySet = {
        ...set,
        joints: set.joints.map((j) =>
          blockJoints.includes(j.id)
            ? {
                ...j,
                limits: j.limits.map((limit, dof) =>
                  relax(j.id, dof) ? null : limit
                )
              }
            : j
        )
      };
      const worst = worstGap(
        assemblyLoopClosureGaps(lifted, closed, closures, input.staleComponents)
      );
      return worst.linear <= linearTolerance &&
        worst.angular <= LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD
        ? closed
        : null;
    };
    // A status check corrects nothing: the limits as they are might close
    // it, which is no conflict at all.
    if (input.maxIterations < budget && attempt(() => false)) return plain;
    const blocking: AssemblyLoopBound[] = [];
    for (const h of hard) {
      const closed = attempt(
        (jointId, dof) => jointId === h.jointId && dof === h.dof
      );
      if (!closed) continue;
      const limit = joints.get(h.jointId)?.limits[h.dof];
      const value = closed.get(h.jointId)?.[h.dof];
      if (!limit || value === undefined) continue;
      // Only an input the closed pose lies past is in the way.
      if (value > limit.max)
        blocking.push({ jointId: h.jointId, dof: h.dof, side: 'max' });
      else if (value < limit.min)
        blocking.push({ jointId: h.jointId, dof: h.dof, side: 'min' });
    }
    if (blocking.length === 0) return plain;
    const name = (bound: AssemblyLoopBound) =>
      joints.get(bound.jointId)?.name ?? 'a joint';
    const pinned = (bound: AssemblyLoopBound) =>
      hard.find((h) => h.jointId === bound.jointId && h.dof === bound.dof)
        ?.pinned ?? false;
    const only =
      blocking.length === 1 ? (blocking[0] as AssemblyLoopBound) : null;
    // Nothing moves but the inputs themselves: no other closed pose exists.
    if (passive.length === 0)
      return describe(
        'loop:over-constrained',
        only
          ? `This loop cannot close: ${name(only)} is fixed where the rest of the loop cannot meet it.`
          : `This loop cannot close: its fixed joints do not meet. Freeing any one of ${listNames(blocking.map(name), 'or')} would let it close.`,
        only ? { bound: only } : {}
      );
    if (only)
      return describe(
        'loop:no-closure',
        pinned(only)
          ? `This loop does not close from its saved values. Freed, ${name(only)} would let it close nearby.`
          : `This loop does not close from its saved values. Past the ${only.side === 'max' ? 'upper' : 'lower'} limit of ${name(only)} it would close nearby.`,
        { bound: only }
      );
    return describe(
      'loop:no-closure',
      `This loop does not close from its saved values. Freeing any one of ${listNames(blocking.map(name), 'or')} would let it close nearby.`
    );
  };

  // Close the seed first, with the driver where it stands: a legacy file's
  // values, or a pose whose loop was edited. Opening never rewrites; this
  // only reports.
  let x = readCoordinates(ctx, base);
  let current = base;
  if (!withinPlanarTolerance(ctx, residualAt(ctx, base, x))) {
    const seeded = correct(ctx, base, x);
    if (!seeded.converged)
      return refuse(
        unclosed(),
        null,
        writeCoordinates(ctx, base, seeded.x),
        null
      );
    x = seeded.x;
    current = writeCoordinates(ctx, base, x);
  }
  const start = accepts(current);
  if (!start.ok)
    return refuse(
      describe(
        'loop:no-closure',
        'This loop does not close: its parts are out of line across the loop.'
      ),
      null,
      current,
      null
    );
  const startQuality = quality(ctx, current, x, rows);
  const report = (
    values: Values,
    at: readonly number[],
    q: PoseQuality
  ): AssemblyLoopBlockReport => {
    const worst = worstGap(gapsAt(values));
    const { redundant, dependent } = redundancy(
      ctx,
      values,
      at,
      q,
      set,
      (v, ids) =>
        worstGap(assemblyLoopClosureGaps(set, v, ids, input.staleComponents)),
      input.staleComponents
    );
    const names = redundant.map((id) => joints.get(id)?.name ?? id);
    return {
      closures,
      joints: blockJoints,
      closed: true,
      // Reported, never refused: the block still solves and moves.
      diagnostic:
        redundant.length > 0
          ? describe(
              'loop:redundant',
              redundant.length === 1
                ? `${names[0]} closes a redundant part of this loop: without it, and the joints only it closes, the loop moves the same way.`
                : `${listNames(names, 'and')} each close a redundant part of this loop: without any one of them, and the joints only it closes, the loop moves the same way.`,
              { mobility: q.mobility }
            )
          : null,
      mobility: q.mobility,
      witness: q.witness,
      singularity: q.singularity,
      linearResidual: worst.linear,
      angularResidual: worst.angular,
      redundant,
      dependent
    };
  };

  if (driverIndex < 0 || !driver)
    return {
      ok: true,
      values: current,
      report: report(current, x, startQuality)
    };

  const coordinate = model.coordinates[driverIndex] as Coordinate;
  const target = toScaled(
    coordinate,
    clampToLimit(driver.value, { min: coordinate.min, max: coordinate.max }),
    model.length
  );
  const from = x[driverIndex] as number;
  if (Math.abs(target - from) <= 1e-15)
    return {
      ok: true,
      values: current,
      report: report(current, x, startQuality)
    };
  if (startQuality.mobility <= 0)
    return refuse(
      describe(
        'loop:locked',
        'This loop is locked: it closes, but nothing in it can move.'
      ),
      null,
      current,
      startQuality
    );
  // Closure rows the coordinates act on at all. A row no coordinate moves
  // (the angular row of a loop of sliders) fixes nothing, so it does not
  // count towards fixing the passive coordinates below.
  const effectiveRows = effectiveRowCount(
    ctx,
    base,
    x,
    rows,
    startQuality.jacobian
  );
  if (
    startQuality.passiveRank < startQuality.rank ||
    // The closure rows should fix every passive coordinate, but they do not
    // here: a singular seed (a scissor lift saved at zero span) where the
    // driver would leave a second branch to chance. Rows that depend on one
    // another everywhere without being zero (not met in a planar loop of
    // joints on principal axes) would also land here: refused, not guessed.
    (effectiveRows >= passive.length &&
      startQuality.passiveRank < passive.length) ||
    startQuality.singularity < LOOP_SINGULAR_BAND
  )
    return refuse(
      describe(
        'loop:driver-unavailable',
        `${joints.get(driver.jointId)?.name ?? 'This joint'} cannot drive the loop from here. Drive another joint.`
      ),
      null,
      current,
      startQuality
    );

  // Bounded continuation in driver space.
  const keptRank = startQuality.passiveRank;
  const witness = startQuality.witness;
  const maxStep =
    coordinate.unit === 'deg' ? LOOP_MAX_STEP_DEG * DEG : LOOP_MAX_STEP_LENGTHS;
  let step = Math.min(maxStep, Math.abs(target - from));
  let accepted = { x, values: current, quality: startQuality };
  // The best-conditioned pose the request passed, for telling a stop that
  // ran into a fold from one that ran out of steps leaving it.
  let peak = startQuality.singularity;
  let moved = false;
  let lastBound: AssemblyLoopBound | null = null;
  let taken = 0;
  let rejected = 0;
  while (taken < input.maxSteps && rejected < input.maxRejectedSteps) {
    const position = accepted.x[driverIndex] as number;
    const remaining = target - position;
    if (Math.abs(remaining) <= 1e-15) break;
    const passiveBefore = columns(accepted.quality.jacobian, passive);
    // Predictor: the tangent −Jp⁺ Jd, from the accepted pose.
    const jd = Array.from({ length: rows }, (_, row) =>
      at(accepted.quality.jacobian, row, driverIndex)
    );
    const tangent = dampedStep(
      svd(columns(accepted.quality.jacobian, passive)),
      jd,
      0
    );
    const steepest = Math.max(...tangent.map(Math.abs), 0);
    const reachable =
      steepest > 0 ? PREDICT_RADIUS / steepest : Number.POSITIVE_INFINITY;
    const delta =
      Math.sign(remaining) * Math.min(step, reachable, Math.abs(remaining));
    // No representable progress (a value so large the step rounds away):
    // stop rather than accept the same pose forever.
    if (position + delta === position) break;
    const predicted = [...accepted.x];
    predicted[driverIndex] = position + delta;
    passive.forEach((index, k) => {
      predicted[index] =
        (predicted[index] as number) + (tangent[k] as number) * delta;
    });
    const corrected = correct(ctx, base, predicted);
    let ok = corrected.converged;
    let q: PoseQuality | null = null;
    let values: Values | null = null;
    if (ok) {
      const jump = Math.max(
        ...passive.map((index) =>
          Math.abs(
            (corrected.x[index] as number) - (accepted.x[index] as number)
          )
        ),
        0
      );
      ok = jump <= BRANCH_JUMP;
    }
    if (ok) {
      q = quality(ctx, base, corrected.x, rows, keptRank);
      ok =
        q.singularity >= LOOP_SINGULAR_BAND &&
        (witness === null || q.witness === witness) &&
        keepsOrientation(passiveBefore, columns(q.jacobian, passive), keptRank);
    }
    if (ok) {
      values = writeCoordinates(ctx, base, corrected.x);
      ok = accepts(values).ok;
    }
    if (ok && q && values) {
      accepted = { x: corrected.x, values, quality: q };
      peak = Math.max(peak, q.singularity);
      moved = true;
      taken += 1;
      continue;
    }
    if (corrected.bound) lastBound = corrected.bound;
    rejected += 1;
    step = Math.abs(delta) / 2;
  }

  const reachedValue = accepted.x[driverIndex] as number;
  if (Math.abs(target - reachedValue) <= 1e-15)
    return {
      ok: true,
      values: accepted.values,
      report: report(accepted.values, accepted.x, accepted.quality)
    };
  const driverName = joints.get(driver.jointId)?.name ?? 'The driver';
  const stopped = formatValue(
    fromScaled(coordinate, reachedValue, model.length),
    coordinate.unit
  );
  const reached = moved ? accepted.values : null;
  const limitStop = (bound: AssemblyLoopBound) =>
    refuse(
      describe(
        'loop:over-constrained',
        `The loop stops at ${driverName} ${stopped}: ${joints.get(bound.jointId)?.name ?? 'a joint'} is at its limit.`,
        { bound }
      ),
      reached,
      accepted.values,
      accepted.quality
    );
  const pushesInto = (bound: AssemblyLoopBound, direction: number) => {
    const index = model.coordinates.findIndex(
      (c) => c.jointId === bound.jointId && c.dof === bound.dof
    );
    if (index < 0 || index === driverIndex) return false;
    const k = passive.indexOf(index);
    if (k < 0) return false;
    const [lo, hi] = bounds(ctx, index);
    const xi = accepted.x[index] as number;
    if (Math.abs(xi - (bound.side === 'min' ? lo : hi)) > LIMIT_CONTACT)
      return false;
    // The passive velocity per unit of driver at the stop: −Jp⁺ Jd, as the
    // predictor uses it.
    const jd = Array.from({ length: rows }, (_, row) =>
      at(accepted.quality.jacobian, row, driverIndex)
    );
    const tangent = dampedStep(
      svd(columns(accepted.quality.jacobian, passive)),
      jd,
      0
    );
    const outward = bound.side === 'max' ? 1 : -1;
    return outward * (tangent[k] as number) * direction > LIMIT_PUSH;
  };
  // A passive coordinate resting on its limit at the stop, with the motion
  // pushing it further, names the stop, even where the pose is also close
  // to a fold. One that only touches its limit, or moves off it, does not.
  if (lastBound && pushesInto(lastBound, Math.sign(target - reachedValue)))
    return limitStop(lastBound);
  // A singular stop is one the motion ran into: near the band and either
  // past the best-conditioned pose the request reached, or unable to move at
  // all. A request that leaves a fold (a stop driven back in reverse) while
  // still conditioning better did not run into one, however small the ratio
  // still is: its scale differs between mechanisms (a scissor lift's sits
  // near 0.04 at a regular pose). Steps shrink as a fold nears, so a request
  // that spends its step budget conditioning worse is called singular too,
  // even where the value lies short of the fold: whether a fold lies ahead
  // is not known without going further.
  if (
    accepted.quality.singularity < SINGULAR_NEAR &&
    (accepted.quality.singularity < peak || !moved)
  )
    return refuse(
      describe(
        'loop:singular',
        `The loop stops at ${driverName} ${stopped}: it cannot pass this position without flipping.`
      ),
      reached,
      accepted.values,
      accepted.quality
    );
  if (lastBound) return limitStop(lastBound);
  return refuse(
    describe(
      'loop:budget',
      `The loop stopped at ${driverName} ${stopped} before reaching the requested value.`
    ),
    reached,
    accepted.values,
    accepted.quality
  );
}
