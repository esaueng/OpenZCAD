import { useEffect, useMemo, useRef, useState } from 'react';
import { documentForConfiguration } from '@openzcad/document-core';
import type { GeometryReadyState, ProjectDocument } from '@openzcad/shared';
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
 */
export interface ConfigurationRowBuild {
  /** The row's document, with the geometry it builds to. */
  document: ProjectDocument;
  /** `geometryContentKey` of the live document it was built from. */
  contentKey: string;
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
  const switched = documentForConfiguration(document, rowId);
  const row = solve
    ? await resolvedForDisplay(document, switched, solve)
    : switched;
  signal.throwIfAborted();
  const ready = await build(row, { signal });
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
  solve?: SolveSketch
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
    errors: Map<string, { message: string; contentKey: string }>;
  }>(() => ({ builds: new Map(), errors: new Map() }));
  const current = useRef(state);
  current.current = state;

  useEffect(() => {
    const document = latest.current;
    if (!document || !build || !ready || wanted.length === 0) return;
    // A row already built for this geometry stays as it is.
    const rows = wanted.filter(
      (rowId) => current.current.builds.get(rowId)?.contentKey !== contentKey
    );
    if (rows.length === 0) return;
    const abort = new AbortController();
    void (async () => {
      for (const rowId of rows) {
        if (abort.signal.aborted) return;
        try {
          const built = await buildConfigurationRow(
            document,
            rowId,
            build,
            abort.signal,
            solveRef.current
          );
          if (abort.signal.aborted) return;
          setState((current) => {
            const builds = new Map(current.builds);
            builds.set(rowId, { document: built, contentKey });
            const errors = new Map(current.errors);
            errors.delete(rowId);
            return { builds, errors };
          });
        } catch (error) {
          if (abort.signal.aborted) return;
          setState((current) => {
            const builds = new Map(current.builds);
            builds.delete(rowId);
            const errors = new Map(current.errors);
            errors.set(rowId, {
              message:
                error instanceof Error
                  ? error.message
                  : 'The configuration could not be built.',
              contentKey
            });
            return { builds, errors };
          });
        }
      }
    })();
    return () => abort.abort();
  }, [contentKey, build, wanted, ready]);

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
    const errors = new Map(
      [...state.errors]
        .filter(
          ([rowId, entry]) =>
            keep.has(rowId) &&
            contentKey !== '' &&
            entry.contentKey === contentKey
        )
        .map(([rowId, entry]) => [rowId, entry.message] as const)
    );
    return { builds, errors, contentKey };
  }, [state, wanted, document?.projectId, contentKey]);
}
