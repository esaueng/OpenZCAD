import {
  assemblyJointForest,
  solveAssemblyLoops,
  type AssemblyCouplingEnd,
  type AssemblyForestLink,
  type AssemblyJointForest,
  type AssemblyLoopBlock,
  type AssemblyLoopBlockReport,
  type AssemblyLoopDiagnostic,
  type AssemblySet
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

/** The loop block a joint's motion belongs to, or null. */
function blockOf(
  forest: AssemblyJointForest,
  jointId: string
): AssemblyLoopBlock | null {
  return forest.blocks.find((block) => block.joints.includes(jointId)) ?? null;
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
  const block = blockOf(forest, driver.jointId);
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
    for (const id of block.joints) {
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
 * Whether a drag on this joint has a fixed axis while its loop moves: the
 * joint hangs from a part that no motion of the loop carries. A follower
 * whose axis moves with the loop needs a point-target drag (a later
 * slice); its value can still be set by name.
 */
export function loopDragAnchored(
  set: AssemblySet,
  jointId: string,
  upstreamId: string,
  staleComponents?: ReadonlySet<string>
): boolean {
  const forest = assemblyJointForest(set, staleComponents);
  const block = blockOf(forest, jointId);
  if (!block) return true;
  const moving = new Set(
    block.joints.filter(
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
  return { solved, blocks: result.blocks };
}
