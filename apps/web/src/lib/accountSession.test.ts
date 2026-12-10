import type { AuthSession } from '@openzcad/shared';
import { describe, expect, it, vi } from 'vitest';
import { ApiError } from './api';
import {
  isTransientSessionFailure,
  readAccountSession,
  SESSION_READ_DEADLINE_MS,
  sessionOrSignedOut,
  startupDefersTo,
  type AccountSessionRead
} from './accountSession';

const session = { userId: 'user_1', email: 'a@example.com' } as AuthSession;
const noWait = vi.fn(async () => undefined);

function reads(...outcomes: Array<AuthSession | Error>) {
  const read = vi.fn<() => Promise<AuthSession>>();
  for (const outcome of outcomes) {
    if (outcome instanceof Error) read.mockRejectedValueOnce(outcome);
    else read.mockResolvedValueOnce(outcome);
  }
  return read;
}

describe('readAccountSession', () => {
  it('reads a session as signed in', async () => {
    await expect(
      readAccountSession(reads(session), { sleep: noWait })
    ).resolves.toEqual({ state: 'signed-in', session });
  });

  it('reads only a 401 as signed out, without retrying', async () => {
    const read = reads(new ApiError(401, 'Sign in.'));
    await expect(readAccountSession(read, { sleep: noWait })).resolves.toEqual({
      state: 'signed-out'
    });
    expect(read).toHaveBeenCalledOnce();
  });

  // The reported bug: a rate-limited session read showed a signed-in
  // account the device-only shelf and "Sign in" after a reload.
  it('retries a rate limit and keeps the account signed in', async () => {
    const read = reads(
      new ApiError(429, 'API request limit reached.'),
      session
    );
    const sleep = vi.fn(async () => undefined);
    await expect(readAccountSession(read, { sleep })).resolves.toEqual({
      state: 'signed-in',
      session
    });
    expect(read).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledOnce();
  });

  it('retries a dropped connection', async () => {
    const read = reads(new TypeError('Failed to fetch'), session);
    await expect(
      readAccountSession(read, { sleep: noWait })
    ).resolves.toMatchObject({ state: 'signed-in' });
  });

  it('reports a server that keeps failing as unavailable, never signed out', async () => {
    const error = new ApiError(503, 'Unavailable');
    const read = reads(error, error, error, error);
    await expect(
      readAccountSession(read, { sleep: noWait, delays: [1, 1] })
    ).resolves.toEqual({ state: 'unavailable', error });
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('does not retry a refusal that will not change, but still is not signed out', async () => {
    const error = new ApiError(404, 'Not found');
    const read = reads(error);
    await expect(readAccountSession(read, { sleep: noWait })).resolves.toEqual({
      state: 'unavailable',
      error
    });
    expect(read).toHaveBeenCalledOnce();
  });

  it('stops retrying once the caller no longer wants the answer', async () => {
    let current = true;
    const read = reads(new ApiError(500, 'boom'), session);
    const sleep = vi.fn(async () => {
      current = false;
    });
    await expect(
      readAccountSession(read, { sleep, isCurrent: () => current })
    ).resolves.toMatchObject({ state: 'unavailable' });
    expect(read).toHaveBeenCalledOnce();
  });
});

// #2408: a session request that never settled held startup, and New project
// with it, for as long as the request stayed open.
describe('readAccountSession deadline', () => {
  it('reports a read that never settles as unavailable and aborts it', async () => {
    vi.useFakeTimers();
    try {
      let signal: AbortSignal | undefined;
      const read = vi.fn((given: AbortSignal) => {
        signal = given;
        return new Promise<AuthSession>(() => undefined);
      });
      const answer = readAccountSession(read);
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS - 1);
      expect(signal?.aborted).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const settled = await answer;
      expect(settled.state).toBe('unavailable');
      expect(
        settled.state === 'unavailable' && settled.error instanceof DOMException
          ? settled.error.name
          : null
      ).toBe('TimeoutError');
      expect(signal?.aborted).toBe(true);
      expect(read).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds the retries too, and stops retrying once it passes', async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(async () => {
        throw new ApiError(503, 'Unavailable');
      });
      const answer = readAccountSession(read, {
        deadlineMs: 1000,
        delays: [600, 600]
      });
      await vi.advanceTimersByTimeAsync(1000);
      await expect(answer).resolves.toMatchObject({ state: 'unavailable' });
      await vi.advanceTimersByTimeAsync(5000);
      expect(read).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('releases the read’s signal once it has answered', async () => {
    let signal: AbortSignal | undefined;
    await readAccountSession(async (given) => {
      signal = given;
      return session;
    });
    expect(signal?.aborted).toBe(true);
  });

  it('keeps an answer that arrives before the deadline', async () => {
    vi.useFakeTimers();
    try {
      const read = vi.fn(
        () =>
          new Promise<AuthSession>((resolve) =>
            setTimeout(() => resolve(session), SESSION_READ_DEADLINE_MS - 10)
          )
      );
      const answer = readAccountSession(read);
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS);
      await expect(answer).resolves.toEqual({ state: 'signed-in', session });
    } finally {
      vi.useRealTimers();
    }
  });
});

// #2799: startup's check gives up at the deadline. If Settings' own read
// confirmed the account meanwhile, startup's late "unavailable" published a
// null session over it, blocked its keys and showed "Cloud unavailable".
describe('startup session hand-off', () => {
  const other = { userId: 'user_2', email: 'b@example.com' } as AuthSession;

  /**
   * The page's published session, written the way App's startup and
   * Settings' refresh write it: a refresh never replaces a session with an
   * unavailable answer, and startup publishes its own answer unless it
   * defers to one confirmed meanwhile.
   */
  function page() {
    const published: { session: AuthSession | null; unavailable: boolean } = {
      session: null,
      unavailable: false
    };
    return {
      published,
      async startup(read: Promise<AccountSessionRead>) {
        const answer = await read;
        if (startupDefersTo(answer, published.session)) return;
        published.session =
          answer.state === 'signed-in' ? answer.session : null;
        published.unavailable = answer.state === 'unavailable';
      },
      async settings(read: Promise<AccountSessionRead>) {
        const answer = await read;
        if (answer.state === 'unavailable') return;
        published.session =
          answer.state === 'signed-in' ? answer.session : null;
        published.unavailable = false;
      }
    };
  }
  const stalled = () => new Promise<AuthSession>(() => undefined);
  const answersAt = (ms: number, outcome: AuthSession | Error) => () =>
    new Promise<AuthSession>((resolve, reject) =>
      setTimeout(
        () => (outcome instanceof Error ? reject(outcome) : resolve(outcome)),
        ms
      )
    );

  it('keeps a session Settings confirmed before startup’s deadline', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(2000);
      // Settings opens and its own read answers in half a second.
      const settings = app.settings(
        readAccountSession(answersAt(500, session))
      );
      await vi.advanceTimersByTimeAsync(500);
      await settings;
      expect(app.published.session).toEqual(session);
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS);
      await startup;
      expect(app.published).toEqual({ session, unavailable: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('publishes unavailable at the deadline when nothing confirmed the account', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS);
      await startup;
      expect(app.published).toEqual({ session: null, unavailable: true });
    } finally {
      vi.useRealTimers();
    }
  });

  it('lets a confirmation after the deadline sign in as usual', async () => {
    vi.useFakeTimers();
    try {
      const app = page();
      const startup = app.startup(readAccountSession(stalled));
      await vi.advanceTimersByTimeAsync(SESSION_READ_DEADLINE_MS);
      await startup;
      expect(app.published).toEqual({ session: null, unavailable: true });
      const settings = app.settings(
        readAccountSession(answersAt(500, session))
      );
      await vi.advanceTimersByTimeAsync(500);
      await settings;
      expect(app.published).toEqual({ session, unavailable: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('still publishes startup’s own definite answer', () => {
    // Only an answer that says nothing about the account defers.
    expect(
      startupDefersTo({ state: 'signed-in', session: other }, session)
    ).toBeNull();
    expect(startupDefersTo({ state: 'signed-out' }, session)).toBeNull();
    expect(
      startupDefersTo({ state: 'unavailable', error: new Error() }, null)
    ).toBeNull();
    expect(
      startupDefersTo({ state: 'unavailable', error: new Error() }, session)
    ).toBe(session);
  });
});

describe('isTransientSessionFailure', () => {
  it('names the failures worth another read', () => {
    expect(isTransientSessionFailure(new ApiError(429, ''))).toBe(true);
    expect(isTransientSessionFailure(new ApiError(502, ''))).toBe(true);
    expect(isTransientSessionFailure(new TypeError('Failed to fetch'))).toBe(
      true
    );
    expect(isTransientSessionFailure(new ApiError(403, ''))).toBe(false);
    expect(
      isTransientSessionFailure(new DOMException('aborted', 'AbortError'))
    ).toBe(false);
  });
});

describe('sessionOrSignedOut', () => {
  it('reads a 401 as an ended session and keeps every other failure', async () => {
    await expect(sessionOrSignedOut(Promise.resolve(session))).resolves.toBe(
      session
    );
    await expect(
      sessionOrSignedOut(Promise.reject(new ApiError(401, '')))
    ).resolves.toBeNull();
    for (const failure of [new ApiError(503, ''), new TypeError('offline')])
      await expect(sessionOrSignedOut(Promise.reject(failure))).rejects.toBe(
        failure
      );
  });
});
