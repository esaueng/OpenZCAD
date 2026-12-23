import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  filletEdges,
  importStepBody,
  listFeaturesInOrder,
  revolveSketch,
  updateFeature
} from '@openzcad/document-core';
import {
  toBodyId,
  toSketchId,
  toUserId,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import type {
  GeometryWorkerRequest,
  GeometryWorkerResult
} from './geometryWorker';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { geometryContentKey } from './exactRebuildCache';
import { unpackReplyTopologies } from '../lib/topologyTransport';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function derived(label: string): ProjectDocument['derived'] {
  return {
    bodyRepresentations: {},
    exportableBodyIds: [],
    warnings: [label],
    updatedAt: '2026-08-01T00:00:00.000Z'
  };
}

interface FakeWorkerScope {
  postMessage: ReturnType<
    typeof vi.fn<
      (
        message: GeometryWorkerResult,
        options?: StructuredSerializeOptions
      ) => void
    >
  >;
  onmessage: ((event: MessageEvent<GeometryWorkerRequest>) => void) | null;
}

/**
 * #2974: the main thread posts each read barrier straight back, a task
 * later, behind whatever the test posted before it.
 */
function echoBarriers(scope: FakeWorkerScope): FakeWorkerScope {
  scope.postMessage.mockImplementation((message: { type: string }) => {
    if (message.type !== 'message-barrier') return;
    setTimeout(
      () =>
        scope.onmessage?.({
          data: message
        } as unknown as MessageEvent<GeometryWorkerRequest>),
      0
    );
  });
  return scope;
}

async function installWorker(
  syncDocument: (
    document: ProjectDocument
  ) => Promise<ProjectDocument['derived']>,
  adapterOverrides: Record<string, unknown> = {}
) {
  const scope: FakeWorkerScope = echoBarriers({
    postMessage: vi.fn(),
    onmessage: null
  });
  const createExactKernelAdapter = vi.fn(async () => ({
    syncDocument,
    currentMassPropertiesEpoch: vi.fn(() => 1),
    hasTransientFailures: vi.fn(() => false),
    prepareMassPropertiesForDocument: vi.fn(async () => 2),
    readCurrentMassProperties: vi.fn(() => ({
      status: 'unavailable',
      reason: 'No live solid is available.',
      epoch: 1
    })),
    exportStep: vi.fn(),
    exportStl: vi.fn(),
    exportMesh: vi.fn(),
    meshQuality: vi.fn(),
    inspectStep: vi.fn(),
    dispose: vi.fn(),
    ...adapterOverrides
  }));
  vi.stubGlobal('self', scope);
  vi.doMock('@openzcad/kernel-adapter/exact', () => ({
    createExactKernelAdapter,
    profileDirectEdits: () => () => ({ elapsedMs: 0, stages: {} })
  }));
  await import('./geometryWorker');
  return { scope, createExactKernelAdapter };
}

function post(scope: FakeWorkerScope, request: GeometryWorkerRequest): void {
  scope.onmessage?.({ data: request } as MessageEvent<GeometryWorkerRequest>);
}

/** What the main thread posts once it adopts a checked result. */
function adopt(scope: FakeWorkerScope, document: ProjectDocument): void {
  post(scope, {
    type: 'live-content',
    projectId: document.projectId,
    contentKey: geometryContentKey(document)
  });
}

/** A one-body result, drawn with a draft display mesh or at full quality. */
function releasedBody(
  bodyId: BodyId,
  label: string,
  displayQuality?: 'draft'
): ProjectDocument['derived'] {
  return {
    ...derived(label),
    bodyRepresentations: {
      [bodyId]: {
        bodyId,
        name: 'Released',
        source: 'direct-edit' as const,
        mesh: {
          kind: 'mesh' as const,
          vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
          indices: new Uint32Array([0, 1, 2])
        },
        faceCount: 1,
        color: '#ffffff',
        exportableStep: true,
        consumed: false,
        volume: 1,
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
        ...(displayQuality ? { displayQuality } : {})
      }
    }
  };
}

function boxDocument(name: string, width = 1): ProjectDocument {
  return addPrimitiveFeature(createProjectDocument(name, toUserId('user')), {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width, height: 1, depth: 1 }
  });
}

const settle = (ms = 250) => new Promise((resolve) => setTimeout(resolve, ms));

/** #3000: what the worker said will not be built without an edit or reload. */
function liveStalls(scope: FakeWorkerScope) {
  return scope.postMessage.mock.calls.flatMap(([message]) =>
    message.type === 'live-stalled' ? [message] : []
  );
}

/**
 * #2825: an active-row mesh file reads its builds' failures with the reader
 * STEP and IGES take, and hears what it holds before it is written.
 */
const ACTIVE_ROW_MESH_READING = {
  failures: expect.objectContaining({
    read: expect.any(Function) as unknown,
    rowFailure: expect.any(Function) as unknown
  }) as unknown,
  onScope: expect.any(Function) as unknown
};

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('a configuration row’s background job (#2974)', () => {
  afterEach(() => {
    if (vi.isFakeTimers()) vi.clearAllTimers();
    vi.useRealTimers();
  });

  it('starts only once the cancel and the user’s request posted before it are read, even when the worker’s timers fire first', async () => {
    // The race: the worker waited one zero-delay timer for its waiting
    // messages before a row's background build, and a browser may serve
    // that timer before them. The row then started before the cancel the
    // main thread had posted for it, and before the user's own request.
    const named = (name: string) =>
      addPrimitiveFeature(createProjectDocument(name, toUserId('user')), {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 8, depth: 6 }
      });
    const frame = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: '2026-12-10T00:00:00.000Z',
      analysis: 'pending' as const
    };
    const running = deferred<typeof frame>();
    const previewGeometry = vi
      .fn()
      .mockReturnValueOnce(running.promise)
      .mockResolvedValue(frame);
    const { scope } = await installWorker(vi.fn(), { previewGeometry });
    // The main thread holds every read barrier until the test echoes it.
    const barriers: GeometryWorkerResult[] = [];
    scope.postMessage.mockImplementation((message) => {
      if (message.type === 'message-barrier') barriers.push(message);
    });
    post(scope, {
      type: 'preview-geometry',
      requestId: 'running',
      document: named('Running')
    });
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledOnce());
    post(scope, {
      type: 'preview-geometry',
      requestId: 'row',
      document: named('Row'),
      background: true
    });
    vi.useFakeTimers();
    running.resolve(frame);
    // The browser serves every due timer before the waiting messages.
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(previewGeometry).toHaveBeenCalledOnce();
    expect(barriers).toHaveLength(1);
    // The messages the main thread posted while the first build ran, in
    // order, and then its echo of the worker's barrier.
    post(scope, { type: 'cancel', requestId: 'row' });
    post(scope, {
      type: 'preview-geometry',
      requestId: 'user',
      document: named('User')
    });
    scope.onmessage?.({
      data: barriers[0]
    } as unknown as MessageEvent<GeometryWorkerRequest>);
    await vi.advanceTimersByTimeAsync(0);
    expect(
      previewGeometry.mock.calls.map(
        ([document]) => (document as ProjectDocument).name
      )
    ).toEqual(['Running', 'User']);
  });
});

