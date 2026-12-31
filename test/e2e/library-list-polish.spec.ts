import type { Page } from '@playwright/test';
import { test, expect, stubApi } from './openzcad-fixtures';

// 13 November design review I15 and I17: the library's list view, shelf
// header, phone heading, Tab order and first-run demo cards.
const projects = ['Lid', 'Bracket A', 'Bracket B', 'Gearbox'].map(
  (name, index) => ({
    projectId: `polish-${index}`,
    name,
    revisionCount: 1,
    updatedAt: '2026-11-13T12:00:00.000Z',
    // Gearbox (archived) is left unmeasured.
    ...(index < 3 ? { documentBytes: (index + 1) * 512 * 1024 } : {}),
    organization: {
      status: index === 3 ? 'archived' : 'active',
      pinned: index === 0,
      sortOrder: index
    }
  })
);

async function openLibrary(page: Page, withFolders = true) {
  await stubApi(page);
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects } })
  );
  // Folders from this device alone; the account copy is not under test.
  await page.route('**/api/library-folders', (route) =>
    route.fulfill({
      status: 501,
      json: { code: 'LIBRARY_FOLDERS_DISABLED', error: 'Disabled.' }
    })
  );
  if (withFolders) {
    await page.addInitScript(() =>
      localStorage.setItem(
        'openzcad.library.folders.v1:user_e2e',
        JSON.stringify({
          folders: [
            {
              id: 'brackets',
              name: 'Brackets',
              projectIds: ['polish-1', 'polish-2'],
              pinned: false,
              createdAt: '2026-11-13T00:00:00.000Z'
            },
            {
              id: 'empty',
              name: 'Spare',
              projectIds: [],
              pinned: false,
              createdAt: '2026-11-13T00:00:00.000Z'
            }
          ]
        })
      )
    );
  }
  await page.goto('/');
  await expect(
    page.locator('.start-tile-name', { hasText: 'Lid' })
  ).toBeVisible();
}

test(
  'a folder row in the list keeps to the list’s columns',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLibrary(page);
    await page.getByRole('button', { name: 'List' }).click();
    const folder = page.locator('.start-tile-folder', { hasText: 'Brackets' });
    await expect(folder.locator('.start-tile-rev')).toHaveText('2 projects');
    await expect(folder.locator('.start-tile-when')).toHaveText('Nov 13, 2026');
    await expect(folder.locator('.start-tile-flags')).toBeEmpty();
    // No tab drawn over the row above it.
    expect(
      await folder.evaluate(
        (element) => getComputedStyle(element, '::before').display
      )
    ).toBe('none');
    // The count stays on one line in its column.
    const count = await folder.locator('.start-tile-rev').boundingBox();
    expect(count!.height).toBeLessThan(24);
    // The column head names the rows under the first label, not the label.
    const head = await page.locator('.start-list-head').boundingBox();
    const pinned = await page
      .locator('.start-group-label', { hasText: 'Pinned' })
      .boundingBox();
    expect(head!.y).toBeGreaterThan(pinned!.y);
  }
);

test(
  'the list shows each project’s size under its Size heading',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLibrary(page);
    await page.getByRole('button', { name: 'List' }).click();
    const lid = page.locator('.start-tile-project', { hasText: 'Lid' });
    await expect(lid.locator('.start-tile-size')).toHaveText('512 KiB');
    // The folder totals its two brackets (1 MiB + 1.5 MiB).
    const folder = page.locator('.start-tile-folder', { hasText: 'Brackets' });
    await expect(folder.locator('.start-tile-size')).toHaveText('2.5 MiB');
    // Each value sits in the column its heading names, on one line.
    const heading = await page.locator('.start-list-head-size').boundingBox();
    const cell = await lid.locator('.start-tile-size').boundingBox();
    expect(Math.abs(cell!.x - heading!.x)).toBeLessThan(2);
    expect(cell!.height).toBeLessThan(24);

    // A narrow window gives the column back to the name.
    await page.setViewportSize({ width: 1050, height: 800 });
    await expect(page.locator('.start-list-head-size')).toBeHidden();
    await expect(lid.locator('.start-tile-size')).toBeHidden();
    const edited = await page
      .locator('.start-list-head span', { hasText: 'Edited' })
      .boundingBox();
    const when = await lid.locator('.start-tile-when').boundingBox();
    expect(Math.abs(when!.x - edited!.x)).toBeLessThan(2);
  }
);

