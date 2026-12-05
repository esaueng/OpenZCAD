import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  findFeature,
  listFeaturesInOrder,
  transformBody,
  updateFeature
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type EdgeTopology,
  type FeatureData,
  type FeatureId,
  type ProjectDocument
} from '@openzcad/shared';
import { transformMatrix } from '../packages/kernel-adapter/src/exact-math';
import {
  carriedSelectionCommands,
  topologyReferenceRepairCommand
} from '../apps/web/src/lib/topologyReferenceRepairs';
import type { EdgeSelectionMemory } from '../packages/kernel-adapter/src/exact-edge-selection-transport';

/**
 * #2274: a rigid Move upstream of a hash-only chamfer pick lost it. The pick
 * was hash-only because the twin-bore Subtract published no edge names
 * (#2282); its hash fingerprints the edge where it sat, and the hash-only
 * carry allowed only dimension edits, so translating or turning the part
 * refused the chamfer with `reference_missing`.
 *
 * A Move's new placement says exactly where every edge went. The carry now
 * follows a hash-only pick across it when the whole input moved with the
 * Move and exactly one edge is the picked edge's image, and refuses as
 * before otherwise.
 */

const user = toUserId('user_rigid_move_edge_carry');
const WIDTH = 60;
const HEIGHT = 44;
const DEPTH = 26;
const NEAR = 2;
const FAR = 5;

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => adapter.dispose());

/** An edit's validation build: the only build that may propose a carry. */
const validate = (document: ProjectDocument) =>
  adapter.syncDocument(document, undefined, undefined, undefined, {
    proposeCarry: true
  });

interface Part {
  document: ProjectDocument;
  bodyId: BodyId;
  moveId: FeatureId;
}

/**
 * The issue's part: a 60 × 44 × 26 box with through-bores of Ø7.5 and
 * Ø10.25 at (16, 13) and (44, 27), cut in one Subtract, then an identity
 * Move. `notch` cuts a stationary corner notch after the Move.
 */
function twinBorePart(notch = false): Part {
  let document = addPrimitiveFeature(
    createProjectDocument('Twin-bore block', user),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: WIDTH, height: HEIGHT, depth: DEPTH }
    }
  );
  const boxId = document.bodyOrder.at(-1)!;
  const bores: BodyId[] = [];
  for (const [x, y, radius] of [
    [16, 13, 3.75],
    [44, 27, 5.125]
  ] as const) {
    document = addPrimitiveFeature(document, {
      name: 'Bore',
      primitiveKind: 'cylinder',
      dimensions: { radius, height: DEPTH + 10 }
    });
    const placed = transformBody(document, {
      name: 'Place',
      targetBodyId: document.bodyOrder.at(-1)!,
      translation: { x, y, z: -5 }
    });
    document = placed.document;
    bores.push(placed.bodyId);
  }
  const cut = booleanBodies(document, {
    name: 'Drill',
    operation: 'subtract',
    targetBodyIds: [boxId, ...bores]
  });
  const moved = transformBody(cut.document, {
    name: 'Move',
    targetBodyId: cut.bodyId,
    translation: { x: 0, y: 0, z: 0 }
  });
  document = moved.document;
  const moveId = listFeaturesInOrder(document).find(
    (feature) => feature.name === 'Move'
  )!.featureId;
  let bodyId = moved.bodyId;
  if (notch) {
    document = addPrimitiveFeature(document, {
      name: 'Notch',
      primitiveKind: 'box',
      dimensions: { width: 6, height: 6, depth: 6 }
    });
    const notchId = document.bodyOrder.at(-1)!;
    const notched = booleanBodies(document, {
      name: 'Notch',
      operation: 'subtract',
      targetBodyIds: [bodyId, notchId]
    });
    document = notched.document;
    bodyId = notched.bodyId;
  }
  return { document, bodyId, moveId };
}

function edgesOf(derived: DerivedState, bodyId: BodyId): EdgeTopology[] {
  return derived.bodyRepresentations[bodyId]!.topology!.edges;
}

