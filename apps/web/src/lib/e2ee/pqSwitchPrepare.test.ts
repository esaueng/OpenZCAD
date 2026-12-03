import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { toBase64Url, wrapKey } from '@openzcad/crypto';
import type { E2eeProjectKeyWrap } from '@openzcad/shared';
import {
  EncryptionFlowError,
  type AccountView,
  type E2eeContext
} from './accountKeys';
import type { MlsProjectSessions } from './mls/projectSessions';
import {
  ProjectGroupApiError,
  ProjectGroupError,
  ProjectJoinBusy,
  archivedProjectKeys,
  catchUpProjectGroup,
  epochAuthority,
  epochMaterialMatches,
  joinProjectByWelcome,
  ownSessionKeyEpoch,
  postOwnEpochKeys,
  welcomeJoinSettled,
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
  archivedProjectKeys: vi.fn(),
  catchUpProjectGroup: vi.fn(),
  epochAuthority: vi.fn(),
  epochMaterialMatches: vi.fn(),
  joinProjectByWelcome: vi.fn(),
  ownSessionKeyEpoch: vi.fn(),
  postOwnEpochKeys: vi.fn(),
  welcomeJoinSettled: vi.fn()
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
  /** The group's reset generation; 0 by default. */
  generation?: number;
  wraps: E2eeProjectKeyWrap[];
  /** This device's session: null for none. */
  session: {
    inGroup: boolean;
    epoch: number | null;
    removed?: boolean;
    pendingRejoin?: boolean;
    /** A provisional Welcome join a closed page left. */
    pendingJoin?: boolean;
  } | null;
  /** Verified group members at any epoch (`epochAuthority`). */
  members?: { userId: string; deviceId: string }[];
  /** Users the verified roles list as owners. */
  owners?: string[];
  /**
   * The MLS epoch the session's material is from, when another tab moved
   * the session on just before it was read: the session and the group move
   * there too (the group to `groupAfterMaterial` when another device
   * committed further).
   */
  materialEpoch?: number;
  groupAfterMaterial?: number;
  /** The group's MLS epoch at successive reads, then `epoch`. */
  groupEpochs?: number[];
  groupError?: Error;
  /** Opening an older account key fails so. */
  historyError?: Error;
  pageSize?: number;
}

/** Every account key the fixture handed out, to check they are zeroed. */
let handedOut: Uint8Array[] = [];

/** The fixture `epochAuthority` answers for. */
let fixture: Fixture;

/** Calls to `sessions.exclusive`, and whether one is open. */
let exclusive: { calls: number; open: boolean };

