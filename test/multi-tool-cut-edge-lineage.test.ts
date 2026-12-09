import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  filletEdges,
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
  type ProjectDocument
} from '@openzcad/shared';
import { RemusKernel } from '../packages/kernel-adapter/src/remus-runtime';
import { topologyReferenceRepairCommand } from '../apps/web/src/lib/topologyReferenceRepairs';

/**
 * #2282: one Subtract with several tools reduces them one pairwise cut at a
 * time, but published no edge names at all — the kernel's entity-evolution
 * entry points are pairwise, so the feature kept only the analytic-carrier
 * rule, which names faces. Every edge of a drilled housing was then a
 * hash-only pick, and the fillet's station mode, which measures from a named
 * edge end, refused the straight edge the bores never touched. The same
 * part built as two successive cuts named it.
 *
 * The multi-tool cut now probes each pairwise cut exactly as a separate cut
 * feature would be probed, for edge names only. These pin that its edges are
 * named as successive cuts name them, that its faces keep the carrier names
 * a saved document already binds, and that a step the probe cannot verify
 * names no edge rather than a guessed one.
 */

const user = toUserId('user_multi_tool_cut_lineage');
const WIDTH = 60;
const HEIGHT = 44;
const DEPTH = 26;

let adapter: ExactKernelAdapter;

beforeAll(async () => {
  adapter = await createExactKernelAdapter();
}, 60_000);

afterAll(() => {
  vi.restoreAllMocks();
  adapter.dispose();
});

interface Tool {
  readonly kind: 'bore' | 'slot';
  readonly at: readonly [number, number, number];
  readonly size: number;
}

/** The issue's two through-bores at (16, 13) and (44, 27). */
const BORES: readonly Tool[] = [
  { kind: 'bore', at: [16, 13, -5], size: 3.75 },
  { kind: 'bore', at: [44, 27, -5], size: 5.125 }
];

/** A 6 mm slot across the Top · Front edge, splitting it in two. */
const SLOT: Tool = { kind: 'slot', at: [27, -5, 20], size: 6 };

/** A 60 × 44 × 26 box and its tools, cut in one Subtract or one by one. */
function housing(
  tools: readonly Tool[],
  mode: 'one-subtract' | 'successive'
): { document: ProjectDocument; bodyId: BodyId } {
  let document = addPrimitiveFeature(
    createProjectDocument('Drilled housing', user),
    {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: WIDTH, height: HEIGHT, depth: DEPTH }
    }
  );
  const boxId = document.bodyOrder.at(-1)!;
  const toolIds: BodyId[] = [];
  for (const tool of tools) {
    document = addPrimitiveFeature(
      document,
      tool.kind === 'bore'
        ? {
            name: 'Bore',
            primitiveKind: 'cylinder',
            dimensions: { radius: tool.size, height: DEPTH + 10 }
          }
        : {
            name: 'Slot',
            primitiveKind: 'box',
            dimensions: { width: tool.size, height: 10, depth: 10 }
          }
    );
    const placed = transformBody(document, {
      name: 'Place',
      targetBodyId: document.bodyOrder.at(-1)!,
      translation: { x: tool.at[0], y: tool.at[1], z: tool.at[2] }
    });
    document = placed.document;
    toolIds.push(placed.bodyId);
  }
  if (mode === 'one-subtract') {
    return booleanBodies(document, {
      name: 'Drill',
      operation: 'subtract',
      targetBodyIds: [boxId, ...toolIds]
    });
  }
  let target = boxId;
  for (const toolId of toolIds) {
    const cut = booleanBodies(document, {
      name: 'Drill',
      operation: 'subtract',
      targetBodyIds: [target, toolId]
    });
    document = cut.document;
    target = cut.bodyId;
  }
  return { document, bodyId: target };
}

function edgesOf(derived: DerivedState, bodyId: BodyId): EdgeTopology[] {
  return derived.bodyRepresentations[bodyId]!.topology!.edges;
}

/** Each edge's name by where it is: its drawn points, rounded. */
function namesByPlace(edges: readonly EdgeTopology[]): Map<string, string> {
  return new Map(
    edges.map((edge) => [
      Array.from(edge.points as ArrayLike<number>, (value) =>
        value.toFixed(6)
      ).join(','),
      edge.reference?.lineageName ?? '-'
    ])
  );
}

