/**
 * Encrypted document versions (ADR-024 Phase 4, slice 4-5): Node devices of
 * one owner run the real client modules (`encryptedProjectStore.ts`,
 * `projectGroups.ts`) with the in-process MLS engine against the real
 * Worker routes over SQLite, with every migration applied unless a case
 * says otherwise.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type Mock
} from 'vitest';
import { createSavedRevision } from '@openzcad/document-core';
import {
  EnvelopeKey,
  authorCutoffKey,
  encodeEncryptedDocumentBody,
  decodeKeyArchiveBody,
  encodeKeyArchiveBody,
  decryptProjectEnvelope,
  encryptProjectEnvelope,
  epochBinding,
  fromHex,
  fromBase64Url,
  parseEnvelope,
  signProjectEnvelope,
  signRevocationCutoffs,
  verifyRevocationCutoffs,
  shareLinkSetCommitment,
  toBase64Url,
  toHex,
  versionHash,
  wrapKey,
  unwrapKey,
  type ProjectEnvelopeHeaderInit,
  type ProjectEnvelopeHeader
} from '@openzcad/crypto';
import { encodeEnvelopePrefix } from '../packages/crypto/src/header';
import {
  E2EE_FRAME_CONTENT_TYPE,
  encodeE2eeFrame,
  MAX_PROJECT_REVISIONS,
  MAX_E2EE_FRAME_METADATA_BYTES,
  type E2eeVersionUpload,
  type ProjectDocument
} from '@openzcad/shared';
import { ApiError } from '../apps/web/src/lib/api';
import {
  E2EE_REVISION_UNRECOVERABLE_CODE,
  EncryptedProjectIntegrityError,
  EncryptedRevisionRecoveryError
} from '../apps/web/src/lib/e2ee/encryptedProjectStore';
import {
  epochAuthenticatorForEpoch,
  epochAuthority,
  commitProjectGroup,
  joinProjectGroup,
  projectKeyForEpoch
} from '../apps/web/src/lib/e2ee/projectGroups';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import {
  OTHER,
  OWNER,
  count,
  createEncrypted,
  databaseBefore,
  device,
  edited,
  initialDocument,
  largeDocument,
  makeAccount,
  newServer,
  reload,
  rows,
  type Account,
  type Device,
  type Server
} from './support/e2ee-documents';

let owner: Account;
let other: Account;

beforeAll(async () => {
  owner = await makeAccount(
    OWNER,
    ['owner_laptop', 'owner_desktop'],
    ['owner_tablet']
  );
  other = await makeAccount(OTHER, ['other_laptop']);
});

afterEach(() => {
  forgetAllProjectKeys();
  vi.useRealTimers();
});

const server = () => newServer([owner, other]);

async function integrityRefusal(
  promise: Promise<unknown>,
  reason: EncryptedProjectIntegrityError['reason']
) {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof EncryptedProjectIntegrityError &&
      error.reason === reason &&
      error.status === 503
  );
}

async function apiRefusal(
  promise: Promise<unknown>,
  status: number,
  code?: string
) {
  await expect(promise).rejects.toSatisfy(
    (error: unknown) =>
      error instanceof ApiError &&
      error.status === status &&
      (code === undefined || error.code === code)
  );
}

describe('a browser whose device id changed', () => {
  // Removed and enrolled again, or replaced after losing its keys: the same
  // browser storage, with MLS state its old device left, under a new id.
  async function changed(heldDevice: string) {
    const srv = server();
    const old = device(srv, owner, 'owner_laptop');
    const created = await createEncrypted(old);
    const projectId = created.document.projectId;
    const again = device(srv, owner, 'owner_desktop', {
      mls: old.mls,
      pins: old.pins,
      authority: old.groups.authorityStore,
      isCurrentDevice: async (ref) => ref.deviceId === heldDevice
    });
    const save = async (name: string) => {
      const loaded = await again.store.loadProject(projectId);
      return again.store.saveProjectDocument({
        projectId,
        expectedVersion: loaded.version,
        document: edited(loaded, name)
      });
    };
    return { srv, old, again, projectId, save };
  }

  it('joins again, saves, and keeps working after a reload', async () => {
    const { srv, old, again, projectId, save } = await changed('owner_desktop');
    await save('Saved by the new device');
    const stored = await old.mls.loadSession(OWNER, projectId);
    expect(stored?.deviceId).toBe('owner_desktop');
    forgetAllProjectKeys();
    const reloaded = reload(srv, again);
    const loaded = await reloaded.store.loadProject(projectId);
    expect(loaded.name).toBe('Saved by the new device');
    await reloaded.store.saveProjectDocument({
      projectId,
      expectedVersion: loaded.version,
      document: edited(loaded, 'Saved after a reload')
    });
    // Another device follows the same history.
    forgetAllProjectKeys();
    const reader = device(srv, owner, 'owner_desktop');
    expect((await reader.store.loadProject(projectId)).name).toBe(
      'Saved after a reload'
    );
  });

  it('keeps the old state when the join fails, and joins on the retry', async () => {
    const { old, again, projectId, save } = await changed('owner_desktop');
    const before = await old.mls.loadSession(OWNER, projectId);
    again.before = async (path) => {
      if (path.includes('rejoin-psk')) throw new Error('Offline');
    };
    await expect(save('Not saved')).rejects.toThrow();
    expect(await old.mls.loadSession(OWNER, projectId)).toEqual(before);
    again.before = undefined;
    await save('Saved on the retry');
    expect((await old.mls.loadSession(OWNER, projectId))?.deviceId).toBe(
      'owner_desktop'
    );
  });

  it('refuses a stale tab acting as a device this browser no longer holds', async () => {
    const { old, projectId, save } = await changed('owner_laptop');
    const before = await old.mls.loadSession(OWNER, projectId);
    await expect(save('Not saved')).rejects.toThrow(
      'belongs to another device'
    );
    expect(await old.mls.loadSession(OWNER, projectId)).toEqual(before);
  });
});

describe('encrypted documents', () => {
  it('creates, reloads on another device, saves there and reads it back', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const requests: string[] = [];
    laptop.before = async (path) => {
      requests.push(path);
    };
    const created = await createEncrypted(laptop);
    const projectId = created.document.projectId;
    expect(requests.indexOf('/api/e2ee/projects')).toBeGreaterThanOrEqual(0);
    expect(
      requests.indexOf(`/api/e2ee/projects/${projectId}/mls/group-info`)
    ).toBeGreaterThan(requests.indexOf('/api/e2ee/projects'));
    expect(created.project).toMatchObject({
      projectId,
      name: 'Bracket',
      storageFormat: 2
    });
    // The account holds ciphertext only: no name, a fixed marker.
    expect(
      rows(
        srv,
        'SELECT name, document_json, storage_format, document_version FROM projects WHERE id = ?',
        projectId
      )
    ).toEqual([
      {
        name: '',
        document_json: 'e2ee-v1',
        storage_format: 2,
        document_version: created.document.version
      }
    ]);
    expect(count(srv, 'e2ee_project_versions', projectId)).toBe(1);
    expect(count(srv, 'e2ee_project_envelopes', projectId)).toBe(1);
    expect(count(srv, 'e2ee_project_groups', projectId)).toBe(1);
    const stored = JSON.stringify(
      rows(srv, 'SELECT * FROM e2ee_project_versions')
    );
    expect(stored).not.toContain('Bracket');

    // A second device reads it through the account-key wrap.
    const desktop = device(srv, owner, 'owner_desktop');
    const loaded = await desktop.store.loadProject(projectId);
    expect(loaded.name).toBe('Bracket');
    expect(loaded.version).toBe(created.document.version);

    // It saves there: it joins the group first (epoch 1) and writes under it.
    const next = edited(loaded, 'Bracket v2');
    const saved = await desktop.store.saveProjectDocument({
      projectId,
      expectedVersion: loaded.version,
      document: next
    });
    expect(saved.version).toBe(next.version);
    expect(
      rows(
        srv,
        'SELECT key_epoch FROM e2ee_project_versions WHERE project_id = ? ORDER BY document_version',
        projectId
      )
    ).toEqual([{ key_epoch: 0 }, { key_epoch: 1 }]);

    // The laptop, reloaded, verifies the log from its pin and opens it.
    const again = reload(srv, laptop);
    const reread = await again.store.loadProject(projectId);
    expect(reread).toMatchObject({ name: 'Bracket v2', version: next.version });
    expect(await again.pins.read(OWNER, projectId)).toMatchObject({
      documentVersion: next.version,
      keyEpoch: 1
    });
    // The project info followed the name.
    const listing = (await (await srv.call('GET', '/api/projects')).json()) as {
      projects: { projectId: string; name: string; storageFormat?: number }[];
      encryptedProjectInfo: Parameters<Device['store']['projectName']>[0][];
    };
    expect(
      listing.projects.find((p) => p.projectId === projectId)
    ).toMatchObject({
      storageFormat: 2,
      name: 'Encrypted project'
    });
    const info = listing.encryptedProjectInfo.find(
      (i) => i.projectId === projectId
    )!;
    expect(info.sequence).toBe(2);
    expect(await again.store.projectName(info)).toBe('Bracket v2');
  });
});

// --- Helpers ---------------------------------------------------------------

const FRAME = E2EE_FRAME_CONTENT_TYPE;

interface Hand {
  envelope: Uint8Array;
  hash: string;
  upload: E2eeVersionUpload;
}

/**
 * A version built by hand, the way a device (or a hostile one) could:
 * any header over any plaintext, signed by `signer`.
 */
async function handVersion(
  d: Device,
  projectId: string,
  init: Partial<ProjectEnvelopeHeaderInit> & {
    documentVersion: number;
    keyEpoch: number;
    previousVersionHash: Uint8Array | null;
  },
  options: {
    expectedVersion: number;
    document?: ProjectDocument;
    plaintext?: Uint8Array;
    signer?: string;
  }
): Promise<Hand> {
  const projectKey = await projectKeyForEpoch(
    d.groups,
    projectId,
    init.keyEpoch
  );
  const authenticator = await epochAuthenticatorForEpoch(
    d.groups,
    projectId,
    init.keyEpoch
  );
  const header: ProjectEnvelopeHeaderInit = {
    kind: 'document',
    projectId,
    epochBindingHash: await epochBinding(
      projectId,
      init.keyEpoch,
      authenticator
    ),
    schemaVersion: 1,
    ...(!init.kind || init.kind === 'document'
      ? { shareLinkSetHash: await shareLinkSetCommitment() }
      : {}),
    ...init
  };
  const plaintext =
    options.plaintext ??
    encodeEncryptedDocumentBody(
      {
        document: {
          ...(options.document as unknown as Record<string, unknown>),
          version: init.documentVersion
        },
        blobs: [],
        revisionVersionHashes: new Map()
      },
      header
    );
  const key = EnvelopeKey.generate();
  const envelope = await encryptProjectEnvelope(key, header, plaintext);
  const hash = toHex(await versionHash(envelope));
  const signerId = options.signer ?? d.deviceId!;
  return {
    envelope,
    hash,
    upload: {
      expectedVersion: options.expectedVersion,
      signature: toBase64Url(
        await signProjectEnvelope(
          d.account.devices.get(signerId)!.signing.privateKey,
          envelope
        )
      ),
      wrappedVersionKey: toBase64Url(
        await wrapKey(projectKey, key.bytes, {
          purpose: 'version-key',
          projectId,
          keyEpoch: init.keyEpoch,
          kind: header.kind,
          versionId: hash
        })
      ),
      signerDeviceId: signerId
    }
  };
}

function putVersion(
  srv: Server,
  projectId: string,
  hand: Pick<Hand, 'envelope' | 'upload'>,
  user = OWNER
) {
  return srv.call('PUT', `/api/e2ee/projects/${projectId}/document`, {
    user,
    raw: encodeE2eeFrame({ version: hand.upload }, hand.envelope),
    contentType: FRAME
  });
}

/** The account's rows as they stand, to put back later (a rollback). */
function snapshot(srv: Server, projectId: string) {
  const project = srv.db
    .prepare('SELECT document_version FROM projects WHERE id = ?')
    .get(projectId) as { document_version: number };
  const versions = rows<Record<string, unknown>>(
    srv,
    'SELECT * FROM e2ee_project_versions WHERE project_id = ?',
    projectId
  );
  return () => {
    srv.db.exec('DROP TRIGGER IF EXISTS e2ee_project_version_immutable');
    srv.db
      .prepare('DELETE FROM e2ee_project_versions WHERE project_id = ?')
      .run(projectId);
    for (const row of versions) {
      const columns = Object.keys(row);
      srv.db
        .prepare(
          `INSERT INTO e2ee_project_versions (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`
        )
        .run(...(Object.values(row) as (string | number | null)[]));
    }
    srv.db
      .prepare('UPDATE projects SET document_version = ? WHERE id = ?')
      .run(project.document_version, projectId);
  };
}

function headOf(srv: Server, projectId: string) {
  return rows<{ document_version: number; version_hash: string }>(
    srv,
    'SELECT document_version, version_hash FROM e2ee_project_versions WHERE project_id = ? ORDER BY document_version DESC LIMIT 1',
    projectId
  )[0]!;
}

function hashAt(srv: Server, projectId: string, version: number): string {
  return rows<{ version_hash: string }>(
    srv,
    'SELECT version_hash FROM e2ee_project_versions WHERE project_id = ? AND document_version = ?',
    projectId,
    version
  )[0]!.version_hash;
}

async function save(
  d: Device,
  document: ProjectDocument,
  expectedVersion: number
) {
  await d.store.saveProjectDocument({
    projectId: document.projectId,
    expectedVersion,
    document
  });
  return document;
}

// --- Version integrity ------------------------------------------------------

it('paginates large signed prefixes below the document frame metadata ceiling', async () => {
  const srv = server();
  const laptop = device(srv, owner, 'owner_laptop');
  const { document } = await createEncrypted(laptop);
  const projectId = document.projectId;
  const initial = await laptop.documents.loadDocument(projectId);
  const originalHeader = parseEnvelope(initial.envelope)
    .header as ProjectEnvelopeHeader;
  const columns = (
    srv.db.prepare("PRAGMA table_info('e2ee_project_versions')").all() as {
      name: string;
    }[]
  ).map((column) => column.name);
  const selected = columns
    .map((name) =>
      ['document_version', 'version_hash', 'prefix', 'signer_user_id'].includes(
        name
      )
        ? '?'
        : name
    )
    .join(', ');
  const insert = srv.db
    .prepare(`INSERT INTO e2ee_project_versions (${columns.join(', ')})
    SELECT ${selected} FROM e2ee_project_versions WHERE project_id = ? AND document_version = ?`);
  const blobIds = Array.from(
    { length: 4096 },
    (_, index) => `blob_${String(index).padStart(4, '0')}_${'x'.repeat(112)}`
  );
  // Storage framing is independent of signature verification. These log-only
  // fixtures use maximal legal blob-reference lists to exercise its byte cap.
  for (let index = 1; index <= 20; index++)
    insert.run(
      document.version + index,
      index.toString(16).padStart(64, '0'),
      toBase64Url(
        encodeEnvelopePrefix({
          ...originalHeader,
          documentVersion: document.version + index,
          blobIds
        })
      ),
      OTHER,
      projectId,
      document.version
    );
  srv.db
    .prepare('UPDATE projects SET document_version = ? WHERE id = ?')
    .run(document.version + 20, projectId);
  const loaded = await laptop.documents.loadDocument(projectId);
  expect(loaded.metadata.more).toBe(true);
  expect(encodeE2eeFrame(loaded.metadata).length).toBeLessThan(
    MAX_E2EE_FRAME_METADATA_BYTES
  );
  const log = [...loaded.metadata.log];
  let more = loaded.metadata.more;
  while (more) {
    const page = await laptop.documents.versions(
      projectId,
      log.at(-1)!.documentVersion
    );
    expect(page.log[0]!.versionHash).toBe(log.at(-1)!.versionHash);
    expect(page.log.length).toBeGreaterThan(1);
    expect(new TextEncoder().encode(JSON.stringify(page)).length).toBeLessThan(
      MAX_E2EE_FRAME_METADATA_BYTES
    );
    log.push(...page.log.slice(1));
    more = page.more;
  }
  expect(log).toHaveLength(21);
  expect(() => encodeE2eeFrame({ ...loaded.metadata, log })).toThrow(
    /metadata is too large/
  );
});

