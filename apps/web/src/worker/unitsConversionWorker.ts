import type {
  ExactDerivedState,
  ProjectDocument,
  UnitSystem,
  UserId
} from '@openzcad/shared';
import type { UnitsConversionPreparation } from '@openzcad/kernel-adapter/exact';
import type { KeptMeasurementConversionCheck } from '../lib/measurementConversionCheck';
import type { Measurement } from '../lib/measurements';

import { resolveExactSourceBytes } from '../lib/exactSourceResolver';
import { preloadDocumentFonts } from '../lib/textFonts';

export interface UnitsConversionWorkerRequest {
  type: 'prepare';
  requestId: string;
  document: ProjectDocument;
  to: UnitSystem;
  /** Whose undo history the estimate measures: the committing manager's actor. */
  actorUserId: UserId;
  /**
   * The project's kept Measure rows, checked across the same two builds
   * (#2361). Absent when the list has not loaded for this project.
   */
  measurements?: Measurement[];
}

export type UnitsConversionWorkerResult =
  | {
      type: 'result';
      requestId: string;
      ok: true;
      preparation: UnitsConversionPreparation;
      /** The kept rows' check, for a passing preparation given rows. */
      measurements?: KeptMeasurementConversionCheck;
    }
  | {
      type: 'result';
      requestId: string;
      ok: false;
      error: string;
    };

/** Re-attaches the request's kept rows between the two verified builds. */
async function keptMeasurementCheck(
  request: UnitsConversionWorkerRequest,
  builds: { source: ExactDerivedState; converted: ExactDerivedState }
): Promise<KeptMeasurementConversionCheck> {
  const { checkKeptMeasurementsAcrossConversion } =
    await import('../lib/measurementConversionCheck');
  return checkKeptMeasurementsAcrossConversion(
    request.document.projectId,
    request.measurements ?? [],
    {
      unit: request.document.units,
      bodies: Object.values(builds.source.bodyRepresentations),
      revision: request.document.version
    },
    {
      unit: request.to,
      bodies: Object.values(builds.converted.bodyRepresentations),
      revision: request.document.version
    }
  );
}

/**
 * I03 phase 5: prepares one stored-unit conversion (the transform, three
 * cold rebuilds for reference re-capture and the oracles, the replay check
 * and the undo estimate) for exactly one request. Like the import rebuild
 * worker, it is disposable: the main thread terminates it to cancel, which
 * preempts synchronous wasm and frees the kernels without touching the
 * workspace geometry worker. Each worker is its own realm, so the
 * re-capture hook slot is never shared with another build.
 */
self.onmessage = async (event: MessageEvent<UnitsConversionWorkerRequest>) => {
  const request = event.data;
  if (request.type !== 'prepare') {
    return;
  }
  try {
    await preloadDocumentFonts(request.document);
    const { prepareUnitsConversion } =
      await import('@openzcad/kernel-adapter/exact');
    let builds:
      { source: ExactDerivedState; converted: ExactDerivedState } | undefined;
    const preparation = await prepareUnitsConversion(
      request.document,
      request.to,
      {
        resolveSourceBytes: resolveExactSourceBytes,
        actorUserId: request.actorUserId,
        onVerifiedBuilds: (source, converted) => {
          builds = { source, converted };
        }
      }
    );
    // The rows' check only adds to a passing preparation: one that cannot
    // run leaves the conversion as it was checked, with no list to show.
    const measurements =
      preparation.ok && builds && request.measurements?.length
        ? await keptMeasurementCheck(request, builds).catch(() => undefined)
        : undefined;
    const result: UnitsConversionWorkerResult = {
      type: 'result',
      requestId: request.requestId,
      ok: true,
      preparation,
      ...(measurements ? { measurements } : {})
    };
    self.postMessage(result);
  } catch (error) {
    const result: UnitsConversionWorkerResult = {
      type: 'result',
      requestId: request.requestId,
      ok: false,
      error:
        error instanceof Error
          ? error.message
          : 'Checking the stored-unit conversion failed.'
    };
    self.postMessage(result);
  }
};

export {};
