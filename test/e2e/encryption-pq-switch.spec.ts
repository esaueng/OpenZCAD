import type { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import {
  fromBase64Url,
  fromHex,
  signDeviceListEntry,
  toBase32,
  toBase64Url,
  type DeviceListEntry
} from '@openzcad/crypto';
import {
  decodePqDeviceListEntry,
  deviceKeysHashV2,
  SEAL_VERSION_2,
  type PqDeviceListEntry
} from '@openzcad/crypto/post-quantum';
import {
  approvalMatchesScanCode,
  loadEncryption,
  withIdentityKey
} from '../../apps/web/src/lib/e2ee/accountKeys';
import { E2eeApiError } from '../../apps/web/src/lib/e2ee/e2eeApi';
import { withEncryptedProjectInfo } from '../../apps/web/worker/e2eeProjectDocuments';
import { d1Database } from '../d1-sqlite';
import {
  createPrimitiveInPlace,
  expect,
  stubApi,
  test
} from './openzcad-fixtures';
import {
  approveWithRecoveryKey,
  createE2eeServer,
  E2E_USER_ID,
  installE2eeServer,
  openEncryptionSettings,
  refreshEncryption,
  seedAnotherE2eeDevice,
  seedE2eeDevice,
  type E2eeServer
} from './e2ee-fixtures';

/**
 * ADR-024 stage (b), end to end: the per-account post-quantum switch across
 * several browsers of one account, against the real `/api/e2ee/*` Worker
 * routes over SQLite with E2EE_PQ_SWITCH_ENABLED on for this spec's server
 * only (`createE2eeServer({ pqSwitchEnabled: true })`).
 *
 * The whole switch is deliberately not `@ci-smoke`: it drives four browser
 * contexts, the MLS Worker and a WebAuthn virtual authenticator through the
 * switch, and the switch ships behind a closed flag. Only the cheap rollout
 * gate cases (one browser, no switch) run in CI. Run the rest on its own:
 *
 *   pnpm exec playwright test encryption-pq-switch --workers=1 --project=chromium
 */

/** Autosave waits out a 3 s idle delay; the MLS Worker starts on first use. */
const SYNC_BUDGET_MS = 30_000;
/** Past autosave's 3 s idle delay and an upload, had one been allowed. */
const SAVE_SETTLE_MS = 8_000;
/** Preparation catches every project up and reads each wrap back. */
const SWITCH_BUDGET_MS = 90_000;
const PROJECT_NAME = 'Pre-switch bracket';
const POST_SWITCH_PROJECT_NAME = 'Post-switch bracket';
/** Base64url of `"OZD" | u8 4`: every version 4 entry's stored text. */
const VERSION_4_ENTRY_PREFIX = 'T1pEB';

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
 * A project's saved view state from another browser or an earlier page can
 * be offered on open, at any point of its asynchronous handoff: open with
 * the default view whenever it is.
 */
async function declineResumeOffers(page: Page) {
  const resume = page.getByRole('dialog', {
    name: 'Resume where you left off?'
  });
  await page.addLocatorHandler(resume, async () => {
    await resume
      .getByRole('button', { name: 'Open with default view' })
      .click();
  });
}

/** A browser profile of the account, with its own IndexedDB. */
async function openBrowser(
  browser: Browser,
  server: E2eeServer
): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ colorScheme: 'dark' });
  // Bounded actions and navigations, so a stuck step fails by name.
  context.setDefaultTimeout(SWITCH_BUDGET_MS);
  const page = await context.newPage();
  await declineResumeOffers(page);
  await stubApi(page);
  await installE2eeServer(context, server);
  await gatePlaintextRoutes(page, server);
  await page.goto('/');
  return { context, page };
}

interface StoredEntry {
  sequence: number;
  entry: string;
  entry_hash: string;
}

/** The account's device-list head, as stored. */
function storedHead(server: E2eeServer): StoredEntry {
  return server.db
    .prepare(
      `SELECT sequence, entry, entry_hash FROM e2ee_device_list_entries
       WHERE user_id = ? ORDER BY generation DESC, sequence DESC LIMIT 1`
    )
    .get(E2E_USER_ID) as unknown as StoredEntry;
}

