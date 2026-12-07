import { beforeAll, describe, expect, it } from 'vitest';

import { parseCadPatchProposal } from '@openzcad/ai-contracts';
import {
  CommandManager,
  commandsForCadPatch,
  composeCommands
} from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { toUserId } from '@openzcad/shared';

/**
 * A sketch whose rectangles were drawn edge-on-edge over existing lines
 * offered no profile at all: the profile builder dropped every line that
 * overlapped another, so no loop closed and Extrude had nothing to shade.
 * Overlapping stretches are now one shared edge, and both cells build as
 * solids of the drawn size.
 */

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
});

describe('extruding a sketch with overlapping lines', () => {
  it('builds both cells of rectangles that share part of an edge', async () => {
    const line = (x1: number, y1: number, x2: number, y2: number) => ({
      objectKind: 'line' as const,
      x1,
      y1,
      x2,
      y2
    });
    const manager = new CommandManager(
      createProjectDocument('Overlap', toUserId('user_overlap'))
    );
    manager.execute(
      composeCommands(
        'Build',
        commandsForCadPatch(
          manager.document,
          parseCadPatchProposal({
            proposalId: 'overlap',
            summary: 'Two rectangles on one line.',
            assumptions: [],
            operations: [
              {
                kind: 'add_sketch',
                name: 'Stacked',
                plane: 'XY',
                offset: 0,
                objects: [
                  // 10 × 5 below; its top edge runs 0..10 at y = 5.
                  line(0, 0, 10, 0),
                  line(10, 0, 10, 5),
                  line(10, 5, 0, 5),
                  line(0, 5, 0, 0),
                  // 6 × 5 above, its bottom edge drawn over 0..6 of it.
                  line(0, 5, 6, 5),
                  line(6, 5, 6, 10),
                  line(6, 10, 0, 10),
                  line(0, 10, 0, 5)
                ],
                localId: '$sketch'
              },
              {
                kind: 'add_extrude',
                name: 'Lower',
                localId: '$lower',
                sketchId: '$sketch',
                distance: 2,
                samplePoint: { x: 8, y: 2 }
              },
              {
                kind: 'add_extrude',
                name: 'Upper',
                localId: '$upper',
                sketchId: '$sketch',
                distance: 2,
                samplePoint: { x: 3, y: 8 }
              }
            ]
          })
        )
      )
    );
    const document = manager.document;
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    const volumes = document.bodyOrder.map(
      (bodyId) => derived.bodyRepresentations[bodyId]?.volume
    );
    expect(volumes).toEqual([
      expect.closeTo(10 * 5 * 2, 6),
      expect.closeTo(6 * 5 * 2, 6)
    ]);
  });

  it('accepts a closed edge drawn as two overlapping lines', async () => {
    const manager = new CommandManager(
      createProjectDocument('Overlap edge', toUserId('user_overlap'))
    );
    manager.execute(
      composeCommands(
        'Build',
        commandsForCadPatch(
          manager.document,
          parseCadPatchProposal({
            proposalId: 'overlap-edge',
            summary: 'A rectangle whose bottom edge is drawn twice, overlapping.',
            assumptions: [],
            operations: [
              {
                kind: 'add_sketch',
                name: 'Overlapping edge',
                plane: 'XY',
                offset: 0,
                objects: [
                  { objectKind: 'line', x1: 0, y1: 0, x2: 8, y2: 0 },
                  { objectKind: 'line', x1: 3, y1: 0, x2: 10, y2: 0 },
                  { objectKind: 'line', x1: 10, y1: 0, x2: 10, y2: 5 },
                  { objectKind: 'line', x1: 10, y1: 5, x2: 0, y2: 5 },
                  { objectKind: 'line', x1: 0, y1: 5, x2: 0, y2: 0 }
                ],
                localId: '$sketch'
              },
              {
                kind: 'add_extrude',
                name: 'Plate',
                localId: '$plate',
                sketchId: '$sketch',
                distance: 1,
                samplePoint: { x: 5, y: 2 }
              }
            ]
          })
        )
      )
    );
    const document = manager.document;
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    expect(
      derived.bodyRepresentations[document.bodyOrder[0]!]?.volume
    ).toBeCloseTo(50, 6);
  });
});
