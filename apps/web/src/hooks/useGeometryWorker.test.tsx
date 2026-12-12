import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createProjectDocument,
  addPrimitiveFeature,
  importStepBody,
  booleanBodies
} from '@openzcad/document-core';
import {
  toArtifactId,
  toBodyId,
  toFeatureId,
  toUserId,
  type DerivedState,
  type FeatureWarning,
  type GeometryReadyState,
  type ProjectDocument
} from '@openzcad/shared';
import { CommandManager } from '@openzcad/command-system';
import type { GeometryWorkerResult } from '../worker/geometryWorker';
import { useGeometryWorker } from './useGeometryWorker';
import { ProjectionSender } from '../lib/projectionStream';
import { STALE_CHUNK_MESSAGE } from '../lib/staleChunk';
import { geometryContentKey } from '../worker/exactRebuildCache';
import { stalledFor } from '../lib/liveStall';
import {
  isWorkerDown,
  isWorkerOutage,
  isWorkerQueued,
  isWorkerQueuedBehindStarted
} from '../lib/backgroundWork';

// AS09 slice 4: the loop check the client asks before an export that
// places assembly parts (its own behaviour is tested in loopDrive.test.ts).
const { exportLoopRefusal } = vi.hoisted(() => ({
  exportLoopRefusal: vi.fn(
    (_document: unknown, _bodyIds: unknown): string | null => null
  )
}));
vi.mock('../lib/assembly/loopExport', () => ({ exportLoopRefusal }));

class FakeWorker {
  static instances: FakeWorker[] = [];

  onmessage: ((event: MessageEvent<GeometryWorkerResult>) => void) | null =
    null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();

  constructor() {
    FakeWorker.instances.push(this);
  }

  emit(message: GeometryWorkerResult) {
    this.onmessage?.({ data: message } as MessageEvent<GeometryWorkerResult>);
  }
}

