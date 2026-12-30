/**
 * Contacts and verified pins (ADR-024 Phase 5, slice 5-1): the contacts and
 * device-list routes over the real Worker and SQLite, and the browser's
 * contacts module (`contacts.ts`) driven by Node devices of two accounts.
 */
import { readFileSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountKeySequence,
  decodeDeviceApprovalGrant,
  decodeProjectInvitation,
  fromBase64Url,
  contactsEntryHash,
  deviceListEntryHash,
  isSealedContactsRecord,
  MAX_CONTACTS_ENTRIES,
  readSealedContactsHeader,
  SEALED_CONTACTS_RECORD_BYTES,
  sealContactsEntries,
  sealedContactsRecordHash,
  type SealedContactsHead,
  generateRecoveryKey,
  generateSigningKeyPair,
  signDeviceApprovalGrant,
  nextContactsEntry,
  publicKeyHash,
  toHex,
  signContactsEntry,
  toBase64Url,
  type Bytes
} from '@openzcad/crypto';
import type {
  E2eeContactsResponse,
  E2eeCreateInvitationRequest,
  E2eeInvitationsApi
} from '@openzcad/shared';
import {
  EncryptionFlowError,
  advanceApprovalAsNewDevice,
  approveDevice,
  legacyApproveReadOnly,
  enrollWithRecoveryKey,
  loadEncryption,
  requestApproval,
  removeDevice,
  replaceRecoveryKey,
  setUpEncryption,
  withIdentityKey,
  type AccountView,
  type E2eeContext,
  type EncryptionState
} from '../apps/web/src/lib/e2ee/accountKeys';
import { createE2eeApi, E2eeApiError } from '../apps/web/src/lib/e2ee/e2eeApi';
import { memoryDeviceStore } from '../apps/web/src/lib/e2ee/deviceStore';
import {
  ContactsError,
  type ContactsApi,
  createContactsApi,
  inspectContact,
  loadContacts,
  ownVerificationCode,
  parseContactScan,
  contactScanText,
  recordKeyChange,
  trustContact,
  sealContactsList,
  untrustContact,
  verifiedEncryptionKey,
  verifyContact,
  type ContactsContext
} from '../apps/web/src/lib/e2ee/contacts';
import {
  memoryContactPins,
  type ContactPinStore
} from '../apps/web/src/lib/e2ee/contactPins';
import {
  contactInvitationPeople,
  invitableContacts,
  inviteToEncryptedProject,
  type InvitationContext
} from '../apps/web/src/lib/e2ee/invitations';
import { memoryInvitationStore } from '../apps/web/src/lib/e2ee/invitationStore';
import type { ProjectGroupContext } from '../apps/web/src/lib/e2ee/projectGroups';
import {
  databaseBefore,
  newServer,
  type Server
} from './support/e2ee-documents';
import {
  announceAll,
  appendContact,
  appendPq,
  contactsChain,
  floorFor,
  innerHash,
  nextPqEntry,
  pqAppendBody,
  resealBody,
  seedClassicalAccount,
  seedPlaintextContact
} from './support/e2ee-pq';
import { readPqFloor } from '../apps/web/worker/e2eePqFloor';

/**
 * Approves as the tests did before approval always certified (L11 plan T1):
 * a recovery key certifies, and `null` builds a legacy read-only device.
 */
function approveAs(
  ctx: Parameters<typeof approveDevice>[0],
  account: Parameters<typeof approveDevice>[1],
  approval: Parameters<typeof approveDevice>[2],
  proof: Parameters<typeof approveDevice>[3],
  authorization: Parameters<typeof approveDevice>[4]
) {
  return authorization === null
    ? legacyApproveReadOnly(ctx, account, approval, proof)
    : approveDevice(ctx, account, approval, proof, authorization);
}

const ALICE = 'user_alice';
const BOB = 'user_bob';
const CAROL = 'user_carol';
const STRANGER = 'user_stranger';
const EMAILS: Record<string, string> = {
  [ALICE]: 'alice@example.com',
  [BOB]: 'bob@example.com',
  [CAROL]: 'carol@example.com',
  [STRANGER]: 'stranger@example.com'
};

afterEach(() => {
  vi.useRealTimers();
});

function serverWith(db?: DatabaseSync): Server {
  const srv = newServer([], db);
  for (const [id, email] of Object.entries(EMAILS)) {
    srv.db
      .prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)')
      .run(id, email, '2026-10-24T00:00:00.000Z');
  }
  return srv;
}

/** Alice owns a project Bob and Carol are members of. */
function share(srv: Server, projectId = 'proj_shared'): void {
  srv.db
    .prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at)
       VALUES (?, ?, 'Shared', '{}', '2026-10-24T00:00:00.000Z')`
    )
    .run(projectId, ALICE);
  for (const member of [BOB, CAROL]) {
    srv.db
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'editor', ?, 1, 1)`
      )
      .run(projectId, member, ALICE);
  }
}

function fetcher(srv: Server, user: string) {
  return (path: string, init: RequestInit = {}) =>
    srv.call(init.method ?? 'GET', path, {
      user,
      ...(typeof init.body === 'string' ? { body: JSON.parse(init.body) } : {})
    });
}

function keysFor(srv: Server, user: string): E2eeContext {
  return {
    userId: user,
    api: createE2eeApi(fetcher(srv, user)),
    store: memoryDeviceStore(),
    now: () => 1_760_000_000_000
  };
}

function ready(state: EncryptionState): AccountView {
  if (state.kind !== 'ready') throw new Error(`Not ready: ${state.kind}`);
  return state.account;
}

interface Person {
  keys: E2eeContext;
  account: AccountView;
  recovery: { secret: Bytes; formatted: string };
  contacts: ContactsContext;
  pins: ContactPinStore;
}

async function person(srv: Server, user: string): Promise<Person> {
  const recovery = await generateRecoveryKey();
  // One pin store per browser, as `contactPins()` is in the app: setup and
  // device approval record where its contacts trust starts.
  const pins = memoryContactPins();
  const keys = { ...keysFor(srv, user), contactPins: pins };
  const account = ready(
    await setUpEncryption(keys, {
      recoverySecret: recovery.secret,
      label: `${user} laptop`
    })
  );
  return {
    keys,
    account,
    recovery,
    pins,
    contacts: { keys, api: createContactsApi(fetcher(srv, user)), pins }
  };
}

async function refresh(p: Person): Promise<AccountView> {
  p.account = ready(await loadEncryption(p.keys));
  return p.account;
}

async function json<T>(response: Response): Promise<T> {
  return (await response.json()) as T;
}

