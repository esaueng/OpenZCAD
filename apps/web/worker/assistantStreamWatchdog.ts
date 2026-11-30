/**
 * Ends a provider request the Worker has stopped hearing from.
 *
 * Live tests found hosts that stall mid-stream and keep the connection open
 * past the request timeout: an abort signal on `fetch` alone did not end
 * them, because a body already being read is not reliably torn down with
 * it. The watchdog keeps its own clocks and ends the stream the client
 * reads itself, with a failure event naming why, whatever the upstream
 * connection does afterwards.
 *
 * Two clocks: an idle limit (before the first event and between events)
 * and the whole request's deadline. Only a line of SSE content counts as an
 * event: OpenRouter's `: OPENROUTER PROCESSING` comments keep a stalled
 * route's connection alive, so they must not reset the idle clock.
 */

export type ProviderStopReason = 'stalled' | 'timeout';

/** The `error.code` of the failure event a stopped stream ends with. */
export const STALLED_STREAM_CODE = 'stream_stalled';
export const TIMED_OUT_STREAM_CODE = 'stream_timeout';

export interface ProviderWatchdog {
  /** Pass to `fetch`: aborted when either clock runs out. */
  readonly signal: AbortSignal;
  /** Why the watchdog stopped the request, once it has. */
  readonly reason: ProviderStopReason | undefined;
  /**
   * Wraps a provider body. `sse` counts SSE content lines as progress and
   * ends a stopped stream with a failure event; `bytes` (a non-streaming
   * JSON body) counts nothing as progress and errors a stopped read.
   */
  watch(
    body: ReadableStream<Uint8Array>,
    mode: 'sse' | 'bytes'
  ): ReadableStream<Uint8Array>;
  /** Stops both clocks; the request finished or failed on its own. */
  dispose(): void;
  /**
   * Ends the request now, with no stop reason: the caller wants no more
   * of its body. Stops both clocks and aborts {@link signal}, so the
   * provider connection closes even when the body's cancellation never
   * settles.
   */
  abort(): void;
}

export function stoppedStreamEvent(reason: ProviderStopReason): string {
  return `data: ${JSON.stringify({
    type: 'response.failed',
    response: {
      status: 'failed',
      error: {
        code: reason === 'stalled' ? STALLED_STREAM_CODE : TIMED_OUT_STREAM_CODE
      }
    }
  })}\n\n`;
}

const STOP = Symbol('stop');
const encoder = new TextEncoder();

/**
 * @param idleMs longest silence allowed, or undefined for none (a
 *   non-streaming request has no events to wait between).
 * @param totalMs the whole request's deadline.
 */
export function createProviderWatchdog(options: {
  idleMs?: number;
  totalMs: number;
}): ProviderWatchdog {
  const controller = new AbortController();
  let reason: ProviderStopReason | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveStop!: (value: typeof STOP) => void;
  const stopped = new Promise<typeof STOP>((resolve) => {
    resolveStop = resolve;
  });
  const clear = () => {
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = undefined;
    clearTimeout(totalTimer);
  };
  const stop = (why: ProviderStopReason) => {
    if (reason !== undefined) return;
    reason = why;
    clear();
    // Resolve first: a reader racing the abort below sees the stop, not the
    // read error the abort causes.
    resolveStop(STOP);
    controller.abort(
      new DOMException(
        why === 'stalled'
          ? 'The AI provider stopped sending.'
          : 'The AI provider timed out.',
        'TimeoutError'
      )
    );
  };
  const touch = () => {
    if (reason !== undefined || options.idleMs === undefined) return;
    if (idleTimer !== undefined) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => stop('stalled'), options.idleMs);
  };
  const totalTimer = setTimeout(() => stop('timeout'), options.totalMs);
  touch();

  return {
    signal: controller.signal,
    get reason() {
      return reason;
    },
    dispose: clear,
    abort() {
      clear();
      if (controller.signal.aborted) return;
      resolveStop(STOP);
      controller.abort(
        new DOMException('The provider body is not needed.', 'AbortError')
      );
    },
    watch(body, mode) {
      const reader = body.getReader();
      const decoder = new TextDecoder();
      // SSE line state carried across chunks.
      let atLineStart = true;
      let comment = false;
      const progressed = (chunk: Uint8Array): boolean => {
        if (mode === 'bytes') return false;
        const text = decoder.decode(chunk, { stream: true });
        let seen = false;
        for (const char of text) {
          if (char === '\n' || char === '\r') {
            atLineStart = true;
            continue;
          }
          if (atLineStart) {
            atLineStart = false;
            comment = char === ':';
          }
          if (!comment) seen = true;
        }
        return seen;
      };
      const end = (
        stream: ReadableStreamDefaultController<Uint8Array>,
        why: ProviderStopReason
      ) => {
        reader.cancel().catch(() => undefined);
        if (mode === 'bytes') {
          stream.error(
            new DOMException('The AI provider stopped.', 'TimeoutError')
          );
          return;
        }
        stream.enqueue(encoder.encode(stoppedStreamEvent(why)));
        stream.close();
      };
      return new ReadableStream<Uint8Array>({
        async pull(stream) {
          if (reason !== undefined) {
            end(stream, reason);
            return;
          }
          let result: ReadableStreamReadResult<Uint8Array> | typeof STOP;
          try {
            result = await Promise.race([reader.read(), stopped]);
          } catch (error) {
            if (reason !== undefined) {
              end(stream, reason);
              return;
            }
            clear();
            stream.error(error);
            return;
          }
          if (result === STOP) {
            end(stream, reason ?? 'stalled');
            return;
          }
          if (result.done) {
            clear();
            stream.close();
            return;
          }
          if (progressed(result.value)) touch();
          stream.enqueue(result.value);
        },
        cancel(cancelReason) {
          // Bounded by the clocks, which stop only once it settles: a
          // provider body whose cancellation never settles must not hold
          // the request past its deadline.
          const cancelled = reader.cancel(cancelReason).catch(() => undefined);
          return Promise.race([cancelled, stopped]).then(clear);
        }
      });
    }
  };
}
