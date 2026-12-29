import { preloadSharedImportSources } from './exactSourceResolver';
import { fetchSharedProject } from './projectShareClient';

type SharedProject = NonNullable<
  Awaited<ReturnType<typeof fetchSharedProject>>
>;

/**
 * Load and verify shared import sources only when a visitor opens a link.
 * `releaseSources` ends the hold on them, for the caller to call on leaving.
 */
export async function loadSharedProject(
  token: string,
  isCurrent: () => boolean,
  navigation?: AbortSignal
): Promise<(SharedProject & { releaseSources?: () => void }) | null> {
  const shared = await fetchSharedProject(token);
  if (!shared || !isCurrent()) return null;
  const releaseSources = await preloadSharedImportSources(
    shared.document,
    token,
    fetch,
    isCurrent,
    navigation
  );
  if (!isCurrent() || navigation?.aborted) {
    await releaseSources();
    return null;
  }
  return {
    ...shared,
    releaseSources: () => {
      void releaseSources();
    }
  };
}