/** The top-right edge: in Y at x = 60, z = 26 on the unmoved part. */
function topRight(edges: readonly EdgeTopology[]): EdgeTopology {
  const matches = edges.filter((edge) => {
    const points = Array.from(edge.points as ArrayLike<number>);
    return (
      edge.curve?.type === 'LINE' &&
      points.every((value, index) =>
        index % 3 === 0
          ? Math.abs(value - WIDTH) < 1e-6
          : index % 3 === 2
            ? Math.abs(value - DEPTH) < 1e-6
            : true
      )
    );
  });
  expect(matches).toHaveLength(1);
  return matches[0]!;
}

/** A 2 × 5 two-distance chamfer on the top-right edge, built and settled. */
async function chamfered(part: Part, named: boolean): Promise<Part> {
  const derived = await adapter.syncDocument(part.document);
  expect(derived.featureWarnings ?? []).toEqual([]);
  const edge = topRight(edgesOf(derived, part.bodyId));
  expect(edge.reference).toBeDefined();
  const chamfer = chamferEdges(part.document, {
    name: 'Chamfer',
    targetBodyId: part.bodyId,
    edgeHashes: [edge.hash],
    // A pick saved before #2282 holds the hash alone.
    ...(named ? { edgeReferences: [edge.reference!] } : {}),
    size: NEAR,
    distance2: FAR
  });
  const settled = await adapter.syncDocument(chamfer.document);
  expect(settled.featureWarnings ?? []).toEqual([]);
  return {
    document: { ...chamfer.document, derived: settled },
    bodyId: chamfer.bodyId,
    moveId: part.moveId
  };
}

function moveTo(
  part: Part,
  translation: { x: number; y: number; z: number },
  turnZ: number
): ProjectDocument {
  const feature = findFeature(part.document, part.moveId)!;
  const data = feature.data as Extract<
    typeof feature.data,
    { featureKind: 'transform' }
  >;
  return updateFeature(part.document, {
    featureId: part.moveId,
    data: {
      ...data,
      transform: {
        ...data.transform,
        translation,
        rotationDeg: { x: 0, y: 0, z: turnZ }
      }
    }
  });
}

/**
 * The chamfered body's straight edges, taken back through the Move: equal
 * to the unmoved chamfer's only when each setback stayed on its own face.
 */
function localLines(
  derived: DerivedState,
  bodyId: BodyId,
  translation: { x: number; y: number; z: number },
  turnZ: number
): string[] {
  const matrix = transformMatrix(translation, { x: 0, y: 0, z: turnZ });
  const back = (x: number, y: number, z: number) => {
    const dx = x - matrix[3]!;
    const dy = y - matrix[7]!;
    const dz = z - matrix[11]!;
    return [
      matrix[0]! * dx + matrix[4]! * dy + matrix[8]! * dz,
      matrix[1]! * dx + matrix[5]! * dy + matrix[9]! * dz,
      matrix[2]! * dx + matrix[6]! * dy + matrix[10]! * dz
    ];
  };
  return edgesOf(derived, bodyId)
    .filter((edge) => edge.curve?.type === 'LINE')
    .map((edge) => {
      const points = Array.from(edge.points as ArrayLike<number>);
      const ends = [points.slice(0, 3), points.slice(-3)]
        .map(([x, y, z]) =>
          back(x!, y!, z!)
            .map((value) => (Math.abs(value) < 5e-7 ? 0 : value).toFixed(5))
            .join(',')
        )
        .sort();
      return ends.join(' ');
    })
    .sort();
}

const TRANSLATION = { x: 80, y: -33, z: 9 };

