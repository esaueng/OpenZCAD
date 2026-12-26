import { listFeaturesInOrder } from '@openzcad/document-core';
import { ownEntry, toBodyId } from '@openzcad/shared';
import type {
  DerivedState,
  EdgeTopology,
  FaceTopology,
  ProjectDocument,
  Vector3
} from '@openzcad/shared';
import {
  DIRECT_EDIT_FIXTURE_FORMAT,
  DIRECT_EDIT_FIXTURE_FORMAT_VERSION
} from './directEditFixture';
import type {
  DirectEditFixture,
  DirectEditFixtureEdge,
  DirectEditFixtureEdit,
  DirectEditFixtureFace,
  DirectEditFixtureObservation,
  DirectEditFixtureOp,
  DirectEditFixtureOutcome
} from './directEditFixture';
import { KERNEL_BUILD } from './kernelBuild';
import { downloadText } from './model';
import { createProjectDiagnosticBundle } from './projectDiagnostics';

export const INTERACTION_DIAGNOSTIC_FORMAT =
  'openzcad-interaction-diagnostic' as const;
export const INTERACTION_DIAGNOSTIC_FORMAT_VERSION = 1 as const;
export const INTERACTION_DIAGNOSTICS_MAX_ENTRIES = 40;
export const INTERACTION_DIAGNOSTICS_MAX_BYTES = 8 * 1024 * 1024;

const DATABASE_NAME = 'openzcad-interaction-diagnostics';
/** 2 added {@link DELETION_STORE}. */
const DATABASE_VERSION = 2;
const ENTRY_STORE = 'entries';
/**
 * Projects deleted for good, kept so that an attempt still being recorded, or
 * one made in a tab that has the project open, is not stored after the
 * deletion cleared the rest. IDs only, and never exported.
 */
const DELETION_STORE = 'deletedProjects';

/** A topology pick as the gesture saw it, before the fixture resolves it. */
export interface InteractionDiagnosticPick {
  topologyId?: string;
  hash?: number;
  hasReference: boolean;
}

export interface BuildDirectEditFixtureInput {
  /** The document the edit was attempted against (pre-edit). */
  document: ProjectDocument;
  /** Derived state the pick was made on (usually document.derived). */
  derived: DerivedState;
  op: DirectEditFixtureOp;
  targetBodyId: string;
  /** Face pick, when the op targets a face. */
  face?: InteractionDiagnosticPick;
  /**
   * `offset-faces` only: the set's other faces, in the edit's order. Given
   * with an `offset-face` op, the capture is recorded as `offset-faces`, so
   * the workspace can pass its face pick as it stands. A face whose
   * `hasReference` is left out has it read from the face it resolves to.
   */
  additionalFaces?: (Omit<InteractionDiagnosticPick, 'hasReference'> & {
    hasReference?: boolean;
  })[];
  /** Edge picks, when the op targets edges. */
  edges?: InteractionDiagnosticPick[];
  value: number;
  outcome: DirectEditFixtureOutcome;
  message?: string;
  detail?: string;
  timings?: DirectEditFixtureObservation['timings'];
  kernel: { adapter: 'remus'; packageVersion: string; sourceCommit: string };
  capturedAt?: string;
}

export interface InteractionDiagnosticEntry {
  entryId: number;
  fixture: DirectEditFixture;
  bytes: number;
}

export interface InteractionDiagnosticBundle {
  format: typeof INTERACTION_DIAGNOSTIC_FORMAT;
  formatVersion: typeof INTERACTION_DIAGNOSTIC_FORMAT_VERSION;
  capturedAt: string;
  kernel: { adapter: 'remus'; packageVersion: string; sourceCommit: string };
  summary: {
    total: number;
    byOutcome: Record<DirectEditFixtureOutcome, number>;
    byOp: Record<string, number>;
    byLineage: { semantic: number; 'hash-only': number };
  };
  fixtures: DirectEditFixture[];
}

interface StoredEntry {
  entryId: number;
  /**
   * The project the attempt was made in, so deleting it deletes the entry.
   * Kept beside the fixture, never in it: an exported log carries no project
   * identity. Absent on entries recorded before it was.
   */
  projectId?: string;
  fixture: DirectEditFixture;
  bytes: number;
}

