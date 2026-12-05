import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBodyId, type GeometryBodyRepresentation } from '@openzcad/shared';
import {
  BODY_PREPARATION_CHUNK_TRIANGLES,
  BODY_PREPARATION_CHUNKS_IN_FLIGHT,
  BODY_PREPARATION_PROGRESS_TIMEOUT_MS,
  BodyPreparationChannel,
  preparationChunks,
  preparationInput,
  preparationProgressDeadline,
  type PreparationChunkMessage
} from './bodyPreparationChannel';
import { prepareBody, preparationTransferables } from './prepareBody';

const RADIUS = 12;
const HEIGHT = 30;

/**
 * A closed cylinder: an analytic wall and two planar caps that share the rim
 * vertices, with every edge's adjacency, so preparation exercises exact
 * normals, tangent pairs, outlines and silhouettes.
 */
function cylinder(
  segments = 48,
  source = 'primitive'
): GeometryBodyRepresentation {
  const vertices: number[] = [];
  for (const z of [0, HEIGHT])
    for (let i = 0; i < segments; i += 1) {
      const angle = (i / segments) * Math.PI * 2;
      vertices.push(RADIUS * Math.cos(angle), RADIUS * Math.sin(angle), z);
    }
  vertices.push(0, 0, 0, 0, 0, HEIGHT);
  const bottomCentre = 2 * segments;
  const topCentre = bottomCentre + 1;
  const indices: number[] = [];
  for (let i = 0; i < segments; i += 1) {
    const next = (i + 1) % segments;
    indices.push(i, next, segments + next, i, segments + next, segments + i);
  }
  const wallTriangles = indices.length / 3;
  for (let i = 0; i < segments; i += 1)
    indices.push(bottomCentre, (i + 1) % segments, i);
  for (let i = 0; i < segments; i += 1)
    indices.push(topCentre, segments + i, segments + ((i + 1) % segments));
  const rim = (z: number) =>
    Array.from({ length: segments + 1 }, (_, i) => {
      const angle = (i / segments) * Math.PI * 2;
      return [RADIUS * Math.cos(angle), RADIUS * Math.sin(angle), z];
    }).flat();
  return {
    bodyId: toBodyId('body_cylinder'),
    name: 'Cylinder',
    source: source as GeometryBodyRepresentation['source'],
    color: '#888888',
    faceCount: 3,
    consumed: false,
    exportableStep: true,
    bbox: {
      min: { x: -RADIUS, y: -RADIUS, z: 0 },
      max: { x: RADIUS, y: RADIUS, z: HEIGHT }
    },
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.from(vertices),
      indices: Uint32Array.from(indices)
    },
    topology: {
      faces: [
        {
          topologyId: 'wall',
          hash: 11,
          triangleStart: 0,
          triangleCount: wallTriangles,
          geometry: {
            surfaceType: 'cylinder',
            area: 2 * Math.PI * RADIUS * HEIGHT,
            center: { x: 0, y: 0, z: HEIGHT / 2 },
            radius: RADIUS,
            axisStart: { x: 0, y: 0, z: 0 },
            axisEnd: { x: 0, y: 0, z: HEIGHT }
          }
        },
        {
          topologyId: 'bottom',
          hash: 12,
          triangleStart: wallTriangles,
          triangleCount: segments
        },
        {
          topologyId: 'top',
          hash: 13,
          triangleStart: wallTriangles + segments,
          triangleCount: segments
        }
      ],
      edges: [
        {
          topologyId: 'rim-bottom',
          hash: 21,
          adjacentFaceHashes: [11, 12],
          points: rim(0)
        },
        {
          topologyId: 'rim-top',
          hash: 22,
          adjacentFaceHashes: [11, 13],
          points: rim(HEIGHT)
        },
        {
          topologyId: 'seam',
          hash: 23,
          displayRole: 'seam',
          adjacentFaceHashes: [11, 11],
          points: [RADIUS, 0, 0, RADIUS, 0, HEIGHT]
        }
      ]
    }
  };
}

function dense(id: string, triangles: number): GeometryBodyRepresentation {
  return {
    ...cylinder(4),
    bodyId: toBodyId(id),
    mesh: {
      kind: 'mesh',
      vertices: new Float32Array(9),
      indices: new Uint32Array(triangles * 3)
    }
  };
}