/** The straight edges on the Top · Front line, y = 0 and z = 26. */
function topFront(edges: readonly EdgeTopology[]): EdgeTopology[] {
  return edges.filter((edge) => {
    const points = Array.from(edge.points as ArrayLike<number>);
    return (
      edge.curve?.type === 'LINE' &&
      points.every((value, index) =>
        index % 3 === 1
          ? Math.abs(value) < 1e-6
          : index % 3 === 2
            ? Math.abs(value - DEPTH) < 1e-6
            : true
      )
    );
  });
}

/** Whether the kernel runs `edge` from witness end 0 to end 1. */
function runOf(edge: EdgeTopology): boolean {
  const far = Array.from(edge.points as ArrayLike<number>).slice(-3);
  const witness = edge.reference!.witness;
  if (witness.closed) throw new Error('Expected an open edge.');
  const near = (end: 0 | 1) => {
    const [x, y, z] = witness.endpoints[end];
    return Math.hypot(
      far[0]! - x * 1e-6,
      far[1]! - y * 1e-6,
      far[2]! - z * 1e-6
    );
  };
  return near(1) < near(0);
}

/** The Top · Front edge's name as a two-operand cut of the box names it. */
const TOP_FRONT = 'boolean.edge.operand.0.primitive.box.edge.x.y-min.z-max';