describe(
  'carrying a hash-only pick across a rigid Move (#2274)',
  { timeout: 180_000 },
  () => {
    for (const turnZ of [0, 135]) {
      it(`carries the chamfer onto the same edge, setbacks on the same faces (${turnZ}°)`, async () => {
        const part = twinBorePart();
        const model = await chamfered(part, false);
        const unmoved = localLines(
          model.document.derived,
          model.bodyId,
          { x: 0, y: 0, z: 0 },
          0
        );
        // As picked, the bevel runs from x = 55 on the Top face to z = 24 on
        // the Right face: 5 mm on Top, 2 mm on Right. A chamfer carried onto a
        // different edge, or with its faces swapped, reads differently.
        expect(unmoved).toContain(
          '55.00000,0.00000,26.00000 55.00000,44.00000,26.00000'
        );
        expect(unmoved).toContain(
          '60.00000,0.00000,24.00000 60.00000,44.00000,24.00000'
        );
        const edited = moveTo(model, TRANSLATION, turnZ);
        const result = await validate(edited);
        expect(result.featureWarnings ?? []).toEqual([]);
        expect(result.edgeHashRepairs).toHaveLength(1);
        expect(localLines(result, model.bodyId, TRANSLATION, turnZ)).toEqual(
          unmoved
        );

        // Stored with the edit, the new hash rebuilds cold on the same edge.
        const carry = carriedSelectionCommands(edited, result);
        expect(carry.unpersisted).toEqual([]);
        expect(carry.commands).toHaveLength(1);
        const stored = carry.commands[0]!.apply(edited);
        const cold = await createExactKernelAdapter();
        try {
          const reopened = await cold.syncDocument(stored);
          expect(reopened.featureWarnings ?? []).toEqual([]);
          expect(
            localLines(reopened, model.bodyId, TRANSLATION, turnZ)
          ).toEqual(unmoved);
        } finally {
          cold.dispose();
        }
      });
    }

    it('keeps a named pick on its edge across the Move without a carry', async () => {
      const part = twinBorePart();
      const model = await chamfered(part, true);
      const unmoved = localLines(
        model.document.derived,
        model.bodyId,
        { x: 0, y: 0, z: 0 },
        0
      );
      for (const turnZ of [0, 135]) {
        const edited = moveTo(model, TRANSLATION, turnZ);
        const plain = await adapter.syncDocument(edited);
        expect(plain.featureWarnings ?? []).toEqual([]);
        expect(plain.edgeHashRepairs ?? []).toEqual([]);
        expect(localLines(plain, model.bodyId, TRANSLATION, turnZ)).toEqual(
          unmoved
        );
      }
    });

    it('still refuses a plain build: only an edit’s validation may carry', async () => {
      const part = twinBorePart();
      const model = await chamfered(part, false);
      const result = await adapter.syncDocument(
        moveTo(model, TRANSLATION, 135)
      );
      expect(result.edgeHashRepairs ?? []).toEqual([]);
      expect(
        result.featureWarnings?.find((entry) => entry.kind === 'build-failed')
          ?.kernelRefusal
      ).toMatchObject({ code: 'reference_missing' });
    });

    it('refuses when part of the input stayed where it was', async () => {
      // A stationary notch cut after the Move: the picked edge still has
      // exactly one image, but the notch's edges do not follow the Move, so
      // the input did not move as a whole and nothing proves the pick's image.
      const part = twinBorePart(true);
      const model = await chamfered(part, false);
      const edited = moveTo(model, { x: 0, y: 0, z: 1 }, 0);
      const result = await validate(edited);
      expect(result.edgeHashRepairs ?? []).toEqual([]);
      expect(
        result.featureWarnings?.find((entry) => entry.kind === 'build-failed')
          ?.kernelRefusal
      ).toMatchObject({
        code: 'reference_missing',
        reason: 'carry_rigid_mismatch'
      });
      expect(carriedSelectionCommands(edited, result).commands).toEqual([]);
    });

    it('refuses a Move edited together with anything else', async () => {
      const part = twinBorePart();
      const model = await chamfered(part, false);
      const moved = moveTo(model, TRANSLATION, 135);
      const box = listFeaturesInOrder(moved).find(
        (feature) => feature.name === 'Box'
      )!;
      const boxData = box.data as Extract<
        FeatureData,
        { featureKind: 'primitive' }
      >;
      const edited = updateFeature(moved, {
        featureId: box.featureId,
        data: {
          ...boxData,
          dimensions: { ...boxData.dimensions, height: HEIGHT + 2 }
        }
      });
      const result = await validate(edited);
      expect(result.edgeHashRepairs ?? []).toEqual([]);
      expect(
        result.featureWarnings?.find((entry) => entry.kind === 'build-failed')
          ?.kernelRefusal
      ).toMatchObject({ code: 'reference_missing' });
    });
  }
);