it('bounds a fresh-read baseline to the captured head while an owner save races', async () => {
  const srv = server();
  const laptop = device(srv, owner, 'owner_laptop');
  const { document } = await createEncrypted(laptop);
  const projectId = document.projectId;
  const next = await handVersion(
    laptop,
    projectId,
    {
      documentVersion: document.version + 1,
      keyEpoch: 0,
      previousVersionHash: fromHex(headOf(srv, projectId).version_hash)
    },
    { expectedVersion: document.version, document }
  );
  const push = srv.statements.push.bind(srv.statements);
  let raced = false;
  srv.statements.push = (...sql: string[]) => {
    if (
      sql.some((statement) =>
        statement.includes('SELECT MAX(v.document_version) AS version')
      )
    ) {
      srv.statements.push = push;
      raced = true;
      srv.db
        .prepare(
          `INSERT INTO e2ee_project_versions
        (project_id, document_version, version_hash, key_epoch, prefix, signature,
         signer_user_id, signer_device_id, envelope_inline, envelope_bytes, wrapped_version_key, created_at)
        VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, 'now')`
        )
        .run(
          projectId,
          document.version + 1,
          next.hash,
          toBase64Url(parseEnvelope(next.envelope).prefix),
          next.upload.signature,
          OWNER,
          next.upload.signerDeviceId,
          toBase64Url(next.envelope),
          next.envelope.length,
          next.upload.wrappedVersionKey
        );
      srv.db
        .prepare('UPDATE projects SET document_version = ? WHERE id = ?')
        .run(document.version + 1, projectId);
    }
    return push(...sql);
  };
  const loaded = await laptop.documents.loadDocument(projectId);
  expect(raced).toBe(true);
  expect(loaded.metadata.head.documentVersion).toBe(document.version);
  expect(loaded.metadata.log.at(-1)?.versionHash).toBe(
    loaded.metadata.head.versionHash
  );
});

it('opens a pinned history whose signed prefixes exceed one verifier byte window', async () => {
  const srv = server();
  const laptop = device(srv, owner, 'owner_laptop');
  const { document } = await createEncrypted(laptop);
  const projectId = document.projectId;
  const blobIds = Array.from(
    { length: 4096 },
    (_, index) => `blob_${String(index).padStart(4, '0')}_${'x'.repeat(112)}`
  );
  let previous = headOf(srv, projectId).version_hash;
  let prefixBytes = 0;
  // These retained, authentically signed log records no longer need bodies.
  // Only the final head is decrypted; its document has no imported assets.
  for (let index = 1; index <= 141; index++) {
    const hand = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: document.version + index,
        keyEpoch: 0,
        previousVersionHash: fromHex(previous),
        blobIds: index === 141 ? [] : blobIds
      },
      {
        expectedVersion: document.version + index - 1,
        document,
        ...(index === 141 ? {} : { plaintext: new Uint8Array() })
      }
    );
    const prefix = parseEnvelope(hand.envelope).prefix;
    prefixBytes += prefix.length;
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_versions
      (project_id, document_version, version_hash, key_epoch, prefix, signature,
       signer_user_id, signer_device_id, envelope_inline, envelope_bytes,
       wrapped_version_key, created_at)
      VALUES (?, ?, ?, 0, ?, ?, ?, 'owner_laptop', ?, ?, ?, '2026-10-24T00:00:00.000Z')`
      )
      .run(
        projectId,
        document.version + index,
        hand.hash,
        toBase64Url(prefix),
        hand.upload.signature,
        OWNER,
        index === 141 ? toBase64Url(hand.envelope) : null,
        hand.envelope.length,
        hand.upload.wrappedVersionKey
      );
    previous = hand.hash;
  }
  expect(prefixBytes).toBeGreaterThan(64 * 1024 * 1024);
  srv.db
    .prepare('UPDATE projects SET document_version = ? WHERE id = ?')
    .run(document.version + 141, projectId);
  const page = reload(srv, laptop);
  const loaded = await page.store.loadProject(projectId);
  expect(loaded.version).toBe(document.version + 141);
  expect((await page.pins.read(OWNER, projectId))?.headHash).toBe(previous);
}, 120_000);

describe('version integrity', () => {
  it.each(['head', 'intermediate'] as const)(
    'refuses a certified never-joined device in the %s despite its valid registry certification',
    async (position) => {
      const srv = server();
      const laptop = device(srv, owner, 'owner_laptop');
      const { document } = await createEncrypted(laptop);
      const projectId = document.projectId;
      const coldReader = device(srv, owner, null);
      await coldReader.store.loadProject(projectId);
      const outsider = device(srv, owner, 'owner_desktop');
      const ref = { userId: OWNER, deviceId: 'owner_desktop', projectId };
      await outsider.sessions.keyPackage(
        ref,
        owner.devices.get('owner_desktop')!,
        0
      );
      const leaf = (await outsider.sessions.leaf(ref))!;
      srv.db
        .prepare(
          `INSERT INTO e2ee_project_leaves
      (project_id,user_id,device_id,leaf_key,certification,created_at) VALUES (?,?,?,?,?,?)`
        )
        .run(
          projectId,
          OWNER,
          'owner_desktop',
          toBase64Url(leaf.signatureKey),
          toBase64Url(leaf.certification),
          new Date().toISOString()
        );
      const forged = await handVersion(
        outsider,
        projectId,
        {
          documentVersion: 2,
          keyEpoch: 0,
          previousVersionHash: fromHex(headOf(srv, projectId).version_hash)
        },
        { expectedVersion: 1, document: edited(document, 'Never joined') }
      );
      expect((await putVersion(srv, projectId, forged)).status).toBe(200);
      if (position === 'intermediate') {
        const later = await handVersion(
          laptop,
          projectId,
          {
            documentVersion: 3,
            keyEpoch: 0,
            previousVersionHash: fromHex(forged.hash)
          },
          {
            expectedVersion: 2,
            document: edited(document, 'Valid signer after invalid author')
          }
        );
        expect((await putVersion(srv, projectId, later)).status).toBe(200);
      }
      expect(coldReader.sessions.cachedSessions).toBe(0);
      await integrityRefusal(
        coldReader.store.loadProject(projectId),
        'authority'
      );
      expect(coldReader.sessions.cachedSessions).toBe(0);
    }
  );

  it('refuses an active certified device after its MLS leaf was removed', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const projectId = document.projectId;
    const desktop = device(srv, owner, 'owner_desktop');
    await joinProjectGroup(desktop.groups, projectId);
    const ref = { userId: OWNER, deviceId: 'owner_laptop', projectId };
    await joinProjectGroup(laptop.groups, projectId);
    const removed = (await laptop.sessions.status(ref)).members.find(
      (member) => member.deviceId === 'owner_desktop'
    )!;
    const state = await commitProjectGroup(laptop.groups, projectId, {
      remove: [removed.index]
    });
    expect(
      (
        await epochAuthority(laptop.groups, projectId, state.keyEpoch)
      ).members.some((member) => member.deviceId === 'owner_desktop')
    ).toBe(false);
    const forged = await handVersion(
      desktop,
      projectId,
      {
        documentVersion: 2,
        keyEpoch: state.keyEpoch,
        previousVersionHash: fromHex(headOf(srv, projectId).version_hash)
      },
      { expectedVersion: 1, document: edited(document, 'Removed leaf') }
    );
    expect((await putVersion(srv, projectId, forged)).status).toBe(200);
    await integrityRefusal(
      device(srv, owner, null).store.loadProject(projectId),
      'authority'
    );
  });

  it('refuses a correctly encrypted and signed archive with a substituted MLS tree', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const projectId = document.projectId;
    const shadow = device(srv, owner, 'owner_desktop');
    const ref = { userId: OWNER, deviceId: 'owner_desktop', projectId };
    const fake = await shadow.sessions.createGroup(
      ref,
      owner.devices.get('owner_desktop')!,
      { lists: [owner.list], certifications: [] }
    );
    const archived = (
      await laptop.groups.api.archives(projectId, { keyEpoch: 0 })
    ).archives[0]!;
    const projectKey = await projectKeyForEpoch(laptop.groups, projectId, 0);
    const context = {
      purpose: 'version-key' as const,
      projectId,
      keyEpoch: 0,
      kind: 'key-archive' as const,
      versionId: 'key-archive:0'
    };
    const oldKey = await unwrapKey(
      projectKey,
      fromBase64Url(archived.wrappedVersionKey),
      context
    );
    const opened = await decryptProjectEnvelope(
      oldKey,
      fromBase64Url(archived.envelope)
    );
    const body = decodeKeyArchiveBody(opened.plaintext, opened.header);
    const header = { ...opened.header };
    const replacement = EnvelopeKey.generate();
    const envelope = await encryptProjectEnvelope(
      replacement,
      header,
      encodeKeyArchiveBody({ ...body, epochRecord: fake.epochRecord! }, header)
    );
    const signer = owner.devices.get('owner_desktop')!;
    srv.db
      .prepare(
        `UPDATE e2ee_key_archives SET envelope=?,wrapped_version_key=?,signature=?,signer_device_id=? WHERE project_id=? AND key_epoch=0`
      )
      .run(
        toBase64Url(envelope),
        toBase64Url(await wrapKey(projectKey, replacement.bytes, context)),
        toBase64Url(
          await signProjectEnvelope(signer.signing.privateKey, envelope)
        ),
        signer.deviceId,
        projectId
      );
    await expect(
      epochAuthority(device(srv, owner, null).groups, projectId, 0)
    ).rejects.toMatchObject({ code: 'archive-invalid' });
  });

  it('refuses a rolled-back head and keeps its pin', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const v2 = await save(laptop, edited(v1, 'Two'), v1.version);
    const atV2 = snapshot(srv, projectId);
    const v3 = await save(laptop, edited(v2, 'Three'), v2.version);
    const pinned = await laptop.pins.read(OWNER, projectId);
    expect(pinned?.documentVersion).toBe(v3.version);

    // The account rolls back to version 2: a valid, signed, older head.
    atV2();
    const fresh = reload(srv, laptop);
    await integrityRefusal(fresh.store.loadProject(projectId), 'rollback');
    expect(await fresh.pins.read(OWNER, projectId)).toEqual(pinned);
    // A browser that never saw version 3 cannot tell (fork consistency).
    const stranger = device(srv, owner, 'owner_desktop');
    await expect(stranger.store.loadProject(projectId)).resolves.toMatchObject({
      name: 'Two'
    });
  });

  it('reports a forked log', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const atV1 = snapshot(srv, projectId);
    await save(laptop, edited(v1, 'Laptop'), v1.version);

    // The account forks: it shows the desktop version 1 and accepts its own
    // version 2 there, a different branch at the laptop's pinned number.
    atV1();
    const desktop = device(srv, owner, 'owner_desktop');
    const fork = await desktop.store.loadProject(projectId);
    const forked = await save(desktop, edited(fork, 'Desktop'), fork.version);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'fork'
    );
    // A forked history that runs past the pinned version is refused too.
    await save(desktop, edited(forked), forked.version);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'fork'
    );
  });

  it('refuses a head under an old epoch at the server and in the browser', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    // The desktop joins (epoch 1) and saves under it.
    const desktop = device(srv, owner, 'owner_desktop');
    const loaded = await desktop.store.loadProject(projectId);
    const v2 = await save(desktop, edited(loaded, 'Epoch one'), loaded.version);
    const head = headOf(srv, projectId);

    // The laptop, offline meanwhile, signs version 3 under epoch 0.
    const stale = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: v2.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      { expectedVersion: v2.version, document: v2 }
    );
    const refused = await putVersion(srv, projectId, stale);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'E2EE_EPOCH_STALE',
      keyEpoch: 1
    });
    expect(headOf(srv, projectId).version_hash).toBe(head.version_hash);

    // A server that stored it anyway: the browser that pinned epoch 1 refuses.
    await reload(srv, laptop).store.loadProject(projectId);
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_versions
           (project_id, document_version, version_hash, key_epoch, prefix, signature,
            signer_user_id, signer_device_id, envelope_inline, envelope_bytes,
            wrapped_version_key, created_at)
         VALUES (?, ?, ?, 0, ?, ?, ?, 'owner_laptop', ?, ?, ?, '2026-10-24T00:00:00.000Z')`
      )
      .run(
        projectId,
        v2.version + 1,
        stale.hash,
        toBase64Url(parseEnvelope(stale.envelope).prefix),
        stale.upload.signature,
        OWNER,
        toBase64Url(stale.envelope),
        stale.envelope.byteLength,
        stale.upload.wrappedVersionKey
      );
    srv.db
      .prepare('UPDATE projects SET document_version = ? WHERE id = ?')
      .run(v2.version + 1, projectId);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'epoch'
    );
  });

  it('reads a revision without moving the pin and refuses one outside the pinned history', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const named = await laptop.store.saveRevision({
      projectId,
      reason: '  Before the fillet  ',
      expectedVersion: v1.version,
      document: edited(v1, 'Named')
    });
    const revisionId = named.revisions.at(-1)!.revisionId;
    const later = await save(laptop, edited(named, 'Later'), named.version);
    const pin = await laptop.pins.read(OWNER, projectId);
    expect(pin?.documentVersion).toBe(later.version);

    const listed = await laptop.store.listRevisions(projectId);
    expect(listed.revisions).toEqual([
      expect.objectContaining({ revisionId, reason: 'Before the fillet' })
    ]);
    // On a reloaded page too: the pinned head's body proves the revision.
    const page = reload(srv, laptop);
    const opened = await page.store.loadRevision(projectId, revisionId);
    expect(opened).toMatchObject({ name: 'Named', version: named.version });
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
    // A save state the account no longer keeps reads as null.
    expect(await page.store.loadRevision(projectId, 'rev_missing')).toBeNull();

    // The account points the revision at version 1, whose body it fakes back.
    srv.db.exec('DROP TRIGGER e2ee_project_version_immutable');
    srv.db
      .prepare(
        `UPDATE e2ee_project_versions SET envelope_inline = (
           SELECT envelope_inline FROM e2ee_project_versions
           WHERE project_id = ? AND document_version = ?)
         WHERE project_id = ? AND document_version = ?`
      )
      .run(projectId, later.version, projectId, v1.version);
    srv.db
      .prepare(
        `UPDATE e2ee_project_revisions SET document_version = ?, version_hash = ?
         WHERE project_id = ? AND revision_id = ?`
      )
      .run(
        v1.version,
        hashAt(srv, projectId, v1.version),
        projectId,
        revisionId
      );
    await integrityRefusal(
      page.store.loadRevision(projectId, revisionId),
      'history'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('keeps a named save loadable after a reload and the next autosave', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const named = await laptop.store.saveRevision({
      projectId,
      reason: 'Before the change',
      expectedVersion: v1.version,
      document: v1
    });
    const revisionId = named.revisions.at(-1)!.revisionId;
    expect(named.checkpoints.at(-1)!.documentVersion).toBe(named.version);
    // Reloaded: the head is the named save, whose own body cannot name its
    // own hash in the signed revision map.
    const page = reload(srv, laptop);
    const head = await page.store.loadProject(projectId);
    expect(head.version).toBe(named.version);
    await save(page, edited(head, 'After the change'), head.version);
    // The autosave built on that head still names the save state.
    expect(
      (await page.store.loadRevision(projectId, revisionId))?.version
    ).toBe(named.version);
    // So does a browser that never saw the named save as the head.
    const desktop = device(srv, owner, 'owner_desktop');
    await desktop.store.loadProject(projectId);
    expect(
      (await desktop.store.loadRevision(projectId, revisionId))?.version
    ).toBe(named.version);
  });

  it.each([false, true])(
    'stamps a pre-minted save at its stored version after an intervening autosave: %s',
    async (advance) => {
      const srv = server();
      const laptop = device(srv, owner, 'owner_laptop');
      const { document: initial } = await createEncrypted(laptop);
      const first = await laptop.store.saveRevision({
        projectId: initial.projectId,
        reason: 'First point',
        expectedVersion: initial.version,
        document: initial
      });
      const captured = createSavedRevision(first, 'Captured point');
      const revisionId = captured.revisions.at(-1)!.revisionId;
      const current = advance
        ? await save(
            laptop,
            edited(first, 'Subsequent autosave'),
            first.version
          )
        : first;
      const named = await laptop.store.saveRevision({
        projectId: first.projectId,
        reason: 'Captured point',
        expectedVersion: current.version,
        savedRevisionId: revisionId,
        document: captured
      });
      expect(named.version).toBe(current.version + 1);
      expect(named.checkpoints.at(-1)!.documentVersion).toBe(named.version);
      expect(named.checkpoints.slice(0, -1)).toEqual(first.checkpoints);
      expect(captured.version).toBe(first.version);
      expect(captured.checkpoints.at(-1)!.documentVersion).toBe(first.version);
      const loaded = await reload(srv, laptop).store.loadRevision(
        first.projectId,
        revisionId
      );
      expect(loaded).toEqual(named);
    }
  );

  it('stamps a named save after share-link metadata advanced its accepted base', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: initial } = await createEncrypted(laptop);
    await laptop.store.writeShareLinks(initial.projectId, async () => ({
      grants: [],
      tombstones: []
    }));
    const linked = await laptop.store.loadProject(initial.projectId);
    expect(linked.version).toBe(initial.version + 1);
    const named = await laptop.store.saveRevision({
      projectId: initial.projectId,
      reason: 'After sharing metadata',
      expectedVersion: initial.version,
      document: initial
    });
    expect(named.version).toBe(linked.version + 1);
    expect(named.checkpoints.at(-1)!.documentVersion).toBe(named.version);
  });

  it('refuses a revoked author outside its cutoff', async () => {
    const account = await makeAccount('user_revoking', ['dev_a', 'dev_b']);
    const srv = newServer([account]);
    const a = device(srv, account, 'dev_a');
    const { document: v1 } = await createEncrypted(a);
    const projectId = v1.projectId;
    const b = device(srv, account, 'dev_b');
    const first = await b.store.loadProject(projectId);
    const v2 = await save(b, edited(first, 'B two'), first.version);
    const v2hash = headOf(srv, projectId).version_hash;
    const v3 = await save(b, edited(v2, 'B three'), v2.version);
    const v3hash = headOf(srv, projectId).version_hash;

    // A revocation cutoff attests the state the revoking browser accepted.
    await a.store.loadProject(projectId);

    await account.revoke(srv.db, 'dev_b');
    const entry = account.list.entries.at(-1)!;
    const revocation = await verifyRevocationCutoffs(
      await signRevocationCutoffs(account.identityPrivateKey, {
        userId: account.userId,
        generation: 1,
        entrySequence: entry.entry.sequence,
        entryHash: entry.hash,
        issuedAt: Date.now(),
        cutoffs: [
          {
            projectId,
            cutoffEpoch: 2,
            head: { documentVersion: v3.version, versionHash: fromHex(v3hash) }
          }
        ]
      }),
      account.list,
      { generation: 1 }
    );
    const cutoffAt = (version: number, hash: string) =>
      new Map([
        [
          authorCutoffKey(account.userId, 'dev_b'),
          { documentVersion: version, versionHash: fromHex(hash) }
        ]
      ]);
    // No cutoff recorded: refused.
    await integrityRefusal(
      device(srv, account, 'dev_a').store.loadProject(projectId),
      'author'
    );
    // A cutoff at version 2: the head, version 3, is outside it.
    await integrityRefusal(
      device(srv, account, 'dev_a', {
        cutoffs: cutoffAt(v2.version, v2hash)
      }).store.loadProject(projectId),
      'author'
    );
    // A cutoff at version 3 accepts it.
    const trusting = reload(srv, a, {
      cutoffs: cutoffAt(v3.version, v3hash),
      revocations: { verified: async () => [revocation] }
    });
    await expect(trusting.store.loadProject(projectId)).resolves.toMatchObject({
      name: 'B three'
    });
    // The revoked device can no longer write at all.
    const late = await handVersion(
      b,
      projectId,
      {
        documentVersion: v3.version + 1,
        keyEpoch: 1,
        previousVersionHash: fromHex(v3hash)
      },
      { expectedVersion: v3.version, document: v3 }
    );
    const refused = await putVersion(srv, projectId, late, account.userId);
    expect(refused.status).toBe(403);
    expect(await refused.json()).toMatchObject({
      code: 'E2EE_DEVICE_NOT_CERTIFIED'
    });
  });

  it('refuses a version whose signer’s device list changed while it was written', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    // The device list moves on (a removal, say) after the signer was checked
    // and before the version lands.
    const push = srv.statements.push.bind(srv.statements);
    srv.statements.push = (...sql: string[]) => {
      if (sql.some((s) => /^\s*UPDATE projects SET document_version/.test(s))) {
        srv.statements.push = push;
        srv.db
          .prepare(
            `INSERT INTO e2ee_device_list_entries
             SELECT user_id, generation, sequence + 1, entry, signature,
                    substr(entry_hash, 2) || '0', created_at
             FROM e2ee_device_list_entries WHERE user_id = ?
             ORDER BY sequence DESC LIMIT 1`
          )
          .run(OWNER);
      }
      return push(...sql);
    };
    await expect(
      save(laptop, edited(v1, 'Two'), v1.version)
    ).rejects.toMatchObject({ code: 'E2EE_DEVICE_LIST_CHANGED' });
    expect(headOf(srv, v1.projectId).document_version).toBe(v1.version);
  });

  it('warns a fresh browser that the head trails the account activity', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop', {
      now: () => Date.parse('2026-10-24T00:00:00.000Z')
    });
    const { document } = await createEncrypted(laptop);
    srv.db
      .prepare('UPDATE projects SET updated_at = ? WHERE id = ?')
      .run('2026-10-25T00:00:00.000Z', document.projectId);
    const fresh = device(srv, owner, 'owner_desktop');
    await fresh.store.loadProject(document.projectId);
    expect(fresh.warnings).toEqual([
      expect.objectContaining({
        kind: 'stale-head',
        projectId: document.projectId
      })
    ]);
    // A browser with a pin trusts its own history instead.
    const pinned = reload(srv, laptop);
    await pinned.store.loadProject(document.projectId);
    expect(pinned.warnings).toEqual([]);
  });
});