interface DeletionRecord {
  projectId: string;
  /** New at each deletion, so a write can tell one that ran meanwhile. */
  deletion: string;
}

const ORIGIN_UNKNOWN: Vector3 = { x: 0, y: 0, z: 0 };

/** `2026-09-01T12:34:56.789Z` -> `20260901123456789`; kebab-safe and unique to the ms. */
function timestampSlug(capturedAt: string): string {
  const digits = capturedAt.replace(/\D/g, '');
  return digits.length > 0 ? digits : String(Date.now());
}

function findFace(
  faces: readonly FaceTopology[],
  pick: InteractionDiagnosticPick
): FaceTopology | undefined {
  // topologyId is the rebuild-local identity the pick was made against; the
  // hash is the weaker fallback precisely because it may have stopped matching.
  const byId =
    pick.topologyId === undefined
      ? undefined
      : faces.find((face) => face.topologyId === pick.topologyId);
  if (byId) {
    return byId;
  }
  return pick.hash === undefined
    ? undefined
    : faces.find((face) => face.hash === pick.hash);
}

function findEdge(
  edges: readonly EdgeTopology[],
  pick: InteractionDiagnosticPick
): EdgeTopology | undefined {
  const byId =
    pick.topologyId === undefined
      ? undefined
      : edges.find((edge) => edge.topologyId === pick.topologyId);
  if (byId) {
    return byId;
  }
  return pick.hash === undefined
    ? undefined
    : edges.find((edge) => edge.hash === pick.hash);
}

/** Mean of a flat xyz triple array; the origin when there is nothing to average. */
function meanPoint(points: readonly number[] | undefined): Vector3 {
  if (!points || points.length < 3) {
    return { ...ORIGIN_UNKNOWN };
  }
  const count = Math.floor(points.length / 3);
  let x = 0;
  let y = 0;
  let z = 0;
  for (let index = 0; index < count; index += 1) {
    x += points[index * 3] ?? 0;
    y += points[index * 3 + 1] ?? 0;
    z += points[index * 3 + 2] ?? 0;
  }
  return { x: x / count, y: y / count, z: z / count };
}

function fixtureFace(
  face: FaceTopology | undefined,
  pick: InteractionDiagnosticPick
): DirectEditFixtureFace {
  const geometry = face?.geometry;
  if (!geometry) {
    // A pick that no longer resolves is the interesting capture, not an error.
    return {
      surfaceType: 'unknown',
      center: { ...ORIGIN_UNKNOWN },
      hash: face?.hash ?? pick.hash,
      hasReference: pick.hasReference
    };
  }
  return {
    surfaceType: geometry.surfaceType,
    center: { ...geometry.center },
    normal: geometry.normal ? { ...geometry.normal } : undefined,
    area: geometry.area,
    hash: face?.hash ?? pick.hash,
    hasReference: pick.hasReference
  };
}

function fixtureEdge(
  edge: EdgeTopology | undefined,
  pick: InteractionDiagnosticPick
): DirectEditFixtureEdge {
  return {
    center: meanPoint(edge?.points),
    length: edge?.length,
    hash: edge?.hash ?? pick.hash,
    hasReference: pick.hasReference
  };
}

function sanitizedDocument(input: BuildDirectEditFixtureInput): {
  document: ProjectDocument | null;
  documentOmitted?: 'imported-source';
} {
  try {
    const bundle = createProjectDiagnosticBundle(input.document, {
      remusVersion: input.kernel.packageVersion,
      remusCommit: input.kernel.sourceCommit
    });
    return { document: bundle.document };
  } catch {
    // The sanitizer refuses imported STEP/mesh documents because their source
    // metadata is not redacted here. Drop the document rather than the capture.
    return { document: null, documentOmitted: 'imported-source' };
  }
}

function upstreamFeatureKinds(document: ProjectDocument): string[] {
  try {
    return listFeaturesInOrder(document).map(
      (feature) => feature.data.featureKind
    );
  } catch {
    return [];
  }
}

