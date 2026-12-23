import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  addSketchFeature,
  filletEdges,
  chamferEdges,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type EdgeTopology,
  type ProjectDocument,
  type TopologySelection
} from '@openzcad/shared';
import { blendJoinFor } from '../apps/web/src/lib/blendJoin';

/**
 * Filleting two edges that meet, one after the other, is refused by the
 * kernel whichever goes first: the second edge ends on the first one's band.
 * Built in one feature they meet in a blended corner. A new fillet whose
 * edges touch the fillet that made their body therefore joins it
 * (`blendJoinFor`), naming each picked edge on that fillet's input: unchanged
 * edges by fingerprint, shortened ones by the one input edge (line or arc)
 * they were cut from.
 *
 * The union is a 30x18x24 box with an r12 cylinder standing on its corner,
 * as in the reported recording: the cylinder meets the box's top in a
 * concave arc and its side in a concave vertical line, which share a vertex.
 */

type Bounds = { lo: number[]; hi: number[] };
const bounds = (edge: EdgeTopology): Bounds => {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let index = 0; index < edge.points.length; index += 3)
    for (let axis = 0; axis < 3; axis += 1) {
      lo[axis] = Math.min(lo[axis]!, edge.points[index + axis]!);
      hi[axis] = Math.max(hi[axis]!, edge.points[index + axis]!);
    }
  return { lo, hi };
};
const near = (a: number, b: number, tolerance = 1e-3) =>
  Math.abs(a - b) <= tolerance;

/** The concave vertical line where the box's y=0 side meets the wall. */
const isWallLine = (edge: EdgeTopology) => {
  const { lo, hi } = bounds(edge);
  return (
    edge.curve?.type === 'LINE' &&
    near(lo[0]!, 12) &&
    near(hi[0]!, 12) &&
    near(lo[1]!, 0) &&
    near(hi[1]!, 0) &&
    near(lo[2]!, 0)
  );
};
/** The concave arc where the box's top meets the wall. */
const isTopArc = (edge: EdgeTopology) => {
  const { lo, hi } = bounds(edge);
  return (
    edge.curve?.type === 'CIRCLE' &&
    near(lo[2]!, 24) &&
    near(hi[2]!, 24) &&
    near(edge.curve.circle?.radius ?? 0, 12)
  );
};

const pick = (bodyId: BodyId, edge: EdgeTopology): TopologySelection => ({
  bodyId,
  kind: 'edge',
  topologyId: edge.topologyId,
  hash: edge.hash,
  ...(edge.reference ? { reference: edge.reference } : {})
});

function unionDocument(): { document: ProjectDocument; unionId: BodyId } {
  let document = createProjectDocument('Join', toUserId('user_join'));
  document = addPrimitiveFeature(document, {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 30, height: 18, depth: 24 }
  });
  const boxId = document.bodyOrder.at(-1)!;
  document = addPrimitiveFeature(document, {
    name: 'Cylinder',
    primitiveKind: 'cylinder',
    dimensions: { radius: 12, height: 40 }
  });
  const cylinderId = document.bodyOrder.at(-1)!;
  document = new CommandManager(document).execute(
    commandFactories.booleanBodies({
      name: 'Union',
      operation: 'union',
      targetBodyIds: [boxId, cylinderId]
    })
  );
  return { document, unionId: document.bodyOrder.at(-1)! };
}

function boxDocument(): { document: ProjectDocument; boxId: BodyId } {
  let document = createProjectDocument('Join box', toUserId('user_join'));
  document = addPrimitiveFeature(document, {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 30, height: 18, depth: 24 }
  });
  return { document, boxId: document.bodyOrder.at(-1)! };
}

