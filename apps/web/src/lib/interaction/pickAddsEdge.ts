import type { TopologySelection } from '@openzcad/shared';

/**
 * Whether a pick adds its edge to the ones a fillet or chamfer holds, rather
 * than replacing them, without Shift.
 *
 * Picking an edge arms its fillet (Direct manipulation), and a pick on a
 * second edge used to replace the first: a finger has no Shift, and on a
 * desktop Shift was easy to miss, so edges that meet were rounded one feature
 * at a time (and refused one after the other). While a fillet or chamfer
 * holds edges of a body, a tap or click on another edge of that body now
 * adds it, and one on a held edge drops it (the additive pick toggles). A
 * pick elsewhere (a face, another body, empty space) still replaces or
 * clears the selection, so a single other edge is a click on empty space (or
 * Esc) and then a click on it. A repeat click at one spot that steps to the
 * edge behind ("select other") replaces as it always has.
 */
export function pickAddsEdge(
  selection: TopologySelection | null,
  pointer: { pointerType?: string; selectsOther?: boolean } | undefined,
  held: { mode: string; edges?: readonly { bodyId: string }[] }
): boolean {
  const pointerType = pointer?.pointerType;
  if (pointer?.selectsOther) return false;
  if (
    pointerType !== 'touch' &&
    pointerType !== 'pen' &&
    pointerType !== 'mouse'
  )
    return false;
  if (selection?.kind !== 'edge') return false;
  if (held.mode !== 'edges' || !held.edges?.length) return false;
  return held.edges.every((edge) => edge.bodyId === selection.bodyId);
}
