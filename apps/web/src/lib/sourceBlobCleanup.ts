/**
 * Deleting source bytes this device no longer needs: the sources of a project
 * deleted for good, of a shared link nobody is viewing any more, of a refused
 * import, and what earlier versions left behind.
 *
 * The blob store is shared by every project, tab and worker, so nothing here
 * decides from memory. Every deletion proves, in one readwrite transaction
 * over the project, save-state, claim and blob stores, that no saved project
 * (its undo history and reference images included), no save state and no live
 * claim names the bytes. What the proof cannot see is a document held only in
 * a tab's memory; claims cover those, and the sweep's grace period covers a
 * claim that lapsed first.
 *
 * Intent is durable: a project's deletion writes, in its own transaction,
 * what is then to be released ({@link markDeletedProject}). A tab closed
 * before the release runs leaves it to the next one.
 */
import type { ProjectDocument } from '@openzcad/shared';
import type { SourceBlobDeleteInput } from './localProjectStore';
import {
  importSourceChecksums,
  SOURCE_VIEW_LOCK_PREFIX,
  sourceBlobClaimExpired,
  type SourceBlobClaim
} from './sourceBlobClaims';
import {
  previewChargeKey,
  type PreviewCharge,
  LOCAL_PROJECT_ALIAS_STORE as ALIAS_STORE,
  LOCAL_PROJECT_BLOB_STORE as BLOB_STORE,
  LOCAL_PROJECT_CHECKPOINT_STORE as CHECKPOINT_STORE,
  LOCAL_PROJECT_CLAIM_STORE as CLAIM_STORE,
  LOCAL_PROJECT_DATABASE_NAME,
  LOCAL_PROJECT_DATABASE_VERSION,
  LOCAL_PROJECT_DOCUMENT_STORE as DOCUMENT_STORE
} from './localProjectSchema';

/**
 * How long bytes nothing names are left alone once a sweep first notices
 * them, for a tab that has held its document unsaved past its claim.
 */
export const ORPHAN_SOURCE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;
/** At most one sweep in this long, however many tabs are open. */
export const SOURCE_SWEEP_INTERVAL_MS = 24 * 60 * 60 * 1000;
/** Sources one sweep deletes, and newly notes, at most; the rest wait. */
export const MAX_SOURCES_PER_SWEEP = 64;
/** A shared view's hold where the browser cannot say whether it is open. */
const VIEW_CLAIM_FALLBACK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const SWEEP_LOCK = 'openzcad-source-sweep';
const SWEEP_KEY = 'source-sweep';

interface SourceBlobClaimRecord extends SourceBlobClaim {
  claimKey: string;
}

/**
 * Bytes to delete once proven unreferenced, kept in the claim store beside
 * the claims it has to be weighed against. It holds nothing: a build that
 * predates it reads it as a lapsed claim and drops it, which only leaves the
 * bytes to a later sweep.
 */
interface ReleaseRecord {
  claimKey: string;
  releases: string;
  /**
   * To be released at the next pass: a deleted project named the bytes, or a
   * shared link that is closed brought them. Otherwise a sweep found nothing
   * naming them, and they wait out {@link ORPHAN_SOURCE_GRACE_MS}.
   */
  due: boolean;
  since: string;
}

/** A deleted project whose records elsewhere are still to be cleared. */
interface DeletedProjectRecord {
  claimKey: string;
  deletedProjectId: string;
}

interface SweepRecord {
  claimKey: typeof SWEEP_KEY;
  ranAt: string;
}

type ClaimStoreRecord =
  | SourceBlobClaimRecord
  | ReleaseRecord
  | DeletedProjectRecord
  | SweepRecord
  | PreviewCharge;

function isClaim(record: ClaimStoreRecord): record is SourceBlobClaimRecord {
  return 'checksumSha256' in record;
}

const releaseKey = (checksumSha256: string) => `release:${checksumSha256}`;
const deletedProjectKey = (projectId: string) => `deleted:${projectId}`;

function claimKey(checksumSha256: string, claimId: string): string {
  return `${checksumSha256}:${claimId}`;
}

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Local project storage failed.'));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(
      LOCAL_PROJECT_DATABASE_NAME,
      LOCAL_PROJECT_DATABASE_VERSION
    );
    // Cleanup is reached only after the import path settled the schema. Never
    // let this secondary entry point perform a partial upgrade on its own.
    request.onupgradeneeded = () => request.transaction?.abort();
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB unavailable.'));
  });
}

type Stores = (name: string) => IDBObjectStore;

