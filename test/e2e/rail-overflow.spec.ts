import type { Page } from '@playwright/test';
import { expect, pickPlanarFace, stubApi, test } from './openzcad-fixtures';

/**
 * Every rail is one column of full-size targets in any window, and names what
 * it has no height for behind its "…" (owner, 30 Dec 2026: "I don't like how
 * it makes two columns"). The rails used to fold into two columns on an iPad
 * and three on a phone on its side.
 */
const WINDOWS = [
  { width: 1024, height: 768, touch: true, tag: '@ci-smoke' },
  { width: 768, height: 1024, touch: true },
  { width: 1180, height: 820, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 360, height: 640, touch: true },
  { width: 844, height: 390, touch: true, tag: '@ci-smoke' },
  { width: 1280, height: 600, touch: false },
  { width: 1280, height: 540, touch: false }
];

/** Each rail, its "…" (the drawer or list that also names other tools). */
const MORE = {
  'div.command-rail': '.command-more-toggle',
  '.instrument-rail': ':scope > .viewer-rail > .rail-more-toggle',
  '.view-mode-bar': '.rail-more-toggle',
  '.tweak-rail': '.rail-more-toggle',
  '.sketch-rail': '[aria-label="More modify tools"]',
  '.sketch-relations': '.rail-more-toggle',
  '.drawing-tool-rail': '.rail-more-toggle'
} as const;
type Rail = keyof typeof MORE;

const BUILD = ['div.command-rail', '.instrument-rail'] as const;

interface RailReport {
  /** What is wrong with how the rail stands. */
  faults: string[];
  /** The names of what it has put away. */
  away: string[];
}

function readRail(
  page: Page,
  selector: string,
  least: number
): Promise<RailReport | null> {
  return page.evaluate(
    ([railSelector, leastSize]) => {
      const rail = [...document.querySelectorAll(railSelector)].find((node) =>
        node.checkVisibility()
      );
      if (!rail) return null;
      const own = <T extends Element>(query: string) =>
        [...rail.querySelectorAll<T & HTMLElement>(query)].filter((node) => {
          const inner = node.closest(
            '[data-rail-flyout], .command-flyout, .sketch-type-strip, .sketch-relations, .view-flyouts, .panels-hidden-pill, .viewport-readout'
          );
          return !inner || inner === rail || !rail.contains(inner);
        });
      const faults: string[] = [];
      const buttons = own<HTMLButtonElement>('button');
      const drawn = buttons.filter((button) => button.checkVisibility());
      const name = (node: Element) =>
        node.getAttribute('aria-label') ?? node.textContent ?? '';
      if (drawn.length === 0) return { faults: ['empty'], away: [] };
      const middles = drawn.map((button) => {
        const box = button.getBoundingClientRect();
        if (box.width < leastSize - 0.5 || box.height < leastSize - 0.5) {
          faults.push(`${name(button)} is ${box.width} × ${box.height}`);
        }
        return box.left + box.width / 2;
      });
      if (Math.max(...middles) - Math.min(...middles) > 1) {
        faults.push('more than one column');
      }
      const box = rail.getBoundingClientRect();
      const clear = (query: string, side: 'top' | 'bottom') => {
        const other = document.querySelector(query)?.getBoundingClientRect();
        if (!other || other.right <= box.left || other.left >= box.right) {
          return;
        }
        const past =
          side === 'top' ? other.bottom - box.top : box.bottom - other.top;
        if (past > 0.5) faults.push(`${Math.round(past)}px over ${query}`);
      };
      clear('.app-shell > .topbar', 'top');
      clear('.command-bar-row', 'bottom');
      if (box.bottom > innerHeight - 4) faults.push('runs off the window');
      // Nothing scrolls out of sight without saying so.
      const last = drawn.at(-1)!.getBoundingClientRect();
      const hit = document.elementFromPoint(
        last.left + last.width / 2,
        last.top + last.height / 2
      );
      if (!drawn.at(-1)!.contains(hit)) {
        faults.push(`${name(drawn.at(-1)!)} is covered or out of reach`);
      }
      // The lines between the groups run edge to edge.
      for (const line of own(
        '.rail-divider, .command-rail-divider, .sketch-rail-divider, .sketch-relations-divider, .tweak-rail-divider, .view-mode-divider'
      )) {
        if (!line.checkVisibility()) continue;
        if (line.getBoundingClientRect().width < box.width - 6) {
          faults.push(
            `a ${Math.round(line.getBoundingClientRect().width)}px line`
          );
        }
      }
      const away = buttons.filter((button) =>
        button.closest('[data-rail-overflow]')
      );
      // The tool rail counts and lists what it draws, so a stylesheet may
      // not hide a tool it counts: a phone's suggestions were on no list.
      if (railSelector === 'div.command-rail') {
        for (const button of buttons) {
          if (!drawn.includes(button) && !away.includes(button))
            faults.push(`${name(button)} counts as on the rail, unseen`);
        }
      }
      for (const button of away) {
        if (/^(Undo|Redo)/.test(name(button)))
          faults.push(`no ${name(button)}`);
      }
      return { faults, away: away.map(name) };
    },
    [selector, least] as const
  );
}

