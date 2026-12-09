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
 * The worker went down (crashed, or went silent) while the request was out:
 * it may be what took the worker down. A worker that was simply not there,
 * or closed with the page, is not.
 */
export function isWorkerDown(error: unknown): boolean {
  return (
    isWorkerOutage(error) &&
    (error as { workerDown?: unknown }).workerDown === true
  );
}

/**
 * A worker-down outage (`isWorkerDown`) of a request the worker had not yet
 * said it started, as far as the host saw: most likely still queued behind
 * the job that took the worker down (#2473). Only a hint: the request can
 * have begun without its first word arriving (it ran out of memory before
 * it posted one, or the crash was handled first), so it is still
 * worker-down, and anything bounding restarts still counts it.
 */
export function workerQueuedOutage(
  message: string,
  behindStarted = false
): Error {
  return Object.assign(workerOutage(message, true), {
    workerQueued: true,
    ...(behindStarted ? { workerQueuedBehindStarted: true } : {})
  });
}

export function isWorkerQueued(error: unknown): boolean {
  return (
    isWorkerDown(error) &&
    (error as { workerQueued?: unknown }).workerQueued === true
  );
}

/**
 * A queued outage (`isWorkerQueued`) where the newest state the worker sent
 * was of another job under way (#2550): the worker runs one job at a time,
 * so that job was most likely the one running and the one that took it
 * down. A firmer hint, never proof: the worker's error can be handled
 * before its last messages (a job that ended, then the queued one starting
 * and crashing), so anything bounding restarts still counts it, if less.
 */
export function isWorkerQueuedBehindStarted(error: unknown): boolean {
  return (
    isWorkerQueued(error) &&
    (error as { workerQueuedBehindStarted?: unknown })
      .workerQueuedBehindStarted === true
  );
}

export function isWorkerOutage(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { workerOutage?: unknown }).workerOutage === true
  );
}
