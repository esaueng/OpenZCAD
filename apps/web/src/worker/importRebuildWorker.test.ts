import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { ExactKernelAdapterOptions } from '@openzcad/kernel-adapter/exact';

import type * as StepTranslationStoreModuleNamespace from '../lib/stepTranslationStore';
import type {
  ImportRebuildWorkerRequest,
  ImportRebuildWorkerResult
} from './importRebuildWorker';

type StepTranslationStoreModule = typeof StepTranslationStoreModuleNamespace;

interface FakeWorkerScope {
  postMessage: ReturnType<
    typeof vi.fn<(result: ImportRebuildWorkerResult) => void>
  >;
  onmessage: ((event: MessageEvent<ImportRebuildWorkerRequest>) => void) | null;
}

beforeEach(() => {
  vi.resetModules();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('disposable exact import rebuild worker', () => {
  it('publishes only the derived state produced by the exact kernel', async () => {
    const scope: FakeWorkerScope = {
      postMessage: vi.fn(),
      onmessage: null
    };
    const document = createProjectDocument(
      'Exact import',
      toUserId('user_exact_import')
    );
    const derived = {
      bodyRepresentations: {},
      exportableBodyIds: [],
      warnings: ['exact-kernel-verdict'],
      updatedAt: document.derived.updatedAt
    };
    const syncDocument = vi.fn(async () => derived);
    const dispose = vi.fn();
    const createExactKernelAdapter = vi.fn(
      async (_options: ExactKernelAdapterOptions) => ({
        syncDocument,
        dispose
      })
    );
    const preloadDocumentFonts = vi.fn(async () => undefined);
    vi.stubGlobal('self', scope);
    vi.doMock('@openzcad/kernel-adapter/exact', () => ({
      createExactKernelAdapter,
      // The worker reads this export by name; with no format it keeps no
      // device translation store.
      STEP_TRANSLATION_FORMAT: undefined
    }));
    vi.doMock('../lib/textFonts', () => ({ preloadDocumentFonts }));
    await import('./importRebuildWorker');

    scope.onmessage?.({
      data: { type: 'rebuild', requestId: 'rebuild-1', document }
    } as MessageEvent<ImportRebuildWorkerRequest>);

    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'result',
        requestId: 'rebuild-1',
        ok: true,
        derived
      })
    );
    expect(preloadDocumentFonts).toHaveBeenCalledWith(document);
    expect(syncDocument).toHaveBeenCalledWith(document);
    expect(createExactKernelAdapter).toHaveBeenCalledOnce();
    expect(
      typeof createExactKernelAdapter.mock.calls[0]![0].resolveSourceBytes
    ).toBe('function');
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('reuses the device translation store and finishes its writes before answering (W01)', async () => {
    const scope: FakeWorkerScope = {
      postMessage: vi.fn(),
      onmessage: null
    };
    const document = createProjectDocument(
      'Exact import',
      toUserId('user_exact_import')
    );
    const derived = {
      bodyRepresentations: {},
      exportableBodyIds: [],
      warnings: [],
      updatedAt: document.derived.updatedAt
    };
    let releaseWrites: () => void = () => undefined;
    const store = {
      load: vi.fn(async () => undefined),
      save: vi.fn(async () => undefined),
      discard: vi.fn(async () => undefined),
      settled: vi.fn(
        () =>
          new Promise<void>((resolve) => {
            releaseWrites = resolve;
          })
      )
    };
    const deviceStepTranslationStore = vi.fn(() => store);
    const createExactKernelAdapter = vi.fn(
      async (_options: ExactKernelAdapterOptions) => ({
        syncDocument: vi.fn(async () => derived),
        dispose: vi.fn()
      })
    );
    vi.stubGlobal('self', scope);
    vi.doMock('@openzcad/kernel-adapter/exact', () => ({
      createExactKernelAdapter,
      STEP_TRANSLATION_FORMAT: 'step-translation/test'
    }));
    vi.doMock('../lib/textFonts', () => ({
      preloadDocumentFonts: vi.fn(async () => undefined)
    }));
    vi.doMock('../lib/stepTranslationStore', async (importOriginal) => ({
      ...(await importOriginal<StepTranslationStoreModule>()),
      deviceStepTranslationStore
    }));
    await import('./importRebuildWorker');

    scope.onmessage?.({
      data: { type: 'rebuild', requestId: 'rebuild-2', document }
    } as MessageEvent<ImportRebuildWorkerRequest>);

    await vi.waitFor(() => expect(store.settled).toHaveBeenCalledOnce());
    expect(deviceStepTranslationStore).toHaveBeenCalledWith(
      'step-translation/test'
    );
    expect(createExactKernelAdapter.mock.calls[0]![0].stepTranslations).toBe(
      store
    );
    // A stored translation stands in only for a source the resolver would
    // serve (finding: a warm cache must not outrank source access).
    const { confirmExactSourceAvailable } =
      await import('../lib/exactSourceResolver');
    expect(createExactKernelAdapter.mock.calls[0]![0].sourceAvailable).toBe(
      confirmExactSourceAvailable
    );
    // The main thread terminates the worker on the result: a write still
    // in flight would be lost, so nothing is posted until it settles.
    expect(scope.postMessage).not.toHaveBeenCalled();
    releaseWrites();
    await vi.waitFor(() =>
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'result',
        requestId: 'rebuild-2',
        ok: true,
        derived
      })
    );
  });
  it('answers after a bounded wait when a translation write never settles (W01)', async () => {
    vi.useFakeTimers();
    try {
      const scope: FakeWorkerScope = { postMessage: vi.fn(), onmessage: null };
      const document = createProjectDocument(
        'Exact import',
        toUserId('user_exact_import')
      );
      const derived = {
        bodyRepresentations: {},
        exportableBodyIds: [],
        warnings: [],
        updatedAt: document.derived.updatedAt
      };
      const store = {
        load: vi.fn(async () => undefined),
        save: vi.fn(async () => undefined),
        discard: vi.fn(async () => undefined),
        settled: vi.fn(() => new Promise<void>(() => undefined))
      };
      vi.stubGlobal('self', scope);
      vi.doMock('@openzcad/kernel-adapter/exact', () => ({
        createExactKernelAdapter: vi.fn(async () => ({
          syncDocument: vi.fn(async () => derived),
          dispose: vi.fn()
        })),
        STEP_TRANSLATION_FORMAT: 'step-translation/test'
      }));
      vi.doMock('../lib/textFonts', () => ({
        preloadDocumentFonts: vi.fn(async () => undefined)
      }));
      vi.doMock('../lib/stepTranslationStore', async (importOriginal) => ({
        ...(await importOriginal<StepTranslationStoreModule>()),
        deviceStepTranslationStore: vi.fn(() => store)
      }));
      await import('./importRebuildWorker');
      scope.onmessage?.({
        data: { type: 'rebuild', requestId: 'rebuild-3', document }
      } as MessageEvent<ImportRebuildWorkerRequest>);
      await vi.waitFor(() => expect(store.settled).toHaveBeenCalledOnce());
      expect(scope.postMessage).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(scope.postMessage).toHaveBeenCalledWith({
        type: 'result',
        requestId: 'rebuild-3',
        ok: true,
        derived
      });
    } finally {
      vi.useRealTimers();
    }
  });
});