function decodedHead(server: E2eeServer): PqDeviceListEntry {
  const head = storedHead(server);
  expect(head.entry.startsWith(VERSION_4_ENTRY_PREFIX)).toBe(true);
  return decodePqDeviceListEntry(fromBase64Url(head.entry));
}

/** Each listed device's id and whether the list certifies its PQ keys. */
function devicesInHead(server: E2eeServer) {
  return decodedHead(server).devices.map((device) => ({
    label: device.label,
    postQuantum: device.pq !== null
  }));
}

/** Whether every current `account-key` record to `targetId` is Seal 2. */
function accountKeyRecords(server: E2eeServer, targetId: string) {
  const rows = server.db
    .prepare(
      `SELECT wrapped FROM e2ee_key_wraps
       WHERE user_id = ? AND purpose = 'account-key' AND target_id = ?`
    )
    .all(E2E_USER_ID, targetId) as { wrapped: string }[];
  return rows.map((row) =>
    fromBase64Url(row.wrapped)[0] === SEAL_VERSION_2 ? 'seal-2' : 'seal-1'
  );
}

function deviceIdOf(server: E2eeServer, label: string): string {
  const device = decodedHead(server).devices.find((d) => d.label === label);
  if (!device) throw new Error(`${label} is not listed`);
  return device.deviceId;
}

const announcements = (server: E2eeServer) =>
  (
    server.db
      .prepare(
        `SELECT device_id FROM e2ee_pq_key_announcements WHERE user_id = ?
         ORDER BY device_id`
      )
      .all(E2E_USER_ID) as { device_id: string }[]
  ).map((row) => row.device_id);

/** The Post-quantum protection group of Settings › Encryption. */
const pqGroup = (settings: Locator) =>
  settings
    .locator('.settings-group, section, fieldset')
    .filter({ hasText: 'Post-quantum protection' })
    .first();

/** Opens a project from the shelf and waits for it to load. */
async function openProject(page: Page, name: string) {
  const settings = page.getByRole('dialog', { name: 'Settings' });
  if (await settings.isVisible()) {
    await page.keyboard.press('Escape');
    await expect(settings).toHaveCount(0);
  }
  const card = page.locator('.start-tile-project', { hasText: name });
  await expect(card).toBeVisible({ timeout: SYNC_BUDGET_MS });
  await card.locator('.start-tile-open').click();
  await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
    timeout: SYNC_BUDGET_MS
  });
  await expect(page.locator('.topbar-identity .breadcrumb strong')).toHaveText(
    name,
    { timeout: SYNC_BUDGET_MS }
  );
}

const openPreSwitchProject = (page: Page) => openProject(page, PROJECT_NAME);

/**
 * Empties one object store of this browser's key database: `devices` (its
 * device keys) or `pins` (its device-list pins). The PQ floor marker lives
 * apart, in localStorage, and is untouched.
 */
async function clearKeyStore(page: Page, store: 'devices' | 'pins') {
  await page.evaluate(
    (name) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('openzcad-e2ee', 1);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(name, 'readwrite');
          tx.objectStore(name).clear();
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () =>
            reject(new Error(tx.error?.message ?? 'clear failed'));
        };
        request.onerror = () =>
          reject(new Error(request.error?.message ?? 'open failed'));
      }),
    store
  );
}

/** The browser's stored PQ floor markers (localStorage), parsed. */
async function floorMarkers(page: Page) {
  return page.evaluate(() =>
    Object.keys(localStorage)
      .filter((key) => key.includes('e2ee-pq-floor-marker'))
      .map(
        (key) =>
          JSON.parse(localStorage.getItem(key)!) as {
            userId: string;
            floorEntryHash: string;
          }
      )
  );
}

