import type { Locator, Page } from '@playwright/test';
import { compactModePill, preferCompact, smallTargets } from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * The compact panel sheet at a phone's density, upright and held landscape
 * (the owner's design review on a 440 × 956 pt iPhone 17 Pro Max, findings
 * N8–N11): Objects' glyphs and source-bodies row, Revisions' actions and
 * where its save points are stored, History's text toggle and one-line
 * names, and in landscape the panel bar's height, the view cube and the
 * model beside the side sheet.
 */

const PORTRAIT = { width: 440, height: 956 };
const LANDSCAPE = { width: 956, height: 440 };

test.use({ hasTouch: true, isMobile: true });

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

async function openBracket(page: Page) {
  await stubApi(page);
  await preferCompact(page);
  await page.goto('/');
  const demo = page.getByRole('button', {
    name: /^Open demo: Mounting Bracket/
  });
  await demo.scrollIntoViewIfNeeded();
  await demo.tap();
  await expect(compactModePill(page)).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.viewer-host canvas')).toBeVisible();
}

function panelBar(page: Page): Locator {
  return page.locator('.compact-tabs');
}

async function openPanel(page: Page, name: string) {
  await panelBar(page).getByRole('button', { name, exact: true }).tap();
  await expect(page.locator('.compact-sheet-title')).toHaveText(name);
}

/** Every finite animation at rest. */
function settled(page: Page) {
  return page.waitForFunction(() =>
    document
      .getAnimations()
      .every(
        (animation) =>
          animation.playState !== 'running' ||
          animation.effect?.getComputedTiming().iterations === Infinity
      )
  );
}

/** Each matching element's drawn width and height, rounded. */
function sizes(page: Page, selector: string) {
  return page.locator(selector).evaluateAll((elements) =>
    elements.map((element) => {
      const box = element.getBoundingClientRect();
      return [Math.round(box.width), Math.round(box.height)];
    })
  );
}

/** Where the model is drawn on the page, once the camera has come to rest. */
async function restingModel(page: Page): Promise<Box> {
  const read = () =>
    page.locator('.viewer-host canvas').evaluate(
      (element) =>
        new Promise<Box | null>((resolve) => {
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-bodies-in-view', {
              detail: {
                resolve: (state: { screen: Box | null }) =>
                  resolve(state.screen)
              }
            })
          );
        })
    );
  let last: Box | null = null;
  await expect
    .poll(
      async () => {
        const next = await read();
        const still =
          next !== null &&
          last !== null &&
          (['left', 'top', 'right', 'bottom'] as const).every(
            (side) => Math.abs(next[side] - last![side]) < 0.5
          );
        last = next;
        return still;
      },
      { intervals: [300], timeout: 20_000 }
    )
    .toBe(true);
  return last!;
}

async function box(locator: Locator): Promise<Box> {
  const rect = await locator.boundingBox();
  expect(rect).not.toBeNull();
  return {
    left: rect!.x,
    top: rect!.y,
    right: rect!.x + rect!.width,
    bottom: rect!.y + rect!.height
  };
}

function overlaps(a: Box, b: Box) {
  return (
    Math.min(a.right, b.right) > Math.max(a.left, b.left) &&
    Math.min(a.bottom, b.bottom) > Math.max(a.top, b.top)
  );
}

for (const size of [PORTRAIT, LANDSCAPE]) {
  const at = `${size.width}×${size.height}`;

  test(
    `panels at compact density at ${at}`,
    size === PORTRAIT ? { tag: '@ci-smoke' } : {},
    async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize(size);
      await openBracket(page);
      const body = page.locator('.compact-panel-body');

      // N8: Objects' glyphs at 20px in 44px targets; the source bodies'
      // chevron a glyph, not a 44px square; that row a body row's height.
      await openPanel(page, 'Objects');
      await settled(page);
      expect(await smallTargets(page, '.compact-panel-body')).toEqual([]);
      for (const [width, height] of await sizes(
        page,
        '.compact-panel-body :is(.feature-icon, .row-visibility, .object-filter) svg'
      )) {
        expect(width).toBe(20);
        expect(height).toBe(20);
      }
      expect(
        await sizes(page, '.compact-panel-body .disclosure-chevron')
      ).toEqual([[20, 20]]);
      const toggle = body.locator('.consumed-toggle');
      await expect(toggle).toHaveCSS('font-size', '15px');
      const rowBox = await box(body.locator('.body-row-main').first());
      const toggleBox = await box(toggle);
      expect(toggleBox.bottom - toggleBox.top).toBe(rowBox.bottom - rowBox.top);

      // N9: Revisions' actions in secondary type with 18px glyphs, the time
      // not in mono, and "This device" said once, not on every row.
      await openPanel(page, 'Revisions');
      await settled(page);
      expect(await smallTargets(page, '.compact-panel-body')).toEqual([]);
      const action = body.locator('.revision-action').first();
      await expect(action).toHaveCSS('font-size', '15px');
      for (const [width] of await sizes(
        page,
        '.compact-panel-body .revision-action svg'
      )) {
        expect(width).toBe(18);
      }
      const time = body.locator('.revision-time').first();
      await expect(time).toHaveCSS('font-size', '15px');
      expect(
        await time.evaluate((element) => getComputedStyle(element).fontFamily)
      ).not.toMatch(/mono/i);
      await expect(body.locator('.revision-sync')).toHaveCount(0);
      await expect(body.getByText('All stored on this device')).toHaveCount(1);

      // N10: History as text in the page's head, not a row of its own over
      // the list; each step's name on one line, its value cut first.
      await openPanel(page, 'History');
      await settled(page);
      const head = page.locator('.compact-sheet-head');
      const textToggle = head.getByRole('button', { name: 'History as text' });
      await expect(textToggle).toBeVisible();
      await expect(body.locator('[data-history-text-toggle]')).toHaveCount(0);
      const firstRow = await box(body.locator('[data-history-row]').first());
      const bodyTop = (await box(body)).top;
      expect(firstRow.top - bodyTop).toBeLessThan(8);
      const twoLines = await body
        .locator('.compact-row-name')
        .evaluateAll((names) =>
          names
            .filter((name) => {
              const lineHeight = parseFloat(getComputedStyle(name).lineHeight);
              return name.getBoundingClientRect().height > lineHeight * 1.5;
            })
            .map((name) => name.textContent)
        );
      expect(twoLines).toEqual([]);
      await textToggle.tap();
      await expect(
        page.getByRole('dialog', { name: 'History as text' })
      ).toBeVisible();
    }
  );
}

