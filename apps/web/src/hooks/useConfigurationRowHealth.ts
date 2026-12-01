import { useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectDocument } from '@openzcad/shared';
import type {
  ConfigurationRowHealth,
  EvaluateRowHealth
} from '../lib/configurationRowHealth';
import type * as RowValidationModule from '../lib/rowValidation';

type RowValidation = typeof RowValidationModule;

export interface ConfigurationRowHealthOptions {
  /** The row View shows, which is checked like a pinned one. */
  viewerRowId: string | null;
  /** Builds a row and reads its health; null while there is no worker. */
  evaluate: EvaluateRowHealth | null;
  /** Whether the model itself is built: rows wait for it. */
  ready: boolean;
  /**
   * Rows another build already answers for (Assemble's and View's own row
   * builds, `rowHealthFromDisplay`), so the same row is never built twice.
   */
  known?: ReadonlyMap<string, ConfigurationRowHealth>;
}

/**
 * F06 (#2463): each configuration row's health for the table and Assemble,
 * checked in the background after an edit (`RowValidationScheduler`). Every
 * row of the table is in the answer except the active one: the rows checked
 * (pinned, named by a drawing view, shown in View) with their health, and
 * the others `unchecked`. The check loads on its own the first time a table
 * is open; until then the answer is empty.
 */
export function useConfigurationRowHealth(
  document: ProjectDocument | null,
  { viewerRowId, evaluate, ready, known }: ConfigurationRowHealthOptions
): ReadonlyMap<string, ConfigurationRowHealth> {
  const evaluateRef = useRef(evaluate);
  evaluateRef.current = evaluate;
  const wanted = Boolean(document?.configurations && evaluate);
  const [validation, setValidation] = useState<RowValidation | null>(null);
  useEffect(() => {
    if (!wanted || validation) return;
    let live = true;
    import('../lib/rowValidation').then(
      (module) => {
        if (live) setValidation(module);
      },
      // A chunk that failed to load leaves the table without health; the
      // next model with a table asks again.
      () => undefined
    );
    return () => {
      live = false;
    };
  }, [wanted, validation]);

  const [answers, setAnswers] = useState<
    ReadonlyMap<string, ConfigurationRowHealth>
  >(() => new Map());
  const scheduler = useMemo(() => {
    if (!validation) return null;
    const created: InstanceType<RowValidation['RowValidationScheduler']> =
      new validation.RowValidationScheduler({
        evaluate: (row, rowId, signal) => {
          const run = evaluateRef.current;
          return run
            ? run(row, rowId, signal)
            : Promise.reject(new Error('Geometry worker unavailable.'));
        },
        onChange: () => setAnswers(created.answers())
      });
    return created;
  }, [validation]);
  // Cancelled, not dropped, on unmount: a StrictMode remount reuses it.
  useEffect(() => () => scheduler?.cancel(), [scheduler]);

  const rows = useStableRowIds(
    validation
      ? validation
          .configurationRowsToValidate(document, viewerRowId)
          .filter((rowId) => !known?.has(rowId))
      : []
  );

  useEffect(() => {
    scheduler?.schedule(wanted ? document : null, rows, ready);
  }, [scheduler, document, rows, ready, wanted]);

  return useMemo(() => {
    const health = new Map<string, ConfigurationRowHealth>();
    const set = document?.configurations;
    if (!set || !validation) return health;
    for (const row of set.rows) {
      if (row.id === set.activeRowId) continue;
      const answer = known?.get(row.id);
      if (answer) health.set(row.id, answer);
      else if (rows.includes(row.id))
        health.set(row.id, answers.get(row.id) ?? { kind: 'checking' });
      else health.set(row.id, { kind: 'unchecked' });
    }
    return health;
  }, [document?.configurations, validation, known, rows, answers]);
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
