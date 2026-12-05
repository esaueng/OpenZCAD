import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument,
  updateFeature,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type { PersistedHistorySession } from '@openzcad/kernel-adapter/exact';
import {
  toBodyId,
  toUserId,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import { geometryContentKey } from './exactRebuildCache';
import type {
  GeometryWorkerRequest,
  GeometryWorkerResult
} from './geometryWorker';
import {
  KERNEL_SESSION_IDLE_MS,
  KERNEL_SESSION_WARMUP_IDLE_MS
} from './kernelSessionPersistence';

/**
 * The geometry worker's persisted-session wiring: which syncs may offer a
 * stored kernel session and capture one (only the user's own local project,
 * marked `persistSession` by the app), and what drops a scheduled capture or
 * warm-up. The adapter and the store are fakes; the adapter's own matching
 * is covered by `test/kernel-session-snapshot.test.ts`.
 */

const SESSION = { stored: true } as unknown as PersistedHistorySession;

const store = vi.hoisted(() => ({
  load: vi.fn(
    async (
      _projectId: string,
      _contentKey: string,
      _identity: string
    ): Promise<unknown> => null
  ),
  save: vi.fn(async () => true),
  noteRestoreFailure: vi.fn(async (): Promise<'rejected' | 'retry'> => 'retry'),
  touch: vi.fn(async () => undefined)
}));
vi.mock('../lib/kernelSessionStore', () => ({
  kernelSessionIdentity: () => 'identity',
  MAX_KERNEL_SESSION_BYTES: 48 * 1024 * 1024,
  loadKernelSession: store.load,
  saveKernelSession: store.save,
  noteKernelSessionRestoreFailure: store.noteRestoreFailure,
  touchKernelSession: store.touch
}));

/** A one-body result, drawn with a draft display mesh or at full quality. */
function derived(draft = false): ProjectDocument['derived'] {
  const bodyId = toBodyId('body_released');
  return {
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
        ...(draft ? { displayQuality: 'draft' as const } : {})
      }
    },
    exportableBodyIds: [],
    warnings: [],
    updatedAt: '2026-11-12T00:00:00.000Z'
  };
}

interface FakeWorkerScope {
  postMessage: ReturnType<typeof vi.fn>;
  onmessage: ((event: MessageEvent<GeometryWorkerRequest>) => void) | null;
}

async function installWorker(
  syncDocument: (
    ...args: unknown[]
  ) => Promise<ProjectDocument['derived']> = async () => derived()
) {
  const scope: FakeWorkerScope = { postMessage: vi.fn(), onmessage: null };
  const created: {
    options?: {
      onRebuildCacheEvent?: (event: Record<string, unknown>) => void;
    };
  } = {};
  const adapter = {
    syncDocument: vi.fn(syncDocument),
    currentMassPropertiesEpoch: vi.fn(() => 1),
    hasTransientFailures: vi.fn(() => false),
    prepareMassPropertiesForDocument: vi.fn(async () => 2),
    readCurrentMassProperties: vi.fn(() => ({
      status: 'unavailable',
      reason: 'No live solid is available.',
      epoch: 1
    })),
    hasHistoryFor: vi.fn(() => false),
    captureHistorySession: vi.fn(async () => SESSION),
    needsHistoryWarmup: vi.fn(() => true),
    warmHistory: vi.fn(async () => true),
    previewGeometry: vi.fn(async () => ({
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending' as const
    })),
    refineEditPreview: vi.fn(async () => true),
    releaseEditPreview: vi.fn(),
    dispose: vi.fn()
  };
  vi.stubGlobal('self', scope);
  vi.doMock('@openzcad/kernel-adapter/exact', () => ({
    createExactKernelAdapter: vi.fn(async (options: typeof created.options) => {
      created.options = options;
      return adapter;
    }),
    estimateStructuredBytes: () => 10,
    isPersistedHistorySession: (value: unknown) => value === SESSION,
    kernelSnapshotBuildId: () => 'kernel-build'
  }));
  await import('./geometryWorker');
  return { scope, adapter, created };
}

