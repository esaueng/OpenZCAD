import { useEffect, useMemo, useRef, useState } from 'react';
import { documentForConfiguration } from '@openzcad/document-core';
import {
  buildRecordIsClean,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import { geometryContentKey } from '../worker/exactRebuildCache';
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
}

export interface ConfigurationRowGeometry {
  builds: ReadonlyMap<string, ConfigurationRowBuild>;
  /** Rows that could not be built, with the reason. */
  errors: ReadonlyMap<string, string>;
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
  const switched = documentForConfiguration(document, rowId);
  const row = solve
    ? await resolvedForDisplay(document, switched, solve)
    : switched;
  signal.throwIfAborted();
  const ready = await build(row, { signal });
  const waiting = ready.waiting === true;
  return {
    document: rowDocument(row, ready),
    standIn: waiting || !buildRecordIsClean(ready.featureWarnings),
    waiting
  };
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
   * Builds each stand-in or refused row again when it changes: whatever
   * says a font or a source may have arrived, or that a result was asked
   * for beside the rows. A clean row is never rebuilt for it, and a build
   * under way is never stopped for it. Nobody waits for the retry: a row is
   * read as it stands (`interferenceRows`).
   */
  retry = ''
): ConfigurationRowGeometry {
  const wanted = configurationRowsToBuild(document, rowIds);
  const wantedKey = wanted.join('\n');
  // Only paid for while a row is named.
  const contentKey = useMemo(
    () => (document && wantedKey !== '' ? geometryContentKey(document) : ''),
    [document, wantedKey]
  );
  const latest = useRef(document);
  latest.current = document;
  const solveRef = useRef(solve);
  solveRef.current = solve;
  const [state, setState] = useState<{
    builds: Map<string, ConfigurationRowBuild>;
    errors: Map<string, string>;
  }>(() => ({ builds: new Map(), errors: new Map() }));
  const current = useRef(state);
  current.current = state;
  const retryRef = useRef(retry);
  retryRef.current = retry;
  // Starts whatever the rows of this geometry still need; the effect below
  // sets it, and it is null while there is nothing to build for.
  const pump = useRef<(() => void) | null>(null);

  useEffect(() => {
    const document = latest.current;
    if (!document || !build || !ready || wantedKey === '') return;
    const rows = wantedKey.split('\n');
    // Each row's last build of this geometry: the `retry` it answered, and
    // whether another try is worth it (a stand-in, or refused). A row
    // already built for this geometry stays as it is.
    const landed = new Map<string, { retry: string; again: boolean }>();
    for (const rowId of rows) {
      const held = current.current.builds.get(rowId);
      if (held?.contentKey === contentKey)
        landed.set(rowId, { retry: held.retry, again: held.standIn });
    }
    const due = (rowId: string) => {
      const last = landed.get(rowId);
      return !last || (last.again && last.retry !== retryRef.current);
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
          if (abort.signal.aborted) return;
          const rowId = rows.find(due);
          if (rowId === undefined) return;
          const answered = retryRef.current;
          try {
            const built = await buildConfigurationRowState(
              document,
              rowId,
              build,
              abort.signal,
              solveRef.current
            );
            if (abort.signal.aborted) return;
            landed.set(rowId, { retry: answered, again: built.standIn });
            setState((current) => {
              const builds = new Map(current.builds);
              builds.set(rowId, { ...built, contentKey, retry: answered });
              const errors = new Map(current.errors);
              errors.delete(rowId);
              return { builds, errors };
            });
          } catch (error) {
            if (abort.signal.aborted) return;
            landed.set(rowId, { retry: answered, again: true });
            setState((current) => {
              const builds = new Map(current.builds);
              builds.delete(rowId);
              const errors = new Map(current.errors);
              errors.set(
                rowId,
                error instanceof Error
                  ? error.message
                  : 'The configuration could not be built.'
              );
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
  }, [contentKey, build, wantedKey, ready]);

  // Another try was asked for: the rows that are not being built take it
  // up now, and the one that is, when it lands.
  useEffect(() => {
    pump.current?.();
  }, [retry]);

  // Rows no longer named, or of another project, are not shown.
  return useMemo(() => {
    const keep = new Set(wanted);
    const builds = new Map(
      [...state.builds].filter(
        ([rowId, entry]) =>
          keep.has(rowId) && entry.document.projectId === document?.projectId
      )
    );
    const errors = new Map(
      [...state.errors].filter(([rowId]) => keep.has(rowId))
    );
    return { builds, errors, contentKey };
    // `wanted` is derived from `wantedKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state, wantedKey, document?.projectId, contentKey]);
}
