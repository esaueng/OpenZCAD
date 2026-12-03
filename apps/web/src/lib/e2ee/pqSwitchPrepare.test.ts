import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url, wrapKey } from '@openzcad/crypto';
import type {
  E2eeProjectKeyWrap,
  E2eeProjectLeafRecord
} from '@openzcad/shared';
import {
  EncryptionFlowError,
  type AccountView,
  type E2eeContext
} from './accountKeys';
import type { MlsProjectSessions } from './mls/projectSessions';
import {
  ProjectGroupApiError,
  ProjectGroupError,
  archivedKeyEpochs,
  catchUpProjectGroup,
  joinProjectByWelcome,
  postOwnEpochKeys,
  type KeyQuery,
  type ProjectGroupContext
} from './projectGroups';
import {
  PQ_SWITCH_PREPARE_VERSION,
  PqSwitchPrepareError,
  assertPreparedForCommit,
  pqSwitchEnabled,
  preparePqSwitch,
  type PqSwitchPrepareDeps,
  type PqSwitchPrepareProgress,
  type PreparedPqSwitch
} from './pqSwitchPrepare';

vi.mock('./projectGroups', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  archivedKeyEpochs: vi.fn(),
  catchUpProjectGroup: vi.fn(),
  joinProjectByWelcome: vi.fn(),
  postOwnEpochKeys: vi.fn()
}));

const USER = 'user_pq';
const PROJECT = 'proj_pq';
const DEVICE = 'pq_laptop';

/** K₁ is key sequence 2 of identity generation 1; key 0 is older. */
const K0 = new Uint8Array(32).fill(0x10);
const K1 = new Uint8Array(32).fill(0x11);
const projectKey = (epoch: number) => new Uint8Array(32).fill(0x40 + epoch);

const commitment = (fill: number) => new Uint8Array(32).fill(fill);

const list = {
  userId: USER,
  identityKeyHash: new Uint8Array(32).fill(1),
  headHash: new Uint8Array(32).fill(2),
  entries: [
    { entry: { sequence: 0, accountKeyCommitment: commitment(0xa0) } },
    { entry: { sequence: 1, accountKeyCommitment: commitment(0xa0) } },
    { entry: { sequence: 2, accountKeyCommitment: commitment(0xa1) } }
  ],
  head: { sequence: 2, accountKeyCommitment: commitment(0xa1) },
  devices: [{ deviceId: DEVICE }, { deviceId: 'pq_desktop' }],
  revoked: []
};

const account = (overrides: Partial<AccountView> = {}): AccountView =>
  ({
    userId: USER,
    generation: 1,
    list,
    unlocked: true,
    deviceStatus: 'certified',
    ...overrides
  }) as unknown as AccountView;

async function wrapOf(
  keyEpoch: number,
  keySequence = 2,
  under: Uint8Array = keySequence === 0 ? K0 : K1
): Promise<E2eeProjectKeyWrap> {
  return {
    keyEpoch,
    purpose: 'project-key',
    accountKeyGeneration: 1,
    accountKeySequence: keySequence,
    wrapped: toBase64Url(
      await wrapKey(under, projectKey(keyEpoch), {
        purpose: 'project-key',
        userId: USER,
        projectId: PROJECT,
        keyEpoch
      })
    )
  };
}

interface Fixture {
  keyEpochBase: number;
  epoch: number;
  wraps: E2eeProjectKeyWrap[];
  /** This device's session: null for none. */
  session: {
    inGroup: boolean;
    epoch: number | null;
    removed?: boolean;
    pendingRejoin?: boolean;
  } | null;
  leaves?: Pick<E2eeProjectLeafRecord, 'userId' | 'deviceId'>[];
  groupError?: Error;
  /** Opening an older account key fails so. */
  historyError?: Error;
  pageSize?: number;
}

/** Every account key the fixture handed out, to check they are zeroed. */
let handedOut: Uint8Array[] = [];

