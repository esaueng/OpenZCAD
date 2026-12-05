import type { Locator, Page } from '@playwright/test';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  compactModeItem,
  compactModeMenu,
  compactModePill,
  dropTapAfterFling,
  expectCompactWorkspace,
  newCompactProject,
  preferCompact
} from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * The phone's one look (the iPhone design review, 4 Dec 2026): everything
 * chosen or on is the solid accent with on-accent content (U13 owner
 * decisions 5 and 6), every tool page draws the same tiles, Settings'
 * choices share one width, and a library card's name keeps clear of its ⋯.
 */
const SIZES = [
  { width: 440, height: 956 },
  { width: 360, height: 780 }
] as const;

test.use({ hasTouch: true, isMobile: true });
test.beforeEach(({ page }) => dropTapAfterFling(page));

/** A 20 mm box, so the stage has a face to pick. */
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

async function openBox(page: Page, size: (typeof SIZES)[number]) {
  const document = boxDocument('Compact consistency');
  await stubApi(page);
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
  await preferCompact(page);
  await page.setViewportSize(size);
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '1',
    { timeout: 60_000 }
  );
}

/** The theme's accent and on-accent, resolved to computed colours. */
function accents(page: Page) {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    document.body.append(probe);
    probe.style.color = 'var(--color-on-accent)';
    probe.style.background = 'var(--color-accent)';
    const style = getComputedStyle(probe);
    const out = { accent: style.backgroundColor, onAccent: style.color };
    probe.remove();
    return out;
  });
}

function paint(control: Locator) {
  return control.evaluate((element) => {
    const style = getComputedStyle(element);
    return { background: style.backgroundColor, color: style.color };
  });
}

/** `control` is the solid accent with the on-accent colour. */
async function expectSolid(page: Page, control: Locator, what: string) {
  const { accent, onAccent } = await accents(page);
  await expect
    .poll(() => paint(control), { message: what })
    .toEqual({ background: accent, color: onAccent });
}

async function pickTopFace(page: Page) {
  await expect
    .poll(
      () =>
        page.locator('.viewer-host canvas').evaluate(
          (element) =>
            new Promise<{ lineageName?: string } | null>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-planar-face', {
                  detail: {
                    normal: { x: 0, y: 0, z: 1 },
                    select: true,
                    resolve
                  }
                })
              );
            })
        ),
      { timeout: 60_000 }
    )
    .toMatchObject({ lineageName: 'primitive.box.face.z-max' });
}

const sheet = (page: Page) => page.locator('.compact-sheet');

