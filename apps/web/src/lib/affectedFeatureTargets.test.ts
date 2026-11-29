import { describe, expect, it, vi } from 'vitest';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  addSplitFeature,
  booleanBodies,
  extrudeSketch,
  chamferEdges,
  createProjectDocument,
  directEditBody,
  filletEdges,
  findSketch,
  holeBody,
  listFeaturesInOrder,
  patternBody,
  sweepProfile,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type ProjectDocument,
  type SketchId
} from '@openzcad/shared';
import {
  affectedFeatureTargets,
  editAffectedFeatureTargets,
  planReorder,
  reorderFeatureTargets,
  reorderRefusal
} from './affectedFeatureTargets';

describe('affected feature targets', () => {
  it('reaches features on every stamp of an edited linked copy (M10)', () => {
    const block = addPrimitiveFeature(
      createProjectDocument('Stamped', toUserId('user_affected')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 10 }
      }
    );
    const copied = transformBody(block, {
      name: 'Copy',
      targetBodyId: block.bodyOrder[0]!,
      translation: { x: 30, y: 0, z: 0 },
      copy: true,
      stamps: 3
    });
    const [, first, second, third] = copied.document.bodyOrder;
    const rounded = filletEdges(copied.document, {
      name: 'Round stamp 2',
      targetBodyId: second!,
      edgeHashes: [101],
      size: 1
    });
    const copy = listFeaturesInOrder(rounded.document)[1]!;
    const targets = affectedFeatureTargets(rounded.document, copy.featureId);
    expect(
      targets.map(({ featureName, resultBodyId }) => [
        featureName,
        resultBodyId
      ])
    ).toEqual([
      ['Copy', first],
      ['Copy', second],
      ['Copy', third],
      ['Round stamp 2', rounded.bodyId]
    ]);
  });

  it('follows a linked projection of an affected body to what reads it (#2254)', () => {
    const block = addPrimitiveFeature(
      createProjectDocument('Projected', toUserId('user_affected')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    const blockId = block.bodyOrder[0]!;
    const scaled = transformBody(block, {
      name: 'Scale',
      targetBodyId: blockId,
      translation: { x: 0, y: 0, z: 0 },
      scale: 2
    }).document;
    const line = (x1: number, y1: number, x2: number, y2: number) => ({
      objectKind: 'line' as const,
      x1,
      y1,
      x2,
      y2
    });
    // Marks stored sketch objects as linked projections of `bodyId`'s
    // edges. The walk reads the link alone; which edge is the build's.
    const project = (
      document: ProjectDocument,
      objectIds: readonly string[],
      bodyId: BodyId
    ): ProjectDocument => {
      const next = structuredClone(document);
      for (const objectId of objectIds) {
        const node = next.nodes[objectId];
        if (node?.kind !== 'sketch-object')
          throw new Error('Not a sketch object.');
        (node.data as { projection?: unknown }).projection = {
          mode: 'linked',
          source: { bodyId, edgeReference: {} }
        };
      }
      return next;
    };
    // Four lines projected from the Block's top edges, and beside them a
    // rectangle drawn on its own. The sketch is on a fixed plane, so only
    // the projections tie it to the Block.
    const sketched = addSketchFeature(scaled, {
      name: 'Outline',
      planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
      objects: [
        line(-10, -5, 10, -5),
        line(10, -5, 10, 5),
        line(10, 5, -10, 5),
        line(-10, 5, -10, -5),
        {
          objectKind: 'rectangle',
          width: 4,
          height: 4,
          centerX: 40,
          centerY: 40
        }
      ]
    });
    const objectIds = findSketch(sketched.document, sketched.sketchId)!
      .objectIds as string[];
    const plate = extrudeSketch(sketched.document, {
      name: 'Plate',
      sketchId: sketched.sketchId,
      distance: 3,
      profiles: [{ all: true, sourceEntityIds: objectIds.slice(0, 4) }]
    });
    const pad = extrudeSketch(plate.document, {
      name: 'Pad',
      sketchId: sketched.sketchId,
      distance: 2,
      profiles: [{ all: true, sourceEntityIds: objectIds.slice(4) }]
    });
    const scale = listFeaturesInOrder(pad.document).find(
      (feature) => feature.name === 'Scale'
    )!;
    const names = (document: ProjectDocument) =>
      affectedFeatureTargets(document, scale.featureId).map(
        ({ featureName, resultBodyId }) => [featureName, resultBodyId]
      );
    // Unprojected, the sketch on a fixed plane has nothing of the Block's.
    expect(names(pad.document)).toEqual([['Scale', blockId]]);
    // The Plate is built from the Block's edges, so from whatever stands
    // under the Block's id; the Pad's own rectangle follows nothing.
    const projected = project(pad.document, objectIds.slice(0, 4), blockId);
    expect(names(projected)).toEqual([
      ['Scale', blockId],
      ['Plate', plate.bodyId]
    ]);
    // A saved document with a second, independent sketch node under the
    // same id: the kernel reads the first (`findSketch`), so the walk must
    // too, and still carries the Plate.
    const duplicated = structuredClone(projected);
    const [key, original] = Object.entries(duplicated.nodes).find(
      ([, node]) =>
        node.kind === 'sketch' &&
        (node as { sketchId?: string }).sketchId === sketched.sketchId
    )!;
    duplicated.nodes[`${key}_twin`] = {
      ...structuredClone(original),
      objectIds: []
    } as (typeof duplicated.nodes)[string];
    expect(names(duplicated)).toEqual([
      ['Scale', blockId],
      ['Plate', plate.bodyId]
    ]);
    // A further sketch projecting the Plate carries it on, for the feature
    // that reads that projection and not for one that reads the other line.
    const rim = addSketchFeature(projected, {
      name: 'Rim',
      planeRef: { type: 'canonical', plane: 'XY', offset: 13 },
      objects: [line(-10, -5, 10, -5), line(30, 30, 40, 30)]
    });
    const [rimEdge, rimLine] = findSketch(rim.document, rim.sketchId)!
      .objectIds as string[] as [string, string];
    const cap = extrudeSketch(rim.document, {
      name: 'Cap',
      sketchId: rim.sketchId,
      distance: 1,
      profiles: [{ all: true, sourceEntityIds: [rimEdge] }]
    });
    const post = extrudeSketch(cap.document, {
      name: 'Post',
      sketchId: rim.sketchId,
      distance: 1,
      profiles: [{ all: true, sourceEntityIds: [rimLine] }]
    });
    expect(names(project(post.document, [rimEdge], plate.bodyId))).toEqual([
      ['Scale', blockId],
      ['Plate', plate.bodyId],
      ['Cap', cap.bodyId]
    ]);
  });

  it('reads a sweep saved without a profile as the kernel builds it: from the first object (#2445)', () => {
    const block = addPrimitiveFeature(
      createProjectDocument('Default profile', toUserId('user_affected')),
      {
        name: 'Block',
        primitiveKind: 'cylinder',
        dimensions: { radius: 3, height: 5 }
      }
    );
    const blockId = block.bodyOrder[0]!;
    const scaled = transformBody(block, {
      name: 'Scale',
      targetBodyId: blockId,
      translation: { x: 0, y: 0, z: 0 },
      scale: 2
    }).document;
    const rectangle = {
      objectKind: 'rectangle' as const,
      width: 4,
      height: 4,
      centerX: 40,
      centerY: 40
    };
    const circle = (construction: boolean) => ({
      objectKind: 'circle' as const,
      radius: 3,
      centerX: 0,
      centerY: 0,
      construction
    });
    // An Extrude saved with no `profile` or `profiles` of a sketch whose
    // objects are `objects`, the circle a linked projection of the Block's
    // rim.
    const padOf = (objects: object[]) => {
      const sketched = addSketchFeature(scaled, {
        name: 'Outline',
        planeRef: { type: 'canonical', plane: 'XY', offset: 8 },
        objects: objects as never
      });
      const next = structuredClone(
        extrudeSketch(sketched.document, {
          name: 'Pad',
          sketchId: sketched.sketchId,
          distance: 2
        }).document
      );
      const node = findSketch(next, sketched.sketchId)!
        .objectIds.map((id) => next.nodes[id])
        .find(
          (entry) =>
            entry?.kind === 'sketch-object' &&
            entry.data.objectKind === 'circle'
        );
      if (node?.kind !== 'sketch-object') throw new Error('No circle.');
      (node.data as { projection?: unknown }).projection = {
        mode: 'linked',
        source: { bodyId: blockId, edgeReference: {} }
      };
      const scale = listFeaturesInOrder(next).find(
        (feature) => feature.name === 'Scale'
      )!;
      return affectedFeatureTargets(next, scale.featureId).map(
        (target) => target.featureName
      );
    };
    // (a) The kernel extrudes the rectangle drawn first, on its own: the
    // linked circle after it is not read.
    expect(padOf([rectangle, circle(false)])).toEqual(['Scale']);
    // (b) The linked circle is first: the kernel extrudes it, construction
    // or not, so the Pad follows the Block.
    expect(padOf([circle(true), rectangle])).toEqual(['Scale', 'Pad']);
  });

  it('walks only the downstream body ancestry of the edited primitive', () => {
    const cylinder = addPrimitiveFeature(
      createProjectDocument('Affected branch', toUserId('user_affected')),
      {
        name: 'Cylinder',
        primitiveKind: 'cylinder',
        dimensions: { radius: 4.6, height: 12 }
      }
    );
    const cylinderBodyId = cylinder.bodyOrder[0]!;
    const box = addPrimitiveFeature(cylinder, {
      name: 'Independent box',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const boxBodyId = box.bodyOrder[1]!;
    const fillet = filletEdges(box, {
      name: 'Cylinder rim fillet',
      targetBodyId: cylinderBodyId,
      edgeHashes: [101],
      size: 1
    });
    const chamfer = chamferEdges(fillet.document, {
      name: 'Independent box chamfer',
      targetBodyId: boxBodyId,
      edgeHashes: [202],
      size: 1
    });
    const moved = transformBody(chamfer.document, {
      name: 'Move filleted cylinder',
      targetBodyId: fillet.bodyId,
      translation: { x: 5, y: 0, z: 0 }
    }).document;
    const sourceFeature = listFeaturesInOrder(moved)[0]!;

    const targets = affectedFeatureTargets(moved, sourceFeature.featureId);
    expect(
      targets.map(({ featureName, resultBodyId }) => ({
        featureName,
        resultBodyId
      }))
    ).toEqual([
      { featureName: 'Cylinder', resultBodyId: cylinderBodyId },
      { featureName: 'Cylinder rim fillet', resultBodyId: fillet.bodyId },
      { featureName: 'Move filleted cylinder', resultBodyId: fillet.bodyId }
    ]);
    // Each target identifies its feature, which is what lets a refusal naming
    // one offer to open it.
    expect(targets[0]?.featureId).toBe(sourceFeature.featureId);
    expect(
      targets.every((target) => typeof target.featureId === 'string')
    ).toBe(true);
    // The edited feature is the user's; every later one only replays it, so
    // a refusal it raises is about what the edit did to it.
    expect(targets.map((target) => target.dependent ?? false)).toEqual([
      false,
      true,
      true
    ]);
  });

  it('walks datum consumers and tolerates a later datum (R01)', () => {
    const block = addPrimitiveFeature(
      createProjectDocument('Datum branch', toUserId('user_affected')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 20 }
      }
    );
    const blockId = block.bodyOrder[0]!;
    const first = addDatumPlane(block, {
      name: 'Lid plane',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset: 10
      }
    });
    const chained = addDatumPlane(first.document, {
      name: 'Upper plane',
      definition: {
        kind: 'offset',
        source: { type: 'datum', datumFeatureId: first.featureId },
        offset: 2
      }
    });
    const sketched = addSketchFeature(chained.document, {
      name: 'Lid sketch',
      planeRef: { type: 'datum', datumFeatureId: chained.featureId },
      objects: [{ objectKind: 'circle', radius: 2, centerX: 0, centerY: 0 }]
    });
    const padded = extrudeSketch(sketched.document, {
      name: 'Lid pad',
      sketchId: sketched.sketchId,
      distance: 3
    });
    const split = addSplitFeature(padded.document, {
      name: 'Halve',
      targetBodyId: blockId,
      plane: { type: 'datum', datumFeatureId: first.featureId }
    });
    const doc = split.document;

    // Editing the datum reaches everything resolved through it, transitively.
    expect(
      affectedFeatureTargets(doc, first.featureId).map((t) => t.featureName)
    ).toEqual(['Lid pad', 'Halve', 'Halve']);
    // An edit upstream of a datum walks past it instead of throwing.
    const blockFeature = listFeaturesInOrder(doc)[0]!;
    expect(
      affectedFeatureTargets(doc, blockFeature.featureId).map(
        (t) => t.featureName
      )
    ).toEqual(['Block', 'Halve', 'Halve']);
  });

  it('resolves an in-place direct edit as its own source body', () => {
    const box = addPrimitiveFeature(
      createProjectDocument('Direct-edit source', toUserId('user_affected')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 10, depth: 24 }
      }
    );
    const bodyId = box.bodyOrder[0]!;
    const edited = directEditBody(box, {
      name: 'Raise top',
      targetBodyId: bodyId,
      operation: {
        kind: 'offset-face',
        faceHash: 1234,
        sourceSurfaceType: 'plane',
        sourceArea: 400,
        sourceCenter: { x: 0, y: 0, z: 0 },
        sourceNormal: { x: 0, y: 0, z: 1 },
        offset: 5
      }
    }).document;
    const downstream = filletEdges(edited, {
      name: 'Soften',
      targetBodyId: bodyId,
      edgeHashes: [7],
      size: 1
    });
    const directEdit = listFeaturesInOrder(downstream.document).find(
      (feature) => feature.name === 'Raise top'
    )!;

    // Direct edits carry no result body on the node; the body they rewrite is
    // the source, and everything downstream of it is affected.
    expect(
      affectedFeatureTargets(downstream.document, directEdit.featureId)
    ).toMatchObject([
      { featureName: 'Raise top', resultBodyId: bodyId },
      { featureName: 'Soften', resultBodyId: downstream.bodyId }
    ]);
  });

  it('counts a pattern on sketch points as affected by an edit to its sketch (M02 review)', () => {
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
    const pointIds = findSketch(
      points.document,
      points.sketchId
    )!.objectIds.map(String);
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
    const sketchFeature = listFeaturesInOrder(patterned.document).find(
      (feature) => feature.name === 'Points'
    )!;
    expect(
      affectedFeatureTargets(patterned.document, sketchFeature.featureId)
    ).toMatchObject([
      { featureName: 'On points', resultBodyId: patterned.bodyId }
    ]);
  });

  it('counts a pattern along a path as affected by an edit to its sketch (M02)', () => {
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
        entityIds: findSketch(path.document, path.sketchId)!.objectIds.map(
          String
        )
      }
    });
    const sketchFeature = listFeaturesInOrder(patterned.document).find(
      (feature) => feature.name === 'Path'
    )!;
    expect(
      affectedFeatureTargets(patterned.document, sketchFeature.featureId)
    ).toMatchObject([
      { featureName: 'Along path', resultBodyId: patterned.bodyId }
    ]);
  });

  it('counts a hole on sketch points as affected by an edit to its sketch (M01)', () => {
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
    const pointIds = findSketch(
      points.document,
      points.sketchId
    )!.objectIds.map(String);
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
    const sketchFeature = listFeaturesInOrder(holed.document).find(
      (feature) => feature.name === 'Points'
    )!;
    expect(
      affectedFeatureTargets(holed.document, sketchFeature.featureId)
    ).toMatchObject([{ featureName: 'Holes', resultBodyId: holed.bodyId }]);
  });

  it('counts a sweep as affected by an edit to its guide rail sketch', () => {
    // A guide rail is a sketch the sweep's geometry depends on exactly as its
    // path is. Leaving it out of this walk means the pre-save downstream
    // guard never derives the sweep, and a rail edit that the adapter will
    // later refuse is saved unguarded.
    const start = createProjectDocument('Guided', toUserId('user_guided'));
    const document: ProjectDocument = addSketchFeature(start, {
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
    }).document;
    const profileSketchId = document.sketchOrder[0]!;
    const path = addSketchFeature(document, {
      name: 'Path',
      plane: 'XZ',
      offset: 0,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
    });
    const rail = addSketchFeature(path.document, {
      name: 'Rail',
      plane: 'XZ',
      offset: 10,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
    });
    const pathReference = (sketchId: SketchId) => ({
      sketchId,
      entityIds: findSketch(rail.document, sketchId)!.objectIds
    });
    const swept = sweepProfile(rail.document, {
      name: 'Guided sweep',
      profile: {
        sketchId: profileSketchId,
        profile: {
          profileId: 'profile_1',
          regionFingerprint: 1,
          samplePoint: { x: 0, y: 0 },
          sourceArea: 8,
          sourceEntityIds: findSketch(rail.document, profileSketchId)!.objectIds
        }
      },
      path: pathReference(path.sketchId),
      mode: 'standard',
      guide: pathReference(rail.sketchId)
    });
    const railFeature = listFeaturesInOrder(swept.document).find(
      (feature) => feature.name === 'Rail'
    )!;

    expect(
      affectedFeatureTargets(swept.document, railFeature.featureId)
    ).toMatchObject([
      { featureName: 'Guided sweep', resultBodyId: swept.bodyId }
    ]);
  });

  it('includes a downstream hole and everything past it', () => {
    const plate = addPrimitiveFeature(
      createProjectDocument('Hole branch', toUserId('user_hole')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 40, height: 10, depth: 24 }
      }
    );
    const plateBodyId = plate.bodyOrder[0]!;
    const hole = holeBody(plate, {
      name: 'Mounting hole',
      targetBodyId: plateBodyId,
      faceHash: 4242,
      style: 'simple',
      diameter: 6,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    });
    const softened = filletEdges(hole.document, {
      name: 'Soften hole rim',
      targetBodyId: hole.bodyId,
      edgeHashes: [303],
      size: 1
    });
    const sourceFeature = listFeaturesInOrder(softened.document)[0]!;

    const targets = affectedFeatureTargets(
      softened.document,
      sourceFeature.featureId
    );
    expect(
      targets.map(({ featureName, resultBodyId }) => ({
        featureName,
        resultBodyId
      }))
    ).toEqual([
      { featureName: 'Plate', resultBodyId: plateBodyId },
      { featureName: 'Mounting hole', resultBodyId: hole.bodyId },
      { featureName: 'Soften hole rim', resultBodyId: softened.bodyId }
    ]);
  });

  it('targets the moved span and its downstream, in the new order', () => {
    const first = addPrimitiveFeature(
      createProjectDocument('Reorder span', toUserId('user_affected')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 4 }
      }
    );
    const plateBodyId = first.bodyOrder[0]!;
    const moved = transformBody(first, {
      name: 'Lift plate',
      targetBodyId: plateBodyId,
      translation: { x: 0, y: 0, z: 5 }
    }).document;
    const second = addPrimitiveFeature(moved, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 8, height: 8, depth: 8 }
    });
    const blockBodyId = second.bodyOrder[1]!;
    const filleted = filletEdges(second, {
      name: 'Block fillet',
      targetBodyId: blockBodyId,
      edgeHashes: [11],
      size: 1
    });
    const document = filleted.document;
    const id = (name: string) =>
      listFeaturesInOrder(document).find((feature) => feature.name === name)!
        .featureId;
    const names = (
      targets: ReturnType<typeof reorderFeatureTargets>
    ): string[] => targets.map((target) => target.featureName);

    // Lift plate (1) moves below Block (2): the plate before the span replays
    // unchanged, the fillet only depends on Block, and the refusal must name
    // whatever runs first in the new order.
    expect(names(reorderFeatureTargets(document, id('Lift plate'), 2))).toEqual(
      ['Block', 'Lift plate', 'Block fillet']
    );
    // Moving Block to the top drags the whole plate branch into the span.
    expect(names(reorderFeatureTargets(document, id('Block'), 0))).toEqual([
      'Block',
      'Plate',
      'Lift plate',
      'Block fillet'
    ]);
    expect(
      reorderFeatureTargets(document, id('Block'), 0).at(-1)?.resultBodyId
    ).toBe(filleted.bodyId);
    // A no-op or out-of-range move rebuilds nothing.
    expect(reorderFeatureTargets(document, id('Block'), 2)).toEqual([]);
    expect(reorderFeatureTargets(document, id('Block'), 9)).toEqual([]);
  });

  it('refuses only failures the reorder introduces', () => {
    const block = addPrimitiveFeature(
      createProjectDocument('Reorder sketch', toUserId('user_affected')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 8, height: 8, depth: 8 }
      }
    );
    const sketched = addSketchFeature(block, {
      name: 'Top sketch',
      plane: 'XY',
      offset: 8,
      object: {
        objectKind: 'rectangle',
        width: 2,
        height: 2,
        centerX: 0,
        centerY: 0
      }
    }).document;
    const [blockFeature, sketch] = listFeaturesInOrder(sketched);
    const failed = {
      featureId: sketch!.featureId,
      featureName: 'Top sketch',
      message: 'Feature "Top sketch": The attachment face no longer exists.',
      kind: 'build-failed' as const
    };
    const blockBodyId = sketched.bodyOrder[0]!;
    const derived = (
      featureWarnings: (typeof failed)[],
      blockBuilt = true
    ): ProjectDocument['derived'] => ({
      ...sketched.derived,
      bodyRepresentations: blockBuilt
        ? ({
            [blockBodyId]: {}
          } as unknown as ProjectDocument['derived']['bodyRepresentations'])
        : {},
      warnings: featureWarnings.map((warning) => warning.message),
      featureWarnings
    });

    const refusal = reorderRefusal(
      sketched,
      derived([failed]),
      sketch!.featureId,
      0
    );
    expect(refusal).toMatchObject({
      featureId: sketch!.featureId,
      featureName: 'Top sketch',
      message: 'The attachment face no longer exists.'
    });
    // A clean rebuild, or a failure the current model already has, is not
    // this reorder's doing.
    expect(
      reorderRefusal(sketched, derived([]), sketch!.featureId, 0)
    ).toBeNull();
    const alreadyFailing = { ...sketched, derived: derived([failed]) };
    expect(
      reorderRefusal(
        alreadyFailing,
        derived([failed]),
        blockFeature!.featureId,
        1
      )
    ).toBeNull();
    // The same holds for a body feature: a Block that already fails does not
    // block the move, but one the move breaks is refused by name.
    const blockFailed = {
      featureId: blockFeature!.featureId,
      featureName: 'Block',
      message: 'Feature "Block": Box dimensions must be positive.',
      kind: 'build-failed' as const
    };
    const brokenBlock = {
      ...sketched,
      derived: derived([blockFailed], false)
    };
    expect(
      reorderRefusal(
        brokenBlock,
        derived([blockFailed], false),
        sketch!.featureId,
        0
      )
    ).toBeNull();
    expect(
      reorderRefusal(sketched, derived([], false), sketch!.featureId, 0)
    ).toMatchObject({
      featureName: 'Block',
      message: 'The operation did not produce its result body.'
    });
  });

  it('judges prior failures by identity, not a shared name', () => {
    const first = addPrimitiveFeature(
      createProjectDocument('Namesakes', toUserId('user_affected')),
      {
        name: 'Twin',
        primitiveKind: 'box',
        dimensions: { width: 8, height: 8, depth: 8 }
      }
    );
    const document = addPrimitiveFeature(first, {
      name: 'Twin',
      primitiveKind: 'box',
      dimensions: { width: 4, height: 4, depth: 4 }
    });
    const [failing, healthy] = listFeaturesInOrder(document);
    const warning = (feature: typeof failing) => ({
      featureId: feature!.featureId,
      featureName: 'Twin',
      message: 'Feature "Twin": Box dimensions must be positive.',
      kind: 'build-failed' as const
    });
    const bodies = Object.fromEntries(
      document.bodyOrder.map((bodyId) => [bodyId, {}])
    ) as unknown as ProjectDocument['derived']['bodyRepresentations'];
    const before = {
      ...document,
      derived: {
        ...document.derived,
        bodyRepresentations: bodies,
        warnings: [warning(failing).message]
      }
    };
    const candidate: ProjectDocument['derived'] = {
      ...before.derived,
      warnings: [warning(failing).message, warning(healthy).message],
      featureWarnings: [warning(failing), warning(healthy)]
    };

    // The saved model's warning names "Twin" without saying which one. With
    // the session's attribution, only the first is a prior failure; without
    // it, neither namesake can be assumed to have failed.
    for (const prior of [[warning(failing)], undefined])
      expect(
        reorderRefusal(before, candidate, healthy!.featureId, 0, prior)
      ).toMatchObject({ featureId: healthy!.featureId });
    expect(
      reorderRefusal(
        before,
        { ...candidate, featureWarnings: [warning(failing)] },
        healthy!.featureId,
        0,
        [warning(failing)]
      )
    ).toBeNull();
  });

  it('does not take an unattributed advisory for a prior failure', () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Advisory', toUserId('user_affected')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 8, height: 8, depth: 2 }
      }
    );
    const sketched = addSketchFeature(document, {
      name: 'Mark',
      plane: 'XY',
      offset: 2,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 4, y2: 0 }
    }).document;
    const [plate, mark] = listFeaturesInOrder(sketched);
    const bodyRepresentations = {
      [sketched.bodyOrder[0]!]: {}
    } as unknown as ProjectDocument['derived']['bodyRepresentations'];
    const failure = {
      featureId: plate!.featureId,
      featureName: 'Plate',
      message: 'Feature "Plate": Box dimensions must be positive.',
      kind: 'build-failed' as const
    };
    const candidate: ProjectDocument['derived'] = {
      ...sketched.derived,
      bodyRepresentations,
      warnings: [failure.message],
      featureWarnings: [failure]
    };
    const reopened = (warning: string) => ({
      ...sketched,
      derived: { ...candidate, featureWarnings: undefined, warnings: [warning] }
    });

    // A saved advisory under the same prefix is not the failure the
    // candidate reports, so the move is still refused.
    expect(
      reorderRefusal(
        reopened('Feature "Plate": Curves came back faceted.'),
        candidate,
        mark!.featureId,
        0
      )
    ).toMatchObject({ featureId: plate!.featureId });
    // The identical failure is one the model already had.
    expect(
      reorderRefusal(reopened(failure.message), candidate, mark!.featureId, 0)
    ).toBeNull();
  });

  describe('reorder routing', () => {
    const plate = addPrimitiveFeature(
      createProjectDocument('Reorder routing', toUserId('user_affected')),
      {
        name: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 4 }
      }
    );
    const document = addPrimitiveFeature(plate, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 8, height: 8, depth: 8 }
    });
    const block = listFeaturesInOrder(document)[1]!.featureId;
    const gates = (overrides: Partial<Parameters<typeof planReorder>[3]>) => ({
      orderGate: vi.fn(),
      canEdit: vi.fn(() => true),
      geometryReady: vi.fn(() => true),
      ...overrides
    });

    it('refuses a reorder without edit rights before anything rebuilds', () => {
      const checks = gates({ canEdit: vi.fn(() => false) });
      expect(planReorder(document, block, 0, checks)).toEqual({
        kind: 'blocked'
      });
      expect(checks.canEdit).toHaveBeenCalledTimes(1);
      // Neither the readiness check nor a rebuild is reached.
      expect(checks.geometryReady).not.toHaveBeenCalled();
    });

    it('waits for the current version rather than a stale projection', () => {
      const checks = gates({ geometryReady: vi.fn(() => false) });
      expect(planReorder(document, block, 0, checks)).toEqual({
        kind: 'pending'
      });
      expect(checks.geometryReady).toHaveBeenCalledWith(document);
    });

    it('validates a permitted reorder once the projection is current', () => {
      const plan = planReorder(document, block, 0, gates({}));
      expect(plan.kind).toBe('validate');
      expect(
        plan.kind === 'validate' &&
          plan.targets.map((target) => target.featureName)
      ).toEqual(['Block', 'Plate']);
    });

    it('leaves no-op and order-gate refusals to the command', () => {
      const refused = gates({
        orderGate: vi.fn(() => {
          throw new Error('Cannot reorder');
        })
      });
      expect(planReorder(document, block, 0, refused)).toEqual({
        kind: 'direct'
      });
      expect(refused.canEdit).not.toHaveBeenCalled();
      const noop = gates({});
      expect(planReorder(document, block, 1, noop)).toEqual({
        kind: 'direct'
      });
      expect(noop.orderGate).not.toHaveBeenCalled();
    });
  });
});

