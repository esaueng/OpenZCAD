/**
 * Encrypted projects' MLS groups (ADR-024 Phase 4, solo groups; roadmap
 * L11): the sequencer, the leaf registry and the project key store, under
 * `/api/e2ee/projects/:id/…`. The Worker is the Delivery Service here. It
 * picks the first Commit for each epoch and refuses the rest (RFC 9420 §14:
 * the loser rebases), keeps the newest GroupInfo for an owner device's
 * external Commit, and stores what the browsers wrapped, signed and
 * encrypted. It never sees a project key, a rejoin PSK or an MLS secret.
 *
 * It still checks what it can, as defense in depth: the sender is a device
 * the caller's newest device list certifies (a read-only approved device
 * holds no leaf, decision D4), every write names the epoch it builds on, a
 * Commit lands together with everything its new epoch needs (GroupInfo,
 * project key and rejoin PSK under the account key, key archive) in one D1
 * batch or not at all, and archives carry the key-archive header for this
 * project and epoch. Browsers verify all of it themselves.
 *
 * Served by `handleE2eeRequest`, which has applied the key rollout gate,
 * key-table readiness and, for writes, the session/erasure write
 * authorization. Here: E2EE_PROJECTS_ENABLED, migrations 0031 and 0032
 * (503 without them), format-2 projects only. Since slice 5-2 every member
 * (`project_members`) reads the group and sends Commits, and posts its own
 * account-wrapped keys for an epoch (`POST …/keys`); only the owner creates
 * the group.
 */
import { readBoundedRequestText } from './requestBody';
import {
  fromBase64Url,
  parseEnvelope,
  publicKeyHash,
  verifyMlsCommitSubmission,
  MLS_COMMIT_SIGNATURE_BYTES
} from '@openzcad/crypto';
import { isPqDeviceListEntry } from '@openzcad/crypto/post-quantum';
import type {
  E2eeDeviceListHead,
  E2eeKeyArchiveRecord,
  E2eeKeyArchivesResponse,
  E2eeMlsCommitKind,
  E2eeMlsCommitRecord,
  E2eeMlsCommitResponse,
  E2eeMlsCommitsResponse,
  E2eeProjectGroupRecord,
  E2eeProjectGroupResponse,
  E2eeProjectKeyPurpose,
  E2eeProjectKeyUploadResponse,
  E2eeProjectKeyWrap,
  E2eeProjectKeysResponse,
  E2eeProjectLeafInput,
  E2eeProjectLeafRecord,
  E2eeProjectLeavesResponse
} from '@openzcad/shared';
import {
  isE2eeCommitSignatureStorageReady,
  isE2eeHistoryStorageReady,
  isE2eeProjectGroupStorageReady,
  isE2eeProjectAuthorityStorageReady,
  isProjectStorageFormatReady,
  projectSharingPreferenceEnabledSql,
  stagedForEncryptionSql
} from '@openzcad/cloudflare-adapters';
import { prepareAddCommit, type PreparedAdd } from './e2eeInvitations';
import { prepareMembershipCommit } from './e2eeMembership';
import { admitHistory, type HistoryAdmission } from './e2eeHistoryStorage';
import { judgeViewerCommit } from './e2eeCommitAuthority';
import {
  parseCommitFrame,
  parseGroupInfoContext,
  projectGroupId
} from '../src/lib/e2ee/mls/epochRoles';
import {
  listProposals,
  pendingProposalCount,
  postProposal,
  prepareProposalSettlement
} from './e2eeProposals';
import {
  E2EE_COMMIT_ROLE_FORBIDDEN,
  E2EE_MIGRATION_CODES
} from '@openzcad/shared';
import { checkStagingLease, type StagingLease } from './e2eeMigrationLease';
import {
  ACCOUNT_KEY_STALE_CODE,
  decodeStoredEntry,
  epochWrapFence,
  isEpochWrapRefusal,
  refuseIfEpochWrapFenced,
  requireEpochWrapKey
} from './e2eePqAccountKeys';

import { SHELF_PATH } from '../src/lib/e2ee/shelfProtocol';

export const E2EE_PROJECT_ROUTE =
  /^\/api\/e2ee\/projects\/([^/]+)\/(mls\/commits|mls\/group-info|mls\/leaves|mls\/proposals|keys|keys\/archives|authority)$/;

/** True for any path under the encrypted-project prefix, known or not. */
export function isE2eeProjectPath(pathname: string): boolean {
  return pathname.startsWith('/api/e2ee/projects/');
}

/** Raw sizes (judgment): solo trees are a few KiB; Phase 5 groups grow. */
const MAX_MLS_MESSAGE_BYTES = 256 * 1024;
/** A key-archive envelope: 1 MiB of plaintext plus framing (header.ts). */
const MAX_ARCHIVE_ENVELOPE_BYTES = 1024 * 1024 + 4176;
const MAX_BODY_CHARS = 2_400_000;
const WRAP_BYTES = 41;
const LEAF_KEY_BYTES = 65;
const LEAF_CERTIFICATION_BYTES = 73;
const LEAF_CERTIFICATION_VERSION = 2;
const VERSION_SIGNATURE_BYTES = 73;
const MAX_ID_LENGTH = 128;
const MAX_U32 = 0xffffffff;
const COMMITS_PAGE = 100;
const WRAPS_PAGE = 500;
const ARCHIVES_PAGE = 32;
const MAX_LEAVES = 1000;

export class RouteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {}
  ) {
    super(message);
  }
}

export function refuse(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>
): never {
  throw new RouteError(status, code, message, extra);
}

export function invalid(message: string): never {
  refuse(400, 'E2EE_REQUEST_INVALID', message);
}

export function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}

// --- Input -----------------------------------------------------------------

async function readBody(request: Request): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? '0') > MAX_BODY_CHARS) {
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.');
  }
  const text = await readBoundedRequestText(request, MAX_BODY_CHARS, () =>
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.')
  );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid('Body must be JSON');
  }
  return record(value, 'Body');
}

export function record(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    invalid(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Base64url text whose bytes have an exact or maximum length. */
export function bytesField(
  value: unknown,
  what: string,
  length: { exact?: number; max?: number }
): { text: string; bytes: Uint8Array } {
  if (typeof value !== 'string' || value.length === 0) {
    invalid(`${what} must be base64url text`);
  }
  const max = length.exact ?? length.max!;
  if (value.length > Math.ceil((max * 4) / 3)) invalid(`${what} is too long`);
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(value);
  } catch {
    invalid(`${what} is not base64url`);
  }
  if (bytes.byteLength === 0) invalid(`${what} is empty`);
  if (length.exact !== undefined && bytes.byteLength !== length.exact) {
    invalid(`${what} must be ${length.exact} bytes`);
  }
  return { text: value, bytes };
}

export function idField(value: unknown, what: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_ID_LENGTH ||
    !/^[\x21-\x7e]+$/.test(value)
  ) {
    invalid(
      `${what} must be a printable id of at most ${MAX_ID_LENGTH} characters`
    );
  }
  return value;
}

export function uintField(
  value: unknown,
  what: string,
  max = Number.MAX_SAFE_INTEGER
) {
  if (
    !Number.isSafeInteger(value) ||
    (value as number) < 0 ||
    (value as number) > max
  ) {
    invalid(`${what} must be a non-negative integer`);
  }
  return value as number;
}

export function queryUint(url: URL, name: string): number | null {
  const raw = url.searchParams.get(name);
  if (raw === null) return null;
  if (!/^\d{1,15}$/.test(raw))
    invalid(`${name} must be a non-negative integer`);
  return Number(raw);
}

/** A device-list head a request states (`E2eeDeviceListHead`). */
function deviceListField(value: unknown): E2eeDeviceListHead {
  const head = record(value, 'deviceList');
  return {
    generation: uintField(head.generation, 'deviceList.generation'),
    headSequence: uintField(head.headSequence, 'deviceList.headSequence')
  };
}

export function leafField(value: unknown): E2eeProjectLeafInput {
  const leaf = record(value, 'leaf');
  const key = bytesField(leaf.leafKey, 'leaf.leafKey', {
    exact: LEAF_KEY_BYTES
  });
  if (key.bytes[0] !== 0x04)
    invalid('leaf.leafKey must be an uncompressed P-256 key');
  const certification = bytesField(leaf.certification, 'leaf.certification', {
    exact: LEAF_CERTIFICATION_BYTES
  });
  if (certification.bytes[0] !== LEAF_CERTIFICATION_VERSION) {
    invalid('leaf.certification must be a version 2 leaf certification');
  }
  return { leafKey: key.text, certification: certification.text };
}

