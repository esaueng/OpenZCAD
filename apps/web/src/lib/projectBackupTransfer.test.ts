import { Blob as NodeBlob } from 'node:buffer';
import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { CommandManager, commandFactories } from '@openzcad/command-system';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import {
  addReferenceImage,
  createCheckpoint,
  createProjectDocument,
  importMeshBody,
  importStepBody
} from '@openzcad/document-core';
import {
  decodeImportedMeshPayload,
  encodeImportedMeshPayload,
  toUserId,
  toArtifactId,
  type ArtifactRecord,
  type ReferenceImageId
} from '@openzcad/shared';
import {
  api,
  beginEncryptCutover,
  E2EE_CUTOVER_UNRESOLVED_CODE,
  E2EE_FORMAT_MISMATCH_CODE,
  forgetEncryptedProject,
  rememberProjectFormats,
  treatProjectAsNotEncrypted
} from './api';
import { ENCRYPTED_PROJECT_PIN_FAILED_KEY } from './e2ee/encryptedProjectPins';
import {
  pageBlobReferences,
  setEncryptedBlobReader
} from './e2ee/blobReferences';
import {
  backupRetentionNote,
  createProjectBackup,
  readBackupResponse
} from './projectBackupTransfer';
import {
  importProjectCopy,
  backupSourceBytes,
  backupFileBytes,
  checksum,
  packBackupFile,
  parseProjectBackup
} from './projectBackup';
import {
  deleteLocalProject,
  listLocalProjects,
  loadLocalProject,
  loadLocalSaveState,
  loadProjectBackupFiles,
  loadProjectMeasurements,
  loadSourceBlob,
  putSourceBlob,
  saveImportedProject,
  saveLocalProject,
  saveProjectMeasurements
} from './localProjectStore';
import * as localProjectStore from './localProjectStore';
import { readSourceBodies } from './projectBackupWorkerClient';

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('Blob', NodeBlob);
  vi.spyOn(api, 'loadRevision').mockResolvedValue(null);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it('moves source blobs, restorable save states, measurements and files to an independent offline project', async () => {
  const bytes = new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;');
  const ref = await putSourceBlob(bytes);
  let document = createProjectDocument(
    'Reference import',
    toUserId('original')
  );
  document = importStepBody(document, {
    name: 'Imported STEP',
    sourceName: 'part.step',
    artifactId: 'artifact_local_source',
    stepSourceRef: ref
  }).document;
  document = createCheckpoint(document, 'Source save');
  await saveLocalProject(document);
  await saveProjectMeasurements({
    projectId: document.projectId,
    version: 1,
    updatedAt: new Date().toISOString(),
    measurements: [],
    display: { unit: 'mm', precision: 2, radialDisplay: 'diameter' }
  });
  const backup = await parseProjectBackup(
    await createProjectBackup(document, false)
  );
  expect(backup.sources).toHaveLength(1);
  expect(backup.saveStates).toHaveLength(1);
  expect(backup.measurements?.display.precision).toBe(2);
  backup.files.push(
    await packBackupFile(
      {
        artifactId: toArtifactId('artifact_binary'),
        projectId: document.projectId,
        kind: 'stl-import',
        name: 'binary.stl',
        contentType: 'model/stl',
        bytes: 3,
        objectKey: 'archive',
        metadata: {},
        createdAt: new Date().toISOString()
      },
      new Uint8Array([0, 255, 128]).buffer
    )
  );
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  // A new device has none of the source bytes or save states available elsewhere.
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy);
  const reopened = await loadLocalProject(copy.document.projectId);
  expect(reopened?.ownerUserId).toBe('new-owner');
  expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);
  expect(
    (
      await loadLocalSaveState(
        copy.document.projectId,
        document.checkpoints.at(-1)!.checkpointId
      )
    )?.projectId
  ).toBe(copy.document.projectId);
  expect(
    (await loadProjectMeasurements(copy.document.projectId))?.display.precision
  ).toBe(2);
  const again = await parseProjectBackup(
    await createProjectBackup(reopened!, false, undefined, {
      includeOriginalImports: true
    })
  );
  expect(again.sources).toEqual(copy.sources);
  expect(again.files).toEqual(copy.files);
  expect(again.saveStates).toEqual(copy.saveStates);
  expect(await listLocalProjects()).toHaveLength(1);
  await deleteLocalProject(copy.document.projectId);
  expect(await loadProjectBackupFiles(copy.document.projectId)).toEqual([]);
});

it('refuses unavailable archived files instead of exporting a partial project', async () => {
  const document = createProjectDocument('Cloud', toUserId('owner'));
  vi.spyOn(api, 'listArtifacts').mockRejectedValue(new Error('Offline'));
  await expect(createProjectBackup(document, true)).rejects.toThrow('Offline');
});

it('refuses missing source blobs and corrupt source checksums', async () => {
  const document = importStepBody(
    createProjectDocument('Missing', toUserId('owner')),
    {
      name: 'Missing STEP',
      sourceName: 'part.step',
      artifactId: 'artifact_source',
      stepSourceRef: {
        marker: 'openzcad-source-ref',
        version: 1,
        hashAlgorithm: 'sha256',
        checksumSha256: 'a'.repeat(64),
        logicalBytes: 2
      }
    }
  ).document;
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 2])))
  );
  await expect(createProjectBackup(document, false)).rejects.toThrow(
    'damaged STEP source'
  );
});

it('enforces streamed download limits even without content-length', async () => {
  await expect(
    readBackupResponse(new Response(new Uint8Array(10)), 5)
  ).rejects.toThrow('limit');
});

