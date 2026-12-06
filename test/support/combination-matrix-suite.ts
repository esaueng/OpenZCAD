import {
  appendFileSync,
  closeSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  reproduction,
  runCell,
  shrinkCell,
  summarize,
  type Cell,
  type CellOutcome,
  type CellState
} from './combination-matrix';

/** How a suite runs its cells; the generated matrix is the default. */
export interface LedgerRunner<C extends { id: string }> {
  run(adapter: ExactKernelAdapter, cell: C): Promise<CellOutcome>;
  reproduction(cell: C): string;
  /** Opt-in shrinking (`K10_SHRINK=1`); absent for hand-written families. */
  shrink?(adapter: ExactKernelAdapter, cell: C, state: CellState): Promise<C>;
}

const MATRIX_RUNNER: LedgerRunner<Cell> = {
  run: (adapter, cell) => runCell(adapter, cell),
  reproduction,
  shrink: shrinkCell
};

/** Which slice of a campaign one test file runs. */
export interface LedgerSuitePart {
  /** 1-based position of this file among `total`. */
  index: number;
  total: number;
}

export interface LedgerSuiteOptions {
  /**
   * Run every `total`-th cell starting at `index`, so one long campaign
   * spreads over several files that Vitest workers and CI shards can run side
   * by side. The parts share one ledger: each checks its own cells and the
   * ledger's cell inventory against it, and `K10_RECORD=1` merges each
   * part's cells into the file.
   */
  part?: LedgerSuitePart;
}

/** Cells the given part runs: every `total`-th, starting at `index`. */
export function partCells<C>(cells: readonly C[], part?: LedgerSuitePart): C[] {
  if (!part) return [...cells];
  const { index, total } = part;
  if (
    !Number.isInteger(total) ||
    total < 1 ||
    !Number.isInteger(index) ||
    index < 1 ||
    index > total
  )
    throw new Error(`Invalid ledger part ${index}/${total}.`);
  return cells.filter((_, position) => position % total === index - 1);
}

const LOCK_WAIT_MS = 60_000;

/** Parts record from separate Vitest workers; serialise their ledger writes. */
function withFileLock(path: string, write: () => void): void {
  const lock = `${path}.lock`;
  const deadline = Date.now() + LOCK_WAIT_MS;
  const pause = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      closeSync(openSync(lock, 'wx'));
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw error as Error;
      if (Date.now() > deadline)
        throw new Error(`Timed out waiting for ${lock}; remove it if stale.`, {
          cause: error
        });
      Atomics.wait(pause, 0, 0, 50);
    }
  }
  try {
    write();
  } finally {
    rmSync(lock, { force: true });
  }
}

/**
 * Write a recorded ledger. A part merges its cells into the ledger on disk,
 * keeping every cell's position in the generated order and dropping ids the
 * generator no longer produces; a cell another part owns that changed since
 * keeps no entry, so the inventory check fails until that part records too.
 * The file is replaced by rename, so a sibling worker reading it while its
 * suites register never sees a partial ledger, and an interrupted write
 * leaves the old one.
 */
export function writeLedger<C extends { id: string }>(
  ledgerUrl: URL,
  cells: readonly C[],
  recorded: Record<string, CellState>,
  merge: boolean
): void {
  const path = fileURLToPath(ledgerUrl);
  const write = () => {
    const current = merge
      ? (
          JSON.parse(readFileSync(path, 'utf8')) as {
            cells: Record<string, CellState>;
          }
        ).cells
      : {};
    const next: Record<string, CellState> = {};
    for (const { id } of cells) {
      const state = recorded[id] ?? current[id];
      if (state) next[id] = state;
    }
    const temporary = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(
        temporary,
        `${JSON.stringify({ summary: summarize(next), cells: next }, null, 2)}\n`
      );
      renameSync(temporary, path);
    } finally {
      rmSync(temporary, { force: true });
    }
  };
  if (merge) withFileLock(path, write);
  else write();
}

