/**
 * An encrypted project's account copy names its device-only files as the
 * source does, and the account has none of them. Deleting the original in
 * another tab before this device saved the copy must not take the only bytes.
 */
import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { createHash } from 'node:crypto';
import { IDBFactory } from 'fake-indexeddb';
import {
  addReferenceImage,
  createProjectDocument,
  createSavedRevision,
  duplicateProjectDocument,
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
import {
  holdCopySources,
  saveDeviceCopy,
  type CopySourceHold
} from './copySourceHold';
import { copyLocalSaveStates } from './duplicateSaveStates';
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
const uploadedBytes = bytesOf('uploaded');
/** A file the account holds, and this device only where a test stores it. */
const uploaded: ImportedSourceReference = {
  marker: 'openzcad-source-ref',
  version: 1,
  hashAlgorithm: 'sha256',
  checksumSha256: createHash('sha256').update(uploadedBytes).digest('hex'),
  logicalBytes: uploadedBytes.byteLength
};

const KINDS = ['import', 'picture'] as const;
let counter = 0;

/** A project naming one file the account has. */
function archivedSource(): ProjectDocument {
  return importStepBody(
    {
      ...createProjectDocument('Bracket', USER),
      projectId: toProjectId(`proj_source_${(counter += 1)}`)
    },
    {
      name: 'Uploaded',
      artifactId: BLOB_ID,
      sourceName: 'uploaded.step',
      stepSourceRef: uploaded
    }
  ).document;
}

/** An encrypted project naming one uploaded file and one device-only one. */
function encryptedSource(
  kind: (typeof KINDS)[number],
  ref: ImportedSourceReference
): ProjectDocument {
  const base = archivedSource();
  rememberEncryptedProject(base.projectId);
  return withDeviceOnly(base, kind, ref);
}

function withDeviceOnly(
  base: ProjectDocument,
  kind: (typeof KINDS)[number],
  ref: ImportedSourceReference
): ProjectDocument {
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
async function duplicate(
  source: ProjectDocument,
  /** What the device does for the project the account answers 401 for. */
  onDevice?: (sources: CopySourceHold) => Promise<void>
) {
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
  } catch (error) {
    if (!onDevice || !(error instanceof ApiError) || error.status !== 401)
      throw error;
    await onDevice(sources);
  } finally {
    await sources.release();
  }
  return setStatus.mock.calls.flat().join(' ');
}

/** The account stores what it is sent, once `meanwhile` has happened. */
function account(
  source: ProjectDocument,
  meanwhile: () => Promise<void>,
  stored = (document: ProjectDocument) => document
) {
  vi.spyOn(api, 'loadProject').mockResolvedValue(source);
  return vi
    .spyOn(api, 'duplicateProject')
    .mockImplementation(async (_projectId, request) => {
      await meanwhile();
      const document = stored(request!.document!);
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

  it('lets go of it once the device copy and its save states are saved', async () => {
    const ref = await putSourceBlob(bytesOf(`fallback: ${kind}`));
    const old = await putSourceBlob(bytesOf(`save state: ${kind}`));
    await putSourceBlob(uploadedBytes);
    const plain = encryptedSource(kind, ref);
    const earlier = createSavedRevision(
      withDeviceOnly(plain, 'import', old),
      'Earlier'
    );
    await localStore.saveLocalSaveStates([earlier]);
    // Undone since: only the save state names the older file.
    const saved = {
      ...plain,
      revisions: earlier.revisions,
      checkpoints: earlier.checkpoints,
      version: earlier.version + 1
    };
    await saveLocalProject(saved);
    account(saved, () => Promise.reject(new ApiError(401, 'Signed out.')));

    const copy = duplicateProjectDocument(saved, 'Bracket (copy)', USER);
    let heldForStates: string[] = [];
    await duplicate(saved, async (sources) => {
      await sources.cache(saved);
      await saveDeviceCopy(sources, copy, {}, async () => {
        const states = await copyLocalSaveStates(
          saved.projectId,
          copy,
          (snapshot) => sources.cache(snapshot)
        );
        expect(states).toBe(1);
        await sources.release();
        heldForStates = await copyClaims();
      });
    });
    // Until both were saved, even letting go kept the device-only file.
    expect(heldForStates).toEqual([
      expect.stringContaining(ref.checksumSha256)
    ]);
    expect(await copyClaims()).toEqual([]);
    const all = [ref, old, uploaded].map((file) => file.checksumSha256);
    const here = () => Promise.all(all.map((file) => hasSourceBlob(file)));
    await destroy(saved.projectId);
    expect(await here()).toEqual([true, true, true]);
    await destroy(copy.projectId);
    expect(await here()).toEqual([false, false, false]);
  });

  it('lets go of it when only a save state of the device copy names it', async () => {
    const ref = await putSourceBlob(bytesOf(`diverged: ${kind}`));
    await putSourceBlob(uploadedBytes);
    // The account's head names the file; this device's no longer does.
    const plain = archivedSource();
    rememberEncryptedProject(plain.projectId);
    const inAccount = createSavedRevision(
      withDeviceOnly(plain, kind, ref),
      'Earlier'
    );
    await localStore.saveLocalSaveStates([inAccount]);
    const here = {
      ...plain,
      revisions: inAccount.revisions,
      checkpoints: inAccount.checkpoints,
      version: inAccount.version + 1
    };
    await saveLocalProject(here);
    account(inAccount, () => Promise.reject(new ApiError(401, 'Signed out.')));

    const fallback = async (withSaveStates: boolean) => {
      const copy = duplicateProjectDocument(here, 'Bracket (copy)', USER);
      await duplicate(inAccount, async (sources) => {
        await sources.cache(here);
        await saveDeviceCopy(sources, copy, {}, async () => {
          if (withSaveStates)
            await copyLocalSaveStates(here.projectId, copy, (snapshot) =>
              sources.cache(snapshot)
            );
        });
      });
      return copy.projectId;
    };
    const complete = await fallback(true);
    expect(await copyClaims()).toEqual([]);
    // Without the save state, nothing stored here names it: it stays held.
    const partial = await fallback(false);
    expect(await copyClaims()).toEqual([
      expect.stringContaining(ref.checksumSha256)
    ]);
    await destroy(partial);
    await destroy(here.projectId);
    await sweepOrphanedSources(Date.now() + 25 * HOUR);
    expect(await copyClaims()).toEqual([]);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    await destroy(complete);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('still holds it when the device copy could not be saved either', async () => {
    const ref = await putSourceBlob(bytesOf(`no fallback: ${kind}`));
    await putSourceBlob(uploadedBytes);
    const source = encryptedSource(kind, ref);
    await saveLocalProject(source);
    account(source, () => Promise.reject(new ApiError(401, 'Signed out.')));
    saving.fails = true;
    await expect(
      duplicate(source, async (sources) => {
        await sources.cache(source);
        await saveDeviceCopy(
          sources,
          duplicateProjectDocument(source, 'Bracket (copy)', USER),
          {},
          async () => undefined
        );
      })
    ).rejects.toThrow('Full');
    await destroy(source.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    // The account has the other file.
    expect(await hasSourceBlob(uploaded.checksumSha256)).toBe(false);
    await sweepOrphanedSources(Date.now() + 25 * HOUR);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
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
  const source = archivedSource();
  rememberEncryptedProject(source.projectId);
  const refusal = new ApiError(413, 'Too large.');
  account(source, () => Promise.reject(refusal));
  await expect(duplicate(source)).rejects.toBe(refusal);
  expect(await copyClaims()).toEqual([]);
});

describe('a plaintext copy, whose archived imports the account copies', () => {
  const lost = new TypeError('Failed to fetch');

  it('holds an import until the account shows it was archived', async () => {
    const source = archivedSource();
    await putSourceBlob(uploadedBytes);
    await saveLocalProject(source);
    const sent = account(source, () => Promise.reject(lost));
    // Not said to be only here: the account has the original's.
    await expect(duplicate(source)).rejects.toThrow(
      /^Failed to fetch .*without its imported files.*on this device within a day to upload any that are missing\.$/
    );
    expect(sent.mock.calls[0]![1]!.importSources).toHaveLength(1);
    await destroy(source.projectId);
    expect(await hasSourceBlob(uploaded.checksumSha256)).toBe(true);
    await sweepOrphanedSources(Date.now() + 25 * HOUR);
    expect(await hasSourceBlob(uploaded.checksumSha256)).toBe(false);
  });

  it('keeps the error of a lost answer when this device has no file to hold', async () => {
    const source = archivedSource();
    account(source, () => Promise.reject(lost));
    await expect(duplicate(source)).rejects.toBe(lost);
    expect(await copyClaims()).toEqual([]);
  });

  it('warns of nothing when only this device could not save the copy', async () => {
    const source = archivedSource();
    await putSourceBlob(uploadedBytes);
    await saveLocalProject(source);
    account(
      source,
      async () => {
        saving.fails = true;
      },
      // The answer names the copy's own archive.
      (document) =>
        JSON.parse(
          JSON.stringify(document).replaceAll(
            `artifact_local_${uploaded.checksumSha256}`,
            'artifact_of_the_copy'
          )
        ) as ProjectDocument
    );
    expect(await duplicate(source)).not.toContain('could not save the copy');
    expect(await copyClaims()).toEqual([]);
  });

  it('holds and warns of a picture, which the account does not copy', async () => {
    const ref = await putSourceBlob(bytesOf('plaintext picture'));
    await putSourceBlob(uploadedBytes);
    const source = withDeviceOnly(archivedSource(), 'picture', ref);
    await saveLocalProject(source);
    account(source, () => Promise.reject(lost));
    await expect(duplicate(source)).rejects.toThrow(
      /^Failed to fetch .*may still have stored .*within a day/
    );
    await destroy(source.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
  });
});