function installWorker() {
  FakeWorker.instances = [];
  vi.stubGlobal('Worker', FakeWorker);
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('useGeometryWorker', () => {
  it('counts the text faces that land after a preview was built without them', () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const manager = { document } as CommandManager;
    const onDerived = vi.fn();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived,
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    expect(result.current.fontsArrived).toBe(0);
    act(() => worker.emit({ type: 'fonts-arrived' }));
    expect(result.current.fontsArrived).toBe(1);
    act(() => worker.emit({ type: 'fonts-arrived' }));
    expect(result.current.fontsArrived).toBe(2);
    // A signal only: it is no result of the model.
    expect(onDerived).not.toHaveBeenCalled();
  });

  it('posts each read barrier straight back, from the live worker and a prepared import (#2974)', () => {
    installWorker();
    const base = createProjectDocument('Barrier', toUserId('user'));
    const manager = { document: base } as CommandManager;
    const onDerived = vi.fn();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived,
        onError: vi.fn()
      })
    );
    const live = FakeWorker.instances[0]!;
    act(() => live.emit({ type: 'message-barrier', id: 3 }));
    // Behind whatever the main thread posted before it: the worker starts
    // a background job only once it reads this.
    expect(live.postMessage).toHaveBeenLastCalledWith({
      type: 'message-barrier',
      id: 3
    });
    expect(onDerived).not.toHaveBeenCalled();

    const next = importStepBody(base, {
      name: 'Part',
      artifactId: 'local',
      sourceName: 'part.step',
      stepText: 'fixture'
    }).document;
    const controller = new AbortController();
    void result.current
      .prepareFirstStepImport(next, controller.signal)
      ?.catch(() => undefined);
    const candidate = FakeWorker.instances[1]!;
    candidate.emit({ type: 'message-barrier', id: 1 });
    expect(candidate.postMessage).toHaveBeenLastCalledWith({
      type: 'message-barrier',
      id: 1
    });
    controller.abort();
  });

  it.each([
    'commit',
    'archive',
    'abort',
    'abandon',
    'busy',
    'transient',
    'crash'
  ] as const)(
    'keeps the first STEP validation isolated through %s',
    async (outcome) => {
      installWorker();
      const base = createProjectDocument('Import', toUserId('user'));
      const manager = { document: base } as CommandManager;
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => manager,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const original = FakeWorker.instances[0]!;
      act(() => {
        result.current.sync(base);
        original.emit({
          type: 'sync',
          ok: true,
          projectId: base.projectId,
          version: base.version,
          derived: base.derived
        });
        original.emit({
          type: 'state',
          phase: 'ready',
          projectId: base.projectId,
          version: base.version,
          stale: false
        });
      });
      const next = importStepBody(base, {
        name: 'Part',
        artifactId: 'local',
        sourceName: 'part.step',
        stepText: 'fixture'
      }).document;
      const committed = structuredClone(next);
      if (outcome === 'archive') {
        for (const node of Object.values(committed.nodes)) {
          if (
            node.kind === 'feature' &&
            node.data.featureKind === 'imported-step'
          )
            node.data.artifactId = toArtifactId('archived');
        }
      }
      const promote = outcome === 'commit' || outcome === 'archive';
      const controller = new AbortController();
      const validation = result.current.prepareFirstStepImport(
        next,
        controller.signal
      )!;
      const candidate = FakeWorker.instances[1]!;
      if (outcome === 'abort') {
        controller.abort();
        await expect(validation).rejects.toMatchObject({ name: 'AbortError' });
      } else {
        const request = candidate.postMessage.mock.calls[0]![0] as {
          requestId: string;
        };
        candidate.emit({
          type: 'sync',
          ok: true,
          requestId: request.requestId,
          projectId: next.projectId,
          version: next.version,
          transient: outcome === 'transient',
          derived: next.derived
        });
        const derived = await validation;
        // The diagnosis awaits a microtask even when no deployment check is needed.
        // A commit in this same turn must not swap in a worker that just crashed.
        if (outcome === 'crash') candidate.onerror?.(new ErrorEvent('error'));
        if (outcome !== 'abandon') {
          // A caller on the existing worker must remain able to finish.
          const inFlight =
            outcome === 'busy' ? result.current.syncOnce(base) : undefined;
          act(() => {
            manager.document = committed;
            expect(
              result.current.adoptValidatedResult(committed, derived)
            ).toBe(false);
            result.current.sync(committed, [], { persistSession: true });
          });
          const live = promote ? candidate : original;
          expect(live.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
            type: 'sync',
            persistSession: true,
            document: { version: committed.version, nodes: committed.nodes }
          });
          if (inFlight) {
            const tagged = original.postMessage.mock.calls
              .map((call) => call[0] as { requestId?: string })
              .find((req) => req.requestId)!;
            act(() =>
              original.emit({
                type: 'sync',
                ok: true,
                requestId: tagged.requestId,
                projectId: base.projectId,
                version: base.version,
                derived: base.derived
              })
            );
            await inFlight;
          }
        }
      }
      result.current.releasePreparedImport(controller.signal);
      expect(original.terminate).toHaveBeenCalledTimes(promote ? 1 : 0);
      expect(candidate.terminate).toHaveBeenCalledTimes(promote ? 0 : 1);
    }
  );

  it('validates a first import in the worker its run started ahead of the document', async () => {
    installWorker();
    const base = createProjectDocument('Import', toUserId('user'));
    const manager = { document: base } as CommandManager;
    const { result, unmount } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const original = FakeWorker.instances[0]!;
    act(() => {
      result.current.sync(base);
      original.emit({
        type: 'sync',
        ok: true,
        projectId: base.projectId,
        version: base.version,
        derived: base.derived
      });
      original.emit({
        type: 'state',
        phase: 'ready',
        projectId: base.projectId,
        version: base.version,
        stale: false
      });
    });
    const controller = new AbortController();
    const release = result.current.prewarmFirstStepImport(controller.signal);
    expect(release).toBeTypeOf('function');
    expect(FakeWorker.instances).toHaveLength(2);
    const warm = FakeWorker.instances[1]!;
    // Its kernel loads now, while the file is still read and inspected.
    expect(warm.postMessage).toHaveBeenCalledExactlyOnceWith({
      type: 'prepare-kernel'
    });

    const next = importStepBody(base, {
      name: 'Part',
      artifactId: 'local',
      sourceName: 'part.step',
      stepText: 'fixture'
    }).document;
    const validation = result.current.prepareFirstStepImport(
      next,
      controller.signal
    )!;
    // No third worker: the validation's request goes to the warm one.
    expect(FakeWorker.instances).toHaveLength(2);
    const request = warm.postMessage.mock.calls.at(-1)![0] as {
      type: string;
      requestId: string;
    };
    expect(request.type).toBe('sync');
    warm.emit({
      type: 'sync',
      ok: true,
      requestId: request.requestId,
      projectId: next.projectId,
      version: next.version,
      derived: next.derived
    });
    const derived = await validation;
    const committed = structuredClone(next);
    act(() => {
      manager.document = committed;
      result.current.adoptValidatedResult(committed, derived);
      result.current.sync(committed, [], { persistSession: true });
    });
    // Promoted as any prepared import is: it now builds the workspace.
    expect(warm.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'sync',
      persistSession: true
    });
    // The run's own release, in its finally, cannot touch it any more.
    release!();
    result.current.releasePreparedImport(controller.signal);
    expect(warm.terminate).not.toHaveBeenCalled();
    expect(original.terminate).toHaveBeenCalledOnce();
    // One still waiting when the workspace closes goes with it.
    manager.document = base;
    result.current.prewarmFirstStepImport(new AbortController().signal);
    const waiting = FakeWorker.instances.at(-1)!;
    expect(waiting).not.toBe(warm);
    unmount();
    expect(waiting.terminate).toHaveBeenCalledOnce();
  });

  it('discards a warm import worker that no validation takes', () => {
    installWorker();
    const base = createProjectDocument('Import', toUserId('user'));
    const manager = { document: base } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const next = importStepBody(base, {
      name: 'Part',
      artifactId: 'local',
      sourceName: 'part.step',
      stepText: 'fixture'
    }).document;

    // Released by a run that never validated (refused, or failed early).
    const released = new AbortController();
    result.current.prewarmFirstStepImport(released.signal)!();
    expect(FakeWorker.instances[1]!.terminate).toHaveBeenCalledOnce();

    // Cancelled while the file was still being read.
    const aborted = new AbortController();
    result.current.prewarmFirstStepImport(aborted.signal);
    aborted.abort();
    expect(FakeWorker.instances[2]!.terminate).toHaveBeenCalledOnce();

    // A validation this path does not isolate leaves it unused.
    const other = new AbortController();
    result.current.prewarmFirstStepImport(other.signal);
    const primitive = addPrimitiveFeature(base, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    });
    expect(
      result.current.prepareFirstStepImport(primitive, other.signal)
    ).toBeUndefined();
    expect(FakeWorker.instances[3]!.terminate).toHaveBeenCalledOnce();

    // A worker that crashed while it waited would swallow the validation's
    // request: a fresh one validates instead.
    const crashed = new AbortController();
    result.current.prewarmFirstStepImport(crashed.signal);
    const broken = FakeWorker.instances[4]!;
    broken.onerror?.(new ErrorEvent('error'));
    void result.current
      .prepareFirstStepImport(next, crashed.signal)
      ?.catch(() => undefined);
    expect(broken.terminate).toHaveBeenCalledOnce();
    expect(FakeWorker.instances).toHaveLength(6);
    expect(
      (
        FakeWorker.instances[5]!.postMessage.mock.calls[0]![0] as {
          type: string;
        }
      ).type
    ).toBe('sync');
    crashed.abort();

    // Nothing is started for a project that already has history.
    manager.document = primitive;
    expect(
      result.current.prewarmFirstStepImport(new AbortController().signal)
    ).toBeUndefined();
    expect(FakeWorker.instances).toHaveLength(6);
  });

  it('asks each worker to prepare the kernel once, and never when saving data', () => {
    installWorker();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => {
      result.current.prepareKernel?.();
      result.current.prepareKernel?.();
    });
    expect(worker.postMessage).toHaveBeenCalledOnce();
    expect(worker.postMessage).toHaveBeenCalledWith({ type: 'prepare-kernel' });

    installWorker();
    vi.stubGlobal('navigator', {
      ...navigator,
      connection: { saveData: true }
    });
    const saving = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    act(() => saving.result.current.prepareKernel?.());
    expect(FakeWorker.instances[0]!.postMessage).not.toHaveBeenCalled();
  });

  it('waits for the accepted live projection even when the worker already reports ready', () => {
    installWorker();
    const document = createProjectDocument('Restored model', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => {
      result.current.sync(document);
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false
      });
    });
    expect(result.current.state.phase).toBe('ready');
    expect(result.current.isReadyFor(document)).toBe(false);
    act(() =>
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      })
    );
    expect(result.current.isReadyFor(document)).toBe(true);
  });

  // Audit 52c94735: a reopen's first readiness is split into the worker's
  // own steps and the wait for this thread, as User Timing measures.
  it('records the first ready’s worker steps and keeps them out of the state', () => {
    installWorker();
    const document = createProjectDocument('Reopened', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const names = ['oz:worker.kernel', 'oz:worker.build', 'oz:worker.delivery'];
    for (const name of names) performance.clearMeasures(name);
    const origin = performance.timeOrigin;
    const now = performance.now();
    act(() => {
      result.current.sync(document);
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false,
        readiness: {
          spans: [
            { name: 'kernel', start: origin + 1, end: origin + 2 },
            { name: 'build', start: origin + 3, end: origin + 4 }
          ],
          postedAt: origin + now
        }
      });
    });
    for (const name of names)
      expect(performance.getEntriesByName(name)).toHaveLength(1);
    expect(performance.getEntriesByName('oz:worker.build')[0]).toMatchObject({
      startTime: 3,
      duration: 1
    });
    expect(result.current.state.phase).toBe('ready');
    expect(result.current.state).not.toHaveProperty('readiness');
    for (const name of names) performance.clearMeasures(name);
  });

  // Large-step plan cause 6: the status line printed a body's own
  // completion as if it were a per-body time. The hook now times the live
  // rebuild itself, so the line can say how long it has run in total.
  it('times the live rebuild from its first rebuilding state', () => {
    installWorker();
    const now = vi.spyOn(performance, 'now').mockReturnValue(1000);
    const document = createProjectDocument('Large import', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const state = (phase: 'rebuilding' | 'ready', index = 0) =>
      worker.emit({
        type: 'state',
        phase,
        projectId: document.projectId,
        version: document.version,
        stale: phase !== 'ready',
        ...(index
          ? {
              progress: {
                stage: 'measurement' as const,
                name: `Body ${index}`,
                index,
                total: 25,
                status: 'started' as const
              }
            }
          : {})
      });
    act(() => {
      result.current.sync(document);
      state('rebuilding');
    });
    expect(result.current.state.rebuildElapsedMs).toBe(0);
    now.mockReturnValue(200_100);
    act(() => state('rebuilding', 17));
    expect(result.current.state.progress?.index).toBe(17);
    expect(result.current.state.rebuildElapsedMs).toBe(199_100);
    act(() => state('ready'));
    expect(result.current.state.rebuildElapsedMs).toBeUndefined();
    now.mockReturnValue(300_000);
    act(() => state('rebuilding', 1));
    expect(result.current.state.rebuildElapsedMs).toBe(0);
    // A rebuild the worker cancels for a newer revision or another project
    // emits no terminal state: the next revision's clock starts afresh.
    now.mockReturnValue(330_000);
    act(() =>
      worker.emit({
        type: 'state',
        phase: 'rebuilding',
        projectId: document.projectId,
        version: document.version + 1,
        stale: true
      })
    );
    expect(result.current.state.rebuildElapsedMs).toBe(0);
    now.mockReturnValue(331_000);
    act(() =>
      worker.emit({
        type: 'state',
        phase: 'rebuilding',
        projectId: 'project_other' as typeof document.projectId,
        version: document.version + 1,
        stale: true
      })
    );
    expect(result.current.state.rebuildElapsedMs).toBe(0);
  });

  it('cancels the live broadcast on close and rebuilds if the same project is reopened', () => {
    installWorker();
    const document = createProjectDocument(
      'Reopened project',
      toUserId('user')
    );
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => result.current.sync(document));
    act(() => result.current.sync(null));
    expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'cancel' });
    act(() => result.current.sync(document));
    expect(worker.postMessage).toHaveBeenCalledTimes(3);
    expect(worker.postMessage).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'sync' })
    );
  });

  it('keeps completed geometry reusable after closing and reopening saved history', () => {
    installWorker();
    const document = createProjectDocument('Completed model', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => {
      result.current.sync(document);
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      });
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false
      });
    });
    act(() => result.current.sync(null));
    expect(worker.postMessage).toHaveBeenLastCalledWith({ type: 'cancel' });
    const reopened = { ...document, version: document.version + 1 };
    act(() => {
      expect(result.current.retainReadyGeometry(reopened)).toBe(true);
      manager.document = reopened;
    });
    act(() => result.current.sync(reopened));
    expect(worker.postMessage).toHaveBeenCalledTimes(2);
    expect(result.current.isReadyFor(reopened)).toBe(true);
  });

  it('hands the retained live result, typed record included, to the reopened document (#3149)', () => {
    installWorker();
    const document = createProjectDocument('Typed record', toUserId('user'));
    const manager = { document } as CommandManager;
    const onRetained =
      vi.fn<(document: ProjectDocument, live: DerivedState) => void>();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onRetained,
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const featureWarnings: FeatureWarning[] = [
      {
        featureId: toFeatureId('feature_join'),
        featureName: 'Join',
        message: 'Feature "Join": refused.',
        kind: 'refusal'
      }
    ];
    const live = {
      ...document.derived,
      warnings: ['Feature "Join": refused.'],
      featureWarnings
    };
    act(() => {
      result.current.sync(document);
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        derived: live
      });
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false
      });
    });
    act(() => result.current.sync(null));
    // Other geometry inputs: nothing is retained, so nothing is re-keyed.
    const edited = addPrimitiveFeature(document, {
      name: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    });
    expect(result.current.retainReadyGeometry(edited)).toBe(false);
    expect(onRetained).not.toHaveBeenCalled();
    // A copy that arrived without the warnings (a room echo): the record
    // would mark a failure its Diagnostics list cannot show.
    const echoed = {
      ...document,
      version: document.version + 1,
      derived: { ...document.derived, warnings: [] }
    };
    act(() => {
      expect(result.current.retainReadyGeometry(echoed)).toBe(true);
    });
    expect(onRetained).not.toHaveBeenCalled();
    // The stored copy: the same inputs and warnings under a new `derived`,
    // no record.
    const reopened = {
      ...document,
      version: document.version + 2,
      derived: { ...document.derived, warnings: [...live.warnings] }
    };
    act(() => {
      expect(result.current.retainReadyGeometry(reopened)).toBe(true);
      manager.document = reopened;
    });
    expect(onRetained).toHaveBeenCalledOnce();
    const [retainedFor, retained] = onRetained.mock.calls[0]!;
    expect(retainedFor).toBe(reopened);
    expect(retained.featureWarnings).toEqual(featureWarnings);
  });

  it.each(['sync', 'projection-delta'] as const)(
    'rebuilds a transient %s result after closing and reopening',
    (messageType) => {
      installWorker();
      const document = createProjectDocument(
        'Missing source',
        toUserId('user')
      );
      const manager = { document } as CommandManager;
      const host = {
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      };
      const { result } = renderHook(() => useGeometryWorker(host));
      const worker = FakeWorker.instances[0]!;
      act(() => {
        result.current.sync(document);
        worker.emit(
          messageType === 'sync'
            ? {
                type: 'sync',
                ok: true,
                projectId: document.projectId,
                version: document.version,
                transient: true,
                derived: document.derived
              }
            : {
                type: 'projection-delta',
                projectId: document.projectId,
                version: document.version,
                transient: true,
                packet: new ProjectionSender('transient-worker').encode(
                  document.projectId,
                  document.derived
                )
              }
        );
        worker.emit({
          type: 'state',
          phase: 'ready',
          projectId: document.projectId,
          version: document.version,
          stale: false
        });
      });
      expect(host.onDerived).toHaveBeenCalledOnce();
      expect(result.current.retainReadyGeometry(document)).toBe(false);
      act(() => result.current.sync(null));
      expect(result.current.retainReadyGeometry(document)).toBe(false);
      act(() => result.current.sync(document));
      expect(worker.postMessage).toHaveBeenCalledTimes(3);
      expect(worker.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'sync' })
      );
    }
  );

  it.each([false, true])(
    'retains completed live geometry across metadata; invalidates only relevant demand (boolean=%s)',
    (withBoolean) => {
      installWorker();
      let document = createProjectDocument('Saved model', toUserId('user'));
      if (withBoolean) {
        for (const name of ['A', 'B'])
          document = addPrimitiveFeature(document, {
            name,
            primitiveKind: 'box',
            dimensions: { width: 10, height: 8, depth: 6 }
          });
        document = booleanBodies(document, {
          name: 'Union',
          operation: 'union',
          targetBodyIds: [...document.bodyOrder]
        }).document;
      }
      const manager = { document } as CommandManager;
      const host = {
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      };
      const { result } = renderHook(() => useGeometryWorker(host));
      const worker = FakeWorker.instances[0]!;
      act(() => result.current.sync(document));
      expect(result.current.retainReadyGeometry(document)).toBe(false);
      act(() => {
        worker.emit({
          type: 'state',
          phase: 'ready',
          projectId: document.projectId,
          version: document.version,
          stale: false
        });
        worker.emit({
          type: 'sync',
          ok: true,
          projectId: document.projectId,
          version: document.version,
          derived: document.derived
        });
      });
      const saved = {
        ...document,
        version: document.version + 1,
        checkpoints: [
          ...document.checkpoints,
          { ...document.checkpoints[0]!, reason: 'Before drilling' }
        ]
      };
      act(() => {
        expect(result.current.retainReadyGeometry(saved)).toBe(true);
        manager.document = saved;
      });
      expect(result.current.isReadyFor(saved)).toBe(true);
      act(() => result.current.sync(saved));
      expect(worker.postMessage).toHaveBeenCalledTimes(1);
      expect(
        result.current.retainReadyGeometry({ ...saved, name: 'Changed model' })
      ).toBe(false);
      expect(
        result.current.retainReadyGeometry({
          ...saved,
          projectId: 'another-project' as typeof document.projectId
        })
      ).toBe(false);
      act(() => result.current.sync(saved, [toBodyId('new-lineage-demand')]));
      expect(result.current.retainReadyGeometry(saved)).toBe(!withBoolean);
      expect(worker.postMessage).toHaveBeenCalledTimes(withBoolean ? 2 : 1);
    }
  );

  it('cannot reuse persisted display meshes or an invalidated worker result', () => {
    installWorker();
    const document = createProjectDocument('Reloaded model', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() =>
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false
      })
    );
    expect(result.current.retainReadyGeometry(document)).toBe(false);
    act(() => result.current.sync(document));
    act(() =>
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      })
    );
    act(() => result.current.invalidate());
    expect(result.current.retainReadyGeometry(document)).toBe(false);
  });
  it('routes a mass query by request ID without changing live derived state', async () => {
    installWorker();
    const document = createProjectDocument('Mass query', toUserId('user'));
    const bodyId = toBodyId('body_mass');
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const pending = result.current.massProperties(document, bodyId);
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    expect(request).toMatchObject({ type: 'mass-properties', bodyId });
    const unavailable = {
      status: 'unavailable' as const,
      code: 'unsupported' as const,
      reason: 'No live solid is available.',
      epoch: 7
    };
    act(() => {
      worker.emit({
        type: 'mass-properties',
        ok: true,
        requestId: request.requestId,
        result: unavailable
      });
    });
    await expect(pending).resolves.toEqual(unavailable);
    expect(host.onDerived).not.toHaveBeenCalled();
  });

  it('cancels an obsolete queued mass query and discards its late reply', async () => {
    installWorker();
    const document = createProjectDocument('Mass query', toUserId('user'));
    const bodyId = toBodyId('body_mass');
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const controller = new AbortController();
    const pending = result.current.massProperties(document, bodyId, {
      signal: controller.signal
    });
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      type: 'cancel',
      requestId: request.requestId
    });
    act(() => {
      worker.emit({
        type: 'mass-properties',
        ok: true,
        requestId: request.requestId,
        result: {
          status: 'unavailable',
          code: 'unsupported',
          reason: 'stale',
          epoch: 1
        }
      });
    });
    expect(host.onDerived).not.toHaveBeenCalled();
  });
  it('cancels an abandoned drawing tessellation and discards its late reply', async () => {
    installWorker();
    const document = createProjectDocument('Drawing', toUserId('user'));
    const bodyId = toBodyId('body_drawn');
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const controller = new AbortController();
    const pending = result.current.drawingTessellation(document, [bodyId], {
      signal: controller.signal
    });
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    expect(request).toMatchObject({
      type: 'drawing-tessellation',
      bodyIds: [bodyId]
    });
    // The Draw workspace closed: the queued job is cancelled in the worker.
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      type: 'cancel',
      requestId: request.requestId
    });
    act(() => {
      worker.emit({
        type: 'drawing-tessellation',
        ok: true,
        requestId: request.requestId,
        bodies: {}
      });
    });
    expect(host.onDerived).not.toHaveBeenCalled();
    // Already aborted: nothing is posted at all.
    const posts = worker.postMessage.mock.calls.length;
    await expect(
      result.current.drawingTessellation(document, [bodyId], {
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).toHaveBeenCalledTimes(posts);
  });
  it('keeps a section’s miss apart from a failed cut across the worker (#2900)', async () => {
    installWorker();
    const document = createProjectDocument('Drawing', toUserId('user'));
    const bodyId = toBodyId('body_drawn');
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const plane = { normal: { x: 1, y: 0, z: 0 }, depth: 0 };
    const refused = async (missed: boolean) => {
      const pending = result.current
        .drawingSection(document, [bodyId], plane)
        .then(
          () => null,
          (error: unknown) => error as Error & { missed?: unknown }
        );
      const request = worker.postMessage.mock.calls.at(-1)![0] as {
        requestId: string;
      };
      act(() => {
        worker.emit({
          type: 'drawing-tessellation',
          ok: false,
          requestId: request.requestId,
          error: 'Refused.',
          ...(missed ? { missed: true as const } : {})
        });
      });
      return pending;
    };
    const miss = await refused(true);
    expect(miss?.message).toBe('Refused.');
    expect(miss?.missed).toBe(true);
    const failure = await refused(false);
    expect(failure?.message).toBe('Refused.');
    expect(failure?.missed).toBeUndefined();
  });
  it('drops a cancelled background solve in the worker before the user’s own solve is posted', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const foreground = result.current.foregroundWork!;
    // A configuration row's check, which gives way to the user's solves.
    const check = new AbortController();
    const unsubscribe = foreground.subscribe(() => {
      if (foreground.busy()) check.abort();
    });
    const background = result.current.solveSketch(document, 'sk_row' as never, {
      signal: check.signal,
      background: true
    });
    expect(foreground.busy()).toBe(false);
    const queued = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    // Marked, so the worker runs it behind the user's work.
    expect(queued).toMatchObject({
      type: 'solve-sketch',
      sketchId: 'sk_row',
      background: true
    });
    // The user activates another row, whose sketch is solved.
    const user = result.current.solveSketch(document, 'sk_user' as never);
    expect(foreground.busy()).toBe(true);
    await expect(background).rejects.toMatchObject({ name: 'AbortError' });
    // The worker skips the queued check before it reaches the user's solve.
    const posted = worker.postMessage.mock.calls
      .slice(-2)
      .map(([message]) => message as { type: string; requestId: string });
    expect(posted[0]).toEqual({ type: 'cancel', requestId: queued.requestId });
    expect(posted[1]).toMatchObject({
      type: 'solve-sketch',
      sketchId: 'sk_user'
    });
    const outcome = { converged: true } as never;
    act(() => {
      worker.emit({
        type: 'solve-sketch',
        ok: true,
        requestId: posted[1]!.requestId,
        outcome
      });
    });
    await expect(user).resolves.toBe(outcome);
    expect(foreground.busy()).toBe(false);
    unsubscribe();
  });
  it('rejects what a closing worker leaves as an outage, never the request’s own failure', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result, unmount } = renderHook(() => useGeometryWorker(host));
    const solve = result.current.solveSketch(document, 'sk_row' as never, {
      background: true
    });
    const preview = result.current.previewGeometry(document, {
      signal: new AbortController().signal
    });
    unmount();
    await expect(solve).rejects.toSatisfy(isWorkerOutage);
    await expect(preview).rejects.toSatisfy(isWorkerOutage);
    // Closed with the page: not the worker going down under the request.
    await expect(solve).rejects.not.toSatisfy(isWorkerDown);
  });
  it('says the worker went down under what was in flight when it crashed', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const preview = result.current.previewGeometry(document, {
      signal: new AbortController().signal,
      background: true
    });
    expect(
      FakeWorker.instances[0]!.postMessage.mock.calls.at(-1)![0]
    ).toMatchObject({ type: 'preview-geometry', background: true });
    const rejected = expect(preview).rejects.toSatisfy(isWorkerDown);
    await act(async () => {
      FakeWorker.instances[0]!.onerror?.({} as ErrorEvent);
    });
    await rejected;
  });
  it('posts a row’s background check as a background row request, and says the worker went down under it (#2552)', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const row = result.current.drawRow(
      document,
      'large',
      { bodyIds: [], sections: [], everyBody: true },
      { signal: new AbortController().signal, background: true }
    );
    expect(
      FakeWorker.instances[0]!.postMessage.mock.calls.at(-1)![0]
    ).toMatchObject({
      type: 'draw-row',
      rowId: 'large',
      request: { everyBody: true },
      background: true
    });
    const rejected = expect(row).rejects.toSatisfy(isWorkerDown);
    await act(async () => {
      FakeWorker.instances[0]!.onerror?.({} as ErrorEvent);
    });
    await rejected;
  });
  it('hints which requests were still queued behind the crash, and keeps them worker-down (#2473)', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const running = result.current.previewGeometry(document, {
      signal: new AbortController().signal,
      background: true
    });
    const { requestId: runningId } =
      FakeWorker.instances[0]!.postMessage.mock.calls.at(-1)![0] as {
        requestId: string;
      };
    // A row's preview and its solve wait behind it.
    const queued = result.current.previewGeometry(document, {
      signal: new AbortController().signal,
      background: true
    });
    const queuedSolve = result.current.solveSketch(document, 'sk' as never, {
      background: true
    });
    await act(async () => {
      FakeWorker.instances[0]!.emit({
        type: 'state',
        phase: 'rebuilding',
        projectId: document.projectId,
        version: document.version,
        requestId: runningId,
        stale: true
      });
    });
    const outcomes = Promise.allSettled([running, queued, queuedSolve]);
    await act(async () => {
      FakeWorker.instances[0]!.onerror?.({} as ErrorEvent);
    });
    const [ran, waited, waitedSolve] = await outcomes;
    expect(ran).toMatchObject({ status: 'rejected' });
    const ranReason: unknown = (ran as PromiseRejectedResult).reason;
    expect(isWorkerDown(ranReason)).toBe(true);
    expect(isWorkerQueued(ranReason)).toBe(false);
    for (const outcome of [waited, waitedSolve]) {
      expect(outcome).toMatchObject({ status: 'rejected' });
      const reason: unknown = (outcome as PromiseRejectedResult).reason;
      // Hinted as queued, but still worker-down: no bound on restarts
      // rests on a hint.
      expect(isWorkerDown(reason)).toBe(true);
      expect(isWorkerQueued(reason)).toBe(true);
      // Behind a request the worker had started (#2550).
      expect(isWorkerQueuedBehindStarted(reason)).toBe(true);
    }
  });
  it('hints a request queued behind a cancelled job still under way as behind it, and one behind a finished job only as queued (#2550)', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const outcome = async (
      worker: number,
      lastPhase: 'rebuilding' | 'ready',
      cancel: boolean
    ) => {
      const abort = new AbortController();
      const running = result.current.previewGeometry(document, {
        signal: abort.signal,
        background: true
      });
      void running.catch(() => undefined);
      const { requestId: runningId } = FakeWorker.instances[
        worker
      ]!.postMessage.mock.calls.at(-1)![0] as { requestId: string };
      const queued = result.current.previewGeometry(document, {
        signal: new AbortController().signal,
        background: true
      });
      await act(async () => {
        FakeWorker.instances[worker]!.emit({
          type: 'state',
          phase: 'rebuilding',
          projectId: document.projectId,
          version: document.version,
          requestId: runningId,
          stale: true
        });
      });
      // Cancelled while its kernel call still runs: no longer pending.
      if (cancel) abort.abort();
      if (lastPhase === 'ready')
        await act(async () => {
          FakeWorker.instances[worker]!.emit({
            type: 'state',
            phase: 'ready',
            projectId: document.projectId,
            version: document.version,
            requestId: runningId,
            stale: false
          });
        });
      const settled = Promise.allSettled([queued]);
      await act(async () => {
        FakeWorker.instances[worker]!.onerror?.({} as ErrorEvent);
      });
      const [waited] = await settled;
      return (waited as PromiseRejectedResult).reason as unknown;
    };
    const behindCancelled = await outcome(0, 'rebuilding', true);
    expect(isWorkerQueued(behindCancelled)).toBe(true);
    expect(isWorkerQueuedBehindStarted(behindCancelled)).toBe(true);
    // The job before it said it ended: the queued one may have started.
    const behindFinished = await outcome(1, 'ready', false);
    expect(isWorkerQueued(behindFinished)).toBe(true);
    expect(isWorkerQueuedBehindStarted(behindFinished)).toBe(false);
  });
  it('hints queued requests without a started one ahead of them only as queued (#2550)', async () => {
    installWorker();
    const document = createProjectDocument('Rows', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    // Neither said it started: either may be what took the worker down.
    const first = result.current.previewGeometry(document, {
      signal: new AbortController().signal,
      background: true
    });
    const second = result.current.previewGeometry(document, {
      signal: new AbortController().signal,
      background: true
    });
    const outcomes = Promise.allSettled([first, second]);
    await act(async () => {
      FakeWorker.instances[0]!.onerror?.({} as ErrorEvent);
    });
    for (const outcome of await outcomes) {
      expect(outcome).toMatchObject({ status: 'rejected' });
      const reason: unknown = (outcome as PromiseRejectedResult).reason;
      expect(isWorkerQueued(reason)).toBe(true);
      expect(isWorkerQueuedBehindStarted(reason)).toBe(false);
    }
  });
  it('only prepares pattern meshes for the current document or a pending preview', async () => {
    installWorker();
    const viewport = await import('@openzcad/viewport');
    const prepare = vi
      .spyOn(viewport, 'preparePatternDisplay')
      .mockImplementation(() => {});
    const document = createProjectDocument('Plate', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result, unmount } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const message = {
      type: 'prepare-pattern-display' as const,
      projectId: document.projectId,
      version: document.version,
      vertices: new Float32Array(),
      indices: new Uint32Array(),
      offsets: new Uint32Array()
    };
    try {
      const controller = new AbortController();
      const pending = result.current.syncOnce(document, undefined, undefined, {
        signal: controller.signal
      });
      const { requestId } = worker.postMessage.mock.calls.at(-1)![0] as {
        requestId: string;
      };
      worker.emit({ ...message, version: document.version - 1 });
      worker.emit({
        ...message,
        projectId: createProjectDocument('Other', toUserId('user')).projectId,
        requestId
      });
      worker.emit(message);
      worker.emit({ ...message, requestId });
      await vi.waitFor(() => expect(prepare).toHaveBeenCalledTimes(2));
      expect(prepare.mock.calls.map(([m]) => m)).toEqual([
        message,
        { ...message, requestId }
      ]);
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      worker.emit({ ...message, requestId });
      unmount();
      worker.emit(message);
      await vi.dynamicImportSettled();
      expect(prepare).toHaveBeenCalledTimes(2);
    } finally {
      prepare.mockRestore();
    }
  });
  it('cancels an abandoned one-off rebuild in the worker and discards its late reply', async () => {
    // QA 2026-11-14 #16: a large pattern's in-place preview kept the worker
    // building for its whole minute after Cancel closed the card.
    installWorker();
    const document = createProjectDocument('Pattern preview', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const controller = new AbortController();
    const settled = vi.fn();
    const pending = result.current.syncOnce(document, undefined, undefined, {
      proposeCarry: true,
      signal: controller.signal
    });
    pending.then(settled, () => undefined);
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    expect(request).toMatchObject({ type: 'sync', proposeCarry: true });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      type: 'cancel',
      requestId: request.requestId
    });
    // The worker was mid-job: its result arrives later and lands nowhere.
    act(() => {
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        requestId: request.requestId,
        derived: document.derived
      });
    });
    expect(settled).not.toHaveBeenCalled();
    expect(host.onDerived).not.toHaveBeenCalled();
    // Already aborted: nothing is posted at all.
    const posts = worker.postMessage.mock.calls.length;
    await expect(
      result.current.syncOnce(document, undefined, undefined, {
        signal: controller.signal
      })
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).toHaveBeenCalledTimes(posts);
  });
  it('preserves selected analysis on one-off sync requests', async () => {
    installWorker();
    const document = createProjectDocument('Analysis', toUserId('user'));
    const host = { manager: () => null, onDerived: vi.fn(), onError: vi.fn() };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const analysis = { bodyId: 'imported', faceHashes: [701, 702] };
    const pending = result.current.syncOnce(document, analysis);
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    expect(request).toMatchObject({ type: 'sync', document, analysis });
    act(() => {
      worker.emit({
        type: 'sync',
        ok: true,
        requestId: request.requestId,
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      });
    });
    await expect(pending).resolves.toEqual(document.derived);
    expect(host.onDerived).not.toHaveBeenCalled();
  });

  it.each([
    'v1',
    'v2',
    'utf8',
    'invalid-json',
    'invalid-marker',
    'marker-only'
  ])(
    'decodes topology before settling a one-off reply: %s',
    async (encoding) => {
      const malformed =
        encoding.startsWith('invalid') || encoding === 'marker-only';
      installWorker();
      const document = createProjectDocument('Transport', toUserId('user'));
      if (encoding === 'v2' || encoding === 'utf8') {
        document.bodyOrder = Array.from(
          { length: encoding === 'utf8' ? 256 : 255 },
          (_, i) => toBodyId(`body_${i}`)
        );
      }
      const host = {
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      };
      const { result } = renderHook(() => useGeometryWorker(host));
      const worker = FakeWorker.instances[0]!;
      const pending = result.current.syncOnce(document);
      const request = worker.postMessage.mock.calls.at(-1)![0] as {
        requestId: string;
      };
      expect(request).toMatchObject({
        topologyEncoding: encoding === 'utf8' ? 'utf8-v1' : 'json-v2'
      });
      const settled = malformed
        ? expect(pending).rejects.toThrow('invalid topology encoding')
        : expect(pending).resolves.toMatchObject({
            bodyRepresentations: {
              body_wire: { topology: { faces: [], edges: [] } }
            }
          });
      const bodyId = toBodyId('body_wire');
      act(() =>
        worker.emit({
          type: 'sync',
          ok: true,
          projectId: document.projectId,
          version: document.version,
          requestId: request.requestId,
          derived: {
            ...document.derived,
            bodyRepresentations: {
              [bodyId]: {
                bodyId,
                name: 'Box',
                source: 'primitive',
                faceCount: 0,
                mesh: {
                  kind: 'mesh',
                  vertices: new Float32Array(),
                  indices: new Uint32Array()
                },
                bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
                volume: 1,
                color: '#ffffff',
                consumed: false,
                exportableStep: true,
                topology: undefined
              }
            }
          },
          ...(encoding === 'marker-only'
            ? {}
            : {
                topologyJson: {
                  [bodyId]:
                    encoding === 'invalid-json'
                      ? '{'
                      : encoding === 'utf8'
                        ? new TextEncoder().encode(
                            '{"faces":[],"edges":[],"reference":null}'
                          )
                        : '{"faces":[],"edges":[],"reference":null}'
                }
              }),
          ...(encoding === 'v1'
            ? {}
            : {
                topologyUndefined: {
                  [bodyId]:
                    encoding === 'invalid-marker'
                      ? '[["missing"]]'
                      : '[["reference"]]'
                }
              })
        })
      );
      await settled;
      if (encoding === 'v2') {
        const decoded = await pending;
        expect(
          Object.hasOwn(
            decoded.bodyRepresentations[bodyId]!.topology!,
            'reference'
          )
        ).toBe(true);
        expect(
          (
            decoded.bodyRepresentations[bodyId]!.topology as unknown as {
              reference: unknown;
            }
          ).reference
        ).toBeUndefined();
      }
      expect(host.onDerived).not.toHaveBeenCalled();
    }
  );

  it('routes disposable geometry previews to their caller without completing live analysis', async () => {
    installWorker();
    const document = createProjectDocument('Drag geometry', toUserId('user'));
    const host = {
      manager: () => null,
      onDerived: vi.fn(),
      onGeometryReady: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const pending = result.current.previewGeometry(document);
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    expect(request).toMatchObject({ type: 'preview-geometry', document });
    const geometry = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending' as const
    };
    act(() =>
      worker.emit({
        type: 'preview-geometry',
        ok: true,
        requestId: request.requestId,
        geometry
      })
    );
    await expect(pending).resolves.toEqual(geometry);
    expect(host.onDerived).not.toHaveBeenCalled();
    expect(host.onGeometryReady).not.toHaveBeenCalled();
    expect(result.current.isReadyFor(document)).toBe(false);
  });

  it('cancels obsolete geometry previews and discards their late results', async () => {
    installWorker();
    const document = createProjectDocument('Cancelled drag', toUserId('user'));
    const host = {
      manager: () => null,
      onDerived: vi.fn(),
      onGeometryReady: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const controller = new AbortController();
    const pending = result.current.previewGeometry(document, {
      signal: controller.signal
    });
    const rejected = expect(pending).rejects.toMatchObject({
      name: 'AbortError'
    });
    const request = worker.postMessage.mock.calls.at(-1)![0] as {
      requestId: string;
    };
    act(() => controller.abort());
    await rejected;
    expect(worker.postMessage).toHaveBeenLastCalledWith({
      type: 'cancel',
      requestId: request.requestId
    });
    act(() =>
      worker.emit({
        type: 'preview-geometry',
        ok: true,
        requestId: request.requestId,
        geometry: {
          bodyRepresentations: {},
          warnings: [],
          updatedAt: document.derived.updatedAt,
          analysis: 'pending'
        }
      })
    );
    expect(host.onDerived).not.toHaveBeenCalled();
    expect(host.onGeometryReady).not.toHaveBeenCalled();
  });

  it('publishes accepted geometry only for the current revision without completing quantities', () => {
    installWorker();
    const document = createProjectDocument(
      'Geometry staging',
      toUserId('user')
    );
    const host = {
      manager: () => ({ document }) as CommandManager,
      onDerived: vi.fn(),
      onGeometryReady: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const geometry = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending' as const
    };
    act(() => {
      worker.emit({
        type: 'geometry-ready',
        projectId: document.projectId,
        version: document.version,
        geometry
      });
      worker.emit({
        type: 'geometry-ready',
        projectId: document.projectId,
        version: document.version + 1,
        geometry
      });
      worker.emit({
        type: 'geometry-ready',
        projectId: 'other',
        version: document.version,
        geometry
      });
    });
    expect(host.onGeometryReady).toHaveBeenCalledExactlyOnceWith(
      geometry,
      document.projectId,
      document.version
    );
    expect(host.onDerived).not.toHaveBeenCalled();
    expect(result.current.isReadyFor(document)).toBe(false);
  });

  it('requests a full projection after a missing base and rejects stale analysis', () => {
    installWorker();
    const document = createProjectDocument('Recovery', toUserId('user'));
    const host = {
      manager: () => ({ document }) as CommandManager,
      onDerived: vi.fn(),
      onGeometryReady: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const sender = new ProjectionSender('recovery-worker');
    const geometry = {
      bodyRepresentations: {},
      warnings: [],
      updatedAt: document.derived.updatedAt,
      analysis: 'pending' as const
    };
    const emit = (
      packet: ReturnType<ProjectionSender['encode']>,
      version = document.version
    ) =>
      worker.emit({
        type: 'projection-delta',
        projectId: document.projectId,
        version,
        packet
      });
    act(() => {
      result.current.sync(document);
      emit(sender.encode(document.projectId, geometry));
      sender.encode(document.projectId, geometry); // A publication was dropped.
      emit(sender.encode(document.projectId, geometry));
      worker.emit({
        type: 'state',
        phase: 'ready',
        stale: false,
        projectId: document.projectId,
        version: document.version
      });
    });
    expect(worker.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'sync',
      forceFull: true,
      document: { projectId: document.projectId, version: document.version }
    });
    expect(host.onDerived).not.toHaveBeenCalled();
    expect(result.current.state).toMatchObject({
      phase: 'starting',
      stale: true
    });
    act(() => {
      emit(sender.encode(document.projectId, geometry, true));
      emit(
        sender.encode(document.projectId, document.derived),
        document.version - 1
      );
    });
    expect(host.onGeometryReady).toHaveBeenCalledTimes(2);
    expect(host.onDerived).not.toHaveBeenCalled();
    expect(result.current.isReadyFor(document)).toBe(false);
    act(() => {
      emit(sender.encode(document.projectId, document.derived));
      worker.emit({
        type: 'state',
        phase: 'ready',
        stale: false,
        projectId: document.projectId,
        version: document.version
      });
    });
    expect(host.onDerived).toHaveBeenCalledOnce();
    expect(result.current.isReadyFor(document)).toBe(true);
  });

  it('keeps upstream projections ephemeral and ignores other revisions', () => {
    installWorker();
    const document = createProjectDocument('Projection', toUserId('user'));
    const host = {
      manager: () => ({ document }) as CommandManager,
      onDerived: vi.fn(),
      onProjection: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    act(() => {
      worker.emit({
        type: 'projection',
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      });
      worker.emit({
        type: 'projection',
        projectId: document.projectId,
        version: document.version + 1,
        derived: document.derived
      });
      worker.emit({
        type: 'projection',
        projectId: 'another-project',
        version: document.version,
        derived: document.derived
      });
    });
    expect(host.onProjection).toHaveBeenCalledTimes(1);
    expect(host.onDerived).not.toHaveBeenCalled();
    expect(result.current.isReadyFor(document)).toBe(false);
  });

  it('marks only a matching broadcast projection as exact-ready', () => {
    installWorker();
    const document = createProjectDocument('Worker state', toUserId('user'));
    const host = {
      manager: () => ({ document }) as CommandManager,
      onDerived: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;

    expect(result.current.isReadyFor(document)).toBe(false);
    act(() => {
      result.current.sync(document);
      worker.emit({
        type: 'state',
        phase: 'rebuilding',
        projectId: document.projectId,
        version: document.version,
        stale: true
      });
    });
    expect(result.current.state.phase).toBe('rebuilding');
    expect(result.current.isReadyFor(document)).toBe(false);

    act(() => {
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false
      });
    });
    expect(result.current.isReadyFor(document)).toBe(false);
    act(() =>
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      })
    );
    expect(result.current.isReadyFor(document)).toBe(true);
    expect(result.current.isReadyFor({ ...document, version: 2 })).toBe(false);
    act(() => result.current.invalidate());
    expect(result.current.state.stale).toBe(true);
    expect(result.current.isReadyFor(document)).toBe(false);
  });

  it('does not let one-off request state overwrite the live document state', () => {
    installWorker();
    const document = createProjectDocument('Live state', toUserId('user'));
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => ({ document }) as CommandManager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => {
      result.current.sync(document);
      worker.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        derived: document.derived
      });
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        stale: false
      });
      worker.emit({
        type: 'state',
        phase: 'rebuilding',
        projectId: document.projectId,
        version: document.version + 1,
        requestId: 'preview',
        stale: true
      });
    });

    expect(result.current.isReadyFor(document)).toBe(true);
  });

  it('waits for the connection instead of spending respawns offline', async () => {
    // 13 November review I5: offline, the worker could not download, three
    // immediate respawns all failed, and the startup screen stayed at
    // "Building the model" after the connection came back.
    installWorker();
    vi.stubEnv('OZ_BUILD_COMMIT', '');
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    try {
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError
        })
      );
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await act(async () => {
          FakeWorker.instances.at(-1)!.onerror?.({} as ErrorEvent);
        });
      }
      expect(FakeWorker.instances).toHaveLength(1);
      expect(result.current.state.phase).toBe('starting');
      expect(onError).not.toHaveBeenCalled();

      onLine.mockReturnValue(true);
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      expect(FakeWorker.instances).toHaveLength(2);
      expect(result.current.state.phase).toBe('starting');
    } finally {
      onLine.mockRestore();
    }
  });

  it.each([
    ['offline, waiting for the connection', false],
    ['online, respawning', true]
  ])(
    'takes back a restore shown body by body when its worker crashes (%s)',
    async (_case, online) => {
      // The crashed job's restore will not complete; a partial model must
      // not stand while the replacement starts (or waits to).
      installWorker();
      vi.stubEnv('OZ_BUILD_COMMIT', '');
      const onLine = vi
        .spyOn(navigator, 'onLine', 'get')
        .mockReturnValue(online);
      try {
        const document = createProjectDocument(
          'Restore crash',
          toUserId('user')
        );
        const host = {
          manager: () => ({ document }) as CommandManager,
          onDerived: vi.fn(),
          onGeometryReady: vi.fn<(geometry: GeometryReadyState) => void>(),
          onError: vi.fn(),
          showRestoreProgressively: () => true
        };
        const { result } = renderHook(() => useGeometryWorker(host));
        const worker = FakeWorker.instances[0]!;
        const body = {
          bodyId: 'first',
          mesh: {
            vertices: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
            indices: Uint32Array.of(0, 1, 2)
          }
        };
        act(() => {
          result.current.sync(document, [], {
            persistSession: true,
            progressiveRestore: true
          });
          worker.emit({
            type: 'projection-delta',
            projectId: document.projectId,
            version: document.version,
            restore: true,
            packet: new ProjectionSender('restore-crash').encode(
              document.projectId,
              {
                bodyRepresentations: { first: body },
                warnings: [],
                updatedAt: document.derived.updatedAt,
                analysis: 'pending'
              } as never
            )
          });
        });
        expect(
          Object.keys(
            host.onGeometryReady.mock.calls.at(-1)![0].bodyRepresentations
          )
        ).toEqual(['first']);
        await act(async () => {
          worker.onerror?.({} as ErrorEvent);
        });
        await vi.waitFor(() =>
          expect(
            host.onGeometryReady.mock.calls.at(-1)![0].bodyRepresentations
          ).toEqual({})
        );
        expect(host.onGeometryReady).toHaveBeenCalledTimes(2);
      } finally {
        onLine.mockRestore();
      }
    }
  );

  it('takes back a restore shown body by body when its stream is rebuilt', () => {
    installWorker();
    const document = createProjectDocument('Restore resend', toUserId('user'));
    const host = {
      manager: () => ({ document }) as CommandManager,
      onDerived: vi.fn(),
      onGeometryReady: vi.fn<(geometry: GeometryReadyState) => void>(),
      onError: vi.fn(),
      showRestoreProgressively: () => true
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const sender = new ProjectionSender('restore-resend');
    const shown = (bodyIds: string[]) =>
      sender.encode(document.projectId, {
        bodyRepresentations: Object.fromEntries(
          bodyIds.map((bodyId) => [
            bodyId,
            {
              bodyId,
              mesh: {
                vertices: Float32Array.of(0, 0, 0, 1, 0, 0, 0, 1, 0),
                indices: Uint32Array.of(0, 1, 2)
              }
            }
          ])
        ),
        warnings: [],
        updatedAt: document.derived.updatedAt,
        analysis: 'pending'
      } as never);
    const emit = (packet: ReturnType<typeof shown>) =>
      worker.emit({
        type: 'projection-delta',
        projectId: document.projectId,
        version: document.version,
        restore: true,
        packet
      });
    act(() => {
      result.current.sync(document, [], {
        persistSession: true,
        progressiveRestore: true
      });
      emit(shown(['first']));
      shown(['first', 'second']); // A publication was dropped.
      emit(shown(['first', 'second', 'third']));
    });
    // The whole projection is asked for again, without the restore shown.
    expect(worker.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'sync',
      forceFull: true
    });
    expect(host.onGeometryReady).toHaveBeenCalledTimes(2);
    expect(
      host.onGeometryReady.mock.calls.at(-1)![0].bodyRepresentations
    ).toEqual({});
  });

  it('respawns a crashed worker so later requests still settle', async () => {
    installWorker();
    const document = createProjectDocument('Respawn', toUserId('user'));
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError
      })
    );

    const orphaned = result.current.syncOnce(document);
    const rejected = expect(orphaned).rejects.toThrow(
      'Geometry worker crashed'
    );
    const first = FakeWorker.instances[0]!;
    await act(async () => {
      first.onerror?.({} as ErrorEvent);
    });

    // The crash rejects what was in flight, announces the restart, and
    // installs a fresh worker.
    await rejected;
    expect(first.terminate).toHaveBeenCalled();
    expect(FakeWorker.instances).toHaveLength(2);
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining('Restarting the geometry worker')
    );

    // A request made AFTER the crash reaches the replacement and settles —
    // this is the regression: it used to post into the corpse forever.
    const second = FakeWorker.instances[1]!;
    const followUp = result.current.syncOnce(document);
    expect(second.postMessage).toHaveBeenCalledTimes(1);
    const requestId = (
      second.postMessage.mock.calls[0]![0] as { requestId: string }
    ).requestId;
    act(() => {
      second.emit({
        type: 'sync',
        ok: true,
        projectId: document.projectId,
        version: document.version,
        requestId,
        derived: document.derived
      });
    });
    await expect(followUp).resolves.toEqual(document.derived);
  });

  it('stops respawning after repeated boot failures and fails loudly', async () => {
    installWorker();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError
      })
    );

    // Initial worker plus three respawns; the fourth crash exhausts the
    // budget without creating a fifth instance.
    for (let crash = 0; crash < 4; crash += 1) {
      const current = FakeWorker.instances.at(-1)!;
      await act(async () => {
        current.onerror?.({} as ErrorEvent);
      });
    }

    expect(FakeWorker.instances).toHaveLength(4);
    expect(result.current.state.phase).toBe('failed');
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining('reload the page to recover')
    );
  });

  it('says every model stalled once the worker is out of restarts, whatever an edit invalidates (#3000)', async () => {
    installWorker();
    const document = createProjectDocument('Out of restarts', toUserId('user'));
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    for (let crash = 0; crash < 3; crash += 1) {
      const current = FakeWorker.instances.at(-1)!;
      await act(async () => {
        current.onerror?.({} as ErrorEvent);
      });
      // A restart is still to come: the model may yet finish.
      expect(
        stalledFor(result.current.stall, result.current.liveSequence, document)
      ).toBeNull();
    }
    await act(async () => {
      FakeWorker.instances.at(-1)!.onerror?.({} as ErrorEvent);
    });
    const reason = stalledFor(
      result.current.stall,
      result.current.liveSequence,
      document
    );
    expect(reason).toMatch(/could not be restarted; reload the page/);
    // An edit resets the phase, but no worker is left to build it.
    act(() => {
      result.current.invalidate();
      result.current.sync(document);
    });
    expect(result.current.state.phase).toBe('starting');
    expect(
      stalledFor(result.current.stall, result.current.liveSequence, document)
    ).toBe(reason);
    expect(
      stalledFor(
        result.current.stall,
        result.current.liveSequence,
        createProjectDocument('Another', toUserId('user'))
      )
    ).toBe(reason);
  });

  it('reads a stall only of the broadcast last posted, until the worker takes it back (#3000)', () => {
    installWorker();
    const document = createProjectDocument('Stalled', toUserId('user'));
    const manager = { document } as CommandManager;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => manager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const read = (of: ProjectDocument = document) =>
      stalledFor(result.current.stall, result.current.liveSequence, of);
    const sequences = () =>
      worker.postMessage.mock.calls.flatMap(([message]) =>
        (message as { type?: string }).type === 'sync' &&
        !(message as { requestId?: string }).requestId
          ? [(message as { liveSequence?: number }).liveSequence]
          : []
      );
    const stalled = (liveSequence: number, reason = 'Never.') =>
      ({
        type: 'live-stalled',
        projectId: document.projectId,
        version: document.version,
        liveSequence,
        reason
      }) as const;
    act(() => result.current.sync(document));
    const first = sequences().at(-1)!;
    expect(first).toEqual(expect.any(Number));
    act(() => worker.emit(stalled(first)));
    expect(result.current.liveSequence).toBe(first);
    expect(read()).toBe('Never.');
    // Said of this revision only.
    expect(read({ ...document, version: document.version + 1 })).toBeNull();
    // The worker runs it again by itself (the connection came back, or
    // went, so its return will): it takes the stall back.
    act(() => worker.emit(stalled(first, '')));
    expect(read()).toBeNull();
    act(() => worker.emit(stalled(first)));
    expect(read()).toBe('Never.');
    // A re-sync of the same revision is posted: the stall no longer reads,
    // and one said of the earlier broadcast that arrives after it is never
    // taken.
    act(() => {
      result.current.invalidate();
      result.current.sync(document);
    });
    expect(sequences().at(-1)).toBe(first + 1);
    act(() => worker.emit(stalled(0)));
    expect(read()).toBeNull();
    act(() => worker.emit(stalled(first)));
    expect(read()).toBeNull();
    act(() => worker.emit(stalled(first + 1)));
    expect(read()).toBe('Never.');
  });

  it('reads a stalled draft display by its content, under any version (#3000)', () => {
    installWorker();
    const document = addPrimitiveFeature(
      createProjectDocument('Draft', toUserId('user')),
      {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 1, height: 1, depth: 1 }
      }
    );
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => ({ document }) as CommandManager,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    act(() => result.current.sync(document));
    act(() =>
      worker.emit({
        type: 'live-stalled',
        projectId: document.projectId,
        version: document.version,
        liveSequence: (
          worker.postMessage.mock.calls.at(-1)![0] as { liveSequence: number }
        ).liveSequence,
        contentKey: geometryContentKey(document),
        reason: 'No full-quality display.'
      })
    );
    const read = (of: ProjectDocument) =>
      stalledFor(result.current.stall, result.current.liveSequence, of);
    expect(read({ ...document, version: document.version + 1 })).toBe(
      'No full-quality display.'
    );
    const edited = addPrimitiveFeature(document, {
      name: 'Second box',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 1, depth: 1 }
    });
    expect(read(edited)).toBeNull();
  });

  it('stops retrying missing worker assets and offers a connection and reload action', async () => {
    installWorker();
    vi.stubEnv('OZ_BUILD_COMMIT', 'old-build');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ commit: 'new-build' })
      }))
    );
    const document = createProjectDocument('Stale worker', toUserId('user'));
    const onDerived = vi.fn();
    const onError = vi.fn();
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => ({ document }) as CommandManager,
        onDerived,
        onError
      })
    );
    const pending = result.current.syncOnce(document);
    const rejected = expect(pending).rejects.toThrow(STALE_CHUNK_MESSAGE);
    await act(async () => {
      FakeWorker.instances[0]!.onerror?.({} as ErrorEvent);
    });
    await rejected;
    expect(FakeWorker.instances).toHaveLength(1);
    expect(FakeWorker.instances[0]!.terminate).toHaveBeenCalled();
    expect(result.current.state.phase).toBe('failed');
    expect(result.current.isReadyFor(document)).toBe(false);
    expect(onDerived).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(
      expect.stringContaining(STALE_CHUNK_MESSAGE)
    );
    expect(STALE_CHUNK_MESSAGE).toMatch(/reload.*check your connection/i);
  });

  it('routes request-tagged states to that request and not the live document', async () => {
    installWorker();
    const document = createProjectDocument('Progress', toUserId('user'));
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const onState = vi.fn();
    const exported = result.current.exportModel('3mf', document, [], {
      onState
    });
    const requestId = (
      worker.postMessage.mock.calls[0]![0] as { requestId: string }
    ).requestId;

    const livePhase = result.current.state.phase;
    act(() => {
      worker.emit({
        type: 'state',
        phase: 'rebuilding',
        projectId: document.projectId,
        version: document.version,
        requestId,
        stale: true
      });
    });

    expect(onState).toHaveBeenCalledWith(
      expect.objectContaining({ phase: 'rebuilding', requestId })
    );
    expect(result.current.state.phase).toBe(livePhase);

    // Settling the request unsubscribes it: later states go nowhere.
    act(() => {
      worker.emit({
        type: 'export',
        ok: true,
        requestId,
        format: '3mf',
        data: new Uint8Array(new ArrayBuffer(0)),
        warnings: []
      });
      worker.emit({
        type: 'state',
        phase: 'ready',
        projectId: document.projectId,
        version: document.version,
        requestId,
        stale: false
      });
    });
    await exported;
    expect(onState).toHaveBeenCalledTimes(1);
  });

  it('refuses an export that would place an open loop before posting it (AS09)', async () => {
    installWorker();
    const base = createProjectDocument('Loop', toUserId('user'));
    // Only the joint count matters to the client: the check is mocked.
    const document = {
      ...base,
      assembly: {
        components: [],
        joints: [{ id: 'tie' }],
        positions: [],
        studies: []
      }
    } as unknown as ProjectDocument;
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const exports = () =>
      worker.postMessage.mock.calls.filter(
        ([message]) => (message as { type?: string }).type === 'export'
      );
    const refusal =
      'The loop of a and b does not close as it stands. Close it in Assemble to export the assembly.';
    exportLoopRefusal.mockClear();
    exportLoopRefusal.mockReturnValueOnce(refusal);
    const body = toBodyId('body_a');
    await expect(
      result.current.exportModel('step', document, [body], {
        rowId: 'row_b'
      })
    ).rejects.toThrow(refusal);
    // The row it builds: another row's parts are not this thread's to see.
    expect(exportLoopRefusal).toHaveBeenCalledWith(document, [body], 'row_b');
    expect(exports()).toHaveLength(0);
    // Every shown body: the check is asked about all of them.
    exportLoopRefusal.mockReturnValueOnce(refusal);
    await expect(
      result.current.exportModel('3mf', document, [body], {
        allShownBodies: true
      })
    ).rejects.toThrow(refusal);
    expect(exportLoopRefusal).toHaveBeenLastCalledWith(document, [], undefined);
    expect(exports()).toHaveLength(0);
    // Closed loops: the export is sent as before.
    // Left pending: the worker closes with the hook.
    result.current.exportModel('stl', document, [body]).catch(() => {});
    await vi.waitFor(() => expect(exports()).toHaveLength(1));
    // A sketch's DXF places no part: not asked at all.
    exportLoopRefusal.mockClear();
    result.current
      .exportModel('dxf', document, [], {
        sketchId: 'sketch_a' as never
      })
      .catch(() => {});
    expect(exportLoopRefusal).not.toHaveBeenCalled();
    expect(exports()).toHaveLength(2);
  });

  it('aborting an export rejects it, tells the worker, and drops the late result', async () => {
    installWorker();
    const document = createProjectDocument('Abort', toUserId('user'));
    const { result } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );
    const worker = FakeWorker.instances[0]!;
    const controller = new AbortController();
    const exported = result.current.exportModel('3mf', document, [], {
      signal: controller.signal
    });
    const requestId = (
      worker.postMessage.mock.calls[0]![0] as { requestId: string }
    ).requestId;

    controller.abort();

    await expect(exported).rejects.toMatchObject({ name: 'AbortError' });
    expect(worker.postMessage).toHaveBeenCalledWith({
      type: 'cancel',
      requestId
    });

    // The worker was mid-job when the cancel landed; its result must be
    // swallowed, not resolved into a promise that no longer exists.
    act(() => {
      worker.emit({
        type: 'export',
        ok: true,
        requestId,
        format: '3mf',
        data: new Uint8Array(new ArrayBuffer(0)),
        warnings: []
      });
    });
  });

  it('rejects every outstanding promise when the worker terminates', async () => {
    installWorker();
    const document = createProjectDocument('Pending', toUserId('user'));
    const { result, unmount } = renderHook(() =>
      useGeometryWorker({
        manager: () => null,
        onDerived: vi.fn(),
        onError: vi.fn()
      })
    );

    const sync = result.current.syncOnce(document);
    const exported = result.current.exportModel('stl', document, []);
    unmount();

    await expect(sync).rejects.toThrow('Geometry worker closed');
    await expect(exported).rejects.toThrow('Geometry worker closed');
    expect(FakeWorker.instances[0]!.terminate).toHaveBeenCalledOnce();
  });

  describe('watchdog', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it.each(['ready', 'failed'] as const)(
      'keeps recovery watched after the rejected job reports %s',
      (terminal) => {
        vi.useFakeTimers();
        installWorker();
        const document = createProjectDocument(
          'Recovery watchdog',
          toUserId('user')
        );
        const manager = { document } as CommandManager;
        const { result } = renderHook(() =>
          useGeometryWorker({
            manager: () => manager,
            onDerived: vi.fn(),
            onError: vi.fn()
          })
        );
        const worker = FakeWorker.instances[0]!;
        const sender = new ProjectionSender('recovery-watchdog');
        const emit = (packet: ReturnType<ProjectionSender['encode']>) =>
          worker.emit({
            type: 'projection-delta',
            projectId: document.projectId,
            version: document.version,
            packet
          });
        act(() => {
          result.current.sync(document);
          emit(sender.encode(document.projectId, document.derived));
          worker.emit({
            type: 'state',
            phase: 'ready',
            stale: false,
            projectId: document.projectId,
            version: document.version
          });
        });
        expect(result.current.isReadyFor(document)).toBe(true);
        act(() => {
          sender.encode(document.projectId, document.derived); // Dropped base.
          emit(sender.encode(document.projectId, document.derived));
          emit(sender.encode(document.projectId, document.derived));
          worker.emit({
            type: 'state',
            phase: terminal,
            stale: terminal !== 'ready',
            projectId: document.projectId,
            version: document.version
          });
          worker.emit({
            type: 'state',
            phase: 'starting',
            stale: true,
            projectId: document.projectId,
            version: document.version
          });
        });
        expect(result.current.isReadyFor(document)).toBe(false);
        expect(result.current.retainReadyGeometry(document)).toBe(false);
        expect(worker.postMessage.mock.calls.at(-1)?.[0]).toMatchObject({
          forceFull: true
        });
        expect(worker.postMessage).toHaveBeenCalledTimes(2);
        act(() => {
          vi.advanceTimersByTime(20_000);
        });
        expect(worker.terminate).toHaveBeenCalledOnce();
        expect(FakeWorker.instances).toHaveLength(2);
        expect(FakeWorker.instances[1]!.postMessage).toHaveBeenCalledWith({
          type: 'sync',
          document,
          lineageDemand: [],
          liveSequence: expect.any(Number) as unknown
        });
      }
    );

    it('settles recovery when a newer current document completes', () => {
      installWorker();
      const document = createProjectDocument(
        'New recovery revision',
        toUserId('user')
      );
      const manager = { document } as CommandManager;
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => manager,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      const sender = new ProjectionSender('new-recovery-revision');
      const emit = (
        packet: ReturnType<ProjectionSender['encode']>,
        version = manager.document.version
      ) =>
        worker.emit({
          type: 'projection-delta',
          projectId: document.projectId,
          version,
          packet
        });
      act(() => {
        result.current.sync(document);
        emit(sender.encode(document.projectId, document.derived));
        sender.encode(document.projectId, document.derived);
        emit(sender.encode(document.projectId, document.derived));
      });
      expect(result.current.isReadyFor(document)).toBe(false);
      const newer = { ...document, version: document.version + 1 };
      act(() => {
        manager.document = newer;
        result.current.sync(newer);
        emit(sender.encode(newer.projectId, newer.derived, true));
        worker.emit({
          type: 'state',
          phase: 'ready',
          stale: false,
          projectId: newer.projectId,
          version: newer.version
        });
      });
      expect(result.current.isReadyFor(newer)).toBe(true);
      expect(result.current.isReadyFor(document)).toBe(false);
    });

    it('respawns a silent worker and re-posts the live document sync', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Watchdog', toUserId('user'));
      const manager = { document } as unknown as CommandManager;
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => manager,
          onDerived: vi.fn(),
          onError
        })
      );
      const first = FakeWorker.instances[0]!;
      result.current.sync(document);
      expect(first.postMessage).toHaveBeenCalledTimes(1);

      act(() => {
        vi.advanceTimersByTime(20_000);
      });

      // The silent worker was judged wedged and replaced.
      expect(first.terminate).toHaveBeenCalled();
      expect(FakeWorker.instances).toHaveLength(2);
      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('stopped responding')
      );
      // The replacement owes the visible document a rebuild without waiting
      // for the next edit — the regression: a respawn used to sit idle.
      const second = FakeWorker.instances[1]!;
      // The live broadcast always carries the (here empty) lineage demand.
      expect(second.postMessage).toHaveBeenCalledWith({
        type: 'sync',
        document,
        lineageDemand: [],
        liveSequence: expect.any(Number) as unknown
      });
    });

    it('does not respawn a worker that keeps reporting progress', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Healthy', toUserId('user'));
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      result.current.sync(document);
      const state = (phase: 'starting' | 'loading-remus' | 'rebuilding') => ({
        type: 'state' as const,
        phase,
        projectId: document.projectId,
        version: document.version,
        stale: true
      });

      act(() => {
        worker.emit(state('starting'));
        vi.advanceTimersByTime(10_000);
        worker.emit(state('loading-remus'));
        vi.advanceTimersByTime(60_000);
        worker.emit(state('rebuilding'));
        vi.advanceTimersByTime(90_000);
        worker.emit({
          type: 'state',
          phase: 'ready',
          projectId: document.projectId,
          version: document.version,
          stale: false
        });
        vi.advanceTimersByTime(120_000);
      });

      expect(FakeWorker.instances).toHaveLength(1);
      expect(result.current.state.phase).toBe('ready');
    });

    it.each([false, true])(
      'allows a six-minute exact rebuild (request tagged: %s)',
      (tagged) => {
        vi.useFakeTimers();
        installWorker();
        const document = createProjectDocument(
          'Long exact build',
          toUserId('user')
        );
        const onError = vi.fn();
        const { result } = renderHook(() =>
          useGeometryWorker({
            manager: () => ({ document }) as CommandManager,
            onDerived: vi.fn(),
            onError
          })
        );
        const worker = FakeWorker.instances[0]!;
        result.current.sync(document);
        act(() => {
          worker.emit({
            type: 'state',
            phase: 'rebuilding',
            stale: true,
            projectId: document.projectId,
            version: document.version,
            ...(tagged ? { requestId: 'long-export' } : {})
          });
          vi.advanceTimersByTime(6 * 60_000);
        });
        expect(worker.terminate).not.toHaveBeenCalled();
        expect(FakeWorker.instances).toHaveLength(1);
        expect(onError).not.toHaveBeenCalled();
        act(() => {
          worker.emit({
            type: 'sync',
            ok: true,
            projectId: document.projectId,
            version: document.version,
            derived: document.derived
          });
          worker.emit({
            type: 'state',
            phase: 'ready',
            stale: false,
            projectId: document.projectId,
            version: document.version
          });
        });
        expect(result.current.isReadyFor(document)).toBe(true);
      }
    );

    it('still replaces a rebuild that exceeds the bounded silence budget', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Stalled build', toUserId('user'));
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError
        })
      );
      const worker = FakeWorker.instances[0]!;
      result.current.sync(document);
      act(() => {
        worker.emit({
          type: 'state',
          phase: 'rebuilding',
          stale: true,
          projectId: document.projectId,
          version: document.version
        });
        vi.advanceTimersByTime(15 * 60_000 + 1_000);
      });
      expect(worker.terminate).toHaveBeenCalledOnce();
      expect(FakeWorker.instances).toHaveLength(2);
      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('stopped responding')
      );
    });

    it('leaves an unarmed worker alone when no work was ever posted', () => {
      vi.useFakeTimers();
      installWorker();
      renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );

      act(() => {
        vi.advanceTimersByTime(60_000);
      });

      expect(FakeWorker.instances).toHaveLength(1);
    });

    it('fails loudly when every respawn goes silent too', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Dead', toUserId('user'));
      const manager = { document } as unknown as CommandManager;
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => manager,
          onDerived: vi.fn(),
          onError
        })
      );
      result.current.sync(document);

      act(() => {
        vi.advanceTimersByTime(80_000);
      });

      // Initial worker plus three silent respawns, then the loud failure.
      expect(FakeWorker.instances).toHaveLength(4);
      expect(result.current.state.phase).toBe('failed');
      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('reload the page to recover')
      );
    });

    it('treats a worker the constructor cannot even create as a boot failure', () => {
      class ExplodingWorker {
        constructor() {
          throw new Error('blocked by policy');
        }
      }
      FakeWorker.instances = [];
      vi.stubGlobal('Worker', ExplodingWorker);
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError
        })
      );

      expect(result.current.state.phase).toBe('failed');
      expect(result.current.state.error).toContain('blocked by policy');
      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('could not be started')
      );
    });

    it('extends the budget while a request-tagged job holds the queue', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Tagged', toUserId('user'));
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      result.current.sync(document);
      act(() => {
        worker.emit({
          type: 'state',
          phase: 'starting',
          projectId: document.projectId,
          version: document.version,
          stale: true
        });
      });
      // An export behind the live sync announces its own rebuild; the live
      // document waits in the queue while that long phase runs silently.
      const requestId = 'tagged-export';
      act(() => {
        worker.emit({
          type: 'state',
          phase: 'rebuilding',
          projectId: document.projectId,
          version: document.version,
          requestId,
          stale: true
        });
        vi.advanceTimersByTime(60_000);
      });

      expect(FakeWorker.instances).toHaveLength(1);

      // Past even the extended budget with no message at all, it respawns.
      act(() => {
        vi.advanceTimersByTime(14 * 60_000 + 1_000);
      });
      expect(FakeWorker.instances).toHaveLength(2);
    });

    function tagged(
      document: ReturnType<typeof createProjectDocument>,
      phase: 'starting' | 'rebuilding' | 'ready',
      requestId?: string
    ): GeometryWorkerResult {
      return {
        type: 'state',
        phase,
        stale: phase !== 'ready',
        projectId: document.projectId,
        version: document.version,
        ...(requestId ? { requestId } : {})
      };
    }

    it('respawns a request-tagged job that wedges after the live document is ready', async () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Wedged export', toUserId('user'));
      const manager = { document } as unknown as CommandManager;
      const onError = vi.fn();
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => manager,
          onDerived: vi.fn(),
          onError
        })
      );
      const worker = FakeWorker.instances[0]!;
      act(() => {
        result.current.sync(document);
        worker.emit(tagged(document, 'ready'));
      });

      // The export announces its rebuild, then one WASM call never returns.
      const exported = expect(
        result.current.exportModel('step', document, [])
      ).rejects.toThrow('stopped responding');
      const exportId = (
        worker.postMessage.mock.calls.at(-1)![0] as { requestId: string }
      ).requestId;
      act(() => worker.emit(tagged(document, 'rebuilding', exportId)));
      // The user keeps editing; the broadcast queues behind the stuck job.
      const edited = { ...document, version: document.version + 1 };
      act(() => {
        manager.document = edited;
        result.current.sync(edited);
      });

      // Within the rebuild budget the slow job is left alone...
      act(() => {
        vi.advanceTimersByTime(14 * 60_000);
      });
      expect(FakeWorker.instances).toHaveLength(1);
      // ...and past it the worker is replaced, the export settles and the
      // replacement owes the edited document its rebuild.
      act(() => {
        vi.advanceTimersByTime(60_000 + 2_000);
      });
      expect({
        respawned: FakeWorker.instances.length,
        liveReady: result.current.isReadyFor(edited)
      }).toEqual({ respawned: 2, liveReady: false });
      expect(onError).toHaveBeenCalledWith(
        expect.stringContaining('stopped responding during "rebuilding"')
      );
      expect(FakeWorker.instances[1]!.postMessage).toHaveBeenCalledWith({
        type: 'sync',
        document: edited,
        lineageDemand: [],
        liveSequence: expect.any(Number) as unknown
      });
      await exported;
    });

    it('keeps watching a request whose live document reported ready after it was posted', async () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Queued mass', toUserId('user'));
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      result.current.sync(document);
      const pending = result.current.massProperties(
        document,
        toBodyId('body_mass')
      );
      const rejected = expect(pending).rejects.toThrow('stopped responding');
      const massId = (
        worker.postMessage.mock.calls.at(-1)![0] as { requestId: string }
      ).requestId;
      // The live rebuild finishes (which disarms the live watch), then the
      // queued mass query starts and goes silent.
      act(() => {
        worker.emit(tagged(document, 'ready'));
        worker.emit(tagged(document, 'starting', massId));
        worker.emit(tagged(document, 'rebuilding', massId));
        vi.advanceTimersByTime(15 * 60_000 + 1_000);
      });
      expect(FakeWorker.instances).toHaveLength(2);
      await rejected;
    });

    it('budgets a queued request by the job that announced last', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument('Behind cancel', toUserId('user'));
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      const controller = new AbortController();
      void result.current
        .exportModel('step', document, [], { signal: controller.signal })
        .catch(() => undefined);
      const exportId = (
        worker.postMessage.mock.calls.at(-1)![0] as { requestId: string }
      ).requestId;
      act(() => {
        worker.emit(tagged(document, 'starting', exportId));
        worker.emit(tagged(document, 'rebuilding', exportId));
        // A running WASM build cannot be interrupted; the cancelled export
        // keeps the worker busy while a section waits behind it.
        controller.abort();
      });
      void result.current
        .sectionOutline(document, { origin: [0, 0, 0], normal: [0, 0, 1] }, [])
        .catch(() => undefined);
      act(() => {
        vi.advanceTimersByTime(15 * 60_000);
      });
      // Not the 15 s start budget: the queue is behind a long rebuild.
      expect(FakeWorker.instances).toHaveLength(1);
      act(() => {
        vi.advanceTimersByTime(2_000);
      });
      expect(FakeWorker.instances).toHaveLength(2);
    });

    it('withdraws a superseded section from the worker queue', async () => {
      installWorker();
      const document = createProjectDocument('Moved cut', toUserId('user'));
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      const controller = new AbortController();
      const pending = result.current.sectionOutline(
        document,
        { origin: [0, 0, 0], normal: [0, 0, 1] },
        [],
        { signal: controller.signal }
      );
      const sectionId = (
        worker.postMessage.mock.calls.at(-1)![0] as { requestId: string }
      ).requestId;
      controller.abort();
      await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
      // The worker skips it while queued instead of sectioning a cut that
      // is gone, and a late answer finds nothing waiting for it.
      expect(worker.postMessage.mock.calls.at(-1)![0]).toEqual({
        type: 'cancel',
        requestId: sectionId
      });
      await expect(
        result.current.sectionOutline(
          document,
          { origin: [0, 0, 0], normal: [0, 0, 1] },
          [],
          { signal: controller.signal }
        )
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('settles and withdraws a boundary check beside the sections', async () => {
      installWorker();
      const document = createProjectDocument('Curved cut', toUserId('user'));
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      const lastPosted = () =>
        worker.postMessage.mock.calls.at(-1)![0] as {
          type: string;
          requestId: string;
          token?: string;
        };
      const settled = result.current.sectionBoundary(document, 'cut-1');
      const checkId = lastPosted().requestId;
      expect(lastPosted()).toMatchObject({
        type: 'section-boundary',
        token: 'cut-1'
      });
      // A section reply for another request does not answer the check.
      const section = result.current.sectionOutline(
        document,
        { origin: [0, 0, 0], normal: [0, 0, 1] },
        []
      );
      const sectionId = lastPosted().requestId;
      act(() => {
        worker.emit({
          type: 'section-boundary',
          ok: true,
          requestId: checkId,
          report: ['exact', 'approximate']
        });
        worker.emit({
          type: 'section',
          ok: false,
          requestId: sectionId,
          error: 'No cut.'
        });
      });
      await expect(settled).resolves.toEqual(['exact', 'approximate']);
      await expect(section).rejects.toThrow('No cut.');

      const controller = new AbortController();
      const withdrawn = result.current.sectionBoundary(document, 'cut-2', {
        signal: controller.signal
      });
      const withdrawnId = lastPosted().requestId;
      controller.abort();
      await expect(withdrawn).rejects.toMatchObject({ name: 'AbortError' });
      expect(lastPosted()).toEqual({ type: 'cancel', requestId: withdrawnId });
      // A late verdict finds nothing waiting for it.
      act(() => {
        worker.emit({
          type: 'section-boundary',
          ok: true,
          requestId: withdrawnId,
          report: ['exact']
        });
      });
      await expect(
        result.current.sectionBoundary(document, 'cut-3', {
          signal: controller.signal
        })
      ).rejects.toMatchObject({ name: 'AbortError' });
    });

    it('leaves an idle worker alone after a cancelled preview ends without a terminal state', () => {
      vi.useFakeTimers();
      installWorker();
      const document = createProjectDocument(
        'Cancelled drag',
        toUserId('user')
      );
      const { result } = renderHook(() =>
        useGeometryWorker({
          manager: () => null,
          onDerived: vi.fn(),
          onError: vi.fn()
        })
      );
      const worker = FakeWorker.instances[0]!;
      act(() => {
        result.current.sync(document);
        worker.emit(tagged(document, 'ready'));
      });
      const controller = new AbortController();
      void result.current
        .previewGeometry(document, { signal: controller.signal })
        .catch(() => undefined);
      const previewId = (
        worker.postMessage.mock.calls.at(-1)![0] as { requestId: string }
      ).requestId;
      act(() => {
        worker.emit(tagged(document, 'starting', previewId));
        worker.emit(tagged(document, 'rebuilding', previewId));
        // The worker drops a cancelled preview's result and final state.
        controller.abort();
        vi.advanceTimersByTime(60 * 60_000);
      });
      expect(FakeWorker.instances).toHaveLength(1);
    });
  });
});