export interface CurrentAccountKey {
  generation: number;
  headSequence: number;
  /** The device's certified signing key (65-byte P-256 point). */
  signingKey: Uint8Array;
}

/**
 * Exactly one project-key and one rejoin-psk wrap for `keyEpoch`, under the
 * caller's current identity generation.
 */
export function wrapsField(
  value: unknown,
  keyEpoch: number,
  account: CurrentAccountKey
): E2eeProjectKeyWrap[] {
  if (!Array.isArray(value) || value.length !== 2) {
    invalid('wraps must hold the project key and the rejoin PSK');
  }
  const wraps = value.map((item, index): E2eeProjectKeyWrap => {
    const wrap = record(item, `wraps[${index}]`);
    const purpose = wrap.purpose;
    if (purpose !== 'project-key' && purpose !== 'rejoin-psk') {
      invalid(`wraps[${index}].purpose must be project-key or rejoin-psk`);
    }
    if (wrap.keyEpoch !== keyEpoch) {
      invalid(`wraps[${index}] must be for key epoch ${keyEpoch}`);
    }
    const generation = uintField(
      wrap.accountKeyGeneration,
      `wraps[${index}].accountKeyGeneration`
    );
    const sequence = uintField(
      wrap.accountKeySequence,
      `wraps[${index}].accountKeySequence`
    );
    if (generation < account.generation) {
      // An identity replacement landed since the device read its key: the
      // same retryable refusal as a rotated key, so the client keeps the
      // epoch material and wraps it again under the reloaded key.
      throw new RouteError(
        409,
        ACCOUNT_KEY_STALE_CODE,
        'The account key changed. Reload it and send these keys again.',
        { accountKeyGeneration: account.generation }
      );
    }
    if (generation !== account.generation || sequence > account.headSequence) {
      invalid(`wraps[${index}] must be under the current account key`);
    }
    return {
      keyEpoch,
      purpose,
      accountKeyGeneration: generation,
      accountKeySequence: sequence,
      wrapped: bytesField(wrap.wrapped, `wraps[${index}].wrapped`, {
        exact: WRAP_BYTES
      }).text
    };
  });
  if (new Set(wraps.map((wrap) => wrap.purpose)).size !== 2) {
    invalid('wraps must hold the project key and the rejoin PSK');
  }
  return wraps;
}

/** The key archive for `keyEpoch`, signed by the sending device. */
export function archiveField(
  value: unknown,
  projectId: string,
  keyEpoch: number,
  deviceId: string
): E2eeKeyArchiveRecord {
  const archive = record(value, 'archive');
  if (archive.keyEpoch !== keyEpoch) {
    invalid(`archive must be for key epoch ${keyEpoch}`);
  }
  if (archive.signerDeviceId !== deviceId) {
    invalid('archive must be signed by the sending device');
  }
  const envelope = bytesField(archive.envelope, 'archive.envelope', {
    max: MAX_ARCHIVE_ENVELOPE_BYTES
  });
  let header: ReturnType<typeof parseEnvelope>['header'];
  try {
    header = parseEnvelope(envelope.bytes).header;
  } catch {
    invalid('archive.envelope is not an envelope');
  }
  if (
    header.class !== 'project' ||
    header.kind !== 'key-archive' ||
    header.projectId !== projectId ||
    header.keyEpoch !== keyEpoch
  ) {
    invalid(
      `archive.envelope must be this project's key archive for key epoch ${keyEpoch}`
    );
  }
  return {
    keyEpoch,
    envelope: envelope.text,
    wrappedVersionKey: bytesField(
      archive.wrappedVersionKey,
      'archive.wrappedVersionKey',
      { exact: WRAP_BYTES }
    ).text,
    signature: bytesField(archive.signature, 'archive.signature', {
      exact: VERSION_SIGNATURE_BYTES
    }).text,
    signerDeviceId: deviceId
  };
}

// --- Access ----------------------------------------------------------------

interface ProjectRow {
  user_id: string;
  storage_format: number | null;
  status: string | null;
  member: number;
}

/** A caller's role in an encrypted project, as the server mirrors it. */
export type EncryptedProjectRole = 'owner' | 'editor' | 'viewer';

/**
 * What a route needs of the caller (slice 5-2): `read` any member (and the
 * owner); `write` the owner or an editor (document versions, content
 * blobs, project info and measurements); `commit` any member, since every
 * member's browser runs the MLS policy that decides what a Commit may do.
 * A viewer's Commit is further limited to its own leaves and members'
 * own departures (ADR-024, Amendment 2026-12-04: Commit authority by role;
 * `submitCommit`).
 */
export type EncryptedProjectNeed = 'read' | 'write' | 'commit';

export interface EncryptedProjectAccess {
  readonly role: EncryptedProjectRole;
  readonly ownerUserId: string;
  /**
   * Slice 7-1: a plaintext project the owner is staging for encryption,
   * under this live lease. Its writes carry {@link projectFence}'s staged
   * fence instead of the format-2 ones.
   */
  readonly staging?: StagingLease;
}

/**
 * The caller's access to a live format-2 project, by its owner and
 * `project_members` (slice 5-2). The server's roles are defense in depth:
 * browsers check each version's author against the MLS roles of its epoch.
 * With `allowDeleted` (reads, slice 4-8) the owner, and only the owner,
 * also reaches a project in the recycle bin. A viewer's write is refused
 * with 403 `E2EE_PROJECT_READ_ONLY`; anyone without access learns nothing.
 */
export async function requireEncryptedProjectAccess(
  db: D1Database,
  userId: string,
  projectId: string,
  need: EncryptedProjectNeed,
  options: {
    allowDeleted?: boolean;
    /**
     * Slice 7-1: the migration lease the request names (only while
     * E2EE_MIGRATION_ENABLED is on). With it, the owner of a plaintext
     * project staged for encryption under that live lease gets owner
     * access to its staged rows.
     */
    migrationLease?: string | null;
  } = {}
): Promise<EncryptedProjectAccess> {
  const row = await db
    .prepare(
      `SELECT p.user_id, p.storage_format, p.status,
         (SELECT m.role FROM project_members m
          WHERE m.project_id = p.id AND m.user_id = ?
            AND ${projectSharingPreferenceEnabledSql('p')}) AS member_role
       FROM projects p WHERE p.id = ?`
    )
    .bind(userId, projectId)
    .first<{
      user_id: string;
      storage_format: number | null;
      status: string | null;
      member_role: string | null;
    }>();
  const notFound = (): never =>
    refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  if (!row) return notFound();
  const role: EncryptedProjectRole | null =
    row.user_id === userId
      ? 'owner'
      : row.member_role === 'editor' || row.member_role === 'viewer'
        ? row.member_role
        : null;
  if (!role) return notFound();
  if (
    row.status === 'deleted' &&
    (options.allowDeleted !== true || role !== 'owner')
  ) {
    return notFound();
  }
  if (row.storage_format !== 2) {
    if (
      options.migrationLease &&
      role === 'owner' &&
      row.status !== 'deleted'
    ) {
      const staging = await checkStagingLease(
        db,
        projectId,
        userId,
        options.migrationLease
      );
      if (staging?.kind === 'held') {
        return { role, ownerUserId: row.user_id, staging: staging.lease };
      }
      if (staging?.kind === 'lost') {
        refuse(
          409,
          E2EE_MIGRATION_CODES.leaseLost,
          'This project’s migration lease lapsed or moved to another device. Start the migration again to resume.'
        );
      }
    }
    refuse(
      409,
      'E2EE_PROJECT_NOT_ENCRYPTED',
      'This project is not end-to-end encrypted.'
    );
  }
  if (need === 'write' && role === 'viewer') {
    refuse(
      403,
      'E2EE_PROJECT_READ_ONLY',
      'Viewers can read this encrypted project but cannot change it.'
    );
  }
  return { role, ownerUserId: row.user_id };
}

/**
 * The member fences inside write statements (slice 5-2), each bound with
 * `fenceBinds(projectId, userId)`: a live format-2 project the caller owns
 * or is a member of (`MEMBER_FENCE`), or owns or edits (`WRITER_FENCE`).
 */
const fenceOf = (roles: string) => `EXISTS (SELECT 1 FROM projects fp
  WHERE fp.id = ? AND fp.storage_format = 2 AND fp.status <> 'deleted'
    AND NOT EXISTS (SELECT 1 FROM project_copy_cleanup_claims cleanup
      WHERE cleanup.project_id = fp.id)
    AND (fp.user_id = ? OR (
      ${projectSharingPreferenceEnabledSql('fp')}
      AND EXISTS (SELECT 1 FROM project_members fm
        WHERE fm.project_id = fp.id AND fm.user_id = ?${roles}))))`;
