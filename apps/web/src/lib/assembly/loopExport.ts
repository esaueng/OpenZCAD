import {
  assemblyComponentBodies,
  bodySourceMap,
  getParameterHiddenBodyIds,
  isLiveAssemblyBody,
  staleAssemblyComponents
} from '@openzcad/document-core';
import {
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * AS09 slice 4: why an export cannot place the assembly's parts, or null.
 * An export writes each part a body shows at its solved pose from the
 * stored joint values (AS04). A loop Assemble shows as not closing in the
 * active configuration has no assembled pose, so the file would describe
 * it open: the export is refused instead, whole, with the message Assemble
 * gives. A loop the solver does not drive is exported as before.
 *
 * The check reads the state Assemble shows (owner decision, option A): the
 * parts whose body is built and not consumed, as the document's
 * representations hold them, less the parts the export leaves out (a part
 * a parameter hides, unless it is pinned to another configuration row,
 * whose row supplies it). It does not guess at the parts the exact writer's
 * own build holds: where that differs from what Assemble shows, the export
 * writes what it wrote before loops were solved, as `main` does (#2898).
 * An export of another configuration row is not checked here (#2897).
 *
 * Only an export that may write a part is refused: `bodyIds` empty means
 * every shown body, and a body a part's body was made into (here or in a
 * row the part is pinned to) may stand for that part.
 * Kept out of the exact kernel's chunks: the geometry worker client asks
 * this, from its own lazy chunk, before it sends the export.
 */
export function exportLoopRefusal(
  document: ProjectDocument,
  bodyIds: readonly BodyId[],
  rowId?: string | null
): string | null {
  const set = document.assembly;
  if (!set || set.components.length === 0 || set.joints.length === 0)
    return null;
  const table = document.configurations;
  const activeRowId = table?.activeRowId;
  // Another row as the writer takes one: a row of the table that is not
  // the active one. Any other id exports the active row.
  if (
    typeof rowId === 'string' &&
    rowId !== activeRowId &&
    table?.rows.some((entry) => entry.id === rowId)
  )
    return null;
  if (bodyIds.length > 0) {
    const parts = new Set<BodyId>(set.components.map((c) => c.bodyId));
    const sources = bodySourceMap(document);
    const ofPart = (bodyId: BodyId): boolean => {
      const seen = new Set<BodyId>();
      for (let at: BodyId | null = bodyId; at && !seen.has(at);) {
        if (parts.has(at)) return true;
        seen.add(at);
        at = sources.get(at) ?? null;
      }
      return false;
    };
    if (!bodyIds.some(ofPart)) return null;
  }
  const live = (bodyId: BodyId) => isLiveAssemblyBody(document, bodyId);
  const hidden = getParameterHiddenBodyIds(document);
  // Stale as Assemble shows the parts, and stale where the export leaves a
  // hidden part out, unless another row supplies it.
  const stale = staleAssemblyComponents(
    assemblyComponentBodies(document, live)
  );
  const left = staleAssemblyComponents(
    assemblyComponentBodies(
      document,
      (bodyId) => live(bodyId) && !hidden.has(bodyId)
    )
  );
  for (const component of set.components)
    if (
      left.has(component.id) &&
      !(component.configurationId && component.configurationId !== activeRowId)
    )
      stale.add(component.id);
  const open = assemblyOpenLoops(set, {
    millimetresPerUnit: millimetresPerUnit(document.units),
    staleComponents: stale
  })[0];
  return open
    ? `${assemblyOpenLoopMessage(set, open)} Close it in Assemble to export the assembly.`
    : null;
}
