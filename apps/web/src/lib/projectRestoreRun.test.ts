import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type ProjectDocument,
  type ProjectSummary
} from '@openzcad/shared';
import type { ImportRunOutcome } from './importProgress';
import type { ProjectBackup } from './projectBackup';

const restored = createProjectDocument('Gearbox', toUserId('user_restore'));

const worker = vi.hoisted(() => ({
  restore: vi.fn<(file: File, owner: string) => Promise<unknown>>()
}));
vi.mock('./projectBackupWorkerClient', () => ({
  restoreProjectInWorker: (file: File, owner: string) =>
    worker.restore(file, owner)
}));

const saved = vi.hoisted(() => [] as unknown[]);
vi.mock('./localProjectStore', () => ({
  saveImportedProject: async (backup: unknown) => {
    saved.push(backup);
  }
}));

// First use of the gesture: the module loads the way the workspace loads it.
const { restoreProject } = await import('./projectRestoreRun');

const file = new File(['{}'], 'Gearbox.openzcad');

function harness(options: { origin?: boolean; current?: boolean } = {}) {
  const order: string[] = [];
  const statuses: string[] = [];
  const finished: ImportRunOutcome[] = [];
  let projects: ProjectSummary[] = [];
  const host = {
    ownerUserId: toUserId('user_restore'),
    isCurrent: () => options.current ?? true,
    stillOrigin: () => options.origin ?? true,
    flushPendingLocalSave: vi.fn(async () => {
      order.push('flush');
    }),
    open: vi.fn((document: ProjectDocument) => {
      order.push(`open ${document.name}`);
    }),
    setProjects: (
      update:
        ProjectSummary[] | ((current: ProjectSummary[]) => ProjectSummary[])
    ) => {
      projects = typeof update === 'function' ? update(projects) : update;
    },
    setStatus: (text: string) => statuses.push(text)
  };
  const sink = {
    start: vi.fn(),
    update: vi.fn(),
    finish: (outcome: ImportRunOutcome) => finished.push(outcome)
  };
  return {
    host,
    sink,
    order,
    statuses,
    finished,
    projects: () => projects
  };
}

beforeEach(() => {
  saved.length = 0;
  worker.restore.mockReset().mockResolvedValue({
    backup: { document: restored } as unknown as ProjectBackup,
    sourceBodies: new Map()
  });
});

describe('restoreProject', () => {
  it('saves the copy, opens it and says so', async () => {
    const run = harness();
    await restoreProject(run.host, file, run.sink);
    expect(worker.restore).toHaveBeenCalledWith(file, 'user_restore');
    expect(saved).toHaveLength(1);
    expect(run.sink.update).toHaveBeenCalledWith({
      phase: 'saving',
      fraction: null
    });
    expect(run.order).toEqual(['flush', 'open Gearbox']);
    expect(run.projects().map((project) => project.name)).toEqual(['Gearbox']);
    expect(run.statuses).toEqual([
      'Imported Gearbox as a separate local project.'
    ]);
    expect(run.finished).toEqual([
      { tone: 'ok', message: 'opened as Gearbox', landed: true }
    ]);
  });

  it('keeps the copy on this device when the user has moved on', async () => {
    const run = harness({ origin: false, current: false });
    await restoreProject(run.host, file, run.sink);
    expect(saved).toHaveLength(1);
    expect(run.order).toEqual([]);
    expect(run.statuses).toEqual([]);
    expect(run.finished).toEqual([
      { tone: 'ok', message: 'saved on this device', landed: false }
    ]);
  });

  it('throws a refused backup for the workspace to report', async () => {
    const run = harness();
    worker.restore.mockRejectedValue(new Error('Not a project backup.'));
    await expect(restoreProject(run.host, file, run.sink)).rejects.toThrow(
      'Not a project backup.'
    );
    expect(saved).toEqual([]);
    expect(run.finished).toEqual([]);
    expect(run.statuses).toEqual([]);
  });
});