it('fits a gzip STEP source into a smaller bulk-export budget and still enforces the file limit', async () => {
  const bytes = new TextEncoder().encode(
    `ISO-10303-21;\n/* ${'synthetic STEP source '.repeat(2048)} */\nEND-ISO-10303-21;`
  );
  const ref = await putSourceBlob(bytes);
  const document = importStepBody(
    createProjectDocument('Budgeted source', toUserId('owner')),
    {
      name: 'STEP source',
      sourceName: 'part.step',
      artifactId: 'budget_source',
      stepSourceRef: ref
    }
  ).document;
  const text = await createProjectBackup(document, false, undefined, {
    localOnly: true,
    maxBytes: 4096
  });
  const backup = await parseProjectBackup(text);
  expect(backup.version).toBe(2);
  expect(backup.sources).toHaveLength(1);
  expect(backup.sources![0]).toMatchObject({
    encoding: 'gzip',
    sha256: ref.checksumSha256,
    logicalBytes: ref.logicalBytes
  });
  expect(new Blob([text]).size).toBeLessThan(bytes.byteLength / 4);
  expect(await backupSourceBytes(backup.sources![0]!)).toEqual(bytes);
  await expect(
    createProjectBackup(document, false, undefined, {
      localOnly: true,
      maxBytes: new Blob([text]).size - 1
    })
  ).rejects.toThrow('bulk-download memory budget');
  // The v1 layout with the same content identity still restores on an empty device.
  const rawV1 = await parseProjectBackup(
    JSON.stringify({
      ...backup,
      version: 1,
      sources: [
        {
          sha256: ref.checksumSha256,
          logicalBytes: bytes.length,
          base64: Buffer.from(bytes).toString('base64')
        }
      ]
    })
  );
  for (const saved of [rawV1, backup]) {
    globalThis.indexedDB = new IDBFactory();
    await saveImportedProject(importProjectCopy(saved, toUserId('new-owner')));
    expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);
  }

  const source = backup.sources![0]!;
  const zip = Buffer.from(source.base64, 'base64');
  for (const damaged of [
    { ...source, base64: zip.subarray(0, -4).toString('base64') },
    {
      ...source,
      base64: Buffer.concat([Buffer.from([0]), zip.subarray(1)]).toString(
        'base64'
      )
    },
    { ...source, logicalBytes: source.logicalBytes - 1 }
  ]) {
    await expect(
      parseProjectBackup(JSON.stringify({ ...backup, sources: [damaged] }))
    ).rejects.toThrow('Damaged STEP source: STEP source.');
  }
  await expect(
    parseProjectBackup(JSON.stringify({ ...backup, version: 1 }))
  ).rejects.toThrow('Invalid source blob.');
});

it('stores the sources a restore already decoded without decoding them on the page again', async () => {
  const bytes = new TextEncoder().encode(
    `ISO-10303-21;\n/* ${'decoded once '.repeat(512)} */\nEND-ISO-10303-21;`
  );
  const ref = await putSourceBlob(bytes);
  const document = importStepBody(
    createProjectDocument('Decoded once', toUserId('owner')),
    {
      name: 'STEP source',
      sourceName: 'part.step',
      artifactId: 'decoded_source',
      stepSourceRef: ref
    }
  ).document;
  const text = await createProjectBackup(document, false, undefined, {
    localOnly: true
  });
  // Validation hands over each source's verified bytes.
  const decodedSources = new Map<string, Uint8Array<ArrayBuffer>>();
  const backup = await parseProjectBackup(text, { decodedSources });
  expect([...decodedSources.keys()]).toEqual([ref.checksumSha256]);
  expect(decodedSources.get(ref.checksumSha256)).toEqual(bytes);

  // Base64 that cannot even be decoded: only the handed-over bytes can be
  // what gets stored.
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  copy.sources = copy.sources!.map((source) => ({ ...source, base64: '!' }));
  // As the worker client hands them over: recorded as verified.
  const handedOver = readSourceBodies([
    {
      sha256: ref.checksumSha256,
      body: new Blob([decodedSources.get(ref.checksumSha256)!])
    }
  ]);
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy, handedOver);
  expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);

  // Bytes of the right length the worker never verified, or verified under
  // another checksum, are not taken either: they would overwrite the shared
  // source record with the wrong content.
  const forged = new Uint8Array(bytes.length).fill(7);
  const otherChecksum = readSourceBodies([
    { sha256: 'f'.repeat(64), body: new Blob([forged]) }
  ]).get('f'.repeat(64))!;
  for (const body of [new Blob([forged]), otherChecksum]) {
    globalThis.indexedDB = new IDBFactory();
    await expect(
      saveImportedProject(copy, new Map([[ref.checksumSha256, body]]))
    ).rejects.toThrow('invalid base64');
    globalThis.indexedDB = new IDBFactory();
    await saveImportedProject(
      importProjectCopy(backup, toUserId('new-owner')),
      new Map([[ref.checksumSha256, body]])
    );
    expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);
  }

  // Bytes of another length are not taken: the page decodes the backup's own.
  globalThis.indexedDB = new IDBFactory();
  await expect(
    saveImportedProject(
      copy,
      new Map([[ref.checksumSha256, new Blob([bytes.subarray(1)])]])
    )
  ).rejects.toThrow('invalid base64');
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(
    importProjectCopy(backup, toUserId('new-owner')),
    new Map([[ref.checksumSha256, new Blob([bytes.subarray(1)])]])
  );
  expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);
});

