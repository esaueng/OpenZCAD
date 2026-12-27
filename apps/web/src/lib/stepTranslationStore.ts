/**
 * Translated STEP files, kept on this device (W01): what lets a large STEP
 * import run the Remus translator once per source rather than once per
 * worker, validation, rebuild and reopen.
 *
 * Translating a large assembly is the expensive half of an import — measured
 * at 41.8 s for a 71 MB, 25-solid AP242 file — while restoring the arena
 * document it produces takes about half a second. Before this store, the
 * import's inspection worker, its validation rebuild, the geometry worker
 * and every reopen whose kernel session was too large to keep each
 * translated the same bytes again.
 *
 * A translation is a cache of derived state, never project data:
 *
 * - It lives in its own database, not in the project database, so nothing
 *   that reads project data — backups, data downloads, account sync, sharing
 *   with collaborators, identity transfers — can see it.
 * - Each entry is keyed by the source's SHA-256 and byte length, the reader
 *   that numbers its solids (structure or flat), and the exact translator
 *   build: the paired Remus package version and commit and the adapter's
 *   translation format, which carries the hostile-input budgets. Anything
 *   else is a miss, and the caller translates.
 * - Each entry carries SHA-256 digests of what it stores; a damaged,
 *   truncated or undecodable entry is deleted and read as a miss.
 * - It is bounded: at most {@link MAX_STEP_TRANSLATION_ENTRY_BYTES} stored
 *   per entry and {@link MAX_STEP_TRANSLATIONS} /
 *   {@link MAX_STEP_TRANSLATION_TOTAL_BYTES} in all, least recently used
 *   first out. Documents are gzip-compressed when that saves space (about
 *   3x for a real assembly: 49.9 MB to 15.9 MB).
 *
 * - It never crowds out project data. It shares the origin's storage quota
 *   with projects and source blobs, so a write leaves
 *   {@link stepTranslationQuotaHeadroom} free by `navigator.storage.estimate()`,
 *   evicting its own entries first and skipping the write when that is not
 *   enough; and a project save or source write that still runs out of quota
 *   deletes the whole cache and retries (`stepTranslationEviction.ts`).
 *
 * Every operation is best effort and never rejects: storage that is missing,
 * blocked, full or damaged only means the next reader translates.
 *
 * The source bytes it derives from are stored unencrypted in this device's
 * blob store (an encrypted project's source is decrypted into it before a
 * rebuild reads it), so a translation of them is stored the same way.
 */
import type {
  StepTranslation,
  StepTranslationKey,
  StepTranslationStore
} from '@openzcad/kernel-adapter/exact';

import { KERNEL_BUILD } from './kernelBuild';
import { STEP_TRANSLATION_DATABASE_NAME } from './stepTranslationEviction';

export { STEP_TRANSLATION_DATABASE_NAME };
const DATABASE_VERSION = 1;
/** Small rows: what eviction and matching read without the document bytes. */
const INDEX_STORE = 'translationIndex';
const ENTRY_STORE = 'translations';

/** A larger arena document is not stored; its readers translate. */
export const MAX_STEP_TRANSLATION_DOCUMENT_BYTES = 128 * 1024 * 1024;
/** Stored (compressed) bytes one entry may take. */
export const MAX_STEP_TRANSLATION_ENTRY_BYTES = 64 * 1024 * 1024;
export const MAX_STEP_TRANSLATION_TOTAL_BYTES = 256 * 1024 * 1024;
export const MAX_STEP_TRANSLATIONS = 16;
/**
 * Compression must save at least this fraction to be kept; a document that
 * barely shrinks is stored as is and restores without decoding.
 */
const MIN_COMPRESSION_SAVING = 0.1;
/** The least origin quota a translation write leaves free for project data. */
export const MIN_STEP_TRANSLATION_QUOTA_HEADROOM_BYTES = 256 * 1024 * 1024;
/** ...or this share of the quota, when that is more. */
const QUOTA_HEADROOM_FRACTION = 0.2;

/** Free origin quota a translation write must leave for project data. */
export function stepTranslationQuotaHeadroom(quota: number): number {
  return Math.max(
    MIN_STEP_TRANSLATION_QUOTA_HEADROOM_BYTES,
    quota * QUOTA_HEADROOM_FRACTION
  );
}

export interface StorageEstimateLike {
  usage?: number;
  quota?: number;
}

function browserStorageEstimate(): Promise<StorageEstimateLike | undefined> {
  const storage =
    typeof navigator === 'undefined'
      ? undefined
      : (navigator as { storage?: StorageManager }).storage;
  return typeof storage?.estimate === 'function'
    ? storage.estimate()
    : Promise.resolve(undefined);
}

