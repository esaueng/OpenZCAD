import type { Page } from '@playwright/test';
import { withEncryptedProjectInfo } from '../../apps/web/worker/e2eeProjectDocuments';
import { d1Database } from '../d1-sqlite';
import {
  createPrimitiveInPlace,
  expect,
  stubApi,
  test
} from './openzcad-fixtures';
import {
  createE2eeServer,
  E2E_USER_ID,
  installE2eeServer,
  openEncryptionSettings,
  seedAnotherE2eeDevice,
  seedE2eeDevice,
  type E2eeServer
} from './e2ee-fixtures';

/** Autosave waits out a 3 s idle delay; the MLS Worker starts on first use. */
const SYNC_BUDGET_MS = 30_000;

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

/** The top bar's encryption indicator (only an encrypted project has one). */
const encryptionIndicator = (page: Page) =>
  page.locator('.topbar-identity .encryption-menu');

/**
 * Issue #2401: at a phone's 390px the open panel stays inside the viewport,
 * a side gutter from each edge, and the page gains no horizontal scroll.
 * Returns how far the panel strays from that box (0 when it fits).
 */
async function encryptionPanelOverflow(page: Page) {
  const panel = encryptionIndicator(page).locator('.encryption-menu-panel');
  await expect(panel).toBeVisible();
  return page.evaluate(() => {
    const box = document
      .querySelector('.topbar-identity .encryption-menu-panel')!
      .getBoundingClientRect();
    const lock = document
      .querySelector('.topbar-identity .encryption-indicator')!
      .getBoundingClientRect();
    const width = document.documentElement.clientWidth;
    const gutter = 8;
    return {
      left: Math.max(0, Math.ceil(gutter - box.left)),
      right: Math.max(0, Math.ceil(box.right - (width - gutter))),
      pageScroll: document.documentElement.scrollWidth - width,
      // It drops below the lock rather than covering it.
      overLock: box.top < lock.bottom
    };
  });
}

const NO_OVERFLOW = { left: 0, right: 0, pageScroll: 0, overLock: false };

const count = (server: E2eeServer, sql: string) =>
  (server.db.prepare(sql).get() as { n: number }).n;

