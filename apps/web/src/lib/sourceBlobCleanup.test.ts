import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import {
  addReferenceImage,
  createProjectDocument,
  importStepBody
} from '@openzcad/document-core';
import {
  createReferenceImageId,
  DEFAULT_PROJECT_ORGANIZATION,
  toArtifactId,
  toProjectId,
  toUserId,
  type ImportedSourceReference,
  type ProjectDocument
} from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DirectEditFixture } from './directEditFixture';
import {
  listInteractionDiagnostics,
  recordInteractionDiagnostic
} from './interactionDiagnostics';
import {
  ALIAS_STORE_NAME,
  deleteLocalProject,
  hasSourceBlob,
  loadLocalProject,
  localDeletionCleanup,
  purgeExpiredLocalProjects,
  putSourceBlob,
  putSourceBlobIfAbsent,
  releaseSourceBlobClaim,
  saveLocalProject,
  saveLocalProjectOrganization,
  scopedTransaction,
  settled
} from './localProjectStore';
import { rekeyLocalProject } from './projectIdentityTransfer';
import { SOURCE_VIEW_LOCK_PREFIX } from './sourceBlobClaims';
import {
  MAX_SOURCES_PER_SWEEP,
  ORPHAN_SOURCE_GRACE_MS,
  SOURCE_SWEEP_INTERVAL_MS,
  sweepOrphanedSources
} from './sourceBlobCleanup';
import {
  createStepTranslationStore,
  listStepTranslations
} from './stepTranslationStore';

const CLAIMS = 'sourceBlobClaims';
const HOUR = 60 * 60 * 1000;

const bytesOf = (text: string) =>
  new TextEncoder().encode(`ISO-10303-21; /* ${text} */`);

function blank(id: string): ProjectDocument {
  return {
    ...createProjectDocument(id, toUserId('user-1')),
    projectId: toProjectId(id)
  };
}

function importing(id: string, ref: ImportedSourceReference): ProjectDocument {
  return importStepBody(blank(id), {
    name: 'Frame',
    artifactId: 'artifact_local_frame',
    sourceName: 'frame.step',
    stepSourceRef: ref
  }).document;
}