/**
 * Pure. Never throws: a diagnostics builder must not break the gesture it
 * observes, so every unresolved pick degrades to a recorded unknown.
 */
export function buildDirectEditFixture(
  input: BuildDirectEditFixtureInput
): DirectEditFixture {
  const capturedAt = input.capturedAt ?? new Date().toISOString();
  const op: DirectEditFixtureOp =
    input.additionalFaces && input.op === 'offset-face'
      ? 'offset-faces'
      : input.op;
  const representation = ownEntry(
    input.derived.bodyRepresentations,
    toBodyId(input.targetBodyId)
  );
  const topology = representation?.topology;

  const face = input.face
    ? fixtureFace(findFace(topology?.faces ?? [], input.face), input.face)
    : undefined;
  const additionalFaces = input.additionalFaces?.map((member) => {
    const pick = {
      ...member,
      hasReference: member.hasReference ?? false
    };
    const found = findFace(topology?.faces ?? [], pick);
    return fixtureFace(found, {
      ...pick,
      hasReference: member.hasReference ?? found?.reference !== undefined
    });
  });
  const edges = input.edges?.map((pick) =>
    fixtureEdge(findEdge(topology?.edges ?? [], pick), pick)
  );

  // A face set is semantic only when every face in it carried a reference.
  const semantic =
    (face?.hasReference === true &&
      (additionalFaces ?? []).every((entry) => entry.hasReference)) ||
    (edges !== undefined &&
      edges.length > 0 &&
      edges.every((edge) => edge.hasReference));

  const edit: DirectEditFixtureEdit = {
    op,
    targetBodyId: input.targetBodyId,
    face,
    ...(additionalFaces ? { additionalFaces } : {}),
    edges,
    value: input.value
  };

  const observed: DirectEditFixtureObservation = {
    outcome: input.outcome,
    message: input.message,
    detail: input.detail,
    lineage: semantic ? 'semantic' : 'hash-only',
    producingFeatureKind: representation?.source,
    upstreamFeatureKinds: upstreamFeatureKinds(input.document),
    documentVersion: input.document.version,
    timings: input.timings
  };

  return {
    format: DIRECT_EDIT_FIXTURE_FORMAT,
    formatVersion: DIRECT_EDIT_FIXTURE_FORMAT_VERSION,
    name: `${op}-${input.outcome}-${timestampSlug(capturedAt)}`,
    capturedAt,
    origin: 'captured',
    kernel: { ...input.kernel },
    ...sanitizedDocument(input),
    edit,
    observed
  };
}

function resolveFactory(factory?: IDBFactory): IDBFactory | null {
  if (factory) {
    return factory;
  }
  const ambient: IDBFactory | undefined = globalThis.indexedDB;
  return ambient ?? null;
}

function settled<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Interaction diagnostics failed.'));
  });
}

/** This module owns the schema, so it is the one that creates the store. */
function openDatabase(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = factory.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(ENTRY_STORE)) {
        database.createObjectStore(ENTRY_STORE, {
          keyPath: 'entryId',
          autoIncrement: true
        });
      }
      if (!database.objectStoreNames.contains(DELETION_STORE))
        database.createObjectStore(DELETION_STORE, { keyPath: 'projectId' });
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () =>
      reject(request.error ?? new Error('IndexedDB unavailable.'));
  });
}

function withStore<T>(
  factory: IDBFactory,
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore, deletions: IDBObjectStore) => Promise<T>
): Promise<T> {
  return openDatabase(factory).then(async (database) => {
    const transaction = database.transaction(
      [ENTRY_STORE, DELETION_STORE],
      mode
    );
    const committed = new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      const fail = () =>
        reject(
          transaction.error ?? new Error('Interaction diagnostics failed.')
        );
      transaction.onerror = fail;
      transaction.onabort = fail;
    });
    committed.catch(() => undefined);
    try {
      const value = await action(
        transaction.objectStore(ENTRY_STORE),
        transaction.objectStore(DELETION_STORE)
      );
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

/** Walks the store in ascending key order inside the caller's transaction. */
function readEntries(store: IDBObjectStore): Promise<StoredEntry[]> {
  return new Promise((resolve, reject) => {
    const entries: StoredEntry[] = [];
    const request = store.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) {
        resolve(entries);
        return;
      }
      entries.push(cursor.value as StoredEntry);
      cursor.continue();
    };
    request.onerror = () =>
      reject(request.error ?? new Error('Interaction diagnostics failed.'));
  });
}

