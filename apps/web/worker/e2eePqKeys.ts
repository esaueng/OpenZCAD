/**
 * Post-quantum account keys on the Worker (ADR-024 amendment 2026-12-02,
 * Hybrid signatures; Per-account switch and the PQ floor; roadmap L20).
 *
 * - Content-addressed post-quantum public-key records (`"OZQ"`), stored per
 *   identity generation under the `pqPublicKeyHash` the Worker computes:
 *   announced device keys, and the keys a version 4 entry certifies.
 * - Each device's PQ key announcement (`"OZP"`), accepted only before the
 *   account's floor and only from a live device under its version 1 key.
 * - Whole-chain verification of a device list that may have switched: the
 *   identity's ML-DSA key comes from its stored (or just supplied) record,
 *   checked against the hash the version 4 entries certify.
 *
 * Every length and version is checked before anything is decoded further or
 * stored. Migration 0074; until it is applied the announcement route and
 * version 4 appends answer 503 and nothing else names its tables.
 */
import {
  E2eeError,
  MAX_LISTED_DEVICES,
  fromBase64Url,
  toHex,
  type SignedDeviceListEntry
} from '@openzcad/crypto';
import {
  ML_DSA_65_PUBLIC_KEY_BYTES,
  ML_KEM_768_PUBLIC_KEY_BYTES,
  PQ_KEY_ANNOUNCEMENT_VERSION_1,
  PQ_PUBLIC_KEY_RECORD_VERSION_1,
  decodePqDeviceListEntry,
  pqPublicKeyHash,
  verifyPqDeviceList,
  verifyPqKeyAnnouncement,
  verifyPqPublicKeyRecord,
  type PqDeviceListEntry,
  type PqKeyAlgorithm,
  type VerifiedPqDeviceList
} from '@openzcad/crypto/post-quantum';
import type {
  E2eePqKeyAnnouncementRecord,
  E2eePqPublicKeyRecord
} from '@openzcad/shared';
import { cachedSchemaProbe } from '@openzcad/cloudflare-adapters';
import type { E2eeWriteAuthorization } from './e2eeWriteAuthorization';
import { PQ_DEVICE_LIST_ENTRY_PREFIX, type StoredPqFloor } from './e2eePqFloor';
import { isPqEntryBytes } from './e2eePqAccountKeys';

/** A refusal of these routes; `e2ee.ts` answers it like its own. */
export class PqKeysError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = 'PqKeysError';
  }
}

function refuse(status: number, code: string, message: string): never {
  throw new PqKeysError(status, code, message);
}

function invalid(message: string): never {
  refuse(400, 'E2EE_REQUEST_INVALID', message);
}

/** Refused: a classically signed write of an account-scoped kind after the floor. */
export const PQ_FLOOR_HYBRID_REQUIRED_CODE = 'E2EE_PQ_FLOOR_HYBRID_REQUIRED';
/** Refused: a stage (b) format the Worker does not accept yet. */
export const PQ_UNAVAILABLE_CODE = 'E2EE_PQ_UNAVAILABLE';

/** Migration 0074's tables and triggers are installed. */
export const isE2eePqKeyStorageReady = cachedSchemaProbe(
  `SELECT
     (SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN (
        'e2ee_pq_public_keys', 'e2ee_pq_key_announcements')) AS tables,
     (SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger' AND name IN (
        'block_erasing_e2ee_pq_public_key_insert',
        'block_erasing_e2ee_pq_key_announcement_insert',
        'block_erasing_e2ee_pq_key_announcement_update')) AS triggers`,
  (row) => row?.tables === 2 && row.triggers === 3
);

export function refusePqStorageMissing(): never {
  refuse(
    503,
    'E2EE_UNAVAILABLE',
    'Post-quantum keys are unavailable until the database is updated.'
  );
}

// --- Sizes and versions ------------------------------------------------------

/** A version 1 statement signature: `u8 1 | 64-byte r ‖ s`. */
export const VERSION_1_SIGNATURE_BYTES = 65;

