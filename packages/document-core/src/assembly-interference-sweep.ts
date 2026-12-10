import {
  ASSEMBLY_JOINT_DOFS,
  assemblyDeclinedLoops,
  assemblyDrivenLoopBlocks,
  assemblyLoopBlockMoves,
  assemblyLoopOpenAt,
  assemblyLoopStudyFrame,
  assemblyLoopStudyTracks,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  coupledJointLimits,
  couplingEndKey,
  couplingGroupLead,
  couplingGroups,
  jointSweepRange,
  limitHeldValue,
  millimetresPerUnit as unitMillimetres,
  motionStudyDrivers,
  solveAssembly,
  transformToMatrix4,
  unsolvedAssemblyJoints,
  type AssemblyCheckedConfiguration,
  type AssemblyCouplingEnd,
  type AssemblyInterferenceReport,
  type AssemblyLoopStudyContext,
  type AssemblySet,
  type AssemblySweepPosition,
  type AssemblySweepPositionResult,
  type AssemblyTrack,
  type AssemblyUnsolvedReason,
  type BodyClashVerdict,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { isLiveAssemblyBody } from './assembly-bom';
import {
  assemblyCheckComponents,
  assemblyRowsDecideLoop
} from './assembly-interference';

/**
 * AS04 interference through motion (no schema change: a read-only query).
 * The exact pairwise check of `assembly-interference.ts`, run at positions
 * along one motion: a joint's Animate sweep (its limits, or a full turn for
 * an unlimited angle) or a motion study's timeline.
 *
 * Every pair of parts with geometry is accounted for, one of three ways.
 * A pair the motion can move is checked at every position. A pair it holds
 * in one relative pose away from its rest pose is checked there once, and
 * that verdict stands for the whole motion. A pair it holds in its rest
 * pose is not checked here at all: the static check's verdict is its
 * verdict when there is a current one ({@link coverSweepRestPairs}), and
 * without one the pair is reported as not checked, never as clear.
 *
 * Whether a pair is held is read from the motion's own definition, never
 * from the poses it was sampled at: see {@link sweepMovedJoints}.
 *
 * The motion is sampled, and labelled so: evenly spaced positions, then,
 * wherever a pair's verdict turns between overlap and no overlap, the gap
 * is halved {@link SWEEP_REFINEMENTS} times, so each reported start and end
 * of an overlap is within 1/2^SWEEP_REFINEMENTS of a step of where it
 * turns. An overlap shorter than one step can fall between positions and
 * is not claimed to be absent: a pair is "clear at every position checked",
 * never plain clear.
 */

/** A joint's Animate sweep, or a motion study's timeline. */
export type AssemblySweepSource =
  | { kind: 'joint'; jointId: string; dof: number }
  | { kind: 'study'; studyId: string };

/** Evenly spaced steps along a joint's sweep (37 positions, ends included). */
export const SWEEP_JOINT_STEPS = 36;
/** Steps per second of a motion study, within the bounds below. */
export const SWEEP_STUDY_STEPS_PER_S = 8;
export const SWEEP_MIN_STEPS = 24;
export const SWEEP_MAX_STEPS = 120;
/** Halvings of a step where a pair's verdict turns. */
export const SWEEP_REFINEMENTS = 4;
/** At most this many pair checks in one sweep, refinements included. */
export const MAX_SWEEP_PAIR_CHECKS = 4000;

export interface AssemblySweepPlan {
  source: AssemblySweepSource;
  /** What the positions are measured in: the joint's unit, or seconds. */
  unit: 'deg' | 'mm' | 's';
  from: number;
  to: number;
  /** The evenly spaced positions, `from` and `to` included. */
  positions: number[];
  /** Components with a live body, in display order. */
  components: { componentId: string; bodyId: BodyId }[];
  /** Components with no body to check: listed, never treated as clear. */
  missing: string[];
  /**
   * Pairs (display order, a before b) the motion can move relative to each
   * other: a joint it moves lies between the two parts.
   */
  pairs: [string, string][];
  /**
   * Pairs the motion holds in one relative pose that is not their rest
   * pose (a study keying two parts somewhere for its whole length): the
   * static check never saw them there, so the sweep checks each once.
   */
  held: [string, string][];
  /**
   * Pairs the motion holds in their rest pose. The sweep does not check
   * them: only a current static check covers them.
   */
  rest: [string, string][];
}

function sourceDrivers(
  set: AssemblySet,
  source: AssemblySweepSource
): AssemblyCouplingEnd[] {
  if (source.kind === 'joint')
    return [{ jointId: source.jointId, dof: source.dof }];
  const study = set.studies.find((entry) => entry.id === source.studyId);
  return study ? motionStudyDrivers(study) : [];
}

/**
 * The values that pose position `at`. A study's are its frame (AS09): the
 * study's own values with each loop it keys on one motion closed along
 * the keyed path, as the timeline shows it (`assemblyLoopStudyFrame`).
 */
function sourceValues(
  set: AssemblySet,
  source: AssemblySweepSource,
  at: number,
  millimetresPerUnit = 1,
  staleComponents?: ReadonlySet<string>
): Map<string, number[]> {
  if (source.kind === 'study') {
    const study = set.studies.find((entry) => entry.id === source.studyId);
    if (!study) throw new Error('That motion study is not in the assembly.');
    return assemblyLoopStudyFrame(set, study, at, {
      millimetresPerUnit,
      ...(staleComponents ? { staleComponents } : {})
    }).values;
  }
  const values = new Map<string, number[]>();
  for (const joint of set.joints) values.set(joint.id, [...joint.values]);
  const own = values.get(source.jointId);
  if (own) own[source.dof] = at;
  return values;
}

/** Every component's pose at position `at` of the motion. */
export function assemblySweepPoses(
  set: AssemblySet,
  source: AssemblySweepSource,
  at: number,
  staleComponents?: ReadonlySet<string>,
  /** Millimetres per document length unit, for closing a study's loops. */
  millimetresPerUnit = 1
): Map<string, number[]> {
  const solution = solveAssembly(
    set,
    sourceValues(set, source, at, millimetresPerUnit, staleComponents),
    sourceDrivers(set, source),
    staleComponents
  );
  const out = new Map<string, number[]>();
  for (const [componentId, pose] of solution.poses)
    out.set(componentId, transformToMatrix4(pose));
  return out;
}

/**
 * The transient values that pose a position, as the motion's own player
 * does: a joint sweep overrides only the swept joint (its mates follow it
 * through the coupling drivers), a study every joint its timeline sets.
 */
export function assemblySweepOverrides(
  set: AssemblySet,
  source: AssemblySweepSource,
  at: number,
  /** Millimetres per document length unit, for closing a study's loops. */
  millimetresPerUnit = 1,
  /** The parts the sweep posed as stale (its plan's `missing`). */
  staleComponents?: ReadonlySet<string>
): { overrides: Map<string, number[]>; drivers: AssemblyCouplingEnd[] } {
  const values = sourceValues(
    set,
    source,
    at,
    millimetresPerUnit,
    staleComponents
  );
  return {
    overrides:
      source.kind === 'joint'
        ? new Map([[source.jointId, values.get(source.jointId) ?? []]])
        : values,
    drivers: sourceDrivers(set, source)
  };
}

/**
 * The joints a motion can move, read from its definition alone.
 *
 * A joint sweep moves the swept motion. A study moves every motion whose
 * track does not hold one value in all of its keys: a track is constant
 * exactly when its keys are, since a value is only ever interpolated
 * between two of them. Two tracks on one motion: the later one sets it, as
 * `motionStudyValues` applies them in track order.
 *
 * A coupled group moves exactly when the motion that leads it does, the
 * one the solver follows ({@link couplingGroupLead}, asked with the same
 * values and drivers the poses are solved with): every other member takes
 * the lead's value, so a member's own varying track moves nothing while
 * the lead's is constant. A moving group moves all of its members. A lead
 * whose own limit holds it at one value for its whole track (a 0 to 10
 * limit under keys at 20 and 30: the solver clamps every value between
 * them to 10) leads nowhere either, so its group is not moving: that is
 * read with the solver's clamp ({@link limitHeldValue}), from the keys and
 * the limit.
 *
 * Nothing here looks at a pose. Sampled poses can agree while the parts
 * move between them, and a move too small for a tolerance on a pose is
 * still a move, so neither decides that a joint stands still. The reading
 * errs one way only: a joint named here may turn out not to move (a limit
 * clamps the whole track of a joint in no group to one value, or a mate's
 * limit holds a group its lead's own limit does not), and its pairs are
 * then swept for nothing; a joint not named here cannot move.
 */
export function sweepMovedJoints(
  set: AssemblySet,
  source: AssemblySweepSource,
  /** Units and stale parts, for which loops the solver drives (AS09). */
  loops: AssemblyLoopStudyContext = { millimetresPerUnit: 1 }
): Set<string> {
  const moved: AssemblyCouplingEnd[] = [];
  // The track that sets each motion of a study: the last one keying it.
  const setting = new Map<string, AssemblyTrack>();
  if (source.kind === 'joint')
    moved.push({ jointId: source.jointId, dof: source.dof });
  else {
    const study = set.studies.find((entry) => entry.id === source.studyId);
    if (!study) return new Set();
    for (const track of study.tracks) setting.set(couplingEndKey(track), track);
    for (const track of setting.values()) {
      const first = track.keys[0];
      // Not `!==`: a value that is not a number is not taken as constant.
      if (first && track.keys.some((key) => !(key.value === first.value)))
        moved.push({ jointId: track.jointId, dof: track.dof });
    }
  }
  const isMoved = (end: AssemblyCouplingEnd) =>
    moved.some((m) => m.jointId === end.jointId && m.dof === end.dof);
  // A study's lead whose own limit clamps every value its track takes to
  // one: the solver holds its group there. A joint sweep runs inside the
  // limits, so nothing holds it.
  const heldByLimit = (lead: AssemblyCouplingEnd) => {
    const track = setting.get(couplingEndKey(lead));
    const joint = set.joints.find((entry) => entry.id === lead.jointId);
    return (
      !!track &&
      !!joint &&
      limitHeldValue(
        joint.limits[lead.dof],
        track.keys.map((key) => key.value)
      ) !== null
    );
  };
  // What the poses are solved with (`assemblySweepPoses`): the lead is
  // asked with those, never with the values a pose happens to take.
  const overrides = sourceValues(set, source, 0);
  const drivers = sourceDrivers(set, source);
  const grouped = new Set<string>();
  const joints = new Set<string>();
  for (const group of couplingGroups(set)) {
    for (const member of group.members) grouped.add(couplingEndKey(member));
    const lead = couplingGroupLead(group, overrides, drivers);
    if (lead && isMoved(lead) && !heldByLimit(lead))
      for (const member of group.members) joints.add(member.jointId);
  }
  // A motion in no group moves on its own.
  for (const end of moved)
    if (!grouped.has(couplingEndKey(end))) joints.add(end.jointId);
  // AS09: a study that moves a motion of a loop the solver drives moves
  // the whole loop by closure, and the joints coupled to it. A loop the
  // solver does not drive keeps the study's own values, as before.
  if (source.kind === 'study')
    for (const block of assemblyDrivenLoopBlocks(set, loops))
      if (moved.some((end) => assemblyLoopBlockMoves(block, end)))
        for (const id of [...block.joints, ...block.followers]) joints.add(id);
  return joints;
}

/**
 * Why a motion cannot be swept through closed loops (AS09 slice 4), or
 * null: a sweep never checks a pose whose loop is open. The saved pose
 * must close every loop (a loop the solver declines must line up, #2892;
 * see also {@link sweepDeclinedLoopRefusal} for its positions). A joint sweep sets one motion,
 * which would open a loop it belongs to. A study must key a loop on one
 * motion, and follow it to its end without stopping.
 */
function sweepLoopRefusal(
  set: AssemblySet,
  source: AssemblySweepSource,
  millimetresPerUnit: number,
  staleComponents: ReadonlySet<string>
): string | null {
  const context = { millimetresPerUnit, staleComponents };
  const open = assemblyOpenLoops(set, context)[0];
  if (open)
    return `${assemblyOpenLoopMessage(set, open)} Close it to check for interference.`;
  const driven = assemblyDrivenLoopBlocks(set, context);
  if (driven.length === 0) return null;
  if (source.kind === 'joint') {
    const motion = { jointId: source.jointId, dof: source.dof };
    if (!driven.some((block) => assemblyLoopBlockMoves(block, motion)))
      return null;
    const name =
      set.joints.find((joint) => joint.id === source.jointId)?.name ??
      'That joint';
    return `${name} moves a closed loop: sweep a motion study that keys it instead.`;
  }
  const study = set.studies.find((entry) => entry.id === source.studyId);
  if (!study) return null;
  const key = (closures: readonly string[]) => closures.join('\n');
  const drivenKeys = new Set(driven.map((block) => key(block.closures)));
  if (
    assemblyLoopStudyTracks(set, study, staleComponents).some(
      ({ block, tracks }) =>
        tracks.length > 1 && drivenKeys.has(key(block.closures))
    )
  )
    return `${study.name} keys more than one motion of a closed loop: keep one of their tracks to sweep it.`;
  // A stop holds every later time, so the end lists any the study makes.
  const stop = assemblyLoopStudyFrame(set, study, study.durationS, context)
    .stops[0];
  return stop
    ? `${study.name} can’t be swept. The loop stops at ${stop.atS.toFixed(2)} s: ${stop.diagnostic.message}`
    : null;
}

/**
 * Why a motion cannot be swept through a loop the solver declines (#2892),
 * or null. Such a loop is not solved, so the motion sets its joints on
 * their own (a joint sweep its one motion, a study each keyed joint along
 * its track): at a position where its closing joints do not line up, the
 * poses describe it open, and the sweep is refused, naming the loop and,
 * for a study, the first time it opens. A declined loop the motion leaves
 * closed (untouched, or carried as a whole) does not refuse it.
 */
function sweepDeclinedLoopRefusal(
  set: AssemblySet,
  source: AssemblySweepSource,
  positions: readonly number[],
  millimetresPerUnit: number,
  staleComponents: ReadonlySet<string>
): string | null {
  const context = { millimetresPerUnit, staleComponents };
  const declined = assemblyDeclinedLoops(set, context);
  if (declined.length === 0) return null;
  const drivers = sourceDrivers(set, source);
  const name =
    source.kind === 'joint'
      ? set.joints.find((joint) => joint.id === source.jointId)?.name
      : set.studies.find((study) => study.id === source.studyId)?.name;
  for (const at of positions) {
    const values = sourceValues(
      set,
      source,
      at,
      millimetresPerUnit,
      staleComponents
    );
    for (const report of declined)
      if (assemblyLoopOpenAt(set, report.closures, values, context, drivers))
        return `${name ?? 'This motion'} can’t be swept. ${assemblyOpenLoopMessage(
          set,
          report,
          source.kind === 'study' ? `at ${at.toFixed(2)} s` : 'along its sweep'
        )}`;
  }
  return null;
}

/**
 * Why positions `at` of a planned sweep cannot be checked, or null: a
 * loop the solver declines does not line up at one of them, posed as
 * {@link assemblySweepPositions} poses it (#2892). The plan's own positions
 * passed this when it was planned; a refinement between them is asked
 * again before it is checked.
 */
export function assemblySweepLoopRefusal(
  document: ProjectDocument,
  plan: AssemblySweepPlan,
  at: readonly number[]
): string | null {
  const set = document.assembly;
  if (!set) return null;
  return sweepDeclinedLoopRefusal(
    set,
    plan.source,
    at,
    unitMillimetres(document.units),
    new Set(plan.missing)
  );
}

/**
 * Why a joint's sweep can move nothing because it is grounded at both ends,
 * or null (#2373). Such a joint is in no coupling (grounding both ends of a
 * coupled joint is refused), so nothing else moves with it. A joint with a
 * stale end says that instead. Graph only, so a picker can ask it of every
 * range it lists; a source it does not refuse may still move no pair, which
 * {@link planAssemblySweep} says when asked.
 */
export function assemblySweepGroundedRefusal(
  set: AssemblySet,
  source: AssemblySweepSource,
  staleComponents: ReadonlySet<string> = new Set(),
  /**
   * The joints the solve cannot move, when the caller already has them for
   * the same set and stale parts: a picker asks of every range at once.
   */
  unsolved: ReadonlyMap<
    string,
    AssemblyUnsolvedReason
  > = unsolvedAssemblyJoints(set, staleComponents)
): string | null {
  if (source.kind !== 'joint') return null;
  const joint = set.joints.find((entry) => entry.id === source.jointId);
  if (!joint || unsolved.get(joint.id) !== 'grounded-both') return null;
  return `Both ends of ${joint.name} are grounded, so it cannot move. Unfix one of its parts to sweep it.`;
}

/**
 * The sweep a source asks for, or the reason it cannot be swept: an
 * unknown joint or study, a rigid joint, an unlimited slide, a joint
 * grounded at both ends ({@link assemblySweepGroundedRefusal}), an empty
 * study, or a motion that moves no pair of parts relative to each other.
 *
 * #2914: a part pinned to another row counts as present until its row is
 * built. When a loop refuses the sweep only through such parts (leaving
 * them all out lifts it), `rowsDecide` names them: the sweep first has the
 * worker resolve them (`assemblyRowLeftOutParts`) and plans again with the
 * ones it leaves out (`leftOut`), which are then missing.
 */
export function planAssemblySweep(
  document: ProjectDocument,
  source: AssemblySweepSource,
  isLive: (bodyId: BodyId) => boolean = (bodyId) =>
    isLiveAssemblyBody(document, bodyId),
  leftOut: ReadonlySet<string> = new Set()
):
  | { ok: true; plan: AssemblySweepPlan }
  | {
      ok: false;
      reason: string;
      /** The pinned parts whose rows decide the refusal (#2914). */
      rowsDecide?: string[];
    } {
  const set = document.assembly;
  if (!set || set.components.length < 2)
    return {
      ok: false,
      reason: 'Add a second part to check for interference.'
    };
  const checked = assemblyCheckComponents(document, isLive, leftOut);
  const stale = new Set(checked.missing);
  const rest = solveAssembly(set, undefined, undefined, stale);
  const millimetres = unitMillimetres(document.units);
  let unit: AssemblySweepPlan['unit'];
  let from: number;
  let to: number;
  let steps: number;
  if (source.kind === 'joint') {
    const joint = set.joints.find((entry) => entry.id === source.jointId);
    if (!joint)
      return { ok: false, reason: 'That joint is not in the assembly.' };
    const dofUnit = ASSEMBLY_JOINT_DOFS[joint.kind][source.dof];
    if (!dofUnit)
      return { ok: false, reason: `${joint.name} has no motion to sweep.` };
    // As Animate sweeps it: a coupled joint only as far as its mates allow.
    const range = jointSweepRange(
      { kind: joint.kind, limits: coupledJointLimits(set, joint) },
      source.dof
    );
    if (!range)
      return {
        ok: false,
        reason: `Set limits on ${joint.name} to give it a range to sweep.`
      };
    if (rest.unsolved.get(joint.id) === 'stale-source')
      return { ok: false, reason: `${joint.name} has a stale source.` };
    const grounded = assemblySweepGroundedRefusal(
      set,
      source,
      stale,
      rest.unsolved
    );
    if (grounded) return { ok: false, reason: grounded };
    unit = dofUnit;
    from = range.min;
    to = range.max;
    steps = SWEEP_JOINT_STEPS;
  } else {
    const study = set.studies.find((entry) => entry.id === source.studyId);
    if (!study)
      return { ok: false, reason: 'That motion study is not in the assembly.' };
    if (!(study.durationS > 0) || study.tracks.length === 0)
      return { ok: false, reason: `${study.name} has no motion to sweep.` };
    unit = 's';
    from = 0;
    to = study.durationS;
    steps = Math.min(
      SWEEP_MAX_STEPS,
      Math.max(SWEEP_MIN_STEPS, Math.ceil(to * SWEEP_STUDY_STEPS_PER_S))
    );
  }
  const positions = Array.from(
    { length: steps + 1 },
    (_, index) => from + ((to - from) * index) / steps
  );
  positions[steps] = to;
  const loopRefusal = (staleComponents: ReadonlySet<string>) =>
    sweepLoopRefusal(set, source, millimetres, staleComponents) ??
    sweepDeclinedLoopRefusal(
      set,
      source,
      positions,
      millimetres,
      staleComponents
    );
  const refusal = loopRefusal(stale);
  if (refusal) {
    const rowsDecide = assemblyRowsDecideLoop(
      document,
      (rows) => loopRefusal(new Set([...stale, ...rows])),
      isLive
    ).filter((componentId) => !leftOut.has(componentId));
    return {
      ok: false,
      reason: refusal,
      ...(rowsDecide.length > 0 ? { rowsDecide } : {})
    };
  }
  const poses = positions.map((at) =>
    assemblySweepPoses(set, source, at, stale, millimetres)
  );
  const missing = [...checked.missing];
  // A part the solver gives no pose somewhere along the motion cannot be
  // checked there: it is listed, never dropped with its pairs unsaid.
  const components: AssemblySweepPlan['components'] = [];
  for (const component of checked.components) {
    if (poses.every((pose) => pose.has(component.componentId)))
      components.push(component);
    else missing.push(component.componentId);
  }
  const moved = sweepMovedJoints(set, source, {
    millimetresPerUnit: millimetres,
    staleComponents: stale
  });
  const jointsById = new Map(set.joints.map((joint) => [joint.id, joint]));
  // The values the motion solves with at its start, and the saved values
  // the static check reads. A joint the motion does not move keeps its
  // start value for the whole motion, so the start speaks for all of it.
  const along = solveAssembly(
    set,
    sourceValues(set, source, from, millimetres, stale),
    sourceDrivers(set, source),
    stale
  );
  /**
   * How a part is placed within the rigid group the motion carries as one:
   * the joints from it up to the first one the motion moves (left out), or
   * up to the part that keeps its own placement (grounded, or free).
   * `carrier` names the group: the part just below that moved joint, or
   * null for the fixed world. Which joints place a part is the solve's
   * spanning tree, a matter of the joints alone and never of their values.
   */
  const chainOf = (componentId: string) => {
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let at = componentId; !seen.has(at);) {
      seen.add(at);
      const link = along.links.get(at);
      const joint = link ? jointsById.get(link.jointId) : undefined;
      if (!link || !joint) break;
      if (moved.has(joint.id)) return { chain, carrier: at };
      chain.push(joint.id);
      at = link.forward ? joint.parent.componentId : joint.child.componentId;
    }
    return { chain, carrier: null };
  };
  const chains = new Map(
    components.map(({ componentId }) => [componentId, chainOf(componentId)])
  );
  const standsAtRest = (jointId: string) => {
    const a = along.values.get(jointId) ?? [];
    const b = rest.values.get(jointId) ?? [];
    return a.length === b.length && a.every((value, k) => value === b[k]);
  };
  const pairs: [string, string][] = [];
  const held: [string, string][] = [];
  const atRest: [string, string][] = [];
  for (let i = 0; i < components.length; i += 1)
    for (let j = i + 1; j < components.length; j += 1) {
      const a = components[i]!.componentId;
      const b = components[j]!.componentId;
      const chainA = chains.get(a)!;
      const chainB = chains.get(b)!;
      // A joint the motion moves lies between the two: swept throughout.
      if (chainA.carrier !== chainB.carrier) {
        pairs.push([a, b]);
        continue;
      }
      // Held: no joint between them can move. That is the static check's
      // pair only where each of those joints stands at the value the static
      // check reads. A study can key them elsewhere for its whole length,
      // and the rest-pose verdict says nothing about that pose.
      const shared = new Set(
        chainA.chain.filter((id) => chainB.chain.includes(id))
      );
      const between = [...chainA.chain, ...chainB.chain].filter(
        (id) => !shared.has(id)
      );
      if (between.every(standsAtRest)) atRest.push([a, b]);
      else held.push([a, b]);
    }
  if (pairs.length === 0 && held.length === 0)
    return {
      ok: false,
      reason: 'This motion moves no part relative to another.'
    };
  if (pairs.length * positions.length > MAX_SWEEP_PAIR_CHECKS)
    return {
      ok: false,
      reason: `This motion moves ${pairs.length} pairs of parts: too many to check at ${positions.length} positions.`
    };
  if (pairs.length * positions.length + held.length > MAX_SWEEP_PAIR_CHECKS)
    return {
      ok: false,
      reason: `This motion holds ${held.length} pairs of parts away from their rest position: too many to check.`
    };
  return {
    ok: true,
    plan: {
      source,
      unit,
      from,
      to,
      positions,
      components,
      missing,
      pairs,
      held,
      rest: atRest
    }
  };
}

