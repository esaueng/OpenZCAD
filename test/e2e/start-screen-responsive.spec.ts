import { test, expect, stubApi } from './openzcad-fixtures';
import type { Page } from '@playwright/test';

async function openLibrary(
  page: Page,
  width: number,
  count = 6,
  pinned = false
) {
  await page.setViewportSize({ width, height: 860 });
  await stubApi(page);
  const projects = Array.from({ length: count }, (_, index) => ({
    projectId: `responsive-part-${index + 1}`,
    name: `Responsive part ${index + 1}`,
    revisionCount: 1,
    updatedAt: '2026-09-29T12:00:00.000Z',
    // A pinned project adds the Pinned filter, and with it a crowded line.
    ...(pinned &&
      index === 0 && {
        organization: { status: 'active', pinned: true, sortOrder: 0 }
      })
  }));
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects } })
  );
  await page.goto('/');
  await expect(page.locator('.start-tile-project')).toHaveCount(count);
}

async function boxOf(page: Page, selector: string) {
  const box = await page.locator(selector).first().boundingBox();
  if (!box) throw new Error(`${selector} is missing`);
  return box;
}

test(
  'the units picker leaves its chevron room inside its own border',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await openLibrary(page, 1440);
    const units = page.getByRole('combobox', { name: 'Units' });
    const box = await units.boundingBox();
    const form = await page.locator('.start-launch-form').boundingBox();
    if (!box || !form) throw new Error('Launch form is missing');
    expect(box.x + box.width).toBeLessThanOrEqual(form.x + form.width);
    const style = await units.evaluate((element) => {
      const computed = getComputedStyle(element);
      return {
        appearance: computed.appearance,
        paddingRight: parseFloat(computed.paddingRight)
      };
    });
    // The drawn chevron sits in the padding, clear of the option text.
    expect(style.appearance).toBe('none');
    expect(style.paddingRight).toBeGreaterThanOrEqual(24);
  }
);

test(
  'a long sync sentence ellipsizes inside the column',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await openLibrary(page, 1440);
    // An auto grid track sized to the unwrapped sentence, so a long one ran
    // past the column's edge instead of ellipsizing.
    const text = page.locator('.start-account-text');
    await text.evaluate((element) => {
      element.textContent = 'All 89 projects saved to your account and more';
    });
    const box = await text.boundingBox();
    const column = await page.locator('.start-column-foot').boundingBox();
    if (!box || !column) throw new Error('Sync readout is missing');
    expect(box.x + box.width).toBeLessThanOrEqual(column.x + column.width);
    expect(
      await text.evaluate(
        (element) => element.scrollWidth > element.clientWidth
      )
    ).toBe(true);
  }
);

test(
  'a phone shows two cards a row and keeps the wordmark',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await openLibrary(page, 390);
    const cards = page.locator('.start-tile-project');
    const first = await cards.nth(0).boundingBox();
    const second = await cards.nth(1).boundingBox();
    if (!first || !second) throw new Error('Cards are missing');
    expect(Math.abs(first.y - second.y)).toBeLessThan(1);
    await expect(page.locator('.start-brand .channel-tag')).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth
      )
    ).toBe(true);
  }
);

test('tabbing from the name to the units moves the focus mark', async ({
  page
}) => {
  // 14 Nov 2026 review: both sit in one ringed box, and the units showed no
  // focus of their own.
  await openLibrary(page, 1440);
  const units = page.getByRole('combobox', { name: 'Units' });
  const wash = () =>
    units.evaluate((element) => getComputedStyle(element).backgroundColor);
  await page.getByLabel('Project name').focus();
  const resting = await wash();
  await page.keyboard.press('Tab');
  await expect(units).toBeFocused();
  // The wash fades in and out with the fields' background transition.
  await expect.poll(wash).not.toBe(resting);
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByLabel('Project name')).toBeFocused();
  await expect.poll(wash).toBe(resting);
});

