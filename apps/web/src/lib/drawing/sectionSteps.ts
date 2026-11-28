import {
  MODEL_LENGTH_TOLERANCE,
  type DrawingSectionStep
} from '@openzcad/shared';

/**
 * D03: where Add step puts a new step: half-way from the last step (or the
 * line's start) to the end of the source's run, rounded to `decimals` of
 * the stored unit when that still lands strictly between them, and exactly
 * half-way when rounding would land on either end. Null when there is no
 * room left past the last step (it sits at or beyond the end, or so close
 * that half-way is no distinct position), so no step is ever generated on
 * top of another.
 */
export function nextSectionStepAt(
  steps: readonly DrawingSectionStep[],
  bounds: readonly [number, number],
  decimals: number
): number | null {
  const [low, high] = bounds;
  const from = steps.at(-1)?.at ?? low;
  const middle = (from + high) / 2;
  if (!(middle > from && middle < high)) return null;
  const factor = 10 ** decimals;
  const rounded = Math.round(middle * factor) / factor;
  return rounded > from && rounded < high ? rounded : middle;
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