function post(scope: FakeWorkerScope, request: GeometryWorkerRequest): void {
  scope.onmessage?.({ data: request } as MessageEvent<GeometryWorkerRequest>);
}

function messages(scope: FakeWorkerScope): GeometryWorkerResult[] {
  return scope.postMessage.mock.calls.map(
    ([message]) => message as GeometryWorkerResult
  );
}

function published(scope: FakeWorkerScope, version: number): boolean {
  return scope.postMessage.mock.calls.some(
    ([message]) =>
      (message as { type?: string; version?: number }).type ===
        'projection-delta' &&
      (message as { version?: number }).version === version
  );
}

/** Past every idle wait: the capture's and the warm-up's. */
const settle = () =>
  new Promise((resolve) =>
    setTimeout(
      resolve,
      Math.max(KERNEL_SESSION_IDLE_MS, KERNEL_SESSION_WARMUP_IDLE_MS) + 400
    )
  );

const owner = toUserId('user_owner');
let document: ProjectDocument;

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  // Sessions are off in dev servers; the worker under test is a build.
  vi.stubEnv('DEV', false);
  store.load.mockResolvedValue(null);
  document = addPrimitiveFeature(createProjectDocument('Bracket', owner), {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 24, depth: 10 }
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
});

describe('geometry worker persisted sessions', { timeout: 15_000 }, () => {
  it('honours a demand after drawing metadata retains the pending geometry', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume
        }
      }
    };
    const { scope, adapter } = await installWorker(async (...args) =>
      (args[4] as { analysisBudgetMs?: number }).analysisBudgetMs
        ? exact
        : provisional
    );
    post(scope, { type: 'sync', document, persistSession: true });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    const retained = {
      type: 'live-content' as const,
      projectId: document.projectId,
      contentKey: geometryContentKey(document),
      version: document.version + 1
    };
    post(scope, retained);
    post(scope, {
      type: 'analysis-demand',
      projectId: document.projectId,
      version: retained.version,
      bodyIds: [body.bodyId]
    });
    await vi.waitFor(() =>
      expect(adapter.syncDocument).toHaveBeenCalledTimes(2)
    );
    expect(adapter.syncDocument.mock.calls[1]?.[4]).toMatchObject({
      analyzeFirst: [body.bodyId]
    });
    expect(published(scope, retained.version)).toBe(true);
    await vi.waitFor(
      () =>
        expect(adapter.captureHistorySession).toHaveBeenCalledWith(
          expect.objectContaining({ version: retained.version })
        ),
      { timeout: KERNEL_SESSION_IDLE_MS + 2_000 }
    );
  });

  it('reopens a parked analysis on a renewed demand for the same body', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume
        }
      }
    };
    let attempts = 0;
    const { scope, adapter } = await installWorker(async (...args) => {
      if (!(args[4] as { analysisBudgetMs?: number }).analysisBudgetMs)
        return provisional;
      if (++attempts <= 2) throw new Error('Temporary analysis failure');
      return exact;
    });
    vi.useFakeTimers();
    try {
      const demand = {
        type: 'analysis-demand' as const,
        projectId: document.projectId,
        version: document.version,
        bodyIds: [body.bodyId]
      };
      post(scope, { type: 'sync', document });
      await vi.waitFor(() =>
        expect(published(scope, document.version)).toBe(true)
      );
      post(scope, demand);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(attempts).toBe(2);
      // Parked: a demand within the 30 s back-off does not run it at once,
      // but retries it when the back-off ends, with no further demand.
      post(scope, demand);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(attempts).toBe(3);
      expect(adapter.syncDocument.mock.calls.at(-1)?.[4]).toMatchObject({
        analyzeFirst: [body.bodyId]
      });
      expect(messages(scope).at(-1)).toMatchObject({
        type: 'projection-delta',
        analysisCompletion: true
      });
    } finally {
      post(scope, { type: 'cancel' });
      vi.useRealTimers();
    }
  });

  it('backs off a parked analysis that presentation edits keep demanding', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume
        }
      }
    };
    let attempts = 0;
    const { scope } = await installWorker(async (...args) => {
      if (!(args[4] as { analysisBudgetMs?: number }).analysisBudgetMs)
        return provisional;
      attempts += 1;
      throw new Error('Persistent analysis failure');
    });
    vi.useFakeTimers();
    try {
      post(scope, { type: 'sync', document });
      await vi.waitFor(() =>
        expect(published(scope, document.version)).toBe(true)
      );
      let version = document.version;
      // A drawing or rename edit: the same geometry at a new version, and
      // the Inspector asks for the body again.
      const edit = async () => {
        version += 1;
        post(scope, {
          type: 'live-content',
          projectId: document.projectId,
          contentKey: geometryContentKey(document),
          version
        });
        post(scope, {
          type: 'analysis-demand',
          projectId: document.projectId,
          version,
          bodyIds: [body.bodyId]
        });
        await vi.advanceTimersByTimeAsync(1_000);
      };
      await edit();
      expect(attempts).toBe(2);
      // Ten edits inside the first back-off run nothing at once; their
      // demands retry the round once it ends, which parks again for twice
      // as long.
      for (let i = 0; i < 10; i += 1) await edit();
      expect(attempts).toBe(2);
      await vi.advanceTimersByTimeAsync(25_000);
      expect(attempts).toBe(4);
      // The second back-off is 60 s: an edit's demand 40 s in still waits.
      await edit();
      await vi.advanceTimersByTimeAsync(40_000);
      expect(attempts).toBe(4);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(attempts).toBe(6);
      // With nothing asking, a parked round stays parked; a demand after
      // its back-off retries at once.
      await vi.advanceTimersByTimeAsync(300_000);
      expect(attempts).toBe(6);
      await edit();
      expect(attempts).toBe(8);
    } finally {
      post(scope, { type: 'cancel' });
      vi.useRealTimers();
    }
  });

  it('holds a parked retry back during a drag and runs it once the drag ends', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume
        }
      }
    };
    let attempts = 0;
    let parkedAt = 0;
    const { scope } = await installWorker(async (...args) => {
      if (!(args[4] as { analysisBudgetMs?: number }).analysisBudgetMs)
        return provisional;
      if (++attempts <= 2) {
        parkedAt = performance.now();
        throw new Error('Temporary analysis failure');
      }
      return exact;
    });
    vi.useFakeTimers();
    try {
      const demand = {
        type: 'analysis-demand' as const,
        projectId: document.projectId,
        version: document.version,
        bodyIds: [body.bodyId]
      };
      post(scope, { type: 'sync', document });
      await vi.waitFor(() =>
        expect(published(scope, document.version)).toBe(true)
      );
      post(scope, demand);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(attempts).toBe(2);
      // Demanded inside the back-off; a drag's frames arrive every 200 ms
      // from just before the back-off ends until 2 s after it.
      post(scope, demand);
      await vi.advanceTimersByTimeAsync(
        parkedAt + 30_000 - 500 - performance.now()
      );
      for (let frame = 0; frame < 13; frame += 1) {
        post(scope, {
          type: 'preview-geometry',
          requestId: `drag-frame-${frame}`,
          document,
          deferTopology: true
        });
        await vi.advanceTimersByTimeAsync(200);
        expect(attempts).toBe(2);
      }
      // The pointer is held still: nothing starts behind the gesture.
      await vi.advanceTimersByTimeAsync(5_000);
      expect(attempts).toBe(2);
      // Ending the drag (a cancel releases its preview) runs the retry.
      post(scope, {
        type: 'release-edit-preview',
        requestId: 'drag-end',
        document
      });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(attempts).toBe(3);
    } finally {
      post(scope, { type: 'cancel' });
      vi.useRealTimers();
    }
  });

  it('coalesces undemanded analysis publications when meshes exceed the stream budget', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    body.mesh.vertices = new Float32Array(8 * 1024 * 1024 + 1);
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume
        }
      }
    };
    let finish!: (value: ProjectDocument['derived']) => void;
    const stopped = new Promise<ProjectDocument['derived']>((resolve) => {
      finish = resolve;
    });
    let runs = 0;
    const { scope, adapter } = await installWorker(async () =>
      ++runs === 3 ? stopped : provisional
    );
    const publications = () =>
      messages(scope).filter((message) => message.type === 'projection-delta');
    post(scope, { type: 'sync', document });
    try {
      await vi.waitFor(() =>
        expect(adapter.syncDocument).toHaveBeenCalledTimes(3)
      );
      expect(publications()).toHaveLength(1);
    } finally {
      finish(exact);
    }
    await vi.waitFor(() => expect(publications()).toHaveLength(2));
  });

  it('waits for exact analysis when an edit checks a provisional model', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume / 2
        }
      }
    };
    let complete!: (value: ProjectDocument['derived']) => void;
    const checked = new Promise<ProjectDocument['derived']>((resolve) => {
      complete = resolve;
    });
    const { scope, adapter } = await installWorker(async (...args) => {
      const options = args[4] as { deferAnalysis?: boolean };
      return options.deferAnalysis ? provisional : checked;
    });
    post(scope, { type: 'sync', document });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    post(scope, { type: 'sync', document, requestId: 'checked-edit' });
    const editReply = () => {
      const reply = messages(scope).find(
        (message) =>
          message.type === 'sync' && message.requestId === 'checked-edit'
      );
      return reply?.type === 'sync' && reply.ok ? reply : undefined;
    };
    try {
      await vi.waitFor(() =>
        expect(adapter.syncDocument).toHaveBeenCalledTimes(2)
      );
      expect(editReply()).toBeUndefined();
    } finally {
      complete(exact);
    }
    await vi.waitFor(() =>
      expect(editReply()?.derived.bodyRepresentations[body.bodyId]).toEqual(
        body
      )
    );
    post(scope, { type: 'cancel' });
  });

  it('cancels idle analysis when a different project takes over', async () => {
    const exact = derived();
    const body = Object.values(exact.bodyRepresentations)[0]!;
    if (body.analysis === 'pending') throw new Error('Expected an exact body');
    const { volume, ...geometry } = body;
    const provisional: ProjectDocument['derived'] = {
      ...exact,
      bodyRepresentations: {
        [body.bodyId]: {
          ...geometry,
          analysis: 'pending',
          volumeEstimate: volume
        }
      }
    };
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    let cancelled = false;
    const next = createProjectDocument('Next project', owner);
    const { scope, adapter } = await installWorker(async (...args) => {
      const [input, , , , options] = args as [
        ProjectDocument,
        unknown,
        unknown,
        unknown,
        { analysisBudgetMs?: number; cancellation: { isCancelled(): boolean } }
      ];
      if (input.projectId !== document.projectId) return exact;
      if (!options.analysisBudgetMs) return provisional;
      await blocked;
      cancelled = options.cancellation.isCancelled();
      if (cancelled)
        throw Object.assign(new Error('Cancelled'), { category: 'cancelled' });
      return exact;
    });
    post(scope, { type: 'sync', document });
    try {
      await vi.waitFor(
        () => expect(adapter.syncDocument).toHaveBeenCalledTimes(2),
        {
          timeout: 5_000
        }
      );
      post(scope, { type: 'sync', document: next });
    } finally {
      release();
    }
    await vi.waitFor(() =>
      expect(
        messages(scope).some(
          (message) =>
            message.type === 'projection-delta' &&
            message.projectId === next.projectId
        )
      ).toBe(true)
    );
    const oldProjections = messages(scope).filter(
      (message) =>
        message.type === 'projection-delta' &&
        message.projectId === document.projectId
    );
    expect(oldProjections).toHaveLength(1);
    expect(cancelled).toBe(true);
  });

  it('offers and captures the own local project', async () => {
    // Stored for the reopened content only.
    store.load.mockResolvedValueOnce(SESSION);
    const { scope, adapter } = await installWorker();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    expect(store.load).toHaveBeenCalledWith(
      document.projectId,
      expect.any(String),
      'identity'
    );
    expect(adapter.syncDocument.mock.calls[0]?.[4]).toEqual(
      expect.objectContaining({ persistedSession: SESSION })
    );
    await settle();
    // Offered content is known stored: the capture is not written again.
    expect(store.save).not.toHaveBeenCalled();
    // Another revision is captured once idle.
    adapter.hasHistoryFor.mockReturnValue(true);
    const edited = updateFeature(document, {
      featureId: listFeaturesInOrder(document)[0]!.featureId,
      data: { dimensions: { width: 41, height: 24, depth: 10 } }
    });
    post(scope, {
      type: 'sync',
      document: edited,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() => expect(published(scope, edited.version)).toBe(true));
    await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce(), {
      timeout: KERNEL_SESSION_IDLE_MS + 2_000
    });
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: document.projectId,
        identity: 'identity',
        session: SESSION
      })
    );
  });

  /**
   * A worker whose adapter fails to restore the offered session (any reason
   * but cancellation) and replays: the cache event reports `rejected`.
   */
  async function failedRestore() {
    const worker = await installWorker(async (...args) => {
      const options = args[4] as { persistedSession?: unknown };
      if (options.persistedSession)
        worker.created.options?.onRebuildCacheEvent?.({
          kind: 'full-rebuild',
          restored: 0,
          replayed: 1,
          remeasured: 1,
          reusedMeasurements: 0,
          sessionRestore: 'rejected'
        });
      return derived();
    });
    return worker;
  }

  it('overwrites a session that failed to restore with its replay', async () => {
    store.load.mockResolvedValueOnce(SESSION);
    const { scope, adapter } = await failedRestore();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    expect(adapter.syncDocument.mock.calls[0]?.[4]).toEqual(
      expect.objectContaining({ persistedSession: SESSION })
    );
    // The store holds this content, but its record failed: the store
    // counts the failure, and the replay is captured over it.
    await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce(), {
      timeout: KERNEL_SESSION_IDLE_MS + 2_000
    });
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: document.projectId,
        contentKey: store.load.mock.calls[0]?.[1],
        identity: 'identity',
        session: SESSION
      })
    );
    expect(store.noteRestoreFailure).toHaveBeenCalledWith(
      document.projectId,
      store.load.mock.calls[0]?.[1],
      'identity'
    );
    expect(store.touch).not.toHaveBeenCalled();
  });

  it('captures nothing more of content the store rejected', async () => {
    store.load.mockResolvedValueOnce(SESSION);
    // Its second failure without a restore between them.
    store.noteRestoreFailure.mockResolvedValueOnce('rejected');
    const { scope } = await failedRestore();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    await settle();
    expect(store.noteRestoreFailure).toHaveBeenCalledWith(
      document.projectId,
      store.load.mock.calls[0]?.[1],
      'identity'
    );
    expect(store.save).not.toHaveBeenCalled();
  });

  it('never captures a project after another one went live', async () => {
    // A's restore failed and replayed; its replacement waits for idle.
    store.load.mockResolvedValueOnce(SESSION);
    const { scope, adapter } = await failedRestore();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    // Before it, the user opens another of their own projects, an empty
    // one: nothing of it is built or captured.
    const other = createProjectDocument('Empty', owner);
    post(scope, {
      type: 'sync',
      document: other,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(
        scope.postMessage.mock.calls.some(
          ([message]) =>
            (message as { version?: number; projectId?: string }).version ===
              other.version && JSON.stringify(message).includes(other.projectId)
        )
      ).toBe(true)
    );
    // The switch re-arms A's idle wait: past it twice over.
    await settle();
    await settle();
    expect(adapter.captureHistorySession).not.toHaveBeenCalledWith(document);
    expect(store.save).not.toHaveBeenCalledWith(
      expect.objectContaining({ projectId: document.projectId })
    );
  });

  it.each([
    ['shows a restore body by body only when asked', true],
    ['shows a restore whole by default', false]
  ])('%s', async (_case, progressive) => {
    store.load.mockResolvedValueOnce(SESSION);
    // The adapter shows one body before its complete projection.
    const { scope, adapter } = await installWorker(async (...args) => {
      const options = args[4] as {
        onGeometryReady?: (geometry: GeometryReadyState) => void;
      };
      const complete = derived();
      options.onGeometryReady?.({
        bodyRepresentations: complete.bodyRepresentations,
        warnings: [],
        updatedAt: complete.updatedAt,
        analysis: 'pending'
      });
      return complete;
    });
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true,
      ...(progressive ? { progressiveRestore: true } : {})
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    const options = adapter.syncDocument.mock.calls[0]?.[4];
    expect(options).toEqual(
      expect.objectContaining({ persistedSession: SESSION })
    );
    if (progressive)
      expect(options).toEqual(
        expect.objectContaining({ progressiveRestore: true })
      );
    else expect(options).not.toHaveProperty('progressiveRestore');
    // Its early display is tagged as a restore's, for the app to hold when
    // the camera it was shown under is gone; the complete projection never.
    const deltas = scope.postMessage.mock.calls
      .map(([message]) => message as Record<string, unknown>)
      .filter((message) => message.type === 'projection-delta');
    expect(deltas).toHaveLength(2);
    expect(deltas.map((message) => message.restore)).toEqual(
      progressive ? [true, undefined] : [undefined, undefined]
    );
    await settle();
  });

  it.each([
    ['a shared link’s model', {}],
    ['someone else’s project', { persistSession: false }]
  ])(
    'never offers, captures or warms %s',
    async (_case, flag: { persistSession?: boolean }) => {
      store.load.mockResolvedValue(SESSION);
      const { scope, adapter } = await installWorker();
      // Nothing restored, nothing worn: no warm-up to run.
      adapter.needsHistoryWarmup.mockReturnValue(false);
      post(scope, { type: 'sync', document, lineageDemand: [], ...flag });
      await vi.waitFor(() =>
        expect(published(scope, document.version)).toBe(true)
      );
      await settle();
      expect(store.load).not.toHaveBeenCalled();
      expect(adapter.syncDocument.mock.calls[0]?.[4]).not.toHaveProperty(
        'persistedSession'
      );
      expect(adapter.captureHistorySession).not.toHaveBeenCalled();
      expect(adapter.warmHistory).not.toHaveBeenCalled();
      expect(store.save).not.toHaveBeenCalled();
    }
  );

  it.each<[string, { persistSession?: boolean }]>([
    ['a shared link’s model', {}],
    ['someone else’s project', { persistSession: false }]
  ])(
    'compacts a worn kernel of %s without capturing or storing it',
    async (_case, flag: { persistSession?: boolean }) => {
      const { scope, adapter } = await installWorker();
      // `needsHistoryWarmup` stays true: a long session wore the arena out.
      post(scope, { type: 'sync', document, lineageDemand: [], ...flag });
      await vi.waitFor(() =>
        expect(published(scope, document.version)).toBe(true)
      );
      await vi.waitFor(() => expect(adapter.warmHistory).toHaveBeenCalled(), {
        timeout: KERNEL_SESSION_WARMUP_IDLE_MS + 2_000
      });
      await settle();
      expect(
        (
          adapter.warmHistory.mock.calls as unknown as [ProjectDocument][]
        )[0]![0]
      ).toBe(document);
      expect(store.load).not.toHaveBeenCalled();
      expect(adapter.captureHistorySession).not.toHaveBeenCalled();
      expect(store.save).not.toHaveBeenCalled();
    }
  );

  it.each([
    { policy: true, requestId: 'checked', correctKey: true, saved: true },
    {
      policy: true,
      requestId: 'checked',
      correctKey: true,
      saved: true,
      retain: true
    },
    { policy: false, requestId: 'checked', correctKey: true, saved: false },
    { policy: true, requestId: 'another', correctKey: true, saved: false },
    { policy: true, requestId: 'checked', correctKey: false, saved: false }
  ])(
    'captures an adopted check under its live policy ($policy, $requestId, $correctKey, retain=$retain)',
    async ({ policy, requestId, correctKey, saved, retain }) => {
      const { scope, adapter } = await installWorker();
      adapter.needsHistoryWarmup.mockReturnValue(false);
      post(scope, {
        type: 'session-policy',
        projectId: document.projectId,
        persistSession: policy
      });
      post(scope, {
        type: 'sync',
        document,
        requestId: 'checked',
        lineageDemand: []
      });
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'state',
            phase: 'ready',
            requestId: 'checked'
          })
        )
      );
      if (retain) {
        post(scope, {
          type: 'live-content',
          projectId: document.projectId,
          version: document.version + 1,
          contentKey: geometryContentKey(document)
        });
      }
      post(scope, {
        type: 'live-content',
        projectId: document.projectId,
        requestId,
        contentKey: correctKey ? geometryContentKey(document) : 'other content'
      });
      if (saved) {
        await vi.waitFor(
          () =>
            expect(store.save).toHaveBeenCalledWith(
              expect.objectContaining({
                contentKey: geometryContentKey(document)
              })
            ),
          { timeout: KERNEL_SESSION_IDLE_MS + 2_000 }
        );
        expect(store.save).toHaveBeenCalledOnce();
      } else {
        await new Promise((resolve) =>
          setTimeout(resolve, KERNEL_SESSION_IDLE_MS + 300)
        );
        expect(store.save).not.toHaveBeenCalled();
      }
    }
  );

  it.each(['checked', 'other'])(
    'only captures the refined draft of the adopted request (%s)',
    async (requestId) => {
      let syncs = 0;
      const { scope, adapter } = await installWorker(async () =>
        derived(syncs++ === 0)
      );
      adapter.needsHistoryWarmup.mockReturnValue(false);
      const contentKey = geometryContentKey(document);
      post(scope, {
        type: 'session-policy',
        projectId: document.projectId,
        persistSession: true
      });
      post(scope, {
        type: 'sync',
        document,
        requestId: 'checked',
        lineageDemand: []
      });
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({
            type: 'state',
            phase: 'ready',
            requestId: 'checked'
          })
        )
      );
      expect(adapter.captureHistorySession).not.toHaveBeenCalled();
      post(scope, {
        type: 'live-content',
        projectId: document.projectId,
        contentKey,
        requestId
      });
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'display-refined', contentKey }),
          expect.anything()
        )
      );
      if (requestId === 'checked') {
        await vi.waitFor(
          () =>
            expect(store.save).toHaveBeenCalledWith(
              expect.objectContaining({ contentKey })
            ),
          { timeout: KERNEL_SESSION_IDLE_MS + 2_000 }
        );
      } else {
        await new Promise((resolve) =>
          setTimeout(resolve, KERNEL_SESSION_IDLE_MS + 300)
        );
        expect(store.save).not.toHaveBeenCalled();
      }
    }
  );

  it('never offers to a one-off rebuild', async () => {
    store.load.mockResolvedValue(SESSION);
    const { scope, adapter } = await installWorker();
    post(scope, {
      type: 'sync',
      document,
      requestId: 'one-off',
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'state',
          phase: 'ready',
          requestId: 'one-off'
        })
      )
    );
    await settle();
    expect(store.load).not.toHaveBeenCalled();
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
  });

  it('drops the own project’s pending capture when a shared link opens', async () => {
    const { scope, adapter } = await installWorker();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    const shared = addPrimitiveFeature(
      createProjectDocument('Shared', toUserId('user_other')),
      {
        name: 'Post',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 6, depth: 12 }
      }
    );
    post(scope, { type: 'sync', document: shared, lineageDemand: [] });
    await vi.waitFor(() => expect(published(scope, shared.version)).toBe(true));
    await settle();
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('drops the pending capture and warm-up when the project closes', async () => {
    const { scope, adapter } = await installWorker();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    post(scope, { type: 'cancel' });
    await settle();
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(adapter.warmHistory).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('applies a policy-only change to the live project without a rebuild', async () => {
    const { scope, adapter } = await installWorker();
    // Not known to be the user's own yet (the owner resolves later).
    post(scope, { type: 'sync', document, lineageDemand: [] });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    post(scope, {
      type: 'session-policy',
      projectId: document.projectId,
      persistSession: true
    });
    await vi.waitFor(() => expect(store.save).toHaveBeenCalledOnce(), {
      timeout: KERNEL_SESSION_IDLE_MS + 2_000
    });
    // Told, not rebuilt.
    expect(adapter.syncDocument).toHaveBeenCalledOnce();
    expect(store.save).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: document.projectId })
    );
  });

  it('a policy turned off drops the scheduled capture', async () => {
    const { scope, adapter } = await installWorker();
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    // A fresh kernel: only the capture was pending.
    adapter.needsHistoryWarmup.mockReturnValue(false);
    post(scope, {
      type: 'session-policy',
      projectId: document.projectId,
      persistSession: false
    });
    await settle();
    expect(adapter.syncDocument).toHaveBeenCalledOnce();
    expect(adapter.captureHistorySession).not.toHaveBeenCalled();
    expect(adapter.warmHistory).not.toHaveBeenCalled();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('a policy turned off fences a capture already running', async () => {
    let finishCapture: (value: PersistedHistorySession) => void = () => {};
    const { scope, adapter } = await installWorker();
    adapter.captureHistorySession.mockImplementation(
      () =>
        new Promise<PersistedHistorySession>((resolve) => {
          finishCapture = resolve;
        })
    );
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(
      () => expect(adapter.captureHistorySession).toHaveBeenCalled(),
      {
        timeout: KERNEL_SESSION_IDLE_MS + 2_000
      }
    );
    post(scope, {
      type: 'session-policy',
      projectId: document.projectId,
      persistSession: false
    });
    finishCapture(SESSION);
    await settle();
    expect(store.save).not.toHaveBeenCalled();
  });

  it('never offers a stored session once the policy is off', async () => {
    store.load.mockResolvedValue(SESSION);
    const { scope } = await installWorker();
    // The policy flips before the queued broadcast starts.
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    post(scope, {
      type: 'session-policy',
      projectId: document.projectId,
      persistSession: false
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    expect(store.load).not.toHaveBeenCalled();
  });

  it('warms the refined release, never the reopen-time document', async () => {
    let draftNext = false;
    const { scope, adapter } = await installWorker(async (...args) => {
      const options = args[4] as { displayRefinement?: boolean } | undefined;
      return derived(draftNext && !options?.displayRefinement);
    });
    post(scope, {
      type: 'sync',
      document,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, document.version)).toBe(true)
    );
    // A released face offset publishes a draft display first (#1364).
    draftNext = true;
    const released = updateFeature(document, {
      featureId: listFeaturesInOrder(document)[0]!.featureId,
      data: { dimensions: { width: 44, height: 24, depth: 10 } }
    });
    post(scope, {
      type: 'sync',
      document: released,
      lineageDemand: [],
      persistSession: true
    });
    await vi.waitFor(() =>
      expect(published(scope, released.version)).toBe(true)
    );
    await vi.waitFor(() => expect(adapter.warmHistory).toHaveBeenCalled(), {
      timeout: KERNEL_SESSION_WARMUP_IDLE_MS + 2_000
    });
    // The refinement scheduled a capture of the release as well.
    await vi.waitFor(() => expect(store.save).toHaveBeenCalled(), {
      timeout: KERNEL_SESSION_IDLE_MS + 2_000
    });
    for (const [warmed] of adapter.warmHistory.mock.calls as unknown as [
      ProjectDocument
    ][])
      expect(warmed.version).toBe(released.version);
  });
});
