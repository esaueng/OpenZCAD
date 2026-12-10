import {
  assemblyOpenLoopMessage,
  assemblyOpenLoops,
  millimetresPerUnit,
  type AssemblySet,
  type UnitSystem
} from '@openzcad/shared';

/**
 * AS09 (#2898): why an export cannot place an assembly's parts, or null:
 * a loop is open at the saved values among the parts the exact writer
 * places, `staleComponents` being the parts it solves without
 * (`exportAssemblyPlacements`). The file would describe that loop open, so
 * the export is refused, whole, with the message Assemble's own check
 * gives (`exportLoopRefusal`).
 *
 * Kept in its own chunk: the loop solver it runs is not otherwise part of
 * the exact adapter, which loads this before an export build of an
 * assembly with joints (`loadExportLoopCheck`).
 */
export function exportOpenLoopRefusal(
  set: AssemblySet,
  units: UnitSystem,
  staleComponents: ReadonlySet<string>
): string | null {
  const open = assemblyOpenLoops(set, {
    millimetresPerUnit: millimetresPerUnit(units),
    staleComponents
  })[0];
  return open
    ? `${assemblyOpenLoopMessage(set, open)} Close it in Assemble to export the assembly.`
    : null;
}
