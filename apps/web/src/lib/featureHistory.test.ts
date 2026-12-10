import { describe, it, expect } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  deleteFeature,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  patternBody
} from '@openzcad/document-core';
import { toUserId, FEATURE_SUPPRESSED_METADATA_KEY } from '@openzcad/shared';
import {
  featureHistory,
  featureResultBodyIds,
  relatedFeatureIds
} from './featureHistory';
import { mirroredHolesFixture } from '../test/mirroredHolesFixture';

export function historyFixture() {
  const manager = new CommandManager(
    createProjectDocument('History', toUserId('user_test'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Profile',
      plane: 'XY',
      offset: 0,
      object: {
        objectKind: 'rectangle',
        width: 40,
        height: 20,
        centerX: 0,
        centerY: 0
      }
    })
  );
  const sketchId = manager.document.sketchOrder[0]!;
  manager.execute(
    commandFactories.extrudeSketch({ name: 'Plate', sketchId, distance: 8 })
  );
  const bodyId = manager.document.bodyOrder[0]!;
  manager.execute(
    commandFactories.transformBody({
      name: 'Move plate',
      targetBodyId: bodyId,
      translation: { x: 10, y: 0, z: 0 }
    })
  );
  manager.execute(
    commandFactories.filletEdges({
      name: 'Round corners',
      targetBodyId: bodyId,
      edgeHashes: [123],
      size: 1
    })
  );
  const features = listFeaturesInOrder(manager.document);
  return { manager, features };
}

describe('feature history relationships', () => {
  it('tracks a sketch through an in-place edit to its fillet without counting itself', () => {
    const { manager, features } = historyFixture();
    const graph = featureHistory(manager.document);
    expect(graph.downstream(features[0]!.featureId).map((f) => f.name)).toEqual(
      ['Plate', 'Move plate', 'Round corners']
    );
    expect([...graph.parents.get(features[3]!.featureId)!]).toEqual([
      features[2]!.featureId
    ]);
    expect(graph.downstream(features[3]!.featureId)).toEqual([]);
  });
  it('retains suppressed dependents and does not mistake an unrelated body for a dependency', () => {
    const { manager, features } = historyFixture();
    manager.execute(
      commandFactories.setNodeMetadata({
        nodeId: features[2]!.id,
        metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
      })
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Independent',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      })
    );
    const graph = featureHistory(manager.document);
    expect(graph.downstream(features[0]!.featureId).map((f) => f.name)).toEqual(
      ['Plate', 'Move plate', 'Round corners']
    );
    expect([...graph.parents.get(graph.features.at(-1)!.featureId)!]).toEqual(
      []
    );
  });
});

it('reports a deleted input instead of treating it as an independent feature', () => {
  const { manager, features } = historyFixture();
  manager.execute(
    commandFactories.deleteFeature({ featureId: features[1]!.featureId })
  );
  const graph = featureHistory(manager.document);
  expect([...graph.missing.get(features[2]!.featureId)!]).toEqual(['body']);
});

