/**
 * The Worker's half of an account's post-quantum switch (ADR-024 stage (b),
 * Per-account switch and the PQ floor; Per-credential migration):
 *
 * - **Seal 2 only.** From the floor on, every account-key delivery the
 *   Worker stores (`account-key`, `account-key-approval`, `identity-key`)
 *   is a Seal 2 record of its purpose's exact length. A Seal 1 delivery is
 *   refused, so K₂ never has a Seal 1 copy anywhere.
 * - **Pending devices and un-migrated credentials receive nothing new.** A
 *   version 4 head's pending devices and un-migrated unlock targets are
 *   owed no account-key wrap and may be given none. A pending device that
 *   upgrades (its row gains post-quantum keys) receives K₂ by Seal 2 in the
 *   same append.
 * - **Historical wraps.** The floor append keeps each un-migrated
 *   credential's Seal 1 `account-key` record (it holds K₁) instead of
 *   deleting it with the rotation, checked against the hash the floor
 *   names, and later rotations keep it too. It stays served as it is, and
 *   nothing writes to it again until the credential is migrated (Seal 2
 *   replaces it) or retired (its target's removal deletes it).
 * - **The epoch-wrap fence.** From the floor on, a project-key or
 *   rejoin-PSK wrap is stored only under the account's current key, which
 *   must be one the floor or a later rotation introduced (never K₁ or
 *   older, which have Seal 1 copies). Every path that stores one checks
 *   that here and fences its batch on it (`epochWrapFence`), so a rotation
 *   that lands between the check and the batch refuses the write.
 *
 * The floor itself is read from the stored device list: the account's
 * first version 4 entry (`e2eePqFloor.ts`).
 */
import {
  decodeDeviceListEntry,
  decodeProjectPreferences,
  fromBase64Url,
  toHex,
  type DeviceListEntry
} from '@openzcad/crypto';
import {
  ML_KEM_768_CIPHERTEXT_BYTES,
  SEAL_VERSION_2,
  decodePqDeviceListEntry,
  historicalWrapHash,
  isPqDeviceListEntry,
  type PqDeviceListEntry
} from '@openzcad/crypto/post-quantum';

import { RouteError } from './e2eeProjects';
import { PQ_DEVICE_LIST_ENTRY_PREFIX } from './e2eePqFloor';

// --- Error codes -----------------------------------------------------------

/**
 * 409: the wrap names an account key that is not the current one after the
 * floor (K₁ or older, or one a rotation replaced). Retryable: reload the
 * account key and wrap again under the key in `details`; keep the epoch
 * material until then.
 */
export const ACCOUNT_KEY_STALE_CODE = 'E2EE_ACCOUNT_KEY_STALE';

/**
 * 409: the device is pending in the floor (no post-quantum keys) and so
 * cannot open K₂. Retryable after the device upgrades by approval or by
 * its own passkey or recovery-key unlock; keep the epoch material until
 * then.
 */
export const PQ_UPGRADE_REQUIRED_CODE = 'E2EE_PQ_UPGRADE_REQUIRED';

/** 409: a Seal 1 (classical) account-key delivery after the floor. */
export const PQ_SEAL_REQUIRED_CODE = 'E2EE_PQ_SEAL_REQUIRED';

/**
 * 400: a Seal 2 record for an account with no floor, outside the gated
 * version 4 write that creates it. Classical clients cannot open one, and
 * the anti-downgrade upsert would keep it over their Seal 1 repairs.
 */
export const PQ_SEAL_BEFORE_FLOOR_CODE = 'E2EE_PQ_SEAL_BEFORE_FLOOR';

/**
 * 409: an "Encrypt new projects" record stored after the floor that does
 * not name the account's current key (version 2 of the record). A tab
 * still holding a key from before the switch or a rotation wrote it.
 * Reload the account and choose the setting again.
 */
export const PQ_PREFERENCE_KEY_STALE_CODE = 'E2EE_PQ_PREFERENCE_KEY_STALE';

/**
 * 409 E2EE_PQ_ENCRYPTION_REQUIRED (`@openzcad/shared`): a plaintext create,
 * adoption or copy for an account past its floor whose stored "off" is not
 * the current key's (#2618). Refused by `plaintextCreationFloor` before the
 * write and by `plaintextInsertGuard` in the insert itself.
 */

/**
 * 409: a historical wrap the floor names is not the stored record (it
 * changed or went after the client staged the floor). Re-read and restage.
 */
