import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { fromBase64Url, parseEnvelope } from '@openzcad/crypto';
import { withEncryptedProjectInfo } from '../../apps/web/worker/e2eeProjectDocuments';
import { d1Database } from '../d1-sqlite';
import {
  createPrimitiveInPlace,
  expect,
  expectBodyCount,
  stubApi,
  test
} from './openzcad-fixtures';
import {
  createE2eeServer,
  E2E_USER_ID,
  installE2eeServer,
  installUploadRoutes,
  openEncryptionSettings,
  seedE2eeDevice,
  writeDevice,
  type E2eeServer
} from './e2ee-fixtures';

/** Autosave waits out a 3 s idle delay; the MLS Worker starts on first use. */
const SYNC_BUDGET_MS = 30_000;
const STEP = readFileSync('test/parity/corpus/b-unit-mm-cube.step');
const STEP_SHA256 = createHash('sha256').update(STEP).digest('hex');

/** The shelf as the Worker lists it: format-2 rows and their project info. */
async function listing(server: E2eeServer) {
  const rows = server.db
    .prepare(
      `SELECT id, document_version, revision_count, last_revision_id, updated_at
       FROM projects WHERE user_id = ? AND storage_format = 2`
    )
    .all(E2E_USER_ID) as {
    id: string;
    document_version: number;
    revision_count: number;
    last_revision_id: string | null;
    updated_at: string;
  }[];
  return withEncryptedProjectInfo(d1Database(server.db), E2E_USER_ID, {
    projects: rows.map((row) => ({
      projectId: row.id as never,
      name: 'Encrypted project',
      revisionCount: row.revision_count,
      ...(row.last_revision_id
        ? { lastRevisionId: row.last_revision_id as never }
        : {}),
      updatedAt: row.updated_at,
      documentVersion: row.document_version,
      organization: { status: 'active', pinned: false, sortOrder: 0 },
      storageFormat: 2
    }))
  });
}

const count = (server: E2eeServer, sql: string) =>
  (server.db.prepare(sql).get() as { n: number }).n;

/** The app's routes for an account that encrypts new projects. */
async function serveAccount(page: Page, server: E2eeServer) {
  await stubApi(page);
  await installE2eeServer(page.context(), server);
  await installUploadRoutes(page, server);
  await page.route('**/api/projects', async (route) => {
    if (route.request().method() !== 'GET') {
      return route.fulfill({
        status: 409,
        json: {
          error: 'Plaintext projects are refused for this account.',
          code: 'ENCRYPTED_PROJECTS_REQUIRED'
        }
      });
    }
    return route.fulfill({ json: await listing(server) });
  });
  // Every plaintext route of a format-2 project answers as the Worker's
  // format gate does (slices 4-1 and 4-6).
  await page.route(/\/api\/projects\/proj_[^/]+(\/.*)?$/, (route) =>
    route.fulfill({
      status: 409,
      json: {
        error: 'This project is end-to-end encrypted.',
        code: 'PROJECT_FORMAT_UNSUPPORTED'
      }
    })
  );
}

/**
 * Watches every content write `page` sends on a plaintext route: a project
 * created or saved with its document, a revision, an artifact or import
 * finalize, a plaintext upload session, and any request on an upload
 * session that the encrypted blob route did not open. Encrypted blobs use
 * the same `/api/uploads/:id/…` transport, so a session counts as encrypted
 * only when `…/blobs/uploads` handed it out; the classification waits for
 * those answers, which may still be parsing when the upload goes out.
 */
function watchPlaintextContentWrites(page: Page) {
  const writes: { method: string; path: string; session?: string }[] = [];
  const encryptedSessions = new Set<string>();
  const answers: Promise<void>[] = [];
  page.on('request', (request) => {
    const method = request.method();
    if (method === 'GET' || method === 'HEAD') return;
    const path = new URL(request.url()).pathname;
    const session = /^\/api\/uploads\/([^/]+)\//.exec(path)?.[1];
    if (
      session ||
      path === '/api/uploads' ||
      path === '/api/projects' ||
      path === '/api/imports/finalize' ||
      path.startsWith('/api/artifacts') ||
      /^\/api\/projects\/[^/]+\/(document|revisions|artifacts)(\/|$)/.test(path)
    ) {
      writes.push({
        method,
        path,
        ...(session ? { session: decodeURIComponent(session) } : {})
      });
    }
  });
  page.on('response', (response) => {
    if (
      response.request().method() !== 'POST' ||
      !new URL(response.url()).pathname.endsWith('/blobs/uploads')
    ) {
      return;
    }
    answers.push(
      response
        .json()
        .then((body: { session?: { uploadSessionId: string } }) => {
          if (body.session) encryptedSessions.add(body.session.uploadSessionId);
        })
        .catch(() => undefined)
    );
  });
  /** The writes, split by whether an encrypted blob session carried them. */
  return async () => {
    await Promise.all(answers);
    const named = ({ method, path }: (typeof writes)[number]) =>
      `${method} ${path}`;
    const encrypted = (write: (typeof writes)[number]) =>
      write.session !== undefined && encryptedSessions.has(write.session);
    return {
      plaintext: writes.filter((write) => !encrypted(write)).map(named),
      encrypted: writes.filter(encrypted).map(named)
    };
  };
}

