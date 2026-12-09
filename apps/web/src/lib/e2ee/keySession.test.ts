import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateEncryptionKeyPair } from '@openzcad/crypto';
import type { AuthSession } from '@openzcad/shared';
import {
  readAccountSession,
  SESSION_READ_DEADLINE_MS,
  type AccountSessionRead
} from '../accountSession';
import { createKeySessionSignals } from './keySession';

afterEach(() => vi.restoreAllMocks());

describe('cross-tab key-session teardown', () => {
  it('zeroes independent realm caches and fences both in-flight reads', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window,
      'BroadcastChannel'
    );
    class Channel {
      static open = new Set<Channel>();
      static sent: unknown[] = [];
      listeners = new Set<(event: { data: unknown }) => void>();
      constructor(readonly name: string) {
        Channel.open.add(this);
      }
      addEventListener(
        _type: string,
        listener: (event: { data: unknown }) => void
      ) {
        this.listeners.add(listener);
      }
      postMessage(data: unknown) {
        Channel.sent.push(data);
        for (const other of Channel.open)
          if (other !== this && other.name === this.name)
            queueMicrotask(() => {
              for (const listener of other.listeners)
                listener({ data: structuredClone(data) });
            });
      }
    }
    Object.defineProperty(window, 'BroadcastChannel', {
      configurable: true,
      value: Channel
    });
    try {
      vi.resetModules();
      const left = await import('./unlockedKeys');
      const leftSession = await import('./keySession');
      vi.resetModules();
      const right = await import('./unlockedKeys');
      const rightSession = await import('./keySession');
      const key = (await generateEncryptionKeyPair(false)).privateKey;
      const a = new Uint8Array(32).fill(3),
        b = new Uint8Array(32).fill(4);
      left.rememberUnlockedAccount('same_account', {
        generation: 1,
        commitment: 'test',
        accountKey: a,
        encryptionPrivateKey: key
      });
      right.rememberUnlockedAccount('same_account', {
        generation: 1,
        commitment: 'test',
        accountKey: b,
        encryptionPrivateKey: key
      });
      const pendingLeft = left.captureAccountKeyRead('same_account');
      const pendingRight = right.captureAccountKeyRead('same_account');
      const teardown = leftSession.beginKeySessionTeardown();
      await Promise.resolve();
      await Promise.resolve();
      expect([...a, ...b]).toEqual(new Array(64).fill(0));
      expect(left.unlockedAccount('same_account')).toBeUndefined();
      expect(right.unlockedAccount('same_account')).toBeUndefined();
      expect(pendingLeft()).toBe(false);
      expect(pendingRight()).toBe(false);
      expect(rightSession.isKeySessionActive()).toBe(false);
      const revision = rightSession.getKeySessionRevision();
      expect(rightSession.allowKeySession(revision - 1)).toBe(false);
      expect(rightSession.allowKeySession(revision)).toBe(true);
      leftSession.finishKeySessionTeardown(teardown.operation, true);
      await Promise.resolve();
      expect(rightSession.isCurrentKeySession(revision)).toBe(false);
      for (const notice of Channel.sent)
        expect(Object.keys(notice as object).sort()).toEqual([
          'id',
          'operation',
          'phase'
        ]);
    } finally {
      Channel.open.clear();
      if (descriptor)
        Object.defineProperty(window, 'BroadcastChannel', descriptor);
      else Reflect.deleteProperty(window, 'BroadcastChannel');
    }
  });

  it('rejects stale reauthentication and ignores duplicate or reordered prepares', () => {
    let receive!: (notice: unknown) => void;
    let id = 0;
    const posted: unknown[] = [];
    const session = createKeySessionSignals({
      id: () => `operation_${++id}`,
      post: (notice) => {
        posted.push(notice);
      },
      subscribe: (listener) => {
        receive = listener;
      }
    });
    receive({ id: 'ended', operation: 'old', phase: 'ended' });
    const first = session.revision();
    receive({ id: 'prepare', operation: 'old', phase: 'prepare' });
    receive({ id: 'ended', operation: 'old', phase: 'ended' });
    expect(session.revision()).toBe(first);
    session.changed();
    expect(session.allow(first)).toBe(false);
    expect(session.active()).toBe(false);
    expect(session.allow(session.revision())).toBe(true);
    expect(posted).toHaveLength(1);
  });

  it('locks through the storage fallback when BroadcastChannel is unavailable', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(
      window,
      'BroadcastChannel'
    );
    Object.defineProperty(window, 'BroadcastChannel', {
      configurable: true,
      value: undefined
    });
    try {
      vi.resetModules();
      const cache = await import('./unlockedKeys');
      const accountKey = new Uint8Array(32).fill(7);
      cache.rememberUnlockedAccount('storage_account', {
        generation: 1,
        commitment: 'test',
        accountKey,
        encryptionPrivateKey: (await generateEncryptionKeyPair(false))
          .privateKey
      });
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: 'openzcad:e2ee-key-session:v1',
          newValue: JSON.stringify({
            id: 'stored-end',
            operation: 'storage-end',
            phase: 'ended'
          })
        })
      );
      expect(accountKey).toEqual(new Uint8Array(32));
      expect(cache.unlockedAccount('storage_account')).toBeUndefined();
    } finally {
      if (descriptor)
        Object.defineProperty(window, 'BroadcastChannel', descriptor);
      else Reflect.deleteProperty(window, 'BroadcastChannel');
    }
  });
});

