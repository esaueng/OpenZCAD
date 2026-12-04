export interface WatchPathRules {
  readonly include: readonly string[];
  readonly exclude: readonly string[];
}

export const BUILD_WATCH_PATHS: WatchPathRules;
export const WATCH_PATH_BYPASS: Readonly<{
  maxFiles: number;
  maxCommits: number;
}>;

export function matchesWatchPath(rule: string, path: string): boolean;
export function pathTriggersBuild(
  path: string,
  rules?: WatchPathRules
): boolean;
export function pushTriggersBuild(
  files: readonly string[],
  options?: { commits?: number; rules?: WatchPathRules }
): boolean;