export const HISTORICAL_WRAP_CONFLICT_CODE = 'E2EE_HISTORICAL_WRAP_CONFLICT';

function refuse(
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>
): never {
  throw new RouteError(status, code, message, extra);
}

function invalid(message: string): never {
  refuse(400, 'E2EE_REQUEST_INVALID', message);
}

// --- Version 4 entries -----------------------------------------------------

const DEVICE_LIST_VERSION_OFFSET = 3;
const DEVICE_LIST_VERSION_4 = 4;

/** True for the bytes of a device-list entry of format version 4. */
export function isPqEntryBytes(entry: Uint8Array): boolean {
  return entry[DEVICE_LIST_VERSION_OFFSET] === DEVICE_LIST_VERSION_4;
}

/** A stored entry of any version, decoded without verifying it. */
export function decodeStoredEntry(
  entry: Uint8Array
): DeviceListEntry | PqDeviceListEntry {
  return isPqEntryBytes(entry)
    ? decodePqDeviceListEntry(entry)
    : decodeDeviceListEntry(entry);
}

/**
 * SQL that holds once the user has a PQ floor in any identity generation.
 * The marker is keyed by user, not identity (ADR-024, Anti-downgrade), so
 * a replacement identity of a switched account is past the floor too.
 */
export function pastFloorSql(userId: string): {
  sql: string;
  binds: string[];
} {
  return {
    sql: `EXISTS (SELECT 1 FROM e2ee_device_list_entries
                  WHERE user_id = ? AND substr(entry, 1, 5) = ?)`,
    binds: [userId, PQ_DEVICE_LIST_ENTRY_PREFIX]
  };
}

/** Whether the user's account has switched (in any generation). */
export async function accountPastFloor(
  db: D1Database,
  userId: string
): Promise<boolean> {
  const past = pastFloorSql(userId);
  return (
    (await db
      .prepare(`SELECT 1 AS past WHERE ${past.sql}`)
      .bind(...past.binds)
      .first<{ past: number }>()) !== null
  );
}

/** The stored "off" a plaintext create may rely on, and what it was read with. */
interface HonouredOff {
  readonly record: string;
  readonly sequence: number;
  readonly generation: number;
  readonly headSequence: number;
}

/**
 * The condition a plaintext project insert carries in its own statement
 * (#2618), so a floor committed between the Worker's check and the insert
 * still refuses it: the account has no floor in any generation, or the
 * "off" the check honoured is still stored as it was read and the current
 * identity's device list has not moved since (no rotation, no newer
 * identity). Holds for every classical account.
 */
export function plaintextInsertGuard(
  userId: string,
  honoured: HonouredOff | null
): { sql: string; bindings: unknown[] } {
  const past = pastFloorSql(userId);
  if (!honoured) return { sql: `NOT ${past.sql}`, bindings: past.binds };
  return {
    sql: `(NOT ${past.sql} OR (
      EXISTS (SELECT 1 FROM e2ee_project_preferences
              WHERE user_id = ? AND encrypt_new_projects = 0
                AND sequence = ? AND record = ?)
      AND (SELECT MAX(sequence) FROM e2ee_device_list_entries
           WHERE user_id = ? AND generation = ?) = ?
      AND NOT EXISTS (SELECT 1 FROM e2ee_device_list_entries
                      WHERE user_id = ? AND generation > ?)))`,
    bindings: [
      ...past.binds,
      userId,
      honoured.sequence,
      honoured.record,
      userId,
      honoured.generation,
      honoured.headSequence,
      userId,
      honoured.generation
    ]
  };
}

/** Whether a stored record is an "off" naming exactly `key`. */
function offUnderKey(
  record: string,
  userId: string,
  key: { generation: number; keySequence: number }
): boolean {
  try {
    const decoded = decodeProjectPreferences(fromBase64Url(record));
    return (
      decoded.userId === userId &&
      !decoded.encryptNewProjects &&
      decoded.accountKey?.generation === key.generation &&
      decoded.accountKey.keySequence === key.keySequence
    );
  } catch {
    return false;
  }
}

