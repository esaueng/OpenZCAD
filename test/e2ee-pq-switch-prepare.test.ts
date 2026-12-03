/**
 * The prepare phase of the per-account post-quantum switch (ADR-024,
 * amendment of 2026-12-02, Per-credential migration; open issues 3 and 5):
 * real devices run `preparePqSwitch` with the real project-group module
 * and in-process MLS against the real Worker routes over SQLite.
 *
 * - Open issue 5: an account whose recovery key fails changes no project
 *   state and processes no Commit.
 * - Open issue 3: every per-project outcome (covered, repaired, not covered
 *   with its continuation, and a blocking gap), with the stored wraps read
 *   back from the Worker rather than trusted, and the continuation of a
 *   not-covered project carried out after a simulated switch.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  accountKeySequences,
  generateRecoveryKey,
  generateSymmetricKey,
  toBase64Url,
  unwrapKey,
  wrapKey,
  fromBase64Url
} from '@openzcad/crypto';
import { admitDevelopmentE2eeWrite } from '../apps/web/worker/e2eeWriteAuthorization';
import { handleE2eeRequest } from '../apps/web/worker/e2ee';
import {
  setUpEncryption,
  type AccountView,
  type E2eeContext
} from '../apps/web/src/lib/e2ee/accountKeys';
import { createE2eeApi } from '../apps/web/src/lib/e2ee/e2eeApi';
import { memoryDeviceStore } from '../apps/web/src/lib/e2ee/deviceStore';
import {
  allowKeySession,
  getKeySessionRevision
} from '../apps/web/src/lib/e2ee/keySession';
import {
  ProjectGroupError,
  catchUpProjectGroup,
  commitProjectGroup,
  joinProjectGroup,
  projectKeyForEpoch,
  projectKeyWrapContext,
  type ProjectGroupContext
} from '../apps/web/src/lib/e2ee/projectGroups';
import {
  PqSwitchPrepareError,
  assertPreparedForCommit,
  pqSwitchEnabled,
  preparePqSwitch,
  type PqSwitchPrepareDeps,
  type PqSwitchProjectCoverage
} from '../apps/web/src/lib/e2ee/pqSwitchPrepare';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import { MlsProjectSessions } from '../apps/web/src/lib/e2ee/mls/projectSessions';
import {
  OTHER,
  OWNER,
  createEncrypted,
  device,
  makeAccount,
  newServer,
  rows,
  type Account,
  type Device
} from './support/e2ee-documents';
import { sharedProject } from './support/e2ee-members';
import { d1Database, migratedDatabase } from './d1-sqlite';

let owner: Account;
let other: Account;

beforeAll(async () => {
  owner = await makeAccount(OWNER, ['owner_laptop', 'owner_desktop']);
  other = await makeAccount(OTHER, [
    'other_laptop',
    'other_desktop',
    'other_spare'
  ]);
});

beforeEach(() => {
  allowKeySession(getKeySessionRevision());
});

afterEach(() => {
  forgetAllProjectKeys();
});

/** What preparation reads of an account view in these fixtures. */
const view = (account: Account): AccountView =>
  ({
    userId: account.userId,
    generation: 1,
    list: account.list,
    unlocked: true,
    deviceStatus: 'certified'
  }) as unknown as AccountView;

function deps(
  d: Device,
  projectIds: readonly string[],
  overrides: Partial<PqSwitchPrepareDeps> = {}
): PqSwitchPrepareDeps {
  return {
    keys: { userId: d.account.userId } as E2eeContext,
    account: view(d.account),
    groups: d.groups,
    projects: async () => projectIds,
    contacts: async () => null,
    enabled: async () => true,
    verifyRecovery: async () => ({ targetId: 'rk_1' }),
    now: () => 1_765_000_000_000,
    ...overrides
  };
}

/** Records each request a device sends, by method and path. */
function recordRequests(d: Device): string[] {
  const seen: string[] = [];
  const before = d.before;
  d.before = async (path, init) => {
    seen.push(`${init.method ?? 'GET'} ${path.split('?')[0]}`);
    await before?.(path, init);
  };
  return seen;
}

const ownerRef = (deviceId: string, projectId: string) => ({
  userId: OWNER,
  deviceId,
  projectId
});

const wrapRows = (
  srv: Parameters<typeof rows>[0],
  userId: string,
  projectId: string
) =>
  rows<{ key_epoch: number; account_key_sequence: number }>(
    srv,
    `SELECT key_epoch, account_key_sequence FROM e2ee_project_keys
     WHERE user_id = ? AND project_id = ? AND purpose = 'project-key'
     ORDER BY key_epoch`,
    userId,
    projectId
  );

const only = (projects: readonly PqSwitchProjectCoverage[]) => {
  expect(projects).toHaveLength(1);
  return projects[0]!;
};

/** Two owner devices in a solo project, the desktop one Commit behind. */
async function ownerBehind() {
  const srv = newServer([owner, other]);
  const laptop = device(srv, owner, 'owner_laptop');
  const { document } = await createEncrypted(laptop);
  const projectId = document.projectId;
  const desktop = device(srv, owner, 'owner_desktop');
  await joinProjectGroup(desktop.groups, projectId);
  const latest = await commitProjectGroup(laptop.groups, projectId);
  return { srv, laptop, desktop, projectId, latest };
}

