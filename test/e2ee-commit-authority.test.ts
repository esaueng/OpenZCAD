/**
 * Commit authority by role (ADR-024, Amendment 2026-12-04; audit finding
 * `csf_4113490f`, issue #2667 item 1): owners and editors make any
 * canonical MLS Commit; a viewer's change only its own leaves (an External
 * Commit joining its device, a Commit from its leaf removing only its own
 * other leaves, and the Commit before leaving) and commit a member's
 * departure only as that member signed it. Node devices of three accounts
 * run the real client modules with the in-process MLS engine against the
 * real Worker over SQLite. Disallowed viewer Commits are the viewer's own
 * honest Commit with its bytes changed and its submission signed again by
 * the viewer's device, as a viewer's own modified client would send them.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { DatabaseSync } from 'node:sqlite';
import {
  fromBase64Url,
  signMlsCommitSubmission,
  toBase64Url
} from '@openzcad/crypto';
import {
  ProjectGroupApiError,
  ProjectGroupError,
  catchUpProjectGroup,
  changeMemberRole,
  commitPendingDepartures,
  commitProjectGroup,
  joinProjectGroup,
  leaveProject,
  recoverProjectGroup
} from '../apps/web/src/lib/e2ee/projectGroups';
import { parseGroupInfoLeaves } from '../apps/web/src/lib/e2ee/mls/commitContent';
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

/**
 * The owner's project with OTHER a viewer (`other_laptop`) and THIRD an
 * editor. `onStatement` sees every statement the Worker runs, and may
 * write first, as another writer would.
 */