describe('contacts routes', () => {
  it('append only entries signed by the identity that extend the stored head', async () => {
    const srv = serverWith();
    expect(
      await json(await srv.call('GET', '/api/e2ee/contacts', { user: ALICE }))
    ).toEqual({ generation: null, entries: [], people: [] });
    const alice = await person(srv, ALICE);
    const contacts = alice.contacts;
    // A browser-built entry, through the module, is the valid path.
    const bob = await person(srv, BOB);
    share(srv);
    let book = await loadContacts(contacts, alice.account);
    const view = await inspectContact(contacts, book, BOB);
    book = await verifyContact(
      contacts,
      alice.account,
      book,
      view,
      alice.recovery.secret
    );
    expect(book.list?.pin.sequence).toBe(0);

    const post = (body: unknown) =>
      srv.call('POST', '/api/e2ee/contacts', { user: ALICE, body });
    const generation = alice.account.generation;
    const keySequence = accountKeySequence(alice.account.list);
    const untrust = nextContactsEntry(book.list, ALICE, {
      issuedAt: 2,
      action: 'untrust',
      contactUserId: BOB,
      identityKeyHash: book.list!.contacts.get(BOB)!.identityKeyHash
    });
    // The Worker cannot open a record, so any key seals one for its checks.
    const sealed = (
      identity: CryptoKey,
      overrides: {
        keySequence?: number;
        previous?: SealedContactsHead | null;
      } = {}
    ) =>
      sealContactsEntries(identity, new Uint8Array(32).fill(9), {
        userId: ALICE,
        accountKeySequence: overrides.keySequence ?? keySequence,
        previous:
          overrides.previous === undefined
            ? book.list!.sealed
            : overrides.previous,
        entries: [
          overrides.previous === null
            ? { ...untrust, sequence: 0, previousEntryHash: null }
            : untrust
        ]
      }).then(([record]) => ({
        generation,
        entry: toBase64Url(record!.entry),
        signature: toBase64Url(record!.signature)
      }));
    const intruder = await generateSigningKeyPair(false);
    // Not signed by Alice's identity, and a stale sequence 0.
    let response = await post(
      await sealed(intruder.privateKey, { previous: null })
    );
    expect(response.status).toBe(409);
    expect(await json(response)).toMatchObject({
      code: 'E2EE_CONTACTS_CONFLICT'
    });
    // The next sequence, but not signed by Alice's identity.
    const next = await sealed(intruder.privateKey);
    response = await post(next);
    expect(response.status).toBe(400);
    expect(await json(response)).toMatchObject({
      code: 'E2EE_CONTACTS_INVALID'
    });
    // Signed by Alice's identity, but off the stored head, or sealed under
    // an account key that is not her current one.
    const [offHead, staleKey] = await withIdentityKey(
      alice.keys,
      alice.account,
      alice.recovery.secret,
      async (identity) => [
        await sealed(identity, {
          previous: { ...book.list!.sealed!, recordHash: new Uint8Array(32) }
        }),
        await sealed(identity, { keySequence: keySequence + 1 })
      ]
    );
    response = await post(offHead);
    expect(response.status).toBe(400);
    expect(await json(response)).toMatchObject({
      code: 'E2EE_CONTACTS_INVALID'
    });
    response = await post(staleKey);
    expect(response.status).toBe(409);
    expect(await json(response)).toMatchObject({
      code: 'E2EE_DEVICE_LIST_CHANGED'
    });
    // A plaintext entry, however well formed, is no longer stored.
    const plaintext = await signContactsEntry(intruder.privateKey, untrust);
    response = await post({
      generation,
      entry: toBase64Url(plaintext.entry),
      signature: toBase64Url(plaintext.signature)
    });
    expect(response.status).toBe(400);
    expect(await json(response)).toMatchObject({
      code: 'E2EE_CONTACTS_SEALED_REQUIRED'
    });
    // Another generation, garbage, and an oversized entry.
    for (const [body, code] of [
      [{ ...next, generation: 9 }, 'E2EE_GENERATION_CONFLICT'],
      [{ ...next, entry: 'AAAA' }, 'E2EE_CONTACTS_INVALID'],
      [{ ...next, entry: 'A'.repeat(800) }, 'E2EE_REQUEST_INVALID'],
      [{ ...next, signature: 'AAAA' }, 'E2EE_REQUEST_INVALID']
    ] as const) {
      response = await post(body);
      expect(response.status, code).toBeGreaterThanOrEqual(400);
      expect(await json(response)).toMatchObject({ code });
    }
    // Nothing but the one valid entry was stored, and only sealed: the
    // server's copy names neither the contact nor their fingerprint.
    const stored = srv.db
      .prepare('SELECT entry FROM e2ee_contact_entries')
      .all() as { entry: string }[];
    expect(stored).toHaveLength(1);
    const bytes = fromBase64Url(stored[0]!.entry);
    expect(isSealedContactsRecord(bytes)).toBe(true);
    expect(new TextDecoder('latin1').decode(bytes)).not.toContain(BOB);
    expect(toHex(bytes)).not.toContain(
      toHex(book.list!.contacts.get(BOB)!.identityKeyHash)
    );
    // Bob reads only his own (empty) list, never Alice's.
    const bobList = await json<E2eeContactsResponse>(
      await srv.call('GET', '/api/e2ee/contacts', { user: BOB })
    );
    expect(bobList).toMatchObject({
      generation: bob.account.generation,
      entries: []
    });
    // Stored rows never change.
    expect(() =>
      srv.db.prepare("UPDATE e2ee_contact_entries SET created_at = 'x'").run()
    ).toThrow(/E2EE_CONTACT_ENTRY_IMMUTABLE/);
  });

  it('serve device lists only to people who share a project or an invitation (M2)', async () => {
    const srv = serverWith();
    await person(srv, ALICE);
    await person(srv, BOB);
    await person(srv, STRANGER);
    const lookUp = (user: string, target: string) =>
      srv.call(
        'GET',
        `/api/e2ee/users/${encodeURIComponent(target)}/device-list`,
        {
          user
        }
      );
    // Before sharing anything, an existing account, a missing one and a
    // malformed id are indistinguishable.
    const refusals = [];
    for (const target of [BOB, 'user_nobody', '%E0%A4%A', 'x'.repeat(200)]) {
      const response = await lookUp(ALICE, target);
      expect(response.status, target).toBe(404);
      refusals.push(await response.json());
    }
    expect(new Set(refusals.map((r) => JSON.stringify(r))).size).toBe(1);
    expect(refusals[0]).toMatchObject({ code: 'E2EE_CONTACT_NOT_FOUND' });

    share(srv);
    for (const [user, target] of [
      [ALICE, BOB],
      [BOB, ALICE],
      // Co-members of one project.
      [BOB, CAROL],
      [CAROL, BOB]
    ] as const) {
      const response = await lookUp(user, target);
      expect(response.status, `${user} -> ${target}`).toBe(200);
    }
    // Carol is related but has no keys yet.
    expect(await json(await lookUp(BOB, CAROL))).toEqual({
      userId: CAROL,
      identity: null
    });
    const found = await json<{ identity: { entries: unknown[] } }>(
      await lookUp(ALICE, BOB)
    );
    expect(found.identity.entries).toHaveLength(1);
    // The stranger is still nobody to either side.
    expect((await lookUp(STRANGER, ALICE)).status).toBe(404);
    expect((await lookUp(ALICE, STRANGER)).status).toBe(404);

    // A pending plaintext invitation lets its invitee look up the inviter,
    // never the inviter the invitee: the sender alone made it, so before
    // the recipient accepts it the sender learns neither their account id
    // nor their devices (audit csf_dfd6a971). A revoked one relates nobody.
    const invite = (id: string, revokedAt: number | null) =>
      srv.db
        .prepare(
          `INSERT INTO project_invitations
             (id, project_id, email, role, token_hash, invited_by_user_id,
              created_at, expires_at, revoked_at)
           VALUES (?, 'proj_shared', ?, 'viewer', ?, ?, 1, ?, ?)`
        )
        .run(
          id,
          EMAILS[STRANGER]!,
          `hash_${id}`,
          ALICE,
          Math.floor(Date.now() / 1000) + 3600,
          revokedAt
        );
    invite('inv_revoked', 2);
    expect((await lookUp(ALICE, STRANGER)).status).toBe(404);
    expect((await lookUp(STRANGER, ALICE)).status).toBe(404);
    invite('inv_live', null);
    const pending = await lookUp(ALICE, STRANGER);
    expect(pending.status).toBe(404);
    // Indistinguishable from an account that does not exist.
    expect(JSON.stringify(await pending.json())).toBe(
      JSON.stringify(refusals[0])
    );
    expect((await lookUp(STRANGER, ALICE)).status).toBe(200);
    expect((await lookUp(STRANGER, BOB)).status).toBe(404);

    // Who each side may look up, with emails only where sharing shows them.
    const people = async (user: string) =>
      (
        await json<E2eeContactsResponse>(
          await srv.call('GET', '/api/e2ee/contacts', { user })
        )
      ).people;
    expect(await people(ALICE)).toEqual([
      { userId: BOB, email: EMAILS[BOB] },
      { userId: CAROL, email: EMAILS[CAROL] }
    ]);
    expect(await people(BOB)).toEqual([
      { userId: ALICE, email: EMAILS[ALICE] },
      { userId: CAROL, email: null }
    ]);
    expect(await people(STRANGER)).toEqual([
      { userId: ALICE, email: EMAILS[ALICE] }
    ]);

    // The browser module surfaces the refusal as the API error it is.
    const stranger = createContactsApi(fetcher(srv, STRANGER));
    await expect(stranger.deviceList(CAROL)).rejects.toSatisfy(
      (error: unknown) => error instanceof E2eeApiError && error.status === 404
    );
  });

  it('ends an invitation’s relation with the membership it led to (#898, #902 review)', async () => {
    const srv = serverWith();
    await person(srv, ALICE);
    await person(srv, STRANGER);
    share(srv);
    const lookUp = async (user: string, target: string) =>
      (
        await srv.call(
          'GET',
          `/api/e2ee/users/${encodeURIComponent(target)}/device-list`,
          { user }
        )
      ).status;
    const people = async (user: string) =>
      (
        await json<E2eeContactsResponse>(
          await srv.call('GET', '/api/e2ee/contacts', { user })
        )
      ).people.map((p) => p.userId);
    const nowSeconds = Math.floor(Date.now() / 1000);
    const removeMember = (user: string) =>
      srv.db.prepare('DELETE FROM project_members WHERE user_id = ?').run(user);

    // A plaintext invitation the stranger accepted, then removal from the
    // project: nothing relates them any more.
    srv.db
      .prepare(
        `INSERT INTO project_invitations
           (id, project_id, email, role, token_hash, invited_by_user_id,
            created_at, expires_at, accepted_by_user_id, accepted_at)
         VALUES ('inv_done', 'proj_shared', ?, 'viewer', 'hash_done', ?, 1, ?, ?, 2)`
      )
      .run(EMAILS[STRANGER]!, ALICE, nowSeconds + 3600, STRANGER);
    srv.db
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES ('proj_shared', ?, 'viewer', ?, 1, 1)`
      )
      .run(STRANGER, ALICE);
    expect(await lookUp(ALICE, STRANGER)).toBe(200);
    removeMember(STRANGER);
    expect(await lookUp(ALICE, STRANGER)).toBe(404);
    expect(await lookUp(STRANGER, ALICE)).toBe(404);
    expect(await people(ALICE)).not.toContain(STRANGER);
    expect(await people(STRANGER)).toEqual([]);

    // An accepted encrypted invitation relates both sides while it is open,
    // and not once it expires or its Add completes it.
    const encrypted = (completedAt: string | null, expiresAt: number) => {
      srv.db.prepare('DELETE FROM e2ee_invitations').run();
      srv.db
        .prepare(
          `INSERT INTO e2ee_invitations
             (invitation_id, project_id, invited_by_user_id, email_hash, role,
              token_hash, statement, signature, signer_device_id, created_at,
              expires_at, accepted_by_user_id, accepted_at, completed_at,
              completed_epoch)
           VALUES ('einv', 'proj_shared', ?, ?, 'viewer', ?, 'statement', ?,
                   'device', '2026-10-24', ?, ?, '2026-10-24', ?, ?)`
        )
        .run(
          ALICE,
          'e'.repeat(64),
          't'.repeat(64),
          's'.repeat(87),
          expiresAt,
          STRANGER,
          completedAt,
          completedAt === null ? null : 1
        );
    };
    encrypted(null, Date.now() + 3_600_000);
    expect(await lookUp(ALICE, STRANGER)).toBe(200);
    expect(await lookUp(STRANGER, ALICE)).toBe(200);
    expect(await people(ALICE)).toContain(STRANGER);
    encrypted(null, Date.now() - 1);
    expect(await lookUp(ALICE, STRANGER)).toBe(404);
    expect(await lookUp(STRANGER, ALICE)).toBe(404);
    expect(await people(STRANGER)).toEqual([]);
    encrypted('2026-10-25', Date.now() + 3_600_000);
    expect(await lookUp(ALICE, STRANGER)).toBe(404);
    expect(await lookUp(STRANGER, ALICE)).toBe(404);

    // A removed member who held a leaf in the project: its owner and
    // members can still check that member's signatures on the history, but
    // the removed member can no longer read theirs.
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_leaves
           (project_id, user_id, device_id, leaf_key, certification, created_at)
         VALUES ('proj_shared', ?, 'device', ?, ?, '2026-10-24')`
      )
      .run(STRANGER, 'k'.repeat(87), 'c'.repeat(98));
    expect(await lookUp(ALICE, STRANGER)).toBe(200);
    expect(await lookUp(BOB, STRANGER)).toBe(200);
    expect(await lookUp(STRANGER, ALICE)).toBe(404);
    expect(await lookUp(STRANGER, BOB)).toBe(404);
    // Once Bob leaves too, the project's history is no longer his to check.
    removeMember(BOB);
    expect(await lookUp(BOB, STRANGER)).toBe(404);
  });
});