it.each([undefined, 12000])(
  'bounds archived file reads with an optional declared size of %s',
  async (size) => {
    const document = createProjectDocument(
      'Budgeted archive',
      toUserId('owner')
    );
    vi.spyOn(api, 'listArtifacts').mockResolvedValue({
      artifacts: [
        {
          artifactId: toArtifactId('budgeted_export'),
          projectId: document.projectId,
          kind: 'step-export',
          name: 'part.step',
          contentType: 'application/step',
          bytes: size,
          objectKey: 'archive',
          metadata: {},
          createdAt: new Date().toISOString()
        }
      ]
    });
    const fetch = vi.fn(async () => new Response(new Uint8Array(12000)));
    vi.stubGlobal('fetch', fetch);
    await expect(
      createProjectBackup(document, true, undefined, { maxBytes: 4096 })
    ).rejects.toThrow(
      size === undefined
        ? 'remaining download size limit'
        : 'bulk-download memory budget'
    );
    expect(fetch).toHaveBeenCalledTimes(size === undefined ? 1 : 0);
  }
);

it('rolls back all companion data when a project import transaction fails', async () => {
  const document = createProjectDocument('Atomic', toUserId('owner'));
  const backup = importProjectCopy(
    await parseProjectBackup(await createProjectBackup(document, false)),
    toUserId('owner')
  );
  const original = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey
  ) {
    if (this.name === 'projectBackupFiles') throw new Error('Quota exhausted');
    return key === undefined
      ? original.call(this, value)
      : original.call(this, value, key);
  });
  await expect(saveImportedProject(backup)).rejects.toThrow('Quota exhausted');
  expect(await loadLocalProject(backup.document.projectId)).toBeNull();
  expect(await listLocalProjects()).toEqual([]);
});

async function referencedMeshProject() {
  const triangles = {
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2]
  };
  const bytes = encodeImportedMeshPayload(triangles);
  const ref = await putSourceBlob(bytes);
  const initial = createProjectDocument('Mesh archive', toUserId('owner'));
  const document = importMeshBody(initial, {
    name: 'Mesh',
    sourceName: 'scan.stl',
    artifactId: 'artifact_payload',
    triangleCount: 1,
    meshPayloadRef: ref
  }).document;
  const payload: ArtifactRecord = {
    artifactId: toArtifactId('artifact_payload'),
    projectId: document.projectId,
    kind: 'mesh-payload',
    name: 'scan.stl.ozmesh',
    contentType: 'application/octet-stream',
    bytes: bytes.length,
    objectKey: 'payload',
    metadata: {},
    createdAt: new Date().toISOString()
  };
  return { document, initial, bytes, ref, payload, triangles };
}

it('backs up a cloud mesh payload once as a source while keeping its original file', async () => {
  const { document, initial, bytes, ref, payload, triangles } =
    await referencedMeshProject();
  const originalBytes = new TextEncoder().encode('solid scan\nendsolid scan');
  const original: ArtifactRecord = {
    ...payload,
    artifactId: toArtifactId('artifact_original'),
    kind: 'stl-import',
    name: 'scan.stl',
    contentType: 'model/stl',
    bytes: originalBytes.length,
    objectKey: 'original'
  };
  vi.spyOn(api, 'listArtifacts').mockResolvedValue({
    artifacts: [payload, original]
  });
  vi.spyOn(api, 'loadRevision').mockResolvedValue(initial);
  const fetch = vi.fn(async () => new Response(originalBytes));
  vi.stubGlobal('fetch', fetch);
  const text = await createProjectBackup(document, true, undefined, {
    includeOriginalImports: true
  });
  const backup = await parseProjectBackup(text);
  expect(backup.files.map((file) => file.artifact.artifactId)).toEqual([
    'artifact_original'
  ]);
  expect(backup.sources).toHaveLength(1);
  expect(backup.sources![0]!.sha256).toBe(ref.checksumSha256);
  expect(text.split(backup.sources![0]!.base64)).toHaveLength(2);
  const duplicated = JSON.stringify({
    ...backup,
    files: [...backup.files, await packBackupFile(payload, bytes.buffer)]
  });
  expect(
    new NodeBlob([duplicated]).size - new NodeBlob([text]).size
  ).toBeGreaterThan(backup.sources![0]!.base64.length);
  expect(fetch).toHaveBeenCalledOnce();
  const signal = vi.mocked(globalThis.fetch).mock.calls[0]?.[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(fetch).toHaveBeenCalledWith(
    '/api/artifacts/artifact_original/download',
    { signal }
  );

  // A new device restores the payload even though it has no file entry, and
  // rebuilding still gets exactly the imported triangles.
  globalThis.indexedDB = new IDBFactory();
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  await saveImportedProject(copy);
  const restored = await loadSourceBlob(ref.checksumSha256);
  expect(restored).toEqual(bytes);
  expect(Array.from(decodeImportedMeshPayload(restored!).vertices)).toEqual(
    triangles.vertices
  );
  const restoredFiles = await loadProjectBackupFiles(copy.document.projectId);
  expect(restoredFiles).toHaveLength(1);
  expect(restoredFiles[0]!.artifact.name).toBe('scan.stl');
  expect(backupFileBytes(restoredFiles[0]!)).toEqual(originalBytes);
});

it('downloads a missing cloud mesh payload once into sources instead of files too', async () => {
  const { document, initial, bytes, ref, payload } =
    await referencedMeshProject();
  globalThis.indexedDB = new IDBFactory();
  vi.spyOn(api, 'listArtifacts').mockResolvedValue({ artifacts: [payload] });
  vi.spyOn(api, 'loadRevision').mockResolvedValue(initial);
  const fetch = vi.fn(async () => new Response(bytes));
  vi.stubGlobal('fetch', fetch);
  const backup = await parseProjectBackup(
    await createProjectBackup(document, true)
  );
  expect(backup.files).toEqual([]);
  expect(backup.sources).toHaveLength(1);
  expect(backup.sources![0]!.sha256).toBe(await checksum(bytes));
  expect(backup.sources![0]!.logicalBytes).toBe(ref.logicalBytes);
  expect(fetch).toHaveBeenCalledOnce();
  const signal = vi.mocked(globalThis.fetch).mock.calls[0]?.[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  expect(fetch).toHaveBeenCalledWith(
    '/api/artifacts/artifact_payload/download',
    { signal }
  );
});

it('uses an older backup payload file when the local source cache misses', async () => {
  const { document, bytes, ref, payload } = await referencedMeshProject();
  const older = await parseProjectBackup(
    await createProjectBackup(document, false)
  );
  older.files.push(await packBackupFile(payload, bytes.buffer));
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(older);
  vi.spyOn(localProjectStore, 'loadSourceBlob').mockResolvedValue(null);
  const fetch = vi.fn(() => {
    throw new Error('An offline backup must use its stored payload file.');
  });
  vi.stubGlobal('fetch', fetch);
  const backup = await parseProjectBackup(
    await createProjectBackup(document, false)
  );
  expect(backup.files).toEqual([]);
  expect(backup.sources).toHaveLength(1);
  expect(backup.sources![0]!.sha256).toBe(ref.checksumSha256);
  expect(fetch).not.toHaveBeenCalled();
});

it('carries reference-image pictures as sources and refuses a backup without them', async () => {
  const bytes = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9
  ]);
  const ref = await putSourceBlob(bytes);
  const document = addReferenceImage(
    createProjectDocument('Traced', toUserId('owner')),
    {
      image: {
        imageId: 'rimg_backup' as ReferenceImageId,
        name: 'Plan',
        contentType: 'image/png',
        source: ref,
        artifactId: toArtifactId('artifact_local_plan'),
        pixelWidth: 4,
        pixelHeight: 2,
        plane: { type: 'canonical', plane: 'XY', offset: 0 },
        center: { u: 0, v: 0 },
        rotationDeg: 0,
        width: 40,
        opacity: 0.5
      }
    }
  );
  await saveLocalProject(document);
  const text = await createProjectBackup(document, false);
  const backup = await parseProjectBackup(text);
  expect(backup.sources?.map((source) => source.sha256)).toEqual([
    ref.checksumSha256
  ]);
  // Restored on a device that never saw the picture, the bytes come along.
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy);
  expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);
  // A backup whose picture is missing would restore a blank image: refused.
  const stripped = JSON.parse(text) as { sources: unknown[] };
  stripped.sources = [];
  await expect(parseProjectBackup(JSON.stringify(stripped))).rejects.toThrow(
    'Missing image: Plan'
  );
});

