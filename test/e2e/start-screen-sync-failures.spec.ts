import { createProjectDocument } from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import { DEMO_DEFINITIONS } from '../../apps/web/src/lib/demoDefinitions';
import {
  test,
  expect,
  stubApi,
  withHydratedDocument
} from './openzcad-fixtures';

// The save-all results live in the cloud card at the foot of the library
// column, and the column does not scroll. A run with many failures used to
// grow the card past the window's bottom edge, out of reach of the pointer:
// the last parts' Retry buttons could not be clicked at all.
test('a long list of failed saves stays reachable in the cloud card', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const documents = Array.from({ length: 24 }, (_, index) =>
    createProjectDocument(`Unsaved part ${index + 1}`, toUserId('user_local'))
  );
  await stubApi(page);
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({ status: 500, json: { error: 'Storage is down.' } })
      : route.fallback()
  );
  await page.goto('/');
  // The library has settled (and opened its database) once the card speaks.
  await expect(page.locator('.start-account-text')).toHaveText('Signed in');
  await page.evaluate(async (snapshots) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = indexedDB.open('openzcad-v2');
      open.onerror = () =>
        reject(new Error(open.error?.message ?? 'IndexedDB open failed'));
      open.onsuccess = () => resolve(open.result);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = database.transaction('projects', 'readwrite');
        for (const snapshot of snapshots)
          tx.objectStore('projects').put(snapshot);
        tx.oncomplete = () => resolve();
        tx.onerror = () =>
          reject(new Error(tx.error?.message ?? 'IndexedDB write failed'));
      });
    } finally {
      database.close();
    }
  }, documents);
  await page.reload();

  const card = page.locator('.start-account');
  await expect(card).toContainText('24 on this device only');
  await page
    .getByRole('button', { name: 'Save them all to my account' })
    .click();
  await expect(card).toContainText('24 not saved', { timeout: 15_000 });

  const failures = card.locator('.start-sync-failure');
  await expect(failures).toHaveCount(24);
  const inWindow = async (box: { y: number; height: number } | null) => {
    expect(box).not.toBeNull();
    expect(box!.y).toBeGreaterThanOrEqual(0);
    expect(box!.y + box!.height).toBeLessThanOrEqual(900);
  };
  // The card itself stays inside the window, with its controls above the
  // list, and the last failure scrolls into reach inside it.
  await inWindow(await card.boundingBox());
  await inWindow(
    await page
      .getByRole('button', { name: 'Dismiss sync results' })
      .boundingBox()
  );
  const lastRetry = page
    .getByRole('button', { name: 'Retry Unsaved part' })
    .last();
  await lastRetry.scrollIntoViewIfNeeded();
  await inWindow(await lastRetry.boundingBox());
  await lastRetry.click({ trial: true });
});

test(
  'a reset account sample can be saved as a fresh account project',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const demo = DEMO_DEFINITIONS.find((item) => item.key === 'heatsink')!;
    let deleted = false;
    let creations = 0;
    let releaseListing!: () => void;
    const listingReady = new Promise<void>((resolve) => {
      releaseListing = resolve;
    });
    await stubApi(page);
    await page.route('**/api/projects', async (route) => {
      if (route.request().method() === 'POST') {
        creations += 1;
        const payload = (await withHydratedDocument(
          route.request().postDataJSON()
        )) as { document: ProjectDocument };
        const document = payload.document;
        return route.fulfill({
          status: 201,
          json: {
            document,
            project: {
              projectId: document.projectId,
              name: document.name,
              documentVersion: document.version,
              revisionCount: document.checkpoints.length,
              updatedAt: document.derived.updatedAt
            }
          }
        });
      }
      await listingReady;
      return route.fulfill({
        json: {
          projects: deleted
            ? []
            : [
                {
                  projectId: demo.projectId,
                  name: demo.name,
                  documentVersion: 1,
                  revisionCount: 1,
                  updatedAt: '2026-10-29T12:00:00.000Z'
                }
              ]
        }
      });
    });
    await page.route(`**/api/projects/${demo.projectId}`, (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      deleted = true;
      return route.fulfill({ status: 204 });
    });
    const example = page.getByRole('button', { name: /^Open demo: Heat Sink/ });
    try {
      await page.goto('/');
      // Discovery moves the cards from the sidebar to the first-run grid.
      await expect(example).toBeDisabled();
    } finally {
      releaseListing();
    }
    await expect(example).toBeEnabled();
    await example.hover();
    const reset = page.getByRole('button', {
      name: 'Reset Heat Sink to the original'
    });
    await expect(reset).toHaveCSS('pointer-events', 'auto');
    await reset.click();
    await page
      .getByRole('alertdialog', { name: 'Reset the Heat Sink sample?' })
      .getByRole('button', { name: 'Reset sample' })
      .click();
    await expect.poll(() => deleted).toBe(true);
    await expect(
      page
        .locator('.toast')
        .getByText('Reset Heat Sink. It opens as the original.')
    ).toBeVisible();
    await example.click();
    await expect(page.locator('.viewer-host canvas')).toBeVisible();
    // Only the labelled action sends a device copy to the account (#2084).
    await page
      .getByRole('button', { name: 'Save to my account', exact: true })
      .click();
    await expect.poll(() => creations).toBe(1);
    await expect(page.getByRole('contentinfo')).toContainText(
      'Saved project and source files to your account.'
    );
  }
);