/** Whether this browser's own source store holds the bytes. */
const holdsSource = (page: Page) =>
  page.evaluate(async (checksum) => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('openzcad-v2');
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('open failed'));
    });
    try {
      if (!db.objectStoreNames.contains('sourceBlobs')) return false;
      return await new Promise<boolean>((resolve, reject) => {
        const request = db
          .transaction('sourceBlobs', 'readonly')
          .objectStore('sourceBlobs')
          .count(checksum);
        request.onsuccess = () => resolve(request.result === 1);
        request.onerror = () => reject(request.error ?? new Error('count'));
      });
    } finally {
      db.close();
    }
  }, STEP_SHA256);

/**
 * ADR-024 Phase 4, slice 4-6: a STEP file imported into an end-to-end
 * encrypted project is stored as an encrypted content blob through the
 * ordinary upload session, named by the encrypted document, and a fresh
 * browser of the same device, holding no copy of the file, resolves the
 * exact source from the account: it learns the blob's key from the
 * verified head and decrypts the blob in the decode worker before the
 * geometry worker rebuilds the import. No plaintext upload route is used.
 */
test('imports a STEP file into an encrypted project and resolves it in a fresh browser', async ({
  page,
  browser
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const plaintextUploads: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (
      (path === '/api/uploads' || path.startsWith('/api/artifacts')) &&
      request.method() !== 'GET'
    ) {
      plaintextUploads.push(`${request.method()} ${path}`);
    }
  });
  const server = createE2eeServer({ projectsEnabled: true });
  await serveAccount(page, server);

  await page.goto('/');
  const seeded = await seedE2eeDevice(page, server);
  const settings = await openEncryptionSettings(page);
  const toggle = settings.getByRole('checkbox', {
    name: 'Encrypt new projects'
  });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  await page.getByLabel('Project name').fill('Secret fixture');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel(/^Import STEP or /).setInputFiles({
    name: 'secret-cube.step',
    mimeType: 'application/step',
    buffer: STEP
  });
  await expectBodyCount(page, 1);
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  // One encrypted import source, named by the saved head. A separate shelf
  // thumbnail may already have uploaded by the time the document is saved.
  await expect
    .poll(() => count(server, 'SELECT COUNT(*) AS n FROM e2ee_version_blobs'), {
      timeout: SYNC_BUDGET_MS
    })
    .toBeGreaterThan(0);
  const sources = server.db
    .prepare(
      "SELECT blob_id, kind FROM e2ee_content_blobs WHERE kind != 'thumbnail'"
    )
    .all() as { blob_id: string; kind: string }[];
  expect(sources).toEqual([
    { blob_id: expect.any(String), kind: 'import-source' }
  ]);
  expect(count(server, 'SELECT COUNT(*) AS n FROM artifacts')).toBe(0);
  const { blob_id: blobId } = sources[0]!;
  // The account holds ciphertext only: neither the file nor its name.
  const stored = [
    JSON.stringify(server.db.prepare('SELECT * FROM e2ee_content_blobs').all()),
    JSON.stringify(
      server.db.prepare('SELECT * FROM e2ee_project_versions').all()
    ),
    ...[...server.objects.values()].map((bytes) =>
      Buffer.from(bytes).toString('latin1')
    )
  ].join('\n');
  expect(stored).not.toContain('secret-cube');
  expect(stored).not.toContain('ISO-10303-21');
  expect(plaintextUploads).toEqual([]);

  // Reload: the project reopens from the account copy with its import.
  await page.reload();
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await expectBodyCount(page, 1);

  // A fresh browser of the same device holds no copy of the file.
  const fresh = await browser.newContext();
  try {
    const second = await fresh.newPage();
    second.on('pageerror', (error) => errors.push(error.message));
    const blobReads: string[] = [];
    second.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith(`/blobs/${blobId}`)) {
        blobReads.push(request.method());
      }
    });
    await serveAccount(second, server);
    await second.goto('/');
    await writeDevice(second, seeded.device);
    await second.reload();
    expect(await holdsSource(second)).toBe(false);
    const card = second.locator('.start-tile-project', {
      hasText: 'Secret fixture'
    });
    await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await card.locator('.start-tile-open').click();
    // The exact source resolved: the import rebuilds its body, from the
    // one blob this browser read and decrypted (it had no copy before).
    await expectBodyCount(second, 1);
    expect(blobReads).toEqual(['GET']);
    await expect(second.getByText(/could not be fetched/)).toHaveCount(0);
  } finally {
    await fresh.close();
  }
  expect(errors).toEqual([]);
});

