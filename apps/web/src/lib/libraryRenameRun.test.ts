import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type ProjectDocument,
  type ProjectSummary,
  type UserId
} from '@openzcad/shared';
import { ApiError } from './api';
import type * as LibraryProjectRename from './libraryProjectRename';
import type { LibraryRenameRunHost } from './libraryRenameRun';

const renameLibraryProject =
  vi.fn<typeof LibraryProjectRename.renameLibraryProject>();

vi.mock('./libraryProjectRename', async (importOriginal) => ({
  ...(await importOriginal<typeof LibraryProjectRename>()),
  renameLibraryProject: (
    ...args: Parameters<typeof LibraryProjectRename.renameLibraryProject>
  ) => renameLibraryProject(...args)
}));

/**
 * Library → Rename loads this module on the gesture (App.tsx), where it
 * already loaded `libraryProjectRename`: the tests load it the same way.
 */
const { renameInLibrary } = await import('./libraryRenameRun');
const { LibraryRenameRefusal } = await import('./libraryProjectRename');

beforeEach(() => {
  renameLibraryProject.mockReset();
});

function stored(): ProjectDocument {
  const document = createProjectDocument(
    'Bracket v2',
    toUserId('user_rename'),
    'mm'
  );
  return { ...document, projectId: PROJECT.projectId, version: 4 };
}

const PROJECT = {
  projectId: 'project_rename',
  name: 'Bracket',
  version: 3
} as unknown as ProjectSummary;

function host() {
  let projects: ProjectSummary[] = [PROJECT];
  const fake: LibraryRenameRunHost = {
    setStatus: vi.fn(),
    announce: vi.fn(),
    reportLibraryFailure: vi.fn(),
    setProjects: (next) => {
      projects = typeof next === 'function' ? next(projects) : next;
    },
    remoteVersions: new Map()
  };
  return { fake, projects: () => projects };
}

const input = (inAccount: boolean) => ({
  project: PROJECT,
  name: 'Bracket v2',
  inAccount,
  actorUserId: 'user_rename' as UserId
});

describe('renameInLibrary', () => {
  it('renames the card and records the account version', async () => {
    renameLibraryProject.mockResolvedValue(stored());
    const { fake, projects } = host();
    await expect(renameInLibrary(fake, input(true))).resolves.toBe(true);
    expect(projects()[0]!.name).toBe('Bracket v2');
    expect(fake.remoteVersions.get(PROJECT.projectId)).toBe(4);
    expect(fake.setStatus).toHaveBeenCalledWith(
      'Renamed Bracket to Bracket v2.'
    );
    expect(renameLibraryProject.mock.calls[0]![2]).toHaveProperty('account');
  });

  it('renames on this device only without touching the account', async () => {
    renameLibraryProject.mockResolvedValue(stored());
    const { fake } = host();
    await expect(renameInLibrary(fake, input(false))).resolves.toBe(true);
    expect(fake.remoteVersions.size).toBe(0);
    expect(renameLibraryProject.mock.calls[0]![2]).not.toHaveProperty(
      'account'
    );
  });

  it('says why a rename was refused, as a refusal', async () => {
    renameLibraryProject.mockRejectedValue(
      new LibraryRenameRefusal('Open it to rename it.')
    );
    const { fake, projects } = host();
    await expect(renameInLibrary(fake, input(true))).resolves.toBe(false);
    expect(fake.setStatus).toHaveBeenCalledWith('Open it to rename it.', {
      refusal: true
    });
    expect(fake.announce).toHaveBeenCalledWith(
      'Open it to rename it.',
      undefined,
      { tone: 'warning' }
    );
    expect(projects()[0]!.name).toBe('Bracket');
  });

  it('says the account copy moved on a version conflict', async () => {
    renameLibraryProject.mockRejectedValue(new ApiError(409, 'conflict'));
    const { fake } = host();
    await expect(renameInLibrary(fake, input(true))).resolves.toBe(false);
    expect(fake.setStatus).toHaveBeenCalledWith(
      'Bracket changed in your account since this list was loaded. Open it to rename it.'
    );
  });

  it('reports any other failure as the library does', async () => {
    const failure = new Error('disk full');
    renameLibraryProject.mockRejectedValue(failure);
    const { fake } = host();
    await expect(renameInLibrary(fake, input(false))).resolves.toBe(false);
    expect(fake.reportLibraryFailure).toHaveBeenCalledWith(
      failure,
      'Could not rename Bracket.'
    );
  });
});