function scopedTransaction<T>(
  storeNames: readonly string[],
  action: (store: Stores) => Promise<T>,
  mode: IDBTransactionMode = 'readwrite'
): Promise<T> {
  return openDatabase().then(async (database) => {
    const transaction = database.transaction([...storeNames], mode);
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      const fail = () =>
        reject(transaction.error ?? new Error('Local project storage failed.'));
      transaction.onerror = fail;
      transaction.onabort = fail;
    });
    committed.catch(() => undefined);
    try {
      const value = await action((name) => transaction.objectStore(name));
      await committed;
      return value;
    } catch (error) {
      try {
        transaction.abort();
      } catch {
        // Already settled; the original error remains the report.
      }
      throw error;
    } finally {
      database.close();
    }
  });
}

/** Walks a store inside the caller's transaction, stopping when asked. */
function forEachRecord<T>(
  store: IDBObjectStore,
  visit: (value: T) => boolean | void,
  range?: IDBKeyRange
): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = store.openCursor(range);
    request.onsuccess = () => {
      try {
        const cursor = request.result;
        if (!cursor || visit(cursor.value as T) === false) {
          resolve();
          return;
        }
        cursor.continue();
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    request.onerror = () =>
      reject(request.error ?? new Error('Local project storage failed.'));
  });
}

/**
 * The shared views open in any tab right now, by claim id, or null when the
 * browser cannot say. Read before the transaction that relies on it: a view
 * opened since has a claim too fresh to have lapsed.
 */
async function openViews(): Promise<ReadonlySet<string> | null> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return null;
  try {
    const { held } = await locks.query();
    if (!Array.isArray(held)) return null;
    return new Set(
      held.flatMap(({ name }) =>
        name?.startsWith(SOURCE_VIEW_LOCK_PREFIX)
          ? [name.slice(SOURCE_VIEW_LOCK_PREFIX.length)]
          : []
      )
    );
  } catch {
    return null;
  }
}

interface ClaimScope {
  closedViews?: ReadonlySet<string>;
  ownClaimId: string | null;
  now: number;
  views: ReadonlySet<string> | null;
}

function claimLapsed(claim: SourceBlobClaim, scope: ClaimScope): boolean {
  if (claim.view && scope.closedViews?.has(claim.claimId)) return true;
  if (!sourceBlobClaimExpired(claim, scope.now)) return false;
  if (!claim.view) return true;
  return scope.views
    ? !scope.views.has(claim.claimId)
    : !(Date.parse(claim.createdAt) + VIEW_CLAIM_FALLBACK_TTL_MS > scope.now);
}

function claimHolds(claim: SourceBlobClaim, scope: ClaimScope): boolean {
  return claim.claimId !== scope.ownClaimId && !claimLapsed(claim, scope);
}

function releaseRecord(
  checksum: string,
  due: boolean,
  now: number
): ReleaseRecord {
  return {
    claimKey: releaseKey(checksum),
    releases: checksum,
    due,
    since: new Date(now).toISOString()
  };
}

const PROOF_STORES = [
  DOCUMENT_STORE,
  CHECKPOINT_STORE,
  BLOB_STORE,
  CLAIM_STORE
] as const;

/**
 * The atomic, device-wide proof and deletion. Returns the checksums it
 * released: nothing names them, and any bytes stored under them are gone. A
 * document that cannot be read fails the whole proof and deletes nothing.
 * Their release records stay: {@link finishRelease} drops them once the
 * translations, in a database of their own, are gone too.
 */
function release(
  checksums: readonly string[],
  scope: ClaimScope
): Promise<Set<string>> {
  return scopedTransaction(PROOF_STORES, async (store) => {
    const released = new Set(checksums);
    const claims = store(CLAIM_STORE);
    const lapsed: SourceBlobClaimRecord[] = [];
    await forEachRecord<ClaimStoreRecord>(claims, (record) => {
      if (!isClaim(record)) return;
      if (claimHolds(record, scope)) released.delete(record.checksumSha256);
      else if (record.claimId !== scope.ownClaimId) lapsed.push(record);
    });
    for (const claim of lapsed) {
      await settled(claims.delete(claim.claimKey));
      if (claim.view && claim.fetched)
        await settled(
          claims.put(releaseRecord(claim.checksumSha256, true, scope.now))
        );
    }

    const claimed = new Set(checksums);
    for (const checksum of released) claimed.delete(checksum);
    const keepNamed = (document: ProjectDocument) => {
      for (const checksum of importSourceChecksums(document))
        released.delete(checksum);
      return released.size > 0;
    };
    if (released.size > 0)
      await forEachRecord<ProjectDocument>(store(DOCUMENT_STORE), keepNamed);
    if (released.size > 0)
      await forEachRecord<{ document: ProjectDocument }>(
        store(CHECKPOINT_STORE),
        (saveState) => keepNamed(saveState.document)
      );

    for (const checksum of checksums) {
      // A claim alone only defers the proof. A successful document scan
      // establishes either adoption or deletion in this same transaction.
      if (!claimed.has(checksum))
        await settled(claims.delete(previewChargeKey(checksum)));
      // Named by a project again: no longer due. Held only by a claim, it
      // stays due until the claim lets go.
      if (!claimed.has(checksum) && !released.has(checksum))
        await settled(claims.delete(releaseKey(checksum)));
    }
    for (const checksum of released) {
      if (scope.ownClaimId !== null)
        await settled(claims.delete(claimKey(checksum, scope.ownClaimId)));
      await settled(store(BLOB_STORE).delete(checksum));
    }
    return released;
  });
}