/**
 * Bytes this write may add to the origin before it eats into the headroom
 * (negative: the origin is already inside it). Infinite when the browser
 * gives no estimate, as before the bound existed.
 */
async function originRoom(
  estimate: () => Promise<StorageEstimateLike | undefined>
): Promise<number> {
  let measured: StorageEstimateLike | undefined;
  try {
    measured = await estimate();
  } catch {
    return Infinity;
  }
  const quota = measured?.quota;
  const usage = measured?.usage;
  if (
    typeof quota !== 'number' ||
    typeof usage !== 'number' ||
    !Number.isFinite(quota) ||
    !Number.isFinite(usage) ||
    quota <= 0
  )
    return Infinity;
  return quota - stepTranslationQuotaHeadroom(quota) - usage;
}

export interface StepTranslationIndexRecord {
  key: string;
  identity: string;
  checksumSha256: string;
  logicalBytes: number;
  reader: StepTranslationKey['reader'];
  encoding: 'gzip' | 'none';
  /** Byte length of the decoded arena document. */
  documentBytes: number;
  /** Bytes the entry takes in storage: payload plus report. */
  storedBytes: number;
  /** Lowercase hex SHA-256 of the decoded document. */
  documentDigest: string;
  /** Lowercase hex SHA-256 of the report's UTF-8 bytes. */
  reportDigest: string;
  savedAt: number;
  usedAt: number;
}

interface StepTranslationEntryRecord {
  key: string;
  payload: Uint8Array;
  report: string;
}

/**
 * The translator build an entry must come from: the adapter's translation
 * format and the paired Remus version and commit. Null when any part is
 * unknown, and for a `+local` Remus overlay, whose bytes can change without
 * either changing: such a build neither stores nor reads translations.
 */
export function stepTranslationIdentity(parts: {
  format: string | undefined;
  remusVersion: string | undefined;
  remusCommit: string | undefined;
}): string | null {
  const values = [parts.format, parts.remusVersion, parts.remusCommit];
  if (
    !values.every(
      (value): value is string =>
        typeof value === 'string' && value !== '' && value !== 'unknown'
    ) ||
    parts.remusVersion!.includes('+local')
  ) {
    return null;
  }
  return JSON.stringify(values);
}

function entryKey(identity: string, key: StepTranslationKey): string {
  return JSON.stringify([
    identity,
    key.checksumSha256,
    key.logicalBytes,
    key.reader
  ]);
}

function request<T>(operation: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () =>
      reject(operation.error ?? new Error('STEP translation storage failed.'));
  });
}

function done(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = transaction.onerror = () =>
      reject(
        transaction.error ?? new Error('STEP translation storage failed.')
      );
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable.'));
      return;
    }
    const opening = indexedDB.open(
      STEP_TRANSLATION_DATABASE_NAME,
      DATABASE_VERSION
    );
    opening.onupgradeneeded = () => {
      const database = opening.result;
      if (!database.objectStoreNames.contains(INDEX_STORE))
        database.createObjectStore(INDEX_STORE, { keyPath: 'key' });
      if (!database.objectStoreNames.contains(ENTRY_STORE))
        database.createObjectStore(ENTRY_STORE, { keyPath: 'key' });
    };
    opening.onsuccess = () => {
      const database = opening.result;
      // A later version in another tab must never wait on this one.
      database.onversionchange = () => database.close();
      resolve(database);
    };
    opening.onerror = () =>
      reject(opening.error ?? new Error('IndexedDB unavailable.'));
    opening.onblocked = () =>
      reject(new Error('STEP translation storage is blocked.'));
  });
}

async function withDatabase<T>(
  work: (database: IDBDatabase) => Promise<T>
): Promise<T> {
  const database = await openDatabase();
  try {
    return await work(database);
  } finally {
    database.close();
  }
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    bytes as Uint8Array<ArrayBuffer>
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
}

async function transform(
  bytes: Uint8Array,
  stream: CompressionStream | DecompressionStream
): Promise<Uint8Array> {
  const output = new Response(
    new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(stream)
  );
  return new Uint8Array(await output.arrayBuffer());
}

async function encode(
  document: Uint8Array
): Promise<{ encoding: 'gzip' | 'none'; payload: Uint8Array }> {
  if (typeof CompressionStream === 'function') {
    try {
      const compressed = await transform(
        document,
        new CompressionStream('gzip')
      );
      if (
        compressed.byteLength <=
        document.byteLength * (1 - MIN_COMPRESSION_SAVING)
      ) {
        return { encoding: 'gzip', payload: compressed };
      }
    } catch {
      // Stored as is.
    }
  }
  return { encoding: 'none', payload: document };
}

