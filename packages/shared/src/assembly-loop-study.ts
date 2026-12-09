import type {
  AssemblyCouplingEnd,
  AssemblyMotionStudy,
  AssemblySet,
  AssemblyTrack
} from './assembly';
import { assemblyJointForest, type AssemblyLoopBlock } from './assembly-forest';
import {
  evaluateTrack,
  motionStudyDrivers,
  motionStudyValues
} from './assembly-kinematics';
import {
  assemblyLoopClosureGaps,
  LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD,
  LOOP_CLOSURE_LINEAR_TOLERANCE_MM,
  solveAssemblyLoops,
  type AssemblyLoopBlockReport,
  type AssemblyLoopDiagnostic
} from './assembly-loop-solver';

/**
 * AS09 slice 4: motion studies of closed loops. A study keys one motion
 * of a loop, its driver; every other joint of the loop follows closure.
 * The loop's pose at study time `t` is found by continuing from the saved
 * pose along the keyed path, through fixed checkpoints: every key time of
 * the driver's track and {@link LOOP_STUDY_CHECKPOINTS} even steps of the
 * study. The pose at `t` continues from the last checkpoint before `t`,
 * and each checkpoint from the one before it, so a scrub, a playback
 * frame and an export of the same time agree, whatever order the times
 * are asked in (frame drops, scrubbing back, ping-pong, a save and reopen).
 * Checkpoints are only memoized: the result never depends on the cache.
 * See docs/plans/assembly-closed-loop-solving.md, "Modes, drivers and
 * rollback".
 */

/** Even checkpoints across a study, beyond its driver's key times. */
export const LOOP_STUDY_CHECKPOINTS = 120;

/**
 * Continuation steps from one checkpoint to the next (10° or 0.25
 * characteristic lengths each): a checkpoint step past that is a stop
 * (`loop:budget`), never a jump to another assembly mode.
 */
export const LOOP_STUDY_STEPS = 64;

export interface AssemblyLoopStudyContext {
  /** Millimetres per document length unit (1 for mm documents). */
  millimetresPerUnit: number;
  staleComponents?: ReadonlySet<string>;
  /**
   * Parts whose body cannot be known where the loops are checked (a part
   * pinned to another configuration row, which only a build of that row
   * resolves). A loop the solver declines through one is not judged open
   * or closed there (#2892): it may not be a loop at all. Loops the solver
   * drives are unaffected.
   */
  unresolvedComponents?: ReadonlySet<string>;
}

/** Whether a declined loop passes through a part the context cannot resolve. */
function throughUnresolved(
  set: AssemblySet,
  report: AssemblyLoopBlockReport,
  context: AssemblyLoopStudyContext
): boolean {
  const unresolved = context.unresolvedComponents;
  if (!unresolved || unresolved.size === 0) return false;
  return report.joints.some((id) => {
    const joint = set.joints.find((j) => j.id === id);
    return (
      !!joint &&
      (unresolved.has(joint.parent.componentId) ||
        unresolved.has(joint.child.componentId))
    );
  });
}

/** A loop the study could not follow to `t`: shown at its last closed pose. */
export interface AssemblyLoopStudyStop {
  /** The study time the loop stopped at or before. */
  atS: number;
  diagnostic: AssemblyLoopDiagnostic;
}

export interface AssemblyLoopStudyFrame {
  /** Every joint's values: the study's, with its loops closed. */
  values: Map<string, number[]>;
  /** The motions the study drives (track order), as {@link motionStudyDrivers}. */
  drivers: AssemblyCouplingEnd[];
  /** Loops held at their last closed pose, in block order. */
  stops: AssemblyLoopStudyStop[];
}

type Values = Map<string, number[]>;

/**
 * A checkpoint: the loop closed there, or stopped at or before it. A stop
 * with `values` null has no closed pose to hold (the saved pose does not
 * close): the loop keeps the study's own values, as before loops were
 * solved, and the stop is still listed.
 */
type Checkpoint =
  | { values: Values; stop: null }
  | { values: Values | null; stop: AssemblyLoopStudyStop };

interface Chain {
  block: AssemblyLoopBlock;
  track: AssemblyTrack;
  times: number[];
  /**
   * The saved pose with the loop closed at its driver's saved value, once
   * computed: where the keyed path starts.
   */
  seed?: Checkpoint;
  /** Checkpoints computed so far, in time order. */
  checkpoints: Checkpoint[];
  /** The solver does not drive this loop: the study's own values stand. */
  unsupported: boolean;
}

