/**
 * End-to-end encryption key routes (ADR-024 Phase 3, first slice; roadmap
 * L11). The Worker is a store and relay here: it keeps public keys,
 * identity-signed device-list entries, wrapped keys and the device-approval
 * exchange, and it never sees a secret key.
 *
 * It still checks what it can, as defense in depth: every chain it stores
 * verifies under the user's identity key, entries extend the stored head,
 * a rotation replaces every account-key wrap at once and carries the
 * replaced account key wrapped under the new one (the account-key history),
 * and a setup carries the wraps without which the account could not be
 * unlocked again. Browsers verify all of it themselves and never trust these
 * checks.
 *
 * Closed unless `isE2eeKeysEnabled`; refused with 503 until migrations 0029
 * and 0030 are in D1.
 */
import {
  E2eeError,
  MAX_LISTED_DEVICES,
  accountKeySequence,
  decodeDeviceApprovalGrant,
  decodeIdentityTransition,
  deviceKeysHash,
  fromBase64Url,
  importEncryptionPublicKey,
  importSigningPublicKey,
  publicKeyHash,
  toBase64Url,
  toHex,
  verifyDeviceApprovalGrant,
  verifyIdentityTransition,
  type DeviceApprovalGrant,
  type DeviceListEntry,
  type SignedDeviceListEntry
} from '@openzcad/crypto';
import {
  DEVICE_APPROVAL_GRANT_VERSION_3,
  decodeHybridIdentityTransition,
  HYBRID_SIGNATURE_BYTES,
  HYBRID_SIGNATURE_VERSION,
  IDENTITY_TRANSITION_VERSION_2,
  isPqDeviceListEntry,
  type PqDeviceListEntry,
  type PqUnlockTarget,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type {
  E2eeAccountKeyHistoryInput,
  E2eeAccountKeyHistoryRecord,
  E2eeAccountResponse,
  E2eeApprovalRecord,
  E2eeApprovalState,
  E2eeIdentityRecord,
  E2eePqPublicKeyRecord,
  E2eePreviousIdentityRecord,
  E2eeReplacedIdentityRecord,
  E2eeWrapInput,
  E2eeWrapPurpose,
  E2eeWrapRecord
} from '@openzcad/shared';

import {
  e2eeWriteAuthorization,
  releaseDevelopmentE2eeWrite,
  type E2eeWriteAuthorization
} from './e2eeWriteAuthorization';
import {
  accountRequiresEncryptedLibrary,
  PROJECT_PREFERENCES_ROUTE,
  handleProjectPreferenceRequest,
  isE2eeProjectPreferenceStorageReady
} from './e2eeProjectPreferences';
import {
  handleAssistantConsentRequest,
  handleLiveAgentConsentRequest,
  isAssistantConsentPath,
  isE2eeAssistantConsentStorageReady,
  isE2eeLiveAgentConsentStorageReady,
  isLiveAgentConsentPath
} from './e2eeAssistantConsents';
import {
  RouteError,
  executionAuthorization,
  handleE2eeProjectRequest,
  isE2eeProjectPath
} from './e2eeProjects';
import {
  handleE2eeShareLinkRequest,
  isE2eeShareLinkPath
} from './e2eeShareLinks';
import {
  handleE2eeContactsRequest,
  isE2eeContactsPath,
  MAX_CONTACTS_RESEAL_BODY_BYTES,
  PLAINTEXT_PREFIX as PLAINTEXT_CONTACTS_PREFIX
} from './e2eeContacts';
import {
  handleE2eeInvitationRequest,
  isE2eeInvitationPath,
  type E2eeInvitationHost
} from './e2eeInvitations';
import {
  MAX_APPEND_CUTOFFS_CHARS,
  appendedRevocationCutoffs,
  handleE2eeDeviceRemovalRequest,
  isE2eeDeviceRemovalPath,
  refuseCutoffsIncomplete
} from './e2eeDeviceRemoval';
import {
  blobBucket,
  handleE2eeContentBlobRequest,
  isE2eeContentBlobPath
} from './e2eeContentBlobs';
import {
  handleE2eeProjectDocumentRequest,
  isE2eeProjectDocumentPath,
  type E2eeObjectBucket
} from './e2eeProjectDocuments';
import {
  handleE2eeProjectEnvelopeRequest,
  isE2eeProjectEnvelopePath
} from './e2eeProjectEnvelopes';
import {
  handleE2eeShareCommentsRequest,
  isE2eeShareCommentsPath
} from './e2eeShareComments';
import {
  handleE2eeProjectMigrationRequest,
  isE2eeProjectMigrationPath
} from './e2eeProjectMigrations';
import {
  isProjectDecryptStaging,
  migrationLeaseOf
} from './e2eeMigrationLease';
import { PROJECT_MIGRATING_CODE } from '@openzcad/shared';
import {
  accountPastFloor,
  checkPqHeadWraps,
  checkNoSeal2Deliveries,
  checkNoSeal2Delivery,
  checkSeal2Deliveries,
  checkSeal2Delivery,
  PQ_SEAL_REQUIRED_CODE,
  decodeStoredEntry,
  HISTORICAL_WRAP_CONFLICT_CODE,
  historicalRetention,
  historicalRetentionHolds,
  isPqEntryBytes,
  currentWrapsDeletion,
  pastFloorSql,
  pqExemptRecipients,
  SEAL_2_TEXT_SQL,
  SEALED_ACCOUNT_KEY_PURPOSES_SQL
} from './e2eePqAccountKeys';
import { requirePqSwitchOpen } from './e2eePqSwitchGate';
import {
  MAX_PQ_RECORDS,
  MAX_PQ_RECORD_CHARS,
  PQ_FLOOR_HYBRID_REQUIRED_CODE,
  PqKeysError,
  VERSION_1_SIGNATURE_BYTES,
  announcementRecords,
  certifiedPqKeyHashes,
  certifiedPqKeys,
  currentHeadEntryText,
  handlePqKeyAnnouncement,
  insertPqKey,
  isVersion4EntryText,
  isE2eePqKeyStorageReady,
  parsePqKeyRecords,
  pqKeyRecordsOf,
  pqKeysStatements,
  refusePqStorageMissing,
  storedPqKeyHashes,
  verifyAccountDeviceList,
  type ParsedPqKey
} from './e2eePqKeys';
import {
  checkPqGenesis,
  isE2eePqIdentityColumnsReady,
  parseApprovalPqKeys,
  refuseClassicalApprovalRequest,
  requirePqIdentityStorage,
  verifyHybridApprovalGrant,
  verifyHybridReplacement
} from './e2eePqIdentity';
import {
  DEVICE_LAST_USED_ROUTE,
  deviceLastUsedReplacementStatements,
  deviceLastUsedRevocationStatements,
  isDeviceId,
  isDeviceLastUsedStorageReady,
  readDeviceLastUsed,
  recordDeviceLastUsed
} from './e2eeDeviceLastUsed';
import {
  isE2eeProjectGroupStorageReady,
  isE2eeProjectAuthorityStorageReady,
  isE2eeProjectMigrationStorageReady,
  isE2eeProjectVersionStorageReady,
  isE2eeReverseStorageReady
} from '@openzcad/cloudflare-adapters';
import { iosAppAttestPolicy } from './sessionCredentials';

/**
 * Slice 7-3: the encrypted content routes (documents, versions, revisions,
 * project info, measurements, view state, L08 comment logs and blobs) a
 * project being turned back into plaintext refuses writes on. Its MLS key management (Commits,
 * wraps, resets) keeps working: it changes no content.
 */
const ENCRYPTED_CONTENT_WRITE_ROUTE =
  /^\/api\/e2ee\/projects\/([^/]+)\/(?:document|versions|revisions(?:\/[^/]+)?|info|measurements|view-states(?:\/[^/]+)?|comments|share-comments(?:\/[^/]+)?|blobs(?:\/.*)?)$/;
/**
 * Writes that would share an encrypted project, or settle a member's
 * departure, while its plaintext is staged (slice 7-3 with Phase 5): share
 * links and their keys, authority and snapshots (5-10; matched before that
 * slice's routes exist, so they arrive covered), proposals (5-5), new
 * invitations and KeyPackages (5-3a). Revoking an invitation stays open. The reverse cutover refuses a shared project anyway; this keeps a
 * staging from being undone by a write it cannot see.
 */
const ENCRYPTED_SHARING_WRITE_ROUTE =
  /^\/api\/e2ee\/projects\/([^/]+)\/(?:share-links(?:\/.*)?|mls\/proposals|invitations(?:\/[^/]+\/acceptance)?|key-packages(?:\/claim)?)$/;

interface WriteDatabase extends D1Database {
  authorization: E2eeWriteAuthorization;
}

export class E2eeRouteError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'E2eeRouteError';
  }
}

export interface E2eeRouteSession {
  readonly userId: string;
}

export interface E2eeRouteEnv {
  DB?: D1Database;
  AUTH_MODE?: string;
  ENVIRONMENT?: string;
  /** Where encrypted document bodies above the inline size live. */
  PROJECT_STORAGE?: unknown;
  ARTIFACTS?: unknown;
  /** Project rooms, which a migration locks and purges (slice 7-1). */
  PROJECT_ROOM?: unknown;
  /** The App Attest policy iOS tokens write under (`sessionCredentials`). */
  IOS_APP_ATTEST_APP_ID?: string;
  IOS_APP_ATTEST_ENVIRONMENT?: string;
}

/** The project-storage bucket, as the persistence layer picks it. */
export function projectBucket(env: E2eeRouteEnv): E2eeObjectBucket | null {
  const bucket = (env.PROJECT_STORAGE ?? env.ARTIFACTS) as
    Partial<E2eeObjectBucket> | undefined;
  return bucket &&
    typeof bucket.put === 'function' &&
    typeof bucket.get === 'function' &&
    typeof bucket.delete === 'function'
    ? (bucket as E2eeObjectBucket)
    : null;
}

const MAX_BODY_BYTES = 512 * 1024;
const MAX_WRAPS = 200;
/** A setup or replacement, with a version 4 genesis's PQ key records. */
const MAX_GENESIS_BODY_BYTES =
  MAX_BODY_BYTES + MAX_PQ_RECORDS * (MAX_PQ_RECORD_CHARS + 3);
const MAX_WRAP_CHARS = 8192;
/** Entries one generation may hold; replacing the recovery key starts over. */
export const MAX_GENERATION_ENTRIES = 256;
export const APPROVAL_TTL_MS = 10 * 60 * 1000;
/** Completed and expired approvals are kept this long, for the hourly cap. */
const APPROVAL_RETENTION_MS = 60 * 60 * 1000;
export const MAX_OPEN_APPROVALS = 3;
export const MAX_APPROVALS_PER_HOUR = 10;
/** The current key generation may retain this many read-only recipients. */
export const MAX_READ_ONLY_DEVICES = MAX_LISTED_DEVICES;
const PREVIOUS_GENERATIONS = 3;

const WRAP_PURPOSES: readonly E2eeWrapPurpose[] = [
  'account-key',
  'account-key-approval',
  'identity-key',
  'identity-pq-key',
  'unlock-target-key',
  'encryption-key'
];

const ENCRYPTION_KEY_TARGET = 'current';

function refuse(status: number, code: string, message: string): never {
  throw new E2eeRouteError(status, code, message);
}

function invalid(message: string): never {
  refuse(400, 'E2EE_REQUEST_INVALID', message);
}

/** Bytes from an unpadded base64url field, with an exact or maximum length. */
function bytesField(
  value: unknown,
  what: string,
  length: { exact?: number; max?: number }
): Uint8Array {
  if (typeof value !== 'string') invalid(`${what} must be base64url text`);
  const max = length.exact ?? length.max!;
  if (value.length > Math.ceil((max * 4) / 3)) invalid(`${what} is too long`);
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(value);
  } catch {
    invalid(`${what} is not base64url`);
  }
  if (length.exact !== undefined && bytes.byteLength !== length.exact) {
    invalid(`${what} must be ${length.exact} bytes`);
  }
  if (bytes.byteLength === 0) invalid(`${what} is empty`);
  return bytes;
}

function isId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    /^[\x21-\x7e]+$/.test(value)
  );
}

function record(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    invalid(`${what} must be an object`);
  }
  return value as Record<string, unknown>;
}

async function readBody(
  request: Request,
  maxBytes = MAX_BODY_BYTES
): Promise<Record<string, unknown>> {
  if (Number(request.headers.get('content-length') ?? '0') > maxBytes) {
    refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.');
  }
  const reader = request.body?.getReader();
  if (!reader) invalid('Request body is missing');
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      refuse(413, 'E2EE_REQUEST_TOO_LARGE', 'Request body is too large.');
    }
    parts.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.byteLength;
  }
  try {
    return record(JSON.parse(new TextDecoder().decode(bytes)), 'Body');
  } catch (error) {
    if (error instanceof E2eeRouteError) throw error;
    invalid('Body is not JSON');
  }
}

function parseWraps(value: unknown): E2eeWrapInput[] {
  if (!Array.isArray(value) || value.length > MAX_WRAPS) {
    invalid(`wraps must be an array of at most ${MAX_WRAPS}`);
  }
  const seen = new Set<string>();
  return value.map((item, index) => {
    const wrap = record(item, `wraps[${index}]`);
    if (!WRAP_PURPOSES.includes(wrap.purpose as E2eeWrapPurpose)) {
      invalid(`wraps[${index}].purpose is unknown`);
    }
    if (!isId(wrap.targetId)) invalid(`wraps[${index}].targetId is not an id`);
    if (
      typeof wrap.wrapped !== 'string' ||
      wrap.wrapped.length === 0 ||
      wrap.wrapped.length > MAX_WRAP_CHARS
    ) {
      invalid(`wraps[${index}].wrapped must be 1..${MAX_WRAP_CHARS} chars`);
    }
    bytesField(wrap.wrapped, `wraps[${index}].wrapped`, { max: 6144 });
    const key = `${wrap.purpose as string}:${wrap.targetId}`;
    if (seen.has(key)) invalid('A wrap is listed twice');
    seen.add(key);
    return {
      purpose: wrap.purpose as E2eeWrapPurpose,
      targetId: wrap.targetId,
      wrapped: wrap.wrapped
    };
  });
}

/** The largest read-only approval record before the floor (Seal 1). */
const MAX_SEALED_APPROVAL_V1_BYTES = 512;
/** And after it: a Seal 2 account-key record is 1214 bytes. */
const MAX_SEALED_APPROVAL_BYTES = 2048;

/** Bytes of an AES-KW wrap (`u8 2 | 40 bytes`), as `previous-account-key` makes. */
const HISTORY_WRAP_BYTES = 41;

/**
 * The replaced account key wrapped under the new one. A rotation without it
 * would strand every key wrapped under the old account key, so it is as
 * required as the account-key wraps, and it must name the key it replaces.
 */
function parseHistory(
  value: unknown,
  expected: { generation: number; keySequence: number }
): E2eeAccountKeyHistoryInput {
  if (value === undefined || value === null) {
    invalid('A rotation must carry the replaced account key (history)');
  }
  const history = record(value, 'history');
  if (
    history.generation !== expected.generation ||
    history.keySequence !== expected.keySequence
  ) {
    invalid(
      `The history must wrap account key ${expected.generation}:${expected.keySequence}`
    );
  }
  const wrapped = bytesField(history.wrapped, 'history.wrapped', {
    exact: HISTORY_WRAP_BYTES
  });
  if (wrapped[0] !== 2) invalid('history.wrapped is not an AES-KW wrap');
  return {
    generation: expected.generation,
    keySequence: expected.keySequence,
    wrapped: history.wrapped as string
  };
}

function insertHistory(
  db: D1Database,
  userId: string,
  history: E2eeAccountKeyHistoryInput,
  now: string,
  guard: { sql: string; binds: unknown[] }
): D1PreparedStatement {
  // No ON CONFLICT: a key is replaced once, and a duplicate aborts the batch.
  return db
    .prepare(
      `INSERT INTO e2ee_account_key_history
         (user_id, generation, key_sequence, wrapped, created_at)
       SELECT ?, ?, ?, ?, ? WHERE ${guard.sql}`
    )
    .bind(
      userId,
      history.generation,
      history.keySequence,
      history.wrapped,
      now,
      ...guard.binds
    );
}

/**
 * A signed entry from a request, parsed: its signature at most a hybrid
 * one long. `requireEntrySignatureLength` then holds it to its entry's
 * version, after the Seal 2 delivery check (whose refusal comes first, as
 * the epoch-wrap fence defines it); the chain verifier checks its version
 * byte before anything is stored.
 */
function signedEntryOf(body: Record<string, unknown>): {
  signed: SignedDeviceListEntry;
  entryText: string;
  signatureText: string;
} {
  const entry = bytesField(body.entry, 'entry', { max: 32 * 1024 });
  const signature = bytesField(body.signature, 'signature', {
    max: HYBRID_SIGNATURE_BYTES
  });
  return {
    signed: { entry, signature },
    entryText: body.entry as string,
    signatureText: body.signature as string
  };
}

/**
 * Versions 1 to 3 carry a version 1 signature (65 bytes), version 4 a
 * hybrid one (`u8 2 | 64 | 3309`, 3374 bytes), exactly.
 */
function requireEntrySignatureLength(signed: SignedDeviceListEntry): void {
  const bytes = isPqEntryBytes(signed.entry)
    ? HYBRID_SIGNATURE_BYTES
    : VERSION_1_SIGNATURE_BYTES;
  if (signed.signature.byteLength !== bytes) {
    invalid(`signature must be ${bytes} bytes`);
  }
}