// 30 Dec 2026 screen recording: a shared project's mark covered part of the
// row's 52px preview.
test('a shared row’s mark stands clear of its preview', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page, false);
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      json: {
        projects: projects.map((project, index) =>
          index === 0
            ? {
                ...project,
                sharing: { role: 'owner', memberCount: 1, linkCount: 0 }
              }
            : index === 1
              ? { ...project, sharing: { role: 'viewer' } }
              : project
        )
      }
    })
  );
  await page.reload();
  await page.getByRole('button', { name: 'List' }).click();
  for (const [name, label] of [
    ['Lid', 'Shared'],
    ['Bracket A', 'Shared with you']
  ] as const) {
    const row = page.locator('.start-tile-project', { hasText: name });
    const mark = row.getByRole('img', { name: label, exact: true });
    await expect(mark).toBeVisible();
    const box = (await mark.boundingBox())!;
    const preview = (await row.locator('.start-tile-thumb').boundingBox())!;
    expect(box.x).toBeGreaterThan(preview.x + preview.width);
    // On the date's line, in the same column.
    const date = (await row.locator('.start-tile-when time').boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(date.x);
    expect(
      Math.abs(box.y + box.height / 2 - (date.y + date.height / 2))
    ).toBeLessThan(3);
  }
});

// 15 Nov 2026 screen recording: a list row's actions menu opened under the
// rows after it. The pointer that opened it kept the row lifted (a hover
// transform), which trapped the menu's z-index inside the row, so the rows
// below painted through the menu and took the pointer from its items.
test(
  'a list row’s actions menu stays above the rows under it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await openLibrary(page);
    await page.getByRole('button', { name: 'List' }).click();
    // A folder over the folder below it, and the lone pinned part over the
    // next group's rows.
    for (const name of ['Actions for folder Brackets', 'Actions for Lid']) {
      // The click leaves the pointer on the row, as a person's does.
      await page.getByRole('button', { name, exact: true }).click();
      const menu = page.getByRole('menu', { name, exact: true });
      await expect(menu).toBeVisible();
      const items = menu.getByRole('menuitem');
      expect(await items.count()).toBeGreaterThan(1);
      for (const item of await items.all()) {
        const label = await item.textContent();
        // Each item is what the pointer meets at its centre.
        expect(
          await item.evaluate((element) => {
            const box = element.getBoundingClientRect();
            const hit = document.elementFromPoint(
              box.left + box.width / 2,
              box.top + box.height / 2
            );
            return hit !== null && element.contains(hit);
          }),
          `${name}: ${label}`
        ).toBe(true);
      }
      await page.keyboard.press('Escape');
      await expect(menu).toBeHidden();
    }
  }
);

test('the shelf header holds still between Projects, Archive and Trash', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page);
  const place = () =>
    page.evaluate(() => ({
      title: Math.round(
        document.querySelector('#start-parts-title')!.getBoundingClientRect()
          .top
      ),
      search: Math.round(
        document.querySelector('.start-search')!.getBoundingClientRect().left
      )
    }));
  const projectsShelf = await place();
  await page.getByRole('tab', { name: /^Archive/ }).click();
  await expect(page.locator('#start-parts-title')).toHaveText('Archive');
  expect(await place()).toEqual(projectsShelf);
  await page.getByRole('tab', { name: /^Trash/ }).click();
  await expect(page.locator('#start-parts-title')).toHaveText('Trash');
  expect(await place()).toEqual(projectsShelf);
});

test('a phone names the shelf once, in its strip', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLibrary(page, false);
  const heading = page.locator('#start-parts-title');
  // Kept for focus and assistive technology, clipped from sight.
  await expect(heading).toHaveText('Projects');
  expect((await heading.boundingBox())!.width).toBeLessThanOrEqual(1);
  await expect(
    page.getByRole('textbox', { name: 'Search projects' })
  ).toHaveAttribute('placeholder', 'Search…');
});

test('Tab starts at New project and stops once on each card', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page, false);
  await page.locator('body').focus();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'New project' })).toBeFocused();

  const lid = page.getByRole('button', { name: /^Lid, edited Nov 13, 2026/ });
  await lid.focus();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('button', { name: /^Bracket A, edited / })
  ).toBeFocused();
  // The card's other controls are an arrow away.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('ArrowRight');
  await expect(
    page.getByRole('checkbox', { name: 'Select Lid' })
  ).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+F10');
  await expect(
    page.getByRole('menu', { name: 'Actions for Lid' })
  ).toBeVisible();
});

test('the first-run demo cards go two to a row at 1024px', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await stubApi(page);
  await page.goto('/');
  const cards = page.locator('.start-learn .demo-card');
  await expect(cards.first()).toBeVisible();
  // Until the listing says the library is empty, the demos stand in the
  // column's one-wide list; measure the first-run grid once it is drawn.
  await expect(page.locator('.start-screen.is-fresh')).toBeVisible();
  for (const card of await cards.all()) {
    expect((await card.boundingBox())!.width).toBeGreaterThan(240);
  }
});

