import {
  findBodyNode,
  getParameterHiddenBodyIds,
  listFeaturesInOrder,
  listNodesByKind
} from '@openzcad/document-core';
import type {
  ExactExportFailureRead,
  ExactExportFailureReader
} from '@openzcad/kernel-adapter/exact';
import type {
  BodyId,
  FeatureWarning,
  ProjectDocument,
  SketchProjectionState
} from '@openzcad/shared';
import {
  omittedExportMessage,
  omittedFailedHistoryBodies,
  rowFailedExportMessage,
  staleFlatPatternMessage,
  staleProjectionExportBodies,
  staleProjectionExportMessage,
  staleSheetMetalSource
} from './exportOmissions';
import {
  failedHistoryExportBodies,
  withheldExportMessage
} from './failedHistoryExport';
import { rowFailureReader } from './modelExportScope';

/**
 * What a document's own exact build says of the bodies an export of it
 * writes: the kernel adapter's `ExportBuildReport`, as an export reads it
 * inside the build it is written from.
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

const views = new WeakMap<
  RowExportBuild,
  { document: ProjectDocument; view: ProjectDocument }
>();

/**
 * `document` as the guards read it, over `build`: which bodies stand, which
 * were consumed, the warning record and the projection states. They read
 * nothing else of a representation, and a build made for a file has no
 * display geometry to give.
 */
function buildView(
  document: ProjectDocument,
  build: RowExportBuild
): ProjectDocument {
  const known = views.get(build);
  if (known && known.document === document) return known.view;
  const names = new Map(build.bodies.map((body) => [body.bodyId, body.name]));
  const view: ProjectDocument = {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: Object.fromEntries(
        build.built.map(({ bodyId, consumed }) => [
          bodyId,
          {
            bodyId,
            name:
              names.get(bodyId) ??
              findBodyNode(document, bodyId)?.name ??
              bodyId,
            consumed
          }
        ])
      ) as unknown as ProjectDocument['derived']['bodyRepresentations'],
      featureWarnings: [...build.featureWarnings],
      sketchProjections: { ...build.sketchProjections }
    }
  };
  views.set(build, { document, view });
  return view;
}

const notes = (parts: (string | null)[]) =>
  parts.filter((part) => part !== null).join(' ') || null;

const rowFailureOf = rowFailureReader();

/**
 * F06, #2254, #2255: what a build's failures keep out of a file written
 * from it, or mark in it. The model on screen takes its export scope from
 * its derived state; a file is written from an exact build of its own (of
 * the model, of another configuration row, of a row a part is pinned to),
 * so the same three guards (`failedHistoryExportBodies`,
 * `omittedFailedHistoryBodies`, `staleProjectionExportBodies`) read that
 * build. The kernel's export plan calls this inside the build it writes
 * from (`ExactExportPlanOptions.failures`), leaves out what it withholds
 * and returns its count and note, so the file and what is said of it
 * cannot differ. #2458: a flat pattern asks it, inside the build it is
 * unfolded from, whether its sheet folds from last-valid sketch geometry
 * (`sheetSource`), and is refused with its answer.
 */
export const exportFailureReader: ExactExportFailureReader = {
  rowFailure: (row, build, component) =>
    rowFailureOf(buildView(row, build), component),
  read({ document, build, written, unbuilt, rowFailed }) {
    const view = buildView(document, build);
    const bodyName = (bodyId: BodyId) =>
      view.derived.bodyRepresentations[bodyId]?.name ??
      findBodyNode(document, bodyId)?.name ??
      bodyId;
    const failed = failedHistoryExportBodies(view, build.featureWarnings);
    const withheld = written.flatMap((bodyId) => {
      const entry = failed.get(bodyId);
      return entry ? [entry] : [];
    });
    const candidates = new Set(unbuilt);
    const omitted = omittedFailedHistoryBodies(
      view,
      build.featureWarnings
    ).filter((entry) => candidates.has(entry.bodyId));
    const kept = new Set(written.filter((bodyId) => !failed.has(bodyId)));
    const stale = staleProjectionExportBodies(view).filter((entry) =>
      kept.has(entry.bodyId)
    );
    const parts = rowFailed.flatMap((part) =>
      part.rowFailure
        ? [
            {
              partName: part.componentName,
              rowName: part.rowName,
              featureName: part.rowFailure.featureName
            }
          ]
        : []
    );
    const heldOutNote = notes([
      withheldExportMessage(withheld, bodyName),
      rowFailedExportMessage(parts),
      omittedExportMessage(omitted)
    ]);
    return {
      withheld: withheld.map((entry) => entry.bodyId),
      omitted: omitted.map((entry) => entry.bodyId),
      heldOut: withheld.length + parts.length + omitted.length,
      stale: stale.length,
      note: notes([heldOutNote, staleProjectionExportMessage(stale, bodyName)]),
      heldOutNote
    } satisfies ExactExportFailureRead;
  },
  sheetSource({ document, build, featureId }) {
    const origin = staleSheetMetalSource(buildView(document, build), featureId);
    if (!origin) return null;
    const sheet = listFeaturesInOrder(document).find(
      (feature) => feature.featureId === featureId
    );
    return staleFlatPatternMessage(sheet?.name ?? 'Sheet metal', origin);
  }
};

/**
 * F06, #2254, #2255: the export scope of a configuration row built for a
 * mesh file alone, every body it shows (`exportFailureReader` over the
 * row's own build). STEP, IGES and the cut layout take theirs from the
 * kernel's plan; a mesh file has no plan, so the worker reads the row's
 * build with the same reader before it writes. Without it a row whose
 * shell failed was written as the solid the shell left standing, and one
 * whose extrude failed lost that body without a word.
 *
 * Throws, with the note as the reason, when a failure holds back every body
 * the row would write: there is no file to save.
 */
export function rowExportScope(
  row: ProjectDocument,
  build: RowExportBuild
): RowExportScope {
  const built = new Set(build.built.map((body) => body.bodyId));
  // A body the row hides was never in its file.
  const hidden = getParameterHiddenBodyIds(row);
  const written = build.bodies.map((body) => body.bodyId);
  const read = exportFailureReader.read({
    document: row,
    build: build as Parameters<ExactExportFailureReader['read']>[0]['build'],
    written,
    unbuilt: listNodesByKind(row, 'body')
      .map((body) => body.bodyId)
      .filter((bodyId) => !built.has(bodyId) && !hidden.has(bodyId)),
    rowFailed: []
  });
  const kept = written.length - read.withheld.length;
  if (kept === 0 && read.heldOutNote) throw new Error(read.heldOutNote);
  return {
    excludedBodyIds: read.withheld,
    written: kept,
    heldOut: read.heldOut,
    stale: read.stale,
    note: read.note
  };
}