/** The worker's input for positions `at`, each checking `pairs`. */
export function assemblySweepPositions(
  document: ProjectDocument,
  plan: AssemblySweepPlan,
  asks: readonly { at: number; pairs: readonly [string, string][] }[]
): AssemblySweepPosition[] {
  const set = document.assembly!;
  const stale = new Set(plan.missing);
  const millimetres = unitMillimetres(document.units);
  return asks.map(({ at, pairs }) => {
    const poses = assemblySweepPoses(set, plan.source, at, stale, millimetres);
    const named = new Set(pairs.flat());
    const matrices: Record<string, number[]> = {};
    for (const id of named) {
      const pose = poses.get(id);
      if (pose) matrices[id] = pose;
    }
    return { at, matrices, pairs: pairs.map(([a, b]) => [a, b]) };
  });
}

const overlaps = (verdict: BodyClashVerdict) => verdict.kind === 'interference';

const pairKey = (a: string, b: string) => `${a}\u0000${b}`;

/**
 * Where to check next: the midpoint of every gap between neighbouring
 * positions across which some pair turns between overlap and no overlap
 * (an unknown position decides nothing either way), with the pairs that
 * turn there. Empty when no verdict turns.
 */
export function assemblySweepRefinements(
  results: readonly AssemblySweepPositionResult[]
): { at: number; pairs: [string, string][] }[] {
  const byPair = new Map<
    string,
    {
      a: string;
      b: string;
      checks: { at: number; verdict: BodyClashVerdict }[];
    }
  >();
  for (const result of results)
    for (const pair of result.pairs) {
      const key = pairKey(pair.a, pair.b);
      const entry = byPair.get(key) ?? { a: pair.a, b: pair.b, checks: [] };
      entry.checks.push({ at: result.at, verdict: pair.verdict });
      byPair.set(key, entry);
    }
  const asks = new Map<number, [string, string][]>();
  const ask = (at: number, a: string, b: string) => {
    const pairs = asks.get(at) ?? [];
    if (!pairs.some(([x, y]) => x === a && y === b)) pairs.push([a, b]);
    asks.set(at, pairs);
  };
  for (const { a, b, checks } of byPair.values()) {
    checks.sort((p, q) => p.at - q.at);
    const decided = checks.filter((check) => check.verdict.kind !== 'unknown');
    for (let i = 0; i + 1 < decided.length; i += 1) {
      const p = decided[i]!;
      const q = decided[i + 1]!;
      if (overlaps(p.verdict) === overlaps(q.verdict)) continue;
      // Every gap between the two, undecided positions included, is
      // halved: an unknown midpoint never stops the turn being narrowed.
      const span = checks.filter(
        (check) => check.at >= p.at && check.at <= q.at
      );
      for (let k = 0; k + 1 < span.length; k += 1)
        ask((span[k]!.at + span[k + 1]!.at) / 2, a, b);
    }
  }
  return [...asks]
    .sort(([p], [q]) => p - q)
    .map(([at, pairs]) => ({ at, pairs }));
}

