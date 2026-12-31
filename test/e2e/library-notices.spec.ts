import type { Locator, Page } from '@playwright/test';
import { preferCompact } from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * Where the library's notices, and the words under a name being typed, stand:
 * clear of the selection bar, of the phone's home indicator and of the menus,
 * and never cut or clipped. Measured, since each was hidden by a rule in
 * another stylesheet.
 */
const projects = ['Lid', 'Bracket', 'Gearbox'].map((name, index) => ({
  projectId: `notice-${index}`,
  name,
  revisionCount: 1,
  updatedAt: '2026-11-13T12:00:00.000Z',
  documentBytes: 512 * 1024,
  organization: { status: 'active', pinned: false, sortOrder: index }
}));
const BOTTOM_INSET = 34;

async function openLibrary(
  page: Page,
  layout: 'grid' | 'list' = 'grid',
  listed = projects
) {
  await stubApi(page);
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { projects: listed } })
      : route.fallback()
  );
  await page.route('**/api/library-folders', (route) =>
    route.fulfill({
      status: 501,
      json: { code: 'LIBRARY_FOLDERS_DISABLED', error: 'Disabled.' }
    })
  );
  await page.goto('/');
  await expect(
    page.locator('.start-tile-name', { hasText: 'Lid' })
  ).toBeVisible();
  if (layout === 'grid') return;
  const list = page.getByRole('button', { name: 'List', exact: true });
  const options = page.getByRole('button', { name: 'Library options' });
  await expect(list.or(options).first()).toBeVisible();
  if (await options.isVisible()) {
    await options.click();
    await page.getByRole('menuitemradio', { name: 'List' }).click();
    await page.keyboard.press('Escape');
  } else {
    await list.click();
  }
  await expect(page.locator('.start-tile-grid.is-list').first()).toBeVisible();
}

const tile = (page: Page, name: string) =>
  page.locator('.start-tile-project', { hasText: name });

async function chooseAction(page: Page, name: string, action: string) {
  await tile(page, name).hover();
  await page.getByRole('button', { name: `Actions for ${name}` }).click();
  await page.getByRole('menuitem', { name: action, exact: true }).click();
}

async function box(page: Page, selector: string) {
  const found = await page.locator(selector).boundingBox();
  if (!found) throw new Error(`No box for ${selector}`);
  return { ...found, bottom: found.y + found.height };
}

/** Types a name another project has, and reads what is drawn at its warning. */
async function takeName(page: Page, name: string, taken: string) {
  await chooseAction(page, name, 'Rename');
  const field = page.getByRole('textbox', { name: `Rename ${name}` });
  await expect(field).toBeFocused();
  const before = (await field.boundingBox())!;
  await field.fill(taken);
  const hint = page.locator('.start-rename-hint');
  await expect(hint).toHaveText(
    `Another project is already called “${taken}”.`
  );
  const seen = await hint.evaluate((element) => {
    const { left, right, top, bottom } = element.getBoundingClientRect();
    return [left + 4, (left + right) / 2, right - 4].every(
      (x) =>
        document
          .elementFromPoint(x, (top + bottom) / 2)
          ?.closest('.start-rename-hint') === element
    );
  });
  return { before, after: (await field.boundingBox())!, seen };
}

/** A long press, which starts a selection on a phone. */
async function holdFinger(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  const { x, y, width } = (await target.boundingBox())!;
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x: x + width / 2, y: y + 40 }]
  });
  await expect(page.locator('.start-selection-bar')).toBeVisible();
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: []
  });
}

