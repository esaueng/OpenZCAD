import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  directEditBody,
  extrudeSketch,
  getLatestBodyId,
  getLatestSketchId,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  millimetresPerUnit,
  toUserId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { planFaceOffset } from '../apps/web/src/lib/interaction/faceOffsetPlan';
import {
  DISPLAY_ANGULAR_DEFLECTION,
  displayTessellationForExtents,
  previewDisplayTessellation
} from '../packages/kernel-adapter/src/display-tessellation';
import { wrapGroupedMeshing } from './support/grouped-mesh-spy';

/**
 * A face offset nudges the body's bounding box, and the nominal display
 * deflection follows the box. The kernel reuses per-face display meshes only
 * at the same deflection, so the adapter holds a body's deflection across
 * edits that keep its size close. This pins that the edited body is meshed at
 * the held value, not at the new nominal one.
 */
describe('display deflection held across a small edit', () => {
  let adapter: ExactKernelAdapter;
  const deflections: number[] = [];

  beforeAll(async () => {
    wrapGroupedMeshing((underlying, ...args) => {
      deflections.push(args[1]);
      return underlying(...args);
    });
    adapter = await createExactKernelAdapter();
  }, 60_000);

  afterAll(() => {
    vi.restoreAllMocks();
    adapter.dispose();
  });

  it('meshes the offset body at the deflection its source used', async () => {
    const manager = new CommandManager(
      createProjectDocument('Deflection hold', toUserId('user_deflection_hold'))
    );
    manager.execute(
      commandFactories.addPrimitive({
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 50, height: 20, depth: 30 }
      })
    );
    const base: ProjectDocument = {
      ...manager.document,
      derived: await adapter.syncDocument(manager.document)
    };
    const bodyId = base.derived.exportableBodyIds[0] as BodyId;
    const before = base.derived.bodyRepresentations[bodyId]!.bbox;
    const sourceNominal = displayTessellationForExtents(
      before.max.x - before.min.x,
      before.max.y - before.min.y,
      before.max.z - before.min.z
    ).linearDeflection;
    expect(deflections.at(-1)).toBe(sourceNominal);

    // The face at the far end of the longest axis, pushed out by 6 %.
    const faces = base.derived.bodyRepresentations[bodyId]!.topology!.faces;
    const extents = [
      before.max.x - before.min.x,
      before.max.y - before.min.y,
      before.max.z - before.min.z
    ];
    const axis = extents.indexOf(Math.max(...extents));
    const key = (['x', 'y', 'z'] as const)[axis]!;
    const end = faces.find(
      (face) =>
        face.geometry?.surfaceType === 'plane' &&
        (face.geometry.normal?.[key] ?? 0) > 0.99
    )!;
    expect(end).toBeDefined();
    const offset = 0.06 * extents[axis]!;
    const plan = planFaceOffset({
      document: base,
      bodyId,
      face: end,
      faceHash: end.hash,
      offset
    });
    expect(plan).not.toBeNull();
    const edited = new CommandManager(base).runTransaction('Offset', [
      plan!.command
    ]);
    deflections.length = 0;
    const derived = await adapter.syncDocument(edited);
    expect(derived.warnings).toEqual([]);

    const after = derived.bodyRepresentations[bodyId]!.bbox;
    const editedNominal = displayTessellationForExtents(
      after.max.x - after.min.x,
      after.max.y - after.min.y,
      after.max.z - after.min.z
    ).linearDeflection;
    // The body grew along its longest axis, so the nominal moved...
    expect(editedNominal).toBeGreaterThan(sourceNominal);
    // ...but the edited body was meshed at the held source value.
    expect(deflections.length).toBeGreaterThan(0);
    expect(deflections.at(-1)).toBe(sourceNominal);
  }, 60_000);
});

describe('held display deflections are pruned with the body', () => {
  it('drops the entry when the body leaves the document', async () => {
    const adapter = await createExactKernelAdapter();
    try {
      const manager = new CommandManager(
        createProjectDocument(
          'Deflection prune',
          toUserId('user_deflection_prune')
        )
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 50, height: 20, depth: 30 }
        })
      );
      const withBody = manager.document;
      await adapter.syncDocument(withBody);
      const held = (
        adapter as unknown as { heldDisplayDeflections: Map<string, number[]> }
      ).heldDisplayDeflections;
      expect(held.size).toBe(1);
      // A document without that body: the entry goes with it.
      await adapter.syncDocument(
        createProjectDocument(
          'Deflection prune',
          toUserId('user_deflection_prune')
        )
      );
      expect(held.size).toBe(0);
    } finally {
      adapter.dispose();
    }
  }, 60_000);
});