/** One checked pair's verdict along the motion. */
export interface AssemblySweptPair {
  a: string;
  b: string;
  /**
   * The motion holds this pair in one relative pose, away from its rest
   * pose (`AssemblySweepPlan.held`): it was checked once, and that verdict
   * is its verdict at every position.
   */
  held: boolean;
  /**
   * The motion holds this pair in its rest pose (`AssemblySweepPlan.rest`).
   * The sweep did not check it: this is the static check's verdict, which
   * is its verdict at every position ({@link coverSweepRestPairs}).
   */
  atRest: boolean;
  /**
   * The stretches it overlaps, as the first and last positions found
   * overlapping; the turn lies within `resolution` beyond each end (or at
   * the motion's own end).
   */
  overlaps: {
    from: number;
    to: number;
    /**
     * How far before `from` and after `to` the turn can lie: the gap to the
     * nearest position decided not to overlap (0 at the motion's own end).
     * Wider than the report's resolution only where undecided positions
     * sit between.
     */
    fromWithin: number;
    toWithin: number;
  }[];
  /**
   * The position of the largest measured overlap (the first unmeasured one
   * when none is measured), with its verdict and witnesses.
   */
  worst: { at: number; verdict: BodyClashVerdict } | null;
  /**
   * Positions the kernel could not decide, and planned positions the check
   * returned no verdict for: never read as clear.
   */
  unknownAt: number[];
  /**
   * Why, for the details: each distinct reason the check gave at those
   * positions, in position order (a configuration row that could not be
   * built names the row and the part).
   */
  unknownReasons: string[];
  /**
   * Positions this pair has a verdict or an unknown at, `unknownAt`
   * included: every planned position, and each refinement asked for it.
   */
  checked: number;
  /** The smallest certified gap at a position without overlap, if any. */
  closest: { at: number; distance: number } | null;
  /** Touching (contact without overlap) somewhere along the motion. */
  touches: boolean;
}

