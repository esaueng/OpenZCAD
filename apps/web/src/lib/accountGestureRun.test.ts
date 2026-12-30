import 'fake-indexeddb/auto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { appendRevision, createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type ProjectDocument,
  type ProjectSummary
} from '@openzcad/shared';
import type * as ApiModule from './api';
import type {
  ConflictResolutionHandlers,
  ConflictResolutionOutcome,
  ProjectConflict
} from './conflictRecovery';
import type { AdoptLocalProjectResult } from './projectIdentityTransfer';
import type { SyncEntry } from './syncRun';

const loadProject = vi.fn<(projectId: string) => Promise<unknown>>();
const saveRevision = vi.fn<(input: unknown) => Promise<unknown>>();

vi.mock('./api', async (importOriginal) => ({
  ...(await importOriginal<typeof ApiModule>()),
  api: {
    loadProject: (projectId: string) => loadProject(projectId),
    saveRevision: (input: unknown) => saveRevision(input)
  }
}));

// The ledger and the checks are `conflictResolution`'s own to test: here it
// only hands the choice to the workspace's handlers, as it does once they pass.
const resolveProjectConflict = vi.fn(
  async (
    conflict: ProjectConflict,
    resolution: string,
    _context: unknown,
    handlers: ConflictResolutionHandlers
  ) => {
    const outcome = {
      localCopy: 'not-requested'
    } as ConflictResolutionOutcome;
    if (resolution === 'use-remote') {
      await handlers.useRemoteVersion(conflict.remoteDocument, outcome);
    } else {
      await handlers.keepMyVersion(
        {
          document: conflict.localDocument,
          expectedRemoteVersion: conflict.expectedRemoteVersion
        },
        outcome
      );
    }
    return outcome;
  }
);
vi.mock('./conflictResolution', () => ({
  resolveProjectConflict: (
    ...args: Parameters<typeof resolveProjectConflict>
  ) => resolveProjectConflict(...args)
}));

const { ApiError } = await import('./api');
const run = await import('./accountGestureRun');

beforeEach(() => {
  loadProject.mockReset();
  saveRevision.mockReset();
  resolveProjectConflict.mockClear();
});

const USER = toUserId('user_account_gesture');
const local = createProjectDocument('Bracket', USER);
const project = {
  projectId: local.projectId,
  name: 'Bracket'
} as ProjectSummary;

function host(adopt?: (projectId: string) => Promise<AdoptLocalProjectResult>) {
  let syncRun: SyncEntry[] | null = null;
  let accountConflict: ProjectConflict | null = null;
  const autosave = {
    haltForConflict: vi.fn(),
    adoptAccountVersion: vi.fn()
  };
  return {
    remoteVersions: new Map<string, number>(),
    manager: () => null,
    projectAutosave: () => autosave as never,
    autosave,
    accountConflict: () => accountConflict,
    setAccountConflict: vi.fn(
      (
        next:
          | ProjectConflict
          | null
          | ((current: ProjectConflict | null) => ProjectConflict | null)
      ) => {
        accountConflict =
          typeof next === 'function' ? next(accountConflict) : next;
      }
    ),
    setCloudAvailable: vi.fn(),
    setSaveState: vi.fn(),
    setStatus: vi.fn<(message: string) => void>(),
    setSyncRun: vi.fn(
      (
        next:
          | SyncEntry[]
          | null
          | ((current: SyncEntry[] | null) => SyncEntry[] | null)
      ) => {
        syncRun = typeof next === 'function' ? next(syncRun) : next;
      }
    ),
    syncRun: () => syncRun,
    setProjects: vi.fn(),
    projects: () => [],
    userId: () => USER,
    endCloudSettingsSession: vi.fn(),
    clearAccountUnavailable: vi.fn(),
    accountCopyNeedsRepair: vi.fn(),
    hydrateDocument: vi.fn(),
    showAccountEcho: vi.fn(),
    adoptLocalProject: vi.fn(
      adopt ?? (async () => ({ state: 'adopted' as const }))
    ),
    acceptAccountDocument: vi.fn(async (remote: ProjectDocument) => remote),
    collaboration: {
      role: null,
      useRemoteVersion: vi.fn(() => true),
      keepLocalVersion: vi.fn(async () => undefined)
    }
  };
}

