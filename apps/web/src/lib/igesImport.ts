/**
 * I06: IGES import. The qualified subset (manifold solid B-rep objects,
 * type 186) is restated as exact STEP by the Remus translator and then
 * imported exactly as a STEP file is: the stored, archived and replayed
 * source is that STEP text, under the IGES file's name. Surface models and
 * entities outside the subset are refused by name before anything is stored.
 */
import { saveCadTextFile } from './desktopBridge';
import { observeWorker } from './diagnosticSignal';

import {
  MAX_SOURCE_IMPORT_BYTES,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import type {
  IgesConversionRequest,
  IgesConversionResult
} from '../worker/igesImportWorker';
import type { MeshExportJob } from './meshExportPackage';
import type { ActiveRowOverride } from '@openzcad/kernel-adapter/row-substitution';

/** The IGES file as the STEP file the import reads, keeping its name. */
export function igesAsStepFile(
  file: File,
  signal?: AbortSignal,
  maxBytes = MAX_SOURCE_IMPORT_BYTES
): Promise<File> {
  const limit = Math.min(maxBytes, MAX_SOURCE_IMPORT_BYTES);
  if (file.size > limit)
    return Promise.reject(
      new Error('IGES source exceeds the import size limit.')
    );
  const cancelled = () =>
    new DOMException('IGES conversion was cancelled.', 'AbortError');
  if (signal?.aborted) return Promise.reject(cancelled());
  const worker = observeWorker(
    new Worker(new URL('../worker/igesImportWorker.ts', import.meta.url), {
      type: 'module'
    })
  );
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
      callback();
    };
    const deadline = setTimeout(
      () =>
        finish(() =>
          reject(
            new Error('IGES conversion exceeded the 120 second time limit.')
          )
        ),
      120_000
    );
    const onAbort = () => finish(() => reject(cancelled()));
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.onerror = () =>
      finish(() => reject(new Error('IGES conversion worker crashed.')));
    worker.onmessage = (event: MessageEvent<IgesConversionResult>) => {
      const result = event.data;
      finish(() => {
        if (result.ok && result.step.byteLength > limit)
          reject(new Error('Translated STEP exceeds the import size limit.'));
        else if (result.ok)
          resolve(
            new File([result.step], file.name, {
              type: 'model/step',
              lastModified: file.lastModified
            })
          );
        else
          reject(new Error(`${file.name} was not imported: ${result.error}`));
      });
    };
    const request: IgesConversionRequest = { file, maxBytes: limit };
    worker.postMessage(request);
  });
}

/**
 * I06: File › Export IGES, on this lazy module so the workspace's entry
 * chunk carries none of it. The shown (or selected) bodies as exact IGES
 * B-rep solids, in the export unit, through the same export job as STEP.
 */
export function exportIges(input: {
  target: {
    document: ProjectDocument;
    bodyIds: BodyId[];
    allShownBodies: boolean;
    /**
     * #2097, #2102, F06: another configuration row of `document`, which
     * the worker applies and writes as the kernel plans it; null for the
     * active row's `bodyIds`.
     */
    rowId: string | null;
    /** #2463: the parts the user chose to write using the active row. */
    activeRowFor?: readonly ActiveRowOverride[] | undefined;
  };
  fileName: string;
  /** The unit to write. */
  units: ProjectDocument['units'];
  runExportJob(job: MeshExportJob): Promise<void>;
  exportModel: GeometryWorkerApi['exportModel'];
}): Promise<void> {
  const { target, fileName } = input;
  return input.runExportJob({
    fileName,
    target,
    label: 'IGES',
    produce: async (options) => {
      const result = await input.exportModel(
        'iges',
        target.document,
        target.bodyIds,
        {
          ...options,
          ...(target.allShownBodies ? { allShownBodies: true } : {}),
          ...(target.rowId !== null ? { rowId: target.rowId } : {}),
          ...(target.activeRowFor
            ? { activeRowFor: [...target.activeRowFor] }
            : {}),
          fileName,
          units: input.units
        }
      );
      if (!('text' in result)) {
        throw new Error('The IGES export returned no text.');
      }
      return {
        save: () => saveCadTextFile(fileName, 'igs', result.text),
        warnings: result.warnings.length,
        shellWarnings: result.shellWarnings ?? [],
        ...(result.bodyCount !== undefined
          ? { bodyCount: result.bodyCount }
          : {}),
        ...(result.omittedMeshReferences
          ? { omittedMeshReferences: result.omittedMeshReferences }
          : {}),
        ...(result.meshReferenceNote
          ? { meshReferenceNote: result.meshReferenceNote }
          : {}),
        ...(result.scope ? { scope: result.scope } : {}),
        substitutions: result.substitutions
      };
    }
  });
}
