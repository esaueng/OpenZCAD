import { describe, expect, it } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  createProjectDocument,
  directEditBody,
  filletEdges,
  listFeaturesInOrder,
  setNodeMetadata
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type FaceWitnessV1,
  type FeatureId,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { planFaceOffset } from './faceOffsetPlan';
import {
  offsetBeforeBlends,
  refusalInvitesOffsetBeforeBlends
} from './offsetBeforeBlends';

/**
 * The route itself, without a kernel: which fillet the row lands above,
 * which face it names there, and which refusals ask for it. The exact-kernel
 * rebuild of the route is `test/offset-before-blends.test.ts`.
 */

const user = toUserId('user_offset_before_blends');

function face(
  hash: number,
  normal: Vector3,
  center: Vector3,
  name?: { featureId: FeatureId; lineageName: string },
  surfaceType: 'plane' | 'cylinder' = 'plane'
): FaceTopology {
  const reference: FaceTopologyReferenceV5 | undefined = name
    ? {
        kind: 'face',
        producingFeatureId: name.featureId,
        lineageName: name.lineageName,
        currentHash: hash,
        witnessVersion: 1,
        witness: {} as FaceWitnessV1
      }
    : undefined;
  return {
    topologyId: `face:${hash}`,
    hash,
    triangleStart: 0,
    triangleCount: 2,
    ...(reference ? { reference } : {}),
    geometry: { surfaceType, area: 100, center, normal }
  };
}

function representation(
  bodyId: BodyId,
  faces: FaceTopology[]
): BodyRepresentation {
  return {
    bodyId,
    name: 'Body',
    source: 'primitive',
    color: '#56b4e9',
    consumed: false,
    exportableStep: true,
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([]),
      indices: Uint32Array.from([])
    },
    faceCount: faces.length,
    volume: 1,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 10, z: 10 } },
    topology: { faces, edges: [] }
  };
}

const X = { x: 1, y: 0, z: 0 };
const Z = { x: 0, y: 0, z: 1 };

/**
 * Box, then two fillets one straight after the other. The right face is
 * named by the box on every body; the top face has no name anywhere.
 */
function twiceFilleted(between?: 'direct-edit') {
  let document = addPrimitiveFeature(createProjectDocument('Part', user), {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 10, height: 10, depth: 10 }
  });
  const boxBodyId = document.bodyOrder[0]!;
  const boxId = listFeaturesInOrder(document)[0]!.featureId;
  const first = filletEdges(document, {
    name: 'Fillet 1',
    targetBodyId: boxBodyId,
    edgeHashes: [11],
    size: 1
  });
  document = first.document;
  if (between) {
    document = directEditBody(document, {
      name: 'Earlier offset',
      targetBodyId: first.bodyId,
      operation: {
        kind: 'offset-face',
        faceHash: 2,
        sourceSurfaceType: 'plane',
        sourceArea: 100,
        sourceCenter: { x: 5, y: 5, z: 10 },
        sourceNormal: Z,
        offset: 1
      }
    }).document;
  }
  const second = filletEdges(document, {
    name: 'Fillet 2',
    targetBodyId: first.bodyId,
    edgeHashes: [12],
    size: 1
  });
  document = second.document;
  const right = { featureId: boxId, lineageName: 'primitive.box.face.x-max' };
  const faces = (seed: number) => [
    face(seed + 1, X, { x: 10, y: 5, z: 5 - seed / 1000 }, right),
    face(seed + 2, Z, { x: 5 - seed / 1000, y: 5, z: 10 })
  ];
  document = {
    ...document,
    derived: {
      ...document.derived,
      bodyRepresentations: {
        [boxBodyId]: representation(boxBodyId, faces(100)),
        [first.bodyId]: representation(first.bodyId, faces(200)),
        [second.bodyId]: representation(second.bodyId, faces(300))
      }
    }
  };
  return {
    document,
    boxBodyId,
    midBodyId: first.bodyId,
    bodyId: second.bodyId,
    picked: document.derived.bodyRepresentations[second.bodyId]!.topology!.faces
  };
}