describe('Save to account after its module loads', () => {
  it('saves the project and says so', async () => {
    const workspace = host();
    await run.saveToAccount(workspace, project);
    expect(workspace.adoptLocalProject).toHaveBeenCalledWith(local.projectId);
    expect(workspace.setStatus).toHaveBeenCalledWith(
      'Saved Bracket to your account.'
    );
  });

  it('opens the conflict, halting autosave, when both copies changed', async () => {
    const conflict: ProjectConflict = {
      projectId: local.projectId,
      source: 'account',
      localDocument: local,
      remoteDocument: local,
      expectedRemoteVersion: local.version
    };
    const workspace = host(async () => ({ state: 'conflict', conflict }));
    await run.saveToAccount(workspace, project);
    expect(workspace.hydrateDocument).toHaveBeenCalledWith(local);
    expect(workspace.autosave.haltForConflict).toHaveBeenCalledWith(
      local.projectId
    );
    expect(workspace.accountConflict()).toBe(conflict);
    expect(workspace.setSaveState).toHaveBeenCalledWith('conflict');
    expect(workspace.setStatus).toHaveBeenCalledWith(
      'Bracket changed here and in your account. Nothing has been discarded — choose which to keep.'
    );
  });

  it('lets a failed adoption reach the workspace', async () => {
    const workspace = host(async () => {
      throw new Error('Too large.');
    });
    await expect(run.saveToAccount(workspace, project)).rejects.toThrow(
      'Too large.'
    );
    expect(workspace.setStatus).not.toHaveBeenCalled();
  });
});

describe('Save all to account after its module loads', () => {
  const candidates = ['a', 'b', 'c'].map(
    (id) => ({ projectId: id, name: id }) as ProjectSummary
  );

  function pending(workspace: ReturnType<typeof host>) {
    workspace.setSyncRun(
      candidates.map((candidate) => ({
        projectId: candidate.projectId,
        name: candidate.name,
        state: 'pending'
      }))
    );
  }

  it('records each upload and totals them', async () => {
    const workspace = host();
    pending(workspace);
    await run.saveAllToAccount(workspace, candidates);
    expect(workspace.syncRun()?.map((entry) => entry.state)).toEqual([
      'synced',
      'synced',
      'synced'
    ]);
    expect(workspace.setStatus).toHaveBeenLastCalledWith(
      'Saved 3 projects to your account.'
    );
  });

  it('stops at an expired sign-in and attempts nothing more', async () => {
    const workspace = host(async (projectId) => {
      if (projectId === 'a') return { state: 'adopted' };
      throw new ApiError(401, 'Signed out.');
    });
    workspace.remoteVersions.set('a', 1);
    pending(workspace);
    await run.saveAllToAccount(workspace, candidates);
    expect(workspace.adoptLocalProject).toHaveBeenCalledTimes(2);
    expect(workspace.syncRun()).toEqual([
      expect.objectContaining({ state: 'synced' }),
      expect.objectContaining({
        state: 'failed',
        detail: 'Your sign-in expired. Sign in again, then retry.'
      }),
      expect.objectContaining({
        state: 'failed',
        detail: 'Not attempted — sign in again first.'
      })
    ]);
    expect(workspace.remoteVersions.size).toBe(0);
    expect(workspace.endCloudSettingsSession).toHaveBeenCalledOnce();
    expect(workspace.setStatus).toHaveBeenLastCalledWith(
      'Saved 1 project · 2 could not be saved.'
    );
  });
});

