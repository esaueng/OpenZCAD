import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import {
  addPrimitiveFeature,
  appendRevision,
  createCheckpoint,
  createProjectDocument,
  createSavedRevision,
  importStepBody,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  compareProjectSummaries,
  MAX_LOCAL_CHECKPOINT_DOCUMENTS,
  persistedDocumentBytes,
  toArtifactId,
  toBodyId,
  toProjectId,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deleteLocalProject,
  loadLastSyncedVersion,
  saveLastSyncedVersion,
  deleteSourceBlob,
  deleteSourceBlobIfUnreferenced,
  ensureLocalProjectStorage,
  hasSourceBlob,
  listLocalProjects,
  listLocalSaveStateIds,
  listLocalSaveStateCheckpoints,
  onLocalSaveStatesChanged,
  loadLocalSaveState,
  copyProjectMeasurements,
  loadProjectMeasurements,
  loadProjectThumbnail,
  localDeletionFence,
  saveAccountThumbnail,
  saveProjectMeasurements,
  saveProjectThumbnail,
  ThumbnailWriteCancelledError,
  loadLocalProject,
  putSourceBlobIfAbsent,
  releaseSourceBlobClaim,
  LocalProjectSaveSupersededError,
  LocalProjectWriteFencedError,
  saveLocalProject,
  saveLocalProjectOrganization,
  saveLocalSaveStates,
  listLocalProjectOrganizations,
  listPendingOrganizationMirrors
} from './localProjectStore';

const DATABASE_NAME = 'openzcad-v2';
const DOCUMENT_STORE = 'projects';
const SUMMARY_STORE = 'projectSummaries';
const MEASUREMENT_STORE = 'projectMeasurements';
const CLAIM_STORE = 'sourceBlobClaims';
const PAST_BLOCKED_GRACE_MS = 10_000;

/** The stores this database had before the shelf projections were added. */
const LEGACY_STORES = [
  'projects',
  'projectMeta',
  'projectSync',
  'projectThumbnails'
];

function projectDocument(name: string, id: string): ProjectDocument {
  const document = createProjectDocument(name, toUserId('user-1'));
  return { ...document, projectId: toProjectId(id) };
}

/** A legacy import large enough that putting every document on the shelf path hurts. */
function largeStepImportDocument(name: string, id: string): ProjectDocument {
  const stepText = [
    'ISO-10303-21;\nDATA;\n/*',
    'STEP-PAYLOAD'.repeat(700_000),
    '*/\nENDSEC;\nEND-ISO-10303-21;'
  ].join('');
  const imported = importStepBody(projectDocument(name, id), {
    name: 'Imported assembly',
    artifactId: `artifact_${id}`,
    sourceName: `${id}.step`,
    stepText
  }).document;
  return {
    ...imported,
    derived: { ...imported.derived, updatedAt: '2026-08-06T14:30:00.000Z' }
  };
}

function embeddedStepLength(document: ProjectDocument | null): number {
  const feature = Object.values(document?.nodes ?? {}).find(
    (node) => node.kind === 'feature' && node.featureKind === 'imported-step'
  );
  if (
    !feature ||
    feature.kind !== 'feature' ||
    feature.data.featureKind !== 'imported-step'
  ) {
    return 0;
  }
  return feature.data.stepText?.length ?? 0;
}

const failed = (cause: DOMException | null) =>
  cause ?? new Error('IndexedDB request failed.');

function request<T>(source: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    source.onsuccess = () => resolve(source.result);
    source.onerror = () => reject(failed(source.error));
  });
}

/** Opens the database as it existed at version 5, before this change. */
function openLegacyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE_NAME, 5);
    open.onupgradeneeded = () => {
      for (const name of LEGACY_STORES) {
        open.result.createObjectStore(name, { keyPath: 'projectId' });
      }
      open.result.createObjectStore('sourceBlobs', {
        keyPath: 'checksumSha256'
      });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failed(open.error));
  });
}

/** A tab predating `onversionchange`, used to pin the shared blocked fallback. */
function openBlockingLegacyDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE_NAME, 6);
    open.onupgradeneeded = () => {
      for (const name of [...LEGACY_STORES, SUMMARY_STORE]) {
        open.result.createObjectStore(name, { keyPath: 'projectId' });
      }
      open.result.createObjectStore('sourceBlobs', {
        keyPath: 'checksumSha256'
      });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failed(open.error));
  });
}

/** The shipped version-7 schema, whose live connections close for upgrades. */
function openPreviousDatabase(
  onVersionChange: () => void = () => undefined
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open(DATABASE_NAME, 7);
    open.onupgradeneeded = () => {
      for (const name of [...LEGACY_STORES, SUMMARY_STORE, MEASUREMENT_STORE]) {
        open.result.createObjectStore(name, { keyPath: 'projectId' });
      }
      open.result.createObjectStore('sourceBlobs', {
        keyPath: 'checksumSha256'
      });
    };
    open.onsuccess = () => {
      open.result.onversionchange = () => {
        onVersionChange();
        open.result.close();
      };
      resolve(open.result);
    };
    open.onerror = () => reject(failed(open.error));
  });
}

async function settleEventLoop(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Seeds documents the way a build without the projections store would have. */
async function seedLegacyDocuments(
  documents: ProjectDocument[]
): Promise<void> {
  const database = await openLegacyDatabase();
  const tx = database.transaction(DOCUMENT_STORE, 'readwrite');
  for (const document of documents) {
    tx.objectStore(DOCUMENT_STORE).put(document);
  }
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(failed(tx.error));
  });
  database.close();
}

async function withStore<T>(
  storeName: string,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  const database = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DATABASE_NAME);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(failed(open.error));
  });
  const result = await request(
    action(database.transaction(storeName, mode).objectStore(storeName))
  );
  database.close();
  return result;
}

interface ReadTrace {
  /** Every value-returning read, as `${store}.${method}`. */
  calls: string[];
  /** Most document reads ever open at the same moment. */
  peakConcurrentDocumentReads: number;
  /** Reads that would deserialize a whole document. */
  documentReads(): string[];
  restore(): void;
}

/**
 * Records the reads the store makes, so a test can prove the start-screen path
 * never deserializes a document rather than just asserting on its output.
 */
function traceReads(
  poisonedKey?: string,
  onDocumentRead?: (key: IDBValidKey) => void
): ReadTrace {
  const prototype = IDBObjectStore.prototype;
  const original = {
    get: prototype.get,
    getAll: prototype.getAll,
    getAllKeys: prototype.getAllKeys
  };
  const trace: ReadTrace = {
    calls: [],
    peakConcurrentDocumentReads: 0,
    documentReads: () =>
      trace.calls.filter(
        (call) =>
          call === `${DOCUMENT_STORE}.get` ||
          call === `${DOCUMENT_STORE}.getAll`
      ),
    restore: () => Object.assign(prototype, original)
  };
  let openDocumentReads = 0;

  prototype.get = function (this: IDBObjectStore, key: IDBValidKey) {
    trace.calls.push(`${this.name}.get`);
    if (this.name === DOCUMENT_STORE && key === poisonedKey) {
      throw new Error('simulated unreadable document');
    }
    const source = original.get.call(this, key);
    if (this.name === DOCUMENT_STORE) {
      openDocumentReads += 1;
      trace.peakConcurrentDocumentReads = Math.max(
        trace.peakConcurrentDocumentReads,
        openDocumentReads
      );
      const settle = () => {
        openDocumentReads -= 1;
      };
      source.addEventListener('success', () => {
        settle();
        onDocumentRead?.(key);
      });
      source.addEventListener('error', settle);
    }
    return source;
  };
  prototype.getAll = function (
    this: IDBObjectStore,
    query?: IDBValidKey | IDBKeyRange | null,
    count?: number
  ) {
    trace.calls.push(`${this.name}.getAll`);
    return original.getAll.call(this, query, count);
  };
  prototype.getAllKeys = function (
    this: IDBObjectStore,
    query?: IDBValidKey | IDBKeyRange | null,
    count?: number
  ) {
    trace.calls.push(`${this.name}.getAllKeys`);
    return original.getAllKeys.call(this, query, count);
  };
  return trace;
}

