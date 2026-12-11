import type { HistoryReplayReason } from '@openzcad/kernel-adapter/exact';

/**
 * How the exact rebuild behind a one-off check (a direct edit's release
 * validation, a preflight) reached its result, in the face-drag trace's own
 * fields so a trace event spreads it unchanged: `detail` counts the history
 * features restored from a checkpoint, replayed and in all, and `message`
 * names why nothing was restored when the check replayed from the first
 * feature. Diagnostics only: a slow release names the path it took (W02).
 */
export interface ValidationRebuild {
  detail: { restored: number; replayed: number; total: number };
  message?: HistoryReplayReason;
}

/**
 * Keyed by the result object the worker hook hands its caller, so the stats
 * travel with that result and are dropped with it; undefined for a result
 * served from the worker's cache, which rebuilt nothing. A bare map, not
 * wrapped, because it sits on the entry chunk's release path.
 */
export const validationRebuilds = new WeakMap<
  object,
  ValidationRebuild | undefined
>();

/**
 * Records on a release's pending record how its check rebuilt, once: the
 * first check's, even one served from cache (undefined). A second route
 * (`offsetBeforeBlends`) runs after the first is refused, and when it is
 * refused too the first refusal is the one reported, with its own rebuild.
 */
export function noteValidationRebuild(
  pending: { rebuild?: ValidationRebuild },
  derived: object
): void {
  if (!('rebuild' in pending))
    pending.rebuild = validationRebuilds.get(derived);
}
