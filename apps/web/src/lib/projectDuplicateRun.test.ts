import { describe, expect, it, vi } from 'vitest';
import {
  toProjectId,
  toUserId,
  type ProjectCheckpoint
} from '@openzcad/shared';
import { ApiError } from './api';

const buildCloudProjectCopy = vi.fn<(...args: unknown[]) => Promise<unknown>>(
  async () => null
);

vi.mock('./cloudProjectCopy', () => ({
  buildCloudProjectCopy: (...args: unknown[]) => buildCloudProjectCopy(...args),
  publishCopyPictures: vi.fn()
}));

const { duplicateInAccount } = await import('./projectDuplicateRun');

function host() {
  return {
    projectNames: ['Bracket'],
    sources: {
      cachePictures: vi.fn(async () => undefined),
      cacheLocalOnly: vi.fn(async () => undefined),
      expectSave: vi.fn(),
      saved: vi.fn()
    },
    syncOnce: vi.fn(),
    copyDuplicateMeasurements: vi.fn(),
    copyDuplicateSaveStates: vi.fn(),
    seedCopyThumbnail: vi.fn(),
    landProjectCopy: vi.fn(),
    setStatus: vi.fn()
  };
}

describe('an account Duplicate after its run module loads', () => {
  it('answers 404 for a save state the account no longer stores, so the device makes the copy', async () => {
    const run = host();
    const saveState = {
      checkpointId: 'checkpoint_1',
      revisionId: 'revision_1',
      reason: 'First save'
    } as ProjectCheckpoint;
    const failure = duplicateInAccount(
      run,
      {
        session: { userId: toUserId('user_account_copy') },
        madeBy: 'user_account_copy',
        openDocument: undefined,
        measurementsFlushed: true
      },
      { projectId: toProjectId('project_1'), name: 'Bracket' },
      saveState,
      {}
    );
    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await expect(failure).rejects.toMatchObject({ status: 404 });
    expect(buildCloudProjectCopy).toHaveBeenCalledWith(
      {
        projectId: 'project_1',
        projectName: 'Bracket',
        saveState: { revisionId: 'revision_1', reason: 'First save' }
      },
      'user_account_copy',
      ['Bracket'],
      expect.anything(),
      expect.any(Function),
      expect.any(Function)
    );
    expect(run.landProjectCopy).not.toHaveBeenCalled();
    expect(run.setStatus).not.toHaveBeenCalled();
  });
});