describe('the union gate meshes at the held deflection', () => {
  it('retains a projection measurement reuses after a small operand edit', async () => {
    const calls: { solid: number; linear: number }[] = [];
    wrapGroupedMeshing((underlying, ...args) => {
      calls.push({ solid: args[0], linear: args[1] });
      return underlying(...args);
    });
    const adapter = await createExactKernelAdapter();
    try {
      const manager = new CommandManager(
        createProjectDocument('Union hold', toUserId('user_union_hold'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Base',
          primitiveKind: 'box',
          dimensions: { width: 60, height: 10, depth: 40 }
        })
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Post',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 30, depth: 10 }
        })
      );
      const [baseId, postId] = manager.document.bodyOrder as [BodyId, BodyId];
      manager.execute(
        commandFactories.booleanBodies({
          name: 'Union',
          operation: 'union',
          targetBodyIds: [baseId, postId]
        })
      );
      const unionDoc = manager.document;
      const derived0 = await adapter.syncDocument(unionDoc);
      expect(derived0.warnings).toEqual([]);
      const unionBodyId = derived0.exportableBodyIds[0] as BodyId;
      const rep0 = derived0.bodyRepresentations[unionBodyId]!;
      const sourceNominal = displayTessellationForExtents(
        rep0.bbox.max.x - rep0.bbox.min.x,
        rep0.bbox.max.y - rep0.bbox.min.y,
        rep0.bbox.max.z - rep0.bbox.min.z
      ).linearDeflection;

      // Push the base's +X end out by 6 %: the union's extent grows, its
      // nominal deflection moves, the held one does not.
      const faces = rep0.topology!.faces;
      const end = faces.find(
        (face) =>
          face.geometry?.surfaceType === 'plane' &&
          (face.geometry.normal?.x ?? 0) > 0.99
      )!;
      const plan = planFaceOffset({
        document: { ...unionDoc, derived: derived0 },
        bodyId: unionBodyId,
        face: end,
        faceHash: end.hash,
        offset: 3.6
      });
      expect(plan).not.toBeNull();
      const edited = new CommandManager({
        ...unionDoc,
        derived: derived0
      }).runTransaction('Offset', [plan!.command]);
      calls.length = 0;
      const derived1 = await adapter.syncDocument(edited);
      expect(derived1.warnings).toEqual([]);
      const rep1 = derived1.bodyRepresentations[unionBodyId]!;
      const editedNominal = displayTessellationForExtents(
        rep1.bbox.max.x - rep1.bbox.min.x,
        rep1.bbox.max.y - rep1.bbox.min.y,
        rep1.bbox.max.z - rep1.bbox.min.z
      ).linearDeflection;
      expect(editedNominal).not.toBe(sourceNominal);
      // Every display tessellation of this sync used the held value, and the
      // union result was tessellated once: the gate's projection served
      // measurement instead of being discarded for a deflection mismatch.
      expect(calls.length).toBeGreaterThan(0);
      expect(new Set(calls.map((call) => call.linear))).toEqual(
        new Set([sourceNominal])
      );
      const perSolid = new Map<number, number>();
      for (const call of calls) {
        perSolid.set(call.solid, (perSolid.get(call.solid) ?? 0) + 1);
      }
      expect(Math.max(...perSolid.values())).toBe(1);
    } finally {
      vi.restoreAllMocks();
      adapter.dispose();
    }
  }, 90_000);
});

describe('an Extrude Add meshes its union gate at the held deflection', () => {
  it.each(['mm', 'm'] as const)(
    'retains a projection measurement reuses after a small distance edit (%s)',
    async (units) => {
      const mm = 1 / millimetresPerUnit(units);
      const calls: { solid: number; linear: number }[] = [];
      wrapGroupedMeshing((underlying, ...args) => {
        calls.push({ solid: args[0], linear: args[1] });
        return underlying(...args);
      });
      const adapter = await createExactKernelAdapter();
      try {
        // A 10 mm block with a 4 mm boss grown out of its top face.
        let document: ProjectDocument = {
          ...createProjectDocument('Boss hold', toUserId('user_boss_hold')),
          units
        };
        document = addPrimitiveFeature(document, {
          name: 'Base',
          primitiveKind: 'box',
          dimensions: { width: 10 * mm, height: 10 * mm, depth: 10 * mm }
        });
        const targetBodyId = getLatestBodyId(document)!;
        document = addSketchFeature(document, {
          name: 'Profile',
          plane: 'XY',
          offset: 8 * mm,
          object: {
            objectKind: 'rectangle',
            width: 4 * mm,
            height: 4 * mm,
            centerX: 5 * mm,
            centerY: 5 * mm
          }
        }).document;
        document = extrudeSketch(document, {
          name: 'Boss',
          sketchId: getLatestSketchId(document)!,
          distance: 10 * mm,
          operation: 'add',
          targetBodyId
        }).document;
        const derived0 = await adapter.syncDocument(document);
        expect(derived0.warnings).toEqual([]);
        const boss = listFeaturesInOrder(document).at(-1)!;
        const bodyId = boss.bodyId as BodyId;
        const rep0 = derived0.bodyRepresentations[bodyId]!;
        const held = displayTessellationForExtents(
          rep0.bbox.max.x - rep0.bbox.min.x,
          rep0.bbox.max.y - rep0.bbox.min.y,
          rep0.bbox.max.z - rep0.bbox.min.z,
          mm
        ).linearDeflection;

        // Grow the boss by 0.8 mm: the result's nominal chord moves, the
        // held one does not.
        const edited: ProjectDocument = {
          ...document,
          nodes: {
            ...document.nodes,
            [boss.id]: {
              ...boss,
              data: { ...boss.data, distance: 10.8 * mm }
            } as typeof boss
          }
        };
        calls.length = 0;
        const derived1 = await adapter.syncDocument(edited);
        expect(derived1.warnings).toEqual([]);
        const rep1 = derived1.bodyRepresentations[bodyId]!;
        expect(
          displayTessellationForExtents(
            rep1.bbox.max.x - rep1.bbox.min.x,
            rep1.bbox.max.y - rep1.bbox.min.y,
            rep1.bbox.max.z - rep1.bbox.min.z,
            mm
          ).linearDeflection
        ).not.toBe(held);
        // The gate meshed the result at the held chord, and measurement took
        // that mesh instead of tessellating the result again.
        expect(calls.length).toBeGreaterThan(0);
        expect(new Set(calls.map((call) => call.linear))).toEqual(
          new Set([held])
        );
        const perSolid = new Map<number, number>();
        for (const call of calls)
          perSolid.set(call.solid, (perSolid.get(call.solid) ?? 0) + 1);
        expect(Math.max(...perSolid.values())).toBe(1);
      } finally {
        vi.restoreAllMocks();
        adapter.dispose();
      }
    },
    90_000
  );
});