describe('a session read in flight across startup’s unavailable answer (#2938)', () => {
  const session = { userId: 'user_1', email: 'a@example.com' } as AuthSession;
  const stalled = () => new Promise<AuthSession>(() => undefined);
  const answersAt = (ms: number, outcome: AuthSession) => () =>
    new Promise<AuthSession>((resolve) =>
      setTimeout(() => resolve(outcome), ms)
    );

  /**
   * The key session and published session as App's startup and Settings'
   * refresh write them. Startup blocks keys on an answer without a session,
   * and only an unavailable answer blocks as unanswered. The refresh keeps
   * its read's answer while `follow` holds and allows keys at the revision
   * it followed to.
   */
  function page() {
    let receive!: (notice: unknown) => void;
    let id = 0;
    const keys = createKeySessionSignals({
      id: () => `operation_${++id}`,
      post: () => undefined,
      subscribe: (listener) => {
        receive = listener;
      }
    });
    const published = { session: null as AuthSession | null };
    return {
      keys,
      published,
      remote: (notice: unknown) => receive(notice),
      async startup(read: Promise<AccountSessionRead>) {
        const revision = keys.revision();
        const answer = await read;
        if (keys.revision() !== revision) return;
        if (answer.state === 'signed-in') {
          keys.allow(revision);
          published.session = answer.session;
          return;
        }
        if (answer.state === 'unavailable') keys.blockUnanswered();
        else keys.block();
        published.session = null;
      },
      settings(readAt: (signal: AbortSignal) => Promise<AuthSession>) {
        const guard = keys.capture();
        return (async () => {
          const answer = await readAccountSession(readAt, {
            isCurrent: guard.follow
          });
          if (!guard.follow() || answer.state === 'unavailable') return false;
          if (answer.state === 'signed-out') {
            keys.block();
            published.session = null;
            return true;
          }
          published.session = answer.session;
          return keys.allow(guard.revision());
        })();
      }
    };
  }

  /** The issue's timeline up to Settings' answer, with `between` at 8.5 s. */
  async function timeline(between: (app: ReturnType<typeof page>) => void) {
    const app = page();
    // An E2EE read the page began before startup answered.
    const earlier = app.keys.revision();
    const startup = app.startup(readAccountSession(stalled));
    await vi.advanceTimersByTimeAsync(7000);
    const settings = app.settings(answersAt(2000, session));
    await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS - 7000);
    await startup;
    expect(app.published.session).toBeNull();
    expect(app.keys.active()).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    between(app);
    await vi.advanceTimersByTimeAsync(500);
    return { app, kept: await settings, earlier };
  }

  it('signs in from the newer read that answers after startup’s unavailable answer', async () => {
    vi.useFakeTimers();
    try {
      const { app, kept, earlier } = await timeline(() => undefined);
      expect(kept).toBe(true);
      expect(app.published.session).toEqual(session);
      expect(app.keys.active()).toBe(true);
      expect(app.keys.current(app.keys.revision())).toBe(true);
      // Startup's block still fenced what began before it.
      expect(app.keys.current(earlier)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['a sign-out', (app: ReturnType<typeof page>) => app.keys.begin()],
    ['an account switch', (app: ReturnType<typeof page>) => app.keys.changed()],
    [
      'a definite signed-out answer',
      (app: ReturnType<typeof page>) => app.keys.block()
    ],
    [
      'another tab’s teardown',
      (app: ReturnType<typeof page>) =>
        app.remote({ id: 'tab_2', operation: 'tab_2', phase: 'ended' })
    ]
  ])('still discards the read after %s since it began', async (_, between) => {
    vi.useFakeTimers();
    try {
      const { app, kept } = await timeline(between);
      expect(kept).toBe(false);
      expect(app.published.session).toBeNull();
      expect(app.keys.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows only unanswered blocks and never a revision it did not see', () => {
    const app = page();
    const before = app.keys.capture();
    app.keys.block();
    const after = app.keys.capture();
    app.keys.blockUnanswered();
    app.keys.blockUnanswered();
    // A definite block before the capture does not reject it; one after does.
    expect(before.follow()).toBe(false);
    expect(before.current()).toBe(false);
    expect(after.current()).toBe(false);
    expect(after.follow()).toBe(true);
    expect(after.revision()).toBe(app.keys.revision());
    expect(after.current()).toBe(true);
    // The followed revision is the one keys are allowed at; the older one
    // is not, so nothing begun before startup's block is revived.
    expect(app.keys.allow(after.revision() - 1)).toBe(false);
    expect(app.keys.allow(after.revision())).toBe(true);
    app.keys.begin();
    expect(after.follow()).toBe(false);
  });
});