/**
 * Every connection this module opens, and whether it was let go of.
 *
 * The store opens one connection per transaction and closes it when the
 * transaction ends. Nothing in the records shows whether the close happened —
 * the writes land either way — so it is counted here instead. A leak of one
 * IDBDatabase per transaction is one per autosave and one per shelf read, and
 * it stays invisible until some future schema version cannot upgrade past it.
 */
interface ConnectionTrace {
  /** Connections opened and not yet closed. */
  live(): number;
  opened(): number;
  restore(): void;
}

function traceConnections(): ConnectionTrace {
  const factory = Object.getPrototypeOf(globalThis.indexedDB) as IDBFactory;
  const originalOpen = factory.open;
  const databasePrototype = IDBDatabase.prototype;
  const originalClose = databasePrototype.close;
  const open = new Set<IDBDatabase>();
  let opened = 0;

  databasePrototype.close = function (this: IDBDatabase) {
    open.delete(this);
    return originalClose.call(this);
  };
  factory.open = function (
    this: IDBFactory,
    name: string,
    version?: number
  ): IDBOpenDBRequest {
    const request = originalOpen.call(this, name, version);
    request.addEventListener('success', () => {
      opened += 1;
      open.add(request.result);
    });
    return request;
  };

  return {
    live: () => open.size,
    opened: () => opened,
    restore: () => {
      factory.open = originalOpen;
      databasePrototype.close = originalClose;
    }
  };
}

let trace: ReadTrace | null = null;
let connections: ConnectionTrace | null = null;

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

afterEach(() => {
  vi.useRealTimers();
  trace?.restore();
  trace = null;
  connections?.restore();
  connections = null;
});

describe('the source-claim schema upgrade', () => {
  it('notifies and closes a version-7 tab instead of trapping startup', async () => {
    let versionChanges = 0;
    const otherTab = await openPreviousDatabase(() => {
      versionChanges += 1;
    });

    await expect(ensureLocalProjectStorage()).resolves.toBe('ready');

    expect(versionChanges).toBe(1);
    expect(
      await withStore(CLAIM_STORE, 'readonly', (store) => store.getAllKeys())
    ).toEqual([]);
    otherTab.close();
  });

  it('settles every queued caller when an older tab blocks the upgrade', async () => {
    const otherTab = await openBlockingLegacyDatabase();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    const readiness = ensureLocalProjectStorage();
    const listingError = listLocalProjects().then(
      () => null,
      (error: unknown) => error
    );
    await settleEventLoop();
    vi.advanceTimersByTime(PAST_BLOCKED_GRACE_MS);

    expect(await readiness).toBe('blocked');
    expect(await listingError).toMatchObject({
      name: 'LocalStorageBlockedError'
    });

    otherTab.close();
    vi.useRealTimers();
    await settleEventLoop();
    expect(await ensureLocalProjectStorage()).toBe('ready');
    expect(
      await withStore(CLAIM_STORE, 'readonly', (store) => store.getAllKeys())
    ).toEqual([]);
  });
});

describe('reading a source blob for storage', () => {
  const text = 'ISO-10303-21; /* watched while it is read */';

  /**
   * The read is streamed only so the import can report it. The checksum is
   * the store's whole contract, so the streamed path has to agree with the
   * buffered one byte for byte — a mismatch here would file the same bytes
   * under two identities and break every reference to them.
   */
  it('hashes a watched read identically to an unwatched one', async () => {
    const unwatched = await putSourceBlobIfAbsent(new Blob([text]));
    const watched = await putSourceBlobIfAbsent(new Blob([text]), {
      onBytesRead: () => {}
    });
    expect(watched.ref.checksumSha256).toBe(unwatched.ref.checksumSha256);
    expect(watched.ref.logicalBytes).toBe(unwatched.ref.logicalBytes);
  });

  it('reports bytes as they arrive, finishing at the whole file', async () => {
    const reported: [number, number][] = [];
    const stored = await putSourceBlobIfAbsent(new Blob([text]), {
      onBytesRead: (read, total) => reported.push([read, total])
    });
    expect(reported.length).toBeGreaterThan(0);
    expect(reported.at(-1)).toEqual([
      stored.ref.logicalBytes,
      stored.ref.logicalBytes
    ]);
    // Monotonic, and never past the total.
    for (const [read, total] of reported) {
      expect(read).toBeLessThanOrEqual(total);
    }
  });

  /**
   * The plain objects tests use as files, and any engine without `stream()`,
   * must still store. Progress is presentation; the bytes are not.
   */
  it('stores from a source that cannot be streamed', async () => {
    const bytes = new TextEncoder().encode(text);
    const unstreamable = {
      size: bytes.byteLength,
      arrayBuffer: () => Promise.resolve(bytes.buffer.slice(0))
    } as unknown as Blob;
    const stored = await putSourceBlobIfAbsent(unstreamable, {
      onBytesRead: () => {
        throw new Error('nothing to report without a stream');
      }
    });
    expect(stored.ref.checksumSha256).toBe(
      (await putSourceBlobIfAbsent(new Blob([text]))).ref.checksumSha256
    );
  });
});

describe('a cancelled source read', () => {
  const text = 'ISO-10303-21; /* stopped part way */';

  it('writes nothing when cancelled before it starts', async () => {
    // Settle the schema first, so the assertion below reads an empty claim
    // store rather than failing on a database the abort never opened.
    expect(await ensureLocalProjectStorage()).toBe('ready');
    const controller = new AbortController();
    controller.abort();
    await expect(
      putSourceBlobIfAbsent(new Blob([text]), {
        claimId: 'tab-a',
        signal: controller.signal
      })
    ).rejects.toThrow();
    // Neither the bytes nor the claim: the record and the claim are written in
    // one transaction after the whole blob has been read and hashed, so an
    // abort has nothing to undo.
    expect(
      await withStore(CLAIM_STORE, 'readonly', (store) => store.getAllKeys())
    ).toEqual([]);
  });

  it('still stores normally when its signal is never aborted', async () => {
    const controller = new AbortController();
    const stored = await putSourceBlobIfAbsent(new Blob([text]), {
      claimId: 'tab-a',
      signal: controller.signal
    });
    expect(await hasSourceBlob(stored.ref.checksumSha256)).toBe(true);
  });
});