function groups(fx: Fixture): ProjectGroupContext {
  fixture = fx;
  const sessions = {
    exclusive: async (
      _ref: unknown,
      run: (view: unknown) => Promise<unknown>
    ) => {
      exclusive.calls++;
      exclusive.open = true;
      try {
        return await run(sessions);
      } finally {
        exclusive.open = false;
      }
    }
  };
  return {
    api: {
      group: async () => {
        if (fx.groupError) throw fx.groupError;
        const epoch = fx.groupEpochs?.shift() ?? fx.epoch;
        return {
          group: {
            groupId: 'grp_pq',
            generation: fx.generation ?? 0,
            keyEpochBase: fx.keyEpochBase,
            epoch
          }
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
      }
    } as unknown as ProjectGroupContext['api'],
    sessions: Object.assign(sessions, {
      leaf: async () => (fx.session ? { leaf: true } : null),
      status: async () => ({
        removed: false,
        pendingRejoin: false,
        pendingCommit: null,
        ...fx.session
      }),
      epochMaterial: async () => {
        const epoch = fx.materialEpoch ?? fx.session?.epoch ?? fx.epoch;
        if (fx.materialEpoch !== undefined && fx.session) {
          fx.session = { ...fx.session, epoch: fx.materialEpoch };
          fx.epoch = Math.max(
            fx.epoch,
            fx.groupAfterMaterial ?? fx.materialEpoch
          );
        }
        return {
          epoch,
          projectKey: projectKey(fx.keyEpochBase + epoch),
          rejoinPsk: {},
          epochAuthenticator: new Uint8Array(32).fill(epoch)
        };
      }
    }) as unknown as MlsProjectSessions,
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
  exclusive = { calls: 0, open: false };
  // Catch-up takes the session to the group's position, inside the lock.
  vi.mocked(catchUpProjectGroup).mockImplementation(async () => {
    expect(exclusive.open).toBe(true);
    if (fixture.session?.inGroup) {
      fixture.session = { ...fixture.session, epoch: fixture.epoch };
    }
    const epoch = fixture.session?.epoch ?? fixture.epoch;
    return { epoch, keyEpoch: fixture.keyEpochBase + epoch };
  });
  vi.mocked(joinProjectByWelcome).mockResolvedValue(null);
  vi.mocked(welcomeJoinSettled).mockResolvedValue(undefined);
  // The session's position from its status. The real one also proves the
  // material against the epoch's archive (the integration suite runs it).
  vi.mocked(ownSessionKeyEpoch).mockImplementation(
    async (ctx, projectId, group) => {
      const ref = { userId: USER, deviceId: DEVICE, projectId };
      if (!(await ctx.sessions.leaf(ref))) return null;
      const status = await ctx.sessions.status(ref);
      if (status.inGroup && (status.pendingJoin || status.pendingArchive)) {
        return 'unsettled';
      }
      if (!status.inGroup || status.epoch === null || status.pendingCommit) {
        return null;
      }
      if (status.epoch > group.epoch && group.generation > 0) return 'stale';
      return group.keyEpochBase + status.epoch;
    }
  );
  vi.mocked(postOwnEpochKeys).mockResolvedValue(undefined);
  vi.mocked(archivedProjectKeys).mockImplementation(
    async (_ctx: unknown, _projectId: string, keyEpoch: number) =>
      new Map(
        Array.from({ length: keyEpoch }, (_, i) => [i, projectKey(i)] as const)
      )
  );
  vi.mocked(epochMaterialMatches).mockResolvedValue(true);
  vi.mocked(epochAuthority).mockImplementation(
    async () =>
      ({
        members: fixture.members ?? [],
        roles: {
          rejoinWindow: 4,
          users: (fixture.owners ?? []).map((userId) => ({
            userId,
            role: 'owner',
            since: 0
          }))
        }
      }) as never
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
    expect(vi.mocked(archivedProjectKeys).mock.calls.map((c) => c[2])).toEqual([
      3
    ]);
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
  });

  it('pages through the stored wraps', async () => {
    vi.mocked(archivedProjectKeys).mockResolvedValue(new Map());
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
    vi.mocked(archivedProjectKeys).mockRejectedValue(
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
      missingRanges: [
        {
          reason: 'archive-unreachable',
          keyEpochs: [2],
          continuation: { kind: 'unchanged-by-switch' }
        }
      ],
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
    vi.mocked(archivedProjectKeys).mockImplementation(
      async (_ctx: unknown, _projectId: string, keyEpoch: number) =>
        new Map(keyEpoch === 6 ? [[5, projectKey(5)] as const] : [])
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
      // Verified members at the newest reachable epoch; `pq_removed` is
      // no longer in the account's list.
      members: [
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
    vi.mocked(archivedProjectKeys).mockResolvedValue(new Map());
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
      members: [
        { userId: USER, deviceId: DEVICE },
        { userId: 'user_owner', deviceId: 'owner_laptop' }
      ],
      owners: ['user_owner']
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

describe('preparePqSwitch: review findings (gpt-6.2-sol, PR #2592)', () => {
  it('never posts a moved session’s newer material under the epoch it checked (finding 1)', async () => {
    // Another tab processed the next Commit between the readback and the
    // material read: the material is from MLS epoch 2, not 1.
    const moved = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0)],
      session: { inGroup: true, epoch: 1 },
      materialEpoch: 2
    });
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
    expect(one(moved)).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed',
      missingKeyEpochs: [1, 2],
      detail: expect.stringMatching(/no longer at key epoch 1/) as string
    });
    // Same epoch number, but not the key and authenticator epoch 1's
    // archive records (a reset group, or any other mix-up).
    vi.mocked(epochMaterialMatches).mockResolvedValueOnce(false);
    const mismatched = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0)],
      session: { inGroup: true, epoch: 1 }
    });
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
    expect(one(mismatched)).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed'
    });
    expect(mismatched.ready).toBe(false);
  });

  it('refuses a readback below the position catch-up reached (finding 3)', async () => {
    // Catch-up processed through key epoch 3 (its upload failed), and the
    // server then reports epoch 2, where every wrap is stored.
    vi.mocked(catchUpProjectGroup).mockResolvedValue({ epoch: 3, keyEpoch: 3 });
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 2,
      wraps: [await wrapOf(0), await wrapOf(1), await wrapOf(2)],
      session: { inGroup: true, epoch: 3 }
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed',
      detail: expect.stringMatching(/caught up to 3/) as string
    });
    expect(prepared.ready).toBe(false);
  });

  it('names holders from verified membership, and blocks when it cannot be verified (finding 4)', async () => {
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 2,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: null,
      members: [
        { userId: USER, deviceId: 'pq_desktop' },
        { userId: 'user_owner', deviceId: 'owner_laptop' }
      ],
      owners: ['user_owner']
    };
    expect(one(await prepare(fx))).toMatchObject({
      outcome: 'not-covered',
      reason: 'newest-epoch-unreached',
      continuation: {
        kind: 'process-after-switch',
        holderDeviceIds: ['pq_desktop'],
        byMemberAdd: true
      }
    });
    // Membership is read at the newest reachable epoch.
    expect(vi.mocked(epochAuthority).mock.calls.at(-1)![2]).toBe(1);
    // A member who does not own the project cannot add a device.
    expect(one(await prepare({ ...fx, owners: [] }))).toMatchObject({
      outcome: 'not-covered',
      continuation: { holderDeviceIds: ['pq_desktop'], byMemberAdd: false }
    });
    // A lookup that fails proves nothing: not ready, never "unchanged".
    vi.mocked(epochAuthority).mockRejectedValueOnce(
      new ProjectGroupError('archive-invalid', 'unverifiable')
    );
    const blocked = await prepare(fx);
    expect(one(blocked)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed',
      missingKeyEpochs: [2]
    });
    expect(blocked.ready).toBe(false);
  });

  it('an interior gap another account device may still fill is listed with that device, not as unchanged (finding 5)', async () => {
    vi.mocked(archivedProjectKeys).mockRejectedValue(
      new ProjectGroupError('archive-invalid', 'missing')
    );
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0), await wrapOf(1), await wrapOf(3)],
      session: { inGroup: true, epoch: 3 },
      members: [
        { userId: USER, deviceId: DEVICE },
        { userId: USER, deviceId: 'pq_desktop' }
      ],
      owners: [USER]
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'not-covered',
      reason: 'archive-unreachable',
      missingKeyEpochs: [2],
      // pq_desktop, a member at epoch 1, may still be behind epoch 2: it
      // fills the gap under K₁ if it catches up before the commit (a rerun
      // then finds it covered), or under K₂ after. This device is past it.
      continuation: {
        kind: 'process-after-switch',
        holderDeviceIds: ['pq_desktop'],
        byMemberAdd: false
      }
    });
    expect(vi.mocked(epochAuthority).mock.calls.at(-1)![2]).toBe(1);
  });
});