test('Escape while naming a new folder unmakes it', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page, false);
  await page.getByRole('button', { name: 'New folder' }).click();
  const field = page.getByRole('textbox', { name: 'Folder name' });
  await expect(field).toBeFocused();
  await field.press('Escape');
  await expect(page.locator('.start-tile-folder')).toHaveCount(0);
  await expect(page.locator('.toast .oz-toast-message')).toHaveText(
    'No folder made.'
  );
});

// 14 Nov 2026: a click into the suggested name put the caret where it
// landed, so a typed name ran into "Lucky Quokka" instead of replacing it.
test('a click into the suggested name selects it, so typing replaces it', async ({
  page
}) => {
  await openLibrary(page, false);
  const field = page.getByLabel('Project name');
  const suggestion = await field.inputValue();
  await field.click();
  await page.keyboard.type('Pump housing');
  await expect(field).toHaveValue('Pump housing');
  expect(suggestion).not.toBe('Pump housing');
  // Once typed over, a click places the caret like any field.
  await page.locator('body').click({ position: { x: 900, y: 600 } });
  // Past the text's end: the caret goes there, nothing is selected.
  const box = (await field.boundingBox())!;
  await field.click({ position: { x: box.width - 6, y: box.height / 2 } });
  await page.keyboard.type(' v2');
  await expect(field).toHaveValue('Pump housing v2');
});

test('a double-click on a first-row ⋯ opens its menu clear of the pointer', async ({
  page
}) => {
  // "Move to trash" opened exactly under the pointer that pressed ⋯, and the
  // second press of a double-click trashed the project.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLibrary(page, false);
  const opener = page.getByRole('button', {
    name: 'Actions for Bracket A',
    exact: true
  });
  await page.locator('[data-tile-id="polish-1"]').hover();
  await opener.dblclick();
  const menu = page.getByRole('menu', { name: 'Actions for Bracket A' });
  await expect(menu).toBeVisible();
  const [button, box] = await Promise.all([
    opener.boundingBox(),
    menu.boundingBox()
  ]);
  expect(
    box!.y >= button!.y + button!.height ||
      box!.y + box!.height <= button!.y ||
      box!.x >= button!.x + button!.width ||
      box!.x + box!.width <= button!.x
  ).toBe(true);
  await expect(page.locator('[data-tile-id="polish-1"]')).toBeVisible();
  await expect(page.locator('.toast')).toHaveCount(0);

  // Right-clicked, the same menu opens at the pointer.
  await page.keyboard.press('Escape');
  const tile = (await page.locator('[data-tile-id="polish-1"]').boundingBox())!;
  await page.mouse.click(tile.x + 40, tile.y + 40, { button: 'right' });
  await expect(menu).toBeVisible();
  await expect
    .poll(async () => Math.round((await menu.boundingBox())!.x - tile.x))
    .toBe(40);
});

test('the example projects heading and its library link share one line', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openLibrary(page);
  const heading = page.getByRole('heading', { name: 'Example projects' });
  const link = page.getByRole('link', { name: 'Model library' });
  await expect(link).toHaveText(/More/);
  await expect(link).toBeVisible();
  const headingBox = (await heading.boundingBox())!;
  const linkBox = (await link.boundingBox())!;
  const middle = (box: { y: number; height: number }) => box.y + box.height / 2;
  expect(Math.abs(middle(headingBox) - middle(linkBox))).toBeLessThan(1.5);
  expect(linkBox.x).toBeGreaterThan(headingBox.x + headingBox.width);

  // Pointed at, the accent washes through the words.
  const words = page.locator('.start-model-library-words');
  await expect(words).toHaveCSS('background-position-x', '100%');
  await link.hover();
  await expect(words).toHaveCSS('background-position-x', /^0(%|px)$/);
});

test('Trash keeps its cards to the shelf’s grid and Restore to one line', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLibrary(page, false);
  await page.unroute('**/api/projects');
  await page.route('**/api/projects', (route) =>
    route.fulfill({
      json: {
        projects: ['Lid', 'Gearbox housing with a much longer name'].map(
          (name, index) => ({
            projectId: `trash-${index}`,
            name,
            revisionCount: 1,
            updatedAt: '2026-11-13T12:00:00.000Z',
            organization: {
              status: 'deleted',
              pinned: false,
              sortOrder: index,
              deletedAt: new Date().toISOString()
            }
          })
        )
      }
    })
  );
  await page.reload();
  await page.getByRole('tab', { name: /^Trash/ }).click();
  const cards = page.locator('.start-tile-project');
  await expect(cards).toHaveCount(2);
  const [first, second, tools] = await Promise.all([
    cards
      .nth(0)
      .getByRole('button', { name: /^Restore/ })
      .boundingBox(),
    cards
      .nth(1)
      .getByRole('button', { name: /^Restore/ })
      .boundingBox(),
    page.locator('.start-toolbar-tools').boundingBox()
  ]);
  expect(Math.abs(first!.y - second!.y)).toBeLessThan(1);
  // The second column ends where the tools above it do.
  const last = (await cards.nth(1).boundingBox())!;
  expect(
    Math.abs(last.x + last.width - (tools!.x + tools!.width))
  ).toBeLessThan(1.5);
});

