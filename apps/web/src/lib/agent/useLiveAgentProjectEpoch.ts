import { useEffect, useRef } from 'react';

/** Invalidates in-flight agent work on each project or encryption phase change. */
export function useLiveAgentProjectEpoch(
  projectId: string | null,
  encrypted: boolean,
  migrating: boolean
) {
  const epoch = useRef(0);
  useEffect(() => {
    epoch.current += 1;
  }, [projectId, encrypted, migrating]);
  return epoch;
}