describe('the recovery key comes first (ADR-024 open issue 5)', () => {
  it('an account whose recovery key fails changes no project state and processes no Commit', async () => {
    const { srv, desktop, projectId, latest } = await ownerBehind();
    const ref = ownerRef('owner_desktop', projectId);
    const before = await desktop.sessions.status(ref);
    expect(before.epoch).toBeLessThan(latest.epoch);
    const wrapsBefore = wrapRows(srv, OWNER, projectId);
    // A real account whose recovery key the user mistypes.
    const accounts = realAccountServer(OWNER);
    const recovery = await generateRecoveryKey();
    const account = await realAccount(accounts, recovery.secret);
    const wrong = await generateRecoveryKey();
    const requests = recordRequests(desktop);
    const listed: string[] = [];
    await expect(
      preparePqSwitch(
        {
          ...deps(desktop, [projectId]),
          keys: accounts,
          account,
          verifyRecovery: undefined,
          projects: async () => {
            listed.push('projects');
            return [projectId];
          }
        },
        wrong.secret
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PqSwitchPrepareError &&
        error.code === 'wrong-recovery-key'
    );
    // Nothing reached a project: no Commit read or processed, no wrap sent.
    expect(requests).toEqual([]);
    expect(listed).toEqual([]);
    const after = await desktop.sessions.status(ref);
    expect(after.epoch).toBe(before.epoch);
    expect(wrapRows(srv, OWNER, projectId)).toEqual(wrapsBefore);
  });

  it('the existing recovery key, opened end to end, lets preparation go on', async () => {
    const { desktop, projectId, latest } = await ownerBehind();
    const accounts = realAccountServer(OWNER);
    const recovery = await generateRecoveryKey();
    const account = await realAccount(accounts, recovery.secret);
    const prepared = await preparePqSwitch(
      {
        ...deps(desktop, [projectId]),
        keys: accounts,
        account,
        verifyRecovery: undefined
      },
      recovery.secret
    );
    expect(prepared.recovery).toEqual({
      verified: true,
      targetId: account.list.unlockTargets.find(
        (t) => t.kind === 'recovery-key'
      )!.targetId
    });
    expect(prepared.preSwitchKey.keySequence).toBe(
      accountKeySequences(account.list).at(-1)
    );
    expect(prepared.preSwitchKey.commitment).toEqual(
      account.list.head.accountKeyCommitment
    );
    expect(prepared.deviceListHead.sequence).toBe(account.list.head.sequence);
    // The catch-up ran after the check.
    const status = await desktop.sessions.status(
      ownerRef('owner_desktop', projectId)
    );
    expect(status.epoch).toBe(latest.epoch);
  });

  it('reads the switch as off from a Worker that does not turn it on', async () => {
    const srv = newServer([owner]);
    const d = device(srv, owner, 'owner_laptop');
    const config = (await (
      await d.fetcher('/api/e2ee/config')
    ).json()) as Record<string, unknown>;
    // Keys are open, so only the switch itself is off.
    expect(config.enabled).toBe(true);
    expect(config).not.toHaveProperty('pqSwitchEnabled');
    expect(await pqSwitchEnabled((path, init) => d.fetcher(path, init))).toBe(
      false
    );
  });

  it('refuses while the deployment has the switch off, before the recovery key', async () => {
    const { desktop, projectId } = await ownerBehind();
    let asked = false;
    await expect(
      preparePqSwitch(
        deps(desktop, [projectId], {
          enabled: async () => false,
          verifyRecovery: async () => {
            asked = true;
            return { targetId: 'rk_1' };
          }
        }),
        new Uint8Array(32)
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PqSwitchPrepareError && error.code === 'disabled'
    );
    expect(asked).toBe(false);
  });
});

describe('catch-up confirmed from the Worker (ADR-024 open issue 3)', () => {
  it('covered: a device behind catches up and every epoch reads back under K1', async () => {
    const { desktop, projectId, latest } = await ownerBehind();
    const prepared = await preparePqSwitch(
      deps(desktop, [projectId], {
        contacts: async () => ({
          head: { sequence: 3 },
          headHash: new Uint8Array(32).fill(7)
        })
      }),
      new Uint8Array(32)
    );
    expect(only(prepared.projects)).toEqual({
      projectId,
      outcome: 'covered',
      firstKeyEpoch: 0,
      caughtUpKeyEpoch: latest.keyEpoch
    });
    expect(prepared.ready).toBe(true);
    expect(prepared.contactsHead).toEqual({
      sequence: 3,
      innerEntryHash: new Uint8Array(32).fill(7)
    });
    expect(() => assertPreparedForCommit(prepared)).not.toThrow();
    expect(
      (await desktop.sessions.status(ownerRef('owner_desktop', projectId)))
        .epoch
    ).toBe(latest.epoch);
  });

  it('a failed epoch-wrap upload during catch-up blocks the floor commit until the wrap is stored', async () => {
    const { srv, laptop, member, projectId } = await sharedProject(
      [owner, other],
      owner,
      other,
      'editor'
    );
    // The owner moves on; only the member's processing wraps that epoch
    // for the member's account (slice 5-2, decision D1).
    const latest = await commitProjectGroup(laptop.groups, projectId);
    let refuse = true;
    member.before = async (path, init) => {
      if (refuse && init.method === 'POST' && path.endsWith('/keys')) {
        throw new TypeError('network down');
      }
    };
    const blocked = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    const gap = only(blocked.projects);
    expect(gap).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed',
      caughtUpKeyEpoch: latest.keyEpoch,
      missingKeyEpochs: [latest.keyEpoch]
    });
    expect(blocked.ready).toBe(false);
    expect(() => assertPreparedForCommit(blocked)).toThrow(
      PqSwitchPrepareError
    );
    // The catch-up's swallowed failure left no row: nothing was trusted.
    expect(
      wrapRows(srv, OTHER, projectId).map((r) => r.key_epoch)
    ).not.toContain(latest.keyEpoch);

    // Preparing again once uploads work stores the wrap and reads it back.
    refuse = false;
    const prepared = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    const repaired = only(prepared.projects);
    expect(repaired).toEqual({
      projectId,
      outcome: 'repaired',
      firstKeyEpoch: repaired.firstKeyEpoch,
      caughtUpKeyEpoch: latest.keyEpoch,
      repairedKeyEpochs: [latest.keyEpoch]
    });
    expect(repaired.firstKeyEpoch).toBeLessThan(latest.keyEpoch);
    expect(prepared.ready).toBe(true);
    expect(() => assertPreparedForCommit(prepared)).not.toThrow();
    expect(wrapRows(srv, OTHER, projectId).map((r) => r.key_epoch)).toContain(
      latest.keyEpoch
    );
  });

  it('repaired: an upload lost during catch-up is stored again in the same preparation', async () => {
    const { srv, laptop, member, projectId } = await sharedProject(
      [owner, other],
      owner,
      other,
      'editor'
    );
    const latest = await commitProjectGroup(laptop.groups, projectId);
    let failures = 1;
    member.before = async (path, init) => {
      if (init.method === 'POST' && path.endsWith('/keys') && failures > 0) {
        failures--;
        throw new TypeError('network down');
      }
    };
    const prepared = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    expect(only(prepared.projects)).toMatchObject({
      outcome: 'repaired',
      repairedKeyEpochs: [latest.keyEpoch]
    });
    expect(prepared.ready).toBe(true);
    expect(wrapRows(srv, OTHER, projectId).at(-1)).toEqual({
      key_epoch: latest.keyEpoch,
      account_key_sequence: 0
    });
  });

  it('not covered: a shared project whose only joined device is offline, and its continuation after the switch', async () => {
    // Its own account: the simulated switch below revokes a device.
    const other = await makeAccount(OTHER, [
      'other_laptop',
      'other_desktop',
      'other_spare'
    ]);
    const { srv, laptop, member, projectId } = await sharedProject(
      [owner, other],
      owner,
      other,
      'editor'
    );
    // The member's laptop is its only joined device, and it is offline
    // while the owner moves the group on.
    const latest = await commitProjectGroup(laptop.groups, projectId);
    const desktop = device(srv, other, 'other_desktop', { members: [owner] });
    const prepared = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    const coverage = only(prepared.projects);
    expect(coverage).toMatchObject({
      outcome: 'not-covered',
      reason: 'newest-epoch-unreached',
      caughtUpKeyEpoch: latest.keyEpoch,
      reachableThrough: latest.keyEpoch - 1,
      missingKeyEpochs: [latest.keyEpoch],
      continuation: {
        kind: 'process-after-switch',
        holderDeviceIds: ['other_laptop'],
        byMemberAdd: true
      }
    });
    // Listed to the user, but it does not block the commit.
    expect(prepared.ready).toBe(true);
    expect(() => assertPreparedForCommit(prepared)).not.toThrow();
    // Preparation wrote nothing for it.
    expect(
      wrapRows(srv, OTHER, projectId).map((r) => r.key_epoch)
    ).not.toContain(latest.keyEpoch);

    // The switch (simulated: the account key rotates to K₂), then the
    // laptop returns and processes the pending Commit: the epoch is
    // wrapped under K₂ only, which migrated credentials read.
    const k1 = new Uint8Array(other.accountKey);
    const k2 = await other.revoke(srv.db, 'other_spare');
    const k2Sequence = accountKeySequences(other.list).at(-1)!;
    expect(k2Sequence).toBeGreaterThan(0);
    const switched: ProjectGroupContext = {
      ...member.groups,
      account: {
        userId: OTHER,
        list: other.list,
        currentAccountKey: async () => ({
          key: new Uint8Array(k2),
          generation: 1,
          keySequence: k2Sequence
        }),
        openAccountKey: async (_generation, keySequence) => {
          if (keySequence === 0) return new Uint8Array(k1);
          throw new Error('no such key');
        }
      }
    };
    forgetAllProjectKeys();
    const caught = await catchUpProjectGroup(switched, projectId);
    expect(caught.keyEpoch).toBe(latest.keyEpoch);
    expect(wrapRows(srv, OTHER, projectId).at(-1)).toEqual({
      key_epoch: latest.keyEpoch,
      account_key_sequence: k2Sequence
    });
    forgetAllProjectKeys();
    expect(
      (await projectKeyForEpoch(switched, projectId, latest.keyEpoch)).length
    ).toBe(32);
    // K₁, which a historical credential opens, does not open that wrap.
    const [stored] = rows<{ wrapped: string }>(
      srv,
      `SELECT wrapped FROM e2ee_project_keys
       WHERE user_id = ? AND project_id = ? AND key_epoch = ?
         AND purpose = 'project-key'`,
      OTHER,
      projectId,
      latest.keyEpoch
    );
    await expect(
      unwrapKey(
        k1,
        fromBase64Url(stored!.wrapped),
        projectKeyWrapContext(OTHER, projectId, latest.keyEpoch)
      )
    ).rejects.toThrow();
    // A preparation started from the pre-switch view now sees a key newer
    // than its K₁ and starts over instead of reporting stale coverage.
    await expect(
      preparePqSwitch(
        {
          ...deps(member, [projectId]),
          account: {
            ...view(other),
            list: { ...other.list, entries: other.list.entries.slice(0, 1) }
          }
        },
        new Uint8Array(32)
      )
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PqSwitchPrepareError &&
        error.code === 'account-changed'
    );
  });

  it('is safe to abandon and run again: a second run changes nothing', async () => {
    const { srv, desktop, projectId } = await ownerBehind();
    const first = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    const commits = rows(srv, 'SELECT epoch FROM e2ee_mls_commits');
    const wraps = wrapRows(srv, OWNER, projectId);
    const requests = recordRequests(desktop);
    const second = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    expect(second.projects).toEqual(first.projects);
    expect(rows(srv, 'SELECT epoch FROM e2ee_mls_commits')).toEqual(commits);
    expect(wrapRows(srv, OWNER, projectId)).toEqual(wraps);
    // Reads only: no Commit, wrap or other write.
    expect(requests.filter((r) => !r.startsWith('GET '))).toEqual([]);
  });
});