function fixtureBytes(fixture: DirectEditFixture): number {
  return new TextEncoder().encode(JSON.stringify(fixture)).length;
}

/**
 * Drops the lowest entryIds until the log fits both bounds. The last remaining
 * entry is never evicted, so a single fixture larger than the byte cap is kept
 * alone rather than discarded — it just costs every older entry.
 */
async function evictOverflow(store: IDBObjectStore): Promise<void> {
  const entries = await readEntries(store);
  let total = entries.reduce((sum, entry) => sum + entry.bytes, 0);
  let index = 0;
  while (
    entries.length - index > 1 &&
    (entries.length - index > INTERACTION_DIAGNOSTICS_MAX_ENTRIES ||
      total > INTERACTION_DIAGNOSTICS_MAX_BYTES)
  ) {
    const oldest = entries[index];
    if (!oldest) {
      break;
    }
    await settled(store.delete(oldest.entryId));
    total -= oldest.bytes;
    index += 1;
  }
}

function readDeletion(
  deletions: IDBObjectStore,
  projectId: string
): Promise<DeletionRecord | undefined> {
  return settled(
    deletions.get(projectId) as IDBRequest<DeletionRecord | undefined>
  );
}

/** Whether this device stores the project (again). */
async function projectIsStored(projectId: string): Promise<boolean> {
  const [{ scopedTransaction }, { LOCAL_PROJECT_DOCUMENT_STORE }] =
    await Promise.all([
      import('./localProjectStore'),
      import('./localProjectSchema')
    ]);
  return scopedTransaction(
    'readonly',
    [LOCAL_PROJECT_DOCUMENT_STORE],
    async (store) =>
      (await settled(store(LOCAL_PROJECT_DOCUMENT_STORE).count(projectId))) > 0
  );
}

/**
 * Appends one capture, then evicts the oldest entries until the log is within
 * both bounds. Resolves false rather than rejecting: diagnostics storage is
 * never allowed to surface as a failure of the interaction it recorded.
 *
 * False too for a project deleted for good. The project lives in another
 * database, so its deletion is read before the project is looked for and
 * again in the transaction that writes: a deletion in between changes the
 * record, and one that has yet to clear this log clears the entry as well.
 */
export async function recordInteractionDiagnostic(
  fixture: DirectEditFixture,
  factory?: IDBFactory,
  projectId?: string
): Promise<boolean> {
  const resolved = resolveFactory(factory);
  if (!resolved) {
    return false;
  }
  try {
    const bytes = fixtureBytes(fixture);
    const known = projectId
      ? await withStore(resolved, 'readonly', (_, deletions) =>
          readDeletion(deletions, projectId)
        )
      : undefined;
    if (known && !(await projectIsStored(known.projectId))) return false;
    return await withStore(resolved, 'readwrite', async (store, deletions) => {
      if (projectId) {
        const latest = await readDeletion(deletions, projectId);
        if (latest?.deletion !== known?.deletion) return false;
      }
      await settled(
        store.add({ fixture, bytes, ...(projectId ? { projectId } : {}) })
      );
      await evictOverflow(store);
      return true;
    });
  } catch {
    return false;
  }
}

/** Oldest first; an empty list when storage is unavailable. */
export async function listInteractionDiagnostics(
  factory?: IDBFactory
): Promise<InteractionDiagnosticEntry[]> {
  const resolved = resolveFactory(factory);
  if (!resolved) {
    return [];
  }
  try {
    const entries = await withStore(resolved, 'readonly', (store) =>
      readEntries(store)
    );
    return entries.map((entry) => ({
      entryId: entry.entryId,
      fixture: entry.fixture,
      bytes: entry.bytes
    }));
  } catch {
    return [];
  }
}