export interface AssemblySweepReport {
  /** Spacing of the even positions, in the plan's unit. */
  step: number;
  /** How near each reported turn is: `step / 2^SWEEP_REFINEMENTS` or finer. */
  resolution: number;
  /**
   * Positions the check was run at, refinements included. A held pair's
   * verdict stands for every planned position, but it is checked at one,
   * so a sweep of held pairs alone has checked one position (#3057).
   */
  checked: number;
  /**
   * The motion moves no pair: it holds every pair it checks in one pose,
   * so the sweep checked that pose once and sampled nothing along the
   * motion (`step` and `resolution` describe no positions checked). Set
   * only when a held pair has a verdict in `pairs`.
   */
  heldOnly?: true;
  /** The planned positions, `from` first and `to` last. */
  positions: number[];
  /**
   * The pairs with a verdict: those the sweep checked, and those of `rest`
   * a static result covers (`atRest`).
   */
  pairs: AssemblySweptPair[];
  missing: string[];
  /**
   * Pairs the motion holds in their rest pose, both parts with geometry.
   * The sweep does not check them.
   */
  rest: [string, string][];
  /**
   * Those of `rest` with no verdict: no current static result covers them.
   * A sweep returns all of `rest` here, and {@link coverSweepRestPairs}
   * takes out what a static result decides, so a pair is never clear by
   * nobody having looked.
   */
  unchecked: [string, string][];
  /**
   * The parts checked as their own configuration row builds them, by
   * component id (`AssemblyInterferenceReport.configurations`).
   */
  configurations: Record<string, AssemblyCheckedConfiguration>;
  /**
   * A request of the sweep read a build that was not clean
   * (`AssemblyInterferenceReport.provisional`): never reused or current.
   */
  provisional?: true;
  /** As `AssemblyInterferenceReport.unbuilt`, of every such request. */
  unbuilt?: true;
}