/**
 * Whether the account may store a new plaintext project now (#2618), and
 * the guard its insert carries (`plaintextInsertGuard`). A classical
 * account may. One past its floor (in any generation) may only while its
 * stored "Encrypt new projects" record is an "off" that names the current
 * post-floor account key (version 2). Read from the current identity
 * generation only, so pruning a replaced identity's entries changes
 * nothing. Callers check `isE2eeProjectPreferenceStorageReady`.
 *
 * Not authorization. The Worker never holds the account key, so it cannot
 * verify the record's MAC: the key a record names is its writer's claim,
 * and a session without the key could store an "off" naming the current
 * one. This is a backstop against honest clients racing (a tab still
 * holding K₁, a floor or rotation landing mid-request). What keeps a
 * project from being created in plaintext against the user's choice is
 * the user's own browsers, which verify the MAC and honour only an "off"
 * the current post-floor key verifies; the Worker refuses only what an
 * honest but stale client would send.
 */
export async function plaintextCreationFloor(
  db: D1Database,
  userId: string
): Promise<{ closed: boolean; guard: { sql: string; bindings: unknown[] } }> {
  if (!(await accountPastFloor(db, userId))) {
    return { closed: false, guard: plaintextInsertGuard(userId, null) };
  }
  const [state, row] = await Promise.all([
    pqAccountKeyState(db, userId),
    db
      .prepare(
        `SELECT record, sequence FROM e2ee_project_preferences
         WHERE user_id = ? AND encrypt_new_projects = 0`
      )
      .bind(userId)
      .first<{ record: string; sequence: number }>()
  ]);
  if (
    !state ||
    state.keySequence === null ||
    !row ||
    !offUnderKey(row.record, userId, {
      generation: state.generation,
      keySequence: state.keySequence
    })
  ) {
    return { closed: true, guard: plaintextInsertGuard(userId, null) };
  }
  return {
    closed: false,
    guard: plaintextInsertGuard(userId, {
      record: row.record,
      sequence: row.sequence,
      generation: state.generation,
      headSequence: state.headSequence
    })
  };
}

/**
 * The preference write rule after the floor (#2618): a record stored once
 * the account has switched names the current post-floor key; before the
 * floor, none names a key (classical records stay version 1). Answers the
 * refusal, or the condition the write carries in its own statement
 * (#2622), so a floor or rotation that commits between this check and the
 * write still stores nothing: before the floor, that none has landed; after
 * it, that the current identity's device list has not moved (the key the
 * record names is still the current one). Like `plaintextCreationFloor`,
 * a backstop against stale honest clients, not authorization: the Worker
 * cannot check that the named key made the MAC.
 */
export async function preferenceRecordAdmission(
  db: D1Database,
  userId: string,
  accountKey: { generation: number; keySequence: number } | undefined
): Promise<
  | {
      readonly refusal: { status: number; code: string; message: string };
    }
  | { readonly guard: { sql: string; binds: unknown[] } }
> {
  const past = pastFloorSql(userId);
  if (!(await accountPastFloor(db, userId))) {
    return accountKey
      ? {
          refusal: {
            status: 400,
            code: 'E2EE_REQUEST_INVALID',
            message:
              'A preference record names its account key only after the post-quantum switch.'
          }
        }
      : { guard: { sql: `NOT ${past.sql}`, binds: [...past.binds] } };
  }
  const state = await pqAccountKeyState(db, userId);
  if (
    accountKey &&
    state &&
    state.keySequence !== null &&
    accountKey.generation === state.generation &&
    accountKey.keySequence === state.keySequence
  ) {
    return {
      guard: {
        sql: `((SELECT MAX(sequence) FROM e2ee_device_list_entries
                WHERE user_id = ? AND generation = ?) = ?
              AND NOT EXISTS (SELECT 1 FROM e2ee_device_list_entries
                              WHERE user_id = ? AND generation > ?))`,
        binds: [
          userId,
          state.generation,
          state.headSequence,
          userId,
          state.generation
        ]
      }
    };
  }
  return { refusal: STALE_PREFERENCE_KEY };
}

/** The refusal of a record that names a replaced account key (#2618). */
export const STALE_PREFERENCE_KEY = {
  status: 409,
  code: PQ_PREFERENCE_KEY_STALE_CODE,
  message:
    'This setting was saved with an account key that is no longer current. Reload, then choose it again.'
} as const;

// --- Seal 2 deliveries -----------------------------------------------------