async function decode(
  record: StepTranslationIndexRecord,
  payload: Uint8Array
): Promise<Uint8Array> {
  if (record.encoding === 'none') return payload;
  if (record.encoding !== 'gzip' || typeof DecompressionStream !== 'function')
    throw new Error('Unreadable STEP translation encoding.');
  return transform(payload, new DecompressionStream('gzip'));
}

function reportBytes(report: string): Uint8Array {
  return new TextEncoder().encode(report);
}

export interface StepTranslationStoreOptions {
  /** {@link stepTranslationIdentity} of this build. */
  identity: string;
  now?: () => number;
  /** Tighter bounds, for tests; the app always uses the exported ones. */
  limits?: Partial<{
    documentBytes: number;
    entryBytes: number;
    totalBytes: number;
    entries: number;
  }>;
  /** Observes each outcome, for tests and the profiling harness. */
  report?: (event: StepTranslationStoreEvent) => void;
  /** The origin's storage estimate; `navigator.storage.estimate` by default. */
  estimate?: () => Promise<StorageEstimateLike | undefined>;
}

export type StepTranslationStoreEvent =
  | { kind: 'hit'; key: StepTranslationKey; documentBytes: number }
  | { kind: 'miss'; key: StepTranslationKey }
  | {
      kind: 'discarded';
      key: StepTranslationKey;
      reason: 'damaged' | 'rejected';
    }
  | {
      kind: 'saved';
      key: StepTranslationKey;
      storedBytes: number;
      evicted: number;
    }
  | {
      kind: 'refused';
      key: StepTranslationKey;
      /**
       * `present`: this build already holds an entry for the key, and a
       * translation is a pure function of it. `quota`: the origin is too
       * close to its quota to take it, even after evicting this cache.
       */
      reason: 'empty' | 'too-large' | 'present' | 'quota';
      evicted?: number;
    }
  | { kind: 'unavailable'; operation: 'load' | 'save' | 'discard' };

/** A {@link StepTranslationStore} that also lets a caller wait for writes. */
export interface DeviceStepTranslationStore extends StepTranslationStore {
  /** Resolves once every save and discard begun so far has settled. */
  settled(): Promise<void>;
}

/**
 * The store for this build's translations. Reads and writes only entries of
 * `options.identity`; others age out of the LRU bound.
 */