describe('geometry worker rebuild coordination', () => {
  it('warms only the latest stable preview and cancels warm-up on release', async () => {
    const base = createProjectDocument('Stable mesh', toUserId('user'));
    const document = addPrimitiveFeature(base, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 8, depth: 6 }
    });
    const frame = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending' as const
    };
    const first = deferred<typeof frame>(),
      second = deferred<typeof frame>();
    const previewGeometry = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockResolvedValue(frame);
    const refineEditPreview = vi.fn(async () => true);
    const { scope } = await installWorker(vi.fn(), {
      previewGeometry,
      refineEditPreview,
      releaseEditPreview: vi.fn()
    });
    post(scope, {
      type: 'preview-geometry',
      requestId: 'first',
      document,
      profile: true,
      deferTopology: true
    });
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledTimes(1));
    post(scope, {
      type: 'preview-geometry',
      requestId: 'second',
      document,
      profile: true,
      deferTopology: true
    });
    first.resolve(frame);
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(refineEditPreview).not.toHaveBeenCalled();
    second.resolve(frame);
    await vi.waitFor(() => expect(refineEditPreview).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.filter(
          ([m]) =>
            m.type === 'direct-edit-profile' &&
            m.operation === 'refine-edit-preview'
        )
      ).toHaveLength(1)
    );
    post(scope, {
      type: 'preview-geometry',
      requestId: 'third',
      // Live candidates regenerate the terminal feature ID for each value.
      document: addPrimitiveFeature(base, {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 11, height: 8, depth: 6 }
      }),
      deferTopology: true
    });
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledTimes(3));
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(refineEditPreview).toHaveBeenCalledOnce();
    post(scope, {
      type: 'release-edit-preview',
      requestId: 'cancel',
      document
    });
    await new Promise((resolve) => setTimeout(resolve, 180));
    expect(refineEditPreview).toHaveBeenCalledOnce();
  });
  it('prepares a checked dense body on owned buffers and keeps the cached solid intact', async () => {
    const document = boxDocument('Dense checked edit');
    const bodyId = document.bodyOrder[0]!;
    const full = releasedBody(bodyId, 'checked');
    const body = full.bodyRepresentations[bodyId]!;
    body.mesh.indices = Uint32Array.from({ length: 60_003 }, (_, i) => i % 3);
    const { scope } = await installWorker(vi.fn(async () => full));
    post(scope, {
      type: 'sync',
      document,
      requestId: 'checked',
      prepareBodyId: bodyId,
      topologyEncoding: 'json-v2'
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(([m]) => m.type === 'sync' && m.ok)
      ).toBe(true)
    );
    const [message, options] = scope.postMessage.mock.calls.find(
      ([m]) => m.type === 'sync' && m.ok
    )!;
    if (message.type !== 'sync' || !message.ok)
      throw new Error('Missing checked result');
    expect(message.prepared?.bodyId).toBe(bodyId);
    expect(message.prepared?.data.geometry?.indices.length).toBe(
      body.mesh.indices.length
    );
    expect(new Set(options?.transfer).size).toBe(options?.transfer?.length);
    const received = structuredClone(message, options);
    expect(received.derived.bodyRepresentations[bodyId]!.mesh.indices).toEqual(
      body.mesh.indices
    );
    expect(body.mesh.vertices.length).toBe(9);
    expect(body.mesh.indices.length).toBe(60_003);
  });

  it('reuses full validation for a selection demand and its idle echo without a boolean', async () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Demand cache', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 8, depth: 6 }
      }
    );
    const syncDocument = vi.fn(async () => derived('validated'));
    const { scope } = await installWorker(syncDocument);
    post(scope, { type: 'sync', document, requestId: 'validation' });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(([m]) => m.type === 'sync')
      ).toBe(true)
    );
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [document.bodyOrder[0]!]
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([m]) => m.type === 'projection-delta'
        )
      ).toBe(true)
    );
    expect(syncDocument).toHaveBeenCalledOnce();
  });
  it('releases prepared edits after an in-flight frame without publishing or loading an idle kernel', async () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Prepared cancel', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 8, depth: 6 }
      }
    );
    const frame = deferred<{
      bodyRepresentations: Record<string, never>;
      warnings: string[];
      updatedAt: string;
      analysis: 'pending';
    }>();
    const releaseEditPreview = vi.fn();
    const previewGeometry = vi.fn(() => frame.promise);
    const { scope, createExactKernelAdapter } = await installWorker(vi.fn(), {
      previewGeometry,
      releaseEditPreview
    });
    post(scope, {
      type: 'release-edit-preview',
      document,
      requestId: 'idle-release'
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(createExactKernelAdapter).not.toHaveBeenCalled();
    // A following queue job is the barrier proving the idle release finished.
    post(scope, { type: 'preview-geometry', document, requestId: 'frame' });
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledOnce());
    expect(createExactKernelAdapter).toHaveBeenCalledOnce();
    expect(releaseEditPreview).not.toHaveBeenCalled();
    post(scope, {
      type: 'release-edit-preview',
      document,
      requestId: 'cancel-release'
    });
    post(scope, {
      type: 'preview-geometry',
      document,
      requestId: 'next-gesture'
    });
    expect(releaseEditPreview).not.toHaveBeenCalled();
    frame.resolve({
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending'
    });
    await vi.waitFor(() => expect(releaseEditPreview).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledTimes(2));
    expect(releaseEditPreview.mock.invocationCallOrder[0]).toBeLessThan(
      previewGeometry.mock.invocationCallOrder[1]!
    );
    expect(
      scope.postMessage.mock.calls.filter(
        ([m]) => m.type === 'preview-geometry'
      )
    ).toHaveLength(2);
  });
  it('gives a revolve’s axis corner layout to preview and rebuild, and never answers one layout with the other', async () => {
    const sketched = addSketchFeature(
      createProjectDocument('Axis corners', toUserId('user')),
      {
        name: 'Profile',
        plane: 'XZ',
        offset: 0,
        object: {
          objectKind: 'rectangle',
          width: 5,
          height: 5,
          centerX: 2.5,
          centerY: 2.5
        }
      }
    );
    const shared = revolveSketch(sketched.document, {
      name: 'Turned',
      sketchId: sketched.sketchId,
      axis: 'vertical',
      angleDeg: 180,
      axisCorners: 'shared'
    }).document;
    const saved = structuredClone(shared);
    const layoutOf = (document: ProjectDocument) => {
      const data = listFeaturesInOrder(document).at(-1)!.data;
      if (data.featureKind !== 'revolve') throw new Error('Not a revolve.');
      return data;
    };
    delete layoutOf(saved).axisCorners;

    const built: unknown[] = [];
    const syncDocument = vi.fn(async (document: ProjectDocument) => {
      built.push(layoutOf(document).axisCorners);
      return derived('complete');
    });
    const previewGeometry = vi.fn(async (document: ProjectDocument) => {
      built.push(layoutOf(document).axisCorners);
      return {
        bodyRepresentations: {},
        warnings: [],
        updatedAt: document.derived.updatedAt,
        analysis: 'pending' as const
      };
    });
    const { scope } = await installWorker(syncDocument, { previewGeometry });
    const answered = (requestId: string) =>
      vi.waitFor(() =>
        expect(
          scope.postMessage.mock.calls.some(
            ([message]) =>
              'requestId' in message &&
              message.requestId === requestId &&
              'ok' in message &&
              message.ok
          )
        ).toBe(true)
      );
    post(scope, {
      type: 'preview-geometry',
      document: shared,
      requestId: 'frame'
    });
    await answered('frame');
    post(scope, { type: 'sync', document: shared, requestId: 'shared' });
    await answered('shared');
    post(scope, { type: 'sync', document: saved, requestId: 'saved' });
    await answered('saved');
    post(scope, { type: 'sync', document: shared, requestId: 'again' });
    await answered('again');
    // The last is the first one's kept result, not a fourth build.
    expect(built).toEqual(['shared', 'shared', undefined]);
  });

  it('uses geometry-only work for drag frames and full analysis for a later commit', async () => {
    const document = addPrimitiveFeature(
      createProjectDocument('Drag frames', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 8, depth: 6 }
      }
    );
    const geometry = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending' as const
    };
    const syncDocument = vi.fn(async () => derived('complete'));
    const previewGeometry = vi.fn(async () => geometry);
    const { scope } = await installWorker(syncDocument, { previewGeometry });
    post(scope, { type: 'preview-geometry', document, requestId: 'frame' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'preview-geometry',
        ok: true,
        requestId: 'frame',
        geometry,
        // Worker-side durations for drag tracing (faceDragTrace.ts).
        timings: {
          queueMs: expect.any(Number) as unknown,
          kernelMs: expect.any(Number) as unknown,
          yields: expect.any(Number) as unknown,
          yieldMs: expect.any(Number) as unknown
        }
      })
    );
    expect(syncDocument).not.toHaveBeenCalled();
    expect(previewGeometry).toHaveBeenCalledExactlyOnceWith(
      document,
      expect.objectContaining({
        cancellation: expect.any(Object) as unknown,
        yieldControl: expect.any(Function) as unknown
      })
    );
    post(scope, { type: 'sync', document, requestId: 'commit' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' &&
            message.ok &&
            message.requestId === 'commit'
        )
      ).toBe(true)
    );
  });

  it('says when a text face a preview was built without has loaded, and nothing when none does', async () => {
    // A preview is never run again by the worker: a row drawn beside the
    // model from one built before its font landed has to be asked for again.
    const geometry = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: '2026-01-01T00:00:00.000Z',
      analysis: 'pending' as const
    };
    const arrivals = (scope: FakeWorkerScope) =>
      scope.postMessage.mock.calls.filter(
        ([message]) => message.type === 'fonts-arrived'
      ).length;
    const previewed = async (scope: FakeWorkerScope) => {
      post(scope, {
        type: 'preview-geometry',
        document: boxDocument('Row'),
        requestId: 'row'
      });
      await vi.waitFor(() =>
        expect(
          scope.postMessage.mock.calls.some(
            ([message]) => message.type === 'preview-geometry' && message.ok
          )
        ).toBe(true)
      );
    };

    const landing = deferred<boolean>();
    vi.doMock('../lib/textFonts', () => ({
      preloadDocumentFonts: vi.fn(async () => undefined),
      documentFontsArrived: vi.fn(() => landing.promise)
    }));
    const waiting = await installWorker(
      vi.fn(async () => derived('complete')),
      { previewGeometry: vi.fn(async () => geometry) }
    );
    await previewed(waiting.scope);
    // Built and answered while the face is still on its way.
    expect(arrivals(waiting.scope)).toBe(0);
    landing.resolve(true);
    await vi.waitFor(() => expect(arrivals(waiting.scope)).toBe(1));

    vi.resetModules();
    vi.doMock('../lib/textFonts', () => ({
      preloadDocumentFonts: vi.fn(async () => undefined),
      documentFontsArrived: vi.fn(async () => false)
    }));
    const settled = await installWorker(
      vi.fn(async () => derived('complete')),
      { previewGeometry: vi.fn(async () => geometry) }
    );
    await previewed(settled.scope);
    await settle(20);
    expect(arrivals(settled.scope)).toBe(0);
  });

  it('rejects a failed geometry preview through its own protocol', async () => {
    const document = createProjectDocument('Failed frame', toUserId('user'));
    const { scope } = await installWorker(vi.fn(), {
      previewGeometry: vi.fn(async () => {
        throw new Error('Exact edit refused.');
      })
    });
    post(scope, { type: 'preview-geometry', document, requestId: 'frame' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'preview-geometry',
        ok: false,
        requestId: 'frame',
        error: 'Exact edit refused.'
      })
    );
  });
  it('preloads text fonts before a mass query must restore exact history', async () => {
    const preloadDocumentFonts = vi.fn(async () => undefined);
    vi.doMock('../lib/textFonts', () => ({ preloadDocumentFonts }));
    try {
      const prepareMassPropertiesForDocument = vi.fn(async () => 3);
      const { scope } = await installWorker(async () => derived('exact'), {
        currentMassPropertiesEpoch: () => null,
        prepareMassPropertiesForDocument
      });
      const box = addPrimitiveFeature(
        createProjectDocument('Text mass', toUserId('user')),
        {
          name: 'Box',
          primitiveKind: 'box',
          dimensions: { width: 1, height: 1, depth: 1 }
        }
      );
      const document = addSketchFeature(box, {
        name: 'Label',
        planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
        objects: [
          {
            objectKind: 'text',
            text: 'A',
            fontFamily: 'open-sans',
            fontStyle: 'regular',
            size: 10,
            x: 0,
            y: 0
          }
        ]
      }).document;
      post(scope, {
        type: 'mass-properties',
        document,
        bodyId: document.bodyOrder[0]!,
        requestId: 'text-mass'
      });
      await vi.waitFor(() =>
        expect(prepareMassPropertiesForDocument).toHaveBeenCalledWith(document)
      );
      expect(preloadDocumentFonts).toHaveBeenCalledWith(document);
      expect(preloadDocumentFonts.mock.invocationCallOrder[0]).toBeLessThan(
        prepareMassPropertiesForDocument.mock.invocationCallOrder[0]!
      );
    } finally {
      vi.doUnmock('../lib/textFonts');
    }
  });
  it('answers everything Draw reads of a row from one row build (#2463)', async () => {
    const drawConfigurationRow = vi.fn(async () => ({
      kind: 'failed',
      stage: 'build',
      reason: 'Above cannot be solved: the edge moved.',
      sketchId: 'sketch_above',
      transient: false
    }));
    const { scope } = await installWorker(async () => derived('exact'), {
      drawConfigurationRow
    });
    const document = createProjectDocument('Row status', toUserId('user'));
    post(scope, {
      type: 'draw-row',
      document,
      rowId: 'row_wide',
      request: { bodyIds: [], sections: [] },
      requestId: 'draw-row'
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'draw-row',
          ok: true,
          requestId: 'draw-row',
          result: expect.objectContaining<Record<string, unknown>>({
            kind: 'failed',
            stage: 'build'
          }) as unknown
        })
      )
    );
    expect(drawConfigurationRow).toHaveBeenCalledWith(
      document,
      'row_wide',
      { bodyIds: [], sections: [] },
      // #2552: with turns for the worker's messages, so a cancel can stop
      // the row's solve and build part way.
      expect.objectContaining({
        cancellation: expect.anything() as unknown,
        yieldControl: expect.any(Function) as unknown
      })
    );
  });
  it('reads current mass without replay and prepares exact history after a cached undo or export', async () => {
    let epoch: number | null = 1;
    const syncDocument = vi.fn(async () => derived('exact'));
    const prepareMassPropertiesForDocument = vi.fn(async () => {
      epoch = (epoch ?? 1) + 1;
      return epoch;
    });
    const readCurrentMassProperties = vi.fn(() => ({
      status: 'unavailable',
      reason: 'No live solid is available.',
      epoch
    }));
    const { scope } = await installWorker(syncDocument, {
      currentMassPropertiesEpoch: () => epoch,
      prepareMassPropertiesForDocument,
      readCurrentMassProperties
    });
    const first = addPrimitiveFeature(
      createProjectDocument('Mass cache', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    const bodyId = first.bodyOrder[0]!;
    const edited = updateFeature(first, {
      featureId: listFeaturesInOrder(first)[0]!.featureId,
      data: { dimensions: { width: 2, height: 1, depth: 1 } }
    });
    post(scope, { type: 'sync', document: first, requestId: 'first' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledTimes(1));
    post(scope, {
      type: 'mass-properties',
      document: first,
      bodyId,
      requestId: 'mass-current'
    });
    await vi.waitFor(() =>
      expect(readCurrentMassProperties).toHaveBeenCalledTimes(1)
    );
    expect(prepareMassPropertiesForDocument).not.toHaveBeenCalled();

    post(scope, { type: 'sync', document: edited, requestId: 'edited' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledTimes(2));
    post(scope, { type: 'sync', document: first, requestId: 'cached-undo' });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' &&
            message.ok &&
            message.requestId === 'cached-undo'
        )
      ).toBe(true)
    );
    expect(syncDocument).toHaveBeenCalledTimes(2);
    post(scope, {
      type: 'mass-properties',
      document: first,
      bodyId,
      requestId: 'mass-undo'
    });
    await vi.waitFor(() =>
      expect(prepareMassPropertiesForDocument).toHaveBeenCalledTimes(1)
    );
    expect(prepareMassPropertiesForDocument).toHaveBeenCalledWith(first);

    epoch = null; // An export retires the exact handles even when the derived LRU still hits.
    post(scope, {
      type: 'mass-properties',
      document: first,
      bodyId,
      requestId: 'mass-after-export'
    });
    await vi.waitFor(() =>
      expect(prepareMassPropertiesForDocument).toHaveBeenCalledTimes(2)
    );
    expect(readCurrentMassProperties).toHaveBeenCalledTimes(3);
  });

  it('recovers a version-only cache hit using the typed stale result', async () => {
    const readCurrentMassProperties = vi
      .fn()
      .mockReturnValueOnce({
        status: 'unavailable',
        code: 'stale',
        reason: 'The body geometry changed.',
        epoch: 1
      })
      .mockReturnValueOnce({
        status: 'unavailable',
        code: 'unsupported',
        reason: 'No live solid is available.',
        epoch: 2
      });
    const prepareMassPropertiesForDocument = vi.fn(async () => 2);
    const { scope } = await installWorker(async () => derived('exact'), {
      readCurrentMassProperties,
      prepareMassPropertiesForDocument
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Version-only mass', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    post(scope, { type: 'sync', document, requestId: 'initial' });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' &&
            message.ok &&
            message.requestId === 'initial'
        )
      ).toBe(true)
    );
    const later = { ...document, version: document.version + 1 };
    post(scope, {
      type: 'mass-properties',
      document: later,
      bodyId: later.bodyOrder[0]!,
      requestId: 'version-only'
    });
    await vi.waitFor(() =>
      expect(prepareMassPropertiesForDocument).toHaveBeenCalledWith(later)
    );
    expect(readCurrentMassProperties).toHaveBeenCalledTimes(2);
  });
  it('announces a mass query as a rebuild before it restores exact history', async () => {
    const restore = deferred<number>();
    const prepareMassPropertiesForDocument = vi.fn(() => restore.promise);
    const { scope } = await installWorker(async () => derived('exact'), {
      currentMassPropertiesEpoch: () => null,
      prepareMassPropertiesForDocument
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Long mass', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    post(scope, {
      type: 'mass-properties',
      document,
      bodyId: document.bodyOrder[0]!,
      requestId: 'long-mass'
    });
    await vi.waitFor(() =>
      expect(prepareMassPropertiesForDocument).toHaveBeenCalled()
    );
    // The host watchdog budgets a silent replay by the last announced
    // phase; a restore left at `starting` would get fifteen seconds.
    const phases = scope.postMessage.mock.calls.flatMap(([message]) =>
      message.type === 'state' && message.requestId === 'long-mass'
        ? [message.phase]
        : []
    );
    expect(phases.at(-1)).toBe('rebuilding');
    restore.resolve(2);
  });
  it('transfers each owned mesh buffer once without detaching adapter or cached meshes', async () => {
    const bodyId = toBodyId('body_transfer');
    const aliasId = toBodyId('body_alias');
    const mesh = {
      kind: 'mesh' as const,
      vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      indices: new Uint32Array([0, 1, 2])
    };
    const body = {
      bodyId,
      name: 'Triangle',
      source: 'primitive' as const,
      mesh,
      faceCount: 1,
      color: '#ffffff',
      exportableStep: true,
      consumed: false,
      volume: 0,
      topology: { faces: [], edges: [], reference: undefined },
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }
    };
    const projection: ProjectDocument['derived'] = {
      ...derived('meshes'),
      bodyRepresentations: {
        [bodyId]: body,
        [aliasId]: {
          ...body,
          bodyId: aliasId,
          topology: { faces: [], edges: [] }
        }
      }
    };
    const syncDocument = vi.fn(async () => projection);
    const { scope } = await installWorker(syncDocument);
    const received: ProjectDocument['derived'][] = [];
    scope.postMessage.mockImplementation((message, options) => {
      if (message.type !== 'sync' || !message.ok) return;
      expect(options?.transfer).toHaveLength(2);
      const copy = structuredClone(message, options);
      if (message.requestId !== 'first') {
        const encoded = copy.topologyJson?.[bodyId];
        if (message.requestId === 'utf8-v1') {
          expect(encoded).toBeInstanceOf(Uint8Array);
        } else {
          expect(typeof encoded).toBe('string');
        }
        expect(copy.topologyUndefined).toBeDefined();
        unpackReplyTopologies(
          copy.derived,
          copy.topologyJson,
          copy.topologyUndefined
        );
      } else expect(copy.topologyJson).toBeUndefined();
      expect(
        message.derived.bodyRepresentations[bodyId]!.mesh.vertices.byteLength
      ).toBe(0);
      expect(
        message.derived.bodyRepresentations[bodyId]!.mesh.indices.byteLength
      ).toBe(0);
      received.push(copy.derived);
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Transport', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    for (const requestId of ['first', 'json-v2', 'utf8-v1'] as const) {
      post(scope, {
        type: 'sync',
        document,
        requestId,
        ...(requestId === 'first' ? {} : { topologyEncoding: requestId })
      });
      await vi.waitFor(() =>
        expect(
          scope.postMessage.mock.calls.some(
            ([message]) =>
              message.type === 'sync' && message.requestId === requestId
          )
        ).toBe(true)
      );
    }
    expect(received).toHaveLength(3);
    expect(received[2]).toStrictEqual(received[0]);
    expect(syncDocument).toHaveBeenCalledOnce();
    for (const result of received) {
      expect(result.bodyRepresentations[bodyId]!.mesh).toEqual(mesh);
      expect(result.bodyRepresentations[aliasId]!.mesh.vertices.buffer).toBe(
        result.bodyRepresentations[bodyId]!.mesh.vertices.buffer
      );
    }
    // postMessage still owns the entire received result. Only the worker's
    // preparation copy borrows metadata; no caller can mutate the cache.
    received[0]!.bodyRepresentations[bodyId]!.bbox.min.x = 42;
    received[0]!.warnings.push('caller mutation');
    received[0]!.bodyRepresentations[bodyId]!.topology!.faces.push({} as never);
    expect(received[1]!.bodyRepresentations[bodyId]!.topology!.faces).toEqual(
      []
    );
    expect(received[1]!.bodyRepresentations[bodyId]!.bbox.min.x).toBe(0);
    expect(received[1]!.warnings).toEqual(['meshes']);
    expect(projection.bodyRepresentations[bodyId]!.bbox.min.x).toBe(0);
    expect(projection.warnings).toEqual(['meshes']);
    expect(mesh.vertices.byteLength).toBe(36);
    expect(mesh.indices.byteLength).toBe(12);
  });

  it('never transfers the buffers it shares with retained measurements', async () => {
    // The adapter runs with `shareRetainedMeasurements`: what it returns may
    // be the very buffers it keeps for the next sync. A transfer of those
    // detached them, and the next clone of the cache failed outright.
    const bodyId = toBodyId('body_retained');
    const body = (vertices: number[], displayQuality?: 'draft') => ({
      bodyId,
      name: 'Released',
      source: 'direct-edit' as const,
      mesh: {
        kind: 'mesh' as const,
        vertices: new Float32Array(vertices),
        indices: new Uint32Array([0, 1, 2])
      },
      faceCount: 1,
      color: '#ffffff',
      exportableStep: true,
      consumed: false,
      volume: 1,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
      ...(displayQuality ? { displayQuality } : {})
    });
    const draft: ProjectDocument['derived'] = {
      ...derived('released'),
      bodyRepresentations: {
        [bodyId]: body([0, 0, 0, 1, 0, 0, 0, 1, 0], 'draft')
      }
    };
    const refined: ProjectDocument['derived'] = {
      ...derived('released'),
      bodyRepresentations: { [bodyId]: body([0, 0, 0, 2, 0, 0, 0, 2, 0]) }
    };
    const retained = refined.bodyRepresentations[bodyId]!.mesh;
    const syncDocument = vi
      .fn()
      .mockResolvedValueOnce(draft)
      .mockResolvedValue(refined);
    const { scope } = await installWorker(syncDocument);
    // Deliver as postMessage would: transferred buffers leave the worker.
    scope.postMessage.mockImplementation((message, options) => {
      structuredClone(message, options);
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Shared release', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    post(scope, {
      type: 'sync',
      document,
      requestId: 'commit',
      proposeCarry: true
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' && message.requestId === 'commit'
        )
      ).toBe(true)
    );
    adopt(scope, document);
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) => message.type === 'display-refined'
        )
      ).toBe(true)
    );
    expect(retained.vertices.byteLength).toBe(36);
    expect(retained.indices.byteLength).toBe(12);
    // The cached refined result still serves a request.
    post(scope, {
      type: 'sync',
      document,
      requestId: 'again',
      proposeCarry: true
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' &&
            message.requestId === 'again' &&
            message.ok
        )
      ).toBe(true)
    );
    expect(retained.vertices.byteLength).toBe(36);
  });

  it('posts a draft release once, then its full-quality display, and never caches the draft', async () => {
    const bodyId = toBodyId('body_draft');
    const body = (vertices: number[], displayQuality?: 'draft') => ({
      bodyId,
      name: 'Released',
      source: 'direct-edit' as const,
      mesh: {
        kind: 'mesh' as const,
        vertices: new Float32Array(vertices),
        indices: new Uint32Array([0, 1, 2])
      },
      faceCount: 1,
      color: '#ffffff',
      exportableStep: true,
      consumed: false,
      volume: 1,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
      ...(displayQuality ? { displayQuality } : {})
    });
    const draft: ProjectDocument['derived'] = {
      ...derived('released'),
      bodyRepresentations: {
        [bodyId]: body([0, 0, 0, 1, 0, 0, 0, 1, 0], 'draft')
      }
    };
    const refined: ProjectDocument['derived'] = {
      ...derived('released'),
      bodyRepresentations: { [bodyId]: body([0, 0, 0, 2, 0, 0, 0, 2, 0]) }
    };
    const syncDocument = vi
      .fn()
      .mockResolvedValueOnce(draft)
      .mockResolvedValue(refined);
    const { scope } = await installWorker(syncDocument);
    const document = addPrimitiveFeature(
      createProjectDocument('Draft release', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    post(scope, {
      type: 'sync',
      document,
      requestId: 'commit',
      proposeCarry: true
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' && message.requestId === 'commit'
        )
      ).toBe(true)
    );
    // Not refined before the main thread shows it: re-syncing a result it
    // never adopted would rewind the kernel away from what is on screen.
    await settle();
    expect(syncDocument).toHaveBeenCalledOnce();
    adopt(scope, document);
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) => message.type === 'display-refined'
        )
      ).toBe(true)
    );
    const messages = scope.postMessage.mock.calls.map(([message]) => message);
    const commit = messages.find(
      (message) => message.type === 'sync' && message.requestId === 'commit'
    ) as Extract<GeometryWorkerResult, { type: 'sync'; ok: true }>;
    expect(commit.derived.bodyRepresentations[bodyId]!.displayQuality).toBe(
      'draft'
    );
    // Accepted first; the refinement follows it as quiet explicit work.
    expect(messages.indexOf(commit)).toBeLessThan(
      messages.findIndex((message) => message.type === 'display-refined')
    );
    const refinedMessage = messages.find(
      (message) => message.type === 'display-refined'
    ) as Extract<GeometryWorkerResult, { type: 'display-refined' }>;
    expect(refinedMessage).toMatchObject({
      projectId: document.projectId,
      version: document.version
    });
    expect(
      refinedMessage.derived.bodyRepresentations[bodyId]!.displayQuality
    ).toBeUndefined();
    // The refinement re-ran the same request: same carry proposal.
    expect(syncDocument).toHaveBeenCalledTimes(2);
    expect(syncDocument.mock.calls[1]![4]).toMatchObject({
      proposeCarry: true,
      displayRefinement: true
    });
    // The same request again is served the refined result from the cache.
    post(scope, {
      type: 'sync',
      document,
      requestId: 'again',
      proposeCarry: true
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' && message.requestId === 'again'
        )
      ).toBe(true)
    );
    expect(syncDocument).toHaveBeenCalledTimes(2);
    const again = scope.postMessage.mock.calls
      .map(([message]) => message)
      .find(
        (message) => message.type === 'sync' && message.requestId === 'again'
      ) as Extract<GeometryWorkerResult, { type: 'sync'; ok: true }>;
    expect(
      again.derived.bodyRepresentations[bodyId]!.displayQuality
    ).toBeUndefined();
  });

  it('refines a draft release only while idle, after a gesture that took the worker ends', async () => {
    const bodyId = toBodyId('body_idle_draft');
    const body = (displayQuality?: 'draft') => ({
      bodyId,
      name: 'Released',
      source: 'direct-edit' as const,
      mesh: {
        kind: 'mesh' as const,
        vertices: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        indices: new Uint32Array([0, 1, 2])
      },
      faceCount: 1,
      color: '#ffffff',
      exportableStep: true,
      consumed: false,
      volume: 1,
      bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } },
      ...(displayQuality ? { displayQuality } : {})
    });
    const syncDocument = vi
      .fn()
      .mockResolvedValueOnce({
        ...derived('released'),
        bodyRepresentations: { [bodyId]: body('draft') }
      })
      .mockResolvedValue({
        ...derived('released'),
        bodyRepresentations: { [bodyId]: body() }
      });
    const frame = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: '2026-08-01T00:00:00.000Z',
      analysis: 'pending' as const
    };
    const previewGeometry = vi.fn(async () => frame);
    const { scope } = await installWorker(syncDocument, {
      previewGeometry,
      releaseEditPreview: vi.fn()
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Idle refinement', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    const refinedPosts = () =>
      scope.postMessage.mock.calls.filter(
        ([message]) => message.type === 'display-refined'
      ).length;
    post(scope, { type: 'sync', document, requestId: 'commit' });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            message.type === 'sync' && message.requestId === 'commit'
        )
      ).toBe(true)
    );
    adopt(scope, document);
    // The hand takes the handle again at once: its frames hold the
    // refinement back for as long as the gesture lasts, a pause and a
    // dropped frame included.
    post(scope, {
      type: 'preview-geometry',
      requestId: 'frame',
      document,
      deferTopology: true
    });
    await vi.waitFor(() => expect(previewGeometry).toHaveBeenCalledOnce());
    post(scope, { type: 'cancel', requestId: 'dropped-frame' });
    await settle();
    expect(syncDocument).toHaveBeenCalledOnce();
    expect(refinedPosts()).toBe(0);
    // The gesture ends without an edit: the release it left is refined.
    post(scope, { type: 'release-edit-preview', requestId: 'end', document });
    await vi.waitFor(() => expect(refinedPosts()).toBe(1));
    expect(syncDocument).toHaveBeenCalledTimes(2);
  });

  it('drops a draft refinement once a later commit is live, and holds it while that commit awaits adoption', async () => {
    const bodyId = toBodyId('body_retired_draft');
    const first = boxDocument('First release');
    const second = boxDocument('Second release', 2);
    let firstSyncs = 0;
    const syncDocument = vi.fn(async (document: ProjectDocument) =>
      document === first
        ? releasedBody(
            bodyId,
            'first',
            firstSyncs++ === 0 ? 'draft' : undefined
          )
        : releasedBody(bodyId, 'second')
    );
    const { scope } = await installWorker(syncDocument);
    const synced = (requestId: string) =>
      vi.waitFor(() =>
        expect(
          scope.postMessage.mock.calls.some(
            ([message]) =>
              message.type === 'sync' && message.requestId === requestId
          )
        ).toBe(true)
      );
    post(scope, { type: 'sync', document: first, requestId: 'first' });
    await synced('first');
    adopt(scope, first);
    // The next release is checked at once and lands at full quality.
    post(scope, { type: 'sync', document: second, requestId: 'second' });
    await synced('second');
    // Until the main thread adopts it, the first draft is not re-synced.
    await settle();
    expect(syncDocument).toHaveBeenCalledTimes(2);
    adopt(scope, second);
    await settle(1_300);
    // Retired: never re-synced, so the kernel keeps the live commit.
    expect(syncDocument).toHaveBeenCalledTimes(2);
    expect(
      scope.postMessage.mock.calls.some(
        ([message]) => message.type === 'display-refined'
      )
    ).toBe(false);
  });

  it('refines a live draft once a checked sync nobody adopts stops holding it', async () => {
    const bodyId = toBodyId('body_held_draft');
    const live = boxDocument('Live release');
    const copy = boxDocument('Copied part', 3);
    let liveSyncs = 0;
    const syncDocument = vi.fn(async (document: ProjectDocument) =>
      document === live
        ? releasedBody(bodyId, 'live', liveSyncs++ === 0 ? 'draft' : undefined)
        : releasedBody(bodyId, 'copy')
    );
    const { scope } = await installWorker(syncDocument);
    post(scope, { type: 'sync', document: live, requestId: 'live' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    await settle(0);
    adopt(scope, live);
    post(scope, { type: 'sync', document: copy, requestId: 'copy' });
    await vi.waitFor(
      () =>
        expect(
          scope.postMessage.mock.calls.some(
            ([message]) => message.type === 'display-refined'
          )
        ).toBe(true),
      { timeout: 3_000 }
    );
    expect(syncDocument).toHaveBeenCalledTimes(3);
    expect(syncDocument.mock.calls[2]![0]).toBe(live);
  });

  it('retries a refinement that failed, so a draft never stays on screen', async () => {
    const bodyId = toBodyId('body_retried_draft');
    const document = boxDocument('Retried release');
    const syncDocument = vi
      .fn()
      .mockResolvedValueOnce(releasedBody(bodyId, 'draft', 'draft'))
      .mockRejectedValueOnce(new Error('Draft display refinement failed.'))
      .mockResolvedValue(releasedBody(bodyId, 'refined'));
    const { scope } = await installWorker(syncDocument);
    post(scope, { type: 'sync', document, requestId: 'commit' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    await settle(0);
    adopt(scope, document);
    await vi.waitFor(
      () =>
        expect(
          scope.postMessage.mock.calls.some(
            ([message]) => message.type === 'display-refined'
          )
        ).toBe(true),
      { timeout: 3_000 }
    );
    expect(syncDocument).toHaveBeenCalledTimes(3);
    expect(liveStalls(scope)).toEqual([]);
  });

  it('says a live draft stalled once its refinement failed twice (#3000)', async () => {
    const bodyId = toBodyId('body_unrefined_draft');
    const document = boxDocument('Unrefined release');
    const syncDocument = vi
      .fn()
      .mockResolvedValueOnce(releasedBody(bodyId, 'draft', 'draft'))
      .mockRejectedValue(new Error('Draft display refinement failed'));
    const { scope } = await installWorker(syncDocument);
    post(scope, { type: 'sync', document, requestId: 'commit' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    await settle(0);
    adopt(scope, document);
    await vi.waitFor(() => expect(liveStalls(scope)).toHaveLength(1), {
      timeout: 3_000
    });
    expect(syncDocument).toHaveBeenCalledTimes(3);
    expect(liveStalls(scope)[0]).toEqual({
      type: 'live-stalled',
      projectId: document.projectId,
      version: document.version,
      liveSequence: 0,
      contentKey: geometryContentKey(document),
      reason: expect.stringContaining(
        'display could not be built: Draft display refinement failed.'
      ) as unknown
    });
    expect(
      scope.postMessage.mock.calls.some(
        ([message]) => message.type === 'display-refined'
      )
    ).toBe(false);
  });

  it('does not load the exact-kernel chunk for an empty project', async () => {
    const { scope, createExactKernelAdapter } = await installWorker(async () =>
      derived('unexpected')
    );
    const document = createProjectDocument('Empty', toUserId('user'));
    post(scope, { type: 'sync', document });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'projection-delta' })
      )
    );
    expect(createExactKernelAdapter).not.toHaveBeenCalled();
  });

  it('tags rebuild progress with the request identity', async () => {
    const progress = {
      stage: 'feature' as const,
      name: 'Box',
      index: 1,
      total: 1,
      status: 'started' as const
    };
    const { scope } = await installWorker(
      async (_document, onProgress?: (event: typeof progress) => void) => {
        onProgress?.(progress);
        return derived('done');
      }
    );
    const document = addPrimitiveFeature(
      createProjectDocument('Progress', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    post(scope, { type: 'sync', document, requestId: 'progress-request' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'state',
          phase: 'rebuilding',
          projectId: document.projectId,
          version: document.version,
          requestId: 'progress-request',
          progress
        })
      )
    );
  });

  it('keeps selected analysis separate from ordinary rebuild cache entries', async () => {
    const syncDocument = vi.fn(async () => derived('done'));
    const { scope } = await installWorker(syncDocument);
    const document = addPrimitiveFeature(
      createProjectDocument('Analysis', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const analysis = {
      bodyId: String(document.bodyOrder[0]),
      faceHashes: [123, 456]
    };
    for (const [requestId, scopeAnalysis] of [
      ['normal', undefined],
      ['selected', analysis],
      ['normal-again', undefined]
    ] as const) {
      post(scope, {
        type: 'sync',
        document,
        requestId,
        ...(scopeAnalysis ? { analysis: scopeAnalysis } : {})
      });
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'sync', ok: true, requestId })
        )
      );
    }
    expect(syncDocument).toHaveBeenCalledTimes(2);
    expect(syncDocument).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      expect.any(Function),
      undefined,
      analysis,
      // Every sync rebuild carries a cancellation signal (queued-cancel set
      // plus broadcast gate); the analysis still travels as its own argument.
      expect.any(Object)
    );
  });

  it('executes identical explicit syncs once and clones cached results', async () => {
    const first = deferred<ProjectDocument['derived']>();
    const syncDocument = vi.fn(() => first.promise);
    const { scope } = await installWorker(syncDocument);
    const document = addPrimitiveFeature(
      createProjectDocument('Cached', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, { type: 'sync', document, requestId: 'left' });
    post(scope, { type: 'sync', document, requestId: 'right' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    first.resolve(derived('shared'));

    await vi.waitFor(() => {
      const results = scope.postMessage.mock.calls
        .map(([message]) => message)
        .filter(
          (message) =>
            message.type === 'sync' && message.ok && message.requestId
        );
      expect(results).toHaveLength(2);
    });
    expect(syncDocument).toHaveBeenCalledOnce();
    const results = scope.postMessage.mock.calls
      .map(([message]) => message)
      .filter(
        (
          message
        ): message is Extract<
          GeometryWorkerResult,
          { type: 'sync'; ok: true }
        > => message.type === 'sync' && message.ok
      );
    expect(results[0]!.derived).not.toBe(results[1]!.derived);
  });

  it('loads the kernel on a prepare without queuing or reporting anything', async () => {
    const syncDocument = vi.fn(async () => derived('prepared'));
    const { scope, createExactKernelAdapter } =
      await installWorker(syncDocument);

    post(scope, { type: 'prepare-kernel' });
    await vi.waitFor(() =>
      expect(createExactKernelAdapter).toHaveBeenCalledOnce()
    );
    expect(scope.postMessage).not.toHaveBeenCalled();
    expect(syncDocument).not.toHaveBeenCalled();

    // The rebuild that follows takes the kernel the prepare loaded.
    const document = addPrimitiveFeature(
      createProjectDocument('Prepared', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, { type: 'sync', document, requestId: 'after-prepare' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'sync',
          ok: true,
          requestId: 'after-prepare'
        })
      )
    );
    expect(createExactKernelAdapter).toHaveBeenCalledOnce();
  });

  it('gives the adapter the sketch solve every build of another row runs (#2464)', async () => {
    const { scope, createExactKernelAdapter } = await installWorker(vi.fn());
    post(scope, { type: 'prepare-kernel' });
    await vi.waitFor(() =>
      expect(createExactKernelAdapter).toHaveBeenCalledOnce()
    );
    const [options] = createExactKernelAdapter.mock.calls[0] as unknown as [
      {
        solveConfigurationRowSketches?: (
          source: ProjectDocument,
          row: ProjectDocument,
          solve: () => Promise<never>
        ) => Promise<{
          document: ProjectDocument;
          drivenSketchIds: readonly string[];
          updates: readonly unknown[];
        }>;
      }
    ];
    expect(options.solveConfigurationRowSketches).toBeTypeOf('function');
    // The model itself has nothing to solve: it comes back as it is.
    const document = createProjectDocument('Row', toUserId('user'));
    const solve = vi.fn<() => Promise<never>>();
    await expect(
      options.solveConfigurationRowSketches!(document, document, solve)
    ).resolves.toEqual({ document, drivenSketchIds: [], updates: [] });
    expect(solve).not.toHaveBeenCalled();
  });

  it('retries a failed prepare on the next rebuild', async () => {
    const scope: FakeWorkerScope = echoBarriers({
      postMessage: vi.fn(),
      onmessage: null
    });
    const syncDocument = vi.fn(async () => derived('recovered'));
    const createExactKernelAdapter = vi
      .fn()
      .mockRejectedValueOnce(new Error('WASM chunk fetch failed'))
      .mockResolvedValue({
        syncDocument,
        currentMassPropertiesEpoch: vi.fn(() => 1),
        hasTransientFailures: vi.fn(() => false),
        dispose: vi.fn()
      });
    vi.stubGlobal('self', scope);
    vi.doMock('@openzcad/kernel-adapter/exact', () => ({
      createExactKernelAdapter
    }));
    await import('./geometryWorker');

    post(scope, { type: 'prepare-kernel' });
    await vi.waitFor(() =>
      expect(createExactKernelAdapter).toHaveBeenCalledOnce()
    );
    // The failure is the prepare's alone: nothing reaches the main thread.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(scope.postMessage).not.toHaveBeenCalled();

    const document = addPrimitiveFeature(
      createProjectDocument('Retry', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, { type: 'sync', document, requestId: 'after-failure' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'sync',
          ok: true,
          requestId: 'after-failure'
        })
      )
    );
    expect(createExactKernelAdapter).toHaveBeenCalledTimes(2);
  });

  it('retries the exact-kernel load after a failed fetch instead of staying bricked', async () => {
    const scope: FakeWorkerScope = echoBarriers({
      postMessage: vi.fn(),
      onmessage: null
    });
    const syncDocument = vi.fn(async () => derived('recovered'));
    const createExactKernelAdapter = vi
      .fn()
      .mockRejectedValueOnce(new Error('WASM chunk fetch failed'))
      .mockResolvedValue({
        syncDocument,
        currentMassPropertiesEpoch: vi.fn(() => 1),
        hasTransientFailures: vi.fn(() => false),
        exportStep: vi.fn(),
        exportStl: vi.fn(),
        inspectStep: vi.fn(),
        dispose: vi.fn()
      });
    vi.stubGlobal('self', scope);
    vi.doMock('@openzcad/kernel-adapter/exact', () => ({
      createExactKernelAdapter
    }));
    await import('./geometryWorker');
    const document = addPrimitiveFeature(
      createProjectDocument('Retry', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );

    post(scope, { type: 'sync', document, requestId: 'first' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'sync',
          ok: false,
          requestId: 'first',
          error: 'WASM chunk fetch failed'
        })
      )
    );

    // A transient network failure must not disable geometry until page
    // reload: the next request attempts a fresh load.
    post(scope, { type: 'sync', document, requestId: 'second' });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'sync', ok: true, requestId: 'second' })
      )
    );
    expect(createExactKernelAdapter).toHaveBeenCalledTimes(2);
    expect(syncDocument).toHaveBeenCalledOnce();
  });

  describe('a live translator load failure', () => {
    const workers: FakeWorkerScope[] = [];

    async function translatorLive(
      failures = 1,
      parseError?: Error,
      requestId?: string
    ) {
      let attempts = 0;
      vi.doMock(
        '../../../../packages/kernel-adapter/node_modules/remus-wasm-io',
        () => ({
          RemusIo: class {
            constructor() {
              attempts += 1;
              if (attempts <= failures)
                throw new Error('Translator WASM fetch failed.');
            }
          }
        })
      );
      // Use the production lazy loader, including its rejected-promise reset,
      // rather than giving the worker a synthetic transient build result.
      const { loadRemusTranslators } =
        await import('../../../../packages/kernel-adapter/src/remus-runtime');
      const syncDocument = vi.fn(async (_document: ProjectDocument) => {
        await loadRemusTranslators();
        if (parseError) throw parseError;
        return derived('imported');
      });
      const { scope } = await installWorker(syncDocument);
      workers.push(scope);
      const document = importStepBody(
        createProjectDocument('Inline STEP recovery', toUserId('user')),
        {
          name: 'Imported solid',
          artifactId: 'artifact_recovery',
          sourceName: 'solid.step',
          stepText: 'ISO-10303-21;END-ISO-10303-21;'
        }
      ).document;
      post(scope, {
        type: 'sync',
        document,
        ...(requestId ? { requestId } : {})
      });
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'state', phase: 'failed' })
        )
      );
      return {
        scope,
        syncDocument,
        document,
        attempts: () => attempts,
        online: () => (scope as { ononline?: () => void }).ononline?.()
      };
    }

    afterEach(() => {
      for (const scope of workers.splice(0)) post(scope, { type: 'cancel' });
      if (vi.isFakeTimers()) vi.clearAllTimers();
      vi.useRealTimers();
      vi.doUnmock(
        '../../../../packages/kernel-adapter/node_modules/remus-wasm-io'
      );
    });

    it('rebuilds the unchanged inline STEP document when connectivity recovers', async () => {
      const live = await translatorLive();
      expect(live.attempts()).toBe(1);
      live.online();
      await vi.waitFor(() =>
        expect(live.scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'state',
            phase: 'ready',
            stale: false
          })
        )
      );
      expect(live.attempts()).toBe(2);
      expect(
        live.syncDocument.mock.calls.map(([document]) => document)
      ).toEqual([live.document, live.document]);
    });

    it('retries a failed translator load without requiring an online event', async () => {
      vi.useFakeTimers();
      const live = await translatorLive();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(live.attempts()).toBe(2);
      expect(live.scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'state', phase: 'ready', stale: false })
      );
      await vi.advanceTimersByTimeAsync(60_000);
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
    });

    it('stops after the existing three timed translator retries', async () => {
      vi.useFakeTimers();
      const live = await translatorLive(Infinity);
      for (const delay of [1_000, 5_000, 15_000]) {
        // #3000: a retry is still to come, so the model may yet finish.
        expect(liveStalls(live.scope)).toEqual([]);
        await vi.advanceTimersByTimeAsync(delay);
      }
      expect(live.attempts()).toBe(4);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(live.attempts()).toBe(4);
      // Nothing runs it again now: said once, with the failure.
      expect(liveStalls(live.scope)).toEqual([
        expect.objectContaining({
          projectId: live.document.projectId,
          version: live.document.version,
          reason: expect.stringMatching(
            /^The model could not be rebuilt: .*Translator WASM fetch failed\..* reload the page/
          ) as unknown
        })
      ]);
    });

    it('never says a translator retry stalled while the browser is offline (#3000)', async () => {
      vi.useFakeTimers();
      vi.stubGlobal('navigator', { onLine: false });
      const live = await translatorLive(4);
      for (const delay of [1_000, 5_000, 15_000])
        await vi.advanceTimersByTimeAsync(delay);
      expect(live.attempts()).toBe(4);
      // The connection's return runs it again.
      expect(liveStalls(live.scope)).toEqual([]);
      vi.stubGlobal('navigator', { onLine: true });
      live.online();
      await vi.advanceTimersByTimeAsync(0);
      expect(live.attempts()).toBe(5);
      expect(live.scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'state', phase: 'ready', stale: false })
      );
      expect(liveStalls(live.scope)).toEqual([]);
    });

    it.each(['close', 'switch'] as const)(
      'does not recover the failed old import after a project %s',
      async (action) => {
        vi.useFakeTimers();
        const live = await translatorLive();
        if (action === 'close') post(live.scope, { type: 'cancel' });
        else {
          post(live.scope, {
            type: 'sync',
            document: createProjectDocument(
              'New empty workspace',
              toUserId('user')
            )
          });
          await vi.waitFor(() =>
            expect(live.scope.postMessage).toHaveBeenCalledWith(
              expect.objectContaining({
                type: 'state',
                phase: 'ready',
                stale: false
              })
            )
          );
        }
        live.online();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(live.attempts()).toBe(1);
        expect(live.syncDocument).toHaveBeenCalledOnce();
      }
    );

    it('leaves caller-owned failed imports under caller control', async () => {
      vi.useFakeTimers();
      const live = await translatorLive(1, undefined, 'explicit-import');
      live.online();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(live.attempts()).toBe(1);
      expect(live.syncDocument).toHaveBeenCalledOnce();
      expect(liveStalls(live.scope)).toEqual([]);
    });

    it('does not retry a permanent parse failure after the translators load', async () => {
      vi.useFakeTimers();
      const live = await translatorLive(0, new Error('Invalid STEP header.'));
      // #3000: nothing runs it again, so it is said stalled at once.
      expect(liveStalls(live.scope)).toEqual([
        {
          type: 'live-stalled',
          projectId: live.document.projectId,
          version: live.document.version,
          liveSequence: 0,
          reason:
            'The model could not be rebuilt: Invalid STEP header. Edit the model or reload the page to try again.'
        }
      ]);
      live.online();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(live.attempts()).toBe(1);
      expect(live.syncDocument).toHaveBeenCalledOnce();
      expect(liveStalls(live.scope)).toHaveLength(1);
    });

    it('echoes the broadcast a stall is said of (#3000)', async () => {
      const live = await translatorLive(0, new Error('Invalid STEP header.'));
      post(live.scope, {
        type: 'sync',
        document: live.document,
        lineageDemand: [],
        liveSequence: 7
      });
      await vi.waitFor(() => expect(liveStalls(live.scope)).toHaveLength(2));
      expect(liveStalls(live.scope)[1]).toMatchObject({ liveSequence: 7 });
    });
  });

  it('publishes only the newest broadcast when a rebuild is superseded', async () => {
    const first = deferred<ProjectDocument['derived']>();
    const syncDocument = vi
      .fn()
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce(derived('newest'));
    const { scope } = await installWorker(syncDocument);
    const original = addPrimitiveFeature(
      createProjectDocument('Original', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const newest = {
      ...original,
      name: 'Newest',
      version: original.version + 1
    };
    post(scope, { type: 'sync', document: original });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    post(scope, { type: 'sync', document: newest });
    first.resolve(derived('stale'));

    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => {
      const newestResult = scope.postMessage.mock.calls
        .map(([message]) => message)
        .find(
          (
            message
          ): message is Extract<
            GeometryWorkerResult,
            { type: 'projection-delta' }
          > =>
            message.type === 'projection-delta' &&
            message.version === newest.version
        );
      expect(newestResult?.packet.state.warnings).toEqual(['newest']);
    });
    const broadcastResults = scope.postMessage.mock.calls
      .map(([message]) => message)
      .filter((message) => message.type === 'projection-delta');
    expect(broadcastResults).toHaveLength(1);
    expect(broadcastResults[0]).toMatchObject({ version: newest.version });
  });

  describe('a live rebuild that waited on this device', () => {
    const liveWorkers: FakeWorkerScope[] = [];

    function liveWarnings(scope: FakeWorkerScope): string[][] {
      return scope.postMessage.mock.calls.flatMap(([message]) =>
        message.type === 'projection-delta'
          ? [message.packet.state.warnings]
          : []
      );
    }

    async function transientLive(
      fontsArrived: () => Promise<boolean>,
      recovers = true,
      transient = true
    ) {
      vi.doMock('../lib/textFonts', () => ({
        preloadDocumentFonts: vi.fn(async () => undefined),
        documentFontsArrived: vi.fn(fontsArrived)
      }));
      // The first build runs before a font face or source bytes arrived.
      const missing = derived('waiting');
      const first = deferred<ProjectDocument['derived']>();
      const syncDocument = vi
        .fn<ExactKernelAdapter['syncDocument']>()
        .mockImplementationOnce(() => first.promise)
        .mockImplementation(async () =>
          recovers ? derived('built') : missing
        );
      const { scope } = await installWorker(syncDocument, {
        hasTransientFailures: (result: object) =>
          transient && result === missing
      });
      liveWorkers.push(scope);
      const document = addPrimitiveFeature(
        createProjectDocument('Waiting', toUserId('user')),
        {
          name: 'Box',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 20, depth: 30 }
        }
      );
      post(scope, { type: 'sync', document });
      await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
      const finish = async () => {
        first.resolve(missing);
        await vi.waitFor(() =>
          expect(liveWarnings(scope)[0]).toEqual(['waiting'])
        );
      };
      const online = () => (scope as { ononline?: () => void }).ononline?.();
      return { scope, syncDocument, finish, online, document };
    }

    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    const liveReadyStaleness = (scope: FakeWorkerScope) =>
      scope.postMessage.mock.calls.flatMap(([message]) =>
        message.type === 'state' &&
        message.phase === 'ready' &&
        !message.requestId
          ? [message.stale]
          : []
      );

    afterEach(() => {
      for (const scope of liveWorkers.splice(0))
        post(scope, { type: 'cancel' });
      if (vi.isFakeTimers()) vi.clearAllTimers();
      vi.useRealTimers();
      vi.doUnmock('../lib/textFonts');
    });

    it('retries a temporary source failure while the browser stays online', async () => {
      vi.useFakeTimers();
      const live = await transientLive(async () => false);
      await live.finish();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(liveWarnings(live.scope)).toEqual([['waiting'], ['built']]);
      const projections = live.scope.postMessage.mock.calls.flatMap(
        ([message]) => (message.type === 'projection-delta' ? [message] : [])
      );
      expect(projections[0]).toMatchObject({ transient: true });
      expect(projections[1]).not.toHaveProperty('transient');
      expect(liveReadyStaleness(live.scope)).toEqual([true, false]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
    });

    it('stops polling after three unsuccessful timed retries', async () => {
      vi.useFakeTimers();
      const live = await transientLive(async () => false, false);
      await live.finish();
      for (const delay of [1_000, 5_000, 15_000]) {
        // #3000: a retry is still to come.
        expect(liveStalls(live.scope)).toEqual([]);
        await vi.advanceTimersByTimeAsync(delay);
      }
      expect(live.syncDocument).toHaveBeenCalledTimes(4);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(live.syncDocument).toHaveBeenCalledTimes(4);
      expect(liveReadyStaleness(live.scope)).toEqual([true, true, true, true]);
      // Online with no retry left: the partly built model stays so.
      expect(liveStalls(live.scope)).toEqual([
        expect.objectContaining({
          projectId: live.document.projectId,
          version: live.document.version,
          reason: expect.stringContaining(
            'built without a font or an imported file'
          ) as unknown
        })
      ]);
    });

    it('holds the stall while a font face it waits for may still land (#3000)', async () => {
      vi.useFakeTimers();
      const arrived = deferred<boolean>();
      const live = await transientLive(() => arrived.promise, false);
      await live.finish();
      for (const delay of [1_000, 5_000, 15_000])
        await vi.advanceTimersByTimeAsync(delay);
      expect(live.syncDocument).toHaveBeenCalledTimes(4);
      expect(liveStalls(live.scope)).toEqual([]);
      // The face never comes: nothing is left to run it again.
      arrived.resolve(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(liveStalls(live.scope)).toHaveLength(1);
      expect(live.syncDocument).toHaveBeenCalledTimes(4);
    });

    it('takes a stall back once the connection goes, and re-runs on its return (#3000)', async () => {
      vi.useFakeTimers();
      const live = await transientLive(async () => false, false);
      await live.finish();
      for (const delay of [1_000, 5_000, 15_000])
        await vi.advanceTimersByTimeAsync(delay);
      expect(liveStalls(live.scope).map(({ reason }) => reason)).toEqual([
        expect.stringContaining('built without a font') as unknown
      ]);
      // Offline: the connection's return runs it again, so it is not
      // stalled any more.
      vi.stubGlobal('navigator', { onLine: false });
      (live.scope as { onoffline?: () => void }).onoffline?.();
      expect(liveStalls(live.scope).at(-1)).toMatchObject({ reason: '' });
      vi.stubGlobal('navigator', { onLine: true });
      live.online();
      await vi.advanceTimersByTimeAsync(0);
      expect(live.syncDocument).toHaveBeenCalledTimes(5);
      // Still missing, with no timed retry left: stalled again.
      expect(liveStalls(live.scope).map(({ reason }) => reason)).toEqual([
        expect.stringContaining('built without a font') as unknown,
        '',
        expect.stringContaining('built without a font') as unknown
      ]);
    });

    it('never says a recovered rebuild stalled (#3000)', async () => {
      vi.useFakeTimers();
      const live = await transientLive(async () => false);
      await live.finish();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
      expect(liveStalls(live.scope)).toEqual([]);
    });

    it.each([
      ['still misses it', false],
      ['reads it, with analysis still to run', true]
    ] as const)(
      'holds the stall for an idle analysis run, which %s (#3000)',
      async (_label, analysisRecovers) => {
        vi.useFakeTimers();
        const bodyId = toBodyId('body_waiting_analysis');
        const withAnalysis = (label: string, pending: boolean) => {
          const result = releasedBody(bodyId, label);
          if (pending) result.bodyRepresentations[bodyId]!.analysis = 'pending';
          return result;
        };
        const waiting = withAnalysis('waiting', true);
        const analysedMissing = withAnalysis('analysed missing', false);
        const complete = withAnalysis('complete', false);
        // The idle run read the source but ran out of analysis budget.
        const recoveredPartly = withAnalysis('recovered partly', true);
        let recovered = false;
        const syncDocument = vi.fn(
          async (
            ..._args: Parameters<ExactKernelAdapter['syncDocument']>
          ): Promise<ProjectDocument['derived']> => {
            if (_args[4]?.analysisBudgetMs !== undefined) {
              if (analysisRecovers) recovered = true;
              return analysisRecovers ? recoveredPartly : analysedMissing;
            }
            return recovered ? complete : waiting;
          }
        );
        const { scope } = await installWorker(syncDocument, {
          hasTransientFailures: (result: object) =>
            result === waiting || result === analysedMissing
        });
        liveWorkers.push(scope);
        const document = boxDocument('Waiting with analysis');
        post(scope, { type: 'sync', document, liveSequence: 3 });
        const analysisRuns = () =>
          syncDocument.mock.calls.filter(
            (call) => call[4]?.analysisBudgetMs !== undefined
          ).length;
        await vi.advanceTimersByTimeAsync(0);
        if (analysisRecovers) {
          // The idle run reads the source: the broadcast runs again, and
          // the live model reads ready, never stalled.
          await vi.advanceTimersByTimeAsync(500);
          expect(analysisRuns()).toBe(1);
          expect(liveReadyStaleness(scope).at(-1)).toBe(false);
          await vi.advanceTimersByTimeAsync(60 * 60_000);
          expect(liveStalls(scope)).toEqual([]);
          return;
        }
        for (const delay of [1_000, 5_000, 15_000])
          await vi.advanceTimersByTimeAsync(delay);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(liveStalls(scope)).toHaveLength(1);
        expect(liveStalls(scope)[0]).toMatchObject({ liveSequence: 3 });
        // Said only after the last broadcast's idle analysis run, which
        // read its sources again.
        const order = scope.postMessage.mock.calls.map(([message]) => message);
        let lastAnalysis = -1;
        order.forEach((message, index) => {
          if (
            message.type === 'projection-delta' &&
            message.analysisCompletion === true
          )
            lastAnalysis = index;
        });
        expect(lastAnalysis).toBeGreaterThan(-1);
        expect(
          order.findIndex((message) => message.type === 'live-stalled')
        ).toBeGreaterThan(lastAnalysis);
        expect(analysisRuns()).toBe(4);
      }
    );

    it('takes a stall back once a demand reopens parked analysis (#3000)', async () => {
      vi.useFakeTimers();
      const bodyId = toBodyId('body_parked_analysis');
      const waiting = releasedBody(bodyId, 'waiting');
      waiting.bodyRepresentations[bodyId]!.analysis = 'pending';
      const syncDocument = vi.fn(
        async (
          ...args: Parameters<ExactKernelAdapter['syncDocument']>
        ): Promise<ProjectDocument['derived']> => {
          if (args[4]?.analysisBudgetMs !== undefined)
            throw new Error('Analysis failed.');
          return waiting;
        }
      );
      const { scope } = await installWorker(syncDocument, {
        hasTransientFailures: (result: object) => result === waiting,
        previewGeometry: vi.fn(async () => {
          throw new Error('Exact edit refused.');
        })
      });
      liveWorkers.push(scope);
      const document = boxDocument('Parked analysis');
      post(scope, { type: 'sync', document, liveSequence: 1 });
      for (const delay of [0, 1_000, 5_000, 15_000, 60_000])
        await vi.advanceTimersByTimeAsync(delay);
      // Retries spent, the last broadcast's idle analysis parked: stalled.
      expect(liveStalls(scope).map(({ reason }) => reason)).toEqual([
        expect.stringContaining('built without a font') as unknown
      ]);
      // An Inspector demand reopens it: that run may read the source.
      post(scope, {
        type: 'analysis-demand',
        projectId: document.projectId,
        version: document.version,
        bodyIds: [bodyId]
      });
      expect(liveStalls(scope).at(-1)).toMatchObject({ reason: '' });
      // A drag frame takes the worker before that idle run starts, and the
      // drag never says it ended: the run still comes once it goes quiet.
      post(scope, { type: 'preview-geometry', document, requestId: 'frame' });
      // It fails again and parks: stalled once more.
      await vi.advanceTimersByTimeAsync(60_000);
      expect(liveStalls(scope).map(({ reason }) => reason)).toEqual([
        expect.stringContaining('built without a font') as unknown,
        '',
        expect.stringContaining('built without a font') as unknown
      ]);
    });

    it('does not poll a permanent missing source', async () => {
      vi.useFakeTimers();
      const live = await transientLive(async () => false, false, false);
      await live.finish();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(live.syncDocument).toHaveBeenCalledOnce();
      expect(liveReadyStaleness(live.scope)).toEqual([false]);
      // A complete build, missing what it reads for good: nothing pending.
      expect(liveStalls(live.scope)).toEqual([]);
    });

    it('cancels pending retries and ignores late recovery after the project closes', async () => {
      vi.useFakeTimers();
      const arrived = deferred<boolean>();
      const live = await transientLive(() => arrived.promise);
      await live.finish();
      post(live.scope, { type: 'cancel' });
      arrived.resolve(true);
      live.online();
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(live.syncDocument).toHaveBeenCalledOnce();
    });

    it('drops a queued recovery after close while preserving a caller-owned sync', async () => {
      vi.useFakeTimers();
      const live = await transientLive(async () => false);
      await live.finish();
      const explicit = deferred<ProjectDocument['derived']>();
      live.syncDocument.mockImplementationOnce(() => explicit.promise);
      post(live.scope, {
        type: 'sync',
        document: { ...live.document, name: 'Explicit candidate' },
        requestId: 'candidate'
      });
      await vi.waitFor(() =>
        expect(live.syncDocument).toHaveBeenCalledTimes(2)
      );
      await vi.advanceTimersByTimeAsync(1_000);
      post(live.scope, { type: 'cancel' });
      explicit.resolve(derived('candidate'));
      await vi.advanceTimersByTimeAsync(10);
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
      expect(live.scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'sync',
          ok: true,
          requestId: 'candidate'
        })
      );
    });

    it('does not retry the old project or accept its font recovery after a switch', async () => {
      vi.useFakeTimers();
      const arrived = deferred<boolean>();
      const live = await transientLive(() => arrived.promise);
      await live.finish();
      await vi.advanceTimersByTimeAsync(500);
      const newest = addPrimitiveFeature(
        createProjectDocument('New project', toUserId('user')),
        {
          name: 'New box',
          primitiveKind: 'box',
          dimensions: { width: 20, height: 30, depth: 40 }
        }
      );
      post(live.scope, { type: 'sync', document: newest });
      await vi.waitFor(() =>
        expect(live.syncDocument).toHaveBeenCalledTimes(2)
      );
      arrived.resolve(true);
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
      expect(
        live.syncDocument.mock.calls.map(([document]) => document.projectId)
      ).toEqual([live.document.projectId, newest.projectId]);
    });

    it('re-runs, uncached, once a late font face lands', async () => {
      const arrived = deferred<boolean>();
      const live = await transientLive(() => arrived.promise);
      await live.finish();
      expect(live.syncDocument).toHaveBeenCalledOnce();
      arrived.resolve(true);
      await vi.waitFor(() =>
        expect(liveWarnings(live.scope)).toEqual([['waiting'], ['built']])
      );
      // Settled: a later connectivity change has nothing left to re-run.
      live.online();
      await settle();
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
    });

    it('watches the faces still missing on the re-run a first face triggers', async () => {
      const second = deferred<boolean>();
      const arrivals = [Promise.resolve(true), second.promise];
      let call = 0;
      const live = await transientLive(
        () => arrivals[call++] ?? new Promise<boolean>(() => undefined),
        false
      );
      await live.finish();
      // One face landed: the document re-runs, still misses the other face,
      // and that rebuild watches it afresh.
      await vi.waitFor(() =>
        expect(live.syncDocument).toHaveBeenCalledTimes(2)
      );
      await settle();
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
      second.resolve(true);
      await vi.waitFor(() =>
        expect(live.syncDocument).toHaveBeenCalledTimes(3)
      );
    });

    it('re-runs when the connection returns for a source it could not fetch', async () => {
      const live = await transientLive(async () => false);
      await live.finish();
      await settle();
      expect(live.syncDocument).toHaveBeenCalledOnce();
      live.online();
      await vi.waitFor(() =>
        expect(liveWarnings(live.scope)).toEqual([['waiting'], ['built']])
      );
    });

    it.each(['font face', 'connection'] as const)(
      'latches a %s recovery that arrives while the rebuild still runs',
      async (recovery) => {
        // As in the browser: once the face has landed it is no longer
        // missing, so asking after the rebuild would report nothing new.
        let faceLoaded = false;
        const landed = deferred<void>();
        const live = await transientLive(async () => {
          if (faceLoaded || recovery === 'connection') return false;
          await landed.promise;
          return true;
        });
        if (recovery === 'font face') {
          faceLoaded = true;
          landed.resolve();
        } else {
          live.online();
        }
        await settle();
        await live.finish();
        await vi.waitFor(() =>
          expect(liveWarnings(live.scope)).toEqual([['waiting'], ['built']])
        );
      }
    );

    it('re-runs once per recovery, not again while still waiting', async () => {
      const live = await transientLive(async () => false, false);
      live.online();
      await live.finish();
      await vi.waitFor(() =>
        expect(live.syncDocument).toHaveBeenCalledTimes(2)
      );
      await settle();
      expect(live.syncDocument).toHaveBeenCalledTimes(2);
      // The next recovery re-runs the still-waiting document once more.
      live.online();
      await vi.waitFor(() =>
        expect(live.syncDocument).toHaveBeenCalledTimes(3)
      );
    });
  });

  it('supplies task yields and drops a superseded interactive projection', async () => {
    const first = deferred<ProjectDocument['derived']>();
    let project: ((value: ProjectDocument['derived']) => void) | undefined;
    const syncDocument = vi
      .fn<ExactKernelAdapter['syncDocument']>()
      .mockImplementationOnce(
        (_document, _progress, onProjection, _analysis, options) => {
          project = onProjection;
          expect(options?.yieldControl).toBeTypeOf('function');
          return first.promise;
        }
      )
      .mockResolvedValueOnce(derived('newest'));
    const { scope } = await installWorker(syncDocument);
    const original = addPrimitiveFeature(
      createProjectDocument('Original', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, { type: 'sync', document: original });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    const newest = updateFeature(original, {
      featureId: listFeaturesInOrder(original)[0]!.featureId,
      data: { dimensions: { width: 11, height: 20, depth: 30 } }
    });
    post(scope, { type: 'sync', document: newest });
    project?.(derived('stale preview'));
    first.resolve(derived('stale exact'));
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => {
      const results = scope.postMessage.mock.calls
        .map(([message]) => message)
        .filter((message) => message.type === 'projection-delta');
      expect(results).toHaveLength(1);
      expect(results[0]).toMatchObject({
        type: 'projection-delta',
        projectId: newest.projectId,
        version: newest.version,
        packet: { state: { warnings: ['newest'] } }
      });
    });
    expect(
      scope.postMessage.mock.calls.some(
        ([message]) => message.type === 'projection'
      )
    ).toBe(false);
  });

  it('writes STEP and IGES as the kernel plans them, the plan the controls read (#2097, #2102)', async () => {
    const box = 'body_box' as BodyId;
    const plan = {
      bodyIds: [box],
      meshReferences: ['Scan'],
      note: 'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.',
      refusal: null,
      rowName: 'Wide'
    };
    const planExactExport = vi.fn(async () => plan);
    const exportExact = vi.fn(async (format: 'step' | 'iges') =>
      format === 'step'
        ? {
            format,
            plan,
            report: {
              text: 'ISO-10303-21;',
              warnings: [],
              shellWarnings: [],
              bodyCount: 1
            }
          }
        : {
            format,
            plan,
            report: { text: 'S      1', shellWarnings: [], bodyCount: 1 }
          }
    );
    const exportStepReport = vi.fn();
    const { scope } = await installWorker(async () => derived('unused'), {
      planExactExport,
      exportExact,
      exportStepReport
    });
    const document = createProjectDocument('Row', toUserId('user'));
    // A row id is passed on as it is, newline and all.
    const rowId = 'wide\nvariant';
    post(scope, {
      type: 'exact-export-plan',
      requestId: 'plan',
      document,
      target: { rowId }
    });
    post(scope, {
      type: 'export',
      requestId: 'row-step',
      document,
      bodyIds: [],
      allShownBodies: true,
      rowId,
      format: 'step'
    });
    post(scope, {
      type: 'export',
      requestId: 'scoped-iges',
      document,
      bodyIds: [box],
      format: 'iges'
    });
    await vi.waitFor(() => {
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'exact-export-plan',
        ok: true,
        requestId: 'plan',
        plan
      });
      for (const requestId of ['row-step', 'scoped-iges'])
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'export',
            ok: true,
            requestId,
            bodyCount: 1,
            omittedMeshReferences: ['Scan'],
            meshReferenceNote: plan.note
          })
        );
    });
    // The adapter solves another row's sketches itself
    // (`solveConfigurationRowSketches`): no row solve is passed.
    const withoutRowSolve: unknown = expect.not.objectContaining({
      prepareRow: expect.anything() as unknown
    });
    expect(planExactExport).toHaveBeenCalledWith(
      document,
      { rowId },
      withoutRowSolve
    );
    expect(exportExact).toHaveBeenCalledWith(
      'step',
      document,
      { rowId },
      withoutRowSolve
    );
    expect(exportExact).toHaveBeenCalledWith(
      'iges',
      document,
      { rowId: null, bodyIds: [box] },
      withoutRowSolve
    );
    // No exporter writes bodies the plan did not choose.
    expect(exportStepReport).not.toHaveBeenCalled();
  });

  it("refuses STEP and IGES with the plan's reason", async () => {
    const refusal =
      'Configuration "Wide": Parameter "width": Unknown identifier "nosuch" in expression.';
    const exportExact = vi.fn(async () => {
      throw new Error(refusal);
    });
    const { scope } = await installWorker(async () => derived('unused'), {
      exportExact
    });
    post(scope, {
      type: 'export',
      requestId: 'refused',
      document: createProjectDocument('Row', toUserId('user')),
      bodyIds: [],
      allShownBodies: true,
      rowId: 'wide',
      format: 'step'
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: false,
          requestId: 'refused',
          error: refusal
        })
      )
    );
  });

  it('builds a mesh file of another row by the one row build, and refuses it as STEP does (#2464)', async () => {
    const refusal =
      'Configuration “Wide” cannot be exported: Above cannot be solved: the edge moved.';
    const exportConfigurationRow = vi.fn(async () => {
      throw new Error(refusal);
    });
    const documentExportBuild = vi.fn();
    const exportStl = vi.fn();
    const exportMesh = vi.fn();
    const { scope } = await installWorker(async () => derived('unused'), {
      exportConfigurationRow,
      documentExportBuild,
      exportStl,
      exportMesh
    });
    const document = createProjectDocument('Row', toUserId('user'));
    for (const format of ['stl', '3mf'] as const)
      post(scope, {
        type: 'export',
        requestId: `refused-${format}`,
        document,
        bodyIds: [],
        allShownBodies: true,
        rowId: 'wide',
        format
      });
    for (const format of ['stl', '3mf'])
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'export',
            ok: false,
            requestId: `refused-${format}`,
            error: refusal
          })
        )
      );
    expect(exportConfigurationRow).toHaveBeenCalledWith(document, 'wide');
    // Nothing of the row's failed build is written.
    expect(documentExportBuild).not.toHaveBeenCalled();
    expect(exportStl).not.toHaveBeenCalled();
    expect(exportMesh).not.toHaveBeenCalled();
  });

  it('returns the scope each export read from the build it wrote, and lays a cut layout out as the kernel plans it (#2254, #2255)', async () => {
    const box = 'body_box' as BodyId;
    const failures = {
      heldOut: 1,
      stale: 0,
      note: 'Pad Body not exported: “Pad” failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in History to export it.'
    };
    const plan = {
      bodyIds: [box],
      meshReferences: [],
      note: null,
      refusal: null,
      rowName: null,
      failures
    };
    const exportExact = vi.fn(async () => ({
      format: 'step' as const,
      plan,
      report: {
        text: 'ISO-10303-21;',
        warnings: [],
        shellWarnings: [],
        bodyCount: 1
      }
    }));
    const exportCncLayout = vi.fn(async () => ({
      text: 'DXF',
      placements: [],
      refused: [],
      warnings: ['Ball has no flat face to lay it on'],
      // #2833: two outline curves written as straight segments.
      sampledCurves: 2,
      rowName: 'Wide',
      failures
    }));
    const exportCncLayoutDxf = vi.fn();
    // A row whose Round failed: the unrounded Stock stands under its id.
    let row = addPrimitiveFeature(
      createProjectDocument('Row', toUserId('user')),
      {
        name: 'Base',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      }
    );
    const base = row.bodyOrder.at(-1)!;
    row = addPrimitiveFeature(row, {
      name: 'Stock',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    });
    const rounded = filletEdges(row, {
      name: 'Round',
      targetBodyId: row.bodyOrder.at(-1)!,
      edgeHashes: [1],
      size: 100
    });
    const round = listFeaturesInOrder(rounded.document).find(
      (feature) => feature.name === 'Round'
    )!;
    const documentExportBuild = vi.fn(async () => ({
      bodies: [
        { bodyId: base, name: 'Base' },
        { bodyId: rounded.bodyId, name: 'Stock' }
      ],
      built: [
        { bodyId: base, consumed: false },
        { bodyId: rounded.bodyId, consumed: false }
      ],
      featureWarnings: [
        {
          featureId: round.featureId,
          featureName: 'Round',
          kind: 'build-failed' as const,
          message: 'failed'
        }
      ],
      sketchProjections: {}
    }));
    const exportMesh = vi.fn(async () => new Uint8Array([80, 75, 3, 4]));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportExact,
      exportCncLayout,
      exportCncLayoutDxf,
      documentExportBuild,
      exportMesh
    });
    const document = createProjectDocument('Model', toUserId('user'));
    post(scope, {
      type: 'export',
      requestId: 'scoped-step',
      document,
      bodyIds: [box],
      format: 'step'
    });
    // The cut layout of a row: the open document and the row's id, as STEP.
    post(scope, {
      type: 'export',
      requestId: 'row-layout',
      document,
      bodyIds: [box],
      rowId: 'wide',
      format: 'dxf',
      cncLayout: { gapMm: 4 }
    });
    post(scope, {
      type: 'export',
      requestId: 'scoped-layout',
      document,
      bodyIds: [box],
      format: 'dxf',
      cncLayout: {}
    });
    // A row's mesh file: every body the row shows, which only a build lists.
    post(scope, {
      type: 'export',
      requestId: 'row-mesh',
      document: rounded.document,
      bodyIds: [],
      allShownBodies: true,
      format: '3mf',
      deflection: 0.05
    });
    await vi.waitFor(() => {
      for (const requestId of ['scoped-step', 'row-layout', 'scoped-layout'])
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'export',
            ok: true,
            requestId,
            scope: failures
          })
        );
      for (const requestId of ['row-layout', 'scoped-layout'])
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ requestId, sampledCurves: 2 })
        );
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          requestId: 'row-mesh',
          bodyCount: 1,
          scope: {
            heldOut: 1,
            stale: 0,
            note: 'Stock not exported: “Round” failed to rebuild, so it does not match the design. Fix or suppress the failed feature in History to export it.'
          }
        }),
        expect.objectContaining({ transfer: [expect.any(ArrayBuffer)] })
      );
    });
    // Each plan reads its builds' failures with the one reader, and the cut
    // layout takes the target STEP takes.
    const withReader: unknown = expect.objectContaining({
      failures: expect.objectContaining({
        read: expect.any(Function) as unknown,
        rowFailure: expect.any(Function) as unknown
      }) as unknown
    });
    expect(exportExact).toHaveBeenCalledWith(
      'step',
      document,
      { rowId: null, bodyIds: [box] },
      withReader
    );
    expect(exportCncLayout).toHaveBeenCalledWith(
      document,
      { rowId: 'wide', bodyIds: [box] },
      expect.objectContaining({ gapMm: 4 })
    );
    expect(exportCncLayout).toHaveBeenCalledWith(
      document,
      { rowId: null, bodyIds: [box] },
      withReader
    );
    expect(exportCncLayoutDxf).not.toHaveBeenCalled();
    // The row's failed stand-in is not in its mesh file.
    expect(exportMesh).toHaveBeenCalledWith(rounded.document, [base], {
      format: '3mf',
      deflection: 0.05
    });
  });

  it('says what an active-row mesh file holds and leaves out, as the kernel read it (#2825)', async () => {
    // The kernel reads the builds' failures, each pinned row's included,
    // and says what the file holds before it writes it.
    const said = {
      bodyCount: 1,
      failures: {
        heldOut: 1,
        stale: 0,
        note: 'Cylinder part not exported: “Cylinder” in Wide failed to rebuild, so it has no geometry to write. Fix or suppress the failed feature in that configuration to export it.'
      }
    };
    type Reading = { onScope?(scope: typeof said): void };
    const exportMesh = vi.fn(
      async (_document: unknown, _ids: unknown, options: Reading) => {
        options.onScope?.(said);
        return new Uint8Array([80, 75, 3, 4]);
      }
    );
    const exportStl = vi.fn(
      async (
        _document: unknown,
        _ids: unknown,
        _deflection: unknown,
        options: Reading
      ) => {
        options.onScope?.(said);
        return 'solid model\nendsolid model\n';
      }
    );
    const { scope } = await installWorker(async () => derived('unused'), {
      exportMesh,
      exportStl
    });
    const document = boxDocument('Pinned');
    for (const [requestId, format] of [
      ['active-3mf', '3mf'],
      ['active-stl', 'stl']
    ] as const)
      post(scope, {
        type: 'export',
        requestId,
        document,
        bodyIds: document.bodyOrder,
        format,
        deflection: 0.05
      });
    const told = (requestId: string): unknown =>
      expect.objectContaining({
        type: 'export',
        ok: true,
        requestId,
        bodyCount: 1,
        scope: said.failures
      });
    await vi.waitFor(() => {
      expect(scope.postMessage).toHaveBeenCalledWith(
        told('active-3mf'),
        expect.objectContaining({ transfer: [expect.any(ArrayBuffer)] })
      );
      expect(scope.postMessage).toHaveBeenCalledWith(told('active-stl'));
    });
    expect(exportMesh).toHaveBeenCalledWith(
      document,
      document.bodyOrder,
      expect.objectContaining(ACTIVE_ROW_MESH_READING)
    );
    expect(exportStl).toHaveBeenCalledWith(
      document,
      document.bodyOrder,
      0.05,
      expect.objectContaining(ACTIVE_ROW_MESH_READING)
    );
  });

  it('transfers binary mesh exports back with their request id', async () => {
    const exportMesh = vi.fn(async () => new Uint8Array([80, 75, 3, 4]));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportMesh
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Mesh Export', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'export',
      requestId: 'mesh-1',
      document,
      bodyIds: document.bodyOrder,
      format: '3mf',
      deflection: 0.05
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          format: '3mf',
          requestId: 'mesh-1',
          data: new Uint8Array([80, 75, 3, 4])
        }),
        // The payload buffer is transferred, not structured-cloned.
        expect.objectContaining({ transfer: [expect.any(ArrayBuffer)] })
      )
    );
    expect(exportMesh).toHaveBeenCalledWith(document, document.bodyOrder, {
      format: '3mf',
      deflection: 0.05,
      ...ACTIVE_ROW_MESH_READING
    });
  });

  it('routes binary PLY exports through the mesh job with transferred bytes', async () => {
    const exportMesh = vi.fn(
      async () => new Uint8Array([0x70, 0x6c, 0x79, 0x0a])
    );
    const { scope } = await installWorker(async () => derived('unused'), {
      exportMesh
    });
    const document = addPrimitiveFeature(
      createProjectDocument('PLY Export', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'export',
      requestId: 'mesh-ply',
      document,
      bodyIds: document.bodyOrder,
      format: 'ply',
      deflection: 0.05
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          format: 'ply',
          requestId: 'mesh-ply',
          data: new Uint8Array([0x70, 0x6c, 0x79, 0x0a])
        }),
        expect.objectContaining({ transfer: [expect.any(ArrayBuffer)] })
      )
    );
    expect(exportMesh).toHaveBeenCalledWith(document, document.bodyOrder, {
      format: 'ply',
      deflection: 0.05,
      ...ACTIVE_ROW_MESH_READING
    });
  });

  it("answers a section request with the adapter's exact outline", async () => {
    const report = {
      plane: { origin: [0, 0, 3], normal: [0, 0, 1] },
      regions: [
        {
          bodyId: 'body_1',
          area: 200,
          boundary: 'exact',
          loops: [{ kind: 'outer', points: [[0, 0, 3]] }],
          positions: new Float32Array([0, 0, 3]),
          indices: new Uint32Array([0])
        }
      ],
      refusals: []
    };
    const sectionOutline = vi.fn(async () => report);
    const { scope } = await installWorker(async () => derived('unused'), {
      sectionOutline
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Section', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const plane = { origin: [0, 0, 3], normal: [0, 0, 1] } as const;
    post(scope, {
      type: 'section',
      requestId: 'section-1',
      document,
      plane,
      bodyIds: document.bodyOrder
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'section',
          ok: true,
          requestId: 'section-1',
          report
        })
      )
    );
    // The caller's body list reaches the adapter: hiding and isolating are
    // device-local view state the document does not carry, so a section
    // taken without it draws bodies the viewport is not showing.
    expect(sectionOutline.mock.calls[0]!.slice(0, 3)).toEqual([
      document,
      plane,
      document.bodyOrder
    ]);
    // A newer release can stop it: it yields, and reads its cancellation.
    const options = (
      sectionOutline.mock.calls[0] as unknown as [
        unknown,
        unknown,
        unknown,
        { cancellation: { isCancelled(): boolean }; yieldControl: unknown }
      ]
    )[3];
    expect(options.cancellation.isCancelled()).toBe(false);
    expect(typeof options.yieldControl).toBe('function');
  });

  it('stops a running section that a newer release withdrew, and runs the newer one', async () => {
    const report = {
      plane: { origin: [0, 0, 2], normal: [0, 0, 1] },
      regions: [],
      refusals: []
    };
    const sectionOutline = vi.fn(
      async (
        _document: ProjectDocument,
        _plane: unknown,
        _bodyIds: unknown,
        options: { cancellation: { isCancelled(): boolean } }
      ) => {
        if (sectionOutline.mock.calls.length > 1) return report;
        // The first release: still cutting when the second one arrives. It
        // stops only once its own cancellation says so.
        await vi.waitFor(
          () => expect(options.cancellation.isCancelled()).toBe(true),
          { timeout: 2_000 }
        );
        throw Object.assign(new Error('Section cancelled.'), {
          category: 'cancelled'
        });
      }
    );
    const { scope } = await installWorker(async () => derived('unused'), {
      sectionOutline
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Section', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'section',
      requestId: 'older',
      document,
      plane: { origin: [0, 0, 3], normal: [0, 0, 1] },
      bodyIds: document.bodyOrder,
      deferBoundaryCheck: true
    });
    await vi.waitFor(() => expect(sectionOutline).toHaveBeenCalledOnce());
    expect(sectionOutline.mock.calls[0]![3]).toMatchObject({
      deferBoundaryCheck: true
    });
    // The newer release: the main thread withdraws the older one first.
    post(scope, { type: 'cancel', requestId: 'older' });
    post(scope, {
      type: 'section',
      requestId: 'newer',
      document,
      plane: { origin: [0, 0, 2], normal: [0, 0, 1] },
      bodyIds: document.bodyOrder
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'section',
          ok: true,
          requestId: 'newer'
        })
      )
    );
    const older = scope.postMessage.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .filter(
        (message) =>
          message.requestId === 'older' &&
          (message.type === 'section' || message.phase === 'failed')
      );
    expect(older).toEqual([]);
  });

  it('settles a deferred boundary check on the same document', async () => {
    const checkSectionBoundary = vi.fn(async () => ['exact', 'approximate']);
    const { scope } = await installWorker(async () => derived('unused'), {
      checkSectionBoundary
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Section', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'section-boundary',
      requestId: 'check-1',
      document,
      token: 'section-boundary:7'
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'section-boundary',
          ok: true,
          requestId: 'check-1',
          report: ['exact', 'approximate']
        })
      )
    );
    const [checked, token, options] = checkSectionBoundary.mock
      .calls[0] as unknown as [
      ProjectDocument,
      string,
      {
        cancellation: { isCancelled(): boolean };
        yieldControl?: () => Promise<void> | void;
      }
    ];
    expect(checked).toEqual(document);
    expect(token).toBe('section-boundary:7');
    expect(options.cancellation.isCancelled()).toBe(false);
    // It yields as it goes, so the message that withdraws it is read while
    // it runs, not after every curved edge has been checked.
    expect(options.yieldControl).toBeTypeOf('function');
  });

  it('reports a refused section as a failure the caller can show', async () => {
    const sectionOutline = vi.fn(async () => {
      throw new Error('The section plane does not cut any body.');
    });
    const { scope } = await installWorker(async () => derived('unused'), {
      sectionOutline
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Section', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'section',
      requestId: 'section-2',
      document,
      plane: { origin: [0, 0, 300], normal: [0, 0, 1] }
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'section',
          ok: false,
          requestId: 'section-2',
          error: 'The section plane does not cut any body.'
        })
      )
    );
  });

  it('routes a DXF export with a plane to the section exporter', async () => {
    // #2349: the exporter's count of curves written as chords rides on the
    // reply, so the announcement can say so for an exact section too.
    const exportSectionDxf = vi.fn(async () => ({
      text: '0\r\nSECTION\r\n',
      sampledCurves: 1
    }));
    const exportFaceDxf = vi.fn(async () => ({
      text: 'face',
      sampledCurves: 0
    }));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportSectionDxf,
      exportFaceDxf
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Section DXF', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const plane = { origin: [0, 0, 3], normal: [0, 0, 1] } as const;
    post(scope, {
      type: 'export',
      requestId: 'dxf-1',
      document,
      bodyIds: document.bodyOrder,
      format: 'dxf',
      section: plane
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          format: 'dxf',
          requestId: 'dxf-1',
          text: '0\r\nSECTION\r\n',
          sampledCurves: 1
        })
      )
    );
    // The drawing is of the same bodies the section on screen was cut from.
    // No export unit asked for: the adapter's millimetre default.
    expect(exportSectionDxf).toHaveBeenCalledWith(
      document,
      plane,
      document.bodyOrder,
      {}
    );
    expect(exportFaceDxf).not.toHaveBeenCalled();
  });

  it('carries the face exporter’s count of curves written as chords', async () => {
    // #2833: an elliptical rim on a planar face is a polyline in R12.
    const exportFaceDxf = vi.fn(async () => ({
      text: '0\r\nSECTION\r\n',
      sampledCurves: 1
    }));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportFaceDxf
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Face DXF', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const face = { bodyId: document.bodyOrder[0]!, faceHash: 7 };
    post(scope, {
      type: 'export',
      requestId: 'dxf-face-1',
      document,
      bodyIds: document.bodyOrder,
      format: 'dxf',
      face
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          format: 'dxf',
          requestId: 'dxf-face-1',
          text: '0\r\nSECTION\r\n',
          sampledCurves: 1
        })
      )
    );
    expect(exportFaceDxf).toHaveBeenCalledWith(document, face, {});
  });

  it('leaves the body selection to the adapter when the caller names none', async () => {
    const exportSectionDxf = vi.fn(async () => ({
      text: '0\r\nSECTION\r\n',
      sampledCurves: 0
    }));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportSectionDxf
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Section DXF', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const plane = { origin: [0, 0, 3], normal: [0, 0, 1] } as const;
    post(scope, {
      type: 'export',
      requestId: 'dxf-2',
      document,
      bodyIds: [],
      format: 'dxf',
      section: plane
    });

    await vi.waitFor(() =>
      expect(exportSectionDxf).toHaveBeenCalledWith(
        document,
        plane,
        undefined,
        {}
      )
    );
  });

  it('routes a DXF export with a sketch to the sketch exporter', async () => {
    const exportSketchDxf = vi.fn(async () => '0\r\nSECTION\r\n');
    const exportSectionDxf = vi.fn(async () => ({
      text: 'section',
      sampledCurves: 0
    }));
    const exportFaceDxf = vi.fn(async () => ({
      text: 'face',
      sampledCurves: 0
    }));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportSketchDxf,
      exportSectionDxf,
      exportFaceDxf
    });
    const root = createProjectDocument('Sketch DXF', toUserId('user'));
    const { document, sketchId } = addSketchFeature(root, {
      name: 'Sketch',
      plane: 'XY',
      offset: 0,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }
    });
    post(scope, {
      type: 'export',
      requestId: 'dxf-sketch-1',
      document,
      bodyIds: [],
      format: 'dxf',
      sketchId
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          format: 'dxf',
          requestId: 'dxf-sketch-1',
          text: '0\r\nSECTION\r\n'
        })
      )
    );
    expect(exportSketchDxf).toHaveBeenCalledWith(document, sketchId, {});
    expect(exportSectionDxf).not.toHaveBeenCalled();
    expect(exportFaceDxf).not.toHaveBeenCalled();
  });

  it('routes an SVG export to the sketch SVG exporter with its background', async () => {
    const exportSketchSvg = vi.fn(async () => '<svg/>');
    const exportSketchDxf = vi.fn(async () => 'dxf');
    const { scope } = await installWorker(async () => derived('unused'), {
      exportSketchSvg,
      exportSketchDxf
    });
    const root = createProjectDocument('Sketch SVG', toUserId('user'));
    const { document, sketchId } = addSketchFeature(root, {
      name: 'Sketch',
      plane: 'XY',
      offset: 0,
      object: { objectKind: 'line', x1: 0, y1: 0, x2: 10, y2: 0 }
    });
    post(scope, {
      type: 'export',
      requestId: 'svg-sketch-1',
      document,
      bodyIds: [],
      format: 'svg',
      sketchId,
      transparent: false
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          format: 'svg',
          requestId: 'svg-sketch-1',
          text: '<svg/>'
        })
      )
    );
    expect(exportSketchSvg).toHaveBeenCalledWith(document, sketchId, {
      transparent: false
    });
    expect(exportSketchDxf).not.toHaveBeenCalled();
  });

  it('drops a sync cancelled while running without reporting a failure', async () => {
    const gate = deferred<void>();
    const syncDocument = vi.fn(async () => {
      await gate.promise;
      throw Object.assign(new Error('Rebuild cancelled.'), {
        category: 'cancelled'
      });
    });
    const { scope } = await installWorker(syncDocument);
    const document = addPrimitiveFeature(
      createProjectDocument('Cancelled Sync', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, { type: 'sync', document, requestId: 'running' });
    await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
    // The cancel lands while the rebuild is already running.
    post(scope, { type: 'cancel', requestId: 'running' });
    gate.resolve();
    await new Promise((resolve) => setTimeout(resolve, 0));

    const failures = scope.postMessage.mock.calls
      .map(([message]) => message)
      .filter(
        (message) =>
          (message.type === 'sync' && !message.ok) ||
          (message.type === 'state' && message.phase === 'failed')
      );
    expect(failures).toHaveLength(0);
  });

  it('skips a queued export cancelled before it started', async () => {
    const gate = deferred<Uint8Array>();
    const exportMesh = vi
      .fn<() => Promise<Uint8Array>>()
      .mockImplementationOnce(() => gate.promise)
      .mockImplementation(async () => new Uint8Array([1]));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportMesh
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Cancelled Export', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const exportRequest = (requestId: string) =>
      ({
        type: 'export',
        requestId,
        document,
        bodyIds: document.bodyOrder,
        format: '3mf',
        deflection: 0.05
      }) as const;
    post(scope, exportRequest('mesh-a'));
    post(scope, exportRequest('mesh-b'));
    // The cancel lands while mesh-b is still queued behind the running job.
    post(scope, { type: 'cancel', requestId: 'mesh-b' });
    gate.resolve(new Uint8Array([9]));

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'export',
          ok: true,
          requestId: 'mesh-a'
        }),
        expect.anything()
      )
    );
    // Let the queue surface (and skip) the cancelled job.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(exportMesh).toHaveBeenCalledTimes(1);
    const meshBMessages = scope.postMessage.mock.calls.filter(
      ([message]) => (message as { requestId?: string }).requestId === 'mesh-b'
    );
    expect(meshBMessages).toHaveLength(0);
  });

  it('keeps no record of a cancel that arrives after its job finished', async () => {
    const exportMesh = vi
      .fn<() => Promise<Uint8Array>>()
      .mockImplementation(async () => new Uint8Array([1]));
    const { scope } = await installWorker(async () => derived('unused'), {
      exportMesh
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Late Cancel', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const exportRequest = {
      type: 'export',
      requestId: 'mesh-late',
      document,
      bodyIds: document.bodyOrder,
      format: '3mf',
      deflection: 0.05
    } as const;
    const answers = () =>
      scope.postMessage.mock.calls.filter(
        ([message]) =>
          (message as { type?: string; requestId?: string }).type ===
            'export' &&
          (message as { requestId?: string }).requestId === 'mesh-late'
      );
    post(scope, exportRequest);
    await vi.waitFor(() => expect(answers()).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 0));
    // Too late: the job has finished. Kept, the id stayed in the cancelled
    // set for the session, and would skip a later job of the same id.
    post(scope, { type: 'cancel', requestId: 'mesh-late' });
    post(scope, exportRequest);
    await vi.waitFor(() => expect(answers()).toHaveLength(2));
    expect(exportMesh).toHaveBeenCalledTimes(2);
  });

  it('answers solve-sketch requests with the adapter outcome', async () => {
    const outcome = {
      classification: 'solved',
      converged: true,
      iterations: 3,
      maxResidual: 0,
      rolledBack: false,
      dof: { dof: 4, rank: 2, numParams: 6, numEquations: 2 },
      constraintResiduals: [],
      objects: []
    };
    const solveSketch = vi.fn(async () => outcome);
    const { scope } = await installWorker(async () => derived('unused'), {
      solveSketch
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Sketch Solve', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'solve-sketch',
      requestId: 'solve-1',
      document,
      sketchId: toSketchId('sketch_a')
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'solve-sketch',
          ok: true,
          requestId: 'solve-1',
          outcome
        })
      )
    );
    expect(solveSketch).toHaveBeenCalledWith(document, 'sketch_a');

    // A relation applied on add holds its first pick through the worker.
    const anchor = { objectIds: ['line_a'] };
    post(scope, {
      type: 'solve-sketch',
      requestId: 'solve-2',
      document,
      sketchId: toSketchId('sketch_a'),
      anchor
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'solve-sketch', requestId: 'solve-2' })
      )
    );
    expect(solveSketch).toHaveBeenLastCalledWith(document, 'sketch_a', {
      anchor
    });
  });

  it('answers mesh-quality requests with the adapter report', async () => {
    const report = { watertight: true, bodies: [] };
    const meshQuality = vi.fn(async () => report);
    const { scope } = await installWorker(async () => derived('unused'), {
      meshQuality
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Quality Check', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'mesh-quality',
      requestId: 'quality-1',
      document,
      bodyIds: document.bodyOrder,
      deflection: 0.08
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'mesh-quality',
          ok: true,
          requestId: 'quality-1',
          report
        })
      )
    );
    // The kernel's default facet angle: none sent. #2498: the active row's
    // bodies are read through its builds' failures, as its mesh file is.
    expect(meshQuality).toHaveBeenCalledWith(
      document,
      document.bodyOrder,
      0.08,
      { failures: ACTIVE_ROW_MESH_READING.failures }
    );
  });

  it("checks a row's mesh file over the bodies it writes, not the ones its build holds back (#2498)", async () => {
    // A row whose Round failed: the unrounded Stock stands under its id,
    // and the row's mesh file leaves it out (#2254).
    let row = addPrimitiveFeature(
      createProjectDocument('Row', toUserId('user')),
      {
        name: 'Base',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 6 }
      }
    );
    const base = row.bodyOrder.at(-1)!;
    row = addPrimitiveFeature(row, {
      name: 'Stock',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 5 }
    });
    const rounded = filletEdges(row, {
      name: 'Round',
      targetBodyId: row.bodyOrder.at(-1)!,
      edgeHashes: [1],
      size: 100
    });
    const round = listFeaturesInOrder(rounded.document).find(
      (feature) => feature.name === 'Round'
    )!;
    const documentExportBuild = vi.fn(async () => ({
      bodies: [
        { bodyId: base, name: 'Base' },
        { bodyId: rounded.bodyId, name: 'Stock' }
      ],
      built: [
        { bodyId: base, consumed: false },
        { bodyId: rounded.bodyId, consumed: false }
      ],
      featureWarnings: [
        {
          featureId: round.featureId,
          featureName: 'Round',
          kind: 'build-failed' as const,
          message: 'failed'
        }
      ],
      sketchProjections: {}
    }));
    const report = { watertight: true, bodies: [] };
    const meshQuality = vi.fn(async () => report);
    const { scope } = await installWorker(async () => derived('unused'), {
      documentExportBuild,
      meshQuality
    });
    post(scope, {
      type: 'mesh-quality',
      requestId: 'row-quality',
      document: rounded.document,
      bodyIds: [],
      allShownBodies: true,
      deflection: 0.08,
      units: 'cm'
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'mesh-quality',
          ok: true,
          requestId: 'row-quality',
          report
        })
      )
    );
    expect(meshQuality).toHaveBeenCalledWith(rounded.document, [base], 0.08, {
      units: 'cm'
    });
  });

  it("checks another row as its mesh file builds it, and says the row's refusal as the export's (#2860)", async () => {
    const refusal =
      'Configuration “Wide” cannot be exported: Above cannot be solved: the edge moved.';
    const model = createProjectDocument('Model', toUserId('user'));
    const built = createProjectDocument('Built row', toUserId('user'));
    const exportConfigurationRow = vi.fn(
      async (_document: ProjectDocument, rowId: string) => {
        if (rowId === 'wide') throw new Error(refusal);
        return built;
      }
    );
    const box = 'body_box' as BodyId;
    const documentExportBuild = vi.fn(async () => ({
      bodies: [{ bodyId: box, name: 'Block' }],
      built: [{ bodyId: box, consumed: false }],
      featureWarnings: [],
      sketchProjections: {}
    }));
    const report = { watertight: true, bodies: [] };
    const meshQuality = vi.fn(async () => report);
    const { scope } = await installWorker(async () => derived('unused'), {
      exportConfigurationRow,
      documentExportBuild,
      meshQuality
    });
    post(scope, {
      type: 'mesh-quality',
      requestId: 'wide-quality',
      document: model,
      bodyIds: [],
      allShownBodies: true,
      rowId: 'wide',
      deflection: 0.08
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'mesh-quality',
        ok: false,
        requestId: 'wide-quality',
        error: refusal,
        exportRefusal: true
      })
    );
    // Nothing of the row is measured: its file is refused.
    expect(meshQuality).not.toHaveBeenCalled();
    // A row that builds is measured as that build, with the request.
    post(scope, {
      type: 'mesh-quality',
      requestId: 'large-quality',
      document: model,
      bodyIds: [],
      allShownBodies: true,
      rowId: 'large',
      deflection: 0.08,
      formats: ['stl', '3mf'],
      perBody: true,
      activeRowFor: [{ componentId: 'c_peg', rowId: 'wide' }]
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'mesh-quality',
          ok: true,
          requestId: 'large-quality'
        })
      )
    );
    expect(exportConfigurationRow).toHaveBeenLastCalledWith(model, 'large');
    expect(documentExportBuild).toHaveBeenCalledWith(built);
    expect(meshQuality).toHaveBeenCalledWith(built, [box], 0.08, {
      activeRowFor: [{ componentId: 'c_peg', rowId: 'wide' }],
      formats: ['stl-ascii', '3mf'],
      perBody: true
    });
  });

  it("says a row's check as its file's refusal when the row's build holds back every body (#2860 review)", async () => {
    // The row's only body is a Stock whose Round failed: its mesh file is
    // refused with the failed feature's reason, and so is its check.
    const stock = addPrimitiveFeature(
      createProjectDocument('Row', toUserId('user')),
      {
        name: 'Stock',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    const rounded = filletEdges(stock, {
      name: 'Round',
      targetBodyId: stock.bodyOrder.at(-1)!,
      edgeHashes: [1],
      size: 100
    });
    const round = listFeaturesInOrder(rounded.document).find(
      (feature) => feature.name === 'Round'
    )!;
    const documentExportBuild = vi.fn(async () => ({
      bodies: [{ bodyId: rounded.bodyId, name: 'Stock' }],
      built: [{ bodyId: rounded.bodyId, consumed: false }],
      featureWarnings: [
        {
          featureId: round.featureId,
          featureName: 'Round',
          kind: 'build-failed' as const,
          message: 'failed'
        }
      ],
      sketchProjections: {}
    }));
    const meshQuality = vi.fn();
    const { scope } = await installWorker(async () => derived('unused'), {
      exportConfigurationRow: vi.fn(async () => rounded.document),
      documentExportBuild,
      meshQuality
    });
    post(scope, {
      type: 'mesh-quality',
      requestId: 'held-row',
      document: rounded.document,
      bodyIds: [],
      allShownBodies: true,
      rowId: 'rounded',
      deflection: 0.08
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'mesh-quality',
          ok: false,
          requestId: 'held-row',
          error: expect.stringContaining(
            '“Round” failed to rebuild'
          ) as unknown,
          exportRefusal: true
        })
      )
    );
    expect(meshQuality).not.toHaveBeenCalled();
  });

  it('marks a check the kernel refuses as the export’s refusal, and a failed check as none (#2860)', async () => {
    const meshQuality = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(new Error('Export refused: Peg is shown in “Wide”.'), {
          exportRefusal: true
        })
      )
      .mockRejectedValueOnce(new Error('Body body_box has no exact geometry.'));
    const { scope } = await installWorker(async () => derived('unused'), {
      meshQuality
    });
    const document = createProjectDocument('Model', toUserId('user'));
    for (const requestId of ['refused', 'failed'])
      post(scope, {
        type: 'mesh-quality',
        requestId,
        document,
        bodyIds: ['body_box' as BodyId],
        deflection: 0.08
      });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'mesh-quality',
        ok: false,
        requestId: 'refused',
        error: 'Export refused: Peg is shown in “Wide”.',
        exportRefusal: true
      })
    );
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'mesh-quality',
        ok: false,
        requestId: 'failed',
        error: 'Body body_box has no exact geometry.'
      })
    );
  });

  it('marks a section the plane misses as a miss, and a failed cut as none (#2900)', async () => {
    const drawingSection = vi
      .fn()
      .mockRejectedValueOnce(
        Object.assign(
          new Error('The section line does not cut any body in this view.'),
          { missed: true }
        )
      )
      .mockRejectedValueOnce(new Error('Body body_box has no exact geometry.'));
    const { scope } = await installWorker(async () => derived('unused'), {
      drawingSection
    });
    const document = createProjectDocument('Model', toUserId('user'));
    for (const requestId of ['missed', 'failed'])
      post(scope, {
        type: 'drawing-tessellation',
        requestId,
        document,
        bodyIds: ['body_box' as BodyId],
        section: { normal: { x: 1, y: 0, z: 0 }, depth: 0 }
      });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'drawing-tessellation',
        ok: false,
        requestId: 'missed',
        error: 'The section line does not cut any body in this view.',
        missed: true
      })
    );
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'drawing-tessellation',
        ok: false,
        requestId: 'failed',
        error: 'Body body_box has no exact geometry.'
      })
    );
  });

  it('answers recognize-imported-face requests with the adapter summary', async () => {
    const summary = {
      kind: 'recognized',
      featureKind: 'counterbore',
      message: 'Counterbore recognized from the imported STEP body.',
      dimensions: {
        outerDiameter: 10,
        innerDiameter: 5,
        counterboreDepth: 2,
        totalDepth: 6
      }
    };
    const recognizeImportedFace = vi.fn(
      async (input: {
        document: ProjectDocument;
        bodyId: BodyId;
        faceHash: number;
      }): Promise<typeof summary> => {
        expect(input.faceHash).toBe(701);
        return summary;
      }
    );
    const { scope } = await installWorker(async () => derived('unused'), {
      recognizeImportedFace
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Recognition Check', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const bodyId = document.bodyOrder[0]!;
    post(scope, {
      type: 'recognize-imported-face',
      requestId: 'recognition-1',
      document,
      bodyId,
      faceHash: 701,
      topologyId: 'face:701'
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'recognize-imported-face',
          ok: true,
          requestId: 'recognition-1',
          bodyId,
          faceHash: 701,
          summary
        })
      )
    );
    // The worker resolves the v5 face reference from the derived topology
    // rather than trusting the caller's pick blindly.
    expect(recognizeImportedFace).toHaveBeenCalledOnce();
    expect(recognizeImportedFace.mock.calls[0]![0]).toMatchObject({
      bodyId,
      faceHash: 701
    });
  });

  it('reports a recognize-imported-face adapter failure by request id', async () => {
    const recognizeImportedFace = vi.fn(async () => {
      throw new Error('kernel refused the query');
    });
    const { scope } = await installWorker(async () => derived('unused'), {
      recognizeImportedFace
    });
    const document = addPrimitiveFeature(
      createProjectDocument('Recognition Failure', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, {
      type: 'recognize-imported-face',
      requestId: 'recognition-2',
      document,
      bodyId: document.bodyOrder[0]!,
      faceHash: 702
    });

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'recognize-imported-face',
          ok: false,
          requestId: 'recognition-2',
          error: 'kernel refused the query'
        })
      )
    );
  });

  it.each(['__proto__', 'constructor', 'toString'])(
    'never resolves a face reference through an inherited member for body "%s"',
    async (bodyId) => {
      const inherited: string[] = [];
      Object.defineProperty(Object.prototype, 'topology', {
        configurable: true,
        get(this: unknown) {
          if (this === Object.prototype || typeof this === 'function')
            inherited.push(String(bodyId));
          return undefined;
        }
      });
      try {
        const recognizeImportedFace = vi.fn(async () => ({
          kind: 'unsupported',
          refusalReason: 'seed-face-missing',
          message: 'missing'
        }));
        const { scope } = await installWorker(async () => derived('unused'), {
          recognizeImportedFace
        });
        const document = addPrimitiveFeature(
          createProjectDocument('Recognition Ids', toUserId('user')),
          {
            name: 'Box',
            primitiveKind: 'box',
            dimensions: { width: 10, height: 20, depth: 30 }
          }
        );
        post(scope, {
          type: 'recognize-imported-face',
          requestId: 'recognition-3',
          document,
          bodyId: toBodyId(bodyId),
          faceHash: 703,
          topologyId: 'face:703'
        });
        await vi.waitFor(() =>
          expect(scope.postMessage).toHaveBeenCalledWith(
            expect.objectContaining({ requestId: 'recognition-3', ok: true })
          )
        );
        expect(inherited).toEqual([]);
        const input = (
          recognizeImportedFace.mock.calls[0] as unknown[] | undefined
        )?.[0] as Record<string, unknown> | undefined;
        expect(input).toBeDefined();
        expect(input).not.toHaveProperty('faceReference');
      } finally {
        delete (Object.prototype as { topology?: unknown }).topology;
      }
    }
  );
});