describe('preparePqSwitch: re-check findings (gpt-6.2-sol, PR #2592)', () => {
  it('a session that moved during the repair blocks even when the group is further on (finding 2)', async () => {
    // Another tab moves the session from 1 to 2 as the repair reads it
    // (the upload is refused), and another device commits to 3 before the
    // second readback: this device no longer holds the newest epoch.
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0)],
      session: { inGroup: true, epoch: 1 },
      materialEpoch: 2,
      groupAfterMaterial: 3,
      members: [{ userId: USER, deviceId: 'pq_desktop' }]
    });
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed',
      caughtUpKeyEpoch: 3,
      missingKeyEpochs: [1, 2, 3],
      detail: expect.stringMatching(/no longer at key epoch 1/) as string
    });
    expect(prepared.ready).toBe(false);
  });

  it('refuses a readback below any position seen, not only catch-up’s (finding 3)', async () => {
    // Catch-up and the first readback put the group and the session at 2;
    // the repair of 2 fails, and the second readback reports 1, where every
    // wrap is stored.
    vi.mocked(postOwnEpochKeys).mockRejectedValue(new TypeError('offline'));
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 2,
      groupEpochs: [2, 1],
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: true, epoch: 2 }
    });
    expect(postOwnEpochKeys).toHaveBeenCalledOnce();
    expect(vi.mocked(postOwnEpochKeys).mock.calls[0]![2]).toBe(2);
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed',
      detail: expect.stringMatching(
        /reports key epoch 1.*caught up to 2/
      ) as string
    });
    expect(prepared.ready).toBe(false);
    // A session ahead of the server's position (catch-up refused) is
    // refused the same way.
    vi.mocked(catchUpProjectGroup).mockRejectedValueOnce(
      new ProjectGroupError('server-mismatch', 'behind')
    );
    const ahead = await prepare({
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: true, epoch: 2 }
    });
    expect(one(ahead)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed'
    });
  });

  it('resolves keys in the reader’s order, so an archive the reader fails on blocks (finding 4)', async () => {
    // Epoch 1 has no wrap. The reader asks archive 2 first and stops on its
    // 503; archive 3 would carry epoch 1. Prepare must not count it.
    const busy = new ProjectGroupApiError(503, 'busy', undefined, {});
    vi.mocked(archivedProjectKeys).mockImplementation(
      async (_ctx: unknown, _projectId: string, keyEpoch: number) => {
        if (keyEpoch === 2) throw busy;
        return new Map(
          Array.from(
            { length: keyEpoch },
            (_, i) => [i, projectKey(i)] as const
          )
        );
      }
    );
    const prepared = await prepare({
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0), await wrapOf(2), await wrapOf(3)],
      session: null
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed',
      detail: 'busy'
    });
    expect(vi.mocked(archivedProjectKeys).mock.calls.map((c) => c[2])).toEqual([
      2
    ]);
    // With archive 2 present but not carrying epoch 1, the nearest later
    // archive that does (3) reaches it, as for the reader.
    vi.mocked(archivedProjectKeys).mockImplementation(
      async (_ctx: unknown, _projectId: string, keyEpoch: number) =>
        new Map(
          keyEpoch === 2
            ? [[0, projectKey(0)] as const]
            : Array.from(
                { length: keyEpoch },
                (_, i) => [i, projectKey(i)] as const
              )
        )
    );
    expect(
      one(
        await prepare({
          keyEpochBase: 0,
          epoch: 3,
          wraps: [await wrapOf(0), await wrapOf(2), await wrapOf(3)],
          session: null
        })
      )
    ).toMatchObject({ outcome: 'covered' });
  });

  it('reports a below-base gap and a fillable interior gap each with its own continuation (finding 5)', async () => {
    // A reset at key epoch 5 lost epoch 4; epoch 7's upload was lost and
    // epoch 8's archive does not carry it. pq_desktop was a member at 6.
    vi.mocked(archivedProjectKeys).mockImplementation(
      async (_ctx: unknown, _projectId: string, keyEpoch: number) =>
        new Map(keyEpoch === 6 ? [[5, projectKey(5)] as const] : [])
    );
    const prepared = await prepare({
      keyEpochBase: 5,
      epoch: 3,
      wraps: [await wrapOf(3), await wrapOf(6), await wrapOf(8)],
      session: { inGroup: true, epoch: 3 },
      members: [
        { userId: USER, deviceId: DEVICE },
        { userId: USER, deviceId: 'pq_desktop' }
      ]
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'not-covered',
      reason: 'archive-unreachable',
      missingKeyEpochs: [4, 7],
      continuation: {
        kind: 'process-after-switch',
        holderDeviceIds: ['pq_desktop'],
        byMemberAdd: false
      },
      missingRanges: [
        {
          reason: 'archive-unreachable',
          keyEpochs: [7],
          continuation: {
            kind: 'process-after-switch',
            holderDeviceIds: ['pq_desktop'],
            byMemberAdd: false
          }
        },
        {
          reason: 'below-group-base',
          keyEpochs: [4],
          continuation: { kind: 'unchanged-by-switch' }
        }
      ]
    });
    expect(vi.mocked(epochAuthority).mock.calls.at(-1)![2]).toBe(6);
    expect(prepared.ready).toBe(true);
  });
});

