import type { ProjectDocument } from '@openzcad/shared';
import { geometryContentKey } from '../worker/exactRebuildCache';

/**
 * #3000: the geometry worker's last word on what will not be built without
 * an edit or a reload (`useGeometryWorker`'s `stall`, a `live-stalled`
 * message as it came). Without a project, no document is: the worker is out
 * of restarts.
 */
export interface LiveStall {
  projectId?: string;
  version?: number;
  /** The broadcast it was said of (the hook's `liveSequence` then). */
  liveSequence?: number;
  /** Only that content's draft display is stalled, under any version. */
  contentKey?: string;
  /** Empty: the worker took the stall back (it runs the model again). */
  reason: string;
}

/**
 * Why `document`'s pending model will never finish by itself, or null while
 * it can: a stall said of a broadcast before the last one posted
 * (`liveSequence`), or taken back, reads as none. Kept out of the hook,
 * which the entry chunk carries: only what waits for the model (Draw,
 * loaded on its gesture) reads it.
 */
export function stalledFor(
  stall: LiveStall | null | undefined,
  liveSequence: number,
  document: ProjectDocument
): string | null {
  if (!stall?.reason || (stall.liveSequence ?? 0) !== liveSequence) return null;
  if (stall.projectId === undefined) return stall.reason;
  if (stall.projectId !== document.projectId) return null;
  if (stall.contentKey !== undefined)
    return geometryContentKey(document) === stall.contentKey
      ? stall.reason
      : null;
  return stall.version === document.version ? stall.reason : null;
}