for (const [width, pinned] of [1200, 1000, 901, 700, 561].flatMap(
  (width) =>
    [
      [width, false],
      [width, true]
    ] as const
)) {
  test(`the shelf toolbar stays on one line at ${width}px with ${pinned ? 'two filters' : 'one filter'}`, async ({
    page
  }) => {
    await openLibrary(page, width, 6, pinned);
    await expect(page.locator('.start-filter')).toHaveCount(pinned ? 2 : 1);
    const toolbar = page.locator('.start-toolbar');
    const filters = await page.locator('.start-filters').boundingBox();
    const tools = await page.locator('.start-toolbar-tools').boundingBox();
    if (!filters || !tools) throw new Error('Toolbar is missing');
    expect(
      Math.abs(filters.y + filters.height / 2 - (tools.y + tools.height / 2))
    ).toBeLessThan(4);
    expect(
      await toolbar.evaluate(
        (element) => element.scrollWidth <= element.clientWidth
      )
    ).toBe(true);

    // A folded search opens over the line without moving it.
    await page.getByLabel('Search projects').fill('part 1');
    await expect(page.getByLabel('Search projects')).toHaveValue('part 1');
    const after = await page.locator('.start-toolbar-tools').boundingBox();
    expect(after?.y).toBeCloseTo(tools.y, 0);
    expect(
      await page
        .getByLabel('Search projects')
        .evaluate((element) => element.getBoundingClientRect().width)
    ).toBeGreaterThan(120);
  });
}

for (const width of [390, 700, 1440]) {
  test(
    'storage details stay reachable at ' + width + 'px',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await openLibrary(page, width);
      await page.getByRole('button', { name: /^Storage details/ }).click();
      const panel = page.getByRole('dialog', { name: 'Storage', exact: true });
      const box = await panel.boundingBox();
      if (!box) throw new Error('Storage panel is missing');
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      await panel
        .getByRole('button', { name: 'Close storage details' })
        .click();
      await expect(panel).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: /^Storage details/ })
      ).toBeFocused();
    }
  );
}

test('a phone wraps the shelf tools under the filters', async ({ page }) => {
  await openLibrary(page, 390);
  const filters = await page.locator('.start-filters').boundingBox();
  const tools = await page.locator('.start-toolbar-tools').boundingBox();
  if (!filters || !tools) throw new Error('Toolbar is missing');
  expect(tools.y).toBeGreaterThanOrEqual(filters.y + filters.height - 1);
});

// 30 Dec 2026 recording: dragging the window's edge swelled and shrank a lone
// card between 180 and 272px, folded the search and dropped the title beside
// empty space, then brought both back once the column moved above the shelf.
test(
  'a lone project keeps its card, title and search at every window width',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await openLibrary(page, 1660, 1);
    const card = (await boxOf(page, '.start-tile-project')).width;
    for (const width of [
      1420, 1220, 1060, 1040, 920, 901, 900, 760, 640, 561
    ]) {
      await page.setViewportSize({ width, height: 860 });
      const at = `at ${width}px`;
      expect((await boxOf(page, '.start-tile-project')).width, at).toBeCloseTo(
        card,
        0
      );
      expect(
        (await boxOf(page, '#start-parts-title')).width,
        at
      ).toBeGreaterThan(40);
      const search = await boxOf(page, '.start-search input');
      expect(search.width, at).toBeGreaterThan(150);
      // Nothing to sort, and no empty slot where the sort would be.
      const layout = await boxOf(page, '.start-layout');
      expect(layout.x - (search.x + search.width), at).toBeLessThan(16);
      expect(
        await page
          .locator('.start-toolbar')
          .evaluate((element) => element.scrollWidth <= element.clientWidth),
        at
      ).toBe(true);
    }
  }
);

test('a full shelf still fills its row, and a search keeps its card size', async ({
  page
}) => {
  await openLibrary(page, 1240);
  const grid = await boxOf(page, '.start-tile-grid');
  const cards = page.locator('.start-tile-project');
  const boxes = await Promise.all(
    (await cards.all()).map(async (card) => (await card.boundingBox())!)
  );
  const right = Math.max(...boxes.map((box) => box.x + box.width));
  expect(right).toBeCloseTo(grid.x + grid.width, 0);
  await page.getByLabel('Search projects').fill('part 1');
  await expect(cards).toHaveCount(1);
  expect((await boxOf(page, '.start-tile-project')).width).toBeCloseTo(
    boxes[0]!.width,
    0
  );
});