/**
 * Review of #2504: a symmetric part. A 30 × 20 × 10 block with equal bores
 * at (10, 10) and (20, 10), cut in one Subtract, then a Move about the
 * block's centre. Turned 180°, the picked top edge at x = 30 goes to x = 0,
 * and the opposite edge comes to x = 30 under the same hash. The stored hash
 * still resolves, to the wrong edge: the edit's check must refuse rather
 * than build there or name that edge.
 */
describe(
  'a hash-only pick under a Move that brings another edge to its place (review)',
  {
    timeout: 180_000
  },
  () => {
    const CENTRE = { x: 15, y: 10, z: 0 };

    async function symmetricPart(
      options: {
        /** Bore centres along y = 10 cut by the first Subtract. */
        bores?: readonly number[];
        /** A centred bore cut by a second, two-operand Subtract. */
        secondCut?: boolean;
      } = {}
    ) {
      let document = addPrimitiveFeature(
        createProjectDocument('Symmetric block', user),
        {
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 20, depth: 10 }
        }
      );
      const block = document.bodyOrder.at(-1)!;
      const bores: BodyId[] = [];
      for (const x of options.bores ?? [10, 20]) {
        document = addPrimitiveFeature(document, {
          name: 'Bore',
          primitiveKind: 'cylinder',
          dimensions: { radius: 2, height: 20 }
        });
        const placed = transformBody(document, {
          name: 'Place',
          targetBodyId: document.bodyOrder.at(-1)!,
          translation: { x, y: 10, z: -5 }
        });
        document = placed.document;
        bores.push(placed.bodyId);
      }
      let cut = booleanBodies(document, {
        name: 'Drill',
        operation: 'subtract',
        targetBodyIds: [block, ...bores]
      });
      if (options.secondCut) {
        // The second Subtract republishes the first one's edge names under
        // its own feature id (review).
        let next = addPrimitiveFeature(cut.document, {
          name: 'Centre bore',
          primitiveKind: 'cylinder',
          dimensions: { radius: 1, height: 20 }
        });
        const placed = transformBody(next, {
          name: 'Place centre',
          targetBodyId: next.bodyOrder.at(-1)!,
          translation: { x: CENTRE.x, y: CENTRE.y, z: -5 }
        });
        next = placed.document;
        cut = booleanBodies(next, {
          name: 'Drill centre',
          operation: 'subtract',
          targetBodyIds: [cut.bodyId, placed.bodyId]
        });
      }
      const moved = transformBody(cut.document, {
        name: 'Move',
        targetBodyId: cut.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        pivot: CENTRE
      });
      const built = await adapter.syncDocument(moved.document);
      expect(built.featureWarnings ?? []).toEqual([]);
      // The top edge along Y at x = 30.
      const edges = edgesOf(built, moved.bodyId).filter((edge) => {
        const p = Array.from(edge.points as ArrayLike<number>);
        return (
          edge.curve?.type === 'LINE' &&
          p.every((value, index) =>
            index % 3 === 0
              ? Math.abs(value - 30) < 1e-6
              : index % 3 === 2
                ? Math.abs(value - 10) < 1e-6
                : true
          )
        );
      });
      expect(edges).toHaveLength(1);
      expect(edges[0]!.reference).toBeDefined();
      const chamfer = chamferEdges(moved.document, {
        name: 'Chamfer',
        targetBodyId: moved.bodyId,
        // Saved before the cut named its edges.
        edgeHashes: [edges[0]!.hash],
        size: 1
      });
      const settled = await adapter.syncDocument(chamfer.document);
      expect(settled.featureWarnings ?? []).toEqual([]);
      const moveId = listFeaturesInOrder(chamfer.document).find(
        (feature) => feature.name === 'Move'
      )!.featureId;
      const chamferId = listFeaturesInOrder(chamfer.document).find(
        (feature) => feature.name === 'Chamfer'
      )!.featureId;
      return {
        document: { ...chamfer.document, derived: settled },
        bodyId: chamfer.bodyId,
        moveId,
        chamferId
      };
    }

    function turned(
      part: Omit<Awaited<ReturnType<typeof symmetricPart>>, 'document'> & { document: ProjectDocument },
      degrees: number
    ) {
      const data = findFeature(part.document, part.moveId)!.data as Extract<
        FeatureData,
        { featureKind: 'transform' }
      >;
      return updateFeature(part.document, {
        featureId: part.moveId,
        data: {
          transform: {
            ...data.transform,
            rotationDeg: { x: 0, y: 0, z: degrees }
          }
        }
      });
    }

    it('refuses a 180° turn whose stored hash now names the opposite edge, and names nothing', async () => {
      const part = await symmetricPart();
      const edited = turned(part, 180);
      const preview = await adapter.previewGeometry(edited, {
        deferTopology: true,
        proposeCarry: true
      });
      expect(preview.warnings.length).toBeGreaterThan(0);
      const result = await validate(edited);
      expect(
        result.featureWarnings?.find((entry) => entry.featureName === 'Chamfer')
          ?.kernelRefusal
      ).toMatchObject({
        code: 'reference_missing',
        reason: 'carry_rigid_mismatch'
      });
      expect(result.edgeHashRepairs ?? []).toEqual([]);
      expect(
        (result.referenceRepairs ?? []).filter(
          (repair) => repair.featureId === part.chamferId
        )
      ).toEqual([]);
      expect(carriedSelectionCommands(edited, result).commands).toEqual([]);
      // A plain build on this session still builds the stored hash, as every
      // plain build does, but proposes no name for the edge it resolved to.
      const plain = await adapter.syncDocument(edited);
      expect(
        (plain.referenceRepairs ?? []).filter(
          (repair) => repair.featureId === part.chamferId
        )
      ).toEqual([]);
      // And it does not stand in for the edit's check afterwards.
      const again = await validate(edited);
      expect(
        again.featureWarnings?.find((entry) => entry.featureName === 'Chamfer')
          ?.kernelRefusal
      ).toMatchObject({ reason: 'carry_rigid_mismatch' });
    });

    /** Chamfer faces by where they stand: their centres, rounded. */
    function chamferFaces(derived: DerivedState, bodyId: BodyId): string[] {
      return (
        derived.bodyRepresentations[bodyId]?.topology?.faces ?? []
      ).flatMap((face) => {
        const g = face.geometry;
        if (g?.surfaceType !== 'plane' || !g.normal) return [];
        if (Math.abs(Math.abs(g.normal.z) - Math.SQRT1_2) > 1e-6) return [];
        return [
          `(${g.center.x.toFixed(2)},${g.center.y.toFixed(2)},${g.center.z.toFixed(2)})`
        ];
      });
    }

    /**
     * Without this session's record of the pre-edit build nothing shows that
     * the Move turned the part, so the edit's check and every later build
     * read the stored hash by place, exactly as main does: the chamfer stays
     * at x = 30. What must not happen is a name: the repair would store the
     * edge now at x = 30 (the block's x-min edge) for the original x-max
     * pick, and later edits would follow it (review).
     */
    async function expectAsMain(
      check: ExactKernelAdapter,
      part: Awaited<ReturnType<typeof symmetricPart>>
    ) {
      const edited = turned(part, 180);
      const result = await check.syncDocument(
        edited,
        undefined,
        undefined,
        undefined,
        { proposeCarry: true }
      );
      expect(
        result.featureWarnings?.filter((entry) => entry.kind !== 'advisory') ??
          []
      ).toEqual([]);
      expect(chamferFaces(result, part.bodyId)).toEqual(
        chamferFaces(part.document.derived, part.bodyId)
      );
      expect(result.edgeHashRepairs ?? []).toEqual([]);
      expect(
        (result.referenceRepairs ?? []).filter(
          (repair) => repair.featureId === part.chamferId
        )
      ).toEqual([]);
      expect(topologyReferenceRepairCommand(edited, result)).toBeNull();
      // A cold reopen of the edited part names nothing either.
      const reopen = await createExactKernelAdapter();
      try {
        const reopened = await reopen.syncDocument(edited);
        expect(
          (reopened.referenceRepairs ?? []).filter(
            (repair) => repair.featureId === part.chamferId
          )
        ).toEqual([]);
        expect(topologyReferenceRepairCommand(edited, reopened)).toBeNull();
      } finally {
        reopen.dispose();
      }
    }

    it('names nothing on a cold adapter, which cannot see the turn (review)', async () => {
      const part = await symmetricPart();
      const cold = await createExactKernelAdapter();
      try {
        await expectAsMain(cold, part);
      } finally {
        cold.dispose();
      }
    });

    it('names nothing once the pre-edit record is gone (review)', async () => {
      const part = await symmetricPart();
      // The bounded selection memory dropped this feature's records.
      (
        adapter as unknown as { edgeSelections: EdgeSelectionMemory }
      ).edgeSelections.clear();
      await expectAsMain(adapter, part);
    });

    it('names nothing when a consumed copy stamp missing from the body order links the history (review)', async () => {
      // The cut block, copied twice by one linked copy; its second stamp is
      // cut again by a two-operand Subtract, turned by a Move about its own
      // centre, and broken by a hash-only chamfer. A backup may list the
      // consumed stamp nowhere but in the copy's own data and its body node.
      let document = addPrimitiveFeature(
        createProjectDocument('Stamped block', user),
        {
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 20, depth: 10 }
        }
      );
      const block = document.bodyOrder.at(-1)!;
      const bores: BodyId[] = [];
      for (const x of [10, 20]) {
        document = addPrimitiveFeature(document, {
          name: 'Bore',
          primitiveKind: 'cylinder',
          dimensions: { radius: 2, height: 20 }
        });
        const placed = transformBody(document, {
          name: 'Place',
          targetBodyId: document.bodyOrder.at(-1)!,
          translation: { x, y: 10, z: -5 }
        });
        document = placed.document;
        bores.push(placed.bodyId);
      }
      const cut = booleanBodies(document, {
        name: 'Drill',
        operation: 'subtract',
        targetBodyIds: [block, ...bores]
      });
      const copies = transformBody(cut.document, {
        name: 'Copies',
        targetBodyId: cut.bodyId,
        translation: { x: 0, y: 40, z: 0 },
        copy: true,
        stamps: 2
      });
      const copyData = listFeaturesInOrder(copies.document).find(
        (feature) => feature.name === 'Copies'
      )!.data as Extract<FeatureData, { featureKind: 'transform' }>;
      const stamp = copyData.stampBodyIds![0]!;
      document = addPrimitiveFeature(copies.document, {
        name: 'Centre bore',
        primitiveKind: 'cylinder',
        dimensions: { radius: 1, height: 20 }
      });
      const centre = transformBody(document, {
        name: 'Place centre',
        targetBodyId: document.bodyOrder.at(-1)!,
        translation: { x: 15, y: 90, z: -5 }
      });
      const second = booleanBodies(centre.document, {
        name: 'Drill stamp',
        operation: 'subtract',
        targetBodyIds: [stamp, centre.bodyId]
      });
      const moved = transformBody(second.document, {
        name: 'Move',
        targetBodyId: second.bodyId,
        translation: { x: 0, y: 0, z: 0 },
        pivot: { x: 15, y: 90, z: 0 }
      });
      const built = await adapter.syncDocument(moved.document);
      expect(built.featureWarnings ?? []).toEqual([]);
      const [edge, ...others] = edgesOf(built, moved.bodyId).filter((entry) => {
        const p = Array.from(entry.points as ArrayLike<number>);
        return (
          entry.curve?.type === 'LINE' &&
          p.every((value, index) =>
            index % 3 === 0
              ? Math.abs(value - 30) < 1e-6
              : index % 3 === 2
                ? Math.abs(value - 10) < 1e-6
                : true
          )
        );
      });
      expect(others).toEqual([]);
      expect(edge!.reference).toBeDefined();
      const chamfer = chamferEdges(moved.document, {
        name: 'Chamfer',
        targetBodyId: moved.bodyId,
        edgeHashes: [edge!.hash],
        size: 1
      });
      const settled = await adapter.syncDocument(chamfer.document);
      expect(settled.featureWarnings ?? []).toEqual([]);
      const original = chamferFaces(settled, chamfer.bodyId);
      expect(original).toEqual(['(29.50,90.00,9.50)']);
      const listed = {
        ...chamfer.document,
        bodyOrder: chamfer.document.bodyOrder.filter((id) => id !== stamp)
      };
      const part = {
        document: listed,
        bodyId: chamfer.bodyId,
        moveId: listFeaturesInOrder(listed).find(
          (feature) => feature.name === 'Move'
        )!.featureId,
        chamferId: listFeaturesInOrder(listed).find(
          (feature) => feature.name === 'Chamfer'
        )!.featureId
      };
      const edited = turned(part, 180);
      const cold = await createExactKernelAdapter();
      try {
        const reopened = await cold.syncDocument(edited);
        expect(
          (reopened.referenceRepairs ?? []).filter(
            (repair) => repair.featureId === part.chamferId
          )
        ).toEqual([]);
        const repair = topologyReferenceRepairCommand(edited, reopened);
        expect(repair).toBeNull();
        const kept = repair ? repair.apply(edited) : edited;
        const back = await cold.syncDocument(
          turned({ ...part, document: kept }, 0)
        );
        expect(chamferFaces(back, part.bodyId)).toEqual(original);
      } finally {
        cold.dispose();
      }
    });

    it('names nothing when a later two-operand Subtract republishes the names (review)', async () => {
      // A cold reopen at 180°, any offered repair applied, then the Move set
      // back to 0°: the chamfer must stand where it was picked, at x = 30.
      const part = await symmetricPart({ secondCut: true });
      const original = chamferFaces(part.document.derived, part.bodyId);
      expect(original).toEqual(['(29.50,10.00,9.50)']);
      const edited = turned(part, 180);
      const cold = await createExactKernelAdapter();
      try {
        const reopened = await cold.syncDocument(edited);
        expect(
          (reopened.referenceRepairs ?? []).filter(
            (repair) => repair.featureId === part.chamferId
          )
        ).toEqual([]);
        const repair = topologyReferenceRepairCommand(edited, reopened);
        expect(repair).toBeNull();
        const settledThere = repair ? repair.apply(edited) : edited;
        const back = await cold.syncDocument(
          turned({ ...part, document: settledThere }, 0)
        );
        expect(chamferFaces(back, part.bodyId)).toEqual(original);
      } finally {
        cold.dispose();
      }
    });

    it('still upgrades a pick on a body with no multi-tool Subtract, as main does', async () => {
      // One centred bore: a two-operand Subtract, which named its edges
      // before this PR, keeps the legacy repair exactly as it was.
      const part = await symmetricPart({ bores: [15] });
      const cold = await createExactKernelAdapter();
      try {
        const reopened = await cold.syncDocument(part.document);
        expect(reopened.featureWarnings ?? []).toEqual([]);
        expect(
          (reopened.referenceRepairs ?? []).filter(
            (repair) => repair.featureId === part.chamferId
          )
        ).toHaveLength(1);
        expect(
          topologyReferenceRepairCommand(part.document, reopened)
        ).not.toBeNull();
      } finally {
        cold.dispose();
      }
    });

    it('still carries a turn that brings no other edge to the pick’s place', async () => {
      // A quarter turn moves the block off its footprint: the stored hash
      // resolves nowhere, and the pick follows the Move to its image.
      const part = await symmetricPart();
      const edited = turned(part, 90);
      const result = await validate(edited);
      expect(result.featureWarnings ?? []).toEqual([]);
      expect(result.edgeHashRepairs).toHaveLength(1);
    });
  }
);
