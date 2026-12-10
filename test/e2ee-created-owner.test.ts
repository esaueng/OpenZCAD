import { afterEach, expect, it } from 'vitest';
import { isKnownProjectOwner } from '../apps/web/src/lib/e2ee/knownProjectOwners';
import { forgetAllProjectKeys } from '../apps/web/src/lib/e2ee/unlockedProjectKeys';
import {
  createEncrypted,
  device,
  makeAccount,
  newServer,
  OTHER,
  OWNER
} from './support/e2ee-documents';

afterEach(() => forgetAllProjectKeys());

// #2912: right after New project, the page held the creator's own encrypted
// project at "Waiting for project access" until its role read loaded, and an
// import made then was refused. The creation records the owner this device
// just pinned, so the page knows it at once; nothing else is recorded.
it('knows the creator as the owner of a project it just created, and no one else', async () => {
  const owner = await makeAccount(OWNER, ['owner_laptop', 'owner_desktop']);
  const other = await makeAccount(OTHER, ['other_laptop']);
  const srv = newServer([owner, other]);
  const laptop = device(srv, owner, 'owner_laptop');
  const otherLaptop = device(srv, other, 'other_laptop');

  const {
    document: { projectId }
  } = await createEncrypted(laptop);
  expect(
    (await laptop.groups.authorityStore!.read(OWNER, projectId)).owner?.userId
  ).toBe(OWNER);
  expect(isKnownProjectOwner(OWNER, projectId)).toBe(true);
  expect(isKnownProjectOwner(OTHER, projectId)).toBe(false);

  const {
    document: { projectId: othersProject }
  } = await createEncrypted(otherLaptop);
  expect(isKnownProjectOwner(OTHER, othersProject)).toBe(true);
  expect(isKnownProjectOwner(OWNER, othersProject)).toBe(false);
});