function groups(fx: Fixture): ProjectGroupContext {
  return {
    api: {
      group: async () => {
        if (fx.groupError) throw fx.groupError;
        return {
          group: { keyEpochBase: fx.keyEpochBase, epoch: fx.epoch }
        } as never;
      },
      keys: async (_projectId: string, query: KeyQuery = {}) => {
        const after = query.after ?? -1;
        const matching = fx.wraps
          .filter((w) => w.keyEpoch > after)
          .sort((a, b) => a.keyEpoch - b.keyEpoch);
        const size = fx.pageSize ?? 100;
        return {
          wraps: matching.slice(0, size),
          more: matching.length > size
        };
      },
      leaves: async () => ({ leaves: (fx.leaves ?? []) as never })
    } as unknown as ProjectGroupContext['api'],
    sessions: {
      leaf: async () => (fx.session ? { leaf: true } : null),
      status: async () => ({
        removed: false,
        pendingRejoin: false,
        pendingCommit: null,
        ...fx.session
      }),
      epochMaterial: async () => ({
        projectKey: projectKey(fx.keyEpochBase + fx.epoch),
        rejoinPsk: {}
      })
    } as unknown as MlsProjectSessions,
    account: {
      userId: USER,
      list: list as never,
      currentAccountKey: async () => {
        const key = new Uint8Array(K1);
        handedOut.push(key);
        return { key, generation: 1, keySequence: 2 };
      },
      openAccountKey: async (generation, keySequence) => {
        if (fx.historyError) throw fx.historyError;
        if (generation !== 1 || keySequence !== 0) {
          throw new EncryptionFlowError('missing-wrap', 'no key');
        }
        const key = new Uint8Array(K0);
        handedOut.push(key);
        return key;
      }
    },
    device: { userId: USER, deviceId: DEVICE } as never
  };
}

function deps(
  fx: Fixture,
  overrides: Partial<PqSwitchPrepareDeps> = {}
): PqSwitchPrepareDeps {
  return {
    keys: { userId: USER } as E2eeContext,
    account: account(),
    groups: groups(fx),
    projects: async () => [PROJECT],
    contacts: async () => null,
    enabled: async () => true,
    verifyRecovery: async () => ({ targetId: 'rk_pq' }),
    now: () => 42,
    ...overrides
  };
}

const prepare = (fx: Fixture, overrides: Partial<PqSwitchPrepareDeps> = {}) =>
  preparePqSwitch(deps(fx, overrides), new Uint8Array(32));

const one = (prepared: PreparedPqSwitch) => {
  expect(prepared.projects).toHaveLength(1);
  return prepared.projects[0]!;
};

const refusal = async (
  promise: Promise<unknown>,
  code: PqSwitchPrepareError['code']
) =>
  expect(promise).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof PqSwitchPrepareError && error.code === code
  );

