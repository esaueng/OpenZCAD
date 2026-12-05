import type { Locator } from '@playwright/test';
import { readDrawingPdf } from '../helpers/drawing-pdf';
import {
  createPrimitiveInPlace,
  expect,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * D01 custom view angles (schema v171): a drawing view made from the 3D
 * camera and one from typed angles, turned, undone, reloaded and exported.
 */
test(
  'adds custom views from the 3D camera and typed angles, then exports them',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Custom views');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '30', depth: '20', height: '10' }
    });
    // Look straight down in 3D: the camera view should draw as the top.
    await page
      .getByRole('button', { name: 'Standard views', exact: true })
      .click();
    await page
      .getByRole('group', { name: 'Standard views', exact: true })
      .getByRole('button', { name: /^Top view/ })
      .click();
    await waitForStillViewport(page);
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'Draw', exact: true })
      .click();

    const drawings = page.getByRole('region', { name: 'Drawings' });
    const panel = drawings.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const canvas = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
    await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
    const exportPdf = drawings.getByRole('button', {
      name: 'Export PDF',
      exact: true
    });
    await expect(exportPdf).toBeEnabled({ timeout: 30_000 });
    // The hit box pads 3 mm each side around the drawn span.
    const size = (view: Locator) => async () => {
      const hit = view.locator('.drawing-view-hit');
      return [
        Number(await hit.getAttribute('width')) - 6,
        Number(await hit.getAttribute('height')) - 6
      ].map((value) => Math.round(value * 10) / 10);
    };
    const top = await size(canvas.locator('[data-view="top"]'))();
    const front = await size(canvas.locator('[data-view="front"]'))();
    expect(top).not.toEqual(front);

    // From the camera: looks the way the 3D view does, straight down.
    const newView = panel.getByRole('combobox', {
      name: 'New view',
      exact: true
    });
    await newView.selectOption('Custom: current 3D view');
    await panel.getByRole('button', { name: 'Add view', exact: true }).click();
    const custom = canvas.locator('[data-view="custom"]');
    await expect(custom).toHaveCount(1);
    await expect(custom.locator('.drawing-view-label')).toHaveText('Custom');
    await expect(custom).not.toHaveClass(/is-placeholder/, {
      timeout: 30_000
    });
    await expect.poll(size(custom)).toEqual(top);
    // The viewport's Top view stops just short of the pole; the view keeps
    // the camera's direction exactly as it was.
    await expect
      .poll(async () =>
        Number(await panel.getByLabel('Elevation (°)').inputValue())
      )
      .toBeGreaterThan(89.9);

    // Turned by typed angles on the selected view: level, it is the front.
    await panel.getByLabel('Elevation (°)').fill('0');
    await panel.getByLabel('Elevation (°)').press('Enter');
    await expect.poll(size(custom)).toEqual(front);
    await canvas.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(size(custom)).toEqual(top);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(size(custom)).toEqual(front);

    // From typed angles: a second custom view, pictorial.
    await page.keyboard.press('Escape');
    await newView.selectOption('Custom: typed angles');
    await panel.getByLabel('Azimuth (°)').fill('30');
    await panel.getByLabel('Elevation (°)').fill('20');
    await panel.getByRole('button', { name: 'Add view', exact: true }).click();
    await expect(custom).toHaveCount(2);
    const pictorial = custom.nth(1);
    await expect(pictorial).not.toHaveClass(/is-placeholder/, {
      timeout: 30_000
    });
    // 30 cos 30° + 20 sin 30° across, at the sheet's scale (the top view
    // spans the box's 30 there).
    const paperPerMm = top[0]! / 30;
    await expect
      .poll(async () => (await size(pictorial)())[0]! / paperPerMm)
      .toBeCloseTo(30 * Math.cos(Math.PI / 6) + 20 * Math.sin(Math.PI / 6), 1);
    await expect(panel.getByLabel('Azimuth (°)')).toHaveValue('30');

    // Kept through a reload.
    await expect(page.locator('.save-state')).toHaveClass(
      /is-(synced|local)\b/
    );
    await page.reload();
    await expect(custom).toHaveCount(2, { timeout: 30_000 });
    await expect.poll(size(custom.first())).toEqual(front);

    // Exported as one vector page carrying both custom views' edges.
    await expect(exportPdf).toBeEnabled({ timeout: 30_000 });
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await exportPdf.click();
    const download = await downloadPromise;
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk as Buffer);
    const pages = readDrawingPdf(Buffer.concat(chunks));
    expect(pages).toHaveLength(1);
    expect(pages[0]!.contents).toMatch(/ m [\d.]+ [\d.]+ l /);
  }
);
