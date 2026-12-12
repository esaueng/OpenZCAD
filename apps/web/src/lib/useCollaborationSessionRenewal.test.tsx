/**
 * The room ends a socket whose session ended with close code 4401. A native
 * access token expires every 15 minutes while its session can still be
 * refreshed, so the hook renews once (a fresh native ticket, or in a browser
 * a check of the session cookie) and asks the person to sign in only when
 * that renewal is refused for authentication. It never loops.
 */
import { act, renderHook } from '@testing-library/react';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import {
  COLLABORATION_SESSION_ENDED_CLOSE_CODE,
  toUserId,
  type AuthSession,
  type CollaborationServerMessage,
  type ProjectDocument
} from '@openzcad/shared';

const native = vi.hoisted(() => ({
  desktop: false,
  collaborationUrl: vi.fn<(projectId: string) => Promise<string>>()
}));

vi.mock('./desktopBridge', async (importOriginal) => {
  const actual = await importOriginal<typeof DesktopBridge>();
  return {
    ...actual,
    isDesktopApp: () => native.desktop,
    desktopCollaborationUrl: (projectId: string) =>
      native.collaborationUrl(projectId)
  };
});

import { NativeSignInRequiredError } from './desktopBridge';
import type * as DesktopBridge from './desktopBridge';
import {
  ROOM_SESSION_ENDED_MESSAGE,
  useCollaboration
} from './useCollaboration';
import { loadRoomSession } from './collaborationRoomLoader';

// The room session loads with a project's first join (#2861). Load it once
// up front, so each case's socket opens in the effect itself, as every join
// after the first does; `collaborationRoomLoad.test.tsx` covers the load.
beforeAll(async () => {
  await loadRoomSession();
});

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static instances: FakeWebSocket[] = [];

  readyState = FakeWebSocket.CONNECTING;
  readonly sent: string[] = [];
  private readonly listeners = new Map<
    string,
    Array<(event: { data?: string; code?: number }) => void>
  >();

  constructor(readonly url: string) {
    FakeWebSocket.instances.push(this);
  }

  addEventListener(
    type: string,
    listener: (event: { data?: string; code?: number }) => void
  ): void {
    const listeners = this.listeners.get(type) ?? [];
    listeners.push(listener);
    this.listeners.set(type, listeners);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close', {});
  }

  closeFromRoom(code: number): void {
    this.readyState = FakeWebSocket.CLOSED;
    this.emit('close', { code });
  }

  open(): void {
    this.readyState = FakeWebSocket.OPEN;
    this.emit('open', {});
  }

  receive(message: CollaborationServerMessage): void {
    this.emit('message', { data: JSON.stringify(message) });
  }

  private emit(type: string, event: { data?: string; code?: number }): void {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
}

const owner = toUserId('user_session_renewal');

function session(): AuthSession {
  return { userId: owner, displayName: 'Owner', mode: 'development' };
}

function admit(socket: FakeWebSocket, document: ProjectDocument): void {
  socket.open();
  socket.receive({
    type: 'state',
    members: [],
    document,
    role: 'owner',
    lease: null
  });
}

function render(document: ProjectDocument) {
  return renderHook(() =>
    useCollaboration({
      enabled: true,
      document,
      session: session(),
      onRemoteDocument: vi.fn(),
      onConflict: vi.fn()
    })
  );
}

/** Lets the renewal's promise chain settle under fake timers. */
async function settle(ms = 1_000): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

const sessionEnded = (socket: FakeWebSocket) =>
  act(() => socket.closeFromRoom(COLLABORATION_SESSION_ENDED_CLOSE_CODE));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWebSocket);
  native.desktop = false;
  native.collaborationUrl.mockReset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  FakeWebSocket.instances = [];
});