const P256_POINT_BYTES = 65;
const GCM_IV_BYTES = 12;
const GCM_TAG_BYTES = 16;
const SYMMETRIC_KEY_BYTES = 32;
/** `MAX_PRIVATE_KEY_BYTES` of `@openzcad/crypto`'s wraps. */
const MAX_PRIVATE_KEY_BYTES = 4096;
const SEAL_2_OVERHEAD =
  1 +
  P256_POINT_BYTES +
  ML_KEM_768_CIPHERTEXT_BYTES +
  GCM_IV_BYTES +
  GCM_TAG_BYTES;

/**
 * Seal 2 record lengths by purpose (`u8 2 | 65 | 1088 | 12 | ct+tag`): a
 * 32-byte secret for the account key (and an ML-DSA-65 identity seed), a
 * PKCS #8 key of 1..4096 bytes for the identity key, as the library bounds
 * it.
 */
export const SEAL_2_RECORD_BYTES = {
  'account-key': {
    min: SEAL_2_OVERHEAD + SYMMETRIC_KEY_BYTES,
    max: SEAL_2_OVERHEAD + SYMMETRIC_KEY_BYTES
  },
  'account-key-approval': {
    min: SEAL_2_OVERHEAD + SYMMETRIC_KEY_BYTES,
    max: SEAL_2_OVERHEAD + SYMMETRIC_KEY_BYTES
  },
  'identity-key': {
    min: SEAL_2_OVERHEAD + 1,
    max: SEAL_2_OVERHEAD + MAX_PRIVATE_KEY_BYTES
  },
  'identity-pq-key': {
    min: SEAL_2_OVERHEAD + SYMMETRIC_KEY_BYTES,
    max: SEAL_2_OVERHEAD + SYMMETRIC_KEY_BYTES
  }
} as const;

type SealedPurpose = keyof typeof SEAL_2_RECORD_BYTES;

const isSealedPurpose = (purpose: string): purpose is SealedPurpose =>
  Object.hasOwn(SEAL_2_RECORD_BYTES, purpose);

/**
 * After the floor: refuses a Seal 1 delivery, and anything that is not a
 * Seal 2 record of its purpose's exact length. Purposes that are not seals
 * (the encryption key under the account key, a target's key under its
 * credential secret) pass unchanged.
 */
export function checkSeal2Delivery(
  purpose: string,
  wrapped: string,
  what: string
): void {
  if (!isSealedPurpose(purpose)) return;
  let record: Uint8Array;
  try {
    record = fromBase64Url(wrapped);
  } catch {
    invalid(`${what} is not base64url`);
  }
  if (record[0] !== SEAL_VERSION_2) {
    refuse(
      409,
      PQ_SEAL_REQUIRED_CODE,
      'This account uses post-quantum keys: its keys are delivered only by Seal 2. Update and reload.'
    );
  }
  const { min, max } = SEAL_2_RECORD_BYTES[purpose];
  if (record.byteLength < min || record.byteLength > max) {
    invalid(
      min === max
        ? `${what} must be a ${min}-byte Seal 2 ${purpose} record`
        : `${what} must be a Seal 2 ${purpose} record of ${min}..${max} bytes`
    );
  }
}

/**
 * The sealed purposes as an SQL list, for `SEAL_2_TEXT_SQL` guards.
 * `identity-pq-key` is listed for when a migration makes it storable.
 */
export const SEALED_ACCOUNT_KEY_PURPOSES_SQL = `(${Object.keys(
  SEAL_2_RECORD_BYTES
)
  .map((purpose) => `'${purpose}'`)
  .join(', ')})`;

/**
 * SQL that holds when the stored base64url text `column` is a Seal 2
 * record: its first byte, 0x02, encodes as "A" followed by one of 'g'..'v'
 * (a Seal 1 record's 0x01 gives "A" and 'Q'..'f').
 */
export const SEAL_2_TEXT_SQL = (column: string): string =>
  `(substr(${column}, 1, 2) BETWEEN 'Ag' AND 'Av')`;

/**
 * Before the floor (an account with no version 4 entry in any generation,
 * outside its own gated floor write): refuses a Seal 2 record of a sealed
 * purpose, exactly what `SEAL_2_TEXT_SQL` would read as one. Other
 * purposes are not seals, so their first byte means nothing here.
 */
export function checkNoSeal2Delivery(
  purpose: string,
  wrapped: string,
  what: string
): void {
  if (!isSealedPurpose(purpose)) return;
  let record: Uint8Array;
  try {
    record = fromBase64Url(wrapped);
  } catch {
    invalid(`${what} is not base64url`);
  }
  if (record[0] === SEAL_VERSION_2) {
    refuse(
      400,
      PQ_SEAL_BEFORE_FLOOR_CODE,
      'This account does not use post-quantum keys yet: its keys are delivered only by Seal 1.'
    );
  }
}