it('applies an analysis completion already on the wire when drawing metadata advances', () => {
  installWorker();
  const initial = createProjectDocument('Drawing', toUserId('user'));
  const manager = new CommandManager(initial);
  const bodyId = toBodyId('body_imported');
  const geometry = {
    bodyId,
    name: 'Imported',
    source: 'imported-step' as const,
    mesh: {
      kind: 'mesh' as const,
      vertices: new Float32Array(),
      indices: new Uint32Array()
    },
    bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } },
    color: '#ffffff',
    faceCount: 0,
    consumed: false,
    exportableStep: true
  };
  const exact = {
    ...initial.derived,
    bodyRepresentations: { [bodyId]: { ...geometry, volume: 1 } }
  };
  const pending = {
    ...initial.derived,
    bodyRepresentations: {
      [bodyId]: {
        ...geometry,
        analysis: 'pending' as const,
        volumeEstimate: 0.9
      }
    }
  };
  const { result } = renderHook(() =>
    useGeometryWorker({
      manager: () => manager,
      onDerived: (value) => manager.commitDerivedState(value),
      onError: vi.fn()
    })
  );
  const worker = FakeWorker.instances[0]!;
  const sender = new ProjectionSender('retained-worker');
  const envelope = {
    type: 'projection-delta' as const,
    projectId: initial.projectId,
    version: initial.version
  };
  act(() => {
    result.current.sync(initial);
    worker.emit({
      ...envelope,
      packet: sender.encode(initial.projectId, pending)
    });
    worker.emit({
      type: 'state',
      phase: 'ready',
      projectId: initial.projectId,
      version: initial.version,
      stale: false
    });
  });
  const completion = {
    ...envelope,
    analysisCompletion: true as const,
    packet: sender.encode(initial.projectId, exact)
  };
  const edited = {
    ...manager.document,
    version: initial.version + 1,
    drawings: { sheets: [] }
  };
  act(() => {
    expect(result.current.retainReadyGeometry(edited)).toBe(true);
    manager.document = edited;
    result.current.sync(edited);
    worker.emit(completion);
  });
  expect(manager.document.version).toBe(edited.version);
  expect(manager.document.derived.bodyRepresentations[bodyId]).toMatchObject({
    volume: 1
  });
  expect(result.current.isReadyFor(manager.document)).toBe(true);
  expect(worker.postMessage).toHaveBeenCalledWith({
    type: 'live-content',
    projectId: edited.projectId,
    contentKey: geometryContentKey(edited),
    version: edited.version
  });
});

