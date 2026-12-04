import type { RebuildProgress } from '@openzcad/kernel-adapter/exact';

/**
 * What the status bar says for each stage of a rebuild in progress, ahead
 * of the step's name ("Measuring: Box 1 …"). Exported so a browser test can
 * wait until none is shown.
 */
export const REBUILD_PROGRESS_LABELS: Readonly<
  Record<RebuildProgress['stage'], string>
> = {
  sources: 'Loading sources',
  history: 'Building history',
  feature: 'Building',
  checkpoint: 'Saving rebuild checkpoint',
  measurement: 'Measuring'
};

/**
 * The status-bar line for a rebuild in progress. `elapsedMs` is the time
 * since the live document began rebuilding, so it is labelled as a total.
 * The step's own `durationMs` is not shown: a body's measurement completes
 * only after every later body's first pass, so it reads as a per-body time
 * when it is not one (large-step plan, cause 6).
 */
export function rebuildProgressLabel(
  progress?: RebuildProgress,
  elapsedMs?: number
): string | null {
  if (!progress) return null;
  const count =
    progress.total > 0 && progress.index > 0 && progress.index <= progress.total
      ? ` (${progress.index}/${progress.total})`
      : '';
  const done = progress.status === 'completed' ? ' done' : '';
  const total =
    elapsedMs !== undefined && Number.isFinite(elapsedMs) && elapsedMs >= 0
      ? ` · ${(elapsedMs / 1000).toFixed(1)}s total`
      : '';
  return `${REBUILD_PROGRESS_LABELS[progress.stage]}: ${progress.name}${count}${done}${total}`;
}

/**
 * The startup screen's line for the model build: the stage and how far
 * through it the worker is, or null when nothing more specific than
 * "Building the model" is known.
 */
export function startupProgressDetail(
  progress?: RebuildProgress
): string | null {
  if (!progress) return null;
  const { index, total } = progress;
  const counted = total > 0 && index > 0 && index <= total;
  switch (progress.stage) {
    case 'sources':
      return 'Loading imported files';
    case 'history':
      return 'Building history';
    case 'feature':
    case 'checkpoint':
      if (!counted) return 'Building history';
      return total === 1
        ? 'Building the feature'
        : `Building feature ${index} of ${total}`;
    case 'measurement':
      if (!counted) return 'Measuring bodies';
      return total === 1
        ? 'Measuring the body'
        : `Measuring body ${index} of ${total}`;
  }
}

/** Whole seconds, then minutes and seconds: "42 s", "1 min 5 s", "2 min". */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`;
}
