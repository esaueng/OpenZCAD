import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  toBase64Url,
  wrapKey,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type { E2eeProjectKeyWrap } from '@openzcad/shared';
import {
  allowKeySession,
  beginKeySessionTeardown,
  getKeySessionRevision
} from './keySession';
import type { MlsProjectSessions } from './mls/projectSessions';
import {
  ProjectGroupApiError,
  ProjectGroupError,
  ProjectJoinBusy,
  catchUpProjectGroup,
  commitProjectGroup,
  createProjectGroup,
  createProjectGroupsApi,
  joinProjectByWelcome,
  joinProjectGroup,
  projectKeyForEpoch,
  welcomeJoinSettled,
  type KeyQuery,
  type ProjectGroupContext,
  type ProjectGroupsApi
} from './projectGroups';
import {
  cachedProjectKeyCount,
  forgetAllProjectKeys,
  forgetProjectKeys,
  rememberProjectKey,
  unlockedProjectKey
} from './unlockedProjectKeys';

const USER = 'user_unit';
const PROJECT = 'proj_unit';

afterEach(() => {
  forgetAllProjectKeys();
  allowKeySession(getKeySessionRevision());
  vi.restoreAllMocks();
});

const key = (fill: number) => new Uint8Array(32).fill(fill);

/** Only what the module reads of a list: its live devices. */
const list = (deviceIds: string[]) =>
  ({
    userId: USER,
    devices: deviceIds.map((deviceId) => ({ deviceId })),
    revoked: []
  }) as unknown as VerifiedDeviceList;

function unusedApi(): ProjectGroupsApi & { calls: string[] } {
  const calls: string[] = [];
  const fail = (name: string) => async () => {
    calls.push(name);
    throw new Error(`${name} must not be called`);
  };
  return {
    calls,
    group: fail('group'),
    createGroup: fail('createGroup'),
    commits: fail('commits'),
    submitCommit: fail('submitCommit'),
    leaves: fail('leaves'),
    keys: fail('keys'),
    archives: fail('archives')
  };
}

function context(
  api: ProjectGroupsApi,
  overrides: Partial<ProjectGroupContext> = {}
): ProjectGroupContext {
  return {
    api,
    sessions: {} as MlsProjectSessions,
    account: {
      userId: USER,
      list: list(['unit_laptop']),
      currentAccountKey: async () => ({
        key: key(9),
        generation: 2,
        keySequence: 4
      }),
      openAccountKey: async () => {
        throw new Error('no older key');
      }
    },
    device: null,
    ...overrides
  };
}

describe('project group API client', () => {
  it('names each route and keeps the refusal body', async () => {
    const seen: { url: string; method: string; body: unknown }[] = [];
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      seen.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body
          ? (JSON.parse(init.body as string) as unknown)
          : undefined
      });
      if (url.endsWith('/mls/commits') && init?.method === 'POST') {
        return new Response(
          JSON.stringify({
            error: 'taken',
            code: 'EPOCH_TAKEN',
            winner: { epoch: 4, message: 'AQ' }
          }),
          { status: 409 }
        );
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const api = createProjectGroupsApi(fetcher);
    await api.group('proj a');
    await api.commits(PROJECT, 3);
    await api.keys(PROJECT, { purpose: 'rejoin-psk', after: 2 });
    await api.archives(PROJECT, { keyEpoch: 0 });
    await api.leaves(PROJECT);
    const refused = await api
      .submitCommit(PROJECT, {
        epoch: 4,
        kind: 'commit',
        deviceId: 'd',
        message: 'AQ',
        groupInfo: 'AQ',
        signature: 'AQ',
        wraps: [],
        archive: {
          keyEpoch: 5,
          envelope: 'AQ',
          wrappedVersionKey: 'AQ',
          signature: 'AQ',
          signerDeviceId: 'd'
        }
      })
      .catch((error: unknown) => error);
    expect(seen.map(({ url, method }) => `${method} ${url}`)).toEqual([
      'GET /api/e2ee/projects/proj%20a/mls/group-info',
      'GET /api/e2ee/projects/proj_unit/mls/commits?after=3',
      'GET /api/e2ee/projects/proj_unit/keys?purpose=rejoin-psk&after=2',
      'GET /api/e2ee/projects/proj_unit/keys/archives?keyEpoch=0',
      'GET /api/e2ee/projects/proj_unit/mls/leaves',
      'POST /api/e2ee/projects/proj_unit/mls/commits'
    ]);
    expect(refused).toBeInstanceOf(ProjectGroupApiError);
    expect(refused).toMatchObject({
      status: 409,
      code: 'EPOCH_TAKEN',
      body: { winner: { epoch: 4, message: 'AQ' } }
    });
  });

  it('reads a non-JSON answer as unavailable', async () => {
    const api = createProjectGroupsApi(
      async () => new Response('<html></html>', { status: 200 })
    );
    await expect(api.leaves(PROJECT)).rejects.toMatchObject({ status: 502 });
  });
});

