import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expectBodyCount,
  test,
  expect,
  stubAnonymousApi
} from './openzcad-fixtures';

/**
 * #2861 moved gesture-only code out of the entry chunk into modules each
 * gesture loads where it already loaded an on-demand chunk (DXF reader,
 * backup writer, library rename). Offline, a device-only user still reaches
 * them only because the production prefetch (`lib/lazyChunkPrefetch.ts`)
 * loads every chunk the page's `oz-lazy-chunks` list names, after the model
 * shows, and the browser serves them from cache. E2E builds skip that
 * prefetch, and Playwright routing (the API stub) turns the HTTP cache off,
 * so this warms the same list into the module map instead: the gesture then
 * works offline only if everything it loads is on that list. The user is
 * signed out, with projects on this device only: an account project's
 * backup reads its save states from the account, which needs the network.
 */
async function warmListedChunks(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const raw = document.getElementById('oz-lazy-chunks')?.textContent;
    const files = (raw ? JSON.parse(raw) : []) as string[];
    const scripts = files.filter((file) => file.endsWith('.js'));
    await Promise.all(
      scripts.map(
        (file) =>
          new Promise<void>((resolve, reject) => {
            const link = document.createElement('link');
            link.rel = 'modulepreload';
            link.href = new URL(file, document.baseURI).href;
            link.onload = () => resolve();
            link.onerror = () => reject(new Error(`${file} did not load`));
            document.head.append(link);
          })
      )
    );
    return scripts;
  });
}

/** One 10 mm line, in a DXF that says it is in millimetres. */
const LINE_DXF = [
  '0',
  'SECTION',
  '2',
  'HEADER',
  '9',
  '$INSUNITS',
  '70',
  '4',
  '0',
  'ENDSEC',
  '0',
  'SECTION',
  '2',
  'ENTITIES',
  '0',
  'LINE',
  '10',
  '0',
  '20',
  '0',
  '11',
  '10',
  '21',
  '0',
  '0',
  'ENDSEC',
  '0',
  'EOF'
].join('\r\n');

async function newProject(page: Page, name: string) {
  await stubAnonymousApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('region', { name: '3D viewport' })).toBeVisible();
}

/**
 * The chunks a gesture asks the network for. The kernel (`exact`) is left
 * out: the geometry worker loads it in its own scope for any new geometry,
 * whatever made it, which this main-thread warm-up does not reach.
 */
function chunkRequests(page: Page): string[] {
  const requested: string[] = [];
  page.on('request', (request) => {
    const url = request.url();
    if (/\/assets\/[^/]+\.js$/.test(url) && !/\/assets\/exact-/.test(url))
      requested.push(url);
  });
  return requested;
}

test(
  'a DXF imports offline from the prefetched chunks',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    await newProject(page, 'Offline DXF');
    // The kernel loads in the geometry worker with the first geometry, from
    // the same prefetched cache in production; here a box loads it online.
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    const listed = await warmListedChunks(page);
    expect(listed.some((file) => /\/fileImportRun-/.test(file))).toBe(true);
    const requested = chunkRequests(page);
    await context.setOffline(true);
    await page.getByLabel(/^Import STEP or /).setInputFiles({
      name: 'plate.dxf',
      mimeType: 'image/vnd.dxf',
      buffer: Buffer.from(LINE_DXF)
    });
    await expect(page.getByRole('contentinfo')).toContainText(
      'from plate.dxf as sketch "plate"',
      { timeout: 30_000 }
    );
    await expect(
      page.locator('.feature-row-main', { hasText: 'plate' })
    ).toHaveCount(1);
    expect(requested).toEqual([]);
  }
);

test(
  'a project exports offline from the prefetched chunks',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    await newProject(page, 'Offline export');
    const listed = await warmListedChunks(page);
    expect(listed.some((file) => /\/projectBackupRun-/.test(file))).toBe(true);
    const requested = chunkRequests(page);
    await context.setOffline(true);
    const menu = page.locator('details.file-menu');
    await menu.locator('summary').click();
    const pending = page.waitForEvent('download', { timeout: 15_000 });
    await menu.getByRole('button', { name: /Export project/ }).click();
    const download = await pending;
    expect(download.suggestedFilename()).toMatch(/\.openzcad$/);
    await expect(page.getByRole('contentinfo')).toContainText(
      'Exported complete project Offline export.'
    );
    expect(requested).toEqual([]);
  }
);

test(
  'a library project renames offline from the prefetched chunks',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    await newProject(page, 'Offline rename');
    await page.getByTitle('Back to projects').click();
    await expect(page.locator('.start-screen')).toBeVisible();
    const listed = await warmListedChunks(page);
    expect(listed.some((file) => /\/libraryRenameRun-/.test(file))).toBe(true);
    const requested = chunkRequests(page);
    await context.setOffline(true);
    await page
      .getByRole('button', { name: 'Actions for Offline rename' })
      .click();
    await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    const field = page.getByRole('textbox', { name: 'Rename Offline rename' });
    await field.fill('Renamed offline');
    await field.press('Enter');
    await expect(page.locator('.start-tile-name')).toContainText([
      'Renamed offline'
    ]);
    await expect(
      page.locator('.start-tile-name', { hasText: 'Offline rename' })
    ).toHaveCount(0);
    expect(requested).toEqual([]);
  }
);