describe(
  'multi-tool Subtract edge lineage (#2282)',
  { timeout: 120_000 },
  () => {
    it('names the box edges one Subtract leaves as a two-operand cut does', async () => {
      const combined = housing(BORES, 'one-subtract');
      const successive = housing(BORES, 'successive');
      const one = await adapter.syncDocument(combined.document);
      const two = await adapter.syncDocument(successive.document);
      expect(one.featureWarnings ?? []).toEqual([]);
      expect(two.featureWarnings ?? []).toEqual([]);
      const oneEdges = edgesOf(one, combined.bodyId);
      const named = oneEdges.filter((edge) => edge.reference);
      // The box's twelve edges survive the bores and are named. The bore
      // rims are new edges a tool generated, which the chained cut never
      // names; successive cuts, each its own feature, name them after the
      // faces that meet there (#2510).
      expect(named).toHaveLength(12);
      // The same box edges successive cuts name, each under the name one cut
      // of the box gives it: no trace of how many tools there are or their
      // order.
      const placed = (edges: readonly EdgeTopology[]) =>
        [...namesByPlace(edges)]
          .filter(([, name]) => name !== '-' && !name.includes('.between.'))
          .map(([place]) => place)
          .sort();
      const successiveEdges = edgesOf(two, successive.bodyId);
      expect(placed(oneEdges)).toEqual(placed(successiveEdges));
      expect(
        successiveEdges.filter((edge) =>
          edge.reference?.lineageName.includes('.between.')
        )
      ).toHaveLength(4);
      const producer = listFeaturesInOrder(combined.document).find(
        (feature) => feature.bodyId === combined.bodyId
      )?.featureId;
      for (const edge of named) {
        expect(edge.reference!.currentHash).toBe(edge.hash);
        expect(edge.reference!.producingFeatureId).toBe(producer);
        expect(edge.reference!.lineageName).toMatch(
          /^boolean\.edge\.operand\.0\.primitive\.box\.edge\.[^.]+\.[^.]+\.[^.]+$/
        );
      }
      expect(
        new Set(named.map((edge) => edge.reference!.lineageName)).size
      ).toBe(12);
      const [edge] = topFront(oneEdges);
      expect(edge?.reference?.lineageName).toBe(TOP_FRONT);
    });

    it('keeps the face names the carrier rule has always published', async () => {
      const combined = housing(BORES, 'one-subtract');
      const derived = await adapter.syncDocument(combined.document);
      const faces =
        derived.bodyRepresentations[combined.bodyId]!.topology!.faces;
      // Single-level carrier names from each operand slot, as before: the
      // box's six faces and each bore's wall. A saved reference into this
      // feature binds to the names below.
      expect(
        faces
          .map((face) => face.reference?.lineageName)
          .filter((name) => name !== undefined)
          .sort()
      ).toEqual([
        ...['x-max', 'x-min', 'y-max', 'y-min', 'z-max', 'z-min'].map(
          (side) => `boolean.face.operand.0.primitive.box.face.${side}`
        ),
        'boolean.face.operand.1.primitive.cylinder.face.wall',
        'boolean.face.operand.2.primitive.cylinder.face.wall'
      ]);
    });

    it('builds an along-the-edge fillet station on the surviving straight edge', async () => {
      const combined = housing(BORES, 'one-subtract');
      const derived = await adapter.syncDocument(combined.document);
      const [edge] = topFront(edgesOf(derived, combined.bodyId));
      expect(edge?.length).toBeCloseTo(WIDTH, 6);
      expect(edge?.reference).toBeDefined();
      const before = derived.bodyRepresentations[combined.bodyId]!.volume;
      const rounded = filletEdges(combined.document, {
        name: 'Eased round',
        targetBodyId: combined.bodyId,
        edgeHashes: [edge!.hash],
        edgeReferences: [edge!.reference!],
        size: 1,
        endRadius: 3,
        radiusLaw: 'scurve',
        radiusStations: [{ at: 0.3, radius: 4 }],
        edgeRuns: [runOf(edge!)]
      });
      const built = await adapter.syncDocument(rounded.document);
      expect(
        (built.featureWarnings ?? []).filter(
          (warning) => warning.kind !== 'advisory'
        )
      ).toEqual([]);
      expect(built.bodyRepresentations[rounded.bodyId]!.volume).toBeLessThan(
        before
      );
    });

    it('names neither piece of an edge a tool split, nor the whole', async () => {
      const combined = housing([BORES[0]!, SLOT], 'one-subtract');
      const one = await adapter.syncDocument(combined.document);
      expect(one.featureWarnings ?? []).toEqual([]);
      const edges = edgesOf(one, combined.bodyId);
      const pieces = topFront(edges);
      expect(pieces).toHaveLength(2);
      expect(pieces.map((piece) => piece.reference)).toEqual([
        undefined,
        undefined
      ]);
      expect(
        edges.some(
          (candidate) => candidate.reference?.lineageName === TOP_FRONT
        )
      ).toBe(false);
      // The box edges the slot left whole are still named.
      expect(edges.filter((edge) => edge.reference)).toHaveLength(11);
    });

    it.each([
      ['the first', 1],
      ['the last', 2]
    ] as const)(
      'names no edge when %s step’s evolution cannot be read',
      async (_, failing) => {
        const combined = housing(BORES, 'one-subtract');
        const original = RemusKernel.prototype.cutWithEntityEvolution;
        let calls = 0;
        const spy = vi
          .spyOn(RemusKernel.prototype, 'cutWithEntityEvolution')
          .mockImplementation(function (
            this: RemusKernel,
            a: number,
            b: number
          ) {
            calls += 1;
            if (calls === failing) throw new Error('evolution unavailable');
            return original.call(this, a, b);
          });
        try {
          const fresh = await createExactKernelAdapter();
          try {
            const derived = await fresh.syncDocument(combined.document);
            // A failed step stops the chain: nothing after it is probed.
            expect(calls).toBe(failing);
            expect(derived.featureWarnings ?? []).toEqual([]);
            expect(
              edgesOf(derived, combined.bodyId).filter((edge) => edge.reference)
            ).toEqual([]);
            expect(
              derived.bodyRepresentations[
                combined.bodyId
              ]!.topology!.faces.filter((face) => face.reference)
            ).toHaveLength(8);
          } finally {
            fresh.dispose();
          }
        } finally {
          spy.mockRestore();
        }
      }
    );

    it('skips the probes on an idle build that nothing downstream reads', async () => {
      const combined = housing(BORES, 'one-subtract');
      const spy = vi.spyOn(RemusKernel.prototype, 'cutWithEntityEvolution');
      try {
        const fresh = await createExactKernelAdapter();
        try {
          const derived = await fresh.syncDocument(
            combined.document,
            undefined,
            undefined,
            undefined,
            { lineageDemand: [] }
          );
          expect(derived.featureWarnings ?? []).toEqual([]);
          expect(spy).not.toHaveBeenCalled();
          expect(
            edgesOf(derived, combined.bodyId).filter((edge) => edge.reference)
          ).toEqual([]);
        } finally {
          fresh.dispose();
        }
      } finally {
        spy.mockRestore();
      }
    });
  }
);