describe('verifying contacts in the browser', () => {
  async function pair() {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    const bob = await person(srv, BOB);
    share(srv);
    return { srv, alice, bob };
  }

  it('verifies each other by comparing the same digit groups', async () => {
    const { alice, bob } = await pair();
    let aliceBook = await loadContacts(alice.contacts, alice.account);
    expect(aliceBook.contacts).toEqual([
      { userId: BOB, email: EMAILS[BOB], standing: 'not-checked' },
      { userId: CAROL, email: EMAILS[CAROL], standing: 'not-checked' }
    ]);
    const bobSeen = await inspectContact(alice.contacts, aliceBook, BOB);
    expect(bobSeen).toMatchObject({ status: 'seen', keyChanged: false });
    // Not verified: nothing may be wrapped to Bob yet.
    expect(verifiedEncryptionKey(bobSeen)).toBeNull();
    // What Alice's browser shows for Bob is what Bob reads out, and the
    // other way round: the mutual comparison.
    expect(bobSeen.code).toBe((await ownVerificationCode(bob.account)).code);
    expect(bobSeen.code).toMatch(/^(\d{5} ){7}\d{5}$/);
    let bobBook = await loadContacts(bob.contacts, bob.account);
    const aliceSeen = await inspectContact(bob.contacts, bobBook, ALICE);
    expect(aliceSeen.code).toBe(
      (await ownVerificationCode(alice.account)).code
    );
    // The QR form carries the same hash.
    const scanned = parseContactScan(
      contactScanText((await ownVerificationCode(bob.account)).hash)
    );
    expect(scanned).toEqual(bobSeen.codeHash);

    aliceBook = await verifyContact(
      alice.contacts,
      alice.account,
      aliceBook,
      bobSeen,
      alice.recovery.secret
    );
    bobBook = await verifyContact(
      bob.contacts,
      bob.account,
      bobBook,
      aliceSeen,
      bob.recovery.secret
    );
    expect(aliceBook.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'verified'
    );
    expect(bobBook.contacts.find((c) => c.userId === ALICE)?.standing).toBe(
      'verified'
    );
    const bobVerified = await inspectContact(alice.contacts, aliceBook, BOB);
    expect(bobVerified.status).toBe('verified');
    expect(verifiedEncryptionKey(bobVerified)).toEqual(
      bobVerified.list!.head.encryptionKey
    );

    // Another browser of Alice's with no pin (enrolled with only a passkey
    // or the recovery key) starts from the signed list the server shows,
    // which could be an older one: Bob is only seen there (ADR-024).
    const elsewhere: ContactsContext = {
      ...alice.contacts,
      pins: memoryContactPins()
    };
    const fresh = await loadContacts(elsewhere, alice.account);
    expect(fresh.listConfirmed).toBe(false);
    expect(fresh.list?.contacts.get(BOB)?.status).toBe('verified');
    expect(fresh.contacts.find((c) => c.userId === BOB)?.standing).toBe('seen');
    const elsewhereBob = await inspectContact(elsewhere, fresh, BOB);
    expect(elsewhereBob.status).toBe('seen');
    expect(verifiedEncryptionKey(elsewhereBob)).toBeNull();

    // A wrong recovery key signs nothing.
    await expect(
      untrustContact(
        alice.contacts,
        alice.account,
        aliceBook,
        BOB,
        (await generateRecoveryKey()).secret
      )
    ).rejects.toMatchObject({ code: 'wrong-recovery-key' });
    aliceBook = await untrustContact(
      alice.contacts,
      alice.account,
      aliceBook,
      BOB,
      alice.recovery.secret
    );
    expect(aliceBook.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'untrusted'
    );
    const untrusted = await inspectContact(alice.contacts, aliceBook, BOB);
    expect(untrusted.status).toBe('seen');
    expect(verifiedEncryptionKey(untrusted)).toBeNull();
  });

  it('refuses a rolled-back or forked contacts list', async () => {
    const { srv, alice } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    book = await untrustContact(
      alice.contacts,
      alice.account,
      book,
      BOB,
      alice.recovery.secret
    );
    expect(book.list?.pin.sequence).toBe(1);
    // Rollback: the server hides the untrust, reviving the verification.
    srv.db.prepare('DELETE FROM e2ee_contact_entries WHERE sequence = 1').run();
    await expect(loadContacts(alice.contacts, alice.account)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ContactsError && error.code === 'fork'
    );
    // Fork: another browser of Alice's that never saw the untrust signs a
    // different, valid entry at the same height.
    const other: ContactsContext = {
      ...alice.contacts,
      pins: memoryContactPins()
    };
    const behind = await loadContacts(other, alice.account);
    expect(behind.list?.pin.sequence).toBe(0);
    const forked = await recordKeyChange(
      other,
      alice.account,
      behind,
      BOB,
      alice.recovery.secret
    );
    expect(forked.list?.pin.sequence).toBe(1);
    expect(forked.list?.pin.entryHash).not.toEqual(book.list?.pin.entryHash);
    await expect(
      loadContacts(alice.contacts, alice.account)
    ).rejects.toMatchObject({ code: 'fork' });
    // Hiding every entry is a rollback too.
    srv.db.prepare('DELETE FROM e2ee_contact_entries').run();
    await expect(
      loadContacts(alice.contacts, alice.account)
    ).rejects.toMatchObject({ code: 'fork' });
  });

  it('drops a contact whose key changed back to seen, and blocks wraps until verified again', async () => {
    const { alice, bob } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    // Bob replaces his recovery key, which replaces his identity.
    const replacement = await generateRecoveryKey();
    bob.account = ready(
      await replaceRecoveryKey(
        bob.keys,
        bob.account,
        replacement.secret,
        bob.recovery.secret
      )
    );
    const changed = await inspectContact(alice.contacts, book, BOB);
    expect(changed).toMatchObject({
      status: 'seen',
      keyChanged: true,
      keyChangeUnsigned: true
    });
    expect(verifiedEncryptionKey(changed)).toBeNull();
    expect(changed.code).toBe((await ownVerificationCode(bob.account)).code);
    // The downgrade is kept locally before anything is signed.
    book = await loadContacts(alice.contacts, alice.account);
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'key-changed'
    );
    book = await recordKeyChange(
      alice.contacts,
      alice.account,
      book,
      BOB,
      alice.recovery.secret
    );
    expect(book.list?.contacts.get(BOB)?.status).toBe('key-changed');
    const afterRecord = await inspectContact(alice.contacts, book, BOB);
    expect(afterRecord).toMatchObject({
      status: 'seen',
      keyChanged: true,
      keyChangeUnsigned: false
    });
    // Verifying the new key after comparing codes again.
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      afterRecord,
      alice.recovery.secret
    );
    const reverified = await inspectContact(alice.contacts, book, BOB);
    expect(reverified).toMatchObject({ status: 'verified', keyChanged: false });
    expect(book.list?.contacts.get(BOB)?.identityKeyHash).toEqual(
      await publicKeyHash(bob.account.list.identityKey)
    );
    expect(book.list?.entries.map((e) => e.entry.action)).toEqual([
      'verify',
      'key-changed',
      'verify'
    ]);
  });

  /** Another browser of Alice's whose list pin an approving device confirmed. */
  async function aliceDesktop(
    alice: Person,
    api: ContactsApi = alice.contacts.api
  ): Promise<ContactsContext> {
    const pins = memoryContactPins();
    await pins.advanceList(ALICE, (await alice.pins.readList(ALICE))!);
    return { ...alice.contacts, api, pins };
  }

  const replaced = async (p: Person) => {
    p.account = ready(
      await replaceRecoveryKey(
        p.keys,
        p.account,
        (await generateRecoveryKey()).secret,
        p.recovery.secret
      )
    );
    return toHex(p.account.list.identityKeyHash);
  };

  it('trusts someone new with one signature, pinned on every device and never verified (ADR-024 amendment 2026-11-25)', async () => {
    const { alice, bob } = await pair();
    const people = contactInvitationPeople(alice.contacts, alice.account);
    const first = toHex(bob.account.list.identityKeyHash);
    // New to the account: nothing pins Bob yet.
    expect(await people.inspect(BOB)).toMatchObject({
      status: 'seen',
      keyChanged: false,
      firstUse: 'new'
    });
    // The owner's one confirmation signs a trust entry for that identity.
    await people.trust!(BOB, first, alice.recovery.secret);
    expect(await people.inspect(BOB)).toMatchObject({
      status: 'seen',
      keyChanged: false,
      firstUse: 'known'
    });
    const book = await loadContacts(alice.contacts, alice.account);
    expect(book.list?.contacts.get(BOB)).toMatchObject({ status: 'trusted' });
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'trusted'
    );
    expect(book.list?.entries.map((e) => e.entry.action)).toEqual(['trust']);
    // Trusted is not verified: no key to wrap to by itself.
    expect(
      verifiedEncryptionKey(await inspectContact(alice.contacts, book, BOB))
    ).toBeNull();
    // Another device of Alice's, which never looked Bob up, knows him from
    // the signed list.
    const desktop = contactInvitationPeople(
      await aliceDesktop(alice),
      alice.account
    );
    expect(await desktop.inspect(BOB)).toMatchObject({
      keyChanged: false,
      firstUse: 'known'
    });
    // A browser whose list pin is unconfirmed counts the trust only once it
    // signed or compared codes there.
    const unconfirmed = contactInvitationPeople(
      { ...alice.contacts, pins: memoryContactPins() },
      alice.account
    );
    expect(await unconfirmed.inspect(BOB)).toMatchObject({ firstUse: 'new' });
    // A trust of an identity other than the one shown signs nothing.
    await expect(
      people.trust!(BOB, 'ab'.repeat(32), alice.recovery.secret)
    ).rejects.toMatchObject({ code: 'keys-changed' });
  });

  it('flags a changed identity on every device against the signed pin, and signs Trust new keys (ADR-024 amendment 2026-11-25)', async () => {
    const { srv, alice, bob } = await pair();
    const people = contactInvitationPeople(alice.contacts, alice.account);
    const first = toHex(bob.account.list.identityKeyHash);
    await people.trust!(BOB, first, alice.recovery.secret);
    const path = `/api/e2ee/users/${BOB}/device-list`;
    const oldAnswer = await (
      await srv.call('GET', path, { user: ALICE })
    ).text();
    const second = await replaced(bob);
    // The laptop, and a desktop that never saw Bob, both see a key change.
    expect(await people.inspect(BOB)).toMatchObject({
      keyChanged: true,
      firstUse: 'new'
    });
    const desktopContacts = await aliceDesktop(alice);
    const desktop = contactInvitationPeople(desktopContacts, alice.account);
    expect(await desktop.inspect(BOB)).toMatchObject({ keyChanged: true });
    // The server answers with the pinned identity again, as an Add's
    // Commit-time check would read it: the alarm this browser recorded
    // stands (a rollback is refused), it is never cleared by the lookup.
    const replaying: ContactsContext = {
      ...alice.contacts,
      api: createContactsApi(async (p, init) =>
        p === path
          ? new Response(oldAnswer, {
              status: 200,
              headers: { 'content-type': 'application/json' }
            })
          : fetcher(srv, ALICE)(p, init)
      )
    };
    await expect(
      contactInvitationPeople(replaying, alice.account).inspect(BOB)
    ).rejects.toMatchObject({ code: 'fork' });
    // Trust new keys: a signed entry that replaces the pinned identity.
    await desktop.trust!(BOB, second, alice.recovery.secret);
    const book = await loadContacts(alice.contacts, alice.account);
    expect(book.list?.contacts.get(BOB)).toMatchObject({ status: 'trusted' });
    expect(toHex(book.list!.contacts.get(BOB)!.identityKeyHash)).toBe(second);
    expect(await desktop.inspect(BOB)).toMatchObject({
      keyChanged: false,
      firstUse: 'known'
    });
    // The laptop takes the signed replacement too, and the old identity is
    // no longer the pinned one anywhere: a fresh browser shown it sees a
    // key change.
    expect(await people.inspect(BOB)).toMatchObject({
      keyChanged: false,
      firstUse: 'known'
    });
    const fresh = contactInvitationPeople(
      await aliceDesktop(alice, replaying.api),
      alice.account
    );
    expect(await fresh.inspect(BOB)).toMatchObject({ keyChanged: true });
    expect(first).not.toBe(second);
  });

  it('lets a device whose list pin is unconfirmed confirm a verified contact by signing, so the invitation can go ahead (PR 2057 review)', async () => {
    const { alice, bob } = await pair();
    const book = await loadContacts(alice.contacts, alice.account);
    await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    // A browser enrolled with only the recovery key: its list pin is
    // unconfirmed, so the verification does not count there.
    const unconfirmed: ContactsContext = {
      ...alice.contacts,
      pins: memoryContactPins()
    };
    const people = contactInvitationPeople(unconfirmed, alice.account);
    expect(await people.inspect(BOB)).toMatchObject({ firstUse: 'new' });
    // Its Confirm, signed, establishes this device's standing: no new list
    // entry, and the next lookup counts Bob as known.
    await people.trust!(
      BOB,
      toHex(bob.account.list.identityKeyHash),
      alice.recovery.secret
    );
    expect(await people.inspect(BOB)).toMatchObject({
      firstUse: 'known',
      keyChanged: false
    });
    expect(
      (await loadContacts(unconfirmed, alice.account)).list?.entries.map(
        (e) => e.entry.action
      )
    ).toEqual(['verify']);
  });

  it('keeps an alarm another tab records while the signed confirmation is open, and confirms nothing (PR 2057 re-check)', async () => {
    const { alice } = await pair();
    const verifiedBook = await loadContacts(alice.contacts, alice.account);
    await verifyContact(
      alice.contacts,
      alice.account,
      verifiedBook,
      await inspectContact(alice.contacts, verifiedBook, BOB),
      alice.recovery.secret
    );
    const pins = memoryContactPins();
    const unconfirmed: ContactsContext = { ...alice.contacts, pins };
    const book = await loadContacts(unconfirmed, alice.account);
    const view = await inspectContact(unconfirmed, book, BOB);
    expect(view.pinned).toBeNull();
    // While the passkey prompt is open, another tab records a replacement.
    const racing: ContactsContext = {
      ...unconfirmed,
      pins: {
        ...pins,
        advanceContact: async (userId, next, options) => {
          const stored = (await pins.readContact(ALICE, BOB))!;
          await pins.advanceContact(
            ALICE,
            { ...stored, identityKeyHash: 'cd'.repeat(32), keyChanged: true },
            { replaceIdentity: true }
          );
          return pins.advanceContact(userId, next, options);
        }
      }
    };
    await expect(
      trustContact(racing, alice.account, book, view, alice.recovery.secret)
    ).rejects.toMatchObject({ code: 'fork' });
    expect(await pins.readContact(ALICE, BOB)).toMatchObject({
      identityKeyHash: 'cd'.repeat(32),
      keyChanged: true,
      trustedHere: null
    });
  });

  it('records a verified contact’s key change before trusting the new identity, which stays unverified', async () => {
    const { alice, bob } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    await replaced(bob);
    const changed = await inspectContact(alice.contacts, book, BOB);
    expect(changed).toMatchObject({ keyChanged: true, pinned: null });
    book = await trustContact(
      alice.contacts,
      alice.account,
      book,
      changed,
      alice.recovery.secret
    );
    expect(book.list?.entries.map((e) => e.entry.action)).toEqual([
      'verify',
      'key-changed',
      'trust'
    ]);
    expect(await inspectContact(alice.contacts, book, BOB)).toMatchObject({
      status: 'seen',
      keyChanged: false,
      pinned: 'trusted'
    });
    // Comparing codes later verifies the trusted identity.
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    expect(await inspectContact(alice.contacts, book, BOB)).toMatchObject({
      status: 'verified',
      pinned: 'verified'
    });
  });

  it('refuses the old verified identity once a replacement was seen (#898 review)', async () => {
    const { srv, alice, bob } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    // A device-list answer for Bob's first identity, held back for later.
    const path = `/api/e2ee/users/${BOB}/device-list`;
    const oldAnswer = await (
      await srv.call('GET', path, { user: ALICE })
    ).text();
    const replacement = await generateRecoveryKey();
    bob.account = ready(
      await replaceRecoveryKey(
        bob.keys,
        bob.account,
        replacement.secret,
        bob.recovery.secret
      )
    );
    // Alice sees the replacement: the downgrade is pinned.
    expect(await inspectContact(alice.contacts, book, BOB)).toMatchObject({
      keyChanged: true
    });
    // A delayed answer (another tab, say) brings the old identity back.
    const replaying: ContactsContext = {
      ...alice.contacts,
      api: createContactsApi(async (p, init) =>
        p === path
          ? new Response(oldAnswer, {
              status: 200,
              headers: { 'content-type': 'application/json' }
            })
          : fetcher(srv, ALICE)(p, init)
      )
    };
    await expect(inspectContact(replaying, book, BOB)).rejects.toMatchObject({
      code: 'fork'
    });
    expect((await alice.pins.readContact(ALICE, BOB))?.identityKeyHash).toBe(
      toHex(await publicKeyHash(bob.account.list.identityKey))
    );
  });

  it('refuses a result whose pin another tab moved past (#898 review)', async () => {
    const { alice } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    const lostRace: ContactsContext = {
      ...alice.contacts,
      pins: {
        ...alice.pins,
        advanceList: async () => false,
        advanceContact: async () => false
      }
    };
    await expect(loadContacts(lostRace, alice.account)).rejects.toMatchObject({
      code: 'fork'
    });
    await expect(inspectContact(lostRace, book, BOB)).rejects.toMatchObject({
      code: 'fork'
    });
  });

  it('signs a key change and the new verification in one step', async () => {
    const { alice, bob } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    bob.account = ready(
      await replaceRecoveryKey(
        bob.keys,
        bob.account,
        (await generateRecoveryKey()).secret,
        bob.recovery.secret
      )
    );
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    expect(book.list?.entries.map((e) => e.entry.action)).toEqual([
      'verify',
      'key-changed',
      'verify'
    ]);
  });

  it("refuses a verified contact's device list rolled back behind the pin", async () => {
    const { srv, alice, bob } = await pair();
    let book = await loadContacts(alice.contacts, alice.account);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    // Bob certifies a second device: his head moves forward.
    const phone = keysFor(srv, BOB);
    ready(
      await enrollWithRecoveryKey(
        phone,
        ready(await loadEncryption(phone)),
        bob.recovery.secret,
        'Bob phone'
      )
    );
    const moved = await inspectContact(alice.contacts, book, BOB);
    expect(moved).toMatchObject({ status: 'verified' });
    expect(moved.list!.pin.sequence).toBe(1);
    // The new head changes Bob's code: it covers his current devices.
    const before = (await ownVerificationCode(bob.account)).code;
    expect(moved.code).not.toBe(before);
    expect(moved.code).toBe(
      (await ownVerificationCode(await refresh(bob))).code
    );
    // The server goes back to the list before the new device.
    srv.db
      .prepare(
        'DELETE FROM e2ee_device_list_entries WHERE user_id = ? AND sequence = 1'
      )
      .run(BOB);
    await expect(
      inspectContact(alice.contacts, book, BOB)
    ).rejects.toMatchObject({ code: 'fork' });
  });

  it('refuses to look up someone it shares nothing with', async () => {
    const { srv, alice } = await pair();
    await person(srv, STRANGER);
    const book = await loadContacts(alice.contacts, alice.account);
    await expect(
      inspectContact(alice.contacts, book, STRANGER)
    ).rejects.toSatisfy(
      (error: unknown) => error instanceof E2eeApiError && error.status === 404
    );
    expect(book.contacts.map((c) => c.userId)).not.toContain(STRANGER);
  });
});

