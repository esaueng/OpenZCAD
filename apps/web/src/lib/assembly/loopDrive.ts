import {
  assemblyDeclinedLoops,
  assemblyDrivenLoopBlocks,
  assemblyJointForest,
  assemblyLoopOpenAt,
  assemblyLoopReportOpen,
  assemblyLoopStudyFrame,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  coupledJointValues,
  solveAssemblyLoops,
  type AssemblyCouplingEnd,
  type AssemblyForestLink,
  type AssemblyJointForest,
  type AssemblyLoopBlock,
  type AssemblyLoopBlockReport,
  type AssemblyLoopDiagnostic,
  type AssemblyMotionStudy,
  type AssemblySet,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * AS09 slice 3: driving a qualified closed loop from Assemble. A drag, a
 * slider or a typed value names one joint motion; when that motion is part
 * of a loop the shared solver can close, the whole loop moves with it.
 * See docs/plans/assembly-closed-loop-solving.md, "Modes, drivers and
 * rollback".
 *
 * The solved values of every joint in the loop go into the edit layer
 * together with the driver's, so the next sample of a gesture seeds from
 * the last accepted pose, a commit saves the whole loop as one undo step,
 * and Escape or undo discards it all. A refused request never shows a
 * wrong pose: a gesture (drag, slider) holds the farthest closed pose it
 * reached, a typed value changes nothing.
 */

/** How the value was given: a gesture stops softly, a typed value is all or nothing. */
export type LoopDriveMode = 'gesture' | 'typed';

/**
 * Continuation steps a typed value may take: enough for 640° or 16
 * characteristic lengths in one request (10° or 0.25 lengths per step).
 * A gesture keeps the solver's per-sample default.
 */
export const TYPED_LOOP_STEPS = 64;

export interface LoopDriveOutcome {
  /** The edit layer to show: last accepted values for every loop joint. */
  overrides: Map<string, number[]>;
  /** Why the loop stopped short or refused; null when it moved as asked. */
  notice: AssemblyLoopDiagnostic | null;
}

export interface LoopDriveContext {
  millimetresPerUnit: number;
  staleComponents?: ReadonlySet<string>;
}

/**
 * The document the Assemble viewport draws (`useAssemblyView`). It may
 * build parts the model's own document does not (a pinned configuration
 * row's), so a loop edit reads which parts are live from it.
 */
let shownDocument: ProjectDocument | null = null;
const shownDocumentListeners = new Set<() => void>();
export function showAssemblyDocument(document: ProjectDocument | null): void {
  if (shownDocument === document) return;
  shownDocument = document;
  for (const listener of [...shownDocumentListeners]) listener();
}
export function shownAssemblyDocument(): ProjectDocument | null {
  return shownDocument;
}
/**
 * Calls `listener` whenever the drawn document changes. The viewport
 * publishes it after it renders, so a reader of {@link loopStudyContext}
 * (which parts are live) subscribes here to see a part that was just built.
 */
export function subscribeShownAssemblyDocument(
  listener: () => void
): () => void {
  shownDocumentListeners.add(listener);
  return () => {
    shownDocumentListeners.delete(listener);
  };
}

/**
 * The loop block a joint motion belongs to, or null: a motion of a joint
 * on its cycles, or a motion its couplings tie to it (AS09 slice 4). A
 * follower's other motions belong to no block (or to another one).
 */
function blockOf(
  forest: AssemblyJointForest,
  motion: AssemblyCouplingEnd
): AssemblyLoopBlock | null {
  return (
    forest.blocks.find(
      (block) =>
        block.joints.includes(motion.jointId) ||
        block.followerMotions.some(
          (m) => m.jointId === motion.jointId && m.dof === motion.dof
        )
    ) ?? null
  );
}

/**
 * Drives `driver` to `value` through its loop, seeded from the saved
 * values under the edit layer. Null when the motion is in no loop, or in a
 * loop this slice does not solve: the caller then sets the value on its
 * own, as before (the loop keeps showing "not solved").
 */
export function driveLoop(
  set: AssemblySet,
  editOverrides: ReadonlyMap<string, readonly number[]>,
  driver: AssemblyCouplingEnd & { value: number },
  mode: LoopDriveMode,
  context: LoopDriveContext
): LoopDriveOutcome | null {
  const forest = assemblyJointForest(set, context.staleComponents);
  const block = blockOf(forest, driver);
  if (!block) return null;
  const seed = new Map<string, number[]>(
    set.joints.map((joint) => [
      joint.id,
      [...(editOverrides.get(joint.id) ?? joint.values)]
    ])
  );
  const result = solveAssemblyLoops(set, {
    values: seed,
    driver,
    millimetresPerUnit: context.millimetresPerUnit,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {}),
    ...(mode === 'typed' ? { maxSteps: TYPED_LOOP_STEPS } : {})
  });
  if (!result.ok && result.diagnostic.code === 'loop:unsupported') return null;
  const overrides = new Map<string, number[]>(
    [...editOverrides].map(([id, values]) => [id, [...values]])
  );
  const take = (values: ReadonlyMap<string, readonly number[]>) => {
    // The loop's joints and the joints coupled to them move together.
    for (const id of [...block.joints, ...block.followers]) {
      const own = values.get(id);
      if (own) overrides.set(id, [...own]);
    }
  };
  if (result.ok) {
    take(result.values);
    return { overrides, notice: null };
  }
  // A gesture holds the farthest closed pose; a typed value is refused.
  if (mode === 'gesture' && result.reached) take(result.reached);
  return { overrides, notice: result.diagnostic };
}