/** Every encrypted project's stored revision, as the Worker keeps it. */
function storedRevisions(server: E2eeServer) {
  return server.db
    .prepare(
      `SELECT id, revision_count, last_revision_id FROM projects
       WHERE user_id = ? AND storage_format = 2`
    )
    .all(E2E_USER_ID) as {
    id: string;
    revision_count: number;
    last_revision_id: string | null;
  }[];
}

/**
 * The rollout gate (E2EE_PQ_SWITCH_ENABLED narrowed by
 * E2EE_PQ_SWITCH_CANARY_EMAILS): with the flag on, `*` opens the switch to
 * every account, and an empty list to none, in Settings and on the Worker.
 */
for (const { canary, open } of [
  { canary: '*', open: true },
  { canary: '', open: false }
]) {
  test(
    `${open ? 'offers' : 'withholds'} the post-quantum switch when the canary list is ${JSON.stringify(canary)}`,
    { tag: '@ci-smoke' },
    async ({ page, context }) => {
      const server = createE2eeServer({
        projectsEnabled: true,
        pqSwitchEnabled: true,
        pqSwitchCanaryEmails: canary
      });
      await stubApi(page);
      await installE2eeServer(context, server);
      await gatePlaintextRoutes(page, server);
      await page.goto('/');
      await seedE2eeDevice(page, server, { label: 'Laptop' });
      const settings = await openEncryptionSettings(page);
      await expect(
        settings.getByText('Unlocked', { exact: true })
      ).toBeVisible();

      const config = await page.evaluate(async () => {
        const response = await fetch('/api/e2ee/config');
        return (await response.json()) as { pqSwitchEnabled?: boolean };
      });
      expect(config.pqSwitchEnabled === true).toBe(open);

      const group = settings.getByText('Post-quantum protection', {
        exact: true
      });
      if (open) {
        await expect(group).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await expect(
          pqGroup(settings).getByRole('button', {
            name: 'Switch…',
            exact: true
          })
        ).toBeVisible();
        // The browser announces its PQ keys in passing.
        await expect
          .poll(() => announcements(server).length, {
            timeout: SYNC_BUDGET_MS
          })
          .toBe(1);
        return;
      }
      await expect(group).toHaveCount(0);
      expect(announcements(server)).toEqual([]);
      // The Worker refuses the switch's first write itself, not only the
      // UI: a device's PQ key announcement, refused before it is read.
      const node = server.nodeDevice();
      await expect(
        node.api.publishPqKeyAnnouncement!({
          generation: 1,
          statement: '',
          signature: '',
          mlKemKey: '',
          mlDsaKey: ''
        })
      ).rejects.toMatchObject({ status: 403, code: 'E2EE_PQ_SWITCH_CLOSED' });
      expect(announcements(server)).toEqual([]);
    }
  );
}