/**
 * ADR-024 Phase 4, content blobs: an encrypted project lists no stored
 * files, and its sources are blobs this page decrypts with the keys from
 * the verified document, never plaintext downloads.
 */
it('backs up an encrypted project’s sources through its blob reader', async () => {
  const bytes = new TextEncoder().encode('ISO-10303-21;\nEND-ISO-10303-21;');
  const blobId = 'c'.repeat(32);
  let document = createProjectDocument('Encrypted', toUserId('owner'));
  document = importStepBody(document, {
    name: 'Imported STEP',
    sourceName: 'part.step',
    artifactId: blobId,
    stepSourceRef: {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: await checksum(bytes),
      logicalBytes: bytes.byteLength
    }
  }).document;
  rememberProjectFormats([{ projectId: document.projectId, storageFormat: 2 }]);
  pageBlobReferences.remember(document.projectId, {
    blobId,
    kind: 'import-source',
    key: new Uint8Array(32),
    ciphertextHash: new Uint8Array(32),
    plaintextLength: bytes.byteLength
  });
  const reader = vi.fn(async () => new Uint8Array(bytes));
  setEncryptedBlobReader(reader);
  const listArtifacts = vi.spyOn(api, 'listArtifacts');
  // Save states come through the encrypted store; none are kept here.
  vi.spyOn(api, 'loadRevision').mockResolvedValue(null);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    const backup = await parseProjectBackup(
      await createProjectBackup(document, true)
    );
    expect(backup.sources!.map((source) => source.sha256)).toEqual([
      await checksum(bytes)
    ]);
    expect(reader).toHaveBeenCalledOnce();
    expect(listArtifacts).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    setEncryptedBlobReader(null);
    pageBlobReferences.clear();
    forgetEncryptedProject(document.projectId);
  }
});

it('includes encrypted archived exports in a bulk backup without plaintext requests', async () => {
  const document = createProjectDocument('Encrypted export', toUserId('owner'));
  const blobId = 'd'.repeat(32);
  const bytes = new TextEncoder().encode('exported STEP bytes');
  rememberProjectFormats([{ projectId: document.projectId, storageFormat: 2 }]);
  pageBlobReferences.remember(document.projectId, {
    blobId,
    kind: 'export',
    key: new Uint8Array(32),
    ciphertextHash: new Uint8Array(32),
    plaintextLength: bytes.length
  });
  const reader = vi.fn(async () => bytes);
  setEncryptedBlobReader(reader);
  vi.spyOn(api, 'listArtifacts').mockResolvedValue({
    artifacts: [
      {
        artifactId: toArtifactId(blobId),
        projectId: document.projectId,
        kind: 'step-export',
        name: 'model.step',
        contentType: 'application/step',
        objectKey: '',
        bytes: bytes.length,
        createdAt: new Date().toISOString(),
        metadata: {}
      }
    ]
  });
  vi.spyOn(api, 'loadRevision').mockResolvedValue(null);
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  try {
    const backup = await parseProjectBackup(
      await createProjectBackup(document, true, null, {
        includeEncryptedFiles: true
      })
    );
    expect(backup.files).toHaveLength(1);
    expect(backupFileBytes(backup.files[0]!)).toEqual(bytes);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    setEncryptedBlobReader(null);
    pageBlobReferences.clear();
    forgetEncryptedProject(document.projectId);
  }
});