test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test.beforeEach(async ({ page, browserName }) => {
    test.skip(
      browserName !== 'chromium',
      'safe-area insets are emulated over CDP'
    );
    await page.setViewportSize({ width: 393, height: 852 });
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { left: 0, right: 0, top: 59, bottom: BOTTOM_INSET }
    });
    await preferCompact(page);
  });

  test('a notice stands clear of the home indicator, the selection bar and the Move to sheet', async ({
    page
  }) => {
    await openLibrary(page);
    await chooseAction(page, 'Gearbox', 'Archive');
    const notice = page.locator('.toast', { hasText: 'Archived Gearbox.' });
    await expect(notice).toBeVisible();
    expect((await box(page, '.toast')).bottom).toBeLessThanOrEqual(
      852 - BOTTOM_INSET
    );

    await holdFinger(page, tile(page, 'Lid'));
    await expect
      .poll(async () => (await box(page, '.toast')).bottom)
      .toBeLessThanOrEqual((await box(page, '.start-selection-bar')).y);

    await page.getByRole('button', { name: 'Move to', exact: true }).click();
    await expect(page.locator('.compact-action-sheet')).toBeVisible();
    await expect(notice).toBeHidden();
  });

  test('a long refusal takes the phone’s width, and stays in the library', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await openLibrary(page);
    await page
      .locator('.start-screen input[type="file"]')
      .first()
      .setInputFiles({
        name: 'notes.txt',
        mimeType: 'text/plain',
        buffer: Buffer.from('not a model')
      });
    const words = page.locator('.toast .oz-toast-message');
    await expect(words).toContainText('can’t import .txt files');
    expect((await box(page, '.toast')).width).toBeGreaterThan(340);
    expect(
      await words.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);

    await page.getByRole('button', { name: 'New project' }).first().click();
    const create = page.getByRole('button', { name: /^Create/ });
    await expect(
      create.or(page.locator('.compact-header')).first()
    ).toBeVisible();
    if (await create.isVisible()) await create.click();
    await expect(page.locator('.compact-header')).toBeVisible({
      timeout: 60_000
    });
    await expect(page.locator('.toast')).toHaveCount(0);
  });

  test('a long name with no spaces breaks rather than lose its end at 320px', async ({
    page
  }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    const name = 'GearboxAssemblyRevision04';
    await openLibrary(page, 'grid', [{ ...projects[2]!, name }, projects[0]!]);
    await chooseAction(page, name, 'Move to trash');
    const words = page.locator('.toast .oz-toast-message');
    await expect(words).toContainText(name);
    expect(
      await words.evaluate((el) => el.scrollWidth - el.clientWidth)
    ).toBeLessThanOrEqual(0);
  });

  test('renaming to a taken name says so in the list and on a card', async ({
    page
  }) => {
    await openLibrary(page, 'list');
    const row = await takeName(page, 'Bracket', 'Lid');
    expect(row.seen, 'the warning is what is drawn there').toBe(true);
    expect(Math.abs(row.after.y - row.before.y)).toBeLessThan(1);
  });
});

test('a compact list’s rename field ends before the date', async ({ page }) => {
  await page.setViewportSize({ width: 744, height: 1133 });
  await preferCompact(page);
  await openLibrary(page, 'list');
  const { after, seen } = await takeName(page, 'Bracket', 'Lid');
  expect(seen).toBe(true);
  const date = await tile(page, 'Gearbox')
    .locator('.start-tile-when')
    .boundingBox();
  expect(after.x + after.width).toBeLessThanOrEqual(date!.x);
});

test('a card’s rename field holds still while its warning comes and goes', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page);
  const { before, after, seen } = await takeName(page, 'Bracket', 'Lid');
  expect(seen).toBe(true);
  expect(Math.abs(after.y - before.y)).toBeLessThan(1);
});

test('a desktop notice clears the Move to menu, and its close holds no room in the line', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page);
  await chooseAction(page, 'Gearbox', 'Archive');
  const notice = page.locator('.toast', { hasText: 'Archived Gearbox.' });
  await expect(notice).toBeVisible();
  const card = await box(page, '.toast');
  // 12px words in a 28px card went unnoticed under a window of projects.
  await expect(notice).toHaveCSS('min-height', '40px');
  await expect(notice).toHaveCSS('font-size', '14px');
  const undo = (await notice
    .getByRole('button', { name: 'Undo' })
    .boundingBox())!;
  expect(card.x + card.width - (undo.x + undo.width)).toBeLessThan(16);
  await notice.hover();
  const close = notice.getByRole('button', { name: 'Dismiss' });
  await expect(close).toHaveCSS('opacity', '1');

  await page.getByRole('checkbox', { name: 'Select Lid' }).check();
  await expect
    .poll(async () => (await box(page, '.toast')).bottom)
    .toBeLessThanOrEqual((await box(page, '.start-selection-bar')).y);
  await page.getByRole('button', { name: 'Move to', exact: true }).click();
  await expect(
    page.getByRole('menu', { name: 'Move to folder' })
  ).toBeVisible();
  await expect(notice).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(notice).toBeVisible();
  await close.focus();
  await page.keyboard.press('Enter');
  await expect(notice).toHaveCount(0);
});