/** `checkNoSeal2Delivery` for each wrap a request carries. */
export function checkNoSeal2Deliveries(
  wraps: readonly { purpose: string; targetId: string; wrapped: string }[]
): void {
  wraps.forEach((wrap, index) =>
    checkNoSeal2Delivery(wrap.purpose, wrap.wrapped, `wraps[${index}].wrapped`)
  );
}

/** `checkSeal2Delivery` for each wrap a request carries. */
export function checkSeal2Deliveries(
  wraps: readonly { purpose: string; targetId: string; wrapped: string }[]
): void {
  wraps.forEach((wrap, index) =>
    checkSeal2Delivery(wrap.purpose, wrap.wrapped, `wraps[${index}].wrapped`)
  );
}

// --- Recipients of a version 4 head ----------------------------------------

/**
 * Who in a version 4 head receives nothing new: its pending devices and
 * its un-migrated unlock targets. Empty for an older head.
 */
export function pqExemptRecipients(head: DeviceListEntry): Set<string> {
  const exempt = new Set<string>();
  if (!isPqDeviceListEntry(head)) return exempt;
  for (const device of head.devices) {
    if (device.pq === null) exempt.add(device.deviceId);
  }
  for (const target of head.unlockTargets) {
    if (target.mlKemKeyHash === null) exempt.add(target.targetId);
  }
  return exempt;
}

const KEY_DELIVERY_PURPOSES = new Set([
  'account-key',
  'account-key-approval',
  'identity-key',
  'unlock-target-key'
]);

/**
 * The delivery rules of an append whose head is version 4, beyond the
 * ones every append has: nothing new for a pending device or an
 * un-migrated target; a device added after the floor has post-quantum
 * keys; a pending device that upgrades receives the current account key;
 * and the floor itself rotates to a fresh account key K₂ (the identity's
 * first entry has no older key to rotate from).
 */
export function checkPqHeadWraps(input: {
  previous: DeviceListEntry | null;
  head: DeviceListEntry;
  rotation: boolean;
  wraps: readonly { purpose: string; targetId: string }[];
}): void {
  const { previous, head, rotation, wraps } = input;
  if (!isPqDeviceListEntry(head)) return;
  if (head.floor !== null && previous !== null && !rotation) {
    invalid('The PQ floor rotates to a fresh account key');
  }
  const exempt = pqExemptRecipients(head);
  for (const wrap of wraps) {
    if (KEY_DELIVERY_PURPOSES.has(wrap.purpose) && exempt.has(wrap.targetId)) {
      invalid(
        `${wrap.targetId} has no post-quantum key and receives nothing new`
      );
    }
  }
  if (!previous) return;
  const before = new Map(previous.devices.map((d) => [d.deviceId, d]));
  for (const device of head.devices) {
    const earlier = before.get(device.deviceId);
    if (!earlier) {
      if (device.pq === null) {
        invalid(`${device.deviceId} is added without post-quantum keys`);
      }
      continue;
    }
    const wasPending =
      isPqDeviceListEntry(previous) &&
      (earlier as PqDeviceListEntry['devices'][number]).pq === null;
    if (
      wasPending &&
      device.pq !== null &&
      !wraps.some(
        (w) => w.purpose === 'account-key' && w.targetId === device.deviceId
      )
    ) {
      invalid(
        `${device.deviceId} upgrades from pending and must receive the account key`
      );
    }
  }
  // Likewise a credential that migrates (its target gains an ML-KEM key):
  // the append that marks it migrated also replaces its Seal 1 record with
  // a Seal 2 one, or the credential would be left with no unlock path
  // (historical unlock serves un-migrated targets only).
  if (!isPqDeviceListEntry(previous)) return;
  const unmigrated = new Set(
    previous.unlockTargets
      .filter((target) => target.mlKemKeyHash === null)
      .map((target) => target.targetId)
  );
  for (const target of head.unlockTargets) {
    if (
      unmigrated.has(target.targetId) &&
      target.mlKemKeyHash !== null &&
      !wraps.some(
        (w) => w.purpose === 'account-key' && w.targetId === target.targetId
      )
    ) {
      invalid(
        `${target.targetId} migrates and must receive the account key by Seal 2`
      );
    }
  }
}