it('stores canonical STEP bytes once without downloading a duplicate original, including saved history', async () => {
  const bytes = new TextEncoder().encode(
    'ISO-10303-21;\n' + 'source'.repeat(2048) + '\nEND-ISO-10303-21;'
  );
  const ref = await putSourceBlob(bytes);
  let document = importStepBody(
    createProjectDocument('Deduplicated STEP', toUserId('owner')),
    {
      name: 'Part',
      sourceName: 'part.step',
      artifactId: 'artifact_step',
      stepSourceRef: ref
    }
  ).document;
  document = createCheckpoint(document, 'Source checkpoint');
  await saveLocalProject(document);
  const artifact: ArtifactRecord = {
    artifactId: toArtifactId('artifact_step'),
    projectId: document.projectId,
    kind: 'step-import',
    name: 'part.step',
    contentType: 'model/step',
    objectKey: 'fixture',
    bytes: bytes.length,
    metadata: {},
    createdAt: new Date().toISOString()
  };
  vi.spyOn(api, 'listArtifacts').mockResolvedValue({ artifacts: [artifact] });
  const fetch = vi
    .fn()
    .mockRejectedValue(
      new Error('A duplicate original must not be downloaded')
    );
  vi.stubGlobal('fetch', fetch);
  const text = await createProjectBackup(document, true);
  const backup = await parseProjectBackup(text);
  expect(backup.files).toEqual([]);
  expect(backup.sources).toHaveLength(1);
  expect(backup.saveStates).toHaveLength(1);
  expect(text.split(backup.sources![0]!.base64)).toHaveLength(2);
  expect(fetch).not.toHaveBeenCalled();
  const duplicated = JSON.stringify({
    ...backup,
    files: [await packBackupFile(artifact, bytes.buffer)]
  });
  expect(new Blob([duplicated]).size - new Blob([text]).size).toBeGreaterThan(
    backup.sources![0]!.base64.length
  );
  // The smaller file remains independently restorable on a new device.
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy);
  expect(await loadSourceBlob(ref.checksumSha256)).toEqual(bytes);
});

it('externalizes legacy embedded STEP text throughout commands and undo without altering the input', async () => {
  const stepText =
    'ISO-10303-21;\n' + 'legacy-source'.repeat(2048) + '\nEND-ISO-10303-21;';
  const manager = new CommandManager(
    createProjectDocument('Legacy STEP', toUserId('owner'))
  );
  manager.execute(
    commandFactories.importStep({
      name: 'Part',
      sourceName: 'part.step',
      artifactId: 'artifact_missing',
      stepText
    })
  );
  const document = manager.document;
  const original = JSON.stringify(document);
  const result = await createProjectBackup(document, false);
  const backup = await parseProjectBackup(result);
  expect(backup.sources).toHaveLength(1);
  expect(JSON.stringify(backup.document)).not.toContain('stepText');
  expect(JSON.stringify(document)).toBe(original);
  expect(new Blob([result]).size).toBeLessThan(new Blob([original]).size);
});

it('makes original mesh interchange files optional while always retaining their rebuild payload', async () => {
  const bytes = encodeImportedMeshPayload({
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2]
  });
  const ref = await putSourceBlob(bytes);
  const document = importMeshBody(
    createProjectDocument('Optional original', toUserId('owner')),
    {
      name: 'Scan',
      sourceName: 'scan.obj',
      artifactId: 'artifact_payload',
      triangleCount: 1,
      meshPayloadRef: ref
    }
  ).document;
  const original: ArtifactRecord = {
    artifactId: toArtifactId('artifact_original'),
    projectId: document.projectId,
    kind: 'mesh-import',
    name: 'scan.obj',
    objectKey: 'fixture',
    contentType: 'text/plain',
    createdAt: new Date().toISOString(),
    metadata: {}
  };
  vi.spyOn(api, 'listArtifacts').mockResolvedValue({ artifacts: [original] });
  const fetch = vi.fn(async () => new Response('original OBJ file'));
  vi.stubGlobal('fetch', fetch);
  const compact = await parseProjectBackup(
    await createProjectBackup(document, true)
  );
  expect(compact.files).toEqual([]);
  expect(compact.sources).toHaveLength(1);
  expect(fetch).not.toHaveBeenCalled();
  const complete = await parseProjectBackup(
    await createProjectBackup(document, true, undefined, {
      includeOriginalImports: true
    })
  );
  expect(complete.sources).toEqual(compact.sources);
  expect(complete.files).toHaveLength(1);
  expect(fetch).toHaveBeenCalledOnce();
});