function picturing(id: string, ref: ImportedSourceReference): ProjectDocument {
  return addReferenceImage(blank(id), {
    image: {
      imageId: createReferenceImageId(),
      name: 'Sketch',
      contentType: 'image/png',
      source: ref,
      artifactId: toArtifactId('artifact_local_picture'),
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

/** Files `document` as a save state of `projectId`. */
function saveState(projectId: string, document: ProjectDocument) {
  return scopedTransaction(
    'readwrite',
    ['projectCheckpointDocuments'],
    async (store) => {
      store('projectCheckpointDocuments').put({
        projectId,
        checkpointId: 'checkpoint_1',
        revisionId: 'revision_1',
        documentVersion: 1,
        createdAt: '2026-12-01T00:00:00.000Z',
        reason: 'Saved',
        document
      });
    }
  );
}

function claimKeys(): Promise<IDBValidKey[]> {
  return scopedTransaction('readonly', [CLAIMS], (store) =>
    settled(store(CLAIMS).getAllKeys())
  );
}

async function destroy(projectId: string): Promise<void> {
  await deleteLocalProject(projectId);
  await localDeletionCleanup();
}

/** Makes `navigator.locks` report `held`, granting every request. */
function stubLocks(held: string[] = []): void {
  vi.stubGlobal(
    'navigator',
    Object.create(navigator, {
      locks: {
        value: {
          query: async () => ({ held: held.map((name) => ({ name })) }),
          request: (
            name: string,
            options: unknown,
            action?: (lock: unknown) => unknown
          ) => {
            if (typeof options === 'function') {
              held.push(name);
              return (options as () => unknown)();
            }
            return action!({ name });
          }
        }
      }
    }) as Navigator
  );
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
});

afterEach(async () => {
  await localDeletionCleanup();
  vi.unstubAllGlobals();
});

describe('deleting a project for good', () => {
  it('deletes the source only it used, even right after the import', async () => {
    // The import's claim outlives its commit; it is this project's own.
    const { ref } = await putSourceBlobIfAbsent(bytesOf('only one'), {
      claimId: 'import-a',
      projectId: 'proj-a'
    });
    await saveLocalProject(importing('proj-a', ref));

    await destroy('proj-a');

    expect(await loadLocalProject('proj-a')).toBeNull();
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
    expect(await claimKeys()).toEqual([]);
  });

  it('keeps a source another project, picture or save state still uses', async () => {
    const shared = await putSourceBlob(bytesOf('two projects'));
    const picture = await putSourceBlob(bytesOf('also a picture'));
    const saved = await putSourceBlob(bytesOf('an earlier save'));
    await saveLocalProject(importing('proj-a', shared));
    await saveLocalProject(importing('proj-b', shared));
    await saveLocalProject(picturing('proj-c', picture));
    await saveLocalProject(importing('proj-d', picture));
    await saveLocalProject(importing('proj-e', saved));
    await saveLocalProject(blank('proj-f'));
    await saveState('proj-f', importing('proj-f', saved));

    await destroy('proj-a');
    await destroy('proj-d');
    await destroy('proj-e');

    expect(await hasSourceBlob(shared.checksumSha256)).toBe(true);
    expect(await hasSourceBlob(picture.checksumSha256)).toBe(true);
    expect(await hasSourceBlob(saved.checksumSha256)).toBe(true);

    // The last to name each takes it along.
    await Promise.all(['proj-b', 'proj-c', 'proj-f'].map(deleteLocalProject));
    await localDeletionCleanup();
    expect(await hasSourceBlob(shared.checksumSha256)).toBe(false);
    expect(await hasSourceBlob(picture.checksumSha256)).toBe(false);
    expect(await hasSourceBlob(saved.checksumSha256)).toBe(false);
    expect(await claimKeys()).toEqual([]);
  });

  it('leaves bytes another import holds until it lets go', async () => {
    const { ref } = await putSourceBlobIfAbsent(bytesOf('being imported'), {
      claimId: 'import-b',
      projectId: 'proj-b'
    });
    await saveLocalProject(importing('proj-a', ref));

    await destroy('proj-a');
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);

    // Still due: the next pass, here another deletion's, finishes it.
    await releaseSourceBlobClaim(ref.checksumSha256, 'import-b');
    await saveLocalProject(blank('proj-c'));
    await destroy('proj-c');
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('leaves alone sources the project never named', async () => {
    const unrelated = await putSourceBlob(bytesOf('not yet saved anywhere'));
    await saveLocalProject(blank('proj-a'));
    await destroy('proj-a');
    expect(await hasSourceBlob(unrelated.checksumSha256)).toBe(true);
  });

  it('deletes nothing when a saved project cannot be read', async () => {
    const ref = await putSourceBlob(bytesOf('unprovable'));
    await saveLocalProject(importing('proj-a', ref));
    await scopedTransaction('readwrite', ['projects'], async (store) => {
      store('projects').put({ projectId: 'proj-damaged', nodes: null });
    });
    await destroy('proj-a');
    expect(await loadLocalProject('proj-a')).toBeNull();
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    // Noted, so it goes once that can be proven.
    expect(await claimKeys()).toContain(`release:${ref.checksumSha256}`);
  });

  it('covers a project whose time in the trash ran out', async () => {
    const ref = await putSourceBlob(bytesOf('trashed'));
    await saveLocalProject(importing('proj-a', ref));
    await saveLocalProjectOrganization('proj-a', {
      ...DEFAULT_PROJECT_ORGANIZATION,
      status: 'deleted',
      deletedAt: '2020-01-01T00:00:00.000Z'
    });
    expect(await purgeExpiredLocalProjects()).toEqual(['proj-a']);
    await localDeletionCleanup();
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('takes the translations of the sources it released, and no others', async () => {
    const gone = await putSourceBlob(bytesOf('translated'));
    const kept = await putSourceBlob(bytesOf('translated too'));
    await saveLocalProject(importing('proj-a', gone));
    await saveLocalProject(importing('proj-b', kept));
    const translations = createStepTranslationStore({ identity: 'build' });
    for (const { checksumSha256, logicalBytes } of [gone, kept])
      await translations.save(
        { checksumSha256, logicalBytes, reader: 'structure' },
        { document: bytesOf('arena'), report: '{}' }
      );

    await destroy('proj-a');

    expect(
      (await listStepTranslations()).map((row) => row.checksumSha256)
    ).toEqual([kept.checksumSha256]);
  });

  it('takes the edit attempts recorded in it, and any of unknown origin', async () => {
    const attempt = (name: string) => ({ name }) as DirectEditFixture;
    await recordInteractionDiagnostic(attempt('a'), undefined, 'proj-a');
    await recordInteractionDiagnostic(attempt('b'), undefined, 'proj-b');
    await recordInteractionDiagnostic(attempt('before tagging'));
    await saveLocalProject(blank('proj-a'));

    await destroy('proj-a');

    expect(
      (await listInteractionDiagnostics()).map((entry) => entry.fixture.name)
    ).toEqual(['b']);
  });

  it('takes what was recorded before an account adopted it', async () => {
    const attempt = (name: string) => ({ name }) as DirectEditFixture;
    for (const id of ['device-id', 'account-id', 'other'])
      await recordInteractionDiagnostic(attempt(id), undefined, id);
    await recordInteractionDiagnostic(attempt('moved'), undefined, 'moved');
    const { ref } = await putSourceBlobIfAbsent(bytesOf('just imported'), {
      claimId: 'import',
      projectId: 'device-id'
    });
    const device = importing('device-id', ref);
    await saveLocalProject(device);
    await rekeyLocalProject(device, 'account-id');
    // Another project's own mapping, which is none of this one's.
    const moved = blank('moved');
    await saveLocalProject(moved);
    await rekeyLocalProject(moved, 'other');
    const aliases = () =>
      scopedTransaction('readonly', [ALIAS_STORE_NAME], (store) =>
        settled(store(ALIAS_STORE_NAME).getAll())
      );
    const mapped = await aliases();
    expect(mapped).toHaveLength(2);

    await destroy('account-id');

    expect(
      (await listInteractionDiagnostics())
        .map((entry) => entry.fixture.name)
        .sort()
    ).toEqual(['moved', 'other']);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
    expect(await loadLocalProject('other')).not.toBeNull();
    // They stay as fences against the old IDs coming back.
    expect(await aliases()).toEqual(mapped);
  });

  it('leaves the attempts of an original kept beside its adopted copy', async () => {
    const attempt = (name: string) => ({ name }) as DirectEditFixture;
    await recordInteractionDiagnostic(attempt('kept'), undefined, 'account-a');
    await recordInteractionDiagnostic(attempt('copy'), undefined, 'account-b');
    const kept = blank('account-a');
    await saveLocalProject(kept);
    await rekeyLocalProject(kept, 'account-b', { retainSource: true });

    await destroy('account-b');

    expect(
      (await listInteractionDiagnostics()).map((entry) => entry.fixture.name)
    ).toEqual(['kept']);
    expect(await loadLocalProject('account-a')).not.toBeNull();
  });

  it('deletes a project whose stored mappings loop or name a live project', async () => {
    const attempt = (name: string) => ({ name }) as DirectEditFixture;
    for (const id of ['proj-a', 'old', 'older', 'live'])
      await recordInteractionDiagnostic(attempt(id), undefined, id);
    await saveLocalProject(blank('proj-a'));
    await saveLocalProject(blank('live'));
    await scopedTransaction('readwrite', [ALIAS_STORE_NAME], async (store) => {
      const map = (projectId: string, targetProjectId: string) =>
        settled(store(ALIAS_STORE_NAME).put({ projectId, targetProjectId }));
      await map('old', 'proj-a');
      await map('older', 'old');
      await map('live', 'proj-a');
      await map('unrelated', 'loop');
      await map('loop', 'unrelated');
    });

    await destroy('proj-a');

    expect(
      (await listInteractionDiagnostics()).map((entry) => entry.fixture.name)
    ).toEqual(['live']);
  });
});

describe('sweeping what nothing names', () => {
  const start = Date.now();

  it('waits out the grace period, then deletes only the orphans', async () => {
    const orphan = await putSourceBlob(bytesOf('left by an old version'));
    const used = await putSourceBlob(bytesOf('in use'));
    await saveLocalProject(importing('proj-a', used));

    await sweepOrphanedSources(start);
    expect(await hasSourceBlob(orphan.checksumSha256)).toBe(true);
    await sweepOrphanedSources(start + ORPHAN_SOURCE_GRACE_MS - HOUR);
    expect(await hasSourceBlob(orphan.checksumSha256)).toBe(true);

    await sweepOrphanedSources(start + ORPHAN_SOURCE_GRACE_MS + 24 * HOUR);
    expect(await hasSourceBlob(orphan.checksumSha256)).toBe(false);
    expect(await hasSourceBlob(used.checksumSha256)).toBe(true);
  });

  it('starts the wait over for a source used again meanwhile', async () => {
    const ref = await putSourceBlob(bytesOf('used again'));
    await sweepOrphanedSources(start);
    await saveLocalProject(importing('proj-a', ref));
    await sweepOrphanedSources(start + 2 * 24 * HOUR);
    await saveLocalProject(blank('proj-a'));

    await sweepOrphanedSources(start + ORPHAN_SOURCE_GRACE_MS + 24 * HOUR);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    await sweepOrphanedSources(start + 2 * ORPHAN_SOURCE_GRACE_MS + 48 * HOUR);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('runs once a day and takes a bounded number at a time', async () => {
    const refs: ImportedSourceReference[] = [];
    for (let index = 0; index <= MAX_SOURCES_PER_SWEEP; index += 1)
      refs.push(await putSourceBlob(bytesOf(`orphan ${index}`)));
    const left = async () =>
      (
        await Promise.all(refs.map((ref) => hasSourceBlob(ref.checksumSha256)))
      ).filter(Boolean).length;
    await sweepOrphanedSources(start);
    const due = start + ORPHAN_SOURCE_GRACE_MS + 24 * HOUR;
    await sweepOrphanedSources(due);
    expect(await left()).toBe(1);
    await sweepOrphanedSources(due + SOURCE_SWEEP_INTERVAL_MS - 1);
    expect(await left()).toBe(1);
  });

  it('keeps an unsaved import and forgets a translation without a source', async () => {
    await saveLocalProject(blank('proj-a'));
    await createStepTranslationStore({ identity: 'build' }).save(
      { checksumSha256: 'f'.repeat(64), logicalBytes: 1, reader: 'flat' },
      { document: bytesOf('arena'), report: '{}' }
    );
    await sweepOrphanedSources(start);
    const later = start + ORPHAN_SOURCE_GRACE_MS + 24 * HOUR;
    vi.useFakeTimers({ now: later - HOUR, toFake: ['Date'] });
    const { ref } = await putSourceBlobIfAbsent(bytesOf('importing now'), {
      claimId: 'import-a'
    });
    vi.useRealTimers();
    await sweepOrphanedSources(later);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    expect(await listStepTranslations()).toEqual([]);
  });
});

describe('sources a shared link brought', () => {
  /** Opens the link as a page of its own would. */
  async function open(document: ProjectDocument, source: Uint8Array) {
    vi.resetModules();
    const { holdSharedSources } = await import('./sharedSourceHold');
    await holdSharedSources(document);
    return putSourceBlob(source as Uint8Array<ArrayBuffer>);
  }
  const source = bytesOf('decrypted for a visitor');
  let shared: ProjectDocument;
  let checksum: string;

  beforeEach(async () => {
    const digest = await crypto.subtle.digest('SHA-256', source);
    checksum = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    shared = importing('proj-shared', {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: checksum,
      logicalBytes: source.byteLength
    });
  });

  it('stay while the page is open and go the day after it closes', async () => {
    const held: string[] = [];
    stubLocks(held);
    await open(shared, source);
    expect(held).toEqual([
      expect.stringContaining(`${SOURCE_VIEW_LOCK_PREFIX}view:`)
    ]);

    const now = Date.now();
    await sweepOrphanedSources(now + 30 * 24 * HOUR);
    expect(await hasSourceBlob(checksum)).toBe(true);

    held.length = 0;
    await sweepOrphanedSources(now + 32 * 24 * HOUR);
    expect(await hasSourceBlob(checksum)).toBe(false);
    expect(await claimKeys()).toEqual(['source-sweep']);
  });

  it('stay for a copy the visitor saved', async () => {
    stubLocks();
    const ref = await open(shared, source);
    await saveLocalProject(importing('proj-copy', ref));
    vi.stubGlobal('navigator', Object.create(navigator, {}) as Navigator);
    stubLocks();
    await sweepOrphanedSources(Date.now() + 30 * 24 * HOUR);
    expect(await hasSourceBlob(checksum)).toBe(true);
  });

  it('are kept for the page when a project using the same file is deleted', async () => {
    stubLocks();
    const ref = await putSourceBlob(source);
    await saveLocalProject(importing('proj-a', ref));
    await open(shared, source);
    await destroy('proj-a');
    expect(await hasSourceBlob(checksum)).toBe(true);
  });

  it('are given a week where the browser has no Web Locks', async () => {
    await open(shared, source);
    const now = Date.now();
    await sweepOrphanedSources(now + 6 * 24 * HOUR);
    expect(await hasSourceBlob(checksum)).toBe(true);
    await sweepOrphanedSources(now + 8 * 24 * HOUR);
    expect(await hasSourceBlob(checksum)).toBe(false);
  });
});