describe('browser', () => {
  it('reconnects once the session cookie is still signed in', async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        Response.json({ userId: owner })
    );
    vi.stubGlobal('fetch', fetch);
    const document = createProjectDocument('Renewed', owner);
    const { result } = render(document);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    expect(result.current.status).toBe('connecting');
    await settle();

    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[0]![0]).toBe('/api/session');
    expect(FakeWebSocket.instances).toHaveLength(2);
    // Admitted again: a later end renews again rather than prompting.
    admit(FakeWebSocket.instances[1]!, document);
    sessionEnded(FakeWebSocket.instances[1]!);
    await settle();
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(3);
  });

  it('asks to sign in, without reconnecting, when the session check is refused', async () => {
    const fetch = vi.fn(
      async () => new Response('{"error":"Sign in."}', { status: 401 })
    );
    vi.stubGlobal('fetch', fetch);
    const document = createProjectDocument('Signed out', owner);
    const { result } = render(document);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();

    expect(result.current.status).toBe('rejected');
    expect(result.current.failureReason).toBe(ROOM_SESSION_ENDED_MESSAGE);
    await settle(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(fetch).toHaveBeenCalledOnce();

    // A deliberate retry opens exactly one new connection.
    act(() => result.current.retryConnection());
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('renews at most once before a renewed connection is admitted', async () => {
    const fetch = vi.fn(async () => Response.json({ userId: owner }));
    vi.stubGlobal('fetch', fetch);
    const document = createProjectDocument('Ended twice', owner);
    const { result } = render(document);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();
    const renewed = FakeWebSocket.instances[1]!;
    renewed.open();
    // Ended again before the room admitted it.
    sessionEnded(renewed);
    await settle(60_000);

    expect(result.current.status).toBe('rejected');
    expect(result.current.failureReason).toBe(ROOM_SESSION_ENDED_MESSAGE);
    expect(fetch).toHaveBeenCalledOnce();
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('checks the session again after a transient failure, then asks to sign in when refused', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetch);
    const document = createProjectDocument('Offline check', owner);
    const { result } = render(document);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();
    expect(result.current.status).toBe('offline');
    expect(fetch).toHaveBeenCalledOnce();

    // The retry checks the session again; it never upgrades blind.
    await settle(10_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(result.current.status).toBe('rejected');
    expect(result.current.failureReason).toBe(ROOM_SESSION_ENDED_MESSAGE);
    await settle(60_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('checks the session again after a transient failure, then reconnects once when signed in', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockRejectedValueOnce(new TypeError('offline'))
      .mockResolvedValue(Response.json({ userId: owner }));
    vi.stubGlobal('fetch', fetch);
    const document = createProjectDocument('Back online', owner);
    const { result } = render(document);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();
    await settle(10_000);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(2);
    admit(FakeWebSocket.instances[1]!, document);
    await settle(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(result.current.status).not.toBe('rejected');
  });

  it('checks the session before retrying a renewed upgrade that failed', async () => {
    const fetch = vi
      .fn<() => Promise<Response>>()
      .mockResolvedValueOnce(Response.json({ userId: owner }))
      .mockResolvedValueOnce(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', fetch);
    const document = createProjectDocument('Upgrade refused', owner);
    const { result } = render(document);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();
    // Signed out in the moment between: the upgrade fails before opening.
    act(() => FakeWebSocket.instances[1]!.close());
    await settle(10_000);

    expect(fetch).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(result.current.status).toBe('rejected');
  });
});

describe('native apps', () => {
  const url = (ticket: string) =>
    `wss://zcad.app/api/projects/proj/collaboration?ticket=${ticket.repeat(43)}`;

  it('fetches a fresh ticket after a routine token expiry and reconnects', async () => {
    native.desktop = true;
    native.collaborationUrl
      .mockResolvedValueOnce(url('a'))
      .mockResolvedValueOnce(url('b'));
    const document = createProjectDocument('Native renewal', owner);
    const { result } = render(document);
    await settle(0);
    expect(FakeWebSocket.instances).toHaveLength(1);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();

    expect(native.collaborationUrl).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1]!.url).toBe(url('b'));
    admit(FakeWebSocket.instances[1]!, document);
    expect(result.current.status).not.toBe('rejected');
  });

  it('asks to sign in when the app has no credential left to refresh', async () => {
    native.desktop = true;
    native.collaborationUrl
      .mockResolvedValueOnce(url('a'))
      .mockRejectedValueOnce(new NativeSignInRequiredError());
    const document = createProjectDocument('Native signed out', owner);
    const { result } = render(document);
    await settle(0);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();

    expect(result.current.status).toBe('rejected');
    expect(result.current.failureReason).toBe(ROOM_SESSION_ENDED_MESSAGE);
    await settle(60_000);
    expect(native.collaborationUrl).toHaveBeenCalledTimes(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('retries a transient ticket failure, and stops at sign-in when no credential is left', async () => {
    native.desktop = true;
    native.collaborationUrl
      .mockResolvedValueOnce(url('a'))
      .mockRejectedValueOnce(new Error('Live collaboration is unavailable.'))
      .mockRejectedValueOnce(new NativeSignInRequiredError());
    const document = createProjectDocument('Native transient', owner);
    const { result } = render(document);
    await settle(0);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();
    expect(result.current.status).toBe('offline');
    await settle(10_000);

    expect(native.collaborationUrl).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe('rejected');
    expect(result.current.failureReason).toBe(ROOM_SESSION_ENDED_MESSAGE);
    await settle(60_000);
    expect(native.collaborationUrl).toHaveBeenCalledTimes(3);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('retries a transient ticket failure, then reconnects once', async () => {
    native.desktop = true;
    native.collaborationUrl
      .mockResolvedValueOnce(url('a'))
      .mockRejectedValueOnce(new Error('Live collaboration is unavailable.'))
      .mockResolvedValueOnce(url('c'));
    const document = createProjectDocument('Native recovers', owner);
    const { result } = render(document);
    await settle(0);
    admit(FakeWebSocket.instances[0]!, document);

    sessionEnded(FakeWebSocket.instances[0]!);
    await settle();
    await settle(10_000);

    expect(native.collaborationUrl).toHaveBeenCalledTimes(3);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(FakeWebSocket.instances[1]!.url).toBe(url('c'));
    admit(FakeWebSocket.instances[1]!, document);
    expect(result.current.status).not.toBe('rejected');
  });

  it('asks to sign in, rather than retrying, when an ordinary reconnect finds no credential', async () => {
    native.desktop = true;
    native.collaborationUrl
      .mockResolvedValueOnce(url('a'))
      .mockRejectedValueOnce(new NativeSignInRequiredError());
    const document = createProjectDocument('Native dropped', owner);
    const { result } = render(document);
    await settle(0);
    admit(FakeWebSocket.instances[0]!, document);

    // A plain network drop, then the app has no credential left.
    act(() => FakeWebSocket.instances[0]!.close());
    await settle(10_000);

    expect(result.current.status).toBe('rejected');
    expect(result.current.failureReason).toBe(ROOM_SESSION_ENDED_MESSAGE);
    await settle(60_000);
    expect(native.collaborationUrl).toHaveBeenCalledTimes(2);
  });
});
