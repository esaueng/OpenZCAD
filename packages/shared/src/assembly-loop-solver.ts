import type { Vector3 } from './index';
import {
  ASSEMBLY_JOINT_DOFS,
  MAX_ASSEMBLY_MAGNITUDE,
  couplingEndKey,
  type AssemblyCoupling,
  type AssemblyCouplingEnd,
  type AssemblyJoint,
  type AssemblySet
} from './assembly';
import {
  coupledJointValues,
  couplingGroups,
  type AssemblyCouplingGroup,
  type AssemblyCouplingMember
} from './assembly-coupling';
import {
  assemblyJointForest,
  liveAssemblyCouplings,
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
/**
 * Look-ahead for a stop that spends its step budget conditioning worse:
 * up to this many further steps (and the request's refused attempts
 * again), whose poses are never kept, tell a fold ahead of the
 * requested value (`loop:singular`) from a value the loop reaches
 * (`loop:budget`). Steps shrink about as the square root of the distance
 * to a fold, so a fold within a few default steps' travel is found well
 * inside it. A fold further on than the look-ahead goes is left a budget
 * stop: the next sample runs into it.
 */
export const LOOP_MAX_PROBE_STEPS = 16;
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
/**
 * Shortest driver change (scaled units) the trial step that tests a push
 * into a limit is halved to, when the refused attempt it repeats lands off
 * the branch: the finite-difference step. The singularity band already
 * stops a four-bar within about this much driver travel of its fold, so a
 * shorter trial cannot tell a limit just short of the fold from the fold.
 * From the largest step (10°, or 0.25 block lengths) that is at most 18
 * halvings.
 */
const LIMIT_TRIAL_FLOOR = DIFF_STEP;
/** How far (scaled units) the row probe moves every coordinate. */
const LOOP_ROW_PROBE = 0.01;
const DEG = Math.PI / 180;

export type AssemblyLoopDiagnosticCode =
  | 'loop:unsupported'
  | 'loop:redundant'
  | 'loop:over-constrained'
  | 'loop:locked'
  | 'loop:singular'
  | 'loop:driver-unavailable'
  | 'loop:no-closure'
  | 'loop:budget'
  /**
   * The limits of a coupled group in the loop leave it no position every
   * member can reach (docs/plans/assembly-closed-loop-solving.md,
   * "Diagnostics and coupling"). Editing refuses such limits; an older
   * file can still hold them.
   */
  | 'coupling:limits';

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
   * Joints off the block's cycles that its couplings move with it, in
   * saved order: driving one drives the loop.
   */
  followers: string[];
  /** The followers' motions the block moves (see the forest block). */
  followerMotions: AssemblyCouplingEnd[];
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
   * Closing joints whose equations depend on the others at this pose, in
   * saved order: by equation count, removing one leaves the rest moving as
   * before (a double parallelogram's third crank, a pin on another's axis).
   * A count at one pose, not a proof that the joint is redundant: reported
   * only, with no diagnostic and no note. Empty for an open block.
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

/**
 * One free coordinate of a block: a joint motion, or a coupled group of
 * motions that move as one (AS08's `driven = ratio × driver + offset`).
 * Its value is the lead motion's, the group's first member; every member
 * is `scale × lead + shift`.
 */
interface Coordinate {
  /** The lead motion. */
  jointId: string;
  dof: number;
  unit: 'deg' | 'mm';
  /** The lead values every member's limits allow. */
  min: number;
  max: number;
  /** Every motion it moves, the lead (scale 1, shift 0) first. */
  members: AssemblyCouplingMember[];
  /**
   * The member whose value seeds the coordinate: the one the tree solve
   * leads the group from at saved values (its first stored member).
   */
  seed: AssemblyCouplingMember;
  /** The member limit that sets `min` and `max`, when one does. */
  minBound: AssemblyLoopBound | null;
  maxBound: AssemblyLoopBound | null;
}

/** The coordinate that moves a motion, as an index, or −1. */
function coordinateOf(
  coordinates: readonly Coordinate[],
  end: AssemblyCouplingEnd
): number {
  return coordinates.findIndex((c) =>
    c.members.some((m) => m.jointId === end.jointId && m.dof === end.dof)
  );
}

/** The member of a coordinate that is this motion. */
function memberOf(
  c: Coordinate,
  end: AssemblyCouplingEnd
): AssemblyCouplingMember {
  return (c.members.find(
    (m) => m.jointId === end.jointId && m.dof === end.dof
  ) ?? c.members[0]) as AssemblyCouplingMember;
}

function sameBound(
  a: AssemblyLoopBound | null,
  b: AssemblyLoopBound | null
): boolean {
  return (
    !!a &&
    !!b &&
    a.jointId === b.jointId &&
    a.dof === b.dof &&
    a.side === b.side
  );
}

/**
 * The live couplings' groups, by each member's motion key, and the
 * couplings the tree solve drops (a stale joint or gear).
 */
interface Couplings {
  groups: Map<string, AssemblyCouplingGroup>;
  dead: AssemblyCoupling[];
  /** Joints that follow more than one block. */
  sharedFollowers: Set<string>;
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
 * Most ways a block's coupled groups can be led (the product of their
 * member counts) that acceptance checks one by one; a block with more is
 * not solved.
 */
export const LOOP_MAX_LEAD_COMBINATIONS = 8;
/**
 * How far a coupled member may move per unit of its group's lead, relative
 * to the lead (scaled units: radians, or block lengths), for the group to
 * be solved.
 */
export const LOOP_COUPLED_RATIO_RANGE = [1e-3, 1e3] as const;

/** The product of the coupled coordinates' member counts. */
function leadCombinationCount(coordinates: readonly Coordinate[]): number {
  let count = 1;
  for (const c of coordinates)
    if (c.members.length > 1) count *= c.members.length;
  return count;
}

/**
 * Every choice of one leading member per coupled coordinate, as tree-solve
 * drivers. Empty when nothing in the block is coupled.
 */
function leadCombinations(
  coordinates: readonly Coordinate[]
): AssemblyCouplingEnd[][] {
  const coupled = coordinates.filter((c) => c.members.length > 1);
  if (coupled.length === 0) return [];
  let combos: AssemblyCouplingEnd[][] = [[]];
  for (const c of coupled)
    combos = combos.flatMap((combo) =>
      c.members.map((m) => [...combo, { jointId: m.jointId, dof: m.dof }])
    );
  return combos;
}

/** Relative slack for coupled limits that only just meet (as AS08's). */
const COUPLED_LIMIT_SLACK = 1e-9;

/**
 * The free coordinates of a block's joints: every motion, or coupled
 * group of motions, not pinned by a zero-width limit, bounded by its
 * limit (a group: by the lead values every member's limit allows, as
 * the tree solve clamps it). `relax` frees a motion of its limit (and a
 * pinned one of its pin), for isolating which hard input keeps a loop
 * from closing. A coupled group whose limits leave it no position is
 * returned as `infeasible`.
 */
function blockCoordinates(
  block: AssemblyLoopBlock,
  joints: ReadonlyMap<string, AssemblyJoint>,
  couplings: Couplings,
  length: number,
  relax: (jointId: string, dof: number) => boolean = () => false
):
  | Coordinate[]
  | { infeasible: AssemblyCouplingGroup }
  | { unsupported: string } {
  const coordinates: Coordinate[] = [];
  const done = new Set<AssemblyCouplingGroup>();
  const unitOf = (m: AssemblyCouplingEnd) =>
    ASSEMBLY_JOINT_DOFS[(joints.get(m.jointId) as AssemblyJoint).kind][
      m.dof
    ] as 'deg' | 'mm';
  for (const id of block.joints) {
    const joint = joints.get(id) as AssemblyJoint;
    for (let dof = 0; dof < ASSEMBLY_JOINT_DOFS[joint.kind].length; dof += 1) {
      const group = couplings.groups.get(couplingEndKey({ jointId: id, dof }));
      if (group) {
        if (done.has(group)) continue;
        done.add(group);
      }
      const stored = group?.members ?? [
        { jointId: id, dof, scale: 1, shift: 0 }
      ];
      const members = releadGroup(stored, block, unitOf, length);
      // Qualified envelope: every member moves between 1e-3 and 1e3 times
      // as far as the lead (scaled units). Further apart, the rounding of
      // one member's value moves the others by more than the closure
      // tolerance, so the group is not solved.
      const reachOf = (m: AssemblyCouplingMember) =>
        Math.abs(m.scale) * (unitOf(m) === 'deg' ? DEG : 1 / length);
      const leadReach = reachOf(members[0] as AssemblyCouplingMember);
      if (
        members.some(
          (m) =>
            !(reachOf(m) >= LOOP_COUPLED_RATIO_RANGE[0] * leadReach) ||
            !(reachOf(m) <= LOOP_COUPLED_RATIO_RANGE[1] * leadReach)
        )
      )
        return {
          unsupported: 'its coupling ratios are too far apart to solve'
        };
      const seed = members.find(
        (m) => m.jointId === stored[0]?.jointId && m.dof === stored[0]?.dof
      ) as AssemblyCouplingMember;
      // The range is found in the stored lead's coordinate, exactly as the
      // tree solve's coupledJointValues finds it (its slack for limits
      // that only just meet included), then carried over to this lead.
      let min = -Infinity;
      let max = Infinity;
      let minBound: AssemblyLoopBound | null = null;
      let maxBound: AssemblyLoopBound | null = null;
      for (const m of stored) {
        const limit = relax(m.jointId, m.dof)
          ? null
          : (joints.get(m.jointId)?.limits[m.dof] ?? null);
        if (!limit) continue;
        const a = (limit.min - m.shift) / m.scale;
        const b = (limit.max - m.shift) / m.scale;
        // A negative ratio turns a member's maximum into the lead's minimum.
        if (Math.min(a, b) > min) {
          min = Math.min(a, b);
          minBound = {
            jointId: m.jointId,
            dof: m.dof,
            side: m.scale > 0 ? 'min' : 'max'
          };
        }
        if (Math.max(a, b) < max) {
          max = Math.max(a, b);
          maxBound = {
            jointId: m.jointId,
            dof: m.dof,
            side: m.scale > 0 ? 'max' : 'min'
          };
        }
      }
      if (group && min > max) {
        const slack =
          COUPLED_LIMIT_SLACK * Math.max(1, Math.abs(min), Math.abs(max));
        if (min - max > slack) return { infeasible: group };
        // Limits that meet at one point, a rounding apart: pinned there.
        min = max = (min + max) / 2;
      }
      const lead = members[0] as AssemblyCouplingMember;
      // This lead as a member of the stored group: lead = s × stored + h.
      const from = stored.find(
        (m) => m.jointId === lead.jointId && m.dof === lead.dof
      ) as AssemblyCouplingMember;
      const toLead = (x: number) =>
        from === stored[0] ? x : from.scale * x + from.shift;
      // A pinned motion keeps its (clamped) value. A coupled group held by
      // its limits is not solved: the tree solve clamps each member to its
      // own limit there, which no single lead value reproduces.
      if (min === max) {
        if (members.length > 1)
          return { unsupported: 'its coupled joints are held by their limits' };
        continue;
      }
      if (from.scale < 0) {
        // A negative ratio to the stored lead swaps the range's ends.
        [min, max] = [toLead(max), toLead(min)];
        [minBound, maxBound] = [maxBound, minBound];
      } else [min, max] = [toLead(min), toLead(max)];
      // A range narrower than the solver's difference step (scaled units)
      // holds the group as surely as one value: a degree range that
      // collapses in radians would otherwise count as a phantom motion.
      const width = (max - min) * (unitOf(lead) === 'deg' ? DEG : 1 / length);
      if (!(min < max) || (members.length > 1 && !(width > DIFF_STEP)))
        return { unsupported: 'its coupled joints are held by their limits' };
      coordinates.push({
        jointId: lead.jointId,
        dof: lead.dof,
        unit: unitOf(lead),
        min,
        max,
        members,
        seed,
        minBound,
        maxBound
      });
    }
  }
  return coordinates;
}

/**
 * A coupled group re-expressed from the member on the block's cycles that
 * moves most per unit of the coordinate (scaled units: radians, or block
 * lengths), so the coordinate's Jacobian column is scaled like a single
 * joint's whichever way the ratios were stored: a wheel coupled to the
 * rocker at 0.001 and the rocker coupled to the wheel at 1000 give the
 * same coordinate. That member leads (scale 1, shift 0) and comes first.
 */
function releadGroup(
  members: readonly AssemblyCouplingMember[],
  block: AssemblyLoopBlock,
  unitOf: (m: AssemblyCouplingEnd) => 'deg' | 'mm',
  length: number
): AssemblyCouplingMember[] {
  if (members.length < 2) return [...members];
  const reach = (m: AssemblyCouplingMember) =>
    Math.abs(m.scale) * (unitOf(m) === 'deg' ? DEG : 1 / length);
  let lead: AssemblyCouplingMember | null = null;
  for (const m of members)
    if (
      block.joints.includes(m.jointId) &&
      (lead === null || reach(m) > reach(lead))
    )
      lead = m;
  const pick = lead ?? (members[0] as AssemblyCouplingMember);
  const relative = (m: AssemblyCouplingMember): AssemblyCouplingMember => {
    if (m === pick)
      return { jointId: m.jointId, dof: m.dof, scale: 1, shift: 0 };
    const scale = m.scale / pick.scale;
    return {
      jointId: m.jointId,
      dof: m.dof,
      scale,
      shift: m.shift - scale * pick.shift
    };
  };
  return [relative(pick), ...members.filter((m) => m !== pick).map(relative)];
}

/** Why a block is outside the first slice's envelope, or a model of it. */
function blockModel(
  set: AssemblySet,
  forest: ReturnType<typeof assemblyJointForest>,
  block: AssemblyLoopBlock,
  joints: ReadonlyMap<string, AssemblyJoint>,
  values: ReadonlyMap<string, readonly number[]>,
  millimetresPerUnit: number,
  couplings: Couplings
): BlockModel | string | { infeasible: AssemblyCouplingGroup } {
  if (block.groundInduced)
    return 'it closes through two grounded parts; ground one of them only';
  // A coupling the tree solve drops (its joint or gear is on a part that is
  // not built) would still apply when the pose is saved, which settles
  // every coupling: the loop would save open. Not solved until it builds.
  const moving = new Set([...block.joints, ...block.followers]);
  const dead = couplings.dead.find(
    (c) => moving.has(c.driver.jointId) || moving.has(c.driven.jointId)
  );
  if (dead) return `${dead.name} couples it to a part that is not built`;
  // A joint coupled to two loops would have to be solved with both at
  // once: each loop's pose writes the whole joint.
  const shared = block.followers.find((id) =>
    couplings.sharedFollowers.has(id)
  );
  if (shared)
    return `${joints.get(shared)?.name ?? 'a joint'} is coupled to more than one loop`;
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
  const coordinates = blockCoordinates(block, joints, couplings, length);
  if ('unsupported' in coordinates) return coordinates.unsupported;
  if ('infeasible' in coordinates) return coordinates;
  if (leadCombinationCount(coordinates) > LOOP_MAX_LEAD_COMBINATIONS)
    return 'its coupled joints can be led in too many ways to check';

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
  // A group's lead is clamped into what every member allows, as the tree
  // solve clamps it.
  return ctx.model.coordinates.map((c) =>
    toScaled(c, seedLead(c, values), ctx.model.length)
  );
}

/**
 * A coordinate's lead value at `values`, read from its seed member and
 * clamped into its range. An uncoupled motion's value as it is.
 */
function seedLead(
  c: Coordinate,
  values: ReadonlyMap<string, readonly number[]>
): number {
  const raw = values.get(c.seed.jointId)?.[c.seed.dof] ?? 0;
  const lead =
    c.seed === c.members[0] ? raw : (raw - c.seed.shift) / c.seed.scale;
  return Math.min(c.max, Math.max(c.min, lead));
}

function writeCoordinates(
  ctx: Context,
  base: Values,
  x: readonly number[]
): Values {
  const out = new Map(base);
  ctx.model.coordinates.forEach((c, index) => {
    const lead = fromScaled(c, x[index] as number, ctx.model.length);
    for (const m of c.members) {
      const current = [...(out.get(m.jointId) ?? [])];
      // The lead keeps its exact value; members follow it exactly.
      current[m.dof] = m === c.members[0] ? lead : m.scale * lead + m.shift;
      out.set(m.jointId, current);
    }
  });
  return out;
}

/**
 * `base` with every coupled member set from its group's lead, as the tree
 * solve settles it from the seed member. Uncoupled motions keep their
 * values bit for bit.
 */
function followLeads(ctx: Context, base: Values): Values {
  const out = new Map(base);
  const write = (members: AssemblyCouplingMember[], lead: number) => {
    for (const m of members) {
      const current = [...(out.get(m.jointId) ?? [])];
      current[m.dof] = m === members[0] ? lead : m.scale * lead + m.shift;
      out.set(m.jointId, current);
    }
  };
  for (const c of ctx.model.coordinates)
    if (c.members.length > 1) write(c.members, seedLead(c, base));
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
  /**
   * Every passive coordinate resting within `LIMIT_CONTACT` of a bound,
   * `bound` among them: the projected iterates can stall a rounding error
   * inside one (#2812). Only a trial step may name one of these.
   */
  contacts: AssemblyLoopBound[];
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
      return { x, converged: true, bound: null, contacts: [] };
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
  if (withinPlanarTolerance(ctx, r))
    return { x, converged: true, bound: null, contacts: [] };
  let bound: AssemblyLoopBound | null = null;
  for (const index of ctx.passive) {
    const [lo, hi] = bounds(ctx, index);
    const c = ctx.model.coordinates[index] as Coordinate;
    const xi = x[index] as number;
    // The member whose limit it is (a coupled mate's, maybe).
    if (!bound && (xi <= lo || xi >= hi))
      bound = xi <= lo ? c.minBound : c.maxBound;
  }
  return { x, converged: false, bound, contacts: contactsAt(ctx, x) };
}

/** Every passive coordinate of `x` within `LIMIT_CONTACT` of a bound. */
function contactsAt(ctx: Context, x: readonly number[]): AssemblyLoopBound[] {
  const contacts: AssemblyLoopBound[] = [];
  for (const index of ctx.passive) {
    const [lo, hi] = bounds(ctx, index);
    const c = ctx.model.coordinates[index] as Coordinate;
    const xi = x[index] as number;
    const near =
      xi - lo <= LIMIT_CONTACT
        ? c.minBound
        : hi - xi <= LIMIT_CONTACT
          ? c.maxBound
          : null;
    if (near) contacts.push(near);
  }
  return contacts;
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
 * Closing joints whose equations depend on the rest of the block at a
 * closed pose with quality `q`. Removing a closure takes away its three
 * rows and the motions only its own cycle uses (the third crank of a
 * double parallelogram; nothing for a pin repeated on another's axis); it
 * adds `q.rank − rank(rest)` independent equations. It is dependent when
 * that equals its own motions (the rest moves as it did without it) and is
 * fewer than its three rows (some of its equations repeat the rest's). A
 * dyad or a rigid triangle adds three for three rows and is not. Whether
 * a dependent closure is redundant needs a proof this slice does not make
 * (docs/plans/assembly-closed-loop-solving.md), so none is claimed.
 */
function dependentClosures(ctx: Context, q: PoseQuality): string[] {
  const dependent: string[] = [];
  const { model } = ctx;
  const cycles = model.closures.map(
    (closure) =>
      new Set<string>([
        closure.jointId,
        ...closure.path.flatMap((step) => (step.jointId ? [step.jointId] : []))
      ])
  );
  model.closures.forEach((closure, ci) => {
    const own: number[] = [];
    const rest: number[] = [];
    const on = (cycle: Set<string> | undefined, c: Coordinate) =>
      !!cycle && c.members.some((m) => cycle.has(m.jointId));
    model.coordinates.forEach((c, k) =>
      (on(cycles[ci], c) &&
      !cycles.some((cycle, cj) => cj !== ci && on(cycle, c))
        ? own
        : rest
      ).push(k)
    );
    const skip = [3 * ci, 3 * ci + 1, 3 * ci + 2];
    // A block of one closure leaves no rows: a zero row keeps every
    // direction free.
    const kept = rowsExcept(columns(q.jacobian, rest), skip);
    const reduced = kept.rows > 0 ? kept : matrix(1, rest.length);
    const added = q.rank - rankOf(svd(reduced).s);
    if (added === own.length && added < 3) dependent.push(closure.jointId);
  });
  return dependent;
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
  staleComponents?: ReadonlySet<string>,
  drivers?: readonly AssemblyCouplingEnd[]
): Map<string, { linear: number; angular: number }> {
  const solution = solveAssembly(set, values, drivers, staleComponents);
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
  // The couplings the tree solve applies: the forest groups blocks by the
  // same ones.
  const live = liveAssemblyCouplings(
    set.couplings ?? [],
    forest.unsolved,
    request.staleComponents
  );
  const liveIds = new Set(live.map((c) => c.id));
  const followed = new Map<string, number>();
  for (const block of forest.blocks)
    for (const id of block.followers)
      followed.set(id, (followed.get(id) ?? 0) + 1);
  const couplings: Couplings = {
    groups: new Map(),
    dead: (set.couplings ?? []).filter((c) => !liveIds.has(c.id)),
    sharedFollowers: new Set(
      [...followed].filter(([, n]) => n > 1).map(([id]) => id)
    )
  };
  for (const group of couplingGroups({ joints: set.joints, couplings: live }))
    for (const member of group.members)
      couplings.groups.set(couplingEndKey(member), group);
  const driver = request.driver;
  const driverJoint = driver ? joints.get(driver.jointId) : undefined;
  // A block moves a motion of its own joints, and the coupled motion of a
  // joint that follows it.
  const owns = (block: AssemblyLoopBlock) =>
    !!driver &&
    (block.joints.includes(driver.jointId) ||
      block.followerMotions.some(
        (m) => m.jointId === driver.jointId && m.dof === driver.dof
      ));
  if (driver && driverJoint) {
    const own = [...(values.get(driver.jointId) ?? [])];
    own[driver.dof] = clampToLimit(
      driver.value,
      driverJoint.limits[driver.dof]
    );
    // Applied below by the block that owns it; outside any block it is
    // just a tree value.
    if (!forest.blocks.some(owns)) values.set(driver.jointId, own);
  }

  const reports: AssemblyLoopBlockReport[] = [];
  let failure: {
    diagnostic: AssemblyLoopDiagnostic;
    /** The driver's block's reached values, and that block's joints. */
    reached: { values: Values; joints: readonly string[] } | null;
  } | null = null;
  for (const block of forest.blocks) {
    const driven = owns(block);
    const outcome = solveBlock({
      set,
      forest,
      block,
      joints,
      couplings,
      values,
      driver: driven ? driver : undefined,
      millimetresPerUnit,
      linearTolerance,
      maxSteps: request.maxSteps ?? LOOP_MAX_CONTINUATION_STEPS,
      maxRejectedSteps: request.maxRejectedSteps ?? LOOP_MAX_REJECTED_STEPS,
      maxIterations: request.maxIterations ?? LOOP_MAX_ITERATIONS,
      staleComponents: request.staleComponents
    });
    reports.push(outcome.report);
    if (outcome.ok) values = outcome.values;
    else if (driven || !driver)
      failure ??= {
        diagnostic: outcome.diagnostic,
        reached:
          driven && outcome.reached
            ? {
                values: outcome.reached,
                joints: [...block.joints, ...block.followers]
              }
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

/** One bounded continuation run, as solveBlock walks it. */
interface Walk {
  accepted: { x: number[]; values: Values; quality: PoseQuality };
  /**
   * The best-conditioned pose the walk passed, for telling a stop that
   * ran into a fold from one that ran out of steps leaving it.
   */
  peak: number;
  moved: boolean;
  lastBound: AssemblyLoopBound | null;
  /** Driver change (scaled, signed) of the attempt that set `lastBound`. */
  boundDelta: number;
  /** The last refused attempt's `contacts`, and its driver change. */
  contacts: AssemblyLoopBound[];
  contactDelta: number;
  /** Driver change (scaled, signed) of the last refused attempt, else 0. */
  refusedDelta: number;
  /** Ended because it took all its steps, not on refused attempts. */
  outOfSteps: boolean;
  step: number;
}
function solveBlock(input: {
  set: AssemblySet;
  forest: ReturnType<typeof assemblyJointForest>;
  block: AssemblyLoopBlock;
  joints: ReadonlyMap<string, AssemblyJoint>;
  couplings: Couplings;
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
  // Settled below, once the model knows the block's coupled groups.
  let base: Values = input.values;
  const closures = [...block.closures];
  const blockJoints = [...block.joints];
  const followers = [...block.followers];
  const gapsAt = (values: Values, drivers?: readonly AssemblyCouplingEnd[]) =>
    assemblyLoopClosureGaps(
      set,
      values,
      closures,
      input.staleComponents,
      drivers
    );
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
        followers,
        followerMotions: block.followerMotions.map((m) => ({ ...m })),
        closed: false,
        diagnostic,
        mobility: q?.mobility ?? null,
        witness: q?.witness ?? null,
        singularity: q?.singularity ?? null,
        linearResidual: worst.linear,
        angularResidual: worst.angular,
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
    input.millimetresPerUnit,
    input.couplings
  );
  if (typeof model === 'string')
    return refuse(
      describe('loop:unsupported', `This loop is not solved: ${model}.`),
      null,
      base,
      null
    );
  if ('infeasible' in model) {
    const names = [
      ...new Set(
        model.infeasible.members.map(
          (m) => joints.get(m.jointId)?.name ?? 'a joint'
        )
      )
    ];
    return refuse(
      describe(
        'coupling:limits',
        `The limits of ${listNames(names, 'and')} leave the coupled joints no position they can all reach.`
      ),
      null,
      base,
      null
    );
  }
  const driverIndex = driver ? coordinateOf(model.coordinates, driver) : -1;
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
  base = followLeads(ctx, base);
  const rows = model.closures.length * 3;
  // A coupled group is shown and saved from whichever member leads it
  // there (the one being moved, an earlier one, or the first stored), and
  // the others are rebuilt from that member's value. A pose is accepted
  // only if it closes for every choice of lead in every group (the model
  // caps how many), so rounding at an extreme ratio can never hand over a
  // pose that some lead would rebuild open.
  const leadings = leadCombinations(model.coordinates);
  // A coupled loop's pose whose values, rebuilt from any lead as saving
  // rebuilds them, pass the document's magnitude bound could not be saved:
  // refused like one that does not close. Every motion is checked, coupled
  // or not, since saving clamps a value only to its own limit. Uncoupled
  // loops (no leads) are left as on main.
  const storable = (values: Values) =>
    leadings.every((drivers) => {
      const settled = coupledJointValues(set, values, drivers);
      return model.coordinates.every((c) =>
        c.members.every(
          (m) =>
            Math.abs(settled.get(m.jointId)?.[m.dof] ?? 0) <=
            MAX_ASSEMBLY_MAGNITUDE
        )
      );
    });
  const accepts = (values: Values) => {
    let worst = worstGap(gapsAt(values));
    for (const drivers of leadings) {
      const other = worstGap(gapsAt(values, drivers));
      worst = {
        linear: Math.max(worst.linear, other.linear),
        angular: Math.max(worst.angular, other.angular)
      };
    }
    return {
      ok:
        worst.linear <= linearTolerance &&
        worst.angular <= LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD &&
        storable(values),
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
    const seen = new Set<string>();
    const consider = (id: string, dof: number) => {
      const key = couplingEndKey({ jointId: id, dof });
      if (seen.has(key)) return;
      seen.add(key);
      const limit = joints.get(id)?.limits[dof] ?? null;
      const isDriver = driver?.jointId === id && driver.dof === dof;
      if (limit && !isDriver)
        hard.push({ jointId: id, dof, pinned: limit.min === limit.max });
    };
    for (const id of blockJoints) {
      const joint = joints.get(id) as AssemblyJoint;
      ASSEMBLY_JOINT_DOFS[joint.kind].forEach((_, dof) => {
        consider(id, dof);
        // A coupled mate's limit holds this motion too.
        const group = input.couplings.groups.get(
          couplingEndKey({ jointId: id, dof })
        );
        for (const m of group?.members ?? []) consider(m.jointId, m.dof);
      });
    }
    if (hard.length === 0) return plain;
    const budget = Math.max(input.maxIterations, LOOP_MAX_ITERATIONS);
    const attempt = (relax: (jointId: string, dof: number) => boolean) => {
      const coordinates = blockCoordinates(
        block,
        joints,
        input.couplings,
        model.length,
        relax
      );
      if (!Array.isArray(coordinates)) return null;
      const at = driver ? coordinateOf(coordinates, driver) : -1;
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
        joints: set.joints.map((j) => ({
          ...j,
          limits: j.limits.map((limit, dof) =>
            relax(j.id, dof) ? null : limit
          )
        }))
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
  // Coupled mates already follow their lead (base is settled above); an
  // uncoupled motion keeps its value bit for bit.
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
    return {
      closures,
      joints: blockJoints,
      followers,
      followerMotions: block.followerMotions.map((m) => ({ ...m })),
      closed: true,
      diagnostic: null,
      mobility: q.mobility,
      witness: q.witness,
      singularity: q.singularity,
      linearResidual: worst.linear,
      angularResidual: worst.angular,
      dependent: dependentClosures(ctx, q)
    };
  };

  if (driverIndex < 0 || !driver)
    return {
      ok: true,
      values: current,
      report: report(current, x, startQuality)
    };

  const coordinate = model.coordinates[driverIndex] as Coordinate;
  // The driven motion may be a coupled mate of the coordinate's lead.
  const driverMember = memberOf(coordinate, driver);
  const driverJointKind = (joints.get(driver.jointId) as AssemblyJoint).kind;
  const driverUnit = ASSEMBLY_JOINT_DOFS[driverJointKind][driver.dof] as
    'deg' | 'mm';
  const target = toScaled(
    coordinate,
    clampToLimit((driver.value - driverMember.shift) / driverMember.scale, {
      min: coordinate.min,
      max: coordinate.max
    }),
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
  /** The passive velocity per unit of driver at a pose: −Jp⁺ Jd. */
  const tangentAt = (pose: Walk['accepted']) =>
    dampedStep(
      svd(columns(pose.quality.jacobian, passive)),
      Array.from({ length: rows }, (_, row) =>
        at(pose.quality.jacobian, row, driverIndex)
      ),
      0
    );
  /** The predictor: `delta` of driver along the tangent from `pose`. */
  const predict = (
    pose: Walk['accepted'],
    tangent: readonly number[],
    delta: number
  ) => {
    const predicted = [...pose.x];
    predicted[driverIndex] = (predicted[driverIndex] as number) + delta;
    passive.forEach((index, k) => {
      predicted[index] =
        (predicted[index] as number) + (tangent[k] as number) * delta;
    });
    return predicted;
  };
  /**
   * The quality at a corrected pose that continues `from` on its branch
   * (no jump, outside the singularity band, same mode), else null.
   */
  const onBranch = (
    c: Context,
    from: Walk['accepted'],
    x: readonly number[]
  ): PoseQuality | null => {
    const jump = Math.max(
      ...passive.map((index) =>
        Math.abs((x[index] as number) - (from.x[index] as number))
      ),
      0
    );
    if (jump > BRANCH_JUMP) return null;
    const q = quality(c, base, x, rows, keptRank);
    return q.singularity >= LOOP_SINGULAR_BAND &&
      (witness === null || q.witness === witness) &&
      keepsOrientation(
        columns(from.quality.jacobian, passive),
        columns(q.jacobian, passive),
        keptRank
      )
      ? q
      : null;
  };
  /**
   * Continuation from `start` towards the target: at most `maxSteps`
   * accepted steps and `maxRejected` refused (halved) attempts.
   */
  const walk = (
    start: Walk['accepted'],
    startPeak: number,
    startStep: number,
    maxSteps: number,
    maxRejected: number
  ): Walk => {
    let step = startStep;
    let accepted = start;
    let peak = startPeak;
    let moved = false;
    let lastBound: AssemblyLoopBound | null = null;
    let boundDelta = 0;
    let contacts: AssemblyLoopBound[] = [];
    let contactDelta = 0;
    let refusedDelta = 0;
    let taken = 0;
    let rejected = 0;
    while (taken < maxSteps && rejected < maxRejected) {
      const position = accepted.x[driverIndex] as number;
      const remaining = target - position;
      if (Math.abs(remaining) <= 1e-15) break;
      const tangent = tangentAt(accepted);
      const steepest = Math.max(...tangent.map(Math.abs), 0);
      const reachable =
        steepest > 0 ? PREDICT_RADIUS / steepest : Number.POSITIVE_INFINITY;
      const delta =
        Math.sign(remaining) * Math.min(step, reachable, Math.abs(remaining));
      // No representable progress (a value so large the step rounds away):
      // stop rather than accept the same pose forever.
      if (position + delta === position) break;
      const corrected = correct(ctx, base, predict(accepted, tangent, delta));
      const q = corrected.converged
        ? onBranch(ctx, accepted, corrected.x)
        : null;
      const values = q ? writeCoordinates(ctx, base, corrected.x) : null;
      if (q && values && accepts(values).ok) {
        accepted = { x: corrected.x, values, quality: q };
        peak = Math.max(peak, q.singularity);
        moved = true;
        taken += 1;
        continue;
      }
      if (corrected.bound) {
        lastBound = corrected.bound;
        boundDelta = delta;
      }
      if (corrected.contacts.length > 0) {
        contacts = corrected.contacts;
        contactDelta = delta;
      }
      refusedDelta = delta;
      rejected += 1;
      step = Math.abs(delta) / 2;
    }
    return {
      accepted,
      peak,
      moved,
      lastBound,
      boundDelta,
      contacts,
      contactDelta,
      refusedDelta,
      outOfSteps: taken >= maxSteps,
      step
    };
  };

  const run = walk(
    { x, values: current, quality: startQuality },
    startQuality.singularity,
    Math.min(maxStep, Math.abs(target - from)),
    input.maxSteps,
    input.maxRejectedSteps
  );
  const { accepted, peak, moved, lastBound } = run;
  const reachedValue = accepted.x[driverIndex] as number;
  if (Math.abs(target - reachedValue) <= 1e-15)
    return {
      ok: true,
      values: accepted.values,
      report: report(accepted.values, accepted.x, accepted.quality)
    };
  const driverName = joints.get(driver.jointId)?.name ?? 'The driver';
  const stopped = formatValue(
    driverMember.scale * fromScaled(coordinate, reachedValue, model.length) +
      driverMember.shift,
    driverUnit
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
  /**
   * Whether a refused attempt of `delta` stopped on `bound`: the coordinate
   * rests on that limit at the walk's stop, and the motion towards the
   * target pushes it further. `firstOrder` false asks for the trial step
   * even where the tangent already pushes.
   */
  const pushesInto = (
    w: Walk,
    bound: AssemblyLoopBound,
    attempt: number,
    firstOrder = true
  ) => {
    const pose = w.accepted;
    const direction = Math.sign(target - (pose.x[driverIndex] as number));
    const index = coordinateOf(model.coordinates, bound);
    if (index < 0 || index === driverIndex) return false;
    const k = passive.indexOf(index);
    if (k < 0) return false;
    const [lo, hi] = bounds(ctx, index);
    const xi = pose.x[index] as number;
    const xd = pose.x[driverIndex] as number;
    // Which end of the coordinate's range the member's limit is: a
    // negative ratio turns a mate's maximum into the lead's minimum.
    const c = model.coordinates[index] as Coordinate;
    const edge = sameBound(c.minBound, bound)
      ? 'min'
      : sameBound(c.maxBound, bound)
        ? 'max'
        : null;
    if (!edge) return false;
    if (Math.abs(xi - (edge === 'min' ? lo : hi)) > LIMIT_CONTACT) return false;
    // The passive velocity per unit of driver at the stop, as the
    // predictor uses it.
    const tangent = tangentAt(pose);
    const outward = edge === 'max' ? 1 : -1;
    if (firstOrder && outward * (tangent[k] as number) * direction > LIMIT_PUSH)
      return true;
    // At an extremum of the coordinate the tangent is zero and the push is
    // second order (#2812), as it is for a limit that never binds (a
    // coordinate closure holds still). The refused attempt tells them
    // apart: repeated from the stop with this limit freed, it closes on
    // the branch past the limit, by more than the closure tolerance can
    // absorb with the coordinate held on it.
    let delta = direction * Math.min(Math.abs(attempt), Math.abs(target - xd));
    if (!(Math.abs(delta) > 0)) return false;
    const freed: Context = {
      ...ctx,
      model: {
        ...model,
        coordinates: model.coordinates.map((coordinate, i) =>
          i !== index
            ? coordinate
            : edge === 'max'
              ? { ...coordinate, max: Number.POSITIVE_INFINITY }
              : { ...coordinate, min: Number.NEGATIVE_INFINITY }
        )
      }
    };
    // An attempt that crossed a fold lands off the branch even with the
    // limit freed, though the limit binds before the fold (#3041). Halving
    // it, as the walk would with budget left, finds the branch short of the
    // fold; a stop at the fold itself finds no branch ahead and names none.
    let trial = correct(freed, base, predict(pose, tangent, delta));
    while (!(trial.converged && onBranch(freed, pose, trial.x))) {
      delta /= 2;
      if (Math.abs(delta) < LIMIT_TRIAL_FLOOR || xd + delta === xd)
        return false;
      trial = correct(freed, base, predict(pose, tangent, delta));
    }
    const past = (trial.x[index] as number) - (edge === 'max' ? hi : lo);
    if (!(outward * past > LIMIT_CONTACT)) return false;
    const held = [...trial.x];
    held[index] = edge === 'max' ? hi : lo;
    return !withinPlanarTolerance(ctx, residualAt(ctx, base, held));
  };
  /**
   * The limit a walk's stop is pushed into: the bound a refused attempt
   * was held at, else one it stalled just inside, else one the stop itself
   * rests on (a trial step must then show the push, never the first-order
   * test alone). The last covers an attempt that crossed a fold and never
   * came near the limit it set out against (#3041). Null when none is.
   */
  const pushedBound = (w: Walk): AssemblyLoopBound | null => {
    if (w.lastBound && pushesInto(w, w.lastBound, w.boundDelta))
      return w.lastBound;
    const tried = w.lastBound ? [w.lastBound] : [];
    for (const near of w.contacts) {
      if (tried.some((b) => sameBound(near, b))) continue;
      if (pushesInto(w, near, w.contactDelta, false)) return near;
      tried.push(near);
    }
    for (const resting of contactsAt(ctx, w.accepted.x)) {
      if (tried.some((b) => sameBound(resting, b))) continue;
      if (pushesInto(w, resting, w.refusedDelta, false)) return resting;
      tried.push(resting);
    }
    return null;
  };
  // A passive coordinate resting on its limit at the stop, with the motion
  // pushing it further, names the stop, even where the pose is also close
  // to a fold. One that only touches its limit, or moves off it, does not.
  const pushed = pushedBound(run);
  if (pushed) return limitStop(pushed);
  // A singular stop is one the walk ran into: near the band and either
  // past the best-conditioned pose it reached, or unable to move at all.
  // A request that leaves a fold (a stop driven back in reverse) while
  // still conditioning better did not run into one, however small the ratio
  // still is: its scale differs between mechanisms (a scissor lift's sits
  // near 0.04 at a regular pose).
  const intoFold = (w: Walk) =>
    w.accepted.quality.singularity < SINGULAR_NEAR &&
    (w.accepted.quality.singularity < w.peak || !w.moved);
  // Steps shrink as a fold nears, so a request that spends its step budget
  // conditioning worse may be short of a fold or short of a value it
  // reaches. A look-ahead from the stop, whose poses are never kept, tells
  // them apart (#2813): the stop is singular only when it ends at a fold
  // before the requested value. Reaching the value, a limit, or the end of
  // its own steps leaves a budget stop.
  const foldAhead = () => {
    const probe = walk(
      accepted,
      peak,
      run.step,
      LOOP_MAX_PROBE_STEPS,
      input.maxRejectedSteps
    );
    const end = probe.accepted.x[driverIndex] as number;
    if (probe.outOfSteps || Math.abs(target - end) <= 1e-15) return false;
    if (pushedBound(probe)) return false;
    return intoFold(probe);
  };
  const budgetStop = () =>
    refuse(
      describe(
        'loop:budget',
        `The loop stopped at ${driverName} ${stopped} before reaching the requested value.`
      ),
      reached,
      accepted.values,
      accepted.quality
    );
  if (intoFold(run)) {
    if (!moved || !run.outOfSteps || foldAhead())
      return refuse(
        describe(
          'loop:singular',
          `The loop stops at ${driverName} ${stopped}: it cannot pass this position without flipping.`
        ),
        reached,
        accepted.values,
        accepted.quality
      );
    // The look-ahead passed this stop: it ran out of steps, and a limit the
    // walk only touched on the way (not pushed into, above) does not name it.
    return budgetStop();
  }
  if (lastBound) return limitStop(lastBound);
  return budgetStop();
}
