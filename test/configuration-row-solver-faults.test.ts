import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  assemblyInterferenceOperands,
  attachDerivedState
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { exportFailureReader } from '../apps/web/src/lib/rowExportScope';
import { solvedConfigurationRow } from '../apps/web/src/lib/sketch/parameterResolve';
import type * as GcsSketchDocument from '../packages/kernel-adapter/src/gcs-sketch-document';
import { pinnedPegDocument } from './support/projected-edge';

/**
 * F06 (#2464): the solver that solves a linked sheet against a row's own
 * edges during the rebuild can throw (a worker lost, a kernel fault). That
 * says nothing of the row: it is tried once more, and a second throw is a
 * failure of the moment. A named export is refused as transient, a sweep
 * never holds the row, and nothing is checkpointed from the feature on, so
 * the next build solves it again.
 */
const faults = vi.hoisted(() => ({ remaining: 0 }));

vi.mock('../packages/kernel-adapter/src/gcs-sketch-document', async (load) => {
  const actual = await load<typeof GcsSketchDocument>();
  return {
    ...actual,
    solveDocumentSketchWithGcs: (
      ...args: Parameters<typeof actual.solveDocumentSketchWithGcs>
    ) => {
      if (faults.remaining > 0) {
        faults.remaining -= 1;
        throw new Error('The sketch solver faulted.');
      }
      return actual.solveDocumentSketchWithGcs(...args);
    }
  };
});

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter({
    solveConfigurationRowSketches: solvedConfigurationRow
  });
}, 120_000);

afterAll(() => {
  adapter.dispose();
});

const TRANSIENT =
  'The sketches of configuration “Wide” could not be solved just now (The sketch solver faulted.). Try again.';

describe(
  'a sketch solver fault while a row rebuilds (#2464)',
  { timeout: 180_000 },
  () => {
    it('refuses a named export as transient, and writes the row once the solver answers', async () => {
      const { document, blockId, pegId } = await pinnedPegDocument(adapter);
      faults.remaining = 2;
      const refused = await adapter.planExactExport(
        document,
        { rowId: 'row_wide' },
        { failures: exportFailureReader }
      );
      expect(refused).toMatchObject({
        bodyIds: [],
        refusal: TRANSIENT,
        transient: true
      });
      expect(faults.remaining).toBe(0);

      // Nothing of the faulted build was kept: Wide builds its Peg now.
      const plan = await adapter.planExactExport(
        document,
        { rowId: 'row_wide' },
        { failures: exportFailureReader }
      );
      expect(plan.refusal).toBeNull();
      expect(plan.transient).toBeUndefined();
      expect([...plan.bodyIds].sort()).toEqual([blockId, pegId].sort());

      // One fault is tried again on the spot (a model of its own, so its
      // Wide is built afresh).
      const again = await pinnedPegDocument(adapter);
      faults.remaining = 1;
      const retried = await adapter.planExactExport(
        again.document,
        { rowId: 'row_wide' },
        { failures: exportFailureReader }
      );
      expect(retried.refusal).toBeNull();
      expect(faults.remaining).toBe(0);
    });

    it('checks a sweep row again once the solver answers', async () => {
      const { document } = await pinnedPegDocument(adapter);
      const live = attachDerivedState(
        document,
        await adapter.syncDocument(document)
      );
      const { operands } = assemblyInterferenceOperands(live);
      const components = operands.map(({ componentId, bodyId }) => ({
        componentId,
        bodyId
      }));
      const position = {
        at: 0,
        matrices: Object.fromEntries(
          operands.map((operand) => [operand.componentId, operand.matrix])
        ),
        pairs: [['c_block', 'c_peg'] as [string, string]]
      };
      // A model of its own (pinnedPegDocument makes a new project), so
      // no earlier build of Wide is checkpointed.
      const sweep = live;
      faults.remaining = 2;
      const first = await adapter.assemblyInterferenceSweep(
        sweep,
        components,
        [position],
        'sweep_solver_fault'
      );
      expect(faults.remaining).toBe(0);
      expect(first.positions[0]!.pairs[0]!.verdict).toMatchObject({
        kind: 'unknown',
        reason: 'configuration_unavailable'
      });
      expect(first.provisional).toBe(true);
      expect(first.unbuilt).toBeUndefined();
      const second = await adapter.assemblyInterferenceSweep(
        sweep,
        components,
        [position],
        'sweep_solver_fault'
      );
      expect(second.positions[0]!.pairs[0]!.verdict.kind).toBe('clear');
      expect(second.provisional).toBeUndefined();
    });
  }
);