describe('review findings (gpt-6.2-sol, PR #2592)', () => {
  it('a session another caller moves on mid-repair never posts its newer keys under the checked epoch (finding 1)', async () => {
    const { srv, laptop, member, projectId } = await sharedProject(
      [owner, other],
      owner,
      other,
      'editor'
    );
    const n = await commitProjectGroup(laptop.groups, projectId);
    let refuse = true;
    let armed = false;
    let fired = false;
    member.before = async (path, init) => {
      const method = init.method ?? 'GET';
      if (refuse && method === 'POST' && path.endsWith('/keys')) {
        throw new TypeError('network down');
      }
      // The readback's first listing: catch-up is over.
      if (
        method === 'GET' &&
        path.includes('/keys?purpose=project-key') &&
        !path.includes('keyEpoch') &&
        !path.includes('after') &&
        !fired
      ) {
        armed = true;
      }
    };
    // Between the readback (which saw the session at N) and the material
    // read, the owner's next Commit is processed. Preparation holds the
    // project's MLS lock, so no other caller can; this one goes through the
    // holder's own view, as a caller the lock failed to stop would: the
    // material check is the backstop for that. The first material read
    // after the listing is the position check's (`ownSessionKeyEpoch`),
    // the second the repair's.
    const material = MlsProjectSessions.prototype.epochMaterial;
    let reads = 0;
    member.sessions.epochMaterial = async function (
      this: MlsProjectSessions,
      ref
    ) {
      if (armed && !fired && ++reads === 2) {
        fired = true;
        armed = false;
        await commitProjectGroup(laptop.groups, projectId);
        await catchUpProjectGroup(
          { ...member.groups, sessions: this },
          projectId
        );
      }
      return material.call(this, ref);
    };
    const prepared = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    expect(fired).toBe(true);
    // The repair saw the session move and sent nothing; the re-read finds
    // the group at N + 1 with neither epoch stored.
    expect(only(prepared.projects)).toMatchObject({
      outcome: 'gap',
      reason: 'upload-failed',
      caughtUpKeyEpoch: n.keyEpoch + 1,
      missingKeyEpochs: [n.keyEpoch, n.keyEpoch + 1],
      detail: expect.stringMatching(
        new RegExp(`no longer at key epoch ${n.keyEpoch}\\b`)
      ) as string
    });
    expect(prepared.ready).toBe(false);
    // Nothing was stored under N: no mislabelled newer key.
    expect(
      wrapRows(srv, OTHER, projectId).map((r) => r.key_epoch)
    ).not.toContain(n.keyEpoch);

    // Once uploads work, a rerun stores the newest epoch, and a fresh
    // reader opens N with N's own key (through the newer archive).
    refuse = false;
    const again = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    expect(only(again.projects)).toMatchObject({
      outcome: 'repaired',
      repairedKeyEpochs: [n.keyEpoch + 1]
    });
    forgetAllProjectKeys();
    const fresh = device(srv, other, null, { members: [owner] });
    const read = await projectKeyForEpoch(fresh.groups, projectId, n.keyEpoch);
    forgetAllProjectKeys();
    expect(read).toEqual(
      await projectKeyForEpoch(laptop.groups, projectId, n.keyEpoch)
    );
  });

  it('readback and the reader resolve an unopenable direct wrap the same way, from a fresh session (finding 2)', async () => {
    const { srv, laptop, desktop, projectId, latest } = await ownerBehind();
    const middle = latest.keyEpoch - 1;
    const middleKey = await projectKeyForEpoch(
      laptop.groups,
      projectId,
      middle
    );
    forgetAllProjectKeys();
    // A stored wrap of the middle epoch that does not open from K₁ (the
    // Worker keeps it: a repair could never replace it).
    const corrupt = async (keyEpoch: number) => {
      const garbage = toBase64Url(
        await wrapKey(generateSymmetricKey(), generateSymmetricKey(), {
          purpose: 'project-key',
          userId: OWNER,
          projectId,
          keyEpoch
        })
      );
      srv.db
        .prepare(
          `UPDATE e2ee_project_keys SET wrapped = ?
           WHERE user_id = ? AND project_id = ? AND key_epoch = ?
             AND purpose = 'project-key'`
        )
        .run(garbage, OWNER, projectId, keyEpoch);
    };
    await corrupt(middle);
    // The historical read: no session, no cache.
    const fresh = device(srv, owner, null);
    expect(await projectKeyForEpoch(fresh.groups, projectId, middle)).toEqual(
      middleKey
    );
    forgetAllProjectKeys();
    const prepared = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    expect(only(prepared.projects)).toMatchObject({ outcome: 'covered' });

    // With the newest wrap unopenable too, neither reaches the middle.
    await corrupt(latest.keyEpoch);
    forgetAllProjectKeys();
    await expect(
      projectKeyForEpoch(device(srv, owner, null).groups, projectId, middle)
    ).rejects.toMatchObject({ code: 'key-missing' });
    forgetAllProjectKeys();
    const broken = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    expect(only(broken.projects)).toMatchObject({
      outcome: 'not-covered',
      reason: 'wrap-unopenable',
      missingKeyEpochs: [middle, latest.keyEpoch]
    });
  });

  it('a server reporting a position below the one catch-up reached is a gap, not covered (finding 3)', async () => {
    const { laptop, member, projectId } = await sharedProject(
      [owner, other],
      owner,
      other,
      'editor'
    );
    const n = await commitProjectGroup(laptop.groups, projectId);
    let uploadFailed = false;
    let lying = false;
    member.before = async (path, init) => {
      const method = init.method ?? 'GET';
      if (method === 'POST' && path.endsWith('/keys')) {
        uploadFailed = true;
        throw new TypeError('network down');
      }
      // Catch-up is done once it asks for Commits after the failed upload.
      if (uploadFailed && method === 'GET' && path.includes('/mls/commits')) {
        lying = true;
      }
    };
    member.answer = async (path, init, response) => {
      if (
        !lying ||
        (init.method ?? 'GET') !== 'GET' ||
        !path.endsWith('/mls/group-info')
      ) {
        return response;
      }
      const body = (await response.json()) as {
        group: { epoch: number; groupInfoEpoch: number };
      };
      body.group.epoch -= 1;
      body.group.groupInfoEpoch -= 1;
      return new Response(JSON.stringify(body), { status: response.status });
    };
    const prepared = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    expect(lying).toBe(true);
    expect(only(prepared.projects)).toMatchObject({
      outcome: 'gap',
      reason: 'readback-failed',
      detail: expect.stringMatching(
        new RegExp(`caught up to ${n.keyEpoch}`)
      ) as string
    });
    expect(prepared.ready).toBe(false);
  });
});

