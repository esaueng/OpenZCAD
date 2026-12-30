import 'fake-indexeddb/auto';
import { createProjectDocument } from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { afterEach, expect, it, vi } from 'vitest';
import type * as LocalProjectStore from './localProjectStore';
import type { ProjectStorageOwnership } from './projectTabOwnership';

const next = vi.hoisted(() => ({
  afterDocument: null as (() => Promise<void>) | null
}));
vi.mock('./localProjectStore', async (importOriginal) => {
  const actual = await importOriginal<typeof LocalProjectStore>();
  return {
    ...actual,
    saveLocalProject: async (
      ...args: Parameters<typeof actual.saveLocalProject>
    ) => {
      await actual.saveLocalProject(...args);
      await next.afterDocument?.();
    }
  };
});

const { saveAcceptedAccountCopy } = await import('./acceptedAccountCopy');
const { loadLastSyncedVersion, loadLocalProject, saveLastSyncedVersion } =
  await import('./localProjectStore');

afterEach(() => {
  next.afterDocument = null;
});

function accountCopy(version: number) {
  return {
    ...createProjectDocument('Bracket', toUserId('user_accepted_copy')),
    version
  };
}

function heldClaim(projectId: string) {
  const ownership: ProjectStorageOwnership = {
    projectId,
    settled: Promise.resolve(),
    owned: true,
    acquisition: 1,
    retain: () => () => undefined
  };
  return { ownership, read: () => (ownership.owned ? ownership : null) };
}

it('stores the document and its baseline while the project is held', async () => {
  const document = accountCopy(5);
  const { read } = heldClaim(document.projectId);
  expect(await saveAcceptedAccountCopy(document, 5, read)).toBe(true);
  expect((await loadLocalProject(document.projectId))?.version).toBe(5);
  expect(await loadLastSyncedVersion(document.projectId)).toBe(5);
});

it('leaves the next owner’s baseline alone after a takeover between the two writes', async () => {
  const document = accountCopy(5);
  const { ownership, read } = heldClaim(document.projectId);
  next.afterDocument = async () => {
    ownership.owned = false;
    await saveLastSyncedVersion(document.projectId, 6);
  };
  expect(await saveAcceptedAccountCopy(document, 5, read)).toBe(false);
  expect(await loadLastSyncedVersion(document.projectId)).toBe(6);
});

it('writes nothing once the project is another tab’s', async () => {
  const document = accountCopy(5);
  const { ownership, read } = heldClaim(document.projectId);
  ownership.owned = false;
  expect(await saveAcceptedAccountCopy(document, 5, read)).toBe(false);
  expect(await loadLocalProject(document.projectId)).toBeNull();
  expect(await loadLastSyncedVersion(document.projectId)).toBeNull();
});
