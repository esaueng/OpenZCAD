import { useEffect } from 'react';

/**
 * Lets go of the source files a shared link's session held
 * (`sharedSourceHold.ts`) when the workspace leaves that session, whichever
 * way it does: Home, a copy of its own, a restored backup, another link.
 */
export function useSharedSourceRelease(
  session: { releaseSources?: () => void } | null
): void {
  useEffect(() => session?.releaseSources, [session]);
}
