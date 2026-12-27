import type {
  DerivedState,
  FeatureWarning,
  ProjectDocument
} from '@openzcad/shared';

/**
 * WS3 harvest: notices a kernel refusal that a candidate rebuild introduced
 * and keeps the most recent one in memory, so the user can explicitly save a
 * reproduction of it.
 *
 * Nothing here leaves the page. The capture is session memory, replaced by
 * the next refusal, and no part of it is counted or sent to analytics.
 */
export interface RefusalCapture {
  /** The candidate document whose rebuild refused (contains the feature). */
  document: ProjectDocument;
  warning: FeatureWarning;
}

export function isRefusingWarning(warning: FeatureWarning): boolean {
  return warning.kind === 'build-failed' || warning.kind === 'refusal';
}

/**
 * Refusals in `derived` that the baseline (the build on screen) did not
 * already have. A feature that was failing before this candidate is not a
 * new refusal, and saving it would not describe this edit.
 */
export function newRefusingWarnings(
  derived: Pick<DerivedState, 'featureWarnings'>,
  baseline: readonly FeatureWarning[]
): FeatureWarning[] {
  const known = new Set(
    baseline.filter(isRefusingWarning).map((warning) => warning.featureId)
  );
  return (derived.featureWarnings ?? []).filter(
    (warning) => isRefusingWarning(warning) && !known.has(warning.featureId)
  );
}

export interface RefusalHarvesterOptions {
  /** Called with each new capture, for a surface offering to save it. */
  onCapture?(capture: RefusalCapture): void;
  /** Called when the held capture is dropped. */
  onClear?(): void;
}

export interface RefusalHarvester {
  /**
   * Look at one candidate rebuild. Returns the capture when it introduced a
   * refusal. A rebuild that introduced none drops the held capture: the
   * latest attempt did not refuse, so a refusal still on screen is not the
   * one this would save, and offering it would mislabel the file.
   */
  observe(
    candidate: ProjectDocument,
    derived: DerivedState,
    baseline: { featureWarnings: readonly FeatureWarning[] }
  ): RefusalCapture | null;
  latest(): RefusalCapture | null;
  /** Drops the held capture (a commit or project switch moved on from it). */
  clear(): void;
}

export function createRefusalHarvester(
  options: RefusalHarvesterOptions = {}
): RefusalHarvester {
  let latest: RefusalCapture | null = null;
  const drop = () => {
    if (latest === null) return;
    latest = null;
    options.onClear?.();
  };
  return {
    observe(candidate, derived, baseline) {
      const fresh = newRefusingWarnings(derived, baseline.featureWarnings);
      const warning = fresh[0];
      if (!warning) {
        drop();
        return null;
      }
      const capture: RefusalCapture = { document: candidate, warning };
      latest = capture;
      options.onCapture?.(capture);
      return capture;
    },
    latest: () => latest,
    clear: drop
  };
}