function build(
  model: ReturnType<typeof twiceFilleted>,
  picked: FaceTopology,
  document: ProjectDocument = model.document
) {
  return offsetBeforeBlends({
    document,
    bodyId: model.bodyId,
    face: picked,
    offset: 2.5,
    name: 'Offset face'
  });
}

describe('offsetBeforeBlends', () => {
  it('places the offset on the body the fillets were cut from, above the first of them', () => {
    const model = twiceFilleted();
    const route = build(model, model.picked[0]!);
    expect(route?.before.name).toBe('Fillet 1');
    expect(route?.sourceBodyId).toBe(model.boxBodyId);
    if (!route) return;

    const manager = new CommandManager(model.document);
    manager.execute(route.command);
    const features = listFeaturesInOrder(manager.document);
    expect(features.map((feature) => feature.name)).toEqual([
      'Box',
      'Offset face',
      'Fillet 1',
      'Fillet 2'
    ]);
    expect(features[1]!.featureId).toBe(route.featureId);
    // The face as it stands before the fillets, by its name there.
    expect(features[1]!.data).toMatchObject({
      featureKind: 'direct-edit',
      targetBodyId: model.boxBodyId,
      operation: {
        kind: 'offset-face',
        faceHash: 101,
        faceReference: { lineageName: 'primitive.box.face.x-max' },
        sourceCenter: { x: 10, y: 5, z: 4.9 },
        offset: 2.5
      }
    });
    // One step in history: one undo takes the row and its placement back.
    manager.undo();
    expect(
      listFeaturesInOrder(manager.document).map((feature) => feature.name)
    ).toEqual(['Box', 'Fillet 1', 'Fillet 2']);
  });

  it('finds an unnamed face by its plane when that plane holds one face on each body', () => {
    const model = twiceFilleted();
    const route = build(model, model.picked[1]!);
    expect(route?.sourceBodyId).toBe(model.boxBodyId);
    const added = listFeaturesInOrder(route!.command.apply(model.document))[1]!;
    expect(added.data).toMatchObject({
      operation: { faceHash: 102, sourceNormal: Z }
    });
    expect(
      added.data.featureKind === 'direct-edit' &&
        added.data.operation.kind === 'offset-face' &&
        added.data.operation.faceReference
    ).toBeUndefined();
  });

  it('gives no route when two faces share the picked plane', () => {
    const model = twiceFilleted();
    const source = model.document.derived.bodyRepresentations[model.boxBodyId]!;
    const twin = face(199, Z, { x: 8, y: 8, z: 10 });
    const document: ProjectDocument = {
      ...model.document,
      derived: {
        ...model.document.derived,
        bodyRepresentations: {
          ...model.document.derived.bodyRepresentations,
          [model.boxBodyId]: representation(model.boxBodyId, [
            ...source.topology!.faces,
            twin
          ])
        }
      }
    };
    expect(build(model, model.picked[1]!, document)).toBeNull();
    // The named face still has one answer.
    expect(build(model, model.picked[0]!, document)).not.toBeNull();
  });

  it('gives no route when the name is on a face that turned', () => {
    const model = twiceFilleted();
    const turned = {
      ...model.picked[0]!,
      geometry: { ...model.picked[0]!.geometry!, normal: Z }
    };
    expect(build(model, turned)).toBeNull();
  });

  it('stops at a body something else edits between two fillets', () => {
    const model = twiceFilleted('direct-edit');
    const route = build(model, model.picked[0]!);
    expect(route?.before.name).toBe('Fillet 2');
    expect(route?.sourceBodyId).toBe(model.midBodyId);
    expect(
      listFeaturesInOrder(route!.command.apply(model.document)).map(
        (feature) => feature.name
      )
    ).toEqual(['Box', 'Fillet 1', 'Earlier offset', 'Offset face', 'Fillet 2']);
  });

  it('walks no further back than a suppressed fillet', () => {
    const model = twiceFilleted();
    const first = listFeaturesInOrder(model.document)[1]!;
    const document = setNodeMetadata(model.document, {
      nodeId: first.id,
      metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    });
    expect(build(model, model.picked[0]!, document)?.before.name).toBe(
      'Fillet 2'
    );
  });

  it('gives no route while history is rolled back', () => {
    const model = twiceFilleted();
    const last = listFeaturesInOrder(model.document)[2]!;
    const document = setNodeMetadata(model.document, {
      nodeId: last.id,
      metadata: { [FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY]: true }
    });
    expect(build(model, model.picked[0]!, document)).toBeNull();
  });

  it('gives no route for a curved face, a body no blend made, or missing topology', () => {
    const model = twiceFilleted();
    expect(
      build(model, face(7, X, { x: 0, y: 0, z: 0 }, undefined, 'cylinder'))
    ).toBeNull();
    expect(
      offsetBeforeBlends({
        document: model.document,
        bodyId: model.boxBodyId,
        face: model.picked[0]!,
        offset: 1,
        name: 'Offset face'
      })
    ).toBeNull();
    expect(
      build(model, model.picked[0]!, {
        ...model.document,
        derived: { ...model.document.derived, bodyRepresentations: {} }
      })
    ).toBeNull();
  });
});