/**
 * Marks due every preview charge that no claim or due release accounts for. A
 * tab running a build that predates charges drops a closed view's claim, and
 * its bytes unless a project adopted them, and leaves the charge behind. The
 * charge is lifted only by the proof in {@link release}, never here.
 */
function markStrandedCharges(now: number): Promise<boolean> {
  return scopedTransaction([CLAIM_STORE], async (store) => {
    const claims = store(CLAIM_STORE);
    const accounted = new Set<string>();
    const charged: string[] = [];
    await forEachRecord<ClaimStoreRecord>(claims, (record) => {
      if (isClaim(record)) accounted.add(record.checksumSha256);
      else if ('releases' in record) {
        if (record.due) accounted.add(record.releases);
      } else if ('previewChecksum' in record)
        charged.push(record.previewChecksum);
    });
    const stranded = charged.filter((checksum) => !accounted.has(checksum));
    for (const checksum of stranded)
      await settled(claims.put(releaseRecord(checksum, true, now)));
    return stranded.length > 0;
  });
}

/**
 * End an explicit hold, or reclaim abandoned previews under quota pressure.
 * Snapshot claims BEFORE querying locks. A new view created after the query
 * cannot be mistaken for a closed one, and lockless views retain their TTL.
 * A failed proof leaves the durable release intent for a later pass.
 */
export async function releaseSharedViews(claimId?: string): Promise<boolean> {
  const records = claimId ? [] : await readClaimStore();
  const candidates = records.filter(isClaim);
  const views = await openViews();
  const now = Date.now();
  const scope = { ownClaimId: null, now, views };
  const closedViews = new Set(
    claimId
      ? [claimId]
      : candidates.flatMap((claim) =>
          claim.view &&
          ((claim.lockedView && views && !views.has(claim.claimId)) ||
            claimLapsed(claim, scope))
            ? [claim.claimId]
            : []
        )
  );
  if (closedViews.size) await release([], { ...scope, closedViews });
  const stranded = !claimId && (await markStrandedCharges(now));
  if (
    !closedViews.size &&
    !stranded &&
    !records.some((record) => 'releases' in record && record.due)
  )
    return false;
  await releaseMarked(now);
  return true;
}

/** Refused-import cleanup: one checksum, asked about by one import run. */
export async function run(input: SourceBlobDeleteInput): Promise<boolean> {
  const released = await release([input.checksumSha256], {
    ownClaimId: input.claimId ?? null,
    now: input.now ?? Date.now(),
    views: await openViews()
  });
  return released.size > 0;
}

/**
 * The project's ID and every one it had before, such as the device-only ID an
 * account adoption replaced, for what still carries those. A project kept
 * beside its adopted copy has no alias and is not followed, nor is an ID that
 * has a document of its own.
 */
async function projectIdentities(
  store: Stores,
  projectId: string
): Promise<Set<string>> {
  const aliases = (await settled(store(ALIAS_STORE).getAll())) as {
    projectId: string;
    targetProjectId: string;
  }[];
  // A set grows while it is walked, and never revisits: a cycle ends.
  const identities = new Set([projectId]);
  for (const current of identities)
    for (const { projectId: earlier, targetProjectId } of aliases)
      if (
        targetProjectId === current &&
        !identities.has(earlier) &&
        (await settled(store(DOCUMENT_STORE).count(earlier))) === 0
      )
        identities.add(earlier);
  return identities;
}

/**
 * Notes, inside the transaction that deletes a project, the sources to
 * release once it commits, and drops the claims its own imports still hold.
 * Called before the project's records go. A record that cannot be read names
 * nothing here and never stops the deletion; its bytes are left to a sweep.
 */
