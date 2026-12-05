import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CommandManager,
  commandFactories,
  replayCommands,
  type AnyCommand
} from '@openzcad/command-system';
import {
  assertDocumentContentSchema,
  createFeatureOnlyIds,
  createProjectDocument,
  listFeaturesInOrder,
  normalizeDocument,
  REFERENCE_ALIGN_SCHEMA_VERSION
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  PROJECT_DOCUMENT_SCHEMA_VERSION,
  requireExactBody,
  toUserId,
  type BodyId,
  type DerivedState,
  type FeatureId,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import {
  datumFeatureRef,
  edgeRef,
  faceRef
} from '../apps/web/src/lib/inPlace/datumPicks';
import type { RefPick } from '../apps/web/src/lib/inPlace/datums';
import {
  ALIGN_LINKED,
  faceAlignSpec
} from '../apps/web/src/lib/inPlace/faceAlign';
import { referenceAlignCommand } from '../apps/web/src/lib/inPlace/referenceAlign';
import type {
  InPlaceContext,
  InPlaceSlots
} from '../apps/web/src/lib/inPlace/tools';
import {
  box,
  cornerBox,
  edgeBetween,
  extrudedBlock,
  faceFacing,
  type Block
} from './support/m10-blocks';

/**
 * M10 (schema v168): Align by references in the exact kernel, through the
 * shipping command: Align with Placement "Follows picks" builds the request
 * from two picks (made by the workspace's own datum pick functions), and
 * `referenceAlignCommand` adds a datum for each face, edge or corner and the
 * Move that aligns by them, in one step. Every expected box is worked out
 * by hand for the cube, never computed with the kernel's or the app's own
 * transform.
 *
 * The target is a 4 × 3 × 2 block at the origin; the moving body a unit
 * cube at x ∈ [10, 11], both drawn as sketches and extruded, so an upstream
 * edit moves or removes what was picked.
 */
describe('Align by references (M10, schema v168)', { timeout: 180_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  });
  afterAll(() => adapter.dispose());

  const user = toUserId('user_m10_reference_align');

  async function build(document: ProjectDocument): Promise<DerivedState> {
    const derived = await adapter.syncDocument(document);
    expect(derived.warnings).toEqual([]);
    return derived;
  }

  function scene() {
    const manager = new CommandManager(createProjectDocument('Align', user));
    const target = extrudedBlock(manager, 'Block', [0, 0, 4, 3], 2);
    const cube = extrudedBlock(manager, 'Cube', [10, 0, 11, 1], 1);
    return { manager, target, cube };
  }

  const at = (document: ProjectDocument, derived: DerivedState) => ({
    ...document,
    derived
  });

  const refused = (pick: RefPick | { reason: string }): RefPick => {
    if ('reason' in pick) throw new Error(pick.reason);
    return pick;
  };

  /** A flat face's pick, as a click on it gives Align by references. */
  function facePick(
    document: ProjectDocument,
    derived: DerivedState,
    bodyId: BodyId,
    normal: Vector3
  ): RefPick {
    const face = faceFacing(derived, bodyId, normal);
    return refused(
      faceRef(
        at(document, derived),
        { kind: 'face', bodyId, hash: face.hash },
        ['plane', 'edge', 'point', 'datum-axis']
      )
    );
  }

  /** A straight edge clicked at its middle, or a corner clicked on. */
  function edgePick(
    document: ProjectDocument,
    derived: DerivedState,
    bodyId: BodyId,
    a: Vector3,
    b: Vector3,
    click: Vector3,
    kinds: RefPick['kind'][]
  ): RefPick {
    const edge = edgeBetween(derived, bodyId, a, b);
    return refused(
      edgeRef(
        at(document, derived),
        { kind: 'edge', bodyId, hash: edge.hash },
        click,
        kinds,
        0
      )
    );
  }

  const slots = (refs: RefPick[]): InPlaceSlots => ({
    profiles: [],
    axis: null,
    path: [],
    guide: [],
    faces: [],
    bodies: [],
    plane: null,
    edges: [],
    refs,
    image: null
  });

  /** What Done commits for Align (Follows picks) with these picks. */
  function alignCommand(
    refs: RefPick[],
    { flip = false, offset = 0 }: { flip?: boolean; offset?: number } = {}
  ): AnyCommand {
    const options = {
      placement: ALIGN_LINKED,
      flip: flip ? 'yes' : 'no'
    };
    const ctx = {} as InPlaceContext;
    expect(faceAlignSpec.ready(slots(refs), options, ctx)).toBe(true);
    const request = faceAlignSpec.request(
      slots(refs),
      { offset },
      options,
      ctx,
      { offset }
    );
    if (request?.tool !== 'transform' || !request.referenceAlign)
      throw new Error('Align made no reference request.');
    expect(request.translation).toEqual({ x: 0, y: 0, z: 0 });
    // As App numbers them against the document; these scenes add one Align
    // at a time, so each base name is free.
    return referenceAlignCommand(
      request.targetBodyId,
      request.referenceAlign,
      'Align',
      (base) => base
    );
  }

  const PLUS_X = { x: 1, y: 0, z: 0 };
  const MINUS_Z = { x: 0, y: 0, z: -1 };
  const PLUS_Z = { x: 0, y: 0, z: 1 };

  async function faceOnTop(
    options: { flip?: boolean; offset?: number } = {}
  ): Promise<{ manager: CommandManager; target: Block; cube: Block }> {
    const { manager, target, cube } = scene();
    const derived = await build(manager.document);
    const refs = [
      facePick(manager.document, derived, cube.bodyId, PLUS_X),
      facePick(manager.document, derived, target.bodyId, PLUS_Z)
    ];
    manager.execute(alignCommand(refs, options));
    return { manager, target, cube };
  }

  it('puts a face on a face, coplanar and opposed, in one step', async () => {
    const { manager, target, cube } = scene();
    const before = await build(manager.document);
    const steps = manager.document.featureOrder.length;
    const refs = [
      facePick(manager.document, before, cube.bodyId, PLUS_X),
      facePick(manager.document, before, target.bodyId, PLUS_Z)
    ];
    manager.execute(alignCommand(refs));
    // Two datum planes and the Move, as one step.
    const added = listFeaturesInOrder(manager.document).slice(steps);
    expect(added.map((feature) => feature.data.featureKind)).toEqual([
      'datum-plane',
      'datum-plane',
      'transform'
    ]);
    const move = added[2]!.data;
    expect(move).toMatchObject({
      featureKind: 'transform',
      targetBodyId: cube.bodyId,
      referenceAlign: {
        kind: 'plane',
        moving: { type: 'datum', datumFeatureId: added[0]!.featureId },
        target: { type: 'datum', datumFeatureId: added[1]!.featureId }
      }
    });

    const derived = await build(manager.document);
    // The moving datum stands on the cube's +X face centroid, (11, ½, ½).
    expect(derived.datumFrames?.[added[0]!.featureId]).toMatchObject({
      origin: { x: 11, y: 0.5, z: 0.5 },
      normal: PLUS_X
    });
    // +X turns onto −Z: 90° about +Y through (11, ½, ½), so (x, z) goes to
    // (11 + (z − ½), ½ − (x − 11)), then up 1.5 onto the block's top.
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10.5, 0, 2], [11.5, 1, 3])
    );
    // The aligned face lies on the target face, facing it.
    const aligned = faceFacing(derived, cube.bodyId, MINUS_Z).geometry!;
    expect(aligned.centroid?.z ?? aligned.center.z).toBeCloseTo(2, 9);
    expect(aligned.normal!.z).toBeCloseTo(-1, 12);
    expect(
      requireExactBody(derived.bodyRepresentations[cube.bodyId]!).volume
    ).toBeCloseTo(1, 9);
    expect(cornerBox(derived, target.bodyId)).toEqual(
      box([0, 0, 0], [4, 3, 2])
    );

    // One Undo takes the Move and both datums back.
    manager.undo();
    expect(manager.document.featureOrder).toHaveLength(steps);
    expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
      box([10, 0, 0], [11, 1, 1])
    );
    manager.redo();
    expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
      box([10.5, 0, 2], [11.5, 1, 3])
    );
  });

  it('flips the face to point the same way, with a gap out of the target', async () => {
    const { manager, cube } = await faceOnTop({ flip: true, offset: 0.5 });
    const derived = await build(manager.document);
    // +X turns onto +Z (90° about −Y), and the face stands 0.5 above the top.
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10.5, 0, 1.5], [11.5, 1, 2.5])
    );
    const aligned = faceFacing(derived, cube.bodyId, PLUS_Z).geometry!;
    expect(aligned.centroid?.z ?? aligned.center.z).toBeCloseTo(2.5, 9);
  });

  it('follows an upstream edit to either body, and replays', async () => {
    const { manager, target, cube } = await faceOnTop();
    // The block grows to 5 tall: its top moves up, and the cube with it.
    manager.execute(
      commandFactories.updateFeature({
        featureId: target.extrudeId,
        data: { featureKind: 'extrude', distance: 5 }
      })
    );
    expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
      box([10.5, 0, 5], [11.5, 1, 6])
    );
    // The cube grows to 2 tall: its +X face is 2 high, centred at z = 1, so
    // it turns about (11, ½, 1) and lands 2 wide across x ∈ [10, 12].
    manager.execute(
      commandFactories.updateFeature({
        featureId: cube.extrudeId,
        data: { featureKind: 'extrude', distance: 2 }
      })
    );
    const expected = box([10, 0, 5], [12, 1, 6]);
    expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
      expected
    );

    const saved = normalizeDocument(
      JSON.parse(JSON.stringify(manager.document)) as ProjectDocument
    );
    assertDocumentContentSchema(saved);
    expect(saved.schemaVersion).toBe(PROJECT_DOCUMENT_SCHEMA_VERSION);
    const replayed = replayCommands(
      createProjectDocument('Align', user),
      manager.document.commandLog
    );
    const fresh = await createExactKernelAdapter();
    try {
      for (const reopened of [saved, replayed]) {
        const derived = await fresh.syncDocument(reopened);
        expect(derived.warnings).toEqual([]);
        expect(cornerBox(derived, cube.bodyId)).toEqual(expected);
      }
    } finally {
      fresh.dispose();
    }
  });

  // The cube's top edge along +Y at x = 11, and the block's top back edge
  // along +X at y = 3.
  const CUBE_EDGE: [Vector3, Vector3] = [
    { x: 11, y: 0, z: 1 },
    { x: 11, y: 1, z: 1 }
  ];
  const BLOCK_EDGE: [Vector3, Vector3] = [
    { x: 0, y: 3, z: 2 },
    { x: 4, y: 3, z: 2 }
  ];

  async function edgeOnEdge(flip: boolean) {
    const { manager, target, cube } = scene();
    const derived = await build(manager.document);
    const refs = [
      edgePick(
        manager.document,
        derived,
        cube.bodyId,
        ...CUBE_EDGE,
        {
          x: 11,
          y: 0.5,
          z: 1
        },
        ['plane', 'edge', 'point', 'datum-axis']
      ),
      edgePick(
        manager.document,
        derived,
        target.bodyId,
        ...BLOCK_EDGE,
        {
          x: 2,
          y: 3,
          z: 2
        },
        ['edge', 'datum-axis']
      )
    ];
    expect(refs.map((ref) => ref.kind)).toEqual(['edge', 'edge']);
    manager.execute(alignCommand(refs, { flip }));
    return { manager, target, cube };
  }

  it('lines an edge up with an edge, collinear, either way round', async () => {
    const { manager, cube } = await edgeOnEdge(false);
    const derived = await build(manager.document);
    // +Y turns onto +X (90° about −Z through (11, 0, 1)): (x, y) goes to
    // (11 + y, 11 − x), then square to the target line by (0, 3, 1).
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([11, 3, 1], [12, 4, 2])
    );
    // The picked edge now runs along the block's edge line, y = 3, z = 2.
    edgeBetween(
      derived,
      cube.bodyId,
      { x: 11, y: 3, z: 2 },
      { x: 12, y: 3, z: 2 }
    );

    const flipped = await edgeOnEdge(true);
    const other = await build(flipped.manager.document);
    // The other way round: +Y onto −X, 90° about +Z.
    expect(cornerBox(other, flipped.cube.bodyId)).toEqual(
      box([10, 2, 1], [11, 3, 2])
    );
    edgeBetween(
      other,
      flipped.cube.bodyId,
      { x: 10, y: 3, z: 2 },
      { x: 11, y: 3, z: 2 }
    );
  });

  it('brings a corner onto a corner', async () => {
    const { manager, target, cube } = scene();
    const derived = await build(manager.document);
    const refs = [
      // Clicked at its end: the corner (11, 1, 1).
      edgePick(
        manager.document,
        derived,
        cube.bodyId,
        ...CUBE_EDGE,
        {
          x: 11,
          y: 0.999,
          z: 1
        },
        ['plane', 'edge', 'point', 'datum-axis']
      ),
      edgePick(
        manager.document,
        derived,
        target.bodyId,
        ...BLOCK_EDGE,
        {
          x: 3.999,
          y: 3,
          z: 2
        },
        ['point']
      )
    ];
    expect(refs.map((ref) => ref.kind)).toEqual(['point', 'point']);
    manager.execute(alignCommand(refs));
    const placed = await build(manager.document);
    // (11, 1, 1) onto (4, 3, 2): the cube moves by (−7, 2, 1), unturned.
    expect(cornerBox(placed, cube.bodyId)).toEqual(box([3, 2, 1], [4, 3, 2]));
    expect(
      listFeaturesInOrder(manager.document)
        .slice(-3)
        .map((feature) => feature.data.featureKind)
    ).toEqual(['datum-point', 'datum-point', 'transform']);
  });

  it('takes a datum plane, axis or point as the target as it is', async () => {
    const { manager, cube } = scene();
    const plane = createFeatureOnlyIds();
    const axis = createFeatureOnlyIds();
    const point = createFeatureOnlyIds();
    manager.execute(
      commandFactories.addDatumPlane({
        name: 'Shelf',
        definition: {
          kind: 'offset',
          source: { type: 'canonical', plane: 'XY', offset: 0 },
          offset: 7
        },
        ids: plane
      })
    );
    manager.execute(
      commandFactories.addDatumAxis({
        name: 'Rail',
        definition: {
          kind: 'two-point',
          points: [
            { type: 'point', point: { x: 0, y: 0, z: -4 } },
            { type: 'point', point: { x: 0, y: 5, z: -4 } }
          ]
        },
        ids: axis
      })
    );
    manager.execute(
      commandFactories.addDatumPoint({
        name: 'Spot',
        definition: {
          kind: 'offset',
          from: { type: 'point', point: { x: 20, y: 0, z: 0 } },
          offset: { x: 0, y: 0, z: 0 }
        },
        ids: point
      })
    );
    const derived = await build(manager.document);
    const document = at(manager.document, derived);
    const cases: {
      refs: RefPick[];
      added: string[];
      expected: ReturnType<typeof box>;
    }[] = [
      {
        // +X face onto the shelf at z = 7, facing it: z ∈ [7, 8].
        refs: [
          facePick(manager.document, derived, cube.bodyId, PLUS_X),
          refused(datumFeatureRef(document, plane.featureId))
        ],
        added: ['datum-plane', 'transform'],
        expected: box([10.5, 0, 7], [11.5, 1, 8])
      },
      {
        // The +Y edge at x = 11, z = 1 onto the rail x = 0, z = −4 (+Y):
        // no turn, moved square to the rail by (−11, 0, −5).
        refs: [
          edgePick(
            manager.document,
            derived,
            cube.bodyId,
            ...CUBE_EDGE,
            {
              x: 11,
              y: 0.5,
              z: 1
            },
            ['plane', 'edge', 'point', 'datum-axis']
          ),
          refused(datumFeatureRef(document, axis.featureId))
        ],
        added: ['datum-axis', 'transform'],
        expected: box([-1, 0, -5], [0, 1, -4])
      },
      {
        // The corner (11, 1, 1) onto the point (20, 0, 0).
        refs: [
          edgePick(
            manager.document,
            derived,
            cube.bodyId,
            ...CUBE_EDGE,
            {
              x: 11,
              y: 0.999,
              z: 1
            },
            ['plane', 'edge', 'point', 'datum-axis']
          ),
          refused(datumFeatureRef(document, point.featureId))
        ],
        added: ['datum-point', 'transform'],
        expected: box([19, -1, -1], [20, 0, 0])
      }
    ];
    for (const { refs, added, expected } of cases) {
      const steps = manager.document.featureOrder.length;
      manager.execute(alignCommand(refs));
      expect(
        listFeaturesInOrder(manager.document)
          .slice(steps)
          .map((feature) => feature.data.featureKind)
      ).toEqual(added);
      expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
        expected
      );
      manager.undo();
    }
  });

  function expectUnmoved(derived: DerivedState, cube: Block) {
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10, 0, 0], [11, 1, 1])
    );
  }

  it('refuses by name when the moving face goes, and never rebinds', async () => {
    const { manager, cube } = await faceOnTop();
    // The cube's right side (x = 11) becomes an arc: its flat +X face is gone.
    manager.execute(
      commandFactories.updateSketchObject({
        sketchId: cube.sketchId,
        objectId: cube.lineIds[1]!,
        data: {
          objectKind: 'arc',
          centerX: 11,
          centerY: 0.5,
          radius: 0.5,
          startAngleDeg: -90,
          endAngleDeg: 90
        }
      })
    );
    const derived = await adapter.syncDocument(manager.document);
    const warnings = derived.warnings.join('\n');
    expect(warnings).toMatch(/Datum plane "Align from 1"/);
    expect(warnings).toMatch(
      /Move "Align" cannot align by datum plane "Align from 1" because it is unavailable/
    );
    // Nothing stands in for the lost face: the body is where its own
    // features left it, not aligned by any other face.
    const placed = cornerBox(derived, cube.bodyId);
    expect(placed.min).toEqual({ x: 10, y: 0, z: 0 });
    expect(placed.max.z).toBe(1);
    manager.undo();
    expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
      box([10.5, 0, 2], [11.5, 1, 3])
    );
  });

  it('refuses by name when the target edge goes', async () => {
    const { manager, target, cube } = await edgeOnEdge(false);
    // The block's back side (y = 3) becomes an arc: its top edge is gone.
    manager.execute(
      commandFactories.updateSketchObject({
        sketchId: target.sketchId,
        objectId: target.lineIds[2]!,
        data: {
          objectKind: 'arc',
          centerX: 2,
          centerY: 3,
          radius: 2,
          startAngleDeg: 0,
          endAngleDeg: 180
        }
      })
    );
    const derived = await adapter.syncDocument(manager.document);
    const warnings = derived.warnings.join('\n');
    expect(warnings).toMatch(
      /Datum axis "Align to 1" cannot run along an edge of source feature "Block"/
    );
    expect(warnings).toMatch(
      /Move "Align" cannot use datum axis "Align to 1" because it is unavailable/
    );
    expectUnmoved(derived, cube);
  });

  it('lands against the face as it faces now after an upstream turn', async () => {
    const { manager, target, cube } = await faceOnTop();
    // Turn the block half a turn about X through its top's centre, ahead of
    // the Align: the picked top still sits at z = 2 but faces down, with the
    // block above it in z ∈ [2, 4].
    manager.execute(
      commandFactories.transformBody({
        name: 'Flip the block',
        targetBodyId: target.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 180, y: 0, z: 0 },
        pivot: { x: 2, y: 1.5, z: 2 }
      })
    );
    const flip = listFeaturesInOrder(manager.document).at(-1)!.featureId;
    const blockAt = listFeaturesInOrder(manager.document).findIndex(
      (feature) => feature.featureId === target.extrudeId
    );
    manager.execute(
      commandFactories.moveFeature({ featureId: flip, toIndex: blockAt + 1 })
    );
    const derived = await build(manager.document);
    expect(cornerBox(derived, target.bodyId)).toEqual(
      box([0, 0, 2], [4, 3, 4])
    );
    // Face to face with the face's outward side: the cube's +X face turns
    // up to +Z and lands under the block at z = 2, not inside it.
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10.5, 0, 1], [11.5, 1, 2])
    );
    const aligned = faceFacing(derived, cube.bodyId, PLUS_Z).geometry!;
    expect(aligned.centroid?.z ?? aligned.center.z).toBeCloseTo(2, 9);

    // A step on the block between its datum and the Align (a scale of 1)
    // changes nothing: the datum keeps the outward side read where it
    // resolved, and the cube stays under the block.
    manager.execute(
      commandFactories.transformBody({
        name: 'Keep size',
        targetBodyId: target.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: 1
      })
    );
    const steps = listFeaturesInOrder(manager.document);
    manager.execute(
      commandFactories.moveFeature({
        featureId: steps.at(-1)!.featureId,
        toIndex: steps.findIndex((feature) => feature.name === 'Align')
      })
    );
    expect(
      listFeaturesInOrder(manager.document)
        .slice(-3)
        .map((feature) => feature.name)
    ).toEqual(['Align to 1', 'Keep size', 'Align']);
    expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
      box([10.5, 0, 1], [11.5, 1, 2])
    );
  });

  it('refuses by name when a step between the moving datum and the Align moves the body', async () => {
    const { manager, cube } = await faceOnTop();
    manager.execute(
      commandFactories.transformBody({
        name: 'Nudge',
        targetBodyId: cube.bodyId,
        translation: { x: 1, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 }
      })
    );
    const ordered = listFeaturesInOrder(manager.document);
    const nudge = ordered.at(-1)!.featureId;
    const alignAt = ordered.findIndex((feature) => feature.name === 'Align');
    // Between "Align from 1" and the Align: every reference still comes
    // first, so the reorder is allowed, but the datum read the cube where it
    // stood before the nudge.
    manager.execute(
      commandFactories.moveFeature({ featureId: nudge, toIndex: alignAt })
    );
    expect(
      listFeaturesInOrder(manager.document)
        .slice(-4)
        .map((feature) => feature.name)
    ).toEqual(['Align from 1', 'Align to 1', 'Nudge', 'Align']);
    const derived = await adapter.syncDocument(manager.document);
    expect(derived.warnings.join('\n')).toMatch(
      /Move "Align" cannot align by "Align from 1": "Nudge" changes the body after that datum reads it/
    );
    // Not placed by the stale datum: only the nudge applies.
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([11, 0, 0], [12, 1, 1])
    );
  });

  it('still aligns when the step between failed and left the body as it was', async () => {
    const { manager, cube } = await faceOnTop();
    manager.execute(
      commandFactories.setParameter({ name: 'k', expression: '1' })
    );
    manager.execute(
      commandFactories.transformBody({
        name: 'Grow',
        targetBodyId: cube.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 0, y: 0, z: 0 },
        scale: 'k'
      })
    );
    const ordered = listFeaturesInOrder(manager.document);
    const grow = ordered.at(-1)!.featureId;
    const alignAt = ordered.findIndex((feature) => feature.name === 'Align');
    manager.execute(
      commandFactories.moveFeature({ featureId: grow, toIndex: alignAt })
    );
    // A scale of 0 is refused by the build, which passes the cube through
    // unchanged: the moving datum still stands on it, so the Align stands.
    manager.execute(
      commandFactories.setParameter({ name: 'k', expression: '0' })
    );
    const derived = await adapter.syncDocument(manager.document);
    const warnings = derived.warnings.join('\n');
    expect(warnings).toMatch(/Grow/);
    expect(warnings).not.toMatch(/Move "Align" cannot align/);
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10.5, 0, 2], [11.5, 1, 3])
    );
  });

  async function shelfOnBlockTop(reverseNormal: boolean) {
    const { manager, target, cube } = scene();
    const derived = await build(manager.document);
    const top = facePick(manager.document, derived, target.bodyId, PLUS_Z);
    if (top.kind !== 'plane') throw new Error('No plane.');
    const shelf = createFeatureOnlyIds();
    manager.execute(
      commandFactories.addDatumPlane({
        name: 'Shelf',
        definition: {
          kind: 'offset',
          source: top.source,
          offset: 0,
          ...(reverseNormal ? { reverseNormal: true as const } : {})
        },
        ids: shelf
      })
    );
    return { manager, target, cube, shelf: shelf.featureId };
  }

  async function alignToShelf(
    manager: CommandManager,
    cube: Block,
    shelf: FeatureId,
    offset: number
  ) {
    const derived = await build(manager.document);
    manager.execute(
      alignCommand(
        [
          facePick(manager.document, derived, cube.bodyId, PLUS_X),
          refused(datumFeatureRef(at(manager.document, derived), shelf))
        ],
        { offset }
      )
    );
    return build(manager.document);
  }

  it('honours a face datum’s reversed normal as its side', async () => {
    const { manager, cube, shelf } = await shelfOnBlockTop(true);
    const derived = await alignToShelf(manager, cube, shelf, 0.5);
    // The shelf faces down, so the cube's face turns up against it and the
    // gap opens downwards: the face stands at z = 1.5.
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10.5, 0, 0.5], [11.5, 1, 1.5])
    );
  });

  it('reads an existing face datum where it resolved, not after a later turn', async () => {
    const { manager, target, cube, shelf } = await shelfOnBlockTop(false);
    // The block turns over after the shelf resolved on its top.
    manager.execute(
      commandFactories.transformBody({
        name: 'Flip the block',
        targetBodyId: target.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        rotationDeg: { x: 180, y: 0, z: 0 },
        pivot: { x: 2, y: 1.5, z: 2 }
      })
    );
    const derived = await alignToShelf(manager, cube, shelf, 0);
    // The shelf still stands at z = 2 facing up, as it resolved: the cube
    // lands on it as it would have before the turn.
    expect(cornerBox(derived, cube.bodyId)).toEqual(
      box([10.5, 0, 2], [11.5, 1, 3])
    );
  });

  it('takes a click near a target edge’s end as the edge', async () => {
    const { manager, target } = scene();
    const derived = await build(manager.document);
    const pick = edgePick(
      manager.document,
      derived,
      target.bodyId,
      ...BLOCK_EDGE,
      { x: 3.95, y: 3, z: 2 },
      ['edge', 'datum-axis']
    );
    expect(pick.kind).toBe('edge');
  });

  describe('stored form', () => {
    async function aligned() {
      const { manager, cube, target } = await faceOnTop();
      const move = listFeaturesInOrder(manager.document).at(-1)!;
      if (move.data.featureKind !== 'transform') throw new Error('No Move.');
      const [from, to] = listFeaturesInOrder(manager.document)
        .slice(-3, -1)
        .map((feature) => feature.featureId);
      return {
        manager,
        cube,
        blockId: target.bodyId,
        move,
        from: from!,
        to: to!
      };
    }

    // The schema before Align by references.
    const OLDER = REFERENCE_ALIGN_SCHEMA_VERSION - 1;

    it('is refused in a document that declares v167 or older', async () => {
      const { manager } = await aligned();
      expect(() =>
        assertDocumentContentSchema({
          ...manager.document,
          schemaVersion: OLDER
        } as unknown as ProjectDocument)
      ).toThrow(/Align by references/);
      const fresh = new CommandManager({
        ...createProjectDocument('Old', user),
        schemaVersion: OLDER
      } as unknown as ProjectDocument);
      const block = extrudedBlock(fresh, 'Cube', [0, 0, 1, 1], 1);
      const plane = createFeatureOnlyIds();
      fresh.execute(
        commandFactories.addDatumPlane({
          name: 'P',
          definition: {
            kind: 'offset',
            source: { type: 'canonical', plane: 'XY', offset: 0 },
            offset: 1
          },
          ids: plane
        })
      );
      const other = createFeatureOnlyIds();
      fresh.execute(
        commandFactories.addDatumPlane({
          name: 'Q',
          definition: {
            kind: 'offset',
            source: { type: 'canonical', plane: 'XY', offset: 0 },
            offset: 3
          },
          ids: other
        })
      );
      expect(() =>
        fresh.execute(
          commandFactories.transformBody({
            name: 'Align',
            targetBodyId: block.bodyId,
            translation: { x: 0, y: 0, z: 0 },
            referenceAlign: {
              kind: 'plane',
              moving: { type: 'datum', datumFeatureId: plane.featureId },
              target: { type: 'datum', datumFeatureId: other.featureId }
            }
          })
        )
      ).toThrow(/Align by references/);
    });

    it('names two different earlier datums of its own kind, nothing else', async () => {
      const { manager, cube, blockId, move, from, to } = await aligned();
      // A second datum on the cube's own +X face.
      const fromFeature = listFeaturesInOrder(manager.document).find(
        (feature) => feature.featureId === from
      )!;
      if (fromFeature.data.featureKind !== 'datum-plane')
        throw new Error('No moving datum.');
      const again = createFeatureOnlyIds();
      manager.execute(
        commandFactories.addDatumPlane({
          name: 'Again',
          definition: fromFeature.data.definition,
          ids: again
        })
      );
      const from2 = again.featureId;
      const attempt = (referenceAlign: unknown, featureId?: FeatureId) => () =>
        manager.execute(
          featureId
            ? commandFactories.updateFeature({
                featureId,
                data: { featureKind: 'transform', referenceAlign } as never
              })
            : commandFactories.transformBody({
                name: 'Again',
                targetBodyId: cube.bodyId,
                translation: { x: 0, y: 0, z: 0 },
                referenceAlign: referenceAlign as never
              })
        );
      const plane = (id: FeatureId) => ({ type: 'datum', datumFeatureId: id });
      expect(
        attempt({ kind: 'plane', moving: plane(from), target: plane(from) })
      ).toThrow(/two different datums/);
      expect(
        attempt({
          kind: 'axis',
          moving: { type: 'datum-axis', datumFeatureId: from },
          target: { type: 'datum-axis', datumFeatureId: to }
        })
      ).toThrow(/datum axis/i);
      expect(
        attempt({
          kind: 'plane',
          moving: plane(from),
          target: plane(to),
          offset: Number.POSITIVE_INFINITY
        })
      ).toThrow(/finite/);
      expect(
        attempt({
          kind: 'plane',
          moving: plane(from),
          target: plane(to),
          pivot: 1
        })
      ).toThrow(/carries only/);
      expect(
        attempt({ kind: 'line', moving: plane(from), target: plane(to) })
      ).toThrow(/two planes, two axes or two points/);
      // A Move cannot align by datums that come after it.
      const late = createFeatureOnlyIds();
      manager.execute(
        commandFactories.addDatumPlane({
          name: 'Late',
          definition: {
            kind: 'offset',
            source: { type: 'canonical', plane: 'XY', offset: 0 },
            offset: 9
          },
          ids: late
        })
      );
      expect(
        attempt(
          { kind: 'plane', moving: plane(from), target: plane(late.featureId) },
          move.featureId
        )
      ).toThrow(/comes later in history/);
      // Retargeted to another body, the Align would carry it by datums on
      // the cube: refused.
      expect(() =>
        manager.execute(
          commandFactories.updateFeature({
            featureId: move.featureId,
            data: { featureKind: 'transform', targetBodyId: blockId }
          })
        )
      ).toThrow(/first datum is built on/);
      // Nor may the target lie on the moved body.
      expect(
        attempt({ kind: 'plane', moving: plane(from), target: plane(from2) })
      ).toThrow(/cannot be on the body it moves/);
      // Deleting a datum the Align reads is refused by name.
      expect(() =>
        manager.execute(commandFactories.deleteFeature({ featureId: to }))
      ).toThrow(/Align/);
      // An edit of the flip and the gap keeps the datums and re-solves.
      manager.execute(
        commandFactories.updateFeature({
          featureId: move.featureId,
          data: {
            featureKind: 'transform',
            referenceAlign: {
              kind: 'plane',
              moving: plane(from),
              target: plane(to),
              flip: true,
              offset: 0.5
            }
          } as never
        })
      );
      expect(cornerBox(await build(manager.document), cube.bodyId)).toEqual(
        box([10.5, 0, 1.5], [11.5, 1, 2.5])
      );
      // Stamps are one transform repeated; an Align places one body.
      expect(() =>
        manager.execute(
          commandFactories.transformBody({
            name: 'Stamped',
            targetBodyId: cube.bodyId,
            translation: { x: 0, y: 0, z: 0 },
            copy: true,
            stamps: 3,
            referenceAlign: {
              kind: 'plane',
              moving: plane(from) as never,
              target: plane(to) as never
            }
          })
        )
      ).toThrow(/one copy/);
    });
  });
});
