// @vitest-environment node
// The committed MLS WASM is read from disk, which needs Node’s file URLs.
import { beforeAll, describe, expect, it } from 'vitest';
import { inProcessMls } from '../../../../../../packages/mls/src/test-support';
import {
  parseCommitContent,
  parseGroupInfoLeaves,
  verifySelfRemove
} from './commitContent';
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
    const leaves = parseGroupInfoLeaves(before);
    expect(leaves).toMatchObject([
      { userId: 'user_alice', deviceId: 'alice_laptop' }
    ]);
    // A whole leaf: its keys and credential, as encoded.
    expect(leaves![0]!.signatureKey.length).toBe(65);
    expect(leaves![0]!.bytes.length).toBeGreaterThan(65);
    const { commit } = await mls.commit(ref, directory, {});
    expect(parseCommitContent(commit)).toMatchObject({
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
    const after = parseGroupInfoLeaves(next.groupInfo)!;
    expect(after).toMatchObject([
      { userId: 'user_alice', deviceId: 'alice_laptop' }
    ]);
    // The path's leaf is the one the new tree carries, byte for byte.
    const path = parseCommitContent(commit);
    expect(path.readable && path.pathLeaf?.bytes).toEqual(after[0]!.bytes);
    expect(after[0]!.bytes).not.toEqual(leaves![0]!.bytes);
  });

  it('verifies a SelfRemove’s sender against the GroupInfo it was made in, and names its reference', async () => {
    const { mls, directory } = await group();
    const groupInfo = (await mls.epochMaterial(ref)).groupInfo;
    const proposal = await mls.proposeSelfRemove(ref, directory);
    await expect(verifySelfRemove(groupInfo, proposal)).resolves.toMatchObject({
      userId: 'user_alice',
      deviceId: 'alice_laptop',
      leaf: 0
    });
    // Its reference is a SHA-256 RefHash, the same for the same bytes.
    const first = (await verifySelfRemove(groupInfo, proposal))!.reference;
    expect(first).toHaveLength(32);
    expect((await verifySelfRemove(groupInfo, proposal))!.reference).toEqual(
      first
    );
    // A changed byte of the signed content, or of the signature.
    for (const at of [proposal.length - 40, 30]) {
      const tampered = new Uint8Array(proposal);
      tampered[at]! ^= 1;
      await expect(verifySelfRemove(groupInfo, tampered)).resolves.toBeNull();
    }
    // Another epoch's GroupInfo.
    await mls.commit(ref, directory, {});
    const next = (await mls.previewPending(ref, directory)).groupInfo;
    await expect(verifySelfRemove(next, proposal)).resolves.toBeNull();
    // A Commit is not a SelfRemove.
    const { commit } = await (await group()).mls.commit(ref, directory, {});
    await expect(verifySelfRemove(groupInfo, commit)).resolves.toBeNull();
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