// --- Writes ----------------------------------------------------------------

describe('writes', () => {
  it('answers 409 to a stale autosave and keeps the newer head', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const desktop = device(srv, owner, 'owner_desktop');
    const stale = await desktop.store.loadProject(projectId);
    await save(laptop, edited(v1, 'Laptop wins'), v1.version);
    const head = headOf(srv, projectId);

    await expect(
      desktop.store.saveProjectDocument({
        projectId,
        expectedVersion: stale.version,
        document: edited(stale, 'Desktop late')
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 409 &&
        error.code === 'REVISION_CONFLICT' &&
        error.details?.currentVersion === head.document_version
    );
    expect(headOf(srv, projectId)).toEqual(head);
    // A write that names the head's version but builds on another head.
    const sibling = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: head.document_version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(hashAt(srv, projectId, v1.version))
      },
      { expectedVersion: head.document_version, document: v1 }
    );
    const response = await putVersion(srv, projectId, sibling);
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'E2EE_HEAD_MISMATCH' });
    expect(headOf(srv, projectId)).toEqual(head);
  });

  it('creates a project the Worker does not know yet, and retries a failed create cleanly', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const document = initialDocument('Retry');
    const projectId = document.projectId;
    const ref = { userId: OWNER, deviceId: 'owner_laptop', projectId };
    // The upload never reaches the Worker: the project, its group and its
    // first version are written together or not at all.
    laptop.before = async (path, init) => {
      if (path === '/api/e2ee/projects' && init.method === 'POST') {
        throw new TypeError('Failed to fetch');
      }
    };
    await expect(
      laptop.store.createProject({ name: 'Retry', initialDocument: document })
    ).rejects.toThrow();
    expect(count(srv, 'e2ee_project_groups', projectId)).toBe(0);
    // The group this device built for the failed create is gone, so the
    // retry builds a fresh one instead of tripping over the old state.
    expect(await laptop.sessions.leaf(ref)).toBeNull();

    laptop.before = undefined;
    const created = await laptop.store.createProject({
      name: 'Retry',
      initialDocument: document
    });
    expect(created.project).toMatchObject({ projectId, storageFormat: 2 });
    expect(count(srv, 'e2ee_project_groups', projectId)).toBe(1);
    const desktop = device(srv, owner, 'owner_desktop');
    expect((await desktop.store.loadProject(projectId)).name).toBe('Retry');
  });

  it('keeps the last good version through every refused write', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const v2 = await save(laptop, edited(v1, 'Good'), v1.version);
    const head = headOf(srv, projectId);
    const previousVersionHash = fromHex(head.version_hash);
    const next = { expectedVersion: v2.version, document: v2 };
    const good = {
      documentVersion: v2.version + 1,
      keyEpoch: 0,
      previousVersionHash
    };
    const refusals: [string, Promise<Response>, number, string?][] = [];
    const attempt = async (
      label: string,
      hand: Promise<Pick<Hand, 'envelope' | 'upload'>>,
      status: number,
      code?: string
    ) =>
      refusals.push([
        label,
        putVersion(srv, projectId, await hand),
        status,
        code
      ]);

    await attempt(
      'not moving forward',
      handVersion(
        laptop,
        projectId,
        { ...good, documentVersion: v2.version },
        next
      ),
      400
    );
    await attempt(
      'another project',
      handVersion(
        laptop,
        projectId,
        { ...good, projectId: 'proj_other' },
        next
      ),
      400
    );
    await attempt(
      'another kind',
      handVersion(
        laptop,
        projectId,
        { ...good, kind: 'measurements' },
        { ...next, plaintext: new TextEncoder().encode('{}') }
      ),
      400
    );
    // Slice 4-6: a version may name only committed blobs of its project.
    await attempt(
      'an unknown content blob',
      handVersion(
        laptop,
        projectId,
        { ...good, blobIds: ['a'.repeat(32)] },
        { ...next, plaintext: new TextEncoder().encode('{}') }
      ),
      409,
      'E2EE_BLOB_UNKNOWN'
    );
    await attempt(
      'a malformed blob id',
      handVersion(
        laptop,
        projectId,
        { ...good, blobIds: ['blob_1'] },
        { ...next, plaintext: new TextEncoder().encode('{}') }
      ),
      400
    );
    await attempt(
      'no previous version',
      handVersion(
        laptop,
        projectId,
        { ...good, previousVersionHash: null },
        next
      ),
      400
    );
    await attempt(
      'signed by another device than named',
      handVersion(laptop, projectId, good, { ...next }).then((hand) => ({
        ...hand,
        upload: { ...hand.upload, signerDeviceId: 'owner_desktop' }
      })),
      400,
      'E2EE_SIGNATURE_INVALID'
    );
    await attempt(
      'a read-only device',
      handVersion(laptop, projectId, good, { ...next, signer: 'owner_tablet' }),
      403,
      'E2EE_DEVICE_NOT_CERTIFIED'
    );
    await attempt(
      'a valid version, last',
      handVersion(laptop, projectId, good, next),
      200
    );
    for (const [label, pending, status, code] of refusals.slice(0, -1)) {
      const response = await pending;
      expect(response.status, label).toBe(status);
      if (code) expect(await response.json(), label).toMatchObject({ code });
      expect(headOf(srv, projectId), label).toEqual(head);
    }
    // Garbage bodies.
    for (const raw of [
      new Uint8Array([0, 0]),
      encodeE2eeFrame(
        { version: { expectedVersion: v2.version } },
        new Uint8Array(10)
      ),
      encodeE2eeFrame('nope', new Uint8Array(0))
    ]) {
      const response = await srv.call(
        'PUT',
        `/api/e2ee/projects/${projectId}/document`,
        {
          raw,
          contentType: FRAME
        }
      );
      expect(response.status).toBe(400);
    }
    expect(headOf(srv, projectId)).toEqual(head);
    // The valid one at the end of the list lands, and the browser opens it.
    const last = await refusals.at(-1)![1];
    expect(last.status).toBe(200);
    await expect(
      reload(srv, laptop).store.loadProject(projectId)
    ).resolves.toMatchObject({
      name: 'Good',
      version: v2.version + 1
    });
  });

  it('refuses a save over the storage quota and keeps the head', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = headOf(srv, projectId);
    srv.db
      .prepare(
        'UPDATE users SET project_storage_limit_bytes = 600 WHERE id = ?'
      )
      .run(OWNER);
    await apiRefusal(
      save(laptop, edited(v1, 'x'.repeat(150)), v1.version),
      413,
      'PROJECT_STORAGE_QUOTA'
    );
    expect(headOf(srv, projectId)).toEqual(head);
    srv.db
      .prepare(
        'UPDATE users SET project_storage_limit_bytes = 2147483648 WHERE id = ?'
      )
      .run(OWNER);
    await save(laptop, edited(v1, 'Fits'), v1.version);
  });

  it('refuses documents with imports, meshes or reference images before encrypting', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const imported = {
      ...edited(v1),
      nodes: {
        ...v1.nodes,
        imported: { kind: 'feature', featureKind: 'imported-step' }
      }
    } as unknown as ProjectDocument;
    const withImage = {
      ...edited(v1),
      referenceImages: { images: [{ imageId: 'img_1' }] }
    } as unknown as ProjectDocument;
    const puts = srv.statements.length;
    for (const document of [imported, withImage]) {
      await expect(
        laptop.store.saveProjectDocument({
          projectId: v1.projectId,
          expectedVersion: v1.version,
          document
        })
      ).rejects.toMatchObject({ name: 'UnstorableDocumentError' });
    }
    expect(
      srv.statements
        .slice(puts)
        .some((sql) => /INSERT INTO e2ee_project_versions/.test(sql))
    ).toBe(false);
  });

  it('lets a read-only device read but not write (decision D4)', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const tablet = device(srv, owner, null);
    const read = await tablet.store.loadProject(v1.projectId);
    expect(read.name).toBe('Bracket');
    await apiRefusal(
      save(tablet, edited(read), read.version),
      403,
      'E2EE_READ_ONLY_DEVICE'
    );
  });

  it('keeps bodies over the inline size in R2 and prunes replaced ones', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    // Random text does not compress: about 400 KiB of ciphertext.
    const noise = toBase64Url(crypto.getRandomValues(new Uint8Array(65_536)));
    const big = { ...edited(v1), name: 'Big' };
    (big as unknown as Record<string, unknown>).commandLog = Array.from(
      { length: 5 },
      (_, index) => ({
        kind: 'note',
        payload: { text: noise + index },
        replayVersion: 1,
        label: 'note'
      })
    );
    const saved = await save(laptop, big, v1.version);
    const keys = rows<{ envelope_key: string | null; envelope_bytes: number }>(
      srv,
      'SELECT envelope_key, envelope_bytes FROM e2ee_project_versions WHERE project_id = ? ORDER BY document_version',
      projectId
    );
    expect(keys.at(-1)!.envelope_key).toMatch(
      // The version hash, then this write attempt's nonce (migration 0055).
      new RegExp(`^e2ee/${projectId}/v/[0-9a-f]{64}\\.[0-9a-f-]{36}$`)
    );
    const key = keys.at(-1)!.envelope_key!;
    expect(srv.bucket.objects.has(key)).toBe(true);
    await expect(
      reload(srv, laptop).store.loadProject(projectId)
    ).resolves.toMatchObject({
      name: 'Big'
    });
    // The next autosave replaces it: the body leaves R2, the log row stays.
    await save(laptop, edited(v1, 'Small'), saved.version);
    expect(srv.bucket.objects.has(key)).toBe(false);
    expect(count(srv, 'e2ee_project_versions', projectId)).toBe(3);
  });

  it('never prunes a head another save committed while retention ran', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const columns = (
      srv.db.prepare(`PRAGMA table_info('e2ee_project_versions')`).all() as {
        name: string;
      }[]
    ).map((column) => column.name);
    const copied = columns
      .map((name) =>
        name === 'document_version'
          ? 'document_version + 1'
          : name === 'version_hash'
            ? `substr(version_hash, 2) || '0'`
            : name
      )
      .join(', ');
    // This save's retention reads its own head; another save commits the
    // next head before retention looks for bodies nothing retains.
    const push = srv.statements.push.bind(srv.statements);
    srv.statements.push = (...sql: string[]) => {
      if (
        sql.some((s) => s.includes('SELECT document_version, envelope_key'))
      ) {
        srv.statements.push = push;
        srv.db
          .prepare(
            `INSERT INTO e2ee_project_versions (${columns.join(', ')})
             SELECT ${copied} FROM e2ee_project_versions
             WHERE project_id = ? ORDER BY document_version DESC LIMIT 1`
          )
          .run(projectId);
        srv.db
          .prepare(
            'UPDATE projects SET document_version = document_version + 1 WHERE id = ?'
          )
          .run(projectId);
      }
      return push(...sql);
    };
    const v2 = await save(laptop, edited(v1, 'Two'), v1.version);
    const live = rows<{
      document_version: number;
      envelope_inline: string | null;
      envelope_key: string | null;
    }>(
      srv,
      `SELECT document_version, envelope_inline, envelope_key
       FROM e2ee_project_versions WHERE project_id = ?
       ORDER BY document_version DESC LIMIT 1`,
      projectId
    )[0]!;
    expect(live.document_version).toBe(v2.version + 1);
    expect(live.envelope_inline ?? live.envelope_key).not.toBeNull();
  });
});