export function createStepTranslationStore(
  options: StepTranslationStoreOptions
): DeviceStepTranslationStore {
  const { identity } = options;
  const now = options.now ?? (() => Date.now());
  const report = options.report ?? (() => undefined);
  const maxDocumentBytes =
    options.limits?.documentBytes ?? MAX_STEP_TRANSLATION_DOCUMENT_BYTES;
  const maxEntryBytes =
    options.limits?.entryBytes ?? MAX_STEP_TRANSLATION_ENTRY_BYTES;
  const maxTotalBytes =
    options.limits?.totalBytes ?? MAX_STEP_TRANSLATION_TOTAL_BYTES;
  const maxEntries = options.limits?.entries ?? MAX_STEP_TRANSLATIONS;
  const estimate = options.estimate ?? browserStorageEstimate;
  const pending = new Set<Promise<void>>();
  /** Saves under way, by entry key: a second save of one joins the first. */
  const saving = new Map<string, Promise<void>>();
  const track = (work: Promise<void>): Promise<void> => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
    return work;
  };

  const remove = (key: string): Promise<void> =>
    withDatabase(async (database) => {
      const transaction = database.transaction(
        [INDEX_STORE, ENTRY_STORE],
        'readwrite'
      );
      const completed = done(transaction);
      transaction.objectStore(INDEX_STORE).delete(key);
      transaction.objectStore(ENTRY_STORE).delete(key);
      await completed;
    });

  const discard = (
    key: StepTranslationKey,
    reason: 'damaged' | 'rejected'
  ): Promise<void> =>
    track(
      remove(entryKey(identity, key)).then(
        () => {
          report({ kind: 'discarded', key, reason });
        },
        () => {
          report({ kind: 'unavailable', operation: 'discard' });
        }
      )
    );

  const load = async (
    key: StepTranslationKey
  ): Promise<StepTranslation | undefined> => {
    const id = entryKey(identity, key);
    let found:
      | { index: StepTranslationIndexRecord; entry: StepTranslationEntryRecord }
      | undefined;
    try {
      found = await withDatabase(async (database) => {
        const transaction = database.transaction(
          [INDEX_STORE, ENTRY_STORE],
          'readonly'
        );
        const completed = done(transaction);
        const index = (await request(
          transaction.objectStore(INDEX_STORE).get(id)
        )) as StepTranslationIndexRecord | undefined;
        const entry =
          index && index.identity === identity
            ? ((await request(transaction.objectStore(ENTRY_STORE).get(id))) as
                StepTranslationEntryRecord | undefined)
            : undefined;
        await completed;
        return index && entry ? { index, entry } : undefined;
      });
    } catch {
      report({ kind: 'unavailable', operation: 'load' });
      return undefined;
    }
    if (!found) {
      report({ kind: 'miss', key });
      return undefined;
    }
    const { index, entry } = found;
    let document: Uint8Array;
    try {
      if (
        !(entry.payload instanceof Uint8Array) ||
        typeof entry.report !== 'string'
      )
        throw new Error('Malformed STEP translation entry.');
      document = await decode(index, entry.payload);
      if (
        document.byteLength !== index.documentBytes ||
        (await sha256Hex(document)) !== index.documentDigest ||
        (await sha256Hex(reportBytes(entry.report))) !== index.reportDigest
      )
        throw new Error('STEP translation entry failed its digest.');
    } catch {
      await discard(key, 'damaged');
      report({ kind: 'miss', key });
      return undefined;
    }
    // Most recently used: eviction keeps it longest. Best effort.
    try {
      await withDatabase(async (database) => {
        const transaction = database.transaction(INDEX_STORE, 'readwrite');
        const completed = done(transaction);
        const store = transaction.objectStore(INDEX_STORE);
        const current = (await request(store.get(id))) as
          StepTranslationIndexRecord | undefined;
        if (current) store.put({ ...current, usedAt: now() });
        await completed;
      });
    } catch {
      // A stale usedAt only makes this entry an earlier eviction candidate.
    }
    report({ kind: 'hit', key, documentBytes: document.byteLength });
    return { document, report: entry.report };
  };

  const save = async (
    key: StepTranslationKey,
    translation: StepTranslation
  ): Promise<void> => {
    const { document } = translation;
    if (document.byteLength === 0) {
      report({ kind: 'refused', key, reason: 'empty' });
      return;
    }
    if (document.byteLength > maxDocumentBytes) {
      report({ kind: 'refused', key, reason: 'too-large' });
      return;
    }
    const id = entryKey(identity, key);
    try {
      // Before any encoding: an entry this build already holds is the same
      // translation (a pure function of its key), so a second body, build
      // or worker that translated it has nothing to add.
      const present = await withDatabase(async (database) => {
        const transaction = database.transaction(INDEX_STORE, 'readonly');
        const completed = done(transaction);
        const row = (await request(
          transaction.objectStore(INDEX_STORE).get(id)
        )) as StepTranslationIndexRecord | undefined;
        await completed;
        return row?.identity === identity;
      });
      if (present) {
        report({ kind: 'refused', key, reason: 'present' });
        return;
      }
      // Everything that is not IndexedDB happens before the transaction
      // opens: a transaction left waiting on other work commits early.
      const [encoded, documentDigest, reportDigest, room] = await Promise.all([
        encode(document),
        sha256Hex(document),
        sha256Hex(reportBytes(translation.report)),
        originRoom(estimate)
      ]);
      const storedBytes =
        encoded.payload.byteLength + translation.report.length * 2;
      if (storedBytes > maxEntryBytes) {
        report({ kind: 'refused', key, reason: 'too-large' });
        return;
      }
      const time = now();
      const outcome = await withDatabase(async (database) => {
        const transaction = database.transaction(
          [INDEX_STORE, ENTRY_STORE],
          'readwrite'
        );
        const completed = done(transaction);
        const indexStore = transaction.objectStore(INDEX_STORE);
        const entryStore = transaction.objectStore(ENTRY_STORE);
        const rows = (await request(
          indexStore.getAll()
        )) as StepTranslationIndexRecord[];
        const others = rows
          .filter((row) => row.key !== id)
          .sort((a, b) => b.usedAt - a.usedAt);
        // The origin's room counts this cache as used: what the cache may
        // hold after this write is what it holds now plus that room.
        const held = others.reduce((sum, row) => sum + row.storedBytes, 0);
        const originCap = held + room;
        const fits = storedBytes <= Math.min(maxTotalBytes, originCap);
        // Refused for quota, the cache still shrinks back out of the
        // headroom, which is project data's.
        const cap = fits
          ? Math.min(maxTotalBytes, originCap)
          : Math.max(0, Math.min(held, originCap));
        let total = fits ? storedBytes : 0;
        let kept = fits ? 1 : 0;
        let evictedCount = 0;
        for (const row of others) {
          if (kept < maxEntries && total + row.storedBytes <= cap) {
            kept += 1;
            total += row.storedBytes;
          } else {
            indexStore.delete(row.key);
            entryStore.delete(row.key);
            evictedCount += 1;
          }
        }
        if (!fits) {
          await completed;
          return { saved: false, evicted: evictedCount };
        }
        entryStore.put({
          key: id,
          payload: encoded.payload,
          report: translation.report
        } satisfies StepTranslationEntryRecord);
        indexStore.put({
          key: id,
          identity,
          checksumSha256: key.checksumSha256,
          logicalBytes: key.logicalBytes,
          reader: key.reader,
          encoding: encoded.encoding,
          documentBytes: document.byteLength,
          storedBytes,
          documentDigest,
          reportDigest,
          savedAt: time,
          usedAt: time
        } satisfies StepTranslationIndexRecord);
        await completed;
        return { saved: true, evicted: evictedCount };
      });
      report(
        outcome.saved
          ? { kind: 'saved', key, storedBytes, evicted: outcome.evicted }
          : { kind: 'refused', key, reason: 'quota', evicted: outcome.evicted }
      );
    } catch {
      report({ kind: 'unavailable', operation: 'save' });
    }
  };

  /** One save per entry key at a time; a second joins the first. */
  const saveOnce = (
    key: StepTranslationKey,
    translation: StepTranslation
  ): Promise<void> => {
    const id = entryKey(identity, key);
    const running = saving.get(id);
    if (running) return running;
    const work = save(key, translation).finally(() => saving.delete(id));
    saving.set(id, work);
    return work;
  };

  return {
    load,
    save: (key, translation) => track(saveOnce(key, translation)),
    discard: (key) => discard(key, 'rejected'),
    async settled() {
      while (pending.size > 0) {
        await Promise.allSettled([...pending]);
      }
    }
  };
}

