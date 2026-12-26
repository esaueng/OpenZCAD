/**
 * An encrypted project's account copy names its device-only files as the
 * source does, and the account has none of them. Deleting the original in
 * another tab before this device saved the copy must not take the only bytes.
 */
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { IDBFactory } from 'fake-indexeddb';
import {
  addReferenceImage,
  createProjectDocument,
  importStepBody
} from '@openzcad/document-core';
import {
  createReferenceImageId,
  toArtifactId,
  toProjectId,
  toUserId,
  type ImportedSourceReference,
  type ProjectDocument,
  type ProjectSummary
} from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError, rememberEncryptedProject } from './api';
import { holdCopySources } from './copySourceHold';
import type * as LocalStore from './localProjectStore';
import * as localStore from './localProjectStore';
import { duplicateInAccount } from './projectDuplicateRun';
import { sweepOrphanedSources } from './sourceBlobCleanup';

const saving = vi.hoisted(() => ({ fails: false }));
vi.mock('./localProjectStore', async (original) => {
  const store = await original<typeof LocalStore>();
  return {
    ...store,
    saveLocalProject: (...args: Parameters<typeof store.saveLocalProject>) =>
      saving.fails
        ? Promise.reject(new DOMException('Full', 'QuotaExceededError'))
        : store.saveLocalProject(...args)
  };
});

const { hasSourceBlob, loadLocalProject, putSourceBlob, saveLocalProject } =
  localStore;
const USER = toUserId('user_encrypted_copy');
const BLOB_ID = 'b'.repeat(32);
const HOUR = 60 * 60 * 1000;
const bytesOf = (text: string) =>
  new TextEncoder().encode(`ISO-10303-21; /* ${text} */`);
/** A file the account holds as an encrypted blob, and this device does not. */
const uploaded: ImportedSourceReference = {
  marker: 'openzcad-source-ref',
  version: 1,
  hashAlgorithm: 'sha256',
  checksumSha256: 'c'.repeat(64),
  logicalBytes: 12
};

const KINDS = ['import', 'picture'] as const;
let counter = 0;

/** An encrypted project naming one uploaded file and one device-only one. */
function encryptedSource(
  kind: (typeof KINDS)[number],
  ref: ImportedSourceReference
): ProjectDocument {
  const projectId = toProjectId(`proj_encrypted_${(counter += 1)}`);
  rememberEncryptedProject(projectId);
  const base = importStepBody(
    { ...createProjectDocument('Bracket', USER), projectId },
    {
      name: 'Uploaded',
      artifactId: BLOB_ID,
      sourceName: 'uploaded.step',
      stepSourceRef: uploaded
    }
  ).document;
  const artifactId = `artifact_local_${ref.checksumSha256}`;
  return kind === 'import'
    ? importStepBody(base, {
        name: 'Frame',
        artifactId,
        sourceName: 'frame.step',
        stepSourceRef: ref
      }).document
    : addReferenceImage(base, {
        image: {
          imageId: createReferenceImageId(),
          name: 'frame.step',
          contentType: 'image/png',
          source: ref,
          artifactId: toArtifactId(artifactId),
          pixelWidth: 10,
          pixelHeight: 10,
          plane: { type: 'canonical', plane: 'XY', offset: 0 },
          center: { u: 0, v: 0 },
          rotationDeg: 0,
          width: 100,
          opacity: 0.6
        }
      });
}

/** Another tab deletes the project for good. */
async function destroy(projectId: string): Promise<void> {
  await localStore.deleteLocalProject(projectId);
  await localStore.localDeletionCleanup();
}

/** What copies still hold. */
async function copyClaims(): Promise<string[]> {
  const store = 'sourceBlobClaims';
  const keys = await localStore.scopedTransaction('readonly', [store], (of) =>
    localStore.settled(of(store).getAllKeys() as IDBRequest<string[]>)
  );
  return keys.filter((key) => key.includes(':copy:'));
}