/**
 * The context motion studies solve loops in: the document the viewport
 * draws (registered by the workspace). Without one, millimetres and every
 * part built.
 */
let studyContext: (() => LoopDriveContext | null) | null = null;
export function registerLoopStudyContext(
  next: (() => LoopDriveContext | null) | null
): void {
  studyContext = next;
}
export function loopStudyContext(): LoopDriveContext {
  return studyContext?.() ?? { millimetresPerUnit: 1 };
}

/** The loops a study keys on one motion: those the solver drives. */
export function studyLoopBlocks(set: AssemblySet): AssemblyLoopBlock[] {
  return assemblyDrivenLoopBlocks(set, loopStudyContext());
}

/**
 * AS09 slice 4: why the shown pose cannot be saved as a position: a loop
 * is open at it (a loop the solver drives does not close, or one it
 * declines does not line up, #2892). Null when every loop is closed.
 *
 * With `values`, the values the position would store: a loop the solver
 * declines is also checked as applying them would leave it, settled
 * through the couplings ({@link applyPositionLoopRefusal}). A coupling
 * the shown pose does not apply (its lead on a part that is not built)
 * still settles them, so a position that closes as shown could otherwise
 * be saved and then never applied.
 */
export function savePositionLoopRefusal(
  set: AssemblySet,
  loops: LoopStatus,
  values?: Readonly<Record<string, readonly number[]>>
): string | null {
  const open = loops.blocks.find((report) =>
    assemblyLoopReportOpen(report, loops.millimetresPerUnit ?? 1)
  );
  if (open)
    return `${assemblyOpenLoopMessage(set, open)} Close it to save a position.`;
  if (!values) return null;
  const settled = coupledJointValues(
    set,
    new Map(Object.entries(values).map(([id, v]) => [id, [...v]]))
  );
  const declined = assemblyOpenLoops(set, loopStudyContext(), settled).find(
    (report) => report.diagnostic?.code === 'loop:unsupported'
  );
  return declined
    ? `${assemblyOpenLoopMessage(set, declined, 'once its couplings are applied')} Close it to save a position.`
    : null;
}

/**
 * AS09 slice 4: why a saved position cannot be applied: the values it
 * writes, settled through the couplings as applying it settles them, leave
 * a loop open (a loop the solver drives, or one it declines whose closing
 * joints do not line up, #2892). Applying is then refused whole. Null when
 * every loop is closed there.
 */
export function applyPositionLoopRefusal(
  set: AssemblySet,
  position: {
    name: string;
    values: Readonly<Record<string, readonly number[]>>;
  }
): string | null {
  const settled = coupledJointValues(
    set,
    new Map(Object.entries(position.values).map(([id, v]) => [id, [...v]]))
  );
  const open = assemblyOpenLoops(set, loopStudyContext(), settled)[0];
  return open
    ? `${assemblyOpenLoopMessage(set, open, `at ${position.name}`)} The position was not applied.`
    : null;
}

/**
 * #2892: why an edit of a study's keys cannot be made: with it, a loop the
 * solver declines is open at the time of a key the edit changed, where it
 * was closed before the edit. A declined loop is not solved, so a study
 * sets each keyed joint of it on its own; a key that opens such a loop
 * would make the study describe it open, as a saved position would.
 * `before` and `after` are the study without and with the edit. When the
 * edit adds, changes, moves or removes any key of the loop's motions
 * (matched by its motion, not by its track's place), the loop is checked
 * at every key time of its motions, before and after the edit. An edit at a time the study already showed the loop open there is
 * not refused, so a study made open before #2892 can be repaired one key
 * or track at a time. Null when no such key opens a loop.
 */
