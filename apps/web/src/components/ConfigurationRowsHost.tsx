import { memo, useCallback, useLayoutEffect, useMemo } from 'react';
import type { ProjectDocument, SketchId } from '@openzcad/shared';
import type { SketchSolveOutcome } from '@openzcad/kernel-adapter/exact';
import {
  useConfigurationRowHealth,
  useStableRowIds
} from '../hooks/useConfigurationRowHealth';
import {
  NO_COMPONENT_ROWS,
  assemblyComponentRows
} from '../lib/assembly/componentRowDraw';
import { interferenceRows } from '../lib/assembly/interferenceRows';
import type { ForegroundWork } from '../lib/backgroundWork';
import {
  configurationRowsToBuild,
  displayedConfigurationRowIds,
  type BuildRowGeometry,
  type ConfigurationRowsReport
} from '../lib/configurationRowGeometry';
import {
  rowHealthFromBuild,
  rowHealthFromDisplay,
  type EvaluateRowHealth
} from '../lib/configurationRowHealth';
import {
  evaluateConfigurationRow,
  useConfigurationRowGeometry
} from '../lib/useConfigurationRowGeometry';

/** Solves a sketch, as the geometry worker's `solveSketch` takes it. */
export type RowSketchSolve = (
  document: ProjectDocument,
  sketchId: SketchId,
  options?: { signal?: AbortSignal; background?: boolean }
) => Promise<SketchSolveOutcome>;

export interface ConfigurationRowsHostProps {
  /** The model; null while no project is open. */
  document: ProjectDocument | null;
  /**
   * Whether a workspace draws from other rows (View, Assemble, or Draw
   * while a sheet lists the assembly's parts).
   */
  shown: boolean;
  /** The row View shows in place of the active one, if any. */
  viewRowId: string | null;
  /**
   * Whether each assembly part's own row is built and read: Assemble draws
   * from it, and (#2805) Draw's parts lists and balloons list from it.
   */
  assemble: boolean;
  build: BuildRowGeometry;
  solve: RowSketchSolve;
  /** Whether the model itself is built: rows wait for it. */
  ready: boolean;
  /** `useConfigurationRowGeometry`'s `retry` and `recover`. */
  retry: string;
  recover: string;
  /** Changes as a text font lands in the worker. */
  resources: string;
  /** The user's own solves, which the background check gives way to. */
  foreground?: ForegroundWork;
  onReport(report: ConfigurationRowsReport | null): void;
}

/**
 * F06 (#2463): the configuration rows built beside the active one (the row
 * View shows, each Assemble part's own) and every row's background check,
 * reported to App as they change, with what Assemble draws for its pinned
 * parts. It draws nothing. Loaded on its own once a model has a
 * configuration table, so the row builds, the check and their hooks stay
 * out of the entry chunk; until it reports, no row is built and Assemble
 * draws no pinned part (`reportedComponentRows`).
 */
function ConfigurationRowsHost({
  document,
  shown,
  viewRowId,
  assemble,
  build,
  solve,
  ready,
  retry,
  recover,
  resources,
  foreground,
  onReport
}: ConfigurationRowsHostProps) {
  const rowsDocument = shown ? document : null;
  const displayed = displayedConfigurationRowIds(rowsDocument, {
    viewRowId,
    assemble
  });
  const geometry = useConfigurationRowGeometry(
    rowsDocument,
    displayed,
    build,
    ready,
    solve,
    retry,
    recover
  );
  // The background check's builds are not the user's: its solves give way
  // to theirs (`foreground`), and are dropped in the worker once cancelled.
  const evaluate = useCallback<EvaluateRowHealth>(
    async (rowDocument, rowId, signal) =>
      rowHealthFromBuild(
        await evaluateConfigurationRow(
          rowDocument,
          rowId,
          (row, options) => build(row, { ...options, background: true }),
          signal,
          (solved, sketchId, options) =>
            solve(solved, sketchId, { ...options, background: true })
        )
      ),
    [build, solve]
  );
  // Rows this view builds anyway are read from those builds.
  const drawnRowIds = useStableRowIds(
    configurationRowsToBuild(rowsDocument, displayed)
  );
  const known = useMemo(
    () =>
      new Map(
        drawnRowIds.map(
          (rowId) => [rowId, rowHealthFromDisplay(geometry, rowId)] as const
        )
      ),
    [geometry, drawnRowIds]
  );
  const health = useConfigurationRowHealth(document, {
    viewerRowId: viewRowId,
    evaluate,
    ready,
    known,
    resources,
    ...(foreground ? { foreground } : {})
  });
  // Assemble's pinned parts, each drawn from its own row or left out.
  const componentRows = useMemo(
    () =>
      assemble && document
        ? assemblyComponentRows(document, geometry, health)
        : NO_COMPONENT_ROWS,
    [assemble, document, geometry, health]
  );
  const interference = useMemo(
    () =>
      assemble && document ? interferenceRows(document, geometry) : undefined,
    [assemble, document, geometry]
  );
  // Before paint, so App never draws a frame from another document's rows.
  useLayoutEffect(() => {
    onReport({
      document,
      geometry,
      health,
      assemble,
      componentRows,
      ...(interference ? { interference } : {})
    });
  }, [
    document,
    geometry,
    health,
    assemble,
    componentRows,
    interference,
    onReport
  ]);
  useLayoutEffect(() => () => onReport(null), [onReport]);
  return null;
}

export default memo(ConfigurationRowsHost);