beforeEach(() => {
  handedOut = [];
  vi.mocked(catchUpProjectGroup).mockResolvedValue({ epoch: 0, keyEpoch: 0 });
  vi.mocked(joinProjectByWelcome).mockResolvedValue(null);
  vi.mocked(postOwnEpochKeys).mockResolvedValue(undefined);
  vi.mocked(archivedKeyEpochs).mockImplementation(
    async (_ctx, _projectId, keyEpoch) =>
      Array.from({ length: keyEpoch }, (_, i) => i)
  );
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('preparePqSwitch: the contract', () => {
  it('records K₁, the heads and the recovery check, and holds no secret', async () => {
    const progress: PqSwitchPrepareProgress[] = [];
    const prepared = await prepare(
      {
        keyEpochBase: 0,
        epoch: 1,
        wraps: [await wrapOf(0), await wrapOf(1)],
        session: { inGroup: true, epoch: 1 }
      },
      {
        contacts: async () => ({
          head: { sequence: 4 },
          headHash: new Uint8Array(32).fill(9)
        }),
        onProgress: (p) => progress.push(p)
      }
    );
    expect(prepared).toEqual({
      version: PQ_SWITCH_PREPARE_VERSION,
      userId: USER,
      generation: 1,
      preparedAt: 42,
      recovery: { verified: true, targetId: 'rk_pq' },
      preSwitchKey: {
        generation: 1,
        keySequence: 2,
        commitment: commitment(0xa1)
      },
      deviceListHead: {
        identityKeyHash: list.identityKeyHash,
        sequence: 2,
        entryHash: list.headHash
      },
      contactsHead: { sequence: 4, innerEntryHash: new Uint8Array(32).fill(9) },
      projects: [
        {
          projectId: PROJECT,
          outcome: 'covered',
          firstKeyEpoch: 0,
          caughtUpKeyEpoch: 1
        }
      ],
      ready: true
    });
    expect(progress).toEqual([
      { step: 'recovery-key' },
      { step: 'project', projectId: PROJECT, index: 0, total: 1 },
      { step: 'done' }
    ]);
    // Every account key it opened is zeroed again.
    expect(handedOut.length).toBeGreaterThan(0);
    for (const key of handedOut) expect(key.every((b) => b === 0)).toBe(true);
  });

  it('refuses a switch the deployment has off, an unprepared device or another account', async () => {
    const fx: Fixture = { keyEpochBase: 0, epoch: 0, wraps: [], session: null };
    await refusal(prepare(fx, { enabled: async () => false }), 'disabled');
    await refusal(
      prepare(fx, { account: account({ unlocked: false }) }),
      'locked'
    );
    await refusal(
      prepare(fx, { account: account({ deviceStatus: 'approved' as never }) }),
      'not-certified'
    );
    await refusal(
      prepare(fx, { groups: { ...groups(fx), device: null } }),
      'not-certified'
    );
    await refusal(
      prepare(fx, { keys: { userId: 'user_else' } as E2eeContext }),
      'invalid-request'
    );
    await refusal(
      prepare(fx, {
        keys: { userId: USER, isCurrent: () => false } as E2eeContext
      }),
      'locked'
    );
    expect(catchUpProjectGroup).not.toHaveBeenCalled();
  });

  it('maps a failed recovery check and touches no project', async () => {
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 3,
      wraps: [],
      session: { inGroup: true, epoch: 1 }
    };
    const projects = vi.fn(async () => [PROJECT]);
    for (const [code, expected] of [
      ['wrong-recovery-key', 'wrong-recovery-key'],
      ['key-mismatch', 'key-mismatch']
    ] as const) {
      await refusal(
        prepare(fx, {
          projects,
          verifyRecovery: async () => {
            throw new EncryptionFlowError(code, 'no');
          }
        }),
        expected
      );
    }
    expect(projects).not.toHaveBeenCalled();
    expect(catchUpProjectGroup).not.toHaveBeenCalled();
    expect(joinProjectByWelcome).not.toHaveBeenCalled();
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
  });

  it('stops between projects when cancelled', async () => {
    const controller = new AbortController();
    await refusal(
      prepare(
        { keyEpochBase: 0, epoch: 0, wraps: [], session: null },
        {
          signal: controller.signal,
          verifyRecovery: async () => {
            controller.abort();
            return { targetId: 'rk_pq' };
          }
        }
      ),
      'cancelled'
    );
    expect(catchUpProjectGroup).not.toHaveBeenCalled();
  });

  it('refuses when the account key is no longer the view’s K₁', async () => {
    const fx: Fixture = { keyEpochBase: 0, epoch: 0, wraps: [], session: null };
    const ctx = groups(fx);
    await refusal(
      prepare(fx, {
        groups: {
          ...ctx,
          account: {
            ...ctx.account,
            currentAccountKey: async () => ({
              key: new Uint8Array(K1),
              generation: 1,
              keySequence: 3
            })
          }
        }
      }),
      'account-changed'
    );
    // A stored wrap under a key newer than K₁ means the same.
    await refusal(
      prepare({ ...fx, wraps: [await wrapOf(0, 3)] }),
      'account-changed'
    );
  });

  it('assertPreparedForCommit refuses a gap or another version', async () => {
    const ok = await prepare({
      keyEpochBase: 0,
      epoch: 0,
      wraps: [await wrapOf(0)],
      session: null
    });
    expect(() => assertPreparedForCommit(ok)).not.toThrow();
    vi.mocked(postOwnEpochKeys).mockRejectedValue(new TypeError('offline'));
    const blocked = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0)],
      session: { inGroup: true, epoch: 1 }
    });
    expect(blocked.ready).toBe(false);
    expect(() => assertPreparedForCommit(blocked)).toThrow(
      PqSwitchPrepareError
    );
    expect(() =>
      assertPreparedForCommit({ ...ok, version: 2 as never })
    ).toThrow(PqSwitchPrepareError);
  });
});