// --- Historical wraps ------------------------------------------------------

export interface HistoricalRetention {
  /** The floor's sequence: retained records predate it. */
  floorSequence: number;
  /** The un-migrated targets whose Seal 1 `account-key` record is kept. */
  targetIds: string[];
  /** For the floor append: the records it names are still the stored ones. */
  guard: { sql: string; binds: unknown[] };
}

const NO_GUARD = { sql: '1 = 1', binds: [] as unknown[] };

/**
 * The historical wraps an append must keep: for the floor append, the ones
 * its entry names, each checked against the stored record (and fenced on
 * it); after the floor, the ones the stored floor named. Null before the
 * floor.
 */
export async function historicalRetention(
  db: D1Database,
  userId: string,
  generation: number,
  head: DeviceListEntry
): Promise<HistoricalRetention | null> {
  if (isPqDeviceListEntry(head) && head.floor !== null) {
    const named = head.floor.historicalWraps;
    const held: [string, string][] = [];
    for (const wrap of named) {
      const row = await db
        .prepare(
          `SELECT wrapped FROM e2ee_key_wraps
           WHERE user_id = ? AND generation = ? AND purpose = 'account-key'
             AND target_id = ? AND key_sequence < ?`
        )
        .bind(userId, generation, wrap.targetId, head.sequence)
        .first<{ wrapped: string }>();
      const record = row ? fromBase64Url(row.wrapped) : null;
      if (
        !record ||
        record[0] !== 1 ||
        toHex(await historicalWrapHash(record)) !== toHex(wrap.recordHash)
      ) {
        refuse(
          409,
          HISTORICAL_WRAP_CONFLICT_CODE,
          `The account key record of ${wrap.targetId} is not the one the floor names. Reload and try again.`
        );
      }
      held.push([wrap.targetId, row!.wrapped]);
    }
    // One JSON-array parameter for every named record, never binds per
    // record: D1 binds at most 100 parameters per statement, and this
    // guard sits in the floor's insert beside its other fences.
    return {
      floorSequence: head.sequence,
      targetIds: named.map((wrap) => wrap.targetId),
      guard: held.length
        ? {
            sql: `NOT EXISTS (
                    SELECT 1 FROM json_each(?) AS named
                    WHERE NOT EXISTS (
                      SELECT 1 FROM e2ee_key_wraps
                      WHERE user_id = ? AND generation = ?
                        AND purpose = 'account-key'
                        AND target_id = json_extract(named.value, '$[0]')
                        AND wrapped = json_extract(named.value, '$[1]')
                        AND key_sequence < ?))`,
            binds: [JSON.stringify(held), userId, generation, head.sequence]
          }
        : NO_GUARD
    };
  }
  const floor = await storedFloorEntry(db, userId, generation);
  if (!floor) return null;
  return {
    floorSequence: floor.sequence,
    targetIds: floor.entry.floor!.historicalWraps.map((w) => w.targetId),
    guard: NO_GUARD
  };
}

/**
 * Whether the records a floor append named are still the stored ones (for
 * classifying a refused batch). True when there is nothing to check.
 */
export async function historicalRetentionHolds(
  db: D1Database,
  retention: HistoricalRetention | null
): Promise<boolean> {
  if (!retention || retention.guard === NO_GUARD) return true;
  return (
    (await db
      .prepare(`SELECT 1 AS holds WHERE ${retention.guard.sql}`)
      .bind(...retention.guard.binds)
      .first<{ holds: number }>()) !== null
  );
}

/**
 * SQL that spares the retained historical wraps from a rotation's delete of
 * every current account-key wrap. A retained record predates the floor;
 * once its credential migrates, the Seal 2 delivery that replaces it is
 * stored at a later sequence and rotates like any other.
 */
export function sparedHistoricalSql(retention: HistoricalRetention | null): {
  sql: string;
  binds: unknown[];
} {
  if (!retention || retention.targetIds.length === 0) return NO_GUARD;
  return {
    sql: `NOT (purpose = 'account-key' AND key_sequence < ?
               AND target_id IN (${retention.targetIds.map(() => '?').join(', ')}))`,
    binds: [retention.floorSequence, ...retention.targetIds]
  };
}

/**
 * A rotation's delete of every current wrap of the replaced account key
 * (`account-key`, `account-key-approval`, `encryption-key`), sparing the
 * historical wraps `retention` names.
 */
