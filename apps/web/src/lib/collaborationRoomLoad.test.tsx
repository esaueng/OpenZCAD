/**
 * The room session (`collaborationRoom.ts`) loads when a room is first
 * joined (#2861). These cases hold that first load open, or fail it, to
 * check what the hook does meanwhile; the other `useCollaboration*` suites
 * load it up front and test the session itself.
 */
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type CollaborationServerMessage,
  type ProjectDocument
} from '@openzcad/shared';
import { useCollaboration } from './useCollaboration';
import {
  loadRoomSession,
  loadedRoomSession,
  type RoomSessionModule
} from './collaborationRoomLoader';

// Every effect here takes the first-load path: the module counts as not yet
// loaded, and each case decides what its load resolves to.
vi.mock('./collaborationRoomLoader', async (importOriginal) => {
  const actual = await importOriginal<{
    loadRoomSession: typeof loadRoomSession;
  }>();
  return {
    loadedRoomSession: vi.fn(() => null),
    loadRoomSession: vi.fn(actual.loadRoomSession)
  };
});

// An encrypted project's codec that never finishes loading: the hook must
// treat the project as encrypted from the effect onwards regardless. A case
// may make it fail instead.
const codec = vi.hoisted(() => ({
  load: vi.fn<() => Promise<never>>(() => new Promise<never>(() => undefined))
}));
vi.mock('./e2ee/encryptedRoomCodec', () => ({
  loadEncryptedRoomCodec: () => codec.load()
}));

class Socket extends EventTarget {
  static readonly OPEN = 1;
  static instances: Socket[] = [];
  readyState = 0;
  readonly sent: Array<{ type: string }> = [];
  constructor(readonly url: string) {
    super();
    Socket.instances.push(this);
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw) as { type: string });
  }
  close() {
    this.readyState = 3;
    this.dispatchEvent(new Event('close'));
  }
  receive(frame: CollaborationServerMessage) {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(frame) })
    );
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** The real session module, loaded past the mock. */
async function realSession(): Promise<RoomSessionModule> {
  return import('./collaborationRoom');
}

/** Lets a resolved load reach the effect that asked for it. */
async function flush() {
  await act(async () => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  });
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  sessionStorage.clear();
  localStorage.clear();
  Socket.instances = [];
  vi.stubGlobal('WebSocket', Socket);
  vi.stubGlobal('fetch', vi.fn());
  vi.mocked(loadRoomSession).mockClear();
  vi.mocked(loadedRoomSession).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function render(
  document: ProjectDocument,
  { encrypted = false }: { encrypted?: boolean } = {}
) {
  return renderHook(
    (props: { document: ProjectDocument; enabled: boolean }) =>
      useCollaboration({
        ...props,
        encrypted,
        session: {
          userId: toUserId('member'),
          displayName: 'Member',
          mode: 'development'
        },
        onRemoteDocument: vi.fn(),
        onConflict: vi.fn()
      }),
    { initialProps: { document, enabled: true } }
  );
}

function joinRoom(socket: Socket, document: ProjectDocument) {
  act(() => {
    socket.readyState = Socket.OPEN;
    socket.dispatchEvent(new Event('open'));
    socket.receive({
      type: 'state',
      members: [],
      document,
      role: 'editor',
      lease: null
    });
    socket.receive({
      type: 'lease-granted',
      lease: {
        projectId: document.projectId,
        leaseId: 'lazy_lease',
        clientId: sessionStorage.getItem('openzcad-collaboration-client')!,
        userId: toUserId('member'),
        expiresAt: Date.now() + 60_000
      }
    });
  });
}

const checkpointOptions = (document: ProjectDocument) => ({
  isCurrent: () => true,
  readDocument: () => document,
  applyDocument: vi.fn()
});

