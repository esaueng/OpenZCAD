import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  addSketchObjects,
  createProjectDocument,
  findSketch,
  extrudeSketch,
  getLatestBodyId,
  getLatestSketchId,
  listFeaturesInOrder,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import { expectPassedThrough } from './support/failed-pass-through';
import {
  classifyExtrudeOperation,
  type ExtrudeInferenceBody
} from '@openzcad/kernel-adapter';
import {
  toBodyId,
  toUserId,
  type BodyId,
  type FaceTopology,
  type ProjectDocument,
  type SketchPlaneRef
} from '@openzcad/shared';
import {
  regionInferenceRefusal,
  resolveExtrudeOperation
} from '../apps/web/src/lib/extrudeInference';
import { isExtrudeChangeClipped } from '../apps/web/src/lib/extrudeSectionVisibility';
import { faceSketchAttachment } from '../apps/web/src/lib/faceSketchAttachment';
import { profileReferencesForSelection } from '../apps/web/src/lib/profileReferences';
import { computeSketchRegions, setTextFontProvider } from '@openzcad/geometry';
import { FontLibrary } from '../packages/geometry/src/text/loader';
import { nodeFontDataSource } from '../packages/geometry/src/text/nodeFontSource';

/**
 * The plane ref the workspace itself would persist for a picked face, so these
 * tests inherit the app's anchor rather than restating one. In particular the
 * origin lands on the face's area centroid, which on a round face is a whole
 * radius away from the vertex mean `geometry.center` reports.
 */
function planeRefForFace(bodyId: BodyId, face: FaceTopology): SketchPlaneRef {
  const attachment = faceSketchAttachment({
    bodyId,
    pickedHash: face.hash,
    face
  });
  if (!attachment.ok) {
    throw new Error(`Face is not sketchable: ${attachment.reason}`);
  }
  return attachment.planeRef;
}

function inferenceBody(
  id: string,
  volume: number,
  min = 0,
  max = 10
): ExtrudeInferenceBody {
  return {
    bodyId: toBodyId(id),
    name: id,
    volume,
    bbox: {
      min: { x: min, y: min, z: min },
      max: { x: max, y: max, z: max }
    }
  };
}

describe('extrude operation inference', () => {
  const extrusion = inferenceBody('extrusion', 100, 2, 8);
  const target = inferenceBody('target', 1_000);

  it('classifies enclosure as cut and partial overlap as add', () => {
    expect(
      classifyExtrudeOperation(extrusion, [
        { target, unionVolume: target.volume }
      ])
    ).toMatchObject({
      operation: 'cut',
      targetBodyId: target.bodyId,
      reason: 'enclosed'
    });
    expect(
      classifyExtrudeOperation(extrusion, [
        { target, unionVolume: target.volume + 50 }
      ])
    ).toMatchObject({
      operation: 'add',
      targetBodyId: target.bodyId,
      reason: 'partial-overlap'
    });
  });

  it('keeps tangency, coincidence, multiple targets, and refusals conservative', () => {
    expect(
      classifyExtrudeOperation(
        extrusion,
        [{ target, unionVolume: target.volume + extrusion.volume }],
        [],
        1
      )
    ).toMatchObject({ operation: 'new-body', reason: 'no-overlap' });

    const coincident = inferenceBody('coincident', extrusion.volume, 2, 8);
    expect(
      classifyExtrudeOperation(extrusion, [
        { target: coincident, unionVolume: extrusion.volume }
      ])
    ).toMatchObject({ operation: 'new-body', reason: 'coincident' });

    const second = inferenceBody('second', 500);
    expect(
      classifyExtrudeOperation(extrusion, [
        { target, unionVolume: target.volume },
        { target: second, unionVolume: second.volume }
      ])
    ).toMatchObject({ operation: 'new-body', reason: 'multiple-overlap' });

    expect(classifyExtrudeOperation(extrusion, [], [target], 1)).toMatchObject({
      operation: 'new-body',
      reason: 'exact-measurement-refused'
    });
  });
});

