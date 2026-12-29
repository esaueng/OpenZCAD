import { MAX_STEP_SOURCE_BYTES } from '@openzcad/persistence';
import {
  documentNodesWithHistory,
  importedSourceReferenceOf,
  referenceImagesWithHistory,
  type ProjectDocument
} from '@openzcad/shared';
import {
  hasSourceBlob,
  sha256Hex,
  scopedTransaction,
  settled,
  putSourceBlobIfAbsent
} from './localProjectStore';
import {
  PREVIEW_GENERATION,
  StalePreviewEstimate,
  type PreviewCharge,
  LOCAL_PROJECT_BLOB_STORE as BLOBS,
  LOCAL_PROJECT_CLAIM_STORE as CLAIMS
} from './localProjectSchema';
import {
  SOURCE_VIEW_LOCK_PREFIX,
  type SourceBlobClaim
} from './sourceBlobClaims';
import { originRoom } from './storageHeadroom';

export interface SharedFile {
  artifactId: string;
  checksum: string;
  name: string;
  logicalBytes: number;
  picture?: boolean;
}

export class SharedStorageError extends Error {
  constructor() {
    super(
      'There is not enough space for this shared model while keeping room for project saves. Close other shared models or free up storage and try again.'
    );
  }
}

/** One entry per content address, including undo/redo endpoints. */
function documentFiles(document: ProjectDocument): SharedFile[] {
  const files = new Map<string, SharedFile>();
  function add(file: SharedFile) {
    const existing = files.get(file.checksum);
    if (
      !Number.isSafeInteger(file.logicalBytes) ||
      file.logicalBytes < 0 ||
      (existing && existing.logicalBytes !== file.logicalBytes)
    )
      throw new Error('The shared source file sizes are inconsistent.');
    if (!existing) files.set(file.checksum, file);
  }
  for (const node of documentNodesWithHistory(document)) {
    if (node.kind !== 'feature') continue;
    const ref = importedSourceReferenceOf(node.data);
    if (!ref) continue;
    const { artifactId, sourceName } = node.data as {
      artifactId: string;
      sourceName: string;
    };
    add({
      artifactId,
      name: sourceName,
      checksum: ref.checksumSha256,
      logicalBytes: ref.logicalBytes
    });
  }
  for (const image of referenceImagesWithHistory(document))
    add({
      artifactId: image.artifactId,
      name: image.name,
      checksum: image.source.checksumSha256,
      logicalBytes: image.source.logicalBytes,
      picture: true
    });
  return [...files.values()];
}

/** Publish a lock-backed claim only after the browser actually granted it. */
async function holdView(claimId: string): Promise<(() => void) | undefined> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks) return;
  return new Promise((resolve) => {
    void locks
      .request(
        SOURCE_VIEW_LOCK_PREFIX + claimId,
        () => new Promise<void>((release) => resolve(release))
      )
      .catch(() => resolve(undefined));
  });
}

/**
 * Keep a preview write from landing between another tab's storage estimate
 * and presence checks. Never hold this lock for a download. The IndexedDB
 * reservation transaction also accounts for other opens without Web Locks.
 */
function withAdmissionLock<T>(action: () => Promise<T>): Promise<T> {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  return locks
    ? locks.request(
        'openzcad-shared-source-admission',
        { mode: 'exclusive' },
        action
      )
    : action();
}

/** Sample before estimate, then validate inside the committing transaction.
 * A concurrent insertion invalidates both admission and per-file estimates,
 * even without Web Locks. Bound contention and fail closed. */
async function measured(
  action: (room: number, generation: string | undefined) => Promise<void>
) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const last = await scopedTransaction('readonly', [CLAIMS], (store) =>
      settled(
        store(CLAIMS).get(PREVIEW_GENERATION) as IDBRequest<
          { generation: string } | undefined
        >
      )
    );
    try {
      await action(await originRoom(), last?.generation);
      return;
    } catch (error) {
      if (!(error instanceof StalePreviewEstimate)) throw error;
    }
  }
  throw new SharedStorageError();
}

interface SharedStore {
  loadSourceBlob(checksum: string): Promise<Uint8Array | null>;
  putSourceBlob(bytes: Uint8Array<ArrayBuffer>): Promise<unknown>;
}

/**
 * Count outstanding downloads across tabs once per checksum. The estimate
 * already includes stored bytes. Independently bound all active preview
 * content to two maximum STEP files, one when estimates are unavailable.
 */
