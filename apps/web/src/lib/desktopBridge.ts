import { saveFile } from './saveFile';
import type { invoke as tauriInvoke } from '@tauri-apps/api/core';
import {
  LEGACY_PROJECT_FRAME_CONTENT_TYPE,
  SHARE_LINK_TOKEN_HEADER
} from '@openzcad/shared';
import {
  assertCloudFunctionsEnabled,
  openCloudRequest,
  releaseAfterBody
} from './cloudMode';
import { hasSendCheck, runSendCheck } from './sendChecks';
import {
  NATIVE_PREPARED_HEADER,
  isIosShell,
  nativePrepare,
  shellRequestBody
} from './nativeShell';
import {
  checkOutboundRequest,
  declaredProjectContext,
  checkProjectRequest,
  type ResolvedProjectRequest
} from './projectWriteGate';
import type { ExactExportPlanState } from '../hooks/useExactExportPlans';
import { exactExportControls } from './exactExportScope';

export type DesktopMenuCommand =
  | 'open-model'
  | 'save-project'
  | 'export-step'
  | 'export-mesh'
  | 'undo'
  | 'redo'
  | 'settings';

interface NativeCadFile {
  name: string;
  bytes: number[];
}

interface TauriWindow extends Window {
  __TAURI_INTERNALS__?: unknown;
}

interface NativeApiResponse {
  status: number;
  contentType?: string;
  body: number[];
}

/** The hosted service the desktop app talks to; it has no origin of its own. */
export const CLOUD_API_ORIGIN = 'https://zcad.app';
const CLOUD_SOCKET_ORIGIN = 'wss://zcad.app';

export interface DesktopAuthPollResult {
  status: 'pending' | 'authorized';
  session?: {
    userId: string;
    displayName: string;
    email?: string;
    mode: 'email-code';
  };
}

export function isDesktopApp(): boolean {
  return (
    typeof window !== 'undefined' &&
    '__TAURI_INTERNALS__' in (window as TauriWindow)
  );
}

async function requestBodyBytes(body: BodyInit | null | undefined) {
  if (body === undefined || body === null) {
    return undefined;
  }
  if (typeof body === 'string') {
    return Array.from(new TextEncoder().encode(body));
  }
  if (body instanceof Blob) {
    return Array.from(new Uint8Array(await body.arrayBuffer()));
  }
  if (body instanceof ArrayBuffer) {
    return Array.from(new Uint8Array(body));
  }
  if (ArrayBuffer.isView(body)) {
    return Array.from(
      new Uint8Array(body.buffer, body.byteOffset, body.byteLength)
    );
  }
  throw new Error('This request body is not supported by the desktop client.');
}

function apiPath(input: RequestInfo | URL): string {
  if (typeof input !== 'string' && !(input instanceof URL)) {
    throw new Error('Desktop API requests must use a URL or path.');
  }
  const value = String(input);
  if (value.startsWith('/api/')) {
    return value;
  }
  const url = new URL(value);
  if (url.origin !== CLOUD_API_ORIGIN || !url.pathname.startsWith('/api/')) {
    throw new Error('The desktop API destination is not allowed.');
  }
  return `${url.pathname}${url.search}`;
}

/**
 * The native app has no credential left that can be refreshed: its access
 * token was refused and its refresh credential is gone, expired or revoked.
 * Only signing in again opens the room; every other ticket failure is
 * transient. Rust reports it with this exact message
 * (`desktop_collaboration_url` in `desktop_auth.rs`).
 */
const NATIVE_SIGN_IN_REQUIRED_MESSAGE =
  'Sign in before starting live collaboration.';

export class NativeSignInRequiredError extends Error {
  constructor() {
    super(NATIVE_SIGN_IN_REQUIRED_MESSAGE);
    this.name = 'NativeSignInRequiredError';
  }
}

/**
 * Asks Rust to exchange its in-memory bearer credential for a one-use room
 * ticket. Only the fixed-origin WebSocket URL crosses back into the WebView.
 * Rust refreshes an expired access token first; a
 * {@link NativeSignInRequiredError} means no credential could be refreshed.
 */
export async function desktopCollaborationUrl(
  projectId: string
): Promise<string> {
  assertCloudFunctionsEnabled();
  let value: string;
  if (isIosShell()) {
    value = await shellCollaborationUrl(projectId);
  } else {
    if (!isDesktopApp()) {
      throw new Error(
        'Desktop collaboration is only available in the macOS app.'
      );
    }
    const { invoke } = await import('@tauri-apps/api/core');
    try {
      value = await invoke<string>('desktop_collaboration_url', {
        projectId
      });
    } catch (error) {
      if (error === NATIVE_SIGN_IN_REQUIRED_MESSAGE) {
        throw new NativeSignInRequiredError();
      }
      throw error;
    }
  }
  assertCloudFunctionsEnabled();
  const url = new URL(value);
  const expectedPath = `/api/projects/${encodeURIComponent(projectId)}/collaboration`;
  const tickets = url.searchParams.getAll('ticket');
  if (
    url.origin !== CLOUD_SOCKET_ORIGIN ||
    url.pathname !== expectedPath ||
    url.hash !== '' ||
    Array.from(url.searchParams.keys()).some((key) => key !== 'ticket') ||
    tickets.length !== 1 ||
    !/^[A-Za-z0-9_-]{43}$/.test(tickets[0]!)
  ) {
    throw new Error('The native collaboration URL is not allowed.');
  }
  return url.toString();
}

