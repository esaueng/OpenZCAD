import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  mirrorBody,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';
import { descendsFromMultiToolSubtract } from './exact-legacy-repair-guard';

/**
 * The owner's coarse guard (review of #2504): a hash-only pick is never
 * upgraded by the legacy repair when its target body has a Subtract of three
 * or more operands anywhere in its history, however many features lie
 * between. It reads the feature graph, never edge names.
 */
const user = toUserId('user_legacy_repair_guard');

function box(document: ProjectDocument, name: string) {
  const next = addPrimitiveFeature(document, {
    name,
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  return { document: next, bodyId: next.bodyOrder.at(-1)! };
}

/** A chamfer on `bodyId`, and the guard's verdict for it. */
function guarded(document: ProjectDocument, bodyId: BodyId): boolean {
  const chamfered = chamferEdges(document, {
    name: 'Chamfer',
    targetBodyId: bodyId,
    edgeHashes: [1234567],
    size: 1
  });
  const feature = Object.values(chamfered.document.nodes).find(
    (node) => node.kind === 'feature' && node.name === 'Chamfer'
  ) as { featureId: string };
  return descendsFromMultiToolSubtract(
    chamfered.document,
    feature.featureId as never,
    bodyId
  );
}

function multiToolCut() {
  let start = box(createProjectDocument('Guard', user), 'Block');
  const block = start.bodyId;
  const a = box(start.document, 'A');
  const b = box(a.document, 'B');
  start = b;
  return booleanBodies(start.document, {
    name: 'Drill',
    operation: 'subtract',
    targetBodyIds: [block, a.bodyId, b.bodyId]
  });
}

describe('legacy repair guard', () => {
  it('holds through later booleans, Moves and mirrors', () => {
    const cut = multiToolCut();
    expect(guarded(cut.document, cut.bodyId)).toBe(true);
    // A later two-operand Subtract republishes the names under its own id.
    const tool = box(cut.document, 'Tool');
    const second = booleanBodies(tool.document, {
      name: 'Second',
      operation: 'subtract',
      targetBodyIds: [cut.bodyId, tool.bodyId]
    });
    expect(guarded(second.document, second.bodyId)).toBe(true);
    const moved = transformBody(second.document, {
      name: 'Move',
      targetBodyId: second.bodyId,
      translation: { x: 1, y: 0, z: 0 }
    });
    expect(guarded(moved.document, moved.bodyId)).toBe(true);
    const mirrored = mirrorBody(moved.document, {
      name: 'Mirror',
      targetBodyId: moved.bodyId,
      plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
    });
    expect(guarded(mirrored.document, mirrored.bodyId)).toBe(true);
    // The cut's result used as a tool still contributes to the target.
    const other = box(mirrored.document, 'Other');
    const union = booleanBodies(other.document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [other.bodyId, mirrored.bodyId]
    });
    expect(guarded(union.document, union.bodyId)).toBe(true);
  });

  it('does not hold for a body with no multi-tool Subtract in its history', () => {
    const cut = multiToolCut();
    // A separate body in the same document, cut by one tool.
    const plate = box(cut.document, 'Plate');
    const tool = box(plate.document, 'Tool');
    const pairwise = booleanBodies(tool.document, {
      name: 'Pairwise',
      operation: 'subtract',
      targetBodyIds: [plate.bodyId, tool.bodyId]
    });
    expect(guarded(pairwise.document, pairwise.bodyId)).toBe(false);
    // Nor for a three-operand union.
    let start = box(createProjectDocument('Union', user), 'P');
    const p = start.bodyId;
    const q = box(start.document, 'Q');
    start = box(q.document, 'R');
    const union = booleanBodies(start.document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [p, q.bodyId, start.bodyId]
    });
    expect(guarded(union.document, union.bodyId)).toBe(false);
  });

  it('follows a linked copy stamp that the body order no longer lists (review)', () => {
    const cut = multiToolCut();
    const copies = transformBody(cut.document, {
      name: 'Copies',
      targetBodyId: cut.bodyId,
      translation: { x: 20, y: 0, z: 0 },
      copy: true,
      stamps: 2
    });
    const copy = Object.values(copies.document.nodes).find(
      (node) => node.kind === 'feature' && node.name === 'Copies'
    ) as { data: { stampBodyIds?: BodyId[] } };
    const stamp = copy.data.stampBodyIds![0]!;
    const tool = box(copies.document, 'Tool');
    const second = booleanBodies(tool.document, {
      name: 'Second',
      operation: 'subtract',
      targetBodyIds: [stamp, tool.bodyId]
    });
    const listed = {
      ...second.document,
      bodyOrder: second.document.bodyOrder.filter((id) => id !== stamp)
    };
    expect(guarded(listed, second.bodyId)).toBe(true);
  });

  it('holds when a body in the history has no declared origin', () => {
    const plate = box(createProjectDocument('Orphan', user), 'Plate');
    const tool = box(plate.document, 'Tool');
    const cut = booleanBodies(tool.document, {
      name: 'Pairwise',
      operation: 'subtract',
      targetBodyIds: [plate.bodyId, tool.bodyId]
    });
    expect(guarded(cut.document, cut.bodyId)).toBe(false);
    // The tool's primitive is gone from the history: nothing says where the
    // tool came from.
    const orphaned = structuredClone(cut.document);
    for (const [id, node] of Object.entries(orphaned.nodes)) {
      if (node.kind === 'feature' && node.name === 'Tool') {
        delete orphaned.nodes[id];
      }
    }
    expect(guarded(orphaned, cut.bodyId)).toBe(true);
  });
});