it.each([true, false])(
  'preserves a requested STEP original only when it differs from canonical rebuild bytes (identical=%s)',
  async (identical) => {
    const canonical = new TextEncoder().encode('canonical STEP rebuild bytes');
    const original = identical
      ? canonical
      : new TextEncoder().encode('distinct original STEP header and data');
    const ref = await putSourceBlob(canonical);
    const document = importStepBody(
      createProjectDocument('Optional STEP original', toUserId('owner')),
      {
        name: 'Part',
        sourceName: 'part.step',
        artifactId: 'artifact_original_step',
        stepSourceRef: ref
      }
    ).document;
    vi.spyOn(api, 'listArtifacts').mockResolvedValue({
      artifacts: [
        {
          artifactId: toArtifactId('artifact_original_step'),
          projectId: document.projectId,
          kind: 'step-import',
          name: 'part.step',
          objectKey: 'fixture',
          bytes: original.length,
          contentType: 'model/step',
          createdAt: new Date().toISOString(),
          metadata: {}
        }
      ]
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(original))
    );
    const backup = await parseProjectBackup(
      await createProjectBackup(document, true, undefined, {
        includeOriginalImports: true
      })
    );
    expect(backup.sources).toHaveLength(1);
    expect(backup.files).toHaveLength(identical ? 0 : 1);
    if (!identical) expect(backupFileBytes(backup.files[0]!)).toEqual(original);
  }
);

it('refuses a cloud backup while this device cannot tell which projects are encrypted', async () => {
  const document = createProjectDocument('Plain', toUserId('user_backup'));
  // An earlier load could not save a pin: every project is held encrypted,
  // so a cloud backup cannot know which files belong in it.
  window.localStorage.setItem(ENCRYPTED_PROJECT_PIN_FAILED_KEY, '1');
  try {
    vi.resetModules();
    const { createProjectBackup: backupAfterReload } =
      await import('./projectBackupTransfer');
    const { E2EE_PIN_STORAGE_UNAVAILABLE_CODE } = await import('./api');
    await expect(backupAfterReload(document, true)).rejects.toMatchObject({
      code: E2EE_PIN_STORAGE_UNAVAILABLE_CODE
    });
    // A local-only backup does not depend on the cloud format.
    await expect(backupAfterReload(document, false)).resolves.toContain(
      'openzcad-project'
    );
  } finally {
    window.localStorage.removeItem(ENCRYPTED_PROJECT_PIN_FAILED_KEY);
  }
});

it('refuses a cloud backup of a project whose switch to encryption did not finish here', async () => {
  const document = createProjectDocument('Switching', toUserId('user_backup'));
  beginEncryptCutover(document.projectId);
  const listArtifacts = vi.spyOn(api, 'listArtifacts');
  try {
    // A complete backup cannot tell which files the account stores.
    const refused = createProjectBackup(document, true);
    await expect(refused).rejects.toMatchObject({
      code: E2EE_CUTOVER_UNRESOLVED_CODE
    });
    await expect(refused).rejects.toThrow(/export the copy on this device/);
    expect(listArtifacts).not.toHaveBeenCalled();
    // What this device holds can still be exported.
    const local = await createProjectBackup(document, true, undefined, {
      localOnly: true
    });
    expect(JSON.parse(local)).toMatchObject({
      format: 'openzcad-project',
      document: { projectId: document.projectId }
    });
  } finally {
    listArtifacts.mockRestore();
    treatProjectAsNotEncrypted(document.projectId, { confirmedByOwner: true });
  }
});

it('refuses a cloud backup of a project the account lists otherwise than this device keeps it', async () => {
  const document = createProjectDocument('Disagreed', toUserId('user_backup'));
  rememberProjectFormats([{ projectId: document.projectId, storageFormat: 2 }]);
  rememberProjectFormats([{ projectId: document.projectId, storageFormat: 1 }]);
  try {
    await expect(createProjectBackup(document, true)).rejects.toMatchObject({
      code: E2EE_FORMAT_MISMATCH_CODE
    });
    await expect(
      createProjectBackup(document, true, undefined, { localOnly: true })
    ).resolves.toContain('openzcad-project');
  } finally {
    forgetEncryptedProject(document.projectId);
  }
});

it('refuses a backup copy whose embedded mesh states payload units (I03)', async () => {
  let document = createProjectDocument('Inline mesh', toUserId('original'));
  document = importMeshBody(document, {
    name: 'Triangle',
    sourceName: 'triangle.stl',
    artifactId: 'artifact_local_triangle',
    triangleCount: 1,
    vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    indices: [0, 1, 2]
  }).document;
  await saveLocalProject(document);
  const text = await createProjectBackup(document, false);
  // A backup holding the triangles embedded, as older backups do.
  const embedded = (payloadUnits?: string) => {
    const backup = JSON.parse(text) as {
      document: { nodes: Record<string, { kind: string; data?: object }> };
    };
    for (const node of Object.values(backup.document.nodes))
      if (node.kind === 'feature') {
        const { meshPayloadRef: _ref, ...data } = node.data as {
          meshPayloadRef?: unknown;
        };
        node.data = {
          ...data,
          vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
          indices: [0, 1, 2],
          ...(payloadUnits ? { payloadUnits } : {})
        };
      }
    return JSON.stringify(backup);
  };
  expect(() =>
    importProjectCopy(JSON.parse(embedded()) as never, toUserId('new-owner'))
  ).not.toThrow();
  // Embedded triangles are always in document units; storage refuses the
  // field beside them, so the copy must not be made at all.
  const backup = await parseProjectBackup(embedded('mm'));
  expect(() => importProjectCopy(backup, toUserId('new-owner'))).toThrow(
    /invalid imported mesh data/
  );
});

/** A STEP payload, distinct per `tag`. */
function stepBytes(tag: string): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    `ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('${tag}'),'2;1');\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;`
  );
}