test('resetting an example preserves the project moved to the account', async ({
  page
}) => {
  test.setTimeout(120_000);
  const definition = DEMO_DEFINITIONS.find((demo) => demo.key === 'bracket')!;
  const deletedIds: string[] = [];
  await stubApi(page);
  await page.route('**/api/projects/*', (route) => {
    if (route.request().method() !== 'DELETE') return route.fallback();
    deletedIds.push(new URL(route.request().url()).pathname.split('/').at(-1)!);
    return route.fulfill({
      status: 404,
      json: { error: 'Project not found.' }
    });
  });
  await page.goto('/');
  const example = page.getByRole('button', {
    name: /^Open demo: Mounting Bracket/
  });
  await example.click();
  const originalTitle = page.getByRole('button', {
    name: 'Rename project Mounting Bracket'
  });
  await originalTitle.click();
  const name = page.getByRole('textbox', { name: 'Project name', exact: true });
  await name.fill('Account bracket edition');
  await name.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Rename project Account bracket edition' })
  ).toBeVisible();

  const adoption = page.waitForResponse(
    (response) =>
      response.url().endsWith('/api/projects') &&
      response.request().method() === 'POST' &&
      response.status() === 201
  );
  // Only the labelled action sends a device copy to the account (#2084).
  await page
    .getByRole('button', { name: 'Save to my account', exact: true })
    .click();
  const { project } = (await (await adoption).json()) as {
    project: { projectId: string };
  };
  expect(project.projectId).not.toBe(definition.projectId);
  await expect(page.getByRole('contentinfo')).toContainText(
    'Saved project and source files to your account.'
  );
  await page.getByTitle('Back to projects').click();
  const reset = page.getByRole('button', {
    name: 'Reset Mounting Bracket to the original'
  });
  const accountCopy = page.locator('.start-tile-project', {
    hasText: 'Account bracket edition'
  });
  const retireDuringLookup = async (
    generation: number,
    watchMeasurements = false
  ) => {
    await page.evaluate(
      ({ sourceId, targetId, watchMeasurements }) => {
        // Queue the alias write after the launcher's read, as an adoption in
        // another tab would, before the next transaction can read the document.
        const count = IDBObjectStore.prototype.count;
        IDBObjectStore.prototype.count = function (
          this: IDBObjectStore,
          ...args
        ) {
          const request = count.apply(this, args);
          if (this.name === 'projectIdentityAliases' && args[0] === sourceId) {
            IDBObjectStore.prototype.count = count;
            this.transaction.db
              .transaction(this.name, 'readwrite')
              .objectStore(this.name)
              .put({ projectId: sourceId, targetProjectId: targetId });
          }
          return request;
        };
        if (watchMeasurements) {
          const get = IDBObjectStore.prototype.get;
          IDBObjectStore.prototype.get = function (this: IDBObjectStore, id) {
            if (this.name === 'projectMeasurements' && id === targetId) {
              performance.mark('copied-account-measurements');
            }
            return get.call(this, id);
          };
        }
      },
      {
        sourceId: `${definition.projectId}_working_${generation}`,
        targetId: project.projectId,
        watchMeasurements
      }
    );
  };

  // The copy is the account's project now: the example is the original again,
  // and nothing offers to discard the project.
  await example.hover();
  await expect(reset).toHaveCount(0);
  expect(deletedIds).toEqual([]);
  await expect(accountCopy).toHaveCount(1);
  await retireDuringLookup(1);
  await example.click();
  await expect(originalTitle).toBeVisible();
  await page.getByTitle('Back to projects').click();
  await example.hover();
  await reset.click();
  await page
    .getByRole('alertdialog', { name: 'Reset the Mounting Bracket sample?' })
    .getByRole('button', { name: 'Reset sample' })
    .click();
  await expect(
    page
      .locator('.toast')
      .getByText('Reset Mounting Bracket. It opens as the original.')
  ).toBeVisible();
  expect(deletedIds).toEqual([`${definition.projectId}_working_2`]);
  await expect(accountCopy).toHaveCount(1);

  await retireDuringLookup(2, true);
  await example.hover();
  await page
    .getByRole('button', {
      name: 'Save a copy of Mounting Bracket to your projects'
    })
    .click();
  await expect(
    page.locator('.start-tile-project', { hasText: 'Mounting Bracket (copy)' })
  ).toHaveCount(1);
  expect(
    await page.evaluate(
      () => performance.getEntriesByName('copied-account-measurements').length
    )
  ).toBe(0);
});
