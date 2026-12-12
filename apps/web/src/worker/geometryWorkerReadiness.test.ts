import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder,
  updateFeature
} from '@openzcad/document-core';
import type { PersistedHistorySession } from '@openzcad/kernel-adapter/exact';
import {
  toBodyId,
  toUserId,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import type {
  GeometryWorkerRequest,
  GeometryWorkerResult,
  GeometryWorkerState
} from './geometryWorker';

/**
 * The split of a reopen's first readiness (audit 52c94735, "Reopen and
 * import"): the worker hands its own steps over with its first live
 * `ready`, once, and only for the build that produced it. The adapter and
 * the session store are fakes; `lib/workerReadiness.test.ts` covers the
 * timeline and its measures.
 */

const SESSION = { stored: true } as unknown as PersistedHistorySession;

const store = vi.hoisted(() => ({
  load: vi.fn(async (): Promise<unknown> => null)
}));
vi.mock('../lib/kernelSessionStore', () => ({
  kernelSessionIdentity: () => 'identity',
  MAX_KERNEL_SESSION_BYTES: 48 * 1024 * 1024,
  loadKernelSession: store.load,
  saveKernelSession: vi.fn(async () => true),
  noteKernelSessionRestoreFailure: vi.fn(async () => 'retry'),
  touchKernelSession: vi.fn(async () => undefined)
}));

function derived(): ProjectDocument['derived'] {
  const bodyId = toBodyId('body_plate');
  return {
    bodyRepresentations: {
      [bodyId]: {
        bodyId,
        name: 'Plate',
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
        bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 0 } }
      }
    },
    exportableBodyIds: [],
    warnings: [],
    updatedAt: '2026-12-11T00:00:00.000Z'
  };
}

interface FakeWorkerScope {
  postMessage: ReturnType<typeof vi.fn>;
  onmessage: ((event: MessageEvent<GeometryWorkerRequest>) => void) | null;
}

async function installWorker(
  syncDocument: (...args: unknown[]) => Promise<ProjectDocument['derived']>,
  kernelLoaded: Promise<void> = Promise.resolve()
) {
  const scope: FakeWorkerScope = {
    postMessage: vi.fn((message: { type: string }) => {
      // #2974: the main thread echoes each read barrier.
      if (message.type === 'message-barrier')
        setTimeout(
          () =>
            scope.onmessage?.({
              data: message
            } as unknown as MessageEvent<GeometryWorkerRequest>),
          0
        );
    }),
    onmessage: null
  };
  const adapter = {
    syncDocument: vi.fn(syncDocument),
    currentMassPropertiesEpoch: vi.fn(() => 1),
    hasTransientFailures: vi.fn(() => false),
    hasHistoryFor: vi.fn(() => false),
    captureHistorySession: vi.fn(async () => null),
    needsHistoryWarmup: vi.fn(() => false),
    warmHistory: vi.fn(async () => false),
    dispose: vi.fn()
  };
  vi.stubGlobal('self', scope);
  const order: string[] = [];
  vi.doMock('@openzcad/kernel-adapter/kernel-binary-prefetch', () => ({
    prefetchKernelBinary: vi.fn(() => order.push('binary'))
  }));
  vi.doMock('@openzcad/kernel-adapter/exact', () => ({
    createExactKernelAdapter: vi.fn(async () => {
      order.push('module');
      await kernelLoaded;
      return adapter;
    }),
    estimateStructuredBytes: () => 10,
    isPersistedHistorySession: (value: unknown) => value === SESSION,
    kernelSnapshotBuildId: () => 'kernel-build'
  }));
  await import('./geometryWorker');
  return { scope, adapter, order };
}

function post(scope: FakeWorkerScope, request: GeometryWorkerRequest): void {
  scope.onmessage?.({ data: request } as MessageEvent<GeometryWorkerRequest>);
}

function readyStates(scope: FakeWorkerScope): GeometryWorkerState[] {
  return scope.postMessage.mock.calls
    .map(([message]) => message as GeometryWorkerResult)
    .filter(
      (message): message is GeometryWorkerState =>
        message.type === 'state' && message.phase === 'ready'
    );
}

