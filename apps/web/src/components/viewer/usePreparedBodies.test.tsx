import { useLayoutEffect } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toBodyId, type GeometryBodyRepresentation } from '@openzcad/shared';
import {
  preparedBodies,
  releasePreparedBodyGeometry,
  type PreparedBody
} from '../../../../../packages/viewport/src/render/preparedBody';
import type { FaceDragTraceEvent } from '../../lib/faceDragTrace';
import { prepareBody } from './prepareBody';
import { denseBodyNeedsPreparation } from './bodyPreparationPolicy';
import {
  preparationProgressDeadline,
  type PreparationChunkMessage
} from './bodyPreparationChannel';
import { RecentPreparations, usePreparedBodies } from './usePreparedBodies';

let geometryRevision = 0;
function body(id = 'part', triangles = 20_001): GeometryBodyRepresentation {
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
      vertices: Float32Array.of(++geometryRevision, 0, 0, 0, 0, 0, 0, 0, 0),
      indices: new Uint32Array(triangles * 3)
    }
  };
}
class FakeWorker {
  static instances: FakeWorker[] = [];
  postMessage =
    vi.fn<
      (message: PreparationChunkMessage, transfer?: Transferable[]) => void
    >();
  terminate = vi.fn();
  onerror?: () => void;
  onmessageerror?: () => void;
  onmessage?: (event: MessageEvent) => void;
  /** Posted chunks not answered yet, oldest first. */
  private answered = 0;
  constructor() {
    FakeWorker.instances.push(this);
  }
  reply(data: unknown) {
    this.onmessage?.({ data } as MessageEvent);
  }
  /** Answers the oldest unanswered chunk, as the worker would. */
  complete(prepared?: PreparedBody[]) {
    const { id, chunk, bodies } =
      this.postMessage.mock.calls[this.answered++]![0];
    act(() =>
      this.reply({
        id,
        chunk,
        prepared: prepared ?? bodies.map(() => preparation)
      })
    );
  }
  /** The vertex arrays each posted chunk carried, by first vertex. */
  posted() {
    return this.postMessage.mock.calls.map(([message]) =>
      message.bodies.map((input) => input.mesh.vertices[0])
    );
  }
}
const preparation = {
  geometry: {},
  tangentIds: new Set(),
  silhouettes: null
} as PreparedBody;
const firstVertex = (bodies: readonly GeometryBodyRepresentation[]) =>
  bodies.map((input) => input.mesh.vertices[0]);
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (window as { __ozFaceDragTrace?: unknown }).__ozFaceDragTrace;
  FakeWorker.instances = [];
});
/** A displayed dense body (its first open answered), then its replacement in flight. */
function start() {
  vi.stubGlobal('Worker', FakeWorker);
  const source = [body()];
  const view = renderHook(({ source }) => usePreparedBodies(source), {
    initialProps: { source }
  });
  const worker = FakeWorker.instances[0]!;
  worker.complete();
  const next = [body()];
  view.rerender({ source: next });
  return { view, source, next, worker };
}