export const MEMBER_FENCE = fenceOf('');
export const WRITER_FENCE = fenceOf(" AND fm.role = 'editor'");
export const fenceBinds = (projectId: string, userId: string) =>
  [projectId, userId, userId] as const;

/** A fence inside a write statement, with its binds. */
export interface SqlFence {
  readonly sql: string;
  readonly binds: readonly unknown[];
}

/**
 * Slice 7-1: the owner's live plaintext project, staged for encryption
 * under the request's lease, which is still live. Bound with the project
 * id, the owner, the lease id and the time the lease was checked at.
 */
const STAGED_FENCE = `EXISTS (SELECT 1 FROM projects fp
  WHERE fp.id = ? AND fp.user_id = ? AND fp.storage_format = 1
    AND fp.status <> 'deleted' AND ${stagedForEncryptionSql('fp')})`;

/**
 * The fence a write for `access` carries: `member` (MEMBER_FENCE),
 * `writer` (WRITER_FENCE) or `owner` (PROJECT_FENCE) on an encrypted
 * project, and on a project being staged for encryption (slice 7-1) the
 * staged fence on the lease, whatever the kind: only its owner's lease
 * holder writes there.
 */
export function projectFence(
  access: EncryptedProjectAccess | undefined,
  projectId: string,
  userId: string,
  kind: 'member' | 'writer' | 'owner'
): SqlFence {
  if (access?.staging) {
    return {
      sql: STAGED_FENCE,
      binds: [projectId, userId, access.staging.leaseId, access.staging.now]
    };
  }
  if (kind === 'owner') {
    return { sql: PROJECT_FENCE, binds: [projectId, userId] };
  }
  return {
    sql: kind === 'writer' ? WRITER_FENCE : MEMBER_FENCE,
    binds: fenceBinds(projectId, userId)
  };
}

/**
 * Owner of a live format-2 project; anything else is refused. With
 * `allowDeleted` (reads, slice 4-8) the owner also reaches a project in the
 * recycle bin, as the plaintext routes let an owner read one; writes keep
 * refusing it.
 */
export async function requireOwnedEncryptedProject(
  db: D1Database,
  userId: string,
  projectId: string,
  options: { allowDeleted?: boolean } = {}
): Promise<void> {
  const row = await db
    .prepare(
      `SELECT p.user_id, p.storage_format, p.status,
         EXISTS (SELECT 1 FROM project_members m
                 WHERE m.project_id = p.id AND m.user_id = ?) AS member
       FROM projects p WHERE p.id = ?`
    )
    .bind(userId, projectId)
    .first<ProjectRow>();
  const notFound = (): never =>
    refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
  if (
    !row ||
    (row.status === 'deleted' &&
      (options.allowDeleted !== true || row.user_id !== userId))
  ) {
    return notFound();
  }
  if (row.user_id !== userId) {
    // A member learns only that this is owner-only; anyone else learns nothing.
    if (row.member) {
      refuse(
        403,
        'E2EE_PROJECT_OWNER_ONLY',
        'Only the owner can do this in an encrypted project.'
      );
    }
    return notFound();
  }
  if (row.storage_format !== 2) {
    refuse(
      409,
      'E2EE_PROJECT_NOT_ENCRYPTED',
      'This project is not end-to-end encrypted.'
    );
  }
}

/** The same ownership and format, inside every write statement. */
export const PROJECT_FENCE = `EXISTS (SELECT 1 FROM projects
  WHERE id = ? AND user_id = ? AND storage_format = 2 AND status <> 'deleted')`;

/**
 * Holds while the caller's device list is still the head a signer was
 * checked against (`requireCertifiedDevice`): a write fenced by it cannot
 * land after a removal of its signer, whose own write refuses once the
 * device signed anything (`e2ee.ts`).
 */
export function deviceListUnchanged(
  userId: string,
  key: { generation: number; headSequence: number }
): { sql: string; binds: (string | number)[] } {
  return {
    sql: `(SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
          AND (SELECT MAX(sequence) FROM e2ee_device_list_entries
               WHERE user_id = ? AND generation = ?) = ?`,
    binds: [userId, key.generation, userId, key.generation, key.headSequence]
  };
}

/** Whether the caller's device list moved past `key`. */
export async function deviceListMoved(
  db: D1Database,
  userId: string,
  key: { generation: number; headSequence: number }
): Promise<boolean> {
  const fence = deviceListUnchanged(userId, key);
  const row = await db
    .prepare(`SELECT (${fence.sql}) AS same`)
    .bind(...fence.binds)
    .first<{ same: number | null }>();
  return row?.same !== 1;
}

export function refuseDeviceListMoved(): never {
  refuse(
    409,
    'E2EE_DEVICE_LIST_CHANGED',
    'Your devices changed while this was saving. Save again.'
  );
}

/**
 * The sending device is certified in the caller's newest device list:
 * listed, so not revoked, and not a read-only approved device (decision D4:
 * those read project keys through account-key wraps and hold no leaves).
 * Returns the current account-key position for checking wraps.
 */
export async function requireCertifiedDevice(
  db: D1Database,
  userId: string,
  deviceId: string
): Promise<CurrentAccountKey> {
  return certifiedDevice(
    db,
    userId,
    async (device) => device.deviceId === deviceId
  );
}

/**
 * Like `requireCertifiedDevice`, for a statement that names its signer
 * only by the hash of its signing key: a device the newest list no longer
 * certifies cannot sign for the account.
 */
export async function requireCertifiedSigner(
  db: D1Database,
  userId: string,
  signingKeyHash: Uint8Array
): Promise<CurrentAccountKey> {
  return certifiedDevice(db, userId, async (device) => {
    const hash = await publicKeyHash(device.signingKey);
    return (
      hash.length === signingKeyHash.length &&
      hash.every((byte, index) => byte === signingKeyHash[index])
    );
  });
}

/**
 * `requireCertifiedSigner`, with what an account-scoped signature needs on
 * top: whether the account is past its post-quantum floor (its newest
 * entry is a version 4 one) and, if so, the signer's certified
 * post-quantum key hashes (null for a pending device).
 */
export async function requireCertifiedAccountSigner(
  db: D1Database,
  userId: string,
  signingKeyHash: Uint8Array
): Promise<
  CurrentAccountKey & {
    postFloor: boolean;
    pq: { mlDsaKeyHash: Uint8Array; mlKemKeyHash: Uint8Array } | null;
    /** The newest entry's account key commitment. */
    accountKeyCommitment: Uint8Array;
  }
> {
  return certifiedDevice(db, userId, async (device) => {
    const hash = await publicKeyHash(device.signingKey);
    return (
      hash.length === signingKeyHash.length &&
      hash.every((byte, index) => byte === signingKeyHash[index])
    );
  });
}

async function certifiedDevice(
  db: D1Database,
  userId: string,
  matches: (device: {
    deviceId: string;
    signingKey: Uint8Array;
  }) => Promise<boolean>
): Promise<
  CurrentAccountKey & {
    postFloor: boolean;
    pq: { mlDsaKeyHash: Uint8Array; mlKemKeyHash: Uint8Array } | null;
    /** The newest entry's account key commitment. */
    accountKeyCommitment: Uint8Array;
  }
> {
  const head = await db
    .prepare(
      `SELECT e.generation, e.sequence, e.entry
       FROM e2ee_device_list_entries e
       WHERE e.user_id = ? AND e.generation =
         (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)
       ORDER BY e.sequence DESC LIMIT 1`
    )
    .bind(userId, userId)
    .first<{ generation: number; sequence: number; entry: string }>();
  let listed: Uint8Array | null = null;
  let postFloor = false;
  let pq: { mlDsaKeyHash: Uint8Array; mlKemKeyHash: Uint8Array } | null = null;
  let accountKeyCommitment: Uint8Array = new Uint8Array(0);
  if (head) {
    try {
      // A switched account's head is a version 4 entry.
      const entry = decodeStoredEntry(fromBase64Url(head.entry));
      postFloor = isPqDeviceListEntry(entry);
      accountKeyCommitment = entry.accountKeyCommitment;
      for (const device of entry.devices) {
        if (await matches(device)) {
          listed = device.signingKey;
          pq = 'pq' in device ? (device.pq ?? null) : null;
          break;
        }
      }
    } catch {
      listed = null;
    }
  }
  if (!head || !listed) {
    refuse(
      403,
      'E2EE_DEVICE_NOT_CERTIFIED',
      'Only a device certified in your device list can hold a leaf in an encrypted project.'
    );
  }
  return {
    generation: head.generation,
    headSequence: head.sequence,
    signingKey: listed,
    postFloor,
    pq,
    accountKeyCommitment
  };
}