describe('kept Boolean and Split inputs (M11)', () => {
  function boxes() {
    let document = createProjectDocument('Kept', toUserId('user_kept'));
    for (const name of ['A', 'B']) {
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      });
    }
    return { document, a: document.bodyOrder[0]!, b: document.bodyOrder[1]! };
  }

  it('validates a later feature on a kept Boolean input when the Boolean is edited', () => {
    const { document, a, b } = boxes();
    const union = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [a, b],
      keepOriginals: 'target'
    });
    const moved = transformBody(union.document, {
      name: 'Move A',
      targetBodyId: a,
      translation: { x: 20, y: 0, z: 0 }
    }).document;
    const unionId = listFeaturesInOrder(moved).find(
      (feature) => feature.name === 'Union'
    )!.featureId;
    expect(
      affectedFeatureTargets(moved, unionId, { inputBranches: true }).map(
        (target) => target.featureName
      )
    ).toEqual(['Union', 'Move A']);
  });

  it('validates a later feature on a kept Split original when the Split is edited', () => {
    const { document, a } = boxes();
    const split = addSplitFeature(document, {
      name: 'Split',
      targetBodyId: a,
      plane: { origin: { x: 5, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } },
      keepOriginal: true
    });
    const moved = transformBody(split.document, {
      name: 'Move A',
      targetBodyId: a,
      translation: { x: 20, y: 0, z: 0 }
    }).document;
    const splitId = listFeaturesInOrder(moved).find(
      (feature) => feature.name === 'Split'
    )!.featureId;
    expect(
      affectedFeatureTargets(moved, splitId, { inputBranches: true }).map(
        (target) => target.featureName
      )
    ).toEqual(['Split', 'Move A']);
  });
});

