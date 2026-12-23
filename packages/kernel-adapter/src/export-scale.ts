/**
 * Tolerance stamps of a unit-scaled STEP export (#2307).
 *
 * An export to another unit scales the solids before a writer sees them
 * (`export-units.ts`). Remus scales every point, curve and surface, but each
 * vertex and edge keeps the tolerance it was stamped with as the same bare
 * number: `copyAndTransformSolid` carries no certificate through a pure
 * scale. A tolerance is a length, so after a ×1000 metre-to-millimetre scale
 * an edge whose end the kernel placed 1.26e-9 m off its vertex — well inside
 * its 1e-7 m stamp — reads as 1.26e-6 mm against a stamp still saying 1e-7,
 * and the writer refuses the body the kernel built.
 *
 * {@link writeRestatingStamps} writes such a file with the stamps restated in
 * the export unit. Only STEP does so: the uncertainty it declares covers
 * them. IGES states a fixed resolution and the mesh formats none, so they
 * take the plain copies, and any refusal, as they are.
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

/**
 * `write` of the arena document of solids scaled by `scale`. Only when it is
 * refused, and the scale enlarged the solids, is it written again with its
 * tolerance stamps restated in the scaled unit, which `write` is told: the
 * STEP writer declares the largest of its floor, every stamp and every gap
 * it measures, and those are then lengths in the file's unit. So every file
 * that wrote before is written the same, and where restating does not help
 * the original refusal stands.
 */
export function writeRestatingStamps<T>(
  arena: Uint8Array,
  scale: number,
  write: (arena: Uint8Array, restated: boolean) => T
): T {
  try {
    return write(arena, false);
  } catch (refusal) {
    // A shrinking scale shrinks every gap too, so the old stamps still hold.
    if (scale <= 1) throw refusal;
    try {
      return write(restateArenaTolerances(arena, scale), true);
    } catch {
      throw refusal;
    }
  }
}