describe('planFaceOffset on a body that ends in fillets', () => {
  it('carries the route on a local plan and withholds it from an explicitly local one', () => {
    const model = twiceFilleted();
    const picked = model.picked[1]!;
    const plan = planFaceOffset({
      document: model.document,
      bodyId: model.bodyId,
      face: picked,
      faceHash: picked.hash,
      offset: 2.5004
    });
    expect(plan?.kind).toBe('direct-edit');
    if (plan?.kind !== 'direct-edit') return;
    const route = plan.beforeBlends?.();
    expect(route?.before.name).toBe('Fillet 1');
    // The same stored distance as the local edit, to the same rounding.
    expect(
      listFeaturesInOrder(route!.command.apply(model.document))[1]!.data
    ).toMatchObject({ operation: { offset: 2.5 } });

    const local = planFaceOffset({
      document: model.document,
      bodyId: model.bodyId,
      face: picked,
      faceHash: picked.hash,
      offset: 2.5,
      localOnly: true
    });
    expect(local?.kind === 'direct-edit' && local.beforeBlends).toBeUndefined();
  });
});

describe('refusalInvitesOffsetBeforeBlends', () => {
  // The kernel's own words for the three refusals of the report.
  const PARTIAL_SUPPORT =
    'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: exact reconstruction refused: plane/cylinder support contacts are not full closed loops); exact prismatic blend translation failed (resize blend: exact reconstruction refused: blend face 106 reaches non-invariant cylinder support face 133 across edge 216)';
  const NURBS_END =
    'resize blend: exact reconstruction refused: remove/rebuild failed (resize blend: unsupported configuration: blend end face 12 is a nurbs surface; exact removal of a band ending on curved geometry needs a curved-carrier sharp termination (line-surface piercing plus curved wire re-cut), which is not implemented)';
  const TORUS_NEIGHBOUR =
    'offset: move-face does not support face 41 (torus): face is adjacent to selected move boundary edge 77';

  it.each([PARTIAL_SUPPORT, NURBS_END, TORUS_NEIGHBOUR])(
    'answers a blend the kernel would not carry: %s',
    (detail) => {
      expect(
        refusalInvitesOffsetBeforeBlends({
          message: 'The exact kernel failed internally on this operation.',
          detail
        })
      ).toBe(true);
      // The refusal may arrive unsplit, behind the feature's name.
      expect(
        refusalInvitesOffsetBeforeBlends({
          message: `Feature "Offset face": ${detail}`
        })
      ).toBe(true);
    }
  );

  it.each([
    'offset: move-face would change topology at face Some(Id(1069)), edge None: swept face reaches nonadjacent face 1071 before completing the move',
    'Edge modifier edge is stale: The selected edge lineage no longer exists.',
    'offset: move-face does not support face 4 (plane): face is adjacent to selected move boundary edge 9',
    'The document changed while the edit was validating.'
  ])('leaves a refusal about the move itself alone: %s', (detail) => {
    expect(
      refusalInvitesOffsetBeforeBlends({ message: 'Refused.', detail })
    ).toBe(false);
  });

  it('leaves a question the user must answer alone', () => {
    expect(
      refusalInvitesOffsetBeforeBlends({
        message: 'Refused.',
        detail: PARTIAL_SUPPORT,
        code: 'ambiguous_rim_chamfer'
      })
    ).toBe(false);
  });
});
