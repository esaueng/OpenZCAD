import {
  assemblyComponentBodies,
  getParameterHiddenBodyIds,
  isLiveAssemblyBody,
  staleAssemblyComponents
} from '@openzcad/document-core';
import {
  assemblyJointForest,
  assemblyLoopClosureGaps,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD,
  LOOP_CLOSURE_LINEAR_TOLERANCE_MM,
  millimetresPerUnit,
  type AssemblySet,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';

const REFUSED = 'Close it in Assemble to export the assembly.';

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
 * another configuration row counting as built (and its body as a part's,
 * whatever this row shows of it). An export of another configuration row
 * (`rowId`) builds parts this thread cannot see, so which loops it keeps
 * and which of them the solver drives is unknown here: every closing joint
 * must then close, every part built, and any loop that does not is refused.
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
  const activeRowId = document.configurations?.activeRowId;
  const otherRow = typeof rowId === 'string' && rowId !== activeRowId;
  const hidden = otherRow ? null : getParameterHiddenBodyIds(document);
  const shown = assemblyComponentBodies(document, (bodyId) =>
    hidden ? isLiveAssemblyBody(document, bodyId) && !hidden.has(bodyId) : true
  );
  if (bodyIds.length > 0) {
    const placed = new Set(shown.values());
    const built = assemblyComponentBodies(document);
    for (const component of set.components)
      if (
        component.configurationId &&
        component.configurationId !== activeRowId
      )
        placed.add(built.get(component.id) ?? component.bodyId);
    if (!bodyIds.some((bodyId) => placed.has(bodyId))) return null;
  }
  const mm = millimetresPerUnit(document.units);
  if (otherRow) return openClosureRefusal(set, mm);
  const stale = staleAssemblyComponents(shown);
  for (const component of set.components)
    if (component.configurationId && component.configurationId !== activeRowId)
      stale.delete(component.id);
  const open = assemblyOpenLoops(set, {
    millimetresPerUnit: mm,
    staleComponents: stale
  })[0];
  return open ? `${assemblyOpenLoopMessage(set, open)} ${REFUSED}` : null;
}

/**
 * Every part built: the first closing joint that does not close at the
 * stored values, as a refusal. Joints that all close with every part built
 * still close for any subset of the parts, so whatever another row keeps
 * is closed.
 */
function openClosureRefusal(set: AssemblySet, mm: number): string | null {
  const closures = assemblyJointForest(set).closures.map((c) => c.jointId);
  if (closures.length === 0) return null;
  const values = new Map(set.joints.map((j) => [j.id, j.values] as const));
  const gaps = assemblyLoopClosureGaps(set, values, closures);
  for (const id of closures) {
    const gap = gaps.get(id);
    if (
      gap &&
      gap.linear * mm <= LOOP_CLOSURE_LINEAR_TOLERANCE_MM &&
      gap.angular <= LOOP_CLOSURE_ANGULAR_TOLERANCE_RAD
    )
      continue;
    const name = set.joints.find((j) => j.id === id)?.name ?? id;
    return `The loop closed by ${name} does not close as it stands. ${REFUSED}`;
  }
  return null;
}