export function currentWrapsDeletion(
  db: D1Database,
  userId: string,
  generation: number,
  retention: HistoricalRetention | null,
  guard: { sql: string; binds: readonly unknown[] }
): D1PreparedStatement {
  const spared = sparedHistoricalSql(retention);
  return db
    .prepare(
      `DELETE FROM e2ee_key_wraps
       WHERE user_id = ? AND generation = ?
         AND purpose IN ('account-key', 'account-key-approval', 'encryption-key')
         AND ${spared.sql} AND ${guard.sql}`
    )
    .bind(userId, generation, ...spared.binds, ...guard.binds);
}

async function storedFloorEntry(
  db: D1Database,
  userId: string,
  generation: number
): Promise<{ sequence: number; entry: PqDeviceListEntry } | null> {
  const row = await db
    .prepare(
      `SELECT sequence, entry FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = ? AND substr(entry, 1, 5) = ?
       ORDER BY sequence LIMIT 1`
    )
    .bind(userId, generation, PQ_DEVICE_LIST_ENTRY_PREFIX)
    .first<{ sequence: number; entry: string }>();
  if (!row) return null;
  const entry = decodePqDeviceListEntry(fromBase64Url(row.entry));
  if (!entry.floor) throw new Error('The first version 4 entry is no floor');
  return { sequence: row.sequence, entry };
}

// --- The epoch-wrap fence --------------------------------------------------

/** Which account key a project-key or rejoin-PSK wrap is under. */
export interface EpochWrapKey {
  readonly accountKeyGeneration: number;
  readonly accountKeySequence: number;
}

/** The account's key position once it has switched. */
export interface PqAccountKeyState {
  generation: number;
  floorSequence: number | null;
  /**
   * The current account key's sequence, or null when the account has no
   * key without a Seal 1 copy (a floor that did not rotate, or a current
   * generation without a floor of its own).
   */
  keySequence: number | null;
  /** The current head, decoded. */
  head: DeviceListEntry | PqDeviceListEntry;
  /** The current head's sequence in `generation`. */
  headSequence: number;
}

/**
 * The account's current key after its floor, or null before the floor.
 * Reads only the entries from the one before the floor on, decoded
 * without verification: the Worker verified each chain when it stored it.
 */
export async function pqAccountKeyState(
  db: D1Database,
  userId: string
): Promise<PqAccountKeyState | null> {
  const identity = await db
    .prepare(
      `SELECT MAX(generation) AS generation FROM e2ee_identities WHERE user_id = ?`
    )
    .bind(userId)
    .first<{ generation: number | null }>();
  const generation = identity?.generation ?? null;
  if (generation === null || !(await accountPastFloor(db, userId))) return null;
  const floor = await storedFloorEntry(db, userId, generation);
  const { results } = await db
    .prepare(
      `SELECT sequence, entry FROM e2ee_device_list_entries
       WHERE user_id = ? AND generation = ? AND sequence >= ?
       ORDER BY sequence`
    )
    .bind(userId, generation, floor ? Math.max(floor.sequence - 1, 0) : 0)
    .all<{ sequence: number; entry: string }>();
  const rows = (results ?? []).map((row) => ({
    sequence: row.sequence,
    entry: decodeStoredEntry(fromBase64Url(row.entry))
  }));
  const head = rows.at(-1)?.entry;
  if (!head) throw new Error('A switched account has no device list');
  const headSequence = rows.at(-1)!.sequence;
  if (!floor) {
    return {
      generation,
      floorSequence: null,
      keySequence: null,
      head,
      headSequence
    };
  }
  let keySequence: number | null = null;
  rows.forEach((row, index) => {
    if (row.sequence < floor.sequence) return;
    const before = index > 0 ? rows[index - 1]!.entry : null;
    if (
      before === null ||
      toHex(before.accountKeyCommitment) !==
        toHex(row.entry.accountKeyCommitment)
    ) {
      keySequence = row.sequence;
    }
  });
  return {
    generation,
    floorSequence: floor.sequence,
    keySequence,
    head,
    headSequence
  };
}

const distinctKeys = (wraps: readonly EpochWrapKey[]): EpochWrapKey[] => [
  ...new Map(
    wraps.map((wrap) => [
      `${wrap.accountKeyGeneration}:${wrap.accountKeySequence}`,
      wrap
    ])
  ).values()
];

