import { beforeAll, describe, expect, it } from 'vitest';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSplitFeature,
  createProjectDocument,
  datumPlaneDependents,
  deleteFeature,
  listFeaturesInOrder,
  normalizeDocument,
  splitPiecesFor,
  updateFeature
} from '@openzcad/document-core';
import {
  CommandManager,
  commandFactories,
  replayCommands
} from '@openzcad/command-system';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  allSplitSides,
  FEATURE_SUPPRESSED_METADATA_KEY,
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  splitPieceNodeId,
  splitPiecesProblem,
  toUserId,
  type BodyId,
  type ModelingPlaneReference,
  type ProjectDocument
} from '@openzcad/shared';

/**
 * M11 (schema v170): a Split by several tools in one step. Every expected
 * volume is an independent closed form, never a recorded kernel value.
 *
 * A 10 mm cube [0,10]³ cut by x = 5 and y = 5 is four 5 × 5 × 10 columns of
 * 250 mm³ (1000 in all); by the three mid-planes it is eight 5 mm cubes of
 * 125 mm³. Cut by x = 3 and x = 7 it is three slabs, 300 / 400 / 300: the
 * cell beyond x = 7 but short of x = 3 is empty.
 */
const CUBE = 1000;

const plane = (axis: 'x' | 'y' | 'z', at: number): ModelingPlaneReference => ({
  origin: {
    x: axis === 'x' ? at : 0,
    y: axis === 'y' ? at : 0,
    z: axis === 'z' ? at : 0
  },
  normal: {
    x: axis === 'x' ? 1 : 0,
    y: axis === 'y' ? 1 : 0,
    z: axis === 'z' ? 1 : 0
  }
});

function cube(): { document: ProjectDocument; cubeId: BodyId } {
  const document = addPrimitiveFeature(
    createProjectDocument('Multi split', toUserId('user_multi_split')),
    {
      name: 'Cube',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    }
  );
  return { document, cubeId: document.bodyOrder[0]! };
}

function bodyName(
  document: ProjectDocument,
  bodyId: BodyId
): string | undefined {
  return Object.values(document.nodes).find(
    (node) => node.kind === 'body' && node.bodyId === bodyId
  )?.name;
}

function splitData(document: ProjectDocument) {
  const feature = listFeaturesInOrder(document).at(-1)!;
  if (feature.data.featureKind !== 'split') throw new Error('not a split');
  return { feature, data: feature.data };
}

