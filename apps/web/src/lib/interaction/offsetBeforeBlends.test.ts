import { describe, expect, it } from 'vitest';
import { CommandManager } from '@openzcad/command-system';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  directEditBody,
  filletEdges,
  listFeaturesInOrder,
  setNodeMetadata,
  transformBody
} from '@openzcad/document-core';
import {
  FEATURE_ROLLBACK_SUPPRESSED_METADATA_KEY,
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type BodyId,
  type BodyRepresentation,
  type DatumPlaneDefinition,
  type EdgeTopology,
  type EdgeTopologyReferenceV5,
  type EdgeWitnessV1,
  type FaceTopology,
  type FaceTopologyReferenceV5,
  type FaceWitnessV1,
  type FeatureId,
  type FeatureWarning,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { planFaceOffset } from './faceOffsetPlan';
import {
  followMovedEdges,
  offsetBeforeBlends,
  previewsOffsetBeforeBlendsFirst,
  refusalInvitesOffsetBeforeBlends,
  rememberOffsetBeforeBlends,
  rememberedOffsetBeforeBlends,
  type OffsetBeforeBlends,
  type RebuiltForFollowing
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
  faces: FaceTopology[],
  edges: EdgeTopology[] = []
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
    topology: { faces, edges }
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

  it('stops at a body a datum between two fillets stands on', () => {
    // The datum names the body only inside its face source; nothing lists it
    // as an input. A row placed above the first fillet would move the face
    // out from under it.
    const model = twiceFilleted();
    const mid = model.document.derived.bodyRepresentations[model.midBodyId]!;
    const on = mid.topology!.faces[0]!;
    const definition = {
      kind: 'offset',
      source: {
        type: 'face',
        bodyId: model.midBodyId,
        faceHash: on.hash,
        faceReference: on.reference!,
        sourceCentroid: on.geometry!.center
      },
      offset: 0
    } as unknown as DatumPlaneDefinition;
    const withDatum = addDatumPlane(model.document, {
      name: 'Datum',
      definition
    }).document;
    const order = withDatum.featureOrder;
    const document: ProjectDocument = {
      ...withDatum,
      // Between the two fillets, where it was picked.
      featureOrder: [order[0]!, order[1]!, order[3]!, order[2]!],
      derived: model.document.derived
    };
    expect(
      listFeaturesInOrder(document).map((feature) => feature.name)
    ).toEqual(['Box', 'Fillet 1', 'Datum', 'Fillet 2']);
    const route = build(model, model.picked[0]!, document);
    expect(route?.before.name).toBe('Fillet 2');
    expect(route?.sourceBodyId).toBe(model.midBodyId);
  });

  describe('an unnamed face, found by its plane', () => {
    // Fillets never move a plane, so the picked plane is the same face on
    // the body they were cut from. What follows the fillets can move one.
    function after(
      edit: (
        document: ProjectDocument,
        bodyId: BodyId
      ) => { document: ProjectDocument }
    ) {
      const model = twiceFilleted();
      const document: ProjectDocument = {
        ...edit(model.document, model.bodyId).document,
        derived: model.document.derived
      };
      return {
        unnamed: build(model, model.picked[1]!, document),
        named: build(model, model.picked[0]!, document)
      };
    }
    const offsetAlong = (sourceNormal: Vector3) =>
      after((document, targetBodyId) =>
        directEditBody(document, {
          name: 'Later offset',
          targetBodyId,
          operation: {
            kind: 'offset-face',
            faceHash: 301,
            sourceSurfaceType: 'plane',
            sourceArea: 100,
            sourceCenter: { x: 5, y: 5, z: 5 },
            sourceNormal,
            offset: 1
          }
        })
      );

    it('is not looked for once the body was moved after its fillets', () => {
      // A stepped part slid down by its own step puts the upper ledge on the
      // plane the lower one had before the fillets: the one face on that
      // plane there is the wrong face.
      const moved = after((document, targetBodyId) =>
        transformBody(document, {
          name: 'Move',
          targetBodyId,
          translation: { x: 0, y: 0, z: -10 }
        })
      );
      expect(moved.unnamed).toBeNull();
      // Nor by name: only direct edits replay as the same edit (below).
      expect(moved.named).toBeNull();
    });

    it('is not looked for after a later offset facing the same way', () => {
      const pushed = offsetAlong(Z);
      expect(pushed.unnamed).toBeNull();
      expect(pushed.named).not.toBeNull();
    });

    it('is still found after later offsets facing another way', () => {
      expect(offsetAlong(X).unnamed?.sourceBodyId).toBeDefined();
      expect(offsetAlong({ x: 0, y: 0, z: -1 }).unnamed).not.toBeNull();
    });

    it('ignores a later edit that is suppressed', () => {
      const model = twiceFilleted();
      const moved = transformBody(model.document, {
        name: 'Move',
        targetBodyId: model.bodyId,
        translation: { x: 0, y: 0, z: -10 }
      }).document;
      const move = listFeaturesInOrder(moved).at(-1)!;
      const document: ProjectDocument = {
        ...setNodeMetadata(moved, {
          nodeId: move.id,
          metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
        }),
        derived: model.document.derived
      };
      expect(build(model, model.picked[1]!, document)).not.toBeNull();
    });
  });

  describe('something else reading the bodies it rebuilds', () => {
    // From the new row on, history replays on the moved face. A move made
    // at the end of history leaves all of this where it is.
    function sketchOn(
      document: ProjectDocument,
      bodyId: BodyId,
      on: FaceTopology
    ) {
      return addSketchFeature(document, {
        name: 'Sketch',
        planeRef: {
          type: 'face',
          bodyId,
          faceHash: on.hash,
          sourceArea: 100,
          sourceCenter: on.geometry!.center,
          sourceNormal: on.geometry!.normal!,
          frame: {
            origin: on.geometry!.center,
            xAxis: { x: 0, y: 1, z: 0 },
            yAxis: { x: 0, y: 0, z: 1 },
            zAxis: on.geometry!.normal!
          }
        }
      }).document;
    }
    const facesOf = (model: ReturnType<typeof twiceFilleted>, id: BodyId) =>
      model.document.derived.bodyRepresentations[id]!.topology!.faces;

    it('lands after a sketch drawn on a face between two fillets', () => {
      // The row that uses the sketch stores only its id; the face it stands
      // on is on the sketch. Under the first fillet, the offset would carry
      // the sketch and all drawn on it along with the face.
      const model = twiceFilleted();
      const sketched = sketchOn(
        model.document,
        model.midBodyId,
        facesOf(model, model.midBodyId)[0]!
      );
      const order = sketched.featureOrder;
      const document: ProjectDocument = {
        ...sketched,
        featureOrder: [order[0]!, order[1]!, order[3]!, order[2]!],
        derived: model.document.derived
      };
      expect(
        listFeaturesInOrder(document).map((feature) => feature.name)
      ).toEqual(['Box', 'Fillet 1', 'Sketch', 'Fillet 2']);
      const route = build(model, model.picked[0]!, document);
      expect(route?.before.name).toBe('Fillet 2');
      expect(
        listFeaturesInOrder(route!.command.apply(document)).map(
          (feature) => feature.name
        )
      ).toEqual(['Box', 'Fillet 1', 'Sketch', 'Offset face', 'Fillet 2']);
    });

    it.each([
      [
        'the picked body',
        (model: ReturnType<typeof twiceFilleted>) => model.bodyId
      ],
      [
        'a body between the fillets',
        (model: ReturnType<typeof twiceFilleted>) => model.midBodyId
      ],
      [
        'the body the fillets were cut from',
        (model: ReturnType<typeof twiceFilleted>) => model.boxBodyId
      ]
    ])('gives no route under a later sketch on %s', (_, body) => {
      const model = twiceFilleted();
      const bodyId = body(model);
      const document: ProjectDocument = {
        ...sketchOn(model.document, bodyId, facesOf(model, bodyId)[0]!),
        derived: model.document.derived
      };
      expect(build(model, model.picked[0]!, document)).toBeNull();
    });

    it('gives no route under a later sketch that projects one of their edges', () => {
      const model = twiceFilleted();
      const sketched = addSketchFeature(model.document, {
        name: 'Sketch',
        plane: 'XY',
        offset: 0
      });
      const sketch = Object.values(sketched.document.nodes).find(
        (node) => node.kind === 'sketch'
      )!;
      const objectId = 'ent_projected';
      const document = {
        ...sketched.document,
        nodes: {
          ...sketched.document.nodes,
          [sketch.id]: { ...sketch, objectIds: [objectId] },
          [objectId]: {
            id: objectId,
            kind: 'sketch-object',
            data: {
              projection: {
                mode: 'linked',
                source: { bodyId: model.bodyId }
              }
            }
          }
        },
        derived: model.document.derived
      } as unknown as ProjectDocument;
      expect(build(model, model.picked[0]!, document)).toBeNull();
      // A sketch that reads none of them is no one's business.
      expect(
        build(model, model.picked[0]!, {
          ...sketched.document,
          derived: model.document.derived
        })
      ).not.toBeNull();
    });

    it('gives no route once the body the fillets were cut from was moved again', () => {
      // The body as last built is then not the body the fillets read: its
      // faces lie elsewhere, and one of them can lie on the picked plane.
      const model = twiceFilleted();
      const document: ProjectDocument = {
        ...transformBody(model.document, {
          name: 'Move',
          targetBodyId: model.boxBodyId,
          translation: { x: 0, y: 0, z: 0 },
          rotationDeg: { x: 0, y: 0, z: 180 }
        }).document,
        derived: model.document.derived
      };
      expect(build(model, model.picked[0]!, document)).toBeNull();
      expect(build(model, model.picked[1]!, document)).toBeNull();
    });

    it('still replays direct edits made on the picked body after its fillets', () => {
      const model = twiceFilleted();
      const document: ProjectDocument = {
        ...directEditBody(model.document, {
          name: 'Later offset',
          targetBodyId: model.bodyId,
          operation: {
            kind: 'offset-face',
            faceHash: 301,
            sourceSurfaceType: 'plane',
            sourceArea: 100,
            sourceCenter: { x: 5, y: 5, z: 5 },
            sourceNormal: Z,
            offset: 1
          }
        }).document,
        derived: model.document.derived
      };
      expect(build(model, model.picked[0]!, document)?.before.name).toBe(
        'Fillet 1'
      );
    });

    it('gives no route while a row it would replay does not build', () => {
      // A later edit whose pick is stale today could find its face again on
      // the moved body, and its change would ride along with this one.
      const model = twiceFilleted();
      const edited = directEditBody(model.document, {
        name: 'Later offset',
        targetBodyId: model.bodyId,
        operation: {
          kind: 'offset-face',
          faceHash: 999,
          sourceSurfaceType: 'plane',
          sourceArea: 100,
          sourceCenter: { x: 5, y: 5, z: 5 },
          sourceNormal: Z,
          offset: 1
        }
      }).document;
      const later = listFeaturesInOrder(edited).at(-1)!;
      const fillet = listFeaturesInOrder(edited)[1]!;
      const warned = (
        featureId: FeatureId,
        kind: FeatureWarning['kind']
      ): ProjectDocument => {
        const message = `Feature "${featureId}": ${kind}.`;
        return {
          ...edited,
          derived: {
            ...model.document.derived,
            warnings: [message],
            featureWarnings: [{ featureId, featureName: 'Row', message, kind }]
          }
        };
      };
      expect(
        build(model, model.picked[0]!, warned(later.featureId, 'build-failed'))
      ).toBeNull();
      expect(
        build(model, model.picked[0]!, warned(fillet.featureId, 'refusal'))
      ).toBeNull();
      // An approximation is a row that built; a row before the new one is
      // not replayed.
      expect(
        build(model, model.picked[0]!, warned(later.featureId, 'advisory'))
      ).not.toBeNull();
      expect(
        build(
          model,
          model.picked[0]!,
          warned(listFeaturesInOrder(edited)[0]!.featureId, 'build-failed')
        )
      ).not.toBeNull();
      // Warnings no one is named for could be any row's.
      const unattributed = warned(later.featureId, 'build-failed');
      delete unattributed.derived.featureWarnings;
      expect(build(model, model.picked[0]!, unattributed)).toBeNull();
    });

    it('reads the typed warnings the session holds for a committed document', () => {
      // A committed document's `derived` has its typed warnings stripped; an
      // approximate fillet's advisory is then a bare string. The session's
      // record says what it is, and only a failing row withholds the route.
      const model = twiceFilleted();
      const fillet = listFeaturesInOrder(model.document)[1]!;
      const record = (kind: FeatureWarning['kind']): FeatureWarning => ({
        featureId: fillet.featureId,
        featureName: fillet.name,
        message: `Feature "${fillet.name}": ${kind}.`,
        kind
      });
      const committed = (warning: FeatureWarning): ProjectDocument => {
        const { featureWarnings: _typed, ...derived } = model.document.derived;
        return {
          ...model.document,
          derived: { ...derived, warnings: [warning.message] }
        };
      };
      const advisory = record('advisory');
      const failing = record('build-failed');
      const routed = (document: ProjectDocument, typed?: FeatureWarning[]) =>
        offsetBeforeBlends({
          document,
          bodyId: model.bodyId,
          face: model.picked[0]!,
          offset: 2.5,
          name: 'Offset face',
          ...(typed ? { featureWarnings: typed } : {})
        });
      expect(routed(committed(advisory))).toBeNull();
      expect(routed(committed(advisory), [advisory])?.before.name).toBe(
        'Fillet 1'
      );
      expect(routed(committed(failing), [failing])).toBeNull();
      // A document that carries its own record is read, not the session's.
      expect(
        routed(
          {
            ...committed(failing),
            derived: {
              ...committed(failing).derived,
              featureWarnings: [failing]
            }
          },
          []
        )
      ).toBeNull();
    });
  });

  it('takes the row ids and picks of an earlier value of the same drag', () => {
    const model = twiceFilleted();
    const first = build(model, model.picked[0]!)!;
    const filletId = listFeaturesInOrder(model.document)[1]!.featureId;
    const picks = new Map([
      [filletId, { edgeReferences: [], edgeHashes: [] }],
      // A blend this body's history does not hold is nobody's to rewrite.
      ['feat_elsewhere' as FeatureId, { edgeReferences: [], edgeHashes: [] }]
    ]);
    const next = offsetBeforeBlends({
      document: model.document,
      bodyId: model.bodyId,
      face: model.picked[0]!,
      offset: 4,
      name: 'Offset face',
      reuse: { ids: first.ids, picks }
    });
    expect(next?.featureId).toBe(first.featureId);
    expect([...next!.picks.keys()]).toEqual([filletId]);
    // Once that row is in the document its ids are spent.
    const committed = first.command.apply(model.document);
    expect(
      offsetBeforeBlends({
        document: { ...committed, derived: model.document.derived },
        bodyId: model.bodyId,
        face: model.picked[0]!,
        offset: 4,
        name: 'Offset face',
        reuse: { ids: first.ids, picks: new Map() }
      })
    ).toBeNull();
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

describe('followMovedEdges', () => {
  const Y = { x: 0, y: 1, z: 0 };

  function edge(
    hash: number,
    adjacentFaceHashes: number[],
    name?: { featureId: FeatureId; lineageName: string }
  ): EdgeTopology {
    const reference: EdgeTopologyReferenceV5 | undefined = name
      ? {
          kind: 'edge',
          producingFeatureId: name.featureId,
          lineageName: name.lineageName,
          currentHash: hash,
          witnessVersion: 1,
          witness: {} as EdgeWitnessV1
        }
      : undefined;
    return {
      topologyId: `edge:${hash}`,
      hash,
      adjacentFaceHashes,
      ...(reference ? { reference } : {})
    } as EdgeTopology;
  }

  /**
   * A box and one fillet on the edge between its right and top faces. The
   * offset of the right face republishes that edge: `rebuilt` is the box as
   * the route's rebuild shows it, with the fillet failed for its lost edge.
   */
  function filleted(size: { endRadius?: number } = {}) {
    let document = addPrimitiveFeature(createProjectDocument('Part', user), {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
    const boxBodyId = document.bodyOrder[0]!;
    const boxId = listFeaturesInOrder(document)[0]!.featureId;
    const right = { featureId: boxId, lineageName: 'primitive.box.face.x-max' };
    const top = { featureId: boxId, lineageName: 'primitive.box.face.z-max' };
    const back = { featureId: boxId, lineageName: 'primitive.box.face.y-max' };
    const corner = { featureId: boxId, lineageName: 'primitive.box.edge.y' };
    const stored = edge(11, [101, 102], corner);
    const rounded = filletEdges(document, {
      name: 'Fillet',
      targetBodyId: boxBodyId,
      edgeHashes: [11],
      edgeReferences: [stored.reference!],
      size: 1,
      ...size
    });
    document = rounded.document;
    const filletId = listFeaturesInOrder(document)[1]!.featureId;
    const faces = (seed: number) => [
      face(seed + 1, X, { x: 10, y: 5, z: 5 }, right),
      face(seed + 2, Z, { x: 5, y: 5, z: 10 }, top),
      face(103, Y, { x: 5, y: 10, z: 5 }, back)
    ];
    const was = [stored, edge(12, [102, 103]), edge(13, [101, 103])];
    document = {
      ...document,
      derived: {
        ...document.derived,
        featureWarnings: [],
        bodyRepresentations: {
          [boxBodyId]: representation(boxBodyId, faces(100), was),
          [rounded.bodyId]: representation(rounded.bodyId, faces(300))
        }
      }
    };
    const route = offsetBeforeBlends({
      document,
      bodyId: rounded.bodyId,
      face: document.derived.bodyRepresentations[rounded.bodyId]!.topology!
        .faces[0]!,
      offset: 2,
      name: 'Offset face'
    })!;
    const lost: FeatureWarning = {
      featureId: filletId,
      featureName: 'Fillet',
      message:
        'Feature "Fillet": Edge modifier edge is stale: The selected edge lineage no longer exists.',
      kind: 'build-failed'
    };
    const moved = edge(21, [201, 202], {
      featureId: route.featureId,
      lineageName: 'boundary.edge.["right","top"]'
    });
    const rebuilt = (
      edges: EdgeTopology[] = [
        moved,
        edge(12, [202, 103]),
        edge(13, [201, 103])
      ],
      rebuiltFaces: FaceTopology[] = faces(200),
      featureWarnings: FeatureWarning[] = [lost]
    ): RebuiltForFollowing => ({
      featureWarnings,
      bodyRepresentations: {
        [boxBodyId]: { topology: { faces: rebuiltFaces, edges } }
      }
    });
    return {
      document,
      boxBodyId,
      boxId,
      filletId,
      route,
      rebuilt,
      moved,
      stored,
      corner,
      lost,
      faces
    };
  }

  const followed = (
    model: ReturnType<typeof filleted>,
    rebuilt: RebuiltForFollowing = model.rebuilt(),
    document: ProjectDocument = model.document
  ) => followMovedEdges(model.route, document, rebuilt);

  it('rewrites a pick to the one edge between the same two named faces', () => {
    const model = filleted();
    const next = followed(model) as OffsetBeforeBlends;
    expect(next.featureId).toBe(model.route.featureId);
    expect(next.picks.get(model.filletId)).toEqual({
      edgeReferences: [model.moved.reference],
      edgeHashes: [21]
    });
    const manager = new CommandManager(model.document);
    manager.execute(next.command);
    const features = listFeaturesInOrder(manager.document);
    expect(features.map((feature) => feature.name)).toEqual([
      'Box',
      'Offset face',
      'Fillet'
    ]);
    expect(features[2]!.data).toMatchObject({
      edgeHashes: [21],
      edgeReferences: [model.moved.reference],
      radius: 1
    });
    // One step: the row, its placement and the pick go back together.
    manager.undo();
    expect(listFeaturesInOrder(manager.document)[1]!.data).toEqual(
      listFeaturesInOrder(model.document)[1]!.data
    );
    // The same proof a second time is no further step.
    expect(followMovedEdges(next, model.document, model.rebuilt())).toBeNull();
  });

  it('never follows a name alone', () => {
    // Two edges ran between the same two faces when the pick was made (a
    // boundary a slot cut in two), each with the picked name's shape. One
    // is gone; the survivor is not shown to be the picked one.
    const model = filleted();
    const twin = edge(14, [101, 102], {
      featureId: 'feat_other' as FeatureId,
      lineageName: model.corner.lineageName
    });
    const box = model.document.derived.bodyRepresentations[model.boxBodyId]!;
    const document: ProjectDocument = {
      ...model.document,
      derived: {
        ...model.document.derived,
        bodyRepresentations: {
          ...model.document.derived.bodyRepresentations,
          [model.boxBodyId]: representation(
            model.boxBodyId,
            box.topology!.faces,
            [...box.topology!.edges, twin]
          )
        }
      }
    };
    expect(followed(model, model.rebuilt(), document)).toBeNull();
    // Nor when the rebuilt body holds two.
    expect(
      followed(
        model,
        model.rebuilt([
          model.moved,
          edge(22, [201, 202], {
            featureId: model.route.featureId,
            lineageName: model.moved.reference!.lineageName
          })
        ])
      )
    ).toBeNull();
  });

  it('follows only an edge the new row published', () => {
    const model = filleted();
    expect(
      followed(
        model,
        model.rebuilt([
          edge(21, [201, 202], {
            featureId: model.boxId,
            lineageName: 'primitive.box.edge.z'
          })
        ])
      )
    ).toBeNull();
    expect(followed(model, model.rebuilt([edge(21, [201, 202])]))).toBeNull();
  });

  it('needs both faces named, once, on both bodies', () => {
    const model = filleted();
    const [right, top, back] = model.faces(200);
    const unnamed = face(202, Z, { x: 5, y: 5, z: 10 });
    expect(
      followed(model, model.rebuilt(undefined, [right!, unnamed, back!]))
    ).toBeNull();
    expect(
      followed(
        model,
        model.rebuilt(undefined, [
          right!,
          top!,
          back!,
          { ...top!, hash: 299, topologyId: 'face:299' }
        ])
      )
    ).toBeNull();
  });

  it('leaves a failure that is not a lost edge of these fillets alone', () => {
    const model = filleted();
    // The stored pick still resolves: the fillet failed for something else.
    expect(
      followed(
        model,
        model.rebuilt([model.stored, edge(12, [102, 103])], model.faces(100))
      )
    ).toBeNull();
    // The new row itself failed.
    expect(
      followed(
        model,
        model.rebuilt(undefined, undefined, [
          { ...model.lost, featureId: model.route.featureId },
          model.lost
        ])
      )
    ).toBeNull();
    // Nothing failed that built before.
    expect(followed(model, model.rebuilt(undefined, undefined, []))).toBeNull();
    expect(
      followed(model, model.rebuilt(), {
        ...model.document,
        derived: { ...model.document.derived, featureWarnings: [model.lost] }
      })
    ).toBeNull();
  });

  it('reads what already failed from the route on a committed document', () => {
    // A committed document carries no typed warnings. The route keeps the
    // session's, so a row before it that already failed is not taken for
    // one the move broke, and the fillet's lost edge is still followed.
    const model = filleted();
    const box = listFeaturesInOrder(model.document)[0]!;
    const earlier: FeatureWarning = {
      featureId: box.featureId,
      featureName: box.name,
      message: `Feature "${box.name}": failed.`,
      kind: 'build-failed'
    };
    const { featureWarnings: _typed, ...derived } = model.document.derived;
    const committed: ProjectDocument = {
      ...model.document,
      derived: { ...derived, warnings: [earlier.message] }
    };
    const route = (featureWarnings?: FeatureWarning[]) =>
      offsetBeforeBlends({
        document: committed,
        bodyId: model.route.before.bodyId!,
        face: model.document.derived.bodyRepresentations[
          model.route.before.bodyId!
        ]!.topology!.faces[0]!,
        offset: 2,
        name: 'Offset face',
        ...(featureWarnings ? { featureWarnings } : {})
      });
    const routed = route([earlier]);
    expect(routed?.before.featureId).toBe(model.filletId);
    // The moved edge, published by this route's row.
    const moved = edge(21, [201, 202], {
      featureId: routed!.featureId,
      lineageName: 'boundary.edge.["right","top"]'
    });
    const rebuilt = model.rebuilt(
      [moved, edge(12, [202, 103]), edge(13, [201, 103])],
      undefined,
      [earlier, model.lost]
    );
    const next = followMovedEdges(routed!, committed, rebuilt);
    expect(
      next && next !== 'needs-topology' && next.picks.get(model.filletId)
    ).toEqual({ edgeReferences: [moved.reference], edgeHashes: [21] });
    // The document's own record, when it has one, is the one read.
    expect(
      followMovedEdges(
        routed!,
        {
          ...committed,
          derived: { ...committed.derived, featureWarnings: [] }
        },
        rebuilt
      )
    ).toBeNull();
  });

  it('leaves a fillet sized along its edge alone', () => {
    // A radius that runs from one end of the edge to the other reads the
    // edge's own direction, which the proof says nothing about.
    const model = filleted({ endRadius: 2 });
    expect(followed(model)).toBeNull();
  });

  it('asks for the topology a drag frame deferred', () => {
    const model = filleted();
    expect(
      followed(model, {
        featureWarnings: [model.lost],
        bodyRepresentations: { [model.boxBodyId]: {} }
      })
    ).toBe('needs-topology');
  });
});

describe('what a drag remembers of the route', () => {
  const model = twiceFilleted();
  const route = build(model, model.picked[0]!)!;
  const at = {
    key: 'offset-face:body:face:7:false',
    projectId: model.document.projectId,
    version: model.document.version
  };
  const remembered = rememberOffsetBeforeBlends(
    null,
    { ...at, offset: 6 },
    route
  );

  it('keeps the row ids and picks for the next frame', () => {
    expect(remembered.reuse).toEqual({ ids: route.ids, picks: route.picks });
  });

  it('is of one pick on one document', () => {
    expect(rememberedOffsetBeforeBlends(remembered, at)).toBe(remembered);
    expect(
      rememberedOffsetBeforeBlends(remembered, { ...at, key: 'another pick' })
    ).toBeNull();
    // Anything committed since, this route included, is another document.
    expect(
      rememberedOffsetBeforeBlends(remembered, {
        ...at,
        version: at.version + 1
      })
    ).toBeNull();
    expect(rememberedOffsetBeforeBlends(null, at)).toBeNull();
  });

  it('puts the route first only at that value or beyond, the same way', () => {
    expect(previewsOffsetBeforeBlendsFirst(remembered, 6)).toBe(true);
    expect(previewsOffsetBeforeBlendsFirst(remembered, 9)).toBe(true);
    // A smaller move, or one the other way, may be one the local move can
    // make: it is tried first again.
    expect(previewsOffsetBeforeBlendsFirst(remembered, 2)).toBe(false);
    expect(previewsOffsetBeforeBlendsFirst(remembered, -9)).toBe(false);
    expect(previewsOffsetBeforeBlendsFirst(remembered, 0)).toBe(false);
    expect(previewsOffsetBeforeBlendsFirst(null, 9)).toBe(false);
  });

  it('keeps the smallest value the route was needed at', () => {
    // Built first at 9 says nothing about 6: 6 stands.
    expect(
      rememberOffsetBeforeBlends(remembered, { ...at, offset: 9 }, route).offset
    ).toBe(6);
    // Needed at 4 after the local move was tried and refused there.
    expect(
      rememberOffsetBeforeBlends(remembered, { ...at, offset: 4 }, route).offset
    ).toBe(4);
    // The other way, another pick or another document start over.
    expect(
      rememberOffsetBeforeBlends(remembered, { ...at, offset: -9 }, route)
        .offset
    ).toBe(-9);
    expect(
      rememberOffsetBeforeBlends(
        remembered,
        { ...at, key: 'another pick', offset: 9 },
        route
      ).offset
    ).toBe(9);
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

  it('leaves a measured limit alone, however the kernel wraps it', () => {
    // The blend path reports the same travel limit a plain move does, inside
    // its own refusal. The limit is the answer; a smaller move is the fix.
    const WRAPPED_LIMIT =
      'resize blend: exact reconstruction refused: remove/rebuild failed (offset: move-face would change topology at face Some(Id(12)), edge None: face 14 would collapse: a move of 12 against a fixed-to-moving extent of 9.5)';
    for (const detail of [
      WRAPPED_LIMIT,
      WRAPPED_LIMIT.replace('would collapse', 'would reverse')
    ]) {
      expect(
        refusalInvitesOffsetBeforeBlends({ message: 'Refused.', detail })
      ).toBe(false);
      expect(
        refusalInvitesOffsetBeforeBlends({
          message: `Feature "Offset face": ${detail}`
        })
      ).toBe(false);
    }
  });

  it('leaves a fillet that would run off the wall it meets alone', () => {
    // Past the measured travel no round of the fillet's radius touches both
    // faces, so the same move before the fillets cannot rebuild it either.
    const LEAVES_WALL =
      'resize blend: exact reconstruction refused: blend face 707 (radius 2) has no position tangent to both moved face 708 and cylindrical wall face 725 (radius 22.5) past it: the blend leaves the wall at a move of 17.5, and 18 was asked';
    expect(
      refusalInvitesOffsetBeforeBlends({
        message: 'Refused.',
        detail: LEAVES_WALL
      })
    ).toBe(false);
    expect(
      refusalInvitesOffsetBeforeBlends({
        message: `Feature "Offset face": ${LEAVES_WALL}`
      })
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