describe('edit targets of a re-pointed Boolean (M11)', () => {
  it('validates the later features of an input the edit newly takes', () => {
    let document = createProjectDocument('Repoint', toUserId('user_repoint'));
    for (const name of ['A', 'B', 'C']) {
      document = addPrimitiveFeature(document, {
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 10, depth: 10 }
      });
    }
    const [a, b, c] = document.bodyOrder as [BodyId, BodyId, BodyId];
    const union = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [a, b]
    });
    const base = transformBody(union.document, {
      name: 'Move C',
      targetBodyId: c,
      translation: { x: 20, y: 0, z: 0 }
    }).document;
    const unionId = listFeaturesInOrder(base).find(
      (feature) => feature.name === 'Union'
    )!.featureId;
    const proposed = updateFeature(base, {
      featureId: unionId,
      data: { featureKind: 'boolean', targetBodyIds: [a, c] }
    });
    const names = (targets: { featureName: string }[]) =>
      targets.map((target) => target.featureName);
    expect(names(affectedFeatureTargets(base, unionId))).toEqual(['Union']);
    expect(names(editAffectedFeatureTargets(base, proposed, unionId))).toEqual([
      'Union',
      'Move C'
    ]);
    expect(names(editAffectedFeatureTargets(base, null, unionId))).toEqual([
      'Union'
    ]);
  });
});