describe('settling an account conflict after its module loads', () => {
  it('takes the account copy that already holds this version', async () => {
    loadProject.mockResolvedValue(local);
    const workspace = host();
    await run.reconcileAccountConflict(workspace, local.projectId, local, null);
    expect(workspace.acceptAccountDocument).toHaveBeenCalledWith(local, local);
    expect(workspace.setSaveState).toHaveBeenCalledWith('synced');
    expect(workspace.setStatus).toHaveBeenCalledWith(
      'Your account already holds this version.'
    );
  });

  it('keeps the question about this document when the account cannot answer', async () => {
    loadProject.mockRejectedValue(new Error('Network down.'));
    const workspace = host();
    const conflict: ProjectConflict = {
      projectId: local.projectId,
      source: 'account',
      localDocument: { ...local, version: local.version - 1 },
      remoteDocument: local,
      expectedRemoteVersion: local.version
    };
    workspace.setAccountConflict(conflict);
    await run.reconcileAccountConflict(workspace, local.projectId, local, {
      conflict
    });
    expect(workspace.accountConflict()).not.toBe(conflict);
    expect(workspace.accountConflict()?.localDocument).toEqual(local);
    expect(workspace.setStatus).toHaveBeenCalledWith(
      'Network down. Your work remains saved on this device.'
    );
    expect(workspace.acceptAccountDocument).not.toHaveBeenCalled();
  });

  it.each([
    ['the account copy answers', false],
    ['the account cannot answer', true]
  ])('stops once another tab owns the project when %s', async (_, fails) => {
    const workspace = {
      ...host(),
      remoteVersions: new Map<string, number>([
        [local.projectId, local.version]
      ]),
      holdsProject: vi.fn(() => true)
    };
    // Taken while the account copy was being read.
    loadProject.mockImplementation(async () => {
      workspace.holdsProject.mockReturnValue(false);
      if (fails) throw new Error('Network down.');
      return { ...local, version: local.version + 1 };
    });
    await run.reconcileAccountConflict(workspace, local.projectId, local, null);
    expect(workspace.acceptAccountDocument).not.toHaveBeenCalled();
    expect(workspace.setSaveState).not.toHaveBeenCalled();
    expect(workspace.setStatus).not.toHaveBeenCalled();
    expect(workspace.setAccountConflict).not.toHaveBeenCalled();
    expect(workspace.autosave.haltForConflict).not.toHaveBeenCalled();
    expect(workspace.remoteVersions.get(local.projectId)).toBe(local.version);
  });

  it('drops the superseded question when another tab takes the project during a re-check', async () => {
    const workspace = { ...host(), holdsProject: () => false };
    const conflict: ProjectConflict = {
      projectId: local.projectId,
      source: 'account',
      localDocument: { ...local, version: local.version - 1 },
      remoteDocument: local,
      expectedRemoteVersion: local.version
    };
    loadProject.mockResolvedValue({ ...local, version: local.version + 1 });
    workspace.setAccountConflict(conflict);
    await run.reconcileAccountConflict(workspace, local.projectId, local, {
      conflict
    });
    expect(workspace.accountConflict()).toBeNull();
    expect(workspace.acceptAccountDocument).not.toHaveBeenCalled();
  });
});

