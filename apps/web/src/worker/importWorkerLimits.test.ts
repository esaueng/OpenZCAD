import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAX_STEP_IMPORT_BODIES } from '@openzcad/shared';
import type { IgesConversionRequest } from './igesImportWorker';
import type { StepImportInspectionRequest } from './stepImportWorker';

const { igesAsStep, discoverStepLayout } = vi.hoisted(() => ({
  igesAsStep: vi.fn(),
  discoverStepLayout: vi.fn()
}));
vi.mock('@openzcad/kernel-adapter/exact', () => ({
  createExactKernelAdapter: () => ({ igesAsStep, dispose() {} }),
  discoverStepLayout,
  STEP_TRANSLATION_FORMAT: 'test'
}));

function workerScope<Request>() {
  const scope = {
    postMessage:
      vi.fn<
        (
          result: { ok: boolean; error?: string },
          options?: StructuredSerializeOptions
        ) => void
      >(),
    onmessage: async (_event: { data: Request }) => {}
  };
  vi.stubGlobal('self', scope);
  return scope;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.clearAllMocks();
});

describe('import worker resource limits', () => {
  it('refuses oversized output before IGES conversion transfers it', async () => {
    const scope = workerScope<IgesConversionRequest>();
    await import('./igesImportWorker');
    igesAsStep.mockResolvedValue(new Uint8Array(5));
    const file = new File(['iges'], 'source.igs');
    await scope.onmessage({ data: { file, maxBytes: 4 } });
    expect(igesAsStep).toHaveBeenCalledWith(expect.any(ArrayBuffer), 4);
    expect(scope.postMessage).toHaveBeenCalledTimes(1);
    expect(scope.postMessage.mock.calls[0]?.[0].ok).toBe(false);
    expect(scope.postMessage.mock.calls[0]?.[0].error).toContain(
      'Translated STEP'
    );
  });

  it('refuses over-budget STEP bodies before sending inspection data', async () => {
    const scope = workerScope<StepImportInspectionRequest>();
    await import('./stepImportWorker');
    discoverStepLayout.mockResolvedValue({
      solidIndices: Array.from(
        { length: MAX_STEP_IMPORT_BODIES + 1 },
        (_, i) => i
      )
    });
    const file = new File(['step'], 'source.step');
    await scope.onmessage({ data: { file, structure: true } });
    expect(scope.postMessage).toHaveBeenCalledTimes(1);
    expect(scope.postMessage.mock.calls[0]?.[0].ok).toBe(false);
    expect(scope.postMessage.mock.calls[0]?.[0].error).toContain(
      'bodies per file'
    );
  });
});