export async function markDeletedProject(
  store: Stores,
  projectId: string,
  saveStates: IDBKeyRange
): Promise<void> {
  const checksums = new Set<string>();
  const collect = (document: ProjectDocument | undefined) => {
    if (!document) return;
    try {
      for (const checksum of importSourceChecksums(document))
        checksums.add(checksum);
    } catch {
      // Malformed: see above.
    }
  };
  collect(
    (await settled(store(DOCUMENT_STORE).get(projectId))) as
      ProjectDocument | undefined
  );
  await forEachRecord<{ document?: ProjectDocument }>(
    store(CHECKPOINT_STORE),
    (saveState) => collect(saveState.document),
    saveStates
  );
  const identities = await projectIdentities(store, projectId);
  const claims = store(CLAIM_STORE);
  const own: string[] = [];
  await forEachRecord<ClaimStoreRecord>(claims, (record) => {
    if (isClaim(record) && record.projectId && identities.has(record.projectId))
      own.push(record.claimKey);
  });
  for (const key of own) claims.delete(key);
  for (const checksum of checksums)
    claims.put(releaseRecord(checksum, true, Date.now()));
  for (const deletedProjectId of identities)
    claims.put({
      claimKey: deletedProjectKey(deletedProjectId),
      deletedProjectId
    } satisfies DeletedProjectRecord);
}

function readClaimStore(): Promise<ClaimStoreRecord[]> {
  return scopedTransaction(
    [CLAIM_STORE],
    (store) =>
      settled(store(CLAIM_STORE).getAll() as IDBRequest<ClaimStoreRecord[]>),
    'readonly'
  );
}

/**
 * Drops the translated copies of the sources in `records` that were
 * released, then the records. In that order: a page closed in between leaves
 * a record, and the next pass proves the source unneeded again before it
 * comes back here. One marked again since is another deletion's, and stays.
 * A source stored again since keeps the translation it may be using.
 */
async function finishRelease(
  released: ReadonlySet<string>,
  records: readonly ReleaseRecord[]
): Promise<void> {
  const done = records.filter((record) => released.has(record.releases));
  if (done.length === 0) return;
  const { forgetStepTranslations } = await import('./stepTranslationStore');
  const gone = new Set(released);
  await scopedTransaction(
    [BLOB_STORE],
    async (store) => {
      for (const checksum of released)
        if (await settled(store(BLOB_STORE).count(checksum)))
          gone.delete(checksum);
    },
    'readonly'
  );
  await forgetStepTranslations(gone);
  await scopedTransaction([CLAIM_STORE], async (store) => {
    for (const { claimKey, since } of done) {
      const current = (await settled(store(CLAIM_STORE).get(claimKey))) as
        ReleaseRecord | undefined;
      if (current?.since === since)
        await settled(store(CLAIM_STORE).delete(claimKey));
    }
  });
}

async function releaseMarked(now: number): Promise<void> {
  const records = await readClaimStore();
  const due = records.filter(
    (record): record is ReleaseRecord => 'releases' in record && record.due
  );
  if (due.length > 0) {
    const released = await release(
      due.map((record) => record.releases),
      { ownClaimId: null, now, views: await openViews() }
    );
    await finishRelease(released, due).catch(() => undefined);
  }
  const deleted = records.flatMap((record) =>
    'deletedProjectId' in record ? [record.deletedProjectId] : []
  );
  if (deleted.length === 0) return;
  const { forgetProjectInteractionDiagnostics } =
    await import('./interactionDiagnosticsStore');
  if (!(await forgetProjectInteractionDiagnostics(new Set(deleted)))) return;
  await scopedTransaction([CLAIM_STORE], async (store) => {
    for (const projectId of deleted)
      store(CLAIM_STORE).delete(deletedProjectKey(projectId));
  });
}

let releasing: Promise<void> = Promise.resolve();
let releaseQueued = false;

/**
 * Clears what the projects deleted so far left behind. Deletions that arrive
 * together share one pass over the saved projects. Never rejects: whatever a
 * pass could not do stays marked for the next.
 */
export function releaseDeletedProjects(): Promise<void> {
  if (!releaseQueued) {
    releaseQueued = true;
    releasing = releasing
      .then(() => {
        releaseQueued = false;
        return releaseMarked(Date.now());
      })
      .catch(() => undefined);
  }
  return releasing;
}

