import { commandFactories, type AnyCommand } from '@openzcad/command-system';
import {
  ASSEMBLY_JOINT_DOFS,
  couplingAddError,
  createId,
  screwCouplingDraft,
  screwCouplingRatio,
  screwOfCoupling,
  screwSense,
  type AssemblyCoupling,
  type AssemblyCouplingEnd,
  type AssemblyCouplingRefusal,
  type AssemblyCouplingUnits,
  type AssemblyDofUnit,
  type AssemblyJoint,
  type AssemblyScrewHand,
  type AssemblyScrewRefusal,
  type AssemblySet,
  type AssemblyUnsolvedReason,
  type UnitSystem
} from '@openzcad/shared';
import { dofLabel, unitSymbol } from './assemblyUi';

/**
 * AS08 couplings made by hand, from a joint's details: a ratio between any
 * two joint motions (turn to turn, slide to slide, or one to the other), or
 * a screw (a revolute joint's turn drives a slider joint's travel by the
 * thread's lead). Both store an ordinary coupling; this module only turns
 * what the form says into the command, or into the refusal that names why
 * it cannot be made. Gear pairs are made by Place gears instead.
 */

export type JointCouplingKind = 'ratio' | 'screw';

/** One joint motion the form can couple. */
export interface CouplingMotion extends AssemblyCouplingEnd {
  /** "Lead screw · Angle", or the joint's name alone for one motion. */
  label: string;
  unit: AssemblyDofUnit;
}

export type JointCouplingRequest =
  | {
      kind: 'ratio';
      driver: AssemblyCouplingEnd;
      driven: AssemblyCouplingEnd;
      /** Driven units per driver unit. */
      ratio: number;
      /** The units the ratio was typed in, as the form showed them. */
      units: AssemblyCouplingUnits;
    }
  | {
      kind: 'screw';
      /** The revolute joint the screw turns on. */
      driverJointId: string;
      /** The slider joint the nut travels on. */
      drivenJointId: string;
      lead: number;
      hand: AssemblyScrewHand;
    };

export type JointCouplingRefusal =
  AssemblyCouplingRefusal | AssemblyScrewRefusal;

/** The motions of a joint a coupling can take: none for rigid and ball. */
export function couplingMotions(joint: AssemblyJoint): CouplingMotion[] {
  if (joint.kind === 'ball') return [];
  const units = ASSEMBLY_JOINT_DOFS[joint.kind];
  return units.map((unit, dof) => ({
    jointId: joint.id,
    dof,
    unit,
    label:
      units.length === 1
        ? joint.name
        : `${joint.name} · ${dofLabel(joint.kind, dof)}`
  }));
}

/**
 * Every motion `joint` could be coupled with: another joint's, on a joint
 * the solve can move. Refusals the motions themselves raise (already
 * coupled, limits) are left for Couple to name.
 */
export function couplingTargets(
  set: Pick<AssemblySet, 'joints'>,
  joint: AssemblyJoint,
  unsolved: ReadonlyMap<string, AssemblyUnsolvedReason>
): CouplingMotion[] {
  return set.joints
    .filter((other) => other.id !== joint.id && !unsolved.has(other.id))
    .flatMap(couplingMotions);
}

/**
 * The joints a screw could pair `joint` with: sliders for a revolute
 * joint, revolute joints for a slider. A pair whose axes or parts do not
 * make a screw is still offered; Couple names why.
 */
export function screwPartners(
  set: Pick<AssemblySet, 'joints'>,
  joint: AssemblyJoint,
  unsolved: ReadonlyMap<string, AssemblyUnsolvedReason>
): AssemblyJoint[] {
  const wanted =
    joint.kind === 'revolute'
      ? 'slider'
      : joint.kind === 'slider'
        ? 'revolute'
        : null;
  if (!wanted) return [];
  return set.joints.filter(
    (other) => other.kind === wanted && !unsolved.has(other.id)
  );
}

/** "° per °", "mm per °", "in per in": a ratio's unit as the form shows it. */
export function ratioUnitLabel(
  units: AssemblyCouplingUnits,
  lengthUnit: UnitSystem = 'mm'
): string {
  return `${unitSymbol(units.driven, lengthUnit)} per ${unitSymbol(
    units.driver,
    lengthUnit
  )}`;
}

/** "Screw", "Screw 2", …: the first name not taken by another coupling. */
export function nextCouplingName(
  set: Pick<AssemblySet, 'couplings'>,
  kind: JointCouplingKind
): string {
  const base = kind === 'screw' ? 'Screw' : 'Ratio';
  const taken = new Set((set.couplings ?? []).map((c) => c.name));
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1)
    if (!taken.has(`${base} ${index}`)) return `${base} ${index}`;
}

/** What the edit form holds: a screw's thread, or a ratio and its units. */
export type JointCouplingForm =
  | { kind: 'screw'; lead: number; hand: AssemblyScrewHand }
  | { kind: 'ratio'; ratio: number; units: AssemblyCouplingUnits };

