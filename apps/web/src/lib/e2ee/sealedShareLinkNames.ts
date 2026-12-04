import {
  accountKeyCommitment,
  fromBase64Url,
  isE2eeError,
  openRecord,
  readSealedRecordHeader,
  sealRecord,
  SHARE_LINK_NAMES_RECORD,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import { normalizeShareLinkLabel } from '@openzcad/shared';
import { realmStorageName } from '../deploymentRealm';
import {
  acceptedRecords,
  forgetAcceptedRecord,
  recordDigest,
  type AcceptedRecords
} from './acceptedRecords';

/**
 * The owner's names for the share links of end-to-end encrypted projects,
 * synced between the owner's devices in one account record sealed under the
 * account key (ADR-024 amendment 2026-11-22). Neither the server nor the
 * projects' members can read them.
 *
 * Every device keeps its own copy (the "book") and merges the account's
 * into it whenever it can open the record: each link's entry is
 * last-writer-wins by its stamp, and clearing a name or revoking its link
 * leaves a tombstone so an older copy cannot bring the name back. While the
 * record cannot be opened here (keys locked, another account key this
 * device cannot reach, altered bytes), this device keeps and shows its own
 * copy, and does not overwrite a record it could not read.
 *
 * After a rotation of the account key, a record under the replaced key is
 * opened only when it is exactly the one this device accepted, and then
 * sealed under the new key (#2618). Any other record under a replaced key
 * is `superseded`: it vouches for nothing, this device shows its own copy,
 * and its next save replaces it.
 */

/** A link's name, or a tombstone where it was cleared or the link revoked. */
export type ShareLinkNameEntry =
  | { readonly name: string; readonly stamp: number }
  | { readonly deleted: true; readonly stamp: number };

export interface ShareLinkNameBook {
  readonly version: 1;
  /** Project id → share id → entry. */
  readonly projects: Readonly<
    Record<string, Readonly<Record<string, ShareLinkNameEntry>>>
  >;
}

export const EMPTY_SHARE_LINK_NAME_BOOK: ShareLinkNameBook = {
  version: 1,
  projects: {}
};

/**
 * Tombstones older than this are dropped when the book is sealed: by then
 * every device that was online has merged them. A device offline for longer
 * could bring a cleared name back for a link that still exists; a revoked
 * link's name stays hidden because only listed links show one.
 */
export const SHARE_LINK_NAME_TOMBSTONE_MS = 90 * 24 * 60 * 60 * 1000;

const MAX_ID_LENGTH = 128;
const MAX_STAMP = 8.64e15;

function validId(value: string): boolean {
  return value.length > 0 && value.length <= MAX_ID_LENGTH;
}

function validStamp(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_STAMP
  );
}

function parseEntry(value: unknown): ShareLinkNameEntry | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entry = value as Record<string, unknown>;
  if (!validStamp(entry.stamp)) return null;
  if (entry.deleted === true) return { deleted: true, stamp: entry.stamp };
  if (typeof entry.name !== 'string') return null;
  let name: string | null;
  try {
    name = normalizeShareLinkLabel(entry.name);
  } catch {
    return null;
  }
  return name === null || name !== entry.name
    ? null
    : { name, stamp: entry.stamp };
}

/**
 * A name book, or null for anything that is not one. Malformed entries are
 * dropped, not the whole book: one bad name must not hide the rest.
 */
export function parseShareLinkNameBook(
  value: unknown
): ShareLinkNameBook | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const book = value as Record<string, unknown>;
  if (book.version !== 1) return null;
  const projects = book.projects;
  if (!projects || typeof projects !== 'object' || Array.isArray(projects))
    return null;
  const out: Record<string, Record<string, ShareLinkNameEntry>> = {};
  for (const [projectId, links] of Object.entries(projects)) {
    if (!validId(projectId) || !links || typeof links !== 'object') continue;
    if (Array.isArray(links)) continue;
    const entries: Record<string, ShareLinkNameEntry> = {};
    for (const [shareId, raw] of Object.entries(links as object)) {
      const entry = validId(shareId) ? parseEntry(raw) : null;
      if (entry) entries[shareId] = entry;
    }
    if (Object.keys(entries).length > 0) out[projectId] = entries;
  }
  return { version: 1, projects: out };
}