const base64UrlChars = (bytes: number) => Math.ceil((bytes * 4) / 3);

/** `"OZQ" | u8 1 | u8 algorithm | key`. */
const PQ_RECORD_HEADER_BYTES = 5;
const PQ_KEY_CODES: Record<number, PqKeyAlgorithm> = {
  1: 'ML-DSA-65',
  2: 'ML-KEM-768'
};
export const PQ_RECORD_BYTES: Record<PqKeyAlgorithm, number> = {
  'ML-DSA-65': PQ_RECORD_HEADER_BYTES + ML_DSA_65_PUBLIC_KEY_BYTES,
  'ML-KEM-768': PQ_RECORD_HEADER_BYTES + ML_KEM_768_PUBLIC_KEY_BYTES
};
const PQ_RECORD_CHARS = new Set(
  Object.values(PQ_RECORD_BYTES).map(base64UrlChars)
);
/** The base64url text one record takes at most. */
export const MAX_PQ_RECORD_CHARS = Math.max(...PQ_RECORD_CHARS);
/**
 * Records one device-list append may supply: the identity's ML-DSA key,
 * both keys of each of 64 devices and the ML-KEM key of each of 16 targets.
 */
export const MAX_PQ_RECORDS = 1 + 2 * 64 + 16;

/**
 * The longest announcement: `"OZP" | u8 1 | u8 length + 128-byte user id |
 * 32-byte identity key hash | u8 length + 128-byte device id | 32-byte
 * signing key hash | 32-byte ML-DSA key hash | 32-byte ML-KEM key hash |
 * u64 issuedAt`.
 */
const MAX_ANNOUNCEMENT_BYTES = 3 + 1 + 129 + 32 + 129 + 32 + 32 + 32 + 8;

/** Whether a stored entry's base64url text is in format version 4. */
export function isVersion4EntryText(entry: string): boolean {
  return entry.startsWith(PQ_DEVICE_LIST_ENTRY_PREFIX);
}

/**
 * `readPqFloor`'s answer together with the decoded floor entry, for the
 * paths that also need what it certifies (the identity's ML-DSA key hash).
 * Every stored entry was verified when it was appended, so this decodes; a
 * stored floor that no longer decodes throws, and nothing treats the
 * account as unswitched because of it.
 */
export async function readPqFloorEntry(
  db: D1Database,
  userId: string,
  generation: number
): Promise<{ floor: StoredPqFloor; entry: PqDeviceListEntry } | null> {
  const row = await db
    .prepare(
      `SELECT sequence, entry, entry_hash FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = ? AND substr(entry, 1, 5) = ?
       ORDER BY sequence LIMIT 1`
    )
    .bind(userId, generation, PQ_DEVICE_LIST_ENTRY_PREFIX)
    .first<{ sequence: number; entry: string; entry_hash: string }>();
  if (!row) return null;
  const entry = decodePqDeviceListEntry(fromBase64Url(row.entry));
  if (!entry.floor || entry.sequence !== row.sequence) {
    throw new Error('The first version 4 entry is not a PQ floor');
  }
  const head = entry.floor.contactsHead;
  return {
    entry,
    floor: {
      sequence: row.sequence,
      entryHash: row.entry_hash,
      contactsHead: head
        ? { sequence: head.sequence, entryHash: toHex(head.entryHash) }
        : null
    }
  };
}

function bytesOf(value: unknown, what: string, chars: Set<number>): Uint8Array {
  if (typeof value !== 'string' || !chars.has(value.length)) {
    invalid(`${what} must be a post-quantum key record`);
  }
  try {
    return fromBase64Url(value);
  } catch {
    invalid(`${what} is not base64url`);
  }
}

/** A post-quantum public-key record from a request, checked whole. */
export interface ParsedPqKey {
  readonly algorithm: PqKeyAlgorithm;
  /** Lowercase hex `pqPublicKeyHash`. */
  readonly keyHash: string;
  readonly bytes: Uint8Array;
  readonly text: string;
}