// --- Access, retention, cleanup ---------------------------------------------

describe('access', () => {
  it('serves only the owner and members of a format-2 project with the flag on', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const projectId = document.projectId;
    const paths = [
      ['GET', `/api/e2ee/projects/${projectId}/document`],
      ['GET', `/api/e2ee/projects/${projectId}/versions?since=1`],
      ['GET', `/api/e2ee/projects/${projectId}/revisions`],
      ['GET', `/api/e2ee/projects/${projectId}/revisions/rev_1`],
      ['GET', `/api/e2ee/projects/${projectId}/info`]
    ] as const;
    for (const [method, path] of paths) {
      const own = await srv.call(method, path);
      expect(await own.json().catch(() => ({})), path).not.toMatchObject({
        code: 'PROJECT_NOT_FOUND'
      });
      const stranger = await srv.call(method, path, { user: OTHER });
      expect(stranger.status, path).toBe(404);
      expect(await stranger.json(), path).toMatchObject({
        code: 'PROJECT_NOT_FOUND'
      });
    }
    // A member reads (slice 5-2); a viewer's write is refused.
    srv.db
      .prepare(
        `INSERT INTO project_members
           (project_id, user_id, role, added_by_user_id, created_at, updated_at)
         VALUES (?, ?, 'viewer', ?, 1, 1)`
      )
      .run(projectId, OTHER, OWNER);
    expect((await srv.call('GET', paths[0][1], { user: OTHER })).status).toBe(
      200
    );
    const viewerWrite = await srv.call(
      'PUT',
      `/api/e2ee/projects/${projectId}/document`,
      {
        user: OTHER,
        raw: new Uint8Array(8),
        contentType: 'application/octet-stream'
      }
    );
    expect(viewerWrite.status).toBe(403);
    expect(await viewerWrite.json()).toMatchObject({
      code: 'E2EE_PROJECT_READ_ONLY'
    });
    // Plaintext projects are not served here, and plaintext routes keep
    // refusing this one.
    const created = await srv.call('POST', '/api/projects', {
      body: { name: 'Plain', initialDocument: initialDocument('Plain') }
    });
    const plain = ((await created.json()) as { document: ProjectDocument })
      .document.projectId;
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${plain}/document`)).status
    ).toBe(409);
    const refused = await srv.call('GET', `/api/projects/${projectId}`);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'PROJECT_FORMAT_UNSUPPORTED'
    });
    // Plaintext writes keep refusing it too.
    expect(
      (
        await srv.call('PUT', `/api/projects/${projectId}/document`, {
          body: { projectId, expectedVersion: 1, document }
        })
      ).status
    ).toBe(409);
    // Unknown routes and methods.
    expect(
      (await srv.call('DELETE', `/api/e2ee/projects/${projectId}/document`))
        .status
    ).toBe(404);
    expect((await srv.call('GET', '/api/e2ee/projects')).status).toBe(404);
    // Flag off.
    const closed = newServer([owner, other], undefined, {
      E2EE_PROJECTS_ENABLED: 'false'
    });
    expect(
      (await closed.call('GET', `/api/e2ee/projects/${projectId}/document`))
        .status
    ).toBe(501);
    expect(
      (
        await closed.call('POST', '/api/e2ee/projects', {
          raw: encodeE2eeFrame({}),
          contentType: FRAME
        })
      ).status
    ).toBe(501);
  });

  it('creates through the encrypted route once the account opted in (D2)', async () => {
    const srv = server();
    srv.db
      .prepare(
        `INSERT INTO e2ee_project_preferences
           (user_id, encrypt_new_projects, record, record_mac, sequence, updated_at)
         VALUES (?, 1, 'AA', ?, 1, ?)`
      )
      .run(OWNER, 'A'.repeat(43), '2026-10-24T00:00:00.000Z');
    const plain = await srv.call('POST', '/api/projects', {
      body: { name: 'Plain', initialDocument: initialDocument('Plain') }
    });
    expect(plain.status).toBe(409);
    expect(await plain.json()).toMatchObject({
      code: 'ENCRYPTED_PROJECTS_REQUIRED'
    });
    const laptop = device(srv, owner, 'owner_laptop');
    await expect(createEncrypted(laptop, 'Secret')).resolves.toMatchObject({
      project: { name: 'Secret', storageFormat: 2 }
    });
  });

  it('refuses an older project info than the browser saw', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop, 'First');
    const projectId = v1.projectId;
    const old = (await laptop.documents.info(projectId)).info!;
    await save(laptop, edited(v1, 'Second'), v1.version);
    const current = (await laptop.documents.info(projectId)).info!;
    expect(current.sequence).toBe(2);
    expect(await laptop.store.projectName(current)).toBe('Second');
    // The account replays the first one: refused once the second was seen.
    expect(await laptop.store.projectName(old)).toBeNull();
    // A tampered envelope or a foreign signer reads as no name.
    expect(
      await laptop.store.projectName({
        ...current,
        signerDeviceId: 'owner_tablet'
      })
    ).toBeNull();
    expect(
      await laptop.store.projectName({ ...current, projectId: 'proj_else' })
    ).toBeNull();
    // The server will not take an older sequence either.
    const replay = await srv.call(
      'PUT',
      `/api/e2ee/projects/${projectId}/info`,
      {
        body: {
          sequence: old.sequence,
          envelope: old.envelope,
          wrappedVersionKey: old.wrappedVersionKey,
          signature: old.signature,
          signerDeviceId: old.signerDeviceId
        }
      }
    );
    expect(replay.status).toBe(409);
    expect(await replay.json()).toMatchObject({
      code: 'E2EE_SEQUENCE_CONFLICT'
    });
  });
});

describe('retention and cleanup', () => {
  it('keeps the newest revisions and their log rows, and prunes the rest', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    let { document } = await createEncrypted(laptop);
    const projectId = document.projectId;
    const total = MAX_PROJECT_REVISIONS + 2;
    for (let index = 0; index < total; index++) {
      document = await laptop.store.saveRevision({
        projectId,
        reason: `Save ${index}`,
        expectedVersion: document.version,
        document: edited(document)
      });
    }
    expect(count(srv, 'e2ee_project_revisions', projectId)).toBe(
      MAX_PROJECT_REVISIONS
    );
    expect(
      rows<{ revision_count: number }>(
        srv,
        'SELECT revision_count FROM projects WHERE id = ?',
        projectId
      )[0]!.revision_count
    ).toBe(MAX_PROJECT_REVISIONS);
    // Bodies: the retained revisions (the head is one of them) only.
    expect(
      rows<{ n: number }>(
        srv,
        `SELECT COUNT(*) AS n FROM e2ee_project_versions
         WHERE project_id = ? AND (envelope_key IS NOT NULL OR envelope_inline IS NOT NULL)`,
        projectId
      )[0]!.n
    ).toBe(MAX_PROJECT_REVISIONS);
    // The log keeps every head while it is under 2,000 entries.
    expect(count(srv, 'e2ee_project_versions', projectId)).toBe(total + 1);
    const listed = await reload(srv, laptop).store.listRevisions(projectId);
    expect(listed.revisions).toHaveLength(MAX_PROJECT_REVISIONS);
    expect(listed.revisions[0]!.reason).toBe(`Save ${total - 1}`);
  }, 60_000);

  it('purges versions, revisions, envelopes and R2 bodies with the project', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    const projectId = document.projectId;
    srv.bucket.objects.set(
      `e2ee/${projectId}/v/${'0'.repeat(64)}`,
      new ArrayBuffer(4)
    );
    srv.db.exec('DROP TRIGGER e2ee_project_version_immutable');
    srv.db
      .prepare(
        `UPDATE e2ee_project_versions SET envelope_inline = NULL, envelope_key = ?
         WHERE project_id = ?`
      )
      .run(`e2ee/${projectId}/v/${'0'.repeat(64)}`, projectId);
    srv.db
      .prepare(
        "UPDATE projects SET status = 'deleted', deleted_at = '2000-01-01T00:00:00.000Z' WHERE id = ?"
      )
      .run(projectId);
    expect((await srv.call('POST', '/api/projects/purge')).status).toBe(200);
    for (const table of [
      'e2ee_project_versions',
      'e2ee_project_revisions',
      'e2ee_project_envelopes',
      'e2ee_project_groups'
    ]) {
      expect(count(srv, table, projectId), table).toBe(0);
    }
    expect(srv.bucket.objects.size).toBe(0);
  });

  it('erases with the account, profile and all', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    await createEncrypted(laptop);
    const profile = await srv.call('POST', '/api/account/delete-data', {
      body: {
        scope: 'profile',
        confirmation: 'DELETE CLOUD PROFILE',
        acknowledgedEncryptedProjectCount: 1
      }
    });
    expect(profile.status).toBe(200);
    const all = await srv.call('POST', '/api/account/delete-data', {
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(all.status).toBe(200);
    expect(
      rows<{ n: number }>(
        srv,
        'SELECT COUNT(*) AS n FROM e2ee_project_versions'
      )[0]!.n
    ).toBe(0);
  });
});

// --- Migration 0033 --------------------------------------------------------

const VERSION_TABLES =
  /e2ee_project_versions|e2ee_project_revisions|e2ee_project_envelopes/;

/** The only statements allowed to name the new tables are the schema probes. */
function expectOnlyProbes(statements: string[]) {
  for (const sql of statements.filter((s) => VERSION_TABLES.test(s))) {
    expect(sql, sql).toMatch(/FROM sqlite_master/);
  }
}

/**
 * Merging deploys to the live beta, which applies migrations. If 0033 fails
 * or is delayed, ordinary traffic and erasure must not notice; only the new
 * encrypted document routes answer 503.
 */
describe('without migration 0033', () => {
  function seedEncrypted(srv: Server): string {
    srv.db
      .prepare(
        `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
         VALUES ('proj_seeded', ?, '', 'e2ee-v1', '2026-10-24T00:00:00.000Z', 2)`
      )
      .run(OWNER);
    return 'proj_seeded';
  }

  it('keeps ordinary project traffic, listing, purge and erasure working', async () => {
    const srv = newServer([owner, other], databaseBefore(33));
    const created = await srv.call('POST', '/api/projects', {
      body: { name: 'Bracket', initialDocument: initialDocument('Bracket') }
    });
    expect(created.status).toBe(201);
    const { document } = (await created.json()) as {
      document: ProjectDocument;
    };
    expect(
      (
        await srv.call('PUT', `/api/projects/${document.projectId}/document`, {
          body: {
            projectId: document.projectId,
            expectedVersion: document.version,
            document: { ...document, version: document.version + 1 }
          }
        })
      ).status
    ).toBe(200);
    seedEncrypted(srv);
    const listing = await srv.call('GET', '/api/projects');
    expect(listing.status).toBe(200);
    const listed = (await listing.json()) as {
      projects: { projectId: string; storageFormat?: number }[];
      encryptedProjectInfo?: unknown;
    };
    expect(listed.projects.map((p) => p.storageFormat ?? 1).sort()).toEqual([
      1, 2
    ]);
    expect(listed.encryptedProjectInfo).toBeUndefined();
    srv.db
      .prepare(
        "UPDATE projects SET status = 'deleted', deleted_at = '2000-01-01T00:00:00.000Z'"
      )
      .run();
    expect((await srv.call('POST', '/api/projects/purge')).status).toBe(200);
    expect(
      rows<{ n: number }>(srv, 'SELECT COUNT(*) AS n FROM projects')[0]!.n
    ).toBe(0);
    seedEncrypted(srv);
    for (const [scope, confirmation] of [
      ['profile', 'DELETE CLOUD PROFILE'],
      ['all', 'DELETE ALL CLOUD DATA']
    ]) {
      expect(
        (
          await srv.call('POST', '/api/account/delete-data', {
            // The seeded project is encrypted (issue #1704).
            body: { scope, confirmation, acknowledgedEncryptedProjectCount: 1 }
          })
        ).status
      ).toBe(200);
    }
    expectOnlyProbes(srv.statements);
  });

  it('answers 503 on the encrypted document routes and reports projects off', async () => {
    const srv = newServer([owner, other], databaseBefore(33));
    const projectId = seedEncrypted(srv);
    for (const [method, path] of [
      ['POST', '/api/e2ee/projects'],
      ['GET', `/api/e2ee/projects/${projectId}/document`],
      ['PUT', `/api/e2ee/projects/${projectId}/document`],
      ['POST', `/api/e2ee/projects/${projectId}/revisions`],
      ['GET', `/api/e2ee/projects/${projectId}/revisions`],
      ['GET', `/api/e2ee/projects/${projectId}/versions`],
      ['GET', `/api/e2ee/projects/${projectId}/info`],
      ['PUT', `/api/e2ee/projects/${projectId}/info`]
    ] as const) {
      const response = await srv.call(
        method,
        path,
        method === 'GET' ? {} : { raw: encodeE2eeFrame({}), contentType: FRAME }
      );
      expect(response.status, `${method} ${path}`).toBe(503);
      expect(await response.json()).toMatchObject({ code: 'E2EE_UNAVAILABLE' });
    }
    // The 4-4 routes still work: their migration is there.
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${projectId}/keys`)).status
    ).toBe(200);
    expect(await (await srv.call('GET', '/api/e2ee/config')).json()).toEqual({
      enabled: true,
      projectsEnabled: false,
      invitationTombstones: true
    });
    expectOnlyProbes(srv.statements);
  });

  it('notices the tables once the migration lands, without a redeploy', async () => {
    const db = databaseBefore(33);
    const srv = newServer([owner, other], db);
    const projectId = seedEncrypted(srv);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${projectId}/info`)).status
    ).toBe(503);
    db.exec(
      readFileSync(
        new URL(
          '../apps/web/migrations/0033_e2ee_project_versions.sql',
          import.meta.url
        ),
        'utf8'
      )
    );
    vi.useFakeTimers({ now: Date.now() + 61_000, toFake: ['Date'] });
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${projectId}/info`)).status
    ).toBe(200);
  });
});

