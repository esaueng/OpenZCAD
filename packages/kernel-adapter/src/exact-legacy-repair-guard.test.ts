import { describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  customFeatureBody,
  extrudeSketch,
  mirrorBody,
  transformBody
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type BooleanKeepOriginals,
  type ProjectDocument,
  type SketchPlaneRef
} from '@openzcad/shared';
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

function multiToolCut(keepOriginals?: BooleanKeepOriginals) {
  let start = box(createProjectDocument('Guard', user), 'Block');
  const block = start.bodyId;
  const a = box(start.document, 'A');
  const b = box(a.document, 'B');
  start = b;
  const cut = booleanBodies(start.document, {
    name: 'Drill',
    operation: 'subtract',
    targetBodyIds: [block, a.bodyId, b.bodyId],
    ...(keepOriginals ? { keepOriginals } : {})
  });
  return { ...cut, block, tools: [a.bodyId, b.bodyId] as const };
}

/** A face plane on `bodyId`, as a sketch or datum stores it. */
function faceOn(bodyId: BodyId) {
  return {
    type: 'face' as const,
    bodyId,
    faceHash: 42,
    sourceArea: 100,
    sourceCenter: { x: 0, y: 0, z: 10 },
    sourceNormal: { x: 0, y: 0, z: 1 },
    frame: {
      origin: { x: 0, y: 0, z: 10 },
      xAxis: { x: 1, y: 0, z: 0 },
      yAxis: { x: 0, y: 1, z: 0 },
      zAxis: { x: 0, y: 0, z: 1 }
    }
  };
}