/**
 * A planned position the check returned no verdict for. It decided nothing,
 * so it is unknown there: a pair is never clear by the absence of an answer.
 */
const UNANSWERED: BodyClashVerdict = {
  kind: 'unknown',
  reason: 'not_checked',
  message: 'the check returned no result for this position'
};

/** The plan's positions and refinements, summed up per pair. */
export function summarizeAssemblySweep(
  plan: AssemblySweepPlan,
  results: readonly AssemblySweepPositionResult[],
  /** Components the worker found no exact geometry for. */
  workerMissing: readonly string[] = [],
  configurations: Record<string, AssemblyCheckedConfiguration> = {}
): AssemblySweepReport {
  const step =
    plan.positions.length > 1
      ? (plan.to - plan.from) / (plan.positions.length - 1)
      : 0;
  const byPair = new Map<string, { at: number; verdict: BodyClashVerdict }[]>();
  for (const result of results)
    for (const pair of result.pairs) {
      const key = pairKey(pair.a, pair.b);
      const list = byPair.get(key) ?? [];
      list.push({ at: result.at, verdict: pair.verdict });
      byPair.set(key, list);
    }
  const missing = new Set([...plan.missing, ...workerMissing]);
  const pairs: AssemblySweptPair[] = [];
  for (const { pair, held } of [
    ...plan.pairs.map((entry) => ({ pair: entry, held: false })),
    ...plan.held.map((entry) => ({ pair: entry, held: true }))
  ]) {
    const [a, b] = pair;
    // A pair with a part that has no geometry was not checked at all: it is
    // reported through `missing`, never as a pair clear along the motion.
    if (missing.has(a) || missing.has(b)) continue;
    const list = byPair.get(pairKey(a, b)) ?? [];
    list.sort((p, q) => p.at - q.at);
    const answered = new Set(list.map(({ at }) => at));
    // A held pair keeps one relative pose for the whole motion, so the
    // verdict where it was checked is its verdict at every other position
    // (an unknown there is unknown throughout). A moving pair has no such
    // stand-in: a position without an answer is unknown.
    const standIn = (held ? list[0]?.verdict : undefined) ?? UNANSWERED;
    for (const at of plan.positions)
      if (!answered.has(at)) list.push({ at, verdict: standIn });
    list.sort((p, q) => p.at - q.at);
    const stretches: AssemblySweptPair['overlaps'] = [];
    let open: AssemblySweptPair['overlaps'][number] | null = null;
    let worst: AssemblySweptPair['worst'] = null;
    let worstVolume = -1;
    const unknownAt: number[] = [];
    const unknownReasons: string[] = [];
    let closest: AssemblySweptPair['closest'] = null;
    let touches = false;
    for (const { at, verdict } of list) {
      if (verdict.kind === 'interference') {
        if (open) open.to = at;
        else {
          open = { from: at, to: at, fromWithin: 0, toWithin: 0 };
          stretches.push(open);
        }
        const volume = verdict.volume ?? -0.5;
        if (worst === null || volume > worstVolume) {
          worst = { at, verdict };
          worstVolume = volume;
        }
        continue;
      }
      // An unknown position neither ends nor continues a stretch.
      if (verdict.kind === 'unknown') {
        unknownAt.push(at);
        if (!unknownReasons.includes(verdict.message))
          unknownReasons.push(verdict.message);
        continue;
      }
      open = null;
      if (verdict.touching === true) touches = true;
      if (
        verdict.distance !== null &&
        (closest === null || verdict.distance < closest.distance)
      )
        closest = { at, distance: verdict.distance };
    }
    // How near each turn is known: the gap to the nearest position decided
    // to be free of overlap on that side (none: the motion's own end).
    const free = list
      .filter(({ verdict }) => verdict.kind === 'clear')
      .map(({ at }) => at);
    for (const stretch of stretches) {
      const before = free.filter((at) => at < stretch.from);
      const after = free.filter((at) => at > stretch.to);
      stretch.fromWithin =
        before.length > 0 ? stretch.from - Math.max(...before) : 0;
      stretch.toWithin = after.length > 0 ? Math.min(...after) - stretch.to : 0;
    }
    pairs.push({
      a,
      b,
      held,
      atRest: false,
      overlaps: stretches,
      worst,
      unknownAt,
      unknownReasons,
      checked: list.length,
      closest,
      touches
    });
  }
  // Where the check ran: a held pair's verdict stands for every planned
  // position, but it was checked at one of them, and is counted there.
  const atAll = new Set(results.map((result) => result.at));
  // Only when a held pair has a verdict: one whose part has no geometry
  // was not checked, and is reported through `missing` instead.
  const heldOnly = plan.pairs.length === 0 && pairs.some((pair) => pair.held);
  // A pair with a part that has no geometry is reported through `missing`.
  const rest = plan.rest.filter(([a, b]) => !missing.has(a) && !missing.has(b));
  return {
    step,
    resolution: step / 2 ** SWEEP_REFINEMENTS,
    checked: atAll.size,
    ...(heldOnly ? { heldOnly: true as const } : {}),
    positions: [...plan.positions],
    pairs,
    missing: [...missing],
    rest,
    unchecked: rest.map(([a, b]) => [a, b]),
    configurations
  };
}

