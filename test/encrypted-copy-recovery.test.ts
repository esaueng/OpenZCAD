/**
 * An encrypted Duplicate the account stored while this device failed right
 * after: Duplicate's own run over the real encrypted store, Worker and
 * device storage. The copy names a file only this device has, so the failure
 * must not let another tab's deletion of the original take it.
 */
import { createHash } from 'node:crypto';
import * as fakeIndexedDb from '../apps/web/node_modules/fake-indexeddb';
import { importStepBody } from '@openzcad/document-core';
import { toProjectId, toUserId, type ProjectDocument } from '@openzcad/shared';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api, rememberProjectFormats } from '../apps/web/src/lib/api';
import { holdCopySources } from '../apps/web/src/lib/copySourceHold';
import {
  deleteLocalProject,
  hasSourceBlob,
  localDeletionCleanup,
  putSourceBlob,
  saveLocalProject,
  scopedTransaction,
  settled
} from '../apps/web/src/lib/localProjectStore';
import { duplicateInAccount } from '../apps/web/src/lib/projectDuplicateRun';
import { sweepOrphanedSources } from '../apps/web/src/lib/sourceBlobCleanup';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import {
  OWNER,
  createEncrypted,
  device,
  makeAccount,
  newServer,
  rows,
  type Device
} from './support/e2ee-documents';

const HOUR = 60 * 60 * 1000;
const bytes = new TextEncoder().encode('ISO-10303-21; /* only here */');
const checksum = createHash('sha256').update(bytes).digest('hex');

async function claims(): Promise<string[]> {
  const store = 'sourceBlobClaims';
  const keys = await scopedTransaction('readonly', [store], (of) =>
    settled(of(store).getAllKeys() as IDBRequest<string[]>)
  );
  return keys.filter((key) => key.includes(':copy:'));
}

/** Another tab deletes the project for good. */
async function destroy(projectId: string): Promise<void> {
  await deleteLocalProject(projectId);
  await localDeletionCleanup();
}

/** Duplicate as the workspace runs it, letting go of the sources at the end. */
async function duplicate(projectId: string): Promise<string> {
  const sources = holdCopySources();
  try {
    return await duplicateInAccount(
      {
        projectNames: ['Bracket'],
        sources,
        syncOnce: async (document) => document.derived,
        copyDuplicateMeasurements: async () => null,
        copyDuplicateSaveStates: async () => undefined,
        seedCopyThumbnail: async () => undefined,
        landProjectCopy: () => undefined,
        setStatus: () => undefined
      },
      {
        session: { userId: toUserId(OWNER) },
        madeBy: OWNER,
        openDocument: undefined,
        measurementsFlushed: true
      },
      { projectId: toProjectId(projectId), name: 'Bracket' },
      undefined,
      {}
    );
  } finally {
    await sources.release();
  }
}

/** An encrypted project, on the account and here, with a device-only file. */
async function setUp() {
  const owner = await makeAccount(OWNER, ['owner_laptop']);
  const srv = newServer([owner]);
  const laptop: Device = device(srv, owner, 'owner_laptop');
  const { document } = await createEncrypted(laptop, 'Bracket');
  const ref = await putSourceBlob(bytes);
  const head: ProjectDocument = importStepBody(document, {
    name: 'Frame',
    artifactId: `artifact_local_${checksum}`,
    sourceName: 'frame.step',
    stepSourceRef: ref
  }).document;
  const saved = await laptop.store.saveProjectDocument({
    projectId: head.projectId,
    expectedVersion: document.version,
    document: head
  });
  await saveLocalProject({ ...head, version: saved.version });
  rememberProjectFormats([{ projectId: head.projectId, storageFormat: 2 }]);
  vi.spyOn(api, 'loadProject').mockImplementation((id) =>
    laptop.store.loadProject(id)
  );
  vi.spyOn(api, 'duplicateProject').mockImplementation((id, request) =>
    laptop.store.copyProject({
      sourceProjectId: id,
      document: request!.document!
    })
  );
  const copyIds = () =>
    rows<{ id: string }>(srv, 'SELECT id FROM projects')
      .map((row) => row.id)
      .filter((id) => id !== head.projectId);
  return { laptop, projectId: head.projectId, copyIds };
}

/** Duplicates; the pin cannot be written once the account has the copy. */
async function duplicateWithoutPin({
  laptop,
  projectId,
  copyIds
}: Awaited<ReturnType<typeof setUp>>): Promise<ProjectDocument> {
  const advance = laptop.pins.advance.bind(laptop.pins);
  const failed = vi.fn();
  const pin = vi
    .spyOn(laptop.pins, 'advance')
    .mockImplementation(async (userId, id, ...rest) => {
      if (id === projectId) return advance(userId, id, ...rest);
      failed(id);
      expect(copyIds()).toEqual([id]);
      throw new DOMException('Pin storage is full.', 'QuotaExceededError');
    });
  await expect(duplicate(projectId)).rejects.toThrow(
    /Pin storage is full\. .*may still have stored “Bracket \(copy\)”.*within a day/
  );
  expect(failed).toHaveBeenCalledOnce();
  pin.mockRestore();
  return laptop.store.loadProject(copyIds()[0]!);
}

beforeEach(() => {
  Object.assign(globalThis, fakeIndexedDb);
  vi.stubGlobal('indexedDB', new fakeIndexedDb.IDBFactory());
});

afterEach(() => {
  forgetAllProjectKeys();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('keeps the only file of a copy the account stored before this device failed', async () => {
  const run = await setUp();
  const copy = await duplicateWithoutPin(run);
  expect(JSON.stringify(copy)).toContain(`artifact_local_${checksum}`);

  await destroy(run.projectId);
  expect(await hasSourceBlob(checksum)).toBe(true);
  // Opened and saved here, the copy names it itself; the claim just lapses.
  await saveLocalProject(copy);
  await sweepOrphanedSources(Date.now() + 25 * HOUR);
  expect(await claims()).toEqual([]);
  expect(await hasSourceBlob(checksum)).toBe(true);
  await destroy(copy.projectId);
  expect(await hasSourceBlob(checksum)).toBe(false);
});

it('lets go once a day passes or the copy is deleted', async () => {
  const run = await setUp();
  const copy = await duplicateWithoutPin(run);
  await destroy(run.projectId);
  expect(await claims()).toHaveLength(1);
  await destroy(copy.projectId);
  expect(await claims()).toEqual([]);
  await sweepOrphanedSources(Date.now() + 25 * HOUR);
  expect(await hasSourceBlob(checksum)).toBe(false);
});

it('leaves only the failed attempt’s claim when a retry succeeds', async () => {
  const run = await setUp();
  await duplicateWithoutPin(run);
  const failed = await claims();
  expect(failed).toHaveLength(1);
  const retried = await duplicate(run.projectId);
  expect(await claims()).toEqual(failed);
  await destroy(run.projectId);
  await sweepOrphanedSources(Date.now() + 25 * HOUR);
  expect(await claims()).toEqual([]);
  expect(await hasSourceBlob(checksum)).toBe(true);
  await destroy(retried);
  expect(await hasSourceBlob(checksum)).toBe(false);
});