// --- Rows ------------------------------------------------------------------

export interface GroupRow {
  group_id: string;
  generation: number;
  key_epoch_base: number;
  epoch: number;
  group_info: string;
  group_info_epoch: number;
  initial_group_info: string;
  updated_at: string;
}

interface CommitRow {
  epoch: number;
  kind: E2eeMlsCommitKind;
  sender_user_id: string | null;
  sender_device_id: string | null;
  message: string;
  created_at: string;
}

export const groupRecord = (row: GroupRow): E2eeProjectGroupRecord => ({
  groupId: row.group_id,
  generation: row.generation,
  keyEpochBase: row.key_epoch_base,
  epoch: row.epoch,
  groupInfo: row.group_info,
  groupInfoEpoch: row.group_info_epoch,
  initialGroupInfo: row.initial_group_info,
  updatedAt: row.updated_at
});

const commitRecord = (row: CommitRow): E2eeMlsCommitRecord => ({
  epoch: row.epoch,
  kind: row.kind,
  senderUserId: row.sender_user_id,
  senderDeviceId: row.sender_device_id,
  message: row.message,
  createdAt: row.created_at
});

async function groupRow(
  db: D1Database,
  projectId: string
): Promise<GroupRow | null> {
  return db
    .prepare(
      `SELECT group_id, generation, key_epoch_base, epoch, group_info,
              group_info_epoch, initial_group_info, updated_at
       FROM e2ee_project_groups WHERE project_id = ?`
    )
    .bind(projectId)
    .first<GroupRow>();
}

async function requireGroup(db: D1Database, projectId: string) {
  const row = await groupRow(db, projectId);
  if (!row) {
    refuse(
      404,
      'E2EE_GROUP_NOT_FOUND',
      'This encrypted project has no MLS group yet.'
    );
  }
  return row;
}

async function commitRow(
  db: D1Database,
  projectId: string,
  epoch: number
): Promise<CommitRow | null> {
  return db
    .prepare(
      `SELECT epoch, kind, sender_user_id, sender_device_id, message, created_at
       FROM e2ee_mls_commits WHERE project_id = ? AND epoch = ?`
    )
    .bind(projectId, epoch)
    .first<CommitRow>();
}

async function epochTaken(
  db: D1Database,
  projectId: string,
  epoch: number
): Promise<never> {
  const winner = await commitRow(db, projectId, epoch);
  refuse(
    409,
    'EPOCH_TAKEN',
    'Another Commit was accepted for this epoch. Process it and try again.',
    winner ? { winner: commitRecord(winner) } : {}
  );
}

/**
 * A Commit that lost its epoch to one that landed after this request read
 * the group: answers 409 EPOCH_TAKEN with the stored winner, so the sender
 * can discard its Commit and rebase, exactly as when the read already saw
 * the winner. Returns when no Commit holds the epoch.
 */
async function refuseIfEpochTaken(
  db: D1Database,
  projectId: string,
  epoch: number
): Promise<void> {
  if (await commitRow(db, projectId, epoch)) {
    await epochTaken(db, projectId, epoch);
  }
}

// --- Writes ----------------------------------------------------------------

export interface Authorization {
  sql: string;
  binds: readonly unknown[];
  /**
   * The same authority judged when a single statement executes rather than
   * at admission (`E2eeWriteAuthorization.statement`), where available.
   */
  statement?: { readonly sql: string; readonly binds: readonly unknown[] };
}

/**
 * `authorization` judged as the statement it is placed in executes (session
 * expiry by the database's clock, `liveCredentialSql`), where the
 * authorization carries that form; otherwise unchanged. For a write that is
 * one statement, or the one statement that gates a batch whose other
 * statements are chained on it (`CHAINED`): a request that stalls past its
 * session's expiry then writes nothing, and the batch still cannot land in
 * part. A batch of independently fenced statements keeps the admission-time
 * `sql`, so its statements agree on one instant.
 */
export function executionAuthorization(
  authorization: Authorization
): Authorization {
  return authorization.statement ?? authorization;
}

/** Each later statement lands only if the one before it changed one row. */
export const CHAINED = 'changes() = 1';

export function insertLeaf(
  db: D1Database,
  projectId: string,
  userId: string,
  deviceId: string,
  leaf: E2eeProjectLeafInput,
  now: string
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO e2ee_project_leaves
         (project_id, user_id, device_id, leaf_key, certification, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${CHAINED}`
    )
    .bind(projectId, userId, deviceId, leaf.leafKey, leaf.certification, now);
}

/**
 * The inserts of a write's epoch-key and rejoin-PSK wraps, each chained on
 * the statement before it. Every caller checks `requireEpochWrapKey` first
 * and fences the batch's first statement on `epochWrapFence` (ADR-024,
 * the epoch-wrap fence): a chained insert that the fence alone refused
 * would leave the statements before it landed.
 */
export function insertWraps(
  db: D1Database,
  projectId: string,
  userId: string,
  wraps: readonly E2eeProjectKeyWrap[],
  now: string
): D1PreparedStatement[] {
  return wraps.map((wrap) =>
    db
      .prepare(
        `INSERT INTO e2ee_project_keys
           (user_id, project_id, key_epoch, purpose, account_key_generation,
            account_key_sequence, wrapped, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${CHAINED}`
      )
      .bind(
        userId,
        projectId,
        wrap.keyEpoch,
        wrap.purpose,
        wrap.accountKeyGeneration,
        wrap.accountKeySequence,
        wrap.wrapped,
        now
      )
  );
}

export function insertArchive(
  db: D1Database,
  projectId: string,
  archive: E2eeKeyArchiveRecord,
  writer: HistoryAdmission['writer'],
  now: string
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO e2ee_key_archives
         (project_id, key_epoch, envelope, wrapped_version_key, signature,
          signer_device_id, created_at, writer_user_id, stored_bytes)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${CHAINED}`
    )
    .bind(
      projectId,
      archive.keyEpoch,
      archive.envelope,
      archive.wrappedVersionKey,
      archive.signature,
      archive.signerDeviceId,
      now,
      writer.userId,
      writer.bytes
    );
}

export type BatchResult = Awaited<ReturnType<D1Database['batch']>>[number];

/**
 * Runs a write batch; a fence or key conflict becomes a 409. `onConflict`
 * may answer a key conflict more precisely first (it returns to fall back
 * to the generic one).
 */
export async function runBatch(
  db: D1Database,
  statements: D1PreparedStatement[],
  onConflict?: () => Promise<void>
): Promise<BatchResult[]> {
  try {
    return await db.batch(statements);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes('ACCOUNT_ERASURE_IN_PROGRESS')) {
      refuse(
        409,
        'ACCOUNT_ERASURE_IN_PROGRESS',
        'Cloud data deletion is in progress. Retry that deletion before making other cloud changes.'
      );
    }
    // Migrations 0050/0055: a cleanup is removing a stored object under a
    // key this write names (an identical retry's body, a copy's blob).
    if (message.includes('r2_key_deleting')) {
      refuse(
        503,
        'STORAGE_CLEANUP_BUSY',
        'A stored file of this project is still being removed. Try again in a moment.'
      );
    }
    // Migration 0055: this write's body was drained as abandoned before
    // its version could commit; the save stores it again on retry.
    if (message.includes('r2_object_not_pending')) {
      refuse(
        503,
        'PROJECT_STORAGE_UNAVAILABLE',
        'The account copy of this project could not be stored right now. Try again.'
      );
    }
    if (/UNIQUE constraint|PRIMARY KEY|E2EE_GROUP_EPOCH/i.test(message)) {
      await onConflict?.();
      refuse(
        409,
        'E2EE_CONFLICT',
        'This encrypted project changed meanwhile. Reload and try again.'
      );
    }
    throw error;
  }
}

export const allChanged = (results: readonly BatchResult[], count: number) =>
  results.length === count &&
  // These single-row writes can also run triggers, such as access-event
  // retention. D1 counts those writes here. CHAINED uses SQLite changes(),
  // which counts only the direct write.
  results.every((result) => (result.meta?.changes ?? 0) >= 1);