describe('the room session loads with the first join', () => {
  it('reports connecting while it loads, then joins and goes live', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });
    const document = createProjectDocument('Lazy room', toUserId('member'));
    const load = deferred<RoomSessionModule>();
    vi.mocked(loadRoomSession).mockReturnValueOnce(load.promise);
    const hook = render(document);

    expect(hook.result.current.status).toBe('connecting');
    expect(Socket.instances).toHaveLength(0);

    load.resolve(await realSession());
    await flush();
    expect(Socket.instances).toHaveLength(1);
    expect(hook.result.current.status).toBe('connecting');

    const socket = Socket.instances[0]!;
    joinRoom(socket, document);
    expect(socket.sent.map((frame) => frame.type)).toEqual([
      'hello',
      'lease-acquire'
    ]);
    expect(hook.result.current.status).toBe('live');
    expect(hook.result.current.lease?.leaseId).toBe('lazy_lease');
    expect(hook.result.current.role).toBe('editor');
    expect(hook.result.current.roomVersion).toBe(document.version);
    // The lease renews on a timer the session owns; leaving stops it.
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('never opens a socket or leaves a timer for an effect cleaned up while it loads', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });
    const document = createProjectDocument('Left room', toUserId('member'));
    const load = deferred<RoomSessionModule>();
    vi.mocked(loadRoomSession).mockReturnValueOnce(load.promise);
    const hook = render(document);
    expect(hook.result.current.status).toBe('connecting');

    hook.unmount();
    load.resolve(await realSession());
    await flush();

    expect(Socket.instances).toHaveLength(0);
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(Socket.instances).toHaveLength(0);
  });

  it('starts only the session of the project the effect now serves', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });
    const first = createProjectDocument('First room', toUserId('member'));
    const second = createProjectDocument('Second room', toUserId('member'));
    const firstLoad = deferred<RoomSessionModule>();
    vi.mocked(loadRoomSession).mockReturnValueOnce(firstLoad.promise);
    const hook = render(first);

    // The project changes while the first load is still out.
    hook.rerender({ document: second, enabled: true });
    await flush();
    expect(Socket.instances).toHaveLength(1);
    const socket = Socket.instances[0]!;
    expect(String(socket.url)).toContain(second.projectId);
    joinRoom(socket, second);
    expect(hook.result.current.status).toBe('live');

    // The first project's load lands late: it starts nothing, and the live
    // room keeps its own send and drain (a stale start would replace them).
    firstLoad.resolve(await realSession());
    await flush();
    expect(Socket.instances).toHaveLength(1);
    const edited = addPrimitiveFeature(second, {
      name: 'Late edit',
      primitiveKind: 'box',
      dimensions: { width: 2, depth: 2, height: 2 }
    });
    hook.rerender({ document: edited, enabled: true });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(socket.sent.map((frame) => frame.type)).toEqual([
      'hello',
      'lease-acquire',
      'document'
    ]);

    // Disabling the room leaves it offline.
    hook.rerender({ document: edited, enabled: false });
    expect(hook.result.current.status).toBe('offline');
    hook.unmount();
  });

  it('leaves no retry behind for a failed load once the room is left', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });
    const document = createProjectDocument('Left offline', toUserId('member'));
    vi.mocked(loadRoomSession).mockReturnValueOnce(
      Promise.reject(new TypeError('Failed to fetch'))
    );
    const hook = render(document);
    await flush();
    expect(hook.result.current.status).toBe('offline');

    hook.unmount();
    expect(vi.getTimerCount()).toBe(0);
    await act(async () => {
      await vi.runAllTimersAsync();
    });
    expect(vi.mocked(loadRoomSession)).toHaveBeenCalledTimes(1);
    expect(Socket.instances).toHaveLength(0);
  });

  it('leaves a room whose session failed to load offline, and Retry joins it', async () => {
    const document = createProjectDocument('Missing chunk', toUserId('member'));
    vi.mocked(loadRoomSession).mockReturnValueOnce(
      Promise.reject(
        new TypeError(
          'Failed to fetch dynamically imported module: https://app.test/assets/collaborationRoom-old.js'
        )
      )
    );
    const hook = render(document);
    await flush();

    expect(hook.result.current.status).toBe('offline');
    expect(hook.result.current.failureReason).toBeNull();
    expect(Socket.instances).toHaveLength(0);

    act(() => hook.result.current.retryConnection());
    expect(hook.result.current.status).toBe('connecting');
    await flush();
    expect(vi.mocked(loadRoomSession)).toHaveBeenCalledTimes(2);
    expect(Socket.instances).toHaveLength(1);
    joinRoom(Socket.instances[0]!, document);
    expect(hook.result.current.status).toBe('live');
    hook.unmount();
  });

  it('tries a failed load again on its own, as a socket reconnects', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });
    const document = createProjectDocument('Flaky link', toUserId('member'));
    vi.mocked(loadRoomSession).mockReturnValueOnce(
      Promise.reject(new TypeError('Failed to fetch'))
    );
    const hook = render(document);
    await flush();
    expect(hook.result.current.status).toBe('offline');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_499);
    });
    expect(vi.mocked(loadRoomSession)).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    await flush();
    expect(vi.mocked(loadRoomSession)).toHaveBeenCalledTimes(2);
    expect(Socket.instances).toHaveLength(1);
    expect(hook.result.current.status).toBe('connecting');
    hook.unmount();
  });

  // #2861 review: a codec that failed leaves its room offline, as before the
  // split; a retried download of the session must not say "connecting".
  it('keeps an encrypted room whose codec failed offline across a retried load', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
    });
    const logged = vi
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const locked = Promise.reject(new Error('Keys locked.'));
    // Handled at once, so a slow worker never reports it as unhandled; the
    // hook's own handler still runs.
    locked.catch(() => undefined);
    codec.load.mockReturnValueOnce(locked);
    const document = createProjectDocument('Locked keys', toUserId('member'));
    vi.mocked(loadRoomSession)
      .mockReturnValueOnce(Promise.reject(new TypeError('Failed to fetch')))
      .mockImplementationOnce(realSession);
    const hook = render(document, { encrypted: true });
    // The hook's codec import (the mocked module) and the codec's rejection
    // both settle here, before any timer can fire.
    await act(async () => {
      await import('./e2ee/encryptedRoomCodec');
      await locked.catch(() => undefined);
    });
    await flush();
    expect(codec.load).toHaveBeenCalledOnce();
    expect(hook.result.current.status).toBe('offline');
    // The codec's failure has settled before the retry fires: what the
    // retry then says is the only thing left to decide the status.
    expect(logged).toHaveBeenCalledWith(
      'Encrypted collaboration unavailable: Keys locked.'
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_500);
    });
    await flush();
    expect(vi.mocked(loadRoomSession)).toHaveBeenCalledTimes(2);
    expect(Socket.instances).toHaveLength(1);
    expect(hook.result.current.status).toBe('offline');
    hook.unmount();
  });

  it('fetches nothing while the browser is offline', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const document = createProjectDocument('No network', toUserId('member'));
    const hook = render(document);
    await flush();
    expect(vi.mocked(loadRoomSession)).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe('offline');
    expect(Socket.instances).toHaveLength(0);
    hook.unmount();
  });
});

