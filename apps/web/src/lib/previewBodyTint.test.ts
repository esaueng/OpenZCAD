import { describe, expect, it } from 'vitest';
import {
  DEFAULT_BODY_COLOR,
  PREVIEW_BODY_COLOR,
  type FaceTopology,
  type GeometryBodyRepresentation
} from '@openzcad/shared';
import { tintPreviewResultBodies } from './previewBodyTint';

function body(bodyId: string, color = DEFAULT_BODY_COLOR) {
  return {
    bodyId,
    name: bodyId,
    source: 'primitive',
    mesh: {
      kind: 'mesh',
      vertices: new Float32Array([0, 0, 0]),
      indices: new Uint32Array([0])
    },
    color,
    faceCount: 6,
    exportableStep: true
  } as unknown as GeometryBodyRepresentation;
}

describe('preview result tint (design review G2)', () => {
  it('draws only what the preview would make in the preview hue', () => {
    const kept = body('body_kept');
    const result = body('body_result');
    const tinted = tintPreviewResultBodies([kept, result], {
      body_kept: kept,
      body_consumed: body('body_consumed')
    });
    // The body the document already has is the same object: its mesh stays.
    expect(tinted[0]).toBe(kept);
    expect(tinted[1]).toMatchObject({
      bodyId: 'body_result',
      color: PREVIEW_BODY_COLOR
    });
    // The preview's own representation is not written to.
    expect(result.color).toBe(DEFAULT_BODY_COLOR);
  });

  it('returns the same array when the preview makes nothing new', () => {
    const bodies = [body('body_a'), body('body_b', '#a78bfa')];
    expect(
      tintPreviewResultBodies(bodies, {
        body_a: bodies[0]!,
        body_b: bodies[1]!
      })
    ).toBe(bodies);
  });
  it('tints an in-place edit while keeping an unchanged copied mesh neutral', () => {
    const applied = body('same-id');
    const changed = body('same-id');
    changed.mesh.vertices[0] = 5;
    expect(
      tintPreviewResultBodies([changed], { 'same-id': applied })[0]?.color
    ).toBe(PREVIEW_BODY_COLOR);
    expect(changed.color).toBe(DEFAULT_BODY_COLOR);
    const unchanged = [body('same-id')];
    expect(tintPreviewResultBodies(unchanged, { 'same-id': applied })).toBe(
      unchanged
    );
  });
});

describe('a result that keeps faces the part has', () => {
  type Corner = [number, number, number];
  /** A face as the kernel publishes it: a hash, a surface and its triangles. */
  interface Face {
    hash: number;
    corners: Corner[];
    geometry: Partial<FaceTopology['geometry']> & { surfaceType: string };
  }
  const plane = (
    hash: number,
    normal: Corner,
    planeOffset: number,
    corners: Corner[]
  ): Face => ({
    hash,
    corners,
    geometry: {
      surfaceType: 'plane',
      planeOffset,
      normal: { x: normal[0], y: normal[1], z: normal[2] }
    }
  });
  const wall = (
    hash: number,
    radius: number,
    from: Corner,
    to: Corner
  ): Face => ({
    hash,
    corners: [
      [from[0] - radius, from[1] - radius, from[2]],
      [to[0] + radius, to[1] + radius, to[2]],
      [to[0], to[1] + radius, to[2]]
    ],
    geometry: {
      surfaceType: 'cylinder',
      radius,
      axisStart: { x: from[0], y: from[1], z: from[2] },
      axisEnd: { x: to[0], y: to[1], z: to[2] }
    }
  });
  const solid = (bodyId: string, faces: Face[]) => {
    const vertices: number[] = [];
    const indices: number[] = [];
    const topology = faces.map(({ hash, corners, geometry }, index) => {
      const first = vertices.length / 3;
      const triangleStart = indices.length / 3;
      vertices.push(...corners.flat());
      for (let i = 2; i < corners.length; i += 1)
        indices.push(first, first + i - 1, first + i);
      return {
        topologyId: `face-${index}`,
        hash,
        triangleStart,
        triangleCount: indices.length / 3 - triangleStart,
        geometry
      };
    });
    return {
      ...body(bodyId),
      mesh: {
        kind: 'mesh',
        vertices: new Float32Array(vertices),
        indices: new Uint32Array(indices)
      },
      topology: { faces: topology, edges: [] }
    } as unknown as GeometryBodyRepresentation;
  };
  const top = (hash: number, x: number, z = 20): Face =>
    plane(hash, [0, 0, 1], z, [
      [x, 0, z],
      [x + 30, 0, z],
      [x + 30, 20, z],
      [x, 20, z]
    ]);
  const side = (hash: number, height: number): Face =>
    plane(hash, [0, -1, 0], 0, [
      [0, 0, 0],
      [30, 0, 0],
      [30, 0, height],
      [0, 0, height]
    ]);
  const box = solid('box', [top(1, 0), side(2, 20)]);
  const added = (preview: GeometryBodyRepresentation, part = box) => {
    const [tinted] = tintPreviewResultBodies([preview], {
      [part.bodyId]: part
    });
    return {
      color: tinted!.color,
      hashes: tinted!.previewFaces?.map(({ hash }) => hash)
    };
  };

  it('tints a hole’s wall and leaves the face it went through', () => {
    const drilled = solid('drilled', [
      top(11, 0),
      side(2, 20),
      wall(12, 3, [15, 10, 0], [15, 10, 20])
    ]);
    expect(added(drilled)).toEqual({
      color: DEFAULT_BODY_COLOR,
      hashes: [12]
    });
  });

  it('tints a face that moved, not the walls that grew with it', () => {
    const bored = solid('box', [
      top(1, 0),
      side(2, 20),
      wall(3, 3, [15, 10, 0], [15, 10, 20])
    ]);
    const taller = solid('box', [
      top(21, 0, 24),
      side(22, 24),
      wall(23, 3, [15, 10, 0], [15, 10, 24])
    ]);
    expect(added(taller, bored)).toEqual({
      color: DEFAULT_BODY_COLOR,
      hashes: [21]
    });
    // The same bore a size up is a new wall.
    const wider = solid('box', [
      top(31, 0),
      side(2, 20),
      wall(33, 4, [15, 10, 0], [15, 10, 20])
    ]);
    expect(added(wider, bored).hashes).toEqual([33]);
  });

  it('tints a pattern’s copy though it is level with the original', () => {
    const copies = solid('pattern', [top(1, 0), side(2, 20), top(41, 40)]);
    expect(added(copies).hashes).toEqual([41]);
  });

  it('tints all of a result nothing tells apart', () => {
    // New all over, one only healed, and a frame without its topology yet.
    const scaled = solid('box', [top(51, 0, 40), side(52, 80)]);
    const healed = solid('box', [top(61, 0), side(62, 19)]);
    const bare = { ...scaled, topology: undefined };
    for (const preview of [scaled, healed, bare])
      expect(added(preview)).toEqual({
        color: PREVIEW_BODY_COLOR,
        hashes: undefined
      });
  });
});
