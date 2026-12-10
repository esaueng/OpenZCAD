import type { AuthSession } from '@openzcad/shared';
import { ApiError } from './api';

/**
 * What one read of `/api/session` established. Only the Worker's 401 means
 * signed out. A rate limit, a server error, a dropped connection or a
 * static host without the API says nothing about the session, and reading
 * one as signed out showed a signed-in account the device-only shelf and
 * "Sign in" after an ordinary reload.
 */
export type AccountSessionRead =
  | { state: 'signed-in'; session: AuthSession }
  | { state: 'signed-out' }
  | { state: 'unavailable'; error: unknown };

/** Waits before each retry of a transient failure: three reads in all. */
export const SESSION_RETRY_DELAYS_MS: readonly number[] = [400, 1200];

function isAbort(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'AbortError'
  );
}

/** A failure another read moments later can plausibly get past. */
export function isTransientSessionFailure(error: unknown): boolean {
  if (isAbort(error)) return false;
  if (error instanceof ApiError)
    return error.status === 408 || error.status === 429 || error.status >= 500;
  // fetch rejects with a TypeError when the connection itself failed.
  return error instanceof TypeError;
}

const wait = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * How long one session check may take in all, retries included, before it
 * is reported unavailable (#2408). A request that never settles (a stalled
 * network, a captive portal, a hung Worker) otherwise held startup, and New
 * project with it, for as long as the request stayed open — and local,
 * device-only work needs no account. An unavailable check is asked again on
 * the shelf's own schedule, so a late network still signs the user in.
 */
export const SESSION_READ_DEADLINE_MS = 8000;

/** The error an unavailable read carries when its deadline passed. */
export function sessionReadTimeout(): DOMException {
  return new DOMException(
    'The account session check did not answer in time.',
    'TimeoutError'
  );
}

/**
 * Reads the session, retrying transient failures, and tells signed out
 * apart from unreachable. `isCurrent` stops the retries once the caller no
 * longer wants the answer. The whole read is bounded by `deadlineMs`: past
 * it, the read in flight is aborted through `read`'s signal and the answer
 * is `unavailable`, never signed out.
 */
export async function readAccountSession(
  read: (signal: AbortSignal) => Promise<AuthSession>,
  options: {
    isCurrent?: () => boolean;
    delays?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
    deadlineMs?: number;
  } = {}
): Promise<AccountSessionRead> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<AccountSessionRead>((resolve) => {
    timer = setTimeout(() => {
      const error = sessionReadTimeout();
      controller.abort(error);
      resolve({ state: 'unavailable', error });
    }, options.deadlineMs ?? SESSION_READ_DEADLINE_MS);
  });
  try {
    return await Promise.race([
      readWithRetries(read, controller.signal, options),
      expired
    ]);
  } finally {
    clearTimeout(timer);
    // Settled either way: release what the read's signal holds (a fallback
    // for `AbortSignal.any` listens on the offline switch until it aborts).
    // The read has finished, so this cancels nothing.
    controller.abort();
  }
}

async function readWithRetries(
  read: (signal: AbortSignal) => Promise<AuthSession>,
  signal: AbortSignal,
  options: {
    isCurrent?: () => boolean;
    delays?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
  }
): Promise<AccountSessionRead> {
  const delays = options.delays ?? SESSION_RETRY_DELAYS_MS;
  const sleep = options.sleep ?? wait;
  const stopped = () => signal.aborted || options.isCurrent?.() === false;
  for (let attempt = 0; ; attempt += 1) {
    try {
      return { state: 'signed-in', session: await read(signal) };
    } catch (error) {
      if (error instanceof ApiError && error.status === 401)
        return { state: 'signed-out' };
      const delay = delays[attempt];
      if (delay === undefined || !isTransientSessionFailure(error) || stopped())
        return { state: 'unavailable', error };
      await sleep(delay);
      if (stopped()) return { state: 'unavailable', error };
    }
  }
}

/**
 * The session startup leaves standing instead of publishing its own answer
 * (#2799), or null when startup publishes as before. Startup's check gives
 * up only at {@link SESSION_READ_DEADLINE_MS}, and another read (Settings'
 * refresh, a sign-in) can confirm the account meanwhile. An unavailable
 * answer says nothing about the account, so it never replaces a session
 * confirmed since; a definite answer (signed in or signed out) is startup's
 * own and is published as it always was.
 *
 * `confirmed` is the session another read has published; startup begins
 * with none, so any session at all came from a newer confirmed read.
 */
export function startupDefersTo(
  read: AccountSessionRead,
  confirmed: AuthSession | null
): AuthSession | null {
  return read.state === 'unavailable' ? confirmed : null;
}

/**
 * The session a single read found, or null when it answered 401: the session
 * has ended. Every other failure still rejects, since it says nothing about
 * the account.
 */
export function sessionOrSignedOut(
  read: Promise<AuthSession>
): Promise<AuthSession | null> {
  return read.catch((error: unknown) => {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  });
}
