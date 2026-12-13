import type { TopologySelection } from '@openzcad/shared';

/**
 * Whether a pick adds its edge to the ones a fillet or chamfer holds, rather
 * than replacing them, without Shift.
 *
 * A finger (or a pencil) has no Shift key, so on a touch screen the only way
 * to give a fillet several edges was the viewer rail's Multi-select toggle,
 * which nothing near the fillet pointed to: each tap on another edge
 * replaced the first, and the edges were rounded one feature at a time.
 * While a fillet or chamfer holds edges of a body, a touch or pen tap on
 * another edge of that body now adds it, and a tap on a held edge drops it
 * (the additive pick toggles). A tap elsewhere (a face, another body, empty
 * space) still replaces or clears the selection, and a mouse still needs
 * Shift.
 */
export function tapAddsEdge(
  selection: TopologySelection | null,
  pointerType: string | undefined,
  held: { mode: string; edges?: readonly { bodyId: string }[] }
): boolean {
  if (pointerType !== 'touch' && pointerType !== 'pen') return false;
  if (selection?.kind !== 'edge') return false;
  if (held.mode !== 'edges' || !held.edges?.length) return false;
  return held.edges.every((edge) => edge.bodyId === selection.bodyId);
}
