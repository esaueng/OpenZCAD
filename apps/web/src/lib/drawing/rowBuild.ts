import {
  listFeaturesInOrder,
  type ConfigurationRowBuild,
  type FailedConfigurationRow
} from '@openzcad/document-core';
import type { BodyId, ProjectDocument } from '@openzcad/shared';
import {
  configurationRowFailureOf,
  type ConfigurationRowFailedFeature
} from '../configurationRowHealth';
import { describeRowHealth } from '../configurationRowHealthWords';
import type { RowBodies } from './rowBodies';
import { ROW_SEPARATOR } from './viewConfigurations';

/**
 * F06 (#2463, PR 3): a drawing reads a configuration row other than the
 * active one from the one row build (`buildConfigurationRowWith`), as
 * Assemble draws it and an export writes it: applied, its driven sketches
 * solved, built, and landed as built, a stand-in or failed. A view on the
 * row projects, cuts and measures that build's own document and bodies; a
 * failed row draws nothing and says why, in the configuration table's words
 * (`describeRowHealth`). Nothing in Draw applies, solves or builds a row
 * on its own.
 *
 * Loaded with Draw's own chunk, never the entry chunk.
 */

/** What a drawing reads of a row's build, beside the row's document. */
export interface DrawingRowGeometry {
  /** Every body the row builds, as `bodies` holds the active row's. */
  bodies: RowBodies;
  /**
   * #2382: the row's bodies that stand in for a feature that failed in this
   * build (`failedHistoryExportBodies`), each naming the feature.
   */
  failedBodies: ReadonlyMap<BodyId, { featureName: string }>;
  /** Every feature that failed in this build, by name, with a body or not. */
  failedFeatures: readonly string[];
  /** The same features as the row's health names them (`failedFeaturesOf`). */
  standInFeatures?: readonly ConfigurationRowFailedFeature[];
  /**
   * The identity of the one build this came from. Whatever Draw keeps of
   * a row (its views' outlines, the bodies their dimensions measure, its
   * mass) carries it, and nothing of two builds is drawn together.
   */
  buildId?: string;
}

/** A row as the one row build lands it, read for a drawing. */
export type DrawingRowBuild = ConfigurationRowBuild<DrawingRowGeometry>;

/**
 * Builds row `rowId` of `document` through the one row build. Only a
 * cancelled build, or one the geometry worker could not take at all,
 * rejects: neither is the row's answer.
 */
export type RequestDrawingRowBuild = (
  document: ProjectDocument,
  rowId: string,
  signal: AbortSignal
) => Promise<DrawingRowBuild>;

/** Said of a row view in a host that builds no other row. */
export const NO_ROW_BUILD =
  'This view shows another configuration, which cannot be built here.';

/** The row's name in the table, or its id once it is gone. */
export function rowNameOf(
  document: Pick<ProjectDocument, 'configurations'>,
  rowId: string
): string {
  return (
    document.configurations?.rows.find((row) => row.id === rowId)?.name ?? rowId
  );
}

/**
 * A failed row in the configuration table's words, led by "Failed": what
 * its views and its mass readout say in place of any geometry or number.
 */
export function failedRowMessage(
  document: ProjectDocument,
  failed: FailedConfigurationRow
): string {
  return `Failed — ${describeRowHealth(
    listFeaturesInOrder(document),
    rowNameOf(document, failed.rowId),
    { kind: 'failed', failure: configurationRowFailureOf(failed) }
  )}`;
}

/**
 * Why a row failed, in the same words less the row's name: for a sentence
 * that names the row itself (`sheetRowErrorMessage`).
 */
export function failedRowReason(
  document: ProjectDocument,
  failed: FailedConfigurationRow
): string {
  const lead = `Failed — ${rowNameOf(document, failed.rowId)}: `;
  const message = failedRowMessage(document, failed);
  return message.startsWith(lead) ? message.slice(lead.length) : message;
}

/**
 * A stand-in row in the table's words: drawn and measured as built, as
 * Assemble draws it and an export writes it, and said to be a stand-in.
 */
export function standInRowMessage(
  document: ProjectDocument,
  build: Extract<DrawingRowBuild, { kind: 'stand-in' }>
): string {
  return `Stand-in — ${describeRowHealth(
    listFeaturesInOrder(document),
    rowNameOf(document, build.row.configurations?.activeRowId ?? ''),
    {
      kind: 'stand-in',
      waiting: build.waiting,
      features: [...(build.built.standInFeatures ?? [])]
    }
  )}`;
}

interface SharedRowBuild {
  promise: Promise<DrawingRowBuild>;
  controller: AbortController;
  /** Callers waiting on it: the last to give up cancels it. */
  waiters: number;
  settled: boolean;
  /** What it landed as, once settled. */
  result?: DrawingRowBuild;
  /** The fonts and sources it was asked for with (`resources`). */
  resources: string;
}

/** Told the id of each row build as it lands (`onDrawingRowBuild`). */
const landings = new Set<(id: string) => void>();

/**
 * Hears of each row build that lands, by its project and key: a reader that
 * could not be answered (the worker was down) asks again then.
 */
