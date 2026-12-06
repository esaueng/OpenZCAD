import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type * as ApiModule from './api';
import type { AuthSession, ProjectSummary } from '@openzcad/shared';
import type { CloudProjectAutosave } from './cloudProjectAutosave';
import type { CloudSettingsAutosave } from './cloudSettingsAutosave';

const deleteAccountData = vi.fn<(...args: unknown[]) => Promise<unknown>>();

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  api: { deleteAccountData: (...args: unknown[]) => deleteAccountData(...args) }
}));

const { deleteCloudData } = await import('./cloudDataDeletionRun');

beforeEach(() => {
  deleteAccountData.mockReset();
});

const SESSION = { userId: 'user_delete_run' } as AuthSession;

function host(session: () => AuthSession | null = () => SESSION) {
  const order: string[] = [];
  const projectAutosave = {
    flushPending: vi.fn(async () => {
      order.push('project flush');
    }),
    closeProject: vi.fn(() => {
      order.push('project close');
    }),
    whenIdle: vi.fn(async () => {
      order.push('project idle');
    }),
    openProject: vi.fn()
  };
  const settingsAutosave = {
    flushPending: vi.fn(async () => {
      order.push('settings flush');
    })
  };
  const listed = {
    projects: [] as ProjectSummary[],
    cloudProjectIds: new Set(['kept']),
    remoteReached: true
  };
  const run = {
    session,
    projectAutosave: () => projectAutosave as unknown as CloudProjectAutosave,
    settingsAutosave: () =>
      settingsAutosave as unknown as CloudSettingsAutosave,
    endCloudSettingsSession: vi.fn(),
    forgetLandedCopies: vi.fn(),
    confirmSignedOut: vi.fn(),
    listProjects: vi.fn(async () => listed),
    keepingLandedCopies: vi.fn(() => ({
      projects: () => () => listed.projects,
      cloudProjectIds: () => new Set(listed.cloudProjectIds)
    })),
    remoteVersions: new Map([
      ['gone', 3],
      ['kept', 5]
    ]),
    currentProjectId: 'kept',
    setProjects: vi.fn(),
    setCloudProjectIds: vi.fn(),
    setAccountProjectListReached: vi.fn(),
    setCloudAvailable: vi.fn(),
    setSaveState: vi.fn(),
    setSettingsBusy: vi.fn(),
    setSettingsMessage: vi.fn<(message: string) => void>()
  };
  return { run, order, projectAutosave };
}

describe('Delete cloud data after its run module loads', () => {
  it('drops the queued mirror, erases the projects, and relists the shelf', async () => {
    const { run, order, projectAutosave } = host();
    deleteAccountData.mockImplementation(async () => {
      order.push('erase');
      return { deletedProjectIds: ['gone'], signedOut: false };
    });

    await deleteCloudData(run, SESSION, 'projects', 'DELETE');

    expect(order).toEqual([
      'project close',
      'project idle',
      'settings flush',
      'erase'
    ]);
    expect(deleteAccountData).toHaveBeenCalledWith(
      'projects',
      'DELETE',
      undefined
    );
    expect(run.forgetLandedCopies).toHaveBeenCalledWith(['gone'], false);
    expect([...run.remoteVersions.keys()]).toEqual(['kept']);
    expect(run.listProjects).toHaveBeenCalledWith(SESSION.userId);
    expect(run.setCloudAvailable).toHaveBeenCalledWith(true);
    expect(run.setSaveState).toHaveBeenCalledWith('synced');
    expect(projectAutosave.openProject).toHaveBeenCalledWith('kept', 5);
    expect(
      run.setSettingsMessage.mock.calls.map(([message]) => message)
    ).toEqual([
      'Permanently deleting cloud projects…',
      '1 cloud project deleted permanently · local copies remain.'
    ]);
    expect(run.setSettingsBusy.mock.calls).toEqual([[true], [false]]);
  });

  it('erases nothing once another account is signed in, and says so', async () => {
    let current: AuthSession | null = SESSION;
    const { run } = host(() => current);
    run.projectAutosave().whenIdle = vi.fn(async () => {
      current = { userId: 'user_other' } as AuthSession;
    });

    await expect(
      deleteCloudData(run, SESSION, 'all', 'DELETE')
    ).rejects.toThrow('The signed-in account changed. Try deleting again.');

    expect(deleteAccountData).not.toHaveBeenCalled();
    expect(run.setSettingsMessage).toHaveBeenLastCalledWith(
      'The signed-in account changed. Try deleting again.'
    );
    expect(run.setSettingsBusy).toHaveBeenLastCalledWith(false);
  });
});
