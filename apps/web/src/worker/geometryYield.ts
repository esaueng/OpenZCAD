/**
 * Give the worker message queue a turn after a bounded amount of geometry
 * work. Microtask yields cannot deliver `message` events. Task yields allow
 * the broadcast gate to observe newer edits without overlapping kernel jobs.
 * A single WASM operation is synchronous and may exceed this budget.
 */
export function geometryYield(
  now: () => number = () => performance.now(),
  task: () => Promise<void> = nextTask,
  budgetMs = 8
): () => Promise<void> | void {
  let lastYield = now();
  return () => {
    if (now() - lastYield < budgetMs) return;
    return task().then(() => {
      lastYield = now();
    });
  };
}

/**
 * Chaining zero-delay timers across a long replay incurs the browser's
 * nested timer clamp at every feature. Start the timer in a message task
 * to reset nesting, keeping the timer turn for already queued timers.
 */
function nextTask(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof MessageChannel === 'undefined') {
      setTimeout(resolve, 0);
      return;
    }
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      port2.close();
      setTimeout(resolve, 0);
    };
    port2.postMessage(null);
  });
}