describe('named saves while the room session loads', () => {
  it('refuses an encrypted project’s room save before the session exists', async () => {
    const document = createProjectDocument('Sealed', toUserId('member'));
    const load = deferred<RoomSessionModule>();
    vi.mocked(loadRoomSession).mockReturnValueOnce(load.promise);
    const hook = render(document, { encrypted: true });
    expect(Socket.instances).toHaveLength(0);

    let error: unknown;
    await act(async () => {
      error = await hook.result.current
        .saveCheckpoint(document, 'Named', checkpointOptions(document))
        .catch((caught: unknown) => caught);
    });
    expect((error as Error).message).toBe(
      'Encrypted projects save named versions to the account.'
    );
    expect(Socket.instances).toHaveLength(0);
    hook.unmount();
  });

  it('drains a plaintext save as a session that has not opened its socket would', async () => {
    const outcome = async (startLoaded: boolean) => {
      const document = createProjectDocument('Plain', toUserId('member'));
      const load = deferred<RoomSessionModule>();
      if (startLoaded) {
        vi.mocked(loadedRoomSession).mockReturnValueOnce(await realSession());
      } else {
        vi.mocked(loadRoomSession).mockReturnValueOnce(load.promise);
      }
      const hook = render(document);
      expect(Socket.instances).toHaveLength(startLoaded ? 1 : 0);
      let error: unknown;
      await act(async () => {
        error = await hook.result.current
          .saveCheckpoint(document, 'Named', checkpointOptions(document))
          .catch((caught: unknown) => caught);
      });
      hook.unmount();
      Socket.instances = [];
      return (error as Error).message;
    };
    const loading = await outcome(false);
    const unopened = await outcome(true);
    // The drain answers at once with no acknowledged edit in both, so the
    // save stops at the missing lease rather than calling the room offline.
    expect(loading).toBe(unopened);
    expect(loading).not.toMatch(/offline/i);
  });
});

/** Every non-test source file under `src`, relative to it. */
function sourceFiles(src: string): string[] {
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|tsx)$/.test(file))
    .filter((file) => !/\.test\.(ts|tsx)$/.test(file))
    .map((file) => file.split(sep).join('/'));
}

/** The specifiers `source` imports with a value (not `import type`). */
function valueImports(source: string): string[] {
  return [...source.matchAll(/^import\s+(?!type\s)[^;]*?from\s+'([^']+)';/gms)]
    .map((match) => match[1]!)
    .concat(
      [
        ...source.matchAll(/^export\s+(?!type\s)[^;]*?from\s+'([^']+)';/gms)
      ].map((match) => match[1]!)
    );
}

describe('the room session stays out of the entry chunk', () => {
  it('is never imported statically', () => {
    const src = resolve(__dirname, '..');
    const session = /\/collaborationRoom(\.(?:[cm]?[jt]sx?))?$/;
    const offenders = sourceFiles(src).filter((file) =>
      valueImports(readFileSync(resolve(src, file), 'utf8')).some((specifier) =>
        session.test(specifier)
      )
    );
    expect(offenders).toEqual([]);
  });

  it('is loaded dynamically by its loader alone', () => {
    const src = resolve(__dirname, '..');
    const loaders = sourceFiles(src).filter((file) =>
      /import\(\s*'[^']*\/collaborationRoom'\s*\)/.test(
        readFileSync(resolve(src, file), 'utf8')
      )
    );
    expect(loaders).toEqual(['lib/collaborationRoomLoader.ts']);
  });
});