/**
 * The public library builds this model with its STEP file embedded in the
 * document, a form encrypted projects refuse: "Save to my account" answered
 * that they "cannot hold files embedded in the document yet", for a file the
 * user never imported. The save now stores the file as an encrypted blob, the
 * save state the library left on the device can still be restored, and a
 * fresh browser rebuilds the bin.
 */
test('saves a library model to an encrypted account and opens it in a fresh browser', async ({
  page,
  browser
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const contentWrites = watchPlaintextContentWrites(page);
  const server = createE2eeServer({ projectsEnabled: true });
  await serveAccount(page, server);

  await page.goto('/');
  const seeded = await seedE2eeDevice(page, server);
  const settings = await openEncryptionSettings(page);
  const toggle = settings.getByRole('checkbox', {
    name: 'Encrypt new projects'
  });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  await page.goto('/models/gridfinity-bin');
  await page
    .getByRole('button', { name: 'Open in editor' })
    .click({ timeout: SYNC_BUDGET_MS });
  await expectBodyCount(page, 1, SYNC_BUDGET_MS);
  expect(count(server, 'SELECT COUNT(*) AS n FROM projects')).toBe(0);

  await page
    .getByRole('button', { name: 'Save to my account', exact: true })
    .click();
  const saved = page.getByRole('status', { name: 'Saved', exact: true });
  await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await expectBodyCount(page, 1);
  const sources = () =>
    count(
      server,
      "SELECT COUNT(*) AS n FROM e2ee_content_blobs WHERE kind = 'import-source'"
    );
  expect(sources()).toBe(1);

  // The library's own save state still embeds the file on this device.
  const versions = () =>
    count(server, 'SELECT MAX(document_version) AS n FROM projects');
  const beforeRestore = versions();
  const row = page.locator('.revision-row', { hasText: 'Bin' }).last();
  await row.hover();
  await row.getByRole('button', { name: 'Restore Bin' }).click();
  await expect(page.getByRole('contentinfo')).toContainText('Restored');
  await expect
    .poll(versions, { timeout: SYNC_BUDGET_MS })
    .toBeGreaterThan(beforeRestore);
  await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await expectBodyCount(page, 1);
  // The same bytes, so the same blob.
  expect(sources()).toBe(1);

  const stored = [...server.objects.values()]
    .map((bytes) => Buffer.from(bytes).toString('latin1'))
    .join('\n');
  expect(stored).not.toContain('ISO-10303-21');
  expect((await contentWrites()).plaintext).toEqual([]);

  const fresh = await browser.newContext();
  try {
    const second = await fresh.newPage();
    second.on('pageerror', (error) => errors.push(error.message));
    await serveAccount(second, server);
    await second.goto('/');
    await writeDevice(second, seeded.device);
    await second.reload();
    const card = second.locator('.start-tile-project', {
      hasText: 'Gridfinity bin'
    });
    await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
    // Whether the first browser's view is offered to resume depends on a
    // timer; the modal hides the status bar, so answer it either way.
    const resume = second.getByRole('dialog', {
      name: 'Resume where you left off?'
    });
    await second.addLocatorHandler(
      resume,
      async () => {
        await resume
          .getByRole('button', { name: 'Open with default view' })
          .click();
      },
      { times: 1 }
    );
    await card.locator('.start-tile-open').click();
    await expectBodyCount(second, 1, SYNC_BUDGET_MS);
    await expect(second.getByText(/could not be fetched/)).toHaveCount(0);
  } finally {
    await fresh.close();
  }
  expect(errors).toEqual([]);
});

/**
 * ADR-024 Phase 4, slice 4-8: Duplicate on the shelf copies an end-to-end
 * encrypted project in the browser. The page decrypts the verified head,
 * builds the copy with the ordinary builders and writes its first version
 * under a new MLS group, naming the source's blob with the same id and key;
 * the account copies the blob's ciphertext byte for byte, so nothing is
 * uploaded or encrypted again. A fresh browser of the same device, holding
 * no copy of the file, opens the copy and rebuilds its import from the
 * copy's own blob.
 */
test('duplicates an encrypted project and opens the copy in a fresh browser', async ({
  page,
  browser
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const uploads: string[] = [];
  const server = createE2eeServer({ projectsEnabled: true });
  await serveAccount(page, server);

  await page.goto('/');
  const seeded = await seedE2eeDevice(page, server);
  const settings = await openEncryptionSettings(page);
  const toggle = settings.getByRole('checkbox', {
    name: 'Encrypt new projects'
  });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  await page.getByLabel('Project name').fill('Secret original');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel(/^Import STEP or /).setInputFiles({
    name: 'secret-cube.step',
    mimeType: 'application/step',
    buffer: STEP
  });
  await expectBodyCount(page, 1);
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await expect
    .poll(() => count(server, 'SELECT COUNT(*) AS n FROM e2ee_version_blobs'), {
      timeout: SYNC_BUDGET_MS
    })
    .toBeGreaterThan(0);
  const { project_id: sourceId, blob_id: blobId } = server.db
    .prepare(
      "SELECT project_id, blob_id FROM e2ee_content_blobs WHERE kind = 'import-source'"
    )
    .get() as { project_id: string; blob_id: string };

  await page.getByTitle('Back to projects').click();
  // Leaving publishes shelf thumbnails; the import is never stored again.
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && path.endsWith('/blobs/uploads')) {
      const { kind } = request.postDataJSON() as { kind: string };
      if (kind !== 'thumbnail') uploads.push(`${kind} ${path}`);
    }
  });
  await page
    .getByRole('button', { name: 'Actions for Secret original', exact: true })
    .click();
  await page.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect(
    page.locator('.start-tile-open', { hasText: 'Secret original (copy)' })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  const copies = server.db
    .prepare(
      `SELECT project_id, object_key FROM e2ee_content_blobs
       WHERE blob_id = ? ORDER BY project_id = ? DESC`
    )
    .all(blobId, sourceId) as { project_id: string; object_key: string }[];
  expect(copies).toHaveLength(2);
  const copyId = copies[1]!.project_id;
  expect(copyId).not.toBe(sourceId);
  // Byte for byte the source's ciphertext, uploaded by nobody.
  expect(Buffer.from(server.objects.get(copies[1]!.object_key)!)).toEqual(
    Buffer.from(server.objects.get(copies[0]!.object_key)!)
  );
  expect(uploads).toEqual([]);
  // Still ciphertext only: neither the file nor the names.
  const stored = [
    JSON.stringify(server.db.prepare('SELECT * FROM projects').all()),
    JSON.stringify(
      server.db.prepare('SELECT * FROM e2ee_project_envelopes').all()
    ),
    ...[...server.objects.values()].map((bytes) =>
      Buffer.from(bytes).toString('latin1')
    )
  ].join('\n');
  expect(stored).not.toContain('Secret original');
  expect(stored).not.toContain('ISO-10303-21');

  // A fresh browser of the same device holds no copy of the file.
  const fresh = await browser.newContext();
  try {
    const second = await fresh.newPage();
    second.on('pageerror', (error) => errors.push(error.message));
    const blobReads: string[] = [];
    second.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path.endsWith(`/blobs/${blobId}`)) blobReads.push(path);
    });
    await serveAccount(second, server);
    await second.goto('/');
    await writeDevice(second, seeded.device);
    await second.reload();
    expect(await holdsSource(second)).toBe(false);
    const card = second.locator('.start-tile-project', {
      hasText: 'Secret original (copy)'
    });
    await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await card.locator('.start-tile-open').click();
    await expectBodyCount(second, 1);
    // The import rebuilt from the copy's own blob.
    expect(blobReads).toEqual([
      `/api/e2ee/projects/${encodeURIComponent(copyId)}/blobs/${blobId}`
    ]);
    await expect(second.getByText(/could not be fetched/)).toHaveCount(0);
  } finally {
    await fresh.close();
  }
  expect(errors).toEqual([]);
});

