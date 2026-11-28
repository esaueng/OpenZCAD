import {
  findBodyNode,
  getParameterHiddenBodyIds
} from '@openzcad/document-core';
import type {
  BodyId,
  FeatureWarning,
  ProjectDocument,
  SketchProjectionState
} from '@openzcad/shared';
import {
  omittedExportMessage,
  omittedFailedHistoryBodies,
  staleProjectionExportBodies,
  staleProjectionExportMessage
} from './exportOmissions';
import {
  failedHistoryExportBodies,
  withheldExportMessage
} from './failedHistoryExport';

/**
 * What a document's own exact build says of the bodies an export of it
 * writes: the kernel adapter's `ExportBuildReport`, as the worker returns
 * it for a configuration row that is not on screen.
 */
export interface RowExportBuild {
  /** The bodies the kernel would write, in body order. */
  bodies: readonly { bodyId: BodyId; name: string }[];
  /** Every body the build holds geometry for. */
  built: readonly { bodyId: BodyId; consumed: boolean }[];
  featureWarnings: readonly FeatureWarning[];
  sketchProjections: Readonly<Record<string, SketchProjectionState>>;
}

/** What an export of a configuration row writes, and what it owes a note for. */
export interface RowExportScope {
  /**
   * Bodies the kernel lists that the file must not hold: each stands in
   * for a step that failed to rebuild in this row.
   */
  excludedBodyIds: BodyId[];
  /** How many bodies the file holds. */
  written: number;
  /** Bodies a failed feature keeps out: held back, or built by nothing. */
  heldOut: number;
  /** Written bodies built from last-valid sketch geometry. */
  stale: number;
  /** Every note the export owes: held out, then stale. */
  note: string | null;
}

/**
 * F06, #2254, #2255: the export scope of a configuration row built for the
 * file alone. The model on screen takes its scope from its derived state;
 * another row has none in the app, so the same three guards
 * (`failedHistoryExportBodies`, `omittedFailedHistoryBodies`,
 * `staleProjectionExportBodies`) read the row's own build instead. Without
 * them a row whose shell failed was written as the solid the shell left
 * standing, and one whose extrude failed lost that body without a word.
 *
 * Throws, with the note as the reason, when a failure holds back every body
 * the row would write: there is no file to save.
 */
export function rowExportScope(
  row: ProjectDocument,
  build: RowExportBuild
): RowExportScope {
  const names = new Map(build.bodies.map((body) => [body.bodyId, body.name]));
  const bodyName = (bodyId: BodyId) =>
    names.get(bodyId) ?? findBodyNode(row, bodyId)?.name ?? bodyId;
  // The guards read which bodies stand and which were consumed, nothing
  // else of a representation; the row has no display geometry to give.
  const view: ProjectDocument = {
    ...row,
    derived: {
      ...row.derived,
      bodyRepresentations: Object.fromEntries(
        build.built.map(({ bodyId, consumed }) => [
          bodyId,
          { bodyId, name: bodyName(bodyId), consumed }
        ])
      ) as unknown as ProjectDocument['derived']['bodyRepresentations'],
      sketchProjections: { ...build.sketchProjections }
    }
  };
  const failed = failedHistoryExportBodies(view, build.featureWarnings);
  const withheld = build.bodies.flatMap((body) => {
    const entry = failed.get(body.bodyId);
    return entry ? [entry] : [];
  });
  // A body the row hides was never in its file.
  const hidden = getParameterHiddenBodyIds(row);
  const omitted = omittedFailedHistoryBodies(
    view,
    build.featureWarnings
  ).filter((entry) => !hidden.has(entry.bodyId));
  const written = new Set(
    build.bodies
      .map((body) => body.bodyId)
      .filter((bodyId) => !failed.has(bodyId))
  );
  const stale = staleProjectionExportBodies(view).filter((entry) =>
    written.has(entry.bodyId)
  );
  const notes = (parts: (string | null)[]) =>
    parts.filter((part) => part !== null).join(' ') || null;
  const heldOut = notes([
    withheldExportMessage(withheld, bodyName),
    omittedExportMessage(omitted)
  ]);
  if (written.size === 0 && heldOut) throw new Error(heldOut);
  return {
    excludedBodyIds: withheld.map((entry) => entry.bodyId),
    written: written.size,
    heldOut: withheld.length + omitted.length,
    stale: stale.length,
    note: notes([heldOut, staleProjectionExportMessage(stale, bodyName)])
  };
}
