import { useCallback, useSyncExternalStore } from 'react';
import {
  COMPACT_SIZE_CLASS_QUERY,
  currentLayoutPreference,
  resolveWorkspaceShell,
  subscribeLayoutPreference,
  writeLayoutPreference,
  type LayoutPreference,
  type WorkspaceShell
} from '../lib/layoutPreference';
import { useMediaQuery } from './useMediaQuery';

/** This device's layout preference, kept current across tabs. */
export function useLayoutPreference(): [
  LayoutPreference,
  (preference: LayoutPreference) => void
] {
  const preference = useSyncExternalStore(
    subscribeLayoutPreference,
    () => currentLayoutPreference(),
    () => 'automatic' as const
  );
  const set = useCallback((next: LayoutPreference) => {
    writeLayoutPreference(next);
  }, []);
  return [preference, set];
}

/**
 * Room for the tablet frame (tools in a rail, panels at the side); a smaller
 * window under the Tablet layout falls back to the phone's.
 */
export const TABLET_FRAME_QUERY = '(min-width: 600px) and (min-height: 600px)';

/** Which touch frame is on screen, or null for the regular workspace. */
export function useTouchFrame(): 'phone' | 'tablet' | null {
  const { preference, shell } = useWorkspaceShell();
  const roomy = useMediaQuery(TABLET_FRAME_QUERY);
  if (shell !== 'compact') return null;
  return preference === 'tablet' && roomy ? 'tablet' : 'phone';
}

/**
 * The workspace frame in force: re-rendered when the preference or the
 * window's size class changes.
 */
export function useWorkspaceShell(): {
  preference: LayoutPreference;
  compactClass: boolean;
  shell: WorkspaceShell;
} {
  const [preference] = useLayoutPreference();
  const compactClass = useMediaQuery(COMPACT_SIZE_CLASS_QUERY);
  return {
    preference,
    compactClass,
    shell: resolveWorkspaceShell(preference, compactClass)
  };
}