describe('inviting a verified contact to an encrypted project (#1465 review)', () => {
  /**
   * Alice has verified Bob and Carol. The server answers her contacts
   * lookup with Carol labelled with Bob's address (and Bob with another):
   * the real lookup (`contactInvitationPeople`) over that answer. Her
   * invitations are signed by her device and captured instead of posted.
   */
  async function relabelled() {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    const bob = await person(srv, BOB);
    const carol = await person(srv, CAROL);
    share(srv);
    let book = await loadContacts(alice.contacts, alice.account);
    for (const contact of [BOB, CAROL]) {
      book = await verifyContact(
        alice.contacts,
        alice.account,
        book,
        await inspectContact(alice.contacts, book, contact),
        alice.recovery.secret
      );
    }
    const contacts: ContactsContext = {
      ...alice.contacts,
      api: {
        ...alice.contacts.api,
        async contacts() {
          const answer = await alice.contacts.api.contacts();
          return {
            ...answer,
            people: answer.people.map((p) =>
              p.userId === CAROL
                ? { ...p, email: EMAILS[BOB]! }
                : p.userId === BOB
                  ? { ...p, email: 'elsewhere@example.com' }
                  : p
            )
          };
        }
      }
    };
    const created: E2eeCreateInvitationRequest[] = [];
    const ctx: InvitationContext = {
      groups: {
        account: alice.account,
        device: alice.account.device,
        api: {}
      } as unknown as ProjectGroupContext,
      api: {
        async create(_projectId: string, request: E2eeCreateInvitationRequest) {
          created.push(request);
          return { invitation: { invitationId: `inv_${created.length}` } };
        }
      } as unknown as E2eeInvitationsApi,
      people: contactInvitationPeople(contacts, alice.account),
      store: memoryInvitationStore()
    };
    const signed = (index: number) =>
      decodeProjectInvitation(fromBase64Url(created[index]!.statement));
    return { alice, bob, carol, ctx, signed };
  }

  it('never binds the contact the server lists under the address typed', async () => {
    const { bob, carol, ctx, signed } = await relabelled();
    // Typing Bob's address offers the contact listed under it, named by
    // their own contact code: Carol's, not Bob's.
    const offered = await invitableContacts(ctx, EMAILS[BOB]!);
    expect(offered).toEqual([
      {
        userId: CAROL,
        identityKeyHash: toHex(carol.account.list.identityKeyHash),
        code: (await ownVerificationCode(carol.account)).code,
        email: EMAILS[BOB]
      }
    ]);
    expect(offered[0]!.code).not.toBe(
      (await ownVerificationCode(bob.account)).code
    );
    // Invited by address alone, the statement names no identity: nothing
    // the server lists under the address is bound into it.
    await inviteToEncryptedProject(ctx, 'proj_shared', EMAILS[BOB]!, 'editor');
    expect(signed(0).inviteeIdentityKeyHash).toBeUndefined();
    expect(signed(0).linkTokenHash).toBeDefined();
  });

  it('binds only the contact the owner picked, by the identity its code showed', async () => {
    const { bob, carol, ctx, signed } = await relabelled();
    const bobIdentity = toHex(bob.account.list.identityKeyHash);
    await inviteToEncryptedProject(ctx, 'proj_shared', EMAILS[BOB]!, 'viewer', {
      contact: { userId: BOB, identityKeyHash: bobIdentity }
    });
    expect(toHex(signed(0).inviteeIdentityKeyHash!)).toBe(bobIdentity);
    // A pick whose identity is not that account's verified one (another
    // contact's, or a key that changed since) sends nothing.
    await expect(
      inviteToEncryptedProject(ctx, 'proj_shared', EMAILS[BOB]!, 'viewer', {
        contact: {
          userId: BOB,
          identityKeyHash: toHex(carol.account.list.identityKeyHash)
        }
      })
    ).rejects.toMatchObject({ code: 'not-verified' });
    await expect(
      inviteToEncryptedProject(ctx, 'proj_shared', EMAILS[BOB]!, 'viewer', {
        contact: { userId: STRANGER, identityKeyHash: bobIdentity }
      })
    ).rejects.toMatchObject({ code: 'not-verified' });
    expect(() => signed(1)).toThrow();
  });
});

// --- Migration 0037 ----------------------------------------------------------

/** Statements that name the contacts table, other than the probe. */
function namedContacts(statements: string[]): string[] {
  return statements.filter(
    (sql) =>
      sql.includes('e2ee_contact_entries') && !/FROM sqlite_master/.test(sql)
  );
}

/**
 * ADR-024, verified pins: a device approved by another device receives the
 * newest contacts head inside the authenticated approval exchange, so it
 * cannot be handed an older list; a device enrolled with only a passkey or
 * the recovery key treats every pin as seen until another of the user's
 * devices confirms the head, or the user re-verifies the contact.
 */
