import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import {
  createExactKernelAdapter,
  type ExactKernelAdapter
} from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type EdgeTopology,
  type GeometryBodyRepresentation,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import {
  edgeFacesInKernelOrder,
  edgeLabel,
  faceLabel
} from '../apps/web/src/lib/topologyLabels';

/**
 * #2273: a two-distance Chamfer put its Distance and Second distance on the
 * two faces of an edge without saying which. The kernel puts Distance on the
 * first face it lists for the edge; the edge's own name ("Top · Right edge")
 * sorts its faces another way. `edgeFacesInKernelOrder` names them in the
 * kernel's order, read from the order the body publishes its faces in, and
 * every setback the kernel builds here lands where it says.
 */

const user = toUserId('user_chamfer_setback_faces');
const dot = (a: Vector3, b: Vector3) => a.x * b.x + a.y * b.y + a.z * b.z;

/** The issue's 60 × 44 × 26 mm block, bored through twice when `bored`. */
function block(bored: boolean): { document: ProjectDocument; bodyId: BodyId } {
  let document = addPrimitiveFeature(createProjectDocument('Setbacks', user), {
    name: 'Block',
    primitiveKind: 'box',
    dimensions: { width: 60, height: 44, depth: 26 }
  });
  const blockId = document.bodyOrder[0]!;
  if (!bored) return { document, bodyId: blockId };
  const bores: BodyId[] = [];
  for (const x of [15, 45]) {
    document = addPrimitiveFeature(document, {
      name: `Bore ${x}`,
      primitiveKind: 'cylinder',
      dimensions: { radius: 4, height: 30 }
    });
    const bore = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: `Place bore ${x}`,
      targetBodyId: bore,
      translation: { x, y: 22, z: -2 }
    }).document;
    bores.push(bore);
  }
  const cut = booleanBodies(document, {
    name: 'Bores',
    operation: 'subtract',
    targetBodyIds: [blockId, ...bores]
  });
  return { document: cut.document, bodyId: cut.bodyId };
}

const runsAlong = (edge: EdgeTopology, from: number[], to: number[]) => {
  const p = edge.points;
  const ends = [p.slice(0, 3), p.slice(-3)];
  const at = (q: number[], r: number[]) =>
    q.every((value, index) => Math.abs(value - r[index]!) < 1e-6);
  return (
    (at(ends[0]!, from) && at(ends[1]!, to)) ||
    (at(ends[0]!, to) && at(ends[1]!, from))
  );
};

