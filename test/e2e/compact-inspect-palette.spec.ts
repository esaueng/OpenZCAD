import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  compactModePill,
  expectCompactWorkspace,
  LAYOUT_KEY,
  newCompactProject,
  waitForSheetToSettle
} from './compactHelpers';
import { expect, MODEL_ONLY, stubApi, test } from './openzcad-fixtures';

/**
 * The touch workspace's floating inspection palette (U12, U13): Display,
 * Measure and Section reached from Build without leaving it, the cut's
 * controls beside the palette, folding and moving it (kept per device),
 * clear of the sheet, the floating row, the cube and the iPad's rail at
 * every size and turn, and the iPad's icon-only rail and tray with their
 * names on demand or always.
 */

const PALETTE_KEY = 'openzcad.inspect-palette:v1';
const TOOL_NAMES_KEY = 'openzcad.tool-names:v1';

/** A 20 mm box, so there is something to cut and measure. */
function boxDocument(name: string): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument(name, toUserId('user_e2e')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 20 }
    }
  );
}

/** Opens the box in the touch workspace, in `layout`, at `size`. */
async function openBox(
  page: Page,
  size: { width: number; height: number },
  layout: 'compact' | 'tablet' = 'compact',
  seed: Record<string, string> = {}
) {
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const document = boxDocument('Inspect block');
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 201,
          json: {
            project: {
              projectId: document.projectId,
              name: document.name,
              revisionCount: 1,
              updatedAt: new Date().toISOString()
            },
            document
          }
        })
      : route.fallback()
  );
  await page.addInitScript(
    ({ key, layout, seed }) => {
      if (sessionStorage.getItem('inspect-seeded')) return;
      sessionStorage.setItem('inspect-seeded', '1');
      localStorage.setItem(key, layout);
      for (const [name, value] of Object.entries(seed)) {
        localStorage.setItem(name, value);
      }
    },
    { key: LAYOUT_KEY, layout, seed }
  );
  await page.setViewportSize(size);
  await page.goto('/');
  await newCompactProject(page);
  if (layout === 'tablet') {
    await expect(page.locator('.tablet-modes')).toBeVisible();
  } else {
    await expectCompactWorkspace(page);
  }
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '1',
    { timeout: 60_000 }
  );
}

/** This device's stored palette placements. */
async function storedPlacement(
  page: Page
): Promise<{ phone: { x: number; y: number; collapsed: boolean } }> {
  const raw = await page.evaluate(
    (key) => localStorage.getItem(key),
    PALETTE_KEY
  );
  return JSON.parse(raw ?? '{}') as {
    phone: { x: number; y: number; collapsed: boolean };
  };
}

function palette(page: Page): Locator {
  return page.getByRole('toolbar', { name: 'Inspection tools' });
}

function tool(page: Page, name: string): Locator {
  return palette(page).getByRole('button', { name, exact: true });
}

/**
 * Every pair among the palette, the section bar and what they must stay
 * clear of that overlaps, by name; and anything of theirs off the screen.
 */
async function overlaps(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    type Box = { name: string; rect: DOMRect };
    const boxes = (selector: string, name: string): Box[] =>
      [...document.querySelectorAll(selector)]
        .map((element) => ({ name, rect: element.getBoundingClientRect() }))
        .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    const ours = [
      ...boxes('.inspect-palette:not([hidden])', 'palette'),
      ...boxes('.inspect-section-bar', 'section bar')
    ];
    const theirs = [
      ...boxes('.compact-header > *', 'header'),
      ...boxes('.compact-stage-controls > *', 'floating row'),
      ...boxes('.compact-sheet:not([hidden])', 'sheet'),
      ...boxes('.viewer-rail-stack', 'view cube'),
      ...boxes('.compact-tabs:not(.is-empty)', 'panel rail')
    ];
    const hit = (a: DOMRect, b: DOMRect) =>
      a.left < b.right - 0.5 &&
      a.right > b.left + 0.5 &&
      a.top < b.bottom - 0.5 &&
      a.bottom > b.top + 0.5;
    const found: string[] = [];
    for (const mine of ours) {
      const { rect } = mine;
      if (
        rect.left < -0.5 ||
        rect.top < -0.5 ||
        rect.right > innerWidth + 0.5 ||
        rect.bottom > innerHeight + 0.5
      ) {
        found.push(`${mine.name} off screen`);
      }
      for (const other of theirs) {
        if (hit(rect, other.rect)) found.push(`${mine.name} × ${other.name}`);
      }
    }
    if (ours.length === 2 && hit(ours[0]!.rect, ours[1]!.rect))
      found.push('palette × section bar');
    return found;
  });
}