export function onDrawingRowBuild(
  projectId: ProjectDocument['projectId'],
  key: string,
  listener: () => void
): () => void {
  const id = `${projectId}${ROW_SEPARATOR}${key}`;
  const heard = (landed: string) => {
    if (landed === id) listener();
  };
  landings.add(heard);
  return () => landings.delete(heard);
}

/**
 * Whether a held build no longer stands for its row: it waited on a font or
 * a source, and one has landed since (`resources` moved on).
 */
function superseded(entry: SharedRowBuild, resources: string): boolean {
  return (
    entry.result !== undefined &&
    isWaiting(entry.result) &&
    entry.resources !== resources
  );
}

/** Settled row builds kept for reuse, newest last. */
const SETTLED_ROW_BUILDS = 6;

const shared = new Map<string, SharedRowBuild>();

function abortError(): Error {
  const error = new Error('The configuration build was cancelled.');
  error.name = 'AbortError';
  return error;
}

/**
 * The one build of the row a view cache key names (`projectionViewCacheKey`:
 * the row and the model content), shared by everything Draw reads of it:
 * the views' projections and sections, the bodies their dimensions measure,
 * their hole callouts and the row's mass readout. A key is built once per
 * project while its build is held; a caller that aborts stops waiting, and
 * the build is cancelled when no caller is left. A cancelled or refused
 * request is not held, so the next caller asks again. A stand-in that
 * waited on a font or a source is held only until one lands (`resources`
 * moves on): then it is built again, and every reader of it hears so.
 */
export function sharedDrawingRowBuild(
  document: ProjectDocument,
  key: string,
  request: RequestDrawingRowBuild,
  signal: AbortSignal,
  /** Changes as a text font or a source lands in the worker. */
  resources = ''
): Promise<DrawingRowBuild> {
  if (signal.aborted) return Promise.reject(abortError());
  const id = `${document.projectId}${ROW_SEPARATOR}${key}`;
  let entry = shared.get(id);
  if (entry && superseded(entry, resources)) {
    shared.delete(id);
    entry = undefined;
  }
  if (entry?.settled) {
    // Most recently used last.
    shared.delete(id);
    shared.set(id, entry);
  }
  if (!entry) {
    const controller = new AbortController();
    const rowId = key.split(ROW_SEPARATOR)[0]!;
    const created: SharedRowBuild = {
      controller,
      waiters: 0,
      settled: false,
      resources,
      promise: new Promise<DrawingRowBuild>((resolve) =>
        resolve(request(document, rowId, controller.signal))
      )
    };
    created.promise.then(
      (result) => {
        created.settled = true;
        created.result = result;
        for (const heard of [...landings]) heard(id);
        const settled = [...shared].filter(([, held]) => held.settled);
        for (const [held] of settled.slice(
          0,
          Math.max(0, settled.length - SETTLED_ROW_BUILDS)
        ))
          shared.delete(held);
      },
      () => {
        if (shared.get(id) === created) shared.delete(id);
      }
    );
    shared.set(id, created);
    entry = created;
  }
  const held = entry;
  held.waiters += 1;
  return new Promise<DrawingRowBuild>((resolve, reject) => {
    let done = false;
    const release = () => {
      done = true;
      held.waiters -= 1;
      signal.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      if (done) return;
      release();
      if (held.waiters === 0 && !held.settled) {
        held.controller.abort();
        if (shared.get(id) === held) shared.delete(id);
      }
      reject(abortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    held.promise.then(
      (result) => {
        if (done) return;
        release();
        resolve(result);
      },
      (error: unknown) => {
        if (done) return;
        release();
        reject(
          error instanceof Error
            ? error
            : new Error('This configuration could not be built.')
        );
      }
    );
  });
}

/** A stand-in that waited on a font or a source: another try may differ. */
export function isWaiting(build: DrawingRowBuild): boolean {
  return build.kind === 'stand-in' && build.waiting;
}

/** Lets go of a row build a key no longer needs (`sharedDrawingRowBuild`). */
export function forgetDrawingRowBuild(
  projectId: ProjectDocument['projectId'],
  key: string
): void {
  const id = `${projectId}${ROW_SEPARATOR}${key}`;
  const entry = shared.get(id);
  if (entry?.settled) shared.delete(id);
}

/** Forgets every held row build (tests, and a reset of Draw's caches). */
export function resetDrawingRowBuilds(): void {
  for (const entry of shared.values())
    if (!entry.settled) entry.controller.abort();
  shared.clear();
}

/**
 * The row build a key holds once it has landed (`sharedDrawingRowBuild`),
 * or undefined while it is being built or not held.
 */
export function peekDrawingRowBuild(
  projectId: ProjectDocument['projectId'],
  key: string,
  resources = ''
): DrawingRowBuild | undefined {
  const entry = shared.get(`${projectId}${ROW_SEPARATOR}${key}`);
  return entry && !superseded(entry, resources) ? entry.result : undefined;
}

/** Whether two things Draw keeps of a row are of one build (`buildId`). */
export function sameRowBuild(
  a: { buildId?: string } | undefined,
  b: { buildId?: string } | undefined
): boolean {
  return a?.buildId === b?.buildId;
}