/**
 * Accounts for the pairs a sweep left to the static check
 * (`AssemblySweepReport.rest`): each is held in its rest pose for the whole
 * motion, so `rest`'s verdict for it, the static check's, is its verdict at
 * every position. It joins `pairs` marked `atRest`, overlapping or unknown
 * along the whole motion as the static check found it. A pair `rest` has no
 * verdict for stays in `unchecked`.
 *
 * `rest` must be the static result of the model and positions the sweep
 * ran on, and current: pass null when there is none, or when it is out of
 * date. A provisional `rest` covers nothing: it may have checked a part as
 * a stand-in. Pure, and repeatable on its own output: what an earlier call
 * covered is worked out again from `rest`.
 */
export function coverSweepRestPairs(
  report: AssemblySweepReport,
  rest: AssemblyInterferenceReport | null
): AssemblySweepReport {
  const verdicts = new Map<string, BodyClashVerdict>();
  for (const pair of rest?.provisional ? [] : (rest?.pairs ?? [])) {
    verdicts.set(pairKey(pair.a, pair.b), pair.verdict);
    verdicts.set(pairKey(pair.b, pair.a), pair.verdict);
  }
  const from = report.positions[0] ?? 0;
  const to = report.positions[report.positions.length - 1] ?? from;
  const covered: AssemblySweptPair[] = [];
  const unchecked: [string, string][] = [];
  for (const [a, b] of report.rest) {
    const verdict = verdicts.get(pairKey(a, b));
    if (!verdict) {
      unchecked.push([a, b]);
      continue;
    }
    const clear = verdict.kind === 'clear';
    covered.push({
      a,
      b,
      held: false,
      atRest: true,
      overlaps:
        verdict.kind === 'interference'
          ? [{ from, to, fromWithin: 0, toWithin: 0 }]
          : [],
      worst: verdict.kind === 'interference' ? { at: from, verdict } : null,
      unknownAt: verdict.kind === 'unknown' ? [...report.positions] : [],
      unknownReasons: verdict.kind === 'unknown' ? [verdict.message] : [],
      checked: report.positions.length,
      closest:
        clear && verdict.distance !== null
          ? { at: from, distance: verdict.distance }
          : null,
      touches: clear && verdict.touching === true
    });
  }
  return {
    ...report,
    pairs: [...report.pairs.filter((pair) => !pair.atRest), ...covered],
    unchecked
  };
}