describe('device-wide source blob claims', () => {
  const source = new TextEncoder().encode(
    'ISO-10303-21; /* one file shared across tabs */'
  );

  it('writes every tab claim atomically even when the blob already exists', async () => {
    const first = await putSourceBlobIfAbsent(source, { claimId: 'tab-a' });
    const second = await putSourceBlobIfAbsent(source, { claimId: 'tab-b' });

    expect(first.created).toBe(true);
    expect(second.created).toBe(false);
    expect(
      await withStore(CLAIM_STORE, 'readonly', (store) => store.getAllKeys())
    ).toEqual([
      `${first.ref.checksumSha256}:tab-a`,
      `${first.ref.checksumSha256}:tab-b`
    ]);
  });

  it('keeps bytes while another tab has a live claim', async () => {
    const stored = await putSourceBlobIfAbsent(source, { claimId: 'tab-a' });
    await putSourceBlobIfAbsent(source, { claimId: 'tab-b' });

    await expect(
      deleteSourceBlobIfUnreferenced({
        checksumSha256: stored.ref.checksumSha256,
        claimId: 'tab-a'
      })
    ).resolves.toBe(false);
    expect(await hasSourceBlob(stored.ref.checksumSha256)).toBe(true);

    await releaseSourceBlobClaim(stored.ref.checksumSha256, 'tab-b');
    await expect(
      deleteSourceBlobIfUnreferenced({
        checksumSha256: stored.ref.checksumSha256,
        claimId: 'tab-a'
      })
    ).resolves.toBe(true);
    expect(await hasSourceBlob(stored.ref.checksumSha256)).toBe(false);
  });

  it('keeps bytes referenced by any saved project, not only the open tab', async () => {
    const stored = await putSourceBlobIfAbsent(source, { claimId: 'tab-a' });
    const imported = importStepBody(projectDocument('Other tab', 'proj-b'), {
      name: 'Shared frame',
      artifactId: 'artifact_local_shared',
      sourceName: 'frame.step',
      stepSourceRef: stored.ref
    }).document;
    await saveLocalProject(imported);

    await expect(
      deleteSourceBlobIfUnreferenced({
        checksumSha256: stored.ref.checksumSha256,
        claimId: 'tab-a'
      })
    ).resolves.toBe(false);
    expect(await hasSourceBlob(stored.ref.checksumSha256)).toBe(true);

    await releaseSourceBlobClaim(stored.ref.checksumSha256, 'tab-a');
    await deleteLocalProject(imported.projectId);
    await expect(
      deleteSourceBlobIfUnreferenced({
        checksumSha256: stored.ref.checksumSha256
      })
    ).resolves.toBe(true);
  });

  it('sweeps a lapsed claim before reclaiming genuinely abandoned bytes', async () => {
    const stored = await putSourceBlobIfAbsent(source, {
      claimId: 'closed-tab'
    });
    const afterClaimLapses = Date.now() + 25 * 60 * 60 * 1000;

    await expect(
      deleteSourceBlobIfUnreferenced({
        checksumSha256: stored.ref.checksumSha256,
        now: afterClaimLapses
      })
    ).resolves.toBe(true);
    expect(await hasSourceBlob(stored.ref.checksumSha256)).toBe(false);
    expect(
      await withStore(CLAIM_STORE, 'readonly', (store) => store.getAllKeys())
    ).toEqual([]);
  });
});

/**
 * Two claims the code makes about its transactions that the records left behind
 * cannot show: a failed one is rolled back rather than half applied, and every
 * one of them gives its connection back.
 */
describe('what a transaction leaves behind', () => {
  /**
   * A document `summarizeProjectDocument` cannot project. `saveLocalProject`
   * issues the document write FIRST and then derives the projection, so this
   * throws out of the action with a write already in the transaction — the one
   * failure shape IndexedDB does not abort on by itself, since no request
   * errored.
   */
  function unsummarizable(name: string, id: string): ProjectDocument {
    const document = projectDocument(name, id);
    return { ...document, checkpoints: undefined as unknown as [] };
  }

  it('rolls back the writes of a transaction that could not finish', async () => {
    // Without the abort, the document write commits on behalf of a save that
    // failed: the stored document is replaced by one the shelf cannot project,
    // while the projection still describes the version that is no longer there.
    // That disagreement is exactly what putting the two in one transaction is
    // for, and it is invisible on the successful path.
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));

    await expect(
      saveLocalProject(unsummarizable('Renamed', 'proj-a'))
    ).rejects.toThrow();

    expect((await loadLocalProject('proj-a'))?.name).toBe('Bracket');
    expect((await listLocalProjects()).map((project) => project.name)).toEqual([
      'Bracket'
    ]);
  });

  it('writes nothing once the fence says this tab no longer holds the project', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    let held = true;
    const checked = vi.fn(() => held);
    // The fence is asked where the transaction exists, not when the save
    // was called: a takeover while the database opened is still caught.
    const saving = saveLocalProject(projectDocument('Renamed', 'proj-a'), {
      fence: checked
    });
    held = false;

    await expect(saving).rejects.toBeInstanceOf(LocalProjectWriteFencedError);
    expect(checked).toHaveBeenCalled();
    expect((await loadLocalProject('proj-a'))?.name).toBe('Bracket');
  });

  it('gives every connection back, on the paths that fail as well', async () => {
    connections = traceConnections();

    expect(await ensureLocalProjectStorage()).toBe('ready');
    const stored = await putSourceBlobIfAbsent(
      new TextEncoder().encode('ISO-10303-21; /* accounted for */')
    );
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    await listLocalProjects();
    await loadLocalProject('proj-a');
    await deleteSourceBlob(stored.ref.checksumSha256);
    await expect(
      saveLocalProject(unsummarizable('Renamed', 'proj-a'))
    ).rejects.toThrow();

    // One per transaction, which is the design; none of them still held, which
    // is the property. A leak here is one connection per autosave and one per
    // shelf read, growing for the life of the tab.
    expect(connections.opened()).toBeGreaterThan(5);
    expect(connections.live()).toBe(0);
  });
});

describe('listLocalProjects', () => {
  it('builds the shelf without reading a single document', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    await saveLocalProject(projectDocument('Housing', 'proj-b'));

    trace = traceReads();
    const projects = await listLocalProjects();

    expect(trace.documentReads()).toEqual([]);
    // Shelf order puts the newer save first; this test is about reads.
    expect(projects.map((project) => project.name).sort()).toEqual([
      'Bracket',
      'Housing'
    ]);
  });

  it('reports the same fields the documents carry', async () => {
    const document = projectDocument('Bracket', 'proj-a');
    await saveLocalProject(document);

    const [project] = await listLocalProjects();

    expect(project).toMatchObject({
      projectId: 'proj-a',
      name: 'Bracket',
      lastRevisionId: document.revisions.at(-1)?.revisionId,
      updatedAt: document.derived.updatedAt,
      revisionCount: document.checkpoints.length,
      documentVersion: document.version,
      // Measured as the account measures it: without the derived meshes.
      documentBytes: persistedDocumentBytes(withoutDerivedProjection(document))
    });
  });

  it('follows the document when it is saved again', async () => {
    const first = projectDocument('Bracket', 'proj-a');
    await saveLocalProject(first);
    await saveLocalProject({
      ...first,
      name: 'Bracket v2',
      version: 7,
      derived: { ...first.derived, updatedAt: '2026-08-06T12:00:00.000Z' }
    });

    const [project] = await listLocalProjects();

    expect(project).toMatchObject({
      name: 'Bracket v2',
      documentVersion: 7,
      updatedAt: '2026-08-06T12:00:00.000Z'
    });
  });

  it('keeps device shelf state out of the stored projection', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    await saveLocalProjectOrganization('proj-a', {
      status: 'archived',
      pinned: true,
      sortOrder: 3
    });

    const stored = await withStore(
      SUMMARY_STORE,
      'readonly',
      (store) =>
        store.get('proj-a') as IDBRequest<Record<string, unknown> | undefined>
    );
    const [project] = await listLocalProjects();

    expect(stored).not.toHaveProperty('organization');
    expect(project?.organization).toEqual({
      status: 'archived',
      pinned: true,
      sortOrder: 3
    });
  });

  it('tracks which shelf changes have not reached the account', async () => {
    await saveLocalProjectOrganization(
      'proj-a',
      { status: 'deleted', pinned: false, sortOrder: 1 },
      { mirrorPending: true }
    );
    await saveLocalProjectOrganization('proj-b', {
      status: 'archived',
      pinned: true,
      sortOrder: 2
    });

    expect([...(await listPendingOrganizationMirrors())]).toEqual(['proj-a']);
    // The flag is bookkeeping, not shelf state: readers never see it.
    expect((await listLocalProjectOrganizations()).get('proj-a')).toEqual({
      status: 'deleted',
      pinned: false,
      sortOrder: 1
    });

    await saveLocalProjectOrganization('proj-a', {
      status: 'deleted',
      pinned: false,
      sortOrder: 1
    });

    expect((await listPendingOrganizationMirrors()).size).toBe(0);
  });

  it('lists cards in the saved shelf order, not storage key order', async () => {
    // Startup paints this list before the account listing arrives. Key order
    // here is a, b, c; the shelf order the merged list later settles on is the
    // pinned part, then ascending sortOrder. Anything else reshuffles on reload.
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    await saveLocalProject(projectDocument('Housing', 'proj-b'));
    await saveLocalProject(projectDocument('Lid', 'proj-c'));
    await saveLocalProjectOrganization('proj-a', {
      status: 'active',
      pinned: false,
      sortOrder: 2
    });
    await saveLocalProjectOrganization('proj-b', {
      status: 'active',
      pinned: true,
      sortOrder: 5
    });
    await saveLocalProjectOrganization('proj-c', {
      status: 'active',
      pinned: false,
      sortOrder: 1
    });

    const projects = await listLocalProjects();

    expect(projects.map((project) => project.name)).toEqual([
      'Housing',
      'Lid',
      'Bracket'
    ]);
    expect(projects).toEqual([...projects].sort(compareProjectSummaries));
  });

  it('leaves organization undefined when the device has never organised it', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));

    const [project] = await listLocalProjects();

    expect(project?.organization).toBeUndefined();
  });
});