/**
 * ADR-024 Phase 4, slice 4-7: leaving an encrypted project publishes its
 * shelf thumbnail as an encrypted thumbnail blob named by a new project
 * info, never an artifact, and a fresh browser of the same device, holding
 * no cached thumbnail, decrypts the project's name and its picture on the
 * shelf: it learns the thumbnail's key from the verified project info and
 * reads the blob through the decode worker, never the plaintext artifact
 * download.
 */
test('decrypts shelf names and thumbnails of an encrypted project in a fresh browser', async ({
  page,
  browser
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const plaintextFiles: string[] = [];
  const watchPlaintext = (target: Page) =>
    target.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (path === '/api/uploads' || path.startsWith('/api/artifacts')) {
        plaintextFiles.push(`${request.method()} ${path}`);
      }
    });
  watchPlaintext(page);
  const server = createE2eeServer({ projectsEnabled: true });
  await serveAccount(page, server);

  await page.goto('/');
  const seeded = await seedE2eeDevice(page, server);
  const settings = await openEncryptionSettings(page);
  const toggle = settings.getByRole('checkbox', {
    name: 'Encrypt new projects'
  });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);

  await page.getByLabel('Project name').fill('Secret shelf part');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });

  // Leaving the workspace captures the card and publishes it encrypted.
  await page.getByTitle('Back to projects').click();
  await expect
    .poll(
      () =>
        count(
          server,
          "SELECT COUNT(*) AS n FROM e2ee_content_blobs WHERE kind = 'thumbnail'"
        ),
      { timeout: SYNC_BUDGET_MS }
    )
    .toBe(1);
  const { blob_id: thumbnailId } = server.db
    .prepare("SELECT blob_id FROM e2ee_content_blobs WHERE kind = 'thumbnail'")
    .get() as { blob_id: string };
  await expect
    .poll(
      () => {
        const row = server.db
          .prepare(
            "SELECT envelope FROM e2ee_project_envelopes WHERE kind = 'project-info'"
          )
          .get() as { envelope: string };
        const header = parseEnvelope(fromBase64Url(row.envelope)).header;
        return header.class === 'project' ? header.blobIds : [];
      },
      { timeout: SYNC_BUDGET_MS }
    )
    .toEqual([thumbnailId]);
  expect(count(server, 'SELECT COUNT(*) AS n FROM artifacts')).toBe(0);
  const stored = [
    JSON.stringify(server.db.prepare('SELECT * FROM projects').all()),
    JSON.stringify(
      server.db.prepare('SELECT * FROM e2ee_project_envelopes').all()
    ),
    ...[...server.objects.values()].map((bytes) =>
      Buffer.from(bytes).toString('latin1')
    )
  ].join('\n');
  expect(stored).not.toContain('Secret shelf part');
  expect(stored).not.toContain('WEBPVP8');

  // A fresh browser of the same device: no cached picture, no pins.
  const fresh = await browser.newContext();
  try {
    const second = await fresh.newPage();
    second.on('pageerror', (error) => errors.push(error.message));
    watchPlaintext(second);
    const thumbnailReads: string[] = [];
    second.on('request', (request) => {
      if (new URL(request.url()).pathname.endsWith(`/blobs/${thumbnailId}`)) {
        thumbnailReads.push(request.method());
      }
    });
    await serveAccount(second, server);
    await second.goto('/');
    await writeDevice(second, seeded.device);
    await second.reload();
    const card = second.locator('.start-tile-project', {
      hasText: 'Secret shelf part'
    });
    await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
    const picture = card.locator('img');
    await expect(picture).toHaveAttribute('src', /^data:image\/webp;base64,/, {
      timeout: SYNC_BUDGET_MS
    });
    expect(thumbnailReads).toContain('GET');
  } finally {
    await fresh.close();
  }
  expect(plaintextFiles).toEqual([]);
  expect(errors).toEqual([]);
});