/** The plaintext project routes, answering as for an encrypting account. */
async function gatePlaintextRoutes(page: Page, server: E2eeServer) {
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
  // format gate does (slice 4-1).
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
 * ADR-024 Phase 4, slice 4-5: an account that encrypts new projects creates,
 * edits, autosaves, reloads and saves a named version of an end-to-end
 * encrypted project in the built app. The real `/api/e2ee/*` Worker routes
 * run over SQLite, the browser runs the real MLS Worker, and no plaintext
 * project route ever receives the document.
 */
test(
  'creates, autosaves, reloads and saves an encrypted project',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    const server = createE2eeServer({ projectsEnabled: true });
    await installE2eeServer(context, server);
    const plaintextWrites: string[] = [];
    let headReads = 0;
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname;
      if (
        request.method() === 'GET' &&
        /^\/api\/e2ee\/projects\/[^/]+\/document$/.test(path)
      ) {
        headReads += 1;
      }
      if (
        path.startsWith('/api/projects') &&
        !['GET', 'HEAD'].includes(request.method())
      ) {
        plaintextWrites.push(`${request.method()} ${path}`);
      }
    });
    await gatePlaintextRoutes(page, server);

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

    let profiling = true;
    let accountRequests = 0;
    const latencyMs = Number(process.env.OZ_CREATE_LATENCY_MS ?? 0);
    if (latencyMs > 0) {
      await page.route('**/api/**', async (route) => {
        if (profiling) {
          accountRequests++;
          await new Promise((resolve) => setTimeout(resolve, latencyMs));
        }
        await route.fallback();
      });
    }
    await page.getByLabel('Project name').fill('Secret bracket');
    const createStart = Date.now();
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
      timeout: SYNC_BUDGET_MS
    });
    profiling = false;
    if (latencyMs > 0)
      console.log(
        'CREATE_PROFILE',
        JSON.stringify({
          elapsedMs: Date.now() - createStart,
          accountRequests,
          latencyMs
        })
      );
    await createPrimitiveInPlace(page, 'box');
    await expect(
      page.getByRole('status', { name: 'Saved', exact: true })
    ).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await expect
      .poll(
        () => count(server, 'SELECT COUNT(*) AS n FROM e2ee_project_versions'),
        { timeout: SYNC_BUDGET_MS }
      )
      .toBeGreaterThan(1);
    // The account holds ciphertext: no name, no document.
    expect(
      server.db
        .prepare('SELECT name, document_json, storage_format FROM projects')
        .all()
    ).toEqual([{ name: '', document_json: 'e2ee-v1', storage_format: 2 }]);
    const stored = JSON.stringify(
      server.db.prepare('SELECT * FROM e2ee_project_versions').all()
    );
    expect(stored).not.toContain('Secret bracket');

    // The top bar says so, verified: the page wrote and checked its heads.
    await expect(encryptionIndicator(page)).toHaveAttribute(
      'data-encryption-state',
      'verified'
    );
    const lock = page
      .locator('.topbar-identity')
      .getByLabel('End-to-end encrypted', { exact: true });
    await expect(lock).toBeVisible();
    // On a phone the bar takes two rows; the lock still follows the name it
    // describes rather than the far end of a stretched island.
    const desktopViewport = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await expect
      .poll(() =>
        page.locator('.topbar-identity').evaluate((island) => {
          const name = island.querySelector('.breadcrumb')!;
          const lockBox = island
            .querySelector('.encryption-indicator')!
            .getBoundingClientRect();
          return Math.round(lockBox.left - name.getBoundingClientRect().right);
        })
      )
      .toBeLessThanOrEqual(12);
    // Its panel opens inside the phone's viewport (#2401).
    await lock.click();
    expect(await encryptionPanelOverflow(page)).toEqual(NO_OVERFLOW);
    await page.keyboard.press('Escape');
    await expect(encryptionIndicator(page)).not.toHaveAttribute('open', '');
    // At a laptop's 1366px the lock's 28px left the name one pixel short of
    // whole; the wordmark gives way instead.
    await page.setViewportSize({ width: 1366, height: 800 });
    await expect
      .poll(() =>
        page
          .locator('.topbar-identity .breadcrumb strong')
          .evaluate((name) => name.scrollWidth - name.clientWidth)
      )
      .toBe(0);
    await page.setViewportSize(desktopViewport);
    await lock.click();
    await expect(
      encryptionIndicator(page).getByText('Verified', { exact: true })
    ).toBeVisible();
    const comparisonCode = encryptionIndicator(page).locator(
      '.encryption-menu-code code'
    );
    await expect(comparisonCode).toBeVisible();
    const fullCode = await comparisonCode.innerText();
    expect(fullCode).toMatch(/^\d{5}( \d{5}){7}$/);
    await expect(
      encryptionIndicator(page).getByRole('button', {
        name: 'Encryption settings'
      })
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(encryptionIndicator(page)).not.toHaveAttribute('open', '');
    await page.getByRole('button', { name: /^Open project sharing/ }).click();
    const sharing = page.getByRole('dialog', {
      name: 'Project sharing',
      exact: true
    });
    // The state code is a disclosure behind the header's Encrypted chip.
    await sharing.getByRole('button', { name: 'Encrypted' }).click();
    await expect(sharing.getByText(fullCode, { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(sharing).toHaveCount(0);

    // A named save writes a revision.
    await page.keyboard.press('ControlOrMeta+s');
    await expect
      .poll(
        () => count(server, 'SELECT COUNT(*) AS n FROM e2ee_project_revisions'),
        { timeout: SYNC_BUDGET_MS }
      )
      .toBe(1);

    // Reload: the shelf names it from its project info, and it reopens from
    // the account copy, verified against this browser's pin.
    const readsBeforeReload = headReads;
    await page.reload();
    await expect(
      page.getByRole('status', { name: 'Saved', exact: true })
    ).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await page.getByTitle('Back to projects').click();
    const card = page.locator('.start-tile-project', {
      hasText: 'Secret bracket'
    });
    await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
    // Encrypted is this account's norm, so the card carries no mark; the top
    // bar below says it, verified.
    await expect(card.getByRole('img', { name: /encrypted/i })).toHaveCount(0);
    await card.locator('.start-tile-open').click();
    await expect(
      page.getByRole('status', { name: 'Saved', exact: true })
    ).toBeVisible({ timeout: SYNC_BUDGET_MS });
    await expect(
      page.getByRole('dialog', { name: 'Choose a version to keep' })
    ).toHaveCount(0);

    // Reopening read and verified the account's encrypted head.
    expect(headReads).toBeGreaterThan(readsBeforeReload);
    await expect(encryptionIndicator(page)).toHaveAttribute(
      'data-encryption-state',
      'verified'
    );
    expect(plaintextWrites).toEqual([]);
    expect(errors).toEqual([]);
  }
);

/**
 * Issue #1704: the account stops returning the authority record this browser
 * verified. The project stays refused, with the work kept on this device,
 * until the owner restores the record from this browser's own copy in
 * Settings; then it verifies and syncs again.
 */
test('refuses a withdrawn verification record until the owner restores it', async ({
  page,
  context
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  const server = createE2eeServer({ projectsEnabled: true });
  await installE2eeServer(context, server);
  await gatePlaintextRoutes(page, server);
  await page.goto('/');
  await seedE2eeDevice(page, server);
  let settings = await openEncryptionSettings(page);
  const toggle = settings.getByRole('checkbox', {
    name: 'Encrypt new projects'
  });
  await expect(toggle).toBeEnabled();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(settings).toHaveCount(0);
  // Long enough to fill the identity island wherever the bar gives it room.
  const projectName = 'Secret bracket for the north gearbox housing';
  await page.getByLabel('Project name').fill(projectName);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
    timeout: SYNC_BUDGET_MS
  });
  await createPrimitiveInPlace(page, 'box');
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await expect(encryptionIndicator(page)).toHaveAttribute(
    'data-encryption-state',
    'verified'
  );
  const authorityRows = () =>
    count(server, 'SELECT COUNT(*) AS n FROM e2ee_project_authority');
  const versions = () =>
    count(server, 'SELECT COUNT(*) AS n FROM e2ee_project_versions');
  expect(authorityRows()).toBe(1);

  // The account loses the record; this browser keeps the one it verified.
  server.db.prepare('DELETE FROM e2ee_project_authority').run();
  const versionsBefore = versions();
  await page.reload();
  await expect(encryptionIndicator(page)).toHaveAttribute(
    'data-encryption-state',
    'problem',
    { timeout: SYNC_BUDGET_MS }
  );
  // The work is still here, and nothing was sent or restored on its own.
  await expect(
    page.getByRole('button', { name: `Rename project ${projectName}` })
  ).toBeVisible();
  await encryptionIndicator(page).locator('summary').click();
  await expect(
    encryptionIndicator(page).getByText(
      /no longer returns this project’s verification record/
    )
  ).toBeVisible();
  await expect(
    encryptionIndicator(page).getByText(/click Repair needed to retry/)
  ).toHaveCount(0);
  // The refusal reads in full on a phone too: the panel stays inside the
  // viewport rather than clipping its message at the right edge (#2401).
  const desktopViewport = page.viewportSize()!;
  // So it does on a landscape phone and either side of the bar's centred
  // layout (760px), where a long name carries the lock furthest right.
  for (const size of [
    { width: 390, height: 844 },
    { width: 667, height: 375 },
    { width: 759, height: 844 },
    { width: 760, height: 844 }
  ]) {
    await page.setViewportSize(size);
    expect(
      await encryptionPanelOverflow(page),
      `${size.width} × ${size.height}`
    ).toEqual(NO_OVERFLOW);
  }
  await page.setViewportSize(desktopViewport);
  expect(authorityRows()).toBe(0);
  expect(versions()).toBe(versionsBefore);

  // The problem names where the owner restores it.
  await encryptionIndicator(page)
    .getByRole('button', { name: 'Encryption settings' })
    .click();
  settings = page.getByRole('dialog', { name: 'Settings' });
  await settings
    .getByText('Advanced encryption settings', { exact: true })
    .click();
  await settings
    .getByRole('button', { name: 'Show encrypted projects' })
    .click();
  // Its encrypted name no longer verifies, so the row shows the title this
  // browser holds and the project's id: the action and the confirmation say
  // exactly which record the owner authorizes.
  const { id: projectId } = server.db
    .prepare('SELECT id FROM projects WHERE storage_format = 2')
    .get() as { id: string };
  const named = `${projectName} (project ID ${projectId})`;
  await expect(
    settings.getByText(`Project ID ${projectId}`, { exact: true })
  ).toBeVisible();
  await settings
    .getByRole('button', {
      name: `Restore the verification record of ${named}`,
      exact: true
    })
    .click();
  await expect(
    settings.getByText(
      `Restoring saves the verification record of ${named} to your account again`
    )
  ).toBeVisible();
  const restore = settings.getByRole('button', {
    name: 'Restore verification record'
  });
  // Nothing happens before the plain-words confirmation.
  await expect(restore).toBeDisabled();
  expect(authorityRows()).toBe(0);
  await settings
    .getByRole('checkbox', {
      name: 'This is my project. Restore its verification record from this device.'
    })
    .check();
  await restore.click();
  await expect(
    settings.getByText(
      `The verification record of ${named} is back in your account. Open the project again to sync it.`,
      { exact: true }
    )
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  expect(
    server.db.prepare('SELECT sequence FROM e2ee_project_authority').all()
  ).toHaveLength(1);
  await expect(
    settings.getByRole('button', {
      name: /^Restore the verification record of /
    })
  ).toHaveCount(0);

  // Reopened, the project verifies against the account and syncs again.
  await page.reload();
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await expect(encryptionIndicator(page)).toHaveAttribute(
    'data-encryption-state',
    'verified',
    { timeout: SYNC_BUDGET_MS }
  );
  expect(errors).toEqual([]);
});

/**
 * A second browser of the account names the project after a reload, in both
 * orders that left its tile an "Encrypted project" until the shelf's next
 * minute-long poll. The name is awaited for less than that poll, so only the
 * reload's own listing can supply it.
 */
test('names an encrypted project on another browser whatever order its reload settles in', async ({
  page,
  context,
  browser
}) => {
  test.setTimeout(180_000);
  await stubApi(page);
  const server = createE2eeServer({ projectsEnabled: true });
  await installE2eeServer(context, server);
  await gatePlaintextRoutes(page, server);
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
  await page.getByLabel('Project name').fill('Secret bracket');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(
    page.getByRole('status', { name: 'Saved', exact: true })
  ).toBeVisible({ timeout: SYNC_BUDGET_MS });

  const otherContext = await browser.newContext({ colorScheme: 'dark' });
  try {
    const other = await otherContext.newPage();
    // Without the title an earlier load verified, a tile shows only what
    // this load verifies.
    await other.addInitScript(() => {
      for (const key of Object.keys(localStorage))
        if (key.includes('shelf-names')) localStorage.removeItem(key);
    });
    await stubApi(other);
    await installE2eeServer(otherContext, server);
    await gatePlaintextRoutes(other, server);
    await other.goto('/');
    await seedAnotherE2eeDevice(other, server, seeded);
    const tile = other.locator('.start-tile-project', {
      hasText: 'Secret bracket'
    });

    await test.step('Settings loads the account before the shelf does', async () => {
      const covered = await openEncryptionSettings(other);
      await expect(
        covered.getByText('Unlocked', { exact: true })
      ).toBeVisible();
      let reads = 0;
      let answered!: () => void;
      const settingsRead = new Promise<void>((resolve) => {
        answered = resolve;
      });
      await other.route('**/api/e2ee/account', async (route) => {
        const read = ++reads;
        // The shelf asks first; Settings, restored by the reload, second.
        if (read === 1) await settingsRead;
        await route.fallback();
      });
      await other.reload();
      const restored = await openEncryptionSettings(other);
      await expect.poll(() => reads).toBeGreaterThan(1);
      await expect(restored.getByText('Unlocked', { exact: true })).toBeVisible(
        { timeout: SYNC_BUDGET_MS }
      );
      answered();
      await other.keyboard.press('Escape');
      await expect(restored).toHaveCount(0);
      await expect(tile).toBeVisible({ timeout: SYNC_BUDGET_MS });
      await other.unroute('**/api/e2ee/account');
    });

    await test.step('the name verifies while the shelf prepares its cards', async () => {
      // Another tab writing cards holds their store, on a machine too busy
      // to run the shelf's give-up timer on time.
      await other.addInitScript(() => {
        const HELD_MS = 3_000;
        const transaction = IDBDatabase.prototype.transaction;
        const later = window.setTimeout;
        window.setTimeout = ((
          run: TimerHandler,
          ms?: number,
          ...rest: unknown[]
        ) =>
          later(
            run,
            ms === 120 ? HELD_MS : ms,
            ...rest
          )) as typeof window.setTimeout;
        let held = false;
        IDBDatabase.prototype.transaction = function (names, mode, options) {
          const stores = typeof names === 'string' ? [names] : [...names];
          const cards = stores.find((name) => /thumbnail/i.test(name));
          if (cards && mode !== 'readwrite' && !held) {
            held = true;
            const store = transaction
              .call(this, cards, 'readwrite')
              .objectStore(cards);
            const until = performance.now() + HELD_MS;
            const hold = () => {
              store.count().onsuccess = () => {
                if (performance.now() < until) hold();
              };
            };
            hold();
            console.log('cards held');
          }
          return transaction.call(this, names, mode, options);
        };
      });
      const held = other.waitForEvent('console', {
        predicate: (message) => message.text() === 'cards held'
      });
      // The name cannot verify until the shelf is preparing its cards.
      await other.route('**/api/e2ee/projects/**', async (route) => {
        await held;
        await route.fallback();
      });
      await other.reload();
      await held;
      await expect(tile).toBeVisible({ timeout: SYNC_BUDGET_MS });
    });
  } finally {
    await otherContext.close();
  }
});

/** A plaintext project's top bar is unchanged: no encryption indicator. */
test('shows no encryption indicator on a plaintext project', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Open bracket');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Rename project Open bracket' })
  ).toBeVisible();
  await expect(encryptionIndicator(page)).toHaveCount(0);
  await expect(page.getByLabel(/End-to-end encrypted/)).toHaveCount(0);
});