describe('backfilling projections for documents saved before this store', () => {
  it('reads the legacy documents one at a time and never in bulk', async () => {
    await seedLegacyDocuments([
      projectDocument('Bracket', 'proj-a'),
      projectDocument('Housing', 'proj-b'),
      projectDocument('Plate', 'proj-c')
    ]);

    trace = traceReads();
    const projects = await listLocalProjects();

    // Order-independent: the subject is how the documents are read, and the
    // shelf sorts these three backfilled cards on keys they tie on, so their
    // order is not this test's to pin.
    expect(projects.map((project) => project.name).sort()).toEqual([
      'Bracket',
      'Housing',
      'Plate'
    ]);
    expect(trace.calls).not.toContain(`${DOCUMENT_STORE}.getAll`);
    expect(trace.documentReads()).toHaveLength(3);
    expect(trace.peakConcurrentDocumentReads).toBe(1);
  });

  it('does not read the documents again on the next refresh', async () => {
    await seedLegacyDocuments([
      projectDocument('Bracket', 'proj-a'),
      projectDocument('Housing', 'proj-b')
    ]);
    await listLocalProjects();

    trace = traceReads();
    const projects = await listLocalProjects();

    expect(trace.documentReads()).toEqual([]);
    expect(projects).toHaveLength(2);
  });

  it('preserves a large embedded STEP project and keeps it off later shelf reads', async () => {
    const imported = largeStepImportDocument('Imported turbine', 'proj-step');
    const stepLength = embeddedStepLength(imported);
    await seedLegacyDocuments([
      imported,
      projectDocument('Small bracket', 'proj-small')
    ]);

    trace = traceReads();
    const firstShelf = await listLocalProjects();

    expect(firstShelf).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId: 'proj-step',
          name: 'Imported turbine',
          updatedAt: '2026-08-06T14:30:00.000Z'
        })
      ])
    );
    expect(trace.calls).not.toContain(`${DOCUMENT_STORE}.getAll`);
    expect(trace.peakConcurrentDocumentReads).toBe(1);

    trace.restore();
    const restored = await loadLocalProject('proj-step');
    expect(stepLength).toBeGreaterThan(8 * 1024 * 1024);
    expect(embeddedStepLength(restored)).toBe(stepLength);

    trace = traceReads();
    const warmShelf = await listLocalProjects();
    expect(warmShelf).toHaveLength(2);
    expect(trace.documentReads()).toEqual([]);
  });

  it('cannot replace a newer cross-tab save with a stale backfill summary', async () => {
    const original = projectDocument('Bracket', 'proj-a');
    const updated = {
      ...original,
      name: 'Bracket renamed elsewhere',
      version: original.version + 1,
      derived: { ...original.derived, updatedAt: '2026-08-06T15:00:00.000Z' }
    };
    await seedLegacyDocuments([original]);

    let concurrentSave: Promise<void> | undefined;
    trace = traceReads(undefined, (key) => {
      if (key === 'proj-a' && !concurrentSave) {
        concurrentSave = saveLocalProject(updated);
      }
    });
    await listLocalProjects();
    await concurrentSave;
    trace.restore();
    trace = null;

    expect(await listLocalProjects()).toEqual([
      expect.objectContaining({
        name: 'Bracket renamed elsewhere',
        documentVersion: updated.version,
        updatedAt: '2026-08-06T15:00:00.000Z'
      })
    ]);
  });

  it('skips a document it cannot read instead of emptying the shelf', async () => {
    await seedLegacyDocuments([
      projectDocument('Bracket', 'proj-a'),
      projectDocument('Housing', 'proj-b')
    ]);

    trace = traceReads('proj-a');
    const projects = await listLocalProjects();

    expect(projects.map((project) => project.name)).toEqual(['Housing']);
  });

  it('retries a document that failed to backfill', async () => {
    // Equal timestamps: createProjectDocument stamps the clock, so a tick
    // between the two would sort Housing first instead of the projectId tie-break.
    const updatedAt = '2026-08-06T14:30:00.000Z';
    await seedLegacyDocuments(
      [
        projectDocument('Bracket', 'proj-a'),
        projectDocument('Housing', 'proj-b')
      ].map((document) => ({
        ...document,
        derived: { ...document.derived, updatedAt }
      }))
    );
    const failing = traceReads('proj-a');
    await listLocalProjects();
    failing.restore();

    const projects = await listLocalProjects();

    expect(projects.map((project) => project.name)).toEqual([
      'Bracket',
      'Housing'
    ]);
  });
});