describe('a new blend joins the blend it touches', { timeout: 300_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });
  afterAll(() => adapter.dispose?.());

  async function joinAndBuild(
    document: ProjectDocument,
    bodyId: BodyId,
    firstEdges: (edges: readonly EdgeTopology[]) => EdgeTopology[],
    secondEdges: (edges: readonly EdgeTopology[]) => EdgeTopology[],
    op: 'fillet' | 'chamfer' = 'fillet'
  ) {
    const base = await adapter.syncDocument(document);
    expect(base.warnings).toEqual([]);
    const first = firstEdges(base.bodyRepresentations[bodyId]!.topology!.edges);
    const make = op === 'fillet' ? filletEdges : chamferEdges;
    const made = make(document, {
      name: op === 'fillet' ? 'Fillet' : 'Chamfer',
      targetBodyId: bodyId,
      edgeHashes: first.map((edge) => edge.hash),
      size: 1
    });
    const built = await adapter.syncDocument(made.document);
    expect(built.warnings).toEqual([]);
    const second = secondEdges(
      built.bodyRepresentations[made.bodyId]!.topology!.edges
    );
    expect(second.length).toBeGreaterThan(0);
    const picks = second.map((edge) => pick(made.bodyId, edge));

    // Unjoined, the second blend is refused: the reason this exists.
    const alone = make(made.document, {
      name: op === 'fillet' ? 'Fillet 2' : 'Chamfer 2',
      targetBodyId: made.bodyId,
      edgeHashes: second.map((edge) => edge.hash),
      size: 1
    });
    const aloneBuilt = await adapter.syncDocument(alone.document);

    const join = blendJoinFor(
      made.document,
      built.bodyRepresentations,
      picks,
      op
    );
    expect(join).not.toBeNull();
    expect(join!.added).toBe(second.length);
    expect(join!.edgeHashes.length).toBe(first.length + second.length);
    const joined = new CommandManager(made.document).execute(
      commandFactories.updateFeature(
        {
          featureId: join!.feature.featureId,
          data: {
            edgeHashes: join!.edgeHashes,
            edgeReferences: join!.edgeReferences
          }
        },
        'Join'
      )
    );
    const joinedBuilt = await adapter.syncDocument(joined);
    return { aloneBuilt, joinedBuilt, resultId: made.bodyId };
  }

  it('the recording: the wall line after the top arc', async () => {
    const { document, unionId } = unionDocument();
    const { aloneBuilt, joinedBuilt } = await joinAndBuild(
      document,
      unionId,
      (edges) => edges.filter(isTopArc),
      (edges) => edges.filter(isWallLine)
    );
    expect(aloneBuilt.warnings.join(' ')).toMatch(/could not be created/);
    expect(joinedBuilt.warnings).toEqual([]);
  });

  it('the recording, the other way: the shortened top arc after the wall line', async () => {
    const { document, unionId } = unionDocument();
    const { aloneBuilt, joinedBuilt } = await joinAndBuild(
      document,
      unionId,
      (edges) => edges.filter(isWallLine),
      // The wall line's concave fillet leaves the arc whole and adds a
      // sliver of the same circle beyond it, outside the box; the arc the
      // user taps is the long one.
      (edges) =>
        edges
          .filter(isTopArc)
          .sort((a, b) => b.points.length - a.points.length)
          .slice(0, 1)
    );
    expect(aloneBuilt.warnings.join(' ')).toMatch(/could not be created/);
    expect(joinedBuilt.warnings).toEqual([]);
  });

  it('a box edge shortened by its neighbour fillet joins it', async () => {
    const { document, boxId } = boxDocument();
    // Two top edges meeting at the (30, 0, 24) corner.
    const front = (edges: readonly EdgeTopology[]) =>
      edges.filter((edge) => {
        const { lo, hi } = bounds(edge);
        return (
          near(lo[1]!, 0) &&
          near(hi[1]!, 0) &&
          near(lo[2]!, 24) &&
          near(hi[2]!, 24)
        );
      });
    const side = (edges: readonly EdgeTopology[]) =>
      edges.filter((edge) => {
        const { lo, hi } = bounds(edge);
        return (
          near(lo[0]!, 30) &&
          near(hi[0]!, 30) &&
          near(lo[2]!, 24) &&
          near(hi[2]!, 24)
        );
      });
    const { joinedBuilt } = await joinAndBuild(document, boxId, front, side);
    expect(joinedBuilt.warnings).toEqual([]);
  });

  /** The box's top edges at y=0 (front) and x=30 (side), on `edges`. */
  const frontTop = (edges: readonly EdgeTopology[]) =>
    edges.filter((edge) => {
      const { lo, hi } = bounds(edge);
      return (
        near(lo[1]!, 0) && near(hi[1]!, 0) && near(lo[2]!, hi[2]!) && lo[2]! > 1
      );
    });
  const sideTop = (edges: readonly EdgeTopology[]) =>
    edges.filter((edge) => {
      const { lo, hi } = bounds(edge);
      return (
        near(lo[0]!, 30) &&
        near(hi[0]!, 30) &&
        near(lo[2]!, hi[2]!) &&
        lo[2]! > 1
      );
    });

  it('finds the rounded edges by name after an upstream resize moved their hashes', async () => {
    // Review: the box grows 24 → 25 deep after the fillet; its stored hash
    // is stale, its name still finds the edge, and the side edge still
    // meets it.
    const { document, boxId } = boxDocument();
    const base = await adapter.syncDocument(document);
    const front = frontTop(base.bodyRepresentations[boxId]!.topology!.edges);
    expect(front).toHaveLength(1);
    expect(front[0]!.reference).toBeDefined();
    const made = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: boxId,
      edgeHashes: [front[0]!.hash],
      edgeReferences: [front[0]!.reference!],
      size: 1
    });
    const boxFeature = document.featureOrder[0]!;
    const resized = updateFeature(made.document, {
      featureId: boxFeature,
      data: { dimensions: { width: 30, height: 18, depth: 25 } }
    });
    const built = await adapter.syncDocument(resized);
    expect(built.warnings).toEqual([]);
    const side = sideTop(
      built.bodyRepresentations[made.bodyId]!.topology!.edges
    );
    expect(side).toHaveLength(1);
    const join = blendJoinFor(
      resized,
      built.bodyRepresentations,
      [pick(made.bodyId, side[0]!)],
      'fillet'
    );
    expect(join).not.toBeNull();
    const joined = new CommandManager(resized).execute(
      commandFactories.updateFeature(
        {
          featureId: join!.feature.featureId,
          data: {
            edgeHashes: join!.edgeHashes,
            edgeReferences: join!.edgeReferences
          }
        },
        'Join'
      )
    );
    expect((await adapter.syncDocument(joined)).warnings).toEqual([]);
  });

  it('does not join past a later step on the body', async () => {
    // Review: a Move after the fillet leaves the picked edges where the
    // fillet's input does not have them, and a later feature that names the
    // body is not re-judged by the fillet's edit.
    const { document, boxId } = boxDocument();
    const base = await adapter.syncDocument(document);
    const front = frontTop(base.bodyRepresentations[boxId]!.topology!.edges);
    const made = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: boxId,
      edgeHashes: [front[0]!.hash],
      size: 1
    });
    const moved = transformBody(made.document, {
      name: 'Move',
      targetBodyId: made.bodyId,
      translation: { x: -0.5, y: 0, z: 0 }
    });
    const built = await adapter.syncDocument(moved.document);
    expect(built.warnings).toEqual([]);
    const shown = built.bodyRepresentations[moved.bodyId]!.topology!.edges;
    const side = shown.filter((edge) => {
      const { lo, hi } = bounds(edge);
      return (
        near(lo[0]!, 29.5) &&
        near(hi[0]!, 29.5) &&
        near(lo[2]!, hi[2]!) &&
        lo[2]! > 1
      );
    });
    expect(side).toHaveLength(1);
    expect(
      blendJoinFor(
        moved.document,
        built.bodyRepresentations,
        [pick(moved.bodyId, side[0]!)],
        'fillet'
      )
    ).toBeNull();
  });

  it('does not join when a later sketch stands on the body', async () => {
    // Re-check: a sketch keeps its plane (and linked edges) on the sketch
    // and its objects, not on its feature's data.
    const { document, boxId } = boxDocument();
    const base = await adapter.syncDocument(document);
    const front = frontTop(base.bodyRepresentations[boxId]!.topology!.edges);
    const made = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: boxId,
      edgeHashes: [front[0]!.hash],
      size: 1
    });
    const built = await adapter.syncDocument(made.document);
    const result = built.bodyRepresentations[made.bodyId]!.topology!;
    const side = sideTop(result.edges);
    expect(side).toHaveLength(1);
    const face = result.faces[0]!;
    const sketched = addSketchFeature(made.document, {
      name: 'Sketch',
      planeRef: {
        type: 'face',
        bodyId: made.bodyId,
        faceHash: face.hash,
        sourceArea: 1,
        sourceCenter: { x: 0, y: 0, z: 0 },
        sourceNormal: { x: 0, y: 0, z: 1 },
        frame: {
          origin: { x: 0, y: 0, z: 0 },
          xAxis: { x: 1, y: 0, z: 0 },
          yAxis: { x: 0, y: 1, z: 0 },
          zAxis: { x: 0, y: 0, z: 1 }
        }
      }
    });
    // Without the sketch the side edge joins; with it, it does not.
    expect(
      blendJoinFor(
        made.document,
        built.bodyRepresentations,
        [pick(made.bodyId, side[0]!)],
        'fillet'
      )
    ).not.toBeNull();
    expect(
      blendJoinFor(
        sketched.document,
        built.bodyRepresentations,
        [pick(made.bodyId, side[0]!)],
        'fillet'
      )
    ).toBeNull();
  });

  it('joins past an unlinked copy of a body edge, not past a linked one', async () => {
    // Re-check: an unlinked projection keeps its source body only as
    // provenance; a linked one is re-projected from the body on rebuild.
    const { document, boxId } = boxDocument();
    const base = await adapter.syncDocument(document);
    const front = frontTop(base.bodyRepresentations[boxId]!.topology!.edges);
    const made = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: boxId,
      edgeHashes: [front[0]!.hash],
      size: 1
    });
    const built = await adapter.syncDocument(made.document);
    const side = sideTop(
      built.bodyRepresentations[made.bodyId]!.topology!.edges
    );
    expect(side[0]!.reference).toBeDefined();
    const source = { bodyId: made.bodyId, edgeReference: side[0]!.reference! };
    const projected = (mode: 'linked' | 'unlinked') =>
      addSketchFeature(made.document, {
        name: 'Sketch',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'line',
            x1: 30,
            y1: 1,
            x2: 30,
            y2: 18,
            projection: { mode, source }
          }
        ]
      }).document;
    const joinWith = (doc: ProjectDocument) =>
      blendJoinFor(
        doc,
        built.bodyRepresentations,
        [pick(made.bodyId, side[0]!)],
        'fillet'
      );
    expect(joinWith(projected('unlinked'))).not.toBeNull();
    expect(joinWith(projected('linked'))).toBeNull();
  });

  it('stores current fingerprints when an upstream turn moved a stored one onto the picked edge', async () => {
    // Re-check: a square box, turned a quarter turn by a Move before the
    // fillet after the fillet was made. The named rounded edge moves, and
    // another edge takes its old fingerprint; joining that edge must not
    // store the same hash twice.
    let document = createProjectDocument('Join turn', toUserId('user_join'));
    document = addPrimitiveFeature(document, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 24 }
    });
    const boxId = document.bodyOrder.at(-1)!;
    const moved = transformBody(document, {
      name: 'Move',
      targetBodyId: boxId,
      translation: { x: 0, y: 0, z: 0 },
      rotationDeg: { x: 0, y: 0, z: 0 },
      pivot: { x: 10, y: 10, z: 12 }
    });
    const moveId = moved.document.featureOrder.at(-1)!;
    const base = await adapter.syncDocument(moved.document);
    expect(base.warnings).toEqual([]);
    const front = frontTop(
      base.bodyRepresentations[moved.bodyId]!.topology!.edges
    );
    expect(front).toHaveLength(1);
    expect(front[0]!.reference).toBeDefined();
    const made = filletEdges(moved.document, {
      name: 'Fillet',
      targetBodyId: moved.bodyId,
      edgeHashes: [front[0]!.hash],
      edgeReferences: [front[0]!.reference!],
      size: 1
    });
    const turned = updateFeature(made.document, {
      featureId: moveId,
      data: {
        transform: {
          translation: { x: 0, y: 0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 90 },
          pivot: { x: 10, y: 10, z: 12 }
        }
      }
    });
    const built = await adapter.syncDocument(turned);
    expect(built.warnings).toEqual([]);
    // The edge at the stored edge's old place, y = 0 along the top.
    const atOldPlace = frontTop(
      built.bodyRepresentations[made.bodyId]!.topology!.edges
    );
    expect(atOldPlace).toHaveLength(1);
    const join = blendJoinFor(
      turned,
      built.bodyRepresentations,
      [pick(made.bodyId, atOldPlace[0]!)],
      'fillet'
    );
    expect(join).not.toBeNull();
    expect(new Set(join!.edgeHashes).size).toBe(join!.edgeHashes.length);
    const joined = new CommandManager(turned).execute(
      commandFactories.updateFeature(
        {
          featureId: join!.feature.featureId,
          data: {
            edgeHashes: join!.edgeHashes,
            edgeReferences: join!.edgeReferences
          }
        },
        'Join'
      )
    );
    expect((await adapter.syncDocument(joined)).warnings).toEqual([]);
  });

  it('does not join an edge that stays clear of the blend', async () => {
    const { document, boxId } = boxDocument();
    const base = await adapter.syncDocument(document);
    const edges = base.bodyRepresentations[boxId]!.topology!.edges;
    const top = edges.find((edge) => {
      const { lo, hi } = bounds(edge);
      return (
        near(lo[1]!, 0) &&
        near(hi[1]!, 0) &&
        near(lo[2]!, 24) &&
        near(hi[2]!, 24)
      );
    })!;
    const made = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: boxId,
      edgeHashes: [top.hash],
      size: 1
    });
    const built = await adapter.syncDocument(made.document);
    // The bottom edge opposite: no shared vertex with the band.
    const far = built.bodyRepresentations[made.bodyId]!.topology!.edges.find(
      (edge) => {
        const { lo, hi } = bounds(edge);
        return (
          near(lo[1]!, 18) &&
          near(hi[1]!, 18) &&
          near(lo[2]!, 0) &&
          near(hi[2]!, 0)
        );
      }
    )!;
    expect(
      blendJoinFor(
        made.document,
        built.bodyRepresentations,
        [pick(made.bodyId, far)],
        'fillet'
      )
    ).toBeNull();
    // A chamfer never joins a fillet.
    const sideEdge = built.bodyRepresentations[
      made.bodyId
    ]!.topology!.edges.find((edge) => {
      const { lo, hi } = bounds(edge);
      return (
        near(lo[0]!, 30) &&
        near(hi[0]!, 30) &&
        near(lo[2]!, 24) &&
        near(hi[2]!, 24)
      );
    })!;
    expect(
      blendJoinFor(
        made.document,
        built.bodyRepresentations,
        [pick(made.bodyId, sideEdge)],
        'chamfer'
      )
    ).toBeNull();
  });
});