function refuseKeys(error: E2eeError): never {
  refuse(
    400,
    'E2EE_KEYS_INVALID',
    `The key material did not verify: ${error.message}`
  );
}

/**
 * Verifies a chain of `generation`, which may have switched: version 4
 * entries under both halves of the identity (`verifyAccountDeviceList`).
 */
async function verifiedChain(
  db: D1Database,
  userId: string,
  generation: number,
  identityKey: Uint8Array,
  chain: SignedDeviceListEntry[],
  supplied?: ReadonlyMap<string, ParsedPqKey>
): Promise<VerifiedPqDeviceList> {
  try {
    return await verifyAccountDeviceList(
      db,
      userId,
      generation,
      identityKey,
      chain,
      supplied
    );
  } catch (error) {
    if (error instanceof E2eeError) refuseKeys(error);
    throw error;
  }
}

/** Refuses a version 1 write of an account-scoped kind after the floor. */
function refuseClassicalAfterFloor(kind: string): never {
  refuse(
    400,
    PQ_FLOOR_HYBRID_REQUIRED_CODE,
    `This account uses post-quantum keys: a classically signed ${kind} is refused. Update OpenZCAD and try again.`
  );
}

// --- Storage --------------------------------------------------------------

interface IdentityRow {
  generation: number;
  identity_key: string;
  transition_statement: string | null;
  transition_signature: string | null;
  /** A version 2 transition (migration 0075); absent before it. */
  pq_transition_statement?: string | null;
  pq_transition_signature?: string | null;
  created_at: string;
}

interface EntryRow {
  sequence: number;
  entry: string;
  signature: string;
  entry_hash: string;
}

interface WrapRow {
  purpose: E2eeWrapPurpose;
  target_id: string;
  key_sequence: number;
  wrapped: string;
}

function database(env: E2eeRouteEnv): D1Database {
  if (!env.DB) {
    refuse(503, 'E2EE_UNAVAILABLE', 'Encryption keys are unavailable.');
  }
  return env.DB;
}

async function currentIdentity(
  db: D1Database,
  userId: string
): Promise<IdentityRow | null> {
  return db
    .prepare(
      `SELECT generation, identity_key, transition_statement,
              transition_signature, created_at
       FROM e2ee_identities WHERE user_id = ?
       ORDER BY generation DESC LIMIT 1`
    )
    .bind(userId)
    .first<IdentityRow>();
}

async function entryRows(
  db: D1Database,
  userId: string,
  generation: number
): Promise<EntryRow[]> {
  const { results } = await db
    .prepare(
      `SELECT sequence, entry, signature, entry_hash
       FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = ?
       ORDER BY sequence`
    )
    .bind(userId, generation)
    .all<EntryRow>();
  return results ?? [];
}

const toSigned = (row: EntryRow): SignedDeviceListEntry => ({
  entry: fromBase64Url(row.entry),
  signature: fromBase64Url(row.signature)
});

/**
 * Stores (or replaces) one wrap under `guard`. From the floor on, a
 * replacement never turns a stored Seal 2 account-key delivery back into a
 * Seal 1 one: whatever was checked before the batch, K₂'s Seal 2 copy is
 * not overwritten by an older classical record (ADR-024, Anti-downgrade).
 * Such a replacement fails its batch (the NULL breaks `wrapped`'s NOT
 * NULL, rolling back every statement) rather than keep the stored record
 * and report success: run the batch through `batchWithWraps`. Before the
 * floor the record sent always replaces the stored one, so a Seal 1 repair
 * of a Seal 2 copy (which no pre-floor write may store any more) lands.
 */
export function insertWrap(
  db: D1Database,
  userId: string,
  generation: number,
  keySequence: number,
  wrap: E2eeWrapInput,
  now: string,
  guard: { sql: string; binds: unknown[] },
  /**
   * A new generation's wraps: the first request to write a row keeps it,
   * so a concurrent copy of the same setup or replacement (one that passes
   * the same guard within the same millisecond) changes nothing.
   */
  ifAbsent = false
): D1PreparedStatement {
  if (ifAbsent) {
    return db
      .prepare(
        `INSERT INTO e2ee_key_wraps
           (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
         SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}
         ON CONFLICT (user_id, generation, purpose, target_id) DO NOTHING`
      )
      .bind(
        userId,
        generation,
        wrap.purpose,
        wrap.targetId,
        keySequence,
        wrap.wrapped,
        now,
        ...guard.binds
      );
  }
  const past = pastFloorSql(userId);
  return db
    .prepare(
      `INSERT INTO e2ee_key_wraps
         (user_id, generation, purpose, target_id, key_sequence, wrapped, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}
       ON CONFLICT (user_id, generation, purpose, target_id) DO UPDATE SET
         key_sequence = excluded.key_sequence,
         wrapped = CASE
           WHEN ${SEAL_2_TEXT_SQL('e2ee_key_wraps.wrapped')}
                AND NOT ${SEAL_2_TEXT_SQL('excluded.wrapped')}
                AND e2ee_key_wraps.purpose IN ${SEALED_ACCOUNT_KEY_PURPOSES_SQL}
                AND ${past.sql}
           THEN NULL
           ELSE excluded.wrapped
         END,
         updated_at = excluded.updated_at`
    )
    .bind(
      userId,
      generation,
      wrap.purpose,
      wrap.targetId,
      keySequence,
      wrap.wrapped,
      now,
      ...guard.binds,
      ...past.binds
    );
}

/**
 * Runs a batch holding `insertWrap` statements: a replacement that would
 * turn a stored Seal 2 record back into Seal 1 rolls the whole batch back
 * and answers 409 `E2EE_PQ_SEAL_REQUIRED`, never a success that kept
 * another record than the one sent.
 */
export async function batchWithWraps(
  db: D1Database,
  statements: D1PreparedStatement[]
): Promise<Awaited<ReturnType<D1Database['batch']>>> {
  try {
    return await db.batch(statements);
  } catch (error) {
    if (
      /NOT NULL constraint failed: e2ee_key_wraps\.wrapped/.test(String(error))
    ) {
      refuse(
        409,
        PQ_SEAL_REQUIRED_CODE,
        'This account uses post-quantum keys: its keys are delivered only by Seal 2. Update and reload.'
      );
    }
    throw error;
  }
}

// --- Wrap rules -----------------------------------------------------------

/**
 * The wraps an account needs to be unlockable at all: the recovery target's
 * private half, the identity key and account key sealed to it, the account
 * key sealed to every live device, and the encryption key.
 */
function checkCompleteWraps(
  head: DeviceListEntry,
  wraps: readonly E2eeWrapInput[],
  { identity }: { identity: boolean }
): void {
  const has = (purpose: E2eeWrapPurpose, targetId: string) =>
    wraps.some((w) => w.purpose === purpose && w.targetId === targetId);
  // A version 4 head's pending devices and un-migrated targets receive
  // nothing new: they cannot open a Seal 2 record (ADR-024).
  const exempt = pqExemptRecipients(head);
  for (const target of head.unlockTargets) {
    if (exempt.has(target.targetId)) continue;
    if (!has('account-key', target.targetId)) {
      invalid(`The account key is not sealed to ${target.targetId}`);
    }
    if (identity) {
      if (!has('identity-key', target.targetId)) {
        invalid(`The identity key is not sealed to ${target.targetId}`);
      }
      if (!has('unlock-target-key', target.targetId)) {
        invalid(`The unlock target key is not wrapped for ${target.targetId}`);
      }
    }
  }
  for (const device of head.devices) {
    if (exempt.has(device.deviceId)) continue;
    if (!has('account-key', device.deviceId)) {
      invalid(`The account key is not sealed to ${device.deviceId}`);
    }
  }
  if (!has('encryption-key', ENCRYPTION_KEY_TARGET)) {
    invalid('The encryption key is not wrapped');
  }
}

/** Every wrap must name something the head certifies. */
function checkWrapTargets(
  head: DeviceListEntry,
  wraps: readonly E2eeWrapInput[]
): void {
  const devices = new Set(head.devices.map((d) => d.deviceId));
  const targets = new Set(head.unlockTargets.map((t) => t.targetId));
  for (const wrap of wraps) {
    const ok =
      wrap.purpose === 'account-key'
        ? devices.has(wrap.targetId) || targets.has(wrap.targetId)
        : wrap.purpose === 'identity-key' ||
            wrap.purpose === 'identity-pq-key' ||
            wrap.purpose === 'unlock-target-key'
          ? targets.has(wrap.targetId)
          : wrap.purpose === 'encryption-key'
            ? wrap.targetId === ENCRYPTION_KEY_TARGET
            : false;
    if (!ok) {
      invalid(
        `A ${wrap.purpose} wrap names ${wrap.targetId}, which is not listed`
      );
    }
  }
}

/**
 * The identity's ML-DSA seed (`identity-pq-key`) is sealed only under a
 * version 4 entry, and stored only once migration 0075 is in.
 */
async function checkPqSeedWraps(
  db: D1Database,
  wraps: readonly E2eeWrapInput[],
  pqEntry: boolean
): Promise<void> {
  if (!wraps.some((wrap) => wrap.purpose === 'identity-pq-key')) return;
  if (!pqEntry) {
    invalid("Only a post-quantum entry seals the identity's ML-DSA seed");
  }
  await requirePqIdentityStorage(db);
}

// --- Routes ---------------------------------------------------------------

/** The devices the current list's head certifies, or null with none. */
function currentDeviceIds(account: E2eeAccountResponse): Set<string> | null {
  const head = account.current?.entries.at(-1);
  if (!head) return null;
  try {
    return new Set(
      decodeStoredEntry(fromBase64Url(head.entry)).devices.map(
        (device) => device.deviceId
      )
    );
  } catch {
    return null;
  }
}

/**
 * The key records a check of each replaced identity needs, and no others:
 * its identity's ML-DSA key (to verify its chain) and the ML-DSA key that
 * signed the transition replacing it (the identity's own, or a device's).
 * A generation may keep the records of many devices since removed, so
 * serving all of them could exceed D1's result limit; these are at most
 * two per generation. Read after the batch, as the hashes come from the
 * entries and transitions it returned. A replacement meanwhile can prune
 * the oldest generations: a step whose records are gone is not served,
 * nor any older one, which a client reaches only through it, so no step
 * goes out without the keys its check needs. Returns the steps kept,
 * oldest first.
 */
async function attachReplacementKeys(
  db: D1Database,
  userId: string,
  replacements: readonly E2eeReplacedIdentityRecord[]
): Promise<E2eeReplacedIdentityRecord[]> {
  const wanted = new Map<number, Set<string>>();
  for (const replaced of replacements) {
    const hashes = new Set<string>();
    try {
      const head = replaced.entries.at(-1);
      if (head) {
        const entry = decodeStoredEntry(fromBase64Url(head.entry));
        if (isPqDeviceListEntry(entry)) {
          hashes.add(toHex(entry.identityMlDsaKeyHash));
        }
      }
      if (replaced.replacedBy) {
        hashes.add(
          toHex(
            decodeHybridIdentityTransition(
              fromBase64Url(replaced.replacedBy.statement)
            ).signerMlDsaKeyHash
          )
        );
      }
    } catch {
      // Stored data was verified when written; serve what decodes.
    }
    wanted.set(replaced.generation, hashes);
  }
  const allHashes = [...new Set([...wanted.values()].flatMap((h) => [...h]))];
  if (allHashes.length === 0) return [...replacements];
  const { results } = await db
    .prepare(
      `SELECT generation, key_hash, record FROM e2ee_pq_public_keys
       WHERE user_id = ?
         AND generation IN (SELECT value FROM json_each(?))
         AND key_hash IN (SELECT value FROM json_each(?))
       ORDER BY generation, key_hash`
    )
    .bind(userId, JSON.stringify([...wanted.keys()]), JSON.stringify(allHashes))
    .all<{ generation: number; key_hash: string; record: string }>();
  const kept: E2eeReplacedIdentityRecord[] = [];
  for (const replaced of replacements) {
    const hashes = wanted.get(replaced.generation)!;
    const pqKeys = (results ?? [])
      .filter(
        (row) =>
          row.generation === replaced.generation && hashes.has(row.key_hash)
      )
      .map((row) => ({ keyHash: row.key_hash, record: row.record }));
    // Oldest first: a step missing a record drops itself and every older one.
    if (pqKeys.length !== hashes.size) {
      kept.length = 0;
      continue;
    }
    kept.push({ ...replaced, pqKeys });
  }
  return kept;
}

/**
 * The current generation's served key records: the batch's, which it read
 * for the head certified before it, and, when another append moved the
 * head in between, the records the served head certifies that the batch
 * did not read. Nothing removes a record a version 4 entry certifies while
 * its generation lasts, so they are still stored unless an identity
 * replacement has since pruned the generation, and the client reloads.
 */
async function currentPqKeys(
  db: D1Database,
  userId: string,
  generation: number,
  headEntryText: string | undefined,
  rows: readonly { key_hash: string; record: string }[]
): Promise<E2eePqPublicKeyRecord[]> {
  const served = new Set(rows.map((row) => row.key_hash));
  const missing = certifiedPqKeyHashes(headEntryText).filter(
    (hash) => !served.has(hash)
  );
  if (missing.length === 0) return pqKeyRecordsOf(rows);
  const { results } = await db
    .prepare(
      `SELECT key_hash, record FROM e2ee_pq_public_keys
       WHERE user_id = ? AND generation = ?
         AND key_hash IN (SELECT value FROM json_each(?))`
    )
    .bind(userId, generation, JSON.stringify(missing))
    .all<{ key_hash: string; record: string }>();
  return pqKeyRecordsOf(
    [...rows, ...(results ?? [])].sort((a, b) =>
      a.key_hash < b.key_hash ? -1 : a.key_hash > b.key_hash ? 1 : 0
    )
  );
}