function baseSketchDocument(offset: number): {
  document: ProjectDocument;
  targetBodyId: ReturnType<typeof toBodyId>;
} {
  let document = createProjectDocument(
    'Stored extrusion operation',
    toUserId('user_extrude_operation')
  );
  document = addPrimitiveFeature(document, {
    name: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 20, depth: 10 }
  });
  const targetBodyId = getLatestBodyId(document)!;
  document = addSketchFeature(document, {
    name: 'Profile',
    plane: 'XY',
    offset,
    object: {
      objectKind: 'rectangle',
      width: 4,
      height: 4,
      centerX: 10,
      centerY: 10
    }
  }).document;
  return { document, targetBodyId };
}

function extrudeDocument(
  operation: 'new-body' | 'add' | 'cut' | undefined,
  offset: number,
  distance: number
): { document: ProjectDocument; targetBodyId: ReturnType<typeof toBodyId> } {
  const created = baseSketchDocument(offset);
  const document = extrudeSketch(created.document, {
    name: 'Extrude',
    sketchId: getLatestSketchId(created.document)!,
    distance,
    ...(operation === undefined ? {} : { operation }),
    ...(operation === 'add' || operation === 'cut'
      ? { targetBodyId: created.targetBodyId }
      : {})
  }).document;
  return { document, targetBodyId: created.targetBodyId };
}