function admit(room: number, pending: number, total: number) {
  const cap = MAX_STEP_SOURCE_BYTES * (Number.isFinite(room) ? 2 : 1);
  if (pending > room || total > cap) throw new SharedStorageError();
}

export async function holdSharedSources(
  document: ProjectDocument,
  pictures = true,
  injected?: SharedStore
) {
  const files = documentFiles(document);
  const missing: SharedFile[] = [];
  const noop = async () => {};
  if (!files.length) return { missing, release: noop, put: noop };
  const wanted = (file: SharedFile) => pictures || !file.picture;
  // The in-memory visitor harness has no device claims or IndexedDB.
  if (injected) {
    let bytes = 0;
    for (const file of files) {
      if (!wanted(file) || (await injected.loadSourceBlob(file.checksum)))
        continue;
      missing.push(file);
      bytes += file.logicalBytes;
    }
    if (missing.length) admit(await originRoom(), bytes, bytes);
    return { missing, release: noop, put: injected.putSourceBlob };
  }
  const claimId = 'view:' + crypto.randomUUID();
  const unlock = await holdView(claimId);
  const cleanup = import('./sourceBlobCleanup').catch(() => null);
  const reserve = () =>
    measured(async (room, generation) => {
      missing.length = 0;

      await scopedTransaction('readwrite', [BLOBS, CLAIMS], async (store) => {
        const claims = store(CLAIMS);
        const last = (await settled(claims.get(PREVIEW_GENERATION))) as
          { generation: string } | undefined;
        if (last?.generation !== generation) throw new StalePreviewEstimate();
        const blobs = store(BLOBS);
        const previews = new Map<string, number>();
        for (const claim of (await settled(claims.getAll())) as (
          SourceBlobClaim | PreviewCharge
        )[]) {
          if ('previewChecksum' in claim) {
            previews.set(claim.previewChecksum, claim.previewBytes);
            continue;
          }
          if (claim.view && claim.previewBytes !== undefined)
            previews.set(claim.checksumSha256, claim.previewBytes);
        }
        for (const file of files) {
          if (!wanted(file) || (await settled(blobs.count(file.checksum))))
            continue;
          missing.push(file);
          const reserved = previews.get(file.checksum);
          if (reserved !== undefined && reserved !== file.logicalBytes)
            throw new SharedStorageError();
          previews.set(file.checksum, file.logicalBytes);
        }
        if (missing.length) {
          let total = 0,
            pending = 0;
          for (const [checksum, bytes] of previews) {
            total += bytes;
            if (!(await settled(blobs.count(checksum)))) pending += bytes;
          }
          admit(room, pending, total);
        }
        const createdAt = new Date().toISOString();
        for (const { checksum } of files) {
          const previewBytes = previews.get(checksum);
          claims.put({
            claimKey: checksum + ':' + claimId,
            checksumSha256: checksum,
            claimId,
            createdAt,
            view: true,
            ...(unlock ? { lockedView: true } : {}),
            ...(previewBytes !== undefined ? { previewBytes } : {})
          } satisfies SourceBlobClaim & { claimKey: string });
        }
      });
    });
  try {
    await withAdmissionLock(reserve).catch(async (error: unknown) => {
      if (!(error instanceof SharedStorageError)) throw error;
      // A tab may have vanished since the last daily sweep. Only retry
      // after proving that an abandoned reservation could be released.
      if (
        !(await cleanup.then((c) => c?.releaseSharedViews()).catch(() => false))
      )
        throw error;
      await withAdmissionLock(reserve);
    });
  } catch (error) {
    unlock?.();
    throw error;
  }
  void cleanup.then((c) => c?.sweepOrphanedSources()).catch(() => undefined);
  let released = false;
  const release = async () => {
    if (released) return;
    released = true;
    unlock?.();
    await cleanup
      .then((c) => c?.releaseSharedViews(claimId))
      .catch(() => undefined);
  };
  const put = async (bytes: Uint8Array<ArrayBuffer>) => {
    await withAdmissionLock(() =>
      measured(async (room, generation) => {
        if (bytes.byteLength > room) {
          // A concurrent importer may already have paid for this source.
          if (await hasSourceBlob(await sha256Hex(bytes))) return;
          throw new SharedStorageError();
        }
        await putSourceBlobIfAbsent(bytes, { view: { claimId, generation } });
      })
    );
  };
  return { missing, release, put };
}