describe('deleteLocalProject', () => {
  it('destroys the projection with the document', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    await saveLocalProject(projectDocument('Housing', 'proj-b'));

    await deleteLocalProject('proj-a');

    const remaining = await withStore(SUMMARY_STORE, 'readonly', (store) =>
      store.getAllKeys()
    );
    expect(remaining).toEqual(['proj-b']);
    expect((await listLocalProjects()).map((project) => project.name)).toEqual([
      'Housing'
    ]);
  });

  it('deletes a project still at the version expected', async () => {
    const project = projectDocument('Bracket', 'proj-a');
    await saveLocalProject(project);
    await saveLastSyncedVersion('proj-a', project.version);

    expect(await deleteLocalProject('proj-a', project)).toBe(true);

    expect(await loadLocalProject('proj-a')).toBeNull();
    expect(await loadLastSyncedVersion('proj-a')).toBeNull();
    expect(await listLocalProjects()).toEqual([]);
  });

  it('keeps all of a project another tab saved since the version was read (#3159)', async () => {
    const project = projectDocument('Bracket', 'proj-a');
    await saveLocalProject(project);
    await saveLastSyncedVersion('proj-a', project.version);
    const edited = { ...project, name: 'Edited', version: project.version + 1 };

    // The other tab's save is queued just ahead of the deletion's own
    // transaction, after anything a caller could have read. Only a check
    // inside that transaction sees it.
    const open = IDBDatabase.prototype.transaction;
    const writes: string[][] = [];
    const spy = vi
      .spyOn(IDBDatabase.prototype, 'transaction')
      .mockImplementation(function (this: IDBDatabase, stores, mode, options) {
        if (mode === 'readwrite') {
          if (writes.length === 0) {
            const other = open.call(this, [DOCUMENT_STORE], 'readwrite');
            other.objectStore(DOCUMENT_STORE).put(edited);
          }
          writes.push([...stores]);
        }
        return open.call(this, stores, mode, options);
      });
    let deleted: boolean;
    try {
      deleted = await deleteLocalProject('proj-a', project);
    } finally {
      spy.mockRestore();
    }

    expect(deleted).toBe(false);
    // One transaction, which both checked and would have deleted.
    expect(writes).toHaveLength(1);
    expect(writes[0]).toContain(DOCUMENT_STORE);
    expect((await loadLocalProject('proj-a'))?.name).toBe('Edited');
    expect(await loadLastSyncedVersion('proj-a')).toBe(project.version);
    expect(await listLocalProjects()).toHaveLength(1);
  });

  it('keeps a project another tab named a save of, which keeps its version (#3159)', async () => {
    const project = projectDocument('Bracket', 'proj-a');
    const named = createSavedRevision(project, 'Keep this');
    expect(named.version).toBe(project.version);
    await saveLocalProject(named);

    expect(await deleteLocalProject('proj-a', project)).toBe(false);

    expect((await loadLocalProject('proj-a'))?.checkpoints).toHaveLength(
      named.checkpoints.length
    );
    expect(await deleteLocalProject('proj-a', named)).toBe(true);
  });

  it('deletes any version when none is expected', async () => {
    const project = projectDocument('Bracket', 'proj-a');
    await saveLocalProject({ ...project, version: project.version + 5 });
    expect(await deleteLocalProject('proj-a')).toBe(true);
    expect(await loadLocalProject('proj-a')).toBeNull();
  });

  it('ignores a projection whose document is gone', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));
    await withStore(DOCUMENT_STORE, 'readwrite', (store) =>
      store.delete('proj-a')
    );

    expect(await listLocalProjects()).toEqual([]);
  });
});

describe('project measurements', () => {
  const projectId = 'project_measured';

  function record(count: number) {
    return {
      projectId,
      version: 1,
      updatedAt: '2026-08-07T00:00:00Z',
      display: {
        unit: 'mm' as const,
        precision: 2,
        radialDisplay: 'diameter' as const
      },
      measurements: Array.from({ length: count }, (_, index) => ({
        id: `edge:${index}`,
        kind: 'edge-length' as const,
        label: `Edge ${index}`,
        targets: [],
        result: { value: index + 1, dimension: 'length' as const },
        quality: 'exact-kernel' as const,
        status: 'current' as const,
        sourceRevision: 1,
        sourceUnit: 'mm' as const,
        visible: true
      }))
    };
  }

  it('round-trips a record through its own store', async () => {
    await saveProjectMeasurements(record(2));
    const loaded = await loadProjectMeasurements(projectId);
    expect(loaded?.measurements).toHaveLength(2);
    expect(loaded?.display.unit).toBe('mm');
  });

  it('answers null for a project that has never been measured', async () => {
    expect(await loadProjectMeasurements('project_never')).toBeNull();
  });

  it('refuses an unreadable record without calling it missing', async () => {
    const future = { ...record(2), version: 2, futureField: 'keep me' };
    expect(await ensureLocalProjectStorage()).toBe('ready');
    await withStore(MEASUREMENT_STORE, 'readwrite', (store) =>
      store.put(future)
    );

    await expect(loadProjectMeasurements(projectId)).rejects.toThrow(
      /unsupported or malformed/
    );
    expect(
      await withStore<Record<string, unknown>>(
        MEASUREMENT_STORE,
        'readonly',
        (store) => store.get(projectId) as IDBRequest<Record<string, unknown>>
      )
    ).toEqual(future);
  });

  it('copies every kept row to a duplicate, under its id (#2363)', async () => {
    const source = {
      ...record(3),
      display: {
        unit: 'mm' as const,
        precision: 6,
        radialDisplay: 'radius' as const
      }
    };
    source.measurements[1] = {
      ...source.measurements[1]!,
      status: 'unresolved' as const,
      reason: 'not-found',
      checkedRevision: 4
    } as unknown as (typeof source.measurements)[number];
    await saveProjectMeasurements(source);

    expect(
      await copyProjectMeasurements(
        projectId,
        'project_copy',
        '2026-11-28T00:00:00.000Z'
      )
    ).toBe(true);
    const copied = await loadProjectMeasurements('project_copy');
    expect(copied).toEqual({
      ...source,
      projectId: 'project_copy',
      updatedAt: '2026-11-28T00:00:00.000Z'
    });
    // The source keeps its own.
    expect(await loadProjectMeasurements(projectId)).toEqual(source);
    // Nothing to copy is not a failure, and writes nothing.
    expect(
      await copyProjectMeasurements('project_never', 'project_copy_2')
    ).toBe(false);
    expect(await loadProjectMeasurements('project_copy_2')).toBeNull();
  });

  it('copies a record this build cannot read without dropping it', async () => {
    const future = { ...record(2), version: 2, futureField: 'keep me' };
    expect(await ensureLocalProjectStorage()).toBe('ready');
    await withStore(MEASUREMENT_STORE, 'readwrite', (store) =>
      store.put(future)
    );
    await copyProjectMeasurements(
      projectId,
      'project_future_copy',
      '2026-11-28T00:00:00.000Z'
    );
    expect(
      await withStore<Record<string, unknown>>(
        MEASUREMENT_STORE,
        'readonly',
        (store) =>
          store.get('project_future_copy') as IDBRequest<
            Record<string, unknown>
          >
      )
    ).toEqual({
      ...future,
      projectId: 'project_future_copy',
      updatedAt: '2026-11-28T00:00:00.000Z'
    });
  });

  it('replaces rather than appending on a second write', async () => {
    await saveProjectMeasurements(record(3));
    await saveProjectMeasurements(record(1));
    expect(
      (await loadProjectMeasurements(projectId))?.measurements
    ).toHaveLength(1);
  });

  it('never goes back to an older list, whoever writes last', async () => {
    const at = (day: number, count: number) => ({
      ...record(count),
      updatedAt: `2026-08-0${day}T00:00:00.000Z`
    });
    const display = (value: ReturnType<typeof at>) => ({
      ...value,
      display: { ...value.display, precision: 4 }
    });
    const attempt = async (
      held: ReturnType<typeof at> | null,
      value: ReturnType<typeof at>,
      known?: ReturnType<typeof at>
    ) => {
      await deleteLocalProject(projectId);
      if (held) await saveProjectMeasurements(held);
      const written = await saveProjectMeasurements(value, known);
      expect(await loadProjectMeasurements(projectId)).toEqual(
        written ? value : held
      );
      return written;
    };
    expect(await attempt(null, at(5, 0), at(5, 0))).toBe(true);
    // A display change over its own list, an older one, and other ones.
    const shown = at(5, 0);
    expect(await attempt(at(5, 0), display(shown), shown)).toBe(true);
    expect(await attempt(at(4, 1), display(shown), shown)).toBe(true);
    expect(await attempt(at(5, 1), display(shown), shown)).toBe(false);
    expect(await attempt(at(6, 1), display(shown), shown)).toBe(false);
    expect(await attempt(at(6, 0), display(shown), shown)).toBe(false);
    // An answer of the account, over the list it was compared with or not.
    expect(await attempt(at(5, 1), at(5, 0), at(5, 1))).toBe(true);
    expect(await attempt(at(6, 1), at(5, 2), at(6, 1))).toBe(true);
    expect(await attempt(at(6, 1), at(5, 2), at(4, 0))).toBe(false);
    // A list edited in a tab: the later edit stays, whichever lands last.
    expect(await attempt(at(5, 1), at(6, 0))).toBe(true);
    expect(await attempt(at(5, 1), at(5, 0))).toBe(true);
    expect(await attempt(at(6, 0), at(5, 1))).toBe(false);
  });

  it('dates an edit after a stored list dated ahead of the clock', async () => {
    const ahead = { ...record(2), updatedAt: '2999-01-01T00:00:00.000Z' };
    await saveProjectMeasurements(ahead);
    expect(await saveProjectMeasurements(record(0))).toBe(false);
    expect(await loadProjectMeasurements(projectId)).toEqual({
      ...record(0),
      updatedAt: '2999-01-01T00:00:00.001Z'
    });
  });

  it('is deleted with its project', async () => {
    // The orphan hazard, and it is not merely untidy: `adoptProjectDocument`
    // reuses a project id, so a record left behind would surface under a
    // DIFFERENT project that later claimed the same id — someone else's
    // measurements appearing on your part.
    let document = createProjectDocument('Measured', toUserId('user_m'));
    document = { ...document, projectId: toProjectId(projectId) };
    await saveLocalProject(document);
    await saveProjectMeasurements(record(2));
    expect(await loadProjectMeasurements(projectId)).not.toBeNull();

    await deleteLocalProject(projectId);
    expect(await loadProjectMeasurements(projectId)).toBeNull();
  });
});

