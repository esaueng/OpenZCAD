import { afterEach, expect, it, vi } from 'vitest';
import {
  STEP_INSPECTION_WRITE_BUDGET_MS,
  inspectStepInWorker,
  inspectStepSolidsInWorker,
  startStepInspectionWorker,
  stepInspectionWritesSettled
} from './stepImportWorkerClient';
import type { StepImportInspectionResult } from '../worker/stepImportWorker';

class FakeWorker {
  static latest: FakeWorker;
  onmessage:
    ((event: MessageEvent<StepImportInspectionResult>) => void) | null = null;
  onerror: (() => void) | null = null;
  onmessageerror: (() => void) | null = null;
  terminate = vi.fn();
  postMessage = vi.fn();
  constructor() {
    FakeWorker.latest = this;
  }
}
afterEach(() => vi.unstubAllGlobals());
it('terminates inspection on cancellation and ignores a late success', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const abort = new AbortController();
  const pending = inspectStepSolidsInWorker(
    new File(['step'], 'two.step'),
    abort.signal
  );
  const rejected = expect(pending).rejects.toMatchObject({
    name: 'AbortError'
  });
  abort.abort();
  FakeWorker.latest.onmessage?.({
    data: { ok: true, solidIndices: [0, 1] }
  } as MessageEvent<StepImportInspectionResult>);
  await rejected;
  expect(FakeWorker.latest.terminate).toHaveBeenCalledTimes(1);
});
it('returns declared solid indices unchanged and releases the worker', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const pending = inspectStepSolidsInWorker(new File(['step'], 'two.step'));
  FakeWorker.latest.onmessage?.({
    data: { ok: true, solidIndices: [0, 2] }
  } as MessageEvent<StepImportInspectionResult>);
  await expect(pending).resolves.toEqual([0, 2]);
  expect(FakeWorker.latest.terminate).toHaveBeenCalledTimes(1);
});

it('returns the flat product labels alongside their accepted indices', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const pending = inspectStepInWorker(new File(['step'], 'two.step'), {
    structure: true
  });
  const inspection = {
    solidIndices: [1, 3],
    structureRefusal: 'unsupported entity MAPPED_ITEM',
    flatProductNames: ['Pin', null],
    // #2264: what the file's PMI was, for the import to name.
    semanticPmi: { datumFeatures: 2, geometricTolerances: 1, dimensions: 0 }
  };
  FakeWorker.latest.onmessage?.({
    data: { ok: true, ...inspection }
  } as MessageEvent<StepImportInspectionResult>);
  await expect(pending).resolves.toEqual(inspection);
});

it('terminates a synchronous worker at the wall-clock deadline', async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('Worker', FakeWorker);
    const pending = inspectStepSolidsInWorker(new File(['step'], 'model.step'));
    const rejected = expect(pending).rejects.toThrow(/120 second/);
    await vi.advanceTimersByTimeAsync(120_000);
    await rejected;
    expect(FakeWorker.latest.terminate).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('names the stored source so the worker can keep its translation (W01)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const file = new File(['step'], 'two.step');
  const source = { checksumSha256: 'c'.repeat(64), logicalBytes: 4 };
  const pending = inspectStepSolidsInWorker(file, undefined, source);
  expect(FakeWorker.latest.postMessage).toHaveBeenCalledWith({
    file,
    structure: false,
    source
  });
  FakeWorker.latest.onmessage?.({
    data: { ok: true, solidIndices: [0] }
  } as MessageEvent<StepImportInspectionResult>);
  await expect(pending).resolves.toEqual([0]);
  FakeWorker.latest.onmessage?.({
    data: { stored: true }
  } as unknown as MessageEvent<StepImportInspectionResult>);
  // Without a stored source (an embedded import) nothing is named.
  void inspectStepSolidsInWorker(file);
  expect(FakeWorker.latest.postMessage).toHaveBeenCalledWith({
    file,
    structure: false
  });
});

it('answers when the inspection does, and keeps the worker only to finish its translation writes (W01)', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const source = { checksumSha256: 'c'.repeat(64), logicalBytes: 4 };
  const pending = inspectStepSolidsInWorker(
    new File(['step'], 'two.step'),
    undefined,
    source
  );
  const worker = FakeWorker.latest;
  worker.onmessage?.({
    data: { ok: true, solidIndices: [0] }
  } as MessageEvent<StepImportInspectionResult>);
  // The answer does not wait for the write.
  await expect(pending).resolves.toEqual([0]);
  expect(worker.terminate).not.toHaveBeenCalled();
  let settled = false;
  const writes = stepInspectionWritesSettled().then(() => {
    settled = true;
  });
  await Promise.resolve();
  expect(settled).toBe(false);
  worker.onmessage?.({
    data: { stored: true }
  } as unknown as MessageEvent<StepImportInspectionResult>);
  await writes;
  expect(worker.terminate).toHaveBeenCalledOnce();
});