/** The rails of this mode stand right, and "…" names what each put away. */
async function expectRails(
  page: Page,
  where: string,
  least: number,
  rails: readonly Rail[]
) {
  for (const rail of rails) {
    let report: RailReport | null = null;
    // The rail of the mode before leaves over a few frames.
    await expect
      .poll(
        async () => {
          report = await readRail(page, rail, least);
          return report?.faults ?? ['not on screen'];
        },
        { message: `${rail} in ${where}`, timeout: 10_000 }
      )
      .toEqual([]);
    const { away } = report!;
    if (away.length === 0) continue;
    const toggle = page.locator(rail).locator(MORE[rail]);
    await toggle.click();
    const menu = page.locator(
      '.rail-more-menu, .sketch-modify-flyout, .command-flyout'
    );
    await expect(menu).toBeVisible();
    for (const name of away) {
      await expect(
        // The Tools drawer names a tool without what the rail adds to it.
        rail === 'div.command-rail'
          ? menu
              .getByRole('button', { name: name.split(/ — | \(/)[0]! })
              .first()
          : menu.getByRole('button', { name, exact: true }),
        `${name}, put away in ${where}`
      ).toBeAttached();
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  }
}

/** The tools a new project's rail pins, by id and name (RAIL_GROUPS). */
const PINS = {
  sketch: 'Sketch',
  extrude: 'Extrude',
  box: 'Box',
  cylinder: 'Cylinder',
  fillet: 'Fillet',
  hole: 'Hole',
  transform: 'Move',
  union: 'Union'
};

/** A pin the tool rail has no room for is in the drawer behind Tools. */
async function expectEveryPin(page: Page) {
  const rail = page.locator('div.command-rail');
  const drawn = await rail
    .locator('.command-rail-pins button.command-rail')
    .evaluateAll((buttons) =>
      buttons.map((button) => (button as HTMLElement).dataset.railTool!)
    );
  await rail.locator('.command-more-toggle').click();
  const drawer = page.locator('.command-flyout');
  await expect(drawer).toBeVisible();
  for (const [tool, label] of Object.entries(PINS)) {
    if (drawn.includes(tool)) continue;
    await expect(
      drawer.locator(
        `.command-tile[aria-label^="${label}"]:not([aria-label^="On rail"])`
      ),
      `${tool}, which the rail has no room for`
    ).toHaveCount(1);
  }
  await rail.locator('.command-more-toggle').click();
  await expect(drawer).toHaveCount(0);
}

for (const { width, height, touch, tag } of WINDOWS) {
  test.describe(`a ${width} × ${height} ${touch ? 'touch' : 'mouse'} window`, () => {
    test.use({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch
    });

    test(
      'keeps every rail one column, with every tool on it or named behind its …',
      tag ? { tag } : {},
      async ({ page }) => {
        test.setTimeout(240_000);
        const least = touch ? 44 : 30;
        await stubApi(page, { commandFoldClosed: true });
        await page.goto('/');
        await page
          .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
          .click();
        await expect(page.locator('.command-more-toggle')).toBeVisible({
          timeout: 120_000
        });
        const mode = (name: string) =>
          page
            .locator('.mode-switch')
            .getByRole('button', { name, exact: true })
            .click();

        await expectRails(page, 'Build', least, BUILD);
        await expectEveryPin(page);

        await expect
          .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }), {
            timeout: 60_000
          })
          .not.toBeNull();
        await expect(page.locator('.selection-rail')).toBeVisible();
        await expectRails(page, 'a pick', least, BUILD);
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');

        await mode('View');
        await expectRails(page, 'View', least, ['.view-mode-bar']);

        await mode('Tweak');
        await expectRails(page, 'Tweak', least, [
          '.tweak-rail',
          '.view-mode-bar'
        ]);

        await mode('Build');
        await expect(page.locator('.command-more-toggle')).toBeVisible();
        await page.keyboard.press('s');
        await page
          .locator('.sketch-plane-prompt .sketch-plane-tile')
          .first()
          .click();
        // The relations load after the sketch opens, and take the place of
        // Build's tools on a small phone: read the rails once they are in.
        await expect(page.locator('.sketch-relations')).toBeVisible();
        await expectRails(page, 'a sketch', least, [
          '.sketch-rail',
          '.instrument-rail',
          '.sketch-relations'
        ]);
      }
    );
  });
}

