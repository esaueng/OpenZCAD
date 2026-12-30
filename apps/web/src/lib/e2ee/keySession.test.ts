import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateEncryptionKeyPair } from '@openzcad/crypto';
import type { AuthSession } from '@openzcad/shared';
import { ApiError } from '../api';
import {
  readAccountSession,
  SESSION_READ_DEADLINE_MS,
  type AccountSessionRead
} from '../accountSession';
import { blockKeySessionFor, createKeySessionSignals } from './keySession';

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
  const answersAt = (ms: number, outcome: AuthSession | Error) => () =>
    new Promise<AuthSession>((resolve, reject) =>
      setTimeout(
        () => (outcome instanceof Error ? reject(outcome) : resolve(outcome)),
        ms
      )
    );

  /**
   * The key session and published session as App's startup and Settings'
   * refresh write them (the wiring test below holds App to the same calls).
   * Startup blocks keys through `blockKeySessionFor`. The refresh stops its
   * retries once `follows` fails, keeps its read's answer only if `adopt`
   * holds as it settles, and allows keys at the adopted revision. Every
   * session ending (a signed-out answer, a 401 on a save) goes through
   * `endSession`, which blocks keys as `endCloudSettingsSession` does.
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
    const endSession = () => {
      keys.block();
      published.session = null;
    };
    return {
      keys,
      published,
      endSession,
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
        blockKeySessionFor(answer, keys);
        published.session = null;
      },
      settings(readAt: (signal: AbortSignal) => Promise<AuthSession>) {
        const guard = keys.capture();
        return (async () => {
          const answer = await readAccountSession(readAt, {
            isCurrent: guard.follows
          });
          if (!guard.adopt(answer.state) || answer.state === 'unavailable')
            return false;
          if (answer.state === 'signed-out') {
            endSession();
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
    ],
    [
      'a 401 that ended the session',
      (app: ReturnType<typeof page>) => app.endSession()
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

  it('discards the read once a newer read signed in and a 401 then ended that session', async () => {
    vi.useFakeTimers();
    try {
      // A second refresh signs in after startup's block; a 401 on a save then
      // ends that session, which blocks keys.
      const { app, kept } = await timeline((app) => {
        const newer = app.keys.capture();
        expect(newer.adopt('signed-in')).toBe(true);
        app.published.session = session;
        expect(app.keys.allow(newer.revision())).toBe(true);
        app.endSession();
      });
      expect(kept).toBe(false);
      expect(app.published.session).toBeNull();
      expect(app.keys.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses a later-begun read’s sign-in once a 401 ended the session an earlier read restored', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(6000);
      // Both reads begin before startup's block and both answer signed in.
      const first = app.settings(answersAt(2500, session));
      await vi.advanceTimersByTimeAsync(500);
      const second = app.settings(answersAt(3000, session));
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS - 6500);
      await startup;
      expect(app.keys.active()).toBe(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(await first).toBe(true);
      expect(app.published.session).toEqual(session);
      expect(app.keys.active()).toBe(true);
      // A save's 401 ends the session before the second read answers.
      app.endSession();
      await vi.advanceTimersByTimeAsync(1000);
      expect(await second).toBe(false);
      expect(app.published.session).toBeNull();
      expect(app.keys.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still signs out on a later-begun read’s 401 when a read begun after the block answered unavailable', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(6000);
      // Two reads begin before startup's block: the older signs in, and the
      // server session expires before the later one answers 401.
      const older = app.settings(answersAt(2500, session));
      await vi.advanceTimersByTimeAsync(500);
      const later = app.settings(answersAt(3500, new ApiError(401, '')));
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS - 6500);
      await startup;
      await vi.advanceTimersByTimeAsync(500);
      expect(await older).toBe(true);
      expect(app.keys.active()).toBe(true);
      // A read begun after the block answers nothing before the 401 lands.
      const unanswered = app.settings(answersAt(500, new ApiError(403, '')));
      await vi.advanceTimersByTimeAsync(500);
      expect(await unanswered).toBe(false);
      expect(app.published.session).toEqual(session);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await later).toBe(true);
      expect(app.published.session).toBeNull();
      expect(app.keys.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ['across startup’s unavailable answer', true],
    ['with no startup block (the main-branch variant)', false]
  ])(
    'refuses a signed-in read begun before a 401 ended the session, %s',
    async (_, crossesStartup) => {
      vi.useFakeTimers();
      try {
        const app = page();
        if (crossesStartup) {
          const startup = app.startup(readAccountSession(stalled));
          await vi.advanceTimersByTimeAsync(7000);
          const settings = app.settings(answersAt(2000, session));
          await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS - 7000);
          await startup;
          await vi.advanceTimersByTimeAsync(500);
          app.endSession();
          await vi.advanceTimersByTimeAsync(500);
          expect(await settings).toBe(false);
        } else {
          // Signed in; Settings rechecks, and the autosave's 401 ends the
          // session before that read answers with the old session.
          app.keys.allow(app.keys.revision());
          app.published.session = session;
          const settings = app.settings(answersAt(2000, session));
          await vi.advanceTimersByTimeAsync(1000);
          app.endSession();
          await vi.advanceTimersByTimeAsync(1000);
          expect(await settings).toBe(false);
        }
        expect(app.published.session).toBeNull();
        expect(app.keys.active()).toBe(false);
      } finally {
        vi.useRealTimers();
      }
    }
  );

  it('still signs out on a later read’s 401 after an older read signed in', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(6000);
      const older = app.settings(answersAt(3000, session));
      await vi.advanceTimersByTimeAsync(1000);
      // The server session expires between the two reads.
      const newer = app.settings(answersAt(2500, new ApiError(401, '')));
      await vi.advanceTimersByTimeAsync(1000);
      await startup;
      await vi.advanceTimersByTimeAsync(1000);
      expect(await older).toBe(true);
      expect(app.published.session).toEqual(session);
      expect(app.keys.active()).toBe(true);
      await vi.advanceTimersByTimeAsync(500);
      expect(await newer).toBe(true);
      expect(app.published.session).toBeNull();
      expect(app.keys.active()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a session a newer read confirmed when an older read’s 401 arrives late', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(6000);
      // The older read's 401 is delayed while another request renews the
      // browser session, which the newer read then confirms.
      const older = app.settings(answersAt(3500, new ApiError(401, '')));
      await vi.advanceTimersByTimeAsync(1000);
      const newer = app.settings(answersAt(2000, session));
      await vi.advanceTimersByTimeAsync(1000);
      await startup;
      await vi.advanceTimersByTimeAsync(1000);
      expect(await newer).toBe(true);
      expect(app.published.session).toEqual(session);
      await vi.advanceTimersByTimeAsync(500);
      expect(await older).toBe(false);
      expect(app.published.session).toEqual(session);
      expect(app.keys.active()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps a session a newer read confirmed when an older read’s 401 arrives late, with no startup block', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      app.keys.allow(app.keys.revision());
      app.published.session = session;
      // Both reads begin at the same revision. The older read's 401 is
      // delayed while another request renews the session, which the newer
      // read then confirms without moving the revision.
      const older = app.settings(answersAt(2000, new ApiError(401, '')));
      await vi.advanceTimersByTimeAsync(500);
      const newer = app.settings(answersAt(500, session));
      await vi.advanceTimersByTimeAsync(500);
      expect(await newer).toBe(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await older).toBe(false);
      expect(app.published.session).toEqual(session);
      expect(app.keys.active()).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('settles a read across an unanswered block only before any later-begun read', () => {
    const app = page();
    const first = app.keys.capture();
    const second = app.keys.capture();
    const third = app.keys.capture();
    const fourth = app.keys.capture();
    blockKeySessionFor({ state: 'unavailable' }, app.keys);
    const after = app.keys.capture();
    const last = app.keys.capture();
    expect(second.adopt('signed-in')).toBe(true);
    expect(app.keys.allow(second.revision())).toBe(true);
    // An earlier-begun read is refused; a later-begun one still settles.
    expect(first.follows()).toBe(true);
    expect(first.adopt('signed-out')).toBe(false);
    expect(third.adopt('signed-out')).toBe(true);
    // An unavailable answer says nothing, so it does not settle the order.
    expect(last.adopt('unavailable')).toBe(true);
    // A read begun after the block settles as it always has, and then
    // refuses every read that began before it and crossed the block.
    expect(after.adopt('signed-in')).toBe(true);
    expect(fourth.adopt('signed-in')).toBe(false);
  });

  it('follows only unanswered blocks and never a revision it did not see', () => {
    const app = page();
    const before = app.keys.capture();
    app.keys.block();
    const after = app.keys.capture();
    blockKeySessionFor({ state: 'unavailable' }, app.keys);
    blockKeySessionFor({ state: 'unavailable' }, app.keys);
    // A definite block before the capture does not reject it; one after does.
    expect(before.follows()).toBe(false);
    expect(before.adopt('signed-in')).toBe(false);
    expect(before.current()).toBe(false);
    expect(after.current()).toBe(false);
    // `follows` only checks; `adopt` takes the newer revision.
    expect(after.follows()).toBe(true);
    expect(after.current()).toBe(false);
    expect(after.adopt('signed-in')).toBe(true);
    expect(after.revision()).toBe(app.keys.revision());
    expect(after.current()).toBe(true);
    // The adopted revision is the one keys are allowed at; the older one
    // is not, so nothing begun before startup's block is revived.
    expect(app.keys.allow(after.revision() - 1)).toBe(false);
    expect(app.keys.allow(after.revision())).toBe(true);
    app.keys.begin();
    expect(after.follows()).toBe(false);
  });

  it('blocks as unanswered only for an unavailable answer', () => {
    for (const [answer, unanswered] of [
      [{ state: 'unavailable' }, true],
      [{ state: 'signed-out' }, false],
      [null, false]
    ] as const) {
      const app = page();
      const read = app.keys.capture();
      blockKeySessionFor(answer, app.keys);
      expect(app.keys.active()).toBe(false);
      expect(read.current()).toBe(false);
      expect(read.follows()).toBe(unanswered);
    }
  });

  it('is how App blocks at startup and settles Settings’ session read', () => {
    const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');
    const startup = app.slice(
      app.indexOf("timedAsync('startup.session'"),
      app.indexOf('void collaborationPromise.then')
    );
    expect(startup).toContain('else blockStartupKeys();');
    expect(app).toContain(
      'const blockStartupKeys = () => blockKeySessionFor(startupRead);'
    );
    const refresh = app.slice(
      app.indexOf('async function refreshCloudConnection('),
      app.indexOf('function openSettings()')
    );
    expect(refresh).toContain('const keySession = captureKeySession();');
    expect(refresh).toContain('isCurrent: sessionReadIsCurrent');
    expect(refresh).toMatch(
      /if \(!adoptSessionRead\(sessionRead\.state\)\) \{\s*return;/
    );
    expect(refresh).toContain('allowKeySession(keySessionRevision());');
    // Sign-in options are published before the session answer can be
    // refused, so a session ending meanwhile cannot leave them loading.
    expect(refresh).toMatch(
      /if \(ownsAuth\(\)\) \{\s*setAuthConfig\(nextAuth\.config\);\s*setAuthConfigStatus\(nextAuth\.status\);\s*\}\s*if \(!adoptSessionRead\(sessionRead\.state\)\) \{/
    );
    // Every check after the read settles stays exact.
    expect(refresh.match(/keySession\.(follows|adopt)\(\w*\)/g)).toEqual([
      'keySession.follows()',
      'keySession.adopt(answer)'
    ]);
  });

  it('blocks keys on every path that ends the session on a 401', () => {
    const app = readFileSync(resolve(__dirname, '../../App.tsx'), 'utf8');
    const ending = app.slice(
      app.indexOf('function endCloudSettingsSession() {'),
      app.indexOf('recheckSessionRef.current = refreshCloudConnection;')
    );
    expect(ending).toMatch(
      /function endCloudSettingsSession\(\) \{[^}]*?\n\s*blockKeySession\(\);/
    );
    // Each session ending routes through it: the autosave's expiry, the
    // save-point, project-create and sync 401s, another tab's sign-out, a
    // signed-out recheck, and the restore and deletion runs' hosts.
    for (const path of [
      /onSessionExpired\(\) \{[^}]*endCloudSettingsSession\(\);/,
      /const sessionExpired =\s*error instanceof ApiError && error\.status === 401;\s*if \(sessionExpired\) \{\s*remoteVersionsRef\.current\.clear\(\);\s*endCloudSettingsSession\(\);/,
      /error instanceof ApiError && error\.status === 401\) \{\s*remoteVersionsRef\.current\.clear\(\);\s*endCloudSettingsSession\(\);\s*\}\s*if \(!encryptedSave && error instanceof ApiError && error\.status === 409\)/,
      /\.then\(\(\) => sessionOrSignedOut\(api\.session\(\)\)\)\s*\.then\(\(active\) => \{[^]*?if \(!active\) organizationBackground\.confirmSignedOut\(\);\s*endCloudSettingsSession\(\);/,
      /if \(!activeSession\) \{\s*endCloudSettingsSession\(\);/,
      /accountRestoreHost\(\)[^]*?endCloudSettingsSession,/,
      /deleteCloudData\(\s*\{[^]*?endCloudSettingsSession,/
    ])
      expect(app).toMatch(path);
    // #2861: Save all's sync 401 ends it from the account gesture run, whose
    // host is the restore run's, so it reaches the same function.
    const accountRun = readFileSync(
      resolve(__dirname, '../accountGestureRun.ts'),
      'utf8'
    );
    expect(accountRun).toMatch(
      /if \(auth\) \{\s*host\.remoteVersions\.clear\(\);\s*host\.endCloudSettingsSession\(\);/
    );
    expect(app).toMatch(
      /function accountGestureHost\(\)[^{]*\{\s*return \{\s*\.\.\.accountRestoreHost\(\),/
    );
    // A new caller has to be listed above, or end the session another way.
    expect(app.match(/endCloudSettingsSession(\(\);|,)/g)).toHaveLength(7);
  });
});
