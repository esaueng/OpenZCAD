import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { ImportProgressSink } from './importProgress';
import type * as ProjectBackupTransfer from './projectBackupTransfer';

const createProjectBackup =
  vi.fn<typeof ProjectBackupTransfer.createProjectBackup>();
const downloadBackupFile =
  vi.fn<typeof ProjectBackupTransfer.downloadBackupFile>();

vi.mock('./projectBackupTransfer', async (importOriginal) => ({
  ...(await importOriginal<typeof ProjectBackupTransfer>()),
  createProjectBackup: (
    ...args: Parameters<typeof ProjectBackupTransfer.createProjectBackup>
  ) => createProjectBackup(...args),
  downloadBackupFile: (
    ...args: Parameters<typeof ProjectBackupTransfer.downloadBackupFile>
  ) => downloadBackupFile(...args)
}));

/**
 * File → Export project loads this module on the gesture (App.tsx), where
 * it already loaded `projectBackupTransfer`: the tests load it the same way.
 */
const { exportProjectBackup } = await import('./projectBackupRun');

beforeEach(() => {
  createProjectBackup.mockReset().mockResolvedValue('{"backup":true}');
  downloadBackupFile.mockReset();
});

const SNAPSHOT: ProjectDocument = createProjectDocument(
  'Bracket',
  toUserId('user_export'),
  'mm'
);

function sink() {
  return {
    start: vi.fn(),
    update: vi.fn(),
    finish: vi.fn()
  } as unknown as ImportProgressSink & {
    update: ReturnType<typeof vi.fn>;
    finish: ReturnType<typeof vi.fn>;
  };
}

describe('exportProjectBackup', () => {
  it('downloads the complete project with its measurements', async () => {
    const setStatus = vi.fn();
    const progress = sink();
    const record = { projectId: 'project_export' } as never;
    await exportProjectBackup(
      { setStatus, measurementRecord: () => record },
      {
        snapshot: SNAPSHOT,
        inAccount: true,
        localOnly: false,
        fileName: 'Bracket.openzcad',
        sink: progress,
        analyticsStarted: null
      }
    );
    expect(createProjectBackup).toHaveBeenCalledWith(
      SNAPSHOT,
      true,
      record,
      {}
    );
    expect(progress.update).toHaveBeenCalledWith({
      phase: 'writing',
      fraction: null
    });
    expect(downloadBackupFile.mock.calls[0]![0]).toBe('Bracket.openzcad');
    expect(setStatus.mock.calls[0]![0]).toMatch(
      /^Exported complete project Bracket\./
    );
    expect(progress.finish).toHaveBeenCalledWith({
      tone: 'ok',
      message: 'complete project',
      landed: true
    });
  });

  it('says a device-only export leaves out what only the account holds', async () => {
    const setStatus = vi.fn();
    const progress = sink();
    await exportProjectBackup(
      { setStatus, measurementRecord: () => undefined },
      {
        snapshot: SNAPSHOT,
        inAccount: true,
        localOnly: true,
        fileName: 'Bracket.openzcad',
        sink: progress,
        analyticsStarted: null
      }
    );
    expect(createProjectBackup.mock.calls[0]![3]).toEqual({ localOnly: true });
    expect(setStatus.mock.calls[0]![0]).toMatch(
      /Files stored only in your account are not included\./
    );
    expect(progress.finish).toHaveBeenCalledWith({
      tone: 'ok',
      message: 'this device’s copy',
      landed: true
    });
  });

  it('throws a failed backup for the workspace to report, downloading nothing', async () => {
    createProjectBackup.mockRejectedValue(new Error('quota'));
    const progress = sink();
    await expect(
      exportProjectBackup(
        { setStatus: vi.fn(), measurementRecord: () => undefined },
        {
          snapshot: SNAPSHOT,
          inAccount: false,
          localOnly: false,
          fileName: 'Bracket.openzcad',
          sink: progress,
          analyticsStarted: null
        }
      )
    ).rejects.toThrow('quota');
    expect(downloadBackupFile).not.toHaveBeenCalled();
    expect(progress.finish).not.toHaveBeenCalled();
  });
});
