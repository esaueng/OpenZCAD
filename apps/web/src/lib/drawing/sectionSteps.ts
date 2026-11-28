import {
  MODEL_LENGTH_TOLERANCE,
  type DrawingSectionStep
} from '@openzcad/shared';

/**
 * D03: where Add step puts a new step: half-way from the last step (or the
 * line's start) to the end of the source's run, rounded to `decimals` of
 * the stored unit when that still lands more than
 * {@link MODEL_LENGTH_TOLERANCE} from either, and exactly half-way when
 * rounding would not. Null when there is no room left past the last step
 * (it sits at or beyond the end, or so close that half-way is within the
 * tolerance of it, the spacing {@link sectionStepPositionError} asks of two
 * steps), so no step is ever generated on top of another.
 */
export function nextSectionStepAt(
  steps: readonly DrawingSectionStep[],
  bounds: readonly [number, number],
  decimals: number
): number | null {
  const [low, high] = bounds;
  const from = steps.at(-1)?.at ?? low;
  const apart = (at: number) =>
    at - from > MODEL_LENGTH_TOLERANCE && high - at > MODEL_LENGTH_TOLERANCE;
  const middle = (from + high) / 2;
  if (!apart(middle)) return null;
  const factor = 10 ** decimals;
  const rounded = Math.round(middle * factor) / factor;
  return apart(rounded) ? rounded : middle;
}

/**
 * Why step `index` cannot move to `at`, or null when it can: every step
 * needs its own position along the line (the document refuses two at one,
 * and two within {@link MODEL_LENGTH_TOLERANCE} are one position).
 */
export function sectionStepPositionError(
  steps: readonly DrawingSectionStep[],
  index: number,
  at: number,
  format: (value: number) => string
): string | null {
  const other = steps.findIndex(
    (step, i) => i !== index && Math.abs(step.at - at) <= MODEL_LENGTH_TOLERANCE
  );
  return other < 0
    ? null
    : `Each step needs its own position along the line: step ${other + 1} is already at ${format(at)}.`;
}

/** A section's steps, each with the id the properties panel knows it by. */
export interface SectionStepIds {
  steps: readonly DrawingSectionStep[];
  ids: readonly string[];
}

/**
 * D03: the ids `steps` are known by in the properties panel, carried over
 * from the steps it last showed (`previous`), so a step's fields stay its
 * own however the list changes (the document stores steps by position
 * only). A step is the one it was when it is the same object, or else has
 * the same position and depth (no two steps share a position); the steps
 * left over on each side, when as many, are the ones an edit changed, in
 * order (a position or depth typed, a units change); any other step is new.
 * So an undo or a redo that removes a step takes its id away, and the steps
 * after it keep theirs.
 */
export function sectionStepIds(
  previous: SectionStepIds | null,
  steps: readonly DrawingSectionStep[],
  newId: () => string
): SectionStepIds {
  if (previous?.steps === steps) return previous;
  const before = previous?.steps ?? [];
  const ids: (string | null)[] = steps.map(() => null);
  const taken = before.map(() => false);
  const match = (
    same: (a: DrawingSectionStep, b: DrawingSectionStep) => boolean
  ) =>
    steps.forEach((step, index) => {
      if (ids[index] !== null) return;
      const at = before.findIndex((old, i) => !taken[i] && same(old, step));
      if (at < 0) return;
      taken[at] = true;
      ids[index] = previous!.ids[at]!;
    });
  match((a, b) => a === b);
  match((a, b) => a.at === b.at && a.depth === b.depth);
  const left = before.flatMap((_, i) => (taken[i] ? [] : [i]));
  const open = ids.flatMap((id, i) => (id === null ? [i] : []));
  if (left.length === open.length)
    open.forEach((index, k) => (ids[index] = previous!.ids[left[k]!]!));
  return { steps, ids: ids.map((id) => id ?? newId()) };
}
