import {
  assemblyLoopOpenAt,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * AS09 (#2898): why an export cannot place an assembly's parts, or null:
 * a loop is open at the saved values as the exact writer solves them, so
 * the file would describe it open, and the export is refused, whole, with
 * the message Assemble's own check gives (`exportLoopRefusal`).
 *
 * `stale` comes in as the parts the writer's solve leaves out for want of
 * a body (`exportAssemblyPlacements`) and leaves as exactly the parts it
 * leaves out, so the loops checked are the ones its placements pose. A part
 * pinned to another row is kept, as that row may build it, unless the
 * model shows no body for it and a clean build of its row shows none
 * either (`pinned`, #3045): Assemble leaves that part out of its solve,
 * and so does the writer. One whose body the model shows stays, as it
 * stays in Assemble's solve with its mesh hidden.
 *
 * A kept part that the file writes neither from its row nor from the
 * active build is not in the file (its row is not built here, or is out of
 * scope): a loop through it is open in the file only where a closing joint
 * between two parts the file may hold does not line up, posed as the
 * writer poses them.
 *
 * Kept in its own chunk: the loop solver it runs is not otherwise part of
 * the exact adapter, which loads this before an export build of an
 * assembly with joints (`loadExportLoopCheck`).
 */
export function exportOpenLoopRefusal(
  document: ProjectDocument,
  /** The bodies the file writes. */
  written: ReadonlySet<BodyId>,
  /** The body each part shows in the model, or null. */
  shown: ReadonlyMap<string, BodyId | null>,
  /**
   * Bodies written from a part's own row, by the part, with the parts that
   * draw nothing and stand for no shown body (`AssemblyRowDraw.leftOut`)
   * and the rows the export built.
   */
  rowSolids: ReadonlyMap<BodyId, { componentId: string }> & {
    pinned?: {
      leftOut: ReadonlySet<string>;
      rows: { built: ReadonlyMap<string, { standIn: boolean }> };
    };
  },
  stale: Set<string>
): string | null {
  const set = document.assembly!;
  const { pinned } = rowSolids;
  const fromRow = new Set<string>();
  for (const [bodyId, { componentId }] of rowSolids)
    if (written.has(bodyId)) fromRow.add(componentId);
  const absent = new Set<string>();
  for (const component of set.components)
    if (
      component.configurationId &&
      component.configurationId !== document.configurations?.activeRowId
    ) {
      // Only a clean build of its row says a part shows nothing: a
      // stand-in's may yet build it.
      if (
        pinned?.leftOut.has(component.id) &&
        pinned.rows.built.get(component.configurationId)?.standIn === false
      ) {
        stale.add(component.id);
        continue;
      }
      stale.delete(component.id);
      const bodyId = shown.get(component.id);
      if (!fromRow.has(component.id) && !(bodyId && written.has(bodyId)))
        absent.add(component.id);
    }
  const context = {
    millimetresPerUnit: millimetresPerUnit(document.units),
    staleComponents: stale
  };
  const joints = new Map(set.joints.map((joint) => [joint.id, joint]));
  const touches = (id: string) => {
    const joint = joints.get(id);
    return (
      !!joint &&
      (absent.has(joint.parent.componentId) ||
        absent.has(joint.child.componentId))
    );
  };
  for (const report of assemblyOpenLoops(set, context)) {
    if (
      report.joints.some(touches) &&
      !assemblyLoopOpenAt(
        set,
        report.closures.filter((id) => !touches(id)),
        new Map(),
        context
      )
    )
      continue;
    return `${assemblyOpenLoopMessage(set, report)} Close it in Assemble to export the assembly.`;
  }
  return null;
}