/**
 * Review of #2504: congruent tools in one Subtract. Two identical square
 * holes through a 30 × 10 × 10 block at x = 5 and x = 20, and a third at
 * x = 12.5 kept aside. A name built from a tool's place in the cut sequence
 * would follow a reorder onto the other hole; every edit here must leave a
 * chamfer on its own edge, or refuse it.
 */
describe(
  'congruent tools in one Subtract (review)',
  { timeout: 180_000 },
  () => {
    const CENTRES = [5, 20, 12.5] as const;

    /** The block, three hole tools, and a Subtract of the block by `uses`. */
    function holedBlock(uses: readonly number[]) {
      let document = addPrimitiveFeature(
        createProjectDocument('Congruent holes', user),
        {
          name: 'Block',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 10, depth: 10 }
        }
      );
      const block = document.bodyOrder.at(-1)!;
      const holes: BodyId[] = [];
      for (const centre of CENTRES) {
        document = addPrimitiveFeature(document, {
          name: 'Hole',
          primitiveKind: 'box',
          dimensions: { width: 3, height: 3, depth: 20 }
        });
        const placed = transformBody(document, {
          name: 'Place',
          targetBodyId: document.bodyOrder.at(-1)!,
          translation: { x: centre - 1.5, y: 3.5, z: -5 }
        });
        document = placed.document;
        holes.push(placed.bodyId);
      }
      const cut = booleanBodies(document, {
        name: 'Drill',
        operation: 'subtract',
        targetBodyIds: [block, ...uses.map((index) => holes[index]!)]
      });
      return { ...cut, block, holes };
    }

    function drilledWith(
      document: ProjectDocument,
      block: BodyId,
      holes: readonly BodyId[],
      uses: readonly number[]
    ) {
      const drill = listFeaturesInOrder(document).find(
        (feature) => feature.name === 'Drill'
      )!;
      return updateFeature(document, {
        featureId: drill.featureId,
        data: { targetBodyIds: [block, ...uses.map((index) => holes[index]!)] }
      });
    }

    /** Where each chamfer face stands: its tilted normal's axis and centre. */
    function chamfers(derived: DerivedState, bodyId: BodyId): string[] {
      return derived.bodyRepresentations[bodyId]!.topology!.faces.flatMap(
        (face) => {
          const g = face.geometry;
          if (g?.surfaceType !== 'plane' || !g.normal) return [];
          const n = g.normal;
          if (Math.abs(Math.abs(n.z) - Math.SQRT1_2) > 1e-6) return [];
          const r = (value: number) =>
            (Math.round(value * 100) / 100).toFixed(2);
          return [`(${r(g.center.x)},${r(g.center.y)},${r(g.center.z)})`];
        }
      );
    }

    /** The hole's +X rim on the top face: along Y at x = centre + 1.5. */
    function rimOf(derived: DerivedState, bodyId: BodyId, centre: number) {
      const rims = edgesOf(derived, bodyId).filter((edge) => {
        const p = Array.from(edge.points as ArrayLike<number>);
        return (
          edge.curve?.type === 'LINE' &&
          p.every((value, index) =>
            index % 3 === 0
              ? Math.abs(value - (centre + 1.5)) < 1e-6
              : index % 3 === 2
                ? Math.abs(value - 10) < 1e-6
                : value > 3.5 - 1e-6 && value < 6.5 + 1e-6
          )
        );
      });
      expect(rims).toHaveLength(1);
      return rims[0]!;
    }

    const validate = (document: ProjectDocument) =>
      adapter.syncDocument(document, undefined, undefined, undefined, {
        proposeCarry: true
      });

    const EDITS = [
      ['reversed', [1, 0]],
      ['with a hole inserted between', [0, 2, 1]],
      ['with the other hole removed', [0]]
    ] as const;

    it('keeps a hash-only rim chamfer on its hole, or refuses it, whatever the tools', async () => {
      const part = holedBlock([0, 1]);
      const built = await adapter.syncDocument(part.document);
      expect(built.featureWarnings ?? []).toEqual([]);
      const rim = rimOf(built, part.bodyId, 5);
      // A rim a tool made has no name the reorder could not change.
      expect(rim.reference).toBeUndefined();
      const chamfered = chamferEdges(part.document, {
        name: 'Rim break',
        targetBodyId: part.bodyId,
        edgeHashes: [rim.hash],
        size: 0.5
      });
      const settled = await adapter.syncDocument(chamfered.document);
      expect(settled.featureWarnings ?? []).toEqual([]);
      const original = chamfers(settled, chamfered.bodyId);
      expect(original).toHaveLength(1);
      // No name to add, so the repair leaves the pick as its hash.
      const repair = topologyReferenceRepairCommand(
        chamfered.document,
        settled
      );
      const document = repair
        ? repair.apply(chamfered.document)
        : chamfered.document;
      expect(repair).toBeNull();
      for (const [edit, uses] of EDITS) {
        const edited = drilledWith(document, part.block, part.holes, uses);
        for (const derived of [
          await validate(edited),
          await adapter.syncDocument(edited)
        ]) {
          const refused = derived.featureWarnings?.find(
            (warning) => warning.featureName === 'Rim break'
          );
          if (refused) {
            expect(refused.kernelRefusal, edit).toMatchObject({
              code: 'reference_missing'
            });
            continue;
          }
          expect(chamfers(derived, chamfered.bodyId), edit).toEqual(original);
        }
      }
    });

    it('keeps a named block-edge chamfer on its edge whatever the tools', async () => {
      const part = holedBlock([0, 1]);
      const built = await adapter.syncDocument(part.document);
      const front = edgesOf(built, part.bodyId).filter((edge) => {
        const p = Array.from(edge.points as ArrayLike<number>);
        return (
          edge.curve?.type === 'LINE' &&
          p.every((value, index) =>
            index % 3 === 1
              ? Math.abs(value) < 1e-6
              : index % 3 === 2
                ? Math.abs(value - 10) < 1e-6
                : true
          )
        );
      });
      expect(front).toHaveLength(1);
      expect(front[0]!.reference?.lineageName).toBe(
        'boolean.edge.operand.0.primitive.box.edge.x.y-min.z-max'
      );
      const chamfered = chamferEdges(part.document, {
        name: 'Front break',
        targetBodyId: part.bodyId,
        edgeHashes: [front[0]!.hash],
        edgeReferences: [front[0]!.reference!],
        size: 0.5
      });
      const settled = await adapter.syncDocument(chamfered.document);
      expect(settled.featureWarnings ?? []).toEqual([]);
      const original = chamfers(settled, chamfered.bodyId);
      expect(original).toEqual(['(15.00,0.25,9.75)']);
      for (const [edit, uses] of EDITS) {
        const derived = await adapter.syncDocument(
          drilledWith(chamfered.document, part.block, part.holes, uses)
        );
        expect(derived.featureWarnings ?? [], edit).toEqual([]);
        expect(chamfers(derived, chamfered.bodyId), edit).toEqual(original);
      }
    });
  }
);