// Draw's rail is one column beside the sheet, or one row under it where the
// window is short or narrow: it used to stand two abreast on a desktop, wrap
// to two rows on a tablet and scroll sideways on a phone.
for (const { width, height, touch } of [
  { width: 1440, height: 900, touch: false },
  { width: 1366, height: 1024, touch: true },
  { width: 1280, height: 600, touch: false },
  { width: 1024, height: 768, touch: true },
  { width: 768, height: 1024, touch: true },
  { width: 390, height: 844, touch: true },
  { width: 844, height: 390, touch: true }
]) {
  test.describe(`Draw in a ${width} × ${height} ${touch ? 'touch' : 'mouse'} window`, () => {
    test.use({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch
    });

    test('keeps the annotation tools in one line, the rest named behind …', async ({
      page
    }) => {
      test.setTimeout(240_000);
      await stubApi(page, { commandFoldClosed: true });
      await page.goto('/');
      await page
        .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
        .click();
      await expect(page.locator('.command-more-toggle')).toBeVisible({
        timeout: 120_000
      });
      await page
        .locator('.mode-switch')
        .getByRole('button', { name: 'Draw', exact: true })
        .click();
      await page.getByRole('button', { name: 'New drawing sheet' }).click();
      const rail = page.locator('.drawing-tool-rail');
      await expect(rail).toBeVisible();
      const flat = width <= 1100 || height <= 860;
      await expect.poll(() => lineFaults(page, flat)).toEqual([]);

      // Every tool is on the rail or in the menu, by its own name.
      const names = await rail
        .locator('button[data-rail-tool]')
        .evaluateAll((buttons) =>
          buttons.map((button) => ({
            name: button.getAttribute('aria-label')!,
            drawn: button.checkVisibility()
          }))
        );
      expect(names).toHaveLength(23);
      const away = names.filter((tool) => !tool.drawn);
      const more = rail.getByRole('button', { name: 'More annotation tools' });
      if (away.length === 0) {
        await expect(more).toBeHidden();
        return;
      }
      await more.focus();
      await page.keyboard.press('Enter');
      const menu = page.getByRole('group', { name: 'More annotation tools' });
      for (const { name } of away)
        await expect(
          menu.getByRole('button', { name, exact: true })
        ).toBeVisible();
      const box = (await menu.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);

      // A tool picked there is on, back on the rail, and off by the same key.
      const angle = '3-point angle';
      if (!away.some(({ name }) => name === angle)) return;
      await menu.getByRole('button', { name: angle, exact: true }).click();
      await expect(menu).toHaveCount(0);
      const tool = rail.getByRole('button', { name: angle, exact: true });
      await expect(tool).toBeVisible();
      await expect(tool).toHaveAttribute('aria-pressed', 'true');
      await expect.poll(() => lineFaults(page, flat)).toEqual([]);
      await page.keyboard.press('Escape');
      await expect(
        rail.getByRole('button', { name: 'Select', exact: true })
      ).toHaveAttribute('aria-pressed', 'true');
    });
  });
}

/** What keeps Draw's rail from being one line of buttons inside itself. */
function lineFaults(page: Page, flat: boolean) {
  return page.evaluate((isFlat) => {
    const rail = document.querySelector('.drawing-tool-rail')!;
    const box = rail.getBoundingClientRect();
    const faults: string[] = [];
    const buttons = [
      ...rail.querySelectorAll<HTMLElement>('.drawing-rail-button')
    ].filter((button) => button.checkVisibility());
    const across = buttons.map((button) => {
      const own = button.getBoundingClientRect();
      if (
        own.left < box.left ||
        own.right > box.right + 0.5 ||
        own.top < box.top ||
        own.bottom > box.bottom + 0.5
      )
        faults.push(`${button.getAttribute('aria-label')} runs off the rail`);
      return isFlat ? own.top : own.left;
    });
    if (Math.max(...across) - Math.min(...across) > 1) faults.push('two lines');
    if (rail.scrollWidth > rail.clientWidth + 1) faults.push('scrolls');
    const stage = document
      .querySelector('.drawing-canvas-area')!
      .getBoundingClientRect();
    if (box.top < stage.top - 0.5 || box.bottom > stage.bottom + 0.5)
      faults.push('runs off the stage');
    return faults;
  }, flat);
}

