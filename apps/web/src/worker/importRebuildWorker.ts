import type { ProjectDocument } from '@openzcad/shared';
import type { ExactKernelAdapter } from '@openzcad/kernel-adapter/exact';

import {
  confirmExactSourceAvailable,
  resolveExactSourceBytes
} from '../lib/exactSourceResolver';
import { preloadDocumentFonts } from '../lib/textFonts';
import { solvedConfigurationRow } from '../lib/sketch/parameterResolve';
import {
  deviceStepTranslationStore,
  stepTranslationFormatOf,
  type DeviceStepTranslationStore
} from '../lib/stepTranslationStore';

export interface ImportRebuildWorkerRequest {
  type: 'rebuild';
  requestId: string;
  document: ProjectDocument;
}

export type ImportRebuildWorkerResult =
  | {
      type: 'result';
      requestId: string;
      ok: true;
      derived: ProjectDocument['derived'];
    }
  | {
      type: 'result';
      requestId: string;
      ok: false;
      error: string;
    };

/** How long a finished validation waits on its translation writes (W01). */
const VALIDATION_WRITE_BUDGET_MS = 30_000;

/**
 * One exact import validation lives for exactly one request. The main thread
 * can terminate this worker while synchronous wasm is rebuilding, releasing
 * its kernel and heap without disturbing the workspace geometry worker.
 */
self.onmessage = async (event: MessageEvent<ImportRebuildWorkerRequest>) => {
  const request = event.data;
  if (request.type !== 'rebuild') {
    return;
  }
  let exact: ExactKernelAdapter | undefined;
  let translations: DeviceStepTranslationStore | undefined;
  try {
    await preloadDocumentFonts(request.document);
    // Named exports only: handing the module namespace on keeps every
    // adapter export in this worker's chunk (the `exact` bundle budget).
    const { createExactKernelAdapter, STEP_TRANSLATION_FORMAT } =
      await import('@openzcad/kernel-adapter/exact');
    translations = deviceStepTranslationStore(
      stepTranslationFormatOf(STEP_TRANSLATION_FORMAT)
    );
    exact = await createExactKernelAdapter({
      resolveSourceBytes: resolveExactSourceBytes,
      // W01: reuse the translation the import's inspection kept, and keep
      // any this validation has to run for the geometry worker that follows.
      ...(translations
        ? {
            stepTranslations: translations,
            sourceAvailable: confirmExactSourceAvailable
          }
        : {}),
      // F06 (#2464): any build of another configuration row solves its
      // sketches; an adapter without it builds no other row.
      solveConfigurationRowSketches: solvedConfigurationRow
    });
    const result: ImportRebuildWorkerResult = {
      type: 'result',
      requestId: request.requestId,
      ok: true,
      derived: await exact.syncDocument(request.document)
    };
    // The main thread terminates this worker on the result: a translation
    // still being written would be lost to the geometry worker. Bounded, so
    // a stalled write delays the verdict, never withholds it.
    if (translations) {
      let budget: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        translations.settled(),
        new Promise<void>((resolve) => {
          budget = setTimeout(resolve, VALIDATION_WRITE_BUDGET_MS);
        })
      ]);
      clearTimeout(budget);
    }
    self.postMessage(result);
  } catch (error) {
    const result: ImportRebuildWorkerResult = {
      type: 'result',
      requestId: request.requestId,
      ok: false,
      error:
        error instanceof Error ? error.message : 'Exact import rebuild failed.'
    };
    self.postMessage(result);
  } finally {
    exact?.dispose();
  }
};

export {};