/**
 * The adapter module's `STEP_TRANSLATION_FORMAT` when it is a format string.
 * Takes the export itself, not the module: a worker that passed the module
 * namespace on would keep every adapter export in its chunk.
 */
export function stepTranslationFormatOf(format: unknown): string | undefined {
  return typeof format === 'string' ? format : undefined;
}

/**
 * This bundle's store, for a worker that has loaded the adapter module (which
 * supplies `format`, see {@link stepTranslationFormatOf}). Undefined when the
 * format or the bundle's Remus identity is unknown, as under Vitest, or for
 * a local overlay.
 */
export function deviceStepTranslationStore(
  format: string | undefined
): DeviceStepTranslationStore | undefined {
  const identity = stepTranslationIdentity({
    format,
    remusVersion: KERNEL_BUILD.packageVersion,
    remusCommit: KERNEL_BUILD.sourceCommit
  });
  return identity
    ? createStepTranslationStore({
        identity,
        ...(import.meta.env.VITE_E2E === '1'
          ? {
              report: (event: StepTranslationStoreEvent) =>
                console.debug('[step translation]', JSON.stringify(event))
            }
          : {})
      })
    : undefined;
}

/**
 * Deletes every translation, of any build or reader, of the sources in
 * `checksums`: their bytes were deleted, and what was derived from them goes
 * with them.
 */
export function forgetStepTranslations(
  checksums: ReadonlySet<string>
): Promise<void> {
  return withDatabase(async (database) => {
    const transaction = database.transaction(
      [INDEX_STORE, ENTRY_STORE],
      'readwrite'
    );
    const completed = done(transaction);
    const index = transaction.objectStore(INDEX_STORE);
    for (const row of (await request(
      index.getAll()
    )) as StepTranslationIndexRecord[]) {
      if (!checksums.has(row.checksumSha256)) continue;
      index.delete(row.key);
      transaction.objectStore(ENTRY_STORE).delete(row.key);
    }
    await completed;
  });
}

/** Every index row, for cleanup, tests and diagnostics. */
export function listStepTranslations(): Promise<StepTranslationIndexRecord[]> {
  return withDatabase(async (database) => {
    const transaction = database.transaction(INDEX_STORE, 'readonly');
    const completed = done(transaction);
    const rows = (await request(
      transaction.objectStore(INDEX_STORE).getAll()
    )) as StepTranslationIndexRecord[];
    await completed;
    return rows;
  });
}