describe('resolving a conflict after its module loads', () => {
  const remote = { ...local, version: local.version + 1 };
  const conflict: ProjectConflict = {
    projectId: local.projectId,
    source: 'account',
    localDocument: local,
    remoteDocument: remote,
    expectedRemoteVersion: remote.version
  };

  it('keeps this browser’s version with a fenced account write', async () => {
    saveRevision.mockResolvedValue({ ...local, version: remote.version + 1 });
    const workspace = host();
    workspace.setAccountConflict(conflict);
    await run.resolveAccountConflict(workspace, conflict, 'keep-mine');
    expect(saveRevision).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: local.projectId,
        reason: 'Kept this device’s version',
        expectedVersion: remote.version
      })
    );
    expect(workspace.showAccountEcho).toHaveBeenCalled();
    expect(workspace.accountConflict()).toBeNull();
    expect(workspace.setSaveState).toHaveBeenCalledWith('synced');
    expect(workspace.setStatus).toHaveBeenCalledWith(
      'Kept this browser’s version.'
    );
  });

  it('lets a refused account write reach the workspace', async () => {
    saveRevision.mockRejectedValue(new ApiError(409, 'Version moved.'));
    const workspace = host();
    workspace.setAccountConflict(conflict);
    await expect(
      run.resolveAccountConflict(workspace, conflict, 'keep-mine')
    ).rejects.toThrow('Version moved.');
    expect(workspace.accountConflict()).toBe(conflict);
    expect(workspace.setStatus).not.toHaveBeenCalled();
  });

  it('takes the room’s live version through the session', async () => {
    const workspace = host();
    await run.resolveRoomConflict(workspace, conflict, 'use-remote', {
      role: null,
      lease: null
    });
    expect(workspace.collaboration.useRemoteVersion).toHaveBeenCalledWith(
      remote.version
    );
    expect(workspace.setStatus).toHaveBeenCalledWith('Using the live version.');
  });

  it('refuses when the live version moved before the choice applied', async () => {
    const workspace = host();
    workspace.collaboration.useRemoteVersion.mockReturnValue(false);
    await expect(
      run.resolveRoomConflict(workspace, conflict, 'use-remote', {
        role: null,
        lease: null
      })
    ).rejects.toThrow(
      'The live version changed before your choice could be applied.'
    );
    expect(workspace.setStatus).not.toHaveBeenCalled();
  });
});

