/**
 * ADR-024 stage (b), #2618: once an account has a post-quantum floor (the
 * first version 4 entry of its device list), the Worker stores no new
 * plaintext project for it — create, adopt or copy — unless the account's
 * stored "Encrypt new projects" record says off and was written after the
 * floor (the switch MACs it again under K₂). The browser's decision can be
 * wrong when it cannot read the session and the config, or when another tab
 * records the floor after it decided; the Worker is the guarantee.
 *
 * Over the real Worker and SQLite; a classical account keeps its plaintext
 * creates whatever its preference.
 */
import { describe, expect, it } from 'vitest';
import {
  adoptProjectDocument,
  createProjectDocument,
  reidentifyProjectDocument,
  withoutDerivedProjection
} from '@openzcad/document-core';
import {
  E2EE_PQ_ENCRYPTION_REQUIRED_CODE,
  ENCRYPTED_PROJECTS_REQUIRED_CODE,
  toProjectId,
  toUserId
} from '@openzcad/shared';
import { newServer, type Server } from './support/e2ee-documents';
import {
  announcementBody,
  appendPq,
  contactsChain,
  floorFor,
  nextPqEntry,
  seedClassicalAccount
} from './support/e2ee-pq';

const USER = 'user_pq_create';
const ANNOUNCE = '/api/e2ee/pq-key-announcements';

async function classical(extraEnv: Record<string, unknown> = {}) {
  const srv = newServer([], undefined, {
    E2EE_PQ_SWITCH_ENABLED: 'true',
    ...extraEnv
  });
  const account = await seedClassicalAccount(srv.db, USER, ['dev_a']);
  return { srv, account };
}

/** Switches the account: records its post-quantum floor. */
async function recordFloor(
  srv: Server,
  account: Awaited<ReturnType<typeof seedClassicalAccount>>
): Promise<void> {
  const announced = await srv.call('POST', ANNOUNCE, {
    user: USER,
    body: await announcementBody(account, 'dev_a')
  });
  expect(announced.status, await announced.clone().text()).toBe(201);
  const floor = await appendPq(
    srv,
    account,
    await nextPqEntry(account, { floor: await floorFor(contactsChain()) })
  );
  expect(floor.status, await floor.clone().text()).toBe(200);
}

const floorAt = (srv: Server): string =>
  (
    srv.db
      .prepare(
        `SELECT MIN(created_at) AS at FROM e2ee_device_list_entries
         WHERE user_id = ? AND substr(entry, 1, 5) = 'T1pEB'`
      )
      .get(USER) as { at: string }
  ).at;

/** The account's stored opt-in, as written at `updatedAt`. */
function storePreference(
  srv: Server,
  encryptNewProjects: boolean,
  updatedAt: string
): void {
  srv.db
    .prepare(
      `INSERT INTO e2ee_project_preferences
         (user_id, encrypt_new_projects, record, record_mac, sequence, updated_at)
       VALUES (?, ?, 'cmVjb3Jk', ?, 1, ?)
       ON CONFLICT(user_id) DO UPDATE SET
         encrypt_new_projects = excluded.encrypt_new_projects,
         sequence = e2ee_project_preferences.sequence + 1,
         updated_at = excluded.updated_at`
    )
    .run(USER, encryptNewProjects ? 1 : 0, 'A'.repeat(43), updatedAt);
}

const projectCount = (srv: Server): number =>
  (
    srv.db
      .prepare('SELECT COUNT(*) AS n FROM projects WHERE user_id = ?')
      .get(USER) as { n: number }
  ).n;

const createBody = () => ({
  name: 'New part',
  initialDocument: withoutDerivedProjection(
    createProjectDocument('New part', toUserId(USER))
  )
});