/**
 * Which of two entries for one link wins: the later stamp; on a tie a
 * tombstone, then the name that sorts last, so every device agrees.
 */
function newer(
  a: ShareLinkNameEntry,
  b: ShareLinkNameEntry
): ShareLinkNameEntry {
  if (a.stamp !== b.stamp) return a.stamp > b.stamp ? a : b;
  if ('deleted' in a) return a;
  if ('deleted' in b) return b;
  return a.name >= b.name ? a : b;
}

/** Both books, entry by entry. Commutative, associative and idempotent. */
export function mergeShareLinkNameBooks(
  a: ShareLinkNameBook,
  b: ShareLinkNameBook
): ShareLinkNameBook {
  const projects: Record<string, Record<string, ShareLinkNameEntry>> = {};
  for (const book of [a, b]) {
    for (const [projectId, links] of Object.entries(book.projects)) {
      const merged = (projects[projectId] ??= {});
      for (const [shareId, entry] of Object.entries(links)) {
        const existing = merged[shareId];
        merged[shareId] = existing ? newer(existing, entry) : entry;
      }
    }
  }
  return { version: 1, projects };
}

/**
 * The book with one link's name set, or cleared with a tombstone (`name`
 * null). The stamp is the clock, but always past the entry it replaces, so
 * a device whose clock runs behind still wins with its own later edit.
 */
export function setShareLinkName(
  book: ShareLinkNameBook,
  projectId: string,
  shareId: string,
  name: string | null,
  now: number
): ShareLinkNameBook {
  if (!validId(projectId) || !validId(shareId)) {
    throw new RangeError('A link name needs a project and link id.');
  }
  const label = name === null ? null : normalizeShareLinkLabel(name);
  const links = book.projects[projectId] ?? {};
  const previous = links[shareId];
  const stamp = Math.min(
    MAX_STAMP,
    Math.max(Math.floor(now), (previous?.stamp ?? -1) + 1)
  );
  const entry: ShareLinkNameEntry =
    label === null ? { deleted: true, stamp } : { name: label, stamp };
  return {
    version: 1,
    projects: { ...book.projects, [projectId]: { ...links, [shareId]: entry } }
  };
}

/** The names of a project's links, by share id; tombstones left out. */
export function shareLinkNamesFor(
  book: ShareLinkNameBook,
  projectId: string
): Record<string, string> {
  const names: Record<string, string> = {};
  for (const [shareId, entry] of Object.entries(
    book.projects[projectId] ?? {}
  )) {
    if (!('deleted' in entry)) names[shareId] = entry.name;
  }
  return names;
}

/** A reissued link and the revoked link it replaces (`ShareWork.replacements`). */
export interface ShareLinkReplacement {
  readonly sourceId: string;
  readonly shareId: string;
}

/**
 * Names each reissued link after the link it replaces and clears that
 * link's name, as if the owner had typed the name into the new link: a
 * fresh stamp, through the same change as any rename. A new link that
 * already has an entry (a name, or a cleared one) keeps it, and a source
 * with no name, or one already carried, gives nothing, so running it again
 * changes nothing. A source not yet replaced is left alone, so a reissue
 * that stops halfway carries the rest when it is retried.
 */
export function nameReissuedShareLinks(
  book: ShareLinkNameBook,
  projectId: string,
  replacements: readonly ShareLinkReplacement[],
  now: number
): ShareLinkNameBook {
  let next = book;
  for (const { sourceId, shareId } of replacements) {
    const links = next.projects[projectId] ?? {};
    const source = links[sourceId];
    if (!validId(shareId) || !source || 'deleted' in source) continue;
    if (!links[shareId])
      next = setShareLinkName(next, projectId, shareId, source.name, now);
    next = setShareLinkName(next, projectId, sourceId, null, now);
  }
  return next;
}