/**
 * Parses one record: an exact length for its algorithm (5 + 1952 bytes for
 * ML-DSA-65, 5 + 1184 for ML-KEM-768), version 1, and for ML-KEM the FIPS
 * 203 modulus check; returns it with the hash it is addressed by.
 */
export async function parsePqKeyRecord(
  value: unknown,
  what: string
): Promise<ParsedPqKey> {
  const bytes = bytesOf(value, what, PQ_RECORD_CHARS);
  const algorithm = PQ_KEY_CODES[bytes[4] ?? 0];
  if (
    bytes[0] !== 0x4f ||
    bytes[1] !== 0x5a ||
    bytes[2] !== 0x51 ||
    bytes[3] !== PQ_PUBLIC_KEY_RECORD_VERSION_1 ||
    !algorithm ||
    bytes.byteLength !== PQ_RECORD_BYTES[algorithm]
  ) {
    invalid(`${what} is not a version 1 post-quantum key record`);
  }
  try {
    const hash = await pqPublicKeyHash(
      algorithm,
      bytes.subarray(PQ_RECORD_HEADER_BYTES)
    );
    await verifyPqPublicKeyRecord(bytes, { algorithm, keyHash: hash });
    return { algorithm, keyHash: toHex(hash), bytes, text: value as string };
  } catch (error) {
    if (error instanceof E2eeError) {
      invalid(`${what} is not a valid ${algorithm} key: ${error.message}`);
    }
    throw error;
  }
}

/** Parses a request's list of records, at most `MAX_PQ_RECORDS`. */
export async function parsePqKeyRecords(
  value: unknown
): Promise<Map<string, ParsedPqKey>> {
  if (value === undefined) return new Map();
  if (!Array.isArray(value) || value.length > MAX_PQ_RECORDS) {
    invalid(`pqKeys must be an array of at most ${MAX_PQ_RECORDS} records`);
  }
  const parsed = new Map<string, ParsedPqKey>();
  for (const [index, item] of value.entries()) {
    const key = await parsePqKeyRecord(item, `pqKeys[${index}]`);
    if (parsed.has(key.keyHash)) invalid('A post-quantum key is listed twice');
    parsed.set(key.keyHash, key);
  }
  return parsed;
}

/** Every post-quantum key a version 4 entry certifies, by hex hash. */
export function certifiedPqKeys(
  entry: PqDeviceListEntry
): Map<string, PqKeyAlgorithm> {
  const keys = new Map<string, PqKeyAlgorithm>([
    [toHex(entry.identityMlDsaKeyHash), 'ML-DSA-65']
  ]);
  for (const device of entry.devices) {
    if (!device.pq) continue;
    keys.set(toHex(device.pq.mlDsaKeyHash), 'ML-DSA-65');
    keys.set(toHex(device.pq.mlKemKeyHash), 'ML-KEM-768');
  }
  for (const target of entry.unlockTargets) {
    if (target.mlKemKeyHash) {
      keys.set(toHex(target.mlKemKeyHash), 'ML-KEM-768');
    }
  }
  return keys;
}

// --- Storage -----------------------------------------------------------------

/**
 * The most records a read of one generation's keys serves: those the head
 * entry certifies (`MAX_PQ_RECORDS`) and those its device announcements
 * name, two per device. An announcement replaces the device's earlier one
 * and prunes every device the list no longer holds, so a generation keeps
 * at most one per listed device; none are accepted after the floor.
 *
 * A generation may store many more: a version 4 entry that removes a
 * device keeps its records, and a switched account can keep one device and
 * replace 63 in successive rotations up to `MAX_GENERATION_ENTRIES`, about
 * 13,000 records (~54 MB). Serving those would put the account read past
 * D1's 50 MB result limit after a rotation had committed, and every later
 * read with it. No reader needs them: a client verifies the chain with the
 * identity's ML-DSA key alone (`verifyPqDeviceList`), which every version 4
 * entry certifies, and seals to or checks signatures by live devices and
 * targets, which the head certifies.
 */
