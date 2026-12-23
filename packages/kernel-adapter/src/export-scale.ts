import type { RemusKernel } from './remus-runtime';
import { uniformScaleMatrix } from './exact-math';

/**
 * Unit-scaled export copies (#2307).
 *
 * An export to another unit scales the solids before a writer sees them
 * (`export-units.ts`). Remus scales every point, curve and surface, but each
 * vertex and edge keeps the tolerance it was stamped with as the same bare
 * number: `copyAndTransformSolid` carries no certificate through a pure
 * scale. A tolerance is a length, so after a ×1000 metre-to-millimetre scale
 * an edge whose end the kernel placed 1.26e-9 m off its vertex — well inside
 * its 1e-7 m stamp — reads as 1.26e-6 mm against a stamp still saying 1e-7,
 * and every writer's arena gate refuses the body the kernel built.
 *
 * {@link restateArenaTolerances} restates those stamps in the export unit,
 * exactly as `declareStepLengthUnit` restates the file's uncertainty. Only an
 * enlarging scale needs it: a shrinking one shrinks every residual with the
 * geometry, so the old stamps still hold. Geometry is never touched.
 *
 * The STEP writer declares the largest of its floor, every stamp and every
 * gap it measures as the file's uncertainty, so a restated stamp changes that
 * number. {@link scaleExportBodies} therefore restates only when the plain
 * scaled copies would be refused: every export that wrote before writes the
 * same file, and one that was refused declares the uncertainty its model was
 * actually built to. Where no file could say so, the refusal stands.
 */

/** Remus's default linear tolerance, in model units. */
const KERNEL_LINEAR_TOLERANCE = 1e-7;

/**
 * The largest tolerance an arena may stamp on a vertex or edge: Remus's
 * `DEFAULT_MAX_ENTITY_TOLERANCE`, `1000.0 * Tolerance::new().linear`, written
 * as the same product so the two round alike. The largest unit scale, metres
 * to millimetres, takes a default stamp exactly to it.
 */
export const MAX_ARENA_ENTITY_TOLERANCE = 1000 * KERNEL_LINEAR_TOLERANCE;

/**
 * Headroom on each restated stamp, relative to the stamp: the scaled edge is
 * evaluated from independently rounded points, so its residual can land a few
 * ulps above the exact product. Remus carries a certificate through a rigid
 * motion with the same bound (1e-8 of the tolerance), small enough that it
 * cannot hide a real gap.
 */
const ROUNDING_HEADROOM = 1e-8;

interface ArenaEntity {
  tolerance?: number | null;
}

interface ArenaDocument {
  vertices?: ArenaEntity[];
  edges?: ArenaEntity[];
}

/**
 * The arena document `arena` (JSON bytes from `serializeSolids`) with every
 * stamped vertex and edge tolerance multiplied by `scale`. An edge with no
 * stamp is left without one: the kernel then takes its vertices' tolerances,
 * which are restated. Throws on a stamp that passes
 * {@link MAX_ARENA_ENTITY_TOLERANCE} in the scaled unit: cut down to it, the
 * file would declare less than the model was built to. Only the rounding
 * headroom is cut.
 */
export function restateArenaTolerances(
  arena: Uint8Array,
  scale: number
): Uint8Array {
  if (!Number.isFinite(scale) || scale <= 0) {
    throw new Error('An export scale must be a positive number.');
  }
  const document = JSON.parse(new TextDecoder().decode(arena)) as ArenaDocument;
  const restate = (entity: ArenaEntity) => {
    if (typeof entity.tolerance !== 'number') return;
    const stamp = entity.tolerance * scale;
    if (stamp > MAX_ARENA_ENTITY_TOLERANCE) {
      throw new Error('A scaled tolerance exceeds the kernel maximum.');
    }
    entity.tolerance = Math.min(
      stamp * (1 + ROUNDING_HEADROOM),
      MAX_ARENA_ENTITY_TOLERANCE
    );
  };
  document.vertices?.forEach(restate);
  document.edges?.forEach(restate);
  return new TextEncoder().encode(JSON.stringify(document));
}

/** The export solids of one body. */
export interface ExportBodySolids<Id> {
  bodyId: Id;
  solids: number[];
  /**
   * #2307: set when the solids' tolerance stamps were restated in the export
   * unit, to the refusal the plain scaled copies met. The uncertainty the
   * STEP writer takes from restated solids is in file units; a writer that
   * cannot declare one reports this refusal instead.
   */
  restatedAfter?: Error;
}

/**
 * Copies of each body's solids scaled uniformly by `scale`, in order. When an
 * enlarging scale leaves a copy the arena gate refuses, every copy is
 * re-made with its tolerance stamps restated in the scaled unit and marked
 * so. If they cannot be restated, or are refused too, the plain copies are
 * returned and the writers treat them exactly as before. The copies are new
 * kernel solids; the caller retires them like any other.
 */
export function scaleExportBodies<Id>(
  kernel: RemusKernel,
  bodies: readonly { bodyId: Id; solids: readonly number[] }[],
  scale: number
): ExportBodySolids<Id>[] {
  const copies = bodies.map(({ bodyId, solids }) => ({
    bodyId,
    solids: solids.map((solid) =>
      kernel.copyAndTransformSolid(solid, uniformScaleMatrix(scale))
    )
  }));
  const all = copies.flatMap(({ solids }) => solids);
  if (scale <= 1 || all.length === 0) return copies;
  const arena = kernel.serializeSolids(new Uint32Array(all));
  const refusal = arenaRefusal(kernel, arena);
  if (!refusal) return copies;
  let restated: number[];
  try {
    restated = [
      ...kernel.deserializeSolids(restateArenaTolerances(arena, scale))
    ];
  } catch {
    return copies;
  }
  if (restated.length !== all.length) return copies;
  let next = 0;
  return copies.map(({ bodyId, solids }) => ({
    bodyId,
    solids: solids.map(() => restated[next++]!),
    restatedAfter: refusal
  }));
}

/**
 * Why `arena` does not load, or null when it does: the same parse every
 * writer runs first. The probe's solids are scratch the caller's checkpoint
 * restore retires.
 */
function arenaRefusal(kernel: RemusKernel, arena: Uint8Array): Error | null {
  try {
    kernel.deserializeSolids(arena);
    return null;
  } catch (error) {
    return error as Error;
  }
}