test.describe('the inspection palette on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'cuts, measures and opens Display from Build without leaving it',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await openBox(page, { width: 390, height: 844 });
      await expect(palette(page)).toBeVisible();
      await expect(compactModePill(page)).toHaveAccessibleName(
        'Workspace mode: Build'
      );
      expect(await overlaps(page)).toEqual([]);

      // Section: one tap cuts, and the cut's controls stand beside it.
      await tool(page, 'Section').tap();
      const section = palette(page).getByRole('button', {
        name: /^Section, on: /
      });
      await expect(section).toHaveAttribute('aria-pressed', 'true');
      const bar = page.getByRole('group', { name: 'Section cut' });
      await expect(bar).toBeVisible();
      await bar
        .getByRole('combobox', { name: 'Section plane' })
        .selectOption('XY');
      await expect(section).toHaveAccessibleName('Section, on: Top');
      await bar.getByRole('slider', { name: 'Cut position' }).fill('2');
      expect(await overlaps(page)).toEqual([]);

      // A tap runs the tool at once and names it a moment.
      // Start watching before the tap. The transient name can expire
      // while Playwright waits for the command and viewport to settle.
      await Promise.all([
        expect(
          page.locator('.tool-name', { hasText: 'Measure' })
        ).toBeVisible(),
        tool(page, 'Measure').tap()
      ]);
      await expect(tool(page, 'Measure')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await expect(page.locator('.tool-name')).toHaveCount(0, {
        timeout: 5_000
      });

      // Display opens as a page over Build; Build stays the mode.
      await tool(page, 'Display').tap();
      const sheet = page.locator('.compact-sheet');
      await expect(
        sheet.getByRole('heading', { name: 'Display' })
      ).toBeVisible();
      await expect(
        sheet.getByRole('group', { name: 'Standard views' })
      ).toBeVisible();
      await expect(compactModePill(page)).toHaveAccessibleName(
        'Workspace mode: Build'
      );
    }
  );

  test(
    'folds, moves and keeps its place on this device',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await openBox(page, { width: 390, height: 844 });
      await tool(page, 'Section').tap();
      const grip = page.getByRole('button', {
        name: 'Move or fold inspection tools'
      });
      // Only the grip and the three tools occupy the expanded palette.
      await expect(palette(page).getByRole('button')).toHaveCount(4);
      await grip.tap();
      const folded = page.getByRole('button', {
        name: 'Show inspection tools (section on)'
      });
      await expect(folded).toBeVisible();
      await expect(tool(page, 'Measure')).toHaveCount(0);
      // The cut stays on while the palette is folded.
      await expect(page.locator('.inspect-palette-badge')).toBeVisible();
      expect((await storedPlacement(page)).phone.collapsed).toBe(true);

      await folded.tap();
      await expect(tool(page, 'Measure')).toBeVisible();

      // Dragged by its grip to the stage's upper leading part: it goes
      // there, stays open, and is remembered.
      const before = (await palette(page).boundingBox())!;
      const from = (await grip.boundingBox())!;
      await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
      await page.mouse.down();
      await page.mouse.move(60, 220, { steps: 8 });
      await page.mouse.up();
      const after = (await palette(page).boundingBox())!;
      expect(after.x).toBeLessThan(before.x - 100);
      expect(after.y).toBeLessThan(before.y - 100);
      await expect(tool(page, 'Measure')).toBeVisible();
      const stored = await storedPlacement(page);
      expect(stored.phone.x).toBeLessThan(0.5);
      expect(stored.phone.collapsed).toBe(false);
      expect(await overlaps(page)).toEqual([]);
    }
  );

  test('stays clear of the sheet, the row and the cube at every size and turn', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await openBox(page, { width: 390, height: 844 });
    await tool(page, 'Section').tap();
    for (const size of [
      { width: 320, height: 568 },
      { width: 430, height: 932 },
      { width: 844, height: 390 },
      { width: 568, height: 320 },
      { width: 390, height: 844 }
    ]) {
      await page.setViewportSize(size);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
          )
      );
      await expect(page.locator('.inspect-section-bar')).toBeVisible();
      const tight = size.height < 340;
      await expect
        .poll(() => overlaps(page), {
          message: `${size.width}×${size.height}`,
          timeout: 5000
        })
        .toEqual([]);
      if (tight) {
        await expect(palette(page)).toHaveAttribute(
          'aria-orientation',
          'horizontal'
        );
      }
    }
  });
});