describe('the workspace loads the module inside each gesture’s failure path', () => {
  const app = readFileSync(resolve(__dirname, '../App.tsx'), 'utf8');

  /** The source of App's `name` function, to its closing brace. */
  function handler(name: string): string {
    const start = app.search(
      new RegExp(`^ {2}(?:async )?function ${name}\\(`, 'm')
    );
    expect(start).toBeGreaterThan(-1);
    return app.slice(start, app.indexOf('\n  }\n', start));
  }

  it.each([
    ['handleSaveToAccount', 'Could not save ${project.name} to your account.'],
    ['resolveAccountConflict', 'Could not resolve the conflict.'],
    ['resolveRoomConflict', 'Could not resolve the conflict.']
  ])('%s reports a chunk that cannot load in its catch', (name, fallback) => {
    const body = handler(name);
    const tryAt = body.indexOf('try {');
    const loadAt = body.indexOf("import('./lib/accountGestureRun')");
    const catchAt = body.indexOf('} catch (error) {');
    expect(tryAt).toBeGreaterThan(-1);
    expect(loadAt).toBeGreaterThan(tryAt);
    expect(catchAt).toBeGreaterThan(loadAt);
    expect(body.slice(catchAt)).toContain(fallback);
  });

  it.each(['handleSaveAllToAccount', 'handleRetrySync'])(
    '%s says why when the module cannot load',
    (name) => {
      const body = handler(name);
      expect(body).toMatch(
        /import\('\.\/lib\/accountGestureRun'\)\.catch\(\s*(?:accountSyncLoadFailed|\(error: unknown\) => \{[^}]*accountSyncLoadFailed\(error\))/
      );
    }
  );

  it('raiseAccountConflict reports a chunk that cannot load as an unreadable account copy', () => {
    const body = handler('raiseAccountConflict');
    const loadAt = body.indexOf("import('./lib/accountGestureRun').catch(");
    expect(loadAt).toBeGreaterThan(-1);
    expect(body.slice(loadAt)).toContain(
      "errorMessage(error, 'Could not load the account copy.')"
    );
    expect(body.slice(loadAt)).toContain('recheck?.onSettled()');
  });

  it('leaves the conflict resolution chunk to this module alone', () => {
    expect(app).not.toContain("import('./lib/conflictResolution')");
    expect(app).not.toMatch(
      /^import (?!type )[^;]*from '\.\/lib\/accountGestureRun'/m
    );
  });
});

describe('encrypted account checkpoints racing the room', () => {
  const conflict = new ApiError(409, 'Moved', 'REVISION_CONFLICT');
  const remote = { ...local, version: local.version + 1 };
  const author = { userId: USER, device: 'Laptop' };
  function save(
    read: () => ProjectDocument | null = () => local,
    reason = 'Before drilling',
    document = local
  ) {
    return run.saveAccountCheckpoint(
      {
        projectId: local.projectId,
        document,
        expectedVersion: local.version
      },
      reason,
      author,
      true,
      read
    );
  }

  it.each(['Before drilling', 'Manual save'])(
    'reuses one %s checkpoint on the verified room head',
    async (reason) => {
      saveRevision
        .mockRejectedValueOnce(conflict)
        .mockImplementationOnce(
          async (input) => (input as { document: ProjectDocument }).document
        );
      loadProject.mockResolvedValue(remote);
      const saved = await save(() => local, reason);
      expect(saveRevision).toHaveBeenCalledTimes(2);
      const first = saveRevision.mock.calls[0]![0] as {
        savedRevisionId: string;
      };
      expect(first).toMatchObject({ expectedVersion: local.version });
      expect(saveRevision.mock.calls[1]![0]).toEqual({
        ...first,
        expectedVersion: remote.version
      });
      if (!saved || saved === 'refused') throw new Error('Checkpoint missing');
      expect(
        saved.checkpoints.filter(
          (point) => point.revisionId === first.savedRevisionId
        )
      ).toEqual([expect.objectContaining({ reason, author })]);
    }
  );

  it('names work built on an earlier edit the room landed first', async () => {
    const edited = appendRevision(
      { ...remote, version: remote.version + 1, name: 'Second edit' },
      'Second edit'
    );
    saveRevision
      .mockRejectedValueOnce(conflict)
      .mockImplementationOnce(
        async (input) => (input as { document: ProjectDocument }).document
      );
    loadProject.mockResolvedValue(remote);
    const saved = await save(() => edited, 'Two edits', edited);
    expect(saveRevision.mock.calls[1]![0]).toMatchObject({
      expectedVersion: remote.version
    });
    expect(saved).toMatchObject({ name: 'Second edit' });
  });

  it('never names over work this save did not hold', async () => {
    const later = appendRevision(
      { ...remote, name: 'Later edit' },
      'Later edit'
    );
    const other = { ...remote, name: 'Other version' };
    for (const head of [later, other]) {
      saveRevision.mockClear().mockRejectedValue(conflict);
      loadProject.mockResolvedValue(head);
      await expect(save()).resolves.toBe('refused');
      expect(saveRevision).toHaveBeenCalledTimes(1);
    }
  });

  it('stops when the account keeps moving', async () => {
    saveRevision.mockRejectedValue(conflict);
    loadProject.mockResolvedValue(remote);
    await expect(save()).resolves.toBe('refused');
    expect(saveRevision).toHaveBeenCalledTimes(3);
  });

  it.each([conflict, new TypeError('Lost response')])(
    'recognizes a committed save despite %s',
    async (error) => {
      saveRevision.mockImplementationOnce(async (input) => {
        loadProject.mockResolvedValue(
          (input as { document: ProjectDocument }).document
        );
        throw error;
      });
      const saved = await save();
      if (!saved || saved === 'refused') throw new Error('Checkpoint missing');
      expect(saved.checkpoints.at(-1)).toMatchObject({
        reason: 'Before drilling',
        author
      });
      expect(saveRevision).toHaveBeenCalledTimes(1);
    }
  );

  it('leaves integrity refusals to the repair path without a retry', async () => {
    const error = new ApiError(
      503,
      'Unverified head',
      'PROJECT_DOCUMENT_UNAVAILABLE'
    );
    saveRevision.mockRejectedValue(error);
    await expect(save()).rejects.toBe(error);
    expect(loadProject).not.toHaveBeenCalled();
    expect(saveRevision).toHaveBeenCalledTimes(1);
  });

  it('cancels if ownership changes during readback', async () => {
    let current = true;
    saveRevision.mockRejectedValue(conflict);
    loadProject.mockImplementationOnce(async () => {
      current = false;
      return remote;
    });
    await expect(save(() => (current ? local : null))).resolves.toBeNull();
    expect(saveRevision).toHaveBeenCalledTimes(1);
  });
});
