/**
 * Commit authority by role (ADR-024, Amendment 2026-12-04; audit finding
 * `csf_4113490f`, issue #2667 item 1): only the owner and editors make
 * canonical MLS Commits; a viewer's are limited to its own leaves (an
 * External Commit joining its device, a Commit from its leaf removing only
 * its own other leaves, and the Commit before leaving). Node devices of
 * three accounts run the real client modules with the in-process MLS
 * engine against the real Worker over SQLite. Disallowed viewer Commits are
 * the viewer's own honest Commit with its bytes changed and its submission
 * signed again by the viewer's device, as a viewer's own modified client
 * would send them.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import {
  fromBase64Url,
  signMlsCommitSubmission,
  toBase64Url
} from '@openzcad/crypto';
import {
  ProjectGroupError,
  catchUpProjectGroup,
  changeMemberRole,
  commitPendingDepartures,
  commitProjectGroup,
  joinProjectGroup,
  leaveProject
} from '../apps/web/src/lib/e2ee/projectGroups';
import { groupInfoContextBytes } from '../apps/web/src/lib/e2ee/mls/epochRoles';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';
import {
  OTHER,
  OWNER,
  createEncrypted,
  device,
  makeAccount,
  newServer,
  rows,
  type Account,
  type Device,
  type Server
} from './support/e2ee-documents';
import { addMember, serverKeyEpoch } from './support/e2ee-members';

const THIRD = 'user_third';

let owner: Account;
let other: Account;
let third: Account;

beforeAll(async () => {
  owner = await makeAccount(OWNER, ['owner_laptop']);
  other = await makeAccount(OTHER, ['other_laptop', 'other_desktop']);
  third = await makeAccount(THIRD, ['third_laptop']);
});

afterEach(() => {
  forgetAllProjectKeys();
});

const accounts = () => [owner, other, third];

/**
 * The owner's project with OTHER a viewer (`other_laptop`) and THIRD an
 * editor. `onStatement` sees every statement the Worker runs, and may
 * write first, as another writer would.
 */
async function project(onStatement?: (db: DatabaseSync, sql: string) => void) {
  const db = migratedDatabase();
  const srv = newServer(
    accounts(),
    db,
    onStatement
      ? { DB: sqliteD1(db, { onStatement: (sql) => onStatement(db, sql) }) }
      : {}
  );
  const laptop = device(srv, owner, 'owner_laptop', {
    members: [other, third]
  });
  const { document } = await createEncrypted(laptop);
  const projectId = document.projectId;
  const viewer = await addMember(
    srv,
    laptop,
    projectId,
    other,
    'viewer',
    'other_laptop',
    [owner, third]
  );
  const editor = await addMember(
    srv,
    laptop,
    projectId,
    third,
    'editor',
    'third_laptop',
    [owner, other]
  );
  await catchUpProjectGroup(viewer.groups, projectId);
  await catchUpProjectGroup(laptop.groups, projectId);
  return { srv, laptop, viewer, editor, projectId };
}

const commits = (srv: Server, projectId: string) =>
  rows<{
    epoch: number;
    kind: string;
    sender_user_id: string;
    sender_device_id: string;
  }>(
    srv,
    `SELECT epoch, kind, sender_user_id, sender_device_id
     FROM e2ee_mls_commits WHERE project_id = ? ORDER BY epoch`,
    projectId
  );

const pendingProposals = (srv: Server, projectId: string) =>
  rows<{ n: number }>(
    srv,
    `SELECT COUNT(*) AS n FROM e2ee_mls_proposals
     WHERE project_id = ? AND outcome IS NULL`,
    projectId
  )[0]!.n;

const keyEpochBase = (srv: Server, projectId: string) =>
  rows<{ key_epoch_base: number }>(
    srv,
    'SELECT key_epoch_base FROM e2ee_project_groups WHERE project_id = ?',
    projectId
  )[0]!.key_epoch_base;

async function leafOf(
  d: Device,
  projectId: string,
  userId: string,
  deviceId?: string
) {
  const status = await d.sessions.status({
    userId: d.account.userId,
    deviceId: d.deviceId!,
    projectId
  });
  const leaf = status.members.find(
    (member) =>
      member.userId === userId &&
      (deviceId === undefined || member.deviceId === deviceId)
  );
  if (!leaf) throw new Error(`No leaf of ${userId}`);
  return leaf.index;
}

async function failsWith(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof ProjectGroupError && error.code === code
  );
}