test(
  'switches an account of several browsers to post-quantum keys end to end',
  { tag: '@pq-stage-b' },
  async ({ page, context, browser, baseURL }) => {
    test.setTimeout(600_000);
    context.setDefaultTimeout(SWITCH_BUDGET_MS);
    await declineResumeOffers(page);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(`laptop: ${error.message}`));

    const server = createE2eeServer({
      projectsEnabled: true,
      pqSwitchEnabled: true
    });
    // A passkey needs a WebAuthn PRF authenticator and a secure origin.
    const cdp = await context.newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        hasPrf: true,
        automaticPresenceSimulation: true
      }
    });
    await stubApi(page);
    await installE2eeServer(context, server);
    await gatePlaintextRoutes(page, server);
    const appUrl = new URL(baseURL!);
    appUrl.hostname = 'localhost';
    await page.goto(appUrl.href);

    const opened: { context: BrowserContext; page: Page }[] = [];
    try {
      // --- Two browsers of one account, each announcing its PQ keys ------
      const seeded = await seedE2eeDevice(page, server, { label: 'Laptop' });
      // The identity's ECDSA key, opened before the switch, to forge the
      // classical device-list write a downgraded client would send later.
      const node = server.nodeDevice();
      const nodeState = await loadEncryption(node);
      if (nodeState.kind !== 'ready') throw new Error('seed failed');
      const identityPrivateKey = await withIdentityKey(
        node,
        nodeState.account,
        seeded.recoverySecret.slice(),
        async (key) => key
      );

      let laptop = await openEncryptionSettings(page);
      await expect(laptop.getByText('Unlocked', { exact: true })).toBeVisible();

      const desktop = await openBrowser(browser, server);
      opened.push(desktop);
      desktop.page.on('pageerror', (error) =>
        errors.push(`desktop: ${error.message}`)
      );
      await seedAnotherE2eeDevice(desktop.page, server, seeded, 'Desktop');
      let desktopSettings = await openEncryptionSettings(desktop.page);
      await expect(
        desktopSettings.getByText('Unlocked', { exact: true })
      ).toBeVisible();

      await test.step('each browser announces its post-quantum keys (4C)', async () => {
        await expect(
          laptop.getByText('Post-quantum protection', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await expect
          .poll(() => announcements(server).length, {
            timeout: SYNC_BUDGET_MS
          })
          .toBe(2);
      });

      await test.step('a passkey is added before the switch and left un-migrated', async () => {
        // The desktop's enrollment moved the list on since the laptop read it.
        await refreshEncryption(laptop);
        await expect(
          laptop.getByText('Unlocked', { exact: true })
        ).toBeVisible();
        await expect(
          laptop.getByRole('button', { name: 'Add passkey', exact: true })
        ).toBeVisible();
        await laptop
          .getByRole('button', { name: 'Add passkey', exact: true })
          .click();
        await laptop
          .getByLabel('Recovery key', { exact: true })
          .fill(seeded.recoveryKey);
        await laptop
          .getByRole('button', { name: 'Create passkey', exact: true })
          .click();
        await expect(
          laptop.getByRole('button', { name: 'Remove passkey 1', exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
      });

      await test.step('a project is created before the switch', async () => {
        const toggle = laptop.getByRole('checkbox', {
          name: 'Encrypt new projects'
        });
        await expect(toggle).toBeEnabled();
        if (!(await toggle.isChecked())) await toggle.click();
        await expect(toggle).toBeChecked();
        await page.keyboard.press('Escape');
        await expect(laptop).toHaveCount(0);
        await page.getByLabel('Project name').fill(PROJECT_NAME);
        await page.getByRole('button', { name: 'New project' }).click();
        await expect(page.locator('.workspace-reveal')).toHaveClass(
          /is-ready/,
          { timeout: SYNC_BUDGET_MS }
        );
        await createPrimitiveInPlace(page, 'box');
        await expect(
          page.getByRole('status', { name: 'Saved', exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await page.getByTitle('Back to projects').click();
      });

      // The account as the Worker served it before the floor, for a replay.
      const preFloorAccount = await desktop.page.evaluate(async () => {
        const response = await fetch('/api/e2ee/account');
        return response.text();
      });

      await test.step('prepare with the recovery key, then commit the switch (4A, 4B, 4C)', async () => {
        laptop = await openEncryptionSettings(page);
        // Before the switch the account's copy of the setting verifies.
        await expect(
          laptop.getByRole('checkbox', { name: 'Encrypt new projects' })
        ).toBeChecked();
        await expect(
          laptop.getByText('did not verify with your keys')
        ).toHaveCount(0);
        await pqGroup(laptop)
          .getByRole('button', { name: 'Switch…', exact: true })
          .click();
        const dialog = laptop.getByRole('dialog', {
          name: 'Switch to post-quantum'
        });
        await expect(dialog).toBeVisible();
        await dialog
          .getByLabel('Your recovery key', { exact: true })
          .fill(seeded.recoveryKey);
        await dialog
          .getByRole('button', { name: 'Continue', exact: true })
          .click();
        const commit = dialog.getByRole('button', {
          name: 'Switch to post-quantum',
          exact: true
        });
        const checkAgain = dialog.getByRole('button', { name: 'Check again' });
        const failed = dialog.getByText('Your account was not switched.');
        await expect(commit.or(checkAgain).or(failed).first()).toBeVisible({
          timeout: SWITCH_BUDGET_MS
        });
        await expect(
          failed,
          await dialog.innerText().catch(() => '')
        ).toHaveCount(0);
        await expect(
          checkAgain,
          `preparation is not ready: ${await dialog.innerText()}`
        ).toHaveCount(0);
        await commit.click();
        const again = dialog.getByLabel('Recovery key, again', {
          exact: true
        });
        await expect(again.or(failed).first()).toBeVisible({
          timeout: SWITCH_BUDGET_MS
        });
        await expect(
          failed,
          await dialog.innerText().catch(() => '')
        ).toHaveCount(0);
        await again.fill(seeded.recoveryKey);
        await dialog
          .getByRole('button', { name: 'Test and switch', exact: true })
          .click();
        await expect(
          dialog.getByText('Post-quantum protection is on.'),
          await dialog.innerText().catch(() => '')
        ).toBeVisible({ timeout: SWITCH_BUDGET_MS });
        await dialog
          .getByRole('button', { name: 'Close', exact: true })
          .click();

        // The floor landed: the head is a version 4 entry, both announced
        // browsers are certified with PQ keys, and the passkey is listed
        // un-migrated.
        const head = decodedHead(server);
        expect(devicesInHead(server)).toEqual(
          expect.arrayContaining([
            { label: 'Laptop', postQuantum: true },
            { label: 'Desktop', postQuantum: true }
          ])
        );
        expect(
          head.unlockTargets.map((t) => ({
            kind: t.kind,
            migrated: t.mlKemKeyHash !== null
          }))
        ).toEqual(
          expect.arrayContaining([
            { kind: 'recovery-key', migrated: true },
            { kind: 'passkey', migrated: false }
          ])
        );
        // Account-scoped sealed settings stay readable across the rotation
        // to K₂: after a reload the laptop reads back the "Encrypt new
        // projects" choice it made before the switch, verified (a setting
        // that did not verify would read "Unknown" and raise an alert).
        await page.reload();
        laptop = await openEncryptionSettings(page);
        await expect(laptop.getByText('Unlocked', { exact: true })).toBeVisible(
          { timeout: SYNC_BUDGET_MS }
        );
        const preference = laptop.getByRole('checkbox', {
          name: 'Encrypt new projects'
        });
        await expect(preference).toBeEnabled({ timeout: SYNC_BUDGET_MS });
        await expect(preference).toBeChecked();
        await expect(
          laptop.getByText('Applies to new cloud projects.', { exact: false })
        ).toBeVisible();
        await expect(
          laptop.getByText(/^Unknown: the stored setting/)
        ).toHaveCount(0);
        await expect(
          laptop.getByText('did not verify with your keys')
        ).toHaveCount(0);
        await expect(
          pqGroup(laptop).getByRole('button', { name: 'Upgrade Passkey 1' })
        ).toBeVisible();
      });

      await test.step('the second browser unlocks K₂ by Seal 2 (4C, 3B)', async () => {
        const desktopId = deviceIdOf(server, 'Desktop');
        expect(accountKeyRecords(server, desktopId)).toContain('seal-2');
        await desktop.page.reload();
        desktopSettings = await openEncryptionSettings(desktop.page);
        await refreshEncryption(desktopSettings);
        await expect(
          desktopSettings.getByText('Unlocked', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await expect(
          pqGroup(desktopSettings).getByText('On', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await expect(
          desktopSettings.getByText('Devices waiting for post-quantum keys')
        ).toHaveCount(0);
      });

      await test.step('a project created before the switch is still readable', async () => {
        await openPreSwitchProject(desktop.page);
        await desktop.page.getByTitle('Back to projects').click();
      });

      await test.step('the floor marker alone refuses a replayed pre-floor list', async () => {
        const floorHash = storedHead(server).entry_hash;
        expect(await floorMarkers(desktop.page)).toEqual([
          expect.objectContaining({
            userId: E2E_USER_ID,
            floorEntryHash: floorHash
          })
        ]);
        // Lose the device-list pin, keep the marker, and have the server
        // replay the account as it was before the floor.
        await clearKeyStore(desktop.page, 'pins');
        const accountRoute = /\/api\/e2ee\/account(\?.*)?$/;
        await desktop.page.route(accountRoute, (route) =>
          route.fulfill({
            contentType: 'application/json',
            body: preFloorAccount
          })
        );
        await desktop.page.reload();
        desktopSettings = await openEncryptionSettings(desktop.page);
        await expect(
          desktopSettings.getByText('Device list did not verify', {
            exact: true
          })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        // With the pin gone, only the marker knows this list is older.
        await expect(desktopSettings.getByRole('alert')).toContainText(
          'an older or different device list than it has already seen'
        );
        await expect(
          desktopSettings.getByText('Unlocked', { exact: true })
        ).toHaveCount(0);
        expect(await floorMarkers(desktop.page)).toHaveLength(1);
        // The real list, which extends the floor, is accepted again.
        await desktop.page.unroute(accountRoute);
        await desktop.page.reload();
        desktopSettings = await openEncryptionSettings(desktop.page);
        await expect(
          desktopSettings.getByText('Unlocked', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
      });

      await test.step('a classical device-list write is refused after the floor (3A)', async () => {
        const head = storedHead(server);
        const pq = decodePqDeviceListEntry(fromBase64Url(head.entry));
        const classical: DeviceListEntry = {
          userId: pq.userId,
          sequence: head.sequence + 1,
          previousEntryHash: fromHex(head.entry_hash),
          issuedAt: Date.now(),
          previousIdentityKeyHash: null,
          encryptionKey: pq.encryptionKey,
          accountKeyCommitment: pq.accountKeyCommitment,
          devices: pq.devices.map(
            ({ deviceId, label, signingKey, unlockKey, addedAt }) => ({
              deviceId,
              label,
              signingKey,
              unlockKey,
              addedAt
            })
          ),
          unlockTargets: pq.unlockTargets.map(
            ({ kind, targetId, publicKey, addedAt }) => ({
              kind,
              targetId,
              publicKey,
              addedAt
            })
          ),
          revoked: []
        };
        const signed = await signDeviceListEntry(identityPrivateKey, classical);
        const refusal = await server
          .nodeDevice()
          .api.appendDeviceList({
            generation: 1,
            entry: toBase64Url(signed.entry),
            signature: toBase64Url(signed.signature),
            wraps: []
          })
          .then(
            () => null,
            (error: unknown) => error
          );
        expect(refusal).toBeInstanceOf(E2eeApiError);
        expect((refusal as E2eeApiError).code).toBe(
          'E2EE_PQ_FLOOR_HYBRID_REQUIRED'
        );
        expect(storedHead(server).sequence).toBe(head.sequence);
      });

      await test.step('a third browser is approved by a version 3 approval (4C, 6A, 6B)', async () => {
        const phone = await openBrowser(browser, server);
        opened.push(phone);
        phone.page.on('pageerror', (error) =>
          errors.push(`phone: ${error.message}`)
        );
        const phoneSettings = await openEncryptionSettings(phone.page);
        await phoneSettings
          .getByRole('button', { name: 'Ask for approval' })
          .click();
        const code = (await phoneSettings
          .getByLabel('Device approval code')
          .textContent())!;
        // A version 3 request carries the new device's own PQ keys.
        await expect
          .poll(
            () =>
              (
                server.db
                  .prepare(
                    `SELECT COUNT(*) AS n FROM e2ee_device_approvals
                     WHERE user_id = ? AND ml_kem_key IS NOT NULL
                       AND ml_dsa_key IS NOT NULL`
                  )
                  .get(E2E_USER_ID) as { n: number }
              ).n,
            { timeout: SYNC_BUDGET_MS }
          )
          .toBe(1);
        // The code the new device shows is `pk_new` version 2 of the four
        // public keys the Worker relays to the approver.
        const request = server.db
          .prepare(
            `SELECT signing_key, unlock_key, ml_kem_key, ml_dsa_key
             FROM e2ee_device_approvals WHERE user_id = ?`
          )
          .get(E2E_USER_ID) as Record<string, string>;
        const relayed = `OZD2:${toBase32(
          await deviceKeysHashV2({
            signingKey: fromBase64Url(request.signing_key!),
            unlockKey: fromBase64Url(request.unlock_key!),
            mlKemPublicKey: fromBase64Url(request.ml_kem_key!),
            mlDsaPublicKey: fromBase64Url(request.ml_dsa_key!)
          })
        )}`;
        expect
          .soft(code, 'the scan code covers the relayed keys')
          .toBe(relayed);
        // What the approver reads back from the Worker matches that code.
        const { approvals } = await server.nodeDevice().api.listApprovals();
        expect
          .soft(
            approvals.map((a) => ({
              mlKemKey: typeof a.mlKemKey,
              mlDsaKey: typeof a.mlDsaKey
            })),
            'the Worker relays the PQ keys to the approver'
          )
          .toEqual([{ mlKemKey: 'string', mlDsaKey: 'string' }]);
        expect
          .soft(
            await approvalMatchesScanCode(approvals[0]!, code),
            'the approver matches the code against the relayed record'
          )
          .toBe(true);
        laptop = await openEncryptionSettings(page);
        await expect(
          laptop.getByText('Requests to join', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await laptop.getByRole('button', { name: 'Scan code' }).click();
        await laptop.getByLabel('Code from the new device').fill(code);
        await laptop.getByRole('button', { name: 'Approve device' }).click();
        await approveWithRecoveryKey(laptop, seeded.recoveryKey);
        await expect(
          phoneSettings.getByText('Unlocked', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        const devices = devicesInHead(server);
        expect(devices).toHaveLength(3);
        expect(devices.every((device) => device.postQuantum)).toBe(true);
        const phoneId = decodedHead(server).devices.find(
          (d) => !['Laptop', 'Desktop'].includes(d.label)
        )!.deviceId;
        expect(accountKeyRecords(server, phoneId)).toEqual(['seal-2']);
      });

      await test.step('an un-migrated passkey keeps read-only historical access (4B, 4C)', async () => {
        // A fresh browser state on the laptop: its device keys are gone, its
        // pin, floor marker and authenticator stay.
        await clearKeyStore(page, 'devices');
        await page.reload();
        laptop = await openEncryptionSettings(page);
        await laptop
          .getByRole('button', { name: 'Unlock with passkey', exact: true })
          .click();
        const unlock = page.getByRole('dialog', { name: 'Unlock this device' });
        await unlock
          .getByRole('button', { name: 'Confirm with passkey', exact: true })
          .click();
        // Read-only: the historical unlock opens K₁ only (never K₂), so the
        // browser stays uncertified and Settings says what it can open.
        await expect(
          unlock,
          'the un-migrated passkey unlocks (historical, read-only)'
        ).toHaveCount(0, { timeout: SYNC_BUDGET_MS });
        await expect(
          laptop.getByText('Older projects only', { exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await expect(
          laptop.getByText(
            /set up before the post-quantum upgrade.*re-enroll this passkey/
          )
        ).toBeVisible();
        await expect(laptop.getByText('Unlocked', { exact: true })).toHaveCount(
          0
        );
        // Nothing was written: no device was added for this browser.
        expect(devicesInHead(server)).toHaveLength(3);
        // "Can open what was saved before it", "and can't save".
        const before = storedRevisions(server);
        await openPreSwitchProject(page);
        await createPrimitiveInPlace(page, 'box');
        await page.waitForTimeout(SAVE_SETTLE_MS);
        await expect(
          page.getByRole('status', { name: 'Saved', exact: true })
        ).toHaveCount(0);
        expect(storedRevisions(server)).toEqual(before);
        await page.getByTitle('Back to projects').click();
      });

      await test.step('after a full unlock, the passkey is offered and re-enrolled (4B, 4C)', async () => {
        laptop = await openEncryptionSettings(page);
        await laptop
          .getByRole('button', { name: 'Enter recovery key', exact: true })
          .click();
        await laptop
          .getByLabel('Recovery key', { exact: true })
          .fill(seeded.recoveryKey);
        await laptop
          .getByRole('button', { name: 'Unlock this device', exact: true })
          .click();
        await expect(laptop.getByText('Unlocked', { exact: true })).toBeVisible(
          { timeout: SWITCH_BUDGET_MS }
        );
        await expect(
          laptop.getByText('Older projects only', { exact: true })
        ).toHaveCount(0);
        // The re-enrolled browser is certified with its own PQ keys.
        expect(devicesInHead(server)).toHaveLength(4);
        expect(
          devicesInHead(server).every((device) => device.postQuantum)
        ).toBe(true);

        const upgrade = pqGroup(laptop).getByRole('button', {
          name: 'Upgrade Passkey 1'
        });
        await expect(upgrade).toBeEnabled({ timeout: SYNC_BUDGET_MS });
        await upgrade.click();
        const dialog = page.getByRole('dialog', { name: 'Upgrade Passkey 1' });
        await dialog
          .getByLabel('Recovery key', { exact: true })
          .fill(seeded.recoveryKey);
        await dialog
          .getByRole('button', { name: 'Upgrade with passkey', exact: true })
          .click();
        await expect(
          dialog,
          await dialog.innerText().catch(() => '')
        ).toHaveCount(0, { timeout: SWITCH_BUDGET_MS });
        await expect(
          pqGroup(laptop).getByRole('button', { name: 'Upgrade Passkey 1' })
        ).toHaveCount(0);
        expect(
          decodedHead(server).unlockTargets.map((t) => ({
            kind: t.kind,
            migrated: t.mlKemKeyHash !== null
          }))
        ).toEqual(
          expect.arrayContaining([
            { kind: 'recovery-key', migrated: true },
            { kind: 'passkey', migrated: true }
          ])
        );
        expect(
          decodedHead(server).unlockTargets.every(
            (t) => t.mlKemKeyHash !== null
          )
        ).toBe(true);
      });

      await test.step('the upgraded passkey fully unlocks a fresh browser state (4B, 6B)', async () => {
        // A project saved after the switch, under K₂ only.
        await page.keyboard.press('Escape');
        await expect(laptop).toHaveCount(0);
        await page.getByLabel('Project name').fill(POST_SWITCH_PROJECT_NAME);
        await page.getByRole('button', { name: 'New project' }).click();
        await expect(page.locator('.workspace-reveal')).toHaveClass(
          /is-ready/,
          { timeout: SYNC_BUDGET_MS }
        );
        await createPrimitiveInPlace(page, 'box');
        await expect(
          page.getByRole('status', { name: 'Saved', exact: true })
        ).toBeVisible({ timeout: SYNC_BUDGET_MS });
        await page.getByTitle('Back to projects').click();

        await clearKeyStore(page, 'devices');
        await page.reload();
        laptop = await openEncryptionSettings(page);
        await laptop
          .getByRole('button', { name: 'Unlock with passkey', exact: true })
          .click();
        const unlock = page.getByRole('dialog', { name: 'Unlock this device' });
        await unlock
          .getByRole('button', { name: 'Confirm with passkey', exact: true })
          .click();
        await expect(
          unlock,
          await unlock.innerText().catch(() => '')
        ).toHaveCount(0, { timeout: SWITCH_BUDGET_MS });
        await expect(laptop.getByText('Unlocked', { exact: true })).toBeVisible(
          { timeout: SYNC_BUDGET_MS }
        );
        await expect(
          laptop.getByText('Older projects only', { exact: true })
        ).toHaveCount(0);
        // A full unlock certifies this browser state as its own PQ device.
        expect(devicesInHead(server)).toHaveLength(5);
        expect(
          devicesInHead(server).every((device) => device.postQuantum)
        ).toBe(true);
        await openProject(page, POST_SWITCH_PROJECT_NAME);
      });

      expect(errors).toEqual([]);
    } finally {
      for (const browserContext of opened) await browserContext.context.close();
    }
  }
);
