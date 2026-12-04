/**
 * I06: restate an IGES file's B-rep solids as the exact STEP text the import
 * then stores and reads, off the UI thread. A disposable worker makes the
 * synchronous translator call cancellable.
 */
import { MAX_SOURCE_IMPORT_BYTES } from '@openzcad/shared';

export interface IgesConversionRequest {
  file: File;
  maxBytes: number;
}

export type IgesConversionResult =
  { ok: true; step: Uint8Array<ArrayBuffer> } | { ok: false; error: string };

self.onmessage = async (event: MessageEvent<IgesConversionRequest>) => {
  try {
    const { file, maxBytes } = event.data;
    const limit = Math.min(maxBytes, MAX_SOURCE_IMPORT_BYTES);
    if (file.size > limit)
      throw new Error('IGES source exceeds the import size limit.');
    const { createExactKernelAdapter } =
      await import('@openzcad/kernel-adapter/exact');
    const adapter = await createExactKernelAdapter();
    try {
      const output = await adapter.igesAsStep(await file.arrayBuffer(), limit);
      if (output.byteLength > limit || !(output.buffer instanceof ArrayBuffer))
        throw new Error('Translated STEP exceeds the import size limit.');
      const step = new Uint8Array(
        output.buffer,
        output.byteOffset,
        output.byteLength
      );
      const result: IgesConversionResult = { ok: true, step };
      self.postMessage(result, { transfer: [step.buffer] });
    } finally {
      adapter.dispose();
    }
  } catch (error) {
    const result: IgesConversionResult = {
      ok: false,
      error: error instanceof Error ? error.message : 'IGES conversion failed.'
    };
    self.postMessage(result);
  }
};
