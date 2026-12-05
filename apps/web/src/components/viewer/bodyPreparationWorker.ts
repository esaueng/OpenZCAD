import { prepareBody, preparationTransferables } from './prepareBody';
import type {
  PreparationChunkMessage,
  PreparationChunkReply
} from './bodyPreparationChannel';

// Chunks are prepared in arrival order, one per task, so a newer request's
// first chunk is seen between two chunks of an abandoned one and replaces it.
const queue: PreparationChunkMessage[] = [];
let scheduled = false;
self.onmessage = (event: MessageEvent<PreparationChunkMessage>) => {
  const message = event.data;
  const newest = queue.at(-1)?.id ?? -Infinity;
  if (message.id > newest)
    queue.splice(0, queue.length, message); // Supersedes queued older work.
  else queue.push(message);
  schedule();
};

function schedule() {
  if (scheduled || queue.length === 0) return;
  scheduled = true;
  setTimeout(() => {
    scheduled = false;
    const message = queue.shift();
    if (message) prepare(message);
    schedule();
  }, 0);
}

function prepare({ id, chunk, bodies }: PreparationChunkMessage) {
  try {
    const started = performance.now();
    const prepared = bodies.map(prepareBody);
    const reply: PreparationChunkReply = {
      id,
      chunk,
      prepared,
      preparationMs: performance.now() - started
    };
    self.postMessage(reply, {
      transfer: preparationTransferables(prepared)
    });
  } catch (error) {
    const reply: PreparationChunkReply = {
      id,
      chunk,
      error: error instanceof Error ? error.message : String(error)
    };
    self.postMessage(reply);
  }
}
