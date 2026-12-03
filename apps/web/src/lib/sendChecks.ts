/**
 * Send checks: a sender's check that runs synchronously immediately before
 * its request leaves (`fetch`, or the desktop's native invoke), after every
 * await the transport makes on the way (loading Tauri, reading the body,
 * readying a project send). A key operation's writes carry its lock guard
 * this way (`writeRequest` in `e2ee/accountKeys.ts`), so a lock while the
 * bridge prepares sends nothing.
 *
 * Unlike an abort signal, a check never cancels a request that already
 * left: the answer to a write the server committed still arrives.
 *
 * Crypto-free and dependency-free, like `cloudMode.ts`.
 */

const checks = new WeakMap<object, () => void>();
let ambient: (() => void) | null = null;

/**
 * Runs `send` with `check` as the send check of every request it starts
 * synchronously. The API helpers attach it while they build each request,
 * before their first await (`attachSendCheck`).
 */
export function sendingWith<T>(check: () => void, send: () => T): T {
  const outer = ambient;
  ambient = check;
  try {
    return send();
  } finally {
    ambient = outer;
  }
}

/** Attaches the send check in effect, if any, to a request being built. */
export function attachSendCheck<T extends object>(init: T): T {
  if (ambient) checks.set(init, ambient);
  return init;
}

/**
 * Whether `init` carries a send check. A native host must not refresh and
 * replay such a request after a 401 on its own, as the check would not run
 * before the second send: the desktop and iPad bridges ready its
 * credential for one send and send any retry from the renderer, checked
 * again (#2618).
 */
export function hasSendCheck(init: object | undefined): boolean {
  return init !== undefined && checks.has(init);
}

/** Runs `init`'s send check: the transport calls this right before sending. */
export function runSendCheck(init: object | undefined): void {
  if (init) checks.get(init)?.();
}

/**
 * `fetcher` with `check` as every request's send check: run as the request
 * starts and again where the transport hands it off (with any check
 * already in effect for it). For a helper that cannot attach checks itself,
 * such as the shared share-links API.
 */
export function checkedFetch<I>(
  check: () => void,
  fetcher: (input: I, init?: RequestInit) => Promise<Response>
): (input: I, init?: RequestInit) => Promise<Response> {
  return (input, init = {}) => {
    check();
    const prior = checks.get(init);
    const own: RequestInit = { ...init };
    checks.set(
      own,
      prior
        ? () => {
            prior();
            check();
          }
        : check
    );
    return fetcher(input, own);
  };
}
