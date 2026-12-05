import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthSession, ProjectSummary } from '@openzcad/shared';
import type * as ApiModule from './api';
import type { CloudProjectAutosave } from './cloudProjectAutosave';
import type { CloudSettingsAutosave } from './cloudSettingsAutosave';

const logout = vi.fn<() => Promise<unknown>>();

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  api: { logout: () => logout() }
}));

// The device-key teardown is its own module's to test: here it only drains
// and revokes, in that order, as `signOutAfterSaving` does.
vi.mock('./e2ee/signOut', () => ({
  signOutAfterSaving: async (input: {
    savePending(): Promise<void>;
    revokeSession(): Promise<unknown>;
  }) => {
    await input.savePending();
    await input.revokeSession();
  }
}));

const { signOut } = await import('./signOutRun');

beforeEach(() => {
  logout.mockReset();
});

const SESSION = { userId: 'user_sign_out' } as AuthSession;

function host() {
  const order: string[] = [];
  let session: AuthSession | null = SESSION;
  const projectAutosave = {
    isHalted: false,
    hasPendingChanges: false,
    flushPending: vi.fn(async () => {
      order.push('project flush');
    }),
    closeProject: vi.fn(() => {
      order.push('project close');
    }),
    openProject: vi.fn(),
    schedule: vi.fn()
  };
  const run = {
    session: () => session,
    projectAutosave: () => projectAutosave as unknown as CloudProjectAutosave,
    settingsAutosave: () =>
      ({
        flushPending: async () => {
          order.push('settings flush');
        }
      }) as unknown as CloudSettingsAutosave,
    manager: () => null,
    cloudFunctionsEnabled: () => true,
    inShareSession: () => false,
    accountUnavailableProjectId: () => null,
    clearAccountUnavailable: vi.fn(),
    remoteVersions: new Map([['project', 4]]),
    confirmSignedOut: vi.fn(),
    listProjects: vi.fn(async () => ({ projects: [] as ProjectSummary[] })),
    keepingLandedCopies: vi.fn(() => ({ projects: () => () => [] })),
    endCloudSettingsAutosave: vi.fn(),
    endSession: vi.fn(() => {
      order.push('end session');
      session = null;
    }),
    clearPendingInvitation: vi.fn(),
    pendingInvitationToken: null,
    setProjects: vi.fn(),
    setCloudProjectIds: vi.fn(),
    setAccountProjectListReached: vi.fn(),
    setSaveState: vi.fn(),
    setStatus: vi.fn(),
    setSettingsMessage: vi.fn<(message: string) => void>()
  };
  const isCurrentSession = () => session === SESSION;
  return { run, order, isCurrentSession };
}

describe('Sign out after its run module loads', () => {
  it('drains both queues, revokes, then clears the account from this device', async () => {
    const { run, order, isCurrentSession } = host();
    logout.mockImplementation(async () => {
      order.push('logout');
    });

    await signOut(run, { userId: SESSION.userId }, SESSION, isCurrentSession);

    expect(order).toEqual([
      'project flush',
      'settings flush',
      'project close',
      'logout',
      'end session'
    ]);
    expect(run.confirmSignedOut).toHaveBeenCalledOnce();
    expect(run.listProjects).toHaveBeenCalledWith(null);
    expect(run.remoteVersions.size).toBe(0);
    expect(run.clearAccountUnavailable).toHaveBeenCalledOnce();
    expect(run.endCloudSettingsAutosave).toHaveBeenCalledOnce();
    expect(run.setCloudProjectIds).toHaveBeenCalledWith(new Set());
    expect(run.setSaveState).toHaveBeenCalledWith('local');
    expect(run.clearPendingInvitation).toHaveBeenCalledOnce();
    expect(run.setSettingsMessage).toHaveBeenLastCalledWith(
      'Signed out · device settings remain active.'
    );
  });

  it('keeps the session and rethrows when revoking fails', async () => {
    const { run, isCurrentSession } = host();
    logout.mockRejectedValue(new Error('Network down.'));

    await expect(
      signOut(run, { userId: SESSION.userId }, SESSION, isCurrentSession)
    ).rejects.toThrow('Network down.');

    expect(run.endSession).not.toHaveBeenCalled();
    expect(run.confirmSignedOut).not.toHaveBeenCalled();
    expect(run.remoteVersions.size).toBe(1);
  });
});
