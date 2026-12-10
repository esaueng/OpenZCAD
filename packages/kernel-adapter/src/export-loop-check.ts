import {
  assemblyLoopOpenAt,
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  type AssemblySet,
  type UnitSystem
} from '@openzcad/shared';

/**
 * AS09 (#2898): why an export cannot place an assembly's parts, or null:
 * a loop is open at the saved values as the exact writer solves them,
 * `staleComponents` being exactly the parts its solve leaves out
 * (`exportAssemblyPlacements`), so the loops are the ones its placements
 * pose. The file would describe that loop open, so the export is refused,
 * whole, with the message Assemble's own check gives (`exportLoopRefusal`).
 *
 * `absent` are parts the solve keeps that the file does not hold (a part
 * pinned to another row that is not written from it, whose row is not
 * built here and may build nothing for it). A loop through one of them is
 * open in the file only where a closing joint between two parts the file
 * may hold does not line up, posed as the writer poses them.
 *
 * Kept in its own chunk: the loop solver it runs is not otherwise part of
 * the exact adapter, which loads this before an export build of an
 * assembly with joints (`loadExportLoopCheck`).
 */
export function exportOpenLoopRefusal(
  set: AssemblySet,
  units: UnitSystem,
  staleComponents: ReadonlySet<string>,
  absent: ReadonlySet<string> = new Set()
): string | null {
  const context = {
    millimetresPerUnit: millimetresPerUnit(units),
    staleComponents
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
