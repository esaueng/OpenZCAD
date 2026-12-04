import { randomFillSync } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { toProjectId, type ArtifactRecord } from '@openzcad/shared';
import {
  archiveArtifact,
  type ArchiveArtifactTransport
} from './archiveArtifact';

const PROJECT = toProjectId('proj_archive');

function record(): ArtifactRecord {
  return {
    artifactId: 'art_one',
    projectId: PROJECT,
    kind: 'step-import',
    fileName: 'bracket.step',
    contentType: 'application/step',
    bytes: 10,
    checksumSha256: 'sha',
    createdAt: '2026-01-01T00:00:00.000Z'
  } as unknown as ArtifactRecord;
}

/**
 * A transport that reports the upload part by part and lets the test decide
 * when to cancel — the real thing is a multipart PUT loop that checks the
 * signal between parts.
 */
function transport(overrides: Partial<ArchiveArtifactTransport> = {}) {
  const uploadArtifact = vi.fn<ArchiveArtifactTransport['uploadArtifact']>(() =>
    Promise.resolve()
  );
  const uploadArtifactPart = vi.fn<
    ArchiveArtifactTransport['uploadArtifactPart']
  >((_session, _uploadId, partNumber) =>
    Promise.resolve({ partNumber, etag: `etag-${partNumber}` })
  );
  const api: ArchiveArtifactTransport = {
    uploadArtifact,
    createMultipartUpload: vi.fn(() => Promise.resolve({ uploadId: 'mp_1' })),
    uploadArtifactPart,
    completeMultipartUpload: vi.fn(() => Promise.resolve()),
    abortMultipartUpload: vi.fn(() => Promise.resolve()),
    createUploadSession: vi.fn(() =>
      Promise.resolve({
        session: {
          uploadSessionId: 'ups_1',
          artifactId: 'art_one',
          uploadUrl: '/api/uploads/ups_1/content'
        }
      })
    ) as unknown as ArchiveArtifactTransport['createUploadSession'],
    finalizeArtifact: vi.fn(() => Promise.resolve({ artifactId: 'art_one' })),
    getArtifactMetadata: vi.fn(() => Promise.resolve({ artifact: record() })),
    ...overrides
  };
  return { api, uploadArtifact, uploadArtifactPart };
}

it('uploads a compressible STEP source above the multipart threshold in one request', async () => {
  const { api, uploadArtifact } = transport();
  const text = `ISO-10303-21;\n/* ${'synthetic STEP line\n'.repeat(1024 * 1024)} */\nEND-ISO-10303-21;`;
  const body = new Blob([text], { type: 'model/step' });
  expect(body.size).toBeGreaterThan(16 * 1024 * 1024);
  const progress = vi.fn();
  await archiveArtifact(api, PROJECT, {
    fileName: 'large.step',
    contentType: 'model/step',
    kind: 'step-import',
    body,
    onUploadProgress: progress
  });
  expect(api.createMultipartUpload).not.toHaveBeenCalled();
  expect(uploadArtifact).toHaveBeenCalledOnce();
  const stored = uploadArtifact.mock.calls[0]![1];
  expect(stored.size).toBeLessThan(body.size / 10);
  expect(progress).toHaveBeenLastCalledWith(stored.size, stored.size);
});

/**
 * Cancelling an import used to leave its upload running.
 *
 * `runStepImport` has always handed an AbortSignal to the archive step, but
 * the app's implementation of that step did not declare the property, so it
 * was dropped without a type error. Archiving is the longest phase of an
 * import and the only one with a byte-accurate progress bar, so it is exactly
 * the phase a user reaches for Cancel during — and up to 128 MB kept going,
 * then finalized an artifact into the File menu after the card had said the
 * import was cancelled. A cancelled import prunes its local source, so the
 * finalized object was left owned by nothing.
 */