const adoptBody = () => ({
  name: 'Adopted',
  adoptionProtocolVersion: 2,
  localProjectId: `proj_local_${crypto.randomUUID()}`,
  document: withoutDerivedProjection(
    adoptProjectDocument(
      reidentifyProjectDocument(
        createProjectDocument('Adopted', toUserId(USER)),
        toProjectId(`proj_${crypto.randomUUID()}`)
      ),
      toUserId(USER),
      'Adopted'
    )
  )
});

/** A plaintext project the account holds, to copy. */
async function plaintextSource(srv: Server): Promise<string> {
  const response = await srv.call('POST', '/api/projects', {
    user: USER,
    body: createBody()
  });
  expect(response.status, await response.clone().text()).toBe(201);
  return ((await response.json()) as { project: { projectId: string } }).project
    .projectId;
}

/** Create, adopt and copy, each as its own plaintext request. */
const plaintextCreates = (sourceId: string) =>
  [
    ['create', '/api/projects', createBody()],
    ['adopt', '/api/projects', adoptBody()],
    ['copy', `/api/projects/${sourceId}/duplicate`, {}]
  ] as const;

describe('plaintext project creates after the post-quantum floor (#2618)', () => {
  it('still creates, adopts and copies in plaintext for a classical account', async () => {
    const { srv } = await classical();
    const sourceId = await plaintextSource(srv);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      expect(
        response.status,
        `${label}: ${await response.clone().text()}`
      ).toBe(201);
    }
  });

  it('still creates in plaintext for a classical account that opted out', async () => {
    const { srv } = await classical();
    storePreference(srv, false, '2026-10-24T00:00:00.000Z');
    const sourceId = await plaintextSource(srv);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      expect(response.status, label).toBe(201);
    }
  });

  it('refuses plaintext create, adopt and copy for a switched account with no stored preference', async () => {
    // The browser could not read the session or the config (both failed
    // while the cookie still worked) and decided "plaintext".
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    const before = projectCount(srv);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      const text = await response.text();
      expect(response.status, `${label}: ${text}`).toBe(409);
      expect(JSON.parse(text), label).toMatchObject({
        code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
      });
    }
    expect(projectCount(srv)).toBe(before);
  });

  it('refuses when the stored "off" predates the floor', async () => {
    // A K₁-era "off" the switch never carried over to K₂ (the browser
    // reads it as unverified and encrypts): not an answer here either.
    const { srv, account } = await classical();
    storePreference(srv, false, '2026-10-24T00:00:00.000Z');
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    expect('2026-10-24T00:00:00.000Z' < floorAt(srv)).toBe(true);
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      expect(response.status, label).toBe(409);
      expect(await response.json(), label).toMatchObject({
        code: E2EE_PQ_ENCRYPTION_REQUIRED_CODE
      });
    }
  });

  it('keeps plaintext creates for a switched account whose "off" was written after the floor', async () => {
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    storePreference(
      srv,
      false,
      new Date(Date.parse(floorAt(srv)) + 1000).toISOString()
    );
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      expect(response.status, label).toBe(201);
    }
  });

  it('answers an opted-in switched account with the opt-in refusal, as before', async () => {
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    storePreference(srv, true, new Date().toISOString());
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      expect(response.status, label).toBe(409);
      expect(await response.json(), label).toMatchObject({
        code: ENCRYPTED_PROJECTS_REQUIRED_CODE
      });
    }
  });

  it('refuses whatever the rollout flags say once the floor exists', async () => {
    // The flags decide who may start the switch and use encrypted projects,
    // not what a switched account may store: closing them again must not
    // reopen plaintext (the browser refuses to create then, too).
    const { srv, account } = await classical();
    const sourceId = await plaintextSource(srv);
    await recordFloor(srv, account);
    srv.env.E2EE_PQ_SWITCH_ENABLED = 'false';
    srv.env.E2EE_PROJECTS_ENABLED = 'false';
    for (const [label, path, body] of plaintextCreates(sourceId)) {
      const response = await srv.call('POST', path, { user: USER, body });
      expect(response.status, label).toBe(409);
    }
  });
});