/**
 * The iPhone and iPad app's room URL: a one-use ticket fetched through the
 * native proxy with a readied credential, as the desktop's Rust fetches it
 * (`desktop_collaboration_url`). The ticket ends up in the socket URL either
 * way, so it reaching the page widens nothing.
 */
async function shellCollaborationUrl(projectId: string): Promise<string> {
  const path = `/api/projects/${encodeURIComponent(projectId)}/collaboration/ticket`;
  for (let attempt = 0; ; attempt += 1) {
    const handle = await nativePrepare();
    if (handle === null) {
      throw new NativeSignInRequiredError();
    }
    const response = await fetch(path, {
      method: 'POST',
      headers: { [NATIVE_PREPARED_HEADER]: handle },
      credentials: 'omit',
      redirect: 'error'
    });
    // The proxy readies a fresh credential for the retry; a second refusal
    // means none could be refreshed.
    if (response.status === 401 && attempt === 0) continue;
    if (response.status === 401) throw new NativeSignInRequiredError();
    if (!response.ok) {
      throw new Error('Live collaboration is unavailable.');
    }
    const issued = (await response.json()) as {
      ticket?: unknown;
      expiresAt?: unknown;
    };
    const now = Date.now();
    if (
      typeof issued.ticket !== 'string' ||
      !/^[A-Za-z0-9_-]{43}$/.test(issued.ticket) ||
      typeof issued.expiresAt !== 'number' ||
      issued.expiresAt <= now ||
      issued.expiresAt > now + 120_000
    ) {
      throw new Error('The collaboration ticket response was invalid.');
    }
    const url = new URL(
      `/api/projects/${encodeURIComponent(projectId)}/collaboration`,
      CLOUD_SOCKET_ORIGIN
    );
    url.searchParams.set('ticket', issued.ticket);
    return url.toString();
  }
}

interface NativeBlobStreamStart {
  status: number;
  contentType?: string | null;
  contentLength?: number | null;
  /** Set for a 200 body, which stays in Rust until read. */
  streamId?: string | null;
  body: number[];
}

type NativeInvoke = typeof tauriInvoke;

/**
 * The download routes Rust streams instead of buffering
 * (`blob_stream_destination` in `desktop_auth.rs`, which has the final say):
 * a share link's anonymous read, a member's read of a project's blob, and
 * authenticated archived artifact and account export downloads. A
 * 128 MiB import source or mesh payload is larger than the buffered bridge's
 * 50 MiB response cap.
 */
const NATIVE_BLOB_STREAM_PATH =
  /^\/api\/e2ee\/(?:share|projects)\/[A-Za-z0-9_-]{1,256}\/blobs\/[0-9a-f]{32}$/;
const NATIVE_ARTIFACT_STREAM_PATH =
  /^\/api\/artifacts\/[A-Za-z0-9_-]{1,256}\/download$/;

/** An encrypted share blob read with its link's token in a header. */
const NATIVE_SHARE_BLOB_STREAM_PATH =
  /^\/api\/e2ee\/share\/blobs\/[0-9a-f]{32}$/;

/**
 * The share-link token Rust forwards as `SHARE_LINK_TOKEN_HEADER`
 * (`share_link_destination` in `desktop_auth.rs`); null when there is none.
 * A malformed one is dropped, as the Worker would treat it: the read then
 * finds no link, rather than failing in the bridge.
 */
function nativeShareToken(headers: Headers): string | null {
  const token = headers.get(SHARE_LINK_TOKEN_HEADER);
  return token !== null && /^[A-Za-z0-9_-]{1,256}$/.test(token) ? token : null;
}

function isNativeBlobStreamPath(
  path: string,
  shareToken: string | null
): boolean {
  if (shareToken !== null) return NATIVE_SHARE_BLOB_STREAM_PATH.test(path);
  return (
    NATIVE_BLOB_STREAM_PATH.test(path) ||
    NATIVE_ARTIFACT_STREAM_PATH.test(path) ||
    path === '/api/account/export'
  );
}

function abortError(): DOMException {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function nativeChunk(value: unknown): Uint8Array<ArrayBuffer> {
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  if (ArrayBuffer.isView(value)) {
    return new Uint8Array(
      value.buffer,
      value.byteOffset,
      value.byteLength
    ).slice();
  }
  if (Array.isArray(value)) return Uint8Array.from(value as number[]);
  throw new Error('The OpenZCAD cloud download returned invalid data.');
}

function nativeError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

/**
 * Native blob streams open at once: Rust's own limit
 * (`MAX_NATIVE_BLOB_STREAMS`), which refuses a fifth outright. Callers past it
 * wait here for a slot instead, so a shelf of encrypted thumbnails, each its
 * own download, all load (#938 review).
 */
const NATIVE_BLOB_STREAM_SLOTS = 4;
/**
 * A body nobody has read for this long is let go, as Rust lets go of an unread
 * stream (`NATIVE_BLOB_STREAM_UNREAD`), so an abandoned response cannot hold a
 * slot for good.
 */
const NATIVE_BLOB_STREAM_UNREAD_MS = 60_000;
let nativeBlobStreamsOpen = 0;
const nativeBlobStreamWaiters: (() => void)[] = [];

function releaseNativeBlobStreamSlot(): void {
  // A waiting caller takes the slot over; otherwise it is free again.
  const next = nativeBlobStreamWaiters.shift();
  if (next) next();
  else nativeBlobStreamsOpen -= 1;
}

/**
 * A slot for one native stream, now or once one frees up; its release runs
 * once. A caller whose signal aborts while waiting leaves the queue.
 */
function nativeBlobStreamSlot(signal: AbortSignal): Promise<() => void> {
  if (signal.aborted) return Promise.reject(abortError());
  const held = (): (() => void) => {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      releaseNativeBlobStreamSlot();
    };
  };
  if (nativeBlobStreamsOpen < NATIVE_BLOB_STREAM_SLOTS) {
    nativeBlobStreamsOpen += 1;
    return Promise.resolve(held());
  }
  return new Promise((resolve, reject) => {
    function granted(): void {
      signal.removeEventListener('abort', aborted);
      resolve(held());
    }
    function aborted(): void {
      const index = nativeBlobStreamWaiters.indexOf(granted);
      if (index >= 0) nativeBlobStreamWaiters.splice(index, 1);
      reject(abortError());
    }
    nativeBlobStreamWaiters.push(granted);
    signal.addEventListener('abort', aborted, { once: true });
  });
}

