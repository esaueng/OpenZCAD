import type { GeometryBodyRepresentation } from '@openzcad/shared';
import type {
  BodyPreparationInput,
  PreparedBody
} from '../../../../../packages/viewport/src/render/preparedBody';
import { observeWorker } from '../../lib/diagnosticSignal';
import { traceFaceDrag } from '../../lib/faceDragTrace';

/**
 * Triangles per preparation message. A chunk is the unit that crosses to the
 * worker, comes back, and is shown; a body larger than this is a chunk of its
 * own. Measured on an RX 6600 desktop, preparation runs at about 1 µs per
 * triangle, so a full chunk is roughly a tenth of a second of worker time.
 */
export const BODY_PREPARATION_CHUNK_TRIANGLES = 100_000;

/**
 * How long the worker may go without returning a chunk before the viewer
 * stops waiting for it. The deadline restarts with every chunk that returns,
 * so a slow but progressing worker never reaches it; only a lost or stalled
 * one does. It grows with the chunk being prepared, allowing about 50 times
 * the desktop rate for a large body on a slow device.
 */
export const BODY_PREPARATION_PROGRESS_TIMEOUT_MS = 5_000;
export const BODY_PREPARATION_PROGRESS_MS_PER_TRIANGLE = 0.05;

/** Chunks posted ahead, so the worker never idles waiting for the next one. */
export const BODY_PREPARATION_CHUNKS_IN_FLIGHT = 2;

export type PreparationFailure =
  'error' | 'messageerror' | 'bad-reply' | 'timeout' | 'post-failure';

export interface PreparationChunkMessage {
  id: number;
  chunk: number;
  bodies: BodyPreparationInput[];
}

export interface PreparationChunkReply {
  id: number;
  chunk: number;
  prepared?: PreparedBody[];
  preparationMs?: number;
  error?: string;
}

const triangles = (body: Pick<GeometryBodyRepresentation, 'mesh'>) =>
  Math.floor(body.mesh.indices.length / 3);

/** In order, at most `budget` triangles each unless one body exceeds it. */
export function preparationChunks<
  T extends Pick<GeometryBodyRepresentation, 'mesh'>