it('tracks the second result of a split as a dependency', () => {
  const { manager, features } = historyFixture();
  const bodyId = manager.document.bodyOrder.at(-1)!;
  manager.execute(
    commandFactories.splitBody({
      name: 'Split plate',
      targetBodyId: bodyId,
      plane: { origin: { x: 0, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
    })
  );
  const split = listFeaturesInOrder(manager.document).at(-1)!;
  if (split.data.featureKind !== 'split') throw new Error('Expected split');
  manager.execute(
    commandFactories.transformBody({
      name: 'Move second half',
      targetBodyId: split.data.secondBodyId,
      translation: { x: 0, y: 10, z: 0 }
    })
  );
  const graph = featureHistory(manager.document);
  expect(
    graph.downstream(features[0]!.featureId).map((feature) => feature.name)
  ).toContain('Move second half');
  expect([...graph.parents.get(graph.features.at(-1)!.featureId)!]).toEqual([
    split.featureId
  ]);
  expect(featureResultBodyIds(split)).toEqual([
    split.bodyId,
    split.data.secondBodyId
  ]);
  expect(featureResultBodyIds(graph.features.at(-1)!)).toEqual([
    split.data.secondBodyId
  ]);
});

it('makes the sketch a pattern stands on a parent of it (M02 review)', () => {
  // Deleting the sketch breaks the pattern: the dependent-delete
  // confirmation must count it.
  const block = addPrimitiveFeature(
    createProjectDocument('Points', toUserId('user_points')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    }
  );
  const points = addSketchFeature(block, {
    name: 'Points',
    plane: 'XY',
    offset: 0,
    objects: [
      { objectKind: 'point', x: 5, y: 5 },
      { objectKind: 'point', x: 30, y: 5 }
    ]
  });
  const pointIds = findSketch(points.document, points.sketchId)!.objectIds.map(
    String
  );
  const patterned = patternBody(points.document, {
    name: 'On points',
    targetBodyId: block.bodyOrder[0]!,
    patternKind: 'points',
    count: 2,
    axis: 'x',
    points: {
      sketchId: points.sketchId,
      pointIds,
      referencePointId: pointIds[0]!
    }
  });
  const graph = featureHistory(patterned.document);
  const named = (name: string) =>
    graph.features.find((feature) => feature.name === name)!.featureId;
  expect(graph.parents.get(named('On points'))).toContain(named('Points'));
  expect(
    graph.downstream(named('Points')).map((feature) => feature.name)
  ).toEqual(['On points']);
});

it('makes the sketch a pattern runs along a parent of it (M02)', () => {
  const block = addPrimitiveFeature(
    createProjectDocument('Path', toUserId('user_path')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    }
  );
  const path = addSketchFeature(block, {
    name: 'Path',
    plane: 'XY',
    offset: 0,
    objects: [{ objectKind: 'line', x1: 0, y1: 0, x2: 80, y2: 0 }]
  });
  const patterned = patternBody(path.document, {
    name: 'Along path',
    targetBodyId: block.bodyOrder[0]!,
    patternKind: 'path',
    count: 2,
    spacing: 30,
    axis: 'x',
    path: {
      sketchId: path.sketchId,
      entityIds: findSketch(path.document, path.sketchId)!.objectIds.map(String)
    }
  });
  const graph = featureHistory(patterned.document);
  const named = (name: string) =>
    graph.features.find((feature) => feature.name === name)!.featureId;
  expect(graph.parents.get(named('Along path'))).toContain(named('Path'));
});

it('makes every feature a pattern repeats a parent of it (#2397)', () => {
  const { document, holes } = mirroredHolesFixture();
  const [b, c, last] = holes.map((hole) => hole.featureId);
  const graph = featureHistory(document);
  const pattern = graph.features.at(-1)!;
  // The cut before the target's producer is a direct input; the last cut,
  // both repeated and the producer, is listed once; the intermediate cut
  // left out of the repeat is not one.
  expect([...graph.parents.get(pattern.featureId)!].sort()).toEqual(
    [b!, last!].sort()
  );
  expect(graph.parents.get(pattern.featureId)).not.toContain(c);
  expect([...graph.missing.get(pattern.featureId)!]).toEqual([]);
  expect(graph.downstream(b!).map((feature) => feature.name)).toContain(
    'Mirror holes'
  );
});

it('reports a deleted repeated source as a missing input (#2397 review)', () => {
  const { document, holes } = mirroredHolesFixture();
  const removed = deleteFeature(document, {
    featureId: holes[0]!.featureId,
    reconnectInput: true
  });
  const graph = featureHistory(removed);
  const pattern = graph.features.at(-1)!;
  expect([...graph.parents.get(pattern.featureId)!]).toEqual([
    holes[2]!.featureId
  ]);
  expect([...graph.missing.get(pattern.featureId)!]).toEqual(['body']);
});

it('reads a malformed stored source list as none (#2397 review)', () => {
  const { document } = mirroredHolesFixture();
  const pattern = listFeaturesInOrder(document).at(-1)!;
  const malformed = {
    ...document,
    nodes: {
      ...document.nodes,
      [pattern.id]: {
        ...pattern,
        data: { ...pattern.data, sourceFeatureIds: {} }
      }
    }
  } as unknown as typeof document;
  const graph = featureHistory(malformed);
  expect([...graph.parents.get(pattern.featureId)!]).toHaveLength(1);
});

it('makes the sketch a hole is drilled at a parent of it (M01)', () => {
  const block = addPrimitiveFeature(
    createProjectDocument('Points', toUserId('user_points')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 40, depth: 10 }
    }
  );
  const points = addSketchFeature(block, {
    name: 'Points',
    plane: 'XY',
    offset: 10,
    objects: [
      { objectKind: 'point', x: 5, y: 5 },
      { objectKind: 'point', x: 30, y: 5 }
    ]
  });
  const pointIds = findSketch(points.document, points.sketchId)!.objectIds.map(
    String
  );
  const holed = holeBody(points.document, {
    name: 'Holes',
    targetBodyId: block.bodyOrder[0]!,
    faceHash: 1,
    style: 'simple',
    diameter: 3,
    depthMode: 'through',
    position: { u: 0, v: 0 },
    points: { sketchId: points.sketchId, pointIds }
  });
  const graph = featureHistory(holed.document);
  const named = (name: string) =>
    graph.features.find((feature) => feature.name === name)!.featureId;
  expect(graph.parents.get(named('Holes'))).toContain(named('Points'));
  expect(
    graph.downstream(named('Points')).map((feature) => feature.name)
  ).toEqual(['Holes']);
});

it('makes a guide rail sketch a parent of the sweep it steers', () => {
  // The rail is a sketch input to the sweep. Without it in the graph the
  // delete toast under-counts the sweep's dependents and the history panel
  // does not mark the rail sketch as one of its parents.
  const manager = new CommandManager(
    createProjectDocument('Guided', toUserId('user_guided'))
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Profile',
      plane: 'XY',
      offset: 0,
      object: {
        objectKind: 'rectangle',
        width: 4,
        height: 2,
        centerX: 0,
        centerY: 0
      }
    })
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Path',
      plane: 'XZ',
      offset: 0,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
    })
  );
  manager.execute(
    commandFactories.addSketch({
      name: 'Rail',
      plane: 'XZ',
      offset: 10,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
    })
  );
  const [profileSketchId, pathSketchId, railSketchId] =
    manager.document.sketchOrder;
  const entityIds = (sketchId: typeof profileSketchId) =>
    findSketch(manager.document, sketchId!)!.objectIds;
  manager.execute(
    commandFactories.sweepProfile({
      name: 'Guided sweep',
      profile: {
        sketchId: profileSketchId!,
        profile: {
          profileId: 'profile_1',
          regionFingerprint: 1,
          samplePoint: { x: 0, y: 0 },
          sourceArea: 8,
          sourceEntityIds: entityIds(profileSketchId)
        }
      },
      path: { sketchId: pathSketchId!, entityIds: entityIds(pathSketchId) },
      mode: 'standard',
      guide: { sketchId: railSketchId!, entityIds: entityIds(railSketchId) }
    })
  );

  const graph = featureHistory(manager.document);
  const named = (name: string) =>
    graph.features.find((feature) => feature.name === name)!.featureId;
  expect([...graph.parents.get(named('Guided sweep'))!].sort()).toEqual(
    [named('Profile'), named('Path'), named('Rail')].sort()
  );
  expect(
    graph.downstream(named('Rail')).map((feature) => feature.name)
  ).toEqual(['Guided sweep']);
});