describe('migration 0033', () => {
  it('keeps the log immutable, sequences forward and cascades with the project', () => {
    const srv = server();
    const db = srv.db;
    db.exec('PRAGMA foreign_keys = ON');
    db.prepare(
      `INSERT INTO projects (id, user_id, name, document_json, updated_at, storage_format)
       VALUES ('proj_m', ?, '', 'e2ee-v1', '2026-10-24T00:00:00.000Z', 2)`
    ).run(OWNER);
    const insert = (version: number, hash: string) =>
      db
        .prepare(
          `INSERT INTO e2ee_project_versions
             (project_id, document_version, version_hash, key_epoch, prefix, signature,
              signer_user_id, signer_device_id, envelope_inline, envelope_bytes,
              wrapped_version_key, created_at)
           VALUES ('proj_m', ?, ?, 0, ?, ?, ?, 'd', 'AA', 10, ?, 'now')`
        )
        .run(
          version,
          hash,
          'A'.repeat(20),
          'A'.repeat(98),
          OWNER,
          'A'.repeat(55)
        );
    insert(1, 'a'.repeat(64));
    expect(() => insert(1, 'b'.repeat(64))).toThrow(/UNIQUE|PRIMARY/);
    expect(() => insert(2, 'a'.repeat(64))).toThrow(/UNIQUE/);
    expect(() =>
      db
        .prepare(
          "UPDATE e2ee_project_versions SET version_hash = ? WHERE project_id = 'proj_m'"
        )
        .run('c'.repeat(64))
    ).toThrow(/E2EE_VERSION_IMMUTABLE/);
    // Pruning a body and erasing the signer are allowed.
    db.prepare(
      "UPDATE e2ee_project_versions SET envelope_inline = NULL, signer_user_id = NULL WHERE project_id = 'proj_m'"
    ).run();
    expect(() =>
      db
        .prepare(
          "UPDATE e2ee_project_versions SET envelope_inline = 'BB' WHERE project_id = 'proj_m'"
        )
        .run()
    ).toThrow(/E2EE_VERSION_IMMUTABLE/);
    db.prepare(
      `INSERT INTO e2ee_project_envelopes
         (project_id, kind, scope, sequence, key_epoch, envelope, wrapped_version_key,
          signature, signer_device_id, updated_at)
       VALUES ('proj_m', 'project-info', '', 2, 0, 'AA', ?, ?, 'd', 'now')`
    ).run('A'.repeat(55), 'A'.repeat(98));
    expect(() =>
      db
        .prepare(
          "UPDATE e2ee_project_envelopes SET sequence = 2 WHERE project_id = 'proj_m'"
        )
        .run()
    ).toThrow(/E2EE_ENVELOPE_SEQUENCE/);
    db.prepare("DELETE FROM projects WHERE id = 'proj_m'").run();
    for (const table of ['e2ee_project_versions', 'e2ee_project_envelopes']) {
      expect(
        db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get(),
        table
      ).toEqual({ n: 0 });
    }
  });
});

describe('heads the Worker accepts but the browser does not trust', () => {
  async function setup() {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = headOf(srv, projectId);
    return {
      srv,
      laptop,
      v1,
      projectId,
      next: {
        documentVersion: v1.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      options: { expectedVersion: v1.version, document: v1 }
    };
  }

  it('refuses an author that held no leaf in the epoch', async () => {
    const { srv, laptop, projectId, next, options } = await setup();
    // The desktop is certified but never joined the project's group.
    const hand = await handVersion(laptop, projectId, next, {
      ...options,
      signer: 'owner_desktop'
    });
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'authority'
    );
  });

  it('refuses a version bound to another epoch authenticator', async () => {
    const { srv, laptop, projectId, next, options } = await setup();
    const hand = await handVersion(
      laptop,
      projectId,
      { ...next, epochBindingHash: new Uint8Array(32).fill(7) },
      options
    );
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'epoch'
    );
  });

  it('refuses a version whose document claims another project or version', async () => {
    const { srv, laptop, v1, projectId, next, options } = await setup();
    const header = {
      kind: 'document' as const,
      keyEpoch: 0,
      blobIds: []
    };
    const hand = await handVersion(laptop, projectId, next, {
      ...options,
      plaintext: encodeEncryptedDocumentBody(
        {
          document: {
            ...(v1 as unknown as Record<string, unknown>),
            projectId: 'proj_00000000-0000-4000-8000-000000000000',
            version: next.documentVersion
          },
          blobs: [],
          revisionVersionHashes: new Map()
        },
        header
      )
    });
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'content'
    );
  });

  it('refuses a version key wrapped for another version', async () => {
    const { srv, laptop, projectId, next, options } = await setup();
    const hand = await handVersion(laptop, projectId, next, options);
    const other = await handVersion(laptop, projectId, next, options);
    hand.upload = {
      ...hand.upload,
      wrappedVersionKey: other.upload.wrappedVersionKey
    };
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    await integrityRefusal(
      reload(srv, laptop).store.loadProject(projectId),
      'content'
    );
  });
});

/** A large next version of a fresh project, so its body goes to R2. */
async function largeNext(srv: Server) {
  const laptop = device(srv, owner, 'owner_laptop');
  const { document: v1 } = await createEncrypted(laptop);
  const projectId = v1.projectId;
  const head = rows<{ version_hash: string }>(
    srv,
    'SELECT version_hash FROM e2ee_project_versions WHERE project_id = ?',
    projectId
  )[0]!;
  const payload = new Uint8Array(400_000);
  for (let offset = 0; offset < payload.length; offset += 65_536) {
    crypto.getRandomValues(
      payload.subarray(offset, Math.min(payload.length, offset + 65_536))
    );
  }
  const hand = await handVersion(
    laptop,
    projectId,
    {
      documentVersion: v1.version + 1,
      keyEpoch: 0,
      previousVersionHash: fromHex(head.version_hash)
    },
    { expectedVersion: v1.version, plaintext: payload }
  );
  return {
    projectId,
    version: v1.version + 1,
    hand,
    prefix: `e2ee/${projectId}/v/${hand.hash}`
  };
}

describe('version bodies under reused keys (migration 0055)', () => {
  const bodyKeyAt = (srv: Server, projectId: string, version: number) =>
    rows<{ envelope_key: string | null }>(
      srv,
      `SELECT envelope_key FROM e2ee_project_versions
       WHERE project_id = ? AND document_version = ?`,
      projectId,
      version
    )[0]?.envelope_key ?? null;

  it('never lets a failed save’s rollback delete the body an identical retry committed', async () => {
    const srv = server();
    const { projectId, version, hand, prefix } = await largeNext(srv);
    const db = srv.env.DB as D1Database;
    const batch = db.batch.bind(db);
    let fail = true;
    db.batch = async (statements: D1PreparedStatement[]) => {
      if (
        fail &&
        statements.some((statement) =>
          (statement as unknown as { sql?: string }).sql?.includes(
            'UPDATE projects SET document_version'
          )
        )
      ) {
        fail = false;
        throw new Error('simulated D1 failure before commit');
      }
      return batch(statements);
    };
    const deleteMock = srv.bucket.delete as unknown as Mock<
      (key: string) => Promise<void>
    >;
    const remove = deleteMock.getMockImplementation()!;
    let entered!: () => void;
    let release!: () => void;
    const atDelete = new Promise<void>((resolve) => (entered = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    let staleKey = '';
    deleteMock.mockImplementationOnce(async (deleted: string) => {
      staleKey = deleted;
      entered();
      await released;
      return remove(deleted);
    });
    // Save A fails before its commit and its rollback starts deleting the
    // body it stored.
    const failed = putVersion(srv, projectId, hand);
    await atDelete;
    db.batch = batch;
    expect(staleKey.startsWith(`${prefix}.`)).toBe(true);
    // An identical retry stores its own body under its own key and commits.
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    const committed = bodyKeyAt(srv, projectId, version)!;
    expect(committed.startsWith(`${prefix}.`)).toBe(true);
    expect(committed).not.toBe(staleKey);
    // A's delayed rollback removes only A's own object.
    release();
    await failed;
    expect(srv.bucket.objects.has(staleKey)).toBe(false);
    expect(new Uint8Array(srv.bucket.objects.get(committed)!)).toEqual(
      new Uint8Array(hand.envelope)
    );
    expect(rows(srv, 'SELECT object_key FROM r2_key_tombstones')).toEqual([]);
  });

  it('commits no save state whose body is missing: a lost put fails retryably, and the retry stores and keeps it', async () => {
    const srv = server();
    const { projectId, version, hand, prefix } = await largeNext(srv);
    const putMock = srv.bucket.put as unknown as Mock<
      (key: string, body: ArrayBuffer | Uint8Array) => Promise<void>
    >;
    const put = putMock.getMockImplementation()!;
    let writes = 0;
    putMock.mockImplementation(async (written, body) => {
      if (written.startsWith(`${prefix}.`)) {
        writes++;
        // The first put is lost (as if removed before the row landed)...
        if (writes === 1) return;
        // ...and the next one fails outright.
        if (writes === 2) throw new Error('transient R2 outage');
      }
      return put(written, body);
    });
    const metadata = {
      version: { ...hand.upload, revisionId: 'saved-before-change' }
    };
    const call = () =>
      srv.call('POST', `/api/e2ee/projects/${projectId}/revisions`, {
        raw: encodeE2eeFrame(metadata, hand.envelope),
        contentType: FRAME
      });
    for (const attempt of [await call(), await call()]) {
      expect(attempt.status).toBe(503);
      expect(await attempt.json()).toMatchObject({
        code: 'PROJECT_STORAGE_UNAVAILABLE'
      });
    }
    // Nothing committed: the head did not move, so the same save can retry.
    expect(bodyKeyAt(srv, projectId, version)).toBeNull();
    expect(
      rows(
        srv,
        'SELECT revision_id FROM e2ee_project_revisions WHERE project_id = ?',
        projectId
      )
    ).toEqual([]);
    expect((await call()).status).toBe(201);
    const committed = bodyKeyAt(srv, projectId, version)!;
    expect(new Uint8Array(srv.bucket.objects.get(committed)!)).toEqual(
      new Uint8Array(hand.envelope)
    );
    expect(
      rows(
        srv,
        'SELECT revision_id FROM e2ee_project_revisions WHERE project_id = ?',
        projectId
      )
    ).toEqual([{ revision_id: 'saved-before-change' }]);
    expect(
      (await srv.call('GET', `/api/e2ee/projects/${projectId}/document`)).status
    ).toBe(200);
  });

  it('lets the real client retry a named save whose body put was lost, and opens it afterwards', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    // A storable document large enough that its body goes to R2.
    const {
      addPrimitiveFeature,
      assertStorableDocument,
      withoutDerivedProjection
    } = await import('@openzcad/document-core');
    let big = structuredClone(v1);
    for (let index = 0; index < 4000; index++) {
      const one = addPrimitiveFeature(v1, {
        name: `Block ${index}`,
        primitiveKind: 'box',
        dimensions: {
          width: Math.random() * 100 + 1,
          height: Math.random() * 100 + 1,
          depth: Math.random() * 100 + 1
        }
      });
      for (const [id, node] of Object.entries(one.nodes)) {
        if (!v1.nodes[id]) big.nodes[id] = node;
      }
      big.featureOrder.push(...one.featureOrder);
      big.bodyOrder.push(...one.bodyOrder);
      (
        big.nodes[big.activePartId] as unknown as { childIds: string[] }
      ).childIds.push(
        ...(
          one.nodes[one.activePartId] as unknown as { childIds: string[] }
        ).childIds.filter((id) => !v1.nodes[id])
      );
    }
    big.version = v1.version + 1;
    big = withoutDerivedProjection(big);
    assertStorableDocument(big);
    const putMock = srv.bucket.put as unknown as Mock<
      (key: string, body: ArrayBuffer | Uint8Array) => Promise<void>
    >;
    const put = putMock.getMockImplementation()!;
    let writes = 0;
    putMock.mockImplementation(async (written, body) => {
      if (written.includes('/v/')) {
        writes++;
        if (writes === 1) return;
        if (writes === 2) throw new Error('transient R2 outage');
      }
      return put(written, body);
    });
    const input = {
      projectId,
      expectedVersion: v1.version,
      reason: 'Before removing blocks',
      document: big
    };
    const outcomes: (number | null)[] = [];
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await laptop.store.saveRevision(input);
        outcomes.push(null);
        break;
      } catch (error) {
        outcomes.push((error as { status?: number }).status ?? -1);
      }
    }
    // Refused retryably until a body is stored, then saved.
    expect(outcomes.at(-1)).toBeNull();
    expect(outcomes.slice(0, -1).every((status) => status === 503)).toBe(true);
    expect(writes).toBeGreaterThanOrEqual(2);
    const desktop = reload(srv, device(srv, owner, 'owner_desktop'));
    expect((await desktop.store.loadProject(projectId)).version).toBe(
      v1.version + 1
    );
    const key = rows<{ envelope_key: string | null }>(
      srv,
      `SELECT envelope_key FROM e2ee_project_versions
       WHERE project_id = ? ORDER BY document_version DESC LIMIT 1`,
      projectId
    )[0]!.envelope_key;
    expect(key).not.toBeNull();
    expect(srv.bucket.objects.has(key!)).toBe(true);
  });
});

