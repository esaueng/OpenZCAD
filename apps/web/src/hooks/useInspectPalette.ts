import { useCallback, useMemo, useSyncExternalStore } from 'react';
import {
  DEFAULT_INSPECT_PALETTE,
  readInspectPalette,
  readToolNames,
  subscribeInspectPalette,
  writeInspectPalette,
  writeToolNames,
  type InspectPaletteFrame,
  type InspectPalettePlacement,
  type ToolNamesMode
} from '../lib/inspectPalette';

/** This device's palette placement for `frame`, kept current across tabs. */
export function useInspectPalettePlacement(
  frame: InspectPaletteFrame
): [InspectPalettePlacement, (next: InspectPalettePlacement) => void] {
  // A snapshot must be stable between renders: compare by value.
  const key = useSyncExternalStore(
    subscribeInspectPalette,
    () => JSON.stringify(readInspectPalette(frame)),
    () => JSON.stringify(DEFAULT_INSPECT_PALETTE[frame])
  );
  const placement = useMemo(
    () => JSON.parse(key) as InspectPalettePlacement,
    [key]
  );
  const set = useCallback(
    (next: InspectPalettePlacement) => {
      writeInspectPalette(frame, next);
    },
    [frame]
  );
  return [placement, set];
}

/** Whether tool names show on demand or always, on this device. */
export function useToolNamesMode(): [
  ToolNamesMode,
  (mode: ToolNamesMode) => void
] {
  const mode = useSyncExternalStore(
    subscribeInspectPalette,
    () => readToolNames(),
    () => 'on-demand' as const
  );
  const set = useCallback((next: ToolNamesMode) => {
    writeToolNames(next);
  }, []);
  return [mode, set];
}