/** The backup with one byte of source `sha256` changed, its length and checksum kept. */
function withCorruptedSource(text: string, sha256: string): string {
  const backup = JSON.parse(text) as {
    sources: { sha256: string; base64: string }[];
  };
  const source = backup.sources.find((entry) => entry.sha256 === sha256)!;
  const bytes = Buffer.from(source.base64, 'base64');
  bytes[bytes.length - 2] = bytes[bytes.length - 2]! ^ 0xff;
  source.base64 = bytes.toString('base64');
  return JSON.stringify(backup);
}

it('labels an IGES import source as its STEP translation, and restores the same import (#2380)', async () => {
  const translation = stepBytes('IGES B-rep restated');
  const native = stepBytes('native');
  const translationRef = await putSourceBlob(translation);
  const nativeRef = await putSourceBlob(native);
  let document = createProjectDocument('IGES plate', toUserId('owner'));
  document = importStepBody(document, {
    name: 'Plate',
    sourceName: 'plate.igs',
    artifactId: 'artifact_local_plate',
    stepSourceRef: translationRef
  }).document;
  document = importStepBody(document, {
    name: 'Block',
    sourceName: 'block.step',
    artifactId: 'artifact_local_block',
    stepSourceRef: nativeRef
  }).document;
  await saveLocalProject(document);
  const text = await createProjectBackup(document, false);
  const backup = await parseProjectBackup(text);
  const bySha = new Map(
    backup.sources!.map((source) => [source.sha256, source])
  );
  const igesSource = bySha.get(translationRef.checksumSha256)!;
  const stepSource = bySha.get(nativeRef.checksumSha256)!;
  // The recorded format is the format of the stored bytes, and the IGES
  // import says its original file is not among them.
  expect(backupFileBytes(igesSource)).toEqual(translation);
  expect(igesSource.contentType).toBe('model/step');
  expect(igesSource.translatedFrom).toEqual({
    format: 'iges',
    sourceName: 'plate.igs'
  });
  // A native STEP import holds the bytes that were imported, and says no more.
  expect(backupFileBytes(stepSource)).toEqual(native);
  expect(stepSource.contentType).toBe('model/step');
  expect(stepSource).not.toHaveProperty('translatedFrom');
  expect(backupRetentionNote(backup.sources)).toBe(
    ' plate.igs is included as its exact STEP translation; the original IGES file is not stored.'
  );

  const copy = importProjectCopy(backup, toUserId('new-owner'));
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy);
  const reopened = (await loadLocalProject(copy.document.projectId))!;
  const imports = (candidate: typeof document) =>
    Object.values(candidate.nodes)
      .filter((node) => node.kind === 'feature')
      .map((node) =>
        node.kind === 'feature' && node.data.featureKind === 'imported-step'
          ? {
              name: node.name,
              sourceName: node.data.sourceName,
              stepSourceRef: node.data.stepSourceRef,
              solidIndices: node.data.solidIndices
            }
          : null
      );
  expect(imports(reopened)).toEqual(imports(document));
  expect(await loadSourceBlob(translationRef.checksumSha256)).toEqual(
    translation
  );
  expect(await loadSourceBlob(nativeRef.checksumSha256)).toEqual(native);
  // And the restored project backs up to the same labelled sources.
  const again = await parseProjectBackup(
    await createProjectBackup(reopened, false)
  );
  expect(again.sources).toEqual(backup.sources);
});

/** A project with one import per name, all reading the same STEP bytes. */
async function sharedSourceBackup(
  sourceNames: readonly string[],
  { oneArchive = false }: { oneArchive?: boolean } = {}
) {
  const bytes = stepBytes('shared translation');
  const ref = await putSourceBlob(bytes);
  let document = createProjectDocument('Shared source', toUserId('owner'));
  for (const [index, sourceName] of sourceNames.entries())
    document = importStepBody(document, {
      name: `Import ${index + 1}`,
      sourceName,
      // A duplicate maps equal bytes to one archive for every import.
      artifactId: oneArchive
        ? 'artifact_local_shared'
        : `artifact_local_shared_${index}`,
      stepSourceRef: ref
    }).document;
  await saveLocalProject(document);
  const backup = await parseProjectBackup(
    await createProjectBackup(document, false)
  );
  return { backup, bytes, ref, document };
}

it.each([
  ['a native STEP import first', ['block.step', 'plate.igs'], false],
  ['the IGES import first', ['plate.igs', 'block.step'], false],
  [
    'a native STEP import first, one archive',
    ['block.step', 'plate.igs'],
    true
  ],
  ['the IGES import first, one archive', ['plate.igs', 'block.step'], true]
] as const)(
  'keeps one source and its IGES provenance with %s (#2430)',
  async (_order, names, oneArchive) => {
    const { backup, bytes, ref } = await sharedSourceBackup(names, {
      oneArchive
    });
    // One payload serves both imports...
    expect(backup.sources).toHaveLength(1);
    const [source] = backup.sources!;
    expect(source!.sha256).toBe(ref.checksumSha256);
    expect(backupFileBytes(source!)).toEqual(bytes);
    expect(source!.contentType).toBe('model/step');
    // ...and still says the IGES import's original is not stored, whichever
    // import the writer met first.
    expect(source!.translatedFrom).toEqual({
      format: 'iges',
      sourceName: 'plate.igs'
    });
    expect(backupRetentionNote(backup.sources)).toBe(
      ' plate.igs is included as its exact STEP translation; the original IGES file is not stored.'
    );
  }
);