async function loadAccount(
  db: D1Database,
  userId: string,
  /** Whether to serve the identities v2 transitions replaced (default). */
  options: { replacements?: boolean } = {}
): Promise<E2eeAccountResponse> {
  // Every response carrier comes from one D1 transaction: a rotation or
  // identity replacement cannot split the chain from the keys it commits.
  const currentGeneration =
    '(SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)';
  // The generation's PQ keys, once migration 0074 is in (stage b).
  const pqReady = await isE2eePqKeyStorageReady(db);
  // And a version 2 transition with the identity it replaced, once 0075 is.
  const pqIdentity = pqReady && (await isE2eePqIdentityColumnsReady(db));
  const withReplacements = pqIdentity && options.replacements !== false;
  // The keys the current head certifies, so the batch reads only those
  // records (and the announced ones) instead of every record the
  // generation keeps (`MAX_SERVED_PQ_KEY_RECORDS`). Read first, as only
  // the Worker can decode an entry; a head that moves before the batch is
  // made good after it.
  const headCertified = pqReady
    ? certifiedPqKeyHashes(await currentHeadEntryText(db, userId))
    : [];
  // Every retained generation the current one is reached from by version 2
  // transitions alone (none when the current one has no such transition):
  // a client marked at any of them walks those transitions, one per
  // replacement, to the current identity.
  const replacedGenerations = `(SELECT p.generation FROM e2ee_identities p
    WHERE p.user_id = ? AND p.generation < ${currentGeneration}
      AND NOT EXISTS (SELECT 1 FROM e2ee_identities q
                      WHERE q.user_id = p.user_id
                        AND q.generation > p.generation
                        AND q.pq_transition_signature IS NULL))`;
  const [
    identityResult,
    entryResult,
    wrapResult,
    approvedResult,
    previousResult,
    announcementResult,
    pqKeyResult,
    ...replacedEntryResults
  ] = await db.batch([
    db
      .prepare(
        `SELECT generation, identity_key, transition_statement,
                transition_signature, ${
                  pqIdentity
                    ? 'pq_transition_statement, pq_transition_signature, '
                    : ''
                }created_at
         FROM e2ee_identities WHERE user_id = ?
         ORDER BY generation DESC LIMIT ?`
      )
      .bind(userId, PREVIOUS_GENERATIONS + 1),
    db
      .prepare(
        `SELECT sequence, entry, signature, entry_hash
         FROM e2ee_device_list_entries
         WHERE user_id = ? AND generation = ${currentGeneration}
         ORDER BY sequence`
      )
      .bind(userId, userId),
    db
      .prepare(
        `SELECT purpose, target_id, key_sequence, wrapped
         FROM e2ee_key_wraps WHERE user_id = ? AND generation = ${currentGeneration}
         ORDER BY purpose, target_id`
      )
      .bind(userId, userId),
    db
      .prepare(
        `SELECT w.target_id AS device_id, w.updated_at AS approved_at,
           COALESCE((SELECT a.label FROM e2ee_device_approvals a
             WHERE a.user_id = w.user_id AND a.device_id = w.target_id
               AND a.state = 'completed'
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1), 'Read-only device') AS label
         FROM e2ee_key_wraps w
         WHERE w.user_id = ? AND w.generation = ${currentGeneration}
           AND w.purpose = 'account-key-approval'
         ORDER BY w.target_id`
      )
      .bind(userId, userId),
    db
      .prepare(
        `SELECT e.generation, e.sequence, e.entry, e.signature, e.entry_hash
         FROM e2ee_device_list_entries e
         WHERE e.user_id = ? AND e.generation IN (
           SELECT generation FROM e2ee_identities WHERE user_id = ?
           ORDER BY generation DESC LIMIT ? OFFSET 1
         ) AND e.sequence = (
           SELECT MAX(sequence) FROM e2ee_device_list_entries h
           WHERE h.user_id = e.user_id AND h.generation = e.generation
         )`
      )
      .bind(userId, userId, PREVIOUS_GENERATIONS),
    ...(pqReady
      ? pqKeysStatements(db, userId, currentGeneration, [userId], headCertified)
      : []),
    // One statement per replaced generation (newest first): D1 bounds
    // each statement's result (50 MB), and each of these returns one
    // generation's chain, no more than the current one's read above.
    ...(withReplacements
      ? Array.from({ length: PREVIOUS_GENERATIONS }, (_, offset) =>
          db
            .prepare(
              `SELECT generation, sequence, entry, signature
               FROM e2ee_device_list_entries
               WHERE user_id = ? AND generation = (
                 SELECT r.generation FROM ${replacedGenerations} AS r
                 ORDER BY r.generation DESC LIMIT 1 OFFSET ${offset})
               ORDER BY sequence`
            )
            .bind(userId, userId, userId)
        )
      : [])
  ]);
  if (
    !identityResult ||
    !entryResult ||
    !wrapResult ||
    !approvedResult ||
    !previousResult
  ) {
    throw new Error('Incomplete encryption account snapshot');
  }
  const [current, ...previous] = (identityResult.results ??
    []) as IdentityRow[];
  if (!current) return { current: null, previous: [] };
  const entries = (entryResult.results ?? []) as EntryRow[];
  const wraps = (wrapResult.results ?? []) as WrapRow[];
  const approvedDevices = (approvedResult.results ?? []) as {
    device_id: string;
    label: string;
    approved_at: string;
  }[];
  const previousHeads = (previousResult.results ?? []) as (EntryRow & {
    generation: number;
  })[];
  const previousRecords: E2eePreviousIdentityRecord[] = [];
  for (const row of previous) {
    const head = previousHeads.find(
      (entry) => entry.generation === row.generation
    );
    if (head) {
      previousRecords.push({
        generation: row.generation,
        identityKey: row.identity_key,
        createdAt: row.created_at,
        head: {
          sequence: head.sequence,
          entry: head.entry,
          signature: head.signature
        }
      });
    }
  }
  // The identities version 2 transitions replaced, for a marked client's
  // `checkPqIdentityReplacement`: each one's full chain and PQ key records,
  // and the transition that replaced it (stored on the next generation).
  const replacedEntries = replacedEntryResults.flatMap(
    (result) =>
      (result?.results ?? []) as {
        generation: number;
        sequence: number;
        entry: string;
        signature: string;
      }[]
  );
  const replacedRecord = (row: IdentityRow): E2eeReplacedIdentityRecord => ({
    generation: row.generation,
    identityKey: row.identity_key,
    entries: replacedEntries
      .filter((entry) => entry.generation === row.generation)
      .map((entry) => ({
        sequence: entry.sequence,
        entry: entry.entry,
        signature: entry.signature
      })),
    pqKeys: []
  });
  const rows = [current, ...previous];
  const replacements: E2eeReplacedIdentityRecord[] = [];
  if (current.pq_transition_signature && withReplacements) {
    // Newest first: stop at the first generation not reached by a v2
    // transition (or one no longer retained).
    for (let generation = current.generation - 1; ; generation -= 1) {
      const row = previous.find((r) => r.generation === generation);
      const next = rows.find((r) => r.generation === generation + 1);
      if (
        !row ||
        !next?.pq_transition_statement ||
        !next.pq_transition_signature ||
        !replacedEntries.some((entry) => entry.generation === generation)
      ) {
        break;
      }
      replacements.unshift({
        ...replacedRecord(row),
        replacedBy: {
          statement: next.pq_transition_statement,
          signature: next.pq_transition_signature
        }
      });
    }
  }
  const servedReplacements = await attachReplacementKeys(
    db,
    userId,
    replacements
  );
  const pqKeys = pqReady
    ? await currentPqKeys(
        db,
        userId,
        current.generation,
        entries.at(-1)?.entry,
        (pqKeyResult?.results ?? []) as { key_hash: string; record: string }[]
      )
    : [];
  const replacedIdentity = servedReplacements.at(-1);
  const replaced: E2eeReplacedIdentityRecord | null = replacedIdentity
    ? {
        generation: replacedIdentity.generation,
        identityKey: replacedIdentity.identityKey,
        entries: replacedIdentity.entries,
        pqKeys: replacedIdentity.pqKeys
      }
    : null;
  const currentRecord: E2eeIdentityRecord = {
    generation: current.generation,
    identityKey: current.identity_key,
    createdAt: current.created_at,
    entries: entries.map((row) => ({
      sequence: row.sequence,
      entry: row.entry,
      signature: row.signature
    })),
    transition:
      current.pq_transition_statement && current.pq_transition_signature
        ? {
            statement: current.pq_transition_statement,
            signature: current.pq_transition_signature
          }
        : current.transition_statement && current.transition_signature
          ? {
              statement: current.transition_statement,
              signature: current.transition_signature
            }
          : null,
    approvedDevices: approvedDevices.map((row) => ({
      deviceId: row.device_id,
      label: row.label,
      approvedAt: row.approved_at
    })),
    wraps: wraps.map((row): E2eeWrapRecord => ({
      purpose: row.purpose,
      targetId: row.target_id,
      keySequence: row.key_sequence,
      wrapped: row.wrapped
    })),
    ...(pqReady && announcementResult && pqKeyResult
      ? {
          pq: {
            announcements: announcementRecords(
              (announcementResult.results ?? []) as {
                device_id: string;
                statement: string;
                signature: string;
              }[]
            ),
            keys: pqKeys
          }
        }
      : {}),
    ...(replaced ? { replaced, replacements: servedReplacements } : {})
  };
  return { current: currentRecord, previous: previousRecords };
}

