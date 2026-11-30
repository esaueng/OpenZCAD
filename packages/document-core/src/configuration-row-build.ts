import type { ProjectDocument } from '@openzcad/shared';
import { documentForConfiguration } from './configurations';

/**
 * F06 (#2464): the one build of a configuration row beside the active one.
 * Assemble's viewport, a STEP, IGES or mesh export's pinned rows and an
 * interference check's pinned rows all read a part pinned to another row
 * from this, so none of them can show, write or check a row the others
 * would build otherwise.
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
 * The result says which of three things the row is
 * (`ConfigurationRowBuild`): built, a stand-in, or failed with the reason.
 * A failed row carries no geometry at all, so a caller cannot read one in
 * its place; what each caller does with a failed row is its own policy
 * (an export or an interference check refuses).
 */
export interface ConfigurationRowBuildSteps<Built> {
  /**
   * Applies row `rowId` to `document`; `documentForConfiguration` unless
   * a caller applies it otherwise (an export of the row, whose parts keep
   * no pin of their own: `documentForConfigurationExport`).
   */
  apply?: (document: ProjectDocument, rowId: string) => ProjectDocument;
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
   * Throwing fails the row (`stage: 'build'`).
   */
  build: (
    row: ProjectDocument
  ) => Promise<{ built: Built; clean: boolean; waiting: boolean }>;
  /**
   * Errors that say nothing of the row and are rethrown as they are, never
   * read as a failed row: a cancelled build, a kernel built without a row
   * solve, a solver that crashed this moment. Every other error a step
   * throws fails the row.
   */
  rethrow?: (error: unknown) => boolean;
}

/** The step of a row's build that failed (`ConfigurationRowBuild`). */
export type ConfigurationRowBuildStage = 'apply' | 'solve' | 'build';

/**
 * What `buildConfigurationRowWith` makes of a row. Only `built` and
 * `stand-in` carry geometry; `failed` carries the reason and nothing else.
 */
export type ConfigurationRowBuild<Built> =
  | {
      kind: 'built';
      /** The row applied to the document, with its driven sketches solved. */
      row: ProjectDocument;
      /** What `build` made of it. */
      built: Built;
    }
  | {
      /**
       * Built, but not the row's finished geometry: a feature failed in it,
       * or it waited on a font or a source.
       */
      kind: 'stand-in';
      row: ProjectDocument;
      built: Built;
      /** Only then can the same row build otherwise, with nothing changed. */
      waiting: boolean;
    }
  | {
      /** The row could not be applied, solved or built: no geometry. */
      kind: 'failed';
      rowId: string;
      stage: ConfigurationRowBuildStage;
      /** Why, in the words the failing step gave. */
      reason: string;
      /** The error itself, for a caller that reads more of it. */
      error: unknown;
    };

export type FailedConfigurationRow = Extract<
  ConfigurationRowBuild<unknown>,
  { kind: 'failed' }
>;

/** The reason an error gives, for a failed row. */
function reasonOf(error: unknown): string {
  if (error instanceof Error && error.message.trim() !== '')
    return error.message;
  const text = String(error);
  return text.trim() === '' ? 'The row could not be built.' : text;
}

export async function buildConfigurationRowWith<Built>(
  document: ProjectDocument,
  rowId: string,
  steps: ConfigurationRowBuildSteps<Built>
): Promise<ConfigurationRowBuild<Built>> {
  let stage: ConfigurationRowBuildStage = 'apply';
  try {
    const applied = (steps.apply ?? documentForConfiguration)(document, rowId);
    stage = 'solve';
    const row = steps.solve ? await steps.solve(document, applied) : applied;
    stage = 'build';
    const { built, clean, waiting } = await steps.build(row);
    return waiting || !clean
      ? { kind: 'stand-in', row, built, waiting }
      : { kind: 'built', row, built };
  } catch (error) {
    if (steps.rethrow?.(error)) throw error;
    return { kind: 'failed', rowId, stage, reason: reasonOf(error), error };
  }
}
