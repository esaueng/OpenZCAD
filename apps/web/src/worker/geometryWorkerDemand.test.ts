import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type ProjectDocument,
  type FeatureNode,
  type BodyId
} from '@openzcad/shared';
import type { GeometryWorkerRequest } from './geometryWorker';

function derived(label: string): ProjectDocument['derived'] {
  return {
    bodyRepresentations: {},
    exportableBodyIds: [],
    warnings: [label],
    updatedAt: '2026-08-01T00:00:00.000Z'
  };
}

interface FakeWorkerScope {
  postMessage: ReturnType<typeof vi.fn>;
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
  syncDocument: (...args: unknown[]) => Promise<ProjectDocument['derived']>,
  probeNeeded?: (
    document: ProjectDocument,
    feature: FeatureNode,
    demand?: readonly BodyId[]
  ) => boolean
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
    dispose: vi.fn()
  }));
  vi.stubGlobal('self', scope);
  vi.doMock('@openzcad/kernel-adapter/exact', () => ({
    createExactKernelAdapter,
    booleanEvolutionProbeNeeded: probeNeeded
  }));
  await import('./geometryWorker');
  return { scope, createExactKernelAdapter };
}

function post(scope: FakeWorkerScope, request: GeometryWorkerRequest): void {
  scope.onmessage?.({ data: request } as MessageEvent<GeometryWorkerRequest>);
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('geometry worker lineage demand', () => {
  it('travels in the sync request and reaches syncDocument', async () => {
    const syncDocument = vi.fn(async () => derived('demanded'));
    const { scope } = await installWorker(syncDocument);
    const document = addPrimitiveFeature(
      createProjectDocument('Demand travel', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const bodyId = document.bodyOrder[0]!;
    post(scope, {
      type: 'sync',
      document,
      requestId: 'demanded',
      lineageDemand: [bodyId]
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'sync',
          ok: true,
          requestId: 'demanded'
        })
      )
    );
    expect(syncDocument).toHaveBeenCalledOnce();
    // document, onProgress, onProjection, analysis, { cancellation, lineageDemand }.
    const calls = syncDocument.mock.calls as unknown[][];
    expect(calls[0]?.[4]).toEqual(
      expect.objectContaining({ lineageDemand: [bodyId] })
    );
  });

  it('keys actual boolean decisions, sharing equivalent eager/demanded results', async () => {
    const syncDocument = vi.fn(async () => derived('done'));
    const { scope } = await installWorker(
      syncDocument,
      (_, feature, demand) => demand?.includes(feature.bodyId!) ?? false
    );
    let document = addPrimitiveFeature(
      createProjectDocument('Demand cache', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    document = addPrimitiveFeature(document, {
      name: 'Second',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 20, depth: 30 }
    });
    const union = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [...document.bodyOrder]
    });
    document = union.document;
    const bodyId = union.bodyId;
    for (const [requestId, demand] of [
      ['plain', undefined],
      ['demanded', [bodyId]],
      ['idle-undemanded', []],
      ['plain-again', undefined]
    ] as const) {
      post(scope, {
        type: 'sync',
        document,
        requestId,
        ...(demand ? { lineageDemand: [...demand] } : {})
      });
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'sync', ok: true, requestId })
        )
      );
    }
    // Eager and explicitly demanded both probe; idle-undemanded doesn't.
    // Returning to eager reuses its first result: exactly two builds.
    expect(syncDocument).toHaveBeenCalledTimes(2);
  });

  it('treats demand order as the same key', async () => {
    const syncDocument = vi.fn(async () => derived('done'));
    const { scope } = await installWorker(syncDocument);
    const document = addPrimitiveFeature(
      createProjectDocument('Demand order', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      }
    );
    const first = document.bodyOrder[0]!;
    post(scope, {
      type: 'sync',
      document,
      requestId: 'first',
      lineageDemand: [first]
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'sync', ok: true, requestId: 'first' })
      )
    );
    post(scope, {
      type: 'sync',
      document,
      requestId: 'second',
      lineageDemand: [first]
    });
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith(
        expect.objectContaining({ type: 'sync', ok: true, requestId: 'second' })
      )
    );
    expect(syncDocument).toHaveBeenCalledOnce();
  });

  describe('a pick during a running live rebuild', () => {
    function deferred<T>() {
      let resolve!: (value: T) => void;
      const promise = new Promise<T>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    }

    function unionDocument(): { document: ProjectDocument; bodyId: BodyId } {
      let document = addPrimitiveFeature(
        createProjectDocument('Reopened', toUserId('user')),
        {
          name: 'Box',
          primitiveKind: 'box',
          dimensions: { width: 10, height: 20, depth: 30 }
        }
      );
      document = addPrimitiveFeature(document, {
        name: 'Second',
        primitiveKind: 'box',
        dimensions: { width: 10, height: 20, depth: 30 }
      });
      const union = booleanBodies(document, {
        name: 'Union',
        operation: 'union',
        targetBodyIds: [...document.bodyOrder]
      });
      return { document: union.document, bodyId: union.bodyId };
    }

    type CancellationOptions = {
      cancellation: { isCancelled(): boolean };
    };

    async function runningReopen(
      probeNeeded: (
        document: ProjectDocument,
        feature: FeatureNode,
        demand?: readonly BodyId[]
      ) => boolean
    ) {
      const first = deferred<ProjectDocument['derived']>();
      const syncDocument = vi
        .fn<(...args: unknown[]) => Promise<ProjectDocument['derived']>>()
        .mockImplementationOnce(() => first.promise)
        .mockImplementation(async () => derived('restarted'));
      const { scope } = await installWorker(syncDocument, probeNeeded);
      const { document, bodyId } = unionDocument();
      // The reopen broadcast: the sticky demand is still empty.
      post(scope, { type: 'sync', document, lineageDemand: [] });
      await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledOnce());
      const cancellation = (
        syncDocument.mock.calls[0]![4] as CancellationOptions
      ).cancellation;
      return { scope, syncDocument, first, document, bodyId, cancellation };
    }

    function published(scope: FakeWorkerScope) {
      return scope.postMessage.mock.calls
        .map(([message]) => message as { type: string; version?: number })
        .filter((message) => message.type === 'projection-delta');
    }

    it('joins the running build when the pick cannot enrich lineage', async () => {
      // The probe runs regardless of demand (a downstream fillet needs it).
      const { scope, syncDocument, first, document, bodyId, cancellation } =
        await runningReopen(() => true);
      // Picking a face on the saved projection demands its body.
      post(scope, { type: 'sync', document, lineageDemand: [bodyId] });
      expect(cancellation.isCancelled()).toBe(false);
      first.resolve(derived('reopened'));
      await vi.waitFor(() => expect(published(scope)).toHaveLength(1));
      await vi.waitFor(() =>
        expect(scope.postMessage).toHaveBeenCalledWith(
          expect.objectContaining({ type: 'state', phase: 'ready' })
        )
      );
      expect(published(scope)[0]).toMatchObject({
        version: document.version
      });
      expect(cancellation.isCancelled()).toBe(false);
      expect(syncDocument).toHaveBeenCalledOnce();
    });

    it('supersedes the running build when the pick needs a boolean probe', async () => {
      const { scope, syncDocument, first, document, bodyId, cancellation } =
        await runningReopen(
          (_, feature, demand) => demand?.includes(feature.bodyId!) ?? false
        );
      post(scope, { type: 'sync', document, lineageDemand: [bodyId] });
      expect(cancellation.isCancelled()).toBe(true);
      first.resolve(derived('without lineage'));
      await vi.waitFor(() => expect(syncDocument).toHaveBeenCalledTimes(2));
      expect(syncDocument.mock.calls[1]?.[4]).toEqual(
        expect.objectContaining({ lineageDemand: [bodyId] })
      );
      await vi.waitFor(() => expect(published(scope)).toHaveLength(1));
    });

    it('supersedes the running build for a newer version', async () => {
      const { scope, syncDocument, first, document, bodyId, cancellation } =
        await runningReopen(() => true);
      post(scope, {
        type: 'sync',
        document: { ...document, version: document.version + 1 },
        lineageDemand: [bodyId]
      });
      expect(cancellation.isCancelled()).toBe(true);
      first.resolve(derived('older'));
      // Same content: the newer version reuses the finished result, but is
      // published as its own version, never as the superseded one.
      await vi.waitFor(() => expect(published(scope)).toHaveLength(1));
      expect(syncDocument).toHaveBeenCalledOnce();
      expect(published(scope)[0]).toMatchObject({
        version: document.version + 1
      });
    });
  });
});
