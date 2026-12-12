import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  requireExactBody,
  toUserId,
  type BodyId,
  type FaceTopologyReferenceV5,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import {
  buildModelingOperationSubmission,
  modelingFaceOptions,
  modelingFeatureUpdate,
  type ModelingOperationFormState
} from '../modelingOperations';
import { resolveFace } from '../topologyResolution';
import {
  inPlaceEditFacePick,
  inPlaceEditSeed,
  type InPlaceEditContext
} from './edit';
import {
  IN_PLACE_TOOL_SPECS,
  clickOnPickedFace,
  keptSavedReference,
  type FacePick,
  type InPlaceContext,
  type InPlaceSlots
} from './tools';

/**
 * #2131 / #2117: an upstream dimension edit renames a face's hash while its
 * lineage still names it, and the rebuild binds the face by that lineage.
 * Edit Hole and Edit Shell reopened with the saved (authored) hash and
 * reference, then looked the hash up among the live faces only: "Face hash
 * … did not resolve uniquely", with Done disabled. These run the real
 * kernel: build, edit the stock, reopen the editor the way the workspace
 * does, change a value, commit, and rebuild.
 */
describe(
  'in-place edits after an upstream edit renames a face (#2131, #2117)',
  {
    timeout: 120_000
  },
  () => {
    let kernel: ExactKernelAdapter;

    beforeAll(async () => {
      kernel = await createExactKernelAdapter();
    });

    afterAll(() => {
      kernel.dispose();
    });

    async function rebuilt(manager: CommandManager): Promise<ProjectDocument> {
      const derived = await kernel.syncDocument(manager.document);
      return manager.commitDerivedState(derived);
    }

    function box(manager: CommandManager, depth: number) {
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Stock',
          primitiveKind: 'box',
          dimensions: { width: 54, height: 36, depth }
        })
      );
      return manager.document.bodyOrder.at(-1)!;
    }

    function topFace(document: ProjectDocument, bodyId: BodyId) {
      const faces =
        document.derived.bodyRepresentations[bodyId]?.topology?.faces ?? [];
      const top = faces.filter(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          (face.geometry.normal?.z ?? 0) > 0.999
      );
      expect(top).toHaveLength(1);
      return top[0]!;
    }

    function resize(manager: CommandManager, depth: number) {
      const stock = listFeaturesInOrder(manager.document)[0]!;
      manager.execute(
        commandFactories.updateFeature({
          featureId: stock.featureId,
          data: { dimensions: { width: 54, height: 36, depth } }
        })
      );
    }

    const hole = (document: ProjectDocument) =>
      listFeaturesInOrder(document).at(-1)!;

    /** Every distinct XY of the cylinder axes in a body, to 1e-6 mm. */
    function boreAxes(document: ProjectDocument, bodyId: BodyId) {
      const axes = new Map<string, { x: number; y: number }>();
      for (const face of document.derived.bodyRepresentations[bodyId]?.topology
        ?.faces ?? []) {
        const start = face.geometry?.axisStart;
        if (face.geometry?.surfaceType !== 'cylinder' || !start) continue;
        const x = Math.round(start.x * 1e6) / 1e6;
        const y = Math.round(start.y * 1e6) / 1e6;
        axes.set(`${x},${y}`, { x, y });
      }
      return [...axes.values()];
    }

    /** The workspace's own lookup: by lineage first, then the hash. */
    function editContext(document: ProjectDocument): InPlaceEditContext {
      const representations = document.derived.bodyRepresentations;
      return {
        units: 'mm',
        evaluate: (value) => (typeof value === 'number' ? value : null),
        profile: () => null,
        firstRegion: () => null,
        face: (bodyId, hash, reference) => {
          const found = resolveFace(representations[bodyId], {
            hash,
            reference
          });
          if (!found.ok) return null;
          const geometry = found.entry.geometry;
          const live: FacePick = {
            bodyId,
            hash: found.entry.hash,
            topologyId: found.entry.topologyId,
            ...(found.entry.reference
              ? { reference: found.entry.reference }
              : {}),
            ...(geometry?.surfaceType
              ? { surfaceType: geometry.surfaceType }
              : {}),
            ...(geometry?.normal ? { normal: geometry.normal } : {}),
            ...(geometry?.centroid ? { centroid: geometry.centroid } : {}),
            ...(geometry?.outerCentroid
              ? { outerCentroid: geometry.outerCentroid }
              : {}),
            ...(geometry?.center ? { center: geometry.center } : {})
          };
          return inPlaceEditFacePick(live, reference);
        },
        edge: () => null,
        anyFace: () => null,
        curve: () => true,
        body: (bodyId) => ({
          bodyId,
          min: { x: 0, y: 0, z: 0 },
          max: { x: 54, y: 36, z: 11 }
        })
      };
    }

    /** Reopens the feature in place, changes `changed`, and builds Done's state. */
    function reopened(
      document: ProjectDocument,
      feature: FeatureNode,
      changed: Record<string, number>,
      chosen: Record<string, string> = {},
      faces = 1
    ): ModelingOperationFormState {
      const armed = inPlaceEditSeed(feature, editContext(document))!;
      // The seed found the saved face by its lineage: nothing to re-pick.
      expect(armed.seed.notice ?? null).toBeNull();
      expect(armed.seed.slots.faces).toHaveLength(faces);
      const spec = IN_PLACE_TOOL_SPECS[armed.tool];
      const slots: InPlaceSlots = {
        profiles: [],
        axis: null,
        path: [],
        guide: [],
        faces: armed.seed.slots.faces,
        bodies: armed.seed.slots.bodies,
        plane: null,
        edges: [],
        refs: [],
        image: null
      };
      const ctx: InPlaceContext = {
        sketchViews: [],
        datumAxes: undefined,
        datumLabel: () => 'Axis',
        saved: feature.data,
        evaluate: (value) => (typeof value === 'number' ? value : null),
        touched: [...armed.seed.touched, ...Object.keys(changed)]
      };
      const numbers = { ...armed.seed.values, ...changed };
      const values: Record<string, number | string> = { ...numbers };
      for (const [id, raw] of Object.entries(armed.seed.raws)) {
        if (!(id in changed)) values[id] = raw;
      }
      const request = spec.request(
        slots,
        values,
        { ...armed.seed.options, ...chosen },
        ctx,
        numbers
      );
      if (request?.tool !== 'modeling') throw new Error('not a modeling edit');
      return request.state;
    }

    /** Done, as the workspace commits it: the live face options of the target. */
    function done(
      manager: CommandManager,
      feature: FeatureNode,
      state: ModelingOperationFormState
    ) {
      const bodyId = (state.value as { targetBodyId: BodyId }).targetBodyId;
      const body = manager.document.derived.bodyRepresentations[bodyId];
      const submission = buildModelingOperationSubmission(
        {
          ...state,
          value: { ...state.value, name: feature.name }
        } as ModelingOperationFormState,
        modelingFaceOptions(body?.topology, body)
      );
      const update = modelingFeatureUpdate(feature.featureId, submission)!;
      manager.execute(commandFactories.updateFeature(update));
      return submission;
    }

    it('Edit Shell keeps its opening after the stock grows, and the wall changes', async () => {
      const manager = new CommandManager(
        createProjectDocument('Shell after resize', toUserId('user_2117'))
      );
      const stock = box(manager, 8);
      const before = await rebuilt(manager);
      const top = topFace(before, stock);
      expect(top.reference?.lineageName).toBe('primitive.box.face.z-max');
      manager.execute(
        commandFactories.shellBody({
          name: 'Shell',
          targetBodyId: stock,
          openingFaceHashes: [top.hash],
          openingFaceReferences: [top.reference as FaceTopologyReferenceV5],
          thickness: 2.5
        })
      );
      await rebuilt(manager);

      resize(manager, 11);
      const grown = await rebuilt(manager);
      expect(grown.derived.featureWarnings ?? []).toEqual([]);
      // The upstream edit renamed the opening's hash; its lineage holds.
      const live = topFace(grown, stock);
      expect(live.hash).not.toBe(top.hash);

      const shell = listFeaturesInOrder(grown).at(-1)!;
      const state = reopened(grown, shell, { thickness: 3.2 });
      const submission = done(manager, shell, state);
      // The authored pair stays as saved: the rebuild binds it by lineage.
      expect(submission).toMatchObject({
        operation: 'shell',
        input: {
          openingFaceHashes: [top.hash],
          openingFaceReferences: [top.reference],
          thickness: 3.2
        }
      });
      const edited = await rebuilt(manager);
      expect(edited.derived.featureWarnings ?? []).toEqual([]);
      const shelled = requireExactBody(
        edited.derived.bodyRepresentations[shell.bodyId!]!
      );
      // 54 × 36 × 11 less the cavity inside 3.2 mm walls and floor, open on top.
      const volume = 54 * 36 * 11 - (54 - 6.4) * (36 - 6.4) * (11 - 3.2);
      expect(shelled.volume).toBeCloseTo(volume, 3);
      expect(shelled.bbox.max.z).toBeCloseTo(11, 6);
    });

    it('Edit Shell keeps both openings of a union when one of them moves', async () => {
      // #2117 (comment): a duct elbow, a 90 × 28 × 26 box joined by a
      // 28 × 56 × 26 one moved by (62, 14, 0), open at X=0 and Y=70.
      const manager = new CommandManager(
        createProjectDocument('Elbow after resize', toUserId('user_2117b'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Run',
          primitiveKind: 'box',
          dimensions: { width: 90, height: 28, depth: 26 }
        })
      );
      const run = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Leg',
          primitiveKind: 'box',
          dimensions: { width: 28, height: 56, depth: 26 }
        })
      );
      const leg = manager.document.bodyOrder.at(-1)!;
      manager.execute(
        commandFactories.transformBody({
          name: 'Place leg',
          targetBodyId: leg,
          translation: { x: 62, y: 14, z: 0 }
        })
      );
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Elbow',
          operation: 'union',
          targetBodyIds: [run, leg]
        })
      );
      const joined = await rebuilt(manager);
      const elbow = listFeaturesInOrder(joined).at(-1)!.bodyId!;
      const end = (
        document: ProjectDocument,
        axis: 'x' | 'y',
        sign: 1 | -1
      ) => {
        const faces = (
          document.derived.bodyRepresentations[elbow]?.topology?.faces ?? []
        ).filter((face) => (face.geometry?.normal?.[axis] ?? 0) * sign > 0.999);
        const place = (face: (typeof faces)[number]) =>
          (face.geometry?.centroid ?? face.geometry?.center)![axis] * sign;
        return faces.sort((a, b) => place(b) - place(a))[0]!;
      };
      const inlet = end(joined, 'x', -1);
      const outlet = end(joined, 'y', 1);
      expect(outlet.reference?.lineageName).toMatch(/box\.face\.y-max$/);
      manager.execute(
        commandFactories.shellBody({
          name: 'Duct',
          targetBodyId: elbow,
          openingFaceHashes: [inlet.hash, outlet.hash],
          openingFaceReferences: [
            inlet.reference as FaceTopologyReferenceV5,
            outlet.reference as FaceTopologyReferenceV5
          ],
          thickness: 2.5
        })
      );
      await rebuilt(manager);

      // Extend the leg along Y from 56 to 66 mm: the outlet moves to Y=80.
      const legFeature = listFeaturesInOrder(manager.document)[1]!;
      manager.execute(
        commandFactories.updateFeature({
          featureId: legFeature.featureId,
          data: { dimensions: { width: 28, height: 66, depth: 26 } }
        })
      );
      const grown = await rebuilt(manager);
      expect(grown.derived.featureWarnings ?? []).toEqual([]);
      expect(end(grown, 'y', 1).hash).not.toBe(outlet.hash);
      expect(end(grown, 'x', -1).hash).toBe(inlet.hash);

      const duct = listFeaturesInOrder(grown).at(-1)!;
      const submission = done(
        manager,
        duct,
        reopened(grown, duct, { thickness: 3.2 }, {}, 2)
      );
      expect(submission).toMatchObject({
        input: {
          openingFaceHashes: [inlet.hash, outlet.hash],
          openingFaceReferences: [inlet.reference, outlet.reference],
          thickness: 3.2
        }
      });
      const edited = await rebuilt(manager);
      expect(edited.derived.featureWarnings ?? []).toEqual([]);
      // The union, 103,376 mm³, less a cavity 3.2 mm inside every wall but
      // the two open ends, worked by hand from the boxes (x 0–86.8 and
      // 65.2–86.8, y 3.2–24.8 and 17.2–80, z 3.2–22.8): 43,258.88 mm³.
      const shelled = requireExactBody(
        edited.derived.bodyRepresentations[duct.bodyId!]!
      );
      expect(shelled.volume).toBeCloseTo(43_258.88, 3);
      expect(shelled.bbox.max.y).toBeCloseTo(80, 6);
    });

    it('still refuses a fresh pick of a hemisphere, whose hash both share', async () => {
      const manager = new CommandManager(
        createProjectDocument('Sphere', toUserId('user_2131c'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Ball',
          primitiveKind: 'sphere',
          dimensions: { radius: 10 }
        })
      );
      const ball = manager.document.bodyOrder.at(-1)!;
      const built = await rebuilt(manager);
      const body = built.derived.bodyRepresentations[ball];
      const faces = body?.topology?.faces ?? [];
      // Two hemispheres, one hash, each named: the click cannot say which.
      expect(faces).toHaveLength(2);
      expect(new Set(faces.map((face) => face.hash)).size).toBe(1);
      const lower = faces[1]!;
      expect(lower.reference).toBeDefined();
      const pick: FacePick = {
        bodyId: ball,
        hash: lower.hash,
        topologyId: lower.topologyId,
        reference: lower.reference
      };
      const request = IN_PLACE_TOOL_SPECS.thicken.request(
        {
          profiles: [],
          axis: null,
          path: [],
          guide: [],
          faces: [pick],
          bodies: [],
          plane: null,
          edges: [],
          refs: [],
          image: null
        },
        { thickness: 2 },
        {},
        {
          sketchViews: [],
          datumAxes: undefined,
          datumLabel: () => 'Axis',
          evaluate: (value) => (typeof value === 'number' ? value : null)
        },
        { thickness: 2 }
      );
      if (request?.tool !== 'modeling') throw new Error('not a modeling pick');
      expect(() =>
        buildModelingOperationSubmission(
          request.state,
          modelingFaceOptions(body?.topology, body)
        )
      ).toThrow(`Face hash ${lower.hash} did not resolve uniquely.`);
    });

    it('Edit Thicken keeps a saved hemisphere, whose hash both share', async () => {
      const manager = new CommandManager(
        createProjectDocument('Saved hemisphere', toUserId('user_2131d'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Ball',
          primitiveKind: 'sphere',
          dimensions: { radius: 10 }
        })
      );
      const ball = manager.document.bodyOrder.at(-1)!;
      const built = await rebuilt(manager);
      const faces =
        built.derived.bodyRepresentations[ball]?.topology?.faces ?? [];
      // Both report one hash and one topology id; only the name tells them.
      const lower = faces.find(
        (face) => face.reference?.lineageName === 'primitive.sphere.face.z-min'
      )!;
      expect(faces.filter((face) => face.hash === lower.hash)).toHaveLength(2);
      manager.execute(
        commandFactories.thickenFace({
          name: 'Cup',
          targetBodyId: ball,
          faceHash: lower.hash,
          faceReference: lower.reference,
          thickness: 2
        })
      );
      const thickened = await rebuilt(manager);
      expect(thickened.derived.featureWarnings ?? []).toEqual([]);
      const cup = listFeaturesInOrder(thickened).at(-1)!;
      const submission = done(
        manager,
        cup,
        reopened(thickened, cup, { thickness: 3 })
      );
      expect(submission).toMatchObject({
        input: { faceHash: lower.hash, faceReference: lower.reference }
      });
      const edited = await rebuilt(manager);
      expect(edited.derived.featureWarnings ?? []).toEqual([]);
      // The lower hemisphere, 3 mm thick outward: z from −13 to 0.
      const shell = requireExactBody(
        edited.derived.bodyRepresentations[cup.bodyId!]!
      );
      expect(shell.bbox.min.z).toBeCloseTo(-13, 6);
      expect(shell.bbox.max.z).toBeCloseTo(0, 6);
    });

    it('Edit Hole keeps a tapped hole’s entry face after the stock grows', async () => {
      const manager = new CommandManager(
        createProjectDocument('Tap after resize', toUserId('user_2131'))
      );
      const stock = box(manager, 8);
      const before = await rebuilt(manager);
      const top = topFace(before, stock);
      manager.execute(
        commandFactories.holeBody({
          name: 'Hole',
          targetBodyId: stock,
          faceHash: top.hash,
          faceReference: top.reference,
          style: 'simple',
          diameter: 5,
          depthMode: 'through',
          position: { u: 0, v: 0 },
          positionAnchor: 'outer-centroid',
          standard: { system: 'iso', size: 'M6', kind: 'tap-drill' },
          tapped: {}
        })
      );
      await rebuilt(manager);

      resize(manager, 11);
      const grown = await rebuilt(manager);
      expect(grown.derived.featureWarnings ?? []).toEqual([]);
      expect(topFace(grown, stock).hash).not.toBe(top.hash);
      // The rebuild keeps the tap in the middle of the 54 × 36 top.
      expect(boreAxes(grown, hole(grown).bodyId!)).toEqual([{ x: 27, y: 18 }]);

      const drill = hole(grown);
      // Typed U and V: the hole moves 4 mm along the face's U.
      const state = reopened(
        grown,
        drill,
        { positionU: 4 },
        { place: 'typed' }
      );
      const submission = done(manager, drill, state);
      expect(submission).toMatchObject({
        operation: 'hole',
        input: {
          faceHash: top.hash,
          faceReference: top.reference,
          position: { u: 4, v: 0 },
          tapped: {}
        }
      });
      const edited = await rebuilt(manager);
      expect(edited.derived.featureWarnings ?? []).toEqual([]);
      const drilled = requireExactBody(
        edited.derived.bodyRepresentations[drill.bodyId!]!
      );
      expect(drilled.bbox.max.z).toBeCloseTo(11, 6);
      // Moved 4 mm along the top's U, which runs along −Y.
      expect(boreAxes(edited, drill.bodyId!)).toEqual([{ x: 27, y: 14 }]);
      // Through the taller stock: the tap drill takes out more than an M6
      // minor-diameter bore of the old 8 mm depth would.
      expect(drilled.volume).toBeLessThan(
        54 * 36 * 11 - Math.PI * 2.4 ** 2 * 8
      );
    });
  }
);