for (const size of SIZES) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`paints every chosen control the solid accent at ${size.width}×${size.height}, ${colorScheme}`, async ({
      page
    }) => {
      test.setTimeout(180_000);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await openBox(page, size);

      // N6: the mode menu's current mode; the pill that opens the menu is a
      // trigger and keeps its tint.
      const pill = compactModePill(page);
      await pill.tap();
      await expect(compactModeMenu(page)).toBeVisible();
      await expectSolid(page, compactModeItem(page, 'Build'), 'current mode');
      const { accent } = await accents(page);
      expect((await paint(pill)).background).not.toBe(accent);
      await pill.tap();
      await expect(compactModeMenu(page)).toHaveCount(0);

      // N6a: the project sheet's Units, which drew an accent outline.
      const project = page.locator('.compact-header .compact-project-button');
      await project.tap();
      const units = sheet(page).locator('.topbar-units');
      await expect(units).toBeVisible();
      await expectSolid(
        page,
        units.getByRole('radio', { checked: true }),
        'chosen unit'
      );
      await project.tap();
      await expect(project).toHaveAttribute('aria-expanded', 'false');

      // N6b: the Selection page's pick filter, a grey pill.
      await pickTopFace(page);
      await page.locator('.compact-selection-chip').tap();
      const filter = sheet(page).getByRole('radiogroup', {
        name: 'Selection filter'
      });
      await expect(filter).toBeVisible();
      await expectSolid(
        page,
        filter.getByRole('radio', { checked: true }),
        'chosen pick filter'
      );
      const verbs = sheet(page).getByRole('group', { name: 'Verbs' });
      await verbs.getByRole('button', { name: 'Sketch', exact: true }).tap();

      // N6c: the sketch tray's armed tool.
      const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
      await expect(tools).toBeVisible({ timeout: 60_000 });
      const line = tools.getByRole('button', { name: /^Line/ });
      if ((await line.getAttribute('aria-pressed')) !== 'true') {
        await line.tap();
      }
      await expect(line).toHaveAttribute('aria-pressed', 'true');
      await expectSolid(page, line, 'armed sketch tool');

      // N7: All sketch tools' Modify group draws All tools' tiles: an
      // icon over its name on the sheet, no card under it.
      await tools.getByRole('button', { name: 'All sketch tools' }).tap();
      const modify = sheet(page).getByRole('region', { name: 'Modify' });
      await expect(modify).toBeVisible();
      const tiles = modify.locator('.compact-tool-grid .compact-tool-tile');
      await expect(tiles).toHaveCount(8);
      await expect(modify.locator('.compact-choice')).toHaveCount(0);
      expect((await paint(tiles.first())).background).toBe('rgba(0, 0, 0, 0)');
      // Every name in view, none cut short: "Circular pattern" wraps.
      for (const tile of await tiles.all()) {
        const clipped = await tile
          .locator('.compact-tool-label')
          .evaluate(
            (label) =>
              label.scrollHeight > label.clientHeight + 1 ||
              label.scrollWidth > label.clientWidth + 1
          );
        expect(clipped, (await tile.getAttribute('aria-label')) ?? '').toBe(
          false
        );
      }
    });
  }

  test(`marks a chosen control in a forced palette at ${size.width}×${size.height}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ forcedColors: 'active' });
    await openBox(page, size);
    await compactModePill(page).tap();
    const build = compactModeItem(page, 'Build');
    const sketch = compactModeItem(page, 'Draw');
    await expect(build).toBeVisible();
    // The system highlight, not the plain canvas of its neighbours.
    const chosen = await paint(build);
    const other = await paint(sketch);
    expect(chosen.background).not.toBe(other.background);
    expect(chosen.color).not.toBe(other.color);
    await compactModePill(page).tap();
    const project = page.locator('.compact-header .compact-project-button');
    await project.tap();
    const units = sheet(page).locator('.topbar-units');
    await expect(units).toBeVisible();
    const unit = await paint(units.getByRole('radio', { checked: true }));
    const rest = await paint(
      units.getByRole('radio', { checked: false }).first()
    );
    expect(unit.background).not.toBe(rest.background);
  });

  test(`keeps a long card name clear of its ⋯ at ${size.width}×${size.height}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await preferCompact(page);
    await page.setViewportSize(size);
    await page.goto('/');
    const name = 'Pipe Flange (copy) for the long run';
    await newCompactProject(page, { name });
    await page
      .locator('.compact-header')
      .getByRole('button', { name: 'Back to projects' })
      .tap();
    const card = page
      .locator('.start-tile-grid:not(.is-list) .start-tile-project')
      .filter({ hasText: 'Pipe Flange' });
    await expect(card).toBeVisible({ timeout: 60_000 });
    const menu = (await card.locator('.start-tile-menu-button').boundingBox())!;
    // The name's box (a shortened name is drawn by its ::before, which a
    // text range does not see) and the date's text both end before the
    // button's column (N16).
    for (const part of ['.start-tile-name', '.start-tile-meta time']) {
      const right = await card.locator(part).evaluate((element) => {
        const range = document.createRange();
        range.selectNodeContents(element);
        const lines = [...range.getClientRects()].filter((r) => r.width > 0);
        return Math.max(
          ...(lines.length > 0 ? lines : [element.getBoundingClientRect()]).map(
            (rect) => rect.right
          )
        );
      });
      expect(right, part).toBeLessThanOrEqual(menu.x + 0.5);
    }
  });
}

/** Settings' choices, down to a 320px phone (an iPhone SE in Display
 *  Zoom), where Theme, density and Layout hugged their names. */
const SETTINGS_SIZES = [...SIZES, { width: 320, height: 568 }] as const;

for (const size of SETTINGS_SIZES) {
  test(`keeps Settings' choices one width at ${size.width}×${size.height}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await preferCompact(page);
    await page.setViewportSize(size);
    await page.goto('/');
    await page
      .locator('.compact-library-head')
      .getByRole('button', { name: 'Open settings', exact: true })
      .tap();
    const settings = page.getByRole('dialog', {
      name: 'Settings',
      exact: true
    });
    await settings
      .getByRole('button', { name: 'Appearance', exact: true })
      .tap();
    const groups = [
      'Theme',
      'Interface density',
      'Layout',
      'Library card size'
    ];
    const widths: number[] = [];
    for (const name of groups) {
      const group = settings.getByRole('radiogroup', { name, exact: true });
      await group.scrollIntoViewIfNeeded();
      const box = (await group.boundingBox())!;
      const control = (await group
        .locator('xpath=ancestor::*[contains(@class, "setting-control")][1]')
        .boundingBox())!;
      // Each spans its row, as Library card size always did (N13).
      expect(Math.abs(box.width - control.width), name).toBeLessThanOrEqual(1);
      widths.push(Math.round(box.width));
    }
    expect(new Set(widths).size, widths.join(', ')).toBe(1);
    // Every option's name in view: none cut, none spilling past its row.
    for (const option of await settings
      .locator('.settings-segmented span')
      .all()) {
      const spill = await option.evaluate(
        (span) =>
          span.scrollWidth > span.clientWidth + 1 ||
          span.scrollHeight > span.clientHeight + 1
      );
      expect(spill, (await option.textContent()) ?? '').toBe(false);
    }
    // N13: the phone layout is named plainly.
    const layout = settings.getByRole('radiogroup', { name: 'Layout' });
    await expect(
      layout.getByRole('radio', { name: 'Phone', exact: true })
    ).toBeChecked();
    await expect(
      settings.getByText('This device only.', { exact: true })
    ).toBeVisible();
    await expect(settings.getByText(/early preview/)).toHaveCount(0);
  });
}
