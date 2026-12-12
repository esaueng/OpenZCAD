import { describe, expect, it } from 'vitest';
import type {
  BodyId,
  BodyRepresentation,
  EdgeTopology,
  FaceTopology
} from '@openzcad/shared';
import { edgePickOf, refreshedEdgePicks } from './edgePick';

const BODY = 'body-1' as BodyId;

const plane = (
  hash: number,
  normal: FaceTopology['geometry']
): FaceTopology => ({
  topologyId: `face:${hash}`,
  hash,
  triangleStart: 0,
  triangleCount: 0,
  geometry: normal
});

/**
 * A block's Top (hash 1) and Right (hash 2) faces meeting along edge 11, in
 * the given published order, which is the order the kernel lists them in.
 */
function block(order: readonly number[]): BodyRepresentation {
  const faces = {
    1: plane(1, {
      surfaceType: 'plane',
      area: 1,
      center: { x: 30, y: 22, z: 26 },
      normal: { x: 0, y: 0, z: 1 }
    }),
    2: plane(2, {
      surfaceType: 'plane',
      area: 1,
      center: { x: 60, y: 22, z: 13 },
      normal: { x: 1, y: 0, z: 0 }
    })
  } as Record<number, FaceTopology>;
  return {
    bodyId: BODY,
    name: 'Block',
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from([]),
      indices: Uint32Array.from([])
    },
    faceCount: 2,
    color: '#fff',
    exportableStep: true,
    consumed: false,
    volume: 1,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 60, y: 44, z: 26 } },
    topology: {
      faces: order.map((hash) => faces[hash]!),
      edges: [
        {
          topologyId: 'edge:11',
          hash: 11,
          adjacentFaceHashes: [1, 2],
          points: [60, 0, 26, 60, 22, 26, 60, 44, 26]
        }
      ]
    }
  };
}

describe('edge picks name their faces in the kernel order (#2273)', () => {
  const bounds = () => ({
    min: { x: 0, y: 0, z: 0 },
    max: { x: 60, y: 44, z: 26 }
  });

  it('carries the two face names with the pick', () => {
    expect(
      edgePickOf(BODY, block([1, 2]), undefined, 11, bounds)?.faces
    ).toEqual(['Top face', 'Right face']);
    expect(
      edgePickOf(BODY, block([2, 1]), undefined, 11, bounds)?.faces
    ).toEqual(['Right face', 'Top face']);
  });

  it('refreshes a held pick whose faces an update reordered in place', () => {
    // Review of #3145: an upstream change (a collaborator's bore cut) can
    // leave the edge where it was and its body id the same while the kernel
    // lists the faces the other way round. The held pick must follow, or the
    // values keep the old faces' names.
    const before = edgePickOf(BODY, block([1, 2]), undefined, 11, bounds)!;
    const after = { [BODY]: block([2, 1]) };
    const pick = (bodyId: string, topologyId?: string, hash?: number) =>
      edgePickOf(bodyId as BodyId, after[BODY], topologyId, hash, bounds);
    const { edges, moved } = refreshedEdgePicks([before], after, pick);
    expect(moved).toBe(true);
    expect(edges[0]?.faces).toEqual(['Right face', 'Top face']);
    // Nothing changed: the held pick stands.
    const again = refreshedEdgePicks(edges, after, pick);
    expect(again.moved).toBe(false);
    expect(again.edges[0]).toBe(edges[0]);
  });
});