/**
 * Review of #2504, documented rather than changed: a Subtract names its
 * target's edges by role (operand 0), not by which body fills it, and has
 * since before this PR. On main a two-operand cut whose target is swapped
 * for a 50 mm box already rebuilds a named chamfer on that box's front edge.
 * The multi-tool chain publishes the same two-operand name, so it behaves the
 * same; it adds no retargeting of its own.
 */
describe(
  'replacing a Subtract’s target (pre-existing role naming)',
  { timeout: 120_000 },
  () => {
    it('follows the target role in a two-operand cut, and the chain does the same', async () => {
      let document = addPrimitiveFeature(
        createProjectDocument('Retarget', user),
        {
          name: 'Small',
          primitiveKind: 'box',
          dimensions: { width: 30, height: 20, depth: 10 }
        }
      );
      const small = document.bodyOrder.at(-1)!;
      document = addPrimitiveFeature(document, {
        name: 'Large',
        primitiveKind: 'box',
        dimensions: { width: 50, height: 20, depth: 10 }
      });
      const large = document.bodyOrder.at(-1)!;
      const tools: BodyId[] = [];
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
        tools.push(placed.bodyId);
      }
      const cut = booleanBodies(document, {
        name: 'Drill',
        operation: 'subtract',
        targetBodyIds: [small, tools[0]!]
      });
      const built = await adapter.syncDocument(cut.document);
      const front = edgesOf(built, cut.bodyId).filter((edge) => {
        const p = Array.from(edge.points as ArrayLike<number>);
        return (
          edge.curve?.type === 'LINE' &&
          p.every((value, index) =>
            index % 3 === 1
              ? Math.abs(value) < 1e-6
              : index % 3 === 2
                ? Math.abs(value - 10) < 1e-6
                : true
          )
        );
      });
      expect(front).toHaveLength(1);
      expect(front[0]!.length).toBeCloseTo(30, 6);
      const chamfered = chamferEdges(cut.document, {
        name: 'Front break',
        targetBodyId: cut.bodyId,
        edgeHashes: [front[0]!.hash],
        edgeReferences: [front[0]!.reference!],
        size: 1
      });
      const centre = (derived: DerivedState) =>
        derived.bodyRepresentations[chamfered.bodyId]!.topology!.faces.flatMap(
          (face) => {
            const g = face.geometry;
            return g?.surfaceType === 'plane' &&
              g.normal &&
              Math.abs(Math.abs(g.normal.z) - Math.SQRT1_2) < 1e-6
              ? [g.center.x.toFixed(2)]
              : [];
          }
        );
      expect(centre(await adapter.syncDocument(chamfered.document))).toEqual([
        '15.00'
      ]);
      const drill = listFeaturesInOrder(chamfered.document).find(
        (feature) => feature.name === 'Drill'
      )!;
      for (const targetBodyIds of [
        [large, tools[0]!],
        [large, tools[0]!, tools[1]!]
      ]) {
        const derived = await adapter.syncDocument(
          updateFeature(chamfered.document, {
            featureId: drill.featureId,
            data: { targetBodyIds }
          })
        );
        expect(derived.featureWarnings ?? []).toEqual([]);
        // On the replacement box's 50 mm front edge, as main rebuilds the
        // two-operand cut.
        expect(centre(derived), `${targetBodyIds.length} operands`).toEqual([
          '25.00'
        ]);
      }
    });
  }
);