describe('re-check findings (gpt-6.2-sol, PR #2592)', () => {
  it('a reader whose later wraps all fail to authenticate gives up after O(epochs) requests (finding 1)', async () => {
    const { srv, laptop, projectId } = await ownerBehind();
    let latest = 0;
    for (let i = 0; i < 6; i++) {
      latest = (await commitProjectGroup(laptop.groups, projectId)).keyEpoch;
    }
    for (let keyEpoch = 1; keyEpoch <= latest; keyEpoch++) {
      const garbage = toBase64Url(
        await wrapKey(generateSymmetricKey(), generateSymmetricKey(), {
          purpose: 'project-key',
          userId: OWNER,
          projectId,
          keyEpoch
        })
      );
      srv.db
        .prepare(
          `UPDATE e2ee_project_keys SET wrapped = ?
           WHERE user_id = ? AND project_id = ? AND key_epoch = ?
             AND purpose = 'project-key'`
        )
        .run(garbage, OWNER, projectId, keyEpoch);
    }
    forgetAllProjectKeys();
    const fresh = device(srv, owner, null);
    const requests = recordRequests(fresh);
    await expect(
      projectKeyForEpoch(fresh.groups, projectId, 1)
    ).rejects.toMatchObject({ code: 'key-missing' });
    // One read of the epoch's wrap and one of the later wraps; no archive
    // (no later key opens one). The recursive fallback re-read every later
    // epoch from each one: 2^(latest - 1) reads.
    const keyReads = requests.filter(
      (r) => r.startsWith('GET') && r.endsWith('/keys')
    );
    expect(keyReads.length).toBeGreaterThan(0);
    expect(keyReads.length).toBeLessThanOrEqual(2);
    expect(requests.filter((r) => r.includes('/archives'))).toEqual([]);
  });
});