export function studyKeyLoopRefusal(
  set: AssemblySet,
  before: AssemblyMotionStudy,
  after: AssemblyMotionStudy
): string | null {
  const context = loopStudyContext();
  const declined = assemblyDeclinedLoops(set, context);
  if (declined.length === 0) return null;
  type Frame = ReturnType<typeof assemblyLoopStudyFrame>;
  const cache = new Map<AssemblyMotionStudy, Map<number, Frame>>();
  const frameAt = (study: AssemblyMotionStudy, t: number) => {
    let frames = cache.get(study);
    if (!frames) {
      frames = new Map();
      cache.set(study, frames);
    }
    let frame = frames.get(t);
    if (!frame) {
      frame = assemblyLoopStudyFrame(set, study, t, context);
      frames.set(t, frame);
    }
    return frame;
  };
  for (const report of declined) {
    const moves = (track: AssemblyMotionStudy['tracks'][number]) =>
      report.joints.includes(track.jointId) ||
      report.followerMotions.some(
        (m) => m.jointId === track.jointId && m.dof === track.dof
      );
    // How many of each key the loop's motions hold, by motion and key.
    const keys = (study: AssemblyMotionStudy) => {
      const out = new Map<string, { t: number; count: number }>();
      for (const track of study.tracks) {
        if (!moves(track)) continue;
        for (const key of track.keys) {
          const id = JSON.stringify([track.jointId, track.dof, key]);
          const seen = out.get(id);
          if (seen) seen.count += 1;
          else out.set(id, { t: key.t, count: 1 });
        }
      }
      return out;
    };
    const was = keys(before);
    const is = keys(after);
    const changed =
      [...is].some(([id, key]) => (was.get(id)?.count ?? 0) !== key.count) ||
      [...was].some(([id, key]) => (is.get(id)?.count ?? 0) !== key.count);
    if (!changed) continue;
    // Every key time of the loop's motions, before and after the edit: a
    // removed or changed track also changes the pose at the keys that
    // survive it. A time past the edited study's end (a key that
    // shortening its duration moved) is not in it: its frame there would
    // be the end's, compared with a different time before the edit. The
    // moved key is checked where it now is.
    const times = new Set<number>(
      [...was.values(), ...is.values()]
        .map((key) => key.t)
        .filter((t) => t <= after.durationS)
    );
    const openIn = (study: AssemblyMotionStudy, t: number) => {
      const frame = frameAt(study, t);
      return assemblyLoopOpenAt(
        set,
        report.closures,
        frame.values,
        context,
        frame.drivers
      );
    };
    for (const t of [...times].sort((a, b) => a - b))
      if (openIn(after, t) && !openIn(before, t))
        return `${assemblyOpenLoopMessage(set, report, `at ${Math.min(after.durationS, Math.max(0, t)).toFixed(2)} s`)} The animation was not changed.`;
  }
  return null;
}

/** A study's pose at one time, its loops closed (AS09 slice 4). */
export interface LoopStudyPose {
  overrides: Map<string, number[]>;
  drivers: AssemblyCouplingEnd[];
  /** A loop the study could not follow there: held at its last closed pose. */
  notice: AssemblyLoopDiagnostic | null;
}

/**
 * The pose a scrub, a playback frame and an export show at study time
 * `t`: each loop keyed on one of its motions follows it from the saved
 * pose along fixed checkpoints, so the same time always shows the same
 * pose (see `assemblyLoopStudyFrame`).
 */
export function loopStudyPose(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  t: number,
  context: LoopDriveContext = loopStudyContext()
): LoopStudyPose {
  const frame = assemblyLoopStudyFrame(set, study, t, context);
  const stop = frame.stops[0];
  return {
    overrides: frame.values,
    drivers: frame.drivers,
    notice: stop
      ? {
          ...stop.diagnostic,
          message: `The loop stops at ${stop.atS.toFixed(2)} s: ${stop.diagnostic.message}`
        }
      : null
  };
}