test('an Undo stays up while another project is pinned by dragging, and goes once the trash is emptied', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page);
  await chooseAction(page, 'Lid', 'Pin');
  await expect(
    page.locator('.toast', { hasText: 'Pinned Lid.' })
  ).toBeVisible();
  await chooseAction(page, 'Gearbox', 'Move to trash');
  const notice = page.locator('.toast', {
    hasText: 'Moved Gearbox to the trash.'
  });
  await expect(notice).toBeVisible();
  // Held up, so a slow run does not outlast it.
  await notice.getByRole('button', { name: 'Undo' }).focus();

  const from = (await tile(page, 'Bracket')
    .locator('.start-tile-thumb')
    .boundingBox())!;
  const to = (await tile(page, 'Lid').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width * 0.9, to.y + to.height / 2, {
    steps: 12
  });
  await page.mouse.up();
  await expect(
    page.getByRole('button', { name: 'Unpin Bracket', exact: true })
  ).toBeAttached();
  await expect(notice).toBeVisible();
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(tile(page, 'Gearbox')).toHaveCount(1);
  await expect(
    page.locator('.toast', { hasText: 'Put back Gearbox.' })
  ).toBeVisible();

  // There is nothing to put back once it is deleted for good.
  await page.route('**/api/projects/*', (route) =>
    route.request().method() === 'DELETE'
      ? route.fulfill({ status: 204, body: '' })
      : route.fallback()
  );
  await chooseAction(page, 'Gearbox', 'Move to trash');
  await expect(notice).toBeVisible();
  await page.getByRole('tab', { name: /Trash/ }).click();
  await page.getByRole('button', { name: 'Empty trash' }).click();
  await page
    .getByRole('alertdialog', { name: 'Empty the trash?' })
    .getByRole('button', { name: 'Empty trash' })
    .click();
  await expect(tile(page, 'Gearbox')).toHaveCount(0);
  await expect(notice).toHaveCount(0);
});

test.describe('an encrypted library whose shelf journal storage refuses', () => {
  const WARNING =
    'Keep OpenZCAD open until your library syncs, or the change is lost.';

  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.addInitScript(() => {
      const setItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key.includes('library.shelf.edits'))
          throw new DOMException('Full', 'QuotaExceededError');
        setItem.call(this, key, value);
      };
    });
    await openLibrary(page);
    // Over the one just stubbed, so the shelf is read again: a deployment
    // that encrypts every library.
    await page.route('**/api/e2ee/config', (route) =>
      route.fulfill({
        json: { enabled: true, projectsEnabled: true, defaultOn: true }
      })
    );
    await page.reload();
    await expect(tile(page, 'Lid')).toBeVisible();
  });

  test('a pin, a restore and their Undo leave the warning in view', async ({
    page
  }) => {
    const notice = page.locator('.toast');
    await chooseAction(page, 'Lid', 'Pin');
    await expect(notice).toContainText('Pinned Lid.');
    await expect(notice).toContainText(WARNING);
    await expect(notice).toHaveClass(/warning/);
    await notice.getByRole('button', { name: 'Undo' }).click();
    await expect(
      page.getByRole('button', { name: 'Pin Lid', exact: true })
    ).toBeAttached();
    await expect(notice).toContainText(WARNING);

    await chooseAction(page, 'Gearbox', 'Move to trash');
    await expect(notice).toContainText('Moved Gearbox to the trash.');
    await expect(notice).toContainText(WARNING);
    await notice.getByRole('button', { name: 'Dismiss' }).focus();
    await page.keyboard.press('Enter');
    await expect(notice).toHaveCount(0);
    await page.getByRole('tab', { name: /Trash/ }).click();
    await chooseAction(page, 'Gearbox', 'Restore');
    await expect(tile(page, 'Gearbox')).toHaveCount(0);
    await expect(notice).toContainText(WARNING);
    // The plain answer that took its place came just after it.
    await page.waitForTimeout(500);
    await expect(notice).toContainText(WARNING);
  });
});