interface CacheEntry {
  set: AssemblySet;
  millimetresPerUnit: number;
  stale: string;
  chains: Chain[];
}

const cache = new WeakMap<AssemblyMotionStudy, CacheEntry>();

/** Whether a motion is one the block moves: a joint on it, or a coupled follower motion. */
export function assemblyLoopBlockMoves(
  block: AssemblyLoopBlock,
  motion: AssemblyCouplingEnd
): boolean {
  return (
    block.joints.includes(motion.jointId) ||
    block.followerMotions.some(
      (m) => m.jointId === motion.jointId && m.dof === motion.dof
    )
  );
}

/**
 * The study's tracks that drive each loop block, by block: a block whose
 * motions carry more than one track is listed with all of them (a study
 * keys one motion of a loop; two would be competing targets).
 */
export function assemblyLoopStudyTracks(
  set: AssemblySet,
  study: Pick<AssemblyMotionStudy, 'tracks'>,
  staleComponents?: ReadonlySet<string>
): { block: AssemblyLoopBlock; tracks: AssemblyTrack[] }[] {
  const forest = assemblyJointForest(set, staleComponents);
  const out: { block: AssemblyLoopBlock; tracks: AssemblyTrack[] }[] = [];
  for (const block of forest.blocks) {
    const tracks = study.tracks.filter((track) =>
      assemblyLoopBlockMoves(block, track)
    );
    if (tracks.length > 0) out.push({ block, tracks });
  }
  return out;
}

/**
 * The loop blocks the solver drives (any but `loop:unsupported`), closed
 * or not, at the saved values: the loops a study keys on one motion. Other
 * blocks keep the behaviour they had before loops were solved.
 */
export function assemblyDrivenLoopBlocks(
  set: AssemblySet,
  context: AssemblyLoopStudyContext
): AssemblyLoopBlock[] {
  const forest = assemblyJointForest(set, context.staleComponents);
  if (forest.blocks.length === 0) return [];
  const result = solveAssemblyLoops(set, {
    millimetresPerUnit: context.millimetresPerUnit,
    maxIterations: 0,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {})
  });
  const key = (closures: readonly string[]) => closures.join('\n');
  const driven = new Set(
    result.blocks
      .filter((report) => report.diagnostic?.code !== 'loop:unsupported')
      .map((report) => key(report.closures))
  );
  return forest.blocks.filter((block) => driven.has(key(block.closures)));
}

/**
 * Whether a closure gap, measured in full 3D through the tree solve
 * (`assemblyLoopClosureGaps`), is past the tolerance the solver accepts a
 * closed loop within.
 */
function gapOpen(
  gap: { linear: number; angular: number },
  millimetresPerUnit: number
): boolean {
  // Not `>`: a gap that is not a number is not taken as closed.
  return !(
    gap.linear <= LOOP_CLOSURE_LINEAR_TOLERANCE_MM / millimetresPerUnit &&
    gap.angular <= LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD
  );
}

/**
 * Whether a loop block's report describes an open loop (AS09). A loop the
 * solver drives is open when it does not close. A loop it declines
 * (`loop:unsupported`: spatial, ground-induced, joint kinds outside the
 * planar envelope, a follower coupled to two loops) is never solved, so it
 * is open only when its closing joints do not line up at the values the
 * report measured: its full-3D closure gap is past the solver's own
 * tolerance (#2892). A declined loop built closed, or moved only as a
 * whole, is not open.
 */
export function assemblyLoopReportOpen(
  report: AssemblyLoopBlockReport,
  millimetresPerUnit: number
): boolean {
  if (report.closed) return false;
  if (report.diagnostic?.code !== 'loop:unsupported') return true;
  return gapOpen(
    { linear: report.linearResidual, angular: report.angularResidual },
    millimetresPerUnit
  );
}

/**
 * The loops the solver declines (`loop:unsupported`) at the saved values,
 * in block order: their reports name their joints and say why they are
 * not solved.
 */
export function assemblyDeclinedLoops(
  set: AssemblySet,
  context: AssemblyLoopStudyContext
): AssemblyLoopBlockReport[] {
  if (assemblyJointForest(set, context.staleComponents).blocks.length === 0)
    return [];
  return solveAssemblyLoops(set, {
    millimetresPerUnit: context.millimetresPerUnit,
    maxIterations: 0,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {})
  }).blocks.filter(
    (report) =>
      report.diagnostic?.code === 'loop:unsupported' &&
      !throughUnresolved(set, report, context)
  );
}

