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
 * stamped vertex and edge tolerance multiplied by `scale`, clamped to
 * {@link MAX_ARENA_ENTITY_TOLERANCE}. An edge with no stamp is left without
 * one: the kernel then takes its vertices' tolerances, which are restated.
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
    entity.tolerance = Math.min(
      entity.tolerance * scale * (1 + ROUNDING_HEADROOM),
      MAX_ARENA_ENTITY_TOLERANCE
    );
  };
  document.vertices?.forEach(restate);
  document.edges?.forEach(restate);
  return new TextEncoder().encode(JSON.stringify(document));
}

/**
 * Copies of `solids` scaled uniformly by `scale`, in order, with their
 * tolerance stamps restated in the scaled unit when the scale enlarges them.
 * The copies are new kernel solids; the caller retires them like any other.
 */
export function scaleExportSolids(
  kernel: RemusKernel,
  solids: readonly number[],
  scale: number
): number[] {
  const copies = solids.map((solid) =>
    kernel.copyAndTransformSolid(solid, uniformScaleMatrix(scale))
  );
  if (scale <= 1 || copies.length === 0) return copies;
  const restated = [
    ...kernel.deserializeSolids(
      restateArenaTolerances(
        kernel.serializeSolids(new Uint32Array(copies)),
        scale
      )
    )
  ];
  if (restated.length !== copies.length) {
    throw new Error(
      `Restating ${copies.length} scaled export solids returned ${restated.length}.`
    );
  }
  return restated;
}