/** A worker hop: structured clone with the message's transfer list. */
function crossToWorker<T>(message: T, transfer: ArrayBuffer[]): T {
  return structuredClone(message, { transfer });
}

describe('preparation input', () => {
  it.each(['primitive', 'helical-sweep'])(
    'prepares a %s body exactly as the main thread would, after the worker hop',
    (source) => {
      const body = cylinder(48, source);
      const expected = prepareBody(body);
      const { input, transfer } = preparationInput(body);
      const received = crossToWorker(input, transfer);
      const prepared = prepareBody(received);
      // And back: the reply transfers the prepared arrays.
      const returned = crossToWorker(
        [prepared],
        preparationTransferables([prepared])
      )[0]!;
      expect(returned.geometry).toEqual(expected.geometry);
      expect(returned.tangentIds).toEqual(expected.tangentIds);
      expect(returned.silhouettes).toEqual(expected.silhouettes);
      expect(
        expected.tangentIds.size + (expected.silhouettes ? 1 : 0)
      ).toBeGreaterThan(0);
    }
  );

  it('transfers copies, so the projection, picking and undo keep their meshes', () => {
    const body = cylinder();
    const vertices = body.mesh.vertices;
    const before = vertices.slice();
    const { input, transfer } = preparationInput(body);
    expect(transfer).toEqual([
      input.mesh.vertices.buffer,
      input.mesh.indices.buffer
    ]);
    crossToWorker(input, transfer);
    // The copies are detached by the transfer; the shared arrays are not.
    expect(input.mesh.vertices.byteLength).toBe(0);
    expect(body.mesh.vertices).toBe(vertices);
    expect(body.mesh.vertices).toEqual(before);
    expect(body.mesh.indices.byteLength).toBeGreaterThan(0);
  });

  it('copies only the viewed range of a mesh inside a larger buffer', () => {
    const body = cylinder();
    const packet = new Float32Array(body.mesh.vertices.length + 1000);
    packet.set(body.mesh.vertices, 500);
    body.mesh.vertices = packet.subarray(500, 500 + body.mesh.vertices.length);
    const { input } = preparationInput(body);
    expect(input.mesh.vertices.buffer.byteLength).toBe(
      body.mesh.vertices.byteLength
    );
    expect(input.mesh.vertices).toEqual(body.mesh.vertices);
  });

  it('leaves edge polylines and references behind', () => {
    const { input } = preparationInput(cylinder());
    expect(input.topology!.edges[0]).toEqual({
      topologyId: 'rim-bottom',
      adjacentFaceHashes: [11, 12]
    });
    expect(Object.keys(input.topology!.faces[1]!).sort()).toEqual([
      'hash',
      'triangleCount',
      'triangleStart'
    ]);
  });
});

describe('preparation chunks', () => {
  it('keeps request order and starts a new chunk at the triangle budget', () => {
    const half = BODY_PREPARATION_CHUNK_TRIANGLES / 2;
    const bodies = [
      dense('a', half),
      dense('b', half),
      dense('c', 1),
      dense('d', BODY_PREPARATION_CHUNK_TRIANGLES * 3),
      dense('e', 1)
    ];
    expect(
      preparationChunks(bodies).map((chunk) => chunk.map((body) => body.bodyId))
    ).toEqual([['a', 'b'], ['c'], ['d'], ['e']]);
  });

  it('allows a large chunk more time than a small one', () => {
    expect(preparationProgressDeadline([dense('a', 1)])).toBe(
      BODY_PREPARATION_PROGRESS_TIMEOUT_MS
    );
    expect(
      preparationProgressDeadline([dense('a', 1_000_000)])
    ).toBeGreaterThan(BODY_PREPARATION_PROGRESS_TIMEOUT_MS * 5);
  });
});

class FakeWorker {
  postMessage =
    vi.fn<
      (message: PreparationChunkMessage, transfer: Transferable[]) => void
    >();
  terminate = vi.fn();
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  onmessage: ((event: MessageEvent) => void) | null = null;
  reply(data: unknown) {
    this.onmessage?.({ data } as MessageEvent);
  }
}

afterEach(() => vi.useRealTimers());