describe('third re-check (gpt-6.2-sol, PR #2592)', () => {
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  it('another tab cannot process the project while preparation holds it, and a group that moves on is caught up again (finding 1)', async () => {
    const { srv, laptop, desktop, projectId, latest } = await ownerBehind();
    // A second tab of the desktop: the same MLS store, so the same locks.
    const tab = device(srv, owner, 'owner_desktop', { mls: desktop.mls });
    tab.before = async (path, init) => {
      if ((init.method ?? 'GET') === 'POST' && path.endsWith('/keys')) {
        throw new TypeError('network down');
      }
    };
    const order: string[] = [];
    let other = null as Promise<unknown> | null;
    // Catch-up is over once the Worker answers it an empty page of Commits.
    let caughtUp = false;
    desktop.answer = async (path, init, response) => {
      if ((init.method ?? 'GET') === 'GET' && path.includes('/mls/commits')) {
        const body = (await response.clone().json()) as {
          commits: unknown[];
        };
        if (body.commits.length === 0) caughtUp = true;
      }
      return response;
    };
    desktop.before = async (path, init) => {
      // After catch-up returned at the latest epoch N, before the readback
      // reads the group.
      if (
        caughtUp &&
        other === null &&
        (init.method ?? 'GET') === 'GET' &&
        path.endsWith('/mls/group-info')
      ) {
        // The owner commits N + 1; the other tab tries to process it (its
        // upload would fail); the owner commits N + 2.
        await commitProjectGroup(laptop.groups, projectId);
        other = catchUpProjectGroup(tab.groups, projectId).then(
          () => order.push('other tab'),
          () => order.push('other tab')
        );
        await Promise.race([other, sleep(150)]);
        await commitProjectGroup(laptop.groups, projectId);
      }
    };
    const prepared = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    order.push('prepare');
    await other;
    // The other tab waited for the whole preparation.
    expect(order).toEqual(['prepare', 'other tab']);
    // Preparation processed N + 1 and N + 2 itself, under the lock, and
    // their wraps read back: nothing is left to a later device.
    expect(only(prepared.projects)).toMatchObject({
      outcome: 'covered',
      caughtUpKeyEpoch: latest.keyEpoch + 2
    });
    expect(wrapRows(srv, OWNER, projectId).map((r) => r.key_epoch)).toEqual(
      expect.arrayContaining([latest.keyEpoch + 1, latest.keyEpoch + 2])
    );
  });

  it('a reader prefers the stored wrap, and checks a session export is the epoch it asked for (finding 3)', async () => {
    const { srv, laptop, desktop, projectId, latest } = await ownerBehind();
    const l = latest.keyEpoch;
    await commitProjectGroup(laptop.groups, projectId);
    await commitProjectGroup(laptop.groups, projectId);
    await catchUpProjectGroup(desktop.groups, projectId);
    const truth = new Map<number, Uint8Array>();
    for (const e of [l, l + 1, l + 2]) {
      truth.set(e, await projectKeyForEpoch(laptop.groups, projectId, e));
    }
    forgetAllProjectKeys();
    // The desktop's status read lags its session by one epoch: another tab
    // processed L + 2 between the status read and the key export.
    const status = MlsProjectSessions.prototype.status;
    desktop.sessions.status = async function (this: MlsProjectSessions, ref) {
      const real = await status.call(this, ref);
      return real.epoch === null ? real : { ...real, epoch: real.epoch - 1 };
    };
    const dropWrap = (keyEpoch: number) =>
      srv.db
        .prepare(
          `DELETE FROM e2ee_project_keys WHERE user_id = ? AND project_id = ?
             AND key_epoch = ? AND purpose = 'project-key'`
        )
        .run(OWNER, projectId, keyEpoch);
    // L has no wrap, and only L + 1's archive is left to carry it.
    dropWrap(l);
    srv.db
      .prepare(
        'DELETE FROM e2ee_key_archives WHERE project_id = ? AND key_epoch = ?'
      )
      .run(projectId, l + 2);
    expect(await projectKeyForEpoch(desktop.groups, projectId, l)).toEqual(
      truth.get(l)
    );
    forgetAllProjectKeys();

    // L + 1 without a wrap: the session (status says L + 1, really L + 2)
    // must not stand in for it. Nothing else reaches L + 1 now.
    dropWrap(l + 1);
    await expect(
      projectKeyForEpoch(desktop.groups, projectId, l + 1)
    ).rejects.toMatchObject({ code: 'key-missing' });
    forgetAllProjectKeys();
  });
});