// --- Rewriting a Commit's bytes ---------------------------------------------

function varint(bytes: Uint8Array, at: number): [value: number, size: number] {
  const prefix = bytes[at]! >> 6;
  const size = 1 << prefix;
  let value = bytes[at]! & 0x3f;
  for (let index = 1; index < size; index++) {
    value = value * 256 + bytes[at + index]!;
  }
  return [value, size];
}

/** Offsets in a member's PublicMessage Commit (RFC 9420 §6.2). */
function layout(message: Uint8Array) {
  let at = 4; // version, wire format
  const [groupLength, groupSize] = varint(message, at);
  const groupStart = at;
  at += groupSize + groupLength + 8; // group id, epoch
  const groupEnd = at;
  if (message[at] !== 1) throw new Error('Not a member Commit.');
  const senderLeaf = at + 1;
  at += 5;
  const [adLength, adSize] = varint(message, at);
  at += adSize + adLength + 1; // authenticated data, content type
  return { groupStart, groupEnd, senderLeaf, proposals: at };
}

const u32 = (value: number) => [
  (value >>> 24) & 0xff,
  (value >>> 16) & 0xff,
  (value >>> 8) & 0xff,
  value & 0xff
];

/** The Commit with `proposal` (one encoded ProposalOrRef) as its only one. */
function withProposal(message: Uint8Array, proposal: number[]): Uint8Array {
  const { proposals } = layout(message);
  if (message[proposals] !== 0) throw new Error('Expected an empty Commit.');
  if (proposal.length >= 64) throw new Error('Proposal too long.');
  return new Uint8Array([
    ...message.subarray(0, proposals),
    proposal.length,
    ...proposal,
    ...message.subarray(proposals + 1)
  ]);
}

type Body = Record<string, unknown> & {
  epoch: number;
  kind: 'commit' | 'external';
  deviceId: string;
  message: string;
  groupInfo: string;
};

/**
 * Rewrites the next Commit `d` sends (`message` and `groupInfo` bytes),
 * signed again by the sending device, as its own modified client would.
 */
function rewriteNextCommit(
  d: Device,
  srv: Server,
  projectId: string,
  rewrite: (parts: { message: Uint8Array; groupInfo: Uint8Array }) => {
    message?: Uint8Array;
    groupInfo?: Uint8Array;
  }
) {
  let armed = true;
  d.before = async (path, init) => {
    if (!armed || init.method !== 'POST' || !path.endsWith('/mls/commits')) {
      return;
    }
    armed = false;
    const body = JSON.parse(init.body as string) as Body;
    const changed = rewrite({
      message: fromBase64Url(body.message),
      groupInfo: fromBase64Url(body.groupInfo)
    });
    if (changed.message) body.message = toBase64Url(changed.message);
    if (changed.groupInfo) body.groupInfo = toBase64Url(changed.groupInfo);
    body.signature = toBase64Url(
      await signMlsCommitSubmission(
        d.account.devices.get(body.deviceId)!.signing.privateKey,
        {
          userId: d.account.userId,
          projectId,
          deviceId: body.deviceId,
          kind: body.kind,
          epoch: body.epoch,
          keyEpoch: keyEpochBase(srv, projectId) + body.epoch + 1,
          message: fromBase64Url(body.message),
          groupInfo: fromBase64Url(body.groupInfo)
        }
      )
    );
    init.body = JSON.stringify(body);
  };
}

const encode = (text: string) => [...new TextEncoder().encode(text)];

/** Overwrites `from` with `to` (same length) in the GroupInfo's tree only. */
function relabelTree(groupInfo: Uint8Array, from: string, to: string) {
  const out = new Uint8Array(groupInfo);
  const needle = encode(from);
  const replacement = encode(to);
  // The GroupContext (with its roles) comes first; the tree follows it.
  let changed = 0;
  for (
    let at = groupInfoContextBytes(groupInfo).length + 4;
    at + needle.length <= out.length;
    at++
  ) {
    if (needle.every((byte, index) => out[at + index] === byte)) {
      out.set(replacement, at);
      changed++;
    }
  }
  if (changed === 0) throw new Error('The tree does not name the user.');
  return out;
}

// --- Tests -------------------------------------------------------------------

