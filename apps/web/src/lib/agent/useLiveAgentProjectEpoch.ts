import { useEffect, useRef } from 'react';

export const LIVE_AGENT_PROJECT_EPOCH_CHANGED =
  'openzcad:live-agent-project-epoch-changed';

/** Invalidates in-flight agent work on each project or encryption phase change. */
export function useLiveAgentProjectEpoch(
  projectId: string | null,
  encrypted: boolean,
  migrating: boolean
) {
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current += 1;
    window.dispatchEvent(new Event(LIVE_AGENT_PROJECT_EPOCH_CHANGED));
  }, [projectId, encrypted, migrating]);
  return epoch;
}