test.describe('the inspection palette on an iPad', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'draws the rail and Build tray as icons, named beside them',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await openBox(page, { width: 1180, height: 820 }, 'tablet');
      await expect(page.locator('.app-shell[data-tablet]')).toBeVisible();
      await expect(palette(page).getByRole('button')).toHaveCount(4);
      await tool(page, 'Move or fold inspection tools').tap();
      await expect(palette(page).getByRole('button')).toHaveCount(1);
      await tool(page, 'Show inspection tools').tap();
      await expect(tool(page, 'Section')).toBeVisible();
      const rail = page.getByRole('group', { name: 'Panels' });
      await expect(rail.locator('.compact-tab-label')).toHaveCount(0);
      for (const button of await rail.getByRole('button').all()) {
        const box = (await button.boundingBox())!;
        expect(box.width).toBe(48);
        expect(box.height).toBe(48);
      }
      const tray = page.getByRole('group', { name: 'Build tray' });
      await expect(tray.locator('.compact-tray-caption')).toHaveCount(0);
      expect(await overlaps(page)).toEqual([]);

      // Held, a rail button says its name and does not open its panel.
      const history = rail.getByRole('button', { name: 'History' });
      const box = (await history.boundingBox())!;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x: box.x + 20, y: box.y + 20 }]
      });
      await expect(
        page.locator('.tool-name', { hasText: 'History' })
      ).toBeVisible();
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: []
      });
      await expect(history).toHaveAttribute('aria-pressed', 'false');
    }
  );

  test(
    'keeps every name shown with Always show, the buttons their size',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await openBox(page, { width: 1180, height: 820 }, 'tablet', {
        [TOOL_NAMES_KEY]: 'always'
      });
      const rail = page.getByRole('group', { name: 'Panels' });
      const count = await rail.getByRole('button').count();
      await expect
        .poll(() => page.locator('.tool-name.is-always').count())
        .toBeGreaterThanOrEqual(count + 3);
      const history = (await rail
        .getByRole('button', { name: 'History' })
        .boundingBox())!;
      expect(history.width).toBe(48);
      // Each name stands outside the rail, beside its button.
      const name = (await page
        .locator('.tool-name', { hasText: 'History' })
        .boundingBox())!;
      const railBox = (await rail.boundingBox())!;
      expect(name.x).toBeGreaterThanOrEqual(railBox.x + railBox.width);
      // A short Tweak tray and a longer View tray both fit their contents.
      for (const mode of ['Tweak', 'View', 'Assemble']) {
        await page
          .locator('.tablet-modes')
          .getByRole('button', { name: mode })
          .tap();
        const tray = page.getByRole('toolbar', { name: mode + ' tools' });
        await expect(tray).toBeVisible();
        await expect(tray.locator('.compact-tray-caption')).toHaveCount(0);
        const targets = tray.locator('button');
        const count = await targets.count();
        expect(count).toBeGreaterThan(1);
        await expect(tray.locator('button[data-tool-name]')).toHaveCount(count);
        await expect
          .poll(() =>
            tray.evaluate((el) => {
              const bounds = el
                .closest('.compact-sheet')!
                .getBoundingClientRect();
              return [...el.querySelectorAll('button')].every((button) => {
                const box = button.getBoundingClientRect();
                return (
                  box.width === 48 &&
                  box.height === 48 &&
                  box.left >= bounds.left &&
                  box.right <= bounds.right
                );
              });
            })
          )
          .toBe(true);
      }
    }
  );

  test('stays clear of the rail and the inspector, upright and sideways', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await openBox(page, { width: 1180, height: 820 }, 'tablet');
    await tool(page, 'Section').tap();
    for (const size of [
      { width: 820, height: 1180 },
      { width: 1366, height: 1024 },
      { width: 694, height: 1024 },
      { width: 1180, height: 820 }
    ]) {
      await page.setViewportSize(size);
      await expect
        .poll(() => overlaps(page), {
          message: `${size.width}×${size.height}`,
          timeout: 5_000
        })
        .toEqual([]);
    }
  });

  test('stands an analysis and a pick clear of a face’s verbs on a 13-inch iPad held upright', async ({
    page
  }) => {
    // The tray grew over the chip beside Undo, and hid the Off in it.
    test.setTimeout(120_000);
    await openBox(page, { width: 1032, height: 1376 }, 'tablet');
    await tool(page, 'Display').tap();
    await page.getByRole('switch', { name: 'Curvature analysis' }).tap();
    await page.getByRole('button', { name: 'Close sheet' }).tap();
    await page.locator('.viewer-host canvas').evaluate((element) => {
      element.dispatchEvent(
        new CustomEvent('openzcad:e2e-select-planar-face', {
          detail: {
            normal: { x: 0, y: 0, z: 1 },
            select: true,
            resolve: () => undefined
          }
        })
      );
    });
    const tray = page.locator('.compact-sheet');
    await expect(
      tray.getByRole('button', { name: 'Selection: Shell', exact: true })
    ).toBeVisible();
    const off = page.getByRole('button', {
      name: 'Turn off curvature analysis'
    });
    const pick = page.locator('.compact-selection-chip');
    for (const width of [1032, 920]) {
      await page.setViewportSize({ width, height: 1376 });
      await waitForSheetToSettle(page);
      const row = (await tray.boundingBox())!;
      for (const chip of [off, pick]) {
        const box = (await chip.boundingBox())!;
        expect(
          box.x + box.width <= row.x ||
            box.x >= row.x + row.width ||
            box.y + box.height <= row.y
        ).toBe(true);
      }
    }
    await off.tap();
    await expect(off).toHaveCount(0);
  });
});