describe('the post-quantum switch’s project lock (PR #2592, fourth re-check)', () => {
  it('binds every request to a signal, refusing once it aborts (finding 3)', async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const fetcher = vi.fn(async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });
    const api = createProjectGroupsApi(fetcher);
    const controller = new AbortController();
    const bound = api.withSignal!(controller.signal);
    await bound.group(PROJECT);
    await api.group(PROJECT);
    expect(signals).toEqual([controller.signal, undefined]);
    controller.abort(new Error('stop'));
    await expect(bound.keys(PROJECT)).rejects.toThrow('stop');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('refuses, rather than awaits, a running Welcome join from a caller holding the project’s lock (finding 1)', async () => {
    let release!: () => void;
    const paused = new Promise<null>((resolve) => {
      release = () => resolve(null);
    });
    const api = { ...unusedApi(), welcome: vi.fn() } as ProjectGroupsApi;
    const ctx = (holding: boolean) =>
      context(api, {
        device: { userId: USER, deviceId: 'unit_laptop' } as never,
        sessions: {
          // The running join pauses on its first session read, as one
          // queued behind the held lock would.
          leaf: () => paused,
          holdsLock: () => holding
        } as unknown as MlsProjectSessions
      });
    const running = joinProjectByWelcome(ctx(false), PROJECT);
    let settled = false;
    const waited = welcomeJoinSettled(ctx(false), PROJECT).then(() => {
      settled = true;
    });
    // Another caller outside the lock shares the running join's outcome.
    expect(joinProjectByWelcome(ctx(false), PROJECT)).toBe(running);
    // One holding the lock is refused at once instead of waiting forever.
    await expect(joinProjectByWelcome(ctx(true), PROJECT)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProjectJoinBusy && error.projectId === PROJECT
    );
    await Promise.resolve();
    expect(settled).toBe(false);
    release();
    expect(await running).toBeNull();
    await waited;
    expect(settled).toBe(true);
    // None runs now: nothing to wait for, and nothing refused.
    await welcomeJoinSettled(ctx(true), PROJECT);
    expect(api.welcome).not.toHaveBeenCalled();
  });
});