describe('a face drag meshes its frames at the drag tessellation', () => {
  it('commits the resting frame as a draft and keeps full quality for its refinement and the held value', async () => {
    const calls: { linear: number; angular: number }[] = [];
    const spy = wrapGroupedMeshing((underlying, ...args) => {
      calls.push({ linear: args[1], angular: args[2] ?? Number.NaN });
      return underlying(...args);
    });
    const adapter = await createExactKernelAdapter();
    try {
      const manager = new CommandManager(
        createProjectDocument('Drag mesh', toUserId('user_drag_mesh'))
      );
      manager.execute(
        commandFactories.addPrimitive({
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 50, height: 20, depth: 30 }
        })
      );
      const base: ProjectDocument = {
        ...manager.document,
        derived: await adapter.syncDocument(manager.document)
      };
      const bodyId = base.bodyOrder[0] as BodyId;
      const held = (
        adapter as unknown as { heldDisplayDeflections: Map<string, number[]> }
      ).heldDisplayDeflections;
      const sourceHeld = [...held.get(bodyId)!];
      const full = {
        linear: sourceHeld[0]!,
        angular: DISPLAY_ANGULAR_DEFLECTION
      };
      const coarse = previewDisplayTessellation({
        linearDeflection: full.linear,
        angularDeflection: full.angular
      });
      const top = base.derived.bodyRepresentations[
        bodyId
      ]!.topology!.faces.find(
        (face) => (face.geometry?.normal?.z ?? 0) > 0.99
      )!;
      const offsetBy = (offset: number) =>
        directEditBody(base, {
          name: 'Offset',
          targetBodyId: bodyId,
          operation: {
            kind: 'offset-face',
            faceHash: top.hash,
            ...(top.reference ? { faceReference: top.reference } : {}),
            sourceSurfaceType: 'plane',
            sourceArea: top.geometry!.area,
            sourceCenter: top.geometry!.center,
            sourceNormal: top.geometry!.normal!,
            offset
          }
        }).document;

      // Every drag frame, the first included, is meshed coarse, and none of
      // them lowers the completed display's held deflection.
      const resting = offsetBy(1.5);
      for (const document of [offsetBy(0.5), offsetBy(1), resting]) {
        calls.length = 0;
        const frame = await adapter.previewGeometry(document, {
          deferTopology: true
        });
        expect(frame.warnings).toEqual([]);
        expect(calls).toEqual([
          { linear: coarse.linearDeflection, angular: coarse.angularDeflection }
        ]);
        expect(held.get(bodyId)).toEqual(sourceHeld);
      }

      // At rest there is nothing to warm: the release commits this frame's
      // drag mesh as a draft display and refines it after acceptance.
      calls.length = 0;
      expect(await adapter.refineEditPreview?.(resting)).toBe(false);
      expect(calls).toEqual([]);

      // The commit is a complete sync drawn with the drag tessellation; the
      // held deflection stays the full-quality one its refinement uses.
      const committed = await adapter.syncDocument(resting);
      expect(committed.warnings).toEqual([]);
      expect(committed.bodyRepresentations[bodyId]!.displayQuality).toBe(
        'draft'
      );
      expect(calls).toEqual([
        { linear: coarse.linearDeflection, angular: coarse.angularDeflection }
      ]);
      expect(held.get(bodyId)).toEqual(sourceHeld);

      // The next complete sync draws it at full quality, as before.
      calls.length = 0;
      const refined = await adapter.syncDocument(resting);
      expect(refined.warnings).toEqual([]);
      expect(
        refined.bodyRepresentations[bodyId]!.displayQuality
      ).toBeUndefined();
      expect(calls).toEqual([full]);
    } finally {
      spy.mockRestore();
      adapter.dispose();
    }
  }, 60_000);
});