describe('edge picks follow the near end too (#2286)', () => {
  const line = (from: number[], to: number[]): EdgeTopology => ({
    topologyId: 'e1',
    hash: 1,
    curve: { type: 'LINE' },
    points: [...from, ...to]
  });
  const pickOn = (edge: EdgeTopology) =>
    edgePickOf(
      BODY,
      { topology: { edges: [edge], faces: [] } } as never,
      undefined,
      edge.hash,
      () => null
    );

  it('records both drawn ends of the edge', () => {
    expect(pickOn(line([0, 0, 44], [60, 0, 44]))).toMatchObject({
      start: { x: 0, y: 0, z: 44 },
      end: { x: 60, y: 0, z: 44 }
    });
  });

  it('re-places a pick whose near end alone moved', () => {
    // A two-point polyline's middle sample is its far end, so only the near
    // end says the edge grew: without it the pick, and the fillet station
    // placed from it, stayed where the edge was.
    const stored = pickOn(line([0, 0, 44], [60, 0, 44]))!;
    const grown = line([-20, 0, 44], [60, 0, 44]);
    const representations = {
      [BODY]: { topology: { edges: [grown], faces: [] } }
    } as never;
    const pick = () => pickOn(grown);
    const { edges, moved } = refreshedEdgePicks(
      [stored],
      representations,
      pick
    );
    expect(moved).toBe(true);
    expect(edges[0]?.start).toEqual({ x: -20, y: 0, z: 44 });
    const again = refreshedEdgePicks(edges, representations, pick);
    expect(again.moved).toBe(false);
    expect(again.edges[0]).toBe(edges[0]);
  });
});

describe('edge picks carry the live curve (#3171)', () => {
  const named = (curveType: string, closed: boolean) =>
    ({
      kind: 'edge',
      currentHash: 1,
      producingFeatureId: 'feat_1',
      lineageName: 'edge.1',
      witness: { curveType, closed, length: 1 }
    }) as never;
  const edgeOn = (reference?: never): EdgeTopology => ({
    topologyId: 'e1',
    hash: 1,
    points: [0, 0, 0, 10, 0, 0],
    ...(reference ? { reference } : {})
  });
  const pickOn = (edge: EdgeTopology) =>
    edgePickOf(
      BODY,
      { topology: { edges: [edge], faces: [] } } as never,
      undefined,
      edge.hash,
      () => null
    );

  it('reads the curve from the live witness', () => {
    expect(pickOn(edgeOn(named('CIRCLE', true)))?.curve).toEqual({
      curveType: 'CIRCLE',
      closed: true
    });
    expect(pickOn(edgeOn())).not.toHaveProperty('curve');
  });

  it('follows a curve change in place, beside the stored name', () => {
    // A held pick keeps its stored name; only the curve the body names now
    // changes, so the refresh must report it.
    const stored = named('LINE', false);
    const held = { ...pickOn(edgeOn(stored))!, reference: stored };
    const now = edgeOn(named('CIRCLE', false));
    const representations = {
      [BODY]: { topology: { edges: [now], faces: [] } }
    } as never;
    const { edges, moved } = refreshedEdgePicks([held], representations, () =>
      pickOn(now)
    );
    expect(moved).toBe(true);
    expect(edges[0]?.curve).toEqual({ curveType: 'CIRCLE', closed: false });
    expect(edges[0]?.reference).toBe(stored);
    // A body that no longer names the edge leaves no curve behind.
    const unnamed = edgeOn();
    const dropped = refreshedEdgePicks(
      edges,
      { [BODY]: { topology: { edges: [unnamed], faces: [] } } } as never,
      () => pickOn(unnamed)
    );
    expect(dropped.moved).toBe(true);
    expect(dropped.edges[0]).not.toHaveProperty('curve');
  });

  it('names no pick held hash-only when its body starts naming the edge', () => {
    // Review: a hash-only pick seeded before the body published lineage
    // takes the curve the body now names, and not its name, while the
    // edge stays where it was.
    const { reference: _none, ...held } = pickOn(edgeOn())!;
    const now = edgeOn(named('LINE', false));
    const { edges, moved } = refreshedEdgePicks(
      [held],
      { [BODY]: { topology: { edges: [now], faces: [] } } } as never,
      () => pickOn(now)
    );
    expect(moved).toBe(true);
    expect(edges[0]).not.toHaveProperty('reference');
    expect(edges[0]?.curve).toEqual({ curveType: 'LINE', closed: false });
  });
});