describe('stored extrude operations', { timeout: 30_000 }, () => {
  let kernel: ExactKernelAdapter;

  beforeAll(async () => {
    kernel = await createExactKernelAdapter();
  });

  afterAll(() => kernel.dispose());

  it('stores and replays an enclosed cut without exposing its consumed target', async () => {
    const { document, targetBodyId } = extrudeDocument('cut', 2, 4);
    const feature = listFeaturesInOrder(document).at(-1)!;
    expect(feature.data).toMatchObject({
      featureKind: 'extrude',
      operation: 'cut',
      targetBodyId
    });

    const derived = await kernel.syncDocument(document);
    const result = derived.bodyRepresentations[feature.bodyId!]!;
    expect(derived.warnings).toEqual([]);
    expect(derived.bodyRepresentations[targetBodyId]?.consumed).toBe(true);
    expect(result.consumed).toBe(false);
    expect(result.volume).toBeCloseTo(3_936, 3);
  });

  it('requires a canonical target for command-created add and cut features', () => {
    const created = extrudeDocument(undefined, 2, 4);
    const sketchId = getLatestSketchId(created.document)!;
    const manager = new CommandManager(created.document);

    expect(() =>
      manager.execute(
        commandFactories.extrudeSketch({
          name: 'Invalid cut',
          sketchId,
          distance: 2,
          operation: 'cut'
        })
      )
    ).toThrow(/requires a stored target body/);
    expect(() =>
      manager.execute(
        commandFactories.extrudeSketch({
          name: 'Invalid new body',
          sketchId,
          distance: 2,
          operation: 'new-body',
          targetBodyId: created.targetBodyId
        })
      )
    ).toThrow(/cannot store a target body/);
  });

  it('resolves the live preview operation once from exact geometry', async () => {
    for (const expectation of [
      { offset: 2, distance: 4, operation: 'cut', builds: 3 },
      { offset: 8, distance: 4, operation: 'add', builds: 2 },
      { offset: 10, distance: 4, operation: 'new-body', builds: 1 },
      { offset: 10, distance: -4, operation: 'cut', builds: 3 }
    ] as const) {
      const base = baseSketchDocument(expectation.offset).document;
      const builds: Promise<ProjectDocument['derived']>[] = [];
      const derive = vi.fn((document: ProjectDocument) => {
        const build = kernel.syncDocument(document);
        builds.push(build);
        return build;
      });
      const resolved = await resolveExtrudeOperation({
        base,
        input: {
          name: 'Preview',
          sketchId: getLatestSketchId(base)!,
          distance: expectation.distance
        },
        derive
      });
      expect(resolved.inference.operation).toBe(expectation.operation);
      expect(resolved.command.payload.operation).toBe(expectation.operation);
      expect(derive).toHaveBeenCalledTimes(expectation.builds);
      expect(await builds.at(-1)).toBe(resolved.derived);
      const { bodyId } = resolved.command.payload.ids!;
      const tool = (await builds[0]!).bodyRepresentations[bodyId]!;
      expect(resolved.toolBounds).toBe(tool.solidBounds);
      expect(resolved.toolBounds?.min.z).toBe(
        Math.min(expectation.offset, expectation.offset + expectation.distance)
      );
      expect(resolved.toolBounds?.max.z).toBe(
        Math.max(expectation.offset, expectation.offset + expectation.distance)
      );
      expect(resolved.derived.bodyRepresentations[bodyId]?.consumed).toBe(
        false
      );
      expect(
        isExtrudeChangeClipped(resolved, {
          plane: 'XY',
          offset: tool.solidBounds!.min.z - 1
        })
      ).toBe(true);
    }
  });

  it('cuts when a face-attached drag runs into its body, even on partial overlap', async () => {
    // z 8..12 over a 10-tall box: volume alone reads "add" — the direction
    // hint is what encodes that a profile dragged into the body is a cut.
    const { document: base, targetBodyId } = baseSketchDocument(8);
    const resolved = await resolveExtrudeOperation({
      base,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(base)!,
        distance: 4
      },
      derive: (document) => kernel.syncDocument(document),
      faceAttachment: { bodyId: targetBodyId, direction: 'into' }
    });
    expect(resolved.inference).toMatchObject({
      operation: 'cut',
      reason: 'into-face-body',
      targetBodyId
    });
    expect(resolved.command.payload.operation).toBe('cut');
  });

  it('infers nothing from a target whose volume the kernel refused', async () => {
    const { document: base, targetBodyId } = baseSketchDocument(8);
    const options = {
      base,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(base)!,
        distance: 4
      }
    };
    const measured = await resolveExtrudeOperation({
      ...options,
      derive: (document) => kernel.syncDocument(document)
    });
    expect(measured.inference.operation).toBe('add');
    // The same model with the target's volume withheld, as the adapter
    // publishes it: the zero placeholder must not read as an empty target.
    const withheld = await resolveExtrudeOperation({
      ...options,
      derive: async (document) => {
        const derived = structuredClone(await kernel.syncDocument(document));
        const target = derived.bodyRepresentations[targetBodyId];
        if (target)
          Object.assign(target, { volume: 0, volumeUnavailable: true });
        return derived;
      }
    });
    expect(withheld.inference).toMatchObject({
      operation: 'new-body',
      reason: 'exact-measurement-refused'
    });
  });

  it('joins a boss grown off the face it was sketched on', async () => {
    // z 10..14 on a box that ends at z 10: the two meet exactly at the
    // sketched face and share no volume, so measurement alone says new-body.
    // Growing away from that face means join, and the exact rebuild has to
    // accept an add whose operands only touch.
    const { document: base, targetBodyId } = baseSketchDocument(10);
    const derive = vi.fn((document: ProjectDocument) =>
      kernel.syncDocument(document)
    );
    const resolved = await resolveExtrudeOperation({
      base,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(base)!,
        distance: 4
      },
      derive,
      faceAttachment: { bodyId: targetBodyId, direction: 'away' }
    });
    expect(resolved.inference).toMatchObject({
      operation: 'add',
      reason: 'onto-face-body',
      targetBodyId
    });
    expect(resolved.command.payload.operation).toBe('add');
    expect(derive).toHaveBeenCalledTimes(2);
    expect(resolved.toolBounds?.min.z).toBe(10);
    expect(resolved.toolBounds?.max.z).toBe(14);
    // The union is one body, not a pair of lumps: the box plus the boss.
    const result =
      resolved.derived.bodyRepresentations[
        resolved.command.payload.ids!.bodyId
      ];
    expect(result?.consumed).toBe(false);
    expect(result?.volume).toBeCloseTo(20 * 20 * 10 + 4 * 4 * 4, 3);
    expect(resolved.derived.warnings).toEqual([]);
  });

  it('still refuses a stored add whose extrusion sits away from its target', async () => {
    // The hint must not paper over real separation: an offset plane well
    // clear of the box has nothing to join, and the rebuild says so.
    const { document: base, targetBodyId } = baseSketchDocument(40);
    await expect(
      resolveExtrudeOperation({
        base,
        input: {
          name: 'Preview',
          sketchId: getLatestSketchId(base)!,
          distance: 4
        },
        derive: (document) => kernel.syncDocument(document),
        faceAttachment: { bodyId: targetBodyId, direction: 'away' }
      })
    ).rejects.toThrow(/did not produce an exact result body/);
  });

  it('keeps the classifier result when the drag overlaps a different body', async () => {
    // The hint only overrides toward the face's own body — an overlap with
    // some other solid keeps the measured operation.
    const { document: base } = baseSketchDocument(8);
    const resolved = await resolveExtrudeOperation({
      base,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(base)!,
        distance: 4
      },
      derive: (document) => kernel.syncDocument(document),
      faceAttachment: { bodyId: toBodyId('body_unrelated'), direction: 'into' }
    });
    expect(resolved.inference.operation).toBe('add');
    expect(resolved.command.payload.operation).toBe('add');
  });

  it('refuses two selected regions whose own inferences disagree', async () => {
    // One rectangle over the box, one beside it, both dragged 4 down from the
    // top. Together they measure as a partial overlap and would silently
    // become an add, so the pocket never appears; each alone is a cut and a
    // new body, which the selection must refuse rather than split.
    const { document: seeded, targetBodyId } = baseSketchDocument(10);
    const sketchId = getLatestSketchId(seeded)!;
    let base = addSketchObjects(seeded, {
      sketchId,
      objects: [
        {
          objectKind: 'rectangle',
          width: 4,
          height: 4,
          centerX: 40,
          centerY: 10
        }
      ]
    }).document;
    base = { ...base, derived: await kernel.syncDocument(base) };
    const [over, beside] = findSketch(base, sketchId)!.objectIds;
    const input = {
      name: 'Pockets',
      sketchId,
      distance: -4,
      profiles: [
        { all: true as const, sourceEntityIds: [over!] },
        { all: true as const, sourceEntityIds: [beside!] }
      ]
    };
    const derive = vi.fn((document: ProjectDocument) =>
      kernel.syncDocument(document)
    );
    // The whole selection measures as a partial overlap: an add.
    const combined = await resolveExtrudeOperation({ base, input, derive });
    expect(combined.inference).toMatchObject({
      operation: 'add',
      reason: 'partial-overlap'
    });
    await expect(
      regionInferenceRefusal({ base, input, derive }, combined.inference)
    ).resolves.toBe(
      'One selected profile would cut into the body and another would make a new body, so extrude them separately or choose an operation.'
    );
    // An explicit operation is the way out and is never second-guessed.
    await expect(
      regionInferenceRefusal(
        { base, input, derive, choice: { operation: 'cut', targetBodyId } },
        { reason: 'explicit' }
      )
    ).resolves.toBeNull();
    // A verdict every profile shares (all inside one body) costs no rebuild.
    derive.mockClear();
    await expect(
      regionInferenceRefusal({ base, input, derive }, { reason: 'enclosed' })
    ).resolves.toBeNull();
    expect(derive).not.toHaveBeenCalled();
  });

  it('resolves a negative free-plane preview as a new body', async () => {
    let base = createProjectDocument(
      'Negative free-plane preview',
      toUserId('user_negative_free_plane')
    );
    base = addSketchFeature(base, {
      name: 'Profile',
      plane: 'XY',
      offset: 0,
      object: {
        objectKind: 'rectangle',
        width: 4,
        height: 4,
        centerX: 0,
        centerY: 0
      }
    }).document;

    const resolved = await resolveExtrudeOperation({
      base,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(base)!,
        distance: -4
      },
      derive: (document) => kernel.syncDocument(document)
    });

    expect(resolved.inference).toMatchObject({
      operation: 'new-body',
      reason: 'no-live-body'
    });
    expect(resolved.command.payload.distance).toBe(-4);
  });

  it('ignores an exact zero-overlap candidate whose bounds overlap', async () => {
    let document = createProjectDocument(
      'Extrude overlap decoy',
      toUserId('user_extrude_overlap_decoy')
    );
    document = addPrimitiveFeature(document, {
      name: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 10 }
    });
    const targetBodyId = getLatestBodyId(document)!;
    document = addPrimitiveFeature(document, {
      name: 'Decoy',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 4 }
    });
    const decoyBodyId = getLatestBodyId(document)!;
    document = transformBody(document, {
      name: 'Place decoy',
      targetBodyId: decoyBodyId,
      translation: { x: 13.5, y: 13.5, z: 2 }
    }).document;
    document = addSketchFeature(document, {
      name: 'Round cut',
      plane: 'XY',
      offset: 2,
      object: {
        objectKind: 'circle',
        radius: 4,
        centerX: 10,
        centerY: 10
      }
    }).document;

    const resolved = await resolveExtrudeOperation({
      base: document,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(document)!,
        distance: 4
      },
      derive: (candidate) => kernel.syncDocument(candidate)
    });

    expect(resolved.inference).toMatchObject({
      operation: 'cut',
      targetBodyId,
      reason: 'enclosed'
    });
  });

  it('does not treat a pre-existing overlap warning as a new measurement', async () => {
    let document = createProjectDocument(
      'Spoofed overlap warning',
      toUserId('user_extrude_warning_spoof')
    );
    document = addPrimitiveFeature(document, {
      name: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 10 }
    });
    document = addPrimitiveFeature(document, {
      name: 'Decoy',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 4 }
    });
    document = transformBody(document, {
      name: 'Place decoy',
      targetBodyId: getLatestBodyId(document)!,
      translation: { x: 13.5, y: 13.5, z: 2 }
    }).document;
    document = addSketchFeature(document, {
      name: 'Round cut',
      plane: 'XY',
      offset: 2,
      object: {
        objectKind: 'circle',
        radius: 4,
        centerX: 10,
        centerY: 10
      }
    }).document;
    const spoof =
      'Feature "Preview": Stored add extrusion no longer overlaps Decoy Body; operation was not re-inferred.';

    const resolved = await resolveExtrudeOperation({
      base: document,
      input: {
        name: 'Preview',
        sketchId: getLatestSketchId(document)!,
        distance: 4
      },
      derive: async (candidate) => ({
        ...(await kernel.syncDocument(candidate)),
        warnings: [spoof]
      })
    });

    expect(resolved.inference).toMatchObject({
      operation: 'new-body',
      reason: 'exact-measurement-refused'
    });
  });

  it('stores a partial-overlap add and preserves the legacy new-body default', async () => {
    const added = extrudeDocument('add', 8, 4);
    const addFeature = listFeaturesInOrder(added.document).at(-1)!;
    const addDerived = await kernel.syncDocument(added.document);
    expect(addDerived.warnings).toEqual([]);
    expect(
      addDerived.bodyRepresentations[addFeature.bodyId!]!.volume
    ).toBeCloseTo(4_032, 3);
    expect(addDerived.bodyRepresentations[added.targetBodyId]?.consumed).toBe(
      true
    );

    const legacy = extrudeDocument(undefined, 2, 4);
    const legacyFeature = listFeaturesInOrder(legacy.document).at(-1)!;
    const legacyDerived = await kernel.syncDocument(legacy.document);
    expect(legacyFeature.data).not.toHaveProperty('operation');
    expect(legacyDerived.warnings).toEqual([]);
    expect(
      legacyDerived.bodyRepresentations[legacy.targetBodyId]?.consumed
    ).toBe(false);
    expect(
      legacyDerived.bodyRepresentations[legacyFeature.bodyId!]?.consumed
    ).toBe(false);
  });

  it('fails visibly instead of re-inferring when an edit removes stored overlap', async () => {
    const created = extrudeDocument('add', 8, 4);
    const baseFeature = listFeaturesInOrder(created.document)[0]!;
    const extrudeFeature = listFeaturesInOrder(created.document).at(-1)!;
    const edited = updateFeature(created.document, {
      featureId: baseFeature.featureId,
      data: { dimensions: { depth: 5 } }
    });
    const derived = await kernel.syncDocument(edited);

    // ADR-017 (November 2026): the failed add hands its target through
    // unchanged, so nothing the extrusion would have added is there.
    expectPassedThrough(derived, extrudeFeature.bodyId!, created.targetBodyId);
    expect(
      derived.featureWarnings?.find(
        (entry) => entry.featureId === extrudeFeature.featureId
      )?.kind
    ).toBe('build-failed');
    expect(derived.warnings).toContain(
      'Feature "Extrude": Stored add extrusion no longer overlaps Base Body; operation was not re-inferred.'
    );
  });

  /**
   * The real app's boss: a sketch genuinely attached to a body face
   * (planeRef.type === 'face'), grown away from it. The earlier coverage
   * built a canonical-plane sketch and passed the attachment hint by hand,
   * which proved the document layer accepts a tangent add without proving
   * this path ever reaches it.
   */
  it('joins a boss grown off a real face-attached sketch', async () => {
    const base = addPrimitiveFeature(
      createProjectDocument(
        'Face boss',
        toUserId('user_face_attached_boss')
      ),
      {
        name: 'Base',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 10 }
      }
    );
    const targetBodyId = base.bodyOrder[0]!;
    const baseDerived = await kernel.syncDocument(base);
    const topFace = baseDerived.bodyRepresentations[
      targetBodyId
    ]!.topology!.faces.find(
      (face) => face.reference?.lineageName === 'primitive.box.face.z-max'
    )!;
    const { document: withSketch, sketchId } = addSketchFeature(
      { ...base, derived: baseDerived },
      {
        name: 'Boss profile',
        planeRef: planeRefForFace(targetBodyId, topFace),
        objects: [
          {
            objectKind: 'circle',
            radius: 3,
            centerX: 0,
            centerY: 0
          }
        ]
      }
    );

    const resolved = await resolveExtrudeOperation({
      base: withSketch,
      input: { name: 'Boss', sketchId, distance: 6 },
      derive: (document) => kernel.syncDocument(document),
      faceAttachment: { bodyId: targetBodyId, direction: 'away' }
    });

    expect(resolved.inference).toMatchObject({
      operation: 'add',
      reason: 'onto-face-body',
      targetBodyId
    });
    const result =
      resolved.derived.bodyRepresentations[
        resolved.command.payload.ids!.bodyId
      ];
    expect(result?.consumed).toBe(false);
    expect(resolved.derived.warnings).toEqual([]);
  });

  /**
   * The same boss, but grown off a body that is itself an extrusion rather
   * than a primitive. This is what the workspace actually produces — sketch,
   * extrude, then sketch on the result's face — and it is the shape the
   * primitive-target coverage above does not reach.
   */
  it('joins a boss grown off an extruded body face', async () => {
    let base = createProjectDocument(
      'Extruded face boss',
      toUserId('user_extruded_face_boss')
    );
    base = addSketchFeature(base, {
      name: 'Base profile',
      plane: 'XY',
      offset: 0,
      object: { objectKind: 'circle', radius: 10, centerX: 0, centerY: 0 }
    }).document;
    const baseExtrude = extrudeSketch(base, {
      name: 'Base extrude',
      sketchId: getLatestSketchId(base)!,
      distance: 18
    });
    const targetBodyId = baseExtrude.bodyId;
    const targetDerived = await kernel.syncDocument(baseExtrude.document);
    const faces = targetDerived.bodyRepresentations[
      targetBodyId
    ]!.topology!.faces.filter((face) => face.geometry?.surfaceType === 'plane');
    // The cap the boss grows from: the planar face highest along +Z.
    const topFace = faces.reduce((best, face) =>
      (face.geometry!.center.z ?? 0) > (best.geometry!.center.z ?? 0)
        ? face
        : best
    );
    const planeRef = planeRefForFace(targetBodyId, topFace);
    // The disc's own centre, not the rim point `geometry.center` reports:
    // that one is the cap's single seam vertex, a full radius off the axis.
    const rim = topFace.geometry!.center;
    expect(Math.hypot(rim.x, rim.y)).toBeCloseTo(10, 9);
    const origin = (planeRef as Extract<SketchPlaneRef, { type: 'face' }>)
      .frame.origin;
    expect(Math.hypot(origin.x, origin.y)).toBeLessThan(1e-9);
    expect(origin.z).toBe(18);
    const { document: withSketch, sketchId } = addSketchFeature(
      { ...baseExtrude.document, derived: targetDerived },
      {
        name: 'Boss profile',
        planeRef,
        objects: [
          { objectKind: 'circle', radius: 3, centerX: 0, centerY: 0 }
        ]
      }
    );

    const resolved = await resolveExtrudeOperation({
      base: withSketch,
      input: { name: 'Boss', sketchId, distance: 6 },
      derive: (document) => kernel.syncDocument(document),
      faceAttachment: { bodyId: targetBodyId, direction: 'away' }
    });

    expect(resolved.inference).toMatchObject({
      operation: 'add',
      reason: 'onto-face-body',
      targetBodyId
    });
    const result =
      resolved.derived.bodyRepresentations[
        resolved.command.payload.ids!.bodyId
      ];
    expect(result?.consumed).toBe(false);
  });

  /**
   * A boss whose profile hangs off the rim of the face it was sketched on:
   * part of it sits over the body, part over nothing. It still touches, so it
   * still joins — this is the shape a user draws when they eyeball a boss
   * near an edge, and the one that first exposed the silent new-body
   * fallback in the workspace.
   */
  it('joins a boss whose profile overhangs the face rim', async () => {
    let base = createProjectDocument(
      'Overhanging boss',
      toUserId('user_overhanging_boss')
    );
    base = addSketchFeature(base, {
      name: 'Base profile',
      plane: 'XY',
      offset: 0,
      object: { objectKind: 'circle', radius: 10, centerX: 0, centerY: 0 }
    }).document;
    const baseExtrude = extrudeSketch(base, {
      name: 'Base extrude',
      sketchId: getLatestSketchId(base)!,
      distance: 18
    });
    const targetBodyId = baseExtrude.bodyId;
    const targetDerived = await kernel.syncDocument(baseExtrude.document);
    const topFace = targetDerived.bodyRepresentations[targetBodyId]!
      .topology!.faces.filter((face) => face.geometry?.surfaceType === 'plane')
      .reduce((best, face) =>
        (face.geometry!.center.z ?? 0) > (best.geometry!.center.z ?? 0)
          ? face
          : best
      );
    const { document: withSketch, sketchId } = addSketchFeature(
      { ...baseExtrude.document, derived: targetDerived },
      {
        name: 'Boss profile',
        planeRef: planeRefForFace(targetBodyId, topFace),
        // Centre 9 from the axis with radius 4 on a radius-10 face: it
        // reaches 13, well past the rim.
        objects: [
          { objectKind: 'circle', radius: 4, centerX: 9, centerY: 0 }
        ]
      }
    );

    const resolved = await resolveExtrudeOperation({
      base: withSketch,
      input: { name: 'Boss', sketchId, distance: 6 },
      derive: (document) => kernel.syncDocument(document),
      faceAttachment: { bodyId: targetBodyId, direction: 'away' }
    });

    expect(resolved.inference.operation).toBe('add');
    const result =
      resolved.derived.bodyRepresentations[
        resolved.command.payload.ids!.bodyId
      ];
    expect(result?.consumed).toBe(false);
  });
});