describe('preparePqSwitch: third re-check (gpt-6.2-sol, PR #2592)', () => {
  it('runs each project’s whole sequence inside the session’s exclusive hold (finding 1)', async () => {
    vi.mocked(postOwnEpochKeys).mockImplementation(async () => {
      expect(exclusive.open).toBe(true);
    });
    const prepared = await prepare(
      {
        keyEpochBase: 0,
        epoch: 1,
        wraps: [await wrapOf(0)],
        session: { inGroup: true, epoch: 1 }
      },
      { projects: async () => [PROJECT, 'proj_other'] }
    );
    expect(exclusive).toEqual({ calls: 2, open: false });
    expect(prepared.projects).toHaveLength(2);
    expect(postOwnEpochKeys).toHaveBeenCalled();
  });

  it('catches up again when the group moves on after catch-up, and repairs the epoch it reaches (finding 1)', async () => {
    // Catch-up stopped at 1; another device then committed to 3. Epoch 2's
    // wrap is missing. Before, the session (behind the group) skipped the
    // repair and the gap was listed as not covered.
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: true, epoch: 1 }
    };
    vi.mocked(catchUpProjectGroup).mockResolvedValueOnce({
      epoch: 1,
      keyEpoch: 1
    });
    vi.mocked(postOwnEpochKeys).mockImplementation(
      async (_ctx: unknown, _projectId: string, keyEpoch: number) => {
        fx.wraps.push(await wrapOf(keyEpoch));
      }
    );
    const prepared = await prepare(fx);
    expect(catchUpProjectGroup).toHaveBeenCalledTimes(2);
    expect(one(prepared)).toMatchObject({
      outcome: 'repaired',
      repairedKeyEpochs: [3],
      caughtUpKeyEpoch: 3
    });
    // When the repair does not store, the epoch it holds blocks.
    vi.mocked(postOwnEpochKeys).mockResolvedValue(undefined);
    vi.mocked(catchUpProjectGroup).mockResolvedValueOnce({
      epoch: 1,
      keyEpoch: 1
    });
    const blocked = await prepare({
      keyEpochBase: 0,
      epoch: 3,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: true, epoch: 1 }
    });
    expect(one(blocked)).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed',
      missingKeyEpochs: [2, 3]
    });
  });

  it('a session from before a reset contributes no position and does not block proven coverage (finding 2)', async () => {
    // The group was reset at key epoch 4 (new group at MLS epoch 0); this
    // device still holds the old group's MLS epoch 3, which base + 3 would
    // misread as key epoch 7. Every key is stored.
    vi.mocked(catchUpProjectGroup).mockRejectedValue(
      new ProjectGroupError(
        'no-session',
        'This device’s encryption state is from before the project’s group was reset.'
      )
    );
    const fx = async (): Promise<Fixture> => ({
      keyEpochBase: 4,
      epoch: 0,
      generation: 1,
      wraps: await Promise.all([0, 1, 2, 3, 4].map((e) => wrapOf(e))),
      session: { inGroup: true, epoch: 3 }
    });
    const prepared = await prepare(await fx());
    expect(one(prepared)).toEqual({
      projectId: PROJECT,
      outcome: 'covered',
      firstKeyEpoch: 0,
      caughtUpKeyEpoch: 4,
      rejoinNeeded: true
    });
    expect(prepared.ready).toBe(true);
    // Every retry agrees.
    expect(one(await prepare(await fx()))).toMatchObject({
      outcome: 'covered'
    });
    expect(postOwnEpochKeys).not.toHaveBeenCalled();
  });
});