describe('affected targets across a suppressed pass-through step (#2382)', () => {
  /** A block, a fillet on it, then a bore on the fillet's result. */
  function chain(key?: string) {
    const block = addPrimitiveFeature(
      createProjectDocument('Passed', toUserId('user_passed')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 10 }
      }
    );
    const rounded = filletEdges(block, {
      name: 'Round',
      targetBodyId: block.bodyOrder[0]!,
      edgeHashes: [101],
      size: 1
    });
    const bored = holeBody(rounded.document, {
      name: 'Bore',
      targetBodyId: rounded.bodyId,
      faceHash: 5,
      style: 'simple',
      diameter: 2,
      depthMode: 'through',
      position: { u: 0, v: 0 }
    });
    const [source, round] = listFeaturesInOrder(bored.document);
    const document: ProjectDocument = key
      ? {
          ...bored.document,
          nodes: {
            ...bored.document.nodes,
            [round!.id]: { ...round!, metadata: { [key]: true } }
          }
        }
      : bored.document;
    return { document, source: source!, rounded, bored };
  }
  const results = (targets: { featureName: string; resultBodyId: BodyId }[]) =>
    targets.map((target) => [target.featureName, target.resultBodyId]);

  it('reaches the step built on the body a suppressed step hands on', () => {
    const { document, source, rounded, bored } = chain(
      FEATURE_SUPPRESSED_METADATA_KEY
    );
    // The suppressed fillet builds nothing to validate, but the bore after
    // it still runs on the edited block, under the fillet's id.
    expect(results(affectedFeatureTargets(document, source.featureId))).toEqual(
      [
        ['Block', source.bodyId],
        ['Bore', bored.bodyId]
      ]
    );
    expect(
      results(
        affectedFeatureTargets(document, source.featureId, { standIns: true })
      )
    ).toEqual([
      ['Block', source.bodyId],
      ['Round', rounded.bodyId],
      ['Bore', bored.bodyId]
    ]);
  });

  it('passes nothing through a step History is rolled back past', () => {
    const { document, source } = chain(
      FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY
    );
    expect(
      results(
        affectedFeatureTargets(document, source.featureId, { standIns: true })
      )
    ).toEqual([['Block', source.bodyId]]);
  });
});