describe('bodies a failed save could not remove (PR #1477 review, round 2)', () => {
  async function failedBody(srv: Server) {
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = rows<{ version_hash: string }>(
      srv,
      'SELECT version_hash FROM e2ee_project_versions WHERE project_id = ?',
      projectId
    )[0]!;
    const payload = new Uint8Array(400_000);
    for (let offset = 0; offset < payload.length; offset += 65_536) {
      crypto.getRandomValues(
        payload.subarray(offset, Math.min(payload.length, offset + 65_536))
      );
    }
    const hand = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: v1.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      { expectedVersion: v1.version, plaintext: payload }
    );
    const prefix = `e2ee/${projectId}/v/${hand.hash}.`;
    // The put lands, then confirming it and removing it both fail.
    const bucket = srv.bucket as unknown as {
      head?: (key: string) => Promise<unknown>;
    };
    const head0 = bucket.head;
    bucket.head = async (key: string) => {
      if (key.startsWith(prefix)) throw new Error('transient head outage');
      return head0 ? head0(key) : null;
    };
    const deleteMock = srv.bucket.delete as unknown as Mock<
      (key: string) => Promise<void>
    >;
    const remove = deleteMock.getMockImplementation()!;
    let orphan = '';
    deleteMock.mockImplementation(async (key: string) => {
      if (key.startsWith(prefix)) {
        orphan = key;
        throw new Error('transient delete outage');
      }
      return remove(key);
    });
    const failed = await putVersion(srv, projectId, hand);
    expect(failed.status).toBe(503);
    expect(srv.bucket.objects.has(orphan)).toBe(true);
    // The failed attempt's body stays recorded, so it can be found again.
    expect(rows(srv, 'SELECT object_key FROM r2_pending_objects')).toEqual([
      { object_key: orphan }
    ]);
    deleteMock.mockImplementation(remove);
    bucket.head = head0;
    // The same save succeeds with its own new body.
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    expect(srv.bucket.objects.has(orphan)).toBe(true);
    return { projectId, orphan };
  }

  it('removes such a body with its project', async () => {
    const srv = server();
    const { projectId, orphan } = await failedBody(srv);
    expect(
      (await srv.call('DELETE', `/api/projects/${projectId}`)).status
    ).toBe(204);
    expect(srv.bucket.objects.has(orphan)).toBe(false);
    // Its record is young enough that a put could still be landing: it
    // stays, filed under no project, until the sweep finds it aged.
    expect(
      rows(srv, 'SELECT object_key, project_id FROM r2_pending_objects')
    ).toEqual([{ object_key: orphan, project_id: '' }]);
  });

  it('removes such a body once it is old enough that no save can still commit it', async () => {
    const srv = server();
    const { projectId, orphan } = await failedBody(srv);
    srv.db
      .prepare('UPDATE r2_pending_objects SET created_at = ?')
      .run(Date.now() - 2 * 60 * 60 * 1000);
    // The next save's retention drains it.
    const laptop = device(srv, owner, 'owner_laptop');
    const current = rows<{ version_hash: string; document_version: number }>(
      srv,
      `SELECT version_hash, document_version FROM e2ee_project_versions
       WHERE project_id = ? ORDER BY document_version DESC LIMIT 1`,
      projectId
    )[0]!;
    const next = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: current.document_version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(current.version_hash)
      },
      {
        expectedVersion: current.document_version,
        plaintext: new TextEncoder().encode('after the failed save')
      }
    );
    expect((await putVersion(srv, projectId, next)).status).toBe(200);
    expect(srv.bucket.objects.has(orphan)).toBe(false);
    expect(rows(srv, 'SELECT object_key FROM r2_pending_objects')).toEqual([]);
    // A drained body can never be committed afterwards.
    expect(() =>
      srv.db
        .prepare(
          `INSERT INTO e2ee_project_versions
             (project_id, document_version, version_hash, key_epoch, prefix,
              signature, signer_device_id, envelope_key, envelope_bytes,
              wrapped_version_key, created_at)
           VALUES (?, 99, ?, 0, ?, ?, 'device', ?, 10, ?, 'now')`
        )
        .run(
          projectId,
          'f'.repeat(64),
          'p'.repeat(11),
          's'.repeat(98),
          orphan,
          'w'.repeat(55)
        )
    ).toThrow('r2_object_not_pending');
  });
});

describe('bodies of refused and failed saves stay bounded (PR #1477 review, round 3)', () => {
  const large = () => {
    const payload = new Uint8Array(400_000);
    for (let offset = 0; offset < payload.length; offset += 65_536) {
      crypto.getRandomValues(
        payload.subarray(offset, Math.min(payload.length, offset + 65_536))
      );
    }
    return payload;
  };

  it('stores no body for a save a pending member rotation refuses, however often it is repeated', async () => {
    const account = await makeAccount(OWNER, ['dev_a', 'dev_b']);
    const srv = newServer([account]);
    const laptop = device(srv, account, 'dev_a');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = headOf(srv, projectId);
    const hand = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: v1.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      { expectedVersion: v1.version, plaintext: large() }
    );
    // A device is revoked and its signed cutoff stored; the project's key
    // rotation has not happened yet.
    await account.revoke(srv.db, 'dev_b');
    const entry = account.list.entries.at(-1)!;
    const signed = await signRevocationCutoffs(account.identityPrivateKey, {
      userId: OWNER,
      generation: 1,
      entrySequence: entry.entry.sequence,
      entryHash: entry.hash,
      issuedAt: Date.now(),
      cutoffs: [
        {
          projectId,
          cutoffEpoch: 1,
          head: {
            documentVersion: v1.version,
            versionHash: fromHex(head.version_hash)
          }
        }
      ]
    });
    expect(
      (
        await srv.call('PUT', '/api/e2ee/revocation-cutoffs', {
          body: {
            generation: 1,
            entrySequence: entry.entry.sequence,
            statement: toBase64Url(signed.statement),
            signature: toBase64Url(signed.signature)
          }
        })
      ).status
    ).toBe(200);
    const putsBefore = srv.bucket.put.mock.calls.length;
    for (let attempt = 0; attempt < 4; attempt++) {
      const save = await putVersion(srv, projectId, hand);
      expect(save.status).toBe(409);
      expect(await save.json()).toMatchObject({
        code: 'E2EE_MEMBER_ROTATION_PENDING'
      });
    }
    // Refused before any body was stored.
    expect(
      srv.bucket.put.mock.calls
        .slice(putsBefore)
        .filter(([key]) => String(key).includes('/v/'))
    ).toEqual([]);
    expect(rows(srv, 'SELECT object_key FROM r2_pending_objects')).toEqual([]);
  });

  it('holds at most a few failed bodies per project, and the scheduled sweep reclaims them without another save', async () => {
    const worker = (await import('../apps/web/worker/index')).default;
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = headOf(srv, projectId);
    const hand = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: v1.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      { expectedVersion: v1.version, plaintext: large() }
    );
    // Every body's confirmation and removal fail: each save leaves one.
    const bucket = srv.bucket as unknown as {
      head?: (key: string) => Promise<unknown>;
    };
    const head0 = bucket.head;
    bucket.head = async (key: string) => {
      if (key.includes('/v/')) throw new Error('transient head outage');
      return head0 ? head0(key) : null;
    };
    const deleteMock = srv.bucket.delete as unknown as Mock<
      (key: string) => Promise<void>
    >;
    const remove = deleteMock.getMockImplementation()!;
    deleteMock.mockImplementation(async (key: string) => {
      if (key.includes('/v/')) throw new Error('transient delete outage');
      return remove(key);
    });
    const codes: string[] = [];
    for (let attempt = 0; attempt < 10; attempt++) {
      const save = await putVersion(srv, projectId, hand);
      expect(save.status).toBe(503);
      codes.push(((await save.json()) as { code: string }).code);
    }
    // Eight left behind, then no new body is stored at all.
    expect(codes.slice(0, 8)).toEqual(
      Array(8).fill('PROJECT_STORAGE_UNAVAILABLE')
    );
    expect(codes.slice(8)).toEqual([
      'STORAGE_CLEANUP_BUSY',
      'STORAGE_CLEANUP_BUSY'
    ]);
    const pending = rows<{ object_key: string }>(
      srv,
      'SELECT object_key FROM r2_pending_objects'
    );
    expect(pending).toHaveLength(8);
    deleteMock.mockImplementation(remove);
    bucket.head = head0;
    // An hour on, the scheduled sweep removes them with no save at all.
    srv.db
      .prepare('UPDATE r2_pending_objects SET created_at = ?')
      .run(Date.now() - 2 * 60 * 60 * 1000);
    await worker.scheduled({}, srv.env);
    expect(rows(srv, 'SELECT object_key FROM r2_pending_objects')).toEqual([]);
    for (const { object_key } of pending) {
      expect(srv.bucket.objects.has(object_key)).toBe(false);
    }
    // And the save goes through.
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
  });
});

describe('a body whose put a project deletion overtook (PR #1477 review, round 6)', () => {
  it('keeps a body tracked when deletion overtakes its pending put and blocks rollback, until the sweep removes it', async () => {
    const {
      D1R2PersistenceService,
      drainPendingObjects,
      PENDING_OBJECT_GRACE_MS
    } = await import('@openzcad/cloudflare-adapters');
    const worker = (await import('../apps/web/worker/index')).default;
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = rows<{ version_hash: string }>(
      srv,
      'SELECT version_hash FROM e2ee_project_versions WHERE project_id = ?',
      projectId
    )[0]!;
    // Large enough to be stored in R2 rather than inline.
    const payload = new Uint8Array(400_000);
    for (let n = 0; n < payload.length; n += 65536) {
      crypto.getRandomValues(
        payload.subarray(n, Math.min(payload.length, n + 65536))
      );
    }
    const hand = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: v1.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      { expectedVersion: v1.version, plaintext: payload }
    );
    // The save records its body and starts the put, which pauses.
    const putMock = srv.bucket.put as unknown as Mock<
      (key: string, body: ArrayBuffer | Uint8Array) => Promise<void>
    >;
    const put = putMock.getMockImplementation()!;
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    let key = '';
    putMock.mockImplementationOnce(async (written, body) => {
      key = written;
      enter();
      await released;
      return put(written, body);
    });
    const save = putVersion(srv, projectId, hand);
    await entered;
    expect(rows(srv, 'SELECT object_key FROM r2_pending_objects')).toEqual([
      { object_key: key }
    ]);
    // The project's deletion lists and deletes the key before the bytes
    // land, then pauses before its final batch, still holding its claim.
    const d1 = srv.env.DB as D1Database;
    const batch = d1.batch.bind(d1);
    let atFinal!: () => void;
    let finish!: () => void;
    const finalEntered = new Promise<void>((resolve) => (atFinal = resolve));
    const finalReleased = new Promise<void>((resolve) => (finish = resolve));
    d1.batch = async (statements) => {
      if (
        statements.some((statement) =>
          (statement as unknown as { sql: string }).sql.includes(
            'DELETE FROM projects WHERE id IN'
          )
        )
      ) {
        atFinal();
        await finalReleased;
      }
      return batch(statements);
    };
    const deletion = new D1R2PersistenceService(srv.env).deleteProject(
      OWNER as never,
      projectId
    );
    await finalEntered;
    expect(srv.bucket.objects.has(key)).toBe(false);
    // The put lands after that delete; the save is refused, and its
    // rollback cannot claim the key the deletion holds.
    release();
    const response = await save;
    expect(response.ok).toBe(false);
    expect(srv.bucket.objects.has(key)).toBe(true);
    finish();
    await deletion;
    d1.batch = batch;
    expect(
      rows(srv, 'SELECT id FROM projects WHERE id = ?', projectId)
    ).toEqual([]);
    // The body is still tracked: its record outlives the project, filed
    // under no project, and no sweep reclaims it while a put could be in
    // flight.
    expect(
      rows(srv, 'SELECT object_key, project_id FROM r2_pending_objects')
    ).toEqual([{ object_key: key, project_id: '' }]);
    await drainPendingObjects(
      d1,
      { 'project-storage': srv.bucket as never },
      null,
      { olderThanMs: PENDING_OBJECT_GRACE_MS }
    );
    expect(srv.bucket.objects.has(key)).toBe(true);
    // Once it is old enough, the scheduled sweep deletes the body and then
    // its record.
    srv.db
      .prepare('UPDATE r2_pending_objects SET created_at = ?')
      .run(Date.now() - 2 * PENDING_OBJECT_GRACE_MS);
    await worker.scheduled({}, srv.env);
    expect(srv.bucket.objects.has(key)).toBe(false);
    expect(rows(srv, 'SELECT * FROM r2_pending_objects')).toEqual([]);
  }, 30_000);
});

