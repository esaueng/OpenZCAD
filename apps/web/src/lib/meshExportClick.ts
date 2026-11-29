/**
 * #2080: the unit a mesh write uses is fixed when the user clicks, before
 * the export target solves. The dialog showed that unit, and any deviation
 * the user accepted was measured in it; a preference changed while a sketch
 * solve is pending must not write the file in a unit nobody checked. The
 * workspace's Export and Open in slicer handlers both run through here.
 */
import type { UnitSystem } from '@openzcad/shared';
import {
  clickedMeshExportUnits,
  type MeshToleranceOverrun
} from './meshTolerance';

/**
 * Starts a mesh export: the unit is read now, then `solve` runs, and
 * `write` gets the solved target with the unit read at the click.
 */
export function startMeshExportAtClick<Solved>(input: {
  overLimit: MeshToleranceOverrun | undefined;
  /** The export-unit preference as it reads at this moment. */
  preferredUnits(): UnitSystem;
  solve(): Promise<Solved>;
  write(solved: Solved, units: UnitSystem): unknown;
  fail(error: unknown): void;
}): Promise<void> {
  const units = clickedMeshExportUnits(input.overLimit, input.preferredUnits());
  return input.solve().then(
    (solved) => {
      input.write(solved, units);
    },
    (error: unknown) => input.fail(error)
  );
}

/**
 * An export job's `produce` for the slicer hand-off: the unit is read when
 * this is called (at the click), and used whenever the job later runs and
 * its target has solved.
 */
export function meshProducerAtClick<Solved, Options, Result>(input: {
  overLimit: MeshToleranceOverrun | undefined;
  preferredUnits(): UnitSystem;
  solve(): Promise<Solved>;
  write(solved: Solved, units: UnitSystem, options: Options): Promise<Result>;
}): (options: Options) => Promise<Result> {
  const units = clickedMeshExportUnits(input.overLimit, input.preferredUnits());
  return async (options) => input.write(await input.solve(), units, options);
}
