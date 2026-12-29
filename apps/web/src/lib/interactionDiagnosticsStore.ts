/**
 * The interaction log's database, and forgetting deleted projects in it.
 * Apart from the log itself (`interactionDiagnostics.ts`), which loads the
 * project store: the source cleanup needs only this, also in the geometry
 * worker when storage is full, and the whole log would lead it back into the
 * worker's own file and split that in two.
 */
import type { DirectEditFixture } from './directEditFixture';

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

export interface StoredEntry {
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

export interface DeletionRecord {
  projectId: string;
  /** New at each deletion, so a write can tell one that ran meanwhile. */
  deletion: string;
}

export function resolveFactory(factory?: IDBFactory): IDBFactory | null {
  if (factory) {
    return factory;
  }
  const ambient: IDBFactory | undefined = globalThis.indexedDB;
  return ambient ?? null;
}

export function settled<T>(request: IDBRequest<T>): Promise<T> {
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

export function withStore<T>(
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
export function readEntries(store: IDBObjectStore): Promise<StoredEntry[]> {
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
