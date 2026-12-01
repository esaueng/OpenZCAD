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
import {
  configurationRowFailureOf,
  type ConfigurationRowFailure
} from './configurationRowHealth';
import {
  resolvedForDisplay,
  type SolveSketch
} from './sketch/parameterResolve';

/**
 * F06 slice 4: configuration rows shown beside the active one. A view or an
 * assembly component that names another row is drawn from that row built on
 * its own (`documentForConfiguration`), while the document's active row stays
 * the model being edited. This hook builds each named row once per geometry
 * content (moving a part, a drawing or a folder does not rebuild it), one at
 * a time, and keeps the last good build of a row on screen until its next
 * one lands, so an edit elsewhere does not blank the part.
 *
 * A build whose own record is not clean (`buildRecordIsClean`: a feature
 * failed, so its input or nothing stands where its result should be) is a
 * stand-in. It is drawn, since it is what the row builds to for now, but it
 * is not taken as the finished build of that content: the same content
 * builds otherwise once a text font or an imported file arrives, so the
 * row is built again when `retry` changes, and whoever needs the row as
 * the model has it (an interference result) reads `standIn`, and `waiting`
 * for whether another try may settle it.
 *
 * A row's build that is under way is never stopped for a retry: only a
 * change to the geometry, or to the rows named, ends it. A retry asks for
 * the rows that have landed as stand-ins (or were refused) and are not
 * being built; one that lands as a stand-in from a build begun before the
 * asking is built once more then.
 */
export interface ConfigurationRowBuild {
  /** The row's document, with the geometry it builds to. */
  document: ProjectDocument;
  /** `geometryContentKey` of the live document it was built from. */
  contentKey: string;
  /** The build's record was not clean: a part in it may be a stand-in. */
  standIn: boolean;
  /**
   * The build ran a feature without a text font or an imported file still
   * to come (`GeometryReadyState.waiting`), so it may yet build otherwise.
   * A stand-in that waited on nothing stays one until its feature is fixed.
   */
  waiting: boolean;
  /** The `retry` this build answered. */
  retry: string;
  /** How often the model had come back built when this build started. */
  epoch: number;
  /**
   * Tries of this row the model coming back built (not `retry`) started,
   * in a row: one such try is made, so a row that wedges the worker cannot
   * restart it for ever.
   */
  recoveries: number;
}

export interface ConfigurationRowGeometry {
  builds: ReadonlyMap<string, ConfigurationRowBuild>;
  /**
   * Rows that could not be built from the document as it now stands, with
   * the reason. An error of an earlier state or another project is not
   * here: the row is built again for this one.
   */
  errors: ReadonlyMap<string, string>;
  /**
   * The rows in `errors` whose row build failed, with the step and the
   * reason (`ConfigurationRowFailure`); a row that failed otherwise (the
   * worker could not take it) is in `errors` alone.
   */
  failures?: ReadonlyMap<string, ConfigurationRowFailure>;
  /**
   * `geometryContentKey` of the live document, or '' while no row is named.
   * A build whose own key differs is the last good one kept on screen.
   */
  contentKey: string;
}

/**
 * A row's build only when it was built from the document as it now stands.
 * The hook keeps the previous build drawn while the next one runs, so an
 * export or any other result that must match the model reads this rather
 * than `builds` directly.
 */
export function currentConfigurationRow(
  geometry: ConfigurationRowGeometry,
  rowId: string
): ProjectDocument | null {
  const entry = geometry.builds.get(rowId);
  return entry &&
    geometry.contentKey !== '' &&
    entry.contentKey === geometry.contentKey
    ? entry.document
    : null;
}

export type BuildRowGeometry = (
  document: ProjectDocument,
  options: { signal: AbortSignal }
) => Promise<GeometryReadyState>;

/** The rows to build: named, in the table, not the active one, once each. */
export function configurationRowsToBuild(
  document: ProjectDocument | null,
  rowIds: readonly (string | null | undefined)[]
): string[] {
  const set = document?.configurations;
  if (!set) return [];
  const wanted = new Set<string>();
  for (const rowId of rowIds)
    if (
      rowId &&
      rowId !== set.activeRowId &&
      set.rows.some((row) => row.id === rowId)
    )
      wanted.add(rowId);
  return [...wanted].sort();
}