test.describe('a tool behind the …', () => {
  test.use({
    viewport: { width: 844, height: 390 },
    hasTouch: true,
    isMobile: true
  });

  test('does what its button does, and comes back to the rail while it is on', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await stubApi(page, { commandFoldClosed: true });
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .click();
    await expect(page.locator('.command-more-toggle')).toBeVisible({
      timeout: 120_000
    });
    const rail = page.locator('.instrument-rail');
    const more = rail.getByRole('button', { name: 'More view tools' });
    const section = rail.locator('.rail-button[data-rail-tool="section"]');
    await expect(section).toBeHidden();
    await more.click();
    await page
      .locator('.rail-more-menu')
      .getByRole('button', { name: /^Section/ })
      .click();
    await expect(page.locator('.rail-more-menu')).toHaveCount(0);
    await expect(section).toBeVisible();
    await expect(section).toHaveAttribute('aria-expanded', 'true');
    await expect(rail.getByRole('button', { name: 'Undo' })).toBeVisible();

    // Escape closes the menu and gives the keyboard back to its button.
    await more.click();
    await page.keyboard.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(more).toBeFocused();
  });

  for (const [width, height] of [
    [844, 390],
    // Room for one button of the relations, which their "…" has.
    [568, 340]
  ] as const) {
    test(`the point relations open inside a ${width} × ${height} window`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height });
      await stubApi(page, { commandFoldClosed: true });
      await page.goto('/');
      await page
        .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
        .click();
      await expect(page.locator('.command-more-toggle')).toBeVisible({
        timeout: 120_000
      });
      await page.keyboard.press('s');
      await page
        .locator('.sketch-plane-prompt .sketch-plane-tile')
        .first()
        .click();
      const rail = page.locator('.sketch-relations');
      await rail.getByRole('button', { name: 'More relations' }).click();
      await page
        .locator('.rail-more-menu')
        .getByRole('button', { name: 'Point relations' })
        .click();
      const menu = page.getByRole('group', { name: 'Point relations' });
      await expect(menu).toBeVisible();
      const rows = menu.getByRole('button');
      await expect(rows).toHaveCount(4);
      for (const row of await rows.all()) {
        await expect(row).toBeInViewport({ ratio: 1 });
      }
      const bar = (await page.locator('.app-shell > .topbar').boundingBox())!;
      expect((await menu.boundingBox())!.y).toBeGreaterThanOrEqual(
        bar.y + bar.height
      );
      // Closed, the rail names the rest again.
      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0);
      await expect(
        rail.getByRole('button', { name: 'More relations' })
      ).toBeVisible();
    });
  }

  test('the keyboard stays on the rail when the window shrinks to its open flyout', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 568, height: 420 });
    await stubApi(page, { commandFoldClosed: true });
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .click();
    await expect(page.locator('.command-more-toggle')).toBeVisible({
      timeout: 120_000
    });
    await page.keyboard.press('s');
    await page
      .locator('.sketch-plane-prompt .sketch-plane-tile')
      .first()
      .click();
    const rail = page.locator('.sketch-relations');
    const more = rail.getByRole('button', { name: 'More relations' });
    const points = rail.locator('[data-rail-tool="point-relations"]');
    await more.click();
    await page
      .locator('.rail-more-menu')
      .getByRole('button', { name: 'Point relations' })
      .click();
    await expect(points).toHaveAttribute('aria-expanded', 'true');
    // Both stand here; shorter, the open flyout's button is the one left.
    await more.click();
    await expect(page.locator('.rail-more-menu')).toBeVisible();
    await page.setViewportSize({ width: 568, height: 340 });
    await expect(more).toBeHidden();
    await expect(points).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(points).toBeVisible();
    expect(
      await rail.evaluate((element) => element.contains(document.activeElement))
    ).toBe(true);
  });

  test('the keyboard stays on the rail when the window grows past the menu', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await stubApi(page, { commandFoldClosed: true });
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .click();
    await expect(page.locator('.command-more-toggle')).toBeVisible({
      timeout: 120_000
    });
    const rail = page.locator('.instrument-rail');
    const more = rail.getByRole('button', { name: 'More view tools' });
    await more.focus();
    await page.setViewportSize({ width: 1400, height: 1200 });
    await expect(more).toBeHidden();
    await expect
      .poll(() =>
        rail.evaluate((element) => element.contains(document.activeElement))
      )
      .toBe(true);
  });

  test('Escape in Draw closes the menu before it puts the tool down', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await stubApi(page, { commandFoldClosed: true });
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .click();
    await expect(page.locator('.command-more-toggle')).toBeVisible({
      timeout: 120_000
    });
    await page
      .locator('.mode-switch')
      .getByRole('button', { name: 'Draw', exact: true })
      .click();
    await page.getByRole('button', { name: 'New drawing sheet' }).click();
    const rail = page.locator('.drawing-tool-rail');
    const horizontal = rail.locator('[data-rail-tool="horizontal"]');
    await horizontal.click();
    await expect(horizontal).toHaveAttribute('aria-pressed', 'true');
    const more = rail.getByRole('button', { name: 'More annotation tools' });
    await more.click();
    await expect(page.locator('.rail-more-menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.rail-more-menu')).toHaveCount(0);
    await expect(horizontal).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(horizontal).toHaveAttribute('aria-pressed', 'false');
  });
});