describe('save states on the device', () => {
  it('announces only committed snapshots and projects their checkpoint metadata', async () => {
    const saved = createCheckpoint(
      projectDocument('Private', 'proj-a'),
      'Device milestone'
    );
    const announced = vi.fn();
    const stop = onLocalSaveStatesChanged(announced);
    const stopBrokenObserver = onLocalSaveStatesChanged(() => {
      throw new Error('Observer failed.');
    });
    try {
      const invalid = {
        ...saved,
        checkpoints: null
      } as unknown as ProjectDocument;
      await expect(saveLocalSaveStates([saved, invalid])).rejects.toThrow();
      expect(announced).not.toHaveBeenCalled();
      expect(await listLocalSaveStateCheckpoints('proj-a')).toEqual([]);
      await expect(saveLocalSaveStates([saved])).resolves.toBeUndefined();
      expect(announced).toHaveBeenCalledExactlyOnceWith('proj-a');
      expect(await listLocalSaveStateCheckpoints('proj-a')).toEqual([
        saved.checkpoints.at(-1)
      ]);
      expect(await loadLocalProject('proj-a')).toBeNull();
      expect(
        (
          await loadLocalSaveState(
            'proj-a',
            saved.checkpoints.at(-1)!.checkpointId
          )
        )?.nodes
      ).toEqual(saved.nodes);
      expect(await listLocalSaveStateCheckpoints('other-project')).toEqual([]);
    } finally {
      stop();
      stopBrokenObserver();
    }
  });

  /** A document sitting exactly on a save point, as an explicit save leaves it. */
  function savedDocument(
    name: string,
    id: string,
    reason: string
  ): ProjectDocument {
    return createCheckpoint(projectDocument(name, id), reason);
  }

  it('stores earlier save states without making any of them current', async () => {
    const first = savedDocument('Bracket', 'proj-a', 'Rev A');
    const boxed = appendRevision(
      addPrimitiveFeature(first, {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, depth: 10, height: 10 }
      }),
      'Added box'
    );
    const second = createCheckpoint(boxed, 'Rev B');
    // A seeded demo arrives with every checkpoint's document at once; only
    // the last one is saved as the project.
    await saveLocalSaveStates([first, second, boxed]);
    await saveLocalProject(second);

    expect(await listLocalSaveStateIds('proj-a')).toEqual(
      new Set([
        first.checkpoints.at(-1)!.checkpointId,
        second.checkpoints.at(-1)!.checkpointId
      ])
    );
    const restored = await loadLocalSaveState(
      'proj-a',
      first.checkpoints.at(-1)!.checkpointId
    );
    expect(restored?.featureOrder).toEqual([]);
    expect((await loadLocalProject('proj-a'))?.featureOrder).toHaveLength(1);
  });

  it('keeps the model of each save, and gives it back', async () => {
    const first = savedDocument('Bracket', 'proj-a', 'First save');
    await saveLocalProject(first);
    const boxed = appendRevision(
      addPrimitiveFeature(first, {
        name: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 10, depth: 10, height: 10 }
      }),
      'Added box'
    );
    const second = createCheckpoint(boxed, 'Second save');
    await saveLocalProject(second);

    const restored = await loadLocalSaveState(
      'proj-a',
      first.checkpoints.at(-1)!.checkpointId
    );
    // The first save's model, not the current one — that is the whole point.
    expect(restored?.featureOrder).toEqual([]);
    expect(second.featureOrder).toHaveLength(1);
    expect(await listLocalSaveStateIds('proj-a')).toEqual(
      new Set([
        first.checkpoints.at(-1)!.checkpointId,
        second.checkpoints.at(-1)!.checkpointId
      ])
    );
  });

  it('stores nothing extra for an autosave between saves', async () => {
    const saved = savedDocument('Bracket', 'proj-a', 'First save');
    await saveLocalProject(saved);
    // An ordinary edit: same checkpoint list, a version further on. Writing a
    // snapshot body here would mean one per 450ms of modelling.
    const edited = appendRevision(
      addPrimitiveFeature(saved, {
        name: 'Sphere',
        primitiveKind: 'sphere',
        dimensions: { radius: 3 }
      }),
      'Added sphere'
    );
    await saveLocalProject(edited);

    expect(await listLocalSaveStateIds('proj-a')).toEqual(
      new Set([saved.checkpoints.at(-1)!.checkpointId])
    );
  });

  it('does not keep the meshes, which the kernel rebuilds anyway', async () => {
    const saved = createCheckpoint(
      {
        ...projectDocument('Bracket', 'proj-a'),
        derived: {
          bodyRepresentations: {
            [toBodyId('body_1')]: { bodyId: toBodyId('body_1') }
          },
          exportableBodyIds: [toBodyId('body_1')],
          warnings: ['kept'],
          updatedAt: '2026-08-06T14:30:00.000Z'
        } as unknown as ProjectDocument['derived']
      },
      'First save'
    );
    await saveLocalProject(saved);

    const restored = await loadLocalSaveState(
      'proj-a',
      saved.checkpoints.at(-1)!.checkpointId
    );
    expect(restored?.derived.bodyRepresentations).toEqual({});
    expect(restored?.derived.exportableBodyIds).toEqual([]);
    // Conclusions about the document survive; geometry does not.
    expect(restored?.derived.warnings).toEqual(['kept']);
  });

  it('upgrades version-11 save states and lists metadata using keys without reading snapshot values', async () => {
    const saved = savedDocument(
      'Legacy checkpoint',
      'proj-a',
      'Before upgrade'
    );
    const checkpoint = saved.checkpoints.at(-1)!;
    const open = indexedDB.open(DATABASE_NAME, 11);
    open.onupgradeneeded = () => {
      const states = open.result.createObjectStore(
        'projectCheckpointDocuments',
        {
          keyPath: ['projectId', 'checkpointId']
        }
      );
      states.createIndex('byProjectDocumentVersion', [
        'projectId',
        'documentVersion'
      ]);
    };
    const legacy = await request(open);
    const tx = legacy.transaction('projectCheckpointDocuments', 'readwrite');
    tx.objectStore('projectCheckpointDocuments').put({
      projectId: saved.projectId,
      ...checkpoint,
      document: saved
    });
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(failed(tx.error));
    });
    legacy.close();
    const bodyCursor = vi
      .spyOn(IDBIndex.prototype, 'openCursor')
      .mockImplementation(() => {
        throw new Error(
          'History listing must not materialize snapshot bodies.'
        );
      });
    try {
      expect(await listLocalSaveStateCheckpoints(saved.projectId)).toEqual([
        checkpoint
      ]);
    } finally {
      bodyCursor.mockRestore();
    }
    expect(
      await loadLocalSaveState(saved.projectId, checkpoint.checkpointId)
    ).toEqual(saved);
  });

  it('keeps the newest saves and drops the oldest past the bound', async () => {
    let document = projectDocument('Busy', 'proj-a');
    const reasons: string[] = [];
    for (let save = 0; save < MAX_LOCAL_CHECKPOINT_DOCUMENTS + 4; save += 1) {
      const reason = `Save ${save}`;
      reasons.push(reason);
      document = createCheckpoint(
        appendRevision(document, `Edit ${save}`),
        reason
      );
      await saveLocalProject(document);
    }

    const stored = await listLocalSaveStateIds('proj-a');
    expect(stored.size).toBe(MAX_LOCAL_CHECKPOINT_DOCUMENTS);
    const metadata = await listLocalSaveStateCheckpoints('proj-a');
    expect(metadata).toHaveLength(MAX_LOCAL_CHECKPOINT_DOCUMENTS);
    expect(new Set(metadata.map((point) => point.checkpointId))).toEqual(
      stored
    );
    expect(metadata.every((point) => !('document' in point))).toBe(true);
    const kept = document.checkpoints.filter((checkpoint) =>
      stored.has(checkpoint.checkpointId)
    );
    // Exactly the tail: history is most useful nearest the present, and the
    // account keeps a longer run of it for the rest.
    expect(kept.map((checkpoint) => checkpoint.reason)).toEqual(
      reasons.slice(-MAX_LOCAL_CHECKPOINT_DOCUMENTS)
    );
  });

  it.each(['fresh', 'version 12'] as const)(
    'retains the newest same-version private saves in %s storage',
    async (initialSchema) => {
      vi.useFakeTimers({ toFake: ['Date'] });
      let legacy: IDBDatabase | null = null;
      try {
        vi.setSystemTime(new Date('2026-10-15T00:00:00Z'));
        if (initialSchema === 'version 12') {
          const open = indexedDB.open(DATABASE_NAME, 12);
          open.onupgradeneeded = () => {
            const states = open.result.createObjectStore(
              'projectCheckpointDocuments',
              {
                keyPath: ['projectId', 'checkpointId']
              }
            );
            states.createIndex('byProjectDocumentVersion', [
              'projectId',
              'documentVersion'
            ]);
            states.createIndex('byProjectCheckpointMetadata', [
              'projectId',
              'documentVersion',
              'checkpointId',
              'revisionId',
              'createdAt',
              'reason'
            ]);
          };
          legacy = await request(open);
        }
        const current = projectDocument(
          'Unchanged shared model',
          'proj-private-retention'
        );
        const ids: string[] = [];
        for (
          let index = 0;
          index < MAX_LOCAL_CHECKPOINT_DOCUMENTS + 4;
          index += 1
        ) {
          vi.setSystemTime(new Date(Date.UTC(2026, 9, 15, 0, 0, index)));
          const saved = createCheckpoint(
            appendRevision(current, `Private ${index}`),
            `Private ${index}`
          );
          const point = saved.checkpoints.at(-1)!;
          // Newer keys sort first: UUID order must never decide which save wins.
          point.checkpointId = `checkpoint_${String(10000 - index).padStart(6, '0')}`;
          ids.push(point.checkpointId);
          if (legacy && index < MAX_LOCAL_CHECKPOINT_DOCUMENTS) {
            const tx = legacy.transaction(
              'projectCheckpointDocuments',
              'readwrite'
            );
            tx.objectStore('projectCheckpointDocuments').put({
              projectId: saved.projectId,
              ...point,
              document: saved
            });
            await new Promise<void>((resolve, reject) => {
              tx.oncomplete = () => resolve();
              tx.onabort = () => reject(failed(tx.error));
            });
          } else {
            legacy?.close();
            legacy = null;
            await saveLocalSaveStates([saved]);
          }
        }
        expect(await listLocalSaveStateIds(current.projectId)).toEqual(
          new Set(ids.slice(-MAX_LOCAL_CHECKPOINT_DOCUMENTS))
        );
      } finally {
        legacy?.close();
        vi.useRealTimers();
      }
    }
  );

  it('reports a save this device never had, rather than inventing one', async () => {
    await saveLocalProject(projectDocument('Bracket', 'proj-a'));

    expect(
      await loadLocalSaveState('proj-a', 'checkpoint_elsewhere')
    ).toBeNull();
  });

  it('takes a project’s save states with the project when it is deleted', async () => {
    const saved = savedDocument('Bracket', 'proj-a', 'First save');
    await saveLocalProject(saved);
    await deleteLocalProject('proj-a');

    // Project ids are reused by adoption, so a survivor would surface as some
    // other project's history.
    expect(await listLocalSaveStateIds('proj-a')).toEqual(new Set());
  });

  it('keeps one project’s save states out of another’s', async () => {
    const bracket = savedDocument('Bracket', 'proj-a', 'Bracket save');
    const flange = savedDocument('Flange', 'proj-b', 'Flange save');
    await saveLocalProject(bracket);
    await saveLocalProject(flange);
    await deleteLocalProject('proj-a');

    expect(await listLocalSaveStateIds('proj-b')).toEqual(
      new Set([flange.checkpoints.at(-1)!.checkpointId])
    );
  });

  it('opens a database from before the store existed, and fills it from the next save', async () => {
    const legacy = await openLegacyDatabase();
    legacy.close();

    // Older saves were never kept on this device and cannot be invented, so
    // the upgraded database starts empty and earns its rows from here on.
    expect(await ensureLocalProjectStorage()).toBe('ready');
    expect(await listLocalSaveStateIds('proj-a')).toEqual(new Set());
    const saved = savedDocument('Bracket', 'proj-a', 'First save');
    await saveLocalProject(saved);
    expect(await listLocalSaveStateIds('proj-a')).toEqual(
      new Set([saved.checkpoints.at(-1)!.checkpointId])
    );
  });
});

