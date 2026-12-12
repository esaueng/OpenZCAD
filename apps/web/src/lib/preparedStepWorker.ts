import type { ProjectDocument } from '@openzcad/shared';
import type {
  GeometryWorkerRequest,
  GeometryWorkerResult
} from '../worker/geometryWorker';
import { documentForRebuild } from './meshTransport';
import { isChunkLoadError } from './staleChunk';
import { describeWorkerFailure } from './workerFailure';

/** A cancellable, independent import rebuild. Its worker may become the live
 * worker only when the commit consumes this exact result. */
export function prepareStepWorker(
  worker: Worker,
  document: ProjectDocument,
  signal: AbortSignal
) {
  const requestId = crypto.randomUUID();
  let owned: Worker | null = worker;
  let result: ProjectDocument['derived'] | undefined;
  let rejectPending: (error: Error) => void;
  const detach = () => {
    signal.removeEventListener('abort', cancel);
    worker.onmessage = null;
    worker.onerror = null;
    worker.onmessageerror = null;
  };
  const retire = () => {
    if (!owned) return false;
    detach();
    owned.terminate();
    owned = null;
    return true;
  };
  const close = (error: Error) => {
    if (retire()) rejectPending(error);
  };
  const reportFailure = (message: string) => {
    // Archive completion can consume the result while failure diagnosis awaits
    // the deployment check. The crashed worker is already ineligible.
    if (!retire()) return;
    void describeWorkerFailure(message).then(
      (failure) => rejectPending(new Error(failure.message)),
      () => rejectPending(new Error(message))
    );
  };
  const cancel = () =>
    close(
      new DOMException('Exact import rebuild was cancelled.', 'AbortError')
    );
  const promise = new Promise<ProjectDocument['derived']>((resolve, reject) => {
    rejectPending = reject;
    if (signal.aborted) {
      cancel();
      return;
    }
    signal.addEventListener('abort', cancel, { once: true });
    worker.onmessage = ({ data }: MessageEvent<GeometryWorkerResult>) => {
      // #2974: answered here too, or a background job would wait for the
      // worker to become the live one.
      if (data.type === 'message-barrier') {
        worker.postMessage(data);
        return;
      }
      if (data.type !== 'sync' || data.requestId !== requestId) return;
      if (!data.ok) {
        if (isChunkLoadError(data.error)) {
          reportFailure(data.error);
        } else {
          close(new Error(data.error));
        }
        return;
      }
      if (!data.transient) result = data.derived;
      resolve(data.derived);
    };
    worker.onerror = () =>
      reportFailure('Exact import rebuild worker crashed.');
    worker.onmessageerror = () =>
      close(new Error('Exact import rebuild returned unreadable data.'));
    try {
      worker.postMessage({
        type: 'sync',
        requestId,
        document: documentForRebuild(document)
      } satisfies GeometryWorkerRequest);
    } catch (error) {
      close(error instanceof Error ? error : new Error(String(error)));
    }
  });
  return {
    promise,
    signal,
    cancel,
    take(committed: ProjectDocument, derived: ProjectDocument['derived']) {
      if (
        !owned ||
        committed.projectId !== document.projectId ||
        derived !== result
      )
        return null;
      detach();
      owned = null;
      return worker;
    }
  };
}

/**
 * A first import's validation worker, started when the import begins rather
 * than once its document exists. Booting a geometry worker and its exact
 * kernel took ~0.6 s of a ~2.4 s first import, all of it after inspection;
 * started here it loads while the file is hashed, stored and inspected.
 */
export interface WarmImportWorker {
  /** The import run's own signal; its abort discards the worker. */
  readonly signal: AbortSignal;
  /**
   * The worker, for the validation of the run and project it was started
   * for. Null, and discarded, for any other, or once it failed: a worker
   * that crashed or never loaded would swallow the validation's request, so
   * that validation starts a fresh worker instead, exactly as without one.
   */
  take(projectId: string, signal: AbortSignal): Worker | null;
  /** Terminates the worker unless a validation has taken it. Idempotent. */
  discard(): void;
}

export function warmImportWorker(
  worker: Worker,
  projectId: string,
  signal: AbortSignal
): WarmImportWorker {
  let owned: Worker | null = worker;
  let failed = false;
  const release = (): Worker | null => {
    signal.removeEventListener('abort', discard);
    const held = owned;
    owned = null;
    if (held) {
      held.onerror = null;
      held.onmessageerror = null;
    }
    return held;
  };
  function discard() {
    release()?.terminate();
  }
  worker.onerror = () => {
    failed = true;
  };
  worker.onmessageerror = () => {
    failed = true;
  };
  signal.addEventListener('abort', discard, { once: true });
  try {
    // Loads the kernel outside the worker's queue, with no reply; the
    // validation's sync then awaits that same load (`loadExactKernel`).
    worker.postMessage({
      type: 'prepare-kernel'
    } satisfies GeometryWorkerRequest);
  } catch {
    failed = true;
  }
  return {
    signal,
    take(id, runSignal) {
      if (
        failed ||
        signal.aborted ||
        id !== projectId ||
        runSignal !== signal
      ) {
        discard();
        return null;
      }
      return release();
    },
    discard
  };
}