it('keeps the delta base of an off-version analysis completion without adopting it', () => {
  installWorker();
  const initial = createProjectDocument('Analysis stream', toUserId('user'));
  const manager = new CommandManager(initial);
  const onDerived = vi.fn();
  const { result } = renderHook(() =>
    useGeometryWorker({ manager: () => manager, onDerived, onError: vi.fn() })
  );
  const worker = FakeWorker.instances[0]!;
  const sender = new ProjectionSender('analysis-worker');
  const emit = (
    version: number,
    packet: ReturnType<ProjectionSender['encode']>,
    analysisCompletion?: true
  ) =>
    worker.emit({
      type: 'projection-delta',
      projectId: initial.projectId,
      version,
      packet,
      analysisCompletion
    });
  act(() => {
    result.current.sync(initial);
    emit(initial.version, sender.encode(initial.projectId, initial.derived));
  });
  const oldAnalysis = { ...initial.derived, warnings: ['Old analysis'] };
  const onTheWire = sender.encode(initial.projectId, oldAnalysis);
  const edited = addPrimitiveFeature(initial, {
    name: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 1, height: 2, depth: 3 }
  });
  const editedProjection = { ...edited.derived, warnings: ['Edited geometry'] };
  const next = sender.encode(edited.projectId, editedProjection);
  expect(next.base).toBe(onTheWire.publication);
  act(() => {
    manager.document = edited;
    result.current.sync(edited);
    emit(initial.version, onTheWire, true);
    emit(edited.version, next);
  });
  expect(worker.postMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: 'sync', forceFull: true })
  );
  expect(onDerived).toHaveBeenCalledTimes(2);
  expect(onDerived).toHaveBeenLastCalledWith(editedProjection);
});