async function createGroup(
  db: D1Database,
  userId: string,
  projectId: string,
  authorization: Authorization,
  body: Record<string, unknown>,
  access?: EncryptedProjectAccess
): Promise<Response> {
  const fence = projectFence(access, projectId, userId, 'owner');
  const groupId = idField(body.groupId, 'groupId');
  const deviceId = idField(body.deviceId, 'deviceId');
  const groupInfo = bytesField(body.groupInfo, 'groupInfo', {
    max: MAX_MLS_MESSAGE_BYTES
  }).text;
  const leaf = leafField(body.leaf);
  const account = await requireCertifiedDevice(db, userId, deviceId);
  const wraps = wrapsField(body.wraps, 0, account);
  await requireEpochWrapKey(db, userId, deviceId, wraps);
  const archive = archiveField(body.archive, projectId, 0, deviceId);
  const history = await admitHistory(
    db,
    userId,
    { archive: archive.envelope, others: [groupInfo, groupInfo] },
    true
  );
  const now = new Date().toISOString();
  // A device removed meanwhile cannot still create the group.
  const signerList = deviceListUnchanged(userId, account);
  const wrapFence = epochWrapFence(userId, wraps);
  // The group row gates the chained leaf, wraps and archive.
  const admitted = executionAuthorization(authorization);
  const results = await runBatch(db, [
    db
      .prepare(
        `INSERT INTO e2ee_project_groups
           (project_id, group_id, generation, key_epoch_base, epoch,
            initial_group_info, group_info, group_info_epoch, updated_at)
         SELECT ?, ?, 0, 0, 0, ?, ?, 0, ?
         WHERE ${admitted.sql} AND ${fence.sql}
           AND NOT EXISTS (SELECT 1 FROM e2ee_project_groups WHERE project_id = ?)
           AND ${signerList.sql} AND ${wrapFence.sql} AND ${history.sql}`
      )
      .bind(
        projectId,
        groupId,
        groupInfo,
        groupInfo,
        now,
        ...admitted.binds,
        ...fence.binds,
        projectId,
        ...signerList.binds,
        ...wrapFence.binds,
        ...history.binds
      ),
    insertLeaf(db, projectId, userId, deviceId, leaf, now),
    ...insertWraps(db, projectId, userId, wraps, now),
    insertArchive(db, projectId, archive, history.writer, now)
  ]);
  if (!allChanged(results, 5)) {
    if (await deviceListMoved(db, userId, account)) refuseDeviceListMoved();
    // A rotation (or the floor) that landed after the check above.
    await refuseIfEpochWrapFenced(db, userId, deviceId, wraps);
    if (await groupRow(db, projectId)) {
      refuse(
        409,
        'E2EE_GROUP_EXISTS',
        'This encrypted project already has an MLS group.'
      );
    }
    await history.explain();
    refuse(
      401,
      'E2EE_SESSION_REQUIRED',
      'Sign in again before changing encryption keys.'
    );
  }
  return json(
    {
      group: groupRecord((await groupRow(db, projectId))!)
    } satisfies E2eeProjectGroupResponse,
    201
  );
}