describe('preparePqSwitch: readback and coverage', () => {
  it('reaches an epoch whose upload was lost through a later epoch’s archive', async () => {
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0, 0), await wrapOf(1), await wrapOf(3)],
      session: { inGroup: true, epoch: 3 }
    });
    expect(one(prepared)).toMatchObject({ outcome: 'covered' });
    // One archive, the newest, carries the rest.
    expect(vi.mocked(archivedKeyEpochs).mock.calls.map((c) => c[2])).toEqual([
      3
    ]);
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
  });

  it('pages through the stored wraps', async () => {
    vi.mocked(archivedKeyEpochs).mockResolvedValue([]);
    const wraps = await Promise.all([0, 1, 2, 3, 4].map((e) => wrapOf(e)));
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 4,
      wraps,
      session: null,
      pageSize: 2
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'covered',
      firstKeyEpoch: 0,
      caughtUpKeyEpoch: 4
    });
  });

  it('not covered, archive-unreachable: an earlier gap no archive carries', async () => {
    vi.mocked(archivedKeyEpochs).mockRejectedValue(
      new ProjectGroupError('archive-invalid', 'missing')
    );
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0), await wrapOf(1), await wrapOf(3)],
      session: { inGroup: true, epoch: 3 }
    });
    expect(one(prepared)).toEqual({
      projectId: PROJECT,
      outcome: 'not-covered',
      reason: 'archive-unreachable',
      continuation: { kind: 'unchanged-by-switch' },
      firstKeyEpoch: 0,
      caughtUpKeyEpoch: 3,
      reachableThrough: 3,
      missingKeyEpochs: [2],
      repairedKeyEpochs: []
    });
    // Only the newest epoch's PSK is at hand: nothing else is re-sent.
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
    expect(prepared.ready).toBe(true);
  });

  it('not covered, below-group-base: backfill under a reset’s base that no archive carries', async () => {
    // The group was reset at key epoch 5; the reset's archive lost 3 and 4.
    vi.mocked(archivedKeyEpochs).mockImplementation(
      async (_ctx, _projectId, keyEpoch) => (keyEpoch === 6 ? [5] : [])
    );
    const prepared = await prepare({
      keyEpochBase: 5,
      epoch: 1,
      wraps: [await wrapOf(2), await wrapOf(6)],
      session: { inGroup: true, epoch: 1 }
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'not-covered',
      reason: 'below-group-base',
      continuation: { kind: 'unchanged-by-switch' },
      reachableThrough: 6,
      missingKeyEpochs: [3, 4]
    });
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
  });

  it('not covered, wrap-unopenable: a stored wrap of the newest epoch K₁ cannot open', async () => {
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 2,
      wraps: [
        await wrapOf(0),
        await wrapOf(1),
        await wrapOf(2, 2, new Uint8Array(32).fill(0x77))
      ],
      session: { inGroup: true, epoch: 2 },
      leaves: [
        { userId: USER, deviceId: DEVICE },
        { userId: USER, deviceId: 'pq_desktop' },
        { userId: USER, deviceId: 'pq_removed' }
      ]
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'not-covered',
      reason: 'wrap-unopenable',
      reachableThrough: 1,
      missingKeyEpochs: [2],
      // This device holds the epoch: its next processed epoch's archive
      // carries it, under K₂.
      continuation: {
        kind: 'process-after-switch',
        holderDeviceIds: ['pq_desktop', DEVICE],
        byMemberAdd: false
      }
    });
    // The Worker keeps a stored wrap: re-sending would change nothing.
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
  });

  it('opens a wrap under an older account key through K₁’s history', async () => {
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0, 0), await wrapOf(1, 0)],
      session: null
    });
    expect(one(prepared)).toMatchObject({ outcome: 'covered' });
  });

  it('an older account key no history reaches leaves its wrap unopenable; a failed history read blocks', async () => {
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0, 1, K0), await wrapOf(1)],
      session: null
    };
    vi.mocked(archivedKeyEpochs).mockResolvedValue([]);
    expect(one(await prepare(fx))).toMatchObject({
      outcome: 'not-covered',
      reason: 'wrap-unopenable',
      missingKeyEpochs: [0],
      reachableThrough: 1
    });
    expect(
      one(
        await prepare({
          ...fx,
          historyError: new TypeError('offline')
        })
      )
    ).toMatchObject({ outcome: 'gap', reason: 'readback-failed' });
  });

  it('joins by a pending Welcome before reading back', async () => {
    vi.mocked(joinProjectByWelcome).mockResolvedValue({
      epoch: 1,
      keyEpoch: 1
    });
    await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: false, epoch: null }
    });
    expect(joinProjectByWelcome).toHaveBeenCalledOnce();
    expect(catchUpProjectGroup).toHaveBeenCalledOnce();
  });

  it('does not rejoin a removed device, nor join without a leaf', async () => {
    const wraps = [await wrapOf(0)];
    await prepare({
      keyEpochBase: 0,
      epoch: 0,
      wraps,
      session: { inGroup: false, epoch: null, removed: true }
    });
    await prepare({ keyEpochBase: 0, epoch: 0, wraps, session: null });
    expect(joinProjectByWelcome).not.toHaveBeenCalled();
    expect(catchUpProjectGroup).not.toHaveBeenCalled();
  });

  it('gap, catch-up-failed: a transport failure blocks; a protocol refusal is not covered', async () => {
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0), await wrapOf(1)],
      // The session is behind: it cannot repair the newest epoch.
      session: { inGroup: true, epoch: 1 },
      leaves: [
        { userId: USER, deviceId: DEVICE },
        { userId: 'user_owner', deviceId: 'owner_laptop' }
      ]
    };
    vi.mocked(catchUpProjectGroup).mockRejectedValueOnce(
      new ProjectGroupApiError(503, 'busy', undefined, {})
    );
    const blocked = await prepare(fx);
    expect(one(blocked)).toMatchObject({
      outcome: 'gap',
      reason: 'catch-up-failed',
      missingKeyEpochs: [2, 3],
      detail: 'busy'
    });
    expect(blocked.ready).toBe(false);
    vi.mocked(catchUpProjectGroup).mockRejectedValueOnce(
      new ProjectGroupError('server-mismatch', 'skipped an epoch')
    );
    const listed = await prepare(fx);
    expect(one(listed)).toMatchObject({
      outcome: 'not-covered',
      reason: 'newest-epoch-unreached',
      reachableThrough: 1,
      detail: 'skipped an epoch',
      continuation: {
        kind: 'process-after-switch',
        holderDeviceIds: [],
        byMemberAdd: true
      }
    });
    expect(listed.ready).toBe(true);
  });

  it('gap, readback-failed: the Worker could not be read', async () => {
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 0,
      wraps: [],
      session: null,
      groupError: new ProjectGroupApiError(500, 'down', undefined, {})
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed'
    });
  });

  it('not covered, no-access: the server no longer lets this account read it', async () => {
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 0,
      wraps: [],
      session: null,
      groupError: new ProjectGroupApiError(404, 'gone', undefined, {})
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'not-covered',
      reason: 'no-access',
      continuation: { kind: 'unchanged-by-switch' }
    });
  });

  it('repairs only the newest epoch, from a session at it, once', async () => {
    vi.mocked(postOwnEpochKeys).mockResolvedValue(undefined);
    // The upload "succeeds" but the Worker still holds nothing: blocking.
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0)],
      session: { inGroup: true, epoch: 1 }
    });
    expect(postOwnEpochKeys).toHaveBeenCalledOnce();
    expect(vi.mocked(postOwnEpochKeys).mock.calls[0]![2]).toBe(1);
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed',
      missingKeyEpochs: [1]
    });
  });
});

describe('pqSwitchEnabled', () => {
  it('reads only a clear yes from the config route', async () => {
    const answer = (body: unknown, status = 200) =>
      vi.fn(async () => new Response(JSON.stringify(body), { status }));
    expect(await pqSwitchEnabled(answer({ pqSwitchEnabled: true }))).toBe(true);
    expect(await pqSwitchEnabled(answer({ pqSwitchEnabled: 'true' }))).toBe(
      false
    );
    expect(await pqSwitchEnabled(answer({ enabled: true }))).toBe(false);
    expect(await pqSwitchEnabled(answer({ pqSwitchEnabled: true }, 500))).toBe(
      false
    );
    expect(
      await pqSwitchEnabled(async () => {
        throw new TypeError('offline');
      })
    ).toBe(false);
  });
});
