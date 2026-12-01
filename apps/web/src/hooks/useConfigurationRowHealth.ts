import { useEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ProjectDocument } from '@openzcad/shared';
import type { ForegroundWork } from '../lib/backgroundWork';
import type {
  ConfigurationRowHealth,
  EvaluateRowHealth
} from '../lib/configurationRowHealth';
import {
  RowValidationScheduler,
  configurationRowsToValidate
} from '../lib/rowValidation';

export interface ConfigurationRowHealthOptions {
  /** The row View shows, checked among the first. */
  viewerRowId: string | null;
  /** Builds a row and reads its health; null while there is no worker. */
  evaluate: EvaluateRowHealth | null;
  /** Whether the model itself is built: rows wait for it. */
  ready: boolean;
  /**
   * Rows another build already answers for (Assemble's and View's own row
   * builds, `rowHealthFromDisplay`), so the same row is never built twice.
   * While that build is still `checking`, the answer the background check
   * already has for the model as it stands is given instead.
   */
  known?: ReadonlyMap<string, ConfigurationRowHealth>;
  /**
   * Changes as a text font or an imported file lands in the worker: rows
   * whose answer waited on one are built again.
   */
  resources?: string;
  /** The user's own solves, which the check gives way to. */
  foreground?: ForegroundWork;
}

/**
 * F06 (#2463): each configuration row's health for the table and Assemble,
 * checked in the background after an edit (`RowValidationScheduler`). Every
 * row of the table is in the answer except the active one, and every one
 * of them is checked: the rows something shows first. An answer is only
 * ever of `document` as it stands; until its content is read and the row
 * built for it, the row is `checking`.
 */
export function useConfigurationRowHealth(
  document: ProjectDocument | null,
  {
    viewerRowId,
    evaluate,
    ready,
    known,
    resources = '',
    foreground
  }: ConfigurationRowHealthOptions
): ReadonlyMap<string, ConfigurationRowHealth> {
  const evaluateRef = useRef(evaluate);
  evaluateRef.current = evaluate;
  const wanted = Boolean(document?.configurations && evaluate);
  // Counts the scheduler's changes: its answers are read again on each.
  const [version, changed] = useReducer((count: number) => count + 1, 0);
  const [scheduler] = useState(
    () =>
      new RowValidationScheduler({
        evaluate: (row, rowId, signal) => {
          const run = evaluateRef.current;
          return run
            ? run(row, rowId, signal)
            : Promise.reject(new Error('Geometry worker unavailable.'));
        },
        onChange: changed,
        ...(foreground ? { foreground } : {})
      })
  );
  // Cancelled, not dropped, on unmount: a StrictMode remount reuses it.
  useEffect(() => {
    const detach = scheduler.attach();
    return () => {
      detach();
      scheduler.cancel();
    };
  }, [scheduler]);

  const rows = useStableRowIds(
    configurationRowsToValidate(document, viewerRowId).filter(
      (rowId) => !known?.has(rowId)
    )
  );

  useEffect(() => {
    scheduler.schedule(wanted ? document : null, rows, ready, resources);
  }, [scheduler, document, rows, ready, wanted, resources]);

  return useMemo(() => {
    void version;
    const health = new Map<string, ConfigurationRowHealth>();
    const set = document?.configurations;
    if (!set || !wanted) return health;
    for (const row of set.rows) {
      if (row.id === set.activeRowId) continue;
      const answer = known?.get(row.id);
      health.set(
        row.id,
        answer && answer.kind !== 'checking'
          ? answer
          : scheduler.health(document, row.id)
      );
    }
    return health;
  }, [document, wanted, known, scheduler, version]);
}

/**
 * `rowIds`, as the same array while its entries stay the same. Row ids are
 * opaque: compared entry by entry, never joined into one string.
 */
export function useStableRowIds(rowIds: readonly string[]): readonly string[] {
  const rowsRef = useRef<readonly string[]>([]);
  if (
    rowIds.length !== rowsRef.current.length ||
    rowIds.some((rowId, i) => rowId !== rowsRef.current[i])
  )
    rowsRef.current = [...rowIds];
  return rowsRef.current;
}
