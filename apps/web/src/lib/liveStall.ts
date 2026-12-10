import type { ProjectDocument } from '@openzcad/shared';
import { geometryContentKey } from '../worker/exactRebuildCache';

/**
 * #3000: what the geometry worker said will not be built without an edit or
 * a reload (`useGeometryWorker`'s `stall`). Without a project, no document
 * is: the worker is out of restarts.
 */
export interface LiveStall {
  projectId?: string;
  version?: number;
  /** Only that content's draft display is stalled, under any version. */
  contentKey?: string;
  reason: string;
}

/**
 * Why `document`'s pending model will never finish by itself, or null while
 * it can. Kept out of the hook, which the entry chunk carries: only what
 * waits for the model (Draw, loaded on its gesture) reads it.
 */
export function stalledFor(
  stall: LiveStall | null | undefined,
  document: ProjectDocument
): string | null {
  if (!stall) return null;
  if (stall.projectId === undefined) return stall.reason;
  if (stall.projectId !== document.projectId) return null;
  if (stall.contentKey !== undefined)
    return geometryContentKey(document) === stall.contentKey
      ? stall.reason
      : null;
  return stall.version === document.version ? stall.reason : null;
}
