import { isChunkLoadError, STALE_CHUNK_MESSAGE } from './staleChunk';

/**
 * A failure in words a user can act on, with the raw text kept for a Details
 * disclosure (and the activity log) rather than shown as the message.
 *
 * Parser, transport and kernel errors are written for developers: "Unexpected
 * token '<', "<!doctype "… is not valid JSON", "Failed to fetch", "circular
 * trim ray-event endpoint is unresolved". Shown as they are, they read as the
 * user's fault or as nonsense, and a 500 that says "check your connection"
 * sends the user after the wrong problem.
 */
export interface PlainFailure {
  /** What happened and what to do, in plain words. */
  message: string;
  /** The raw text, when it says more than `message`; for a Details disclosure. */
  detail?: string;
  /**
   * `offline`: this browser has no connection. `unreachable`: it has one but
   * the request never got an answer. `server`: the server failed (5xx).
   * `unreadable`: an answer came back that was not what was expected (an
   * HTML error page from a proxy, truncated JSON). `refused`: the server
   * refused the request and said why (4xx). `other`: anything else.
   */
  kind:
    'offline' | 'unreachable' | 'server' | 'unreadable' | 'refused' | 'other';
}

export interface PlainFailureOptions {
  /** Said when the raw text is not fit to show and no rule names it. */
  fallback: string;
  /**
   * The raw message of an ordinary `Error` is technical (a kernel or parser
   * message), so `fallback` leads and the raw text goes to `detail`. Off, an
   * `Error`'s own message is assumed to be written for users.
   */
  technical?: boolean;
  /** For tests; defaults to `navigator.onLine`. */
  online?: boolean;
}

const NETWORK_FAILURE =
  /^(?:Failed to fetch|NetworkError when attempting to fetch resource\.?|Load failed|Network request failed|The network connection was lost\.?)$/i;
export const PARSE_FAILURE =
  /is not valid JSON|Unexpected token|Unexpected end of (?:JSON )?input|JSON\.parse|Unexpected (?:non-whitespace )?character|in JSON at position/i;
const MARKUP = /^\s*<(?:!doctype|html|head|body|\?xml)/i;

export const OFFLINE_FAILURE_MESSAGE =
  'You’re offline. Connect to the internet and try again.';
export const UNREACHABLE_FAILURE_MESSAGE =
  'OpenZCAD’s server could not be reached. Try again in a moment.';
export const SERVER_FAILURE_MESSAGE =
  'OpenZCAD’s server had a problem. Nothing was changed. Try again in a moment.';
export const UNREADABLE_REPLY_MESSAGE =
  'OpenZCAD’s server sent a reply this page could not read. Try again in a moment.';

export function rawText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

/** A short excerpt: an HTML error page can run to kilobytes. */
export function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > 300 ? `${flat.slice(0, 300)}…` : flat;
}

export function withDetail(
  kind: PlainFailure['kind'],
  message: string,
  raw: string
): PlainFailure {
  const detail = excerpt(raw);
  return detail && detail !== message
    ? { kind, message, detail }
    : { kind, message };
}

/**
 * An HTTP refusal: `ApiError` from `lib/api.ts` and the share and e2ee
 * clients' own errors all carry a numeric `status`. Read by shape so this
 * module stays free of the API client and its dependencies.
 */
export function httpStatus(error: unknown): number | null {
  if (!(error instanceof Error)) return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === 'number' && status >= 400 && status < 600
    ? status
    : null;
}

/** True for a fetch that never got an answer (offline, DNS, CORS, reset). */
export function isNetworkFailure(error: unknown): boolean {
  return error instanceof TypeError && NETWORK_FAILURE.test(error.message);
}

/** Maps any thrown value to plain words plus the raw text as detail. */
export function describeFailure(
  error: unknown,
  options: PlainFailureOptions
): PlainFailure {
  const online =
    options.online ??
    (typeof navigator === 'undefined' ? true : navigator.onLine !== false);
  if (isChunkLoadError(error)) {
    return online
      ? withDetail('other', STALE_CHUNK_MESSAGE, rawText(error))
      : withDetail('offline', OFFLINE_FAILURE_MESSAGE, rawText(error));
  }
  const raw = rawText(error);
  if (isNetworkFailure(error)) {
    return online
      ? withDetail('unreachable', UNREACHABLE_FAILURE_MESSAGE, raw)
      : withDetail('offline', OFFLINE_FAILURE_MESSAGE, raw);
  }
  const status = httpStatus(error);
  if (status !== null) {
    if (status >= 500) {
      return withDetail('server', SERVER_FAILURE_MESSAGE, `${status}: ${raw}`);
    }
    if (MARKUP.test(raw) || PARSE_FAILURE.test(raw)) {
      return withDetail(
        'unreadable',
        UNREADABLE_REPLY_MESSAGE,
        `${status}: ${raw}`
      );
    }
    return raw
      ? { kind: 'refused', message: raw }
      : { kind: 'refused', message: options.fallback };
  }
  if (error instanceof SyntaxError || PARSE_FAILURE.test(raw)) {
    return withDetail('unreadable', UNREADABLE_REPLY_MESSAGE, raw);
  }
  if (!(error instanceof Error) || options.technical || !raw) {
    return withDetail('other', options.fallback, raw);
  }
  return { kind: 'other', message: raw };
}
