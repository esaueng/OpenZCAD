/**
 * What the status line says when a sketch session ends with Finish Sketch
 * (#2471). A sketch edit whose downstream rebuild fails is refused and the
 * previous model stays; History files it as "Edit not saved". Finishing
 * that sketch afterwards must not read as a completion: the status says the
 * sketch closed without that edit, with the same reason History gives.
 */

import type { SketchSolveStatus } from '../../components/SketchToolRail';
import { errorMessage } from '../errors';
import { FeatureBuildError } from '../featureValidation';

/** The last edit of a sketch session that was refused (rolled back). */
export interface SketchEditRefusalRecord {
  /** The sketch session it was refused in (`sketchSessionGenerationRef`). */
  generation: number;
  /**
   * The sketch opening it was refused in (`sketchEntryRef`). Leaving the
   * sketch for another and opening it again keeps the session, so a refusal
   * from an earlier opening must not describe this one.
   */
  entry: number;
  /** The sketch the edit was to; moving to another keeps the session. */
  sketchId: string;
  projectId: string;
  /** The document version the refusal left in place. */
  version: number;
  /** The reason, as History's "Edit not saved" card shows it. */
  message: string;
}

export interface SketchFinishStatus {
  text: string;
  /** True when the status carries a refused edit forward. */
  refusal: boolean;
}

/**
 * The refusal describes this Finish only when it was an edit to the sketch
 * being finished, in this session, and the document is still the one it
 * left: the same project at the same version. A later edit that saved (any
 * saved change moves the version, so Finish then falls back to "finished"),
 * another sketch opened in between, an earlier opening of this sketch, or
 * an earlier session says nothing about this Finish.
 */
export function currentSketchRefusal(
  record: SketchEditRefusalRecord | null,
  finishing: {
    generation: number;
    entry: number;
    sketchId: string | null | undefined;
    document: { projectId: string; version: number } | null | undefined;
  }
): SketchEditRefusalRecord | null {
  const { generation, entry, sketchId, document } = finishing;
  if (!record || !document || !sketchId) return null;
  return record.generation === generation &&
    record.entry === entry &&
    record.sketchId === sketchId &&
    record.projectId === document.projectId &&
    record.version === document.version
    ? record
    : null;
}

export function sketchFinishStatus(
  sketchName: string | null,
  refusal: SketchEditRefusalRecord | null
): SketchFinishStatus {
  if (!refusal) {
    return {
      text: sketchName ? `${sketchName} finished.` : 'Sketch closed.',
      refusal: false
    };
  }
  const closed = `${sketchName ?? 'Sketch'} closed · edit not saved`;
  const reason = refusal.message.trim();
  if (!reason) return { text: `${closed}.`, refusal: true };
  const sentence = /[.!?]$/.test(reason) ? reason : `${reason}.`;
  return { text: `${closed}: ${sentence}`, refusal: true };
}

/**
 * The sketch badge a failed solve-then-commit edit leaves (#2160), or
 * `undefined` to keep the one showing. A `FeatureBuildError` is a dependent
 * feature refusing the rebuild after the solver succeeded: the edit was not
 * saved, so the committed sketch and its constraint status stand, and the
 * refusal names that feature (History files it as "Edit not saved"). A
 * `SketchRebuildError` is the commit of a solved edit failing for another
 * reason (#3193). Any other error is the solve's own failure.
 */
export function sketchEditFailureBadge(
  error: unknown
): SketchSolveStatus | undefined {
  return error instanceof FeatureBuildError ||
    error instanceof SketchRebuildError
    ? undefined
    : { label: 'Solve failed', tone: 'warn' };
}

/**
 * The commit of a solved sketch edit failed for a reason other than a
 * dependent feature's refusal: a geometry worker crash, a rejected rebuild
 * (#3193). The solve succeeded and nothing was saved, so this is no
 * constraint problem.
 */
export class SketchRebuildError extends Error {}

/**
 * Runs the commit of a solved sketch edit, so a failure there reads as the
 * rebuild failure it is rather than a solve failure (#3193). A
 * `FeatureBuildError` passes through unchanged (#2160).
 */
export function commitSolvedSketchEdit<T>(commit: Promise<T>): Promise<T> {
  return commit.catch((error: unknown) => {
    throw error instanceof FeatureBuildError
      ? error
      : new SketchRebuildError(
          `The sketch solved, but the model could not rebuild, so the edit was not saved: ${errorMessage(error, 'unknown error.')}`,
          { cause: error }
        );
  });
}

/** An armed relation or modify tool and the picks it has collected. */
interface ArmedPicks {
  kind: string;
  picks: readonly unknown[];
}

/** What the user had going in the open sketch when they clicked Finish. */
export interface SketchWorkSnapshot {
  tool: string;
  drawing: boolean;
  pendingConstraint: ArmedPicks | null;
  pendingEdit: ArmedPicks | null;
  keypad: unknown;
  drawQueue: unknown;
  /**
   * Presses in the viewport so far. A gesture already underway keeps its
   * picks in the viewer (a three-point circle's second point), so a press
   * is the only sign of it here.
   */
  viewportPresses: number;
}

/**
 * True when the user started new work in the sketch while Finish waited for
 * an edit to settle: a gesture begun, another drawing tool, relation, modify
 * tool or value entry armed, a pick made, a press in the viewport, or an
 * entity placed. That work
 * supersedes the pending Finish, which must not close the sketch under it
 * (review of #2934). What a settling edit does on its own only puts things
 * down (back to Select, a tool re-armed with no picks, a value entry
 * closed), and does not count.
 */
export function startedSketchWork(
  atClick: SketchWorkSnapshot,
  now: SketchWorkSnapshot
): boolean {
  const pickedNew = (before: ArmedPicks | null, after: ArmedPicks | null) =>
    after !== null &&
    (before === null || after.kind !== before.kind
      ? true
      : after.picks.length > 0 &&
        (after.picks.length !== before.picks.length ||
          after.picks.some((pick, index) => pick !== before.picks[index])));
  return (
    (now.drawing && !atClick.drawing) ||
    (now.tool !== 'select' && now.tool !== atClick.tool) ||
    pickedNew(atClick.pendingConstraint, now.pendingConstraint) ||
    pickedNew(atClick.pendingEdit, now.pendingEdit) ||
    (now.keypad !== null &&
      now.keypad !== undefined &&
      now.keypad !== atClick.keypad) ||
    now.drawQueue !== atClick.drawQueue ||
    now.viewportPresses !== atClick.viewportPresses
  );
}