/** Writes a first generation, or a replacement one, and its first entry. */
async function writeGeneration(
  db: WriteDatabase,
  userId: string,
  input: {
    generation: number;
    identityKeyText: string;
    entryText: string;
    signatureText: string;
    entryHash: string;
    wraps: readonly E2eeWrapInput[];
    /** A version 4 genesis: the PQ key records it certifies. */
    pqKeys?: readonly ParsedPqKey[];
    /** A version 2 transition goes to its own columns (migration 0075). */
    transition: {
      statement: string;
      signature: string;
      hybrid?: boolean;
    } | null;
    /**
     * For a replacement: the previous generation's head the Worker verified
     * the transition against. A device-list write that lands in between (a
     * revocation of the signing device, say) makes the replacement conflict
     * instead of slipping past it.
     */
    previousHead: { sequence: number; entryHash: string } | null;
    /** For a replacement: the replaced identity's account key, wrapped. */
    history: E2eeAccountKeyHistoryInput | null;
    /** For a replacement: what must still hold when the identity lands. */
    fence?: { sql: string; binds: string[] };
    /** A replacement that drops devices ends the other sessions. */
    endSessions?: boolean;
    /** The new list's devices: every other device's last-used day goes. */
    deviceIds: readonly string[];
  }
): Promise<boolean> {
  const now = new Date().toISOString();
  const previousHead = input.previousHead;
  const auth = db.authorization;
  // This request's own mark: the identity insert stores it as the row's
  // `created_at`, the batch's last statement replaces it with `now`, and
  // the batch is one transaction, so no other request ever sees it. Every
  // other write requires the mark, so it lands only if this request's own
  // insert did: a losing copy of the same setup or replacement (one that
  // passed the same checks, whenever it reaches D1) writes nothing at all,
  // even where the stored state matches its genesis.
  const mark = `pending:${toBase64Url(crypto.getRandomValues(new Uint8Array(16)))}`;
  const guard = {
    sql: `EXISTS (SELECT 1 FROM e2ee_identities
                  WHERE user_id = ? AND generation = ? AND identity_key = ?
                    AND created_at = ?) AND ${auth.sql}`,
    binds: [
      userId,
      input.generation,
      input.identityKeyText,
      mark,
      ...auth.binds
    ]
  };
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO e2ee_identities
           (user_id, generation, identity_key, ${
             input.transition?.hybrid
               ? 'pq_transition_statement, pq_transition_signature'
               : 'transition_statement, transition_signature'
           }, created_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE ${auth.sql} AND (SELECT COALESCE(MAX(generation), 0) FROM e2ee_identities
                WHERE user_id = ?) = ?
           AND ${
             previousHead
               ? `(SELECT entry_hash FROM e2ee_device_list_entries
                   WHERE user_id = ? AND generation = ?
                   ORDER BY sequence DESC LIMIT 1) = ?
                  AND (SELECT MAX(sequence) FROM e2ee_device_list_entries
                       WHERE user_id = ? AND generation = ?) = ?`
               : '1 = 1'
           }
           AND ${input.fence?.sql ?? '1 = 1'}`
      )
      .bind(
        userId,
        input.generation,
        input.identityKeyText,
        input.transition?.statement ?? null,
        input.transition?.signature ?? null,
        mark,
        ...auth.binds,
        userId,
        input.generation - 1,
        ...(previousHead
          ? [
              userId,
              input.generation - 1,
              previousHead.entryHash,
              userId,
              input.generation - 1,
              previousHead.sequence
            ]
          : []),
        ...(input.fence?.binds ?? [])
      ),
    db
      .prepare(
        `INSERT INTO e2ee_device_list_entries
           (user_id, generation, sequence, entry, signature, entry_hash, created_at)
         SELECT ?, ?, 0, ?, ?, ?, ? WHERE ${guard.sql}
           AND NOT EXISTS (SELECT 1 FROM e2ee_device_list_entries
                           WHERE user_id = ? AND generation = ?)`
      )
      .bind(
        userId,
        input.generation,
        input.entryText,
        input.signatureText,
        input.entryHash,
        now,
        ...guard.binds,
        userId,
        input.generation
      ),
    ...(input.pqKeys ?? []).map((key) =>
      insertPqKey(db, userId, input.generation, key, now, guard)
    ),
    ...input.wraps.map((wrap) =>
      insertWrap(db, userId, input.generation, 0, wrap, now, guard, true)
    ),
    ...(input.history
      ? [insertHistory(db, userId, input.history, now, guard)]
      : []),
    // A replaced identity's wraps open nothing anyone should use again.
    // Expire old approvals, retaining receipts for the per-account hourly cap.
    db
      .prepare(
        `DELETE FROM e2ee_key_wraps
         WHERE user_id = ? AND generation < ? AND ${guard.sql}`
      )
      .bind(userId, input.generation, ...guard.binds),
    db
      .prepare(
        `UPDATE e2ee_device_approvals SET expires_at = MIN(expires_at, ?)
         WHERE user_id = ? AND ${guard.sql}`
      )
      .bind(now, userId, ...guard.binds),
    // Retain exactly the history loadAccount exposes. The foreign-key
    // cascade removes entries and wraps too; a failed or revoked replacement
    // cannot prune because the new identity must exist under the same guard.
    db
      .prepare(
        `DELETE FROM e2ee_identities
         WHERE user_id = ? AND generation < ? AND ${guard.sql}`
      )
      .bind(userId, input.generation - PREVIOUS_GENERATIONS, ...guard.binds),
    ...(input.endSessions ? endOtherSessions(db, userId, guard) : []),
    ...(await deviceLastUsedReplacementStatements(
      db,
      userId,
      input.deviceIds,
      guard
    )),
    // Last: the mark becomes the identity's creation time.
    db
      .prepare(
        `UPDATE e2ee_identities SET created_at = ?
         WHERE user_id = ? AND generation = ? AND created_at = ?`
      )
      .bind(now, userId, input.generation, mark)
  ];
  let results: Awaited<ReturnType<D1Database['batch']>>;
  try {
    results = await batchWithWraps(db, statements);
  } catch (error) {
    // A concurrent copy of the same replacement that passed the same guard
    // (within the same millisecond) reaches the history row the first one
    // stored: its whole batch rolls back, and it lost the race.
    if (
      /UNIQUE constraint failed: e2ee_account_key_history\./.test(String(error))
    ) {
      return false;
    }
    throw error;
  }
  return (results[0]?.meta?.changes ?? 0) === 1;
}

/**
 * The PQ key records of a new identity's first entry: required (with
 * migrations 0074 and 0075 in) for a version 4 genesis, refused otherwise.
 */
async function genesisPqKeys(
  db: D1Database,
  pqGenesis: boolean,
  value: unknown
): Promise<Map<string, ParsedPqKey>> {
  if (!pqGenesis) {
    if (value !== undefined) {
      invalid('Only a version 4 entry carries post-quantum keys');
    }
    return new Map();
  }
  await requirePqIdentityStorage(db);
  return parsePqKeyRecords(value);
}

async function handleSetup(
  db: WriteDatabase,
  userId: string,
  body: Record<string, unknown>,
  pqSwitchOpen: boolean
): Promise<E2eeAccountResponse> {
  const identityKey = bytesField(body.identityKey, 'identityKey', {
    exact: 65
  });
  const { signed, entryText, signatureText } = signedEntryOf(body);
  const wraps = parseWraps(body.wraps);
  // A new identity may start at its own PQ floor (ADR-024 stage b): only
  // where the switch is open, with its keys delivered by Seal 2 only and
  // its PQ key records alongside. Any other identity of an account with
  // no floor gets Seal 1 only.
  const pqGenesis = isPqEntryBytes(signed.entry);
  if (pqGenesis) {
    await requirePqSwitchOpen(db, userId, pqSwitchOpen);
    checkSeal2Deliveries(wraps);
  } else if (!(await accountPastFloor(db, userId))) {
    checkNoSeal2Deliveries(wraps);
  }
  requireEntrySignatureLength(signed);
  const pqKeys = await genesisPqKeys(db, pqGenesis, body.pqKeys);
  await checkPqSeedWraps(db, wraps, pqGenesis);
  const list = await verifiedChain(
    db,
    userId,
    1,
    identityKey,
    [signed],
    pqKeys
  );
  if (list.userId !== userId) invalid('The device list is for another user');
  if (list.head.previousIdentityKeyHash !== null) {
    invalid('A first setup replaces no identity');
  }
  if (body.history !== undefined) {
    invalid('A first setup replaces no account key');
  }
  checkWrapTargets(list.head, wraps);
  checkCompleteWraps(list.head, wraps, { identity: true });
  if (pqGenesis) {
    checkPqGenesis(list, wraps);
    await checkPqKeyRecords(
      db,
      userId,
      1,
      list.head as PqDeviceListEntry,
      pqKeys
    );
  }
  if (await currentIdentity(db, userId)) {
    refuse(409, 'E2EE_ALREADY_SET_UP', 'Encryption keys are already set up.');
  }
  const written = await writeGeneration(db, userId, {
    generation: 1,
    identityKeyText: body.identityKey as string,
    entryText,
    signatureText,
    entryHash: toHex(list.headHash),
    deviceIds: list.head.devices.map((device) => device.deviceId),
    wraps,
    pqKeys: [...pqKeys.values()],
    transition: null,
    previousHead: null,
    history: null
  });
  if (!written) {
    refuse(409, 'E2EE_ALREADY_SET_UP', 'Encryption keys are already set up.');
  }
  return loadAccount(db, userId);
}

async function handleReplaceIdentity(
  db: WriteDatabase,
  userId: string,
  body: Record<string, unknown>
): Promise<E2eeAccountResponse> {
  const generation = body.generation;
  if (!Number.isSafeInteger(generation) || (generation as number) < 2) {
    invalid('generation must follow the current one');
  }
  const identityKey = bytesField(body.identityKey, 'identityKey', {
    exact: 65
  });
  const { signed, entryText, signatureText } = signedEntryOf(body);
  const wraps = parseWraps(body.wraps);
  const transitionBody = record(body.transition, 'transition');
  const transition = {
    // A version 2 statement is 64 bytes longer than version 1 (checked
    // below once its version is known).
    statement: bytesField(transitionBody.statement, 'transition.statement', {
      max: MAX_HYBRID_TRANSITION_BYTES
    }),
    signature: bytesField(transitionBody.signature, 'transition.signature', {
      max: HYBRID_SIGNATURE_BYTES
    })
  };
  const current = await currentIdentity(db, userId);
  if (!current) {
    refuse(409, 'E2EE_NOT_SET_UP', 'Encryption keys are not set up yet.');
  }
  if (current.generation + 1 !== generation) {
    refuse(
      409,
      'E2EE_GENERATION_CONFLICT',
      'The encryption identity changed meanwhile. Reload and try again.'
    );
  }
  // Verify the old list once, and bind the write to its head below.
  const oldIdentityKey = fromBase64Url(current.identity_key);
  const oldList = await verifiedChain(
    db,
    userId,
    current.generation,
    oldIdentityKey,
    (await entryRows(db, userId, current.generation)).map(toSigned)
  );
  // ADR-024, Anti-downgrade: a switched account (its marker is per user,
  // not per identity) replaces its identity only under a version 2
  // transition, hybrid signed, to a genesis that is itself a floor, and
  // gets every key of it by Seal 2 only. An account that has not switched
  // replaces its identity classically and switches afterwards. The write
  // is fenced on the old list's head, so a floor landing after this read
  // makes it conflict.
  const switched =
    oldList.floor !== null || (await accountPastFloor(db, userId));
  const hybrid = transition.statement[3] === IDENTITY_TRANSITION_VERSION_2;
  const pqGenesis = isPqEntryBytes(signed.entry);
  if (switched) {
    if (!hybrid) refuseClassicalAfterFloor('identity transition');
    if (!pqGenesis) refuseClassicalAfterFloor('device-list genesis');
    if (!oldList.floor) {
      invalid('The replaced identity has no post-quantum floor to extend');
    }
    checkSeal2Deliveries(wraps);
  } else {
    // Replacement cannot introduce an account's first floor. First setup
    // and a floor append are the writes that depend on the rollout gate.
    if (hybrid || pqGenesis) {
      invalid(
        'An identity that has not switched is replaced classically; switch to post-quantum keys afterwards'
      );
    }
    checkNoSeal2Deliveries(wraps);
  }
  requireEntrySignatureLength(signed);
  if (!hybrid && transition.statement.byteLength > MAX_TRANSITION_BYTES) {
    invalid(
      `transition.statement must be at most ${MAX_TRANSITION_BYTES} bytes`
    );
  }
  const signatureBytes = hybrid
    ? HYBRID_SIGNATURE_BYTES
    : VERSION_1_SIGNATURE_BYTES;
  if (
    transition.signature.byteLength !== signatureBytes ||
    transition.signature[0] !== (hybrid ? HYBRID_SIGNATURE_VERSION : 1)
  ) {
    invalid(
      hybrid
        ? 'A version 2 transition carries a hybrid signature'
        : `transition.signature must be a ${VERSION_1_SIGNATURE_BYTES}-byte version 1 signature`
    );
  }
  const pqKeys = await genesisPqKeys(db, pqGenesis, body.pqKeys);
  await checkPqSeedWraps(db, wraps, pqGenesis);
  const list = await verifiedChain(
    db,
    userId,
    generation,
    identityKey,
    [signed],
    pqKeys
  );
  if (list.userId !== userId) invalid('The device list is for another user');
  const oldIdentityHash = await publicKeyHash(oldIdentityKey);
  if (
    !list.head.previousIdentityKeyHash ||
    toHex(list.head.previousIdentityKeyHash) !== toHex(oldIdentityHash)
  ) {
    invalid('The new device list must name the identity it replaces');
  }
  checkWrapTargets(list.head, wraps);
  checkCompleteWraps(list.head, wraps, { identity: true });
  if (pqGenesis) {
    checkPqGenesis(list, wraps);
    await checkPqKeyRecords(
      db,
      userId,
      generation,
      list.head as PqDeviceListEntry,
      pqKeys
    );
  }
  // The new account key must carry the replaced identity's current one.
  const history = parseHistory(body.history, {
    generation: current.generation,
    keySequence: accountKeySequence(oldList)
  });
  // The transition is signed by the old identity or a device it certified.
  // It proves nothing to contacts, but the Worker refuses a replacement from
  // a browser that holds neither.
  if (hybrid) {
    await verifyHybridReplacement(db, {
      userId,
      oldGeneration: current.generation,
      oldIdentityKey,
      oldList,
      newList: list,
      newIdentityKey: identityKey,
      transition
    });
  } else {
    await verifyClassicalReplacement({
      userId,
      oldIdentityKey,
      oldIdentityHash,
      oldList,
      newGenesisHash: list.headHash,
      newIdentityKey: identityKey,
      transition
    });
  }
  const dropped = removedDevices(oldList.devices, list.head.devices);
  const signerFence = await projectSignerFence(db, userId, [
    ...dropped,
    // Devices already revoked in this generation: their cutoffs name this
    // generation's list, which the new genesis no longer carries.
    ...oldList.revoked
      .filter((revoked) => revoked.kind === 'device')
      .map((revoked) => revoked.id)
  ]);
  const written = await writeGeneration(db, userId, {
    generation: generation,
    identityKeyText: body.identityKey as string,
    entryText,
    signatureText,
    entryHash: toHex(list.headHash),
    deviceIds: list.head.devices.map((device) => device.deviceId),
    wraps,
    pqKeys: [...pqKeys.values()],
    transition: {
      statement: transitionBody.statement as string,
      signature: transitionBody.signature as string,
      hybrid
    },
    previousHead: {
      sequence: oldList.head.sequence,
      entryHash: toHex(oldList.headHash)
    },
    history,
    fence: signerFence,
    endSessions: dropped.length > 0
  });
  if (!written) {
    await refuseIfSigned(db, signerFence);
    refuse(
      409,
      'E2EE_GENERATION_CONFLICT',
      'The encryption identity changed meanwhile. Reload and try again.'
    );
  }
  // The replacement has committed: its answer must not fail on the chains
  // it replaced, which the replacing client does not need.
  try {
    return await loadAccount(db, userId);
  } catch {
    return loadAccount(db, userId, { replacements: false });
  }
}

/** A version 1 transition's statement, as stored before migration 0075. */
const MAX_TRANSITION_BYTES = 384;
/** A version 2 transition's (`pq_transition_statement`, migration 0075). */
const MAX_HYBRID_TRANSITION_BYTES = 512;

/**
 * A classical replacement's version 1 transition: for this user and old
 * identity, naming the new genesis and identity key, signed by the old
 * identity or a live device of its list.
 */
async function verifyClassicalReplacement(input: {
  userId: string;
  oldIdentityKey: Uint8Array;
  oldIdentityHash: Uint8Array;
  oldList: VerifiedPqDeviceList;
  newGenesisHash: Uint8Array;
  newIdentityKey: Uint8Array;
  transition: { statement: Uint8Array; signature: Uint8Array };
}): Promise<void> {
  let decoded;
  try {
    decoded = decodeIdentityTransition(input.transition.statement);
  } catch (error) {
    if (error instanceof E2eeError) refuseKeys(error);
    throw error;
  }
  if (
    decoded.userId !== input.userId ||
    toHex(decoded.oldIdentityKeyHash) !== toHex(input.oldIdentityHash) ||
    toHex(decoded.newIdentityKey) !== toHex(input.newIdentityKey) ||
    toHex(decoded.newGenesisHash) !== toHex(input.newGenesisHash)
  ) {
    invalid('The identity transition does not describe this replacement');
  }
  let signerKey: Uint8Array | undefined;
  if (decoded.signer === 'identity') {
    signerKey = input.oldIdentityKey;
  } else {
    signerKey = input.oldList.devices.find(
      (d) => toHex(d.signingKeyHash) === toHex(decoded.signerKeyHash)
    )?.signingKey;
  }
  if (!signerKey) {
    refuse(
      403,
      'E2EE_TRANSITION_UNAUTHORIZED',
      'Only the old identity or one of its devices can replace it.'
    );
  }
  try {
    await verifyIdentityTransition(input.transition, signerKey);
  } catch (error) {
    if (error instanceof E2eeError) {
      refuse(
        403,
        'E2EE_TRANSITION_UNAUTHORIZED',
        'Only the old identity or one of its devices can replace it.'
      );
    }
    throw error;
  }
}

export const E2EE_DEVICE_SIGNED_PROJECTS_CODE = 'E2EE_DEVICE_SIGNED_PROJECTS';

/**
 * Devices of `before` that `after` no longer lists with the same signing
 * key: what they signed no longer resolves to a listed device.
 */
function removedDevices(
  before: readonly { deviceId: string; signingKey: Uint8Array }[],
  after: readonly { deviceId: string; signingKey: Uint8Array }[]
): string[] {
  return before
    .filter(
      (device) =>
        !after.some(
          (d) =>
            d.deviceId === device.deviceId &&
            toHex(d.signingKey) === toHex(device.signingKey)
        )
    )
    .map((device) => device.deviceId);
}

/**
 * A recovery-key replacement starts a new device list whose genesis lists
 * only the devices it keeps. Revocation cutoffs (device removal) name
 * devices revoked within one list, so a device the new genesis drops that
 * signed a version, envelope or key archive of one of the account's
 * encrypted projects, or of another owner's encrypted project it belongs
 * or belonged to (`memberSignedProjectsFence`), keeps the replacement from
 * landing: browsers could no
 * longer resolve what it signed. A device that signed nothing is dropped as
 * before.
 * Nothing to check before migration 0033.
 *
 * A plaintext project staged for encryption (slice 7-1, migration 0042)
 * counts as encrypted here: its staged versions, project info and key
 * archives become the encrypted project at the cutover, which checks no
 * signer itself, so a replacement that drops their signer would leave the
 * migrated project unreadable. Nor may it drop a device that joined the
 * staged group (an MLS leaf), which signs nothing yet holds the key the
 * cutover exposes ciphertext under. An abandoned staging is never cut over.
 *
 * Returns a fence for the identity write itself, so a version such a
 * device signs meanwhile makes the write refuse; encrypted writes, staged
 * ones included, are fenced on the device list in turn
 * (`deviceListUnchanged`).
 */
async function projectSignerFence(
  db: D1Database,
  userId: string,
  removedDeviceIds: readonly string[]
): Promise<{ sql: string; binds: string[] }> {
  if (
    removedDeviceIds.length === 0 ||
    !(await isE2eeProjectVersionStorageReady(db))
  ) {
    return { sql: '1 = 1', binds: [] };
  }
  const migrations = await isE2eeProjectMigrationStorageReady(db);
  const owned = signedProjectsFence(
    userId,
    `p.storage_format = 2${migrations ? ` OR ${STAGED_FOR_ENCRYPTION_SQL}` : ''}`,
    removedDeviceIds,
    migrations ? STAGED_FOR_ENCRYPTION_SQL : undefined
  );
  const shared = memberSignedProjectsFence(userId, removedDeviceIds);
  const fence = {
    sql: `${owned.sql} AND ${shared.sql}`,
    binds: [...owned.binds, ...shared.binds]
  };
  await refuseIfSigned(db, fence);
  return fence;
}

/**
 * Holds while none of `deviceIds` signed a version, envelope or key
 * archive of an encrypted project someone else owns. A member's devices
 * sign there too (an editor's saves and project info, a committer's key
 * archives), and the project's other members verify that history against
 * the member's device list long after the member left or was removed
 * (`e2eeContacts.ts`), so a replacement dropping such a device would leave
 * the owner's history unverifiable just as for the account's own projects.
 *
 * Device ids are chosen per account, so a record counts only when it is
 * this account's: a version by its signer user, an envelope or key archive
 * by a device that held one of this account's leaves in that project.
 */
function memberSignedProjectsFence(
  userId: string,
  deviceIds: readonly string[]
): { sql: string; binds: string[] } {
  const marks = 'SELECT value FROM json_each(?)';
  const ids = JSON.stringify(deviceIds);
  const ownLeaf = (column: string) =>
    `EXISTS (SELECT 1 FROM e2ee_project_leaves sl
             WHERE sl.project_id = p.id AND sl.user_id = ?
               AND sl.device_id = ${column})`;
  return {
    sql: `(NOT EXISTS (SELECT 1 FROM projects p
       WHERE p.user_id <> ? AND p.storage_format = 2
         AND EXISTS (SELECT 1 FROM e2ee_project_leaves ml
                     WHERE ml.project_id = p.id AND ml.user_id = ?)
         AND (EXISTS (SELECT 1 FROM e2ee_project_versions v
                      WHERE v.project_id = p.id AND v.signer_user_id = ?
                        AND v.signer_device_id IN (${marks}))
           OR EXISTS (SELECT 1 FROM e2ee_project_envelopes e
                      WHERE e.project_id = p.id
                        AND e.signer_device_id IN (${marks})
                        AND ${ownLeaf('e.signer_device_id')})
           OR EXISTS (SELECT 1 FROM e2ee_key_archives a
                      WHERE a.project_id = p.id
                        AND a.signer_device_id IN (${marks})
                        AND ${ownLeaf('a.signer_device_id')}))))`,
    binds: [userId, userId, userId, ids, ids, userId, ids, userId]
  };
}

/** A project `p` with a live 'encrypt' staging (migration 0042). */
const STAGED_FOR_ENCRYPTION_SQL = `EXISTS (SELECT 1 FROM e2ee_project_migrations m
                   WHERE m.project_id = p.id AND m.direction = 'encrypt'
                     AND m.state = 'staging')`;

/**
 * Holds while no project `p` of the user matching `projects` has a
 * version, envelope or key archive signed by one of `deviceIds`, nor any
 * project `p` matching `leavesIn` an MLS leaf of one of them, the user's
 * own projects or not.
 *
 * A leaf matters only for a project staged for encryption: a device that
 * joined the staged group holds its key without signing anything, and no
 * cutoff or rotation can reach the project before the cutover (format-2
 * projects get both, so their leaves hold nothing up). Since slice 7-4 a
 * staged group also holds the leaves of the members the owner re-added
 * there, so a member's leaf in someone else's staged project counts too:
 * only the owner's lease holder commits to a staged group, so nothing
 * else could drop it before the cutover exposes the key.
 */
function signedProjectsFence(
  userId: string,
  projects: string,
  deviceIds: readonly string[],
  leavesIn?: string
): { sql: string; binds: string[] } {
  // One JSON-array parameter per use, never one per id: D1 binds at most
  // 100 parameters per statement, and a clean-up may revoke dozens of
  // devices in one entry (several each use, and the caller's own binds).
  const marks = 'SELECT value FROM json_each(?)';
  const ids = JSON.stringify(deviceIds);
  const leaves = leavesIn
    ? `
     AND NOT EXISTS (SELECT 1 FROM e2ee_project_leaves l
                     JOIN projects p ON p.id = l.project_id
                     WHERE l.user_id = ? AND l.device_id IN (${marks})
                       AND (${leavesIn}))`
    : '';
  return {
    sql: `(NOT EXISTS (SELECT 1 FROM projects p
       WHERE p.user_id = ? AND (${projects})
         AND (EXISTS (SELECT 1 FROM e2ee_project_versions v
                      WHERE v.project_id = p.id
                        AND v.signer_device_id IN (${marks}))
           OR EXISTS (SELECT 1 FROM e2ee_project_envelopes e
                      WHERE e.project_id = p.id
                        AND e.signer_device_id IN (${marks}))
           OR EXISTS (SELECT 1 FROM e2ee_key_archives a
                      WHERE a.project_id = p.id
                        AND a.signer_device_id IN (${marks}))))${leaves})`,
    binds: [userId, ids, ids, ids, ...(leavesIn ? [userId, ids] : [])]
  };
}

/**
 * An ordinary device revocation lands with a cutoff statement naming every
 * encrypted (format-2) project (`appendedRevocationCutoffs`), but a
 * plaintext project staged for encryption is not one yet, so no cutoff can
 * name it, and the cutover checks no signer: a device revoked after it
 * signed a staged version, project info or key archive would leave the
 * migrated project holding records by a revoked signer without a cutoff,
 * which browsers refuse. So such a revocation waits until the staging is
 * cut over (its project is then format 2 and gets a cutoff) or abandoned.
 * The same holds for a device that joined a staged group (an MLS leaf):
 * it signs nothing, but holds the key the cutover exposes ciphertext
 * under, and only a format-2 project gets the rotation that would drop it.
 * A device that signed nothing staged and holds no staged leaf is revoked
 * as before.
 *
 * Returns a fence for the device-list entry's insert. `signed` refuses a
 * record the device stages, or a leaf it adds, meanwhile; staged writes and
 * group joins are fenced on the device list in turn
 * (`deviceListUnchanged`). `encrypted` holds while the account owns as
 * many format-2 projects as when checked, so a cutover landing in between,
 * which the cutoffs' own fence misses when there were none to name, makes
 * the append refuse and the browser sign cutoffs again. Nothing to check
 * before migration 0042.
 */
async function stagedSignerFence(
  db: D1Database,
  userId: string,
  revokedDeviceIds: readonly string[]
): Promise<{
  sql: string;
  binds: (string | number)[];
  signed: { sql: string; binds: string[] };
  moved(): Promise<boolean>;
}> {
  if (
    revokedDeviceIds.length === 0 ||
    !(await isE2eeProjectVersionStorageReady(db)) ||
    !(await isE2eeProjectMigrationStorageReady(db))
  ) {
    const clear = { sql: '1 = 1', binds: [] };
    return { ...clear, signed: clear, moved: async () => false };
  }
  const signed = signedProjectsFence(
    userId,
    STAGED_FOR_ENCRYPTION_SQL,
    revokedDeviceIds,
    STAGED_FOR_ENCRYPTION_SQL
  );
  await refuseIfSigned(db, signed, STAGED_SIGNER_MESSAGE);
  const countEncrypted = `(SELECT COUNT(*) FROM projects
                           WHERE user_id = ? AND storage_format = 2)`;
  const encrypted = async () =>
    (
      await db
        .prepare(`SELECT ${countEncrypted} AS n`)
        .bind(userId)
        .first<{ n: number }>()
    )?.n ?? 0;
  const checked = await encrypted();
  return {
    sql: `${signed.sql} AND ${countEncrypted} = ?`,
    binds: [...signed.binds, userId, checked],
    signed,
    moved: async () => (await encrypted()) !== checked
  };
}

const STAGED_SIGNER_MESSAGE =
  'This device holds keys to a project that is still being encrypted. Remove it once that encryption is finished or cancelled. Nothing was changed.';

async function refuseIfSigned(
  db: D1Database,
  fence: { sql: string; binds: string[] },
  message = 'A device this change leaves out saved encrypted projects, and those projects would stop opening. This will be possible in a coming update.'
): Promise<void> {
  const clear = await db
    .prepare(`SELECT (${fence.sql}) AS clear`)
    .bind(...fence.binds)
    .first<{ clear: number }>();
  if (clear?.clear !== 1) {
    refuse(409, E2EE_DEVICE_SIGNED_PROJECTS_CODE, message);
  }
}

/**
 * Ends every other session of the account once a device-list write that
 * removes a device lands (guarded like that write's other statements):
 * browser sessions are deleted and desktop sessions revoked, except the
 * one making the write. Sessions are not tied to devices, so the removed
 * device's own session cannot be told apart; signing the others out is
 * what keeps a removed device from acting through a session it still
 * holds. The account's remaining devices sign in again and keep their
 * device keys.
 */
function endOtherSessions(
  db: WriteDatabase,
  userId: string,
  guard: { sql: string; binds: readonly unknown[] }
): D1PreparedStatement[] {
  const credential = db.authorization.credential;
  const browserHash =
    credential?.table === 'auth_sessions' ? credential.tokenHash : '';
  const desktopHash =
    credential?.table === 'desktop_access_tokens' ? credential.tokenHash : '';
  const timestamp = Math.floor(Date.now() / 1000);
  const keptDesktop = `session_id NOT IN (SELECT session_id FROM desktop_access_tokens
                                          WHERE token_hash = ? AND user_id = ?)`;
  return [
    db
      .prepare(
        `DELETE FROM auth_sessions
         WHERE user_id = ? AND token_hash <> ? AND ${guard.sql}`
      )
      .bind(userId, browserHash, ...guard.binds),
    ...(['desktop_access_tokens', 'desktop_refresh_tokens'] as const).map(
      (table) =>
        db
          .prepare(
            `UPDATE ${table} SET revoked_at = COALESCE(revoked_at, ?)
             WHERE user_id = ? AND revoked_at IS NULL AND ${keptDesktop}
               AND ${guard.sql}`
          )
          .bind(timestamp, userId, desktopHash, userId, ...guard.binds)
    )
  ];
}

async function handleAppend(
  db: WriteDatabase,
  userId: string,
  body: Record<string, unknown>,
  projectsEnabled: boolean,
  pqSwitchOpen: boolean
): Promise<E2eeAccountResponse> {
  const { signed, entryText, signatureText } = signedEntryOf(body);
  const wraps = parseWraps(body.wraps);
  const current = await currentIdentity(db, userId);
  if (!current) {
    refuse(409, 'E2EE_NOT_SET_UP', 'Encryption keys are not set up yet.');
  }
  if (body.generation !== current.generation) {
    refuse(
      409,
      'E2EE_GENERATION_CONFLICT',
      'The encryption identity changed meanwhile. Reload and try again.'
    );
  }
  const rows = await entryRows(db, userId, current.generation);
  if (rows.length >= MAX_GENERATION_ENTRIES) {
    refuse(
      409,
      'E2EE_DEVICE_LIST_FULL',
      'This device list is full. Replace the recovery key to start a new one.'
    );
  }
  // The floor append only where the switch is open to the account; the
  // version 4 appends of an account that switched always pass.
  if (isPqEntryBytes(signed.entry)) {
    await requirePqSwitchOpen(db, userId, pqSwitchOpen);
  }
  // From the floor on (and in the floor append itself) every account-key
  // delivery is a Seal 2 record: K₂ never has a Seal 1 copy (ADR-024).
  const checkedPastFloor =
    isPqEntryBytes(signed.entry) || (await accountPastFloor(db, userId));
  // Before it, a classical append carries Seal 1 records only: a Seal 2
  // one reaches an account only in its own gated floor.
  if (checkedPastFloor) checkSeal2Deliveries(wraps);
  else checkNoSeal2Deliveries(wraps);
  requireEntrySignatureLength(signed);
  const identityKey = fromBase64Url(current.identity_key);
  const before = rows.at(-1)!;
  const incoming = decodeOrRefuse(signed.entry);
  if (incoming.sequence !== before.sequence + 1) {
    refuse(
      409,
      'E2EE_DEVICE_LIST_CONFLICT',
      'The device list changed meanwhile. Reload and try again.'
    );
  }
  // ADR-024 stage (b): from the floor on every entry is version 4 and
  // hybrid signed; the first version 4 entry is the floor itself.
  const switched = rows.some((row) => isVersion4Row(row));
  const pqEntry = isPqDeviceListEntry(incoming) ? incoming : null;
  if (switched && !pqEntry) refuseClassicalAfterFloor('device-list entry');
  if (pqEntry && !(await isE2eePqKeyStorageReady(db))) {
    refusePqStorageMissing();
  }
  await checkPqSeedWraps(db, wraps, pqEntry !== null);
  if (!pqEntry && body.pqKeys !== undefined) {
    invalid('Only a version 4 entry carries post-quantum keys');
  }
  const pqKeys = await parsePqKeyRecords(body.pqKeys);
  const floorFields = pqEntry?.floor ?? null;
  const contactsFence = floorFields
    ? parseContactsFence(body.contactsRecordHash, floorFields)
    : null;
  if (!floorFields && body.contactsRecordHash !== undefined) {
    invalid('Only the PQ floor names the contacts list');
  }
  const list = await verifiedChain(
    db,
    userId,
    current.generation,
    identityKey,
    [...rows.map(toSigned), signed],
    pqKeys
  );
  if (pqEntry) {
    await checkPqKeyRecords(db, userId, current.generation, pqEntry, pqKeys);
  }
  if (contactsFence)
    await checkContactsFence(db, userId, current.generation, contactsFence);
  const previous = list.entries.at(-2)!.entry;
  const rotation =
    toHex(previous.accountKeyCommitment) !==
    toHex(list.head.accountKeyCommitment);
  const newTargets = list.head.unlockTargets.filter(
    (target) =>
      !previous.unlockTargets.some((t) => t.targetId === target.targetId)
  );
  checkWrapTargets(list.head, wraps);
  checkPqHeadWraps({ previous, head: list.head, rotation, wraps });
  let history: E2eeAccountKeyHistoryInput | null = null;
  if (rotation) {
    checkCompleteWraps(list.head, wraps, { identity: false });
    history = parseHistory(body.history, {
      generation: current.generation,
      keySequence: accountKeySequence(list, previous.sequence)
    });
  } else {
    if (wraps.some((w) => w.purpose === 'encryption-key')) {
      invalid('Only a rotation replaces the encryption key wrap');
    }
    if (body.history !== undefined) {
      invalid('Only a rotation replaces the account key');
    }
  }
  // A target migrated now (every target with an ML-KEM key at the floor,
  // or one that gains it later) gets the identity sealed again by Seal 2
  // and its target key wrapped again, as a new target does.
  const migratedTargets = pqEntry
    ? pqEntry.unlockTargets.filter((target) => {
        if (!target.mlKemKeyHash) return false;
        const kept = previous.unlockTargets.find(
          (t) => t.targetId === target.targetId
        );
        if (!kept) return false;
        return (
          !isPqDeviceListEntry(previous) ||
          (kept as PqUnlockTarget).mlKemKeyHash === null
        );
      })
    : [];
  const keyedTargets = [...newTargets, ...migratedTargets];
  // Under a version 4 entry such a target also receives the identity's
  // ML-DSA seed (`identity-pq-key`, Seal 2), which only it may receive.
  // Until migration 0075 stores that wrap, such an append is unavailable
  // (503, retryable) rather than refused as incomplete.
  if (pqEntry && keyedTargets.length > 0) await requirePqIdentityStorage(db);
  const keyedPurposes: E2eeWrapPurpose[] = pqEntry
    ? ['account-key', 'identity-key', 'identity-pq-key', 'unlock-target-key']
    : ['account-key', 'identity-key', 'unlock-target-key'];
  for (const target of keyedTargets) {
    for (const purpose of keyedPurposes) {
      if (
        !wraps.some(
          (w) => w.purpose === purpose && w.targetId === target.targetId
        )
      ) {
        invalid(
          `A new or migrated unlock target requires ${purpose} (${target.targetId})`
        );
      }
    }
  }
  // A target migrated before migration 0075 stored the ML-DSA seed (a
  // floor accepted by #2611 kept only the wraps it then supported) has
  // none: a later version 4 append may add that one wrap, once, to a target
  // the entry lists with its ML-KEM key. The batch inserts it only while
  // the target still has none.
  const seedRepairs = new Set<string>();
  const offeredSeeds = wraps.filter(
    (w) =>
      w.purpose === 'identity-pq-key' &&
      !keyedTargets.some((target) => target.targetId === w.targetId)
  );
  if (pqEntry && offeredSeeds.length > 0) {
    await requirePqIdentityStorage(db);
    const held = new Set(
      (
        (
          await db
            .prepare(
              `SELECT target_id FROM e2ee_key_wraps
               WHERE user_id = ? AND generation = ? AND purpose = 'identity-pq-key'`
            )
            .bind(userId, current.generation)
            .all<{ target_id: string }>()
        ).results ?? []
      ).map((row) => row.target_id)
    );
    for (const wrap of offeredSeeds) {
      const target = pqEntry.unlockTargets.find(
        (t) => t.targetId === wrap.targetId
      );
      if (!target?.mlKemKeyHash) {
        invalid(
          `The ML-DSA seed is sealed only to a migrated unlock target (${wrap.targetId})`
        );
      }
      if (held.has(wrap.targetId)) {
        invalid(`${wrap.targetId} already holds the identity's ML-DSA seed`);
      }
      seedRepairs.add(wrap.targetId);
    }
  }
  if (
    wraps.some(
      (w) =>
        (w.purpose === 'identity-key' ||
          w.purpose === 'identity-pq-key' ||
          w.purpose === 'unlock-target-key') &&
        !keyedTargets.some((target) => target.targetId === w.targetId) &&
        !(w.purpose === 'identity-pq-key' && seedRepairs.has(w.targetId))
    )
  ) {
    invalid(
      'Only a new or migrated unlock target may supply identity and target-key wraps'
    );
  }
  const newDevices = list.head.devices.filter(
    (device) => !previous.devices.some((d) => d.deviceId === device.deviceId)
  );
  for (const device of newDevices) {
    if (
      !wraps.some(
        (w) => w.purpose === 'account-key' && w.targetId === device.deviceId
      )
    ) {
      invalid(`The account key is not sealed to ${device.deviceId}`);
    }
  }
  // A device revocation lands with its signed cutoff statement, or not at
  // all, for an account with encrypted projects (e2eeDeviceRemoval.ts).
  const cutoffs = await appendedRevocationCutoffs(
    db,
    userId,
    current.generation,
    list,
    body.cutoffs,
    projectsEnabled
  );
  // Nor while a device it revokes signed a project staged for encryption,
  // which no cutoff can name yet (`stagedSignerFence`).
  const stagedFence = await stagedSignerFence(
    db,
    userId,
    list.head.revoked
      .filter((revocation) => revocation.kind === 'device')
      .map((revocation) => revocation.id)
  );
  // The un-migrated credentials' Seal 1 account-key records the floor
  // names (or named) as historical wraps: kept through this append's
  // rotation, and for the floor append still the records it hashed.
  const retention = await historicalRetention(
    db,
    userId,
    current.generation,
    list.head
  );
  const retentionGuard = retention?.guard ?? { sql: '1 = 1', binds: [] };
  const now = new Date().toISOString();
  const entryHash = toHex(list.headHash);
  const auth = db.authorization;
  // Wraps checked before the floor were checked as Seal 1 deliveries: if
  // the floor lands before the batch, none of this append may land.
  const floorState = checkedPastFloor
    ? { sql: '1 = 1', binds: [] as string[] }
    : (() => {
        const past = pastFloorSql(userId);
        return { sql: `NOT ${past.sql}`, binds: past.binds };
      })();
  // Every later statement lands only if this request's own entry insert
  // did: another request carrying the same signed entry inserts a row with
  // its own `created_at`, so a delayed duplicate (whose insert changed no
  // rows) writes nothing on the strength of the other's entry.
  const guard = {
    sql: `EXISTS (SELECT 1 FROM e2ee_device_list_entries
                  WHERE user_id = ? AND generation = ? AND sequence = ?
                    AND entry_hash = ? AND created_at = ? AND signature = ?)
          AND ${floorState.sql} AND ${auth.sql}`,
    binds: [
      userId,
      current.generation,
      list.head.sequence,
      entryHash,
      now,
      signatureText,
      ...floorState.binds,
      ...auth.binds
    ]
  };
  // A wrap of this append delivers the account key it was checked
  // against: the key current before it (a non-rotating append delivers
  // that key), or the fresh one replacing it (a rotation, which records
  // that key in the history after its wraps). Once a later rotation
  // replaced that key, or an identity replacement its generation, a copy
  // of this request that reaches D1 late delivers a superseded key, so
  // its wraps land nothing even beside an entry row that matches its own.
  const checkedKey = {
    sql: `${guard.sql}
          AND (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
          AND NOT EXISTS (SELECT 1 FROM e2ee_account_key_history
                          WHERE user_id = ? AND generation = ? AND key_sequence = ?)`,
    binds: [
      ...guard.binds,
      userId,
      current.generation,
      userId,
      current.generation,
      accountKeySequence(list, previous.sequence)
    ]
  };
  const revokedIds = list.head.revoked.map((r) => r.id);
  // The projects its cutoffs were checked against must not move before
  // the batch runs; nothing lands if they did.
  const projectsFence = cutoffs?.fence ?? { sql: '1', binds: [] };
  // The floor lands only on the contacts list it names (open issue 1).
  const contactsSql = contactsFence
    ? contactsFenceSql(userId, current.generation, contactsFence)
    : { sql: '1', binds: [] };
  // Nor once a key it certifies lost the stored record it was checked
  // against: a device announcing again in between prunes its old keys.
  const keysSql = pqEntry
    ? storedPqKeysFenceSql(userId, current.generation, pqEntry, pqKeys)
    : { sql: '1', binds: [] };
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO e2ee_device_list_entries
           (user_id, generation, sequence, entry, signature, entry_hash, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?
         WHERE ${auth.sql} AND (SELECT MAX(sequence) FROM e2ee_device_list_entries
                WHERE user_id = ? AND generation = ?) = ?
           AND (SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
           AND ${projectsFence.sql} AND ${stagedFence.sql}
           AND ${retentionGuard.sql} AND ${floorState.sql}
           AND ${contactsSql.sql} AND ${keysSql.sql}`
      )
      .bind(
        userId,
        current.generation,
        list.head.sequence,
        entryText,
        signatureText,
        entryHash,
        now,
        ...auth.binds,
        userId,
        current.generation,
        before.sequence,
        userId,
        current.generation,
        ...projectsFence.binds,
        ...stagedFence.binds,
        ...retentionGuard.binds,
        ...floorState.binds,
        ...contactsSql.binds,
        ...keysSql.binds
      ),
    // Every post-quantum key the entry certifies, unless already stored.
    ...[...pqKeys.values()].map((key) =>
      insertPqKey(db, userId, current.generation, key, now, guard)
    ),
    ...(rotation
      ? [
          // A rotation replaces every wrap of the old account key, so a
          // removed device or target keeps none. The historical wraps are
          // not current wraps: they stay (a removed target's go below).
          currentWrapsDeletion(db, userId, current.generation, retention, guard)
        ]
      : []),
    ...revokedIds.map((id) =>
      db
        .prepare(
          `DELETE FROM e2ee_key_wraps
           WHERE user_id = ? AND generation = ? AND target_id = ? AND ${guard.sql}`
        )
        .bind(userId, current.generation, id, ...guard.binds)
    ),
    // A device certified now no longer needs its read-only approval wrap.
    ...newDevices.map((device) =>
      db
        .prepare(
          `DELETE FROM e2ee_key_wraps
           WHERE user_id = ? AND generation = ? AND purpose = 'account-key-approval'
             AND target_id = ? AND ${guard.sql}`
        )
        .bind(userId, current.generation, device.deviceId, ...guard.binds)
    ),
    ...wraps.map((wrap) =>
      insertWrap(
        db,
        userId,
        current.generation,
        list.head.sequence,
        wrap,
        now,
        wrap.purpose === 'identity-pq-key' && seedRepairs.has(wrap.targetId)
          ? {
              sql: `${checkedKey.sql}
                    AND NOT EXISTS (SELECT 1 FROM e2ee_key_wraps
                                    WHERE user_id = ? AND generation = ?
                                      AND purpose = 'identity-pq-key'
                                      AND target_id = ?)`,
              binds: [
                ...checkedKey.binds,
                userId,
                current.generation,
                wrap.targetId
              ]
            }
          : checkedKey
      )
    ),
    ...(history ? [insertHistory(db, userId, history, now, guard)] : []),
    ...(cutoffs ? [cutoffs.insert(guard, now)] : []),
    // A removed device keeps no session to act through.
    ...(list.head.revoked.some((revocation) => revocation.kind === 'device')
      ? endOtherSessions(db, userId, guard)
      : []),
    // Nor a last-used day (migration 0069).
    ...(await deviceLastUsedRevocationStatements(
      db,
      userId,
      list.head.revoked
        .filter((revocation) => revocation.kind === 'device')
        .map((revocation) => revocation.id),
      guard
    ))
  ];
  const results = await batchWithWraps(db, statements);
  if ((results[0]?.meta?.changes ?? 0) !== 1) {
    // A contacts append or reseal landed between staging and the floor:
    // the browser re-reads the list and restages the floor.
    if (contactsFence) {
      await checkContactsFence(db, userId, current.generation, contactsFence);
    }
    // A key record it certifies, pruned by an announcement since.
    if (keysSql.binds.length && !(await holds(db, keysSql))) {
      refuse(
        409,
        'E2EE_DEVICE_LIST_CONFLICT',
        'A device announced new post-quantum keys meanwhile. Reload and try again.'
      );
    }
    // A project created, shared, committed to or saved to since the
    // cutoffs were checked, or one cut over to encrypted storage: the
    // browser signs them again.
    if ((await cutoffs?.moved()) || (await stagedFence.moved())) {
      refuseCutoffsIncomplete();
    }
    // Or a record the revoked device staged since the check.
    await refuseIfSigned(db, stagedFence.signed, STAGED_SIGNER_MESSAGE);
    // Or a historical wrap the floor names, changed since it was hashed.
    if (!(await historicalRetentionHolds(db, retention))) {
      refuse(
        409,
        HISTORICAL_WRAP_CONFLICT_CODE,
        'An account key record the floor names changed meanwhile. Reload and try again.'
      );
    }
    refuse(
      409,
      'E2EE_DEVICE_LIST_CONFLICT',
      'The device list changed meanwhile. Reload and try again.'
    );
  }
  return loadAccount(db, userId);
}

function decodeOrRefuse(
  entry: Uint8Array
): DeviceListEntry | PqDeviceListEntry {
  try {
    return decodeStoredEntry(entry);
  } catch (error) {
    if (error instanceof E2eeError) refuseKeys(error);
    throw error;
  }
}

/** A stored row in device-list format version 4 (`PQ_DEVICE_LIST_ENTRY_PREFIX`). */
function isVersion4Row(row: EntryRow): boolean {
  return isVersion4EntryText(row.entry);
}

/**
 * The post-quantum keys of a version 4 entry: every record a request
 * supplies must be one the entry certifies, and every key the entry
 * certifies must have a record, supplied or already stored, so a reader can
 * always fetch what the list names.
 */
async function checkPqKeyRecords(
  db: D1Database,
  userId: string,
  generation: number,
  entry: PqDeviceListEntry,
  supplied: ReadonlyMap<string, ParsedPqKey>
): Promise<void> {
  const certified = certifiedPqKeys(entry);
  for (const key of supplied.values()) {
    if (certified.get(key.keyHash) !== key.algorithm) {
      invalid(
        'A post-quantum key record names a key the entry does not certify'
      );
    }
  }
  const stored = await storedPqKeyHashes(
    db,
    userId,
    generation,
    certified.keys()
  );
  for (const [hash, algorithm] of certified) {
    if (!supplied.has(hash) && stored.get(hash) !== algorithm) {
      invalid(`The ${algorithm} key ${hash} the entry certifies has no record`);
    }
  }
}

/**
 * What the PQ floor append fences the contacts list on (ADR-024, Per-account
 * switch, open issue 1). The floor names the **inner** head the client
 * verified; the Worker cannot open sealed records, so the client also names
 * the stored row it read at that sequence by its `entry_hash` (the sealed
 * record's hash, or a plaintext entry's own). Null for an empty list.
 */
interface ContactsFence {
  /** Rows the generation holds: the named sequence + 1, or 0. */
  readonly count: number;
  /** The stored head row's `entry_hash`; null for an empty list. */
  readonly headRecordHash: string | null;
  /**
   * The inner head the floor signs (`contactsHead.entryHash`); null for an
   * empty list. A plaintext head row is its own inner entry, so its
   * `entry_hash` must be this one.
   */
  readonly headEntryHash: string | null;
}

function parseContactsFence(
  value: unknown,
  floor: NonNullable<PqDeviceListEntry['floor']>
): ContactsFence {
  const head = floor.contactsHead;
  if (head === null) {
    if (value !== undefined && value !== null) {
      invalid('An empty contacts list has no head record');
    }
    return { count: 0, headRecordHash: null, headEntryHash: null };
  }
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) {
    invalid('contactsRecordHash must be the hex hash of the contacts head row');
  }
  return {
    count: head.sequence + 1,
    headRecordHash: value,
    headEntryHash: toHex(head.entryHash)
  };
}

/**
 * The predicate, in the floor's own insert: the generation holds exactly
 * `count` contacts rows, and for a non-empty list its row at `count - 1`
 * is the one the client named. A contacts append changes the count and a
 * reseal the head row's hash, so either one landing first makes the floor
 * conflict. A plaintext head row is moreover the inner head the floor
 * signs (`contactsInnerSql`); only a sealed one cannot be opened here.
 */
function contactsFenceSql(
  userId: string,
  generation: number,
  fence: ContactsFence
): { sql: string; binds: (string | number)[] } {
  const named = contactsNamedSql(userId, generation, fence);
  const inner = contactsInnerSql(userId, generation, fence);
  return {
    sql: `${named.sql} AND ${inner.sql}`,
    binds: [...named.binds, ...inner.binds]
  };
}

/** The stored list is the one the client named: its count and head row. */
function contactsNamedSql(
  userId: string,
  generation: number,
  fence: ContactsFence
): { sql: string; binds: (string | number)[] } {
  const count = `(SELECT COUNT(*) FROM e2ee_contact_entries
                  WHERE user_id = ? AND generation = ?) = ?`;
  if (fence.headRecordHash === null) {
    return { sql: count, binds: [userId, generation, 0] };
  }
  return {
    sql: `${count} AND (SELECT entry_hash FROM e2ee_contact_entries
                        WHERE user_id = ? AND generation = ? AND sequence = ?) = ?`,
    binds: [
      userId,
      generation,
      fence.count,
      userId,
      generation,
      fence.count - 1,
      fence.headRecordHash
    ]
  };
}

/**
 * A plaintext head row (its `entry_hash` is its own `contactsEntryHash`) is
 * the inner head the floor signs. Without it a client could name the
 * stored plaintext row as `contactsRecordHash` and sign another inner hash
 * at the same sequence, pinning a contacts head the list never held.
 */
function contactsInnerSql(
  userId: string,
  generation: number,
  fence: ContactsFence
): { sql: string; binds: (string | number)[] } {
  if (fence.headEntryHash === null) return { sql: '1', binds: [] };
  return {
    sql: `NOT EXISTS (SELECT 1 FROM e2ee_contact_entries
                      WHERE user_id = ? AND generation = ? AND sequence = ?
                        AND substr(entry, 1, ?) = ? AND entry_hash != ?)`,
    binds: [
      userId,
      generation,
      fence.count - 1,
      PLAINTEXT_CONTACTS_PREFIX.length,
      PLAINTEXT_CONTACTS_PREFIX,
      fence.headEntryHash
    ]
  };
}

/**
 * Refuses the floor when the stored contacts list is not the one named
 * (409: the browser re-reads it and restages), or when the floor signs an
 * inner head other than the stored plaintext one it names (400).
 */
async function checkContactsFence(
  db: D1Database,
  userId: string,
  generation: number,
  fence: ContactsFence
): Promise<void> {
  if (!(await holds(db, contactsNamedSql(userId, generation, fence)))) {
    refuse(
      409,
      'E2EE_CONTACTS_CONFLICT',
      'Your contacts list changed meanwhile. Reload it and switch again.'
    );
  }
  if (!(await holds(db, contactsInnerSql(userId, generation, fence)))) {
    refuse(
      400,
      'E2EE_CONTACTS_INVALID',
      'The floor names a contacts head other than the stored one.'
    );
  }
}

/**
 * Every key a version 4 entry certifies that the request does not supply
 * (`checkPqKeyRecords` found each stored) still has its record when the
 * batch runs; the supplied ones are inserted after the entry. One
 * JSON-array parameter, never one per key (D1's 100-parameter limit).
 */
function storedPqKeysFenceSql(
  userId: string,
  generation: number,
  entry: PqDeviceListEntry,
  supplied: ReadonlyMap<string, ParsedPqKey>
): { sql: string; binds: (string | number)[] } {
  const stored = [...certifiedPqKeys(entry)].filter(
    ([hash]) => !supplied.has(hash)
  );
  if (stored.length === 0) return { sql: '1', binds: [] };
  return {
    sql: `NOT EXISTS (
            SELECT 1 FROM json_each(?) AS certified
            WHERE NOT EXISTS (
              SELECT 1 FROM e2ee_pq_public_keys
              WHERE user_id = ? AND generation = ?
                AND key_hash = json_extract(certified.value, '$[0]')
                AND algorithm = json_extract(certified.value, '$[1]')))`,
    binds: [JSON.stringify(stored), userId, generation]
  };
}

/** Whether a fence predicate holds now (for classifying a refused batch). */
async function holds(
  db: D1Database,
  predicate: { sql: string; binds: readonly unknown[] }
): Promise<boolean> {
  const row = await db
    .prepare(`SELECT (${predicate.sql}) AS held`)
    .bind(...predicate.binds)
    .first<{ held: number | null }>();
  return row?.held === 1;
}

// --- Device approval ------------------------------------------------------

interface ApprovalRow {
  id: string;
  device_id: string;
  label: string;
  signing_key: string;
  unlock_key: string;
  commitment: string | null;
  approver_key: string | null;
  approver_nonce: string | null;
  device_nonce: string | null;
  grant_statement: string | null;
  grant_signature: string | null;
  state: E2eeApprovalState;
  created_at: string;
  expires_at: string;
  /** A version 3 request's PQ keys; absent before migration 0075. */
  ml_kem_key?: string | null;
  ml_dsa_key?: string | null;
}

const APPROVAL_COLUMNS = `id, device_id, label, signing_key, unlock_key,
  commitment, approver_key, approver_nonce, device_nonce, grant_statement,
  grant_signature, state, created_at, expires_at`;

/** The columns to read: the PQ keys too once migration 0075 is in. */
async function approvalColumns(db: D1Database): Promise<string> {
  return (await isE2eePqIdentityColumnsReady(db))
    ? `${APPROVAL_COLUMNS}, ml_kem_key, ml_dsa_key`
    : APPROVAL_COLUMNS;
}

function approvalRecord(row: ApprovalRow): E2eeApprovalRecord {
  return {
    id: row.id,
    deviceId: row.device_id,
    label: row.label,
    signingKey: row.signing_key,
    unlockKey: row.unlock_key,
    commitment: row.commitment,
    approverKey: row.approver_key,
    approverNonce: row.approver_nonce,
    deviceNonce: row.device_nonce,
    grant:
      row.grant_statement && row.grant_signature
        ? { statement: row.grant_statement, signature: row.grant_signature }
        : null,
    state: row.state,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    // Relayed to the approver as stored (ADR-024, After the floor).
    ...(row.ml_kem_key === undefined
      ? {}
      : { mlKemKey: row.ml_kem_key, mlDsaKey: row.ml_dsa_key ?? null })
  };
}

function isApprovalLabel(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    new TextEncoder().encode(value).byteLength <= 64 &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  );
}

async function p256(
  value: Uint8Array,
  kind: 'ECDH' | 'ECDSA',
  what: string
): Promise<void> {
  try {
    await (kind === 'ECDH'
      ? importEncryptionPublicKey(value)
      : importSigningPublicKey(value));
  } catch {
    invalid(`${what} is not a P-256 public key`);
  }
}

async function approvalRow(
  db: D1Database,
  userId: string,
  id: string,
  now: string
): Promise<ApprovalRow> {
  const row = await db
    .prepare(
      `SELECT ${await approvalColumns(db)} FROM e2ee_device_approvals
       WHERE id = ? AND user_id = ? AND expires_at > ?`
    )
    .bind(id, userId, now)
    .first<ApprovalRow>();
  if (!row) {
    refuse(
      404,
      'E2EE_APPROVAL_NOT_FOUND',
      'This approval request has expired.'
    );
  }
  return row;
}

function randomApprovalId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return `apr_${toHex(bytes)}`;
}

async function handleCreateApproval(
  db: WriteDatabase,
  userId: string,
  body: Record<string, unknown>,
  pqSwitchOpen: boolean
): Promise<E2eeApprovalRecord> {
  if (!isId(body.deviceId)) invalid('deviceId is not an id');
  if (!isApprovalLabel(body.label))
    invalid('label must be 1..64 bytes of text');
  const signingKey = bytesField(body.signingKey, 'signingKey', { exact: 65 });
  const unlockKey = bytesField(body.unlockKey, 'unlockKey', { exact: 65 });
  await p256(signingKey, 'ECDSA', 'signingKey');
  await p256(unlockKey, 'ECDH', 'unlockKey');
  if (toHex(signingKey) === toHex(unlockKey)) {
    invalid('The signing and unlock keys must differ');
  }
  const commitment =
    body.commitment === undefined
      ? null
      : (bytesField(body.commitment, 'commitment', { exact: 32 }),
        body.commitment as string);
  // A version 3 request (ADR-024, After the floor) carries the device's
  // ML-KEM and ML-DSA public keys, relayed to the approver: a hybrid
  // exchange, answered only by a version 3 grant. An account past its floor
  // takes no classical request, which could never be answered.
  const pqKeys = await parseApprovalPqKeys(body);
  if (pqKeys) {
    await requirePqIdentityStorage(db);
    // Storing and relaying a device's PQ keys prepares the switch: only
    // where it is open, or for an account that already switched.
    await requirePqSwitchOpen(db, userId, pqSwitchOpen);
  }
  if (!(await currentIdentity(db, userId))) {
    refuse(409, 'E2EE_NOT_SET_UP', 'Encryption keys are not set up yet.');
  }
  if (!pqKeys && (await accountPastFloor(db, userId))) {
    refuseClassicalApprovalRequest();
  }
  const authorization = executionAuthorization(db.authorization);
  const nowMs = Date.now();
  const now = new Date(nowMs).toISOString();
  await db
    .prepare(
      `DELETE FROM e2ee_device_approvals WHERE user_id = ? AND created_at < ?
         AND NOT (state = 'completed' AND EXISTS (
           SELECT 1 FROM e2ee_key_wraps w
           WHERE w.user_id = e2ee_device_approvals.user_id
             AND w.target_id = e2ee_device_approvals.device_id
             AND w.purpose = 'account-key-approval'
         ) AND NOT EXISTS (
           SELECT 1 FROM e2ee_device_approvals newer
           WHERE newer.user_id = e2ee_device_approvals.user_id
             AND newer.device_id = e2ee_device_approvals.device_id
             AND newer.state = 'completed'
             AND (newer.created_at > e2ee_device_approvals.created_at
               OR (newer.created_at = e2ee_device_approvals.created_at
                 AND newer.id > e2ee_device_approvals.id))
         )) AND ${authorization.sql}`
    )
    .bind(
      userId,
      new Date(nowMs - APPROVAL_RETENTION_MS).toISOString(),
      ...authorization.binds
    )
    .run();
  const counts = await db
    .prepare(
      `SELECT
         COUNT(*) AS recent,
         SUM(state <> 'completed' AND expires_at > ?) AS open
       FROM e2ee_device_approvals WHERE user_id = ? AND created_at >= ?`
    )
    .bind(now, userId, new Date(nowMs - APPROVAL_RETENTION_MS).toISOString())
    .first<{ recent: number; open: number | null }>();
  if ((counts?.open ?? 0) >= MAX_OPEN_APPROVALS) {
    refuse(
      429,
      'E2EE_APPROVAL_RATE_LIMITED',
      'Too many devices are waiting for approval. Finish or cancel one first.'
    );
  }
  if ((counts?.recent ?? 0) >= MAX_APPROVALS_PER_HOUR) {
    refuse(
      429,
      'E2EE_APPROVAL_RATE_LIMITED',
      'Too many approval requests this hour. Try again later.'
    );
  }
  const id = randomApprovalId();
  // A classical request lands only while the account has no floor: one
  // that commits after the check above could never be answered.
  const floorFence = pqKeys
    ? { sql: '1 = 1', binds: [] as string[] }
    : (() => {
        const past = pastFloorSql(userId);
        return { sql: `NOT ${past.sql}`, binds: past.binds };
      })();
  const inserted = await db
    .prepare(
      `INSERT INTO e2ee_device_approvals
         (id, user_id, device_id, label, signing_key, unlock_key, commitment,
          state, created_at, expires_at${pqKeys ? ', ml_kem_key, ml_dsa_key' : ''})
       SELECT ?, ?, ?, ?, ?, ?, ?, 'requested', ?, ?${pqKeys ? ', ?, ?' : ''}
       WHERE ${authorization.sql} AND ${floorFence.sql}
         AND (SELECT COUNT(*) FROM e2ee_device_approvals
              WHERE user_id = ? AND state <> 'completed' AND expires_at > ?) < ?
         AND (SELECT COUNT(*) FROM e2ee_device_approvals
              WHERE user_id = ? AND created_at >= ?) < ?`
    )
    .bind(
      id,
      userId,
      body.deviceId,
      body.label,
      body.signingKey,
      body.unlockKey,
      commitment,
      now,
      new Date(nowMs + APPROVAL_TTL_MS).toISOString(),
      ...(pqKeys ? [pqKeys.mlKemKey, pqKeys.mlDsaKey] : []),
      ...authorization.binds,
      ...floorFence.binds,
      userId,
      now,
      MAX_OPEN_APPROVALS,
      userId,
      new Date(nowMs - APPROVAL_RETENTION_MS).toISOString(),
      MAX_APPROVALS_PER_HOUR
    )
    .run();
  if ((inserted.meta?.changes ?? 0) !== 1) {
    if (!pqKeys && (await accountPastFloor(db, userId))) {
      refuseClassicalApprovalRequest();
    }
    refuse(
      429,
      'E2EE_APPROVAL_RATE_LIMITED',
      'Too many approval requests. Finish or cancel one, or try again later.'
    );
  }
  return approvalRecord(await approvalRow(db, userId, id, now));
}

async function moveApproval(
  db: WriteDatabase,
  userId: string,
  id: string,
  update: { set: string; binds: unknown[]; from: E2eeApprovalState[] },
  extraWhere = ''
): Promise<E2eeApprovalRecord> {
  const authorization = executionAuthorization(db.authorization);
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `UPDATE e2ee_device_approvals SET ${update.set}
       WHERE id = ? AND user_id = ? AND expires_at > ?
         AND state IN (${update.from.map(() => '?').join(', ')}) ${extraWhere} AND ${authorization.sql}`
    )
    .bind(
      ...update.binds,
      id,
      userId,
      now,
      ...update.from,
      ...authorization.binds
    )
    .run();
  if ((result.meta?.changes ?? 0) !== 1) {
    await approvalRow(db, userId, id, now);
    refuse(
      409,
      'E2EE_APPROVAL_STATE',
      'This approval request has moved on. Reload it.'
    );
  }
  return approvalRecord(await approvalRow(db, userId, id, now));
}

/** A version 1 or 2 grant's statement, as stored before migration 0075. */
const MAX_GRANT_BYTES = 384;
/** A version 3 grant's (migration 0075). */
const MAX_HYBRID_GRANT_BYTES = 512;

/**
 * A version 1 or 2 grant for a classical request: for this account, device,
 * its two keys and the current identity, signed by a device of the current
 * list. Returns the grant, the approver and whether the head already
 * certifies the device with those keys.
 */
async function verifyClassicalApprovalGrant(
  userId: string,
  row: ApprovalRow,
  list: VerifiedPqDeviceList,
  signed: { statement: Uint8Array; signature: Uint8Array }
): Promise<{
  grant: DeviceApprovalGrant;
  approver: { signingKey: Uint8Array };
  certifiedHere: boolean;
}> {
  let grant;
  try {
    grant = decodeDeviceApprovalGrant(signed.statement);
  } catch (error) {
    if (error instanceof E2eeError) refuseKeys(error);
    throw error;
  }
  const keysHash = await deviceKeysHash(
    fromBase64Url(row.signing_key),
    fromBase64Url(row.unlock_key)
  );
  if (
    grant.userId !== userId ||
    grant.deviceId !== row.device_id ||
    toHex(grant.deviceKeysHash) !== toHex(keysHash) ||
    toHex(grant.identityKeyHash) !== toHex(list.identityKeyHash)
  ) {
    invalid('The grant does not describe this approval');
  }
  const approver = list.devices.find(
    (d) => toHex(d.signingKeyHash) === toHex(grant.approverKeyHash)
  );
  if (!approver) {
    refuse(
      403,
      'E2EE_APPROVER_UNKNOWN',
      'Only a device in the current device list can approve.'
    );
  }
  try {
    await verifyDeviceApprovalGrant(signed, approver.signingKey);
  } catch (error) {
    if (error instanceof E2eeError) {
      refuse(403, 'E2EE_APPROVER_UNKNOWN', 'The grant signature is not valid.');
    }
    throw error;
  }
  const certifiedHere = list.devices.some(
    (d) =>
      d.deviceId === row.device_id &&
      toBase64Url(d.signingKey) === row.signing_key &&
      toBase64Url(d.unlockKey) === row.unlock_key
  );
  return { grant, approver, certifiedHere };
}

async function handleCompleteApproval(
  db: WriteDatabase,
  userId: string,
  id: string,
  body: Record<string, unknown>
): Promise<E2eeApprovalRecord> {
  const now = new Date().toISOString();
  const row = await approvalRow(db, userId, id, now);
  const grantBody = record(body.grant, 'grant');
  // A version 3 grant is 100 bytes longer than versions 1 and 2 (checked
  // below once its version is known).
  const statement = bytesField(grantBody.statement, 'grant.statement', {
    max: MAX_HYBRID_GRANT_BYTES
  });
  // A hybrid one is refused below with its own reason, not its length.
  const signature = bytesField(grantBody.signature, 'grant.signature', {
    max: HYBRID_SIGNATURE_BYTES
  });
  const sealed =
    body.sealedAccountKey === undefined
      ? null
      : (bytesField(body.sealedAccountKey, 'sealedAccountKey', {
          max: MAX_SEALED_APPROVAL_BYTES
        }),
        body.sealedAccountKey as string);
  const current = await currentIdentity(db, userId);
  if (!current) {
    refuse(409, 'E2EE_NOT_SET_UP', 'Encryption keys are not set up yet.');
  }
  // A read-only approval is an account-key delivery too: Seal 2 only after
  // the floor; before it a Seal 1 record no larger than it ever was.
  if (sealed !== null) {
    if (await accountPastFloor(db, userId)) {
      checkSeal2Delivery('account-key-approval', sealed, 'sealedAccountKey');
    } else {
      checkNoSeal2Delivery('account-key-approval', sealed, 'sealedAccountKey');
      if (fromBase64Url(sealed).byteLength > MAX_SEALED_APPROVAL_V1_BYTES) {
        invalid('sealedAccountKey is too long');
      }
    }
  }
  const list = await verifiedChain(
    db,
    userId,
    current.generation,
    fromBase64Url(current.identity_key),
    (await entryRows(db, userId, current.generation)).map(toSigned)
  );
  const v3 = statement[3] === DEVICE_APPROVAL_GRANT_VERSION_3;
  // The exchange's version is the request's: one that carried post-quantum
  // keys is hybrid and takes only a version 3 grant, whose pk_new covers
  // all four keys; a classical one never takes a version 3 grant.
  const hybridExchange =
    typeof row.ml_kem_key === 'string' && typeof row.ml_dsa_key === 'string';
  // After the floor an approval is a version 3 grant, hybrid signed by the
  // approving device's pair, and the account key reaches the new device by
  // Seal 2 only, in the append that certifies it (ADR-024, After the
  // floor). Version 1 and 2 grants and a Seal 1 copy are refused. The floor
  // comes from the list whose head the batch below is fenced on, so a floor
  // landing after this read makes the completion conflict.
  if (list.floor) {
    // Checked again here: the floor may have landed since the check above.
    if (sealed !== null) {
      checkSeal2Delivery('account-key-approval', sealed, 'sealedAccountKey');
    }
    if (!v3) refuseClassicalAfterFloor('device approval grant');
  }
  if (hybridExchange && !v3) {
    refuse(
      400,
      PQ_FLOOR_HYBRID_REQUIRED_CODE,
      'A post-quantum approval request takes only a version 3 grant.'
    );
  }
  if (!hybridExchange && v3) {
    invalid('A version 3 grant answers only a post-quantum approval request');
  }
  let grant: DeviceApprovalGrant;
  let approver: { signingKey: Uint8Array };
  let certifiedHere: boolean;
  if (v3) {
    if (
      signature.byteLength !== HYBRID_SIGNATURE_BYTES ||
      signature[0] !== HYBRID_SIGNATURE_VERSION
    ) {
      invalid('A version 3 grant carries a hybrid signature');
    }
    if (sealed !== null) {
      invalid(
        'After the post-quantum floor the account key reaches a new device only in the entry that certifies it'
      );
    }
    ({ grant, approver, certifiedHere } = await verifyHybridApprovalGrant(
      db,
      current.generation,
      list,
      {
        userId,
        deviceId: row.device_id,
        signingKey: fromBase64Url(row.signing_key),
        unlockKey: fromBase64Url(row.unlock_key),
        mlKemPublicKey: fromBase64Url(row.ml_kem_key!),
        mlDsaPublicKey: fromBase64Url(row.ml_dsa_key!)
      },
      { statement, signature }
    ));
    if (!grant.certified) {
      invalid(
        'After the post-quantum floor a device is approved only by certifying it'
      );
    }
  } else {
    if (statement.byteLength > MAX_GRANT_BYTES) {
      invalid(`grant.statement must be at most ${MAX_GRANT_BYTES} bytes`);
    }
    if (signature.byteLength !== VERSION_1_SIGNATURE_BYTES) {
      invalid(`grant.signature must be ${VERSION_1_SIGNATURE_BYTES} bytes`);
    }
    ({ grant, approver, certifiedHere } = await verifyClassicalApprovalGrant(
      userId,
      row,
      list,
      { statement, signature }
    ));
  }
  if (grant.certified !== certifiedHere) {
    invalid(
      grant.certified
        ? 'The grant claims a certification the device list does not hold'
        : 'The device is already certified'
    );
  }
  if (grant.certified === (sealed !== null)) {
    invalid(
      grant.certified
        ? 'A certified device opens its own account-key wrap'
        : 'An uncertified approval carries the sealed account key'
    );
  }
  if (
    grant.headSequence !== list.head.sequence ||
    toHex(grant.headHash) !== toHex(list.headHash)
  ) {
    refuse(
      409,
      'E2EE_DEVICE_LIST_CONFLICT',
      'The device list changed meanwhile. Reload and try again.'
    );
  }
  const statementText = grantBody.statement as string;
  // Preserve accepted equivalent encodings of an already-stored point. New
  // responders are stored canonically; the predicate also covers a compare
  // flow starting after we read a requested scan approval.
  const sameResponder =
    row.approver_key !== null &&
    toHex(fromBase64Url(row.approver_key)) === toHex(approver.signingKey);
  const responderKey = sameResponder
    ? row.approver_key
    : toBase64Url(approver.signingKey);
  const readOnlyCount = sealed
    ? await db
        .prepare(
          `
    SELECT COUNT(*) AS count, COALESCE(MAX(CASE WHEN target_id = ? THEN 1 ELSE 0 END), 0) AS existing
    FROM e2ee_key_wraps WHERE user_id = ? AND generation = ? AND purpose = 'account-key-approval'
  `
        )
        .bind(row.device_id, userId, current.generation)
        .first<{ count: number; existing: number }>()
    : null;
  if (
    readOnlyCount &&
    !readOnlyCount.existing &&
    readOnlyCount.count >= MAX_READ_ONLY_DEVICES
  ) {
    refuse(
      409,
      'E2EE_READ_ONLY_DEVICE_LIMIT',
      `At most ${MAX_READ_ONLY_DEVICES} read-only devices can share this account key. Certify or revoke existing devices before approving another.`
    );
  }
  const readOnlyGuard = sealed
    ? {
        sql: `(EXISTS (SELECT 1 FROM e2ee_key_wraps WHERE user_id = ? AND generation = ?
                   AND purpose = 'account-key-approval' AND target_id = ?)
           OR (SELECT COUNT(*) FROM e2ee_key_wraps WHERE user_id = ? AND generation = ?
                   AND purpose = 'account-key-approval') < ?)`,
        binds: [
          userId,
          current.generation,
          row.device_id,
          userId,
          current.generation,
          MAX_READ_ONLY_DEVICES
        ]
      }
    : { sql: '1 = 1', binds: [] };
  const headGuard = {
    sql: `(SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
      AND (SELECT entry_hash FROM e2ee_device_list_entries WHERE user_id = ?
           ORDER BY generation DESC, sequence DESC LIMIT 1) = ?`,
    binds: [userId, current.generation, userId, toHex(list.headHash)]
  };
  // The UPDATE gates the wrap insert through changes().
  const authorization = executionAuthorization(db.authorization);
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE e2ee_device_approvals
         SET state = 'completed', grant_statement = ?, grant_signature = ?
         WHERE id = ? AND user_id = ? AND expires_at > ?
           AND state IN ('requested', 'revealed')
           AND ((state = 'revealed' AND approver_key = ?)
                OR (state = 'requested' AND (commitment IS NULL OR approver_key IS NULL)))
           AND ${headGuard.sql} AND ${readOnlyGuard.sql} AND ${authorization.sql}`
      )
      .bind(
        statementText,
        grantBody.signature,
        id,
        userId,
        now,
        responderKey,
        ...headGuard.binds,
        ...readOnlyGuard.binds,
        ...authorization.binds
      )
  ];
  if (sealed) {
    statements.push(
      insertWrap(
        db,
        userId,
        current.generation,
        list.head.sequence,
        {
          purpose: 'account-key-approval',
          targetId: row.device_id,
          wrapped: sealed
        },
        now,
        {
          // D1 executes this batch in one transaction. As in the persistence
          // adapter, changes() binds the child write to its preceding UPDATE,
          // including duplicate grants that already have a completed row.
          sql: `changes() = 1 AND EXISTS (SELECT 1 FROM e2ee_device_approvals
                        WHERE id = ? AND user_id = ? AND state = 'completed' AND grant_statement = ?)
                        AND ${headGuard.sql} AND ${readOnlyGuard.sql} AND ${db.authorization.sql}`,
          binds: [
            id,
            userId,
            statementText,
            ...headGuard.binds,
            ...readOnlyGuard.binds,
            ...db.authorization.binds
          ]
        }
      )
    );
  }
  const results = await batchWithWraps(db, statements);
  if ((results[0]?.meta?.changes ?? 0) !== 1) {
    refuse(
      409,
      'E2EE_APPROVAL_STATE',
      'This approval request has moved on. Reload it.'
    );
  }
  return approvalRecord(await approvalRow(db, userId, id, now));
}

