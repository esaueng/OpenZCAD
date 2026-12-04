/** Pull at most one row at a time from the source (which can page D1). */
export function jsonArrayResponse<T>(
  field: string,
  rows: AsyncIterable<T>,
  options: {
    status?: number;
    headers?: HeadersInit;
    tail?: object;
    maxBytes?: number;
  } = {}
): Response {
  const iterator = rows[Symbol.asyncIterator]();
  const encoder = new TextEncoder();
  let started = false;
  let first = true;
  let bytes = 0;
  const enqueue = (
    controller: ReadableStreamDefaultController<Uint8Array>,
    text: string
  ) => {
    const chunk = encoder.encode(text);
    bytes += chunk.byteLength;
    if (options.maxBytes !== undefined && bytes > options.maxBytes)
      throw new Error('JSON response exceeds its byte limit.');
    controller.enqueue(chunk);
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (!started) {
        started = true;
        enqueue(controller, `{${JSON.stringify(field)}:[`);
        return;
      }
      const row = await iterator.next();
      if (row.done) {
        const tail = options.tail ? JSON.stringify(options.tail).slice(1) : '}';
        enqueue(controller, tail === '}' ? ']}' : `],${tail}`);
        controller.close();
        return;
      }
      enqueue(controller, `${first ? '' : ','}${JSON.stringify(row.value)}`);
      first = false;
    },
    async cancel() {
      await iterator.return?.();
    }
  });
  const headers = new Headers(options.headers);
  headers.set('content-type', 'application/json');
  return new Response(body, { status: options.status, headers });
}