/**
 * A sweep's counts for its one-line summary. "No overlap" is a claim about
 * every pair of parts at every position checked: a pair undecided
 * somewhere, a pair nothing checked, or a part with no geometry, leaves it
 * unproven and is counted here so the summary says so (#2183).
 */
export function summarizeSweptPairs(report: AssemblySweepReport): {
  overlapping: number;
  /** Pairs with a position that was not decided. */
  unknown: number;
  /** Those of `unknown` decided at no position at all. */
  unknownEverywhere: number;
  /**
   * The one undecided pair's undecided and checked positions, else null.
   * `once`: the motion holds it in one pose (`held`) or leaves it at rest
   * (`rest`), so it was checked once and its positions are that one
   * verdict standing for the whole motion.
   */
  onlyUnknown: {
    positions: number;
    checked: number;
    once?: 'held' | 'rest';
  } | null;
  touching: number;
  /** Pairs decided free of overlap at every position checked. */
  clear: number;
  missing: number;
  /** Pairs left at rest that no current static result covers. */
  unchecked: number;
} {
  const undecided = report.pairs.filter((pair) => pair.unknownAt.length > 0);
  return {
    overlapping: report.pairs.filter((pair) => pair.overlaps.length > 0).length,
    unknown: undecided.length,
    unknownEverywhere: undecided.filter(
      (pair) => pair.unknownAt.length >= pair.checked
    ).length,
    onlyUnknown:
      undecided.length === 1
        ? {
            positions: undecided[0]!.unknownAt.length,
            checked: undecided[0]!.checked,
            ...(undecided[0]!.held
              ? { once: 'held' as const }
              : undecided[0]!.atRest
                ? { once: 'rest' as const }
                : {})
          }
        : null,
    touching: report.pairs.filter(
      (pair) =>
        pair.overlaps.length === 0 &&
        pair.unknownAt.length === 0 &&
        pair.touches
    ).length,
    clear: report.pairs.filter(
      (pair) =>
        pair.overlaps.length === 0 &&
        pair.unknownAt.length === 0 &&
        !pair.touches
    ).length,
    missing: report.missing.length,
    unchecked: report.unchecked.length
  };
}