it('makes the drilled body a dependent of the body a hole consumes', () => {
  // Without a hole case, Box read "Nothing later depends on it" and deleting
  // it skipped the dependent-delete confirmation.
  const manager = new CommandManager(
    createProjectDocument('Drilled', toUserId('user_drilled'))
  );
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 20, depth: 10 }
    })
  );
  manager.execute(
    commandFactories.holeBody({
      name: 'Hole',
      targetBodyId: manager.document.bodyOrder.at(-1)!,
      faceHash: 1,
      style: 'simple',
      diameter: 5,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    })
  );
  manager.execute(
    commandFactories.filletEdges({
      name: 'Fillet',
      targetBodyId: manager.document.bodyOrder.at(-1)!,
      edgeHashes: [123],
      size: 1
    })
  );
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Unrelated',
      primitiveKind: 'box',
      dimensions: { width: 5, height: 5, depth: 5 }
    })
  );
  const graph = featureHistory(manager.document);
  const [box, hole, fillet] = graph.features;
  expect(graph.downstream(box!.featureId).map((f) => f.name)).toEqual([
    'Hole',
    'Fillet'
  ]);
  expect([...graph.parents.get(hole!.featureId)!]).toEqual([box!.featureId]);
  expect([...graph.parents.get(fillet!.featureId)!]).toEqual([hole!.featureId]);
  expect([...graph.missing.get(hole!.featureId)!]).toEqual([]);
});

describe('related to selection (ZC-099)', () => {
  function withSecondBody() {
    const { manager } = historyFixture();
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Spacer',
        primitiveKind: 'box',
        dimensions: { width: 5, height: 5, depth: 5 }
      })
    );
    const features = listFeaturesInOrder(manager.document);
    const names = (ids: Set<string>) =>
      features.filter((f) => ids.has(f.featureId)).map((f) => f.name);
    return { manager, features, names };
  }

  it('keeps a feature, what it was built from and what is built on it', () => {
    const { manager, features, names } = withSecondBody();
    const move = features.find((f) => f.name === 'Move plate')!;
    expect(
      names(relatedFeatureIds(manager.document, { featureId: move.featureId }))
    ).toEqual(['Profile', 'Plate', 'Move plate', 'Round corners']);
    // The unrelated spacer is filtered out, and order is the history's.
    const spacer = features.find((f) => f.name === 'Spacer')!;
    expect(
      names(
        relatedFeatureIds(manager.document, { featureId: spacer.featureId })
      )
    ).toEqual(['Spacer']);
  });

  it('seeds from a selected body through every step that produced or edited it', () => {
    const { manager, names } = withSecondBody();
    const plate = manager.document.bodyOrder[0]!;
    expect(
      names(relatedFeatureIds(manager.document, { bodyIds: [plate] }))
    ).toEqual(['Profile', 'Plate', 'Move plate', 'Round corners']);
    expect(relatedFeatureIds(manager.document, {}).size).toBe(0);
  });
});