describe('resolveSourceBytes download safeguards', () => {
  interface ResolveSourceBytes {
    (
      ref: { checksumSha256: string },
      context: { artifactId: string; sourceName: string }
    ): Promise<Uint8Array>;
  }

  interface TranslationStore {
    load: (key: { checksumSha256: string }) => Promise<unknown>;
  }

  async function installResolver(translations?: TranslationStore) {
    const scope: FakeWorkerScope = echoBarriers({
      postMessage: vi.fn(),
      onmessage: null
    });
    let resolveSourceBytes!: ResolveSourceBytes;
    let adapterDeps!: {
      stepTranslations?: TranslationStore;
      sourceAvailable?: unknown;
    };
    if (translations)
      vi.doMock('../lib/stepTranslationStore', async (importOriginal) => ({
        ...(await importOriginal<object>()),
        deviceStepTranslationStore: () => translations
      }));
    const createExactKernelAdapter = vi.fn(
      async (
        deps: { resolveSourceBytes: ResolveSourceBytes } & typeof adapterDeps
      ) => {
        resolveSourceBytes = deps.resolveSourceBytes;
        adapterDeps = deps;
        return {
          syncDocument: vi.fn(async () => derived('unused')),
          hasTransientFailures: vi.fn(() => false),
          exportStep: vi.fn(),
          exportStl: vi.fn(),
          exportMesh: vi.fn(),
          meshQuality: vi.fn(),
          inspectStep: vi.fn(),
          dispose: vi.fn()
        };
      }
    );
    const putSourceBlob = vi.fn(async (bytes: Uint8Array<ArrayBuffer>) => ({
      checksumSha256: await sha256Hex(bytes)
    }));
    vi.stubGlobal('self', scope);
    vi.doMock('@openzcad/kernel-adapter/exact', () => ({
      createExactKernelAdapter
    }));
    vi.doMock('../lib/localProjectStore', () => ({
      loadSourceBlob: vi.fn(async () => null),
      putSourceBlob,
      sha256Hex
    }));
    await import('./geometryWorker');
    // Loading the exact kernel captures the resolver wired into the adapter.
    const document = addPrimitiveFeature(
      createProjectDocument('Imports', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    post(scope, { type: 'sync', document });
    await vi.waitFor(() => expect(createExactKernelAdapter).toHaveBeenCalled());
    return { resolveSourceBytes, putSourceBlob, scope, deps: adapterDeps };
  }

  const arrivalsIn = (scope: FakeWorkerScope) =>
    scope.postMessage.mock.calls.filter(
      ([message]) =>
        (message as { type?: unknown } | null)?.type === 'sources-arrived'
    ).length;

  async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), (value) =>
      value.toString(16).padStart(2, '0')
    ).join('');
  }

  const context = { artifactId: 'artifact_cloud', sourceName: 'part.step' };

  it('verifies the checksum before persisting a downloaded artifact', async () => {
    const { resolveSourceBytes, putSourceBlob } = await installResolver();
    const bytes = new TextEncoder().encode('ISO-10303-21;');
    const checksumSha256 = await sha256Hex(bytes);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(bytes))
    );

    const resolved = await resolveSourceBytes({ checksumSha256 }, context);

    expect(resolved).toEqual(bytes);
    expect(putSourceBlob).toHaveBeenCalledOnce();
  });

  it('rejects a checksum mismatch without persisting the bytes', async () => {
    const { resolveSourceBytes, putSourceBlob } = await installResolver();
    const correct = await sha256Hex(new TextEncoder().encode('expected'));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(new TextEncoder().encode('tampered')))
    );

    await expect(
      resolveSourceBytes({ checksumSha256: correct }, context)
    ).rejects.toThrow('could not be fetched');
    expect(putSourceBlob).not.toHaveBeenCalled();
  });

  it('refuses a download whose declared length exceeds the import budget', async () => {
    const { resolveSourceBytes, putSourceBlob } = await installResolver();
    const checksumSha256 = await sha256Hex(new Uint8Array(1));
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(new Uint8Array(1), {
            headers: { 'content-length': String(129 * 1024 * 1024) }
          })
      )
    );

    await expect(
      resolveSourceBytes({ checksumSha256 }, context)
    ).rejects.toThrow('could not be fetched');
    expect(putSourceBlob).not.toHaveBeenCalled();
  });

  it('stops reading a streamed body once it passes the import budget', async () => {
    const { resolveSourceBytes, putSourceBlob } = await installResolver();
    const checksumSha256 = await sha256Hex(new Uint8Array(1));
    // No content-length: the byte ceiling has to hold while streaming.
    const chunk = new Uint8Array(16 * 1024 * 1024);
    let chunksRemaining = 9; // 144 MiB > 128 MiB budget.
    const body = new ReadableStream<Uint8Array>({
      pull(controllerInstance) {
        if (chunksRemaining === 0) {
          controllerInstance.close();
          return;
        }
        chunksRemaining -= 1;
        controllerInstance.enqueue(chunk);
      }
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(body))
    );

    await expect(
      resolveSourceBytes({ checksumSha256 }, context)
    ).rejects.toThrow('could not be fetched');
    expect(putSourceBlob).not.toHaveBeenCalled();
  });

  it('says a source a read failed on for the moment has come, once, when a later read gets it (#2554)', async () => {
    const { resolveSourceBytes, scope } = await installResolver();
    const bytes = new TextEncoder().encode('ISO-10303-21;');
    const checksumSha256 = await sha256Hex(bytes);
    const arrivals = () =>
      scope.postMessage.mock.calls.filter(
        ([message]) =>
          (message as { type?: unknown } | null)?.type === 'sources-arrived'
      ).length;
    // The download fails for the moment: a kept build waits on it.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 }))
    );
    await expect(
      resolveSourceBytes({ checksumSha256 }, context)
    ).rejects.toThrow('could not be fetched');
    expect(arrivals()).toBe(0);
    // A later read (the live model's retry, say) gets it: said once.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(bytes))
    );
    await expect(
      resolveSourceBytes({ checksumSha256 }, context)
    ).resolves.toEqual(bytes);
    expect(arrivals()).toBe(1);
    await resolveSourceBytes({ checksumSha256 }, context);
    expect(arrivals()).toBe(1);
  });

  it('says the network is back to a read that was failing through it, once, when it fails (#2554 review)', async () => {
    const { resolveSourceBytes, scope } = await installResolver();
    const online = () => (scope as { ononline?: () => void }).ononline?.();
    const checksumSha256 = await sha256Hex(new Uint8Array(1));
    // A download stalls through the outage; the network is back before it
    // fails, while nothing is awaited yet.
    let fail!: () => void;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((_resolve, reject) => {
            fail = () => reject(new TypeError('Failed to fetch'));
          })
      )
    );
    const stalled = resolveSourceBytes({ checksumSha256 }, context);
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
    online();
    expect(arrivalsIn(scope)).toBe(0);
    fail();
    await expect(stalled).rejects.toThrow('could not be fetched');
    // Said once the read fails: what waited on it is asked for again.
    expect(arrivalsIn(scope)).toBe(1);
    // A read begun after the network came back that fails says nothing.
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 }))
    );
    await expect(
      resolveSourceBytes({ checksumSha256 }, context)
    ).rejects.toThrow('could not be fetched');
    expect(arrivalsIn(scope)).toBe(1);
  });

  it('says the network is back to a read that joined a download begun before it, its first reader cancelled (#2554 re-check)', async () => {
    const { resolveSourceBytes, scope } = await installResolver();
    const online = () => (scope as { ononline?: () => void }).ononline?.();
    const checksumSha256 = await sha256Hex(new Uint8Array(3));
    let fail!: () => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((_resolve, reject) => {
          fail = () => reject(new TypeError('Failed to fetch'));
        })
    );
    vi.stubGlobal('fetch', fetch);
    // A row build begins the download, stalled by the outage, and is
    // cancelled (superseded) while it stalls.
    const cancelled = new AbortController();
    const first = resolveSourceBytes({ checksumSha256 }, {
      ...context,
      signal: cancelled.signal
    } as typeof context);
    await vi.waitFor(() => expect(fail).toBeTypeOf('function'));
    cancelled.abort();
    // The network is back while nothing is awaited; the build that
    // replaced it joins the same download.
    online();
    const second = resolveSourceBytes({ checksumSha256 }, context);
    expect(fetch).toHaveBeenCalledOnce();
    fail();
    await expect(first).rejects.toThrow('could not be fetched');
    await expect(second).rejects.toThrow('could not be fetched');
    // The read that survives says it, once: its row is asked for again.
    expect(arrivalsIn(scope)).toBe(1);
  });

  it('says an awaited source has come when its stored translation is read, never on an availability check alone (#2554 review)', async () => {
    const translation = { translated: true };
    const store: { held?: unknown } = {};
    const load = vi.fn(async () => store.held);
    const { resolveSourceBytes, scope, deps } = await installResolver({
      load
    });
    const { confirmExactSourceAvailable } =
      await import('../lib/exactSourceResolver');
    // A check that the source could be read is passed on as it is: it
    // says nothing, so a download that then fails cannot say it again
    // on every build its saying asks for.
    expect(deps.sourceAvailable).toBe(confirmExactSourceAvailable);
    const checksumSha256 = await sha256Hex(new Uint8Array(2));
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(null, { status: 503 }))
    );
    await expect(
      resolveSourceBytes({ checksumSha256 }, context)
    ).rejects.toThrow('could not be fetched');
    // No translation held: nothing said.
    await deps.stepTranslations!.load({ checksumSha256 });
    expect(arrivalsIn(scope)).toBe(0);
    // Its stored translation is read: the build no longer waits on it.
    store.held = translation;
    await expect(deps.stepTranslations!.load({ checksumSha256 })).resolves.toBe(
      translation
    );
    expect(arrivalsIn(scope)).toBe(1);
    await deps.stepTranslations!.load({ checksumSha256 });
    expect(arrivalsIn(scope)).toBe(1);
  });

  it('says a source may have come when the network is back, only while one is awaited (#2554)', async () => {
    const { resolveSourceBytes, scope } = await installResolver();
    const online = () => (scope as { ononline?: () => void }).ononline?.();
    const arrivals = () =>
      scope.postMessage.mock.calls.filter(
        ([message]) =>
          (message as { type?: unknown } | null)?.type === 'sources-arrived'
      ).length;
    online();
    expect(arrivals()).toBe(0);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch');
      })
    );
    await expect(
      resolveSourceBytes(
        { checksumSha256: await sha256Hex(new Uint8Array(1)) },
        context
      )
    ).rejects.toThrow('could not be fetched');
    online();
    expect(arrivals()).toBe(1);
  });
});
