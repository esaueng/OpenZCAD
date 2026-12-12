import {
  assertStepImportBodyBudget,
  MAX_SOURCE_IMPORT_BYTES
} from '@openzcad/shared';
import type { StepStructure } from '@openzcad/kernel-adapter/exact';
import {
  flatStepProductNames,
  mayHoldStepSemanticPmi,
  stepSemanticPmi,
  type StepSemanticPmi
} from '@openzcad/io-step';

import {
  deviceStepTranslationStore,
  stepTranslationFormatOf
} from '../lib/stepTranslationStore';

export type StepImportInspectionResult =
  | {
      ok: true;
      solidIndices: number[];
      /** I02: present when the indices number the structure reader's solids. */
      structure?: StepStructure;
      /** I02: why the structure reader refused, when the flat one stood in. */
      structureRefusal?: string;
      /** Product names paired with solidIndices, only for a flat fallback. */
      flatProductNames?: (string | null)[];
      /** #2264: the semantic PMI the file declares and the import leaves out. */
      semanticPmi?: StepSemanticPmi;
    }
  | { ok: false; error: string };

/** What the import asks: the file, and whether to read its product structure. */
/** Sent after an ok result once its translation writes have settled. */
export interface StepImportInspectionStored {
  stored: true;
}

export interface StepImportInspectionRequest {
  file: File;
  structure: boolean;
  /**
   * W01: the stored source's checksum and length. With it, the translation
   * this inspection runs is kept on this device for the validation and
   * geometry rebuilds that follow, and one already kept is reused.
   */
  source?: { checksumSha256: string; logicalBytes: number };
}

/** Sent by a host that started this worker before its file was ready. */
export interface StepImportInspectionWarm {
  warm: true;
}

async function importExact() {
  // Named exports only: handing the module namespace on keeps every
  // adapter export in this worker's chunk (the `exact` bundle budget).
  const { discoverStepLayout, STEP_TRANSLATION_FORMAT } =
    await import('@openzcad/kernel-adapter/exact');
  return { discoverStepLayout, STEP_TRANSLATION_FORMAT };
}

let exactLoading: ReturnType<typeof importExact> | undefined;

/**
 * The adapter and its exact kernel, loaded once per worker. A host that
 * creates this worker while it still hashes and stores the file asks for the
 * load up front (`StepImportInspectionWarm`), so it overlaps that work rather
 * than following it. A failed load is forgotten: the request tries again and
 * reports its own failure, as before.
 */
function loadExact(): ReturnType<typeof importExact> {
  if (!exactLoading) {
    const loading = importExact();
    exactLoading = loading;
    loading.catch(() => {
      if (exactLoading === loading) exactLoading = undefined;
    });
  }
  return exactLoading;
}

/** Discover actual accepted solids off the UI thread, using the rebuild's reader. */
self.onmessage = async (
  event: MessageEvent<
    File | StepImportInspectionRequest | StepImportInspectionWarm
  >
) => {
  if (!(event.data instanceof File) && 'warm' in event.data) {
    // No reply: the request that follows awaits this same load.
    void loadExact().catch(() => undefined);
    return;
  }
  const request =
    event.data instanceof File
      ? { file: event.data, structure: false }
      : event.data;
  try {
    if (request.file.size > MAX_SOURCE_IMPORT_BYTES)
      throw new Error('STEP source exceeds the import size limit.');
    const { discoverStepLayout, STEP_TRANSLATION_FORMAT } = await loadExact();
    const translations = request.source
      ? deviceStepTranslationStore(
          stepTranslationFormatOf(STEP_TRANSLATION_FORMAT)
        )
      : undefined;
    const bytes = await request.file.arrayBuffer();
    const { flatSolidCount, ...layout } = await discoverStepLayout(
      bytes,
      request.structure,
      {
        ...(request.source ? { source: request.source } : {}),
        ...(translations ? { translations } : {})
      }
    );
    assertStepImportBodyBudget(layout.solidIndices.length);
    const flatProductNames =
      flatSolidCount !== undefined && layout.solidIndices.length > 0
        ? flatStepProductNames(
            new TextDecoder().decode(bytes),
            flatSolidCount,
            layout.solidIndices
          )
        : undefined;
    const view = new Uint8Array(bytes);
    // #2264: an ordinary import says what tolerancing it left behind.
    const semanticPmi =
      request.structure && mayHoldStepSemanticPmi(view)
        ? stepSemanticPmi(view)
        : null;
    const result: StepImportInspectionResult = {
      ok: true,
      ...layout,
      ...(flatProductNames ? { flatProductNames } : {}),
      ...(semanticPmi ? { semanticPmi } : {})
    };
    self.postMessage(result);
    // W01: the answer is out, so a slow write never costs the inspection
    // its time limit. The translation this inspection ran is still being
    // kept; the client holds this worker, on its own write budget, until
    // it hears that the writes settled (`stepImportWorkerClient.ts`).
    if (request.source) {
      await translations?.settled();
      const stored: StepImportInspectionStored = { stored: true };
      self.postMessage(stored);
    }
  } catch (error) {
    const result: StepImportInspectionResult = {
      ok: false,
      error: error instanceof Error ? error.message : 'STEP inspection failed.'
    };
    self.postMessage(result);
  }
};
