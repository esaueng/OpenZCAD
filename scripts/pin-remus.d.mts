export function pinRemus<T extends { dependencies: Record<string, string> }>(
  manifest: T,
  sha: string
): T;

export function remusLockfileState(lockfile: string): {
  sha: string;
  version: string;
};

export function pinRemusLockfile(
  lockfile: string,
  sha: string,
  version: string
): string;