/**
 * #2909: why a study's frames at `times` cannot be shown as an export: a
 * loop the solver declines (`loop:unsupported`) does not line up at one of
 * them. Such a loop is not solved, so the study sets each keyed joint of it
 * on its own, and keys that each line up can still interpolate it open
 * between them. Checked as the interference sweep checks a study's
 * positions (`assemblyLoopOpenAt`, same tolerance), at the pose
 * {@link loopStudyPose} gives each time; names the loop and the first time
 * it opens. Null when every declined loop lines up at every time.
 * `declined` is the set's declined loops in `context`, when the caller
 * already has them (an export asks frame by frame).
 */
export function studyDeclinedLoopRefusal(
  set: AssemblySet,
  study: AssemblyMotionStudy,
  times: Iterable<number>,
  context: LoopDriveContext = loopStudyContext(),
  declined: readonly AssemblyLoopBlockReport[] = assemblyDeclinedLoops(
    set,
    context
  )
): string | null {
  if (declined.length === 0) return null;
  for (const t of times) {
    const frame = assemblyLoopStudyFrame(set, study, t, context);
    for (const report of declined)
      if (
        assemblyLoopOpenAt(
          set,
          report.closures,
          frame.values,
          context,
          frame.drivers
        )
      )
        return assemblyOpenLoopMessage(
          set,
          report,
          `at ${Math.min(study.durationS, Math.max(0, t)).toFixed(2)} s`
        );
  }
  return null;
}

/**
 * Whether a drag on this joint has a fixed axis while its loop moves: the
 * joint hangs from a part that no motion of the loop carries. A follower
 * whose axis moves with the loop needs a point-target drag (a later
 * slice); its value can still be set by name.
 */
export function loopDragAnchored(
  set: AssemblySet,
  jointId: string,
  upstreamId: string,
  loops: LoopStatus,
  staleComponents?: ReadonlySet<string>
): boolean {
  // A loop the solver declines (spatial, ground-induced, coupled through
  // a part that is not built) keeps the single-joint drag it had: the
  // motion is set on its own.
  if (!drivenBlock(loops, jointId)) return true;
  const forest = assemblyJointForest(set, staleComponents);
  // Every loop the joint is in or follows: its axis must stay still while
  // any of them moves.
  const blocks = forest.blocks.filter(
    (b) => b.joints.includes(jointId) || b.followers.includes(jointId)
  );
  if (blocks.length === 0) return true;
  const moving = new Set(
    blocks
      .flatMap((b) => [...b.joints, ...b.followers])
      .filter(
        (id) => (set.joints.find((j) => j.id === id)?.values.length ?? 0) > 0
      )
  );
  for (
    let link: AssemblyForestLink | undefined = forest.links.get(upstreamId);
    link;
    link = forest.links.get(link.upstreamId)
  )
    if (moving.has(link.jointId)) return false;
  return true;
}

/** What the view shows about loops at the current values. */
export interface LoopStatus {
  /** Closing joints of loops that are qualified and closed: shown solved. */
  solved: ReadonlySet<string>;
  /** Per loop block, in block order. */
  blocks: readonly AssemblyLoopBlockReport[];
  /**
   * Millimetres per document length unit the blocks were checked in, for
   * the closure tolerance of a loop the solver declines (default 1).
   */
  millimetresPerUnit?: number;
}

/**
 * The report of the loop a joint is in, or is coupled to, when the solver
 * drives that loop. With `dof`, only a loop that motion belongs to: a
 * follower's uncoupled motion belongs to none.
 */
export function drivenBlock(
  loops: LoopStatus,
  jointId: string,
  dof?: number
): AssemblyLoopBlockReport | null {
  return (
    loops.blocks.find(
      (report) =>
        (report.joints.includes(jointId) ||
          report.followerMotions.some(
            (m) => m.jointId === jointId && (dof === undefined || m.dof === dof)
          )) &&
        report.diagnostic?.code !== 'loop:unsupported'
    ) ?? null
  );
}

/**
 * The report of the loop a joint is in, or is coupled to, when the solver
 * declines that loop (`loop:unsupported`), as {@link drivenBlock} finds a
 * driven one.
 */
function declinedBlock(
  loops: LoopStatus,
  jointId: string,
  dof?: number
): AssemblyLoopBlockReport | null {
  return (
    loops.blocks.find(
      (report) =>
        (report.joints.includes(jointId) ||
          report.followerMotions.some(
            (m) => m.jointId === jointId && (dof === undefined || m.dof === dof)
          )) &&
        report.diagnostic?.code === 'loop:unsupported'
    ) ?? null
  );
}