describe('archiving an artifact for an import that is cancelled', () => {
  it('stops the upload and finalizes nothing', async () => {
    const controller = new AbortController();
    const { api, uploadArtifact } = transport();
    uploadArtifact.mockImplementation(() => {
      controller.abort();
      return Promise.resolve();
    });

    await expect(
      archiveArtifact(api, PROJECT, {
        fileName: 'bracket.step',
        contentType: 'application/step',
        kind: 'step-import',
        body: new Blob(['solid']),
        signal: controller.signal
      })
    ).rejects.toThrow();

    // The artifact must not exist. An unfinalized session is swept by the
    // worker's expiry sweep; a finalized artifact is permanent.
    expect(api.finalizeArtifact).not.toHaveBeenCalled();
    expect(api.getArtifactMetadata).not.toHaveBeenCalled();
  });

  it('does not open an upload session when already cancelled', async () => {
    const { api } = transport();
    await expect(
      archiveArtifact(api, PROJECT, {
        fileName: 'bracket.step',
        contentType: 'application/step',
        kind: 'step-import',
        body: new Blob(['solid']),
        signal: AbortSignal.abort()
      })
    ).rejects.toThrow();
    expect(api.createUploadSession).not.toHaveBeenCalled();
  });

  it('hands the signal to the multipart loop, which stops between parts', async () => {
    const controller = new AbortController();
    const { api, uploadArtifactPart: part } = transport();
    part.mockImplementation((_session, _uploadId, partNumber) => {
      // Cancel while the transfer is genuinely in flight, which is what a
      // user watching the progress bar does.
      if (partNumber === 1) {
        controller.abort();
      }
      return Promise.resolve({ partNumber, etag: `etag-${partNumber}` });
    });

    await expect(
      archiveArtifact(api, PROJECT, {
        fileName: 'big.step',
        contentType: 'application/step',
        kind: 'step-import',
        // Incompressible bytes still take the real 16 MiB multipart route.
        body: new Blob([randomFillSync(new Uint8Array(17 * 1024 * 1024))]),
        signal: controller.signal
      })
    ).rejects.toThrow();

    // 17 MiB is two parts. The first was already in flight when Cancel
    // landed, and mid-request there is nothing to stop; the second never went
    // up at all. Without the signal both parts transfer.
    expect(part).toHaveBeenCalledTimes(1);
    expect(api.completeMultipartUpload).not.toHaveBeenCalled();
    expect(api.finalizeArtifact).not.toHaveBeenCalled();
    // The multipart state is cleaned up rather than left occupying the session.
    expect(api.abortMultipartUpload).toHaveBeenCalled();
  });

  it('still archives normally when nothing cancels', async () => {
    const { api } = transport();
    const stored = vi.fn();
    const artifactId = await archiveArtifact(
      api,
      PROJECT,
      {
        fileName: 'bracket.step',
        contentType: 'application/step',
        kind: 'step-import',
        body: new Blob(['solid'])
      },
      stored
    );
    expect(artifactId).toBe('art_one');
    expect(api.finalizeArtifact).toHaveBeenCalledOnce();
    expect(stored).toHaveBeenCalledWith(
      expect.objectContaining({ artifactId: 'art_one' })
    );
  });

  it('reports a finished archive to the project that started it', async () => {
    // The second e2e modeling case: an STL archive that outlives its project
    // must not prepend its record into whichever project's File menu is now
    // showing. The transport-level guard lives in `App.tsx archiveArtifact`,
    // which drops the callback when the open project moved on — this pins the
    // contract that callback implements: it fires for the owning project and
    // stays silent for any other.
    const owner = toProjectId('proj_import_origin');
    const seen: string[] = [];
    const onArtifactStored = (artifact: ArtifactRecord) => {
      // Mirrors `App.tsx`: the artifacts list is keyed to the OPEN project.
      if (artifact.projectId !== owner) {
        return;
      }
      seen.push(artifact.artifactId);
    };

    const stored = record();
    expect(stored.projectId).toBe(PROJECT);
    const owned = { ...stored, projectId: owner };
    const ownedTransport = transport({
      getArtifactMetadata: vi.fn(() => Promise.resolve({ artifact: owned }))
    });
    await archiveArtifact(
      ownedTransport.api,
      owner,
      {
        fileName: 'simple-block.stl',
        contentType: 'model/stl',
        kind: 'stl-import',
        body: new Blob(['solid'])
      },
      onArtifactStored
    );
    expect(seen).toEqual(['art_one']);

    // The same archive settling after a project switch: the record belongs to
    // the origin project, so the callback for the newly opened one drops it.
    const switchedOwner = toProjectId('proj_somewhere_else');
    const seenAfterSwitch: string[] = [];
    await archiveArtifact(
      ownedTransport.api,
      owner,
      {
        fileName: 'simple-block.stl',
        contentType: 'model/stl',
        kind: 'stl-import',
        body: new Blob(['solid'])
      },
      (artifact) => {
        if (artifact.projectId !== switchedOwner) {
          return;
        }
        seenAfterSwitch.push(artifact.artifactId);
      }
    );
    expect(seenAfterSwitch).toEqual([]);
  });
});

/**
 * ADR-024 Phase 4, content blobs: an end-to-end encrypted project's file
 * never reaches the plaintext upload routes. It becomes an encrypted blob
 * whose id is the artifact id, and no File-menu record follows.
 */
describe('archiving into an encrypted project', () => {
  it('hands the file to the encrypting transport and opens no plaintext session', async () => {
    const archiveEncrypted = vi.fn(() => Promise.resolve('a'.repeat(32)));
    const { api, uploadArtifact } = transport({ archiveEncrypted });
    const stored = vi.fn();
    const input = {
      fileName: 'bracket.step',
      contentType: 'model/step',
      kind: 'step-import' as const,
      body: new Blob(['ISO-10303-21;'])
    };
    await expect(archiveArtifact(api, PROJECT, input, stored)).resolves.toBe(
      'a'.repeat(32)
    );
    expect(archiveEncrypted).toHaveBeenCalledWith(PROJECT, input);
    expect(api.createUploadSession).not.toHaveBeenCalled();
    expect(uploadArtifact).not.toHaveBeenCalled();
    expect(api.finalizeArtifact).not.toHaveBeenCalled();
    expect(stored).not.toHaveBeenCalled();
  });
});