/**
 * A stored coupling as a ratio in its motions' units, whatever made it (a
 * screw can always be edited as the plain ratio it stores). Null when a
 * joint it names is gone.
 */
export function couplingRatioFormOf(
  set: Pick<AssemblySet, 'joints'>,
  coupling: AssemblyCoupling
): Extract<JointCouplingForm, { kind: 'ratio' }> | null {
  const unitOf = (end: AssemblyCouplingEnd) => {
    const joint = set.joints.find((j) => j.id === end.jointId);
    return joint ? ASSEMBLY_JOINT_DOFS[joint.kind][end.dof] : undefined;
  };
  const driver = unitOf(coupling.driver);
  const driven = unitOf(coupling.driven);
  return driver && driven
    ? { kind: 'ratio', ratio: coupling.ratio, units: { driver, driven } }
    : null;
}

/**
 * What the form holds for a stored coupling it edits: its thread when its
 * joints make a screw, else its ratio in its motions' units. Null when a
 * joint it names is gone.
 */
export function couplingFormOf(
  set: Pick<AssemblySet, 'joints'>,
  coupling: AssemblyCoupling
): JointCouplingForm | null {
  const screw = screwOfCoupling(set, coupling);
  return screw
    ? { kind: 'screw', ...screw }
    : couplingRatioFormOf(set, coupling);
}

/** Whether `a` and `b` could make a screw, and the refusal when not. */
export function screwPairRefusal(
  set: Pick<AssemblySet, 'joints'>,
  driverJointId: string,
  drivenJointId: string
): AssemblyScrewRefusal | null {
  const sense = screwSense(set, driverJointId, drivenJointId);
  return 'code' in sense ? sense : null;
}

/**
 * The command that adds the coupling the form describes, or the refusal
 * that names why it cannot be added. The new coupling holds the pose both
 * joints are in now.
 */
export function jointCouplingAddCommand(
  set: Pick<AssemblySet, 'joints' | 'couplings'>,
  request: JointCouplingRequest,
  unsolved: ReadonlyMap<string, AssemblyUnsolvedReason>
): { command: AnyCommand; name: string } | { refusal: JointCouplingRefusal } {
  const name = nextCouplingName(set, request.kind);
  if (request.kind === 'screw') {
    const planned = screwCouplingDraft(set, request, unsolved);
    if ('refusal' in planned) return { refusal: planned.refusal };
    return {
      name,
      command: commandFactories.addAssemblyCoupling(
        {
          coupling: {
            id: createId('coupling'),
            name,
            driver: planned.draft.driver,
            driven: planned.draft.driven,
            ratio: planned.draft.ratio,
            units: { driver: 'deg', driven: 'mm' },
            kind: 'screw'
          }
        },
        'Add screw'
      )
    };
  }
  const draft = {
    driver: { jointId: request.driver.jointId, dof: request.driver.dof },
    driven: { jointId: request.driven.jointId, dof: request.driven.dof },
    ratio: request.ratio,
    units: request.units
  };
  const refusal = couplingAddError(set, draft, unsolved);
  if (refusal) return { refusal };
  return {
    name,
    command: commandFactories.addAssemblyCoupling(
      { coupling: { id: createId('coupling'), name, ...draft } },
      'Add coupling'
    )
  };
}

/**
 * The command that sets a stored coupling's ratio (or a screw's lead and
 * hand) about the current pose, or the refusal. The joints stay the ones it
 * couples.
 */
export function jointCouplingUpdateCommand(
  set: Pick<AssemblySet, 'joints' | 'couplings'>,
  coupling: AssemblyCoupling,
  form: JointCouplingForm
): { command: AnyCommand } | { refusal: JointCouplingRefusal } {
  const others = {
    joints: set.joints,
    couplings: (set.couplings ?? []).filter((c) => c.id !== coupling.id)
  };
  let ratio: number;
  if (form.kind === 'screw') {
    const planned = screwCouplingRatio(set, {
      driverJointId: coupling.driver.jointId,
      drivenJointId: coupling.driven.jointId,
      lead: form.lead,
      hand: form.hand
    });
    if ('code' in planned) return { refusal: planned };
    ratio = planned.ratio;
  } else ratio = form.ratio;
  const units: AssemblyCouplingUnits =
    form.kind === 'screw' ? { driver: 'deg', driven: 'mm' } : form.units;
  const refusal = couplingAddError(others, {
    driver: coupling.driver,
    driven: coupling.driven,
    ratio,
    units
  });
  if (refusal) return { refusal };
  return {
    command: commandFactories.updateAssemblyCoupling(
      { couplingId: coupling.id, ratio, units },
      form.kind === 'screw' ? 'Edit screw' : 'Edit coupling'
    )
  };
}