describe('Split by several tools: document contract', () => {
  it('claims the current schema', () => {
    expect(PROJECT_DOCUMENT_SCHEMA_VERSION).toBeGreaterThanOrEqual(170);
  });

  it('stores a one-plane Split exactly as before, and replays it byte for byte', () => {
    const { document, cubeId } = cube();
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.splitBody({
        name: 'Split',
        targetBodyId: cubeId,
        plane: plane('x', 5)
      })
    );
    const { data } = splitData(manager.document);
    expect(Object.keys(data).sort()).toEqual(
      ['featureKind', 'plane', 'secondBodyId', 'targetBodyId'].sort()
    );
    const replayed = replayCommands(document, manager.document.commandLog);
    expect(JSON.stringify(replayed.nodes)).toBe(
      JSON.stringify(manager.document.nodes)
    );
    expect(replayed.bodyOrder).toEqual(manager.document.bodyOrder);
  });

  it('makes one body per piece, numbered in piece order', () => {
    const { document, cubeId } = cube();
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: plane('x', 5),
      tools: [plane('y', 5)],
      pieceSides: allSplitSides(2)
    });
    const { feature, data } = splitData(split.document);
    expect(data.pieces?.map((piece) => piece.sides)).toEqual([
      '++',
      '+-',
      '-+',
      '--'
    ]);
    const bodies = data.pieces!.map((piece) => piece.bodyId);
    expect(bodies[0]).toBe(feature.bodyId);
    expect(bodies[1]).toBe(data.secondBodyId);
    expect(split.document.bodyOrder.slice(-4)).toEqual(bodies);
    const source = bodyName(document, cubeId);
    expect(bodies.map((bodyId) => bodyName(split.document, bodyId))).toEqual(
      [1, 2, 3, 4].map((index) => `${source} (piece ${index})`)
    );
    for (const bodyId of bodies.slice(2)) {
      expect(split.document.nodes[splitPieceNodeId(bodyId)]?.kind).toBe('body');
    }
  });

  it('refuses tools and pieces that do not fit together', () => {
    const tools = [plane('y', 5)];
    const piece = (sides: string, bodyId: string) => ({
      sides,
      bodyId: bodyId as BodyId
    });
    expect(
      splitPiecesProblem({
        tools,
        pieces: [piece('+-', 'a'), piece('++', 'b')],
        secondBodyId: 'b'
      })
    ).toMatch(/side order/);
    expect(
      splitPiecesProblem({
        tools,
        pieces: [piece('+', 'a'), piece('-', 'b')],
        secondBodyId: 'b'
      })
    ).toMatch(/one side/);
    expect(
      splitPiecesProblem({
        tools,
        pieces: [piece('++', 'a'), piece('+-', 'c')],
        secondBodyId: 'b'
      })
    ).toMatch(/second body/);
    expect(splitPiecesProblem({ tools: [], pieces: [] })).toMatch(
      /at least one tool/
    );
  });

  it('refuses a v168 document that cuts by several tools', () => {
    const { document, cubeId } = cube();
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: plane('x', 5),
      tools: [plane('y', 5)],
      pieceSides: allSplitSides(2)
    }).document;
    expect(() =>
      normalizeDocument({
        ...split,
        schemaVersion: 169
      } as unknown as ProjectDocument)
    ).toThrow('Splits by several tools require project schema v170 or newer.');
    expect(() => normalizeDocument(split)).not.toThrow();
  });

  it('adds and removes a tool as one undoable step each, keeping the pieces it keeps', () => {
    const { document, cubeId } = cube();
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.splitBody({
        name: 'Split',
        targetBodyId: cubeId,
        plane: plane('x', 5)
      })
    );
    const oneTool = manager.document;
    const { feature, data } = splitData(oneTool);
    const sides = allSplitSides(2);
    manager.execute(
      commandFactories.updateFeature({
        featureId: feature.featureId,
        data: {
          featureKind: 'split',
          tools: [plane('y', 5)],
          pieces: splitPiecesFor(sides, feature.bodyId!, data)
        }
      })
    );
    const twoTools = splitData(manager.document).data;
    const bodies = twoTools.pieces!.map((piece) => piece.bodyId);
    expect(bodies.slice(0, 2)).toEqual([feature.bodyId, data.secondBodyId]);
    // The halves, still named as halves, take piece names beside the rest.
    const source = bodyName(document, cubeId);
    expect(bodies.map((bodyId) => bodyName(manager.document, bodyId))).toEqual(
      [1, 2, 3, 4].map((index) => `${source} (piece ${index})`)
    );
    expect(manager.document.bodyOrder.slice(-4)).toEqual(bodies);
    // Replay makes the same nodes, ids included.
    const replayed = replayCommands(document, manager.document.commandLog);
    expect(JSON.stringify(replayed.nodes)).toBe(
      JSON.stringify(manager.document.nodes)
    );
    // Removing the tool again drops the pieces past the first two.
    manager.execute(
      commandFactories.updateFeature({
        featureId: feature.featureId,
        data: { featureKind: 'split' },
        clearData: ['tools', 'pieces']
      })
    );
    expect(splitData(manager.document).data.tools).toBeUndefined();
    for (const bodyId of bodies.slice(2)) {
      expect(manager.document.bodyOrder).not.toContain(bodyId);
      expect(manager.document.nodes[splitPieceNodeId(bodyId)]).toBeUndefined();
    }
    manager.undo();
    expect(splitData(manager.document).data.pieces).toHaveLength(4);
    manager.undo();
    expect(JSON.stringify(manager.document.nodes)).toBe(
      JSON.stringify(oneTool.nodes)
    );
    expect(manager.document.bodyOrder).toEqual(oneTool.bodyOrder);
  });

  it('refuses a patch that stores tools without pieces, or moves the second body', () => {
    const { document, cubeId } = cube();
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: plane('x', 5)
    });
    const featureId = splitData(split.document).feature.featureId;
    expect(() =>
      updateFeature(split.document, {
        featureId,
        data: { featureKind: 'split', tools: [plane('y', 5)] }
      })
    ).toThrow(/tools and its pieces together/);
    expect(() =>
      updateFeature(split.document, {
        featureId,
        data: {
          featureKind: 'split',
          tools: [plane('y', 5)],
          pieces: [
            { sides: '++', bodyId: split.bodyId },
            { sides: '+-', bodyId: 'body_other' as BodyId }
          ]
        }
      })
    ).toThrow(/second piece must be its second body/);
  });

  // Review finding: a patch may not hand a new piece another body's id.
  it('refuses a new piece that takes a body the document already has', () => {
    const { document, cubeId } = cube();
    const other = addPrimitiveFeature(document, {
      name: 'Other',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    });
    const otherId = other.bodyOrder.at(-1)!;
    const split = addSplitFeature(other, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: plane('x', 5)
    });
    const { feature, data } = splitData(split.document);
    expect(() =>
      updateFeature(split.document, {
        featureId: feature.featureId,
        data: {
          featureKind: 'split',
          tools: [plane('y', 5)],
          pieces: [
            { sides: '++', bodyId: feature.bodyId! },
            { sides: '+-', bodyId: data.secondBodyId },
            { sides: '-+', bodyId: otherId }
          ]
        }
      })
    ).toThrow(/cannot take body .* which already exists/);
  });

  // Review finding: a patch that does not name its kind is gated too.
  it('refuses to replay tools onto a v169 document, however the patch is named', () => {
    const { document, cubeId } = cube();
    const old = {
      ...document,
      schemaVersion: 169
    } as unknown as ProjectDocument;
    const manager = new CommandManager(old);
    manager.execute(
      commandFactories.splitBody({
        name: 'Split',
        targetBodyId: cubeId,
        plane: plane('x', 5)
      })
    );
    const { feature, data } = splitData(manager.document);
    const patch = {
      featureId: feature.featureId,
      data: {
        tools: [plane('y', 5)],
        pieces: splitPiecesFor(allSplitSides(2), feature.bodyId!, data)
      }
    };
    expect(() => updateFeature(manager.document, patch as never)).toThrow(
      'Splits by several tools require project schema v170 or newer.'
    );
    const log = [
      ...manager.document.commandLog,
      {
        ...manager.document.commandLog.at(-1)!,
        id: 'cmd_untagged_tools',
        kind: 'feature.update',
        payload: patch
      }
    ];
    expect(() => replayCommands(old, log as never)).toThrow(
      /Splits by several tools require project schema v170/
    );
  });

  it('names a Split among the users of a datum it cuts by', () => {
    const { document, cubeId } = cube();
    const datum = addDatumPlane(document, {
      name: 'Mid Y',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XZ', offset: 0 },
        offset: 5
      }
    });
    const split = addSplitFeature(datum.document, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: plane('x', 5),
      tools: [{ type: 'datum', datumFeatureId: datum.featureId }],
      pieceSides: allSplitSides(2)
    }).document;
    expect(datumPlaneDependents(split, datum.featureId)).toEqual(['Split']);
    expect(() => deleteFeature(split, { featureId: datum.featureId })).toThrow(
      /Split/
    );
  });
});