describe('fourth re-check (gpt-6.2-sol, PR #2592)', () => {
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  it('a reader never takes a reset’s replacement session for the old group’s epoch before the Worker has the reset (finding 2)', async () => {
    const srv = newServer([owner, other]);
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const projectId = document.projectId;
    // Epoch 1's archive carries epoch 0's key.
    await commitProjectGroup(laptop.groups, projectId);
    const truth = await projectKeyForEpoch(laptop.groups, projectId, 0);
    const ref = ownerRef('owner_laptop', projectId);
    // A solo owner's reset in this tab stores the replacement group's
    // session, at its epoch 0, before it reaches the Worker (which still
    // reports generation 0).
    await laptop.sessions.createGroup(
      ref,
      owner.devices.get('owner_laptop')!,
      {
        lists: [owner.list],
        certifications: [],
        revocationCutoffs: new Map([[OWNER, new Map<string, number>()]])
      },
      { replace: true }
    );
    const replacement = await laptop.sessions.projectKey(ref);
    expect(replacement).not.toEqual(truth);
    // A sibling tab reads the old epoch 0, whose wrap is gone.
    const tab = device(srv, owner, 'owner_laptop', { mls: laptop.mls });
    const dropWrap = (keyEpoch: number) =>
      srv.db
        .prepare(
          `DELETE FROM e2ee_project_keys WHERE user_id = ? AND project_id = ?
             AND key_epoch = ? AND purpose = 'project-key'`
        )
        .run(OWNER, projectId, keyEpoch);
    dropWrap(0);
    forgetAllProjectKeys();
    expect(await projectKeyForEpoch(tab.groups, projectId, 0)).toEqual(truth);
    // With epoch 1's wrap gone too, nothing proves epoch 0's key: missing,
    // never the replacement's.
    dropWrap(1);
    forgetAllProjectKeys();
    await expect(
      projectKeyForEpoch(tab.groups, projectId, 0)
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProjectGroupError && error.code === 'key-missing'
    );
    forgetAllProjectKeys();
  });

  it('cancelling while a request stalls under the lock releases it at once (finding 3)', async () => {
    const { srv, desktop, projectId } = await ownerBehind();
    const tab = device(srv, owner, 'owner_desktop', { mls: desktop.mls });
    const controller = new AbortController();
    let reached!: () => void;
    const stalled = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let unstall!: () => void;
    const hold = new Promise<void>((resolve) => {
      unstall = resolve;
    });
    desktop.before = async (path, init) => {
      if (
        (init.method ?? 'GET') === 'GET' &&
        path.includes('/keys?') &&
        path.includes('purpose=project-key')
      ) {
        desktop.before = undefined;
        // The request carries the preparation's signal.
        expect(init.signal).toBeInstanceOf(AbortSignal);
        reached();
        await hold;
      }
    };
    const prepared = preparePqSwitch(
      deps(desktop, [projectId], { signal: controller.signal }),
      new Uint8Array(32)
    );
    await stalled;
    // Another tab's read of the session waits for preparation's lock.
    let read = false;
    const other = tab.sessions
      .status(ownerRef('owner_desktop', projectId))
      .then((status) => {
        read = true;
        return status;
      });
    await sleep(50);
    expect(read).toBe(false);
    const cancelledAt = Date.now();
    controller.abort();
    await expect(prepared).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PqSwitchPrepareError && error.code === 'cancelled'
    );
    // Released without waiting for the stalled request.
    expect(
      await Promise.race([other, sleep(1_000).then(() => 'still waiting')])
    ).toMatchObject({ inGroup: true });
    expect(Date.now() - cancelledAt).toBeLessThan(1_000);
    unstall();
  });

  it('a stalled request under the lock times out as a retryable gap and releases it (finding 3)', async () => {
    const { srv, desktop, projectId, latest } = await ownerBehind();
    const tab = device(srv, owner, 'owner_desktop', { mls: desktop.mls });
    let unstall!: () => void;
    const hold = new Promise<void>((resolve) => {
      unstall = resolve;
    });
    desktop.before = async (path, init) => {
      if (
        (init.method ?? 'GET') === 'GET' &&
        path.endsWith('/mls/group-info')
      ) {
        desktop.before = undefined;
        await hold;
      }
    };
    const timedOut = await preparePqSwitch(
      deps(desktop, [projectId], { projectTimeoutMs: 100 }),
      new Uint8Array(32)
    );
    expect(only(timedOut.projects)).toMatchObject({
      outcome: 'gap',
      reason: 'timed-out'
    });
    expect(timedOut.ready).toBe(false);
    // The lock is free, and the next preparation completes.
    expect(
      await tab.sessions.status(ownerRef('owner_desktop', projectId))
    ).toMatchObject({ inGroup: true });
    unstall();
    const again = await preparePqSwitch(
      deps(desktop, [projectId]),
      new Uint8Array(32)
    );
    expect(only(again.projects)).toMatchObject({
      outcome: 'covered',
      caughtUpKeyEpoch: latest.keyEpoch
    });
  });
});