test('landscape: a short panel bar, the cube and the model beside the side sheet', async ({
  page
}) => {
  test.setTimeout(180_000);
  // Opened upright and turned: the model is framed on the whole stage.
  await page.setViewportSize(PORTRAIT);
  await openBracket(page);
  await page.setViewportSize(LANDSCAPE);
  await settled(page);

  // N11a: one 44px row, every panel still a 44px target and named.
  const bar = await box(panelBar(page));
  expect(bar.bottom - bar.top).toBeLessThanOrEqual(45);
  expect(await smallTargets(page, '.compact-tabs')).toEqual([]);
  for (const name of ['History', 'Objects', 'Parameters', 'Revisions']) {
    await expect(
      panelBar(page).getByRole('button', { name, exact: true })
    ).toBeVisible();
  }

  // N11b and c: the panel sheet at the stage's side; the model slides
  // into the stage it leaves, and the cube beside the sheet stays off it.
  await openPanel(page, 'Objects');
  await settled(page);
  const sheet = await box(page.locator('.compact-sheet'));
  // The request waits for the sheet to rise, then the camera glides.
  await expect
    .poll(async () => (await restingModel(page)).right, { timeout: 20_000 })
    .toBeLessThanOrEqual(sheet.left);
  const model = await restingModel(page);
  const cube = await box(page.locator('.viewer-rail-stack'));
  expect(cube.right - cube.left).toBeLessThanOrEqual(88);
  expect(cube.right).toBeLessThanOrEqual(sheet.left);
  expect(overlaps(cube, model)).toBe(false);
});

test(
  'Tablet keeps the model clear through rotation and the same viewer in Split View',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    await page.addInitScript(() =>
      localStorage.setItem('openzcad.layout:v1', 'tablet')
    );
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .tap();
    const canvas = page.locator('.viewer-host canvas');
    const modes = page.locator('.tablet-modes');
    await expect(modes).toBeVisible({ timeout: 60000 });
    await expect(canvas).toBeVisible();
    const original = await canvas.elementHandle();
    await restingModel(page);
    await openPanel(page, 'History');
    for (const size of [
      { width: 1180, height: 820 },
      { width: 768, height: 1024 }
    ]) {
      await page.setViewportSize(size);
      await settled(page);
      const sheet = await box(page.locator('.compact-sheet'));
      const stage = await box(canvas);
      expect(stage.right - stage.left).toBeGreaterThanOrEqual(
        Math.max(360, size.width * 0.4)
      );
      expect(stage.right).toBeLessThanOrEqual(sheet.left);
      expect((await box(panelBar(page))).right).toBeLessThanOrEqual(stage.left);
      expect(await smallTargets(page, '.compact-header')).toEqual([]);
      expect(await smallTargets(page, '.compact-tabs')).toEqual([]);
      await expect
        .poll(
          async () => {
            const model = await restingModel(page);
            return model.left >= stage.left && model.right <= stage.right;
          },
          { timeout: 20000 }
        )
        .toBe(true);
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(compactModePill(page)).toBeVisible();
    await expect(page.locator('.compact-sheet-title')).toHaveText('History');
    await page.getByRole('button', { name: 'Close sheet' }).tap();
    await page.locator('.compact-fit').tap();
    await page.locator('.compact-quick-search').tap();
    await expect(
      page.getByRole('combobox', { name: 'Search commands' })
    ).toBeFocused();
    await page.getByRole('button', { name: 'Close the command bar' }).tap();
    await page.setViewportSize({ width: 1024, height: 768 });
    await modes.getByRole('button', { name: 'View', exact: true }).tap();
    await expect(
      modes.getByRole('button', { name: 'View', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    await modes.getByRole('button', { name: 'Build', exact: true }).tap();
    await page.getByRole('button', { name: 'All tools', exact: true }).tap();
    await expect(
      page.getByRole('searchbox', { name: 'Search tools' })
    ).toBeVisible();
    await expect(page.locator('.compact-sheet')).toHaveAttribute(
      'data-detent',
      'half'
    );
    expect(
      await canvas.evaluate((node, first) => node === first, original)
    ).toBe(true);
  }
);