/**
 * An export of an end-to-end encrypted project is a download only (#1843):
 * no `export` content blob is uploaded and no project info lists one. The
 * encrypted project archived exports through its own path (an `export`
 * blob plus a project-info update), which the plaintext `/api/uploads`
 * watch in modeling.spec.ts never sees. Thumbnail blobs, which the app may
 * publish on its own, are told apart by kind.
 */
test(
  'a STEP export of an encrypted project is a download only and stores no copy',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const server = createE2eeServer({ projectsEnabled: true });
    await serveAccount(page, server);

    await page.goto('/');
    await seedE2eeDevice(page, server);
    const settings = await openEncryptionSettings(page);
    const toggle = settings.getByRole('checkbox', {
      name: 'Encrypt new projects'
    });
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);

    await page.getByLabel('Project name').fill('Secret export part');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await expect(
      page.getByRole('status', { name: 'Saved', exact: true })
    ).toBeVisible({ timeout: SYNC_BUDGET_MS });

    // Every upload other than a thumbnail, from here on: encrypted blobs,
    // and plaintext upload sessions, which the stub refuses before anything
    // reaches the database, so only the request itself shows one.
    const blobUploads: string[] = [];
    page.on('request', (request) => {
      if (request.method() !== 'POST') return;
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/blobs/uploads') || path === '/api/uploads') {
        const { kind } = request.postDataJSON() as { kind: string };
        if (kind !== 'thumbnail') blobUploads.push(`${path} ${kind}`);
      }
    });

    const fileMenu = page.locator('details.file-menu');
    await fileMenu.locator('summary').click();
    const downloadPromise = page.waitForEvent('download');
    await fileMenu.getByRole('button', { name: /STEP/ }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Secret-export-part.step');
    // The status is set only once the old archive step had finished.
    const status = await page
      .getByRole('contentinfo')
      .getByText(/^Exported .* to Secret-export-part\.step/)
      .textContent({ timeout: SYNC_BUDGET_MS });

    expect(blobUploads).toEqual([]);
    expect(
      count(
        server,
        "SELECT COUNT(*) AS n FROM e2ee_content_blobs WHERE kind != 'thumbnail'"
      )
    ).toBe(0);
    expect(count(server, 'SELECT COUNT(*) AS n FROM artifacts')).toBe(0);
    // No project info names anything but a thumbnail: an archived export is
    // listed there by its blob id.
    const thumbnails = new Set(
      (
        server.db
          .prepare(
            "SELECT blob_id FROM e2ee_content_blobs WHERE kind = 'thumbnail'"
          )
          .all() as { blob_id: string }[]
      ).map((row) => row.blob_id)
    );
    const infos = server.db
      .prepare(
        "SELECT envelope FROM e2ee_project_envelopes WHERE kind = 'project-info'"
      )
      .all() as { envelope: string }[];
    const named = infos.flatMap(({ envelope }) => {
      const header = parseEnvelope(fromBase64Url(envelope)).header;
      return header.class === 'project' ? header.blobIds : [];
    });
    expect(named.filter((blobId) => !thumbnails.has(blobId))).toEqual([]);
    expect(status).not.toContain('archived');
    expect(errors).toEqual([]);
  }
);