describe('round-four re-check (gpt-6.2-sol, PR #2592)', () => {
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => setTimeout(resolve, ms));

  /**
   * A member device one Commit behind, whose member lists are looked up as
   * the page does (`contactMemberLists`): over the page's own groups API,
   * which no preparation signal reaches. Its first `/mls/leaves` request
   * stalls until `unstall`.
   */
  async function stalledLeaves() {
    const { srv, laptop, member, projectId } = await sharedProject(
      [owner, other],
      owner,
      other,
      'editor'
    );
    await commitProjectGroup(laptop.groups, projectId);
    const unbound = member.groups.api;
    Object.assign(member.groups, {
      members: {
        lists: async (id: string) => {
          await unbound.leaves(id);
          return [owner.list];
        }
      }
    });
    let reached!: () => void;
    const stalled = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let unstall!: () => void;
    const hold = new Promise<void>((resolve) => {
      unstall = resolve;
    });
    member.before = async (path, init) => {
      // Only the lookup's own request, which carries no signal: the bound
      // routes' requests carry preparation's.
      if (
        (init.method ?? 'GET') === 'GET' &&
        path.endsWith('/mls/leaves') &&
        !init.signal
      ) {
        member.before = undefined;
        reached();
        await hold;
      }
    };
    // Another tab of the member's browser: the same MLS store and locks.
    const tab = device(srv, other, member.deviceId, { mls: member.mls });
    const ref = {
      userId: OTHER,
      deviceId: member.deviceId!,
      projectId
    };
    return { member, projectId, stalled, unstall, tab, ref };
  }

  it('cancelling while a member-list lookup stalls under the lock releases it at once (finding 1)', async () => {
    const { member, projectId, stalled, unstall, tab, ref } =
      await stalledLeaves();
    const controller = new AbortController();
    const prepared = preparePqSwitch(
      deps(member, [projectId], { signal: controller.signal }),
      new Uint8Array(32)
    );
    await Promise.race([
      stalled,
      sleep(5_000).then(() => {
        throw new Error('the lookup never ran under the lock');
      })
    ]);
    let read = false;
    const other = tab.sessions.status(ref).then((status) => {
      read = true;
      return status;
    });
    await sleep(50);
    expect(read).toBe(false);
    controller.abort();
    await expect(
      Promise.race([
        prepared,
        sleep(1_000).then(() => 'still holding' as const)
      ])
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof PqSwitchPrepareError && error.code === 'cancelled'
    );
    expect(
      await Promise.race([other, sleep(1_000).then(() => 'still waiting')])
    ).toMatchObject({ inGroup: true });
    unstall();
  });

  it('a member-list lookup that stalls under the lock times out as a gap and releases it (finding 1)', async () => {
    const { member, projectId, unstall, tab, ref } = await stalledLeaves();
    const timedOut = await Promise.race([
      preparePqSwitch(
        deps(member, [projectId], { projectTimeoutMs: 200 }),
        new Uint8Array(32)
      ),
      sleep(5_000).then(() => 'still holding' as const)
    ]);
    expect(timedOut).not.toBe('still holding');
    expect(
      only(
        (timedOut as { projects: readonly PqSwitchProjectCoverage[] }).projects
      )
    ).toMatchObject({ outcome: 'gap', reason: 'timed-out' });
    expect(
      await Promise.race([
        tab.sessions.status(ref),
        sleep(1_000).then(() => 'still waiting')
      ])
    ).toMatchObject({ inGroup: true });
    unstall();
    // With the lookup answering again, the next run completes.
    const again = await preparePqSwitch(
      deps(member, [projectId]),
      new Uint8Array(32)
    );
    expect(only(again.projects).outcome).not.toBe('gap');
  });
});