/**
 * Deletes the attempts recorded in projects that were deleted. An entry that
 * does not say which project it came from may hold one of their models, so it
 * goes too; the log is disposable. One still being recorded is refused from
 * here on. False when the store could not be reached.
 */
export async function forgetProjectInteractionDiagnostics(
  projectIds: ReadonlySet<string>,
  factory?: IDBFactory
): Promise<boolean> {
  const resolved = resolveFactory(factory);
  if (!resolved) return false;
  try {
    await withStore(resolved, 'readwrite', async (store, deletions) => {
      for (const { entryId, projectId } of await readEntries(store))
        if (projectId === undefined || projectIds.has(projectId))
          await settled(store.delete(entryId));
      for (const projectId of projectIds)
        await settled(
          deletions.put({
            projectId,
            deletion: crypto.randomUUID()
          } satisfies DeletionRecord)
        );
    });
    return true;
  } catch {
    return false;
  }
}

export async function clearInteractionDiagnostics(
  factory?: IDBFactory
): Promise<boolean> {
  const resolved = resolveFactory(factory);
  if (!resolved) {
    return false;
  }
  try {
    await withStore(resolved, 'readwrite', (store) => settled(store.clear()));
    return true;
  } catch {
    return false;
  }
}

export function createInteractionDiagnosticBundle(
  entries: InteractionDiagnosticEntry[],
  kernel: { adapter: 'remus'; packageVersion: string; sourceCommit: string },
  capturedAt = new Date().toISOString()
): InteractionDiagnosticBundle {
  const ordered = [...entries].sort((a, b) => a.entryId - b.entryId);
  const byOutcome: Record<DirectEditFixtureOutcome, number> = {
    committed: 0,
    refused: 0,
    'preview-failed': 0,
    'preview-degraded': 0
  };
  const byOp: Record<string, number> = {};
  const byLineage: { semantic: number; 'hash-only': number } = {
    semantic: 0,
    'hash-only': 0
  };
  for (const entry of ordered) {
    byOutcome[entry.fixture.observed.outcome] += 1;
    byOp[entry.fixture.edit.op] = (byOp[entry.fixture.edit.op] ?? 0) + 1;
    byLineage[entry.fixture.observed.lineage] += 1;
  }
  return {
    format: INTERACTION_DIAGNOSTIC_FORMAT,
    formatVersion: INTERACTION_DIAGNOSTIC_FORMAT_VERSION,
    capturedAt,
    kernel: { ...kernel },
    summary: { total: ordered.length, byOutcome, byOp, byLineage },
    fixtures: ordered.map((entry) => entry.fixture)
  };
}

/**
 * Settings' "Export interaction log": the device's direct-edit attempts as
 * a JSON file and the sentence that reports it, or null when none were
 * recorded. Built here, in this lazily loaded module, so the entry chunk
 * carries only the download.
 */
export async function interactionLogFile(
  kernel: { adapter: 'remus'; packageVersion: string; sourceCommit: string },
  factory?: IDBFactory
): Promise<{ fileName: string; text: string; message: string } | null> {
  const entries = await listInteractionDiagnostics(factory);
  if (entries.length === 0) return null;
  const bundle = createInteractionDiagnosticBundle(entries, kernel);
  const fileName = `openzcad-interaction-log-${bundle.capturedAt.slice(0, 10)}.json`;
  return {
    fileName,
    text: `${JSON.stringify(bundle, null, 2)}\n`,
    message: `Exported ${bundle.summary.total} recorded direct-edit attempts (${bundle.summary.byOutcome.refused} refused) to ${fileName}.`
  };
}

/**
 * Settings › Export interaction log, once this module has loaded: downloads
 * the log of this build's kernel and returns the sentence that reports it,
 * or the one saying nothing was recorded. A failure throws, for the
 * caller's catch to report. This lived inline in `App.tsx` after its
 * `import()` of this module; it runs here, loaded at that same point.
 */
export async function downloadInteractionLog(
  factory?: IDBFactory
): Promise<string> {
  const file = await interactionLogFile(KERNEL_BUILD, factory);
  if (!file) {
    return 'No direct-edit attempts have been recorded on this device yet.';
  }
  downloadText(file.fileName, file.text, 'application/json');
  return file.message;
}