describe('contacts heads in device approval', () => {
  /**
   * Alice verified Bob and then stopped trusting him: an older list (entry
   * 0 alone) would revive the verification.
   */
  async function aliceUntrustedBob() {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    await person(srv, BOB);
    share(srv);
    let book = await loadContacts(alice.contacts, alice.account);
    expect(book.listConfirmed).toBe(true);
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    book = await untrustContact(
      alice.contacts,
      alice.account,
      book,
      BOB,
      alice.recovery.secret
    );
    expect(book.list?.pin.sequence).toBe(1);
    return { srv, alice };
  }

  /** Alice verified Bob; he stays verified. */
  async function aliceVerifiedBob() {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    const bob = await person(srv, BOB);
    share(srv);
    const book = await loadContacts(alice.contacts, alice.account);
    await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    return { srv, alice, bob };
  }

  /** The server's contacts answers, cut to the first `keep` entries. */
  function olderContacts(srv: Server, user: string, keep: number) {
    const real = fetcher(srv, user);
    return async (path: string, init: RequestInit = {}) => {
      const response = await real(path, init);
      if (path !== '/api/e2ee/contacts' || (init.method ?? 'GET') !== 'GET') {
        return response;
      }
      const body = await json<E2eeContactsResponse>(response);
      return new Response(
        JSON.stringify({ ...body, entries: body.entries.slice(0, keep) }),
        { status: response.status, headers: response.headers }
      );
    };
  }

  /** A second browser of `user`, with its own device keys and pins. */
  function browser(
    srv: Server,
    user: string,
    contactsFetch = fetcher(srv, user)
  ) {
    const pins = memoryContactPins();
    const keys: E2eeContext = { ...keysFor(srv, user), contactPins: pins };
    const contacts: ContactsContext = {
      keys,
      api: createContactsApi(contactsFetch),
      pins
    };
    return { keys, pins, contacts };
  }

  /** `approver` approves a fresh `phone` by the scan form, read-only. */
  async function approve(
    approver: Person,
    phone: E2eeContext,
    approverKeys: E2eeContext = approver.keys
  ): Promise<void> {
    const request = await requestApproval(phone, null, 'Phone');
    if (request.step !== 'waiting') throw new Error('Expected a request');
    await approveAs(
      approverKeys,
      ready(await loadEncryption(approver.keys)),
      await approver.keys.api.getApproval(request.approval.id),
      { kind: 'scan', code: request.scanCode },
      null
    );
    expect((await advanceApprovalAsNewDevice(phone)).step).toBe('done');
  }

  it('pins the approver’s contacts head, so an older signed list is refused', async () => {
    const { srv, alice } = await aliceUntrustedBob();
    // The server shows the freshly approved phone only entry 0, where Bob
    // is still verified: validly signed, but older than the approver's.
    const phone = browser(srv, ALICE, olderContacts(srv, ALICE, 1));
    await approve(alice, phone.keys);
    expect(await phone.pins.readList(ALICE)).toMatchObject({
      sequence: 1,
      confirmed: true
    });
    const account = ready(await loadEncryption(phone.keys));
    expect(account.deviceStatus).toBe('approved');
    await expect(loadContacts(phone.contacts, account)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ContactsError && error.code === 'fork'
    );
    // Nothing moved: the honest list is still accepted, confirmed.
    const honest: ContactsContext = {
      ...phone.contacts,
      api: createContactsApi(fetcher(srv, ALICE))
    };
    const book = await loadContacts(honest, account);
    expect(book.listConfirmed).toBe(true);
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'untrusted'
    );
  });

  it('shows contacts verified elsewhere as seen on a recovery-key device until another device confirms', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const fresh = await loadEncryption(phone.keys);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(fresh),
        alice.recovery.secret,
        'Phone'
      )
    );
    expect(account.deviceStatus).toBe('certified');
    let book = await loadContacts(phone.contacts, account);
    expect(book.listConfirmed).toBe(false);
    expect(book.list?.contacts.get(BOB)?.status).toBe('verified');
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe('seen');
    const seenBob = await inspectContact(phone.contacts, book, BOB);
    expect(seenBob.status).toBe('seen');
    expect(verifiedEncryptionKey(seenBob)).toBeNull();

    // Another device confirms the head: the certified phone asks the
    // laptop through the approval exchange, which needs no recovery key.
    const request = await requestApproval(phone.keys, account, 'Phone');
    if (request.step !== 'waiting') throw new Error('Expected a request');
    await approveAs(
      alice.keys,
      ready(await loadEncryption(alice.keys)),
      await alice.keys.api.getApproval(request.approval.id),
      { kind: 'scan', code: request.scanCode },
      null
    );
    expect((await advanceApprovalAsNewDevice(phone.keys)).step).toBe('done');
    const after = ready(await loadEncryption(phone.keys));
    expect(after.deviceStatus).toBe('certified');
    book = await loadContacts(phone.contacts, after);
    expect(book.listConfirmed).toBe(true);
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'verified'
    );
    const verifiedBob = await inspectContact(phone.contacts, book, BOB);
    expect(verifiedEncryptionKey(verifiedBob)).toEqual(
      verifiedBob.list!.head.encryptionKey
    );
  });

  it('reports a same-sequence contacts conflict without completing approval (#936 review)', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    // The phone has seen a different chain at the same sequence as the
    // laptop's head. Confirming must expose that conflict and keep the pin.
    const head = (await alice.pins.readList(ALICE))!;
    const fork = { ...head, entryHash: 'e'.repeat(64), confirmed: false };
    expect(await phone.pins.advanceList(ALICE, fork)).toBe(true);
    const request = await requestApproval(phone.keys, account, 'Phone');
    if (request.step !== 'waiting') throw new Error('Expected a request');
    await approveAs(
      alice.keys,
      ready(await loadEncryption(alice.keys)),
      await alice.keys.api.getApproval(request.approval.id),
      { kind: 'scan', code: request.scanCode },
      null
    );
    const cancel = vi.spyOn(phone.keys.api, 'cancelApproval');
    await expect(
      advanceApprovalAsNewDevice(phone.keys).then((result) => result.step)
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof EncryptionFlowError &&
        error.code === 'grant-invalid' &&
        error.message.includes('conflicting contacts lists')
    );
    expect(await phone.pins.readList(ALICE)).toEqual(fork);
    expect((await phone.keys.store.loadDevice(ALICE))?.approval?.id).toBe(
      request.approval.id
    );
    expect(cancel).not.toHaveBeenCalled();
    expect((await phone.keys.api.getApproval(request.approval.id)).state).toBe(
      'completed'
    );
    // Retrying cannot silently turn the conflict into success.
    await expect(
      advanceApprovalAsNewDevice(phone.keys).then((result) => result.step)
    ).rejects.toMatchObject({
      code: 'grant-invalid'
    });
  });

  it('never rolls the pin back to an older approval head (#936 review)', async () => {
    // The laptop's pin stays at entry 0 (Bob verified): it never reloads.
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    // The unconfirmed phone signs an untrust at entry 1.
    let book = await loadContacts(phone.contacts, account);
    book = await untrustContact(
      phone.contacts,
      account,
      book,
      BOB,
      alice.recovery.secret
    );
    expect(book.list?.pin.sequence).toBe(1);
    expect(book.listConfirmed).toBe(false);

    // It asks the stale laptop to confirm: the grant names entry 0.
    const request = await requestApproval(phone.keys, account, 'Phone');
    if (request.step !== 'waiting') throw new Error('Expected a request');
    await approveAs(
      alice.keys,
      ready(await loadEncryption(alice.keys)),
      await alice.keys.api.getApproval(request.approval.id),
      { kind: 'scan', code: request.scanCode },
      null
    );
    expect((await advanceApprovalAsNewDevice(phone.keys)).step).toBe('done');
    const pinned = await phone.pins.readList(ALICE);
    expect(pinned).toMatchObject({ sequence: 1, confirmed: false });
    expect(pinned?.pendingApproval).toMatchObject({
      sequence: 0,
      confirmed: true
    });

    // A server serving only through entry 0 would revive Bob: refused.
    const after = ready(await loadEncryption(phone.keys));
    const older: ContactsContext = {
      ...phone.contacts,
      api: createContactsApi(olderContacts(srv, ALICE, 1))
    };
    await expect(loadContacts(older, after)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ContactsError && error.code === 'fork'
    );
    expect(await phone.pins.readList(ALICE)).toMatchObject({ sequence: 1 });
    // The honest list holds the laptop's entry 0 under entry 1: confirmed,
    // and Bob stays untrusted.
    book = await loadContacts(phone.contacts, after);
    expect(book.listConfirmed).toBe(true);
    expect(await phone.pins.readList(ALICE)).toEqual({
      identityKeyHash: pinned!.identityKeyHash,
      sequence: 1,
      entryHash: pinned!.entryHash,
      confirmed: true
    });
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'untrusted'
    );
  });

  it('keeps a confirmed pin when an unconfirmed approver on a longer fork confirms (#936 review)', async () => {
    type Row = Record<string, string | number>;
    const entriesOf = (srv: Server): Row[] =>
      srv.db
        .prepare(
          'SELECT * FROM e2ee_contact_entries WHERE user_id = ? ORDER BY sequence'
        )
        .all(ALICE) as Row[];
    const serve = (srv: Server, rows: Row[]) => {
      srv.db
        .prepare('DELETE FROM e2ee_contact_entries WHERE user_id = ?')
        .run(ALICE);
      for (const row of rows) {
        const columns = Object.keys(row);
        srv.db
          .prepare(
            `INSERT INTO e2ee_contact_entries (${columns.join(', ')})
             VALUES (${columns.map(() => '?').join(', ')})`
          )
          .run(...columns.map((column) => row[column]!));
      }
    };
    // The laptop, confirmed since setup, verified Bob (0) and untrusted
    // him (1): its pin is confirmed at entry 1.
    const { srv, alice } = await aliceUntrustedBob();
    const honest = entriesOf(srv);
    expect(await alice.pins.readList(ALICE)).toMatchObject({
      sequence: 1,
      confirmed: true
    });
    // Pins name entry hashes; the rows' hashes are of the sealed records.
    const honestHead = (await alice.pins.readList(ALICE))!.entryHash;

    // A recovery-key phone is shown a fork: entry 0, then its own entries
    // 1' (Bob untrusted) and 2' (Bob verified again).
    serve(srv, honest.slice(0, 1));
    const phone = browser(srv, ALICE);
    const phoneAccount = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    let forkBook = await loadContacts(phone.contacts, phoneAccount);
    forkBook = await untrustContact(
      phone.contacts,
      phoneAccount,
      forkBook,
      BOB,
      alice.recovery.secret
    );
    forkBook = await verifyContact(
      phone.contacts,
      phoneAccount,
      forkBook,
      await inspectContact(phone.contacts, forkBook, BOB),
      alice.recovery.secret
    );
    expect(forkBook.list?.pin.sequence).toBe(2);
    expect(forkBook.listConfirmed).toBe(false);
    const fork = entriesOf(srv);
    expect(fork[1]!.entry_hash).not.toBe(honest[1]!.entry_hash);
    serve(srv, honest);

    // The laptop asks the phone to confirm: the grant names entry 2'.
    const laptopAccount = ready(await loadEncryption(alice.keys));
    const request = await requestApproval(alice.keys, laptopAccount, 'Laptop');
    if (request.step !== 'waiting') throw new Error('Expected a request');
    await approveAs(
      phone.keys,
      ready(await loadEncryption(phone.keys)),
      await phone.keys.api.getApproval(request.approval.id),
      { kind: 'scan', code: request.scanCode },
      null
    );
    expect((await advanceApprovalAsNewDevice(alice.keys)).step).toBe('done');
    // The laptop's pin did not move to the fork.
    expect(await alice.pins.readList(ALICE)).toMatchObject({
      sequence: 1,
      entryHash: honestHead,
      confirmed: true,
      pendingApproval: {
        sequence: 2,
        entryHash: toHex(forkBook.list!.entries[2]!.hash),
        confirmed: false
      }
    });

    // The server now serves the fork, hiding the untrust: refused.
    serve(srv, fork);
    const after = ready(await loadEncryption(alice.keys));
    await expect(loadContacts(alice.contacts, after)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ContactsError && error.code === 'fork'
    );
    // The known newer head is an ancestry obligation even when its approver
    // was unconfirmed. Retain both heads and report the fork; no old prefix
    // is usable until all authenticated evidence can be reconciled.
    serve(srv, honest);
    await expect(loadContacts(alice.contacts, after)).rejects.toMatchObject({
      code: 'fork'
    });
    expect(await alice.pins.readList(ALICE)).toMatchObject({
      sequence: 1,
      confirmed: true
    });
  });

  it('refuses a list whose entry differs from an older approval head', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    const book = await loadContacts(phone.contacts, account);
    await untrustContact(
      phone.contacts,
      account,
      book,
      BOB,
      alice.recovery.secret
    );
    // An approver on a fork vouches for a different entry 0.
    const stored = (await phone.pins.readList(ALICE))!;
    expect(
      await phone.pins.advanceList(
        ALICE,
        {
          identityKeyHash: stored.identityKeyHash,
          sequence: 0,
          entryHash: 'e'.repeat(64),
          confirmed: true
        },
        { fromApproval: true }
      )
    ).toBe(true);
    await expect(loadContacts(phone.contacts, account)).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ContactsError && error.code === 'fork'
    );
    expect((await phone.pins.readList(ALICE))?.confirmed).toBe(false);
  });

  it.each(['existing-prefix', 'fresh'] as const)(
    'does not trust a withheld prefix after an empty-head approval (%s recipient)',
    async (timing) => {
      const srv = serverWith();
      const approver = await person(srv, ALICE);
      await person(srv, BOB);
      share(srv);
      const writer = browser(srv, ALICE);
      const writerAccount = ready(
        await enrollWithRecoveryKey(
          writer.keys,
          ready(await loadEncryption(writer.keys)),
          approver.recovery.secret,
          'Writer'
        )
      );
      let book = await loadContacts(writer.contacts, writerAccount);
      book = await verifyContact(
        writer.contacts,
        writerAccount,
        book,
        await inspectContact(writer.contacts, book, BOB),
        approver.recovery.secret
      );
      await untrustContact(
        writer.contacts,
        writerAccount,
        book,
        BOB,
        approver.recovery.secret
      );
      expect((await approver.pins.readList(ALICE))?.sequence).toBe(-1);
      const phone = browser(srv, ALICE, olderContacts(srv, ALICE, 1));
      const account = ready(
        await enrollWithRecoveryKey(
          phone.keys,
          ready(await loadEncryption(phone.keys)),
          approver.recovery.secret,
          'Phone'
        )
      );
      if (timing === 'existing-prefix') {
        const beforeBook = await loadContacts(phone.contacts, account);
        expect(
          verifiedEncryptionKey(
            await inspectContact(phone.contacts, beforeBook, BOB)
          )
        ).toBeNull();
      }
      const before = await phone.pins.readList(ALICE);
      if (timing === 'existing-prefix')
        expect(before).toMatchObject({ sequence: 0, confirmed: false });
      else expect(before).toBeNull();
      const request = await requestApproval(phone.keys, account, 'Phone');
      if (request.step !== 'waiting') throw new Error('Expected request');
      await approveAs(
        approver.keys,
        ready(await loadEncryption(approver.keys)),
        await approver.keys.api.getApproval(request.approval.id),
        { kind: 'scan', code: request.scanCode },
        null
      );
      if (timing === 'existing-prefix')
        for (let attempt = 0; attempt < 2; attempt++) {
          const result = await advanceApprovalAsNewDevice(phone.keys).then(
            () => 'unexpected-success',
            (error: unknown) =>
              error instanceof EncryptionFlowError
                ? error.code
                : 'unexpected-error'
          );
          expect(result).toBe('grant-invalid');
          expect(await phone.pins.readList(ALICE)).toEqual(before);
          expect((await phone.keys.store.loadDevice(ALICE))?.approval?.id).toBe(
            request.approval.id
          );
          expect(
            (await phone.keys.api.getApproval(request.approval.id)).grant
          ).not.toBeNull();
        }
      else {
        expect((await advanceApprovalAsNewDevice(phone.keys)).step).toBe(
          'done'
        );
        expect(await phone.pins.readList(ALICE)).toMatchObject({
          sequence: -1,
          confirmed: false
        });
      }
      const after = await loadContacts(
        phone.contacts,
        ready(await loadEncryption(phone.keys))
      );
      expect(after.listConfirmed).toBe(false);
      expect(
        verifiedEncryptionKey(await inspectContact(phone.contacts, after, BOB))
      ).toBeNull();
    }
  );

  it('reports a local comparison superseded by another contact-pin advance', async () => {
    const { srv, alice, bob } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    const book = await loadContacts(phone.contacts, account);
    const compared = await inspectContact(phone.contacts, book, BOB);
    const secondBob = keysFor(srv, BOB);
    await enrollWithRecoveryKey(
      secondBob,
      ready(await loadEncryption(secondBob)),
      bob.recovery.secret,
      'Second Bob device'
    );
    const advance = phone.pins.advanceContact.bind(phone.pins);
    const context = {
      ...phone.contacts,
      pins: {
        ...phone.pins,
        advanceContact: async (
          ...args: Parameters<ContactPinStore['advanceContact']>
        ) => {
          await inspectContact(phone.contacts, book, BOB);
          return advance(...args);
        }
      }
    };
    await expect(
      verifyContact(context, account, book, compared, alice.recovery.secret)
    ).rejects.toMatchObject({ code: 'fork' });
    const current = await inspectContact(phone.contacts, book, BOB);
    expect(current.list!.pin.sequence).toBeGreaterThan(
      compared.list!.pin.sequence
    );
    expect(current.status).toBe('seen');
    const retried = await verifyContact(
      phone.contacts,
      account,
      book,
      current,
      alice.recovery.secret
    );
    expect(
      retried.contacts.find((contact) => contact.userId === BOB)?.standing
    ).toBe('verified');
  });

  it.each(['during-directory', 'during-pin-write'] as const)(
    'does not persist a replacement identity from a stale contacts book %s',
    async (timing) => {
      const { srv, alice, bob } = await aliceVerifiedBob();
      const phone = browser(srv, ALICE);
      const account = ready(
        await enrollWithRecoveryKey(
          phone.keys,
          ready(await loadEncryption(phone.keys)),
          alice.recovery.secret,
          'Phone'
        )
      );
      const book = await loadContacts(phone.contacts, account);
      await inspectContact(phone.contacts, book, BOB);
      const before = await phone.pins.readContact(ALICE, BOB);
      const honestResponse = await phone.contacts.api.deviceList(BOB);
      const replacement = await generateRecoveryKey();
      await replaceRecoveryKey(
        bob.keys,
        bob.account,
        replacement.secret,
        bob.recovery.secret
      );
      await untrustContact(
        alice.contacts,
        alice.account,
        await loadContacts(alice.contacts, alice.account),
        BOB,
        alice.recovery.secret
      );
      const head = (await alice.pins.readList(ALICE))!;
      const approve = async () =>
        phone.pins.advanceList(ALICE, head, { fromApproval: true });
      const advance = phone.pins.advanceContact.bind(phone.pins);
      const context = {
        ...phone.contacts,
        api: {
          ...phone.contacts.api,
          deviceList: async (userId: string) => {
            const response = await phone.contacts.api.deviceList(userId);
            if (timing === 'during-directory') await approve();
            return response;
          }
        },
        pins: {
          ...phone.pins,
          advanceContact: async (
            ...args: Parameters<ContactPinStore['advanceContact']>
          ) => {
            if (timing === 'during-pin-write') await approve();
            return advance(...args);
          }
        }
      };
      await expect(inspectContact(context, book, BOB)).rejects.toMatchObject({
        code: 'fork'
      });
      expect(await phone.pins.readContact(ALICE, BOB)).toEqual(before);
      const current = await loadContacts(
        phone.contacts,
        ready(await loadEncryption(phone.keys))
      );
      const honest = {
        ...phone.contacts,
        api: { ...phone.contacts.api, deviceList: async () => honestResponse }
      };
      await expect(inspectContact(honest, current, BOB)).resolves.toMatchObject(
        { status: 'seen', keyChanged: false }
      );
    }
  );

  it('does not approve another device with a head older than unresolved approval evidence', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    await loadContacts(phone.contacts, account);
    await untrustContact(
      alice.contacts,
      alice.account,
      await loadContacts(alice.contacts, alice.account),
      BOB,
      alice.recovery.secret
    );
    const head = (await alice.pins.readList(ALICE))!;
    await phone.pins.advanceList(ALICE, head, { fromApproval: true });
    const third = browser(srv, ALICE);
    const request = await requestApproval(third.keys, null, 'Third');
    if (request.step !== 'waiting') throw new Error('Expected request');
    const approveThird = async () =>
      approveAs(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        await phone.keys.api.getApproval(request.approval.id),
        { kind: 'scan', code: request.scanCode },
        null
      );
    await expect(approveThird()).rejects.toMatchObject({
      code: 'grant-invalid'
    });
    expect((await phone.pins.readList(ALICE))?.pendingApproval?.entryHash).toBe(
      head.entryHash
    );
    expect(
      (await third.keys.api.getApproval(request.approval.id)).grant
    ).toBeNull();
    await loadContacts(phone.contacts, ready(await loadEncryption(phone.keys)));
    await approveThird();
    expect((await advanceApprovalAsNewDevice(third.keys)).step).toBe('done');
    const older = {
      ...third.contacts,
      api: createContactsApi(olderContacts(srv, ALICE, 1))
    };
    await expect(
      loadContacts(older, ready(await loadEncryption(third.keys)))
    ).rejects.toMatchObject({ code: 'fork' });
  });

  it('refuses an empty response when an empty anchor has a newer approved head', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    // The browser previously saw no contacts under this identity.
    await phone.pins.advanceList(ALICE, {
      identityKeyHash: toHex(account.list.identityKeyHash),
      sequence: -1,
      entryHash: '0'.repeat(64),
      confirmed: false
    });
    const head = (await alice.pins.readList(ALICE))!;
    await phone.pins.advanceList(ALICE, head, { fromApproval: true });
    const before = await phone.pins.readList(ALICE);
    const empty = {
      ...phone.contacts,
      api: createContactsApi(olderContacts(srv, ALICE, 0))
    };
    await expect(loadContacts(empty, account)).rejects.toMatchObject({
      code: 'fork'
    });
    expect(await phone.pins.readList(ALICE)).toEqual(before);
    expect((await loadContacts(phone.contacts, account)).listConfirmed).toBe(
      true
    );
  });

  it.each(['before', 'during-inspection'] as const)(
    'refuses a prefix and cached local verification after a newer approval arrives %s',
    async (timing) => {
      const { srv, alice } = await aliceVerifiedBob();
      const phone = browser(srv, ALICE);
      const account = ready(
        await enrollWithRecoveryKey(
          phone.keys,
          ready(await loadEncryption(phone.keys)),
          alice.recovery.secret,
          'Phone'
        )
      );
      let book = await loadContacts(phone.contacts, account);
      book = await verifyContact(
        phone.contacts,
        account,
        book,
        await inspectContact(phone.contacts, book, BOB),
        alice.recovery.secret
      );
      expect(
        verifiedEncryptionKey(await inspectContact(phone.contacts, book, BOB))
      ).not.toBeNull();
      await untrustContact(
        alice.contacts,
        alice.account,
        await loadContacts(alice.contacts, alice.account),
        BOB,
        alice.recovery.secret
      );
      const head = (await alice.pins.readList(ALICE))!;
      const approve = async () => {
        expect(
          await phone.pins.advanceList(ALICE, head, { fromApproval: true })
        ).toBe(true);
      };
      if (timing === 'before') await approve();
      const context =
        timing === 'before'
          ? phone.contacts
          : {
              ...phone.contacts,
              api: {
                ...phone.contacts.api,
                deviceList: async (userId: string) => {
                  const response = await phone.contacts.api.deviceList(userId);
                  await approve();
                  return response;
                }
              }
            };
      await expect(inspectContact(context, book, BOB)).rejects.toMatchObject({
        code: 'fork'
      });
      const older = {
        ...phone.contacts,
        api: createContactsApi(olderContacts(srv, ALICE, 1))
      };
      await expect(loadContacts(older, account)).rejects.toMatchObject({
        code: 'fork'
      });
      expect((await phone.pins.readList(ALICE))?.pendingApproval).toMatchObject(
        { sequence: head.sequence, entryHash: head.entryHash }
      );
      const honest = await loadContacts(phone.contacts, account);
      expect(honest.listConfirmed).toBe(true);
      expect(
        honest.contacts.find((contact) => contact.userId === BOB)?.standing
      ).toBe('untrusted');
      expect(
        verifiedEncryptionKey(await inspectContact(phone.contacts, honest, BOB))
      ).toBeNull();
    }
  );

  it.each(['matching', 'forked'] as const)(
    'refuses a concurrently replaced %s main anchor before carrying confirmation forward',
    async (kind) => {
      const { srv, alice } = await aliceVerifiedBob();
      const phone = browser(srv, ALICE);
      const account = ready(
        await enrollWithRecoveryKey(
          phone.keys,
          ready(await loadEncryption(phone.keys)),
          alice.recovery.secret,
          'Phone'
        )
      );
      await loadContacts(phone.contacts, account);
      const anchor = (await phone.pins.readList(ALICE))!;
      let book = await untrustContact(
        alice.contacts,
        alice.account,
        await loadContacts(alice.contacts, alice.account),
        BOB,
        alice.recovery.secret
      );
      const intermediate = (await alice.pins.readList(ALICE))!;
      book = await verifyContact(
        alice.contacts,
        alice.account,
        book,
        await inspectContact(alice.contacts, book, BOB),
        alice.recovery.secret
      );
      expect(book.list?.pin.sequence).toBe(2);
      const concurrent = {
        ...intermediate,
        entryHash:
          kind === 'matching' ? intermediate.entryHash : 'e'.repeat(64),
        confirmed: true
      };
      const advance = phone.pins.advanceList.bind(phone.pins);
      const context = {
        ...phone.contacts,
        pins: {
          ...phone.pins,
          advanceList: async (
            ...args: Parameters<ContactPinStore['advanceList']>
          ) => {
            expect(await phone.pins.readList(ALICE)).toEqual(anchor);
            await advance(ALICE, concurrent);
            return advance(...args);
          }
        }
      };
      await expect(loadContacts(context, account)).rejects.toMatchObject({
        code: 'fork'
      });
      expect(await phone.pins.readList(ALICE)).toEqual(concurrent);
      if (kind === 'forked') {
        await expect(
          loadContacts(phone.contacts, account)
        ).rejects.toMatchObject({ code: 'fork' });
        expect(await phone.pins.readList(ALICE)).toEqual(concurrent);
      } else {
        const retry = await loadContacts(phone.contacts, account);
        expect(retry.listConfirmed).toBe(true);
        expect((await phone.pins.readList(ALICE))?.sequence).toBe(2);
      }
    }
  );

  it.each(['matching', 'forked'] as const)(
    'retains a concurrently added %s approval head until checked',
    async (kind) => {
      const { srv, alice } = await aliceVerifiedBob();
      const phone = browser(srv, ALICE);
      const account = ready(
        await enrollWithRecoveryKey(
          phone.keys,
          ready(await loadEncryption(phone.keys)),
          alice.recovery.secret,
          'Phone'
        )
      );
      await loadContacts(phone.contacts, account);
      const anchor = (await phone.pins.readList(ALICE))!;
      await untrustContact(
        alice.contacts,
        alice.account,
        await loadContacts(alice.contacts, alice.account),
        BOB,
        alice.recovery.secret
      );
      const head = (await alice.pins.readList(ALICE))!;
      const approval = {
        sequence: head.sequence,
        entryHash: kind === 'matching' ? head.entryHash : 'e'.repeat(64),
        confirmed: true
      };
      const advance = phone.pins.advanceList.bind(phone.pins);
      const context = {
        ...phone.contacts,
        pins: {
          ...phone.pins,
          advanceList: async (
            ...args: Parameters<ContactPinStore['advanceList']>
          ) => {
            await advance(
              ALICE,
              { ...anchor, ...approval },
              { fromApproval: true }
            );
            return advance(...args);
          }
        }
      };
      await expect(loadContacts(context, account)).rejects.toBeInstanceOf(
        ContactsError
      );
      expect(await phone.pins.readList(ALICE)).toEqual({
        ...anchor,
        pendingApproval: approval
      });
      if (kind === 'forked') {
        await expect(
          loadContacts(phone.contacts, account)
        ).rejects.toMatchObject({ code: 'fork' });
        expect((await phone.pins.readList(ALICE))?.pendingApproval).toEqual(
          approval
        );
      } else {
        const book = await loadContacts(phone.contacts, account);
        expect(book.listConfirmed).toBe(true);
        expect(await phone.pins.readList(ALICE)).toEqual({
          ...head,
          confirmed: true
        });
      }
    }
  );

  it('counts a contact verified again on an unconfirmed device', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    const account = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    let book = await loadContacts(phone.contacts, account);
    const seenBob = await inspectContact(phone.contacts, book, BOB);
    expect(seenBob.status).toBe('seen');
    // The user compares codes with Bob again here.
    book = await verifyContact(
      phone.contacts,
      account,
      book,
      seenBob,
      alice.recovery.secret
    );
    expect(book.listConfirmed).toBe(false);
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'verified'
    );
    expect((await inspectContact(phone.contacts, book, BOB)).status).toBe(
      'verified'
    );
  });

  it('still approves with an older build’s version 1 grant, leaving contacts unconfirmed', async () => {
    const { srv, alice } = await aliceVerifiedBob();
    const phone = browser(srv, ALICE);
    // The laptop runs an older build: its grant has no contacts head.
    const complete = alice.keys.api.completeApproval;
    const olderBuild: E2eeContext = {
      ...alice.keys,
      api: {
        ...alice.keys.api,
        completeApproval: async (id, body) => {
          const decoded = decodeDeviceApprovalGrant(
            fromBase64Url(body.grant.statement)
          );
          expect(decoded.contacts).toMatchObject({ confirmed: true });
          const { contacts: _dropped, ...v1 } = decoded;
          const device = (await alice.keys.store.loadDevice(ALICE))!;
          const grant = await signDeviceApprovalGrant(
            device.signing.privateKey,
            v1
          );
          expect(grant.statement[3]).toBe(1);
          return complete(id, {
            ...body,
            grant: {
              statement: toBase64Url(grant.statement),
              signature: toBase64Url(grant.signature)
            }
          });
        }
      }
    };
    await approve(alice, phone.keys, olderBuild);
    expect(await phone.pins.readList(ALICE)).toBeNull();
    const account = ready(await loadEncryption(phone.keys));
    expect([account.deviceStatus, account.unlocked]).toEqual([
      'approved',
      true
    ]);
    const book = await loadContacts(phone.contacts, account);
    expect(book.listConfirmed).toBe(false);
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe('seen');
  });
});