test('the search stays put between Projects and an empty shelf', async ({
  page
}) => {
  await openLibrary(page, 1240);
  const before = await boxOf(page, '.start-search input');
  await page.getByRole('tab', { name: 'Archive 0' }).click();
  await expect(page.locator('#start-parts-title')).toHaveText('Archive');
  const after = await boxOf(page, '.start-search input');
  expect(after.x).toBeCloseTo(before.x, 0);
  expect(after.width).toBeCloseTo(before.width, 0);
});

test('the launch is one line between phone and column widths', async ({
  page
}) => {
  await openLibrary(page, 900);
  for (const width of [900, 561]) {
    await page.setViewportSize({ width, height: 860 });
    const create = await boxOf(page, '.start-launch-create');
    const field = await boxOf(page, '.start-launch-field');
    expect(create.width).toBeLessThan(200);
    expect(
      Math.abs(create.y + create.height / 2 - (field.y + field.height / 2))
    ).toBeLessThan(2);
  }
  await page.setViewportSize({ width: 540, height: 860 });
  const create = await boxOf(page, '.start-launch-create');
  const field = await boxOf(page, '.start-launch-field');
  expect(field.y).toBeGreaterThan(create.y + create.height - 1);
});

test('the example cards go four or two to a row, never three and one', async ({
  page
}) => {
  await openLibrary(page, 900);
  const perRow = () =>
    page
      .locator('.start-learn .demo-card')
      .evaluateAll(
        (cards) =>
          cards.filter(
            (card) =>
              Math.abs(
                card.getBoundingClientRect().top -
                  cards[0]!.getBoundingClientRect().top
              ) < 1
          ).length
      );
  for (const width of [900, 840, 740]) {
    await page.setViewportSize({ width, height: 860 });
    expect(await perRow(), `at ${width}px`).toBe(2);
  }
  // The first run draws them as cards beside the column too.
  await page.route('**/api/projects', (route) =>
    route.fulfill({ json: { projects: [] } })
  );
  await page.setViewportSize({ width: 1240, height: 860 });
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await expect(page.locator('.start-screen.is-fresh')).toBeVisible();
  expect(await perRow()).toBe(2);
  await page.setViewportSize({ width: 1440, height: 860 });
  expect(await perRow()).toBe(4);
});

test.describe('with a finger', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('Archive’s line fits at 561px while it is still loading', async ({
    page
  }) => {
    // A line with no filters never folds, so its widest form, the loading
    // note beside 44px controls, has to fit as it stands.
    await page.addInitScript(() =>
      localStorage.setItem('openzcad.layout:v1', 'desktop')
    );
    await openLibrary(page, 561);
    // Two or more, or the line has no sort to hold.
    const projects = Array.from({ length: 3 }, (_, index) => ({
      projectId: `archived-part-${index + 1}`,
      name: `Archived part ${index + 1}`,
      revisionCount: 1,
      updatedAt: '2026-09-29T12:00:00.000Z',
      organization: { status: 'archived', pinned: false, sortOrder: index }
    }));
    let answer = () => {};
    let held = Promise.resolve();
    await page.route('**/api/projects', async (route) => {
      await held;
      await route.fulfill({ json: { projects } });
    });
    await page.reload();
    await page.getByRole('tab', { name: 'Archive 3' }).click();
    await expect(page.locator('.start-tile-project')).toHaveCount(3);
    held = new Promise<void>((resolve) => (answer = resolve));
    await page.reload();
    await expect(page.locator('.start-section-note')).toHaveText(
      'Loading projects…'
    );
    await expect(page.locator('.start-sort')).toBeVisible();
    const toolbar = page.locator('.start-toolbar');
    expect(
      await toolbar.evaluate(
        (element) => element.scrollWidth - element.clientWidth
      )
    ).toBeLessThanOrEqual(0);
    const layout = await boxOf(page, '.start-layout');
    expect(layout.x + layout.width).toBeLessThanOrEqual(561);
    answer();
  });
});