/**
 * Whether a loop's closing joints do not line up at `values`, posed with
 * `drivers` as the tree solve poses them (#2892): the check a loop the
 * solver declines gets at a pose it did not measure, such as a sweep's
 * position or a study's frame.
 */
export function assemblyLoopOpenAt(
  set: AssemblySet,
  closures: readonly string[],
  values: ReadonlyMap<string, readonly number[]>,
  context: AssemblyLoopStudyContext,
  drivers?: readonly AssemblyCouplingEnd[]
): boolean {
  for (const gap of assemblyLoopClosureGaps(
    set,
    values,
    closures,
    context.staleComponents,
    drivers
  ).values())
    if (gapOpen(gap, context.millimetresPerUnit)) return true;
  return false;
}

/**
 * The loops that are open at `values` (default the saved values), checked
 * without corrector iterations, as Assemble shows them: poses an export,
 * an interference check or a saved position must not describe (AS09
 * slice 4). A loop the solver drives is open when it does not close; a
 * loop it declines (`loop:unsupported`) when its closing joints do not
 * line up ({@link assemblyLoopReportOpen}, #2892).
 */
export function assemblyOpenLoops(
  set: AssemblySet,
  context: AssemblyLoopStudyContext,
  values?: ReadonlyMap<string, readonly number[]>
): AssemblyLoopBlockReport[] {
  if (assemblyJointForest(set, context.staleComponents).blocks.length === 0)
    return [];
  const result = solveAssemblyLoops(set, {
    ...(values ? { values } : {}),
    millimetresPerUnit: context.millimetresPerUnit,
    maxIterations: 0,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {})
  });
  return result.blocks.filter(
    (report) =>
      assemblyLoopReportOpen(report, context.millimetresPerUnit) &&
      !(
        report.diagnostic?.code === 'loop:unsupported' &&
        throughUnresolved(set, report, context)
      )
  );
}

/**
 * One sentence saying that a loop is open, naming its joints, and why when
 * the solver says more than that it does not close.
 */
export function assemblyOpenLoopMessage(
  set: AssemblySet,
  report: AssemblyLoopBlockReport,
  /** Where it does not close: "as it stands", "at Lifted". */
  where = 'as it stands'
): string {
  const names = report.joints.map(
    (id) => set.joints.find((j) => j.id === id)?.name ?? id
  );
  const listed =
    names.length <= 1
      ? (names[0] ?? '')
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
  const why =
    report.diagnostic && report.diagnostic.code !== 'loop:no-closure'
      ? ` ${report.diagnostic.message}`
      : '';
  return `The loop of ${listed} does not close ${where}.${why}`;
}

/** The checkpoint times of a chain: 0, the track's key times and even steps. */
function checkpointTimes(track: AssemblyTrack, durationS: number): number[] {
  const times = new Set<number>([0]);
  for (const key of track.keys)
    if (key.t > 0 && key.t <= durationS) times.add(key.t);
  if (durationS > 0)
    for (let i = 1; i <= LOOP_STUDY_CHECKPOINTS; i += 1)
      times.add((durationS * i) / LOOP_STUDY_CHECKPOINTS);
  return [...times].sort((a, b) => a - b);
}

function entryFor(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  context: AssemblyLoopStudyContext
): CacheEntry {
  const stale = [...(context.staleComponents ?? [])].sort().join('\n');
  const cached = cache.get(study);
  if (
    cached &&
    cached.set === set &&
    cached.millimetresPerUnit === context.millimetresPerUnit &&
    cached.stale === stale
  )
    return cached;
  const chains: Chain[] = [];
  for (const { block, tracks } of assemblyLoopStudyTracks(
    set,
    study,
    context.staleComponents
  )) {
    const track = tracks[0];
    // Two tracks in one loop are competing targets: that loop is left to
    // the study's own values, as before loops were solved.
    if (tracks.length !== 1 || !track || track.keys.length === 0) continue;
    chains.push({
      block,
      track,
      times: checkpointTimes(track, study.durationS),
      checkpoints: [],
      unsupported: false
    });
  }
  const entry = {
    set,
    millimetresPerUnit: context.millimetresPerUnit,
    stale,
    chains
  };
  cache.set(study, entry);
  return entry;
}

/**
 * Continues `from` to the track's value at `t`. Null when the loop is not
 * one the solver drives (unsupported): it is then left to the study's
 * own values.
 */
