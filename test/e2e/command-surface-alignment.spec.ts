import type { Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expect,
  promptField,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * What stands on what in the surfaces a command opens: a set of choices that
 * all look pressable, one mark on the focused one, and names, fields and
 * splits that share an edge. Measured, since no unit test lays CSS out.
 */

const READY = { timeout: 60_000 };

test.beforeEach(() => test.setTimeout(150_000));

async function open(page: Page, name: string) {
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible(
    READY
  );
  await waitForStillViewport(page);
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  expect(bounds).not.toBeNull();
  return {
    left: bounds!.x,
    top: bounds!.y,
    right: bounds!.x + bounds!.width,
    bottom: bounds!.y + bounds!.height,
    width: bounds!.width,
    height: bounds!.height
  };
}

const near = (a: number, b: number) =>
  expect(Math.abs(a - b)).toBeLessThanOrEqual(1);

test('the plane chooser draws three equal tiles, one ring and an aligned offset', async ({
  page
}) => {
  await open(page, 'Plane tiles');
  await page.keyboard.press('s');
  const chooser = page.locator('.sketch-plane-prompt');
  await expect(chooser).toBeVisible();
  const tiles = ['Top (XY)', 'Front (XZ)', 'Right (YZ)'].map((name) =>
    chooser.getByRole('button', { name })
  );
  const boxes = await Promise.all(tiles.map(box));
  for (const tile of boxes) {
    near(tile.width, boxes[0]!.width);
    near(tile.top, boxes[0]!.top);
  }
  // At rest, not only under the pointer: Front and Right had no edge or fill
  // of their own beside a boxed Top.
  await page.mouse.move(2, 2);
  for (const tile of tiles) {
    const look = await tile.evaluate((element) => {
      const style = getComputedStyle(element);
      return { fill: style.backgroundColor, edge: style.borderTopColor };
    });
    expect(look.fill).not.toMatch(/transparent|, 0\)$/);
    expect(look.edge).not.toMatch(/transparent|, 0\)$/);
  }
  // The focus ring takes the border's place instead of doubling it.
  await page.keyboard.press('Tab');
  const ring = await chooser.locator(':focus-visible').evaluate((element) => {
    const style = getComputedStyle(element);
    return { offset: style.outlineOffset, style: style.outlineStyle };
  });
  expect(ring).toEqual({ offset: '-1px', style: 'solid' });
  // Offset: its field stands under the second and third tiles.
  const field = await box(
    chooser.getByRole('spinbutton', { name: 'Sketch plane offset' })
  );
  near(field.left, boxes[1]!.left);
  near(field.right, boxes[2]!.right);
});

for (const { layout, width, height } of [
  { layout: 'compact', width: 390, height: 844 },
  { layout: 'tablet', width: 1024, height: 768 }
]) {
  test.describe(`the plane sheet of the ${layout} shell`, () => {
    test.use({ hasTouch: true, isMobile: true });

    test('keeps the offset’s value clear of its unit', async ({ page }) => {
      await stubApi(page);
      await page.addInitScript(
        (value) => localStorage.setItem('openzcad.layout:v1', value),
        layout
      );
      await page.setViewportSize({ width, height });
      await page.goto('/');
      await page
        .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
        .click(READY);
      await expect(
        page.locator('.app-shell[data-shell="compact"] .viewer-host canvas')
      ).toBeVisible(READY);
      await page.keyboard.press('s');
      const chooser = page.locator('.compact-sheet .sketch-plane-prompt');
      await expect(chooser).toBeVisible();
      const field = chooser.getByRole('spinbutton', {
        name: 'Sketch plane offset'
      });
      const unit = await box(chooser.locator('.sketch-plane-offset-units'));
      const edges = await box(field);
      const padding = await field.evaluate((element) =>
        parseFloat(getComputedStyle(element).paddingRight)
      );
      // The number is set against the field's right padding: with the unit
      // wider than that, 0 stood on the "mm".
      expect(edges.right - padding).toBeLessThanOrEqual(unit.left);
      expect(unit.right).toBeLessThanOrEqual(edges.right);
      near((unit.top + unit.bottom) / 2, (edges.top + edges.bottom) / 2);
    });
  });
}

