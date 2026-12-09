/**
 * F06 (#2463): how background geometry work (a configuration row's check)
 * shares the one geometry worker with what the user asked for.
 */

/**
 * User-initiated sketch solves under way. Background work yields to them:
 * it cancels what it has queued in the worker as one starts, and starts
 * nothing new until none is left.
 */
export interface ForegroundWork {
  busy(): boolean;
  /** Called as the first one starts and as the last one settles. */
  subscribe(listener: () => void): () => void;
}

/** A {@link ForegroundWork} and the way to start one piece of it. */
export function createForegroundWork(): {
  work: ForegroundWork;
  /** Starts a piece of foreground work; the function returned ends it. */
  begin(): () => void;
} {
  let count = 0;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    work: {
      busy: () => count > 0,
      subscribe(listener) {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }
    },
    begin() {
      count += 1;
      if (count === 1) notify();
      let ended = false;
      return () => {
        if (ended) return;
        ended = true;
        count -= 1;
        if (count === 0) notify();
      };
    }
  };
}

/**
 * The geometry worker could not answer at all: there was none, it crashed,
 * it restarted, or it closed. Such an error says nothing of the request, so
 * a row's check never takes it for the row's own failure.
 */
export function workerOutage(message: string, down = false): Error {
  return Object.assign(new Error(message), {
    workerOutage: true,
    workerDown: down
  });
}

/**
 * The worker went down (crashed, or went silent) while the request was
 * under way: it may be what took the worker down. A worker that was simply
 * not there, or closed with the page, is not; nor is one that went down
 * while the request still waited in its queue (#2473).
 */
export function isWorkerDown(error: unknown): boolean {
  return (
    isWorkerOutage(error) &&
    (error as { workerDown?: unknown }).workerDown === true
  );
}

export function isWorkerOutage(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { workerOutage?: unknown }).workerOutage === true
  );
}