describe('project keys', () => {
  it('opens a wrap made under an older account key through the history, then caches it', async () => {
    const older = key(5);
    const projectKey = key(42);
    const wrap: E2eeProjectKeyWrap = {
      keyEpoch: 3,
      purpose: 'project-key',
      accountKeyGeneration: 1,
      accountKeySequence: 2,
      wrapped: toBase64Url(
        await wrapKey(older, projectKey, {
          purpose: 'project-key',
          userId: USER,
          projectId: PROJECT,
          keyEpoch: 3
        })
      )
    };
    const keys = vi.fn(async () => ({ wraps: [wrap], more: false }));
    const openAccountKey = vi.fn(async () => new Uint8Array(older));
    const ctx = context(
      { ...unusedApi(), keys },
      {
        account: {
          ...context(unusedApi()).account,
          openAccountKey
        }
      }
    );
    expect(await projectKeyForEpoch(ctx, PROJECT, 3)).toEqual(projectKey);
    expect(openAccountKey).toHaveBeenCalledWith(1, 2);
    expect(keys).toHaveBeenCalledWith(PROJECT, {
      keyEpoch: 3,
      purpose: 'project-key'
    });
    // Cached: no second request.
    expect(await projectKeyForEpoch(ctx, PROJECT, 3)).toEqual(projectKey);
    expect(keys).toHaveBeenCalledTimes(1);
  });

  it('refuses a wrap moved to another epoch', async () => {
    const current = key(9);
    const wrapped = toBase64Url(
      await wrapKey(current, key(1), {
        purpose: 'project-key',
        userId: USER,
        projectId: PROJECT,
        keyEpoch: 1
      })
    );
    const api = {
      ...unusedApi(),
      keys: async () => ({
        wraps: [
          {
            keyEpoch: 2,
            purpose: 'project-key' as const,
            accountKeyGeneration: 2,
            accountKeySequence: 4,
            wrapped
          }
        ],
        more: false
      })
    };
    await expect(
      projectKeyForEpoch(context(api), PROJECT, 2)
    ).rejects.toThrow();
    expect(cachedProjectKeyCount()).toBe(0);
  });

  it('reports a missing key without inventing one', async () => {
    const api = {
      ...unusedApi(),
      keys: async () => ({ wraps: [], more: false })
    };
    await expect(
      projectKeyForEpoch(context(api), PROJECT, 7)
    ).rejects.toMatchObject({
      code: 'key-missing'
    });
  });
});

describe('project keys through later archives (PR #2592 re-check)', () => {
  /** Wraps of `epochs`, under the current account key or another one. */
  async function wraps(
    epochs: readonly number[],
    under: (keyEpoch: number) => Uint8Array
  ): Promise<E2eeProjectKeyWrap[]> {
    return Promise.all(
      epochs.map(async (keyEpoch) => ({
        keyEpoch,
        purpose: 'project-key' as const,
        accountKeyGeneration: 2,
        accountKeySequence: 4,
        wrapped: toBase64Url(
          await wrapKey(under(keyEpoch), key(0x40 + keyEpoch), {
            purpose: 'project-key',
            userId: USER,
            projectId: PROJECT,
            keyEpoch
          })
        )
      }))
    );
  }

  /** A `keys` route that honours `keyEpoch` and `after`. */
  const keysRoute = (stored: readonly E2eeProjectKeyWrap[]) =>
    vi.fn(async (_projectId: string, query: KeyQuery = {}) => ({
      wraps: stored.filter((w) =>
        query.keyEpoch !== undefined
          ? w.keyEpoch === query.keyEpoch
          : w.keyEpoch > (query.after ?? -1)
      ),
      more: false
    }));

  it('resolves each later epoch once when consecutive wraps fail to authenticate (finding 1)', async () => {
    // Epochs 1–12 are wrapped under a key that is not this account's: no
    // later key opens, so the answer is key-missing, after O(epochs)
    // requests (the recursive fallback retried every later epoch from each
    // one: 2^11 key reads here).
    const stored = await wraps(
      Array.from({ length: 12 }, (_, i) => i + 1),
      () => key(7)
    );
    const keys = keysRoute(stored);
    const archives = vi.fn(async () => {
      throw new Error('no key opens an archive');
    });
    const ctx = context({ ...unusedApi(), keys, archives });
    await expect(projectKeyForEpoch(ctx, PROJECT, 1)).rejects.toMatchObject({
      code: 'key-missing'
    });
    expect(keys.mock.calls.length).toBeLessThanOrEqual(2);
    expect(archives).not.toHaveBeenCalled();
  });

  it('passes over a missing archive but propagates a server mismatch (finding 1)', async () => {
    const stored = await wraps([2, 3], () => key(9));
    const missing = vi.fn(
      async (_projectId: string, _query?: { keyEpoch?: number }) => ({
        archives: [],
        more: false
      })
    );
    await expect(
      projectKeyForEpoch(
        context({ ...unusedApi(), keys: keysRoute(stored), archives: missing }),
        PROJECT,
        1
      )
    ).rejects.toMatchObject({ code: 'key-missing' });
    // Both later archives were asked for, nearest first.
    expect(missing.mock.calls.map((c) => c[1])).toEqual([
      { keyEpoch: 2 },
      { keyEpoch: 3 }
    ]);
    const mismatch = vi.fn(async () => {
      throw new ProjectGroupError('server-mismatch', 'forked');
    });
    await expect(
      projectKeyForEpoch(
        context({
          ...unusedApi(),
          keys: keysRoute(stored),
          archives: mismatch
        }),
        PROJECT,
        1
      )
    ).rejects.toMatchObject({ code: 'server-mismatch' });
    expect(mismatch).toHaveBeenCalledOnce();
  });

  it('stops on a transient failure rather than trying the next archive (finding 4)', async () => {
    const stored = await wraps([2, 3], () => key(9));
    const archives = vi.fn(async () => {
      throw new ProjectGroupApiError(503, 'busy', undefined, {});
    });
    await expect(
      projectKeyForEpoch(
        context({ ...unusedApi(), keys: keysRoute(stored), archives }),
        PROJECT,
        1
      )
    ).rejects.toMatchObject({ status: 503 });
    expect(archives).toHaveBeenCalledOnce();
  });
});

