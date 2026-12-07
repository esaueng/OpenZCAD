import {
  assemblyComponentBodies,
  bodySourceMap,
  getParameterHiddenBodyIds,
  isLiveAssemblyBody,
  staleAssemblyComponents
} from '@openzcad/document-core';
import {
  assemblyJointForest,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  ownEntry,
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
 * An export of another configuration row (`rowId` naming a row of the
 * table other than the active one) writes that whole row,
 * whatever bodies are asked for, and builds parts this thread cannot see:
 * which loops it keeps, and whether they close, is unknown here. An
 * assembly with any loop is refused there, to be exported with that row
 * active, where its loops are checked (#2897).
 *
 * Otherwise only an export that may write a part is refused: `bodyIds`
 * empty means every shown body, and a body a part's body was made into
 * (here or in a row the part is pinned to) may stand for that part. The
 * writer places the parts its own build holds, which this thread knows only
 * from the document's representations, and those may be of another row or
 * an older build. So the loops are checked with each of three candidate
 * part sets, none of which is known to be the writer's: the parts Assemble
 * shows (built, not consumed, not hidden by a parameter); every part a
 * parameter does not hide and the document does not show consumed, built
 * or not; and every part a parameter does not hide. A part pinned to
 * another configuration row counts as built in each. An open loop in any
 * refuses the export: a set can only add refusals. The writer's own set
 * may still be none of these (#2898).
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
  // Another row exactly as the writer takes one: a row of the table that is
  // not the active one. Any other id exports the active row.
  const row =
    typeof rowId === 'string' && rowId !== activeRowId
      ? table?.rows.find((entry) => entry.id === rowId)
      : undefined;
  if (row) {
    const closure = assemblyJointForest(set).closures[0];
    if (!closure) return null;
    const name =
      set.joints.find((j) => j.id === closure.jointId)?.name ?? closure.jointId;
    return `The loop closed by ${name} is checked only in the active configuration. Make ${row.name} active to export it.`;
  }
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
  const hidden = getParameterHiddenBodyIds(document);
  const openWith = (isLive: (bodyId: BodyId) => boolean) => {
    const stale = staleAssemblyComponents(
      assemblyComponentBodies(document, isLive)
    );
    for (const component of set.components)
      if (
        component.configurationId &&
        component.configurationId !== activeRowId
      )
        stale.delete(component.id);
    return assemblyOpenLoops(set, {
      millimetresPerUnit: millimetresPerUnit(document.units),
      staleComponents: stale
    })[0];
  };
  const consumed = (bodyId: BodyId) =>
    ownEntry(document.derived.bodyRepresentations, bodyId)?.consumed === true;
  const open =
    openWith(
      (bodyId) => isLiveAssemblyBody(document, bodyId) && !hidden.has(bodyId)
    ) ??
    openWith((bodyId) => !hidden.has(bodyId) && !consumed(bodyId)) ??
    openWith((bodyId) => !hidden.has(bodyId));
  return open
    ? `${assemblyOpenLoopMessage(set, open)} Close it in Assemble to export the assembly.`
    : null;
}
