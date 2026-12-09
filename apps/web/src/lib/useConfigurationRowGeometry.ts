import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildConfigurationRowWith,
  type ConfigurationRowBuild as RowBuildResult
} from '@openzcad/document-core';
import {
  buildRecordIsClean,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import { geometryContentKey } from '../worker/exactRebuildCache';
import { isWorkerDown, isWorkerOutage, isWorkerQueued } from './backgroundWork';
import {
  configurationRowsToBuild,
  type BuildRowGeometry,
  type ConfigurationRowBuild,
  type ConfigurationRowGeometry
} from './configurationRowGeometry';
import {
  configurationRowFailureOf,
  type ConfigurationRowFailure
} from './configurationRowHealth';
import {
  resolvedForDisplay,
  type SolveSketch
} from './sketch/parameterResolve';

/**
 * F06: the row build and the hook that keeps the rows a workspace names
 * built (`ConfigurationRowGeometry` says how). Loaded with the
 * configuration rows' own chunk (`ConfigurationRowsHost`), so neither sits
 * in the entry chunk.
 */

/** One row's document with its geometry, or the reason it has none. */
export async function buildConfigurationRow(
  document: ProjectDocument,
  rowId: string,
  build: BuildRowGeometry,
  signal: AbortSignal,
  /** Solves the sketches the row's parameter values drive, for display. */
  solve?: SolveSketch
): Promise<ProjectDocument> {
  return (
    await buildConfigurationRowState(document, rowId, build, signal, solve)
  ).document;
}

/**
 * {@link buildConfigurationRow}, with whether the build is a stand-in: its
 * own record (`GeometryReadyState.featureWarnings`, which the document does
 * not keep) was not clean, or it waited on a font or a source. `waiting`
 * says which: only then can the same row build otherwise.
 */
export async function buildConfigurationRowState(
  document: ProjectDocument,
  rowId: string,
  build: BuildRowGeometry,
  signal: AbortSignal,
  solve?: SolveSketch
): Promise<{ document: ProjectDocument; standIn: boolean; waiting: boolean }> {
  return rowStateOf(
    await evaluateConfigurationRow(document, rowId, build, signal, solve)
  );
}

/**
 * The one row build as the app runs it, with its typed result: built,
 * stand-in or failed (`buildConfigurationRowWith`). Only a cancelled build,
 * or one the worker could not take at all (`isWorkerOutage`: none, crashed,
 * restarted), rejects: neither says anything of the row, so neither is ever
 * the row's failure. The viewport draws it (`buildConfigurationRowState`)
 * and the background check reads its health (`rowHealthFromBuild`).
 */
export async function evaluateConfigurationRow(
  document: ProjectDocument,
  rowId: string,
  build: BuildRowGeometry,
  signal: AbortSignal,
  solve?: SolveSketch
): Promise<RowBuildResult<GeometryReadyState>> {
  // The one row build: an export's and an interference check's pinned rows
  // are built by the same steps in the kernel adapter (`withRowBuild`).
  return buildConfigurationRowWith(document, rowId, {
    ...(solve
      ? {
          solve: (source, applied) =>
            resolvedForDisplay(source, applied, solve, signal)
        }
      : {}),
    build: async (row) => {
      signal.throwIfAborted();
      const ready = await build(row, { signal });
      return {
        built: ready,
        clean: buildRecordIsClean(ready.featureWarnings),
        waiting: ready.waiting === true
      };
    },
    rethrow: (error) => signal.aborted || isWorkerOutage(error)
  });
}

/** A row build's document to draw, or the failed row's own error. */
function rowStateOf(result: RowBuildResult<GeometryReadyState>): {
  document: ProjectDocument;
  standIn: boolean;
  waiting: boolean;
} {
  switch (result.kind) {
    case 'failed':
      // Assemble lists the row as refused, with the reason; it draws no
      // geometry for it.
      throw result.error instanceof Error
        ? result.error
        : new Error(result.reason);
    case 'stand-in':
      return {
        document: rowDocument(result.row, result.built),
        standIn: true,
        waiting: result.waiting
      };
    case 'built':
      return {
        document: rowDocument(result.row, result.built),
        standIn: false,
        waiting: false
      };
  }
}

function rowDocument(
  row: ProjectDocument,
  ready: GeometryReadyState
): ProjectDocument {
  // The active row's solve never stands in for this row's, nor (#2807) its
  // standard parts: the lengths and bore counts the BOM lists a part at.
  const {
    sketchGeometry: _activeGeometry,
    standardParts: _activeStandardParts,
    ...derived
  } = row.derived;
  return {
    ...row,
    derived: {
      ...derived,
      // Display geometry: drawn, picked and measured, never weighed. A row's
      // volume and mass come from its exact export or the Inspector's own
      // request, so the analysis fields a preview build leaves out are never
      // read from these.
      bodyRepresentations:
        ready.bodyRepresentations as ProjectDocument['derived']['bodyRepresentations'],
      warnings: ready.warnings,
      // The row's own attribution: Assemble's export scope reads which
      // feature left a part unbuilt in its row (`exportRowDraw`). Session
      // advice, as on the model: `attachDerivedState` would strip it.
      ...(ready.featureWarnings
        ? { featureWarnings: ready.featureWarnings }
        : {}),
      // The build's own solve: sketches tied to a linked projection are
      // solved against the row's re-projected edge only here, so the
      // overlays (`resolvedSketchDocument`) draw them where the solids are.
      ...(ready.sketchGeometry ? { sketchGeometry: ready.sketchGeometry } : {}),
      // The row's own standard parts (#2807): a part this build did not
      // place has none, so a hole-matched one stays uncounted (Missing in
      // the BOM) rather than borrow the active row's lengths and bores.
      ...(ready.standardParts ? { standardParts: ready.standardParts } : {})
    }
  };
}

/**
 * When a recovery no longer tries a row whose tries end with the worker
 * going down while they were out (`isWorkerDown`: the row may be what took
 * it down). Each such try counts `WORKER_DOWN_STARTED`, or one if the
 * worker had not yet said it started the row's request (`isWorkerQueued`:
 * most likely queued behind someone else's crash), and the row is held
 * once the count reaches this. Counted from the row's last request (named
 * afresh, or a Check or Sweep), so a row that wedges the worker restarts it
 * twice for each time it is asked for, and never more than four times
 * should the hint be wrong, however many fonts land meanwhile (#2473).
 */
const WORKER_DOWNS_BEFORE_HOLD = 4;
/** What a try the worker had started counts toward the hold. */
const WORKER_DOWN_STARTED = 2;

export function useConfigurationRowGeometry(
  document: ProjectDocument | null,
  rowIds: readonly (string | null | undefined)[],
  build: BuildRowGeometry | null,
  /**
   * Whether the model itself is built. Rows wait for it: a row asked for
   * while the worker is still building the model (just after a reload, say)
   * would be dropped or refused, and is asked for again once it is ready.
   */
  ready = true,
  /**
   * Solves a sketch. A row's parameter values can drive a sketch the active
   * row solved to other sizes; each row's build solves those again, so it
   * shows the row's geometry rather than the active row's.
   */
  solve?: SolveSketch,
  /**
   * Builds each stand-in or refused row again when it changes: someone
   * asked for a result beside the rows (Check, Sweep). Every change is a
   * try. A clean row is never rebuilt for it, and a build under way is
   * never stopped for it. Nobody waits for the retry: a row is read as it
   * stands (`interferenceRows`).
   */
  retry = '',
  /**
   * Says a font or a source may have arrived, or the model built to other
   * geometry. Like the model coming back built, a change of it is a
   * recovery: a stand-in or refused row is tried again for each one (#2473),
   * so a second late font is built in as the first was. Only a row whose
   * tries keep taking the worker down with them is held
   * (`WORKER_DOWNS_BEFORE_HOLD`), so one that wedges the worker (whose
   * restart lands fonts again) cannot restart it for ever.
   */
  recover = ''
): ConfigurationRowGeometry {
  // Row ids are opaque: the list is compared entry by entry, never joined
  // into one string, so an id holding any character is built as itself.
  const listed = configurationRowsToBuild(document, rowIds);
  const wantedRef = useRef<readonly string[]>([]);
  if (
    listed.length !== wantedRef.current.length ||
    listed.some((rowId, i) => rowId !== wantedRef.current[i])
  )
    wantedRef.current = listed;
  const wanted = wantedRef.current;
  // Only paid for while a row is named.
  const contentKey = useMemo(
    () => (document && wanted.length > 0 ? geometryContentKey(document) : ''),
    [document, wanted]
  );
  const latest = useRef(document);
  latest.current = document;
  const solveRef = useRef(solve);
  solveRef.current = solve;
  const [state, setState] = useState<{
    builds: Map<string, ConfigurationRowBuild>;
    errors: Map<
      string,
      {
        message: string;
        contentKey: string;
        retry: string;
        epoch: number;
        workerDowns: number;
        failure?: ConfigurationRowFailure;
      }
    >;
  }>(() => ({ builds: new Map(), errors: new Map() }));
  const current = useRef(state);
  current.current = state;
  const retryRef = useRef(retry);
  retryRef.current = retry;
  // Whether the model is built, read as each row starts: a live rebuild
  // (a font or a source recovering) holds off the next row, but never stops
  // one under way.
  const readyRef = useRef(ready);
  // Counts the model coming back built (after a live rebuild or a worker
  // restart): a row whose last try failed or stood in is tried again then,
  // as when another try is asked for.
  const readyEpoch = useRef(0);
  const wasReady = useRef(ready);
  const lastRecover = useRef(recover);
  // The rows the last run named: a row named afresh (View reselecting it,
  // say) is a new request, owed its tries again.
  const named = useRef<readonly string[]>([]);
  // Rows named afresh whose fresh try has not landed (#2473): a change of
  // the rows named that stops it (another part pinned meanwhile) leaves it
  // owed, rather than reload the row's older, held result.
  const owedFresh = useRef(new Set<string>());
  readyRef.current = ready;
  // Starts whatever the rows of this geometry still need; the effect below
  // sets it, and it is null while there is nothing to build for.
  const pump = useRef<(() => void) | null>(null);

  useEffect(() => {
    const document = latest.current;
    for (const rowId of owedFresh.current)
      if (!wanted.includes(rowId)) owedFresh.current.delete(rowId);
    if (!document || !build || wanted.length === 0) {
      named.current = wanted;
      return;
    }
    const rows = wanted;
    // Each row's last build of this geometry: the `retry` it answered, and
    // whether another try is worth it (a stand-in, or refused), and how
    // often a try since the row was last asked for went down with the
    // worker. A row already built for this geometry stays as it is.
    type Landed = {
      retry: string;
      epoch: number;
      workerDowns: number;
      again: boolean;
    };
    const landed = new Map<string, Landed>();
    const before = named.current;
    named.current = rows;
    for (const rowId of rows) {
      // A clean build stays; a stand-in or a failure of a row named afresh
      // is tried again, until that try lands.
      const fresh = !before.includes(rowId) || owedFresh.current.has(rowId);
      const held = current.current.builds.get(rowId);
      const failed = current.current.errors.get(rowId);
      if (held?.contentKey === contentKey && (!held.standIn || !fresh))
        landed.set(rowId, {
          retry: held.retry,
          epoch: held.epoch,
          workerDowns: held.workerDowns,
          again: held.standIn
        });
      else if (failed?.contentKey === contentKey && !fresh)
        landed.set(rowId, {
          retry: failed.retry,
          epoch: failed.epoch,
          workerDowns: failed.workerDowns,
          again: true
        });
      if (fresh && !landed.has(rowId)) owedFresh.current.add(rowId);
    }
    /** Whether the row's next try would be a recovery's, not a retry's. */
    const recovering = (last: Landed) =>
      last.retry === retryRef.current && last.epoch !== readyEpoch.current;
    const due = (rowId: string) => {
      const last = landed.get(rowId);
      if (!last) return true;
      if (!last.again) return false;
      if (last.retry !== retryRef.current) return true;
      // Each recovery is a try, unless the row's own tries keep taking the
      // worker down with them.
      return recovering(last) && last.workerDowns < WORKER_DOWNS_BEFORE_HOLD;
    };
    const abort = new AbortController();
    let running = false;
    // One row at a time. A retry that arrives while a row builds leaves
    // that build alone: the loop reads `retry` again once it has landed.
    const run = async () => {
      if (running) return;
      running = true;
      try {
        for (;;) {
          if (abort.signal.aborted || !readyRef.current) return;
          const rowId = rows.find(due);
          if (rowId === undefined) return;
          const answered = retryRef.current;
          const epoch = readyEpoch.current;
          const before = landed.get(rowId);
          // A recovery's try carries the row's count on; a retry, or the
          // row named afresh, is a new request and starts it again.
          const downsBefore =
            before && recovering(before) ? before.workerDowns : 0;
          // The failed row build's step and reason, kept beside its error.
          let failure: ConfigurationRowFailure | undefined;
          try {
            const result = await evaluateConfigurationRow(
              document,
              rowId,
              build,
              abort.signal,
              solveRef.current
            );
            if (result.kind === 'failed')
              failure = configurationRowFailureOf(result);
            const built = rowStateOf(result);
            if (abort.signal.aborted) return;
            owedFresh.current.delete(rowId);
            const workerDowns = downsBefore;
            landed.set(rowId, {
              retry: answered,
              epoch,
              workerDowns,
              again: built.standIn
            });
            setState((current) => {
              const builds = new Map(current.builds);
              builds.set(rowId, {
                ...built,
                contentKey,
                retry: answered,
                epoch,
                workerDowns
              });
              const errors = new Map(current.errors);
              errors.delete(rowId);
              return { builds, errors };
            });
          } catch (error) {
            if (abort.signal.aborted) return;
            owedFresh.current.delete(rowId);
            // The worker went down while this try was out: it may be what
            // took it down, the more so if it had started the try.
            const workerDowns =
              downsBefore +
              (!isWorkerDown(error)
                ? 0
                : isWorkerQueued(error)
                  ? 1
                  : WORKER_DOWN_STARTED);
            landed.set(rowId, {
              retry: answered,
              epoch,
              workerDowns,
              again: true
            });
            setState((current) => {
              const builds = new Map(current.builds);
              builds.delete(rowId);
              const errors = new Map(current.errors);
              errors.set(rowId, {
                message:
                  error instanceof Error
                    ? error.message
                    : 'The configuration could not be built.',
                contentKey,
                retry: answered,
                epoch,
                workerDowns,
                ...(failure ? { failure } : {})
              });
              return { builds, errors };
            });
          }
        }
      } finally {
        running = false;
      }
    };
    pump.current = () => void run();
    void run();
    return () => {
      pump.current = null;
      abort.abort();
    };
  }, [contentKey, build, wanted]);

  // Another try was asked for, or the model is built again: the rows that
  // are not being built take it up now, and the one that is, when it lands.
  useEffect(() => {
    if (ready && !wasReady.current) readyEpoch.current += 1;
    if (recover !== lastRecover.current) readyEpoch.current += 1;
    wasReady.current = ready;
    lastRecover.current = recover;
    if (ready) pump.current?.();
  }, [retry, recover, ready]);

  // Rows no longer named, or of another project, are not shown.
  return useMemo(() => {
    const keep = new Set(wanted);
    const builds = new Map(
      [...state.builds].filter(
        ([rowId, entry]) =>
          keep.has(rowId) && entry.document.projectId === document?.projectId
      )
    );
    // The content key holds the project id, so an error of another state
    // or project is never this one's.
    const current = [...state.errors].filter(
      ([rowId, entry]) =>
        keep.has(rowId) && contentKey !== '' && entry.contentKey === contentKey
    );
    const errors = new Map(
      current.map(([rowId, entry]) => [rowId, entry.message] as const)
    );
    const failures = new Map(
      current.flatMap(([rowId, entry]) =>
        entry.failure ? [[rowId, entry.failure] as const] : []
      )
    );
    return { builds, errors, failures, contentKey };
  }, [state, wanted, document?.projectId, contentKey]);
}