async function project(onStatement?: (db: DatabaseSync, sql: string) => void) {
  const ownerAccount = owner;
  const db = migratedDatabase();
  const srv = newServer(
    [ownerAccount, other, third],
    db,
    onStatement
      ? { DB: sqliteD1(db, { onStatement: (sql) => onStatement(db, sql) }) }
      : {}
  );
  const laptop = device(srv, ownerAccount, 'owner_laptop', {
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
    [ownerAccount, third]
  );
  const editor = await addMember(
    srv,
    laptop,
    projectId,
    third,
    'editor',
    'third_laptop',
    [ownerAccount, other]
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
  },
  /** Changes the request's other fields (the proposals it states). */
  restate?: (body: Body) => void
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
    restate?.(body);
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

/**
 * Changes one byte of `userId`'s leaf encryption key in the GroupInfo's
 * tree, leaving its credential (user and device IDs) as it was.
 */
function rekeyLeaf(groupInfo: Uint8Array, userId: string) {
  const leaf = parseGroupInfoLeaves(groupInfo)!.find(
    (node) => node?.userId === userId
  )!;
  const out = new Uint8Array(groupInfo);
  let at = -1;
  for (let index = 0; index + leaf.bytes.length <= out.length; index++) {
    if (leaf.bytes.every((byte, offset) => out[index + offset] === byte)) {
      at = index;
      break;
    }
  }
  if (at < 0) throw new Error('The tree does not hold the leaf.');
  // Past the key's length prefix (one or two bytes) and its first byte.
  out[at + 3]! ^= 1;
  return out;
}

/** Stores a pending proposal row for `keyEpoch`, as another writer would. */
function storeProposal(
  db: DatabaseSync,
  projectId: string,
  keyEpoch: number,
  hash: string,
  senderUserId: string | null,
  message = 'AAAA',
  senderDeviceId: string | null = null
) {
  db.prepare(
    `INSERT INTO e2ee_mls_proposals
       (project_id, key_epoch, proposal_hash, kind, sender_user_id,
        sender_device_id, message, created_at)
     VALUES (?, ?, ?, 'self-remove', ?, ?, ?, ?)`
  ).run(
    projectId,
    keyEpoch,
    hash,
    senderUserId,
    senderDeviceId,
    message,
    new Date().toISOString()
  );
}

const sha256 = async (bytes: Uint8Array) =>
  new Uint8Array(
    await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  );

const toHex = (bytes: Uint8Array) =>
  [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');

/** An RFC 9420 variable-length vector (lengths below 16 KiB). */
const vec = (bytes: Uint8Array) =>
  bytes.length < 0x40
    ? [bytes.length, ...bytes]
    : [0x40 | (bytes.length >> 8), bytes.length & 0xff, ...bytes];

/**
 * A member's SelfRemove `ProposalRef` (RFC 9420 §5.2), whatever its
 * signature: SHA-256 over the label and its AuthenticatedContent, which is
 * the message after the version and before the 32-byte membership tag.
 */
const proposalRef = (message: Uint8Array) =>
  sha256(
    new Uint8Array([
      ...vec(new TextEncoder().encode('MLS 1.0 Proposal Reference')),
      ...vec(message.subarray(2, message.length - 33))
    ])
  );

/** The one proposal by reference in a member's Commit: where its bytes are. */
function referenceAt(message: Uint8Array) {
  const { proposals } = layout(message);
  if (message[proposals + 1] !== 2 || message[proposals + 2] !== 32) {
    throw new Error('Expected one proposal by reference.');
  }
  return proposals + 3;
}

/** The departing member's SelfRemove as it sent it, held back unsent. */
/** Counts the Commits `d` sends, from now on. */
function countCommitRequests(d: Device) {
  let sent = 0;
  d.before = async (path, init) => {
    if (init.method === 'POST' && path.endsWith('/mls/commits')) sent++;
  };
  return () => sent;
}

async function heldSelfRemove(d: Device, projectId: string) {
  let held: { message: string; epoch: number } | null = null;
  d.before = async (path, init) => {
    if (init.method === 'POST' && path.endsWith('/mls/proposals')) {
      held = JSON.parse(init.body as string) as {
        message: string;
        epoch: number;
      };
      throw new Error('held back');
    }
  };
  await expect(leaveProject(d.groups, projectId)).rejects.toThrow('held back');
  d.before = undefined;
  return fromBase64Url(held!.message);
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
    await commitPendingDepartures(laptop.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(0);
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
        'a proposal by reference to no departure it states',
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
      ],
      [
        'a new GroupInfo whose tree re-keys the owner’s leaf, its user ID unchanged',
        ({ groupInfo }) => ({ groupInfo: rekeyLeaf(groupInfo, OWNER) })
      ],
      [
        'a new GroupInfo whose tree re-keys the editor’s leaf, its user ID unchanged',
        ({ groupInfo }) => ({ groupInfo: rekeyLeaf(groupInfo, THIRD) })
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

  it('sequences a viewer’s Commit of a member’s departure that member signed', async () => {
    const { srv, laptop, viewer, editor, projectId } = await project();
    await leaveProject(editor.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(1);
    const before = serverKeyEpoch(srv, projectId);
    await commitPendingDepartures(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      kind: 'commit',
      sender_user_id: OTHER,
      sender_device_id: 'other_laptop'
    });
    expect(
      rows<{ sender_user_id: string; outcome: string }>(
        srv,
        `SELECT sender_user_id, outcome FROM e2ee_mls_proposals
         WHERE project_id = ?`,
        projectId
      )
    ).toEqual([{ sender_user_id: THIRD, outcome: 'committed' }]);
    // The editor's leaf is gone, and the owner follows.
    await catchUpProjectGroup(laptop.groups, projectId);
    await expect(leafOf(laptop, projectId, THIRD)).rejects.toThrow();
  });

  it('refuses a viewer’s departure Commit whose SelfRemove is not the stored one the member signed', async () => {
    const { srv, laptop, viewer, editor, projectId } = await project();
    // The editor's genuine SelfRemove, held back, and a copy with one
    // signature byte changed: a proposal its member did not sign.
    const genuine = await heldSelfRemove(editor, projectId);
    const forged = new Uint8Array(genuine);
    forged[forged.length - 40]! ^= 1;
    const keyEpoch = serverKeyEpoch(srv, projectId);
    const forgedHash = toHex(await sha256(forged));
    const forgedRef = [...(await proposalRef(forged))];

    // Stored while the viewer's own update is in flight, and its modified
    // client states the forged proposal applied and names it by reference.
    const before = serverKeyEpoch(srv, projectId);
    rewriteNextCommit(
      viewer,
      srv,
      projectId,
      ({ message, groupInfo }) => ({
        message: withProposal(message, [2, 32, ...forgedRef]),
        groupInfo
      }),
      (body) => {
        storeProposal(
          srv.db,
          projectId,
          keyEpoch,
          forgedHash,
          THIRD,
          toBase64Url(forged),
          'third_laptop'
        );
        body.proposals = [forgedHash];
      }
    );
    await failsWith(
      commitProjectGroup(viewer.groups, projectId),
      'role-forbidden'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(pendingProposals(srv, projectId)).toBe(1);

    // The viewer's engine refuses the forged proposal, which only an owner
    // or editor may reject: its honest client waits, sending nothing, and
    // refuses an update of its own it cannot send while one is pending.
    const sent = countCommitRequests(viewer);
    await commitPendingDepartures(viewer.groups, projectId);
    await failsWith(
      commitProjectGroup(viewer.groups, projectId),
      'role-forbidden'
    );
    expect(sent()).toBe(0);
    expect(pendingProposals(srv, projectId)).toBe(1);
    viewer.before = undefined;

    // The owner rejects it.
    await commitPendingDepartures(laptop.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    expect(
      rows<{ outcome: string }>(
        srv,
        'SELECT outcome FROM e2ee_mls_proposals WHERE project_id = ?',
        projectId
      )
    ).toEqual([{ outcome: 'rejected' }]);
  });

  it('leaves what is due, a rotation included, while a viewer waits on a proposal its engine refused', async () => {
    const { srv, viewer, projectId } = await project();
    // A proposal no engine accepts, stored for the viewer's epoch, and a
    // rotation the server reports due for the viewer.
    storeProposal(
      srv.db,
      projectId,
      serverKeyEpoch(srv, projectId),
      'f'.repeat(64),
      THIRD
    );
    viewer.answer = async (path, init, response) => {
      if (
        (init.method ?? 'GET') !== 'GET' ||
        !path.endsWith('/mls/group-info')
      ) {
        return response;
      }
      const body = (await response.json()) as { group: object };
      return Response.json({
        ...body,
        group: { ...body.group, rotationDue: true }
      });
    };
    const sent = countCommitRequests(viewer);
    const before = serverKeyEpoch(srv, projectId);
    await commitPendingDepartures(viewer.groups, projectId);
    expect(sent()).toBe(0);
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(pendingProposals(srv, projectId)).toBe(1);
  });

  it('refuses a viewer’s Commit that rejects a member’s signed departure, which stays pending', async () => {
    const { srv, viewer, editor, projectId } = await project();
    // The editor's genuine SelfRemove, stored while the viewer's own-leaf
    // update is in flight, and listed by that update as rejected.
    const genuine = await heldSelfRemove(editor, projectId);
    const keyEpoch = serverKeyEpoch(srv, projectId);
    const hash = toHex(await sha256(genuine));
    const before = serverKeyEpoch(srv, projectId);
    rewriteNextCommit(
      viewer,
      srv,
      projectId,
      () => ({}),
      (body) => {
        storeProposal(
          srv.db,
          projectId,
          keyEpoch,
          hash,
          THIRD,
          toBase64Url(genuine),
          'third_laptop'
        );
        body.rejectedProposals = [hash];
      }
    );
    await failsWith(
      commitProjectGroup(viewer.groups, projectId),
      'role-forbidden'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(
      rows<{ outcome: string | null }>(
        srv,
        'SELECT outcome FROM e2ee_mls_proposals WHERE project_id = ?',
        projectId
      )
    ).toEqual([{ outcome: null }]);

    // Its honest client commits the departure instead.
    viewer.before = undefined;
    await commitPendingDepartures(viewer.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    expect(
      rows<{ outcome: string }>(
        srv,
        'SELECT outcome FROM e2ee_mls_proposals WHERE project_id = ?',
        projectId
      )
    ).toEqual([{ outcome: 'committed' }]);
  });

  it('lets an editor’s Commit reject a member’s signed departure', async () => {
    const { srv, viewer, editor, projectId } = await project();
    const genuine = await heldSelfRemove(viewer, projectId);
    const keyEpoch = serverKeyEpoch(srv, projectId);
    const hash = toHex(await sha256(genuine));
    await catchUpProjectGroup(editor.groups, projectId);
    const before = serverKeyEpoch(srv, projectId);
    rewriteNextCommit(
      editor,
      srv,
      projectId,
      () => ({}),
      (body) => {
        storeProposal(
          srv.db,
          projectId,
          keyEpoch,
          hash,
          OTHER,
          toBase64Url(genuine),
          'other_laptop'
        );
        body.rejectedProposals = [hash];
      }
    );
    await commitProjectGroup(editor.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: THIRD
    });
    expect(
      rows<{ outcome: string }>(
        srv,
        'SELECT outcome FROM e2ee_mls_proposals WHERE project_id = ?',
        projectId
      )
    ).toEqual([{ outcome: 'rejected' }]);
  });

  it('refuses a viewer’s departure Commit whose reference does not match the stored SelfRemove', async () => {
    const { srv, viewer, editor, projectId } = await project();
    await leaveProject(editor.groups, projectId);
    const before = serverKeyEpoch(srv, projectId);
    // The honest Commit of the departure, one byte of its reference changed.
    rewriteNextCommit(viewer, srv, projectId, ({ message }) => {
      const out = new Uint8Array(message);
      out[referenceAt(message)]! ^= 1;
      return { message: out };
    });
    await failsWith(
      commitPendingDepartures(viewer.groups, projectId),
      'role-forbidden'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(pendingProposals(srv, projectId)).toBe(1);
    // Its honest Commit then lands.
    viewer.before = undefined;
    await commitPendingDepartures(viewer.groups, projectId);
    expect(pendingProposals(srv, projectId)).toBe(0);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
  });

  it('answers a departure stored after the Commit was admitted with a 409 its sender can act on, not a session error', async () => {
    let race: { projectId: string; keyEpoch: number } | null = null;
    const { srv, viewer, projectId } = await project((db, sql) => {
      if (!race || !/^\s*INSERT INTO e2ee_mls_commits/.test(sql)) return;
      // A proposal is stored between the Worker's reading of the pending
      // proposals and its sequencing of the Commit.
      storeProposal(db, race.projectId, race.keyEpoch, 'ab'.repeat(32), THIRD);
      race = null;
    });
    const before = serverKeyEpoch(srv, projectId);
    const logged = commits(srv, projectId).length;
    race = { projectId, keyEpoch: before };
    await expect(
      commitProjectGroup(viewer.groups, projectId)
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProjectGroupApiError &&
        error.status === 409 &&
        error.code === 'E2EE_PROPOSALS_PENDING'
    );
    expect(race).toBeNull();
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    expect(commits(srv, projectId).length).toBe(logged);
  });

  it('answers a session that ended before the Commit landed with a sign-in error, though a proposal landed too', async () => {
    let race: { projectId: string; keyEpoch: number } | null = null;
    const { srv, viewer, projectId } = await project((db, sql) => {
      if (!race || !/^\s*INSERT INTO e2ee_mls_commits/.test(sql)) return;
      db.prepare('DELETE FROM auth_sessions WHERE user_id = ?').run(OTHER);
      storeProposal(db, race.projectId, race.keyEpoch, 'cd'.repeat(32), THIRD);
      race = null;
    });
    const before = serverKeyEpoch(srv, projectId);
    race = { projectId, keyEpoch: before };
    await expect(
      commitProjectGroup(viewer.groups, projectId)
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ProjectGroupApiError &&
        error.status === 401 &&
        error.code === 'E2EE_SESSION_REQUIRED'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
  });

  it('surfaces a failed drop of a refused Commit instead of reporting it dropped', async () => {
    const { srv, viewer, projectId } = await project();
    const ref = { userId: OTHER, deviceId: 'other_laptop', projectId };
    const store = viewer.mls;
    const write = store.writeSessionIfCurrent.bind(store);
    let failDrop = false;
    store.writeSessionIfCurrent = async (expected, next, isCurrent) => {
      if (failDrop && next.pendingCommit === null) {
        failDrop = false;
        throw new Error('storage unavailable');
      }
      return write(expected, next, isCurrent);
    };
    const ownerLeaf = await leafOf(viewer, projectId, OWNER);
    rewriteNextCommit(viewer, srv, projectId, ({ message }) => {
      failDrop = true;
      return { message: withProposal(message, [1, 0, 3, ...u32(ownerLeaf)]) };
    });
    const before = serverKeyEpoch(srv, projectId);
    await expect(commitProjectGroup(viewer.groups, projectId)).rejects.toThrow(
      'storage unavailable'
    );
    viewer.before = undefined;
    expect(serverKeyEpoch(srv, projectId)).toBe(before);
    // Still recorded, so the next recovery decides about it.
    expect(await viewer.sessions.pendingCommit(ref)).not.toBeNull();
    await recoverProjectGroup(viewer.groups, projectId);
    expect(await viewer.sessions.pendingCommit(ref)).toBeNull();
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
    const { srv, editor, projectId } = await project((db, sql) => {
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

    // A Remove of the owner's leaf is beyond a viewer's: the demotion
    // admitted after the request was read refuses it.
    await catchUpProjectGroup(editor.groups, projectId);
    const ownerLeaf = await leafOf(editor, projectId, OWNER);
    rewriteNextCommit(editor, srv, projectId, ({ message }) => ({
      message: withProposal(message, [1, 0, 3, ...u32(ownerLeaf)])
    }));
    const before = serverKeyEpoch(srv, projectId);
    demote = projectId;
    await failsWith(
      commitProjectGroup(editor.groups, projectId),
      'role-forbidden'
    );
    expect(serverKeyEpoch(srv, projectId)).toBe(before);

    // Restored, an update of its own leaf, which a viewer may also make,
    // lands whatever the race.
    editor.before = undefined;
    promote();
    demote = projectId;
    await commitProjectGroup(editor.groups, projectId);
    expect(serverKeyEpoch(srv, projectId)).toBe(before + 1);
    expect(commits(srv, projectId).at(-1)).toMatchObject({
      sender_user_id: THIRD
    });
  });
});