/**
 * A blob download whose body Rust holds and hands over one bounded piece per
 * read of this response, keeping only a few network chunks ahead of the
 * reader, so the caller's own size cap bounds what the WebView buffers and
 * every piece is progress for its idle budget. Cancelling the body or
 * aborting `signal` ends the native download. At most
 * `NATIVE_BLOB_STREAM_SLOTS` run at once; later ones wait their turn.
 */
async function nativeBlobStream(
  invoke: NativeInvoke,
  path: string,
  signal: AbortSignal,
  shareToken: string | null
): Promise<Response> {
  const releaseSlot = await nativeBlobStreamSlot(signal);
  let started: NativeBlobStreamStart;
  try {
    assertCloudFunctionsEnabled();
    if (signal.aborted) throw abortError();
    started = await invoke<NativeBlobStreamStart>(
      'desktop_blob_stream_open',
      shareToken ? { path, shareToken } : { path }
    );
  } catch (error) {
    releaseSlot();
    throw error;
  }
  const streamId = started.streamId ?? null;
  let finished = false;
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let unread: ReturnType<typeof setTimeout> | undefined;
  function release(): boolean {
    if (finished) return false;
    finished = true;
    clearTimeout(unread);
    signal.removeEventListener('abort', aborted);
    return true;
  }
  function cancelNative(): void {
    if (streamId === null) {
      releaseSlot();
      return;
    }
    // The slot frees only once Rust has let go, so the next open fits.
    void Promise.resolve()
      .then(() => invoke('desktop_blob_stream_cancel', { streamId }))
      .catch(() => undefined)
      .finally(releaseSlot);
  }
  function aborted(): void {
    if (!release()) return;
    cancelNative();
    controller?.error(abortError());
  }
  function watchUnread(): void {
    clearTimeout(unread);
    unread = setTimeout(() => {
      if (!release()) return;
      cancelNative();
      controller?.error(
        new Error('The OpenZCAD cloud download was abandoned unread.')
      );
    }, NATIVE_BLOB_STREAM_UNREAD_MS);
  }
  try {
    assertCloudFunctionsEnabled();
  } catch (error) {
    release();
    cancelNative();
    throw error;
  }
  if (signal.aborted) {
    release();
    cancelNative();
    throw abortError();
  }
  const headers = new Headers();
  if (started.contentType) headers.set('content-type', started.contentType);
  if (streamId === null) {
    finished = true;
    releaseSlot();
    return new Response(new Uint8Array(started.body), {
      status: started.status,
      headers
    });
  }
  if (typeof started.contentLength === 'number') {
    headers.set('content-length', String(started.contentLength));
  }
  signal.addEventListener('abort', aborted, { once: true });
  watchUnread();
  const body = new ReadableStream<Uint8Array>(
    {
      start(streamController) {
        controller = streamController;
      },
      async pull(streamController) {
        // A read in flight is not unread; Rust's idle timeout bounds it.
        clearTimeout(unread);
        let chunk: Uint8Array<ArrayBuffer>;
        try {
          chunk = nativeChunk(
            await invoke<unknown>('desktop_blob_stream_read', { streamId })
          );
        } catch (error) {
          // Rust has released a stream whose read failed.
          if (release()) {
            releaseSlot();
            streamController.error(nativeError(error));
          }
          return;
        }
        if (finished) return;
        if (chunk.byteLength === 0) {
          // Rust has released a stream at its end.
          release();
          releaseSlot();
          streamController.close();
          return;
        }
        streamController.enqueue(chunk);
        watchUnread();
      },
      cancel() {
        if (release()) cancelNative();
      }
    },
    // Read only when the caller asks: Rust holds the rest of the body.
    { highWaterMark: 0 }
  );
  return new Response(body, { status: started.status, headers });
}

interface NativeApiRequest {
  method: string;
  path: string;
  contentType?: string;
  body?: number[];
  shareToken?: string;
  /**
   * The handle `desktop_prepare_access` returned for this send (empty when
   * it readied none): Rust sends with exactly the credential it readied
   * then, for that signed-in session and this one send, or answers 401
   * locally; it hands a 401 back instead of refreshing and replaying.
   */
  prepared?: string;
}

