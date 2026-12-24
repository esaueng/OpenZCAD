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
import { inPlaceEditFacePick } from './editedFeature';
import { inPlaceEditSeed, type InPlaceEditContext } from './edit';
import {
  IN_PLACE_TOOL_SPECS,
  clickOnPickedFace,
  clickKept,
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
      faces = 1,
      /** The face slot after the user's picks, from the seeded one. */
      pick?: (seeded: FacePick[]) => FacePick[]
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
        faces: pick ? pick(armed.seed.slots.faces) : armed.seed.slots.faces,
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
      // As the workspace passes it: the feature's data as it stands.
      const saved = listFeaturesInOrder(manager.document).find(
        (node) => node.featureId === feature.featureId
      )!.data;
      const update = modelingFeatureUpdate(
        feature.featureId,
        submission,
        saved
      )!;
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

    /** #2117's duct elbow: a 90 × 28 × 26 box ∪ a 28 × 56 × 26 one at (62, 14, 0). */
    function ductElbow(manager: CommandManager) {
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Run',
          primitiveKind: 'box',
          dimensions: { width: 90, height: 28, depth: 26 }
        })
      );
      const runBody = manager.document.bodyOrder.at(-1)!;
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
          targetBodyIds: [runBody, leg]
        })
      );
      return listFeaturesInOrder(manager.document).at(-1)!.bodyId!;
    }

    /**
     * The face at X=`x` facing +X (or −X) whose vertex centroid is at `y`,
     * or the only one when `y` is left out.
     */
    function xFace(
      document: ProjectDocument,
      bodyId: BodyId,
      x: number,
      y?: number
    ) {
      const faces = (
        document.derived.bodyRepresentations[bodyId]?.topology?.faces ?? []
      ).filter(
        (face) =>
          Math.abs(face.geometry?.normal?.x ?? 0) > 0.999 &&
          Math.abs((face.geometry?.centroid?.x ?? NaN) - x) < 1e-6 &&
          (y === undefined ||
            Math.abs((face.geometry?.centroid?.y ?? NaN) - y) < 1e-6)
      );
      expect(faces).toHaveLength(1);
      return faces[0]!;
    }

    /**
     * Ports on a 90 × 70 × 26 block: a port R 28 × 26 across, and two
     * 20 × 14 × 26 halves Q1 and Q2, one body. Placed `before`, R is 20 long
     * at y 0–28 beyond X=90, its X=110 end A, and the halves sit inside the
     * block. Placed `after`, R is 30 long at y 42–70, its end A at X=120,
     * and the halves take its old place: their two X=110 ends merge into one
     * face B, unnamed, with the vertex centroid, perimeter and plane A had,
     * so B carries A's old hash.
     */
    function ports(manager: CommandManager, place: 'before' | 'after') {
      const before = place === 'before';
      const box = (name: string, height: number, at: [number, number]) => {
        const width = name === 'Block' ? 90 : name === 'R' && !before ? 30 : 20;
        manager.execute(
          commandFactories.addPrimitive({
            name,
            primitiveKind: 'box',
            dimensions: { width, height, depth: 26 }
          })
        );
        const body = manager.document.bodyOrder.at(-1)!;
        if (name !== 'Block') {
          manager.execute(
            commandFactories.transformBody({
              name: `Place ${name}`,
              targetBodyId: body,
              translation: { x: at[0], y: at[1], z: 0 }
            })
          );
        }
        return body;
      };
      const bodies = [
        box('Block', 70, [0, 0]),
        box('R', 28, before ? [90, 0] : [90, 42]),
        box('Q1', 14, before ? [70, 0] : [90, 0]),
        box('Q2', 14, before ? [70, 14] : [90, 14])
      ];
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Ports',
          operation: 'union',
          targetBodyIds: bodies
        })
      );
      return listFeaturesInOrder(manager.document).at(-1)!.bodyId!;
    }

    /** The upstream edit: R moves to y 42–70, the halves to its old place. */
    function moveOver(manager: CommandManager) {
      const r = listFeaturesInOrder(manager.document).find(
        (node) => node.name === 'R'
      )!;
      manager.execute(
        commandFactories.updateFeature({
          featureId: r.featureId,
          data: { dimensions: { width: 30, height: 28, depth: 26 } }
        })
      );
      for (const [name, x, y] of [
        ['Place R', 90, 42],
        ['Place Q1', 90, 0],
        ['Place Q2', 90, 14]
      ] as const) {
        const feature = listFeaturesInOrder(manager.document).find(
          (node) => node.name === name
        )!;
        if (feature.data.featureKind !== 'transform') throw new Error(name);
        manager.execute(
          commandFactories.updateFeature({
            featureId: feature.featureId,
            data: {
              transform: {
                ...feature.data.transform,
                translation: { x, y, z: 0 }
              }
            }
          })
        );
      }
    }

    /** A click on a face, bound by its hash as the viewport binds it. */
    function click(document: ProjectDocument, bodyId: BodyId, hash: number) {
      const pick = editContext(document).face(bodyId, hash, undefined);
      expect(pick).not.toBeNull();
      expect(pick).not.toHaveProperty('savedReference');
      return pick!;
    }

    /** The last feature's body: its volume and its faces' hashes. */
    function lastBody(document: ProjectDocument) {
      const feature = listFeaturesInOrder(document).at(-1)!;
      const body = document.derived.bodyRepresentations[feature.bodyId!]!;
      return {
        volume: requireExactBody(body).volume,
        faces: (body.topology?.faces ?? []).map((face) => face.hash).sort()
      };
    }

    const savedData = (manager: CommandManager) =>
      listFeaturesInOrder(manager.document).at(-1)!.data as unknown as Record<
        string,
        unknown
      >;

    it('Edit Shell adds an unnamed opening beside a saved named one (#3245)', async () => {
      const manager = new CommandManager(
        createProjectDocument('Duct ends', toUserId('user_3245'))
      );
      const elbow = ductElbow(manager);
      const joined = await rebuilt(manager);
      const inlet = xFace(joined, elbow, 0);
      // The X=90 end merges the run's end with the leg's: no lineage names it.
      const far = xFace(joined, elbow, 90);
      expect(inlet.reference?.lineageName).toMatch(/box\.face\.x-min$/);
      expect(far.reference).toBeUndefined();
      manager.execute(
        commandFactories.shellBody({
          name: 'Duct',
          targetBodyId: elbow,
          openingFaceHashes: [inlet.hash],
          openingFaceReferences: [inlet.reference as FaceTopologyReferenceV5],
          thickness: 2.5
        })
      );
      const shelled = await rebuilt(manager);
      expect(shelled.derived.featureWarnings ?? []).toEqual([]);
      const duct = listFeaturesInOrder(shelled).at(-1)!;

      // Reopen, keep the inlet, and click the far end beside it.
      const submission = done(
        manager,
        duct,
        reopened(shelled, duct, {}, {}, 1, (seeded) => [
          ...seeded,
          click(shelled, elbow, far.hash)
        ])
      );
      // One reference, for the named opening; the unnamed one is its hash.
      expect(submission.input).toMatchObject({
        openingFaceHashes: [inlet.hash, far.hash],
        openingFaceReferences: [inlet.reference]
      });
      expect(savedData(manager).openingFaceReferences).toEqual([
        inlet.reference
      ]);
      const opened = await rebuilt(manager);
      expect(opened.derived.featureWarnings ?? []).toEqual([]);
      // Worked by hand: the L-shaped union of the 90 × 28 run and the leg
      // (x 62–90, y 14–70), 96,096 mm³, less a cavity t inside every wall
      // but the two open X ends: the run's x 0–90 × y t–(28 − t) and the
      // leg's x (62 + t)–90 × y (28 − t)–(70 − t), both z t–(26 − t).
      const shellVolume = (t: number) =>
        96_096 - (90 * (28 - 2 * t) + (28 - t) * 42) * (26 - 2 * t);
      expect(lastBody(opened).volume).toBeCloseTo(shellVolume(2.5), 3);

      // Reopened again, both openings seed and the wall changes.
      const reopenedDuct = listFeaturesInOrder(opened).at(-1)!;
      const again = done(
        manager,
        reopenedDuct,
        reopened(opened, reopenedDuct, { thickness: 3 }, {}, 2)
      );
      expect(again.input).toMatchObject({
        openingFaceHashes: [inlet.hash, far.hash],
        openingFaceReferences: [inlet.reference],
        thickness: 3
      });
      const thicker = await rebuilt(manager);
      expect(thicker.derived.featureWarnings ?? []).toEqual([]);
      expect(lastBody(thicker).volume).toBeCloseTo(shellVolume(3), 3);
    });

    it('a named opening kept beside an unnamed one keeps its lineage through an upstream edit', async () => {
      const manager = new CommandManager(
        createProjectDocument('Kept name', toUserId('user_3245k'))
      );
      const body = ports(manager, 'after');
      const built = await rebuilt(manager);
      const a = xFace(built, body, 120);
      const b = xFace(built, body, 110);
      expect(a.reference?.lineageName).toMatch(/box\.face\.x-max$/);
      expect(b.reference).toBeUndefined();
      manager.execute(
        commandFactories.shellBody({
          name: 'Shell',
          targetBodyId: body,
          openingFaceHashes: [a.hash],
          openingFaceReferences: [a.reference as FaceTopologyReferenceV5],
          thickness: 2
        })
      );
      const shelled = await rebuilt(manager);
      const shell = listFeaturesInOrder(shelled).at(-1)!;
      done(
        manager,
        shell,
        reopened(shelled, shell, {}, {}, 1, (seeded) => [
          ...seeded,
          click(shelled, body, b.hash)
        ])
      );
      expect(savedData(manager)).toMatchObject({
        openingFaceHashes: [a.hash, b.hash],
        openingFaceReferences: [a.reference]
      });
      await rebuilt(manager);

      // Shorten R to 20 mm: A's hash moves, B's does not.
      const r = listFeaturesInOrder(manager.document).find(
        (node) => node.name === 'R'
      )!;
      manager.execute(
        commandFactories.updateFeature({
          featureId: r.featureId,
          data: { dimensions: { width: 30, height: 20, depth: 26 } }
        })
      );
      const shorter = await rebuilt(manager);
      const moved = xFace(shorter, body, 120, 52);
      expect(moved.hash).not.toBe(a.hash);
      expect(xFace(shorter, body, 110).hash).toBe(b.hash);
      // The rebuild finds A by its lineage: nothing stranded.
      expect(shorter.derived.featureWarnings ?? []).toEqual([]);

      // The same shell made afresh on the shortened ports.
      const control = new CommandManager(
        createProjectDocument('Kept name control', toUserId('user_3245c'))
      );
      const controlBody = ports(control, 'after');
      const controlR = listFeaturesInOrder(control.document).find(
        (node) => node.name === 'R'
      )!;
      control.execute(
        commandFactories.updateFeature({
          featureId: controlR.featureId,
          data: { dimensions: { width: 30, height: 20, depth: 26 } }
        })
      );
      await rebuilt(control);
      control.execute(
        commandFactories.shellBody({
          name: 'Shell',
          targetBodyId: controlBody,
          openingFaceHashes: [moved.hash, b.hash],
          thickness: 2
        })
      );
      const expected = lastBody(await rebuilt(control));
      expect(lastBody(shorter).faces).toEqual(expected.faces);
      expect(lastBody(shorter).volume).toBeCloseTo(expected.volume, 3);

      // Reopened, both openings seed (A by its lineage), and the pair holds.
      const kept = listFeaturesInOrder(shorter).at(-1)!;
      const again = done(
        manager,
        kept,
        reopened(shorter, kept, { thickness: 2.5 }, {}, 2)
      );
      expect(again.input).toMatchObject({
        openingFaceHashes: [a.hash, b.hash],
        openingFaceReferences: [a.reference],
        thickness: 2.5
      });
      const thicker = await rebuilt(manager);
      expect(thicker.derived.featureWarnings ?? []).toEqual([]);
    });

    type Create = (
      body: BodyId,
      hash: number,
      reference?: FaceTopologyReferenceV5
    ) => Parameters<CommandManager['execute']>[0];
    const creates: [string, Create][] = [
      [
        'Shell',
        (body, hash, reference) =>
          commandFactories.shellBody({
            name: 'Shell',
            targetBodyId: body,
            openingFaceHashes: [hash],
            ...(reference ? { openingFaceReferences: [reference] } : {}),
            thickness: 2.5
          })
      ],
      [
        'Draft',
        (body, hash, reference) =>
          commandFactories.draftBody({
            name: 'Draft',
            targetBodyId: body,
            faceHashes: [hash],
            ...(reference ? { faceReferences: [reference] } : {}),
            pullDirection: { x: 0, y: 0, z: 1 },
            neutralPoint: { x: 0, y: 0, z: 0 },
            angleDeg: 3
          })
      ],
      [
        'Thicken',
        (body, hash, reference) =>
          commandFactories.thickenFace({
            name: 'Thicken',
            targetBodyId: body,
            faceHash: hash,
            ...(reference ? { faceReference: reference } : {}),
            thickness: 2
          })
      ],
      [
        'Hole',
        (body, hash, reference) =>
          commandFactories.holeBody({
            name: 'Hole',
            targetBodyId: body,
            faceHash: hash,
            ...(reference ? { faceReference: reference } : {}),
            style: 'simple',
            diameter: 5,
            depthMode: 'through',
            position: { u: 0, v: 0 },
            positionAnchor: 'outer-centroid'
          })
      ]
    ];

    it.each(creates)(
      'Edit %s binds a clicked face, not the saved lineage its hash once named (#3264)',
      async (kind, create) => {
        const manager = new CommandManager(
          createProjectDocument(`${kind} swap`, toUserId('user_3264'))
        );
        const body = ports(manager, 'before');
        const placed = await rebuilt(manager);
        const a = xFace(placed, body, 110);
        expect(a.reference?.lineageName).toMatch(/box\.face\.x-max$/);
        manager.execute(create(body, a.hash, a.reference));
        await rebuilt(manager);

        // The upstream edit moves A off its hash, and unnamed B takes it.
        moveOver(manager);
        const swapped = await rebuilt(manager);
        expect(swapped.derived.featureWarnings ?? []).toEqual([]);
        const b = xFace(swapped, body, 110);
        expect(b.reference).toBeUndefined();
        expect(b.hash).toBe(a.hash);
        expect(xFace(swapped, body, 120).reference).toEqual(
          expect.objectContaining({ lineageName: a.reference!.lineageName })
        );

        // What the feature builds on B, made afresh.
        const control = new CommandManager(
          createProjectDocument(`${kind} on B`, toUserId('user_3264b'))
        );
        const controlBody = ports(control, 'after');
        expect(xFace(await rebuilt(control), controlBody, 110).hash).toBe(
          b.hash
        );
        control.execute(create(controlBody, b.hash));
        const onB = await rebuilt(control);
        expect(onB.derived.featureWarnings ?? []).toEqual([]);
        const expected = lastBody(onB);
        // Before the edit, the saved lineage holds the feature on A.
        expect(lastBody(swapped).faces).not.toEqual(expected.faces);

        // Edit: drop the seeded pick and click B, which binds by its hash.
        const feature = listFeaturesInOrder(swapped).at(-1)!;
        done(
          manager,
          feature,
          reopened(swapped, feature, {}, { place: 'typed' }, 1, () => [
            click(swapped, body, b.hash)
          ])
        );
        const edited = await rebuilt(manager);
        expect(edited.derived.featureWarnings ?? []).toEqual([]);
        expect(lastBody(edited).faces).toEqual(expected.faces);
        expect(lastBody(edited).volume).toBeCloseTo(expected.volume, 3);
        // No saved reference is left for replay to read B's hash through.
        const data = savedData(manager);
        expect(data).not.toHaveProperty('openingFaceReferences');
        expect(data).not.toHaveProperty('faceReferences');
        expect(data).not.toHaveProperty('faceReference');
      }
    );

    it.each(creates.filter(([kind]) => kind !== 'Shell'))(
      'Edit %s keeps a kept named face’s reference and drops it for an unnamed re-pick',
      async (kind, create) => {
        const manager = new CommandManager(
          createProjectDocument(`${kind} repick`, toUserId('user_3245r'))
        );
        const body = ports(manager, 'after');
        const built = await rebuilt(manager);
        const a = xFace(built, body, 120);
        const b = xFace(built, body, 110);
        expect(a.reference).toBeDefined();
        expect(b.reference).toBeUndefined();
        manager.execute(create(body, a.hash, a.reference));
        const made = await rebuilt(manager);
        const feature = listFeaturesInOrder(made).at(-1)!;
        // An edit that keeps the named face keeps its reference.
        done(manager, feature, reopened(made, feature, {}, { place: 'typed' }));
        expect(JSON.stringify(savedData(manager))).toContain(
          a.reference!.lineageName
        );
        const kept = await rebuilt(manager);
        expect(kept.derived.featureWarnings ?? []).toEqual([]);
        // One that picks the unnamed face instead stores its hash alone.
        const keptFeature = listFeaturesInOrder(kept).at(-1)!;
        done(
          manager,
          keptFeature,
          reopened(kept, keptFeature, {}, { place: 'typed' }, 1, () => [
            click(kept, body, b.hash)
          ])
        );
        const data = savedData(manager);
        expect(JSON.stringify(data)).not.toContain(a.reference!.lineageName);
        expect(JSON.stringify(data)).toContain(String(b.hash));
        const edited = await rebuilt(manager);
        expect(edited.derived.featureWarnings ?? []).toEqual([]);
      }
    );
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
    // A hinge clicked onto a kept Draft face is placed over the pick through
    // clickOnPickedFace: the pick is then a click, bound by its hash as on
    // main, whichever face the click resolved to.
    const seeded = inPlaceEditFacePick(live, saved)!;
    expect(shellState([seeded]).openingFaceReferences).toEqual([saved]);
    const at = { x: 1, y: 2, z: 3 };
    // The saved face itself, publishing the saved lineage.
    const onSaved = clickOnPickedFace(seeded, {
      ...live,
      hash: 11,
      reference: { ...saved },
      point: at
    });
    // Another face that an upstream edit gave the saved hash (a turned
    // copy's opposite side).
    const opposite = clickOnPickedFace(seeded, {
      ...live,
      hash: 11,
      topologyId: 'f11-opposite',
      reference: {
        ...saved,
        lineageName: 'primitive.box.face.z-min',
        currentHash: 11
      },
      point: at
    });
    // A twin: another face with the saved face's hash and topology id both
    // (a 32-bit collision), which the viewport resolves to the saved face's
    // own fields: nothing tells it from the saved face.
    const twin = clickOnPickedFace(seeded, { ...seeded, point: at });
    for (const hinged of [onSaved, opposite, twin]) {
      // The pick still reads as the pick it was (the face list follows the
      // feature), holds the point, and is bound by its hash alone.
      expect(hinged.savedReference).toEqual(seeded.savedReference);
      expect(hinged.point).toEqual(at);
      expect(hinged.clicked).toBe(true);
      expect(hinged.hash).toBe(11);
      expect(keptSavedReference(hinged)).toBeUndefined();
      expect(shellState([hinged])).not.toHaveProperty('openingFaceReferences');
    }
    // Read afresh after a rebuild, the hinge keeps its mark and its pair,
    // and a seeded pick takes nothing from it.
    expect(clickKept(twin)).toEqual({
      clicked: true,
      savedReference: seeded.savedReference
    });
    expect(clickKept(seeded)).toEqual({});
    // Without the mark, the twin would pass as the saved pick.
    const unmarked: FacePick = { ...seeded, point: at };
    expect(keptSavedReference(unmarked)).toBe(saved);
    const hinged = twin;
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