async function submitCommit(
  db: D1Database,
  userId: string,
  projectId: string,
  authorization: Authorization,
  body: Record<string, unknown>,
  access?: EncryptedProjectAccess
): Promise<Response> {
  if (!(await isE2eeCommitSignatureStorageReady(db))) {
    refuse(
      503,
      'E2EE_UNAVAILABLE',
      'Encrypted projects are unavailable until the database is updated.'
    );
  }
  const epoch = uintField(body.epoch, 'epoch');
  const kind = body.kind;
  if (kind !== 'commit' && kind !== 'external') {
    invalid('kind must be commit or external');
  }
  const deviceId = idField(body.deviceId, 'deviceId');
  const messageField = bytesField(body.message, 'message', {
    max: MAX_MLS_MESSAGE_BYTES
  });
  const message = messageField.text;
  const groupInfoField = bytesField(body.groupInfo, 'groupInfo', {
    max: MAX_MLS_MESSAGE_BYTES
  });
  const groupInfo = groupInfoField.text;
  if (kind === 'external' && body.leaf === undefined) {
    invalid('An external Commit carries the joining device’s leaf');
  }
  const leaf = body.leaf === undefined ? null : leafField(body.leaf);
  const stated =
    body.deviceList === undefined ? null : deviceListField(body.deviceList);
  const account = await requireCertifiedDevice(db, userId, deviceId);
  // The device list the browser built the Commit from must still be the
  // account's (#908 review). A member Commit removes the leaves of every
  // device that list revokes, and `rotationsLanded` counts it as the
  // rotation of a removal: one built before a removal on another device
  // leaves the removed leaf in the group, which then learns the new key,
  // yet would release the rotation fence. The batch below is fenced on
  // `account`, so once equal it lands only while this head holds. A member
  // Commit must state it: one from a page older than the field would be
  // fenced on the head read here instead, and could stand in for a
  // removal's rotation it never carried (#913 review), so it is refused
  // and the page reloads. An External Commit never counts as a rotation
  // and needs none.
  if (
    (kind === 'commit' && !stated) ||
    (stated &&
      (stated.generation !== account.generation ||
        stated.headSequence !== account.headSequence))
  ) {
    refuseDeviceListMoved();
  }
  const group = await requireGroup(db, projectId);
  if (epoch < group.epoch) await epochTaken(db, projectId, epoch);
  if (epoch > group.epoch) {
    refuse(
      409,
      'E2EE_EPOCH_AHEAD',
      `The group is at epoch ${group.epoch}; catch up before committing.`,
      { epoch: group.epoch }
    );
  }
  const keyEpoch = group.key_epoch_base + epoch + 1;
  if (keyEpoch > MAX_U32) invalid('The key epoch is exhausted');
  // The device the request names must have signed exactly this Commit and
  // GroupInfo for this account, project, epoch and kind, with the key its
  // account's device list certifies: a session alone cannot speak for one
  // of the account's devices.
  const signature = await requireCommitSignature(body.signature, account, {
    userId,
    projectId,
    deviceId,
    kind,
    epoch,
    keyEpoch,
    message: messageField.bytes,
    groupInfo: groupInfoField.bytes
  });
  requireCommitFraming(
    projectId,
    epoch,
    kind,
    messageField.bytes,
    groupInfoField.bytes
  );
  // Every proposal pending in this epoch, settled (slice 5-5).
  const settlement = await prepareProposalSettlement(db, {
    projectId,
    epoch,
    keyEpochBase: group.key_epoch_base,
    kind,
    proposals: body.proposals,
    rejectedProposals: body.rejectedProposals
  });
  // Commit authority by role (ADR-024, Amendment 2026-12-04): a viewer
  // changes only its own leaves, and those of members who left by their
  // own signed SelfRemove, read from the Commit's and the stored
  // proposals' bytes, and rejects no proposal. Anything more is the
  // owner's or an editor's, and its
  // fence requires that role when the Commit lands, so a demotion racing
  // it wins.
  const viewerKind = await judgeViewerCommit({
    userId,
    deviceId,
    kind,
    message: messageField.bytes,
    storedGroupInfo: fromBase64Url(group.group_info),
    groupInfo: groupInfoField.bytes,
    applied: settlement.appliedProposals,
    rejected: settlement.rejected.length
  });
  const role = access?.role ?? 'viewer';
  if (role === 'viewer' && !viewerKind.allowed) {
    refuseViewerCommit(viewerKind.reason);
  }
  const fence = projectFence(
    access,
    projectId,
    userId,
    viewerKind.allowed ? 'member' : 'writer'
  );
  const wraps = wrapsField(body.wraps, keyEpoch, account);
  // A pending device makes no Commit, and nothing wraps a new epoch's keys
  // under an account key with a Seal 1 copy (ADR-024 open issue 2).
  await requireEpochWrapKey(db, userId, deviceId, wraps);
  const archive = archiveField(body.archive, projectId, keyEpoch, deviceId);
  // An owner's Add of an invitee (slice 5-3a): exactly the KeyPackages it
  // claimed, checked here and again by the Commit row's own insert.
  const add: PreparedAdd | null =
    body.add === undefined
      ? null
      : await prepareAddCommit(db, {
          userId,
          projectId,
          epoch,
          kind,
          add: body.add,
          // Slice 7-4: a shared plaintext project's member, re-added while
          // it is staged; the cutover mirrors the membership.
          staged: Boolean(access?.staging)
        });
  // The roles of the new epoch, and any role change it states (slice 5-4).
  const membership = await prepareMembershipCommit(db, {
    userId,
    projectId,
    epoch,
    kind,
    storedGroupInfo: group.group_info,
    groupInfo,
    roles: body.roles,
    dropUsers: body.dropUsers,
    invitee: add?.invitee ?? null
  });
  // Bringing in a person stops at the sender's history allowance. Every
  // other Commit may use the reserve, so a full account can still remove
  // people and devices, leave, rotate and rejoin.
  const history = await admitHistory(
    db,
    userId,
    {
      archive: archive.envelope,
      others: [message, groupInfo, ...(add?.welcomes ?? [])],
      replaced: group.group_info.length
    },
    add !== null
  );
  const now = new Date().toISOString();
  // The device was certified in this device-list head; a removal that
  // lands first makes the Commit refuse, so a removed device cannot move
  // the group after its revocation.
  const signerList = deviceListUnchanged(userId, account);
  // D1 accepts at most 100 binds per statement. Legal Add, role/drop and
  // proposal gates can exceed that together. Keep every predicate in this
  // sequencer, but carry their scalar inputs as one JSON value.
  const gateInputs: unknown[] = [];
  const packed = (sql: string, binds: readonly unknown[]): string => {
    const offset = gateInputs.length;
    let index = 0;
    const result = sql.replace(
      /\?/g,
      () => `json_extract(commit_inputs.bindings, '$[${offset + index++}]')`
    );
    if (index !== binds.length) throw new Error('MLS gate binding mismatch');
    gateInputs.push(...binds);
    return result;
  };
  // The sequencer gates every chained statement after it, so it judges the
  // session as it executes.
  const admitted = executionAuthorization(authorization);
  const authorizationSql = packed(admitted.sql, admitted.binds);
  const fenceSql = packed(fence.sql, fence.binds);
  const signerSql = packed(signerList.sql, signerList.binds);
  const wrapFence = epochWrapFence(userId, wraps);
  const wrapFenceSql = packed(wrapFence.sql, wrapFence.binds);
  const addSql = add ? packed(add.gateSql, add.gateBinds) : '';
  const membershipSql = packed(membership.gateSql, membership.gateBinds);
  const settlementSql = packed(settlement.gateSql, settlement.gateBinds);
  const historySql = packed(history.sql, history.binds);
  const statements = [
    // The sequencer: one Commit per epoch, only on top of the current one.
    db
      .prepare(
        `INSERT INTO e2ee_mls_commits
           (project_id, epoch, kind, sender_user_id, sender_device_id, message,
            sender_signature, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ?
         FROM (SELECT ? AS bindings) AS commit_inputs
         WHERE ${authorizationSql} AND ${fenceSql}
           AND EXISTS (SELECT 1 FROM e2ee_project_groups
                       WHERE project_id = ? AND epoch = ? AND key_epoch_base = ?)
           AND ${signerSql} AND ${wrapFenceSql} AND ${historySql}${addSql ? ` AND ${addSql}` : ''}${
             membershipSql ? ` AND ${membershipSql}` : ''
           }${settlementSql ? ` AND ${settlementSql}` : ''}`
      )
      .bind(
        projectId,
        epoch,
        kind,
        userId,
        deviceId,
        message,
        signature,
        now,
        JSON.stringify(gateInputs),
        projectId,
        epoch,
        group.key_epoch_base
      ),
    db
      .prepare(
        `UPDATE e2ee_project_groups
         SET epoch = epoch + 1, group_info = ?, group_info_epoch = ?, updated_at = ?
         WHERE project_id = ? AND epoch = ? AND ${CHAINED}`
      )
      .bind(groupInfo, epoch + 1, now, projectId, epoch),
    ...(leaf ? [insertLeaf(db, projectId, userId, deviceId, leaf, now)] : []),
    ...insertWraps(db, projectId, userId, wraps, now),
    insertArchive(db, projectId, archive, history.writer, now),
    ...(add ? add.statements(now) : []),
    ...membership.chained(now),
    ...settlement.chained()
  ];
  // Each statement so far changes one row; the tail changes any number.
  const chained = statements.length;
  statements.push(...membership.tail);
  // Two submissions for one epoch can both pass the read above. Whichever
  // batch runs second either finds the epoch fence moved (no rows change)
  // or, on a store that checks the Commit log's primary key first, fails
  // on (project_id, epoch): both mean the epoch is taken.
  const results = await runBatch(db, statements, () =>
    refuseIfEpochTaken(db, projectId, epoch)
  );
  if (!allChanged(results.slice(0, chained), chained)) {
    await refuseIfEpochTaken(db, projectId, epoch);
    if (await deviceListMoved(db, userId, account)) refuseDeviceListMoved();
    await refuseIfEpochWrapFenced(db, userId, deviceId, wraps);
    const current = await groupRow(db, projectId);
    if (current && current.epoch > epoch)
      await epochTaken(db, projectId, epoch);
    // A session that ended meanwhile is the answer, before any refusal a
    // change made meanwhile would explain.
    const live = await db
      .prepare(`SELECT 1 AS ok WHERE ${admitted.sql}`)
      .bind(...admitted.binds)
      .first<{ ok: number }>();
    if (!live) {
      refuse(
        401,
        'E2EE_SESSION_REQUIRED',
        'Sign in again before changing encryption keys.'
      );
    }
    if (!viewerKind.allowed && role === 'editor') {
      // Demoted to viewer since the request was admitted.
      const now = await requireEncryptedProjectAccess(
        db,
        userId,
        projectId,
        'commit'
      );
      if (now.role === 'viewer') refuseViewerCommit(viewerKind.reason);
    }
    // A departure stored while this Commit was in flight.
    await settlement.explain();
    // Before the two below, which always refuse: an Add's answer makes the
    // owner's browser drop its KeyPackage claim, and this one is still good.
    await history.explain();
    if (add) await add.explain();
    await membership.explain();
    refuse(
      401,
      'E2EE_SESSION_REQUIRED',
      'Sign in again before changing encryption keys.'
    );
  }
  return json({
    commit: commitRecord((await commitRow(db, projectId, epoch))!),
    group: groupRecord((await groupRow(db, projectId))!)
  } satisfies E2eeMlsCommitResponse);
}

/**
 * A viewer's Commit beyond its own leaves (ADR-024, Amendment 2026-12-04:
 * Commit authority by role): 403, with what made it so.
 */
function refuseViewerCommit(reason: string): never {
  refuse(
    403,
    E2EE_COMMIT_ROLE_FORBIDDEN,
    `Viewers can only join, update or remove their own devices, or commit a member’s own departure, in this encrypted project. ${reason}`
  );
}

/**
 * Verifies the submitting device's signature on a Commit
 * (`signMlsCommitSubmission`) with the key the account's newest device list
 * certifies for it, and returns the signature to store. A browser older
 * than the signature is refused, and reloads to send one.
 */
async function requireCommitSignature(
  value: unknown,
  account: CurrentAccountKey,
  submission: Parameters<typeof verifyMlsCommitSubmission>[1]
): Promise<string> {
  if (value === undefined) {
    refuse(
      400,
      'E2EE_COMMIT_SIGNATURE_REQUIRED',
      'This page is out of date. Reload it to save encryption changes.'
    );
  }
  const signature = bytesField(value, 'signature', {
    exact: MLS_COMMIT_SIGNATURE_BYTES
  });
  let valid: boolean;
  try {
    valid = await verifyMlsCommitSubmission(
      account.signingKey,
      submission,
      signature.bytes
    );
  } catch {
    valid = false;
  }
  if (!valid) {
    refuse(
      403,
      'E2EE_COMMIT_SIGNATURE_INVALID',
      'The Commit is not signed by the device it names.'
    );
  }
  return signature.text;
}

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

/**
 * The Commit's cleartext framing names this project's MLS group, the epoch
 * it is submitted for and a sender of its kind, and its GroupInfo is the
 * same group's next epoch. Neither the Commit's content nor its MLS
 * signatures are checked here: members' engines check those.
 */
function requireCommitFraming(
  projectId: string,
  epoch: number,
  kind: E2eeMlsCommitKind,
  message: Uint8Array,
  groupInfo: Uint8Array
): void {
  const groupId = projectGroupId(projectId);
  let matches: boolean;
  try {
    const frame = parseCommitFrame(message);
    const context = parseGroupInfoContext(groupInfo);
    matches =
      sameBytes(frame.groupId, groupId) &&
      frame.epoch === epoch &&
      frame.external === (kind === 'external') &&
      sameBytes(context.groupId, groupId) &&
      context.epoch === epoch + 1;
  } catch {
    matches = false;
  }
  if (!matches) {
    invalid(
      'message must be a Commit of this project’s group for the stated epoch and kind, with the GroupInfo of the next epoch'
    );
  }
}