describe('Split by several tools: exact build', () => {
  let adapter: ExactKernelAdapter;

  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });

  function near(actual: number | undefined, expected: number) {
    expect(actual).toBeDefined();
    expect(Math.abs(actual! - expected)).toBeLessThan(expected * 1e-6);
  }

  function splitBy(
    tools: ModelingPlaneReference[],
    pieceSides: string[] = allSplitSides(tools.length),
    keepOriginal?: true
  ) {
    const { document, cubeId } = cube();
    const [first, ...rest] = tools;
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: first!,
      tools: rest,
      pieceSides,
      ...(keepOriginal ? { keepOriginal } : {})
    });
    return { ...split, cubeId };
  }

  function pieceVolumes(
    document: ProjectDocument,
    derived: {
      bodyRepresentations: Partial<Record<string, { volume?: number }>>;
    }
  ): number[] {
    return splitData(document).data.pieces!.map(
      (piece): number =>
        derived.bodyRepresentations[piece.bodyId]?.volume ?? Number.NaN
    );
  }

  it('cuts a 10 mm cube by x = 5 and y = 5 into four 250 mm³ pieces', async () => {
    const split = splitBy([plane('x', 5), plane('y', 5)]);
    const derived = await adapter.syncDocument(split.document);
    expect(derived.warnings).toEqual([]);
    const volumes = pieceVolumes(split.document, derived);
    expect(volumes).toHaveLength(4);
    for (const volume of volumes) near(volume, CUBE / 4);
    near(
      volumes.reduce((sum, volume) => sum + volume, 0),
      CUBE
    );
    expect(derived.bodyRepresentations[split.cubeId]?.consumed).toBe(true);
    // Piece '++' lies beyond both planes: x and y from 5 to 10.
    const first = derived.bodyRepresentations[split.bodyId]!;
    expect(first.bbox.min.x).toBeCloseTo(5, 9);
    expect(first.bbox.min.y).toBeCloseTo(5, 9);
  });

  it('cuts it by the three mid-planes into eight 125 mm³ pieces', async () => {
    const split = splitBy([plane('x', 5), plane('y', 5), plane('z', 5)]);
    const derived = await adapter.syncDocument(split.document);
    expect(derived.warnings).toEqual([]);
    const volumes = pieceVolumes(split.document, derived);
    expect(volumes).toHaveLength(8);
    for (const volume of volumes) near(volume, CUBE / 8);
  });

  it('keeps the original whole beside the pieces when asked', async () => {
    const split = splitBy(
      [plane('x', 5), plane('y', 5)],
      allSplitSides(2),
      true
    );
    const derived = await adapter.syncDocument(split.document);
    expect(derived.warnings).toEqual([]);
    for (const volume of pieceVolumes(split.document, derived)) {
      near(volume, CUBE / 4);
    }
    expect(derived.bodyRepresentations[split.cubeId]?.consumed).toBe(false);
    near(derived.bodyRepresentations[split.cubeId]?.volume, CUBE);
  });

  it('refuses stored pieces the tools no longer cut, naming the ones they do', async () => {
    // x = 3 and x = 7: the cell beyond 7 but short of 3 is empty.
    const guess = splitBy([plane('x', 3), plane('x', 7)]);
    const refused = await adapter.syncDocument(guess.document);
    const warning = refused.featureWarnings?.find(
      (entry) => entry.kernelRefusal?.code === 'split_pieces_changed'
    );
    expect(warning?.message).toMatch(/3 pieces where it made 4/);
    expect(warning?.kernelRefusal?.pieces).toEqual(['++', '+-', '--']);
    const exact = splitBy(
      [plane('x', 3), plane('x', 7)],
      warning!.kernelRefusal!.pieces
    );
    const derived = await adapter.syncDocument(exact.document);
    expect(derived.warnings).toEqual([]);
    const volumes = pieceVolumes(exact.document, derived);
    near(volumes[0], 300);
    near(volumes[1], 400);
    near(volumes[2], 300);
  });

  it('refuses a tool that misses the body by its number, and builds nothing', async () => {
    const split = splitBy(
      [plane('x', 5), plane('x', 20)],
      ['++', '+-', '-+', '--']
    );
    const derived = await adapter.syncDocument(split.document);
    const warning = derived.featureWarnings?.find(
      (entry) => entry.kernelRefusal?.code === 'split_tool_misses_body'
    );
    expect(warning?.message).toMatch(/Tool 2 does not cut the body/);
    for (const piece of splitData(split.document).data.pieces!.slice(2)) {
      expect(derived.bodyRepresentations[piece.bodyId]).toBeUndefined();
    }
  });

  it('refuses a datum tool that is no longer built, by the datum name', async () => {
    const { document, cubeId } = cube();
    const datum = addDatumPlane(document, {
      name: 'Mid Y',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XZ', offset: 0 },
        offset: 5
      }
    });
    const split = addSplitFeature(datum.document, {
      name: 'Split',
      targetBodyId: cubeId,
      plane: plane('x', 5),
      tools: [{ type: 'datum', datumFeatureId: datum.featureId }],
      pieceSides: allSplitSides(2)
    });
    const built = await adapter.syncDocument(split.document);
    expect(built.warnings).toEqual([]);
    for (const volume of pieceVolumes(split.document, built)) {
      near(volume, CUBE / 4);
    }
    const manager = new CommandManager(split.document);
    const datumNode = listFeaturesInOrder(split.document).find(
      (feature) => feature.featureId === datum.featureId
    )!;
    manager.execute(
      commandFactories.setNodeMetadata({
        nodeId: datumNode.id,
        metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
      })
    );
    const refused = await adapter.syncDocument(manager.document);
    expect(refused.warnings.join('\n')).toMatch(/datum plane "Mid Y"/);
  });

  it('orders the pieces the same on every rebuild and after a replay', async () => {
    const { document, cubeId } = cube();
    const manager = new CommandManager(document);
    manager.execute(
      commandFactories.splitBody({
        name: 'Split',
        targetBodyId: cubeId,
        plane: plane('x', 5),
        tools: [plane('y', 2)],
        pieceSides: allSplitSides(2)
      })
    );
    const first = await adapter.syncDocument(manager.document);
    const again = await adapter.syncDocument(
      replayCommands(document, manager.document.commandLog)
    );
    // y = 2 splits each half 80 % / 20 %: 400, 100, 400, 100 by sides.
    const expected = [400, 100, 400, 100];
    for (const derived of [first, again]) {
      expect(derived.warnings).toEqual([]);
      pieceVolumes(manager.document, derived).forEach((volume, index) =>
        near(volume, expected[index]!)
      );
    }
  });
});