/**
 * A request that writes a project, or any request with a send check,
 * through Rust. Rust would otherwise
 * refresh an expiring credential before the send, and refresh and replay
 * the request after a 401: requests to the account of their own, each an
 * await the gate's check could not follow. So the credential is readied
 * first, in a native call of its own (`desktop_prepare_access`), which
 * answers an opaque handle bound to that credential as it is then, the
 * signed-in session and one send; then the gate checks the request
 * synchronously immediately before the send (`checkProjectRequest`), with
 * nothing awaited in between; and Rust sends it with exactly that
 * credential (`prepared`), never the one it holds at the send, or answers
 * 401 itself when the session changed or the credential expired. A 401
 * after a credential was ready readies a fresh one and is retried once,
 * checked again immediately before that send: the gate and the sender's
 * send check both, so a lock during the refresh sends nothing more.
 */
async function sendNativeProjectRequest(
  invoke: NativeInvoke,
  native: NativeApiRequest,
  request: ResolvedProjectRequest,
  signal: AbortSignal,
  init: RequestInit
): Promise<NativeApiResponse> {
  for (let attempt = 0; ; attempt += 1) {
    // A desktop host without a credential answers its own 401 below.
    const handle = await invoke<string | null>('desktop_prepare_access');
    const ready = typeof handle === 'string' && handle !== '';
    if (signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    // Immediately before the native send, after loading Tauri, reading
    // the body and readying the credential: a pin, an unresolved switch
    // or a reset noted meanwhile sends nothing. Nothing is awaited
    // between this check and the invoke.
    checkProjectRequest(request);
    // The sender's own check (a key operation's lock guard), likewise.
    runSendCheck(init);
    const result = await invoke<NativeApiResponse>('desktop_api_request', {
      request: { ...native, prepared: ready ? handle : '' }
    });
    if (result.status !== 401 || !ready || attempt > 0) return result;
    if (signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
  }
}

function importTauriCore() {
  return import('@tauri-apps/api/core');
}
let tauriCoreModule: ReturnType<typeof importTauriCore> | undefined;

/** One import shared by concurrent requests (a shelf of blob reads). */
function tauriCore(): ReturnType<typeof importTauriCore> {
  return (tauriCoreModule ??= importTauriCore());
}

/**
 * Routes cloud requests through Rust so bearer credentials never enter the
 * WebView, localStorage, URLs, logs, or frontend bundles.
 *
 * A request that writes a project this tab may not write, or carries
 * plaintext of a project this device holds as encrypted, is refused
 * (`projectWriteGate.ts`): resolved from the request's own context first,
 * then checked again synchronously immediately before `fetch` or the
 * native invoke, after every await here (for a project request, after
 * its native credential is readied: `sendNativeProjectRequest`), with
 * nothing awaited between that check and the send.
 */
export async function desktopFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  // Refused early, before anything is awaited, and again at the send.
  const request = checkOutboundRequest(input, init);
  return sendCloudRequest(input, init, request);
}

async function sendCloudRequest(
  input: RequestInfo | URL,
  init: RequestInit,
  request: ResolvedProjectRequest
): Promise<Response> {
  // Released once the response settles and its body is read out, so a
  // caller that never aborts its own signal leaves nothing listening on the
  // offline switch (#2816).
  const lifetime = openCloudRequest(init.signal);
  let response: Response;
  try {
    response = await sendCloudRequestWith(
      input,
      init,
      request,
      lifetime.signal
    );
  } catch (error) {
    lifetime.release();
    throw error;
  }
  return releaseAfterBody(response, lifetime);
}

async function sendCloudRequestWith(
  input: RequestInfo | URL,
  init: RequestInit,
  request: ResolvedProjectRequest,
  signal: AbortSignal
): Promise<Response> {
  if (isIosShell()) {
    return sendShellRequest(input, init, request, signal);
  }
  if (!isDesktopApp()) {
    // A request its sender stopped (a "Don't use AI" given meanwhile, say)
    // never leaves, whatever the fetch in use does with a spent signal.
    if (signal.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    // Immediately before the send: nothing is awaited in between.
    checkProjectRequest(request);
    runSendCheck(init);
    return fetch(input, { ...init, signal });
  }
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  const headers = new Headers(init.headers);
  const { invoke } = await tauriCore();
  let path = apiPath(input);
  // A share-link read's token goes to Rust beside the path, which sends it
  // in the same header and never in the URL that request logs record. The
  // web assets ship inside the app, so the native host always takes it.
  const shareToken = nativeShareToken(headers);
  // Older native hosts forward content-type only. Query negotiation keeps
  // browser-side legacy decoding available without a native protocol upgrade.
  if (
    (init.method ?? 'GET').toUpperCase() === 'GET' &&
    headers.get('accept') === LEGACY_PROJECT_FRAME_CONTENT_TYPE &&
    /^\/api\/projects\/[^/?]+(?:\/revisions\/[^/?]+)?(?:\?|$)/.test(path)
  ) {
    const raw = new URL(path, CLOUD_API_ORIGIN);
    raw.searchParams.set('storage', 'raw');
    path = raw.pathname + raw.search;
  }
  if (
    (init.method ?? 'GET').toUpperCase() === 'GET' &&
    (init.body === undefined || init.body === null) &&
    isNativeBlobStreamPath(path, shareToken)
  ) {
    return nativeBlobStream(invoke, path, signal, shareToken);
  }
  const body = await requestBodyBytes(init.body);
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  const native: NativeApiRequest = {
    method: init.method ?? 'GET',
    path,
    contentType: headers.get('content-type') ?? undefined,
    body,
    ...(shareToken ? { shareToken } : {})
  };
  let result: NativeApiResponse;
  // Only a request that names no project, carries none of a project's
  // content and has no send check may be refreshed and replayed by Rust;
  // every request with a project, declared or named, is readied, checked
  // and sent once. So is a new plaintext project, a name-only create
  // included: the account's post-quantum floor is checked after its
  // credential is readied. So is an account write with a send check (a key
  // operation's lock guard, `writeRequest`): Rust's own retry after a 401
  // would send it again without the guard, after a lock meanwhile (#2618).
  if (
    request.projectId === null &&
    declaredProjectContext(init) === undefined &&
    request.newProject === undefined &&
    !hasSendCheck(init)
  ) {
    // Immediately before the native send, after loading Tauri and reading
    // the body. Nothing is awaited between this check and the invoke.
    checkProjectRequest(request);
    runSendCheck(init);
    result = await invoke<NativeApiResponse>('desktop_api_request', {
      request: native
    });
  } else {
    result = await sendNativeProjectRequest(
      invoke,
      native,
      request,
      signal,
      init
    );
  }
  assertCloudFunctionsEnabled();
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  return new Response(new Uint8Array(result.body), {
    status: result.status,
    headers: result.contentType
      ? { 'content-type': result.contentType }
      : undefined
  });
}

/** A GET of a project document that asks for its legacy frame. */
function rawStoragePath(path: string, init: RequestInit): string {
  const headers = new Headers(init.headers);
  if (
    (init.method ?? 'GET').toUpperCase() === 'GET' &&
    headers.get('accept') === LEGACY_PROJECT_FRAME_CONTENT_TYPE &&
    /^\/api\/projects\/[^/?]+(?:\/revisions\/[^/?]+)?(?:\?|$)/.test(path)
  ) {
    const raw = new URL(path, CLOUD_API_ORIGIN);
    raw.searchParams.set('storage', 'raw');
    return raw.pathname + raw.search;
  }
  return path;
}

/**
 * The iPhone and iPad app (ADR-026): `/api/*` on its private origin goes to
 * the native proxy, which attaches the session's credential. A project
 * request carries a single-send handle readied just before it, as the
 * desktop's `sendNativeProjectRequest` does, and every project request
 * carries the header, empty when nothing was readied.
 */
async function sendShellRequest(
  input: RequestInfo | URL,
  init: RequestInit,
  request: ResolvedProjectRequest,
  signal: AbortSignal
): Promise<Response> {
  if (signal.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
  // The proxy forwards the content type and share token only, as the
  // desktop's Rust client does, so legacy frames are asked for by query.
  const path = rawStoragePath(apiPath(input), init);
  const body = await shellRequestBody(init.body);
  // Each send gets its own headers: a page-set handle is never forwarded,
  // and only the one readied for this send is added.
  const send = (handle?: string) => {
    const headers = new Headers(init.headers);
    headers.delete(NATIVE_PREPARED_HEADER);
    if (handle !== undefined) headers.set(NATIVE_PREPARED_HEADER, handle);
    // The sender's own check, after every await before this send.
    runSendCheck(init);
    return fetch(path, {
      ...init,
      body: body as BodyInit | undefined,
      headers,
      credentials: 'omit',
      redirect: 'error',
      signal
    });
  };
  let response: Response;
  // As the desktop's: a request the proxy would refresh and replay by itself
  // after a 401 names no project and has no send check (#2618).
  if (
    request.projectId === null &&
    declaredProjectContext(init) === undefined &&
    request.newProject === undefined &&
    !hasSendCheck(init)
  ) {
    // Immediately before the send: nothing is awaited in between.
    checkProjectRequest(request);
    response = await send();
  } else {
    for (let attempt = 0; ; attempt += 1) {
      const handle = await nativePrepare();
      if (signal.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }
      checkProjectRequest(request);
      response = await send(handle ?? '');
      if (response.status !== 401 || handle === null || attempt > 0) break;
    }
  }
  assertCloudFunctionsEnabled();
  return response;
}

export async function startDesktopSignIn(): Promise<{
  expiresInSeconds: number;
  userCode: string;
}> {
  assertCloudFunctionsEnabled();
  if (!isDesktopApp()) {
    throw new Error('Desktop sign-in is only available in the macOS app.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const result = await invoke<{
    expiresInSeconds: number;
    userCode: string;
  }>('start_desktop_sign_in');
  assertCloudFunctionsEnabled();
  return result;
}

export async function pollDesktopSignIn(): Promise<DesktopAuthPollResult> {
  assertCloudFunctionsEnabled();
  if (!isDesktopApp()) {
    throw new Error('Desktop sign-in is only available in the macOS app.');
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const result = await invoke<DesktopAuthPollResult>('poll_desktop_sign_in');
  assertCloudFunctionsEnabled();
  return result;
}

/**
 * Opens an external page in the system browser from the desktop app.
 * WKWebView ignores `target="_blank"` (the shell has no new-window handler),
 * so links the desktop app must follow go through native code, which opens
 * only an exact allowlisted URL (apps/desktop/src-tauri/src/external_links.rs).
 * Returns false outside the desktop app, where a plain anchor works.
 */
export async function openExternalUrl(url: string): Promise<boolean> {
  if (!isDesktopApp()) {
    return false;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('open_external_url', { url });
  return true;
}

export async function cancelDesktopSignIn(): Promise<void> {
  if (!isDesktopApp()) {
    return;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  await invoke('cancel_desktop_sign_in');
}

function contentTypeFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.stl')) return 'model/stl';
  if (lower.endsWith('.dxf')) return 'image/vnd.dxf';
  if (lower.endsWith('.igs') || lower.endsWith('.iges')) return 'model/iges';
  return 'model/step';
}

export function nativeCadFile(value: NativeCadFile): File {
  return new File([Uint8Array.from(value.bytes)], value.name, {
    type: contentTypeFor(value.name)
  });
}

export async function openDesktopCadFile(): Promise<File | null> {
  if (!isDesktopApp()) {
    return null;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  const selected = await invoke<NativeCadFile | null>('open_cad_file');
  return selected ? nativeCadFile(selected) : null;
}

/**
 * The browser's save: a download, or the share sheet on a touch screen.
 * False when the person dismissed the sheet, so the caller reports a
 * cancelled export as it would a cancelled desktop save dialog.
 */
async function downloadBlobFile(
  fileName: string,
  contents: BlobPart,
  contentType: string,
  left?: AbortSignal
): Promise<boolean> {
  const outcome = await saveFile(
    fileName,
    new Blob([contents], { type: contentType }),
    undefined,
    left
  );
  return outcome !== 'cancelled';
}

export async function saveCadTextFile(
  suggestedName: string,
  format: 'step' | 'igs' | 'stl' | 'dxf' | 'svg',
  contents: string,
  /** Aborts when the page that asked for the file is left (`saveFile`). */
  left?: AbortSignal
): Promise<boolean> {
  if (!isDesktopApp()) {
    return downloadBlobFile(
      suggestedName,
      contents,
      format === 'step'
        ? 'model/step'
        : format === 'igs'
          ? 'model/iges'
          : format === 'dxf'
            ? 'image/vnd.dxf'
            : format === 'svg'
              ? 'image/svg+xml'
              : 'model/stl',
      left
    );
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<boolean>('save_cad_file', {
    suggestedName,
    format,
    contents
  });
}

const BINARY_EXPORT_CONTENT_TYPES = {
  stl: 'model/stl',
  '3mf': 'model/3mf',
  obj: 'model/obj',
  glb: 'model/gltf-binary',
  // PLY has no registered media type, so it keeps the generic one — the
  // same mapping `inferContentType` in model.ts uses for `.ply` files.
  ply: 'application/octet-stream',
  png: 'image/png',
  pdf: 'application/pdf'
} as const;

export type CadBinaryExportFormat = keyof typeof BINARY_EXPORT_CONTENT_TYPES;

/**
 * Binary twin of `saveCadTextFile` for mesh exports. Bytes cross into Rust
 * as a plain array, the same shape `open_cad_file` already uses in the
 * other direction.
 */
export async function saveCadBinaryFile(
  suggestedName: string,
  format: CadBinaryExportFormat,
  contents: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  if (!isDesktopApp()) {
    return downloadBlobFile(
      suggestedName,
      contents,
      BINARY_EXPORT_CONTENT_TYPES[format]
    );
  }
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<boolean>('save_cad_binary_file', {
    suggestedName,
    format,
    contents: Array.from(contents)
  });
}

/**
 * L09: the slicers the desktop shell can open a 3MF with, by the ids
 * `open_in_slicer` accepts (apps/desktop/src-tauri/src/slicer_handoff.rs).
 */
export const DESKTOP_SLICERS = [
  { id: 'bambu-studio', label: 'Bambu Studio' },
  { id: 'orcaslicer', label: 'OrcaSlicer' },
  { id: 'prusaslicer', label: 'PrusaSlicer' }
] as const;

export type DesktopSlicerId = (typeof DESKTOP_SLICERS)[number]['id'];

/**
 * L09 "Open in slicer" in the desktop app: the shell writes the 3MF to a
 * private hand-off folder and opens it with the chosen slicer, with no
 * server involved. Rejects with the shell's reason (the slicer is not
 * installed, say); returns false outside the desktop app.
 */
export async function openInDesktopSlicer(
  slicer: DesktopSlicerId,
  suggestedName: string,
  contents: Uint8Array<ArrayBuffer>
): Promise<boolean> {
  if (!isDesktopApp()) {
    return false;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    await invoke('open_in_slicer', {
      slicer,
      suggestedName,
      contents: Array.from(contents)
    });
  } catch (reason) {
    // The shell rejects with its message as a plain string.
    throw reason instanceof Error ? reason : new Error(String(reason));
  }
  return true;
}

export async function listenForDesktopMenu(
  handler: (command: DesktopMenuCommand) => void
): Promise<() => void> {
  if (!isDesktopApp()) {
    return () => undefined;
  }
  const { listen } = await import('@tauri-apps/api/event');
  return listen<DesktopMenuCommand>('openzcad://menu', (event) => {
    handler(event.payload);
  });
}

/**
 * #2459: the native menu items the workspace turns on and off, by command
 * id (`WORKSPACE_TOGGLED_MENU_ITEMS` in the shell, which refuses others).
 */
export type DesktopToggledMenuItem = Extract<DesktopMenuCommand, 'export-step'>;

/**
 * #2459: turns a native menu item on or off; nothing outside the desktop
 * app. The shell's refusal reaches the caller as an Error.
 */
export async function setDesktopMenuItemEnabled(
  id: DesktopToggledMenuItem,
  enabled: boolean
): Promise<void> {
  if (!isDesktopApp()) {
    return;
  }
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    await invoke('set_menu_item_enabled', { id, enabled });
  } catch (reason) {
    // The shell rejects with its message as a plain string.
    throw reason instanceof Error ? reason : new Error(String(reason));
  }
}

/**
 * #2459: whether the native File menu offers Export STEP…, by the rule the
 * web STEP and IGES controls follow (`exactExportControls`): off for a
 * reason known without the kernel (`syncReason`: a previewed version, an
 * empty scope) or for the refusal of the kernel's plan of the export (a
 * mesh reference alone has no exact solid). A plan that asks which row a
 * part uses leaves it on, as the web controls do. While the plan is unread,
 * being read or could not be read, or the plan is transient, it stays on:
 * the native menu cannot say "Checking…" and has no opening to read the
 * plan again on, and the click reads the plan itself and says why it
 * refuses.
 */
export function desktopExactExportMenuEnabled(
  syncReason: string | null,
  plan: ExactExportPlanState
): boolean {
  if (syncReason !== null) return false;
  if (plan.status !== 'ready') return true;
  // A plan of this device's moment (an import source not reachable yet, a
  // row that failed to solve for now) is read again by the click: the
  // native menu shows the plan without an opening to read it on.
  if (plan.plan.transient) return true;
  return exactExportControls(plan, null)?.unavailableReason == null;
}

export async function protectDesktopClose(
  shouldConfirm: () => boolean
): Promise<() => void> {
  if (!isDesktopApp()) {
    return () => undefined;
  }
  const { getCurrentWindow } = await import('@tauri-apps/api/window');
  const appWindow = getCurrentWindow();
  return appWindow.onCloseRequested(async (event) => {
    if (!shouldConfirm()) {
      return;
    }
    event.preventDefault();
    if (
      window.confirm(
        'OpenZCAD is still saving this project on this device. Close anyway?'
      )
    ) {
      await appWindow.destroy();
    }
  });
}

/** A device key pair the macOS Keychain holds; only public halves cross. */
export interface NativeDeviceKeys {
  keyId: string;
  signingPublicKey: Uint8Array;
  unlockPublicKey: Uint8Array;
}

/**
 * Sends one Keychain command. `guard` (the calling operation's, when it has
 * one) runs after the bridge loads and immediately before the command is
 * dispatched: an operation that ended meanwhile sends the Keychain nothing.
 */
async function invokeDeviceKeys<T>(
  command: string,
  args?: Record<string, unknown>,
  guard?: () => void
): Promise<T> {
  if (!isDesktopApp()) {
    throw new Error(
      'Keychain device keys are only available in the macOS app.'
    );
  }
  const { invoke } = await import('@tauri-apps/api/core');
  guard?.();
  return invoke<T>(command, args);
}

/**
 * A failed Keychain key creation. `keyId` names keys the host stored but
 * could not remove again; they stay in the Keychain until a later
 * `deleteNativeDeviceKeys(keyId)` succeeds, and this is their only name.
 */
export class NativeDeviceKeysError extends Error {
  constructor(
    message: string,
    readonly keyId: string | null
  ) {
    super(message);
    this.name = 'NativeDeviceKeysError';
  }
}

function nativeCreateError(error: unknown): unknown {
  if (typeof error !== 'object' || error === null) return error;
  const { message, keyId } = error as { message?: unknown; keyId?: unknown };
  if (typeof message !== 'string') return error;
  return new NativeDeviceKeysError(
    message,
    typeof keyId === 'string' ? keyId : null
  );
}

/**
 * Creates this desktop's device signing and unlock keys in the Keychain
 * (ADR-024, Unlock and devices). The private halves never enter the WebView.
 * `guard`, the caller's operation guard, runs as the command is dispatched,
 * after the bridge has loaded: what it throws creates nothing.
 */
export async function createNativeDeviceKeys(
  guard?: () => void
): Promise<NativeDeviceKeys> {
  const created = await invokeDeviceKeys<{
    keyId: string;
    signingPublicKey: number[];
    unlockPublicKey: number[];
  }>('create_device_keys', undefined, guard).catch((error: unknown) => {
    throw nativeCreateError(error);
  });
  return {
    keyId: created.keyId,
    signingPublicKey: Uint8Array.from(created.signingPublicKey),
    unlockPublicKey: Uint8Array.from(created.unlockPublicKey)
  };
}

/** ECDSA P-256/SHA-256 with the Keychain signing key: the 64-byte r || s. */
export async function signWithNativeDeviceKey(
  keyId: string,
  message: Uint8Array,
  guard?: () => void
): Promise<Uint8Array> {
  return Uint8Array.from(
    await invokeDeviceKeys<number[]>(
      'sign_with_device_key',
      { keyId, message: Array.from(message) },
      guard
    )
  );
}

/** The 32-byte ECDH secret between the Keychain unlock key and `peer`. */
export async function deriveWithNativeDeviceKey(
  keyId: string,
  peer: Uint8Array,
  guard?: () => void
): Promise<Uint8Array> {
  return Uint8Array.from(
    await invokeDeviceKeys<number[]>(
      'derive_with_device_key',
      { keyId, peer: Array.from(peer) },
      guard
    )
  );
}

/**
 * Removes every Keychain key under `keyId`: the P-256 keys and the
 * post-quantum seeds, if any.
 */
export async function deleteNativeDeviceKeys(keyId: string): Promise<void> {
  await invokeDeviceKeys<void>('delete_device_keys', { keyId });
}

/**
 * The post-quantum public keys of a Keychain device key (ADR-024,
 * post-quantum migration, stage (b)): the 1184-byte ML-KEM-768
 * encapsulation key and the 1952-byte ML-DSA-65 public key.
 */
export interface NativeDevicePqKeys {
  mlKemPublicKey: Uint8Array;
  mlDsaPublicKey: Uint8Array;
}

const ML_KEM_PUBLIC_KEY_BYTES = 1184;
const ML_DSA_PUBLIC_KEY_BYTES = 1952;
const ML_KEM_SECRET_BYTES = 32;
const ML_DSA_SIGNATURE_BYTES = 3309;

function malformedPqReply(what: string): Error {
  return new Error(`The macOS app returned a malformed ${what}.`);
}

/**
 * Exactly `length` bytes from a JSON byte array. `Uint8Array.from` would
 * wrap 256 to 0 and pass a short array through, so every element must be an
 * integer in 0..255 and the length must match.
 */
function nativeByteArray(
  value: unknown,
  length: number,
  what: string
): Uint8Array {
  if (!Array.isArray(value) || value.length !== length) {
    throw malformedPqReply(what);
  }
  // A plain loop over every index: `every` skips the holes of a sparse
  // array, which `Uint8Array.from` would then turn into zeros.
  for (let index = 0; index < length; index++) {
    const byte: unknown = (value as unknown[])[index];
    if (
      !(index in value) ||
      typeof byte !== 'number' ||
      !Number.isInteger(byte) ||
      byte < 0 ||
      byte > 255
    ) {
      throw malformedPqReply(what);
    }
  }
  return Uint8Array.from(value as number[]);
}

function nativePqKeys(value: unknown): NativeDevicePqKeys {
  if (typeof value !== 'object' || value === null) {
    throw malformedPqReply('post-quantum public key');
  }
  const { mlKemPublicKey, mlDsaPublicKey } = value as Record<string, unknown>;
  return {
    mlKemPublicKey: nativeByteArray(
      mlKemPublicKey,
      ML_KEM_PUBLIC_KEY_BYTES,
      'ML-KEM public key'
    ),
    mlDsaPublicKey: nativeByteArray(
      mlDsaPublicKey,
      ML_DSA_PUBLIC_KEY_BYTES,
      'ML-DSA public key'
    )
  };
}

/**
 * Gives the Keychain device key `keyId` its ML-KEM-768 and ML-DSA-65 keys
 * and returns their public halves. Keys it already has are kept, so calling
 * this again returns the same public keys.
 */
export async function createNativeDevicePqKeys(
  keyId: string,
  guard?: () => void
): Promise<NativeDevicePqKeys> {
  return nativePqKeys(
    await invokeDeviceKeys<unknown>('create_device_pq_keys', { keyId }, guard)
  );
}

/** The post-quantum public keys of `keyId`, or null when it has none yet. */
export async function nativeDevicePqPublicKeys(
  keyId: string,
  guard?: () => void
): Promise<NativeDevicePqKeys | null> {
  const keys = await invokeDeviceKeys<unknown>(
    'device_pq_public_keys',
    { keyId },
    guard
  );
  return keys === null ? null : nativePqKeys(keys);
}

/**
 * ML-KEM-768 decapsulation with the Keychain key: the 32-byte secret. The
 * host returns it as raw bytes, which arrive as an `ArrayBuffer` over the
 * custom-protocol IPC but as a JSON number array once Tauri falls back to
 * its postMessage interface (a WebView that blocks the `ipc:` scheme). Both
 * shapes are accepted; the array is copied and then zeroed, so the only
 * copy of the secret this returns is the caller's.
 */
export async function decapsulateWithNativeDeviceKey(
  keyId: string,
  ciphertext: Uint8Array,
  guard?: () => void
): Promise<Uint8Array> {
  const secret = await invokeDeviceKeys<unknown>(
    'decapsulate_with_device_key',
    { keyId, ciphertext: Array.from(ciphertext) },
    guard
  );
  if (secret instanceof ArrayBuffer) {
    if (secret.byteLength !== ML_KEM_SECRET_BYTES) {
      throw malformedPqReply('ML-KEM shared secret');
    }
    return new Uint8Array(secret);
  }
  try {
    return nativeByteArray(secret, ML_KEM_SECRET_BYTES, 'ML-KEM shared secret');
  } finally {
    if (Array.isArray(secret)) secret.fill(0);
  }
}

/**
 * A hedged ML-DSA-65 signature with the Keychain key under the FIPS 204
 * `context` string (at most 255 bytes): 3309 bytes.
 */
export async function signPqWithNativeDeviceKey(
  keyId: string,
  message: Uint8Array,
  context: Uint8Array,
  guard?: () => void
): Promise<Uint8Array> {
  return nativeByteArray(
    await invokeDeviceKeys<unknown>(
      'sign_pq_with_device_key',
      {
        keyId,
        message: Array.from(message),
        context: Array.from(context)
      },
      guard
    ),
    ML_DSA_SIGNATURE_BYTES,
    'ML-DSA signature'
  );
}