/** A path segment as an approval id; anything malformed is simply unknown. */
function approvalIdOf(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    refuse(
      404,
      'E2EE_APPROVAL_NOT_FOUND',
      'This approval request has expired.'
    );
  }
}

const APPROVALS_ROUTE = /^\/api\/e2ee\/approvals\/([^/]+)$/;
/** A device's PQ key announcement (ADR-024 stage b, migration 0074). */
export const PQ_KEY_ANNOUNCEMENTS_ROUTE = '/api/e2ee/pq-key-announcements';
const APPROVAL_ACTION_ROUTE =
  /^\/api\/e2ee\/approvals\/([^/]+)\/(respond|reveal|complete)$/;

/** Cache only proven readiness, so a later migration needs no redeploy. */
const readyDatabases = new WeakSet<D1Database>();

/**
 * Which E2EE key tables D1 holds: `missing` before migration 0029,
 * `keys-only` with 0029 but not 0030 (the account-key history), `ready`
 * with both. Any other answer is refused, so erasure never omits rows it
 * cannot see.
 */
export type E2eeKeyStorage = 'missing' | 'keys-only' | 'ready';

/** Every E2EE key table, children before parents, for erasure. */
export const E2EE_KEY_TABLES = Object.freeze([
  'e2ee_account_key_history',
  'e2ee_key_wraps',
  'e2ee_device_list_entries',
  'e2ee_identities',
  'e2ee_device_approvals'
] as const);