/**
 * F06: the rows the workspace draws from beside the active one: the row
 * View shows and, in Assemble, each component's own. Nothing else asks for
 * a row build: STEP and IGES read the kernel's plan on demand
 * (`useExactExportPlans`), so an edit in any other workspace builds no row.
 */
export function displayedConfigurationRowIds(
  document: ProjectDocument | null,
  shown: { viewRowId: string | null; assemble: boolean }
): (string | null | undefined)[] {
  return [
    shown.viewRowId,
    ...(shown.assemble
      ? (document?.assembly?.components.map(
          (component) => component.configurationId
        ) ?? [])
      : [])
  ];
}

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
 * stand-in or failed (`buildConfigurationRowWith`). Only a cancelled build
 * rejects. The viewport draws it (`buildConfigurationRowState`) and the
 * background check reads its health (`rowHealthFromBuild`).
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
    rethrow: () => signal.aborted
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
  // The active row's solve never stands in for this row's.
  const { sketchGeometry: _activeGeometry, ...derived } = row.derived;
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
      ...(ready.sketchGeometry ? { sketchGeometry: ready.sketchGeometry } : {})
    }
  };
}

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
   * recovery: a stand-in or refused row gets one such try per geometry, so
   * a row that wedges the worker (whose restart lands fonts again) cannot
   * restart it for ever.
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
        recoveries: number;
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
  readyRef.current = ready;
  // Starts whatever the rows of this geometry still need; the effect below
  // sets it, and it is null while there is nothing to build for.
  const pump = useRef<(() => void) | null>(null);

  useEffect(() => {
    const document = latest.current;
    if (!document || !build || wanted.length === 0) {
      named.current = wanted;
      return;
    }
    const rows = wanted;
    // Each row's last build of this geometry: the `retry` it answered, and
    // whether another try is worth it (a stand-in, or refused). A row
    // already built for this geometry stays as it is.
    type Landed = {
      retry: string;
      epoch: number;
      recoveries: number;
      again: boolean;
    };
    const landed = new Map<string, Landed>();
    const before = named.current;
    named.current = rows;
    for (const rowId of rows) {
      // A clean build stays; a stand-in or a failure of a row named afresh
      // is tried again.
      const fresh = !before.includes(rowId);
      const held = current.current.builds.get(rowId);
      const failed = current.current.errors.get(rowId);
      if (held?.contentKey === contentKey && (!held.standIn || !fresh))
        landed.set(rowId, {
          retry: held.retry,
          epoch: held.epoch,
          recoveries: held.recoveries,
          again: held.standIn
        });
      else if (failed?.contentKey === contentKey && !fresh)
        landed.set(rowId, {
          retry: failed.retry,
          epoch: failed.epoch,
          recoveries: failed.recoveries,
          again: true
        });
    }
    /** Whether the row's next try would be a recovery's, not a retry's. */
    const recovering = (last: Landed) =>
      last.retry === retryRef.current && last.epoch !== readyEpoch.current;
    const due = (rowId: string) => {
      const last = landed.get(rowId);
      if (!last) return true;
      if (!last.again) return false;
      if (last.retry !== retryRef.current) return true;
      return recovering(last) && last.recoveries < 1;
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
          const recoveries =
            before && recovering(before) ? before.recoveries + 1 : 0;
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
            landed.set(rowId, {
              retry: answered,
              epoch,
              recoveries,
              again: built.standIn
            });
            setState((current) => {
              const builds = new Map(current.builds);
              builds.set(rowId, {
                ...built,
                contentKey,
                retry: answered,
                epoch,
                recoveries
              });
              const errors = new Map(current.errors);
              errors.delete(rowId);
              return { builds, errors };
            });
          } catch (error) {
            if (abort.signal.aborted) return;
            landed.set(rowId, {
              retry: answered,
              epoch,
              recoveries,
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
                recoveries,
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
