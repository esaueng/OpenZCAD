import { describe, expect, it, vi } from 'vitest';
import { toArtifactId, type ArtifactRecord } from '@openzcad/shared';

import { downloadProjectArtifact } from './projectBackupTransfer';
import { saveFile } from './saveFile';
import type * as LocalProjectStore from './localProjectStore';
import type * as ProjectBackup from './projectBackup';

vi.mock('./saveFile', () => ({
  saveFile: vi.fn(() => Promise.resolve('saved'))
}));
vi.mock('./localProjectStore', async (actual) => ({
  ...(await actual<typeof LocalProjectStore>()),
  loadProjectBackupFiles: vi.fn(() =>
    Promise.resolve([{ artifact: { artifactId: 'art_1' } }])
  )
}));
vi.mock('./projectBackup', async (actual) => ({
  ...(await actual<typeof ProjectBackup>()),
  backupFileBytes: vi.fn(() => new Uint8Array([1, 2, 3]))
}));

describe('downloadProjectArtifact (#2508)', () => {
  it.each([
    ['NUL.step', 'NUL_.step'],
    ['com1.stl.ozmesh', 'com1_.stl.ozmesh'],
    ['Bracket.step', 'Bracket.step']
  ])('saves a stored %s as %s', async (stored, saved) => {
    vi.mocked(saveFile).mockClear();
    await downloadProjectArtifact({
      artifactId: toArtifactId('art_1'),
      projectId: 'proj_1',
      name: stored,
      contentType: 'model/step'
    } as unknown as ArtifactRecord);
    expect(vi.mocked(saveFile).mock.calls[0]![0]).toBe(saved);
  });
});