export async function e2eeKeyStorage(db: D1Database): Promise<E2eeKeyStorage> {
  if (readyDatabases.has(db)) return 'ready';
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS tables,
              COALESCE(SUM(name = 'e2ee_account_key_history'), 0) AS history
         FROM sqlite_master
         WHERE type = 'table' AND name IN (
           'e2ee_identities', 'e2ee_device_list_entries',
           'e2ee_key_wraps', 'e2ee_device_approvals',
           'e2ee_account_key_history'
         )`
    )
    .first<{ tables: number; history: number }>();
  // Only a successful count of zero proves there is no E2EE profile data.
  // Unknown or partial readiness must not let erasure omit existing key rows.
  if (row?.tables === 0) return 'missing';
  if (row?.tables === 4 && row.history === 0) return 'keys-only';
  if (row?.tables !== 5 || row.history !== 1) {
    refuse(
      503,
      'E2EE_UNAVAILABLE',
      'Encryption key storage readiness could not be determined.'
    );
  }
  readyDatabases.add(db);
  return 'ready';
}

/** True only when every key table, the account-key history included, exists. */
export async function isE2eeKeyStorageReady(db: D1Database): Promise<boolean> {
  return (await e2eeKeyStorage(db)) === 'ready';
}

/** The key tables erasure must clear, children first; none before 0029. */
export async function e2eeErasureTables(
  db: D1Database
): Promise<readonly string[]> {
  const storage = await e2eeKeyStorage(db);
  if (storage === 'missing') return [];
  return storage === 'ready'
    ? E2EE_KEY_TABLES
    : E2EE_KEY_TABLES.filter((table) => table !== 'e2ee_account_key_history');
}

/**
 * Handles `/api/e2ee/*` for an authenticated session. `enabled` is the
 * rollout decision for this account; `config` answers either way so the
 * browser can tell "off" from "unreachable". `projectsEnabled` is the
 * encrypted-projects decision (E2EE_PROJECTS_ENABLED, ADR-024 Phase 4),
 * reported disabled while migration 0031 is missing. `migrationEnabled`
 * is the decision to move plaintext projects to encrypted storage
 * (E2EE_MIGRATION_ENABLED, ADR-024 Phase 7), reported disabled while
 * migration 0042 is missing.
 */
/** Without a host, the invitation routes stay closed. */
const CLOSED_INVITATIONS: E2eeInvitationHost = {
  email: null,
  inviterLabel: '',
  sharingEnabled: false,
  emailConfigured: false,
  sendInvitationEmail: () =>
    Promise.reject(new Error('Invitation email is not configured.'))
};

export async function handleE2eeRequest(
  request: Request,
  env: E2eeRouteEnv,
  session: E2eeRouteSession,
  enabled: boolean,
  projectsEnabled = false,
  /** The invitation routes' email, sender and sharing rollout (5-3a). */
  invitations: E2eeInvitationHost = CLOSED_INVITATIONS,
  /** Moving plaintext projects to encrypted storage (slice 7-1). */
  migrationEnabled = false,
  /**
   * Slice 7-3: the beta-only reverse path is open to this account
   * (E2EE_REVERSE_ENABLED with migration), reported once migration 0043 is
   * installed.
   */
  reverseEnabled = false,
  /**
   * Slice 7-3: whether encrypted content writes ask if their project is
   * being turned back into plaintext (refused with 409 PROJECT_MIGRATING).
   * The global flags decide, not the account's, as for plaintext writes.
   */
  reverseWritesGated = false,
  /**
   * Phase 8, slice 8-1: end-to-end encryption is the default for this
   * account (`isE2eeDefaultOn`, E2EE_DEFAULT_ON with migration open):
   * reported once migration is, and the "Encrypt new projects" opt-out is
   * refused.
   */
  defaultOn = false,
  plaintextFrozen = false,
  /**
   * ADR-024 stage (b): the post-quantum switch is open to this account
   * (`isE2eePqSwitchEnabled`), enforced on every write that would start
   * it (`requirePqSwitchOpen`): a PQ key announcement or a version 4
   * entry. An account that already switched is never refused for it.
   */
  pqSwitchEnabled = false
): Promise<Response> {
  const { pathname } = new URL(request.url);
  const method = request.method;
  let authorization: E2eeWriteAuthorization | null = null;
  try {
    if (pathname === '/api/e2ee/config' && method === 'GET') {
      const keysReady =
        enabled && Boolean(env.DB) && (await isE2eeKeyStorageReady(env.DB!));
      const projectsReady =
        keysReady &&
        projectsEnabled &&
        (await isE2eeProjectPreferenceStorageReady(env.DB)) &&
        // Encrypted projects need their MLS group tables (migration 0032)
        // and their version tables (migration 0033).
        (await isE2eeProjectGroupStorageReady(env.DB)) &&
        (await isE2eeProjectAuthorityStorageReady(env.DB)) &&
        (await isE2eeProjectVersionStorageReady(env.DB));
      // Reported only once open, so a closed deployment answers as before.
      const migrationReady =
        projectsReady &&
        migrationEnabled &&
        (await isE2eeProjectMigrationStorageReady(env.DB));
      const reverseReady =
        migrationReady &&
        reverseEnabled &&
        (await isE2eeReverseStorageReady(env.DB));
      return json({
        enabled: keysReady,
        projectsEnabled: projectsReady,
        ...(migrationReady ? { migrationEnabled: true } : {}),
        ...(reverseReady ? { reverseEnabled: true } : {}),
        ...(migrationReady && defaultOn ? { defaultOn: true } : {}),
        ...(plaintextFrozen ? { plaintextFrozen: true } : {}),
        // The switch's rollout gate, for the client: `requirePqSwitchOpen`
        // enforces the same value on every write that would start it.
        ...(keysReady && pqSwitchEnabled ? { pqSwitchEnabled: true } : {}),
        // The cancelled-invitations route exists here: a client tells an
        // older Worker without it apart from a 404 by this, not the 404.
        ...(keysReady ? { invitationTombstones: true } : {})
      });
    }
    if (!enabled) {
      refuse(
        501,
        'FEATURE_DISABLED',
        'End-to-end encryption is not available for this account yet.'
      );
    }
    const rawDb = database(env);
    if (!(await isE2eeKeyStorageReady(rawDb))) {
      refuse(
        503,
        'E2EE_UNAVAILABLE',
        'Encryption keys are unavailable until the database is updated.'
      );
    }
    const userId = session.userId;
    if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      authorization = await e2eeWriteAuthorization(
        request,
        session,
        env.AUTH_MODE === 'development' && env.ENVIRONMENT === 'development',
        iosAppAttestPolicy(env)
      );
      if (!authorization)
        refuse(
          401,
          'E2EE_SESSION_REQUIRED',
          'Sign in again before changing encryption keys.'
        );
    }
    const db: WriteDatabase = {
      prepare: (sql) => rawDb.prepare(sql),
      batch: (statements) => rawDb.batch(statements),
      authorization: authorization ?? {
        sql: '0',
        binds: [],
        dispose: async () => {}
      }
    };
    if (pathname === PROJECT_PREFERENCES_ROUTE) {
      if (!projectsEnabled && request.method === 'GET') {
        // Closed to this account: no opt-in to read, but the library rule
        // still answers, so a browser never has to guess from the general
        // config, and asking logs no failed request.
        const libraryEncrypted =
          (await isE2eeProjectPreferenceStorageReady(rawDb)) &&
          (await accountRequiresEncryptedLibrary(rawDb, userId));
        return new Response(
          JSON.stringify({ preference: null, libraryEncrypted }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'cache-control': 'no-store'
            }
          }
        );
      }
      if (!projectsEnabled) {
        refuse(
          501,
          'FEATURE_DISABLED',
          'Encrypted projects are not available for this account yet.'
        );
      }
      if (!(await isE2eeProjectPreferenceStorageReady(rawDb))) {
        refuse(
          503,
          'E2EE_UNAVAILABLE',
          'Encrypted projects are unavailable until the database is updated.'
        );
      }
      return await handleProjectPreferenceRequest(
        request,
        rawDb,
        userId,
        db.authorization,
        () => readBody(request),
        defaultOn
      );
    }
    // Slice 7-1: the staging lease, only while migration is open.
    const migrationLease = migrationLeaseOf(request, migrationEnabled);
    if (isE2eeProjectMigrationPath(pathname)) {
      // Moving a plaintext project to encrypted storage.
      return await handleE2eeProjectMigrationRequest(
        request,
        env,
        userId,
        migrationEnabled,
        db.authorization,
        migrationLease,
        reverseEnabled
      );
    }
    // Slice 7-3: while its plaintext is staged, an encrypted project's
    // content and sharing stay as the staging read them.
    if (reverseWritesGated && !['GET', 'HEAD'].includes(method)) {
      const content =
        ENCRYPTED_CONTENT_WRITE_ROUTE.exec(pathname) ??
        ENCRYPTED_SHARING_WRITE_ROUTE.exec(pathname);
      let projectId: string | null = null;
      try {
        projectId = content ? decodeURIComponent(content[1]!) : null;
      } catch {
        projectId = null;
      }
      if (
        projectId &&
        (await isProjectDecryptStaging(rawDb, projectId, true))
      ) {
        refuse(
          409,
          PROJECT_MIGRATING_CODE,
          'This project is leaving encrypted storage. It opens read-only until that finishes.'
        );
      }
    }
    if (isE2eeDeviceRemovalPath(pathname)) {
      // Revocation cutoffs and solo group resets (e2eeDeviceRemoval.ts).
      return await handleE2eeDeviceRemovalRequest(
        request,
        rawDb,
        userId,
        projectsEnabled,
        db.authorization
      );
    }
    if (isE2eeContactsPath(pathname)) {
      // Contacts lists and other people's device lists (e2eeContacts.ts).
      return await handleE2eeContactsRequest(
        request,
        rawDb,
        userId,
        db.authorization,
        // A reseal carries the whole list at once.
        () =>
          readBody(
            request,
            request.method === 'PUT'
              ? MAX_CONTACTS_RESEAL_BODY_BYTES
              : MAX_BODY_BYTES
          )
      );
    }
    if (isAssistantConsentPath(pathname)) {
      // Per-project assistant consent (e2eeAssistantConsents.ts, 6-1).
      if (!projectsEnabled) {
        refuse(
          501,
          'FEATURE_DISABLED',
          'Encrypted projects are not available for this account yet.'
        );
      }
      if (!(await isE2eeAssistantConsentStorageReady(rawDb))) {
        refuse(
          503,
          'E2EE_UNAVAILABLE',
          'The assistant on encrypted projects is unavailable until the database is updated.'
        );
      }
      return await handleAssistantConsentRequest(
        request,
        rawDb,
        userId,
        db.authorization,
        () => readBody(request)
      );
    }
    if (isLiveAgentConsentPath(pathname)) {
      // A live local agent's consent (e2eeAssistantConsents.ts, L21 B5):
      // its own records, never the assistant's.
      if (!projectsEnabled) {
        refuse(
          501,
          'FEATURE_DISABLED',
          'Encrypted projects are not available for this account yet.'
        );
      }
      if (!(await isE2eeLiveAgentConsentStorageReady(rawDb))) {
        refuse(
          503,
          'E2EE_UNAVAILABLE',
          'Local agents on encrypted projects are unavailable until the database is updated.'
        );
      }
      return await handleLiveAgentConsentRequest(
        request,
        rawDb,
        userId,
        db.authorization,
        () => readBody(request)
      );
    }
    if (isE2eeContentBlobPath(pathname)) {
      // Encrypted content blobs (e2eeContentBlobs.ts).
      return await handleE2eeContentBlobRequest(
        request,
        env,
        userId,
        projectsEnabled,
        db.authorization,
        migrationLease,
        projectBucket(env)
      );
    }
    if (isE2eeProjectDocumentPath(pathname)) {
      // Encrypted document versions (e2eeProjectDocuments.ts).
      return await handleE2eeProjectDocumentRequest(
        request,
        rawDb,
        projectBucket(env),
        userId,
        projectsEnabled,
        db.authorization,
        blobBucket(env),
        migrationLease
      );
    }
    if (isE2eeProjectEnvelopePath(pathname)) {
      // Encrypted measurements and view state (e2eeProjectEnvelopes.ts).
      return await handleE2eeProjectEnvelopeRequest(
        request,
        rawDb,
        userId,
        projectsEnabled,
        db.authorization,
        migrationLease
      );
    }
    if (isE2eeShareCommentsPath(pathname)) {
      // L08: commenter-link visitors' comments on encrypted projects
      // (e2eeShareComments.ts, migration 0061).
      if (!projectsEnabled) {
        return json(
          {
            error: 'Encrypted projects are not available for this account yet.',
            code: 'FEATURE_DISABLED'
          },
          501
        );
      }
      return await handleE2eeShareCommentsRequest(
        request,
        pathname,
        rawDb,
        userId,
        db.authorization
      );
    }
    if (isE2eeShareLinkPath(pathname)) {
      // Share links of encrypted projects and share delegations
      // (e2eeShareLinks.ts, slice 5-10).
      return await handleE2eeShareLinkRequest(
        request,
        rawDb,
        projectBucket(env),
        userId,
        projectsEnabled,
        invitations.sharingEnabled,
        db.authorization
      );
    }
    if (isE2eeInvitationPath(pathname)) {
      // Invitations, KeyPackages and Welcomes (e2eeInvitations.ts, 5-3a).
      return await handleE2eeInvitationRequest(
        request,
        rawDb,
        userId,
        projectsEnabled,
        db.authorization,
        invitations,
        () => readBody(request),
        // Slice 7-4: re-adding a shared plaintext project's members.
        { open: migrationEnabled, lease: migrationLease }
      );
    }
    if (isE2eeProjectPath(pathname)) {
      // Encrypted projects' MLS groups and key store (e2eeProjects.ts).
      return await handleE2eeProjectRequest(
        request,
        rawDb,
        userId,
        projectsEnabled,
        db.authorization,
        migrationLease
      );
    }
    if (pathname === '/api/e2ee/account' && method === 'GET') {
      const account = await loadAccount(db, userId);
      const listed = currentDeviceIds(account);
      // Read only: the days are recorded by their own request below.
      const lastUsed = listed
        ? await readDeviceLastUsed(rawDb, userId, listed)
        : null;
      return json(lastUsed ? { ...account, lastUsed } : account);
    }
    if (pathname === DEVICE_LAST_USED_ROUTE && method === 'POST') {
      // An unlocked device's own day, at most once a day (migration 0069).
      // The id travels in the body, not the URL request logs keep.
      if (!(await isDeviceLastUsedStorageReady(rawDb))) {
        return json({ recorded: false });
      }
      const body = await readBody(request);
      const deviceId = (body as { deviceId?: unknown } | null)?.deviceId;
      if (!isDeviceId(deviceId)) invalid('A device id is required');
      return json({
        // Best effort: an erasure in progress refuses it, and says so
        // nowhere else.
        recorded: await recordDeviceLastUsed(
          rawDb,
          userId,
          deviceId,
          db.authorization
        ).catch(() => false)
      });
    }
    if (pathname === '/api/e2ee/account-key-history' && method === 'GET') {
      // Only the session's own rows: wraps open nothing without the newer
      // account key, but another user's history is still not theirs to read.
      const { results } = await db
        .prepare(
          `SELECT generation, key_sequence, wrapped, created_at
           FROM e2ee_account_key_history WHERE user_id = ?
           ORDER BY generation, key_sequence`
        )
        .bind(userId)
        .all<{
          generation: number;
          key_sequence: number;
          wrapped: string;
          created_at: string;
        }>();
      return json({
        history: (results ?? []).map((row): E2eeAccountKeyHistoryRecord => ({
          generation: row.generation,
          keySequence: row.key_sequence,
          wrapped: row.wrapped,
          createdAt: row.created_at
        }))
      });
    }
    if (pathname === '/api/e2ee/setup' && method === 'POST') {
      return json(
        await handleSetup(
          db,
          userId,
          // Room for a version 4 genesis's post-quantum key records.
          await readBody(request, MAX_GENESIS_BODY_BYTES),
          pqSwitchEnabled
        ),
        201
      );
    }
    if (pathname === '/api/e2ee/device-list' && method === 'POST') {
      return json(
        await handleAppend(
          db,
          userId,
          // Room for a revocation's cutoff statement next to the entry, and
          // for the post-quantum key records a version 4 entry certifies.
          await readBody(
            request,
            MAX_BODY_BYTES +
              MAX_APPEND_CUTOFFS_CHARS +
              MAX_PQ_RECORDS * (MAX_PQ_RECORD_CHARS + 3)
          ),
          projectsEnabled,
          pqSwitchEnabled
        )
      );
    }
    if (pathname === PQ_KEY_ANNOUNCEMENTS_ROUTE && method === 'POST') {
      // A device's post-quantum keys, before the switch (stage b): its
      // preparation, so only where the switch is open to the account.
      const body = await readBody(request);
      await requirePqSwitchOpen(rawDb, userId, pqSwitchEnabled);
      const current = await currentIdentity(db, userId);
      if (!current) {
        refuse(409, 'E2EE_NOT_SET_UP', 'Encryption keys are not set up yet.');
      }
      await handlePqKeyAnnouncement(
        rawDb,
        userId,
        db.authorization,
        body,
        {
          generation: current.generation,
          identityKey: fromBase64Url(current.identity_key)
        },
        (await entryRows(db, userId, current.generation)).map(toSigned)
      );
      return json(await loadAccount(db, userId), 201);
    }
    if (pathname === '/api/e2ee/identity' && method === 'POST') {
      return json(
        await handleReplaceIdentity(
          db,
          userId,
          await readBody(request, MAX_GENESIS_BODY_BYTES)
        )
      );
    }
    if (pathname === '/api/e2ee/approvals') {
      if (method === 'POST') {
        return json(
          await handleCreateApproval(
            db,
            userId,
            await readBody(request),
            pqSwitchEnabled
          ),
          201
        );
      }
      if (method === 'GET') {
        const now = new Date().toISOString();
        const { results } = await db
          .prepare(
            `SELECT ${await approvalColumns(db)} FROM e2ee_device_approvals
             WHERE user_id = ? AND expires_at > ? AND state <> 'completed'
             ORDER BY created_at`
          )
          .bind(userId, now)
          .all<ApprovalRow>();
        return json({ approvals: (results ?? []).map(approvalRecord) });
      }
    }
    const single = APPROVALS_ROUTE.exec(pathname);
    if (single) {
      const id = approvalIdOf(single[1]!);
      if (method === 'GET') {
        return json(
          approvalRecord(
            await approvalRow(db, userId, id, new Date().toISOString())
          )
        );
      }
      if (method === 'DELETE') {
        // Cancellation hides the request immediately but cannot refund the
        // hourly attempt budget. Normal retention pruning removes the receipt.
        const authorization = executionAuthorization(db.authorization);
        await db
          .prepare(
            `UPDATE e2ee_device_approvals SET expires_at = MIN(expires_at, ?)
             WHERE id = ? AND user_id = ? AND ${authorization.sql}`
          )
          .bind(new Date().toISOString(), id, userId, ...authorization.binds)
          .run();
        return json({ ok: true });
      }
    }
    const action = APPROVAL_ACTION_ROUTE.exec(pathname);
    if (action && method === 'POST') {
      const id = approvalIdOf(action[1]!);
      const body = await readBody(request);
      if (action[2] === 'respond') {
        const approverKey = bytesField(body.approverKey, 'approverKey', {
          exact: 65
        });
        await p256(approverKey, 'ECDSA', 'approverKey');
        bytesField(body.approverNonce, 'approverNonce', { exact: 32 });
        return json(
          await moveApproval(
            db,
            userId,
            id,
            {
              set: `state = 'responded', approver_key = ?, approver_nonce = ?`,
              binds: [toBase64Url(approverKey), body.approverNonce],
              from: ['requested']
            },
            'AND commitment IS NOT NULL'
          )
        );
      }
      if (action[2] === 'reveal') {
        bytesField(body.nonce, 'nonce', { exact: 32 });
        return json(
          await moveApproval(db, userId, id, {
            set: `state = 'revealed', device_nonce = ?`,
            binds: [body.nonce],
            from: ['responded']
          })
        );
      }
      return json(await handleCompleteApproval(db, userId, id, body));
    }
    return refuse(404, 'NOT_FOUND', 'Not found.');
  } catch (error) {
    if (error instanceof E2eeRouteError || error instanceof PqKeysError) {
      return json({ error: error.message, code: error.code }, error.status);
    }
    if (error instanceof RouteError) {
      // A refusal of the shared project-route helpers (the cutoffs a
      // device-list append carries).
      return json(
        { error: error.message, code: error.code, ...error.extra },
        error.status
      );
    }
    throw error;
  } finally {
    await releaseDevelopmentE2eeWrite(session);
    if (env.AUTH_MODE !== 'development') await authorization?.dispose();
  }
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }
  });
}
