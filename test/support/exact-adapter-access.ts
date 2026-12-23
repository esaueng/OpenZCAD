/**
 * Test-support access to the exact adapter's live kernel state.
 *
 * The adapter keeps its history kernel and the exact solid handles of the
 * last complete sync private: product code never needs them, and a handle
 * read at the wrong moment points at a retired arena slot. Tools that hand a
 * body to the kernel team (`replay-project.ts`) do need them, right after a
 * sync, so this module is the one place that reads them.
 *
 * It lives under `test/` so no production bundle imports it, and it reads the
 * private members through TypeScript's bracket access, which is still type
 * checked: renaming or retyping `historyKernel`, `liveSession` or
 * `currentMassSnapshot` fails `pnpm typecheck` here instead of silently
 * returning undefined at run time.
 */

import { RemusKernelAdapter } from '@openzcad/kernel-adapter/exact';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import type { BodyId } from '@openzcad/shared';

import type { RemusKernel } from '../../packages/kernel-adapter/src/remus-runtime';

export interface LiveBodySolid {
  /** The history kernel holding the body; owned by the adapter. */
  kernel: RemusKernel;
  /** The body's exact solid handle in that kernel. */
  solid: number;
}

/**
 * The exact solid of `bodyId` as the adapter's most recent complete
 * `syncDocument` left it, or null when that sync published no single exact
 * solid for the body (a multi-solid pattern, a consumed or failed body).
 *
 * Valid only until the adapter's next history job: call it straight after
 * the sync whose body you mean, and never free or mutate the solid.
 */
export function liveBodySolid(
  adapter: ExactKernelAdapter,
  bodyId: BodyId
): LiveBodySolid | null {
  if (!(adapter instanceof RemusKernelAdapter)) {
    throw new Error('liveBodySolid needs the exact Remus kernel adapter.');
  }
  const kernel = adapter['historyKernel'];
  if (!kernel) return null;
  // The live session holds every body the build produced, however many
  // faces it has; the mass snapshot skips very large bodies, so it is only
  // the fallback for a sync that could not promote a live session.
  const live = adapter['liveSession'];
  if (live && live.kernel === kernel) {
    const solids = live.build.shapes.get(bodyId)?.solids;
    if (solids?.length === 1) return { kernel, solid: solids[0]! };
    if (solids) return null;
  }
  const solid = adapter['currentMassSnapshot']?.bodies.get(bodyId)?.solid;
  return solid === undefined ? null : { kernel, solid };
}

/**
 * The adapter's history kernel, which also runs the feature build in
 * progress: the kernel that owns the face and edge handles a build's
 * reference lookups return (`reference-recapture-slot.ts`). Null before the
 * first build. Read from it only; never free or mutate anything it holds.
 */
export function historyKernelOf(
  adapter: ExactKernelAdapter
): RemusKernel | null {
  if (!(adapter instanceof RemusKernelAdapter)) {
    throw new Error('historyKernelOf needs the exact Remus kernel adapter.');
  }
  return adapter['historyKernel'];
}