/** Keys sorted at every level, so equal books seal equal bytes. */
function canonicalJson(book: ShareLinkNameBook): string {
  const projects: Record<string, Record<string, ShareLinkNameEntry>> = {};
  for (const projectId of Object.keys(book.projects).sort()) {
    const links = book.projects[projectId]!;
    const sorted: Record<string, ShareLinkNameEntry> = {};
    for (const shareId of Object.keys(links).sort()) {
      const entry = links[shareId]!;
      sorted[shareId] =
        'deleted' in entry
          ? { deleted: true, stamp: entry.stamp }
          : { name: entry.name, stamp: entry.stamp };
    }
    if (Object.keys(sorted).length > 0) projects[projectId] = sorted;
  }
  return JSON.stringify({ version: 1, projects });
}

/**
 * The book's sealed plaintext, with tombstones past their age dropped. No
 * other entry is dropped to fit the record's cap, not even a recent
 * tombstone: another device that missed the clear would bring the name back
 * (PR 1921 review). Over the cap, the save is refused instead.
 */
export function encodeShareLinkNameBook(
  book: ShareLinkNameBook,
  now: number
): Uint8Array {
  const projects: Record<string, Record<string, ShareLinkNameEntry>> = {};
  for (const [projectId, links] of Object.entries(book.projects)) {
    const kept: Record<string, ShareLinkNameEntry> = {};
    for (const [shareId, entry] of Object.entries(links)) {
      if (
        'deleted' in entry &&
        now - entry.stamp > SHARE_LINK_NAME_TOMBSTONE_MS
      )
        continue;
      kept[shareId] = entry;
    }
    projects[projectId] = kept;
  }
  const bytes = new TextEncoder().encode(
    canonicalJson({ version: 1, projects })
  );
  if (bytes.byteLength > SHARE_LINK_NAMES_RECORD.maxPlaintextBytes) {
    throw new RangeError(
      'Too many link names to save to your account. Cleared names count for 90 days, so clearing more may not help at once.'
    );
  }
  return bytes;
}

// --- Device storage ---------------------------------------------------------

export interface ShareLinkNameSequencePins {
  read(): number;
  write(sequence: number): void;
}

export interface ShareLinkNameDeviceCopy {
  read(): ShareLinkNameBook;
  write(book: ShareLinkNameBook): void;
}

const SEQUENCE_PREFIX = realmStorageName(
  'openzcad.shareLinkNames.sealed.sequence.v1'
);
const DEVICE_PREFIX = realmStorageName('openzcad.shareLinkNames.device.v1');
/** Shared across reads even when persistent storage refuses a pin. */
const sequenceFloors = new Map<string, number>();
/** This visit's copy, for a browser that refuses device storage. */
const deviceCopies = new Map<string, ShareLinkNameBook>();