function follow(
  set: AssemblySet,
  chain: Chain,
  from: Checkpoint,
  t: number,
  context: AssemblyLoopStudyContext
): Checkpoint | null {
  if (from.stop) return from;
  const result = solveAssemblyLoops(set, {
    values: from.values,
    driver: {
      jointId: chain.track.jointId,
      dof: chain.track.dof,
      value: evaluateTrack(chain.track, t)
    },
    millimetresPerUnit: context.millimetresPerUnit,
    maxSteps: LOOP_STUDY_STEPS,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {})
  });
  if (result.ok) return { values: result.values, stop: null };
  if (result.diagnostic.code === 'loop:unsupported') return null;
  return {
    values: result.reached ?? from.values,
    stop: { atS: t, diagnostic: result.diagnostic }
  };
}

/**
 * Where a chain starts: the saved pose with the loop closed at its
 * driver's saved value (a saved pose a rounding open is closed, not shown
 * open). A seed that does not close stops there, holding the closed pose
 * the solver reached, or, when it reached none, no pose of its own (see
 * {@link Checkpoint}). Null when unsupported.
 */
function seedOf(
  set: AssemblySet,
  chain: Chain,
  context: AssemblyLoopStudyContext
): Checkpoint | null {
  if (chain.seed) return chain.seed;
  const saved = new Map(set.joints.map((j) => [j.id, [...j.values]]));
  const result = solveAssemblyLoops(set, {
    values: saved,
    driver: {
      jointId: chain.track.jointId,
      dof: chain.track.dof,
      value: saved.get(chain.track.jointId)?.[chain.track.dof] ?? 0
    },
    millimetresPerUnit: context.millimetresPerUnit,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {})
  });
  if (!result.ok && result.diagnostic.code === 'loop:unsupported') return null;
  chain.seed = result.ok
    ? { values: result.values, stop: null }
    : {
        values: result.reached ?? null,
        stop: { atS: 0, diagnostic: result.diagnostic }
      };
  return chain.seed;
}

/**
 * The checkpoint a chain holds at index `index` (computed in order and
 * kept). `undefined` when the loop turned out unsupported.
 */
function checkpointAt(
  set: AssemblySet,
  chain: Chain,
  index: number,
  context: AssemblyLoopStudyContext
): Checkpoint | undefined {
  while (chain.checkpoints.length <= index) {
    const k = chain.checkpoints.length;
    const previous =
      k === 0 ? seedOf(set, chain, context) : chain.checkpoints[k - 1];
    const next =
      previous &&
      follow(set, chain, previous, chain.times[k] as number, context);
    if (!next) {
      chain.unsupported = true;
      return undefined;
    }
    chain.checkpoints.push(next);
  }
  return chain.checkpoints[index];
}

/**
 * The study's pose at `t` with its loops closed: each loop whose motions
 * carry exactly one track follows that track from the saved pose (see the
 * module note). A loop it cannot follow to `t` holds its last closed pose
 * and is listed in `stops`; a loop whose saved pose does not close has no
 * closed pose to hold, so it keeps the study's own values and is listed.
 * Loops the solver does not drive, and loops keyed on more than one
 * motion, keep the study's own values.
 */
export function assemblyLoopStudyFrame(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  t: number,
  context: AssemblyLoopStudyContext
): AssemblyLoopStudyFrame {
  const at = Math.min(study.durationS, Math.max(0, t));
  const values = motionStudyValues(set, study, at);
  const stops: AssemblyLoopStudyStop[] = [];
  const entry = entryFor(set, study, context);
  for (const chain of entry.chains) {
    if (chain.unsupported) continue;
    // The last checkpoint before `at` (the saved pose before the first).
    let index = -1;
    while (
      index + 1 < chain.times.length &&
      (chain.times[index + 1] as number) < at
    )
      index += 1;
    const from =
      index < 0
        ? seedOf(set, chain, context)
        : checkpointAt(set, chain, index, context);
    const reached = from ? follow(set, chain, from, at, context) : null;
    if (!reached) {
      chain.unsupported = true;
      continue;
    }
    if (reached.stop) stops.push(reached.stop);
    if (!reached.values) continue;
    // The loop's joints whole; a follower's coupled motion only.
    for (const id of chain.block.joints) {
      const own = reached.values.get(id);
      if (own) values.set(id, [...own]);
    }
    for (const m of chain.block.followerMotions) {
      const own = reached.values.get(m.jointId)?.[m.dof];
      const shown = values.get(m.jointId);
      if (own !== undefined && shown) shown[m.dof] = own;
    }
  }
  return { values, drivers: motionStudyDrivers(study), stops };
}