it('names every IGES import whose translation one source holds (#2430)', async () => {
  const { backup } = await sharedSourceBackup([
    'plate.igs',
    'block.step',
    'plate copy.IGES',
    'plate.igs'
  ]);
  expect(backup.sources).toHaveLength(1);
  expect(backup.sources![0]!.translatedFrom).toEqual({
    format: 'iges',
    sourceName: 'plate.igs',
    sourceNames: ['plate.igs', 'plate copy.IGES']
  });
  expect(backupRetentionNote(backup.sources)).toBe(
    ' 2 IGES imports are included as their exact STEP translations; the original IGES files are not stored.'
  );
  // The restored copy holds the bytes once and backs up to the same label.
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy);
  const reopened = (await loadLocalProject(copy.document.projectId))!;
  const again = await parseProjectBackup(
    await createProjectBackup(reopened, false)
  );
  expect(again.sources).toEqual(backup.sources);
});

it('names the import whose source has invalid base64, not only the decoder (#2430)', async () => {
  const { backup, document } = await sharedSourceBackup(['plate.igs']);
  // Small STEP stays raw, which is where the decoder threw first.
  expect(backup.sources![0]!.encoding).toBeUndefined();
  const damaged = JSON.parse(JSON.stringify(backup)) as {
    sources: { base64: string }[];
  };
  damaged.sources[0]!.base64 = `${damaged.sources[0]!.base64.slice(0, -4)}*@#!`;
  await expect(parseProjectBackup(JSON.stringify(damaged))).rejects.toThrow(
    'Damaged STEP source: Import 1. Export a new backup from the original project if you still have it.'
  );
  // An archived file says which one it is, too.
  const withFile = JSON.parse(JSON.stringify(backup)) as {
    files: Awaited<ReturnType<typeof packBackupFile>>[];
  };
  const file = await packBackupFile(
    {
      artifactId: toArtifactId('artifact_exported'),
      projectId: document.projectId,
      kind: 'step-export',
      name: 'exported.step',
      contentType: 'model/step',
      bytes: 3,
      objectKey: 'archive',
      metadata: {},
      createdAt: new Date().toISOString()
    },
    new Uint8Array([1, 2, 3]).buffer
  );
  withFile.files = [{ ...file, base64: 'AQI%' }];
  await expect(parseProjectBackup(JSON.stringify(withFile))).rejects.toThrow(
    'Archived file is damaged: exported.step'
  );
});

it('restores a backup written before sources carried a content type', async () => {
  const ref = await putSourceBlob(stepBytes('legacy'));
  const document = importStepBody(
    createProjectDocument('Legacy IGES', toUserId('owner')),
    {
      name: 'Plate',
      sourceName: 'plate.iges',
      artifactId: 'artifact_local_plate',
      stepSourceRef: ref
    }
  ).document;
  await saveLocalProject(document);
  const legacy = JSON.parse(await createProjectBackup(document, false)) as {
    sources: Record<string, unknown>[];
  };
  for (const source of legacy.sources) {
    delete source.contentType;
    delete source.translatedFrom;
  }
  const backup = await parseProjectBackup(JSON.stringify(legacy));
  const copy = importProjectCopy(backup, toUserId('new-owner'));
  globalThis.indexedDB = new IDBFactory();
  await saveImportedProject(copy);
  expect(await loadSourceBlob(ref.checksumSha256)).toEqual(stepBytes('legacy'));
});

it('names the import whose source is damaged, for each of several (#2098)', async () => {
  const first = await putSourceBlob(stepBytes('first'));
  const second = await putSourceBlob(stepBytes('second'));
  let document = createProjectDocument('Two imports', toUserId('owner'));
  document = importStepBody(document, {
    name: 'Reference A',
    sourceName: 'a.step',
    artifactId: 'artifact_local_a',
    stepSourceRef: first
  }).document;
  document = importStepBody(document, {
    name: 'Reference B',
    sourceName: 'b.step',
    artifactId: 'artifact_local_b',
    stepSourceRef: second
  }).document;
  await saveLocalProject(document);
  const text = await createProjectBackup(document, false);
  await expect(
    parseProjectBackup(withCorruptedSource(text, first.checksumSha256))
  ).rejects.toThrow(
    'Damaged STEP source: Reference A. Export a new backup from the original project if you still have it.'
  );
  await expect(
    parseProjectBackup(withCorruptedSource(text, second.checksumSha256))
  ).rejects.toThrow('Damaged STEP source: Reference B.');
  // A source nothing uses is identified by its position and checksum.
  const unused = JSON.parse(text) as {
    sources: { sha256: string; base64: string; logicalBytes: number }[];
  };
  const stray = stepBytes('stray');
  unused.sources.push({
    sha256: await checksum(stray),
    base64: Buffer.from(stray).toString('base64'),
    logicalBytes: stray.length
  });
  const straySha = unused.sources[2]!.sha256;
  await expect(
    parseProjectBackup(withCorruptedSource(JSON.stringify(unused), straySha))
  ).rejects.toThrow(
    `Damaged source blob 3 of 3 (SHA-256 ${straySha.slice(0, 12)}…)`
  );
});

it('names a damaged mesh payload by its import (#2098)', async () => {
  const { document, ref } = await referencedMeshProject();
  const text = await createProjectBackup(document, false);
  const mesh = Object.values(document.nodes).find(
    (node) =>
      node.kind === 'feature' && node.data.featureKind === 'imported-mesh'
  )!;
  await expect(
    parseProjectBackup(withCorruptedSource(text, ref.checksumSha256))
  ).rejects.toThrow(`Damaged mesh data: ${mesh.name}.`);
});
