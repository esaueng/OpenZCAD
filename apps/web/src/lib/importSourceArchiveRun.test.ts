import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommandManager } from '@openzcad/command-system';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type * as ImportArchival from './importArchival';

type ArchiveDeps = Parameters<
  typeof ImportArchival.archiveLocalOnlyImportSources
>[0];

/**
 * The upload loop is `importArchival`'s to test; here it only reports what
 * the test says happened, and hands over the deps the run gave it.
 */
const archival: {
  result: {
    archived: string[];
    missing: string[];
    failed: string[];
    reasons?: string[];
  };
  during: null | ((deps: ArchiveDeps) => void);
  deps: ArchiveDeps | null;
} = vi.hoisted(() => ({
  result: { archived: [], missing: [], failed: [] },
  during: null,
  deps: null
}));

vi.mock('./importArchival', async (importOriginal) => ({
  ...(await importOriginal<typeof ImportArchival>()),
  archiveLocalOnlyImportSources: async (deps: ArchiveDeps) => {
    archival.deps = deps;
    archival.during?.(deps);
    return archival.result;
  }
}));

vi.mock('./localProjectStore', () => ({
  loadSourceBlob: async () => null
}));

// First use of the action: the module loads the way the workspace loads it.
const { archiveLocalSources } = await import('./importSourceArchiveRun');

const document = createProjectDocument('Bracket', toUserId('user_archive'));

function harness() {
  const statuses: string[] = [];
  const docs: ProjectDocument[] = [];
  const archived = {
    ...document,
    referenceImages: {
      images: [
        {
          artifactId: 'artifact_picture',
          source: { checksumSha256: 'a'.repeat(64), logicalBytes: 10 }
        }
      ]
    }
  } as unknown as ProjectDocument;
  const manager = {
    document,
    archiveSource: vi.fn(() => archived)
  } as unknown as CommandManager;
  let current: CommandManager | null = manager;
  let canEdit = true;
  const host = {
    manager: () => current,
    ensureCanEdit: vi.fn(() => canEdit),
    setDoc: (next: ProjectDocument) => docs.push(next),
    setStatus: (text: string) => statuses.push(text),
    archiveArtifact: vi.fn(async () => 'artifact_new')
  };
  return {
    host,
    manager,
    statuses,
    docs,
    switchProject: () => {
      current = null;
    },
    lockEditing: () => {
      canEdit = false;
    }
  };
}

beforeEach(() => {
  archival.result = { archived: [], missing: [], failed: [] };
  archival.during = null;
  archival.deps = null;
});

describe('archiveLocalSources', () => {
  it('says what it archived, what is missing and what failed', async () => {
    const run = harness();
    archival.result = {
      archived: ['a.step'],
      missing: ['b.stl'],
      failed: ['c.step']
    };
    archival.during = (deps) => deps.onCleanupFailure?.('d.stl', new Error());
    const result = await archiveLocalSources(run.host, document, run.manager);
    expect(result).toBe(archival.result);
    expect(run.statuses).toEqual([
      'Archive local sources: archived a.step; source bytes for b.stl are not on this device; upload failed for c.step — try again; cloud cleanup incomplete for d.stl — try again.'
    ]);
    expect(archival.deps?.document).toBe(document);
    expect(archival.deps?.currentDocument?.()).toBe(document);
  });

  it('says so when nothing needed archiving', async () => {
    const run = harness();
    await archiveLocalSources(run.host, document, run.manager);
    expect(run.statuses).toEqual(['No local import sources needed archiving.']);
  });

  it('names the reason an upload failed instead of asking for a retry', async () => {
    const run = harness();
    archival.result = {
      archived: [],
      missing: [],
      failed: ['c.step'],
      reasons: ['your account storage is full']
    };
    await archiveLocalSources(run.host, document, run.manager);
    expect(run.statuses).toHaveLength(1);
    expect(run.statuses[0]).toMatch(
      /^Archive local sources: upload failed for c\.step.*account storage is full/
    );
    expect(run.statuses[0]).not.toContain('try again');
  });

  it('uploads through the workspace and rewires the picture it archived', async () => {
    const run = harness();
    archival.during = (deps) => {
      void deps.archive({
        fileName: 'plan.png',
        contentType: 'image/png',
        kind: 'reference-image',
        body: new Blob(),
        metadata: {}
      });
      const applied = deps.applyArtifactId(null, 'artifact_picture', {
        kind: 'reference-image',
        checksumSha256: 'a'.repeat(64),
        logicalBytes: 10
      });
      expect(applied).toBe(true);
    };
    await archiveLocalSources(run.host, document, run.manager);
    expect(run.host.archiveArtifact).toHaveBeenCalledTimes(1);
    expect(run.manager.archiveSource).toHaveBeenCalledTimes(1);
    expect(run.docs).toHaveLength(1);
    expect(run.host.ensureCanEdit).toHaveBeenCalledWith(
      'archive import sources'
    );
  });

  it('edits nothing once editing is refused', async () => {
    const run = harness();
    archival.during = (deps) => {
      run.lockEditing();
      expect(
        deps.applyArtifactId(null, 'artifact_picture', {
          kind: 'reference-image',
          checksumSha256: 'a'.repeat(64),
          logicalBytes: 10
        })
      ).toBe(false);
    };
    await archiveLocalSources(run.host, document, run.manager);
    expect(run.manager.archiveSource).not.toHaveBeenCalled();
    expect(run.docs).toEqual([]);
  });

  it('edits nothing and says nothing once another project is open', async () => {
    const run = harness();
    archival.result = { archived: ['a.step'], missing: [], failed: [] };
    archival.during = (deps) => {
      run.switchProject();
      expect(
        deps.applyArtifactId(null, 'artifact_picture', {
          kind: 'reference-image',
          checksumSha256: 'a'.repeat(64),
          logicalBytes: 10
        })
      ).toBe(false);
    };
    const result = await archiveLocalSources(run.host, document, run.manager);
    expect(result).toBe(archival.result);
    expect(run.manager.archiveSource).not.toHaveBeenCalled();
    expect(run.statuses).toEqual([]);
  });
});