test('a canceled command’s message leaves when the next one opens', async ({
  page
}) => {
  await open(page, 'Next command');
  const toast = page.locator('.workspace-toast:not(.hidden)');
  await page.keyboard.press('s');
  await expect(page.locator('.sketch-plane-prompt')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(toast).toContainText('Sketch canceled');
  await page.keyboard.press('b');
  await expect(page.getByRole('group', { name: 'Box command' })).toBeVisible();
  // It stood over the Box's own bar for the rest of its eight seconds.
  await expect(toast).toHaveCount(0);
});

test('an Options sheet’s choices split in one place and its numbers fill their row', async ({
  page
}) => {
  await open(page, 'Options rows');
  await createPrimitiveInPlace(page, 'box');
  await page.keyboard.press('ControlOrMeta+k');
  await promptField(page).fill('Linear pattern');
  await page.keyboard.press('Enter');
  const command = page.getByRole('group', { name: 'Linear pattern command' });
  await expect(command).toBeVisible();
  await command.locator('details.in-place-command-options > summary').click();
  const pairs = command
    .locator('.in-place-param-segments')
    .filter({ has: page.locator(':scope > :nth-child(2):last-child') });
  await expect(pairs.first()).toBeVisible();
  expect(await pairs.count()).toBeGreaterThan(1);
  const splits: number[] = [];
  for (const pair of await pairs.all()) {
    splits.push((await box(pair.getByRole('radio').nth(1))).left);
  }
  for (const split of splits) near(split, splits[0]!);
  const grid = command.locator('.in-place-params-grid.is-compact').first();
  const values = grid.locator(':scope > .in-place-param-value');
  await expect(values).toHaveCount(2);
  const [row, first, last] = await Promise.all([
    box(grid),
    box(values.first()),
    box(values.last())
  ]);
  near(first.left, row.left);
  near(last.right, row.right);
  near(first.width, last.width);
});

test('a circle’s centre keeps X and Y side by side on one surface', async ({
  page
}) => {
  await open(page, 'Circle card');
  await page.keyboard.press('s');
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(page.getByRole('toolbar', { name: 'Sketch tools' })).toBeVisible(
    READY
  );
  await waitForStillViewport(page);
  const stage = await box(page.locator('.viewer-host canvas'));
  const at = (x: number, y: number) =>
    [stage.left + stage.width * x, stage.top + stage.height * y] as const;
  await page.keyboard.press('c');
  // Off the axes, which a click on the rim would pick instead.
  await page.mouse.click(...at(0.45, 0.42));
  await page.mouse.click(...at(0.48, 0.42));
  await expect(
    page
      .getByRole('toolbar', { name: 'Sketch tools' })
      .getByRole('button', { name: 'Extrude' })
  ).toBeEnabled(READY);
  await page.keyboard.press('v');
  await page.mouse.click(...at(0.48, 0.42));
  const card = page.getByRole('form', { name: 'Edit circle' });
  await expect(card).toBeVisible(READY);
  const [radius, x, y] = await Promise.all(
    ['Radius', 'Center X', 'Center Y'].map((name) =>
      box(card.getByRole('textbox', { name, exact: true }))
    )
  );
  // Radius and Center X shared the first row; Center Y stood alone.
  near(x!.top, y!.top);
  near(radius!.left, x!.left);
  near(radius!.right, y!.right);
  // The editor is the flyout's surface, not a second card inside it.
  await expect(card).toHaveCSS('border-top-width', '0px');
});

test('the scale rule keeps the corner under a short assembly sidebar', async ({
  page
}) => {
  await open(page, 'Assembly corner');
  await createPrimitiveInPlace(page, 'box');
  const rule = page.getByTestId('viewport-scale-indicator');
  const build = await box(rule);
  await page.getByRole('button', { name: 'Assemble', exact: true }).click();
  const sidebar = page.locator('.assembly-panel-float > .assembly-panel');
  // The sidebar's code arrives with the mode, so both settle before a read.
  await expect
    .poll(async () => {
      const [panel, ruler] = await Promise.all([
        sidebar.boundingBox(),
        rule.boundingBox()
      ]);
      if (!panel || !ruler) return null;
      return {
        short: panel.y + panel.height < 600,
        moved: Math.round(Math.abs(ruler.x - build.left))
      };
    }, READY)
    .toEqual({ short: true, moved: 0 });
});

test('an iPad’s one-row plane chooser shows its Cancel whole', async ({
  page
}) => {
  await page.addInitScript(() =>
    localStorage.setItem('openzcad.layout:v1', 'tablet')
  );
  await stubApi(page);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.goto('/');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible(READY);
  await waitForStillViewport(page);
  await page.keyboard.press('s');
  const chooser = page.locator('.compact-sheet.is-row .sketch-plane-prompt');
  await expect(chooser).toBeVisible(READY);
  const [row, cancel] = await Promise.all([
    box(chooser),
    box(chooser.getByRole('button', { name: 'Cancel sketch' }))
  ]);
  // The row scrolls sideways, so wider tiles cut the last button unseen.
  expect(cancel.right).toBeLessThanOrEqual(row.right);
});