describe('two-distance Chamfer setback faces', { timeout: 300_000 }, () => {
  let adapter: ExactKernelAdapter;
  beforeAll(async () => {
    adapter = await createExactKernelAdapter();
  }, 120_000);
  afterAll(() => adapter.dispose());

  async function built(document: ProjectDocument, bodyId: BodyId) {
    const synced = await adapter.syncDocument(document);
    expect(synced.warnings).toEqual([]);
    return synced.bodyRepresentations[bodyId]!;
  }

  /** Chamfers `edge` 2 × 5 mm and measures the setback on each named face. */
  async function setbacks(
    model: { document: ProjectDocument; bodyId: BodyId },
    body: GeometryBodyRepresentation,
    edge: EdgeTopology
  ) {
    const normal = (name: string) =>
      body.topology!.faces.find(
        (face) =>
          edge.adjacentFaceHashes!.includes(face.hash) &&
          faceLabel(body, face.hash) === name
      )!.geometry!.normal!;
    const [first, second] = edgeFacesInKernelOrder(body, edge)!;
    const chamfered = chamferEdges(model.document, {
      name: 'Chamfer',
      targetBodyId: model.bodyId,
      edgeHashes: [edge.hash],
      ...(edge.reference ? { edgeReferences: [edge.reference] } : {}),
      size: 2,
      distance2: 5
    });
    const result = await built(chamfered.document, chamfered.bodyId);
    const [n1, n2] = [normal(first), normal(second)];
    // The bevel's normal is s1·n1 + s2·n2 (scaled) for setback s1 on the
    // face with normal n1 and s2 on the one with n2.
    const bevel = result.topology!.faces.find((face) => {
      const n = face.geometry?.normal;
      return n && dot(n, n1) > 0.1 && dot(n, n2) > 0.1;
    })!.geometry!.normal!;
    return { first, second, ratio: dot(bevel, n1) / dot(bevel, n2) };
  }

  it("names the issue's Top · Right edge as its setbacks land, bored or not", async () => {
    const named: Record<string, unknown> = {};
    for (const bored of [false, true]) {
      const model = block(bored);
      const body = await built(model.document, model.bodyId);
      const edge = body.topology!.edges.find((candidate) =>
        runsAlong(candidate, [60, 0, 26], [60, 44, 26])
      )!;
      const { first, second, ratio } = await setbacks(model, body, edge);
      // Distance (2) on the first face, Second distance (5) on the other.
      expect(ratio).toBeCloseTo(2 / 5, 6);
      named[bored ? 'bored' : 'plain'] = {
        row: edgeLabel(body, edge.hash),
        first,
        second
      };
    }
    // The bores change which face the kernel lists first, so Distance moves
    // from Top to Right, as the issue measured. The row orders its faces by
    // fingerprint, which the bores change too: it cannot say which is first.
    expect(named).toEqual({
      plain: {
        row: 'Top · Right edge',
        first: 'Top face',
        second: 'Right face'
      },
      bored: {
        row: 'Right · Top edge',
        first: 'Right face',
        second: 'Top face'
      }
    });
  });

  it('puts Distance on the first named face of every edge it names', async () => {
    for (const bored of [false, true]) {
      const model = block(bored);
      const body = await built(model.document, model.bodyId);
      // The block's twelve edges; a bore's seam borders one face twice.
      const straight = body.topology!.edges.filter(
        (edge) =>
          edge.curve?.circle === undefined &&
          edgeFacesInKernelOrder(body, edge) !== null
      );
      expect(straight).toHaveLength(12);
      for (const edge of straight) {
        const { first, second, ratio } = await setbacks(model, body, edge);
        expect(ratio, `${first} then ${second}`).toBeCloseTo(2 / 5, 6);
      }
    }
  });

  it('names a bore rim in the order its setbacks land', async () => {
    const model = block(true);
    const body = await built(model.document, model.bodyId);
    const rims = body.topology!.edges.filter(
      (edge) => edge.curve?.circle && edge.curve.circle.center.x === 15
    );
    expect(rims).toHaveLength(2);
    for (const rim of rims) {
      const top = rim.points[2]! > 13;
      const [first, second] = edgeFacesInKernelOrder(body, rim)!;
      const flat = top ? 'Top face' : 'Bottom face';
      expect([first, second]).toContain(flat);
      const chamfered = chamferEdges(model.document, {
        name: 'Chamfer',
        targetBodyId: model.bodyId,
        edgeHashes: [rim.hash],
        ...(rim.reference ? { edgeReferences: [rim.reference] } : {}),
        size: 1,
        distance2: 2.5
      });
      const result = await built(chamfered.document, chamfered.bodyId);
      // The setback on the flat face widens the rim; on the bore, it runs
      // the bore's rim down (or up) from the flat face.
      const onFlat = first === flat ? 1 : 2.5;
      const onBore = first === flat ? 2.5 : 1;
      const circles = result
        .topology!.edges.filter((edge) => edge.curve?.circle?.center.x === 15)
        .map((edge) => [edge.curve!.circle!.radius, edge.points[2]!]);
      const z = top ? 26 : 0;
      expect(circles).toContainEqual([
        expect.closeTo(4 + onFlat, 6),
        expect.closeTo(z, 6)
      ]);
      expect(circles).toContainEqual([
        expect.closeTo(4, 6),
        expect.closeTo(top ? z - onBore : z + onBore, 6)
      ]);
    }
  });
});
