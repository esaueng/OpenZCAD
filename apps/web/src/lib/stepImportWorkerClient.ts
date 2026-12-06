import { observeWorker } from './diagnosticSignal';
import type { StepStructure } from '@openzcad/kernel-adapter/exact';
import type { StepSemanticPmi } from '@openzcad/io-step';
import type {
  StepImportInspectionResult,
  StepImportInspectionStored
} from '../worker/stepImportWorker';
import { describeWorkerFailure } from './workerFailure';

/** What an inspection found: the accepted solids and, if read, the structure. */
export interface StepInspection {
  solidIndices: number[];
  structure?: StepStructure;
  structureRefusal?: string;
  flatProductNames?: (string | null)[];
  /** #2264: the semantic PMI the file declares, which no import carries. */
  semanticPmi?: StepSemanticPmi;
}

/**
 * W01: the stored source an inspection reads, so its translation is kept on
 * this device for the rebuilds that follow (`stepTranslationStore.ts`).
 */
export interface StepInspectionSource {
  checksumSha256: string;
  logicalBytes: number;
}

/**
 * How long an inspection worker may go on keeping its translation after it
 * answered (W01). Outside the inspection's own time limit: a slow or failed
 * write costs the next rebuild a translation, never the import.
 */
export const STEP_INSPECTION_WRITE_BUDGET_MS = 30_000;

/** Inspection workers still keeping a translation, each until it settles. */
const pendingWrites = new Set<Promise<void>>();

function holdForWrites(worker: Worker): void {
  const held = new Promise<void>((resolve) => {
    const release = () => {
      clearTimeout(budget);
      worker.terminate();
      resolve();
    };
    const budget = setTimeout(release, STEP_INSPECTION_WRITE_BUDGET_MS);
    worker.onmessage = (event: MessageEvent<StepImportInspectionStored>) => {
      if (event.data?.stored) release();
    };
    worker.onerror = release;
    worker.onmessageerror = release;
  });
  pendingWrites.add(held);
  void held.finally(() => pendingWrites.delete(held));
}

/**
 * Resolves once every inspection's translation writes have settled or used
 * up their budget, so the validation rebuild that follows finds the entry
 * when it can. Never rejects.
 */
export async function stepInspectionWritesSettled(): Promise<void> {
  while (pendingWrites.size > 0) {
    await Promise.all([...pendingWrites]);
  }
}

/** The accepted solids, by the flat reader every guided import uses. */
export async function inspectStepSolidsInWorker(
  file: File,
  signal?: AbortSignal,
  source?: StepInspectionSource
): Promise<number[]> {
  return (
    await inspectStepInWorker(
      file,
      { structure: false, ...(source ? { source } : {}) },
      signal
    )
  ).solidIndices;
}

/** A disposable worker makes even a synchronous WASM parse cancellable. */
export function inspectStepInWorker(
  file: File,
  options: { structure: boolean; source?: StepInspectionSource },
  signal?: AbortSignal
): Promise<StepInspection> {
  const cancelled = () =>
    new DOMException('STEP inspection was cancelled.', 'AbortError');
  if (signal?.aborted) return Promise.reject(cancelled());
  const worker = observeWorker(
    new Worker(new URL('../worker/stepImportWorker.ts', import.meta.url), {
      type: 'module'
    })
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void, keepForWrites = false) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      if (keepForWrites) holdForWrites(worker);
      else worker.terminate();
      callback();
    };
    const deadline = setTimeout(
      () =>
        finish(() =>
          reject(
            new Error('STEP inspection exceeded the 120 second time limit.')
          )
        ),
      120_000
    );
    const onAbort = () => finish(() => reject(cancelled()));
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onerror = () =>
      finish(() => {
        void describeWorkerFailure('STEP inspection worker crashed.').then(
          ({ message }) => reject(new Error(message))
        );
      });
    worker.onmessageerror = () =>
      finish(() =>
        reject(new Error('STEP inspection returned unreadable data.'))
      );
    worker.onmessage = (event: MessageEvent<StepImportInspectionResult>) => {
      const result = event.data;
      // An answered inspection that may be keeping its translation stays
      // alive for that, outside the time limit above.
      finish(
        () => {
          if (result.ok)
            resolve({
              solidIndices: result.solidIndices,
              ...(result.structure ? { structure: result.structure } : {}),
              ...(result.structureRefusal !== undefined
                ? { structureRefusal: result.structureRefusal }
                : {}),
              ...(result.semanticPmi
                ? { semanticPmi: result.semanticPmi }
                : {}),
              ...(result.flatProductNames
                ? { flatProductNames: result.flatProductNames }
                : {})
            });
          else
            void describeWorkerFailure(result.error).then(({ message }) =>
              reject(new Error(message))
            );
        },
        result.ok && options.source !== undefined
      );
    };
    try {
      worker.postMessage({
        file,
        structure: options.structure,
        ...(options.source
          ? {
              source: {
                checksumSha256: options.source.checksumSha256,
                logicalBytes: options.source.logicalBytes
              }
            }
          : {})
      });
    } catch (error) {
      finish(() =>
        reject(error instanceof Error ? error : new Error(String(error)))
      );
    }
  });
}