/** What is left of `wanted` once every saved project and save state is read. */
async function keepReferenced(wanted: Set<string>): Promise<void> {
  // One record per transaction, so a save never waits on the whole walk.
  const { projects, saveStates } = await scopedTransaction(
    [DOCUMENT_STORE, CHECKPOINT_STORE],
    async (store) => ({
      projects: await settled(store(DOCUMENT_STORE).getAllKeys()),
      saveStates: await settled(store(CHECKPOINT_STORE).getAllKeys())
    }),
    'readonly'
  );
  const read = (name: string, key: IDBValidKey) =>
    scopedTransaction(
      [name],
      (store) => settled(store(name).get(key) as IDBRequest<unknown>),
      'readonly'
    );
  const keep = (document: ProjectDocument | undefined) => {
    if (document)
      for (const checksum of importSourceChecksums(document))
        wanted.delete(checksum);
  };
  for (const key of projects) {
    if (wanted.size === 0) break;
    keep((await read(DOCUMENT_STORE, key)) as ProjectDocument | undefined);
  }
  for (const key of saveStates) {
    if (wanted.size === 0) break;
    keep(
      (
        (await read(CHECKPOINT_STORE, key)) as
          { document?: ProjectDocument } | undefined
      )?.document
    );
  }
}

/** Takes the day's sweep, or false when another already has. */
function takeSweep(now: number): Promise<boolean> {
  return scopedTransaction([CLAIM_STORE], async (store) => {
    const last = (await settled(store(CLAIM_STORE).get(SWEEP_KEY))) as
      SweepRecord | undefined;
    const elapsed = last ? now - Date.parse(last.ranAt) : NaN;
    // A clock set back does not put the sweep off until it catches up.
    if (elapsed >= 0 && elapsed < SOURCE_SWEEP_INTERVAL_MS) return false;
    store(CLAIM_STORE).put({
      claimKey: SWEEP_KEY,
      ranAt: new Date(now).toISOString()
    } satisfies SweepRecord);
    return true;
  });
}

async function sweep(now: number): Promise<void> {
  if (!(await takeSweep(now))) return;
  const scope: ClaimScope = { ownClaimId: null, now, views: await openViews() };
  // Lets go of lapsed claims, so what closed shared links brought is due.
  await release([], scope);
  await releaseMarked(now);

  // A translation can outlive its source, or arrive without one.
  const { listStepTranslations } = await import('./stepTranslationStore');
  const translated = await listStepTranslations().catch(() => []);
  const stored = await scopedTransaction(
    [BLOB_STORE],
    (store) => settled(store(BLOB_STORE).getAllKeys()),
    'readonly'
  );
  const orphans = new Set<string>(translated.map((row) => row.checksumSha256));
  for (const key of stored) if (typeof key === 'string') orphans.add(key);
  await keepReferenced(orphans);

  const noted: ReleaseRecord[] = [];
  for (const record of await readClaimStore()) {
    if (isClaim(record)) orphans.delete(record.checksumSha256);
    else if ('releases' in record) {
      // A failed cross-database release stays due for the next cleanup pass.
      // It must not become a newly discovered orphan with a fresh grace period.
      if (record.due) orphans.delete(record.releases);
      else noted.push(record);
    }
  }
  // In use again: its wait starts over if it is ever let go.
  const reused = noted.filter((record) => !orphans.has(record.releases));
  const waiting = new Set<string>();
  const due: ReleaseRecord[] = [];
  for (const record of noted) {
    if (!orphans.has(record.releases)) continue;
    waiting.add(record.releases);
    if (now - Date.parse(record.since) >= ORPHAN_SOURCE_GRACE_MS)
      due.push(record);
  }
  const found = [...orphans].filter((checksum) => !waiting.has(checksum));
  await scopedTransaction([CLAIM_STORE], async (store) => {
    for (const record of reused) store(CLAIM_STORE).delete(record.claimKey);
    for (const checksum of found.slice(0, MAX_SOURCES_PER_SWEEP))
      store(CLAIM_STORE).put(releaseRecord(checksum, false, now));
  });
  const batch = due.slice(0, MAX_SOURCES_PER_SWEEP);
  if (batch.length === 0) return;
  const checksums = batch.map((record) => record.releases);
  await finishRelease(await release(checksums, scope), batch);
}

/**
 * Finds sources nothing on this device names: what versions before deletion
 * released them left behind, and what a closed shared link brought here.
 * Runs at most once a day across tabs and deletes only what
 * {@link release} proves: a closed link's sources at once, anything else after
 * {@link ORPHAN_SOURCE_GRACE_MS}. Never rejects.
 */
export async function sweepOrphanedSources(now = Date.now()): Promise<void> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  try {
    if (!locks) await sweep(now);
    else
      await locks.request(SWEEP_LOCK, { ifAvailable: true }, async (lock) => {
        if (lock) await sweep(now);
      });
  } catch {
    // Left for the next sweep.
  }
}