describe('project thumbnails', () => {
  const card = {
    source: 'data:image/webp;base64,CARD',
    version: 3,
    updatedAt: '2026-11-14T12:00:00.000Z'
  };

  it('writes nothing when its caller stops while the store opens', async () => {
    // Review of Settings' Regenerate project thumbnails: a key lock during
    // the store's open and alias lookup still let the card commit.
    let live = true;
    const pending = saveProjectThumbnail('project_card', card, {
      shouldWrite: () => live
    });
    live = false;

    await expect(pending).rejects.toBeInstanceOf(ThumbnailWriteCancelledError);
    expect(await loadProjectThumbnail('project_card')).toBeNull();
  });

  it('writes as before when the caller is still current', async () => {
    await saveProjectThumbnail('project_card', card, {
      shouldWrite: () => true
    });
    expect(await loadProjectThumbnail('project_card')).toEqual({
      projectId: 'project_card',
      ...card
    });
  });
  describe('an image downloaded from the account', () => {
    const account = {
      source: 'data:image/webp;base64,ACCOUNT',
      artifactId: toArtifactId('artifact_account'),
      version: -1,
      updatedAt: '2026-11-15T09:00:00.000Z'
    };

    it('is kept when the device had no card', async () => {
      await expect(
        saveAccountThumbnail('project_card', account, {
          replaces: null,
          deletionFence: 0
        })
      ).resolves.toBe(true);
      expect(await loadProjectThumbnail('project_card')).toEqual({
        projectId: 'project_card',
        ...account
      });
    });

    it('replaces the record the download was decided on', async () => {
      await saveProjectThumbnail('project_card', card);
      const replaces = await loadProjectThumbnail('project_card');
      await expect(
        saveAccountThumbnail('project_card', account, {
          replaces,
          deletionFence: 0
        })
      ).resolves.toBe(true);
      expect(await loadProjectThumbnail('project_card')).toMatchObject(account);
    });

    it('never overwrites a card written while it downloaded', async () => {
      // The workspace captured a newer card between the shelf's read and
      // the download landing: the older account image must not replace it.
      await saveProjectThumbnail('project_card', card);
      await expect(
        saveAccountThumbnail('project_card', account, {
          replaces: null,
          deletionFence: 0
        })
      ).resolves.toBe(false);
      expect(await loadProjectThumbnail('project_card')).toEqual({
        projectId: 'project_card',
        ...card
      });
    });

    it('does not bring back the card of a project deleted while it downloaded', async () => {
      // Review: deletion removes the card, so "replaces nothing" still held
      // and a late download wrote a deleted project's image back to disk.
      const fence = localDeletionFence('project_card');
      await deleteLocalProject('project_card');
      await expect(
        saveAccountThumbnail('project_card', account, {
          replaces: null,
          deletionFence: fence
        })
      ).resolves.toBe(false);
      expect(await loadProjectThumbnail('project_card')).toBeNull();
    });

    it('writes nothing once its caller stops', async () => {
      await expect(
        saveAccountThumbnail('project_card', account, {
          replaces: null,
          deletionFence: 0,
          shouldWrite: () => false
        })
      ).resolves.toBe(false);
      expect(await loadProjectThumbnail('project_card')).toBeNull();
    });
  });
});