/**
 * `POST …/keys` (slice 5-2): the caller's own project-key and rejoin-PSK
 * wraps for an epoch of the current group, posted by a member's device
 * after it processed someone else's Commit. Never another user's: the rows
 * are the caller's, under the caller's current account key. A wrap the
 * caller already stored for that epoch and purpose is kept as it is.
 */
async function postWraps(
  db: D1Database,
  userId: string,
  projectId: string,
  authorization: Authorization,
  body: Record<string, unknown>,
  access?: EncryptedProjectAccess
): Promise<Response> {
  const fence = projectFence(access, projectId, userId, 'member');
  const deviceId = idField(body.deviceId, 'deviceId');
  const keyEpoch = uintField(body.keyEpoch, 'keyEpoch', MAX_U32);
  const account = await requireCertifiedDevice(db, userId, deviceId);
  // A refused device (a superseded identity generation, a replaced
  // account key, or a pending device after the floor) keeps its epoch
  // material and retries; when the account already holds both wraps of
  // this epoch (its other devices posted them), there is nothing left to
  // keep, and the stored wraps are the answer.
  const storedOr = async (error: unknown): Promise<Response> => {
    if (!isEpochWrapRefusal(error)) throw error;
    const stored = (await listWrapRows(db, userId, projectId, keyEpoch)).filter(
      (wrap) => wrap.keyEpoch === keyEpoch
    );
    const allowed = await db
      .prepare(`SELECT 1 AS ok WHERE ${authorization.sql} AND ${fence.sql}`)
      .bind(...authorization.binds, ...fence.binds)
      .first<{ ok: number }>();
    if (stored.length !== 2 || !allowed) throw error;
    return json({ wraps: stored } satisfies E2eeProjectKeyUploadResponse);
  };
  let wraps: E2eeProjectKeyWrap[];
  try {
    wraps = wrapsField(body.wraps, keyEpoch, account);
  } catch (error) {
    return storedOr(error);
  }
  const group = await requireGroup(db, projectId);
  if (
    keyEpoch < group.key_epoch_base ||
    keyEpoch > group.key_epoch_base + group.epoch
  ) {
    refuse(
      409,
      'E2EE_EPOCH_UNKNOWN',
      `Key epoch ${keyEpoch} is not an epoch of this project's group.`,
      { keyEpoch: group.key_epoch_base + group.epoch }
    );
  }
  // After the floor, only the current account key (never K₁ or older)
  // wraps an epoch's keys.
  try {
    await requireEpochWrapKey(db, userId, deviceId, wraps);
  } catch (error) {
    return storedOr(error);
  }
  const wrapFence = epochWrapFence(userId, wraps);
  const now = new Date().toISOString();
  const results = await runBatch(
    db,
    wraps.map((wrap) =>
      db
        .prepare(
          `INSERT INTO e2ee_project_keys
             (user_id, project_id, key_epoch, purpose, account_key_generation,
              account_key_sequence, wrapped, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?
           WHERE ${authorization.sql} AND ${fence.sql}
             AND EXISTS (SELECT 1 FROM e2ee_project_groups
                         WHERE project_id = ? AND key_epoch_base <= ?
                           AND key_epoch_base + epoch >= ?)
             AND ${wrapFence.sql}
           ON CONFLICT (user_id, project_id, key_epoch, purpose) DO NOTHING`
        )
        .bind(
          userId,
          projectId,
          wrap.keyEpoch,
          wrap.purpose,
          wrap.accountKeyGeneration,
          wrap.accountKeySequence,
          wrap.wrapped,
          now,
          ...authorization.binds,
          ...fence.binds,
          projectId,
          keyEpoch,
          keyEpoch,
          ...wrapFence.binds
        )
    )
  );
  const stored = (await listWrapRows(db, userId, projectId, keyEpoch)).filter(
    (wrap) => wrap.keyEpoch === keyEpoch
  );
  // A rotation or the floor landed between the check and the batch.
  if (stored.length !== 2) {
    await refuseIfEpochWrapFenced(db, userId, deviceId, wraps);
  }
  // Nothing inserted: kept wraps, or a fence that did not hold.
  const fenced =
    results.every((result) => (result.meta?.changes ?? 0) === 1) ||
    (await db
      .prepare(`SELECT 1 AS ok WHERE ${authorization.sql} AND ${fence.sql}`)
      .bind(...authorization.binds, ...fence.binds)
      .first<{ ok: number }>()) !== null;
  if (!fenced || stored.length !== 2) {
    refuse(
      401,
      'E2EE_SESSION_REQUIRED',
      'Sign in again before changing encryption keys.'
    );
  }
  return json({ wraps: stored } satisfies E2eeProjectKeyUploadResponse);
}

async function listWrapRows(
  db: D1Database,
  userId: string,
  projectId: string,
  keyEpoch: number
): Promise<E2eeProjectKeyWrap[]> {
  const { results } = await db
    .prepare(
      `SELECT key_epoch, purpose, account_key_generation, account_key_sequence, wrapped
       FROM e2ee_project_keys
       WHERE user_id = ? AND project_id = ? AND key_epoch = ?
       ORDER BY purpose`
    )
    .bind(userId, projectId, keyEpoch)
    .all<{
      key_epoch: number;
      purpose: E2eeProjectKeyPurpose;
      account_key_generation: number;
      account_key_sequence: number;
      wrapped: string;
    }>();
  return (results ?? []).map((row) => ({
    keyEpoch: row.key_epoch,
    purpose: row.purpose,
    accountKeyGeneration: row.account_key_generation,
    accountKeySequence: row.account_key_sequence,
    wrapped: row.wrapped
  }));
}

// --- Reads -----------------------------------------------------------------

async function listCommits(db: D1Database, projectId: string, url: URL) {
  // `after` is the reader's current epoch: every Commit that moves it on.
  const after = queryUint(url, 'after') ?? 0;
  const { results } = await db
    .prepare(
      `SELECT epoch, kind, sender_user_id, sender_device_id, message, created_at
       FROM e2ee_mls_commits WHERE project_id = ? AND epoch >= ?
       ORDER BY epoch LIMIT ?`
    )
    .bind(projectId, after, COMMITS_PAGE + 1)
    .all<CommitRow>();
  const rows = results ?? [];
  return json({
    commits: rows.slice(0, COMMITS_PAGE).map(commitRecord),
    more: rows.length > COMMITS_PAGE
  } satisfies E2eeMlsCommitsResponse);
}

async function listLeaves(db: D1Database, projectId: string) {
  const { results } = await db
    .prepare(
      `SELECT user_id, device_id, leaf_key, certification, created_at
       FROM e2ee_project_leaves WHERE project_id = ?
       ORDER BY created_at, leaf_key LIMIT ?`
    )
    .bind(projectId, MAX_LEAVES)
    .all<{
      user_id: string;
      device_id: string;
      leaf_key: string;
      certification: string;
      created_at: string;
    }>();
  return json({
    leaves: (results ?? []).map((row): E2eeProjectLeafRecord => ({
      userId: row.user_id,
      deviceId: row.device_id,
      leafKey: row.leaf_key,
      certification: row.certification,
      createdAt: row.created_at
    }))
  } satisfies E2eeProjectLeavesResponse);
}

async function listWraps(
  db: D1Database,
  userId: string,
  projectId: string,
  url: URL
) {
  const purpose = url.searchParams.get('purpose');
  if (
    purpose !== null &&
    purpose !== 'project-key' &&
    purpose !== 'rejoin-psk'
  ) {
    invalid('purpose must be project-key or rejoin-psk');
  }
  const exact = queryUint(url, 'keyEpoch');
  const after = queryUint(url, 'after');
  // Only the caller's own wraps: another user's open nothing without their
  // account key, but they are still not this caller's to read.
  const { results } = await db
    .prepare(
      `SELECT key_epoch, purpose, account_key_generation, account_key_sequence, wrapped
       FROM e2ee_project_keys
       WHERE user_id = ? AND project_id = ?
         AND (? IS NULL OR purpose = ?)
         AND (? IS NULL OR key_epoch = ?)
         AND (? IS NULL OR key_epoch > ?)
       ORDER BY key_epoch, purpose LIMIT ?`
    )
    .bind(
      userId,
      projectId,
      purpose,
      purpose,
      exact,
      exact,
      after,
      after,
      WRAPS_PAGE + 1
    )
    .all<{
      key_epoch: number;
      purpose: E2eeProjectKeyPurpose;
      account_key_generation: number;
      account_key_sequence: number;
      wrapped: string;
    }>();
  const rows = results ?? [];
  return json({
    wraps: rows.slice(0, WRAPS_PAGE).map((row) => ({
      keyEpoch: row.key_epoch,
      purpose: row.purpose,
      accountKeyGeneration: row.account_key_generation,
      accountKeySequence: row.account_key_sequence,
      wrapped: row.wrapped
    })),
    more: rows.length > WRAPS_PAGE
  } satisfies E2eeProjectKeysResponse);
}

