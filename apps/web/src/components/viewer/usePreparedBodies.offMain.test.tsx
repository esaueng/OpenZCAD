import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { toBodyId, type GeometryBodyRepresentation } from '@openzcad/shared';
import type { PreparationChunkMessage } from './bodyPreparationChannel';
import { meshBoundsStandIn } from './meshBoundsStandIn';
import type * as PrepareBodyModule from './prepareBody';
import type * as SceneModule from '../../../../../packages/viewport/src/render/scene';

// The rule under test: no dense body is prepared on the main thread while a
// worker is available, on a first open or on any later change.
const mainThread = vi.hoisted(() => ({ prepared: 0 }));
vi.mock('./prepareBody', async (importOriginal) => {
  const actual = await importOriginal<typeof PrepareBodyModule>();
  return {
    ...actual,
    prepareBody: (...args: Parameters<typeof actual.prepareBody>) => {
      mainThread.prepared += 1;
      return actual.prepareBody(...args);
    }
  };
});
vi.mock(
  '../../../../../packages/viewport/src/render/scene',
  async (importOriginal) => {
    const actual = await importOriginal<typeof SceneModule>();
    return {
      ...actual,
      prepareBodyGeometry: (
        ...args: Parameters<typeof actual.prepareBodyGeometry>
      ) => {
        mainThread.prepared += 1;
        return actual.prepareBodyGeometry(...args);
      }
    };
  }
);

const { usePreparedBodies } = await import('./usePreparedBodies');

let revision = 0;
function body(id: string, triangles = 20_001): GeometryBodyRepresentation {
  return {
    bodyId: toBodyId(id),
    name: id,
    source: 'primitive',
    color: '#334455',
    faceCount: 1,
    consumed: false,
    exportableStep: true,
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    mesh: {
      kind: 'mesh',
      vertices: Float32Array.of(++revision, 0, 0, 5, 0, 0, 0, 5, 2),
      indices: new Uint32Array(triangles * 3)
    }
  };
}

class FakeWorker {
  static instances: FakeWorker[] = [];
  postMessage = vi.fn<(message: PreparationChunkMessage) => void>();
  terminate = vi.fn();
  onmessage?: (event: MessageEvent) => void;
  private answered = 0;
  constructor() {
    FakeWorker.instances.push(this);
  }
  answerAll() {
    while (this.answered < this.postMessage.mock.calls.length) {
      const { id, chunk, bodies } =
        this.postMessage.mock.calls[this.answered++]![0];
      act(() =>
        this.onmessage?.({
          data: {
            id,
            chunk,
            prepared: bodies.map(() => ({
              geometry: {},
              tangentIds: new Set(),
              silhouettes: null
            }))
          }
        } as MessageEvent)
      );
    }
  }
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  FakeWorker.instances = [];
  mainThread.prepared = 0;
});

describe('dense body preparation stays off the main thread', () => {
  it('posts a first open and every later change to the worker', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const small = body('small', 10);
    const opened = [small, body('A'), body('B'), body('C')];
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: opened }
    });
    expect(view.result.current.bodies).toEqual([small]);
    const worker = FakeWorker.instances[0]!;
    worker.answerAll();
    expect(view.result.current.bodies).toBe(opened);
    for (const source of [
      [...opened, body('added')],
      [small, body('merged')],
      [small, body('left'), body('right')],
      [body('replaced document')]
    ]) {
      view.rerender({ source });
      worker.answerAll();
      expect(view.result.current).toMatchObject({
        bodies: source,
        preparing: false
      });
    }
    expect(mainThread.prepared).toBe(0);
    expect(worker.postMessage).toHaveBeenCalledTimes(5);
  });
});

describe('meshBoundsStandIn', () => {
  it('frames a body that is not drawn yet by its mesh bounds', () => {
    const waiting = body('waiting');
    waiting.mesh.vertices = Float32Array.of(-1, 0, 0, 5, 0, 0, 0, 5, 2);
    const box = new THREE.Box3().expandByObject(meshBoundsStandIn(waiting));
    expect(box.min.toArray()).toEqual([-1, 0, 0]);
    expect(box.max.toArray()).toEqual([5, 5, 2]);
    expect(
      new THREE.Box3()
        .expandByObject(
          meshBoundsStandIn({
            mesh: { ...waiting.mesh, vertices: new Float32Array() }
          })
        )
        .isEmpty()
    ).toBe(true);
  });
});
