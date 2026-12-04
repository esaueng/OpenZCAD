// @vitest-environment node
// The committed MLS WASM is read from disk, which needs Node’s file URLs.
import { beforeAll, describe, expect, it } from 'vitest';
import { inProcessMls } from '../../../../../../packages/mls/src/test-support';
import { parseCommitContent, parseGroupInfoLeaves } from './commitContent';
import { EpochRecordError, projectGroupId } from './epochRoles';
import { createMlsLoader } from './loader';
import { MlsProjectSessions } from './projectSessions';
import { memoryMlsSessionStore } from './sessionStore';
import { testAccount, type TestAccount } from './testFixtures';

let alice: TestAccount;
let bob: TestAccount;

beforeAll(async () => {
  alice = await testAccount('user_alice', ['alice_laptop']);
  bob = await testAccount('user_bob', ['bob_laptop']);
});

const ref = {
  userId: 'user_alice',
  deviceId: 'alice_laptop',
  projectId: 'proj_content'
};

async function group() {
  const mls = new MlsProjectSessions(
    memoryMlsSessionStore(),
    createMlsLoader(async () => inProcessMls())
  );
  const directory = { lists: [alice.list, bob.list], certifications: [] };
  await mls.createGroup(ref, alice.devices.get('alice_laptop')!, directory);
  return { mls, directory };
}

describe('Commit content and GroupInfo leaves (ADR-024, Amendment 2026-12-04)', () => {
  it('reads an engine’s empty Commit and its GroupInfo’s tree', async () => {
    const { mls, directory } = await group();
    const before = (await mls.epochMaterial(ref)).groupInfo;
    expect(parseGroupInfoLeaves(before)).toEqual([
      { userId: 'user_alice', deviceId: 'alice_laptop' }
    ]);
    const { commit } = await mls.commit(ref, directory, {});
    expect(parseCommitContent(commit)).toEqual({
      readable: true,
      groupId: projectGroupId('proj_content'),
      epoch: 0,
      sender: { kind: 'member', leaf: 0 },
      removes: [],
      psks: 0,
      externalInits: 0,
      pathLeaf: { userId: 'user_alice', deviceId: 'alice_laptop' }
    });
    const next = await mls.previewPending(ref, directory);
    expect(parseGroupInfoLeaves(next.groupInfo)).toEqual([
      { userId: 'user_alice', deviceId: 'alice_laptop' }
    ]);
  });

  it('does not read a Commit that changes the roles', async () => {
    const { mls, directory } = await group();
    const { commit } = await mls.commit(ref, directory, {
      setRoles: [{ userId: bob.userId, role: 'viewer' }]
    });
    expect(parseCommitContent(commit)).toEqual({
      readable: false,
      reason: 'It carries a proposal of type 0x0007.'
    });
  });

  it('does not read bytes that do not decode exactly', async () => {
    const { mls, directory } = await group();
    const { commit } = await mls.commit(ref, directory, {});
    const trailing = parseCommitContent(new Uint8Array([...commit, 0]));
    expect(trailing.readable).toBe(false);
    expect(!trailing.readable && trailing.reason).toMatch(/trailing bytes/);
    expect(
      parseCommitContent(commit.subarray(0, commit.length - 1))
    ).toMatchObject({ readable: false });
    const groupInfo = (await mls.epochMaterial(ref)).groupInfo;
    expect(() =>
      parseGroupInfoLeaves(new Uint8Array([...groupInfo, 0]))
    ).toThrow(EpochRecordError);
  });
});
