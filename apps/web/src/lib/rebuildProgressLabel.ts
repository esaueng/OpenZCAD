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

export function rebuildProgressLabel(
  progress?: RebuildProgress
): string | null {
  if (!progress) return null;
  const count =
    progress.total > 0 ? ` (${progress.index}/${progress.total})` : '';
  const timing =
    progress.status === 'completed'
      ? ` completed in ${((progress.durationMs ?? 0) / 1000).toFixed(1)}s`
      : '';
  return `${REBUILD_PROGRESS_LABELS[progress.stage]}: ${progress.name}${count}${timing}`;
}