describe('dense body preparation', () => {
  it('draws a 20-degree joint as tangent only for faceted stock', () => {
    const part = body('kink', 2);
    const radians = (20 * Math.PI) / 180;
    part.mesh.vertices = Float32Array.of(
      0,
      0,
      0,
      1,
      0,
      0,
      0,
      1,
      0,
      0,
      -Math.cos(radians),
      Math.sin(radians)
    );
    part.mesh.indices = Uint32Array.of(0, 1, 2, 1, 0, 3);
    part.topology = {
      faces: [0, 1].map((i) => ({
        topologyId: String(i),
        hash: i + 1,
        triangleStart: i,
        triangleCount: 1
      })),
      edges: [
        {
          topologyId: 'joint',
          hash: 3,
          adjacentFaceHashes: [1, 2],
          points: [0, 0, 0, 1, 0, 0]
        }
      ]
    };
    expect(prepareBody(part).tangentIds).toEqual(new Set());
    expect(
      prepareBody({ ...part, source: 'helical-sweep' }).tangentIds
    ).toEqual(new Set(['joint']));
  });

  it('immediately falls back if a worker fails after hand-off', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const source = [body()];
    const view = renderHook(
      ({ source }) => usePreparedBodies(source, undefined, true),
      { initialProps: { source } }
    );
    const worker = FakeWorker.instances[0]!;
    const next = [body()];
    view.rerender({ source: next });
    expect(worker.postMessage).toHaveBeenCalledOnce();
    act(() => worker.onerror?.());
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(view.result.current.preparing).toBe(false);
    expect(view.result.current.bodies).toBe(next);
  });

  it('loads the worker when editing a dense sketch and sends only the replacement mesh', () => {
    vi.stubGlobal('Worker', FakeWorker);
    // Already prepared, as by the geometry worker's display preparation.
    const source = [body()];
    preparedBodies.set(source[0]!, preparation);
    const view = renderHook(
      ({ source, editing }) => usePreparedBodies(source, undefined, editing),
      { initialProps: { source, editing: false } }
    );
    expect(FakeWorker.instances).toHaveLength(0);
    view.rerender({ source, editing: true });
    const worker = FakeWorker.instances[0]!;
    expect(worker.postMessage).not.toHaveBeenCalled();
    const next = [body()];
    view.rerender({ source: next, editing: true });
    expect(FakeWorker.instances).toHaveLength(1);
    expect(worker.posted()).toEqual([firstVertex(next)]);
    worker.complete();
    expect(view.result.current.bodies).toBe(next);
    view.rerender({ source: next, editing: false });
    expect(worker.terminate).not.toHaveBeenCalled();
    view.unmount();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('discards an unused worker and retries a failed warm-up on demand', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const small = [body('part', 10)];
    const dense = [body()];
    preparedBodies.set(dense[0]!, preparation);
    const view = renderHook(
      ({ source, editing }) => usePreparedBodies(source, undefined, editing),
      { initialProps: { source: small, editing: true } }
    );
    expect(FakeWorker.instances).toHaveLength(0);
    view.unmount();
    const edit = renderHook(
      ({ source, editing }) => usePreparedBodies(source, undefined, editing),
      { initialProps: { source: dense, editing: true } }
    );
    edit.rerender({ source: dense, editing: false });
    expect(FakeWorker.instances[0]!.terminate).toHaveBeenCalledOnce();
    edit.rerender({ source: dense, editing: true });
    const failed = FakeWorker.instances[1]!;
    act(() => failed.onerror?.());
    expect(failed.terminate).toHaveBeenCalledOnce();
    const next = [body()];
    edit.rerender({ source: next, editing: true });
    const replacement = FakeWorker.instances[2]!;
    replacement.complete();
    expect(edit.result.current.bodies).toBe(next);
    expect(failed.postMessage).not.toHaveBeenCalled();
  });

  it.each([{ color: '#abcdef' }, { name: 'Renamed dense body' }])(
    'carries installed preparation through appearance-only %j on the same render',
    (appearance) => {
      vi.stubGlobal('Worker', FakeWorker);
      const original = body();
      const first = { selection: 'old', handle: 'old' };
      const renders: unknown[] = [];
      const view = renderHook(
        ({ source, presentation }) => {
          const result = usePreparedBodies(source, presentation);
          renders.push(result);
          return result;
        },
        { initialProps: { source: [original], presentation: first } }
      );
      const worker = FakeWorker.instances[0]!;
      worker.complete([{ ...preparation }]);
      const cached = preparedBodies.get(original);
      // The renderer has installed the body and released its staging arrays.
      releasePreparedBodyGeometry(original);
      expect(cached?.geometry).toBeUndefined();
      const next = [{ ...structuredClone(original), ...appearance }];
      const presentation = { selection: 'new', handle: 'new' };
      renders.length = 0;
      view.rerender({ source: next, presentation });
      expect(renders[0]).toEqual({
        bodies: next,
        presentation,
        preparing: false,
        waiting: []
      });
      expect(view.result.current.bodies[0]).toMatchObject(appearance);
      expect(preparedBodies.get(next[0]!)).toBe(cached);
      expect(worker.postMessage).toHaveBeenCalledOnce();
    }
  );
  it.each([true, false])(
    'restores a prior dense exact mesh during refinement (cloned %s)',
    (cloned) => {
      vi.stubGlobal('Worker', FakeWorker);
      const original = body();
      original.topology = {
        faces: [
          {
            topologyId: 'face',
            hash: 17,
            triangleStart: 0,
            triangleCount: original.mesh.indices.length / 3
          }
        ],
        edges: [{ topologyId: 'edge', hash: 18, points: [0, 0, 0, 1, 0, 0] }]
      };
      const view = renderHook(({ source }) => usePreparedBodies(source), {
        initialProps: { source: [original] }
      });
      const worker = FakeWorker.instances[0]!;
      worker.complete([prepareBody(original)]);
      const geometry = preparedBodies.get(original)!.geometry;
      expect(geometry).toBeDefined();
      const edited = structuredClone(original);
      edited.mesh.vertices[0] = edited.mesh.vertices[0]! + 1;
      releasePreparedBodyGeometry(original);
      // The edited draft is already displayed while its denser refinement runs.
      view.rerender({ source: [body('part', 10)] });
      view.rerender({ source: [edited] });
      expect(view.result.current.preparing).toBe(true);
      const restored = cloned ? structuredClone(original) : original;
      view.rerender({ source: [restored] });
      expect(view.result.current.preparing).toBe(false);
      expect(view.result.current.bodies[0]).toBe(restored);
      expect(preparedBodies.get(restored)?.geometry).toBe(geometry);
      worker.complete([{ tangentIds: new Set(), silhouettes: null }]);
      expect(view.result.current.bodies[0]).toBe(restored);
      expect(worker.postMessage).toHaveBeenCalledTimes(2);
    }
  );

  it('does not carry preparation when only picking topology changes', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const original = body();
    original.topology = { faces: [], edges: [] };
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: [original] }
    });
    const worker = FakeWorker.instances[0]!;
    worker.complete();
    const next = {
      ...original,
      topology: {
        faces: [],
        edges: [{ topologyId: 'edge', hash: 1, points: [0, 0, 0, 1, 0, 0] }]
      }
    };
    view.rerender({ source: [next] });
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    expect(worker.postMessage.mock.lastCall![0].bodies[0]!.topology).toEqual({
      faces: [],
      edges: [{ topologyId: 'edge' }]
    });
    expect(view.result.current.preparing).toBe(true);
  });
  it('keeps small and large facet-reference bodies on their direct upload path', () => {
    expect(denseBodyNeedsPreparation(body('small', 20_000))).toBe(false);
    expect(
      denseBodyNeedsPreparation({
        ...body('large', 500_000),
        meshReference: true
      })
    ).toBe(false);
    vi.stubGlobal('Worker', FakeWorker);
    const source = [body('small', 10)];
    const view = renderHook(() => usePreparedBodies(source));
    expect(view.result.current).toMatchObject({
      bodies: source,
      preparing: false
    });
    expect(FakeWorker.instances).toHaveLength(0);
  });
  it('never reposts unchanged dense A when only B changes, including while in flight', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const a = body('A');
    const source = [a, body('B')];
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source }
    });
    const worker = FakeWorker.instances[0]!;
    worker.complete();
    const cached = preparedBodies.get(a);
    expect(cached).toBeDefined();
    const b2 = [a, body('B')];
    view.rerender({ source: b2 });
    const latest = [a, body('B')];
    view.rerender({ source: latest });
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    worker.complete();
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
    worker.complete();
    expect(worker.posted()).toEqual([
      firstVertex(source),
      firstVertex([b2[1]!]),
      firstVertex([latest[1]!])
    ]);
    // Each message transfers its own copies, never a projection's arrays.
    for (const [message, transfer] of worker.postMessage.mock.calls) {
      expect(transfer).toHaveLength(message.bodies.length * 2);
      for (const buffer of transfer!)
        for (const shown of [...source, ...b2, ...latest])
          expect(buffer).not.toBe(shown.mesh.vertices.buffer);
    }
    expect(preparedBodies.get(a)).toBe(cached);
    expect(view.result.current.bodies).toBe(latest);
  });
  it('shows and caches intermediate replies, skips unsent ticks, and never regresses', () => {
    const { view, source, next, worker } = start();
    expect(view.result.current.bodies).toBe(source);
    const skipped = [body()];
    view.rerender({ source: skipped });
    const latest = [body()];
    view.rerender({ source: latest });
    worker.complete();
    expect(preparedBodies.get(next[0]!)).toBe(preparation);
    expect(view.result.current).toMatchObject({
      bodies: next,
      preparing: true
    });
    expect(worker.posted().at(-1)).toEqual(firstVertex(latest));
    worker.complete();
    expect(view.result.current).toMatchObject({
      bodies: latest,
      preparing: false
    });
    // Late duplicate reply is harmless and cannot rewind the display.
    act(() => worker.reply({ id: 2, chunk: 0, prepared: [preparation] }));
    expect(view.result.current.bodies).toBe(latest);
    view.unmount();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  it('shows a first open as its chunks return, then never blanks add, merge, split, delete or undo', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const small = body('small', 10);
    const large = [body('A', 60_000), body('B', 60_000)];
    const initial = [small, ...large];
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: initial }
    });
    const worker = FakeWorker.instances[0]!;
    // Comparing ids: deep equality over large index arrays is slow.
    const ids = (bodies: readonly GeometryBodyRepresentation[]) =>
      bodies.map((shown) => shown.bodyId);
    // Nothing complete is on screen: what needs no preparation shows now.
    expect(ids(view.result.current.bodies)).toEqual(['small']);
    expect(ids(view.result.current.waiting)).toEqual(['A', 'B']);
    expect(view.result.current.preparing).toBe(true);
    // 120k triangles post as two chunks, both ahead of the worker.
    expect(worker.posted()).toEqual([
      firstVertex([large[0]!]),
      firstVertex([large[1]!])
    ]);
    worker.complete();
    expect(ids(view.result.current.bodies)).toEqual(['small', 'A']);
    expect(ids(view.result.current.waiting)).toEqual(['B']);
    expect(view.result.current.preparing).toBe(true);
    worker.complete();
    expect(view.result.current.bodies).toBe(initial);
    expect(view.result.current.waiting).toHaveLength(0);
    expect(view.result.current.preparing).toBe(false);
    // From here every change keeps the last complete frame until it is ready.
    let shown: readonly GeometryBodyRepresentation[] = initial;
    const merged = [small, body('merged')];
    const split = [small, body('left'), body('right')];
    for (const source of [
      [...initial, body('added')],
      merged,
      split,
      [small, split[1]!],
      initial
    ]) {
      view.rerender({ source });
      if (view.result.current.preparing) {
        expect(view.result.current.bodies).toBe(shown);
        expect(view.result.current.waiting).toHaveLength(0);
        worker.complete();
      }
      expect(view.result.current.bodies).toBe(source);
      expect(view.result.current.preparing).toBe(false);
      shown = source;
    }
    view.rerender({ source: [] });
    expect(view.result.current.bodies).toHaveLength(0); // An actually empty document.
  });
  it('sends a structural change at once, and shows the reply it superseded on the way', () => {
    const { view, source, next, worker } = start();
    const replacement = [body('new')];
    view.rerender({ source: replacement });
    // The replacement does not wait behind the projection it replaced.
    expect(worker.posted().at(-1)).toEqual(firstVertex(replacement));
    expect(view.result.current).toMatchObject({
      bodies: source,
      preparing: true
    });
    worker.complete();
    expect(preparedBodies.get(next[0]!)).toBe(preparation);
    // A newer complete frame than the one held, as each step was before.
    expect(view.result.current).toMatchObject({
      bodies: next,
      preparing: true
    });
    worker.complete();
    expect(view.result.current).toMatchObject({
      bodies: replacement,
      preparing: false
    });
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
  });
  it('keeps a drag moving when every preview brings a new body id', () => {
    // A fillet preview allocates a fresh result body for each step, so no two
    // previews share a body set. Each reply still reaches the screen, even
    // once a newer preview is waiting, as a step of the drag.
    const { view, worker } = start();
    worker.complete();
    const previews = Array.from({ length: 5 }, (_, step) => [
      body(`fillet-${step}`)
    ]);
    view.rerender({ source: previews[0]! });
    // The second preview replaces the first at once.
    view.rerender({ source: previews[1]! });
    expect(worker.posted().at(-1)).toEqual(firstVertex(previews[1]!));
    // A replacement finishes before the next preview is sent.
    view.rerender({ source: previews[2]! });
    expect(worker.posted().at(-1)).toEqual(firstVertex(previews[1]!));
    worker.complete();
    expect(view.result.current.bodies).toBe(previews[0]);
    worker.complete();
    expect(view.result.current.bodies).toBe(previews[1]);
    expect(worker.posted().at(-1)).toEqual(firstVertex(previews[2]!));
    view.rerender({ source: previews[3]! });
    expect(worker.posted().at(-1)).toEqual(firstVertex(previews[3]!));
    view.rerender({ source: previews[4]! });
    worker.complete();
    expect(view.result.current.bodies).toBe(previews[2]);
    worker.complete();
    expect(view.result.current.bodies).toBe(previews[3]);
    worker.complete();
    expect(view.result.current).toMatchObject({
      bodies: previews[4],
      preparing: false
    });
  });
  it('never abandons a replacement, whatever order earlier replies arrive in', () => {
    const { view, worker } = start();
    worker.complete();
    const projection = (prefix: string) =>
      ['a', 'b', 'c', 'd'].map((name) => body(`${prefix}${name}`, 100_000));
    const answer = (index: number) => {
      const { id, chunk, bodies } = worker.postMessage.mock.calls[index]![0];
      act(() =>
        worker.reply({ id, chunk, prepared: bodies.map(() => preparation) })
      );
    };
    const [first, second, third] = ['one-', 'two-', 'three-'].map(projection);
    view.rerender({ source: first! });
    answer(2);
    expect(worker.postMessage).toHaveBeenCalledTimes(5);
    view.rerender({ source: second! });
    expect(worker.postMessage).toHaveBeenCalledTimes(7);
    // The first request's next two chunks were finished before the worker
    // saw the second; their replies land after a third preview is waiting.
    view.rerender({ source: third! });
    answer(3);
    answer(4);
    expect(worker.postMessage).toHaveBeenCalledTimes(7);
    for (const index of [5, 6, 7, 8]) answer(index);
    expect(view.result.current.bodies).toBe(second);
    expect(worker.posted().slice(9)).toEqual([
      firstVertex([third![0]!]),
      firstVertex([third![1]!])
    ]);
  });
  it("sends a replacement for a removed body at once, with the removed chunk's time on top of its own", () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const small = body('small', 10);
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: [small] }
    });
    const removed = [small, body('A', 100_000), body('C', 100_000)];
    view.rerender({ source: removed });
    const worker = FakeWorker.instances[0]!;
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    const replaced = [small, body('B')];
    view.rerender({ source: replaced });
    // B is sent now, not after A and C have drained.
    expect(worker.posted()).toEqual([
      firstVertex([removed[1]!]),
      firstVertex([removed[2]!]),
      firstVertex([replaced[1]!])
    ]);
    const fallback = vi.spyOn(performance, 'mark');
    // The worker is still finishing A's chunk: B's deadline allows for it.
    act(() => {
      vi.advanceTimersByTime(
        preparationProgressDeadline([removed[1]!]) +
          preparationProgressDeadline([replaced[1]!]) -
          1
      );
    });
    expect(fallback).not.toHaveBeenCalledWith(
      'oz:viewer.preparation-fallback',
      expect.anything()
    );
    // A's chunk returns; the worker dropped C's, superseded while queued.
    worker.complete();
    const { id, chunk } = worker.postMessage.mock.calls[2]![0];
    act(() => worker.reply({ id, chunk, prepared: [preparation] }));
    expect(view.result.current).toMatchObject({
      bodies: replaced,
      preparing: false
    });
    expect(worker.terminate).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalledWith(
      'oz:viewer.preparation-fallback',
      expect.anything()
    );
  });
  it('keeps no superseded preview alive once its body id is gone', () => {
    const recorded = vi.spyOn(RecentPreparations.prototype, 'record');
    const { view, worker } = start();
    worker.complete();
    for (let step = 0; step < 5; step += 1) {
      view.rerender({ source: [body(`preview-${step}`)] });
      view.rerender({ source: [body(`preview-${step + 1}`)] });
      worker.complete();
      worker.complete();
    }
    const recent = recorded.mock.contexts[0] as RecentPreparations;
    expect(recorded.mock.contexts.every((value) => value === recent)).toBe(
      true
    );
    expect(recent.size).toBe(1);
  });
  it('sends a replacement at once even after a removed request has returned a chunk', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const small = body('small', 10);
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: [small] }
    });
    const removed = [
      small,
      body('A', 100_000),
      body('B', 100_000),
      body('C', 100_000)
    ];
    view.rerender({ source: removed });
    const worker = FakeWorker.instances[0]!;
    worker.complete();
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
    const replaced = [small, body('X')];
    view.rerender({ source: replaced });
    // X does not wait behind B and C.
    expect(worker.posted().at(-1)).toEqual(firstVertex([replaced[1]!]));
    // B's chunk, in progress, returns; the worker dropped C's.
    worker.complete();
    const { id, chunk } = worker.postMessage.mock.calls[3]![0];
    act(() => worker.reply({ id, chunk, prepared: [preparation] }));
    expect(view.result.current).toMatchObject({
      bodies: replaced,
      preparing: false
    });
  });
  it('falls back from a stalled worker during a drag, posting nothing it will never reach', () => {
    vi.useFakeTimers();
    const { view, worker } = start();
    worker.complete();
    const fallback = vi.spyOn(performance, 'mark');
    const deadline = preparationProgressDeadline([body()]);
    // The worker stops answering while a fillet drag keeps sending previews,
    // each with a new body id, faster than any deadline.
    for (let step = 0; step < 12; step += 1) {
      view.rerender({ source: [body(`stalled-${step}`)] });
      act(() => {
        vi.advanceTimersByTime(deadline / 2);
      });
    }
    // The first superseded preview's chunk never came back, so no later one
    // was sent, and the deadline it allowed ran out mid-drag.
    expect(fallback).toHaveBeenCalledWith('oz:viewer.preparation-fallback', {
      detail: { reason: 'timeout' }
    });
    expect(worker.terminate).toHaveBeenCalledOnce();
    // The first open, its replacement and two previews.
    expect(worker.postMessage).toHaveBeenCalledTimes(4);
    expect(view.result.current.preparing).toBe(false);
  });
  it('shows each step of a drag that rebuilds several dense bodies', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const projection = (prefix: string) => [
      body(`${prefix}A`, 60_000),
      body(`${prefix}B`, 60_000)
    ];
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: projection('') }
    });
    const worker = FakeWorker.instances[0]!;
    worker.complete();
    worker.complete();
    const answer = (index: number) => {
      const { id, chunk, bodies } = worker.postMessage.mock.calls[index]![0];
      act(() =>
        worker.reply({ id, chunk, prepared: bodies.map(() => preparation) })
      );
    };
    // The same bodies, rebuilt by each preview: every request finishes.
    const first = projection('');
    view.rerender({ source: first });
    answer(2);
    const second = projection('');
    view.rerender({ source: second });
    expect(worker.postMessage).toHaveBeenCalledTimes(4);
    answer(3);
    expect(view.result.current.bodies).toBe(first);
    expect(worker.posted().slice(4)).toEqual([
      firstVertex([second[0]!]),
      firstVertex([second[1]!])
    ]);
    answer(4);
    answer(5);
    expect(view.result.current.bodies).toBe(second);
    // New body ids with every preview, two chunks each. The first gives way
    // before its first chunk returns; the worker drops its second chunk.
    const fresh = [1, 2, 3].map((step) => projection(`fresh-${step}-`));
    view.rerender({ source: fresh[0]! });
    view.rerender({ source: fresh[1]! });
    expect(worker.posted().slice(6)).toEqual([
      firstVertex([fresh[0]![0]!]),
      firstVertex([fresh[0]![1]!]),
      firstVertex([fresh[1]![0]!]),
      firstVertex([fresh[1]![1]!])
    ]);
    answer(6);
    // A third preview waits for the second, which has begun to return.
    view.rerender({ source: fresh[2]! });
    answer(8);
    expect(worker.postMessage).toHaveBeenCalledTimes(10);
    answer(9);
    expect(view.result.current.bodies).toBe(fresh[1]);
    expect(worker.posted().at(-2)).toEqual(firstVertex([fresh[2]![0]!]));
    expect(worker.terminate).not.toHaveBeenCalled();
  });
  it('keeps the opening view on the latest source when an earlier one completes late', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const small = body('small', 10);
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: [body('opened')] }
    });
    const worker = FakeWorker.instances[0]!;
    const replacement = [small, body('replacement')];
    view.rerender({ source: replacement });
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    // The replaced source's only chunk returns: it must not take the screen.
    worker.complete();
    const ids = (bodies: readonly GeometryBodyRepresentation[]) =>
      bodies.map((shown) => shown.bodyId);
    expect(ids(view.result.current.bodies)).toEqual(['small']);
    expect(ids(view.result.current.waiting)).toEqual(['replacement']);
    expect(view.result.current.preparing).toBe(true);
    worker.complete();
    expect(view.result.current).toMatchObject({
      bodies: replacement,
      preparing: false
    });
  });
  it('shares a preparation in flight with a newer projection of the same mesh', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const first = body();
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source: [first] }
    });
    const worker = FakeWorker.instances[0]!;
    // Analysis republishes the body with the same display geometry.
    const republished = { ...first, volume: 2 };
    view.rerender({ source: [republished] });
    worker.complete();
    expect(preparedBodies.get(republished)).toBe(preparation);
    expect(view.result.current.bodies[0]).toBe(republished);
    expect(view.result.current.preparing).toBe(false);
    expect(worker.postMessage).toHaveBeenCalledOnce();
  });
  it.each(['reply', 'error', 'messageerror', 'timeout', 'post'] as const)(
    'recovers from worker %s without withholding current or later geometry',
    (failure) => {
      vi.useFakeTimers();
      const mark = vi.spyOn(performance, 'mark');
      const trace: FaceDragTraceEvent[] = [];
      (
        window as unknown as { __ozFaceDragTrace: unknown[] }
      ).__ozFaceDragTrace = trace;
      const { view, worker, next } = start();
      act(() => {
        if (failure === 'reply')
          worker.reply({ id: 2, chunk: 0, error: 'failed' });
        if (failure === 'error') worker.onerror!();
        if (failure === 'messageerror') worker.onmessageerror!();
        if (failure === 'timeout') {
          // Churning input must not restart the in-flight deadline.
          vi.advanceTimersByTime(preparationProgressDeadline(next) - 1);
          view.rerender({ source: [body()] });
          vi.advanceTimersByTime(1);
        }
        if (failure === 'post') {
          worker.postMessage.mockImplementation(() => {
            throw new Error('clone failed');
          });
          view.rerender({ source: [body()] });
          worker.complete();
        }
      });
      expect(view.result.current.preparing).toBe(false);
      if (failure !== 'timeout' && failure !== 'post')
        expect(view.result.current.bodies).toBe(next);
      expect(worker.terminate).toHaveBeenCalledOnce();
      const reason =
        failure === 'reply'
          ? 'bad-reply'
          : failure === 'post'
            ? 'post-failure'
            : failure;
      expect(mark).toHaveBeenCalledWith('oz:viewer.preparation-fallback', {
        detail: { reason }
      });
      expect(
        trace.filter((event) => event.kind === 'prepare-fallback')
      ).toEqual([expect.objectContaining({ message: reason })]);
      const later = [body()];
      view.rerender({ source: later });
      expect(view.result.current).toMatchObject({
        bodies: later,
        preparing: false
      });
      expect(FakeWorker.instances).toHaveLength(1);
    }
  );
  it('keeps waiting for a slow worker that makes progress, and falls back once one stalls', () => {
    vi.useFakeTimers();
    vi.stubGlobal('Worker', FakeWorker);
    const large = [body('A', 100_000), body('B', 100_000), body('C', 100_000)];
    const view = renderHook(() => usePreparedBodies(large));
    const worker = FakeWorker.instances[0]!;
    const deadline = preparationProgressDeadline([large[0]!]);
    // Each chunk lands just inside its own deadline: well past any fixed
    // whole-request timeout, but never a stall.
    for (let index = 0; index < 2; index += 1) {
      act(() => {
        vi.advanceTimersByTime(deadline - 1);
      });
      worker.complete();
      expect(view.result.current.preparing).toBe(true);
      expect(view.result.current.bodies).toEqual(large.slice(0, index + 1));
    }
    expect(worker.terminate).not.toHaveBeenCalled();
    // The third chunk never comes back.
    const fallback = vi.spyOn(performance, 'mark');
    act(() => {
      vi.advanceTimersByTime(deadline);
    });
    expect(fallback).toHaveBeenCalledWith('oz:viewer.preparation-fallback', {
      detail: { reason: 'timeout' }
    });
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(view.result.current).toMatchObject({
      bodies: large,
      preparing: false
    });
  });
  it('falls back if worker construction is unsupported', () => {
    vi.stubGlobal(
      'Worker',
      class {
        constructor() {
          throw new Error('unsupported');
        }
      }
    );
    const source = [body()];
    const view = renderHook(({ source }) => usePreparedBodies(source), {
      initialProps: { source }
    });
    expect(view.result.current).toMatchObject({
      bodies: source,
      preparing: false
    });
    const next = [body()];
    view.rerender({ source: next });
    expect(view.result.current).toMatchObject({
      bodies: next,
      preparing: false
    });
  });
  it('does not post an empty request if preparation lands between render and effects', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const source = [body()];
    preparedBodies.set(source[0]!, preparation);
    const view = renderHook(
      ({ source, cacheInLayout }) => {
        const result = usePreparedBodies(source);
        useLayoutEffect(() => {
          if (cacheInLayout) preparedBodies.set(source[0]!, preparation);
        }, [source, cacheInLayout]);
        return result;
      },
      { initialProps: { source, cacheInLayout: false } }
    );
    const next = [body()];
    view.rerender({ source: next, cacheInLayout: true });
    expect(view.result.current).toMatchObject({
      bodies: next,
      preparing: false
    });
    expect(FakeWorker.instances).toHaveLength(0);
  });

  it('records the main-thread copy-and-post duration for each chunk', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const trace: FaceDragTraceEvent[] = [];
    const scope = window as unknown as { __ozFaceDragTrace?: unknown[] };
    scope.__ozFaceDragTrace = trace;
    try {
      const source = [body()];
      const view = renderHook(({ source }) => usePreparedBodies(source), {
        initialProps: { source }
      });
      FakeWorker.instances[0]!.complete();
      view.rerender({ source: [body()] });
      expect(trace).toEqual([
        expect.objectContaining({
          kind: 'prepare-post',
          detail: { bodies: 1 }
        }),
        expect.objectContaining({ kind: 'prepare-post', detail: { bodies: 1 } })
      ]);
      expect(trace[1]!.ms).toBeGreaterThanOrEqual(0);
    } finally {
      delete scope.__ozFaceDragTrace;
    }
  });

  it('clears the deadline on completion and unmount', () => {
    vi.useFakeTimers();
    const { view, worker, next } = start();
    worker.complete();
    act(() => {
      vi.advanceTimersByTime(preparationProgressDeadline(next));
    });
    expect(worker.terminate).not.toHaveBeenCalled();
    view.rerender({ source: [body()] });
    view.unmount();
    expect(vi.getTimerCount()).toBe(0);
    expect(worker.terminate).toHaveBeenCalledOnce();
  });
  it('holds selection/highlight/handle props with the displayed projection, including intermediate replies', () => {
    vi.stubGlobal('Worker', FakeWorker);
    const original = [body()];
    const first = { selection: 'face-1', handle: 'handle-1' };
    const view = renderHook(
      ({ source, props }) => usePreparedBodies(source, props),
      {
        initialProps: { source: original, props: first }
      }
    );
    const worker = FakeWorker.instances[0]!;
    worker.complete();
    const picked = { selection: 'picked-face', handle: 'picked-handle' };
    view.rerender({ source: original, props: picked });
    const next = [body()];
    const second = { selection: 'face-2', handle: 'handle-2' };
    view.rerender({ source: next, props: second });
    expect(view.result.current.presentation).toBe(picked);
    const latest = [body()];
    const third = { selection: 'face-3', handle: 'handle-3' };
    view.rerender({ source: latest, props: third });
    worker.complete();
    expect(view.result.current.bodies).toBe(next);
    expect(view.result.current.presentation).toBe(second);
    worker.complete();
    expect(view.result.current.bodies).toBe(latest);
    expect(view.result.current.presentation).toBe(third);
  });
  it('holds the pick chip flag with the chip it describes while a commit prepares', () => {
    // ModelViewer draws the viewport chip only when `pickLabel` is set and
    // a callout is present. Read live while the callout waited here, a
    // commit that dropped the card (live: no callout, label on) paired the
    // flag with the held validating callout and lit the chip over the model.
    vi.stubGlobal('Worker', FakeWorker);
    const original = [body()];
    const validating: {
      selectionCallout: { label: string; phase: string } | null;
      pickLabel: boolean;
    } = {
      selectionCallout: { label: 'Right face', phase: 'validating' },
      pickLabel: false
    };
    const view = renderHook(
      ({ source, props }) => usePreparedBodies(source, props),
      { initialProps: { source: original, props: validating } }
    );
    FakeWorker.instances[0]!.complete();
    const committed = [body()];
    view.rerender({
      source: committed,
      props: { selectionCallout: null, pickLabel: true }
    });
    expect(view.result.current.presentation).toEqual(validating);
    FakeWorker.instances[0]!.complete();
    expect(view.result.current.bodies).toBe(committed);
    expect(view.result.current.presentation).toEqual({
      selectionCallout: null,
      pickLabel: true
    });
  });
});