describe('leaf operations', () => {
  it('refuse a device the list does not certify before contacting the server', async () => {
    const api = unusedApi();
    const signing = {} as CryptoKey;
    for (const device of [
      null,
      {
        userId: USER,
        deviceId: 'read_only_tablet',
        signing: { privateKey: signing }
      },
      {
        userId: 'user_else',
        deviceId: 'unit_laptop',
        signing: { privateKey: signing }
      }
    ]) {
      const ctx = context(api, { device });
      for (const run of [
        createProjectGroup,
        joinProjectGroup,
        catchUpProjectGroup,
        commitProjectGroup
      ]) {
        const error = await run(ctx, PROJECT).catch((e: unknown) => e);
        expect(error).toBeInstanceOf(ProjectGroupError);
        expect(error).toMatchObject({ code: 'device-not-certified' });
      }
    }
    expect(api.calls).toEqual([]);
  });
});

describe('unlocked project keys', () => {
  it('keeps copies, refuses a second key for an epoch and zeroes on forget', () => {
    const original = key(7);
    rememberProjectKey(USER, PROJECT, 0, original);
    original.fill(0);
    const read = unlockedProjectKey(USER, PROJECT, 0)!;
    expect(read).toEqual(key(7));
    read.fill(1);
    expect(unlockedProjectKey(USER, PROJECT, 0)).toEqual(key(7));
    rememberProjectKey(USER, PROJECT, 0, key(7));
    expect(() => rememberProjectKey(USER, PROJECT, 0, key(8))).toThrow(
      'Two different project keys'
    );
    expect(() => rememberProjectKey(USER, PROJECT, -1, key(8))).toThrow();
    expect(() =>
      rememberProjectKey(USER, PROJECT, 1, new Uint8Array(16))
    ).toThrow();
    rememberProjectKey(USER, 'proj_other', 0, key(3));
    forgetProjectKeys(USER, PROJECT);
    expect(unlockedProjectKey(USER, PROJECT, 0)).toBeUndefined();
    expect(unlockedProjectKey(USER, 'proj_other', 0)).toEqual(key(3));
  });

  it('forgets every key when the key session is torn down', () => {
    rememberProjectKey(USER, PROJECT, 0, key(7));
    rememberProjectKey('user_two', PROJECT, 1, key(8));
    expect(cachedProjectKeyCount()).toBe(2);
    beginKeySessionTeardown();
    expect(cachedProjectKeyCount()).toBe(0);
    expect(unlockedProjectKey(USER, PROJECT, 0)).toBeUndefined();
  });
});