/**
 * One K10 ledger suite. Every cell must match its committed state.
 *
 * - `K10_RECORD=1` rewrites the ledger after an intended change (only when
 *   every cell ran, so a filtered run never truncates it); review the diff.
 *   A campaign split into parts records each part's cells when that part's
 *   file finishes, so run every part file to refresh the whole ledger.
 * - `K10_CELL=<id>` runs a single cell and prints its outcome.
 * - `K10_FILTER=<regex>` runs the cells whose id matches.
 * - `K10_REPORT=<path>` appends each recorded cell's evidence there.
 * - `K10_SHRINK=1` shrinks each cell that leaves its ledger state and is
 *   not qualified to the smallest history in the same state.
 */
export function defineLedgerSuite<C extends { id: string } = Cell>(
  title: string,
  ledgerUrl: URL,
  cells: readonly C[],
  runner: LedgerRunner<C> = MATRIX_RUNNER as unknown as LedgerRunner<C>,
  { part }: LedgerSuiteOptions = {}
): void {
  const ledger = JSON.parse(readFileSync(ledgerUrl, 'utf8')) as {
    cells: Record<string, CellState>;
  };
  const only = process.env.K10_CELL;
  const record = process.env.K10_RECORD === '1';
  const pattern = process.env.K10_FILTER
    ? new RegExp(process.env.K10_FILTER)
    : null;
  const owned = partCells(cells, part);
  const selected = owned.filter(
    (cell) => (!only || cell.id === only) && (!pattern || pattern.test(cell.id))
  );
  const recorded: Record<string, CellState> = {};
  const outcomes: Record<string, CellOutcome> = {};

  describe(title, () => {
    let adapter: ExactKernelAdapter;
    beforeAll(async () => {
      adapter = await createExactKernelAdapter();
    }, 120_000);
    afterAll(() => {
      adapter.dispose();
      if (!record) return;
      const lines = Object.entries(outcomes).map(
        ([id, outcome]) =>
          `${outcome.state.padEnd(15)} ${id} — ${outcome.evidence}`
      );
      const report = `${title}\n${lines.join('\n')}\n${JSON.stringify(summarize(recorded))}\n`;
      // Appended, so the suites of one file (the full campaign has two) each
      // keep their evidence in a single report.
      if (process.env.K10_REPORT)
        appendFileSync(process.env.K10_REPORT, report);
      else console.info(report);
      if (Object.keys(recorded).length === owned.length)
        writeLedger(ledgerUrl, cells, recorded, part !== undefined);
    });

    // Every part checks the shared inventory: it is cheap, it keeps a
    // `K10_CELL` or `K10_FILTER` run that selects none of a part's cells from
    // leaving an empty suite, and a part recorded alone after the generator
    // changed fails here rather than passing on a ledger missing cells.
    it('keeps every generated cell in the ledger and nothing else', () => {
      expect(Object.keys(ledger.cells).sort()).toEqual(
        cells.map((cell) => cell.id).sort()
      );
    });

    for (const cell of selected) {
      it(
        cell.id,
        async () => {
          const outcome = await runner.run(adapter, cell);
          recorded[cell.id] = outcome.state;
          outcomes[cell.id] = outcome;
          if (record || only) {
            console.info(`${cell.id}: ${outcome.state} — ${outcome.evidence}`);
            if (only) console.info(runner.reproduction(cell));
            if (record) return;
          }
          const committed = ledger.cells[cell.id];
          if (
            outcome.state !== committed &&
            process.env.K10_SHRINK === '1' &&
            outcome.state !== 'qualified' &&
            runner.shrink
          ) {
            const minimal = await runner.shrink(adapter, cell, outcome.state);
            console.info(
              `minimal history for ${cell.id}:\n${runner.reproduction(minimal)}`
            );
          }
          expect(
            outcome.state,
            `${outcome.evidence}\n${runner.reproduction(cell)}`
          ).toBe(committed);
        },
        120_000
      );
    }
  });
}
