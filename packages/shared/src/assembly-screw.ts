import {
  MAX_ASSEMBLY_MAGNITUDE,
  MIN_ASSEMBLY_COUPLING_RATIO,
  type AssemblyCoupling,
  type AssemblyJoint,
  type AssemblySet,
  type AssemblyUnsolvedReason
} from './assembly';
import {
  couplingAddError,
  type AssemblyCouplingDraft,
  type AssemblyCouplingRefusal
} from './assembly-coupling';
import { cross3, dot3 } from './assembly-kinematics';
import type { Vector3 } from './index';

/**
 * AS08 screw coupling: a revolute joint's turn drives a slider joint's
 * travel along the turning axis by the thread's lead per turn. It is an
 * ordinary coupling (`driven = ratio × driver + offset`, degrees in, the
 * document's length unit out) whose ratio is ±lead / 360, stored with
 * `kind: 'screw'` (schema v160): a ratio typed between the same joints is
 * the same relation, and must reopen as the ratio it was made as.
 *
 * Handedness is physical, not a sign convention of the joints. The two
 * joints must share a part: the frame both the screw and the nut move
 * against (a housing, a vice body). The turning part is the screw, the
 * sliding part the nut. On a right-hand thread the nut's motion relative to
 * the screw is a right-handed screw motion: turning it a positive angle
 * about the axis advances it along that axis by lead × angle / 360. So when
 * the screw turns in place and the nut does not turn, a right-hand screw
 * turned positively about its axis draws the nut back along it. Which end
 * of each joint the shared part is, and which way each joint's axis points,
 * set the sign of the ratio ({@link screwSense}); the hand the user picks
 * is always the thread's.
 *
 * The slider must run parallel to the turning axis. It need not lie on it:
 * a slider's line does not change where it moves a part, only its
 * direction does, so a carriage guided by a rail beside the screw is a
 * screw too.
 */

export type AssemblyScrewHand = 'right' | 'left';

/** Largest sine of the angle between the two axes that counts as parallel. */
export const SCREW_AXIS_TOLERANCE = 1e-6;

export type AssemblyScrewRefusalCode =
  /** The driving joint is not a revolute joint. */
  | 'screw:turn'
  /** The driven joint is not a slider joint. */
  | 'screw:slide'
  /** The two joints do not share exactly one part to move against. */
  | 'screw:shared-part'
  /** The slide does not run along the turning axis. */
  | 'screw:axis'
  /** The lead is not a positive length the ratio can carry. */
  | 'screw:lead';

export interface AssemblyScrewRefusal {
  code: AssemblyScrewRefusalCode;
  message: string;
}

export interface AssemblyScrewInput {
  /** The revolute joint the screw turns on. */
  driverJointId: string;
  /** The slider joint the nut travels on. */
  drivenJointId: string;
  /** Travel per turn, in the document's length unit; positive. */
  lead: number;
  hand: AssemblyScrewHand;
}

function jointEndAxis(joint: AssemblyJoint, componentId: string): Vector3 {
  // A revolute turns about, and a slider moves along, the Z of its frames;
  // the motion keeps both ends' Z on one line, so either end gives the
  // axis in its own part's coordinates.
  return joint.parent.componentId === componentId
    ? joint.parent.frame.zAxis
    : joint.child.frame.zAxis;
}

function unit(v: Vector3): Vector3 | null {
  const length = Math.hypot(v.x, v.y, v.z);
  return length > 0 && Number.isFinite(length)
    ? { x: v.x / length, y: v.y / length, z: v.z / length }
    : null;
}

/**
 * The sign that turns a thread's hand into the ratio's sign for this pair
 * of joints: ratio = sense × (right ? +1 : −1) × lead / 360.
 *
 * With B the shared part, the revolute turns its other part S by σr·θ
 * about the axis a relative to B (σr = +1 when B is its parent), and the
 * slider moves its other part N by σs·s along d (σs likewise). Relative to
 * S, N then turns −σr·θ about a and moves σs·s·(d·a) along it. A right-hand
 * thread makes those two the same sign at lead / 360 per degree:
 *
 *   σs·s·sgn(d·a) = (lead / 360)·(−σr·θ)  ⇒  s = −σr·σs·sgn(d·a)·(lead / 360)·θ
 */