it('requalifies live solved neighbors only after no-rebuild geometry equality and keeps old derived immutable', () => {
  installWorker();
  const initial = createProjectDocument('Solved neighbors', toUserId('user'));
  const manager = new CommandManager(initial);
  const derived = {
    ...initial.derived,
    sketchGeometry: {
      projectId: initial.projectId,
      documentVersion: initial.version,
      objects: {
        ent_line: { objectKind: 'line' as const, x1: 0, y1: 0, x2: 32, y2: 0 }
      }
    }
  };
  const { result } = renderHook(() =>
    useGeometryWorker({
      manager: () => manager,
      onDerived: (value) => {
        manager.commitDerivedState(value);
      },
      onError: vi.fn()
    })
  );
  const worker = FakeWorker.instances[0]!;
  act(() => {
    result.current.sync(initial);
    worker.emit({
      type: 'sync',
      ok: true,
      projectId: initial.projectId,
      version: initial.version,
      derived
    });
    worker.emit({
      type: 'state',
      phase: 'ready',
      projectId: initial.projectId,
      version: initial.version,
      stale: false
    });
  });
  const completed = manager.document;
  const oldDerived = completed.derived;
  const target = {
    ...completed,
    version: completed.version + 1,
    drawings: { sheets: [] },
    referenceImages: { images: [] }
  };
  const canonicalNodes = target.nodes;
  act(() => {
    expect(result.current.retainReadyGeometry(target)).toBe(true);
    manager.document = target;
  });
  expect(target.derived).not.toBe(oldDerived);
  expect(target.derived.bodyRepresentations).toBe(
    oldDerived.bodyRepresentations
  );
  expect(target.derived.sketchGeometry?.documentVersion).toBe(target.version);
  expect(
    Object.getOwnPropertyDescriptor(target.derived, 'sketchGeometry')
      ?.enumerable
  ).toBe(false);
  expect(completed.derived).toBe(oldDerived);
  expect(oldDerived.sketchGeometry?.documentVersion).toBe(completed.version);
  expect(target.nodes).toBe(canonicalNodes);
  expect(structuredClone(target).derived.sketchGeometry).toBeUndefined();
  const changed = {
    ...target,
    version: target.version + 1,
    units: 'cm' as const
  };
  const changedDerived = changed.derived;
  act(() => {
    expect(result.current.retainReadyGeometry(changed)).toBe(false);
  });
  expect(changed.derived).toBe(changedDerived);
  expect(changed.derived.sketchGeometry?.documentVersion).toBe(target.version);
  act(() => result.current.invalidate());
  expect(
    result.current.retainReadyGeometry({
      ...target,
      version: target.version + 1
    })
  ).toBe(false);
});