describe('BodyPreparationChannel', () => {
  const prepared = { tangentIds: new Set<string>(), silhouettes: null };
  function setup(count: number) {
    const worker = new FakeWorker();
    const failure = vi.fn();
    const channel = new BodyPreparationChannel(
      worker as unknown as Worker,
      failure
    );
    const bodies = Array.from({ length: count }, (_, index) =>
      dense(`b${index}`, BODY_PREPARATION_CHUNK_TRIANGLES)
    );
    const chunk = vi.fn();
    const complete = vi.fn();
    channel.start(7, bodies, { chunk, complete });
    return { worker, failure, channel, bodies, chunk, complete };
  }

  it(`keeps ${BODY_PREPARATION_CHUNKS_IN_FLIGHT} chunks ahead of the worker and hands each back in order`, () => {
    const { worker, failure, bodies, chunk, complete } = setup(4);
    expect(worker.postMessage.mock.calls.map(([m]) => m.chunk)).toEqual([0, 1]);
    for (let index = 0; index < 4; index += 1) {
      worker.reply({ id: 7, chunk: index, prepared: [prepared] });
      expect(chunk).toHaveBeenLastCalledWith(
        [bodies[index]],
        [prepared],
        undefined
      );
    }
    expect(worker.postMessage.mock.calls.map(([m]) => m.chunk)).toEqual([
      0, 1, 2, 3
    ]);
    expect(complete).toHaveBeenCalledOnce();
    expect(failure).not.toHaveBeenCalled();
  });

  it('ignores a reply to an abandoned request and refuses one out of order', () => {
    const { worker, failure, chunk } = setup(3);
    worker.reply({ id: 6, chunk: 0, prepared: [prepared] });
    expect(chunk).not.toHaveBeenCalled();
    worker.reply({ id: 7, chunk: 1, prepared: [prepared] });
    expect(failure).toHaveBeenCalledWith('bad-reply');
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('supersedes a running request at once, still handing back the chunk the worker was preparing', () => {
    vi.useFakeTimers();
    const { worker, failure, channel, bodies, chunk, complete } = setup(3);
    const newer = [dense('n', BODY_PREPARATION_CHUNK_TRIANGLES)];
    const handlers = { chunk: vi.fn(), complete: vi.fn() };
    expect(channel.start(8, newer, handlers)).toBe(true);
    expect(worker.postMessage.mock.calls.map(([m]) => [m.id, m.chunk])).toEqual(
      [
        [7, 0],
        [7, 1],
        [8, 0]
      ]
    );
    // The worker finishes chunk 0 of request 7 before it reads request 8.
    const deadline = preparationProgressDeadline([bodies[0]!]);
    vi.advanceTimersByTime(deadline * 2 - 1);
    expect(failure).not.toHaveBeenCalled();
    worker.reply({ id: 7, chunk: 0, prepared: [prepared] });
    expect(chunk).toHaveBeenCalledWith([bodies[0]], [prepared], undefined);
    // Its queued chunk 1 was dropped; chunk 2 was never sent.
    worker.reply({ id: 8, chunk: 0, prepared: [prepared] });
    expect(handlers.chunk).toHaveBeenCalledWith(newer, [prepared], undefined);
    expect(handlers.complete).toHaveBeenCalledOnce();
    worker.reply({ id: 7, chunk: 1, prepared: [prepared] });
    expect(chunk).toHaveBeenCalledOnce();
    expect(complete).not.toHaveBeenCalled();
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(deadline * 4);
    expect(failure).not.toHaveBeenCalled();
  });

  it('restarts the progress deadline with every chunk and fails a stall', () => {
    vi.useFakeTimers();
    const { worker, failure, bodies, complete } = setup(3);
    const deadline = preparationProgressDeadline([bodies[0]!]);
    for (let index = 0; index < 3; index += 1) {
      vi.advanceTimersByTime(deadline - 1);
      worker.reply({ id: 7, chunk: index, prepared: [prepared] });
    }
    expect(complete).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(deadline * 2);
    expect(failure).not.toHaveBeenCalled();

    const stalled = setup(2);
    vi.advanceTimersByTime(deadline - 1);
    stalled.worker.reply({ id: 7, chunk: 0, prepared: [prepared] });
    vi.advanceTimersByTime(deadline - 1);
    expect(stalled.failure).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(stalled.failure).toHaveBeenCalledWith('timeout');
    expect(stalled.worker.terminate).toHaveBeenCalledOnce();
  });
});