test('a phone’s selection bar is a count over one row of actions', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openLibrary(page, false);
  await page.locator('[data-tile-id="polish-1"] .start-tile-select').click();
  const bar = page.getByRole('toolbar', { name: '1 project selected' });
  await expect(bar).toBeVisible();
  const tops = (selector: string) =>
    bar
      .locator(selector)
      .evaluateAll((nodes) => [
        ...new Set(
          nodes.map((node) => Math.round(node.getBoundingClientRect().top))
        )
      ]);
  const actions = await tops('.start-selection-action');
  expect(actions).toHaveLength(1);
  const clear = (await bar
    .getByRole('button', { name: 'Clear selection' })
    .boundingBox())!;
  expect(clear.y + clear.height).toBeLessThanOrEqual(actions[0]!);
});

for (const width of [360, 390])
  test(`About keeps its links to one line at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await openLibrary(page, false);
    await page
      .getByRole('button', { name: /About OpenZCAD/ })
      .first()
      .click();
    const links = page.getByRole('dialog').locator('.about-link');
    await expect(links).toHaveCount(3);
    const boxes = await links.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, right } = node.getBoundingClientRect();
        return { top: Math.round(top), right };
      })
    );
    expect(new Set(boxes.map(({ top }) => top)).size).toBe(1);
    expect(boxes.at(-1)!.right).toBeLessThanOrEqual(width - 16);
  });

// Where the welcome can come back About offers it too: a fourth on that line
// ran off the dialog.
for (const layout of ['classic', 'compact'] as const)
  test(`About keeps Show welcome again on the screen in the ${layout} layout`, async ({
    page
  }) => {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.addInitScript((chosen) => {
      (window as { __ozWelcome?: boolean }).__ozWelcome = true;
      localStorage.setItem('openzcad-welcome-seen:v1', '1');
      if (chosen === 'compact')
        localStorage.setItem('openzcad.layout:v1', 'compact');
    }, layout);
    await openLibrary(page, false);
    await page
      .getByRole('button', { name: /About OpenZCAD/ })
      .first()
      .click();
    const about = page.getByRole('dialog');
    const links = about.locator('.about-link');
    await expect(links).toHaveCount(4);
    const rows = await links.evaluateAll((nodes) =>
      nodes.map((node) => {
        const { top, left, right } = node.getBoundingClientRect();
        const icon = node.querySelector('svg')!.getBoundingClientRect();
        return { top: Math.round(top), left, right, icon: icon.width };
      })
    );
    for (const { left, right } of rows) {
      expect(left).toBeGreaterThanOrEqual(0);
      expect(right).toBeLessThanOrEqual(360);
    }
    if (layout === 'compact') {
      // A row each, with its icon.
      expect(new Set(rows.map(({ top }) => top)).size).toBe(4);
      for (const { icon } of rows) expect(icon).toBeGreaterThan(0);
    } else {
      expect(new Set(rows.slice(0, 3).map(({ top }) => top)).size).toBe(1);
      expect(rows[3]!.top).toBeGreaterThan(rows[0]!.top);
    }
  });

test('a folder opens below the compact layout’s pinned shelves', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 480 });
  await page.addInitScript(() =>
    localStorage.setItem('openzcad.layout:v1', 'compact')
  );
  await openLibrary(page);
  const folder = page.getByRole('button', { name: /^Open folder Brackets/ });
  await folder.evaluate((element) =>
    element.scrollIntoView({ block: 'start' })
  );
  const scrolled = () =>
    page.locator('.start-screen').evaluate((screen) => screen.scrollTop);
  const before = await scrolled();
  expect(before).toBeGreaterThan(0);
  await folder.click();
  const title = page.locator('.start-folder-title');
  await expect(title).toHaveText('Brackets');
  // Still scrolled, so the shelves are pinned over the page's top.
  expect(await scrolled()).toBeGreaterThan(0);
  const shelves = (await page
    .locator('.compact-library-shelves')
    .boundingBox())!;
  expect((await title.boundingBox())!.y).toBeGreaterThanOrEqual(
    shelves.y + shelves.height
  );
});