describe('which picks carry a saved reference into the submission', () => {
  const body = 'body_a' as BodyId;
  const saved = {
    kind: 'face',
    producingFeatureId: 'feat_box',
    lineageName: 'primitive.box.face.z-max',
    currentHash: 11,
    witnessVersion: 1,
    witness: {
      surfaceType: 'plane',
      perimeter: 1,
      centroid: null,
      analytic: { kind: 'none' },
      closure: { u: 'open', v: 'open' }
    }
  } as unknown as FaceTopologyReferenceV5;
  // The live face now: renamed by an upstream edit, published by a later
  // feature under another name.
  const live: FacePick = {
    bodyId: body,
    hash: 12,
    topologyId: 'f12',
    surfaceType: 'plane',
    normal: { x: 0, y: 0, z: 1 },
    reference: {
      ...saved,
      producingFeatureId: 'feat_later',
      lineageName: 'later.face.top',
      currentHash: 12
    } as FaceTopologyReferenceV5
  };
  const slots = (faces: FacePick[]): InPlaceSlots => ({
    profiles: [],
    axis: null,
    path: [],
    guide: [],
    faces,
    bodies: [],
    plane: null,
    edges: [],
    refs: [],
    image: null
  });
  const ctx: InPlaceContext = {
    sketchViews: [],
    datumAxes: undefined,
    datumLabel: () => 'Axis',
    evaluate: (value) => (typeof value === 'number' ? value : null)
  };
  const shellState = (faces: FacePick[]) => {
    const request = IN_PLACE_TOOL_SPECS.shell.request(
      slots(faces),
      { thickness: 2 },
      {},
      ctx,
      { thickness: 2 }
    );
    if (request?.tool !== 'modeling') throw new Error('not a modeling pick');
    return request.state.value as {
      openingFaceHashes: number[];
      openingFaceReferences?: (FaceTopologyReferenceV5 | null)[];
    };
  };

  it('passes the saved pair of a pick an edit seeded, and nothing for a click', () => {
    const seeded = inPlaceEditFacePick(live, saved)!;
    expect(seeded).toMatchObject({
      hash: 11,
      savedReference: { reference: saved, topologyId: 'f12' }
    });
    expect(shellState([seeded])).toMatchObject({
      openingFaceHashes: [11],
      openingFaceReferences: [saved]
    });
    expect(shellState([live])).not.toHaveProperty('openingFaceReferences');
    // A refresh of a click keeps it a click.
    expect(inPlaceEditFacePick(live, live.reference, false)).not.toHaveProperty(
      'savedReference'
    );
  });

  it('never lends a click merged over a seeded pick the saved standing', () => {
    // A hinge clicked onto a kept Draft face is placed over the pick, and only
    // through clickOnPickedFace: a click is bound by its hash, as on main.
    const seeded = inPlaceEditFacePick(live, saved)!;
    expect(shellState([seeded]).openingFaceReferences).toEqual([saved]);
    // The saved face itself, publishing the saved lineage: the pick keeps its
    // saved pair, which names the face the click landed on.
    const onSaved = clickOnPickedFace(seeded, {
      ...live,
      hash: 11,
      reference: { ...saved },
      point: { x: 1, y: 2, z: 3 }
    });
    expect(onSaved.savedReference).toEqual({
      reference: saved,
      topologyId: 'f12'
    });
    expect(onSaved.point).toEqual({ x: 1, y: 2, z: 3 });
    expect(shellState([onSaved]).openingFaceReferences).toEqual([saved]);
    // The same live face under another name: bound by its hash.
    const sameFace = clickOnPickedFace(seeded, { ...live, hash: 11 });
    expect(sameFace).not.toHaveProperty('savedReference');
    expect(sameFace.hash).toBe(11);
    expect(shellState([sameFace])).not.toHaveProperty('openingFaceReferences');
    // Another face that an upstream edit gave the saved hash (a turned copy's
    // opposite side): bound by its hash, never by the saved face's lineage.
    const opposite: FacePick = {
      ...live,
      hash: 11,
      topologyId: 'f11-opposite',
      reference: {
        ...saved,
        lineageName: 'primitive.box.face.z-min',
        currentHash: 11
      }
    };
    expect(
      shellState([clickOnPickedFace(seeded, opposite)])
    ).not.toHaveProperty('openingFaceReferences');
    // A twin: another face an upstream edit gave the saved face's hash and
    // topology id both (a 32-bit collision). A raw spread would keep the
    // saved pair, and nothing would tell the click from the seeded pick; the
    // click drops it, so it is bound by a hash two faces share and refuses.
    const twin: FacePick = {
      ...live,
      hash: 11,
      reference: {
        ...saved,
        lineageName: 'primitive.box.face.x-max',
        currentHash: 11
      },
      point: { x: 1, y: 2, z: 3 }
    };
    expect(keptSavedReference({ ...seeded, ...twin })).toBe(saved);
    const hinged = clickOnPickedFace(seeded, twin);
    expect(hinged).not.toHaveProperty('savedReference');
    expect(hinged.point).toEqual({ x: 1, y: 2, z: 3 });
    expect(shellState([hinged])).not.toHaveProperty('openingFaceReferences');
    // With a saved face beside it, the click's slot holds no reference.
    const other = inPlaceEditFacePick(
      { ...live, hash: 13, topologyId: 'f13' },
      { ...saved, lineageName: 'primitive.box.face.x-min', currentHash: 21 }
    )!;
    expect(shellState([other, hinged]).openingFaceReferences).toEqual([
      expect.objectContaining({ currentHash: 21 }),
      null
    ]);
  });
});
