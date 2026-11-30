import type { ProjectDocument } from '@openzcad/shared';
import { documentForConfiguration } from './configurations';

/**
 * F06 (#2464): the one build of a configuration row beside the active one.
 * Assemble's viewport, a STEP, IGES or mesh export's pinned-row guard and
 * an interference check all read a part pinned to another row from this,
 * so none of them can show, write or check a row the others would build
 * otherwise.
 *
 * A row is built in three steps, in this order:
 *
 * 1. The row is applied to the document (`documentForConfiguration`).
 * 2. The sketches its parameter values drive are solved again (`solve`).
 *    A document stores each sketch's solved coordinates for its active
 *    row, and a rebuild extrudes from them: without this step a sketch
 *    dimensioned by a row's value is built at the active row's size.
 * 3. That document is built (`build`).
 *
 * A row that cannot be applied, a sketch that does not settle and a build
 * that throws all throw here, with the reason. That is a failed row for
 * every caller, and each falls back the same way: the row is left out, so
 * its part is pending (`assemblyRowDrawnParts`), drawn and exported as the
 * model has it, and unknown to an interference check. A build that lands
 * with a failed feature, or that waited on a font or a source, is a
 * stand-in (`standIn`): drawn, and never taken as the row's finished
 * geometry.
 */
export interface ConfigurationRowBuildSteps<Built> {
  /**
   * Stores in `row` (the row applied to `source`) the solved geometry of
   * each sketch the change of parameter values drives, and throws, naming
   * the sketch, when one does not settle. Without it the stored sketch
   * geometry is built, which is right only for a caller with no solver;
   * the exact kernel always passes one, and refuses to build another row
   * without it (`ConfigurationRowSolveMissingError`).
   */
  solve?: (
    source: ProjectDocument,
    row: ProjectDocument
  ) => Promise<ProjectDocument>;
  /**
   * Builds the row's document. `clean` says the build's own record shows
   * no failed or refused feature (`buildRecordIsClean`), and `waiting`
   * that a feature it ran waited on a font or a source still to come.
   */
  build: (
    row: ProjectDocument
  ) => Promise<{ built: Built; clean: boolean; waiting: boolean }>;
}

export interface BuiltConfigurationRow<Built> {
  /** The row applied to the document, with its driven sketches solved. */
  row: ProjectDocument;
  /** What `build` made of it. */
  built: Built;
  /** The build is not the row's finished geometry: not clean, or waiting. */
  standIn: boolean;
  /** Only then can the same row build otherwise, with nothing changed. */
  waiting: boolean;
}

export async function buildConfigurationRowWith<Built>(
  document: ProjectDocument,
  rowId: string,
  steps: ConfigurationRowBuildSteps<Built>
): Promise<BuiltConfigurationRow<Built>> {
  const applied = documentForConfiguration(document, rowId);
  const row = steps.solve ? await steps.solve(document, applied) : applied;
  const { built, clean, waiting } = await steps.build(row);
  return { row, built, standIn: waiting || !clean, waiting };
}
