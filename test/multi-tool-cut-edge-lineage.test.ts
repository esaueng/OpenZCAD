import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  filletEdges,
  listFeaturesInOrder,
  transformBody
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

describe(
  'multi-tool Subtract edge lineage (#2282)',
  { timeout: 120_000 },
  () => {
    it('names the edges one Subtract leaves exactly as successive cuts do', async () => {
      const combined = housing(BORES, 'one-subtract');
      const successive = housing(BORES, 'successive');
      const one = await adapter.syncDocument(combined.document);
      const two = await adapter.syncDocument(successive.document);
      expect(one.featureWarnings ?? []).toEqual([]);
      expect(two.featureWarnings ?? []).toEqual([]);
      const oneEdges = edgesOf(one, combined.bodyId);
      const named = oneEdges.filter((edge) => edge.reference);
      // The box's twelve edges survive the bores and are named; the bore rims
      // are new edges neither path names.
      expect(named).toHaveLength(12);
      expect(namesByPlace(oneEdges)).toEqual(
        namesByPlace(edgesOf(two, successive.bodyId))
      );
      for (const edge of named) {
        expect(edge.reference!.currentHash).toBe(edge.hash);
        expect(edge.reference!.producingFeatureId).toBe(
          listFeaturesInOrder(combined.document).find(
            (feature) => feature.bodyId === combined.bodyId
          )?.featureId
        );
      }
      expect(
        new Set(named.map((edge) => edge.reference!.lineageName)).size
      ).toBe(12);
      const [edge] = topFront(oneEdges);
      expect(edge?.reference?.lineageName).toBe(
        'boolean.edge.operand.0.boolean.edge.operand.0.primitive.box.edge.x.y-min.z-max'
      );
    });

    it('keeps the face names the carrier rule has always published', async () => {
      const combined = housing(BORES, 'one-subtract');
      const derived = await adapter.syncDocument(combined.document);
      const faces =
        derived.bodyRepresentations[combined.bodyId]!.topology!.faces;
      // Single-level carrier names from each operand slot, as before: the
      // box's six faces and each bore's wall. Successive cuts nest these, but
      // a saved reference into this feature binds to the names below.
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

    it('names the two pieces of a split edge apart, and neither as the whole', async () => {
      const tools = [BORES[0]!, SLOT];
      const combined = housing(tools, 'one-subtract');
      const successive = housing(tools, 'successive');
      const one = await adapter.syncDocument(combined.document);
      const two = await adapter.syncDocument(successive.document);
      expect(one.featureWarnings ?? []).toEqual([]);
      const pieces = topFront(edgesOf(one, combined.bodyId));
      expect(pieces).toHaveLength(2);
      const whole =
        'boolean.edge.operand.0.boolean.edge.operand.0.primitive.box.edge.x.y-min.z-max';
      expect(
        pieces.map((piece) => piece.reference?.lineageName).sort()
      ).toEqual([`${whole}.piece.0.of.2`, `${whole}.piece.1.of.2`]);
      expect(
        edgesOf(one, combined.bodyId).some(
          (candidate) => candidate.reference?.lineageName === whole
        )
      ).toBe(false);
      expect(namesByPlace(edgesOf(one, combined.bodyId))).toEqual(
        namesByPlace(edgesOf(two, successive.bodyId))
      );
    });

    it('names no edge when a step’s evolution cannot be read', async () => {
      const combined = housing(BORES, 'one-subtract');
      const original = RemusKernel.prototype.cutWithEntityEvolution;
      let calls = 0;
      const spy = vi
        .spyOn(RemusKernel.prototype, 'cutWithEntityEvolution')
        .mockImplementation(function (this: RemusKernel, a: number, b: number) {
          calls += 1;
          if (calls === 2) throw new Error('evolution unavailable');
          return original.call(this, a, b);
        });
      try {
        const derived = await adapter.syncDocument(combined.document);
        expect(calls).toBe(2);
        expect(derived.featureWarnings ?? []).toEqual([]);
        const edges = edgesOf(derived, combined.bodyId);
        // The second cut is unverified, so nothing the first proved is
        // trusted past it: no edge is named, as before this change.
        expect(edges.filter((edge) => edge.reference)).toEqual([]);
        expect(
          derived.bodyRepresentations[combined.bodyId]!.topology!.faces.filter(
            (face) => face.reference
          )
        ).toHaveLength(8);
      } finally {
        spy.mockRestore();
      }
    });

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
