/**
 * How much encryption history an account may keep in D1 (ADR-024,
 * bounded history amendment). Every accepted epoch keeps a key archive and its
 * Commit for good, outside the account's file storage allowance. Each
 * account answers for the epochs it wrote, in any project, so a member
 * cannot use up the owner's room.
 */
import {
  E2EE_HISTORY_PAUSED,
  E2EE_HISTORY_QUOTA,
  MAX_ACCOUNT_STORAGE_BYTES
} from '@openzcad/shared';
import { isE2eeHistoryStorageReady } from '@openzcad/cloudflare-adapters';
import { refuse } from './e2eeProjects';

const MIB = 1024 * 1024;
/**
 * History gets a quarter of the plan's storage allowance, on top of it:
 * 25 MiB on Free and 256 MiB on Premium, however large its override.
 */
const ALLOWANCE_SHARE = 4;
export const MIN_HISTORY_BYTES = MAX_ACCOUNT_STORAGE_BYTES / ALLOWANCE_SHARE;
const MAX_HISTORY_BYTES = 256 * MIB;
/**
 * Room past the allowance for everything but new projects and people:
 * removing, leaving, rotating, rejoining and resetting still work when an
 * account's history is full.
 */
export const HISTORY_RESERVE_BYTES = 8 * MIB;
/** An epoch's small rows: wraps, leaf, signatures and index entries. */
const EPOCH_ROWS_BYTES = 1024;
/** D1 allows 10 GB per database; new projects and people stop well before. */
export const HISTORY_PAUSE_DATABASE_BYTES = 6_000_000_000;

/** What one epoch keeps, as the base64url text its rows hold. */
export interface EpochTexts {
  readonly archive: string;
  /** The Commit message, the GroupInfo and each device's Welcome. */
  readonly others: readonly string[];
  /** Characters of stored text that `others` replaces. */
  readonly replaced?: number;
}

export interface HistoryAdmission {
  /** What `insertArchive` records for the epoch. */
  readonly writer: { readonly userId: string; readonly bytes: number };
  /** Judged again by the batch's first statement, as it executes. */
  readonly sql: string;
  readonly binds: readonly unknown[];
  /** Refuses when the history filled up since; otherwise returns. */
  explain(): Promise<void>;
}

const used = `(SELECT COALESCE(SUM(stored_bytes), 0) FROM e2ee_key_archives
  WHERE writer_user_id = ?)`;

/**
 * Admits one epoch's retained text. `grows` names a new encrypted project
 * or a Commit that adds a person: those stop at the allowance and pause
 * while the database is large. Anything else may use the reserve.
 */
export async function admitHistory(
  db: D1Database,
  userId: string,
  texts: EpochTexts,
  grows: boolean
): Promise<HistoryAdmission> {
  if (!(await isE2eeHistoryStorageReady(db))) {
    refuse(
      503,
      'E2EE_UNAVAILABLE',
      'Encrypted projects are unavailable until the database is updated.'
    );
  }
  const others = texts.others.reduce((sum, text) => sum + text.length, 0);
  const bytes =
    EPOCH_ROWS_BYTES +
    texts.archive.length +
    Math.max(0, others - (texts.replaced ?? 0));
  const answer = await db
    .prepare(
      `SELECT ${used} AS used,
         (SELECT project_storage_limit_bytes FROM users WHERE id = ?) AS storage`
    )
    .bind(userId, userId)
    .all<{ used: number; storage: number | null }>();
  const row = answer.results?.[0];
  const allowance = Math.min(
    MAX_HISTORY_BYTES,
    Math.max(
      MIN_HISTORY_BYTES,
      Math.floor((row?.storage ?? 0) / ALLOWANCE_SHARE)
    )
  );
  const limit = grows ? allowance : allowance + HISTORY_RESERVE_BYTES;
  const check = (current: number) => {
    if (current + bytes > limit) {
      refuse(
        413,
        E2EE_HISTORY_QUOTA,
        'This account has no room for more encryption history. Permanently delete an encrypted project you no longer need, then try again.',
        { limitBytes: limit }
      );
    }
  };
  check(row?.used ?? 0);
  const databaseBytes = (answer as { meta?: { size_after?: number } }).meta
    ?.size_after;
  if (
    typeof databaseBytes === 'number' &&
    databaseBytes >= HISTORY_PAUSE_DATABASE_BYTES
  ) {
    console.error('E2EE history: the database is nearly full', {
      databaseBytes
    });
    if (grows) {
      refuse(
        503,
        E2EE_HISTORY_PAUSED,
        'New encrypted projects and invitations are paused for now. Your projects still save. Try again later.'
      );
    }
  }
  return {
    writer: { userId, bytes },
    sql: `${used} + ? <= ?`,
    binds: [userId, bytes, limit],
    explain: async () => {
      const now = await db
        .prepare(`SELECT ${used} AS used`)
        .bind(userId)
        .first<{ used: number }>();
      check(now?.used ?? 0);
    }
  };
}
