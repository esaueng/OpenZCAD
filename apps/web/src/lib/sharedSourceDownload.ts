/** Download a shared source without letting a stalled connection hold the open. */
export async function readSharedSourceBytes(
  url: string,
  sourceName: string,
  fetcher: typeof fetch,
  maxBytes: number,
  idleMs: number,
  headers?: Record<string, string>,
  signal?: AbortSignal,
  isCurrent: () => boolean = () => true
): Promise<Uint8Array<ArrayBuffer> | null> {
  signal?.throwIfAborted();
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const stalled = new Error(
    `The shared source file for "${sourceName}" stopped downloading. Try opening this link again.`
  );
  const cancel = () => {
    controller.abort();
    void reader?.cancel().catch(() => undefined);
  };
  signal?.addEventListener('abort', cancel, { once: true });
  let progressed!: () => void;
  const expired = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(stalled), {
      once: true
    });
    progressed = () => {
      if (controller.signal.aborted) return;
      clearTimeout(idle);
      idle = setTimeout(() => {
        // Abort alone cannot release a transport that ignores its signal.
        cancel();
      }, idleMs);
    };
    progressed();
  });
  const download = (async () => {
    const response = await fetcher(url, {
      credentials: 'omit',
      ...(headers ? { headers } : {}),
      signal: controller.signal
    });
    if (controller.signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      throw stalled;
    }
    progressed();
    if (!response.ok) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(
        `The shared source file for "${sourceName}" is unavailable. Ask the owner to save its source file to their account.`
      );
    }
    const declared = Number(response.headers.get('content-length') ?? '');
    if (Number.isFinite(declared) && declared > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    reader = response.body?.getReader();
    if (!reader) return null;
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (!isCurrent()) cancel();
        if (controller.signal.aborted) throw stalled;
        if (done) break;
        if (value.byteLength > 0) progressed();
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
    if (controller.signal.aborted) throw stalled;
    const bytes = new Uint8Array(totalBytes);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  })();
  try {
    return await Promise.race([download, expired]);
  } finally {
    signal?.removeEventListener('abort', cancel);
    clearTimeout(idle);
  }
}

/** Navigation aborts the transport and stops waiting even for a decoder,
 * storage operation or transport that cannot itself be interrupted. The
 * caller releases its hold; late inserts must still prove that claim. */
export async function whileOpening(
  isCurrent: () => boolean,
  navigation: AbortSignal | undefined,
  open: (signal: AbortSignal) => Promise<void>
): Promise<boolean> {
  if (!isCurrent() || navigation?.aborted) return false;
  const controller = new AbortController();
  const cancel = () => controller.abort();
  navigation?.addEventListener('abort', cancel, { once: true });
  // The navigation generation can change before the effect unmounts.
  const watch = setInterval(() => {
    if (!isCurrent()) cancel();
  }, 100);
  const cancelled = new Promise<void>((resolve) =>
    controller.signal.addEventListener('abort', () => resolve(), { once: true })
  );
  try {
    await Promise.race([cancelled, open(controller.signal)]);
    return !controller.signal.aborted && isCurrent();
  } catch (error) {
    if (controller.signal.aborted || !isCurrent()) return false;
    throw error;
  } finally {
    clearInterval(watch);
    navigation?.removeEventListener('abort', cancel);
  }
}