describe('adopting a validated edit result as the live result', () => {
  /**
   * A two-box union shown with a lineage demand, then a validated edit that
   * appends a third box. Returns what each case needs to commit it.
   */
  function validatedEdit() {
    installWorker();
    let base = createProjectDocument('Adopted edit', toUserId('user'));
    for (const name of ['A', 'B'])
      base = addPrimitiveFeature(base, {
        name,
        primitiveKind: 'box',
        dimensions: { width: 10, height: 8, depth: 6 }
      });
    base = booleanBodies(base, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [...base.bodyOrder]
    }).document;
    const demand = [base.bodyOrder.at(-1)!];
    const manager = { document: base } as CommandManager;
    const host = {
      manager: () => manager,
      onDerived: vi.fn(),
      onError: vi.fn()
    };
    const { result } = renderHook(() => useGeometryWorker(host));
    const worker = FakeWorker.instances[0]!;
    const finishLive = () =>
      act(() => {
        worker.emit({
          type: 'sync',
          ok: true,
          projectId: base.projectId,
          version: base.version,
          derived: base.derived
        });
        worker.emit({
          type: 'state',
          phase: 'ready',
          projectId: base.projectId,
          version: base.version,
          stale: false
        });
      });
    act(() => result.current.sync(base, demand));
    const candidate = addPrimitiveFeature(base, {
      name: 'C',
      primitiveKind: 'box',
      dimensions: { width: 4, height: 4, depth: 4 }
    });
    // The commit appends its revision: bookkeeping the rebuild never reads.
    const committed = {
      ...candidate,
      version: candidate.version + 1,
      revisions: [...candidate.revisions]
    };
    const validate = async (
      options: {
        lineageDemand?: readonly (typeof demand)[number][];
        transient?: boolean;
        derived?: typeof candidate.derived;
      } = {}
    ) => {
      const derived = options.derived ?? {
        ...candidate.derived,
        warnings: []
      };
      const pending = result.current.syncOnce(
        candidate,
        undefined,
        'lineageDemand' in options
          ? options.lineageDemand
          : result.current.liveLineageDemand(),
        { proposeCarry: true }
      );
      const request = worker.postMessage.mock.calls.at(-1)![0] as {
        requestId: string;
      };
      act(() =>
        worker.emit({
          type: 'sync',
          ok: true,
          requestId: request.requestId,
          projectId: candidate.projectId,
          version: candidate.version,
          ...(options.transient ? { transient: true } : {}),
          derived
        })
      );
      return pending;
    };
    return {
      base,
      committed,
      demand,
      host,
      manager,
      result,
      worker,
      finishLive,
      validate
    };
  }

  it('answers the commit broadcast with the validation result instead of rebuilding it', async () => {
    const edit = validatedEdit();
    edit.finishLive();
    expect(edit.result.current.liveLineageDemand()).toEqual(edit.demand);
    const derived = await edit.validate();
    const posted = edit.worker.postMessage.mock.calls.length;
    act(() => {
      edit.manager.document = edit.committed;
      expect(
        edit.result.current.adoptValidatedResult(edit.committed, derived)
      ).toBe(true);
    });
    // Delivered exactly as a broadcast reply would be.
    expect(edit.host.onDerived).toHaveBeenLastCalledWith(derived);
    expect(edit.result.current.isReadyFor(edit.committed)).toBe(true);
    // No broadcast follows, so the worker is told what is live: only a
    // draft display of this content may still be refined.
    expect(edit.worker.postMessage).toHaveBeenCalledTimes(posted + 1);
    expect(edit.worker.postMessage).toHaveBeenLastCalledWith({
      type: 'live-content',
      requestId: expect.any(String) as string,
      projectId: edit.committed.projectId,
      contentKey: geometryContentKey(edit.committed)
    });
    // The commit's own sync finds the result already live: nothing is posted.
    act(() => edit.result.current.sync(edit.committed, edit.demand));
    expect(edit.worker.postMessage).toHaveBeenCalledTimes(posted + 1);
    // A wider demand still asks the worker for its lineage.
    act(() =>
      edit.result.current.sync(edit.committed, [
        ...edit.demand,
        edit.base.bodyOrder[0]!
      ])
    );
    expect(edit.worker.postMessage).toHaveBeenCalledTimes(posted + 2);
  });

  /** A one-body result; `draft` marks the released edit's display mesh. */
  function releasedResult(
    edit: ReturnType<typeof validatedEdit>,
    scale: number,
    draft: boolean
  ) {
    const bodyId = edit.committed.bodyOrder.at(-1)!;
    return {
      ...edit.committed.derived,
      warnings: [],
      bodyRepresentations: {
        [bodyId]: {
          bodyId,
          name: 'C',
          source: 'primitive' as const,
          mesh: {
            kind: 'mesh' as const,
            vertices: new Float32Array([0, 0, 0, scale, 0, 0, 0, scale, 0]),
            indices: new Uint32Array([0, 1, 2])
          },
          faceCount: 1,
          color: '#ffffff',
          exportableStep: true,
          consumed: false,
          volume: 64,
          bbox: { min: { x: 0, y: 0, z: 0 }, max: { x: 4, y: 4, z: 4 } },
          ...(draft ? { displayQuality: 'draft' as const } : {})
        }
      }
    };
  }

  it('replaces a live draft display with its full-quality refinement', async () => {
    const edit = validatedEdit();
    edit.finishLive();
    const draft = await edit.validate({
      derived: releasedResult(edit, 1, true)
    });
    act(() => {
      edit.manager.document = edit.committed;
      expect(
        edit.result.current.adoptValidatedResult(edit.committed, draft)
      ).toBe(true);
    });
    // What the host's commitDerivedState made live.
    edit.manager.document = { ...edit.committed, derived: draft };
    const refined = releasedResult(edit, 2, false);
    const delivered = edit.host.onDerived.mock.calls.length;
    const refine = (projectId = edit.committed.projectId) =>
      act(() =>
        edit.worker.emit({
          type: 'display-refined',
          projectId,
          version: edit.committed.version,
          contentKey: geometryContentKey(edit.committed),
          derived: refined
        })
      );
    // Another project's refinement is never shown.
    refine('project_other' as typeof edit.committed.projectId);
    expect(edit.host.onDerived).toHaveBeenCalledTimes(delivered);
    refine();
    expect(edit.host.onDerived).toHaveBeenCalledTimes(delivered + 1);
    const shown = edit.host.onDerived.mock.calls.at(-1)![0] as typeof refined;
    expect(shown.bodyRepresentations).toEqual(refined.bodyRepresentations);
    expect(edit.result.current.isReadyFor(edit.committed)).toBe(true);
    // Once full quality is live, a repeat changes nothing.
    edit.manager.document = { ...edit.committed, derived: shown };
    refine();
    expect(edit.host.onDerived).toHaveBeenCalledTimes(delivered + 1);
  });

  it('adopts a refinement that arrived before its draft became live', async () => {
    const edit = validatedEdit();
    edit.finishLive();
    const draft = await edit.validate({
      derived: releasedResult(edit, 1, true)
    });
    const refined = releasedResult(edit, 2, false);
    const delivered = edit.host.onDerived.mock.calls.length;
    act(() =>
      edit.worker.emit({
        type: 'display-refined',
        projectId: edit.committed.projectId,
        version: edit.committed.version,
        contentKey: geometryContentKey(edit.committed),
        derived: refined
      })
    );
    // The base on screen is not a draft: nothing is replaced yet.
    expect(edit.host.onDerived).toHaveBeenCalledTimes(delivered);
    act(() => {
      edit.manager.document = edit.committed;
      expect(
        edit.result.current.adoptValidatedResult(edit.committed, draft)
      ).toBe(true);
    });
    const shown = edit.host.onDerived.mock.calls.at(-1)![0] as typeof refined;
    expect(shown.bodyRepresentations).toEqual(refined.bodyRepresentations);
  });

  it.each([
    ['was validated with full lineage, not the live demand', 'eager'],
    ['proposed carrying a later selection', 'carry'],
    ['waited on a font or source', 'transient'],
    ['was committed with different geometry content', 'content'],
    ['arrives while the live broadcast is still running', 'running'],
    ['came from somewhere other than a validation sync', 'foreign'],
    ['is for a document the commit already moved past', 'moved']
  ] as const)(
    'rebuilds normally when the result %s',
    async (_label, reason) => {
      const edit = validatedEdit();
      if (reason !== 'running') edit.finishLive();
      const derived =
        reason === 'foreign'
          ? { ...edit.committed.derived, warnings: [] }
          : await edit.validate(
              reason === 'eager'
                ? { lineageDemand: undefined }
                : reason === 'transient'
                  ? { transient: true }
                  : reason === 'carry'
                    ? {
                        derived: {
                          ...edit.committed.derived,
                          warnings: [],
                          edgeHashRepairs: [
                            {
                              featureId: edit.committed.featureOrder[0]!,
                              index: 0,
                              hash: 7
                            }
                          ] as unknown as NonNullable<
                            typeof edit.committed.derived.edgeHashRepairs
                          >
                        }
                      }
                    : {}
            );
      const committed =
        reason === 'content'
          ? { ...edit.committed, name: 'Renamed while validating' }
          : edit.committed;
      const posted = edit.worker.postMessage.mock.calls.length;
      const delivered = edit.host.onDerived.mock.calls.length;
      act(() => {
        // A normalization written by the commit (a projection write-back)
        // already replaced the committed document.
        edit.manager.document =
          reason === 'moved'
            ? { ...committed, version: committed.version + 1 }
            : committed;
        expect(
          edit.result.current.adoptValidatedResult(committed, derived)
        ).toBe(false);
      });
      expect(edit.host.onDerived).toHaveBeenCalledTimes(delivered);
      expect(edit.result.current.isReadyFor(committed)).toBe(false);
      act(() => edit.result.current.sync(committed, edit.demand));
      expect(edit.worker.postMessage).toHaveBeenCalledTimes(posted + 1);
      expect(edit.worker.postMessage).toHaveBeenLastCalledWith(
        expect.objectContaining({ type: 'sync' })
      );
    }
  );
});
