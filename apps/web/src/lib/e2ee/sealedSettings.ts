import {
  ACCOUNT_SETTINGS_RECORD,
  accountKeyCommitment,
  accountKeySequences,
  fromBase64Url,
  isE2eeError,
  openRecord,
  readSealedRecordHeader,
  sealRecord,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import type { AppSettings } from '@openzcad/shared';
import { normalizeAppSettings } from '../appSettings';
import { realmStorageName } from '../deploymentRealm';
import { recordDigest, type AcceptedRecords } from './acceptedRecords';

/**
 * Account settings sealed under the account key (ADR-024 amendment
 * 2026-11-14), for an account whose library is encrypted. Loaded only by
 * such an account, so the crypto stays out of the settings chunk.
 */
export interface SettingsSequencePins {
  read(): number;
  write(sequence: number): void;
}

const SEQUENCE_PREFIX = realmStorageName(
  'openzcad.settings.sealed.sequence.v1'
);
/** Shared across reads even when persistent storage refuses a pin. */
const sequenceFloors = new Map<string, number>();

/** The highest sealed-settings sequence this device opened or wrote. */
export function localStorageSettingsSequencePins(
  userId: string
): SettingsSequencePins {
  const key = `${SEQUENCE_PREFIX}:${userId}`;
  const remember = (value: number) => {
    const floor = Math.max(
      sequenceFloors.get(userId) ?? 0,
      Number.isSafeInteger(value) && value > 0 ? value : 0
    );
    sequenceFloors.set(userId, floor);
    return floor;
  };
  const read = (): number => {
    try {
      return remember(Number(globalThis.localStorage?.getItem(key) ?? 0));
    } catch {
      return remember(0);
    }
  };
  return {
    read,
    write(sequence: number) {
      const floor = remember(Math.max(read(), sequence));
      try {
        globalThis.localStorage?.setItem(key, String(floor));
      } catch {
        // The memory floor still protects this visit.
      }
    }
  };
}

export interface SealedSettingsKeys {
  accountKey: Uint8Array;
  userId: string;
  pins: SettingsSequencePins;
  /**
   * An account key of this account by its commitment, from any identity
   * generation (`accountKeyByCommitment`): null for a key the account never
   * had, or a newer one this page has not caught up with; throws when it
   * cannot tell.
   */
  olderKey?: (commitment: Uint8Array) => Promise<Uint8Array | null>;
  /**
   * The record this device last opened or wrote (`acceptedRecords.ts`). A
   * record sealed under a replaced account key is opened only when it is
   * exactly this one: content this device already accepted under its key
   * of the time, resealed at once. Anything else under a replaced key may
   * come from a removed device, or from a K₁ recovered from a Seal 1 copy,
   * whatever its sequence (#2618). Without it, nothing under a replaced
   * key opens.
   */
  accepted?: AcceptedRecords;
  /**
   * The key this page held until a rotation, tried before `olderKey` for
   * the record this device accepted. A key source only: it vouches for
   * nothing.
   */
  previousKey?: Uint8Array | null;
}

/** What a stored record gives this device. */
export type SettingsRecordOutcome =
  | {
      readonly kind: 'opened';
      readonly settings: AppSettings;
      /** Sealed under a replaced key: the caller reseals it under the current one. */
      readonly underOlderKey: boolean;
    }
  /**
   * Sealed under an account key this account replaced, and not the record
   * this device accepted: it vouches for nothing. This device keeps its own
   * values, and its next save replaces the record.
   */
  | { readonly kind: 'superseded' }
  /**
   * Not usable and not to be sealed over: altered, older than this
   * device's pin, or under a key this device cannot reach now (a newer one,
   * or a history that failed to load).
   */
  | { readonly kind: 'refused' };

/**
 * The Worker's cap on the sequence of the first record sealed under a new
 * account key (`SEALED_SEQUENCE_RESET_CEILING` in
 * `worker/sealedRecordSequence.ts`): a record under a replaced key above it
 * can only be forged, and a save replacing it starts from this device's
 * own pin instead.
 */
export const SEALED_SEQUENCE_RESET_CEILING = 0x7fffffff;

/**
 * The sequence a sealed record carries, readable without the key, or null
 * for a record that is not one. A write moves past it even when this device
 * cannot open the record, so no device ever reuses or lowers a sequence.
 */
export function sealedSettingsSequence(record: string): number | null {
  try {
    return readSealedRecordHeader(
      ACCOUNT_SETTINGS_RECORD,
      fromBase64Url(record)
    ).sequence;
  } catch {
    return null;
  }
}

/**
 * Seals the whole settings at a sequence above both this device's pin and
 * `floor` (the record the account holds now). `commit` pins it once the
 * Worker stored it, so a refused write does not raise the pin.
 */
export async function sealSettings(
  keys: SealedSettingsKeys,
  settings: AppSettings,
  floor = 0
): Promise<{ record: string; commit(): void }> {
  const sequence = Math.max(keys.pins.read(), floor) + 1;
  // `sealRecord` copies the key before its first await.
  const sealed = await sealRecord(
    ACCOUNT_SETTINGS_RECORD,
    keys.accountKey,
    keys.userId,
    sequence,
    new TextEncoder().encode(JSON.stringify(normalizeAppSettings(settings)))
  );
  const record = toBase64Url(sealed);
  const digest = await recordDigest(record);
  return {
    record,
    commit: () => {
      if (keys.pins.read() < sequence) keys.pins.write(sequence);
      keys.accepted?.write(digest);
    }
  };
}

/**
 * What a sealed record gives this device (`SettingsRecordOutcome`). It
 * opens under the current account key at or above this device's pin. A
 * record sealed under a replaced account key opens only when it is exactly
 * the one this device accepted (`accepted`), never new content from an
 * older key, whatever its sequence: a removed device, or a K₁ recovered
 * from a Seal 1 copy, could otherwise write a record every device adopts
 * (#2618).
 */
export async function openSettingsRecord(
  keys: SealedSettingsKeys,
  record: string
): Promise<SettingsRecordOutcome> {
  const refused = { kind: 'refused' } as const;
  let older: Uint8Array | null = null;
  try {
    let sealed: Uint8Array;
    let sequence: number;
    let accountKey: Uint8Array = keys.accountKey;
    try {
      sealed = fromBase64Url(record);
      const header = readSealedRecordHeader(ACCOUNT_SETTINGS_RECORD, sealed);
      const commitment = toHex(header.commitment);
      if (commitment !== toHex(await accountKeyCommitment(keys.accountKey))) {
        if (
          keys.previousKey &&
          commitment === toHex(await accountKeyCommitment(keys.previousKey))
        ) {
          older = keys.previousKey.slice();
        } else {
          try {
            older = (await keys.olderKey?.(header.commitment)) ?? null;
          } catch {
            return refused;
          }
        }
        // Not a key of this account's history: a newer one, left alone.
        if (!older) return refused;
        if (keys.accepted?.read() !== (await recordDigest(record)))
          return { kind: 'superseded' };
        accountKey = older;
      }
      if (header.sequence < keys.pins.read()) return refused;
      sequence = header.sequence;
    } catch (error) {
      if (isE2eeError(error) || error instanceof Error) return refused;
      throw error;
    }
    let plaintext: Uint8Array;
    try {
      ({ plaintext } = await openRecord(
        ACCOUNT_SETTINGS_RECORD,
        accountKey,
        keys.userId,
        sealed
      ));
    } catch (error) {
      if (isE2eeError(error)) return refused;
      throw error;
    }
    let settings: AppSettings;
    try {
      settings = normalizeAppSettings(
        JSON.parse(new TextDecoder().decode(plaintext))
      );
    } catch {
      return refused;
    }
    keys.pins.write(sequence);
    keys.accepted?.write(await recordDigest(record));
    return { kind: 'opened', settings, underOlderKey: older !== null };
  } finally {
    // Every exit, a rolled-back record included, wipes the older key.
    older?.fill(0);
  }
}

/** `openSettingsRecord`'s settings alone, or null. */
export async function openSettings(
  keys: SealedSettingsKeys,
  record: string
): Promise<AppSettings | null> {
  const outcome = await openSettingsRecord(keys, record);
  return outcome.kind === 'opened' ? outcome.settings : null;
}

/**
 * An account key of this account by its commitment, from any identity
 * generation: the current identity's keys through its device list, and
 * those of identities a recovery-key replacement retired through the
 * account-key history, which keeps them wrapped under their successors.
 * Null when no key of this account has that commitment (a newer key this
 * page has not caught up with, or another account's); it throws when the
 * keys are locked or the history cannot be read, so a caller can tell a
 * key that does not exist from one it failed to reach.
 */
export async function accountKeyByCommitment(
  userId: string,
  commitment: Uint8Array
): Promise<Uint8Array | null> {
  const [accountKeys, { createE2eeApi }, { deviceKeyStore }, keySession] =
    await Promise.all([
      import('./accountKeys'),
      import('./e2eeApi'),
      import('./keychainDeviceKeys'),
      import('./keySession')
    ]);
  const revision = keySession.getKeySessionRevision();
  const ctx = {
    userId,
    api: createE2eeApi(),
    store: deviceKeyStore(),
    isCurrent: () => keySession.getKeySessionRevision() === revision
  };
  const state = await accountKeys.loadEncryption(ctx);
  if (state.kind !== 'ready' || !state.account.unlocked)
    throw new Error('Unlock encryption on this device first.');
  const { account } = state;
  const target = toHex(commitment);
  const current = accountKeySequences(account.list).find((sequence) =>
    account.list.entries.some(
      ({ entry }) =>
        entry.sequence === sequence &&
        toHex(entry.accountKeyCommitment) === target
    )
  );
  if (current !== undefined)
    return accountKeys.openAccountKeyChain(ctx, account, current);
  // Retired identities: newest first, each opened back from the current key
  // and recognised by its commitment, which only the key itself gives.
  const { history } = await ctx.api.accountKeyHistory();
  const older = history
    .filter((row) => row.generation < account.generation)
    .sort(
      (a, b) => b.generation - a.generation || b.keySequence - a.keySequence
    );
  for (const row of older) {
    const key = await accountKeys.openAccountKeyChain(
      ctx,
      account,
      row.keySequence,
      row.generation
    );
    if (toHex(await accountKeyCommitment(key)) === target) return key;
    key.fill(0);
  }
  return null;
}