describe('room for project data beside the STEP translation cache (W01)', () => {
  /** Fails the next put into `storeName` as an origin out of quota. */
  function quotaOnce(storeName: string) {
    const put = IDBObjectStore.prototype.put;
    let failed = false;
    return vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (
        this: IDBObjectStore,
        ...args: Parameters<IDBObjectStore['put']>
      ) {
        if (!failed && this.name === storeName) {
          failed = true;
          throw new DOMException('Quota exceeded.', 'QuotaExceededError');
        }
        return put.apply(this, args);
      });
  }

  async function cacheExists(): Promise<boolean> {
    const { STEP_TRANSLATION_DATABASE_NAME } =
      await import('./stepTranslationEviction');
    return (await indexedDB.databases()).some(
      (entry) => entry.name === STEP_TRANSLATION_DATABASE_NAME
    );
  }

  beforeEach(async () => {
    const { createStepTranslationStore } =
      await import('./stepTranslationStore');
    await createStepTranslationStore({ identity: 'identity' }).save(
      { checksumSha256: 'b'.repeat(64), logicalBytes: 10, reader: 'flat' },
      { document: new TextEncoder().encode('x'.repeat(4096)), report: '{}' }
    );
    expect(await cacheExists()).toBe(true);
  });

  afterEach(() => vi.restoreAllMocks());

  it('drops the translation cache and saves the project when the origin is full', async () => {
    const spy = quotaOnce(DOCUMENT_STORE);
    const document = projectDocument('Imported part', 'project_quota');
    await saveLocalProject(document);
    spy.mockRestore();
    expect((await loadLocalProject(document.projectId))?.name).toBe(
      'Imported part'
    );
    expect(await cacheExists()).toBe(false);
  });

  /** Fails puts of documents named `names` as an origin out of quota. */
  function quotaFor(names: Map<string, number>) {
    const put = IDBObjectStore.prototype.put;
    return vi
      .spyOn(IDBObjectStore.prototype, 'put')
      .mockImplementation(function (
        this: IDBObjectStore,
        ...args: Parameters<IDBObjectStore['put']>
      ) {
        const name = (args[0] as { name?: unknown }).name;
        const left = typeof name === 'string' ? names.get(name) : undefined;
        if (this.name === DOCUMENT_STORE && left) {
          names.set(name as string, left - 1);
          throw new DOMException('Quota exceeded.', 'QuotaExceededError');
        }
        return put.apply(this, args);
      });
  }

  it('does not retry a save over a later one that committed while the cache was released', async () => {
    const { STEP_TRANSLATION_DATABASE_NAME } =
      await import('./stepTranslationEviction');
    // A connection that ignores `versionchange` holds the cache's delete
    // open, as another tab's would, until it closes.
    const holder = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(STEP_TRANSLATION_DATABASE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Could not open the cache.'));
    });
    const failures = new Map([['Older', 1]]);
    quotaFor(failures);
    const older = projectDocument('Older', 'project_quota_order');
    const newer = { ...older, name: 'Newer', version: older.version + 1 };
    const first = saveLocalProject(older).then(
      () => 'saved',
      (error: unknown) => error
    );
    await vi.waitFor(() => expect(failures.get('Older')).toBe(0));
    // The older save is waiting on the release; the newer one commits.
    await saveLocalProject(newer);
    holder.close();
    expect(await first).toBeInstanceOf(LocalProjectSaveSupersededError);
    expect((await loadLocalProject(older.projectId))?.name).toBe('Newer');
  });

  it('does not retry a save over a later one queued ahead of the retry', async () => {
    const { STEP_TRANSLATION_DATABASE_NAME } =
      await import('./stepTranslationEviction');
    const holder = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(STEP_TRANSLATION_DATABASE_NAME);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () =>
        reject(request.error ?? new Error('Could not open the cache.'));
    });
    const failures = new Map([['Older', 1]]);
    quotaFor(failures);
    const older = projectDocument('Older', 'project_quota_queued');
    const newer = { ...older, name: 'Newer', version: older.version + 1 };
    const first = saveLocalProject(older).then(
      () => 'saved',
      (error: unknown) => error
    );
    await vi.waitFor(() => expect(failures.get('Older')).toBe(0));
    // The newer save is queued, not yet committed, when the release ends
    // and the older save's retry opens its transaction behind it.
    const second = saveLocalProject(newer);
    holder.close();
    await second;
    expect(await first).toBeInstanceOf(LocalProjectSaveSupersededError);
    expect((await loadLocalProject(older.projectId))?.name).toBe('Newer');
  });

  it('still retries a save when a later one did not commit', async () => {
    const failures = new Map([
      ['Older', 1],
      ['Newer', 2]
    ]);
    quotaFor(failures);
    const older = projectDocument('Older', 'project_quota_unfit');
    const newer = { ...older, name: 'Newer', version: older.version + 1 };
    const first = saveLocalProject(older);
    const second = saveLocalProject(newer).then(
      () => 'saved',
      (error: unknown) => error
    );
    // The newer document never fits; the older one does once the cache
    // is gone, and is what the project keeps.
    await first;
    expect(await second).toMatchObject({ name: 'QuotaExceededError' });
    expect((await loadLocalProject(older.projectId))?.name).toBe('Older');
  });

  it('does the same for a source blob', async () => {
    const spy = quotaOnce('sourceBlobs');
    const bytes = new TextEncoder().encode('ISO-10303-21;');
    const stored = await putSourceBlobIfAbsent(bytes);
    spy.mockRestore();
    expect(stored.created).toBe(true);
    expect(await hasSourceBlob(stored.ref.checksumSha256)).toBe(true);
    expect(await cacheExists()).toBe(false);
  });
});