/** The highest sealed-names sequence this device opened or wrote. */
export function localStorageShareLinkNamePins(
  userId: string
): ShareLinkNameSequencePins {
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

/** This device's copy of the account's link names. */
export function localStorageShareLinkNameCopy(
  userId: string
): ShareLinkNameDeviceCopy {
  const key = `${DEVICE_PREFIX}:${userId}`;
  return {
    read() {
      try {
        const raw = globalThis.localStorage?.getItem(key);
        const book = raw ? parseShareLinkNameBook(JSON.parse(raw)) : null;
        if (book) return mergeWithVisit(userId, book);
      } catch {
        // Unreadable storage: this visit's copy below.
      }
      return deviceCopies.get(userId) ?? EMPTY_SHARE_LINK_NAME_BOOK;
    },
    write(book) {
      deviceCopies.set(userId, book);
      try {
        globalThis.localStorage?.setItem(key, canonicalJson(book));
      } catch {
        // This visit's copy still holds it.
      }
    }
  };
}

function mergeWithVisit(
  userId: string,
  book: ShareLinkNameBook
): ShareLinkNameBook {
  const visit = deviceCopies.get(userId);
  return visit ? mergeShareLinkNameBooks(visit, book) : book;
}

/**
 * Forgets this device's copy at sign-out, as the shelf forgets encrypted
 * project names; the account's sealed record keeps them.
 */
export function forgetShareLinkNames(userId: string): void {
  deviceCopies.delete(userId);
  forgetAcceptedRecord('share-link-names', userId);
  try {
    globalThis.localStorage?.removeItem(`${DEVICE_PREFIX}:${userId}`);
  } catch {
    // Storage unavailable.
  }
}

// --- The account record ------------------------------------------------------

export interface ShareLinkNamesSnapshot {
  revision: number;
  sequence: number;
  record: string | null;
}

/** The Worker's `SHARE_LINK_NAMES_CONFLICT`, with the copy it holds now. */
export class ShareLinkNamesConflict extends Error {
  constructor(readonly current: ShareLinkNamesSnapshot) {
    super('Your link names changed on another device.');
    this.name = 'ShareLinkNamesConflict';
  }
}

export interface ShareLinkNamesApi {
  load(): Promise<ShareLinkNamesSnapshot>;
  /** Throws `ShareLinkNamesConflict` when the account copy moved on. */
  save(
    expectedRevision: number,
    record: string
  ): Promise<ShareLinkNamesSnapshot>;
}

export interface ShareLinkNameKeys {
  accountKey: Uint8Array;
  userId: string;
  pins: ShareLinkNameSequencePins;
  device: ShareLinkNameDeviceCopy;
  /**
   * Another account key by its commitment (`accountKeyByCommitment`): null
   * for a key this account never had (or a newer one this page has not
   * caught up with). A record under a replaced key opens through it only
   * when it is the record this device accepted (`accepted`), which it then
   * reseals (#2618).
   */
  olderKey?: (commitment: Uint8Array) => Promise<Uint8Array | null>;
  /**
   * The key this page held until a rotation, tried before `olderKey` for
   * the record this device accepted. A key source only: it vouches for
   * nothing.
   */
  previousKey?: Uint8Array | null;
  /**
   * The record this device last opened or wrote (`acceptedRecords.ts`).
   * Without it no record under a replaced key is opened.
   */
  accepted?: AcceptedRecords;
  /**
   * The session's account key as it is now, for sealing: an unlock of the
   * same key may have replaced the buffer `accountKey` names (and zeroed
   * it). Null once the session ended. Without it, `accountKey`.
   */
  liveKey?: () => Uint8Array | null;
  /**
   * Whether the session these keys came from is still the page's: false
   * once the account signed out or locked, when teardown zeroes the key.
   */
  active?: () => boolean;
  now?: () => number;
}

/** Thrown when the session ended while a read or change was under way. */
export class ShareLinkNamesSessionEnded extends Error {
  constructor() {
    super('The encryption session ended. Unlock again to name links.');
    this.name = 'ShareLinkNamesSessionEnded';
  }
}

function requireActive(keys: ShareLinkNameKeys): void {
  if (keys.active && !keys.active()) throw new ShareLinkNamesSessionEnded();
}

function isZeroed(key: Uint8Array): boolean {
  return key.every((byte) => byte === 0);
}

/**
 * What a stored record gives this device:
 * - `opened`: its book; the pin rose to its sequence.
 * - `replace`: older than a record this device already opened or wrote (a
 *   rollback, refused): everything in it is already merged here.
 * - `unreadable`: a record this device cannot open and must not overwrite:
 *   altered, another layout, content that is not a book, or sealed under an
 *   account key this device cannot reach now. That last one may be a newer
 *   key this device has not caught up with, or an older one whose history
 *   failed to load, so overwriting it could lose another device's names
 *   (PR 1921 review).
 * - `superseded`: sealed under an account key this account replaced, and
 *   not the record this device accepted. A removed device, or a K₁
 *   recovered from a Seal 1 copy, could have written it, so it vouches for
 *   nothing (#2618): this device shows its own copy, and a save replaces it.
 */
export type OpenedShareLinkNames =
  | {
      readonly kind: 'opened';
      readonly book: ShareLinkNameBook;
      /** Sealed under a replaced account key: reseal it under the current one. */
      readonly underOlderKey?: true;
    }
  | { readonly kind: 'replace' }
  | { readonly kind: 'unreadable' }
  | { readonly kind: 'superseded' };

export async function openShareLinkNames(
  keys: ShareLinkNameKeys,
  record: string
): Promise<OpenedShareLinkNames> {
  let older: Uint8Array | null = null;
  try {
    let sealed: Uint8Array;
    let header: ReturnType<typeof readSealedRecordHeader>;
    try {
      sealed = fromBase64Url(record);
      header = readSealedRecordHeader(SHARE_LINK_NAMES_RECORD, sealed);
    } catch {
      return { kind: 'unreadable' };
    }
    const pinned = keys.pins.read();
    if (header.sequence < pinned) return { kind: 'replace' };
    let accountKey = (keys.liveKey ? keys.liveKey() : null) ?? keys.accountKey;
    const commitment = toHex(header.commitment);
    const digest = await recordDigest(record);
    if (commitment !== toHex(await accountKeyCommitment(accountKey))) {
      // Sealed under another account key: one this account replaced, or a
      // newer one this device has not caught up with (left alone).
      if (
        keys.previousKey &&
        commitment === toHex(await accountKeyCommitment(keys.previousKey))
      ) {
        older = keys.previousKey.slice();
      } else {
        try {
          older = (await keys.olderKey?.(header.commitment)) ?? null;
        } catch {
          older = null;
        }
      }
      if (!older) return { kind: 'unreadable' };
      // A replaced key vouches only for the record this device accepted
      // under it, never for other content, whatever its sequence (#2618).
      if (keys.accepted?.read() !== digest) return { kind: 'superseded' };
      accountKey = older;
    }
    let plaintext: Uint8Array;
    try {
      ({ plaintext } = await openRecord(
        SHARE_LINK_NAMES_RECORD,
        accountKey,
        keys.userId,
        sealed
      ));
    } catch (error) {
      if (isE2eeError(error)) return { kind: 'unreadable' };
      throw error;
    }
    let book: ShareLinkNameBook | null;
    try {
      book = parseShareLinkNameBook(
        JSON.parse(new TextDecoder().decode(plaintext))
      );
    } catch {
      book = null;
    }
    if (!book) return { kind: 'unreadable' };
    keys.pins.write(header.sequence);
    keys.accepted?.write(digest);
    return older
      ? { kind: 'opened', book, underOlderKey: true }
      : { kind: 'opened', book };
  } finally {
    older?.fill(0);
  }
}

/**
 * The account's names merged into this device's copy, which keeps the
 * result. Where the record cannot be read or fetched, this device's copy.
 */
export async function readShareLinkNames(
  keys: ShareLinkNameKeys,
  api: ShareLinkNamesApi
): Promise<ShareLinkNameBook> {
  const device = keys.device.read();
  let snapshot: ShareLinkNamesSnapshot;
  try {
    snapshot = await api.load();
  } catch {
    return device;
  }
  if (snapshot.record === null) return device;
  const opened = await openShareLinkNames(keys, snapshot.record);
  if (opened.kind !== 'opened') return device;
  // A session that ended meanwhile must not put names back on the device.
  requireActive(keys);
  // Merged into the device copy as it is now, not as it was before the
  // fetch: a rename typed here meanwhile, whose save failed, stays
  // (PR 1938 review).
  const merged = mergeShareLinkNameBooks(keys.device.read(), opened.book);
  keys.device.write(merged);
  if (opened.underOlderKey) {
    // Opened under a replaced account key: reseal the names under the
    // current one now. A failed write keeps the device copy, and the next
    // read tries again.
    try {
      return await changeShareLinkNames(keys, api, (book) => book, {
        speculative: false
      });
    } catch {
      return merged;
    }
  }
  return merged;
}

/** A name change kept on this device only: the account's record could not be read here. */
export class ShareLinkNamesKeptOnDevice extends Error {
  constructor() {
    super(
      'Saved on this device only: your account’s link names could not be opened here.'
    );
    this.name = 'ShareLinkNamesKeptOnDevice';
  }
}

const SAVE_ATTEMPTS = 4;

/**
 * Applies `change` to the account's names merged with this device's copy,
 * seals the result past both this device's pin and the stored sequence,
 * and stores it against the revision it read; a concurrent write from
 * another device is merged and the change applied again. This device's
 * copy takes the change first, so it shows even when the save fails.
 */
export async function changeShareLinkNames(
  keys: ShareLinkNameKeys,
  api: ShareLinkNamesApi,
  change: (book: ShareLinkNameBook, now: number) => ShareLinkNameBook,
  options: {
    /**
     * False for a change derived from other entries (a reissue's names): the
     * device copy takes it only once the account has, so a retry after a
     * conflict derives it again from the account's newer copy instead of
     * from this attempt's guess (PR 1938 review). A user's own edit stays
     * speculative, so it shows even when the save fails.
     */
    readonly speculative?: boolean;
  } = {}
): Promise<ShareLinkNameBook> {
  const speculative = options.speculative ?? true;
  const now = keys.now ?? Date.now;
  requireActive(keys);
  let snapshot = await api.load();
  for (let attempt = 0; ; attempt++) {
    const opened =
      snapshot.record === null
        ? null
        : await openShareLinkNames(keys, snapshot.record);
    // Every await may have ended the session: its teardown zeroes the key
    // and forgets the device copy, which nothing here may bring back.
    requireActive(keys);
    const device = keys.device.read();
    const base =
      opened?.kind === 'opened'
        ? mergeShareLinkNameBooks(device, opened.book)
        : device;
    const at = now();
    const next = change(base, at);
    if (speculative) keys.device.write(next);
    if (opened?.kind === 'unreadable') throw new ShareLinkNamesKeptOnDevice();
    const sequence = Math.max(keys.pins.read(), snapshot.sequence) + 1;
    // Sealed with a copy taken now, while the session is known to be live:
    // a teardown zeroing the shared key mid-seal cannot reach it.
    const live = keys.liveKey ? keys.liveKey() : keys.accountKey;
    if (!live) throw new ShareLinkNamesSessionEnded();
    const accountKey = live.slice();
    let sealed: Uint8Array;
    try {
      if (isZeroed(accountKey)) throw new ShareLinkNamesSessionEnded();
      sealed = await sealRecord(
        SHARE_LINK_NAMES_RECORD,
        accountKey,
        keys.userId,
        sequence,
        encodeShareLinkNameBook(next, at)
      );
    } finally {
      accountKey.fill(0);
    }
    requireActive(keys);
    const written = toBase64Url(sealed);
    try {
      await api.save(snapshot.revision, written);
    } catch (error) {
      if (error instanceof ShareLinkNamesConflict && attempt < SAVE_ATTEMPTS) {
        snapshot = error.current;
        continue;
      }
      throw error;
    }
    keys.pins.write(sequence);
    keys.accepted?.write(await recordDigest(written));
    if (!speculative) {
      requireActive(keys);
      keys.device.write(mergeShareLinkNameBooks(keys.device.read(), next));
    }
    return next;
  }
}

// --- The page ----------------------------------------------------------------

function conflictSnapshot(error: unknown): ShareLinkNamesSnapshot | null {
  const failure = error as {
    code?: unknown;
    details?: { current?: unknown };
  } | null;
  const current = failure?.details?.current as
    Partial<ShareLinkNamesSnapshot> | undefined;
  return failure?.code === 'SHARE_LINK_NAMES_CONFLICT' &&
    current &&
    typeof current.revision === 'number' &&
    typeof current.sequence === 'number'
    ? {
        revision: current.revision,
        sequence: current.sequence,
        record: typeof current.record === 'string' ? current.record : null
      }
    : null;
}

/** The Worker's route (`worker/shareLinkNames.ts`) through the page's API. */
async function pageApi(): Promise<ShareLinkNamesApi> {
  const { api } = await import('../api');
  const snapshot = (value: ShareLinkNamesSnapshot): ShareLinkNamesSnapshot => ({
    revision: value.revision,
    sequence: value.sequence,
    record: value.record
  });
  return {
    load: async () => snapshot(await api.getShareLinkNames()),
    async save(expectedRevision, record) {
      try {
        return snapshot(
          await api.saveShareLinkNames({ expectedRevision, record })
        );
      } catch (error) {
        const current = conflictSnapshot(error);
        if (current) throw new ShareLinkNamesConflict(current);
        throw error;
      }
    }
  };
}

/** This page's keys for the account's names, or null while they are locked. */
async function pageKeys(userId: string): Promise<ShareLinkNameKeys | null> {
  const [{ unlockedAccount }, { accountKeyByCommitment }] = await Promise.all([
    import('./unlockedKeys'),
    import('./sealedSettings')
  ]);
  const account = unlockedAccount(userId);
  if (!account) return null;
  const unlocked = account;
  return {
    accountKey: account.accountKey,
    userId,
    pins: localStorageShareLinkNamePins(userId),
    device: localStorageShareLinkNameCopy(userId),
    accepted: acceptedRecords('share-link-names', userId),
    // Across identity generations: a recovery-key replacement keeps the
    // old account key only in the history (PR 1921 review).
    olderKey: (commitment) => accountKeyByCommitment(userId, commitment),
    // The same key still unlocked: a sign-out ends it; a second unlock of
    // the same key (its own buffer) does not.
    active: () => sameUnlock(unlockedAccount(userId)) !== null,
    liveKey: () => sameUnlock(unlockedAccount(userId))?.accountKey ?? null
  };

  function sameUnlock(current: typeof account | undefined) {
    return current &&
      current.generation === unlocked.generation &&
      current.commitment === unlocked.commitment &&
      !isZeroed(current.accountKey)
      ? current
      : null;
  }
}

/**
 * The names of a project's links, for its share dialog: only the `listed`
 * ones (live links, not those whose revocation is pending), so a revoked
 * link's name, which the record may keep, is never shown.
 */
export async function pageShareLinkNames(
  userId: string,
  projectId: string,
  listed: ReadonlySet<string>
): Promise<Record<string, string>> {
  const keys = await pageKeys(userId);
  const book = keys
    ? await readShareLinkNames(keys, await pageApi())
    : localStorageShareLinkNameCopy(userId).read();
  return Object.fromEntries(
    Object.entries(shareLinkNamesFor(book, projectId)).filter(([shareId]) =>
      listed.has(shareId)
    )
  );
}

/** The replacements whose new link is live: a revoked one takes no name. */
export function liveReplacements(
  replacements: readonly ShareLinkReplacement[],
  live: ReadonlySet<string>
): ShareLinkReplacement[] {
  return replacements.filter(({ shareId }) => live.has(shareId));
}

/**
 * Gives reissued links the names of the links they replace
 * (`nameReissuedShareLinks`), saved like a rename but never speculatively.
 * The reissue calls it; so does every list, which finishes a reissue that
 * upkeep completed after the reissue itself failed. Only replacements whose
 * new link is `live` count, and it saves nothing when nothing is left to
 * name, so a list rarely writes.
 */
export async function nameReissuedPageShareLinks(
  userId: string,
  projectId: string,
  replacements: readonly ShareLinkReplacement[],
  live: ReadonlySet<string>
): Promise<void> {
  const pending = liveReplacements(replacements, live);
  if (pending.length === 0) return;
  const keys = await pageKeys(userId);
  if (!keys) {
    throw new Error(
      'Unlock encryption on this device to keep the links’ names.'
    );
  }
  const api = await pageApi();
  // Whether anything is left to name, without touching the device copy; a
  // failed fetch fails the call rather than reading as nothing to do.
  const snapshot = await api.load();
  const opened =
    snapshot.record === null
      ? null
      : await openShareLinkNames(keys, snapshot.record);
  requireActive(keys);
  const book =
    opened?.kind === 'opened'
      ? mergeShareLinkNameBooks(keys.device.read(), opened.book)
      : keys.device.read();
  if (nameReissuedShareLinks(book, projectId, pending, 0) === book) return;
  await changeShareLinkNames(
    keys,
    api,
    (current, now) => nameReissuedShareLinks(current, projectId, pending, now),
    { speculative: false }
  );
}

/** Names a link (or clears its name, `name` null) in the account record. */
export async function renamePageShareLink(
  userId: string,
  projectId: string,
  shareId: string,
  name: string | null
): Promise<void> {
  const keys = await pageKeys(userId);
  if (!keys) {
    throw new Error('Unlock encryption on this device to name links.');
  }
  await changeShareLinkNames(keys, await pageApi(), (book, now) =>
    setShareLinkName(book, projectId, shareId, name, now)
  );
}

/** Whether `book` already holds every live entry of `device`. */
function coveredBy(
  device: ShareLinkNameBook,
  book: ShareLinkNameBook,
  now: number
): boolean {
  for (const [projectId, links] of Object.entries(device.projects)) {
    for (const [shareId, entry] of Object.entries(links)) {
      if (
        'deleted' in entry &&
        now - entry.stamp > SHARE_LINK_NAME_TOMBSTONE_MS
      )
        continue;
      const theirs = book.projects[projectId]?.[shareId];
      if (!theirs || newer(theirs, entry) !== theirs) return false;
    }
  }
  return true;
}

/**
 * Carries the account's link names over to the current account key after a
 * rotation (`accountRecordRotation.ts`): the record this device accepted
 * is sealed again under the current key (opened under `keys.previousKey`,
 * the key the page held until it saw the rotation, or the history), and
 * names this device holds that the record lacks are added. A record under
 * a replaced key that this device does not vouch for is replaced only when
 * this device has names of its own to put there. Throws when a write
 * failed or the record could not be read, so the carry-over is tried
 * again.
 */
export async function carryOverShareLinkNames(
  keys: ShareLinkNameKeys,
  api: ShareLinkNamesApi
): Promise<void> {
  requireActive(keys);
  const snapshot = await api.load();
  const opened =
    snapshot.record === null
      ? null
      : await openShareLinkNames(keys, snapshot.record);
  if (opened?.kind === 'unreadable') throw new ShareLinkNamesKeptOnDevice();
  requireActive(keys);
  const device = keys.device.read();
  const now = (keys.now ?? Date.now)();
  if (opened?.kind === 'opened') {
    keys.device.write(mergeShareLinkNameBooks(device, opened.book));
    if (!opened.underOlderKey && coveredBy(device, opened.book, now)) return;
  } else if (coveredBy(device, EMPTY_SHARE_LINK_NAME_BOOK, now)) {
    return;
  }
  await changeShareLinkNames(keys, api, (book) => book, { speculative: false });
}

/** `carryOverShareLinkNames` with this page's keys and the Worker's route. */
export async function carryOverPageShareLinkNames(
  userId: string,
  previousKey?: Uint8Array | null
): Promise<void> {
  const keys = await pageKeys(userId);
  if (!keys) throw new ShareLinkNamesSessionEnded();
  await carryOverShareLinkNames(
    previousKey ? { ...keys, previousKey } : keys,
    await pageApi()
  );
}