/**
 * Merging deploys to the live beta, which applies migrations. If 0037 fails
 * or is delayed (here: every migration this branch has, through the latest
 * present before it), the key routes, device lists and erasure must not
 * notice; only the contacts list answers 503.
 */
describe('without migration 0037', () => {
  it('keeps key routes, device lists and erasure working; contacts answer 503', async () => {
    const srv = serverWith(databaseBefore(37));
    const alice = await person(srv, ALICE);
    await person(srv, BOB);
    share(srv);
    for (const [method, body] of [
      ['GET', undefined],
      ['POST', { generation: 1, entry: 'AAAA', signature: 'AAAA' }]
    ] as const) {
      const response = await srv.call(method, '/api/e2ee/contacts', {
        user: ALICE,
        ...(body ? { body } : {})
      });
      expect(response.status, method).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'E2EE_UNAVAILABLE' });
    }
    expect(
      (
        await srv.call('GET', `/api/e2ee/users/${BOB}/device-list`, {
          user: ALICE
        })
      ).status
    ).toBe(200);
    expect(
      (await srv.call('GET', '/api/e2ee/account', { user: ALICE })).status
    ).toBe(200);
    await expect(loadContacts(alice.contacts, alice.account)).rejects.toSatisfy(
      (error: unknown) => error instanceof E2eeApiError && error.status === 503
    );
    for (const [user, scope, confirmation] of [
      [ALICE, 'profile', 'DELETE CLOUD PROFILE'],
      [BOB, 'all', 'DELETE ALL CLOUD DATA']
    ] as const) {
      expect(
        (
          await srv.call('POST', '/api/account/delete-data', {
            user,
            body: { scope, confirmation }
          })
        ).status
      ).toBe(200);
    }
    expect(namedContacts(srv.statements)).toEqual([]);
  });

  it('notices the migration once it lands, without a redeploy', async () => {
    const db = databaseBefore(37);
    const srv = serverWith(db);
    await person(srv, ALICE);
    expect(
      (await srv.call('GET', '/api/e2ee/contacts', { user: ALICE })).status
    ).toBe(503);
    db.exec(
      readFileSync(
        new URL(
          '../apps/web/migrations/0037_e2ee_contacts.sql',
          import.meta.url
        ),
        'utf8'
      )
    );
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    expect(
      (await srv.call('GET', '/api/e2ee/contacts', { user: ALICE })).status
    ).toBe(200);
  });
});