describe('preparePqSwitch: fourth re-check (gpt-6.2-sol, PR #2592)', () => {
  const allStored = async (fx: Partial<Fixture> = {}): Promise<Fixture> => ({
    keyEpochBase: 0,
    epoch: 2,
    wraps: await Promise.all([0, 1, 2].map((e) => wrapOf(e))),
    session: { inGroup: true, epoch: 2 },
    ...fx
  });

  it('waits outside the lock for a Welcome join already running on the page (finding 1)', async () => {
    let settle!: () => void;
    vi.mocked(welcomeJoinSettled).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        settle = resolve;
      })
    );
    const prepared = prepare(await allStored());
    await new Promise((resolve) => setTimeout(resolve, 10));
    // The running join needs the lock: preparation has not taken it.
    expect(exclusive.calls).toBe(0);
    settle();
    expect(one(await prepared)).toMatchObject({ outcome: 'covered' });
    expect(exclusive.calls).toBe(1);
  });

  it('a join that does not settle within the bound is a busy gap, without the lock (finding 1)', async () => {
    vi.mocked(welcomeJoinSettled).mockReturnValueOnce(new Promise(() => {}));
    const prepared = await prepare(await allStored(), {
      projectTimeoutMs: 20
    });
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'busy',
      firstKeyEpoch: null,
      caughtUpKeyEpoch: null
    });
    expect(prepared.ready).toBe(false);
    expect(exclusive.calls).toBe(0);
  });

  it('a join that starts while preparation holds the project is a busy gap, and the lock is released (finding 1)', async () => {
    vi.mocked(joinProjectByWelcome).mockRejectedValueOnce(
      new ProjectJoinBusy(PROJECT)
    );
    const fx = await allStored({ session: { inGroup: false, epoch: null } });
    const prepared = await prepare(fx);
    expect(one(prepared)).toMatchObject({ outcome: 'gap', reason: 'busy' });
    expect(exclusive).toEqual({ calls: 1, open: false });
    // Once that join settled, preparation goes on.
    vi.mocked(joinProjectByWelcome).mockImplementationOnce(async () => {
      fixture.session = { inGroup: true, epoch: 2 };
      return { epoch: 2, keyEpoch: 2 };
    });
    expect(one(await prepare(fx))).toMatchObject({ outcome: 'covered' });
  });

  it('a session holding a provisional Welcome join gives no position and does not block proven coverage (finding 4)', async () => {
    const material = vi.fn();
    const fx = await allStored({
      session: { inGroup: true, epoch: 2, pendingJoin: true }
    });
    const d = deps(fx);
    Object.assign(d.groups.sessions, { epochMaterial: material });
    const first = await preparePqSwitch(d, new Uint8Array(32));
    expect(one(first)).toEqual({
      projectId: PROJECT,
      outcome: 'covered',
      firstKeyEpoch: 0,
      caughtUpKeyEpoch: 2,
      rejoinNeeded: true
    });
    // It neither processes nor exports, and every retry agrees.
    expect(catchUpProjectGroup).not.toHaveBeenCalled();
    expect(material).not.toHaveBeenCalled();
    expect(one(await preparePqSwitch(d, new Uint8Array(32)))).toMatchObject({
      outcome: 'covered',
      rejoinNeeded: true
    });
    // Without the newest wrap it is listed, never a readback failure.
    const missing = await allStored({
      wraps: await Promise.all([0, 1].map((e) => wrapOf(e))),
      session: { inGroup: true, epoch: 2, pendingJoin: true }
    });
    expect(one(await prepare(missing))).toMatchObject({
      outcome: 'not-covered',
      reason: 'newest-epoch-unreached',
      missingKeyEpochs: [2],
      rejoinNeeded: true
    });
  });

  it('a request that stalls under the lock times out as a gap and releases it (finding 3)', async () => {
    const fx = await allStored();
    const d = deps(fx, { projectTimeoutMs: 30 });
    let stalled = 0;
    Object.assign(d.groups.api, {
      keys: () => {
        stalled++;
        return new Promise(() => {});
      }
    });
    const prepared = await preparePqSwitch(d, new Uint8Array(32));
    expect(stalled).toBe(1);
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'timed-out',
      detail: expect.stringContaining('Prepare again') as unknown
    });
    expect(exclusive).toEqual({ calls: 1, open: false });
  });

  it('cancelling during a stalled request releases the lock before refusing (finding 3)', async () => {
    const fx = await allStored();
    const controller = new AbortController();
    const d = deps(fx, { signal: controller.signal });
    const bound: (AbortSignal | undefined)[] = [];
    let reached!: () => void;
    const stalledAt = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const api = d.groups.api;
    Object.assign(api, {
      // An API that takes the signal is handed it.
      withSignal: (signal: AbortSignal) => {
        bound.push(signal);
        return {
          ...api,
          keys: () => {
            reached();
            return new Promise(() => {});
          }
        };
      }
    });
    const prepared = preparePqSwitch(d, new Uint8Array(32));
    await stalledAt;
    expect(exclusive.open).toBe(true);
    controller.abort();
    await refusal(prepared, 'cancelled');
    expect(exclusive).toEqual({ calls: 1, open: false });
    expect(bound).toHaveLength(1);
    expect(bound[0]!.aborted).toBe(true);
  });
});