async function listArchives(db: D1Database, projectId: string, url: URL) {
  const exact = queryUint(url, 'keyEpoch');
  const after = queryUint(url, 'after');
  const { results } = await db
    .prepare(
      `SELECT key_epoch, envelope, wrapped_version_key, signature, signer_device_id
       FROM e2ee_key_archives
       WHERE project_id = ?
         AND (? IS NULL OR key_epoch = ?)
         AND (? IS NULL OR key_epoch > ?)
       ORDER BY key_epoch LIMIT ?`
    )
    .bind(projectId, exact, exact, after, after, ARCHIVES_PAGE + 1)
    .all<{
      key_epoch: number;
      envelope: string;
      wrapped_version_key: string;
      signature: string;
      signer_device_id: string;
    }>();
  const rows = results ?? [];
  return json({
    archives: rows.slice(0, ARCHIVES_PAGE).map((row) => ({
      keyEpoch: row.key_epoch,
      envelope: row.envelope,
      wrappedVersionKey: row.wrapped_version_key,
      signature: row.signature,
      signerDeviceId: row.signer_device_id
    })),
    more: rows.length > ARCHIVES_PAGE
  } satisfies E2eeKeyArchivesResponse);
}

// --- Dispatch --------------------------------------------------------------

/**
 * Handles `/api/e2ee/projects/:id/…`. `projectsEnabled` is the account's
 * E2EE_PROJECTS_ENABLED decision; `authorization` is the session/erasure
 * write predicate (an always-false one for reads).
 */
export async function handleE2eeProjectRequest(
  request: Request,
  db: D1Database,
  userId: string,
  projectsEnabled: boolean,
  authorization: Authorization,
  /** Slice 7-1: the request's migration lease, while migration is open. */
  migrationLease: string | null = null
): Promise<Response> {
  try {
    if (!projectsEnabled) {
      refuse(
        501,
        'FEATURE_DISABLED',
        'Encrypted projects are not available for this account yet.'
      );
    }
    if (
      !(await isProjectStorageFormatReady(db)) ||
      !(await isE2eeProjectGroupStorageReady(db))
    ) {
      refuse(
        503,
        'E2EE_UNAVAILABLE',
        'Encrypted projects are unavailable until the database is updated.'
      );
    }
    const url = new URL(request.url);
    if (url.pathname === SHELF_PATH && request.method === 'GET') {
      const { shelfPage } = await import('./e2eeShelf');
      return await shelfPage(db, userId, url);
    }
    const match = E2EE_PROJECT_ROUTE.exec(url.pathname);
    if (!match) refuse(404, 'NOT_FOUND', 'Not found.');
    let projectId: string;
    try {
      projectId = decodeURIComponent(match[1]!);
    } catch {
      refuse(404, 'PROJECT_NOT_FOUND', 'Project not found.');
    }
    const route = match[2]!;
    const method = request.method;
    const known =
      (method === 'GET' &&
        [
          'mls/commits',
          'mls/group-info',
          'mls/leaves',
          'mls/proposals',
          'keys',
          'keys/archives',
          'authority'
        ].includes(route)) ||
      (method === 'POST' &&
        [
          'mls/commits',
          'mls/group-info',
          'mls/proposals',
          'keys',
          'authority'
        ].includes(route));
    if (!known) refuse(404, 'NOT_FOUND', 'Not found.');
    if (method === 'POST' && route === 'mls/group-info') {
      // The group is made with the project, by its owner; or (slice 7-1)
      // by the owner's lease holder while it stages a plaintext project.
      const staged = migrationLease
        ? await requireEncryptedProjectAccess(db, userId, projectId, 'write', {
            migrationLease
          })
        : undefined;
      if (!staged?.staging) {
        await requireOwnedEncryptedProject(db, userId, projectId);
      }
      return await createGroup(
        db,
        userId,
        projectId,
        authorization,
        await readBody(request),
        staged
      );
    }
    // Any member reads the group and sends Commits; the MLS policy in every
    // member's browser decides what a Commit may change (slice 5-2), and a
    // viewer's may change only its own leaves and commit departures
    // (`judgeViewerCommit`). The
    // owner reads a project in the recycle bin, as in plaintext (4-8).
    const access = await requireEncryptedProjectAccess(
      db,
      userId,
      projectId,
      method === 'GET' ? 'read' : 'commit',
      { allowDeleted: method === 'GET', migrationLease }
    );
    if (route === 'authority') {
      const { projectAuthority } = await import('./e2eeProjectAuthority');
      return await projectAuthority(
        db,
        userId,
        projectId,
        authorization,
        access,
        method === 'POST' ? await readBody(request) : undefined
      );
    }
    if (method === 'POST') {
      const body = await readBody(request);
      if (route === 'mls/proposals') {
        // Leaving (slice 5-5): a member's SelfRemove, stored.
        return await postProposal(db, userId, projectId, authorization, body);
      }
      return route === 'keys'
        ? await postWraps(db, userId, projectId, authorization, body, access)
        : await submitCommit(
            db,
            userId,
            projectId,
            authorization,
            body,
            access
          );
    }
    switch (route) {
      case 'mls/group-info': {
        const group = await requireGroup(db, projectId);
        // Pending departures, so writers know to commit them (slice 5-5).
        const pending = await pendingProposalCount(
          db,
          projectId,
          group.key_epoch_base + group.epoch
        );
        // A removal of this account's whose rotation the Worker has not
        // counted yet (slice 5-7). Loaded here: that module imports this one.
        const { ownRotationDue } = await import('./e2eeDeviceRemoval');
        const rotationDue = await ownRotationDue(db, projectId, userId);
        return json({
          group: {
            ...groupRecord(group),
            ...(pending === null ? {} : { pendingProposals: pending }),
            ...(rotationDue ? { rotationDue: true } : {})
          }
        } satisfies E2eeProjectGroupResponse);
      }
      case 'mls/proposals':
        return await listProposals(db, projectId, url);
      case 'mls/commits':
        return await listCommits(db, projectId, url);
      case 'mls/leaves':
        return await listLeaves(db, projectId);
      case 'keys':
        return await listWraps(db, userId, projectId, url);
      default:
        return await listArchives(db, projectId, url);
    }
  } catch (error) {
    if (error instanceof RouteError) {
      return json(
        { error: error.message, code: error.code, ...error.extra },
        error.status
      );
    }
    throw error;
  }
}

/**
 * Account erasure (migration 0032): the account's own wraps (under the
 * account key erasure deletes) and leaf certifications are profile data.
 * With `all`, the owned projects and their group rows are already gone, and
 * Commits the account sent in other owners' projects keep their bytes but
 * lose the sender. A profile-only erasure keeps the owned projects' Commit
 * log as project data. Empty until the tables exist.
 */
export async function projectGroupErasureStatements(
  db: D1Database,
  userId: string,
  scope: 'profile' | 'all'
): Promise<D1PreparedStatement[]> {
  if (!(await isE2eeProjectGroupStorageReady(db))) return [];
  return [
    ...((await isE2eeProjectAuthorityStorageReady(db))
      ? [
          db
            .prepare('DELETE FROM e2ee_project_authority WHERE user_id = ?')
            .bind(userId)
        ]
      : []),
    db.prepare('DELETE FROM e2ee_project_keys WHERE user_id = ?').bind(userId),
    db
      .prepare('DELETE FROM e2ee_project_leaves WHERE user_id = ?')
      .bind(userId),
    ...(scope === 'all'
      ? [
          db
            .prepare(
              `UPDATE e2ee_mls_commits SET sender_user_id = NULL, sender_device_id = NULL${
                (await isE2eeCommitSignatureStorageReady(db))
                  ? ', sender_signature = NULL'
                  : ''
              }
               WHERE sender_user_id = ?`
            )
            .bind(userId),
          ...((await isE2eeHistoryStorageReady(db))
            ? [
                db
                  .prepare(
                    'UPDATE e2ee_key_archives SET writer_user_id = NULL WHERE writer_user_id = ?'
                  )
                  .bind(userId)
              ]
            : [])
        ]
      : [])
  ];
}
