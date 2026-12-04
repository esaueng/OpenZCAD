import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from './api';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectSummary } from '@openzcad/shared';

const listProjects = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  api: { listProjects: (...args: unknown[]) => listProjects(...args) }
}));

const { ApiError } = await import('./api');
const { restoreUnavailableAccountProject } =
  await import('./accountProjectRestoreRun');

beforeEach(() => {
  listProjects.mockReset();
});

const local = createProjectDocument('Bracket', toUserId('user_restore_run'));

function host(confirmed = true) {
  return {
    remoteVersions: new Map([[local.projectId, 1]]),
    endCloudSettingsSession: vi.fn(),
    setStatus: vi.fn<(message: string) => void>(),
    setSaveState: vi.fn(),
    setCloudAvailable: vi.fn(),
    confirmInPage: vi.fn(async () => confirmed),
    manager: () => null,
    archiveLocalSources: vi.fn(async () => undefined),
    acceptAccountDocument: vi.fn()
  };
}

const listing = (documentVersion: number | undefined) => ({
  projects: [{ projectId: local.projectId, documentVersion } as ProjectSummary]
});

describe('restoring an unreadable account copy after its module loads', () => {
  it('replaces nothing when the account record is newer than this device', async () => {
    listProjects.mockResolvedValue(listing(local.version + 1));
    const run = host();
    await restoreUnavailableAccountProject(run, local);
    expect(run.confirmInPage).not.toHaveBeenCalled();
    expect(run.setStatus).toHaveBeenCalledWith(
      `The account record is newer than this device (version ${local.version + 1} vs ${local.version}), so nothing was replaced. Your work remains saved on this device.`
    );
  });

  it('asks first, and leaves the account alone when declined', async () => {
    listProjects.mockResolvedValue(listing(local.version));
    const run = host(false);
    await restoreUnavailableAccountProject(run, local);
    expect(run.confirmInPage).toHaveBeenCalledWith(
      expect.objectContaining({ confirmLabel: 'Restore from this device' })
    );
    expect(run.archiveLocalSources).not.toHaveBeenCalled();
    expect(run.setSaveState).not.toHaveBeenCalled();
    expect(run.setStatus).toHaveBeenCalledWith(
      'Account restore canceled. Your work remains saved on this device.'
    );
  });

  it('ends the account session when the record cannot be read signed out', async () => {
    listProjects.mockRejectedValue(new ApiError(401, 'Signed out.'));
    const run = host();
    await restoreUnavailableAccountProject(run, local);
    expect(run.remoteVersions.size).toBe(0);
    expect(run.endCloudSettingsSession).toHaveBeenCalledOnce();
    expect(run.setStatus).toHaveBeenCalledWith(
      'Signed out. Your work remains saved on this device.'
    );
    expect(run.confirmInPage).not.toHaveBeenCalled();
  });
});