/**
 * #2506: a Subtract that keeps its tools only reads them. A kept tool is
 * still the primitive it was, under its own id, so a hash-only pick on it
 * gets the legacy repair it had before #2504; the cut's result does not.
 */
describe('a Keep Tools Subtract (#2506)', { timeout: 180_000 }, () => {
  /** A hash-only chamfer on one of `bodyId`'s straight edges, and its repair. */
  async function repairOf(document: ProjectDocument, bodyId: BodyId) {
    const built = await adapter.syncDocument(document);
    expect(built.featureWarnings ?? []).toEqual([]);
    const edge = edgesOf(built, bodyId).find(
      (candidate) => candidate.curve?.type === 'LINE'
    )!;
    const chamfered = chamferEdges(document, {
      name: 'Break',
      targetBodyId: bodyId,
      edgeHashes: [edge.hash],
      size: 0.25
    });
    const settled = await adapter.syncDocument(chamfered.document);
    expect(settled.featureWarnings ?? []).toEqual([]);
    return topologyReferenceRepairCommand(chamfered.document, settled);
  }

  it('repairs a pick on a kept tool, not on the cut', async () => {
    // The last tool is the slot, a box with sharp straight edges.
    const part = housing([BORES[0]!, SLOT], 'one-subtract');
    const drill = listFeaturesInOrder(part.document).find(
      (feature) => feature.name === 'Drill'
    )!;
    const kept = updateFeature(part.document, {
      featureId: drill.featureId,
      data: { keepOriginals: 'tools' }
    });
    const tool = (drill.data as { targetBodyIds: BodyId[] }).targetBodyIds.at(
      -1
    )!;
    expect(await repairOf(kept, tool)).not.toBeNull();
    expect(await repairOf(kept, part.bodyId)).toBeNull();
  });
});
