import {
  assemblyComponentBodies,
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
 * stored joint values (AS04). A loop the solver drives that does not close
 * at those values has no assembled pose, so the file would describe an
 * open loop: the export is refused instead, whole. A loop the solver does
 * not drive is exported as before.
 *
 * Only an export that writes a body some part shows is refused: `bodyIds`
 * empty means every shown body. Parts are resolved as the export resolves
 * them: built, not consumed and not hidden by a parameter, a part pinned to
 * another configuration row counting as built. An export of another
 * configuration row (`rowId`) builds parts this thread cannot see, so every
 * part counts as built there: a loop is refused rather than written open.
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
  const otherRow =
    typeof rowId === 'string' && rowId !== document.configurations?.activeRowId;
  const hidden = otherRow ? null : getParameterHiddenBodyIds(document);
  const shown = assemblyComponentBodies(document, (bodyId) =>
    hidden ? isLiveAssemblyBody(document, bodyId) && !hidden.has(bodyId) : true
  );
  if (bodyIds.length > 0) {
    const placed = new Set(shown.values());
    if (!bodyIds.some((bodyId) => placed.has(bodyId))) return null;
  }
  const stale = staleAssemblyComponents(shown);
  for (const component of set.components)
    if (
      component.configurationId &&
      component.configurationId !== document.configurations?.activeRowId
    )
      stale.delete(component.id);
  const open = assemblyOpenLoops(set, {
    millimetresPerUnit: millimetresPerUnit(document.units),
    staleComponents: stale
  })[0];
  return open
    ? `${assemblyOpenLoopMessage(set, open)} Close it in Assemble to export the assembly.`
    : null;
}