export const MAX_SERVED_PQ_KEY_RECORDS =
  MAX_PQ_RECORDS + 2 * MAX_LISTED_DEVICES;

/**
 * The key hashes a stored entry certifies when it is in format version 4
 * (`certifiedPqKeys`), sorted; none for an earlier format. Every stored
 * entry was verified when it was appended; one that no longer decodes
 * certifies nothing here, and a client verifying the chain rejects it.
 */
export function certifiedPqKeyHashes(entryText: string | undefined): string[] {
  if (entryText === undefined || !isVersion4EntryText(entryText)) return [];
  try {
    const entry = decodePqDeviceListEntry(fromBase64Url(entryText));
    return [...certifiedPqKeys(entry).keys()].sort();
  } catch {
    return [];
  }
}

/** The text of the head entry of the user's current generation, if any. */
export async function currentHeadEntryText(
  db: D1Database,
  userId: string
): Promise<string | undefined> {
  const row = await db
    .prepare(
      `SELECT entry FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = (
         SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?)
       ORDER BY sequence DESC LIMIT 1`
    )
    .bind(userId, userId)
    .first<{ entry: string }>();
  return row?.entry;
}

/**
 * Which of `hashes` a generation stores, with their algorithms. Only those:
 * the generation may hold many more (`MAX_SERVED_PQ_KEY_RECORDS`). One
 * JSON-array parameter, never one per key (D1's 100-parameter limit).
 */
export async function storedPqKeyHashes(
  db: D1Database,
  userId: string,
  generation: number,
  hashes: Iterable<string>
): Promise<Map<string, PqKeyAlgorithm>> {
  const wanted = [...new Set(hashes)];
  if (wanted.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT key_hash, algorithm FROM e2ee_pq_public_keys
       WHERE user_id = ? AND generation = ?
         AND key_hash IN (SELECT value FROM json_each(?))`
    )
    .bind(userId, generation, JSON.stringify(wanted))
    .all<{ key_hash: string; algorithm: PqKeyAlgorithm }>();
  return new Map((results ?? []).map((row) => [row.key_hash, row.algorithm]));
}

/**
 * The records of a generation a reader is served: those `certified` names
 * (the head entry's, `certifiedPqKeyHashes`) and those the generation's
 * device announcements name, in hash order; at most
 * `MAX_SERVED_PQ_KEY_RECORDS`, however many the generation stores.
 */
export function servedPqKeysStatement(
  db: D1Database,
  userId: string,
  generationSql: string,
  generationBinds: readonly unknown[],
  certified: readonly string[]
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT key_hash, record FROM e2ee_pq_public_keys
       WHERE user_id = ? AND generation = ${generationSql}
         AND (key_hash IN (SELECT value FROM json_each(?))
              OR key_hash IN (
                SELECT ml_dsa_key_hash FROM e2ee_pq_key_announcements
                WHERE user_id = ? AND generation = ${generationSql}
                UNION ALL
                SELECT ml_kem_key_hash FROM e2ee_pq_key_announcements
                WHERE user_id = ? AND generation = ${generationSql}))
       ORDER BY key_hash`
    )
    .bind(
      userId,
      ...generationBinds,
      JSON.stringify(certified),
      userId,
      ...generationBinds,
      userId,
      ...generationBinds
    );
}

/** `servedPqKeysStatement`'s rows as response records. */
export function pqKeyRecordsOf(
  rows: readonly { key_hash: string; record: string }[]
): E2eePqPublicKeyRecord[] {
  return rows.map((row) => ({ keyHash: row.key_hash, record: row.record }));
}

/**
 * The served records of a generation whose head entry is `headEntryText`
 * (`servedPqKeysStatement`), read on their own.
 */
export async function servedPqKeyRecords(
  db: D1Database,
  userId: string,
  generation: number,
  headEntryText: string | undefined
): Promise<E2eePqPublicKeyRecord[]> {
  const { results } = await servedPqKeysStatement(
    db,
    userId,
    '?',
    [generation],
    certifiedPqKeyHashes(headEntryText)
  ).all<{ key_hash: string; record: string }>();
  return pqKeyRecordsOf(results ?? []);
}