>(bodies: readonly T[], budget = BODY_PREPARATION_CHUNK_TRIANGLES): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let size = 0;
  for (const body of bodies) {
    const count = triangles(body);
    if (current.length > 0 && size + count > budget) {
      chunks.push(current);
      current = [];
      size = 0;
    }
    current.push(body);
    size += count;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** The progress deadline while the worker prepares `chunk`. */
export function preparationProgressDeadline(
  chunk: readonly Pick<GeometryBodyRepresentation, 'mesh'>[]
): number {
  const size = chunk.reduce((sum, body) => sum + triangles(body), 0);
  return Math.round(
    BODY_PREPARATION_PROGRESS_TIMEOUT_MS +
      size * BODY_PREPARATION_PROGRESS_MS_PER_TRIANGLE
  );
}

/**
 * What a preparation worker needs from `body`, with its own copy of the mesh.
 *
 * The projection's mesh arrays are shared: the geometry store, the restored
 * session, the thumbnail capture, undo's restored-mesh cache and picking all
 * read the same `Float32Array`/`Uint32Array`, and a view may sit inside a
 * larger packet buffer. Transferring them would detach every one of those
 * readers, so the input carries exact-length copies, which are then safe to
 * transfer (no structured-clone copy of a backing buffer, which for a view
 * would copy the whole packet). Topology keeps only the face ranges, their
 * exact surfaces and the edge-to-face hashes preparation reads; edge
 * polylines and references stay behind.
 */
export function preparationInput(body: GeometryBodyRepresentation): {
  input: BodyPreparationInput;
  transfer: ArrayBuffer[];
} {
  const vertices = body.mesh.vertices.slice();
  const indices = body.mesh.indices.slice();
  const input: BodyPreparationInput = {
    source: body.source,
    mesh: { kind: 'mesh', vertices, indices }
  };
  if (body.topology)
    input.topology = {
      faces: body.topology.faces.map((face) => ({
        hash: face.hash,
        triangleStart: face.triangleStart,
        triangleCount: face.triangleCount,
        ...(face.geometry ? { geometry: face.geometry } : {})
      })),
      edges: body.topology.edges.map((edge) => ({
        topologyId: edge.topologyId,
        ...(edge.adjacentFaceHashes
          ? { adjacentFaceHashes: edge.adjacentFaceHashes }
          : {})
      }))
    };
  return {
    input,
    transfer: [vertices.buffer, indices.buffer]
  };
}

export function createPreparationWorker(): Worker {
  return observeWorker(
    new Worker(new URL('./bodyPreparationWorker.ts', import.meta.url), {
      type: 'module'
    })
  );
}

export interface PreparationRunHandlers {
  /** One chunk's bodies and their preparations, in request order. */
  chunk(
    bodies: readonly GeometryBodyRepresentation[],
    prepared: readonly PreparedBody[],
    preparationMs: number | undefined
  ): void;
  /** Every chunk has returned. */
  complete(): void;
}

interface Run {
  id: number;
  chunks: GeometryBodyRepresentation[][];
  posted: number;
  received: number;
  handlers: PreparationRunHandlers;
  timeout: ReturnType<typeof setTimeout> | null;
}

/**
 * One preparation request at a time over a dedicated worker, sent and
 * returned in chunks. Each posted chunk carries copies of its meshes as
 * transferables (see {@link preparationInput}); each reply transfers its
 * prepared arrays back. A chunk that does not return within its progress
 * deadline, an error event, a malformed reply or a failed post reports one
 * failure and ends the channel: the caller decides what replaces it.
 *
 * Starting a request while one runs supersedes it at once. The worker drops
 * the superseded request's queued chunks when the new one arrives, but
 * finishes the chunk it is preparing; that reply still reaches the
 * superseded request's handlers, and the new request's first deadline
 * allows for it.
 */
export class BodyPreparationChannel {
  private run: Run | null = null;
  /** Superseded requests with posted chunks that may still return. */
  private superseded: Run[] = [];
  private ended = false;

  constructor(
    private readonly worker: Worker,
    private readonly onFailure: (reason: PreparationFailure) => void
  ) {
    worker.onerror = () => this.fail('error');
    worker.onmessageerror = () => this.fail('messageerror');
    worker.onmessage = (event: MessageEvent<PreparationChunkReply>) =>
      this.receive(event.data);
  }

  get busy() {
    return this.run !== null;
  }

  /**
   * A superseded request may still return a chunk. A caller that starts a
   * request only while this is false keeps at most one superseded request,
   * and its deadline extends only after the worker has made progress.
   */
  get settling() {
    return this.superseded.length > 0;
  }

  /**
   * Starts preparing `bodies`, superseding any request still running; `id`
   * must be greater than every earlier request's. False when the channel has
   * already failed.
   */
  start(
    id: number,
    bodies: readonly GeometryBodyRepresentation[],
    handlers: PreparationRunHandlers
  ): boolean {
    if (this.ended) return false;
    const previous = this.run;
    if (previous) {
      if (previous.timeout) clearTimeout(previous.timeout);
      previous.timeout = null;
      if (previous.received < previous.posted) this.superseded.push(previous);
    }
    const run: Run = {
      id,
      chunks: preparationChunks(bodies),
      posted: 0,
      received: 0,
      handlers,
      timeout: null
    };
    this.run = run;
    this.arm(run, this.supersededAllowance());
    while (
      this.run === run &&
      run.posted < run.chunks.length &&
      run.posted < BODY_PREPARATION_CHUNKS_IN_FLIGHT
    )
      this.post(run);
    return !this.ended;
  }

  /** Stops the worker; idempotent, and never reported as a failure. */
  terminate() {
    this.clear();
    if (this.ended) return;
    this.ended = true;
    this.worker.terminate();
  }

  private clear() {
    if (this.run?.timeout) clearTimeout(this.run.timeout);
    this.run = null;
    this.superseded = [];
  }

  private fail(reason: PreparationFailure) {
    if (this.ended) return;
    this.terminate();
    this.onFailure(reason);
  }

  /**
   * Extra time for a superseded chunk the worker may finish first: it reads a
   * newer request only between chunks, so it finishes at most one.
   */
  private supersededAllowance() {
    return Math.max(
      0,
      ...this.superseded.map((older) =>
        preparationProgressDeadline(older.chunks[older.received]!)
      )
    );
  }

  /** The deadline for the chunk the worker is preparing now. */
  private arm(run: Run, allowance = 0) {
    if (run.timeout) clearTimeout(run.timeout);
    const chunk = run.chunks[run.received];
    run.timeout = chunk
      ? setTimeout(
          () => this.fail('timeout'),
          preparationProgressDeadline(chunk) + allowance
        )
      : null;
  }

  private post(run: Run) {
    const index = run.posted;
    const chunk = run.chunks[index]!;
    run.posted += 1;
    const started = performance.now();
    try {
      const transfer: ArrayBuffer[] = [];
      const message: PreparationChunkMessage = {
        id: run.id,
        chunk: index,
        bodies: chunk.map((body) => {
          const prepared = preparationInput(body);
          transfer.push(...prepared.transfer);
          return prepared.input;
        })
      };
      this.worker.postMessage(message, transfer);
    } catch {
      this.fail('post-failure');
      return;
    }
    // Copying the meshes is the only main-thread cost of the hand-off.
    const ms = performance.now() - started;
    performance.mark?.('oz:viewer.preparation-post', {
      detail: { ms, bodies: chunk.length, chunk: index }
    });
    traceFaceDrag('prepare-post', { ms, detail: { bodies: chunk.length } });
  }

  private receive(data: PreparationChunkReply | undefined) {
    const current = this.run;
    if (!current && this.superseded.length === 0) return;
    if (!data || typeof data.id !== 'number') {
      this.fail('bad-reply');
      return;
    }
    const run =
      current?.id === data.id
        ? current
        : this.superseded.find((older) => older.id === data.id);
    // A reply to a request with nothing left in flight is harmless.
    if (!run) return;
    const chunk = run.chunks[run.received];
    if (
      !chunk ||
      data.chunk !== run.received ||
      !Array.isArray(data.prepared) ||
      data.prepared.length !== chunk.length
    ) {
      this.fail('bad-reply');
      return;
    }
    run.received += 1;
    // The worker answers in order, so nothing older than this reply's
    // request can still return.
    this.superseded = this.superseded.filter(
      (older) =>
        older.id > run.id || (older === run && run.received < run.posted)
    );
    const done = run.received === run.chunks.length;
    if (run !== current) {
      // Progress: the current request's deadline restarts now.
      if (current) this.arm(current, this.supersededAllowance());
    } else if (done) this.clear();
    else {
      this.arm(run);
      if (run.posted < run.chunks.length) this.post(run);
    }
    if (this.ended) return;
    run.handlers.chunk(chunk, data.prepared, data.preparationMs);
    if (done) run.handlers.complete();
  }
}