it('gives a write that never settles its own budget, outside the inspection deadline', async () => {
  vi.useFakeTimers();
  try {
    vi.stubGlobal('Worker', FakeWorker);
    const pending = inspectStepSolidsInWorker(
      new File(['step'], 'two.step'),
      undefined,
      { checksumSha256: 'c'.repeat(64), logicalBytes: 4 }
    );
    const worker = FakeWorker.latest;
    // Answered at 119 s: inside the inspection's limit, so it stands.
    await vi.advanceTimersByTimeAsync(119_000);
    worker.onmessage?.({
      data: { ok: true, solidIndices: [0, 1] }
    } as MessageEvent<StepImportInspectionResult>);
    await expect(pending).resolves.toEqual([0, 1]);
    const writes = stepInspectionWritesSettled();
    await vi.advanceTimersByTimeAsync(STEP_INSPECTION_WRITE_BUDGET_MS);
    await writes;
    expect(worker.terminate).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

class WarmFakeWorker extends FakeWorker {
  static all: WarmFakeWorker[] = [];
  constructor() {
    super();
    WarmFakeWorker.all.push(this);
  }
}

it('inspects in the worker started ahead of the file, which began loading on start', async () => {
  WarmFakeWorker.all = [];
  vi.stubGlobal('Worker', WarmFakeWorker);
  const started = startStepInspectionWorker()!;
  const early = WarmFakeWorker.all[0]!;
  // The load starts before any file exists, with no reply asked.
  expect(early.postMessage).toHaveBeenCalledWith({ warm: true });
  const file = new File(['step'], 'early.step');
  const pending = inspectStepInWorker(
    file,
    { structure: true },
    undefined,
    started
  );
  // No second worker: the request goes to the one already loading.
  expect(WarmFakeWorker.all).toHaveLength(1);
  expect(early.postMessage).toHaveBeenLastCalledWith({
    file,
    structure: true
  });
  early.onmessage?.({
    data: { ok: true, solidIndices: [0] }
  } as MessageEvent<StepImportInspectionResult>);
  await expect(pending).resolves.toEqual({ solidIndices: [0] });
  expect(early.terminate).toHaveBeenCalledOnce();
  // Taken: a later dispose cannot terminate it a second time.
  started.dispose();
  expect(early.terminate).toHaveBeenCalledOnce();
  expect(started.take()).toBeNull();
});

it('starts a fresh inspection worker when the early one failed while it waited', async () => {
  WarmFakeWorker.all = [];
  vi.stubGlobal('Worker', WarmFakeWorker);
  const started = startStepInspectionWorker()!;
  const early = WarmFakeWorker.all[0]!;
  // A chunk that never loaded: this worker would swallow the request until
  // the two-minute limit.
  early.onerror?.();
  const pending = inspectStepSolidsInWorker(
    new File(['step'], 'early.step'),
    undefined,
    undefined,
    started
  );
  expect(early.terminate).toHaveBeenCalledOnce();
  const fresh = WarmFakeWorker.all[1]!;
  expect(fresh).toBeDefined();
  fresh.onmessage?.({
    data: { ok: true, solidIndices: [2] }
  } as MessageEvent<StepImportInspectionResult>);
  await expect(pending).resolves.toEqual([2]);
});

it('terminates an early inspection worker nothing used, and one a cancel overtook', async () => {
  WarmFakeWorker.all = [];
  vi.stubGlobal('Worker', WarmFakeWorker);
  const unused = startStepInspectionWorker()!;
  unused.dispose();
  unused.dispose();
  expect(WarmFakeWorker.all[0]!.terminate).toHaveBeenCalledOnce();

  const abort = new AbortController();
  abort.abort();
  const cancelled = startStepInspectionWorker()!;
  await expect(
    inspectStepInWorker(
      new File(['step'], 'x.step'),
      { structure: true },
      abort.signal,
      cancelled
    )
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(WarmFakeWorker.all[1]!.terminate).toHaveBeenCalledOnce();
  expect(WarmFakeWorker.all).toHaveLength(2);
});

it('starts nothing ahead where no worker can be created', () => {
  vi.stubGlobal('Worker', undefined);
  expect(startStepInspectionWorker()).toBeUndefined();
});

it('replaces a failed warm module once and keeps the original deadline', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.useFakeTimers();
  try {
    const warm = startStepInspectionWorker();
    const first = FakeWorker.latest;
    const file = new File(['step'], 'part.step');
    const inspection = inspectStepInWorker(
      file,
      { structure: true },
      undefined,
      warm
    );
    const rejected = expect(inspection).rejects.toThrow(/120 second/);
    await vi.advanceTimersByTimeAsync(119_000);
    first.onmessage?.({
      data: { warmFailed: true }
    } as unknown as MessageEvent<StepImportInspectionResult>);
    const replacement = FakeWorker.latest;
    expect(first.terminate).toHaveBeenCalledOnce();
    expect(replacement).not.toBe(first);
    expect(replacement.postMessage).toHaveBeenCalledExactlyOnceWith({
      file,
      structure: true
    });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(replacement.terminate).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

it('accepts the fresh inspection after a warm-up fetch failure', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const warm = startStepInspectionWorker();
  const first = FakeWorker.latest;
  const pending = inspectStepSolidsInWorker(
    new File(['step'], 'part.step'),
    undefined,
    undefined,
    warm
  );
  first.onmessage?.({
    data: { warmFailed: true }
  } as unknown as MessageEvent<StepImportInspectionResult>);
  const fresh = FakeWorker.latest;
  expect(fresh).not.toBe(first);
  fresh.onmessage?.({
    data: { ok: true, solidIndices: [0] }
  } as MessageEvent<StepImportInspectionResult>);
  await expect(pending).resolves.toEqual([0]);
  expect(fresh.terminate).toHaveBeenCalledOnce();
});