/** A new body extruded from a square sketched on `planeRef`. */
function extrudedOn(document: ProjectDocument, planeRef: SketchPlaneRef) {
  const sketch = addSketchFeature(document, {
    name: 'Boss sketch',
    planeRef,
    objects: [
      { objectKind: 'rectangle', centerX: 0, centerY: 0, width: 2, height: 2 }
    ]
  });
  return extrudeSketch(sketch.document, {
    name: 'Boss',
    sketchId: sketch.sketchId,
    distance: 5,
    operation: 'new-body'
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

  it('follows a sketch attached to a face of the cut (#2506)', () => {
    const cut = multiToolCut();
    const boss = extrudedOn(cut.document, faceOn(cut.bodyId));
    expect(guarded(boss.document, boss.bodyId)).toBe(true);
    // The same extrusion sketched on a canonical plane has no such history.
    const plain = extrudedOn(cut.document, {
      type: 'canonical',
      plane: 'XY',
      offset: 0
    });
    expect(guarded(plain.document, plain.bodyId)).toBe(false);
    // Nor on a face of a body the cut never touched.
    const plate = box(cut.document, 'Plate');
    const onPlate = extrudedOn(plate.document, faceOn(plate.bodyId));
    expect(guarded(onPlate.document, onPlate.bodyId)).toBe(false);
  });

  it('reads a sketch where it was placed, before a later cut (review)', () => {
    // A sketch on the block, placed before the block is cut, resolves on the
    // uncut block; the cut between it and its extrusion is not its history.
    let start = box(createProjectDocument('Early sketch', user), 'Block');
    const block = start.bodyId;
    const sketch = addSketchFeature(start.document, {
      name: 'Early',
      planeRef: faceOn(block),
      objects: [
        { objectKind: 'rectangle', centerX: 0, centerY: 0, width: 2, height: 2 }
      ]
    });
    const a = box(sketch.document, 'A');
    start = box(a.document, 'B');
    const cut = booleanBodies(start.document, {
      name: 'Drill',
      operation: 'subtract',
      targetBodyIds: [block, a.bodyId, start.bodyId]
    });
    const boss = extrudeSketch(cut.document, {
      name: 'Boss',
      sketchId: sketch.sketchId,
      distance: 5,
      operation: 'new-body'
    });
    expect(guarded(boss.document, boss.bodyId)).toBe(false);
    // Re-placed on the cut's result, the same sketch does reach the cut.
    const moved = structuredClone(boss.document);
    for (const node of Object.values(moved.nodes)) {
      if (node.kind === 'sketch' && node.sketchId === sketch.sketchId) {
        node.planeRef = faceOn(cut.bodyId);
      }
    }
    expect(guarded(moved, boss.bodyId)).toBe(true);
  });

  it('follows a sketch on a datum plane offset from the cut (#2506)', () => {
    const cut = multiToolCut();
    const datum = addDatumPlane(cut.document, {
      name: 'Datum',
      definition: {
        kind: 'offset',
        source: {
          ...faceOn(cut.bodyId),
          faceReference: {} as never,
          sourceCentroid: { x: 0, y: 0, z: 10 }
        },
        offset: 3
      }
    });
    const boss = extrudedOn(datum.document, {
      type: 'datum',
      datumFeatureId: datum.featureId
    });
    expect(guarded(boss.document, boss.bodyId)).toBe(true);
  });

  it('follows a sketch that projects an edge of the cut (#2506)', () => {
    const cut = multiToolCut();
    const plain = extrudedOn(cut.document, {
      type: 'canonical',
      plane: 'XY',
      offset: 0
    });
    expect(guarded(plain.document, plain.bodyId)).toBe(false);
    // The sketch's square traces an edge of the cut. The guard reads only
    // the ids, so the edge's lineage is left out here.
    const projected = structuredClone(plain.document);
    for (const node of Object.values(projected.nodes)) {
      if (node.kind === 'sketch-object') {
        (node.data as { projection?: unknown }).projection = {
          mode: 'linked',
          source: { bodyId: cut.bodyId, edgeReference: {} }
        };
      }
    }
    expect(guarded(projected, plain.bodyId)).toBe(true);
  });

  it('does not hold for a tool a Keep Tools cut only read (#2506)', () => {
    const kept = multiToolCut('tools');
    // The tools stay live and unchanged under their own ids.
    for (const tool of kept.tools) {
      expect(guarded(kept.document, tool)).toBe(false);
    }
    // The cut's result still descends from it.
    expect(guarded(kept.document, kept.bodyId)).toBe(true);
    // Keeping everything leaves the target unchanged too, never the result.
    const all = multiToolCut('all');
    expect(guarded(all.document, all.block)).toBe(false);
    expect(guarded(all.document, all.tools[0])).toBe(false);
    expect(guarded(all.document, all.bodyId)).toBe(true);
    // A tool joined into the result later does carry the cut.
    const union = booleanBodies(kept.document, {
      name: 'Join',
      operation: 'union',
      targetBodyIds: [kept.tools[0], kept.bodyId]
    });
    expect(guarded(union.document, union.bodyId)).toBe(true);
  });

  it('declares no body from a custom input named like a body id (#2506)', () => {
    const script = {
      id: 'fixture',
      version: '1.0.0',
      api: 1 as const,
      source: 'export default () => {}',
      digest: 'sha256-0'
    };
    const plate = box(createProjectDocument('Custom', user), 'Plate');
    const custom = customFeatureBody(plate.document, {
      name: 'Script',
      targetBodyId: plate.bodyId,
      script,
      inputs: { fixtureBodyId: '0.1 mm' }
    });
    const tool = box(custom.document, 'Tool');
    const pairwise = booleanBodies(tool.document, {
      name: 'Pairwise',
      operation: 'subtract',
      targetBodyIds: [custom.bodyId, tool.bodyId]
    });
    expect(guarded(pairwise.document, pairwise.bodyId)).toBe(false);
    // A real body's id there is still read as a mention, so the guard
    // stays coarse.
    const cut = multiToolCut();
    const other = box(cut.document, 'Other');
    const reads = customFeatureBody(other.document, {
      name: 'Script',
      targetBodyId: other.bodyId,
      script,
      inputs: { fixtureBodyId: cut.bodyId }
    });
    expect(guarded(reads.document, reads.bodyId)).toBe(true);
  });
});
