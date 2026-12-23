import { describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  booleanBodies,
  createProjectDocument,
  extrudeSketch,
  filletEdges,
  importStepBody,
  numberedBodyName,
  transformBody
} from '@openzcad/document-core';
import {
  toUserId,
  transformStampBodyIds,
  type BodyId,
  type BodyRepresentation,
  type FaceTopology,
  type FeatureId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import {
  faceNamerFor,
  faceProducingFeature,
  hasImportedStepFaceSource,
  isCarriedStepBlend,
  producedFaceName,
  producedFaceNames
} from './faceProducerName';
import { modelingFaceOptions } from './modelingOperations';
import { topologySelectionLabel } from './topologyLabels';

const user = toUserId('user_face_names');

function box(document: ProjectDocument, numbered = true): ProjectDocument {
  return addPrimitiveFeature(document, {
    name: 'Box',
    ...(numbered ? { bodyName: numberedBodyName(document, 'Box') } : {}),
    primitiveKind: 'box',
    dimensions: { width: 20, height: 20, depth: 10 }
  });
}

function featureOfBody(document: ProjectDocument, bodyId: BodyId) {
  return Object.values(document.nodes).find(
    (node) => node.kind === 'feature' && node.bodyId === bodyId
  ) as FeatureNode;
}

/** A planar face carrying a current lineage reference. */
function face(
  hash: number,
  producingFeatureId: FeatureId,
  lineageName: string,
  normal = { x: 0, y: 0, z: 1 }
): FaceTopology {
  return {
    topologyId: `face:${hash}`,
    hash,
    triangleStart: 0,
    triangleCount: 2,
    geometry: {
      surfaceType: 'plane',
      area: 1,
      center: { x: 0, y: 0, z: 0 },
      normal
    },
    reference: {
      kind: 'face',
      producingFeatureId,
      lineageName,
      currentHash: hash,
      witnessVersion: 1,
      witness: {} as never
    }
  };
}

function bodyWith(faces: FaceTopology[]): BodyRepresentation {
  return { topology: { faces, edges: [] } } as unknown as BodyRepresentation;
}

function plateWithBoss(operation: 'add' | 'cut') {
  let document = box(createProjectDocument('Boss', user));
  const plate = document.bodyOrder[0]!;
  const sketch = addSketchFeature(document, {
    name: 'Sketch',
    planeRef: { type: 'canonical', plane: 'XY', offset: 10 },
    objects: [
      { objectKind: 'rectangle', width: 4, height: 4, centerX: 5, centerY: 5 }
    ]
  });
  const extruded = extrudeSketch(sketch.document, {
    name: 'Boss',
    bodyName: numberedBodyName(sketch.document, 'Boss'),
    sketchId: sketch.sketchId,
    distance: operation === 'add' ? 4 : -4,
    operation,
    targetBodyId: plate
  });
  document = extruded.document;
  return { document, plate, result: extruded.bodyId };
}

describe('faces named by the feature that made them', () => {
  it('follows only a current copied STEP face for validation and keeps the copy name', () => {
    const imported = importStepBody(createProjectDocument('Pipe', user), {
      name: 'Import',
      artifactId: 'pipe',
      sourceName: 'pipe.step',
      stepText: 'STEP'
    });
    const copy = transformBody(imported.document, {
      name: 'Move copy',
      targetBodyId: imported.bodyId,
      translation: { x: 40, y: 0, z: 0 },
      copy: true
    });
    const tool = box(copy.document);
    const native = transformBody(tool, {
      name: 'Tool copy',
      targetBodyId: tool.bodyOrder.at(-1)!,
      translation: { x: 40, y: 0, z: 0 },
      copy: true
    });
    const { document, bodyId } = booleanBodies(native.document, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [copy.bodyId, native.bodyId]
    });
    const cut = featureOfBody(document, bodyId);
    const operand = (slot: number, name: string) =>
      face(7, cut.featureId, `boolean.face.operand.${slot}.${name}`);
    const step = 'import.step.face.4881c57b';
    const wall = operand(0, step);
    expect(faceProducingFeature(document, wall)?.name).toBe('Move copy');
    expect(hasImportedStepFaceSource(document, wall)).toBe(true);
    for (const other of [
      { ...wall, hash: 8 },
      operand(0, 'primitive.cylinder.face.wall'),
      operand(0, `direct-edit.resize-blend.band.${step}`),
      operand(1, 'primitive.box.face.z-max'),
      operand(1, step),
      operand(2, step)
    ])
      expect(hasImportedStepFaceSource(document, other)).toBe(false);
  });

  it('traces a Boolean operand on the second linked STEP copy', () => {
    const imported = importStepBody(createProjectDocument('Pipe', user), {
      name: 'Import',
      artifactId: 'pipe',
      sourceName: 'pipe.step',
      stepText: 'STEP'
    });
    const copies = transformBody(imported.document, {
      name: 'Copies',
      targetBodyId: imported.bodyId,
      translation: { x: 40, y: 0, z: 0 },
      copy: true,
      stamps: 2
    });
    const owner = featureOfBody(copies.document, copies.bodyId);
    const second = transformStampBodyIds(owner.data)[0]!;
    const tool = box(copies.document);
    const { document, bodyId } = booleanBodies(tool, {
      name: 'Cut',
      operation: 'subtract',
      targetBodyIds: [second, tool.bodyOrder.at(-1)!]
    });
    const cut = featureOfBody(document, bodyId);
    const wall = face(
      7,
      cut.featureId,
      'boolean.face.operand.0.import.step.face.4881c57b'
    );
    expect(hasImportedStepFaceSource(document, wall)).toBe(true);
    expect(hasImportedStepFaceSource(document, { ...wall, hash: 8 })).toBe(
      false
    );
    expect(faceProducingFeature(document, wall)).toBeNull();
  });

  it('reads a primitive face as its numbered body', () => {
    const document = box(box(createProjectDocument('Boxes', user)));
    const second = featureOfBody(document, document.bodyOrder[1]!);
    const top = face(1, second.featureId, 'primitive.box.face.z-max');
    expect(producedFaceName(document, bodyWith([top]), top)).toBe(
      'Box 2 · Top face'
    );
  });

  it('splits an add extrude into the target it kept and the boss it grew', () => {
    const { document, result } = plateWithBoss('add');
    const boss = featureOfBody(document, result);
    const kept = face(
      1,
      boss.featureId,
      'boolean.face.target.primitive.box.face.z-max'
    );
    const cap = face(
      2,
      boss.featureId,
      'boolean.face.tool.sweep.face.cap.end.region.r.o.0'
    );
    const wall = face(
      3,
      boss.featureId,
      'boolean.face.tool.sweep.face.side.region.r.o.0',
      { x: 0, y: -1, z: 0 }
    );
    const body = bodyWith([kept, cap, wall]);
    expect(
      producedFaceNames(document, body, [kept, cap, wall]).map(
        (name) => name?.name
      )
    ).toEqual(['Box 1 · Top face', 'Boss · Top face', 'Boss · Front face']);
  });

  it('distinguishes a carried STEP band from a new round on the same body', () => {
    const imported = importStepBody(createProjectDocument('Pipe', user), {
      name: 'Import',
      artifactId: 'pipe',
      sourceName: 'pipe.step',
      stepText: 'STEP'
    });
    const { document, bodyId } = filletEdges(imported.document, {
      name: 'Fillet',
      targetBodyId: imported.bodyId,
      edgeHashes: [9],
      size: 3
    });
    const band = (hash: number, producer: FeatureId): FaceTopology => {
      const patch = face(hash, producer, 'face.blend');
      return {
        ...patch,
        geometry: {
          ...patch.geometry!,
          surfaceType: 'bspline',
          featureType: 'blend'
        }
      };
    };
    const source = featureOfBody(document, imported.bodyId);
    const carried = band(1, source.featureId);
    const native = band(2, featureOfBody(document, bodyId).featureId);
    const body: BodyRepresentation = {
      ...bodyWith([carried, native]),
      bodyId,
      source: 'fillet'
    };
    const pick = {
      kind: 'face' as const,
      bodyId,
      hash: 1,
      topologyId: 'face:1'
    };
    expect(isCarriedStepBlend(document, body, pick)).toBe(true);
    expect(
      isCarriedStepBlend(document, { ...body, source: 'chamfer' }, pick)
    ).toBe(true);
    expect(
      isCarriedStepBlend(document, body, {
        ...pick,
        hash: 2,
        topologyId: 'face:2'
      })
    ).toBe(false);
    expect(
      isCarriedStepBlend(document, body, { ...pick, topologyId: 'face:2' })
    ).toBe(false);
    expect(
      isCarriedStepBlend(document, body, { ...pick, bodyId: imported.bodyId })
    ).toBe(false);
    for (const faces of [
      [carried, { ...carried, topologyId: 'face:other' }],
      [{ ...carried, reference: { ...carried.reference!, currentHash: 7 } }],
      [face(1, source.featureId, 'step.face.plane')]
    ]) {
      expect(
        isCarriedStepBlend(
          document,
          { ...body, topology: { faces, edges: [] } },
          pick
        )
      ).toBe(false);
    }
  });

  it('follows a fillet copy of a box face back to the box', () => {
    const base = box(box(createProjectDocument('Fillet', user)));
    const target = base.bodyOrder[1]!;
    const { document } = filletEdges(base, {
      name: 'Fillet',
      targetBodyId: target,
      edgeHashes: [9],
      size: 1
    });
    const fillet = featureOfBody(document, document.bodyOrder.at(-1)!);
    const side = face(1, fillet.featureId, 'modifier.box.face.x-max', {
      x: 1,
      y: 0,
      z: 0
    });
    const blend = face(2, fillet.featureId, 'modifier.box.face.blend.0');
    expect(faceProducingFeature(document, side)?.name).toBe('Box');
    expect(producedFaceName(document, bodyWith([side]), side)).toBe(
      'Box 2 · Right face'
    );
    // A blend is the fillet's own face.
    expect(faceProducingFeature(document, blend)?.name).toBe('Fillet');
  });

  it('reads a body still named "<feature> Body" as its feature', () => {
    const document = box(createProjectDocument('Legacy', user), false);
    const feature = featureOfBody(document, document.bodyOrder[0]!);
    const top = face(1, feature.featureId, 'primitive.box.face.z-max');
    expect(producedFaceName(document, bodyWith([top]), top)).toBe(
      'Box · Top face'
    );
  });

  it('says nothing for a face whose lineage cannot place it', () => {
    const document = box(createProjectDocument('Unnamed', user));
    const feature = featureOfBody(document, document.bodyOrder[0]!);
    const stale = {
      ...face(1, feature.featureId, 'primitive.box.face.z-max'),
      hash: 7
    };
    const foreign = face(
      2,
      'feature_gone' as FeatureId,
      'primitive.box.face.z-max'
    );
    const bare = { ...face(3, feature.featureId, 'x') };
    delete (bare as { reference?: unknown }).reference;
    for (const candidate of [stale, foreign, bare]) {
      expect(
        producedFaceName(document, bodyWith([candidate]), candidate)
      ).toBeNull();
    }
  });

  it('owns a face the lineage cannot place by its body, as the tag does', () => {
    const document = box(box(createProjectDocument('Agree', user)));
    const second = featureOfBody(document, document.bodyOrder[1]!);
    const top = face(1, second.featureId, 'primitive.box.face.z-max');
    // No lineage: a face a union merged from two boxes.
    const merged = { ...face(2, second.featureId, 'x', { x: 0, y: 0, z: -1 }) };
    delete (merged as { reference?: unknown }).reference;
    const body: BodyRepresentation = {
      ...bodyWith([top, merged]),
      name: 'Union 1'
    };
    const labels = modelingFaceOptions(
      body.topology,
      body,
      faceNamerFor(document)
    ).map((option) => option.label);
    // One list never mixes "Box 2 · Top face" with a bare "Bottom face", and
    // both rows are spelled as the viewport tag spells a face.
    expect(labels).toEqual(['Box 2 · Top face', 'Union 1 · Bottom face']);
    expect(labels[1]).toBe(
      topologySelectionLabel(body, {
        kind: 'face',
        hash: 2,
        topologyId: 'face:2'
      })
    );
    // Without the namer (still loading) every row is the tag's own name.
    expect(
      modelingFaceOptions(body.topology, body).map((option) => option.label)
    ).toEqual(['Union 1 · Top face', 'Union 1 · Bottom face']);
  });

  it('names a body once per document, however often the list renders', () => {
    const document = box(createProjectDocument('Cached', user));
    const feature = featureOfBody(document, document.bodyOrder[0]!);
    const faces = [face(1, feature.featureId, 'primitive.box.face.z-max')];
    const body = bodyWith(faces);
    const namer = faceNamerFor(document);
    const first = namer(body, faces);
    expect(first.map((name) => name?.name)).toEqual(['Box 1 · Top face']);
    expect(namer(body, faces)).toBe(first);
    // New topology is named afresh.
    expect(namer(body, [...faces])).not.toBe(first);
  });
});