// --- A real account, for the recovery key -----------------------------------

function realAccountServer(userId: string): E2eeContext {
  const db = migratedDatabase();
  db.prepare(`INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)`).run(
    userId,
    'pq@example.com',
    '2026-12-01T00:00:00.000Z'
  );
  const env = {
    DB: d1Database(db),
    AUTH_MODE: 'development',
    ENVIRONMENT: 'development'
  };
  const fetcher = async (path: string, init?: RequestInit) => {
    const session = { userId };
    if (!['GET', 'HEAD', 'OPTIONS'].includes(init?.method ?? 'GET')) {
      await admitDevelopmentE2eeWrite(env.DB, session);
    }
    return handleE2eeRequest(
      new Request(`https://zcad.test${path}`, init),
      env,
      session,
      true
    );
  };
  return {
    userId,
    api: createE2eeApi(fetcher),
    store: memoryDeviceStore(),
    now: () => 1_760_000_000_000
  };
}

async function realAccount(
  ctx: E2eeContext,
  recoverySecret: Uint8Array
): Promise<AccountView> {
  const state = await setUpEncryption(ctx, { recoverySecret, label: 'Laptop' });
  if (state.kind !== 'ready')
    throw new Error(`Expected ready, got ${state.kind}`);
  return state.account;
}