/**
 * The same-batch fence for a write that stores epoch-key or rejoin-PSK
 * wraps: before the floor it always holds (wraps stored before the floor
 * are unaffected); after it, each wrap's key must be in the current
 * identity generation, introduced at or after that generation's floor
 * (so it has no Seal 1 copy), and not yet replaced by a rotation (every
 * rotation stores the replaced key in `e2ee_account_key_history`).
 */
export function epochWrapFence(
  userId: string,
  wraps: readonly EpochWrapKey[]
): { sql: string; binds: unknown[] } {
  const past = pastFloorSql(userId);
  const clauses: string[] = [];
  const binds: unknown[] = [...past.binds];
  for (const key of distinctKeys(wraps)) {
    clauses.push(
      `((SELECT MAX(generation) FROM e2ee_identities WHERE user_id = ?) = ?
        AND ? >= (SELECT MIN(sequence) FROM e2ee_device_list_entries
                  WHERE user_id = ? AND generation = ? AND substr(entry, 1, 5) = ?)
        AND NOT EXISTS (SELECT 1 FROM e2ee_account_key_history
                        WHERE user_id = ? AND generation = ? AND key_sequence = ?))`
    );
    binds.push(
      userId,
      key.accountKeyGeneration,
      key.accountKeySequence,
      userId,
      key.accountKeyGeneration,
      PQ_DEVICE_LIST_ENTRY_PREFIX,
      userId,
      key.accountKeyGeneration,
      key.accountKeySequence
    );
  }
  return {
    sql: `(NOT ${past.sql}${clauses.length ? ` OR (${clauses.join(' AND ')})` : ''})`,
    binds
  };
}

/**
 * Refuses, before any write, epoch-key or rejoin-PSK wraps the fence would
 * refuse: from a pending device (it holds no key without a Seal 1 copy),
 * or under any account key but the current one after the floor. Both are
 * retryable 409s that tell the client to keep the epoch material.
 */
export async function requireEpochWrapKey(
  db: D1Database,
  userId: string,
  deviceId: string,
  wraps: readonly EpochWrapKey[]
): Promise<void> {
  const state = await pqAccountKeyState(db, userId);
  if (!state) return;
  const device = state.head.devices.find((d) => d.deviceId === deviceId);
  if (
    device &&
    isPqDeviceListEntry(state.head) &&
    (device as PqDeviceListEntry['devices'][number]).pq === null
  ) {
    refuse(
      409,
      PQ_UPGRADE_REQUIRED_CODE,
      'This device has not been upgraded to post-quantum keys. Approve it from another device or unlock it with a passkey or the recovery key, then try again.'
    );
  }
  const stale = wraps.some(
    (wrap) =>
      wrap.accountKeyGeneration !== state.generation ||
      wrap.accountKeySequence !== state.keySequence
  );
  if (stale || state.keySequence === null) refuseStale(state);
}

function refuseStale(state: PqAccountKeyState | null): never {
  refuse(
    409,
    ACCOUNT_KEY_STALE_CODE,
    'The account key changed. Reload it and wrap these keys again.',
    {
      accountKeyGeneration: state?.generation ?? null,
      accountKeySequence: state?.keySequence ?? null
    }
  );
}

/**
 * After a batch fenced on `epochWrapFence` changed nothing: refuses as
 * `requireEpochWrapKey` would now, or as stale when the fence itself no
 * longer holds (a rotation or the floor landed between the check and the
 * batch). Returns when the wraps are still acceptable, so the caller
 * explains the failure otherwise.
 */
export async function refuseIfEpochWrapFenced(
  db: D1Database,
  userId: string,
  deviceId: string,
  wraps: readonly EpochWrapKey[]
): Promise<void> {
  await requireEpochWrapKey(db, userId, deviceId, wraps);
  const fence = epochWrapFence(userId, wraps);
  const row = await db
    .prepare(`SELECT (${fence.sql}) AS held`)
    .bind(...fence.binds)
    .first<{ held: number | null }>();
  if (row?.held !== 1) refuseStale(await pqAccountKeyState(db, userId));
}

/** Whether a refusal is one of the two retryable epoch-wrap refusals. */
export function isEpochWrapRefusal(error: unknown): boolean {
  return (
    error instanceof RouteError &&
    (error.code === ACCOUNT_KEY_STALE_CODE ||
      error.code === PQ_UPGRADE_REQUIRED_CODE)
  );
}