describe('preparePqSwitch: round-four re-check (gpt-6.2-sol, PR #2592)', () => {
  it('binds the member lists, revocation statements and account recheck to the signal, so a stall in one times out (finding 1)', async () => {
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: true, epoch: 1 }
    };
    // The page builds each over its own API, which no signal reaches.
    const stalled = () => new Promise<never>(() => {});
    const d = deps(fx, { projectTimeoutMs: 30 });
    Object.assign(d.groups, {
      members: { lists: stalled },
      revocations: { verified: stalled },
      onDeviceListChanged: stalled
    });
    let settled: string[] = [];
    vi.mocked(catchUpProjectGroup).mockImplementationOnce(async (ctx) => {
      settled = (
        await Promise.allSettled([
          ctx.members!.lists(PROJECT),
          ctx.revocations!.verified(),
          Promise.resolve(ctx.onDeviceListChanged!())
        ])
      ).map((r) => r.status);
      return { epoch: 1, keyEpoch: 1 };
    });
    const prepared = await preparePqSwitch(d, new Uint8Array(32));
    expect(settled).toEqual(['rejected', 'rejected', 'rejected']);
    expect(one(prepared)).toMatchObject({
      outcome: 'gap',
      reason: 'timed-out'
    });
    expect(exclusive).toEqual({ calls: 1, open: false });
  });

  it('hands the hold its signal, so a wait no request binding reaches cannot keep the lock', async () => {
    const fx: Fixture = {
      keyEpochBase: 0,
      epoch: 1,
      wraps: [await wrapOf(0), await wrapOf(1)],
      session: { inGroup: true, epoch: 1 }
    };
    const d = deps(fx);
    const signals: (AbortSignal | undefined)[] = [];
    const sessions = d.groups.sessions as unknown as {
      exclusive: (
        ref: unknown,
        run: (view: unknown) => Promise<unknown>,
        options?: { signal?: AbortSignal }
      ) => Promise<unknown>;
    };
    const original = sessions.exclusive;
    sessions.exclusive = (ref, run, options) => {
      signals.push(options?.signal);
      return original(ref, run);
    };
    expect(one(await preparePqSwitch(d, new Uint8Array(32)))).toMatchObject({
      outcome: 'covered'
    });
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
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