/** Duplicate as the workspace runs it, letting go of the sources at the end. */
async function duplicate(source: ProjectDocument) {
  const sources = holdCopySources();
  const setStatus = vi.fn();
  try {
    await duplicateInAccount(
      {
        projectNames: ['Bracket'],
        sources,
        syncOnce: async (document) => document.derived,
        copyDuplicateMeasurements: async () => null,
        copyDuplicateSaveStates: async () => undefined,
        seedCopyThumbnail: async () => undefined,
        landProjectCopy: vi.fn(),
        setStatus
      },
      {
        session: { userId: USER },
        madeBy: USER,
        openDocument: undefined,
        measurementsFlushed: true
      },
      { projectId: source.projectId, name: 'Bracket' },
      undefined,
      {}
    );
  } finally {
    await sources.release();
  }
  return setStatus.mock.calls.flat().join(' ');
}

/** The account stores what it is sent, once `meanwhile` has happened. */
function account(source: ProjectDocument, meanwhile: () => Promise<void>) {
  vi.spyOn(api, 'loadProject').mockResolvedValue(source);
  return vi
    .spyOn(api, 'duplicateProject')
    .mockImplementation(async (_projectId, request) => {
      await meanwhile();
      const document = request!.document!;
      return {
        document,
        project: {
          projectId: document.projectId,
          name: document.name,
          documentVersion: document.version
        } as ProjectSummary
      };
    });
}

const network = vi.fn(async () => {
  throw new TypeError('offline');
});

beforeEach(() => {
  saving.fails = false;
  network.mockClear();
  vi.stubGlobal('indexedDB', new IDBFactory());
  vi.stubGlobal('Blob', NodeBlob);
  vi.stubGlobal('fetch', network);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe.each(KINDS)('an encrypted copy with a device-only %s', (kind) => {
  it('keeps it when the original is deleted before the copy is saved here', async () => {
    const ref = await putSourceBlob(bytesOf(`only here: ${kind}`));
    const source = encryptedSource(kind, ref);
    await saveLocalProject(source);
    const stored = account(source, () => destroy(source.projectId));
    await duplicate(source);

    const copy = stored.mock.calls[0]![1]!.document!;
    expect(stored.mock.calls[0]![1]!.importSources).toEqual([]);
    expect(JSON.stringify(copy)).toContain(BLOB_ID);
    expect(JSON.stringify(copy)).toContain(
      `artifact_local_${ref.checksumSha256}`
    );
    expect((await loadLocalProject(copy.projectId))?.projectId).toBe(
      copy.projectId
    );
    expect(await copyClaims()).toEqual([]);
    await sweepOrphanedSources(Date.now() + 30 * 24 * HOUR);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    // The copy names it like any project, and nothing else still holds it.
    await destroy(copy.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('still holds it for a day when this device could not save the copy', async () => {
    const ref = await putSourceBlob(bytesOf(`unsaved: ${kind}`));
    const source = encryptedSource(kind, ref);
    await saveLocalProject(source);
    account(source, async () => {
      saving.fails = true;
    });
    expect(await duplicate(source)).toContain('could not save the copy');
    await destroy(source.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    await sweepOrphanedSources(Date.now() + 25 * HOUR);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('leaves an account’s 401 to the device copy, and still holds it', async () => {
    const ref = await putSourceBlob(bytesOf(`signed out: ${kind}`));
    const source = encryptedSource(kind, ref);
    await saveLocalProject(source);
    const refusal = new ApiError(401, 'Signed out.');
    account(source, () => Promise.reject(refusal));
    await expect(duplicate(source)).rejects.toBe(refusal);
    await destroy(source.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
  });

  it('is refused before the account stores it when the bytes are gone', async () => {
    const ref = await putSourceBlob(bytesOf(`gone: ${kind}`));
    const source = encryptedSource(kind, ref);
    await saveLocalProject(source);
    await destroy(source.projectId);
    const stored = account(source, async () => undefined);
    await expect(duplicate(source)).rejects.toThrow(
      'The copy was not created.'
    );
    expect(stored).not.toHaveBeenCalled();
    expect(network).not.toHaveBeenCalled();
  });
});

it('holds nothing after a refusal when the account has every file', async () => {
  const source = encryptedSource('import', uploaded);
  const document = JSON.parse(
    JSON.stringify(source).replaceAll(
      `artifact_local_${uploaded.checksumSha256}`,
      BLOB_ID
    )
  ) as ProjectDocument;
  const refusal = new ApiError(413, 'Too large.');
  account(document, () => Promise.reject(refusal));
  await expect(duplicate(document)).rejects.toBe(refusal);
  expect(await copyClaims()).toEqual([]);
});