export function screwSense(
  set: Pick<AssemblySet, 'joints'>,
  driverJointId: string,
  drivenJointId: string
): { sense: 1 | -1 } | AssemblyScrewRefusal {
  const turn = set.joints.find((j) => j.id === driverJointId);
  const slide = set.joints.find((j) => j.id === drivenJointId);
  if (!turn || turn.kind !== 'revolute')
    return {
      code: 'screw:turn',
      message: `A screw is turned by a revolute joint${
        turn ? `; ${turn.name} is not one` : ''
      }.`
    };
  if (!slide || slide.kind !== 'slider')
    return {
      code: 'screw:slide',
      message: `A screw drives a slider joint${
        slide ? `; ${slide.name} is not one` : ''
      }.`
    };
  const turnParts = [turn.parent.componentId, turn.child.componentId];
  const slideParts = [slide.parent.componentId, slide.child.componentId];
  const shared = turnParts.filter((id) => slideParts.includes(id));
  if (shared.length !== 1)
    return {
      code: 'screw:shared-part',
      message: `${turn.name} and ${slide.name} must both hold their part to one shared part (the frame the screw turns in and the nut slides on).`
    };
  const base = shared[0] as string;
  const a = unit(jointEndAxis(turn, base));
  const d = unit(jointEndAxis(slide, base));
  const across = a && d ? cross3(a, d) : null;
  if (
    !a ||
    !d ||
    !across ||
    Math.hypot(across.x, across.y, across.z) > SCREW_AXIS_TOLERANCE
  )
    return {
      code: 'screw:axis',
      message: `${slide.name} must slide along the axis ${turn.name} turns about.`
    };
  const sigmaTurn = turn.parent.componentId === base ? 1 : -1;
  const sigmaSlide = slide.parent.componentId === base ? 1 : -1;
  const along = dot3(a, d) > 0 ? 1 : -1;
  return { sense: (-sigmaTurn * sigmaSlide * along) as 1 | -1 };
}

function isRefusal(
  value: { sense: 1 | -1 } | AssemblyScrewRefusal
): value is AssemblyScrewRefusal {
  return 'code' in value;
}

/** The coupling ratio a thread gives this pair of joints. */
export function screwCouplingRatio(
  set: Pick<AssemblySet, 'joints'>,
  input: AssemblyScrewInput
): { ratio: number } | AssemblyScrewRefusal {
  const sense = screwSense(set, input.driverJointId, input.drivenJointId);
  if (isRefusal(sense)) return sense;
  const perDegree = input.lead / 360;
  if (
    !Number.isFinite(input.lead) ||
    input.lead <= 0 ||
    perDegree < MIN_ASSEMBLY_COUPLING_RATIO ||
    perDegree > MAX_ASSEMBLY_MAGNITUDE
  )
    return {
      code: 'screw:lead',
      message: 'A screw needs a lead (travel per turn) greater than zero.'
    };
  return {
    ratio: sense.sense * (input.hand === 'right' ? 1 : -1) * perDegree
  };
}

/**
 * The coupling a screw adds, or why it cannot: the screw's own checks
 * first, then every check any coupling must pass ({@link couplingAddError}).
 */
export function screwCouplingDraft(
  set: Pick<AssemblySet, 'joints' | 'couplings'>,
  input: AssemblyScrewInput,
  unsolved?: ReadonlyMap<string, AssemblyUnsolvedReason>
):
  | { draft: AssemblyCouplingDraft }
  | { refusal: AssemblyScrewRefusal | AssemblyCouplingRefusal } {
  const ratio = screwCouplingRatio(set, input);
  if ('code' in ratio) return { refusal: ratio };
  const draft: AssemblyCouplingDraft = {
    driver: { jointId: input.driverJointId, dof: 0 },
    driven: { jointId: input.drivenJointId, dof: 0 },
    ratio: ratio.ratio,
    units: { driver: 'deg', driven: 'mm' }
  };
  const refusal = couplingAddError(set, draft, unsolved);
  return refusal ? { refusal } : { draft };
}

/**
 * The thread a stored screw is, or null when the coupling was not made as a
 * screw (a gear pair, a plain ratio) or its joints no longer make one. The
 * lead is read from the ratio, and the hand from the ratio's sign and the
 * joints as they are now.
 */
export function screwOfCoupling(
  set: Pick<AssemblySet, 'joints'>,
  coupling: Pick<AssemblyCoupling, 'driver' | 'driven' | 'ratio' | 'kind'>
): { lead: number; hand: AssemblyScrewHand } | null {
  if (coupling.kind !== 'screw') return null;
  if (coupling.driver.dof !== 0 || coupling.driven.dof !== 0) return null;
  const sense = screwSense(
    set,
    coupling.driver.jointId,
    coupling.driven.jointId
  );
  if (isRefusal(sense) || !Number.isFinite(coupling.ratio)) return null;
  return {
    lead: Math.abs(coupling.ratio) * 360,
    hand: Math.sign(coupling.ratio) === sense.sense ? 'right' : 'left'
  };
}