/** What the joint panel says about a joint's loop, beyond "follows it". */
export interface LoopJointNote {
  /**
   * `locked`: the loop closes but cannot move (its inputs are disabled).
   * `open`: the loop does not close as it stands, or its coupled limits
   * leave it no position; the message says why, naming a limit or fixed
   * joint when freeing it would close it nearby. A loop the solver
   * declines is `open` when its closing joints do not line up (#2892).
   */
  kind: 'locked' | 'open';
  message: string;
  /** A problem to fix (a warning), rather than a note. */
  warning: boolean;
}

/**
 * The loop note for a joint at the shown values (AS09 slice 3,
 * docs/plans/assembly-closed-loop-solving.md, "Diagnostics and coupling"):
 * a closed loop with no mobility is solved and locked; a loop that does
 * not close says why, naming the limit or fixed joint in the way when
 * isolation shows it. Redundancy is not claimed: that needs a proof this
 * slice does not make. A loop the solver declines gets a note only when
 * its closing joints do not line up (#2892): that pose is not exported,
 * checked for interference or saved as a position.
 */
export function loopJointNote(
  loops: LoopStatus,
  jointId: string,
  dof?: number
): LoopJointNote | null {
  const report =
    drivenBlock(loops, jointId, dof) ?? declinedBlock(loops, jointId, dof);
  return report ? loopReportNote(report, loops.millimetresPerUnit ?? 1) : null;
}

/** The note of one loop, as `loopJointNote` shows it. */
function loopReportNote(
  report: AssemblyLoopBlockReport,
  millimetresPerUnit: number
): LoopJointNote | null {
  if (report.diagnostic?.code === 'loop:unsupported')
    return assemblyLoopReportOpen(report, millimetresPerUnit)
      ? {
          kind: 'open',
          message: `${report.diagnostic.message} Its parts do not line up as they stand.`,
          warning: true
        }
      : null;
  if (report.closed && report.mobility === 0)
    return {
      kind: 'locked',
      message: 'Locked: this loop closes, but nothing in it can move.',
      warning: false
    };
  if (
    !report.closed &&
    (report.diagnostic?.code === 'loop:over-constrained' ||
      report.diagnostic?.code === 'loop:no-closure' ||
      report.diagnostic?.code === 'coupling:limits')
  )
    return {
      kind: 'open',
      message: report.diagnostic.message,
      warning: true
    };
  return null;
}

/**
 * AS09 slice 4: the loops Assemble warns do not close as they stand, the
 * warning `loopJointNote` shows on each of their joints: loops the solver
 * drives that do not close, and loops it declines whose closing joints do
 * not line up (#2892). An export is refused while there is one
 * (`exportLoopRefusal`).
 */
export function openLoopWarnings(loops: LoopStatus): AssemblyLoopBlockReport[] {
  return loops.blocks.filter(
    (report) =>
      loopReportNote(report, loops.millimetresPerUnit ?? 1)?.kind === 'open'
  );
}

/**
 * Whether a joint is in a loop the solver drives: playing it alone (a
 * sweep, which sets that one motion) would open the loop, so it is moved
 * by hand until sweeps of loops land (slice 4).
 */
export function inDrivenLoop(
  set: AssemblySet,
  jointId: string,
  context: LoopDriveContext
): boolean {
  const values = new Map(set.joints.map((joint) => [joint.id, joint.values]));
  return drivenBlock(loopStatus(set, values, context), jointId) !== null;
}

const NO_LOOPS: LoopStatus = { solved: new Set(), blocks: [] };

/**
 * Checks every loop at the shown values without moving anything (no
 * corrector iterations): a loop counts as solved only when its values
 * already close it. Opening a legacy file never rewrites it; its loop
 * just stays "not solved" until it is driven.
 */
export function loopStatus(
  set: AssemblySet,
  values: ReadonlyMap<string, readonly number[]>,
  context: LoopDriveContext
): LoopStatus {
  const forest = assemblyJointForest(set, context.staleComponents);
  if (forest.blocks.length === 0) return NO_LOOPS;
  const result = solveAssemblyLoops(set, {
    values,
    millimetresPerUnit: context.millimetresPerUnit,
    maxIterations: 0,
    ...(context.staleComponents
      ? { staleComponents: context.staleComponents }
      : {})
  });
  const solved = new Set<string>();
  for (const report of result.blocks)
    if (report.closed) for (const id of report.closures) solved.add(id);
  return {
    solved,
    blocks: result.blocks,
    millimetresPerUnit: context.millimetresPerUnit
  };
}