/**
 * The statements that read a generation's PQ keys inside a batch: its
 * announcements, and the records `servedPqKeysStatement` serves for the
 * head entry certifying `certified`.
 */
export function pqKeysStatements(
  db: D1Database,
  userId: string,
  generationSql: string,
  generationBinds: readonly unknown[],
  certified: readonly string[]
): [D1PreparedStatement, D1PreparedStatement] {
  return [
    db
      .prepare(
        `SELECT device_id, statement, signature FROM e2ee_pq_key_announcements
         WHERE user_id = ? AND generation = ${generationSql}
         ORDER BY device_id`
      )
      .bind(userId, ...generationBinds),
    servedPqKeysStatement(db, userId, generationSql, generationBinds, certified)
  ];
}

export function announcementRecords(
  rows: readonly { device_id: string; statement: string; signature: string }[]
): E2eePqKeyAnnouncementRecord[] {
  return rows.map((row) => ({
    deviceId: row.device_id,
    statement: row.statement,
    signature: row.signature
  }));
}

/** Inserts a record unless the generation already holds it. */
export function insertPqKey(
  db: D1Database,
  userId: string,
  generation: number,
  key: ParsedPqKey,
  now: string,
  guard: { sql: string; binds: readonly unknown[] }
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO e2ee_pq_public_keys
         (user_id, generation, key_hash, algorithm, record, created_at)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${guard.sql}
       ON CONFLICT (user_id, generation, key_hash) DO NOTHING`
    )
    .bind(
      userId,
      generation,
      key.keyHash,
      key.algorithm,
      key.text,
      now,
      ...guard.binds
    );
}

/** The ML-DSA key a record of the generation holds for `keyHash`, or null. */
async function storedMlDsaKey(
  db: D1Database,
  userId: string,
  generation: number,
  keyHash: Uint8Array
): Promise<Uint8Array | null> {
  const row = await db
    .prepare(
      `SELECT record FROM e2ee_pq_public_keys
       WHERE user_id = ? AND generation = ? AND key_hash = ?
         AND algorithm = 'ML-DSA-65'`
    )
    .bind(userId, generation, toHex(keyHash))
    .first<{ record: string }>();
  if (!row) return null;
  return verifyPqPublicKeyRecord(fromBase64Url(row.record), {
    algorithm: 'ML-DSA-65',
    keyHash
  });
}

/**
 * The identity's ML-DSA public key of a switched generation, for verifying
 * hybrid statements (contacts entries, cutoffs) against both halves; null
 * when the record is missing, which the floor append never allows.
 */
export async function identityMlDsaKey(
  db: D1Database,
  userId: string,
  generation: number,
  entry: PqDeviceListEntry
): Promise<Uint8Array | null> {
  if (!(await isE2eePqKeyStorageReady(db))) return null;
  return storedMlDsaKey(db, userId, generation, entry.identityMlDsaKeyHash);
}

/**
 * Verifies a whole device list that may have switched: entries before the
 * floor under version 1 signatures, every version 4 entry under a hybrid one
 * by the identity pair (`verifyPqDeviceList`). The identity's ML-DSA key is
 * read from `supplied` (a floor append carries it) or from storage. Throws
 * `E2eeError` when the chain does not verify or the key is missing.
 */
export async function verifyAccountDeviceList(
  db: D1Database,
  userId: string,
  generation: number,
  identityKey: Uint8Array,
  chain: readonly SignedDeviceListEntry[],
  supplied: ReadonlyMap<string, ParsedPqKey> = new Map()
): Promise<VerifiedPqDeviceList> {
  const first = chain.find((signed) => isPqEntryBytes(signed.entry));
  if (!first) return verifyPqDeviceList(identityKey, chain);
  const hash = decodePqDeviceListEntry(first.entry).identityMlDsaKeyHash;
  const given = supplied.get(toHex(hash));
  let key: Uint8Array | null = null;
  if (given?.algorithm === 'ML-DSA-65') {
    key = given.bytes.subarray(PQ_RECORD_HEADER_BYTES);
  } else if (await isE2eePqKeyStorageReady(db)) {
    key = await storedMlDsaKey(db, userId, generation, hash);
  }
  if (!key) {
    throw new E2eeError(
      'context-mismatch',
      "The identity's ML-DSA public key is not stored"
    );
  }
  return verifyPqDeviceList(identityKey, chain, {
    identityMlDsaPublicKey: key
  });
}

// --- PQ key announcements ----------------------------------------------------

/**
 * Stores a device's PQ key announcement and its two key records (ADR-024,
 * Per-account switch: before the switch). Checked: exact lengths and
 * versions of the statement, its 65-byte version 1 signature and both
 * records; the current generation; that the account has no floor yet; the
 * announcement itself against the verified list (`verifyPqKeyAnnouncement`:
 * its user and identity, a live device with that id and signing key, the
 * device's signature); and that the records hold exactly the announced
 * keys. It lands only while the device list is the one checked, so a
 * revocation or the floor cannot slip past it. A device announcing again
 * replaces its earlier announcement, and records no announcement names any
 * more go with it.
 */
export async function handlePqKeyAnnouncement(
  db: D1Database,
  userId: string,
  authorization: E2eeWriteAuthorization,
  body: Record<string, unknown>,
  current: { generation: number; identityKey: Uint8Array },
  chain: readonly SignedDeviceListEntry[]
): Promise<void> {
  if (!Number.isSafeInteger(body.generation)) {
    invalid('generation must be an integer');
  }
  const statement = announcementBytes(body.statement);
  const signature = signatureBytes(body.signature);
  const mlDsa = await parsePqKeyRecord(body.mlDsaKey, 'mlDsaKey');
  const mlKem = await parsePqKeyRecord(body.mlKemKey, 'mlKemKey');
  if (mlDsa.algorithm !== 'ML-DSA-65' || mlKem.algorithm !== 'ML-KEM-768') {
    invalid('mlDsaKey and mlKemKey must hold an ML-DSA-65 and ML-KEM-768 key');
  }
  if (!(await isE2eePqKeyStorageReady(db))) refusePqStorageMissing();
  if (body.generation !== current.generation) {
    refuse(
      409,
      'E2EE_GENERATION_CONFLICT',
      'The encryption identity changed meanwhile. Reload and try again.'
    );
  }
  let list: VerifiedPqDeviceList;
  try {
    list = await verifyAccountDeviceList(
      db,
      userId,
      current.generation,
      current.identityKey,
      chain
    );
  } catch (error) {
    if (error instanceof E2eeError) {
      refuse(
        503,
        'E2EE_UNAVAILABLE',
        'The stored device list does not verify.'
      );
    }
    throw error;
  }
  if (list.floor) {
    refuse(
      409,
      'E2EE_PQ_SWITCHED',
      'This account already uses post-quantum keys. Approve this device from another one, or unlock it with a passkey or the recovery key.'
    );
  }
  let announced;
  try {
    announced = await verifyPqKeyAnnouncement({ statement, signature }, list);
  } catch (error) {
    if (error instanceof E2eeError) {
      refuse(
        400,
        'E2EE_KEYS_INVALID',
        `The key material did not verify: ${error.message}`
      );
    }
    throw error;
  }
  if (
    toHex(announced.mlDsaKeyHash) !== mlDsa.keyHash ||
    toHex(announced.mlKemKeyHash) !== mlKem.keyHash
  ) {
    invalid('The key records are not the announced keys');
  }
  const now = new Date().toISOString();
  const listed = JSON.stringify(list.devices.map((device) => device.deviceId));
  const guard = {
    sql: `(SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
          AND (SELECT MAX(sequence) FROM e2ee_device_list_entries
               WHERE user_id = ? AND generation = ?) = ?
          AND ${authorization.sql}`,
    binds: [
      userId,
      current.generation,
      userId,
      current.generation,
      list.head.sequence,
      ...authorization.binds
    ]
  };
  const unreferenced = `key_hash NOT IN (
    SELECT ml_dsa_key_hash FROM e2ee_pq_key_announcements
    WHERE user_id = ? AND generation = ?
    UNION SELECT ml_kem_key_hash FROM e2ee_pq_key_announcements
    WHERE user_id = ? AND generation = ?)`;
  const [stored] = await db.batch([
    db
      .prepare(
        `INSERT INTO e2ee_pq_key_announcements
           (user_id, generation, device_id, statement, signature,
            ml_dsa_key_hash, ml_kem_key_hash, created_at)
         SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard.sql}
         ON CONFLICT (user_id, generation, device_id) DO UPDATE SET
           statement = excluded.statement,
           signature = excluded.signature,
           ml_dsa_key_hash = excluded.ml_dsa_key_hash,
           ml_kem_key_hash = excluded.ml_kem_key_hash,
           created_at = excluded.created_at`
      )
      .bind(
        userId,
        current.generation,
        announced.deviceId,
        body.statement,
        body.signature,
        mlDsa.keyHash,
        mlKem.keyHash,
        now,
        ...guard.binds
      ),
    insertPqKey(db, userId, current.generation, mlDsa, now, guard),
    insertPqKey(db, userId, current.generation, mlKem, now, guard),
    // Only devices the list still holds keep an announcement, and before
    // the floor no record is certified by anything but an announcement.
    db
      .prepare(
        `DELETE FROM e2ee_pq_key_announcements
         WHERE user_id = ? AND generation = ?
           AND device_id NOT IN (SELECT value FROM json_each(?))
           AND ${guard.sql}`
      )
      .bind(userId, current.generation, listed, ...guard.binds),
    db
      .prepare(
        `DELETE FROM e2ee_pq_public_keys
         WHERE user_id = ? AND generation = ? AND ${unreferenced}
           AND ${guard.sql}`
      )
      .bind(
        userId,
        current.generation,
        userId,
        current.generation,
        userId,
        current.generation,
        ...guard.binds
      )
  ]);
  if ((stored?.meta?.changes ?? 0) !== 1) {
    refuse(
      409,
      'E2EE_DEVICE_LIST_CONFLICT',
      'The device list changed meanwhile. Reload and try again.'
    );
  }
}

function announcementBytes(value: unknown): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > base64UrlChars(MAX_ANNOUNCEMENT_BYTES)
  ) {
    invalid(
      `statement must be base64url of at most ${MAX_ANNOUNCEMENT_BYTES} bytes`
    );
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(value);
  } catch {
    invalid('statement is not base64url');
  }
  if (bytes[3] !== PQ_KEY_ANNOUNCEMENT_VERSION_1) {
    refuse(
      400,
      'E2EE_KEYS_INVALID',
      'The key material did not verify: not a version 1 PQ key announcement'
    );
  }
  return bytes;
}

function signatureBytes(value: unknown): Uint8Array {
  if (
    typeof value !== 'string' ||
    value.length !== base64UrlChars(VERSION_1_SIGNATURE_BYTES)
  ) {
    invalid(`signature must be ${VERSION_1_SIGNATURE_BYTES} bytes`);
  }
  let bytes: Uint8Array;
  try {
    bytes = fromBase64Url(value);
  } catch {
    invalid('signature is not base64url');
  }
  if (bytes.byteLength !== VERSION_1_SIGNATURE_BYTES || bytes[0] !== 1) {
    invalid('An announcement carries a version 1 signature');
  }
  return bytes;
}

/** Account erasure: the PQ keys and announcements, before the identities. */
export async function pqKeyErasureStatements(
  db: D1Database,
  userId: string
): Promise<D1PreparedStatement[]> {
  if (!(await isE2eePqKeyStorageReady(db))) return [];
  return ['e2ee_pq_key_announcements', 'e2ee_pq_public_keys'].map((table) =>
    db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).bind(userId)
  );
}