/**
 * The order to show a sweep's pairs in: overlapping first (largest measured
 * overlap first), then pairs with unknown positions, then touching, then
 * the rest in display order. Stable.
 */
export function sortSweptPairs(
  pairs: readonly AssemblySweptPair[]
): AssemblySweptPair[] {
  const rank = (pair: AssemblySweptPair) =>
    pair.overlaps.length > 0
      ? 0
      : pair.unknownAt.length > 0
        ? 1
        : pair.touches
          ? 2
          : 3;
  const volume = (pair: AssemblySweptPair) =>
    pair.worst?.verdict.kind === 'interference'
      ? (pair.worst.verdict.volume ?? -1)
      : -1;
  return pairs
    .map((pair, index) => ({ pair, index }))
    .sort(
      (p, q) =>
        rank(p.pair) - rank(q.pair) ||
        volume(q.pair) - volume(p.pair) ||
        p.index - q.index
    )
    .map(({ pair }) => pair);
}

/**
 * Checks positions in the geometry worker (`assemblyInterferenceSweep`).
 * `sweep` is the same for every request of one sweep and no other, so the
 * worker can build each configuration row the parts name once for all of
 * them instead of once per request.
 */
export type AssemblySweepCheck = (
  document: ProjectDocument,
  components: AssemblySweepPlan['components'],
  positions: AssemblySweepPosition[],
  sweep: string
) => Promise<{
  positions: AssemblySweepPositionResult[];
  missing: string[];
  configurations?: Record<string, AssemblyCheckedConfiguration>;
  /** As `AssemblyInterferenceReport.provisional`. */
  provisional?: true;
  /** As `AssemblyInterferenceReport.unbuilt`. */
  unbuilt?: true;
  /** As `AssemblySweepWorkerReport.leftOut` (#2914). */
  leftOut?: string[];
}>;

let sweepsRun = 0;

/**
 * Runs a planned sweep: every moving pair at the even positions and every
 * held pair at the first of them, then {@link SWEEP_REFINEMENTS} rounds
 * halving each gap where a pair's verdict turns, each round one worker
 * request.
 *
 * Every pair asked at a position is recorded there: with the check's
 * verdict, or as unknown when the response leaves the pair or the position
 * out. So an unanswered refinement is counted, and the next round halves
 * around it instead of asking for the same midpoint again.
 *
 * `abandoned` is asked after each request: once nobody is waiting for the
 * result (its panel is gone) the sweep stops asking and rejects, so it never
 * returns a report of part of its positions.
 */
export async function runAssemblySweep(
  document: ProjectDocument,
  plan: AssemblySweepPlan,
  check: AssemblySweepCheck,
  abandoned: () => boolean = () => false
): Promise<AssemblySweepReport> {
  sweepsRun += 1;
  const sweep = `sweep-${sweepsRun}-${Date.now().toString(36)}`;
  const results: AssemblySweepPositionResult[] = [];
  const missing = new Set<string>();
  const configurations: Record<string, AssemblyCheckedConfiguration> = {};
  let provisional = false;
  let waiting = false;
  const asked = new Set<string>();
  const request = async (
    wanted: readonly { at: number; pairs: readonly [string, string][] }[]
  ): Promise<boolean> => {
    const asks = wanted
      .map(({ at, pairs }) => ({
        at,
        pairs: pairs.filter(([a, b]) => !asked.has(`${at}:${pairKey(a, b)}`))
      }))
      .filter(({ pairs }) => pairs.length > 0);
    if (asks.length === 0) return false;
    // A refinement lies between the planned positions: a loop the solver
    // declines can be open there while it lines up at both (#2892). Such a
    // pose is never checked: the sweep is refused, naming the loop.
    const open = assemblySweepLoopRefusal(
      document,
      plan,
      asks.map(({ at }) => at)
    );
    if (open) throw new Error(open);
    for (const { at, pairs } of asks)
      for (const [a, b] of pairs) asked.add(`${at}:${pairKey(a, b)}`);
    const response = await check(
      document,
      plan.components,
      assemblySweepPositions(document, plan, asks),
      sweep
    );
    if (abandoned()) throw new Error('The sweep was abandoned.');
    for (const id of response.missing) missing.add(id);
    Object.assign(configurations, response.configurations);
    if (response.provisional) provisional = true;
    if (response.provisional && !response.unbuilt) waiting = true;
    const answers = new Map<string, BodyClashVerdict>();
    for (const result of response.positions)
      for (const pair of result.pairs) {
        const key = `${result.at}:${pairKey(pair.a, pair.b)}`;
        if (!answers.has(key)) answers.set(key, pair.verdict);
      }
    for (const { at, pairs } of asks)
      results.push({
        at,
        pairs: pairs.map(([a, b]) => ({
          a,
          b,
          verdict: answers.get(`${at}:${pairKey(a, b)}`) ?? UNANSWERED
        }))
      });
    return true;
  };
  await request(
    plan.positions.map((at, index) => ({
      at,
      pairs: index === 0 ? [...plan.pairs, ...plan.held] : plan.pairs
    }))
  );
  for (let round = 0; round < SWEEP_REFINEMENTS; round += 1)
    if (!(await request(assemblySweepRefinements(results)))) break;
  const report = summarizeAssemblySweep(
    plan,
    results,
    [...missing],
    configurations
  );
  return provisional
    ? { ...report, provisional: true, ...(waiting ? {} : { unbuilt: true }) }
    : report;
}