describe('Commit authority by role', { timeout: 120_000 }, () => {
  it('sequences each Commit kind a viewer keeps: its External Commits, its own updates and removals, and leaving', async () => {
    const { srv, laptop, viewer, projectId } = await project();
    // The viewer's join in setup was an External Commit of its own device.
    expect(commits(srv, projectId)).toContainEqual(
      expect.objectContaining({
        kind: 'external',
        sender_user_id: OTHER,
        sender_device_id: 'other_laptop'
      })
    );

    // A second device of the viewer rejoins by External Commit.
    const desktop = device(srv, other, 'other_desktop', {
      members: [owner, third]
    });
    let epoch = serverKeyEpoch(srv, projectId);
    await joinProjectGroup(desktop.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(epoch + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      kind: 'external',
      sender_user_id: OTHER,
      sender_device_id: 'other_desktop'
    });

    // An update of its own leaf: an empty Commit with a path.
    await catchUpProjectGroup(viewer.groups, projectId);
    epoch = serverKeyEpoch(srv, projectId);
    await commitProjectGroup(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(epoch + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      kind: 'commit',
      sender_user_id: OTHER,
      sender_device_id: 'other_laptop'
    });

    // A removal of its own other device's leaf.
    await commitProjectGroup(viewer.groups, projectId, {
      remove: [await leafOf(viewer, projectId, OTHER, 'other_desktop')]
    });
    expect(serverKeyEpoch(srv, projectId)).toBe(epoch + 2);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: OTHER
    });

    // Its desktop rejoins, and the viewer then leaves: a Commit removing
    // its other leaf, then its SelfRemove proposal.
    await joinProjectGroup(desktop.groups, projectId);
    await catchUpProjectGroup(viewer.groups, projectId);
    epoch = serverKeyEpoch(srv, projectId);
    await leaveProject(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(epoch + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: OTHER,
      sender_device_id: 'other_laptop'
    });
    expect(pendingProposals(srv, projectId)).toBe(1);
    // The owner commits the departure.
    await commitPendingDepartures(laptop.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(0);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: OWNER
    });
  });

  it('refuses a viewer’s Commit beyond its own leaves, read from the Commit’s bytes, and changes nothing', async () => {
    const { srv, laptop, viewer, projectId } = await project();
    const ownerLeaf = await leafOf(viewer, projectId, OWNER);
    const editorLeaf = await leafOf(viewer, projectId, THIRD);
    const cases: [
      string,
      (parts: { message: Uint8Array; groupInfo: Uint8Array }) => {
        message?: Uint8Array;
        groupInfo?: Uint8Array;
      }
    ][] = [
      [
        'a Remove of the owner’s leaf',
        ({ message }) => ({
          message: withProposal(message, [1, 0, 3, ...u32(ownerLeaf)])
        })
      ],
      [
        'a Remove of an editor’s leaf',
        ({ message }) => ({
          message: withProposal(message, [1, 0, 3, ...u32(editorLeaf)])
        })
      ],
      [
        'a GroupContextExtensions proposal',
        ({ message }) => ({ message: withProposal(message, [1, 0, 7, 0]) })
      ],
      [
        'an Add proposal',
        ({ message }) => ({
          message: withProposal(message, [1, 0, 1, 0, 1, 0, 2])
        })
      ],
      [
        'a proposal by reference',
        ({ message }) => ({
          message: withProposal(message, [
            2,
            32,
            ...new Array<number>(32).fill(7)
          ])
        })
      ],
      [
        'a sender relabelled as the owner’s leaf',
        ({ message }) => {
          const out = new Uint8Array(message);
          out.set(u32(ownerLeaf), layout(message).senderLeaf);
          return { message: out };
        }
      ],
      [
        'a PrivateMessage, whose proposals the Worker cannot read',
        ({ message }) => {
          const { groupStart, groupEnd } = layout(message);
          return {
            message: new Uint8Array([
              0,
              1,
              0,
              2,
              ...message.subarray(groupStart, groupEnd),
              3, // content type: commit
              0, // authenticated data
              0, // encrypted sender data
              0 // ciphertext
            ])
          };
        }
      ],
      [
        'a new GroupInfo whose tree relabels the owner’s leaf as the viewer’s',
        ({ groupInfo }) => ({
          groupInfo: relabelTree(groupInfo, OWNER, OTHER)
        })
      ]
    ];
    for (const [name, rewrite] of cases) {
      const before = serverKeyEpoch(srv, projectId);
      const logged = commits(srv, projectId).length;
      rewriteNextCommit(viewer, srv, projectId, rewrite);
      await failsWith(
        commitProjectGroup(viewer.groups, projectId),
        'role-forbidden'
      ).catch((error: unknown) => {
        throw new Error(`${name}: ${String(error)}`);
      });
      expect(serverKeyEpoch(srv, projectId), name).toBe(before);
      expect(commits(srv, projectId).length, name).toBe(logged);
    }

    // The refused Commits were dropped: the viewer's honest Commit, and
    // everyone's catch-up, go on as before.
    viewer.before = undefined;
    const before = serverKeyEpoch(srv, projectId);
    await commitProjectGroup(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    await catchUpProjectGroup(laptop.groups, projectId);
  });

  it('leaves a pending departure to the owner or an editor: a viewer’s Commit waits', async () => {
    const { srv, viewer, editor, projectId } = await project();
    await leaveProject(editor.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(1);
    const before = serverKeyEpoch(srv, projectId);

    // The client does not send it.
    await failsWith(
      commitProjectGroup(viewer.groups, projectId),
      'departure-pending'
    );
    // Its background due Commits wait instead of failing.
    await commitPendingDepartures(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(pendingProposals(srv, projectId)).toBe(1);
  });

  it('refuses a viewer’s Commit when a departure is stored while it is in flight', async () => {
    const { srv, laptop, viewer, editor, projectId } = await project();
    let left = false;
    viewer.before = async (path, init) => {
      if (left || init.method !== 'POST' || !path.endsWith('/mls/commits')) {
        return;
      }
      left = true;
      await leaveProject(editor.groups, projectId);
    };
    const before = serverKeyEpoch(srv, projectId);
    await failsWith(
      commitProjectGroup(viewer.groups, projectId),
      'departure-pending'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    // The owner commits it, and the viewer's next Commit lands.
    viewer.before = undefined;
    await commitPendingDepartures(laptop.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(0);
    await commitProjectGroup(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 2);
  });

  it('leaves owner and editor Commits as they were', async () => {
    const { srv, laptop, viewer, editor, projectId } = await project();
    // An editor commits a member's departure by reference.
    await leaveProject(viewer.groups, projectId);
    await commitPendingDepartures(editor.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(0);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: THIRD
    });
    // The owner changes a role.
    await catchUpProjectGroup(laptop.groups, projectId);
    await changeMemberRole(laptop.groups, projectId, THIRD, 'viewer');
    await changeMemberRole(laptop.groups, projectId, THIRD, 'editor');
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: OWNER
    });
    // The Worker does not judge an editor's content: the same Remove of
    // the owner's leaf it refuses from a viewer, it sequences from an
    // editor (whose browser then sees the server echo bytes it did not
    // send). Members' engines remain the judge of what an editor may do.
    await catchUpProjectGroup(editor.groups, projectId);
    const ownerLeaf = await leafOf(editor, projectId, OWNER);
    rewriteNextCommit(editor, srv, projectId, ({ message }) => ({
      message: withProposal(message, [1, 0, 3, ...u32(ownerLeaf)])
    }));
    const before = serverKeyEpoch(srv, projectId);
    await failsWith(
      commitProjectGroup(editor.groups, projectId),
      'server-mismatch'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: THIRD
    });
  });

  it('refuses an editor’s Commit beyond a viewer’s when a demotion lands before it, and keeps one a viewer could make', async () => {
    let demote: string | null = null;
    const { srv, viewer, editor, projectId } = await project((db, sql) => {
      if (demote && /^\s*INSERT INTO e2ee_mls_commits/.test(sql)) {
        db.prepare(
          `UPDATE project_members SET role = 'viewer'
           WHERE project_id = ? AND user_id = ?`
        ).run(demote, THIRD);
        demote = null;
      }
    });
    const promote = () =>
      srv.db
        .prepare(
          `UPDATE project_members SET role = 'editor'
           WHERE project_id = ? AND user_id = ?`
        )
        .run(projectId, THIRD);

    // Committing a departure is the owner's or an editor's: the demotion
    // admitted after the request was read refuses it.
    await leaveProject(viewer.groups, projectId);
    const before = serverKeyEpoch(srv, projectId);
    demote = projectId;
    await failsWith(
      commitPendingDepartures(editor.groups, projectId),
      'role-forbidden'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(pendingProposals(srv, projectId)).toBe(1);

    // Restored, the editor commits it.
    promote();
    await commitPendingDepartures(editor.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(0);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);

    // An update of its own leaf, which a viewer may also make, lands
    // whatever the race.
    demote = projectId;
    await commitProjectGroup(editor.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 2);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: THIRD
    });
  });
});