describe('erasure', () => {
  it('deletes the contacts list with the profile and leaves other lists alone', async () => {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    const bob = await person(srv, BOB);
    share(srv);
    srv.db
      .prepare(
        `INSERT INTO projects
           (id, user_id, name, document_json, updated_at, storage_format)
         VALUES ('proj_encrypted', ?, 'Encrypted', '{}',
                 '2026-10-24T00:00:00.000Z', 2)`
      )
      .run(ALICE);
    srv.db
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES ('proj_encrypted', ?, 'editor', ?, 1, 1)`
      )
      .run(BOB, ALICE);
    for (const [me, other] of [
      [alice, BOB],
      [bob, ALICE]
    ] as const) {
      const book = await loadContacts(me.contacts, me.account);
      await verifyContact(
        me.contacts,
        me.account,
        book,
        await inspectContact(me.contacts, book, other),
        me.recovery.secret
      );
    }
    expect(
      (
        await srv.call('GET', `/api/e2ee/users/${ALICE}/device-list`, {
          user: CAROL
        })
      ).status
    ).toBe(200);
    expect(
      (
        await srv.call('POST', '/api/account/delete-data', {
          user: ALICE,
          body: {
            scope: 'profile',
            confirmation: 'DELETE CLOUD PROFILE',
            acknowledgedEncryptedProjectCount: 1
          }
        })
      ).status
    ).toBe(200);
    expect(
      srv.db
        .prepare('SELECT user_id FROM e2ee_contact_entries ORDER BY user_id')
        .all()
    ).toEqual([{ user_id: BOB }]);
    expect(
      srv.db
        .prepare(
          `SELECT id, storage_format FROM projects
           WHERE id = 'proj_encrypted'`
        )
        .all()
    ).toEqual([{ id: 'proj_encrypted', storage_format: 2 }]);
    expect(
      srv.db
        .prepare(
          `SELECT project_id, user_id FROM project_members
           ORDER BY project_id, user_id`
        )
        .all()
    ).toEqual([{ project_id: 'proj_encrypted', user_id: BOB }]);
    // Bob remains related through the encrypted project and sees that Alice's
    // keys are gone; his otherwise untouched contacts list grants no access
    // by itself. Carol had only the plaintext membership, so her lookup is
    // refused after that membership is retired.
    expect(
      await json(
        await srv.call('GET', `/api/e2ee/users/${ALICE}/device-list`, {
          user: BOB
        })
      )
    ).toEqual({ userId: ALICE, identity: null });
    const lookup = await srv.call(
      'GET',
      `/api/e2ee/users/${ALICE}/device-list`,
      { user: CAROL }
    );
    expect(lookup.status).toBe(404);
    expect(await json(lookup)).toMatchObject({
      code: 'E2EE_CONTACT_NOT_FOUND'
    });
  });

  it('starts a new list when the identity is replaced', async () => {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    await person(srv, BOB);
    share(srv);
    let book = await loadContacts(alice.contacts, alice.account);
    await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    alice.account = ready(
      await replaceRecoveryKey(
        alice.keys,
        alice.account,
        (await generateRecoveryKey()).secret,
        alice.recovery.secret
      )
    );
    book = await loadContacts(alice.contacts, alice.account);
    expect(book.generation).toBe(2);
    expect(book.list).toBeNull();
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe('seen');
  });
});

describe('sealed contacts lists (ADR-024 amendment 2026-11-14)', () => {
  /** Another browser of `user`, with its own device keys and pins. */
  function otherBrowser(srv: Server, user: string) {
    const pins = memoryContactPins();
    const keys: E2eeContext = { ...keysFor(srv, user), contactPins: pins };
    const contacts: ContactsContext = {
      keys,
      api: createContactsApi(fetcher(srv, user)),
      pins
    };
    return { keys, pins, contacts };
  }

  const rowsOf = (srv: Server, user = ALICE) =>
    srv.db
      .prepare(
        `SELECT generation, sequence, entry, entry_hash FROM e2ee_contact_entries
         WHERE user_id = ? ORDER BY generation, sequence`
      )
      .all(user) as {
      generation: number;
      sequence: number;
      entry: string;
      entry_hash: string;
    }[];

  const keySequencesOf = (srv: Server) =>
    rowsOf(srv).map(
      (row) =>
        readSealedContactsHeader(fromBase64Url(row.entry)).accountKeySequence
    );

  /**
   * Alice's list as an older build stored it: Bob verified in a plaintext,
   * identity-signed entry the server can read.
   */
  async function plaintextList() {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    await person(srv, BOB);
    await person(srv, CAROL);
    share(srv);
    const empty = await loadContacts(alice.contacts, alice.account);
    const bob = await inspectContact(alice.contacts, empty, BOB);
    const entry = nextContactsEntry(null, ALICE, {
      issuedAt: 1,
      action: 'verify',
      contactUserId: BOB,
      identityKeyHash: bob.list!.identityKeyHash,
      deviceListHead: {
        sequence: bob.list!.pin.sequence,
        entryHash: bob.list!.headHash
      }
    });
    const signed = await withIdentityKey(
      alice.keys,
      alice.account,
      alice.recovery.secret,
      (identity) => signContactsEntry(identity, entry)
    );
    srv.db
      .prepare(
        `INSERT INTO e2ee_contact_entries
           (user_id, generation, sequence, entry, signature, entry_hash, created_at)
         VALUES (?, ?, 0, ?, ?, ?, '2026-11-01T00:00:00.000Z')`
      )
      .run(
        ALICE,
        alice.account.generation,
        toBase64Url(signed.entry),
        toBase64Url(signed.signature),
        toHex(await contactsEntryHash(signed.entry))
      );
    return { srv, alice, signed };
  }

  it('reseals a plaintext list with the same entries, so every pin stays valid', async () => {
    const { srv, alice, signed } = await plaintextList();
    let book = await loadContacts(alice.contacts, alice.account);
    expect(book.list?.sealed).toBeNull();
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'verified'
    );
    const plaintextPin = await alice.pins.readList(ALICE);
    // A second browser pinned the plaintext head before the reseal.
    const tablet = otherBrowser(srv, ALICE);
    const tabletAccount = ready(
      await enrollWithRecoveryKey(
        tablet.keys,
        ready(await loadEncryption(tablet.keys)),
        alice.recovery.secret,
        'Tablet'
      )
    );
    await loadContacts(tablet.contacts, tabletAccount);
    const tabletPin = await tablet.pins.readList(ALICE);
    expect(tabletPin).toMatchObject({ sequence: 0 });

    // The server refuses to grow the plaintext list.
    const post = await srv.call('POST', '/api/e2ee/contacts', {
      user: ALICE,
      body: {
        generation: alice.account.generation,
        entry: toBase64Url(signed.entry),
        signature: toBase64Url(signed.signature)
      }
    });
    expect(await json(post)).toMatchObject({
      code: 'E2EE_CONTACTS_SEALED_REQUIRED'
    });

    // Verifying Carol reseals entry 0 and appends entry 1, both sealed.
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, CAROL),
      alice.recovery.secret
    );
    expect(book.list?.sealed).toMatchObject({ sequence: 1 });
    const rows = rowsOf(srv);
    expect(rows.map((row) => row.sequence)).toEqual([0, 1]);
    for (const row of rows) {
      const bytes = fromBase64Url(row.entry);
      expect(isSealedContactsRecord(bytes)).toBe(true);
      expect(new TextDecoder('latin1').decode(bytes)).not.toMatch(
        /user_bob|user_carol/
      );
      expect(row.entry_hash).toBe(toHex(await sealedContactsRecordHash(bytes)));
    }
    // The entry inside is the plaintext one, so the old pin is an ancestor.
    expect(toHex(book.list!.entries[0]!.hash)).toBe(plaintextPin!.entryHash);
    expect(book.contacts.find((c) => c.userId === BOB)?.standing).toBe(
      'verified'
    );
    const tabletBook = await loadContacts(tablet.contacts, tabletAccount);
    expect(tabletBook.list?.pin.sequence).toBe(1);
    expect(tabletBook.list?.contacts.get(BOB)?.status).toBe('verified');
    expect(tabletBook.list?.contacts.get(CAROL)?.status).toBe('verified');
  });

  it('seals an unchanged list on request, and the reseal route accepts only that', async () => {
    const { srv, alice } = await plaintextList();
    const book = await loadContacts(alice.contacts, alice.account);
    const put = (body: Record<string, unknown>) =>
      srv.call('PUT', '/api/e2ee/contacts', { user: ALICE, body });
    const resealed = await withIdentityKey(
      alice.keys,
      alice.account,
      alice.recovery.secret,
      (identity) =>
        sealContactsEntries(identity, new Uint8Array(32).fill(9), {
          userId: ALICE,
          accountKeySequence: accountKeySequence(alice.account.list),
          previous: null,
          entries: book.list!.entries.map(({ entry }) => entry)
        })
    );
    const records = resealed.map((record) => ({
      entry: toBase64Url(record.entry),
      signature: toBase64Url(record.signature)
    }));
    const base = {
      generation: alice.account.generation,
      replaces: toHex(book.list!.headHash),
      entries: records
    };
    // Another head, another length, or not sealed: nothing is replaced.
    for (const [body, code] of [
      [{ ...base, replaces: '0'.repeat(64) }, 'E2EE_CONTACTS_CONFLICT'],
      [
        { ...base, entries: [...records, ...records] },
        'E2EE_CONTACTS_CONFLICT'
      ],
      [
        {
          ...base,
          entries: [{ ...records[0]!, entry: rowsOf(srv)[0]!.entry }]
        },
        'E2EE_CONTACTS_SEALED_REQUIRED'
      ]
    ] as const) {
      const response = await put(body);
      expect(response.status, code).toBeGreaterThanOrEqual(400);
      expect(await json(response)).toMatchObject({ code });
    }
    expect(isSealedContactsRecord(fromBase64Url(rowsOf(srv)[0]!.entry))).toBe(
      false
    );
    // The browser seals it without changing it.
    const sealedBook = await sealContactsList(
      alice.contacts,
      alice.account,
      book,
      alice.recovery.secret
    );
    expect(sealedBook.list?.sealed).toMatchObject({ sequence: 0 });
    expect(sealedBook.list?.pin).toEqual(book.list?.pin);
    expect(rowsOf(srv)).toHaveLength(1);
    expect(isSealedContactsRecord(fromBase64Url(rowsOf(srv)[0]!.entry))).toBe(
      true
    );
    // Once sealed, a reseal is a conflict and changes nothing.
    const again = await put(base);
    expect(await json(again)).toMatchObject({ code: 'E2EE_CONTACTS_CONFLICT' });
    expect(rowsOf(srv)[0]!.entry_hash).toBe(
      toHex(
        await sealedContactsRecordHash(fromBase64Url(rowsOf(srv)[0]!.entry))
      )
    );
  });

  it('takes a reseal of the longest list through the router, and nothing larger', async () => {
    // #1522 review: the whole list goes in one PUT, which outgrew the 512 KiB
    // every other encrypted route takes at about 720 entries.
    const { srv, alice } = await plaintextList();
    // The longest list is hybrid signed throughout, as a reseal after the
    // account's PQ floor is (ADR-024 stage b).
    const record = {
      entry: toBase64Url(new Uint8Array(SEALED_CONTACTS_RECORD_BYTES.next)),
      signature: toBase64Url(new Uint8Array(1 + 64 + 3309))
    };
    const body = (count: number) => ({
      generation: alice.account.generation,
      replaces: '0'.repeat(64),
      entries: Array.from({ length: count }, () => record)
    });
    const longest = body(MAX_CONTACTS_ENTRIES);
    expect(JSON.stringify(longest).length).toBeGreaterThan(512 * 1024);
    const read = await srv.call('PUT', '/api/e2ee/contacts', {
      user: ALICE,
      body: longest
    });
    // Read and checked: these placeholder records are refused on their
    // content, not on the size of the request.
    const answer = await json<{ code: string }>(read);
    expect(answer.code).not.toBe('E2EE_REQUEST_TOO_LARGE');
    expect(read.status).not.toBe(413);
    const oversized = await srv.call('PUT', '/api/e2ee/contacts', {
      user: ALICE,
      body: { ...longest, padding: 'x'.repeat(1024 * 1024) }
    });
    expect(oversized.status).toBe(413);
    // An append is still held to the ordinary limit.
    const append = await srv.call('POST', '/api/e2ee/contacts', {
      user: ALICE,
      body: { ...longest, entry: record.entry, signature: record.signature }
    });
    expect(append.status).toBe(413);
  });

  it('deletes a replaced identity’s plaintext list at the first sealed write', async () => {
    const { srv, alice } = await plaintextList();
    const oldGeneration = alice.account.generation;
    const replacement = await generateRecoveryKey();
    alice.account = ready(
      await replaceRecoveryKey(
        alice.keys,
        alice.account,
        replacement.secret,
        alice.recovery.secret
      )
    );
    expect(rowsOf(srv).map((row) => row.generation)).toEqual([oldGeneration]);
    const book = await loadContacts(alice.contacts, alice.account);
    expect(book.list).toBeNull();
    await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      replacement.secret
    );
    expect(
      rowsOf(srv).map((row) => [
        row.generation,
        isSealedContactsRecord(fromBase64Url(row.entry))
      ])
    ).toEqual([[alice.account.generation, true]]);
  });

  it('reads records sealed before an account-key rotation, and seals new ones under the new key', async () => {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    await person(srv, BOB);
    await person(srv, CAROL);
    share(srv);
    let book = await loadContacts(alice.contacts, alice.account);
    await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    const phone = otherBrowser(srv, ALICE);
    const phoneAccount = ready(
      await enrollWithRecoveryKey(
        phone.keys,
        ready(await loadEncryption(phone.keys)),
        alice.recovery.secret,
        'Phone'
      )
    );
    await loadContacts(phone.contacts, phoneAccount);
    const before = keySequencesOf(srv);
    // Removing the phone rotates the account key.
    alice.account = ready(
      await removeDevice(
        alice.keys,
        await refresh(alice),
        phoneAccount.device!.deviceId,
        alice.recovery.secret
      )
    );
    const rotated = accountKeySequence(alice.account.list);
    expect(rotated).toBeGreaterThan(before[0]!);
    // The record under the replaced key still opens, through the history.
    book = await loadContacts(alice.contacts, alice.account);
    expect(book.list?.contacts.get(BOB)?.status).toBe('verified');
    book = await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, CAROL),
      alice.recovery.secret
    );
    expect(keySequencesOf(srv)).toEqual([before[0], rotated]);
    expect(book.list?.contacts.get(CAROL)?.status).toBe('verified');
  });

  it('asks a locked device to unlock before reading a sealed list', async () => {
    const srv = serverWith();
    const alice = await person(srv, ALICE);
    await person(srv, BOB);
    share(srv);
    const book = await loadContacts(alice.contacts, alice.account);
    await verifyContact(
      alice.contacts,
      alice.account,
      book,
      await inspectContact(alice.contacts, book, BOB),
      alice.recovery.secret
    );
    const stranger = otherBrowser(srv, ALICE);
    const locked = ready(await loadEncryption(stranger.keys));
    expect(locked.unlocked).toBe(false);
    await expect(loadContacts(stranger.contacts, locked)).rejects.toMatchObject(
      { code: 'locked' }
    );
  });
});

// ADR-024 stage (b), open issue 1: the floor append lands only on the
// contacts list it names, and from the floor on the list is hybrid only.
describe('the contacts list at the post-quantum floor', () => {
  const SWITCHER = 'user_switcher';

  async function switching() {
    const srv = newServer([], undefined, {
      E2EE_PQ_SWITCH_ENABLED: 'true',
      E2EE_PQ_SWITCH_CANARY_EMAILS: '*'
    });
    const account = await seedClassicalAccount(srv.db, SWITCHER);
    await announceAll(srv, account);
    return { srv, account, chain: contactsChain() };
  }

  const floorOf = (srv: Server) =>
    readPqFloor(srv.env.DB as D1Database, SWITCHER, 1);

  const v4Rows = (srv: Server) =>
    (
      srv.db
        .prepare(
          `SELECT COUNT(*) AS n FROM e2ee_device_list_entries
           WHERE user_id = ? AND substr(entry, 1, 5) = 'T1pEB'`
        )
        .get(SWITCHER) as { n: number }
    ).n;

  it('a classical contacts append that lands between staging and the floor append makes the floor append conflict; the restaged floor names the new inner head, and a version 1 append after the floor is refused', async () => {
    const { srv, account, chain } = await switching();
    expect((await appendContact(srv, account, chain, 'classical')).status).toBe(
      201
    );
    // The switching browser stages the floor on the list it read...
    const staged = await pqAppendBody(
      account,
      await nextPqEntry(account, { floor: await floorFor(chain) }),
      { contactsRecordHash: toHex(chain.head!.recordHash) }
    );
    // ...and another device appends a classical record meanwhile.
    expect((await appendContact(srv, account, chain, 'classical')).status).toBe(
      201
    );
    const conflicted = await srv.call('POST', '/api/e2ee/device-list', {
      user: SWITCHER,
      body: staged.body
    });
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({
      code: 'E2EE_CONTACTS_CONFLICT'
    });
    expect(v4Rows(srv)).toBe(0);
    expect(await floorOf(srv)).toBeNull();

    // The restaged floor names the new inner head and lands.
    const fields = await floorFor(chain);
    expect(fields.contactsHead?.sequence).toBe(1);
    const restaged = await appendPq(
      srv,
      account,
      await nextPqEntry(account, { floor: fields }),
      { contactsRecordHash: toHex(chain.head!.recordHash) }
    );
    expect(restaged.status).toBe(200);
    expect(await floorOf(srv)).toEqual({
      sequence: 1,
      entryHash: toHex(await deviceListEntryHash(account.chain[1]!.entry)),
      contactsHead: {
        sequence: 1,
        entryHash: toHex(await innerHash(chain.entries[1]!))
      }
    });

    // A version 1 append after the floor is refused; a hybrid one lands.
    const classical = await appendContact(srv, account, chain, 'classical');
    expect(classical.status).toBe(400);
    expect(await classical.json()).toMatchObject({
      code: 'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    });
    expect(chain.entries).toHaveLength(2);
    expect((await appendContact(srv, account, chain, 'hybrid')).status).toBe(
      201
    );
    expect(chain.entries).toHaveLength(3);
  });

  it('refuses a floor that names the stored plaintext head row but signs another inner head at its sequence', async () => {
    const { srv, account, chain } = await switching();
    const plaintextHash = await seedPlaintextContact(srv.db, account, chain);
    // The row named is the stored head, but the floor signs another entry.
    const refused = await appendPq(
      srv,
      account,
      await nextPqEntry(account, {
        floor: {
          contactsHead: {
            sequence: 0,
            entryHash: new Uint8Array(32).fill(0x5a)
          },
          historicalWraps: []
        }
      }),
      { contactsRecordHash: plaintextHash }
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({
      code: 'E2EE_CONTACTS_INVALID'
    });
    expect(v4Rows(srv)).toBe(0);
    expect(await floorOf(srv)).toBeNull();
    // Signing the stored entry's own inner hash, it lands.
    const landed = await appendPq(
      srv,
      account,
      await nextPqEntry(account, { floor: await floorFor(chain) }),
      { contactsRecordHash: plaintextHash }
    );
    expect(landed.status).toBe(200);
    expect((await floorOf(srv))?.contactsHead).toEqual({
      sequence: 0,
      entryHash: plaintextHash
    });
  });

  it('makes the floor append conflict when a reseal lands between staging and the floor', async () => {
    const { srv, account, chain } = await switching();
    const plaintextHash = await seedPlaintextContact(srv.db, account, chain);
    const staged = await pqAppendBody(
      account,
      await nextPqEntry(account, { floor: await floorFor(chain) }),
      { contactsRecordHash: plaintextHash }
    );
    // Same count and inner head, but the head row is now a sealed record.
    const resealed = await srv.call('PUT', '/api/e2ee/contacts', {
      user: SWITCHER,
      body: await resealBody(account, chain, plaintextHash, 'classical')
    });
    expect(resealed.status).toBe(200);
    const conflicted = await srv.call('POST', '/api/e2ee/device-list', {
      user: SWITCHER,
      body: staged.body
    });
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({
      code: 'E2EE_CONTACTS_CONFLICT'
    });
    expect(await floorOf(srv)).toBeNull();
  });

  it('switches an account with no contacts list only while the list stays empty', async () => {
    const { srv, account, chain } = await switching();
    const fields = await floorFor(chain);
    expect(fields.contactsHead).toBeNull();
    const staged = await pqAppendBody(
      account,
      await nextPqEntry(account, { floor: fields })
    );
    // An empty list has no head record to name.
    const named = await srv.call('POST', '/api/e2ee/device-list', {
      user: SWITCHER,
      body: { ...staged.body, contactsRecordHash: 'ab'.repeat(32) }
    });
    expect(named.status).toBe(400);
    // A first record appended meanwhile makes the empty-list floor conflict.
    expect((await appendContact(srv, account, chain, 'classical')).status).toBe(
      201
    );
    const conflicted = await srv.call('POST', '/api/e2ee/device-list', {
      user: SWITCHER,
      body: staged.body
    });
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({
      code: 'E2EE_CONTACTS_CONFLICT'
    });
  });

  it('makes every record of a list empty at the floor hybrid', async () => {
    const { srv, account, chain } = await switching();
    const response = await appendPq(
      srv,
      account,
      await nextPqEntry(account, { floor: await floorFor(chain) })
    );
    expect(response.status).toBe(200);
    expect(await floorOf(srv)).toMatchObject({
      sequence: 1,
      contactsHead: null
    });
    const classical = await appendContact(srv, account, chain, 'classical');
    expect(classical.status).toBe(400);
    expect(await classical.json()).toMatchObject({
      code: 'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    });
    expect((await appendContact(srv, account, chain, 'hybrid')).status).toBe(
      201
    );
  });

  it('refuses a floor without the contacts head record, or naming the wrong one', async () => {
    const { srv, account, chain } = await switching();
    expect((await appendContact(srv, account, chain, 'classical')).status).toBe(
      201
    );
    const staged = await pqAppendBody(
      account,
      await nextPqEntry(account, { floor: await floorFor(chain) })
    );
    for (const [hash, status] of [
      [undefined, 400],
      ['AB'.repeat(32), 400],
      ['ab'.repeat(31), 400],
      ['ab'.repeat(32), 409]
    ] as const) {
      const response = await srv.call('POST', '/api/e2ee/device-list', {
        user: SWITCHER,
        body: { ...staged.body, contactsRecordHash: hash }
      });
      expect(response.status, String(hash)).toBe(status);
    }
    expect(await floorOf(srv)).toBeNull();
  });

  it('refuses a hybrid contacts record before the floor', async () => {
    const { srv, account, chain } = await switching();
    const response = await appendContact(srv, account, chain, 'hybrid');
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      code: 'E2EE_CONTACTS_INVALID'
    });
  });

  it('takes a post-floor reseal only when every record is hybrid signed', async () => {
    const { srv, account, chain } = await switching();
    const plaintextHash = await seedPlaintextContact(srv.db, account, chain);
    const floor = await appendPq(
      srv,
      account,
      await nextPqEntry(account, { floor: await floorFor(chain) }),
      { contactsRecordHash: plaintextHash }
    );
    expect(floor.status).toBe(200);
    // The library would read a classical record up to the floor head; the
    // write boundary takes none.
    const classical = await srv.call('PUT', '/api/e2ee/contacts', {
      user: SWITCHER,
      body: await resealBody(account, chain, plaintextHash, 'classical')
    });
    expect(classical.status).toBe(400);
    expect(await classical.json()).toMatchObject({
      code: 'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
    });
    const hybrid = await srv.call('PUT', '/api/e2ee/contacts', {
      user: SWITCHER,
      body: await resealBody(account, chain, plaintextHash, 'hybrid')
    });
    expect(hybrid.status).toBe(200);
  });
});