describe('detached pending records (PR #1477 review, round 7)', () => {
  it('does not commit a body deleted and detached after verification', async () => {
    const { D1R2PersistenceService } =
      await import('@openzcad/cloudflare-adapters');
    const {
      addPrimitiveFeature,
      assertStorableDocument,
      withoutDerivedProjection
    } = await import('@openzcad/document-core');
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    // A valid document large enough that its body is stored in R2.
    const original = initialDocument('Race');
    let document = structuredClone(original);
    for (let index = 0; index < 4000; index++) {
      const one = addPrimitiveFeature(original, {
        name: `Block ${index}`,
        primitiveKind: 'box',
        dimensions: { width: index + 1, height: 10, depth: 10 }
      });
      for (const [id, node] of Object.entries(one.nodes)) {
        if (!original.nodes[id]) document.nodes[id] = node;
      }
      document.featureOrder.push(...one.featureOrder);
      document.bodyOrder.push(...one.bodyOrder);
      (
        document.nodes[document.activePartId] as unknown as {
          childIds: string[];
        }
      ).childIds.push(
        ...(
          one.nodes[one.activePartId] as unknown as { childIds: string[] }
        ).childIds.filter((id) => !original.nodes[id])
      );
    }
    document = withoutDerivedProjection(document);
    assertStorableDocument(document);
    let raw: Uint8Array<ArrayBuffer> | undefined;
    laptop.before = async (path, init) => {
      if (path === '/api/e2ee/projects' && init.method === 'POST') {
        raw = new Uint8Array(await new Response(init.body).arrayBuffer());
      }
    };
    // Create A stores and verifies its body, then pauses before its batch.
    const db = srv.env.DB as D1Database;
    const batch = db.batch.bind(db);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    let first = true;
    db.batch = async (statements) => {
      if (
        first &&
        statements.some((statement) =>
          (statement as unknown as { sql: string }).sql.includes(
            'INSERT INTO projects'
          )
        )
      ) {
        first = false;
        enter();
        await released;
      }
      return batch(statements);
    };
    const stalled = laptop.store.createProject({
      name: 'Race',
      initialDocument: document
    });
    stalled.catch(() => undefined);
    await entered;
    const early = rows<{ object_key: string }>(
      srv,
      'SELECT object_key FROM r2_pending_objects'
    )[0]!;
    expect(early).toBeTruthy();
    // An identical create commits, and the project is deleted for good:
    // A's body is reclaimed and its record detached.
    const winner = await srv.call('POST', '/api/e2ee/projects', {
      raw: raw!,
      contentType: FRAME
    });
    expect(winner.status).toBe(201);
    await new D1R2PersistenceService(srv.env).deleteProject(
      OWNER as never,
      document.projectId
    );
    expect(srv.bucket.objects.has(early.object_key)).toBe(false);
    expect(
      rows(srv, 'SELECT object_key, project_id FROM r2_pending_objects')
    ).toEqual([{ object_key: early.object_key, project_id: '' }]);
    // A resumes: its detached record authorizes nothing, so it creates no
    // project whose version names the missing body.
    release();
    db.batch = batch;
    await expect(stalled).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof ApiError &&
        error.status === 503 &&
        error.code === 'PROJECT_STORAGE_UNAVAILABLE'
    );
    expect(rows(srv, 'SELECT envelope_key FROM e2ee_project_versions')).toEqual(
      []
    );
    expect(
      (
        await srv.call(
          'GET',
          `/api/e2ee/projects/${document.projectId}/document`
        )
      ).status
    ).toBe(404);
    // A's own rollback, its put long done, removed the body and its record.
    expect(srv.bucket.objects.has(early.object_key)).toBe(false);
    expect(rows(srv, 'SELECT * FROM r2_pending_objects')).toEqual([]);
  }, 60_000);

  it('a full account erasure keeps tracking its pending objects without naming the account, and the sweep reclaims them', async () => {
    const { recordPendingObject, PENDING_OBJECT_GRACE_MS } =
      await import('@openzcad/cloudflare-adapters');
    const worker = (await import('../apps/web/worker/index')).default;
    const srv = server();
    srv.db.exec('PRAGMA foreign_keys=ON');
    const laptop = device(srv, owner, 'owner_laptop');
    const { document } = await createEncrypted(laptop);
    // A write of the account is still putting this body.
    const key = `e2ee/${document.projectId}/v/pending.nonce`;
    expect(
      await recordPendingObject(srv.env.DB as D1Database, {
        key,
        attempt: 'pending',
        projectId: document.projectId,
        ownerUserId: OWNER,
        bytes: 3,
        bucket: 'project-storage'
      })
    ).toBe('recorded');
    // So is a copy whose project does not exist yet.
    expect(
      await recordPendingObject(srv.env.DB as D1Database, {
        key: 'e2ee/proj_not_created/blob',
        attempt: 'copying',
        projectId: 'proj_not_created',
        ownerUserId: OWNER,
        bytes: 3,
        bucket: 'artifacts'
      })
    ).toBe('recorded');
    const response = await srv.call('POST', '/api/account/delete-data', {
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(response.status).toBe(200);
    expect(rows(srv, 'SELECT id FROM users WHERE id = ?', OWNER)).toEqual([]);
    // Both records stay for the sweep, detached, naming no account.
    expect(
      rows(
        srv,
        `SELECT object_key, project_id, owner_user_id FROM r2_pending_objects
         ORDER BY attempt`
      )
    ).toEqual([
      {
        object_key: 'e2ee/proj_not_created/blob',
        project_id: '',
        owner_user_id: ''
      },
      { object_key: key, project_id: '', owner_user_id: '' }
    ]);
    expect(
      rows(
        srv,
        'SELECT 1 FROM r2_pending_objects WHERE owner_user_id = ?',
        OWNER
      )
    ).toEqual([]);
    // A put still in flight lands; the sweep removes it once aged.
    srv.bucket.objects.set(key, new Uint8Array([1, 2, 3]).buffer);
    srv.db
      .prepare('UPDATE r2_pending_objects SET created_at = ?')
      .run(Date.now() - 2 * PENDING_OBJECT_GRACE_MS);
    await worker.scheduled({}, srv.env);
    expect(rows(srv, 'SELECT * FROM r2_pending_objects')).toEqual([]);
    expect(srv.bucket.objects.has(key)).toBe(false);
  });
});

describe('pending admission after a full account erasure (PR #1477 review, round 8)', () => {
  it('a save admitted before the erasure records nothing and puts nothing once it completed', async () => {
    const srv = server();
    srv.db.exec('PRAGMA foreign_keys=ON');
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const head = rows<{ version_hash: string }>(
      srv,
      'SELECT version_hash FROM e2ee_project_versions WHERE project_id = ?',
      projectId
    )[0]!;
    // Large enough that its body goes to R2 through a pending record.
    const payload = new Uint8Array(400_000);
    for (let n = 0; n < payload.length; n += 65536) {
      crypto.getRandomValues(
        payload.subarray(n, Math.min(payload.length, n + 65536))
      );
    }
    const hand = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: v1.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(head.version_hash)
      },
      { expectedVersion: v1.version, plaintext: payload }
    );
    // The save passed its checks and pauses right before its pending
    // record's INSERT.
    const db = srv.env.DB as D1Database;
    const prepare = db.prepare.bind(db);
    let enter!: () => void;
    let release!: () => void;
    const entered = new Promise<void>((resolve) => (enter = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    let once = true;
    const pass = <T extends object>(target: T, property: PropertyKey) => {
      const value = Reflect.get(target, property) as unknown;
      return typeof value === 'function'
        ? (value as (...args: unknown[]) => unknown).bind(target)
        : value;
    };
    db.prepare = (sql: string) => {
      const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(statement, {
          get(target, property) {
            if (property === 'bind') {
              return (...args: unknown[]) => wrap(target.bind(...args));
            }
            if (
              property === 'run' &&
              once &&
              sql.includes('INSERT INTO r2_pending_objects')
            ) {
              return async () => {
                once = false;
                enter();
                await released;
                return target.run();
              };
            }
            return pass(target, property);
          }
        });
      return wrap(prepare(sql));
    };
    const stale = putVersion(srv, projectId, hand);
    await entered;
    // The account's full erasure completes meanwhile.
    const erased = await srv.call('POST', '/api/account/delete-data', {
      body: { scope: 'all', confirmation: 'DELETE ALL CLOUD DATA' }
    });
    expect(erased.status).toBe(200);
    expect(rows(srv, 'SELECT * FROM users WHERE id = ?', OWNER)).toEqual([]);
    const objectsBefore = new Set(srv.bucket.objects.keys());
    // Storage misbehaves, so a save that did put could not clean up.
    (
      srv.bucket.head as unknown as Mock<(key: string) => Promise<unknown>>
    ).mockImplementation(async () => {
      throw new Error('temporary R2 head outage');
    });
    (
      srv.bucket.delete as unknown as Mock<(key: string) => Promise<void>>
    ).mockImplementation(async () => {
      throw new Error('temporary R2 delete outage');
    });
    release();
    const result = await stale;
    db.prepare = prepare;
    // Refused at admission, as a session the erasure ended, not a retry.
    expect(result.status).toBe(401);
    expect(((await result.json()) as { code: string }).code).toBe(
      'E2EE_SESSION_REQUIRED'
    );
    expect(rows(srv, 'SELECT * FROM r2_pending_objects')).toEqual([]);
    expect(new Set(srv.bucket.objects.keys())).toEqual(objectsBefore);
    expect(
      [...srv.bucket.objects.keys()].filter((key) =>
        key.startsWith(`e2ee/${projectId}/`)
      )
    ).toEqual([]);
  });
});

describe('pending admission bound to the write’s own session (PR #1477 review, round 9)', () => {
  const EMAIL = 'hosted@example.test';
  // Hosted sign-in derives a stable user id from the email address.
  const HOSTED = `user_${createHash('sha256').update(EMAIL).digest('hex').slice(0, 24)}`;
  let hostedOwner: Account;

  beforeAll(async () => {
    hostedOwner = await makeAccount(HOSTED, ['hosted_laptop']);
  });

  it.each([false, true])(
    'a save paused before its pending record admits nothing once a full erasure ended its session (signed in again: %s)',
    async (signInAgain) => {
      const worker = (await import('../apps/web/worker/index')).default;
      const { verifyEmailLogin, hashLoginCode } =
        await import('../apps/web/worker/auth');
      const srv = newServer([hostedOwner]);
      srv.db.exec('PRAGMA foreign_keys=ON');
      const laptop = device(srv, hostedOwner, 'hosted_laptop');
      const { document: v1 } = await createEncrypted(laptop);
      const projectId = v1.projectId;
      const head = rows<{ version_hash: string }>(
        srv,
        'SELECT version_hash FROM e2ee_project_versions WHERE project_id = ?',
        projectId
      )[0]!;
      // Large enough that its body goes to R2 through a pending record.
      const payload = new Uint8Array(400_000);
      for (let n = 0; n < payload.length; n += 65536) {
        crypto.getRandomValues(
          payload.subarray(n, Math.min(payload.length, n + 65536))
        );
      }
      const hand = await handVersion(
        laptop,
        projectId,
        {
          documentVersion: v1.version + 1,
          keyEpoch: 0,
          previousVersionHash: fromHex(head.version_hash)
        },
        { expectedVersion: v1.version, plaintext: payload }
      );
      // Hosted email-code sign-in; challenges are seeded, nothing is sent.
      const hosted = {
        ...srv.env,
        AUTH_MODE: 'email-code',
        AUTH_OTP_PEPPER: 'test-only-pepper',
        AUTH_EMAIL_FROM: EMAIL,
        TURNSTILE_SITE_KEY: 'test',
        TURNSTILE_SECRET_KEY: 'test',
        EMAIL: {
          send: async () => {
            throw new Error('not used');
          }
        }
      };
      const signIn = async () => {
        const challengeId = crypto.randomUUID();
        const code = '123456';
        const now = Math.floor(Date.now() / 1000);
        srv.db
          .prepare(
            `INSERT INTO auth_email_challenges
               (id, email, code_hash, attempts, created_at, expires_at)
             VALUES (?, ?, ?, 0, ?, ?)`
          )
          .run(
            challengeId,
            EMAIL,
            await hashLoginCode(
              challengeId,
              EMAIL,
              code,
              hosted.AUTH_OTP_PEPPER
            ),
            now,
            now + 600
          );
        const signed = await verifyEmailLogin(
          { challengeId, code },
          hosted as never
        );
        expect(signed.session.userId).toBe(HOSTED);
        return signed.cookie.split(';')[0]!;
      };
      let cookie = await signIn();
      const call = (
        method: string,
        path: string,
        body?: unknown,
        raw?: Uint8Array<ArrayBuffer>
      ) =>
        worker.fetch(
          new Request(`https://example.com${path}`, {
            method,
            headers: {
              cookie,
              origin: 'https://example.com',
              ...(raw
                ? { 'content-type': FRAME }
                : body === undefined
                  ? {}
                  : { 'content-type': 'application/json' })
            },
            body: raw ?? (body === undefined ? undefined : JSON.stringify(body))
          }),
          hosted as never
        );
      // The save passed its checks and pauses right before its pending
      // record's INSERT.
      const db = srv.env.DB as D1Database;
      const prepare = db.prepare.bind(db);
      let enter!: () => void;
      let release!: () => void;
      const entered = new Promise<void>((resolve) => (enter = resolve));
      const released = new Promise<void>((resolve) => (release = resolve));
      let once = true;
      const pass = <T extends object>(target: T, property: PropertyKey) => {
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function'
          ? (value as (...args: unknown[]) => unknown).bind(target)
          : value;
      };
      db.prepare = (sql: string) => {
        const wrap = (statement: D1PreparedStatement): D1PreparedStatement =>
          new Proxy(statement, {
            get(target, property) {
              if (property === 'bind') {
                return (...args: unknown[]) => wrap(target.bind(...args));
              }
              if (
                property === 'run' &&
                once &&
                sql.includes('INSERT INTO r2_pending_objects')
              ) {
                return async () => {
                  once = false;
                  enter();
                  await released;
                  return target.run();
                };
              }
              return pass(target, property);
            }
          });
        return wrap(prepare(sql));
      };
      const stale = call(
        'PUT',
        `/api/e2ee/projects/${projectId}/document`,
        undefined,
        encodeE2eeFrame({ version: hand.upload }, hand.envelope)
      );
      await entered;
      // The account's full erasure completes meanwhile...
      const erased = await call('POST', '/api/account/delete-data', {
        scope: 'all',
        confirmation: EMAIL
      });
      expect(erased.status).toBe(200);
      expect(rows(srv, 'SELECT * FROM users WHERE id = ?', HOSTED)).toEqual([]);
      // ...and the same person may sign in again, under the same user id.
      if (signInAgain) {
        cookie = await signIn();
        expect(rows(srv, 'SELECT id FROM users WHERE id = ?', HOSTED)).toEqual([
          { id: HOSTED }
        ]);
      }
      const objectsBefore = new Set(srv.bucket.objects.keys());
      // Storage misbehaves, so a save that did put could not clean up.
      (
        srv.bucket.head as unknown as Mock<(key: string) => Promise<unknown>>
      ).mockImplementation(async () => {
        throw new Error('temporary R2 head outage');
      });
      (
        srv.bucket.delete as unknown as Mock<(key: string) => Promise<void>>
      ).mockImplementation(async () => {
        throw new Error('temporary R2 delete outage');
      });
      release();
      const result = await stale;
      db.prepare = prepare;
      // Its own session ended with the erasure: refused at admission.
      expect(result.status).toBe(401);
      expect(((await result.json()) as { code: string }).code).toBe(
        'E2EE_SESSION_REQUIRED'
      );
      expect(rows(srv, 'SELECT * FROM r2_pending_objects')).toEqual([]);
      expect(new Set(srv.bucket.objects.keys())).toEqual(objectsBefore);
      expect(
        [...srv.bucket.objects.keys()].filter((key) =>
          key.startsWith(`e2ee/${projectId}/`)
        )
      ).toEqual([]);
    },
    60_000
  );
});

// --- Recovery reads ---------------------------------------------------------

describe('recovering a save state the signed map lost (ADR-024 historical read)', () => {
  type Reason = EncryptedRevisionRecoveryError['reason'];

  async function recoveryRefusal(promise: Promise<unknown>, reason: Reason) {
    await expect(promise).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof EncryptedRevisionRecoveryError &&
        error.reason === reason &&
        error.code === E2EE_REVISION_UNRECOVERABLE_CODE &&
        // Not an integrity verdict on the head: the indicator stays.
        error.details?.e2eeIntegrity === undefined
    );
  }

  /** The account's rows of a project, to show a read wrote nothing. */
  function accountRows(srv: Server, projectId: string) {
    return JSON.stringify([
      rows(srv, 'SELECT * FROM projects WHERE id = ?', projectId),
      rows(
        srv,
        'SELECT * FROM e2ee_project_versions WHERE project_id = ? ORDER BY document_version',
        projectId
      ),
      rows(
        srv,
        'SELECT * FROM e2ee_project_revisions WHERE project_id = ? ORDER BY document_version',
        projectId
      ),
      rows(
        srv,
        'SELECT * FROM e2ee_project_envelopes WHERE project_id = ?',
        projectId
      )
    ]);
  }

  /** Every request a page sends, as `METHOD path`. */
  function recordRequests(d: Device): string[] {
    const seen: string[] = [];
    d.before = async (path, init) => {
      seen.push(
        `${init.method ?? 'GET'} ${new URL(path, 'https://example.com').pathname}`
      );
    };
    return seen;
  }

  /**
   * A named save at version 2 that the head no longer maps, as heads written
   * before PR #1997 could leave it. Version 3 is `middle` (an ordinary
   * autosave unless a case builds its own) and version 4 the head, signed
   * by the laptop with an empty revision map. `pinAt` makes the reloaded
   * page trust the head without verifying the log below it (a browser that
   * accepted it earlier).
   */
  async function lostSaveState(
    options: {
      middle?: (
        laptop: Device,
        projectId: string,
        named: ProjectDocument,
        namedHash: string
      ) => Promise<Hand>;
      pinAt?: boolean;
      /** Version 3 is another named save, so its body stays retained. */
      middleNamed?: boolean;
    } = {}
  ) {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const named = await laptop.store.saveRevision({
      projectId,
      reason: 'Before the fillet',
      expectedVersion: v1.version,
      document: edited(v1, 'Named')
    });
    const revisionId = named.revisions.at(-1)!.revisionId;
    const namedHash = hashAt(srv, projectId, named.version);
    let middle: ProjectDocument;
    if (options.middle) {
      const hand = await options.middle(laptop, projectId, named, namedHash);
      expect((await putVersion(srv, projectId, hand)).status).toBe(200);
      middle = edited(named, 'Middle');
    } else if (options.middleNamed) {
      middle = await laptop.store.saveRevision({
        projectId,
        reason: 'After the fillet',
        expectedVersion: named.version,
        document: edited(named, 'Middle')
      });
    } else {
      middle = await save(laptop, edited(named, 'Middle'), named.version);
    }
    const keyEpoch = rows<{ key_epoch: number }>(
      srv,
      'SELECT key_epoch FROM e2ee_project_versions WHERE project_id = ? AND document_version = ?',
      projectId,
      middle.version
    )[0]!.key_epoch;
    const head = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: middle.version + 1,
        keyEpoch,
        previousVersionHash: fromHex(hashAt(srv, projectId, middle.version))
      },
      { expectedVersion: middle.version, document: edited(middle, 'Head') }
    );
    expect((await putVersion(srv, projectId, head)).status).toBe(200);
    const page = reload(srv, laptop);
    if (options.pinAt) {
      const pin = await page.pins.read(OWNER, projectId);
      expect(
        await page.pins.advance(OWNER, projectId, pin?.headHash ?? null, {
          headHash: head.hash,
          documentVersion: middle.version + 1,
          keyEpoch
        })
      ).toBe(true);
    }
    const current = await page.store.loadProject(projectId);
    expect(current).toMatchObject({
      name: 'Head',
      version: middle.version + 1
    });
    // The ordinary historical read refuses it: the map does not name it.
    await integrityRefusal(
      page.store.loadRevision(projectId, revisionId),
      'history'
    );
    return { srv, laptop, page, projectId, named, revisionId, current, head };
  }

  it('opens it when its signed chain reaches the pinned head, changing nothing', async () => {
    const { srv, page, projectId, named, revisionId, current } =
      await lostSaveState();
    const pin = await page.pins.read(OWNER, projectId);
    const stateCode = page.store.stateCode?.(projectId);
    const before = accountRows(srv, projectId);
    const requests = recordRequests(page);
    const recovered = await page.store.recoverRevision!(projectId, revisionId);
    expect(recovered).toMatchObject({ name: 'Named', version: named.version });
    expect(recovered.revisions.at(-1)!.revisionId).toBe(revisionId);
    // Nothing moved: the pin, this page's head, the account's rows.
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
    expect(page.store.stateCode?.(projectId)).toBe(stateCode);
    expect(page.store.roomAccess().currentHead(projectId)).toMatchObject({
      version: current.version
    });
    expect(accountRows(srv, projectId)).toBe(before);
    // It only read, and never the current head.
    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((request) => request.startsWith('GET '))).toBe(true);
    expect(requests.some((request) => request.endsWith('/document'))).toBe(
      false
    );
    expect(await page.store.loadProject(projectId)).toEqual(current);

    // A fresh page of the same browser checks it against the pin alone.
    const fresh = reload(srv, page);
    const freshRequests = recordRequests(fresh);
    expect(
      await fresh.store.recoverRevision!(projectId, revisionId)
    ).toMatchObject({ name: 'Named', version: named.version });
    expect(freshRequests.some((request) => request.endsWith('/document'))).toBe(
      false
    );
    expect(await fresh.pins.read(OWNER, projectId)).toEqual(pin);
    expect(accountRows(srv, projectId)).toBe(before);

    // A browser that never verified a head has nothing to check it against.
    await recoveryRefusal(
      device(srv, owner, 'owner_desktop').store.recoverRevision!(
        projectId,
        revisionId
      ),
      'no-trusted-head'
    );
  });

  it('refuses a save state the account no longer keeps', async () => {
    const { srv, page, projectId, revisionId } = await lostSaveState();
    const pin = await page.pins.read(OWNER, projectId);
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_revisions WHERE project_id = ? AND revision_id = ?'
      )
      .run(projectId, revisionId);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'pruned'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('refuses one whose history to the head was pruned', async () => {
    const { srv, page, projectId, named, revisionId } = await lostSaveState();
    const pin = await page.pins.read(OWNER, projectId);
    // Retention dropped the version between it and the head (decision D6).
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_versions WHERE project_id = ? AND document_version = ?'
      )
      .run(projectId, named.version + 1);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'pruned'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('refuses a broken link between it and the head', async () => {
    const { srv, laptop, page, projectId, named, revisionId } =
      await lostSaveState();
    const pin = await page.pins.read(OWNER, projectId);
    // The account swaps version 3 for another validly signed version 3 that
    // also follows the save state, so version 4 no longer names its parent.
    const swapped = await handVersion(
      laptop,
      projectId,
      {
        documentVersion: named.version + 1,
        keyEpoch: 0,
        previousVersionHash: fromHex(hashAt(srv, projectId, named.version))
      },
      { expectedVersion: named.version, document: edited(named, 'Swapped') }
    );
    srv.db.exec('DROP TRIGGER e2ee_project_version_immutable');
    srv.db
      .prepare(
        `UPDATE e2ee_project_versions SET prefix = ?, version_hash = ?, signature = ?
         WHERE project_id = ? AND document_version = ?`
      )
      .run(
        toBase64Url(parseEnvelope(swapped.envelope).prefix),
        swapped.hash,
        swapped.upload.signature,
        projectId,
        named.version + 1
      );
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'broken-chain'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('refuses a link whose signature was forged', async () => {
    const { srv, page, projectId, named, revisionId } = await lostSaveState();
    srv.db.exec('DROP TRIGGER e2ee_project_version_immutable');
    srv.db
      .prepare(
        `UPDATE e2ee_project_versions SET signature = (
           SELECT signature FROM e2ee_project_versions
           WHERE project_id = ? AND document_version = ?)
         WHERE project_id = ? AND document_version = ?`
      )
      .run(projectId, named.version, projectId, named.version + 1);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'credential'
    );
  });

  it('refuses a link signed by a device that held no editing leaf', async () => {
    const { page, projectId, revisionId } = await lostSaveState({
      // Certified, but never in the project's group.
      middle: (laptop, projectId, named, namedHash) =>
        handVersion(
          laptop,
          projectId,
          {
            documentVersion: named.version + 1,
            keyEpoch: 0,
            previousVersionHash: fromHex(namedHash)
          },
          {
            expectedVersion: named.version,
            document: edited(named, 'Middle'),
            signer: 'owner_desktop'
          }
        ),
      // The browser accepted the head before; the head read checks no lower.
      pinAt: true
    });
    const pin = await page.pins.read(OWNER, projectId);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'credential'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('refuses a link bound to another epoch authenticator', async () => {
    const { page, projectId, revisionId } = await lostSaveState({
      middle: (laptop, projectId, named, namedHash) =>
        handVersion(
          laptop,
          projectId,
          {
            documentVersion: named.version + 1,
            keyEpoch: 0,
            previousVersionHash: fromHex(namedHash),
            epochBindingHash: new Uint8Array(32).fill(7)
          },
          { expectedVersion: named.version, document: edited(named, 'Middle') }
        )
    });
    // A current-head read checks only the head's own binding, so the head
    // opened; the recovery read checks every link's.
    const pin = await page.pins.read(OWNER, projectId);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'credential'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('refuses a verified ancestor that is not the requested save state', async () => {
    const { srv, page, projectId, named, revisionId } = await lostSaveState({
      middleNamed: true
    });
    const pin = await page.pins.read(OWNER, projectId);
    // The account points the save state at the next named save: signed, in
    // the chain to the head, retained, but another save state.
    const other = named.version + 1;
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_revisions WHERE project_id = ? AND document_version = ?'
      )
      .run(projectId, other);
    srv.db
      .prepare(
        `UPDATE e2ee_project_revisions SET document_version = ?, version_hash = ?
         WHERE project_id = ? AND revision_id = ?`
      )
      .run(other, hashAt(srv, projectId, other), projectId, revisionId);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'revision-mismatch'
    );
    expect(await page.pins.read(OWNER, projectId)).toEqual(pin);
  });

  it('refuses a later version that still carries the save state as its newest revision', async () => {
    const { srv, page, projectId, revisionId, current } = await lostSaveState();
    // The head is a signed descendant whose newest revision and save points
    // still name the save state, but it is not the save state itself.
    expect(current.revisions.at(-1)!.revisionId).toBe(revisionId);
    srv.db
      .prepare(
        `UPDATE e2ee_project_revisions SET document_version = ?, version_hash = ?
         WHERE project_id = ? AND revision_id = ?`
      )
      .run(
        current.version,
        hashAt(srv, projectId, current.version),
        projectId,
        revisionId
      );
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'revision-mismatch'
    );
  });

  it('refuses a link whose record does not decode', async () => {
    const { srv, page, projectId, named, revisionId } = await lostSaveState();
    srv.db.exec('DROP TRIGGER e2ee_project_version_immutable');
    srv.db
      .prepare(
        `UPDATE e2ee_project_versions SET signature = '!' || substr(signature, 2)
         WHERE project_id = ? AND document_version = ?`
      )
      .run(projectId, named.version + 1);
    await recoveryRefusal(
      page.store.recoverRevision!(projectId, revisionId),
      'broken-chain'
    );
  });

  it('refuses a save state its head does map, when the account sends another version', async () => {
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const { document: v1 } = await createEncrypted(laptop);
    const projectId = v1.projectId;
    const named = await laptop.store.saveRevision({
      projectId,
      reason: 'Mapped',
      expectedVersion: v1.version,
      document: edited(v1, 'Named')
    });
    const revisionId = named.revisions.at(-1)!.revisionId;
    const later = await laptop.store.saveRevision({
      projectId,
      reason: 'Later',
      expectedVersion: named.version,
      document: edited(named, 'Later')
    });
    srv.db
      .prepare(
        'DELETE FROM e2ee_project_revisions WHERE project_id = ? AND document_version = ?'
      )
      .run(projectId, later.version);
    srv.db
      .prepare(
        `UPDATE e2ee_project_revisions SET document_version = ?, version_hash = ?
         WHERE project_id = ? AND revision_id = ?`
      )
      .run(
        later.version,
        hashAt(srv, projectId, later.version),
        projectId,
        revisionId
      );
    // The signed map outranks the chain: no fallback past it.
    await recoveryRefusal(
      laptop.store.recoverRevision!(projectId, revisionId),
      'revision-mismatch'
    );
  });
});

describe('the commit deadline of pending bodies (#2628)', () => {
  /** Every pending record, aged to exactly `ms` by D1's clock. */
  const ageRecords = (srv: Server, ms: number) => {
    srv.db
      .prepare(
        `UPDATE r2_pending_objects
         SET created_at = CAST(strftime('%s', 'now') AS INTEGER) * 1000 - ?`
      )
      .run(ms);
  };

  async function sweep(srv: Server): Promise<void> {
    const { drainPendingObjects, PENDING_OBJECT_GRACE_MS } =
      await import('@openzcad/cloudflare-adapters');
    await drainPendingObjects(
      srv.env.DB as D1Database,
      {
        'project-storage': srv.bucket as never,
        artifacts: srv.bucket as never
      },
      null,
      { olderThanMs: PENDING_OBJECT_GRACE_MS }
    );
  }

  /** Runs `meanwhile` just before the batch carrying `marker`. */
  function atCommit(
    srv: Server,
    marker: string,
    meanwhile: () => Promise<void> | void
  ) {
    const db = srv.env.DB as D1Database;
    const batch = db.batch.bind(db);
    let armed = true;
    db.batch = async (statements: D1PreparedStatement[]) => {
      if (
        armed &&
        statements.some((statement) =>
          (statement as unknown as { sql?: string }).sql?.includes(marker)
        )
      ) {
        armed = false;
        await meanwhile();
      }
      return batch(statements);
    };
    return {
      fired: () => !armed,
      restore: () => {
        db.batch = batch;
      }
    };
  }

  const bodiesUnder = (srv: Server, prefix: string) =>
    [...srv.bucket.objects.keys()].filter((key) => key.startsWith(prefix));

  const headBody = (srv: Server, projectId: string, version: number) =>
    rows<{ envelope_key: string | null }>(
      srv,
      `SELECT envelope_key FROM e2ee_project_versions
       WHERE project_id = ? AND document_version = ?`,
      projectId,
      version
    )[0]?.envelope_key ?? null;

  it('refuses a save stalled to its deadline with the retryable 503, and the sweep reclaims its body', async () => {
    const { PENDING_OBJECT_COMMIT_DEADLINE_MS, PENDING_OBJECT_GRACE_MS } =
      await import('@openzcad/cloudflare-adapters');
    const srv = server();
    const { projectId, version, hand, prefix } = await largeNext(srv);
    // Its own rollback cannot delete the body: only the sweep can.
    const deleteMock = srv.bucket.delete as unknown as Mock<
      (key: string) => Promise<void>
    >;
    const remove = deleteMock.getMockImplementation()!;
    deleteMock.mockImplementation(async () => {
      throw new Error('R2 is down');
    });
    const stall = atCommit(srv, 'UPDATE projects SET document_version', () =>
      ageRecords(srv, PENDING_OBJECT_COMMIT_DEADLINE_MS)
    );
    let response: Response;
    try {
      response = await putVersion(srv, projectId, hand);
    } finally {
      stall.restore();
      deleteMock.mockImplementation(remove);
    }
    expect(stall.fired()).toBe(true);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      code: 'PROJECT_STORAGE_UNAVAILABLE'
    });
    expect(headBody(srv, projectId, version)).toBeNull();
    const [body] = bodiesUnder(srv, `${prefix}.`);
    expect(body).toBeTruthy();
    // Past the deadline but inside the grace: nothing commits it, and the
    // sweep leaves it for now.
    ageRecords(srv, PENDING_OBJECT_GRACE_MS - 60_000);
    await sweep(srv);
    expect(srv.bucket.objects.has(body!)).toBe(true);
    ageRecords(srv, PENDING_OBJECT_GRACE_MS);
    await sweep(srv);
    expect(bodiesUnder(srv, `${prefix}.`)).toEqual([]);
    expect(rows(srv, 'SELECT * FROM r2_pending_objects')).toEqual([]);
    // The same save, retried, commits.
    expect((await putVersion(srv, projectId, hand)).status).toBe(200);
    expect(headBody(srv, projectId, version)).toMatch(`${prefix}.`);
  });

  it('commits a save before its deadline and keeps its body, though the sweep runs before and after its commit', async () => {
    const { PENDING_OBJECT_COMMIT_DEADLINE_MS } =
      await import('@openzcad/cloudflare-adapters');
    const srv = server();
    const { projectId, version, hand, prefix } = await largeNext(srv);
    const stall = atCommit(
      srv,
      'UPDATE projects SET document_version',
      async () => {
        ageRecords(srv, PENDING_OBJECT_COMMIT_DEADLINE_MS - 60_000);
        await sweep(srv);
        expect(bodiesUnder(srv, `${prefix}.`)).toHaveLength(1);
      }
    );
    let response: Response;
    try {
      response = await putVersion(srv, projectId, hand);
    } finally {
      stall.restore();
    }
    expect(stall.fired()).toBe(true);
    expect(response.status, await response.clone().text()).toBe(200);
    const body = headBody(srv, projectId, version)!;
    expect(body.startsWith(`${prefix}.`)).toBe(true);
    srv.db.prepare('UPDATE r2_pending_objects SET created_at = 0').run();
    await sweep(srv);
    expect(new Uint8Array(srv.bucket.objects.get(body)!)).toEqual(
      new Uint8Array(hand.envelope)
    );
  });

  it('refuses an encrypted create stalled to its deadline, and commits one before it', async () => {
    const { PENDING_OBJECT_COMMIT_DEADLINE_MS, PENDING_OBJECT_GRACE_MS } =
      await import('@openzcad/cloudflare-adapters');
    const srv = server();
    const laptop = device(srv, owner, 'owner_laptop');
    const document = largeDocument('Stalled');
    const create = () =>
      laptop.store.createProject({
        name: 'Stalled',
        initialDocument: document
      });
    const prefix = `e2ee/${document.projectId}/v/`;
    const late = atCommit(srv, 'INSERT INTO projects', () =>
      ageRecords(srv, PENDING_OBJECT_COMMIT_DEADLINE_MS)
    );
    try {
      await apiRefusal(create(), 503, 'PROJECT_STORAGE_UNAVAILABLE');
    } finally {
      late.restore();
    }
    expect(late.fired()).toBe(true);
    expect(
      rows(srv, 'SELECT id FROM projects WHERE id = ?', document.projectId)
    ).toEqual([]);
    // Its own rollback removed the body; nothing is left for the sweep.
    expect(bodiesUnder(srv, prefix)).toEqual([]);
    // In time, though the sweep runs meanwhile and right after.
    const early = atCommit(srv, 'INSERT INTO projects', async () => {
      ageRecords(srv, PENDING_OBJECT_COMMIT_DEADLINE_MS - 60_000);
      await sweep(srv);
      expect(bodiesUnder(srv, prefix)).toHaveLength(1);
    });
    try {
      await create();
    } finally {
      early.restore();
    }
    expect(early.fired()).toBe(true);
    const body = headBody(srv, document.projectId, document.version)!;
    expect(body.startsWith(prefix)).toBe(true);
    ageRecords(srv, PENDING_OBJECT_GRACE_MS);
    await sweep(srv);
    expect(srv.bucket.objects.has(body)).toBe(true);
  }, 60_000);
});
