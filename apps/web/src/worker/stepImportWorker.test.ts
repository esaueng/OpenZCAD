import { afterEach, expect, it, vi } from 'vitest';
import type {
  StepImportInspectionRequest,
  StepImportInspectionWarm
} from './stepImportWorker';

const { loads, discoverStepLayout } = vi.hoisted(() => ({
  loads: { count: 0 },
  discoverStepLayout: vi.fn()
}));
/** Each test's own adapter mock, counted when the worker first imports it. */
function mockAdapter() {
  vi.doMock('@openzcad/kernel-adapter/exact', () => {
    // Evaluated when the worker imports the adapter, which loads the exact
    // kernel: what a warm worker starts before its file exists.
    loads.count += 1;
    return { discoverStepLayout, STEP_TRANSLATION_FORMAT: 'test' };
  });
}

function workerScope() {
  const scope = {
    postMessage: vi.fn(),
    onmessage: async (_event: {
      data: StepImportInspectionRequest | StepImportInspectionWarm;
    }) => {}
  };
  vi.stubGlobal('self', scope);
  return scope;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('@openzcad/kernel-adapter/exact');
  vi.resetModules();
  vi.clearAllMocks();
  loads.count = 0;
});

it('loads the adapter on a warm message, answers nothing, and inspects with that load', async () => {
  const scope = workerScope();
  mockAdapter();
  await import('./stepImportWorker');
  expect(loads.count).toBe(0);
  await scope.onmessage({ data: { warm: true } });
  await vi.waitFor(() => expect(loads.count).toBe(1));
  expect(scope.postMessage).not.toHaveBeenCalled();

  discoverStepLayout.mockResolvedValue({ solidIndices: [0] });
  await scope.onmessage({
    data: { file: new File(['step'], 'part.step'), structure: false }
  });
  expect(loads.count).toBe(1);
  expect(discoverStepLayout).toHaveBeenCalledOnce();
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({
    ok: true,
    solidIndices: [0]
  });
});

it('still loads the adapter for a request no warm message preceded', async () => {
  const scope = workerScope();
  mockAdapter();
  await import('./stepImportWorker');
  discoverStepLayout.mockResolvedValue({ solidIndices: [1] });
  await scope.onmessage({
    data: { file: new File(['step'], 'part.step'), structure: false }
  });
  expect(loads.count).toBe(1);
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({
    ok: true,
    solidIndices: [1]
  });
});

it('signals a failed warm evaluation so the host can retry in a fresh realm', async () => {
  const scope = workerScope();
  vi.doMock('@openzcad/kernel-adapter/exact', () => {
    throw new Error('WASM fetch failed');
  });
  await import('./stepImportWorker');
  await scope.onmessage({ data: { warm: true } });
  await scope.onmessage({
    data: { file: new File(['step'], 'part.step'), structure: false }
  });
  expect(scope.postMessage).toHaveBeenCalledExactlyOnceWith({
    warmFailed: true
  });
});
