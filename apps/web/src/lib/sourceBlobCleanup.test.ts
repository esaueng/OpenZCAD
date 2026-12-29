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
import {
  importSourceChecksums,
  SOURCE_VIEW_LOCK_PREFIX
} from './sourceBlobClaims';
import { holdCopySources } from './copySourceHold';
import { localConflictCopy } from './conflictLocalCopy';
import { saveShareLinkCopy } from './shareLinkCopy';
import {
  MAX_SOURCES_PER_SWEEP,
  ORPHAN_SOURCE_GRACE_MS,
  releaseDeletedProjects,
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

function claimKeys(): Promise<string[]> {
  return scopedTransaction('readonly', [CLAIMS], (store) =>
    settled(store(CLAIMS).getAllKeys() as IDBRequest<string[]>)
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

/** Web Locks that are held until the request's callback settles. */
function stubHeldLocks(): Set<string> {
  const held = new Set<string>();
  vi.stubGlobal(
    'navigator',
    Object.create(navigator, {
      locks: {
        value: {
          query: async () => ({ held: [...held].map((name) => ({ name })) }),
          request: async (name: string, ...rest: unknown[]) => {
            const action = rest.at(-1) as (lock: unknown) => Promise<unknown>;
            held.add(name);
            try {
              return await action({ name });
            } finally {
              held.delete(name);
            }
          }
        }
      }
    }) as Navigator
  );
  return held;
}

beforeEach(() => {
  globalThis.indexedDB = new IDBFactory();
  vi.stubGlobal('Blob', NodeBlob);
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

describe('an attempt still being recorded when its project goes', () => {
  const attempt = (name: string) => ({ name }) as DirectEditFixture;
  const recorded = async () =>
    (await listInteractionDiagnostics()).map((entry) => entry.fixture.name);

  it('is not stored, under the ID it has or one it had', async () => {
    const device = blank('device-id');
    await saveLocalProject(device);
    await rekeyLocalProject(device, 'account-id');
    await destroy('account-id');
    // The marks that drove the clearing are used up.
    expect(
      (await claimKeys()).filter((key) => key.startsWith('deleted:'))
    ).toEqual([]);

    expect(
      await recordInteractionDiagnostic(
        attempt('late'),
        undefined,
        'account-id'
      )
    ).toBe(false);
    expect(
      await recordInteractionDiagnostic(
        attempt('later'),
        undefined,
        'device-id'
      )
    ).toBe(false);
    expect(
      await recordInteractionDiagnostic(attempt('other'), undefined, 'proj-b')
    ).toBe(true);
    expect(await recorded()).toEqual(['other']);
  });

  it('is not stored when the deletion runs in the middle of the write', async () => {
    await saveLocalProject(blank('proj-a'));
    const writes = Array.from({ length: 12 }, (_, index) =>
      recordInteractionDiagnostic(attempt(`${index}`), undefined, 'proj-a')
    );
    await destroy('proj-a');
    await Promise.all(writes);
    expect(await recorded()).toEqual([]);
  });

  it('is stored again for a project this device has again', async () => {
    await saveLocalProject(blank('proj-a'));
    await destroy('proj-a');
    await saveLocalProject(blank('proj-a'));
    expect(
      await recordInteractionDiagnostic(attempt('back'), undefined, 'proj-a')
    ).toBe(true);
    // Deleted for good between the look at the project and the write.
    const store = await import('./localProjectStore');
    const look = store.scopedTransaction;
    const looking = vi
      .spyOn(store, 'scopedTransaction')
      .mockImplementationOnce(async (mode, names, action) => {
        const stored = await look(mode, names, action);
        await destroy('proj-a');
        return stored;
      });
    expect(
      await recordInteractionDiagnostic(attempt('late'), undefined, 'proj-a')
    ).toBe(false);
    expect(looking).toHaveBeenCalled();
    looking.mockRestore();
    expect(await recorded()).toEqual([]);
  });
});

describe('a release interrupted before the translations go', () => {
  const translate = (checksumSha256: string) =>
    createStepTranslationStore({ identity: 'build' }).save(
      { checksumSha256, logicalBytes: 1, reader: 'flat' },
      { document: bytesOf('arena'), report: '{}' }
    );
  const releases = async () =>
    (await claimKeys()).filter((key) => key.startsWith('release:'));

  /** Deletes `proj-a` while the translation database cannot be written. */
  async function interrupted(ref: ImportedSourceReference): Promise<void> {
    const translations = await import('./stepTranslationStore');
    const failing = vi
      .spyOn(translations, 'forgetStepTranslations')
      .mockRejectedValue(new Error('page closed'));
    await saveLocalProject(importing('proj-a', ref));
    await translate(ref.checksumSha256);
    await destroy('proj-a');
    expect(failing).toHaveBeenCalled();
    failing.mockRestore();
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
    expect(await listStepTranslations()).toHaveLength(1);
    expect(await releases()).toHaveLength(1);
  }

  it('is finished by the next pass, not after a week', async () => {
    await interrupted(await putSourceBlob(bytesOf('closed too soon')));
    await sweepOrphanedSources();
    expect(await listStepTranslations()).toEqual([]);
    expect(await releases()).toEqual([]);
  });

  it('retains a due retry when a daily sweep cannot delete the translation', async () => {
    const ref = await putSourceBlob(bytesOf('retry during a daily sweep'));
    await interrupted(ref);
    const translations = await import('./stepTranslationStore');
    const failing = vi
      .spyOn(translations, 'forgetStepTranslations')
      .mockRejectedValue(new Error('translation write unavailable'));
    try {
      await sweepOrphanedSources();
      expect(failing).toHaveBeenCalled();
      expect(await listStepTranslations()).toHaveLength(1);
    } finally {
      failing.mockRestore();
    }
    await releaseDeletedProjects();
    expect(await listStepTranslations()).toEqual([]);
    expect(await releases()).toEqual([]);
  });

  it('leaves a source used again since, and its translation', async () => {
    const ref = await putSourceBlob(bytesOf('imported again'));
    await interrupted(ref);
    await putSourceBlob(bytesOf('imported again'));
    await saveLocalProject(importing('proj-b', ref));
    await sweepOrphanedSources();
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    expect(await listStepTranslations()).toHaveLength(1);
    expect(await releases()).toEqual([]);
  });
});

describe('copying a project another tab is deleting', () => {
  it.each(['import', 'picture'] as const)(
    'keeps the %s until the copy is saved, then no longer',
    async (kind) => {
      const ref = await putSourceBlob(bytesOf(`copied ${kind}`));
      const project = kind === 'import' ? importing : picturing;
      const original = project('proj-a', ref);
      await saveLocalProject(original);

      const sources = holdCopySources();
      await sources.cache(original);
      await destroy('proj-a');
      expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
      await saveLocalProject(project('proj-copy', ref));
      await sources.release();
      await sweepOrphanedSources();
      expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);

      await destroy('proj-copy');
      expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
      expect(await claimKeys()).toEqual(['source-sweep']);
    }
  );

  it('is refused when the original went before it was checked', async () => {
    const ref = await putSourceBlob(bytesOf('gone first'));
    const original = importing('proj-a', ref);
    await saveLocalProject(original);
    await destroy('proj-a');
    const sources = holdCopySources();
    await expect(sources.cache(original)).rejects.toThrow();
    await sources.release();
  });

  it('lets go a day after a tab that closed mid-copy', async () => {
    const ref = await putSourceBlob(bytesOf('abandoned'));
    const original = importing('proj-a', ref);
    await saveLocalProject(original);
    await holdCopySources().cache(original);
    await destroy('proj-a');
    await sweepOrphanedSources(Date.now() + 25 * HOUR);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('holds a kept-both copy until its caller saves it, or deletes it', async () => {
    const ref = await putSourceBlob(bytesOf('conflicted'));
    const original = importing('proj-a', ref);
    await saveLocalProject(original);
    const copy = await localConflictCopy(original, [], toUserId('user-1'));
    await destroy('proj-a');
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    await saveLocalProject(copy);
    await destroy(copy.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
  });

  it('holds a share link copy through its save', async () => {
    const ref = await putSourceBlob(bytesOf('shared'));
    const original = importing('proj-a', ref);
    await saveLocalProject(original);
    const copy = await saveShareLinkCopy(
      original,
      'Mine',
      toUserId('user-1'),
      async (document) => {
        await destroy('proj-a');
        expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
        await saveLocalProject(document);
      }
    );
    await sweepOrphanedSources();
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(true);
    await destroy(copy.projectId);
    expect(await hasSourceBlob(ref.checksumSha256)).toBe(false);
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
    const hold = await holdSharedSources(document);
    await hold.put(source as Uint8Array<ArrayBuffer>);
    return sharedRef;
  }
  const source = bytesOf('decrypted for a visitor');
  let shared: ProjectDocument;
  let sharedRef: ImportedSourceReference;
  let checksum: string;

  beforeEach(async () => {
    const digest = await crypto.subtle.digest('SHA-256', source);
    checksum = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    sharedRef = {
      marker: 'openzcad-source-ref',
      version: 1,
      hashAlgorithm: 'sha256',
      checksumSha256: checksum,
      logicalBytes: source.byteLength
    };
    shared = importing('proj-shared', sharedRef);
  });

  it('keeps a failed cleanup charged until a successful proof', async () => {
    const { holdSharedSources } = await import('./sharedSourceHold');
    const hold = await holdSharedSources(shared);
    await hold.put(source);
    await scopedTransaction('readwrite', ['projects'], async (store) => {
      store('projects').put({ projectId: 'damaged', nodes: null });
    });
    await hold.release();
    expect(await hasSourceBlob(checksum)).toBe(true);
    const large = importing('large', {
      ...sharedRef,
      checksumSha256: 'f'.repeat(64),
      logicalBytes: 128 * 1024 * 1024
    });
    await expect(holdSharedSources(large)).rejects.toThrow(/space/);
    await scopedTransaction('readwrite', ['projects'], async (store) => {
      store('projects').delete('damaged');
    });
    await (await holdSharedSources(large)).release();
    expect(await hasSourceBlob(checksum)).toBe(false);
  });

  it.each(['deleted', 'adopted'] as const)(
    'lifts the charge of a source an earlier build %s',
    async (kind) => {
      stubHeldLocks();
      const { holdSharedSources } = await import('./sharedSourceHold');
      await (await holdSharedSources(shared)).put(source);
      if (kind === 'adopted')
        await saveLocalProject(importing('proj-copy', sharedRef));
      // What a tab without charges leaves once it has swept the closed view:
      // it knows the claim, the release and the bytes, not the charge.
      await scopedTransaction(
        'readwrite',
        [CLAIMS, 'sourceBlobs'],
        async (store) => {
          const keys = store(CLAIMS).getAllKeys() as IDBRequest<string[]>;
          for (const key of await settled(keys))
            if (key.startsWith(checksum)) store(CLAIMS).delete(key);
          if (kind === 'deleted') store('sourceBlobs').delete(checksum);
        }
      );
      expect(await claimKeys()).toContain(`preview-bytes:${checksum}`);

      const large = importing('large', {
        ...sharedRef,
        checksumSha256: 'f'.repeat(64),
        logicalBytes: 128 * 1024 * 1024
      });
      await (await holdSharedSources(large)).release();

      expect(await claimKeys()).not.toContain(`preview-bytes:${checksum}`);
      expect(await hasSourceBlob(checksum)).toBe(kind === 'adopted');
    }
  );

  it('keeps charging a source whose shared view is still open', async () => {
    stubHeldLocks();
    const { holdSharedSources } = await import('./sharedSourceHold');
    const hold = await holdSharedSources(shared);
    await hold.put(source);
    const large = importing('large', {
      ...sharedRef,
      checksumSha256: 'f'.repeat(64),
      logicalBytes: 128 * 1024 * 1024
    });
    await expect(holdSharedSources(large)).rejects.toThrow(/space/);
    expect(await hasSourceBlob(checksum)).toBe(true);
    expect(await claimKeys()).toContain(`preview-bytes:${checksum}`);
    await hold.release();
    await (await holdSharedSources(large)).release();
  });

  it('rechecks stale estimates across lockless preview commits', async () => {
    const { holdSharedSources } = await import('./sharedSourceHold');
    const quota = 512 * 1024 * 1024;
    let room = source.length + 20;
    const waits: (() => void)[] = [];
    let pause = false;
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => {
          const usage = quota / 2 - room;
          if (pause) await new Promise<void>((resolve) => waits.push(resolve));
          return { quota, usage };
        }
      }
    });
    const first = await holdSharedSources(shared);
    pause = true;
    const pending = Promise.allSettled(
      ['a', 'b'].map((id) =>
        holdSharedSources(
          importing(id, {
            ...sharedRef,
            checksumSha256: id.repeat(64),
            logicalBytes: 20
          })
        )
      )
    );
    await vi.waitFor(() => expect(waits).toHaveLength(2));
    pause = false;
    await first.put(source);
    room = 20;
    waits.forEach((resume) => resume());
    const results = await pending;
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const result of results)
      if (result.status === 'fulfilled') await result.value.release();
    await first.release();
  });

  it('does not spend one measured allowance twice on concurrent lockless puts', async () => {
    const { holdSharedSources } = await import('./sharedSourceHold');
    const other = new Uint8Array(source).fill(1);
    const { sha256Hex } = await import('./localProjectStore');
    const secondRef = { ...sharedRef, checksumSha256: await sha256Hex(other) };
    const first = await holdSharedSources(shared);
    const second = await holdSharedSources(importing('second', secondRef));
    // Both puts see room for exactly one file. After the first commits
    // there is no room left, so the other must take a new measurement.
    const quota = 512 * 1024 * 1024;
    const waits: (() => void)[] = [];
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => {
          if (waits.length >= 2) return { quota, usage: quota / 2 };
          await new Promise<void>((resolve) => waits.push(resolve));
          return { quota, usage: quota / 2 - source.length };
        }
      }
    });
    const pending = Promise.allSettled([first.put(source), second.put(other)]);
    await vi.waitFor(() => expect(waits).toHaveLength(2));
    waits.forEach((resume) => resume());
    expect(
      (await pending).filter((result) => result.status === 'fulfilled')
    ).toHaveLength(1);
    expect(
      (
        await Promise.all([
          hasSourceBlob(checksum),
          hasSourceBlob(secondRef.checksumSha256)
        ])
      ).filter(Boolean)
    ).toHaveLength(1);
    await first.release();
    await second.release();
  });

  it('retains the bytes until the last active preview leaves', async () => {
    const { holdSharedSources } = await import('./sharedSourceHold');
    const first = await holdSharedSources(shared);
    await first.put(source);
    const second = await holdSharedSources(shared);
    expect(second.missing).toEqual([]);
    await first.release();
    expect(await hasSourceBlob(checksum)).toBe(true);
    await second.release();
    expect(await hasSourceBlob(checksum)).toBe(false);
  });

  it.each(['saved', 'checkpoint', 'concurrent write'] as const)(
    'keeps a source adopted during the open (%s)',
    async (kind) => {
      const { holdSharedSources } = await import('./sharedSourceHold');
      const hold = await holdSharedSources(shared);
      if (kind === 'concurrent write') await putSourceBlob(source);
      await hold.put(source);
      if (kind === 'saved')
        await saveLocalProject(importing('proj-copy', sharedRef));
      if (kind === 'checkpoint')
        await saveState('proj-copy', importing('proj-copy', sharedRef));
      await hold.release();
      expect(await hasSourceBlob(checksum)).toBe(true);
    }
  );

  it('reserves outstanding downloads across tabs even without Web Locks', async () => {
    const { holdSharedSources } = await import('./sharedSourceHold');
    const quota = 512 * 1024 * 1024;
    vi.stubGlobal('navigator', {
      storage: {
        estimate: async () => ({ quota, usage: quota / 2 - source.length })
      }
    });
    const first = await holdSharedSources(shared);
    const same = await holdSharedSources(shared);
    const other = importing('other', {
      ...sharedRef,
      checksumSha256: 'a'.repeat(64)
    });
    await expect(holdSharedSources(other)).rejects.toThrow(/space/);
    await first.release();
    await same.release();
    await (await holdSharedSources(other)).release();
  });

  it('reclaims a vanished page on quota retry without touching a live one', async () => {
    const { withQuotaRelief } = await import('./stepTranslationEviction');
    const held = stubHeldLocks();
    const { holdSharedSources } = await import('./sharedSourceHold');
    const hold = await holdSharedSources(shared);
    await hold.put(source);
    const retry = () =>
      withQuotaRelief(
        vi
          .fn<() => Promise<boolean>>()
          .mockRejectedValueOnce(new DOMException('full', 'QuotaExceededError'))
          .mockImplementation(() => hasSourceBlob(checksum))
      );
    expect(await retry()).toBe(true);
    held.clear();
    expect(await retry()).toBe(false);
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
    expect(await claimKeys()).toEqual(['preview-generation', 'source-sweep']);
  });

  it('go the day after the workspace leaves the link, page still open', async () => {
    const held = stubHeldLocks();
    const views = () =>
      [...held].filter((name) => name.startsWith(SOURCE_VIEW_LOCK_PREFIX))
        .length;
    const { holdSharedSources } = await import('./sharedSourceHold');
    const { release: leaveFirst, put } = await holdSharedSources(shared);
    await put(source);
    const other = importing(
      'proj-other',
      await putSourceBlob(bytesOf('another link'))
    );
    const { release: leaveOther } = await holdSharedSources(other);
    expect(views()).toBe(2);

    await leaveFirst();
    await vi.waitFor(() => expect(views()).toBe(1));
    const now = Date.now();
    await sweepOrphanedSources(now + 25 * HOUR);
    expect(await hasSourceBlob(checksum)).toBe(false);
    // The link opened in its place is still on screen.
    await sweepOrphanedSources(now + 30 * 24 * HOUR);
    const [ref] = importSourceChecksums(other);
    expect(await hasSourceBlob(ref!)).toBe(true);
    await leaveOther();
    await vi.waitFor(() => expect(views()).toBe(0));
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

  it.each(['import', 'picture'] as const)(
    'are not promised to a copy (%s) made after another tab swept them',
    async (kind) => {
      const held: string[] = [];
      stubLocks(held);
      const document = (kind === 'import' ? importing : picturing)(
        'proj-shared',
        sharedRef
      );
      await open(document, source);
      held.length = 0;
      await sweepOrphanedSources(Date.now() + 25 * HOUR);
      expect(await hasSourceBlob(checksum)).toBe(false);

      const fetched = vi.fn();
      vi.stubGlobal('fetch', fetched);
      const save = vi.fn(async () => undefined);
      await expect(
        saveShareLinkCopy(document, 'Mine', toUserId('user-1'), save)
      ).rejects.toThrow('not in local storage');
      expect(save).not.toHaveBeenCalled();
      expect(fetched).not.toHaveBeenCalled();
      expect(await claimKeys()).toEqual(['preview-generation', 'source-sweep']);
    }
  );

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