const spanNames = (state: GeometryWorkerState | undefined) =>
  state?.readiness?.spans.map((span) => span.name);

let document: ProjectDocument;

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  // Sessions are off in dev servers; the worker under test is a build.
  vi.stubEnv('DEV', false);
  store.load.mockResolvedValue(null);
  document = addPrimitiveFeature(
    createProjectDocument('Holder', toUserId('user_owner')),
    {
      name: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 24, depth: 10 }
    }
  );
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('geometry worker first readiness', { timeout: 15_000 }, () => {
  it('hands its steps over with the first live ready of a reopen, once', async () => {
    store.load.mockResolvedValueOnce(SESSION);
    let releaseKernel!: () => void;
    const kernelLoaded = new Promise<void>((resolve) => {
      releaseKernel = resolve;
    });
    const { scope, adapter, order } = await installWorker(async (...args) => {
      const options = args[4] as {
        onGeometryReady?: (geometry: GeometryReadyState) => void;
      };
      options.onGeometryReady?.({
        bodyRepresentations: {}
      } as unknown as GeometryReadyState);
      return derived();
    }, kernelLoaded);
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            (message as GeometryWorkerState).phase === 'loading-remus'
        )
      ).toBe(true)
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseKernel();
    await vi.waitFor(() => expect(readyStates(scope)).toHaveLength(1));
    const [first] = readyStates(scope);
    expect(first).toMatchObject({ stale: false });
    expect(spanNames(first)).toEqual([
      'boot',
      'waiting',
      'kernel',
      'session',
      'build',
      'geometry'
    ]);
    const spans = Object.fromEntries(
      first!.readiness!.spans.map((span) => [span.name, span])
    );
    // The kernel load held the worker back; the build followed the session
    // read; geometry arrived inside the build; the post came last.
    expect(spans.kernel!.end - spans.kernel!.start).toBeGreaterThanOrEqual(15);
    expect(spans.session!.start).toBeGreaterThanOrEqual(spans.kernel!.end);
    expect(spans.build!.start).toBeGreaterThanOrEqual(spans.session!.end);
    expect(spans.geometry!.end).toBeLessThanOrEqual(spans.build!.end);
    expect(first!.readiness!.postedAt).toBeGreaterThanOrEqual(spans.build!.end);
    expect(adapter.syncDocument.mock.calls[0]?.[4]).toEqual(
      expect.objectContaining({ persistedSession: SESSION })
    );
    // The core binary's fetch began with the load, before the module ran.
    expect(order).toEqual(['binary', 'module']);

    // Later results carry nothing.
    const edited = updateFeature(document, {
      featureId: listFeaturesInOrder(document)[0]!.featureId,
      data: { dimensions: { width: 41, height: 24, depth: 10 } }
    });
    post(scope, { type: 'sync', document: edited, lineageDemand: [] });
    await vi.waitFor(() => expect(readyStates(scope)).toHaveLength(2));
    expect(readyStates(scope)[1]!.readiness).toBeUndefined();
    post(scope, { type: 'cancel' });
  });

  it('keeps the spans for the live result when a one-off check finishes first', async () => {
    const { scope } = await installWorker(async () => derived());
    post(scope, {
      type: 'sync',
      requestId: 'check-1',
      document,
      lineageDemand: []
    });
    await vi.waitFor(() => expect(readyStates(scope)).toHaveLength(1));
    expect(readyStates(scope)[0]!.readiness).toBeUndefined();
    post(scope, { type: 'sync', document, lineageDemand: [] });
    await vi.waitFor(() => expect(readyStates(scope)).toHaveLength(2));
    const live = readyStates(scope)[1]!;
    expect(live.requestId).toBeUndefined();
    // Not a persisted project: nothing was read from the session store.
    expect(spanNames(live)).toEqual(
      expect.arrayContaining(['boot', 'waiting', 'kernel'])
    );
    expect(spanNames(live)).not.toContain('session');
    expect(store.load).not.toHaveBeenCalled();
    post(scope, { type: 'cancel' });
  });
});
