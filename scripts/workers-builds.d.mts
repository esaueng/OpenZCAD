export interface WatchPathRules {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export const BUILD_WATCH_PATHS: WatchPathRules;
export const WATCH_PATH_BYPASS: Readonly<{ maxFiles: number; maxCommits: number }>;
export const PREVIEW_TRAILER: 'Preview';

export function matchesWatchPath(rule: string, path: string): boolean;
export function pathTriggersBuild(path: string, rules?: WatchPathRules): boolean;
export function pushTriggersBuild(
  files: readonly string[],
  options?: { commits?: number; rules?: WatchPathRules }
): boolean;
export function previewRequested(trailerValues: readonly string[]): boolean;
export function runPreviewGate(
  /** Exactly one element: the command, run through the shell as written. */
  command: readonly string[],
  options?: {
    cwd?: string;
    env?: Record<string, string | undefined>;
    log?: Pick<Console, 'log'>;
  }
): number;