describe('a word straddling a body edge', { timeout: 60_000 }, () => {
  const library = new FontLibrary(nodeFontDataSource());
  let kernel: ExactKernelAdapter;

  beforeAll(async () => {
    await library.load('open-sans', 'regular');
    setTextFontProvider((family, style) => library.peek(family, style));
    kernel = await createExactKernelAdapter();
  });

  afterAll(() => {
    setTextFontProvider(null);
    kernel.dispose();
  });

  it('refuses glyphs that would not extrude the same way, though stored as one word', async () => {
    let base = createProjectDocument(
      'Straddling word',
      toUserId('user_straddling_word')
    );
    base = addPrimitiveFeature(base, {
      name: 'Base',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 10 }
    });
    // Above the box, so no glyph cap lies on its top face; driven 6 down,
    // the H sinks into the box while the I, past its edge, meets nothing.
    const { document, sketchId } = addSketchFeature(base, {
      name: 'Label',
      planeRef: { type: 'canonical', plane: 'XY', offset: 12 },
      objects: [
        {
          objectKind: 'text',
          text: 'H  I',
          fontFamily: 'open-sans',
          fontStyle: 'regular',
          size: 20,
          x: 2,
          y: 4
        }
      ]
    });
    const sketch = findSketch(document, sketchId)!;
    const textId = sketch.objectIds[0]!;
    const regions = computeSketchRegions(
      sketch.objectIds.map((id) => {
        const node = document.nodes[id]!;
        if (node.kind !== 'sketch-object') throw new Error('not an object');
        return { id, data: node.data };
      }),
      (value) => Number(value)
    );
    expect(regions).toHaveLength(2);
    const glyphs = regions.map((region) => ({
      sketchId,
      profileId: region.profileId,
      regionFingerprint: region.regionFingerprint,
      samplePoint: region.samplePoint,
      centroid: region.centroid,
      boundingBox: region.boundingBox,
      sourceEntityIds: region.sourceEntityIds,
      area: region.area
    }));
    // One glyph over the 20 mm box, one wholly beyond it.
    expect(glyphs.map((glyph) => glyph.boundingBox.max.x < 20).sort()).toEqual([
      false,
      true
    ]);
    expect(glyphs.some((glyph) => glyph.boundingBox.min.x > 20)).toBe(true);
    const options = {
      base: { ...document, derived: await kernel.syncDocument(document) },
      // The stored reference stays entity-wide: one word.
      input: {
        name: 'Label',
        sketchId,
        distance: -6,
        profiles: [{ all: true as const, sourceEntityIds: [textId] }]
      },
      derive: (next: ProjectDocument) => kernel.syncDocument(next)
    };
    const combined = await resolveExtrudeOperation(options).then(
      (resolved) => resolved.inference,
      () => null
    );
    // The one stored reference alone has nothing to compare.
    await expect(regionInferenceRefusal(options, combined)).resolves.toBeNull();
    // Judged glyph by glyph, as the commit does, the word is refused.
    await expect(
      regionInferenceRefusal(
        options,
        combined,
        profileReferencesForSelection(glyphs, () => false)
      )
    ).resolves.toBe(
      'One selected profile would add to the body and another would make a new body, so extrude them separately or choose an operation.'
    );
  });
});