/**
 * #1637: a 3MF imported into an end-to-end encrypted revision branch. The
 * triangles the feature rebuilds from are stored as an encrypted
 * `mesh-payload` blob named by the branch's saved head; nothing goes through
 * a plaintext route. While that upload cannot finish, the import still lands
 * and says the mesh is on this device only: the project does not read as
 * plainly saved, and the File menu offers the archive again. Retrying stores
 * the payload once and adds no geometry. The file the user picked is not
 * kept by an encrypted project, and the import says so in those words
 * rather than as an upload that failed.
 */
test(
  'archives a 3MF imported into an encrypted revision branch, and keeps a failed archive pending until it is retried',
  { tag: '@ci-smoke' },
  async ({ page, browser }) => {
    test.setTimeout(300_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const contentWrites = watchPlaintextContentWrites(page);
    const server = createE2eeServer({ projectsEnabled: true });
    await serveAccount(page, server);
    const projectIds = () =>
      (
        server.db
          .prepare('SELECT id FROM projects WHERE storage_format = 2')
          .all() as { id: string }[]
      ).map((row) => row.id);

    await page.goto('/');
    const seeded = await seedE2eeDevice(page, server);
    const settings = await openEncryptionSettings(page);
    const toggle = settings.getByRole('checkbox', {
      name: 'Encrypt new projects'
    });
    await expect(toggle).toBeEnabled();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);

    await page.getByLabel('Project name').fill('Secret plate');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    const saved = page.getByRole('status', { name: 'Saved', exact: true });
    await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });

    // The file the issue imported: this project's own 3MF export.
    const fileMenu = page.locator('details.file-menu');
    await fileMenu.locator('summary').click();
    await fileMenu.getByRole('button', { name: /Export mesh/ }).click();
    const exportDialog = page.getByRole('dialog', { name: /Export mesh/ });
    await exportDialog.getByRole('radio', { name: '3MF', exact: true }).check();
    // Bounded on its own: a missed download would otherwise spend the whole
    // test budget, on every retry.
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await exportDialog
      .getByRole('button', { name: 'Export 3MF', exact: true })
      .click();
    const stream = await (await downloadPromise).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const plate = Buffer.concat(chunks);
    expect(plate.subarray(0, 2).toString('latin1')).toBe('PK');

    // A named revision, branched into a project of its own.
    await page.keyboard.press('ControlOrMeta+s');
    const savedRow = page.locator('.revision-row', { hasText: 'Manual save' });
    await expect(savedRow).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });
    const [sourceId] = projectIds();
    expect(projectIds()).toHaveLength(1);
    await savedRow.hover();
    await savedRow
      .getByRole('button', { name: 'Branch Manual save into a new project' })
      .click();
    await expect(page.getByRole('contentinfo')).toContainText('Branched', {
      timeout: SYNC_BUDGET_MS
    });
    await page.getByTitle('Back to projects').click();
    await page
      .locator('.start-tile-open', { hasText: 'Secret plate (copy)' })
      .click();
    await expectBodyCount(page, 1);
    await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });
    // The branch is an encrypted project of the account, like its source.
    const branchId = projectIds().find((id) => id !== sourceId);
    expect(projectIds()).toHaveLength(2);
    expect(branchId).toBeTruthy();

    // The account cannot take the mesh for now.
    let refuseMesh = true;
    const blobStarts: string[] = [];
    await page.route('**/api/e2ee/projects/*/blobs/uploads', (route) => {
      const { kind } = route.request().postDataJSON() as { kind: string };
      if (kind !== 'thumbnail') blobStarts.push(kind);
      if (kind === 'mesh-payload' && refuseMesh) {
        return route.fulfill({
          status: 503,
          json: { error: 'Storage is unavailable.' }
        });
      }
      return route.fallback();
    });
    const meshBlobs = () =>
      server.db
        .prepare(
          "SELECT blob_id, project_id FROM e2ee_content_blobs WHERE kind = 'mesh-payload'"
        )
        .all() as { blob_id: string; project_id: string }[];

    await page.getByLabel(/^Import STEP or /).setInputFiles({
      name: 'secret-plate.3mf',
      mimeType: 'model/3mf',
      buffer: plate
    });
    // The geometry lands; the status says where the mesh is.
    await expectBodyCount(page, 2);
    await expect(page.getByRole('contentinfo')).toContainText(
      'from secret-plate.3mf (cloud archive unavailable; mesh saved locally).'
    );
    expect(meshBlobs()).toEqual([]);
    // Visibly pending, with the retry: not "Saved", and the File menu
    // names the one file still to archive.
    await expect(
      page.getByRole('group', { name: 'Workspace status' })
    ).toContainText('Local source only', { timeout: SYNC_BUDGET_MS });
    await expect(saved).toHaveCount(0);
    await expect(fileMenu.locator('summary')).toHaveAccessibleName(
      /1 import source needs archiving/
    );

    // The account answers again: the retry stores the mesh, once.
    refuseMesh = false;
    await fileMenu.locator('summary').click();
    await fileMenu
      .getByRole('button', { name: /Archive local sources/ })
      .click();
    await expect(page.getByRole('contentinfo')).toContainText(
      'Archive local sources: archived secret-plate.3mf.',
      { timeout: SYNC_BUDGET_MS }
    );
    await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await expect(fileMenu.locator('summary')).not.toHaveAccessibleName(
      /needs archiving/
    );
    await expectBodyCount(page, 2);
    expect(meshBlobs()).toEqual([
      { blob_id: expect.any(String), project_id: branchId }
    ]);
    const blobId = meshBlobs()[0]!.blob_id;
    // The branch's saved head names it, so the account keeps it: the
    // current document version, not only some earlier one.
    await expect
      .poll(
        () =>
          (
            server.db
              .prepare(
                `SELECT COUNT(*) AS n FROM projects p
                 JOIN e2ee_project_versions v
                   ON v.project_id = p.id
                  AND v.document_version = p.document_version
                 JOIN e2ee_version_blobs b
                   ON b.project_id = p.id AND b.version_hash = v.version_hash
                 WHERE p.id = ? AND b.blob_id = ?`
              )
              .get(branchId!, blobId) as { n: number }
          ).n,
        { timeout: SYNC_BUDGET_MS }
      )
      .toBe(1);

    // The same file again, with the account reachable: stored encrypted at
    // once, as the blob the account already holds, and the original's
    // absence is stated as the encrypted project's rule, never as a failed
    // upload.
    await page.getByLabel(/^Import STEP or /).setInputFiles({
      name: 'secret-plate.3mf',
      mimeType: 'model/3mf',
      buffer: plate
    });
    await expectBodyCount(page, 3);
    await expect(page.getByRole('contentinfo')).toContainText(
      'from secret-plate.3mf (original file not stored: an encrypted project keeps the imported mesh, not the original file).'
    );
    await expect(page.getByRole('contentinfo')).not.toContainText(
      'upload unavailable'
    );
    await expect(saved).toBeVisible({ timeout: SYNC_BUDGET_MS });
    expect(meshBlobs()).toEqual([{ blob_id: blobId, project_id: branchId }]);

    // Only the mesh was ever offered to the account, and only encrypted:
    // no upload of the picked file, no artifact, nothing on a plaintext
    // route.
    expect([...new Set(blobStarts)]).toEqual(['mesh-payload']);
    expect(
      count(
        server,
        "SELECT COUNT(*) AS n FROM e2ee_content_blobs WHERE kind NOT IN ('thumbnail', 'mesh-payload')"
      )
    ).toBe(0);
    expect(count(server, 'SELECT COUNT(*) AS n FROM artifacts')).toBe(0);
    // The encrypted mesh went through the shared upload transport; nothing
    // else did, and no document or finalize went to a plaintext route.
    const firstWrites = await contentWrites();
    expect(firstWrites.plaintext).toEqual([]);
    expect(firstWrites.encrypted).toContainEqual(
      expect.stringMatching(/^PUT \/api\/uploads\/[^/]+\/content$/)
    );
    const stored = [
      JSON.stringify(
        server.db.prepare('SELECT * FROM e2ee_content_blobs').all()
      ),
      JSON.stringify(
        server.db.prepare('SELECT * FROM e2ee_project_versions').all()
      ),
      ...[...server.objects.values()].map((bytes) =>
        Buffer.from(bytes).toString('latin1')
      )
    ].join('\n');
    expect(stored).not.toContain('secret-plate');
    expect(stored).not.toContain('3dmodel.model');

    // A fresh browser of the same device holds no copy of the mesh: the
    // branch rebuilds both imports from the one blob it reads and decrypts.
    const fresh = await browser.newContext();
    try {
      const second = await fresh.newPage();
      second.on('pageerror', (error) => errors.push(error.message));
      const secondWrites = watchPlaintextContentWrites(second);
      const blobReads: string[] = [];
      second.on('request', (request) => {
        if (new URL(request.url()).pathname.endsWith(`/blobs/${blobId}`)) {
          blobReads.push(request.method());
        }
      });
      await serveAccount(second, server);
      await second.goto('/');
      await writeDevice(second, seeded.device);
      await second.reload();
      const card = second.locator('.start-tile-project', {
        hasText: 'Secret plate (copy)'
      });
      await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
      // The first page's encrypted view state reaches the account 1.5 s
      // after its last interaction, once it is synced, so this browser (its
      // own workspace device) may be offered to resume it, and the modal
      // then hides the status bar. Whether it is offered depends on that
      // timer: open with the default view either way, as in
      // encrypted-room.spec.ts.
      const resume = second.getByRole('dialog', {
        name: 'Resume where you left off?'
      });
      await second.addLocatorHandler(
        resume,
        async () => {
          await resume
            .getByRole('button', { name: 'Open with default view' })
            .click();
        },
        { times: 1 }
      );
      await card.locator('.start-tile-open').click();
      await expectBodyCount(second, 3);
      expect(blobReads).toEqual(['GET']);
      await expect(second.getByText(/could not be fetched/)).toHaveCount(0);
      expect((await secondWrites()).plaintext).toEqual([]);
    } finally {
      await fresh.close();
    }
    expect(errors).toEqual([]);
  }
);
