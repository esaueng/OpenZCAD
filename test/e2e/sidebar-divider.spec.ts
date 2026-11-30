import { expect, test } from '@playwright/test';
import {
  createProject,
  seedDismissedWorkspaceTour,
  stubApi
} from './openzcad-fixtures';

// The quiet stage: the top bar is three islands floating over the viewport,
// and the column is an island of its own — the verb rail, centred on the
// stage under them — not a panel sharing the bar's divider.
const ISLAND_GAP = 10;

for (const width of [1440, 390]) {
  test(`the column floats as an island under the top islands at ${width}px`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page);
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Divider check');

    const column = page.locator('.workspace-column');
    await expect(column).toBeVisible();
    await expect(column).toHaveCSS('border-top-width', '1px');
    await expect(column).toHaveCSS('border-top-right-radius', '12px');
    // The bar draws no divider of its own; its islands carry the frames.
    await expect(page.locator('.topbar')).toHaveCSS(
      'border-bottom-width',
      '0px'
    );
    const topbarBounds = await page.locator('.topbar').boundingBox();
    // In Build the column is the verb rail, and both rails stand at the
    // middle of the stage under the top islands rather than hanging from
    // them: their centres share the stage's centre line, clear of the bar.
    const stageTop = topbarBounds!.y + topbarBounds!.height + ISLAND_GAP;
    const stageMiddle = stageTop + (900 - stageTop - ISLAND_GAP) / 2;
    const rulerReserve = await page
      .locator('.workspace')
      .evaluate((element) => {
        // Custom properties preserve calc(...) text. Let layout resolve the
        // actual length instead of parsing that expression as a number.
        const probe = document.createElement('div');
        probe.style.cssText =
          'position:absolute;visibility:hidden;pointer-events:none;width:0;height:var(--scale-rule-reserve)';
        element.appendChild(probe);
        try {
          return probe.getBoundingClientRect().height;
        } finally {
          probe.remove();
        }
      });
    const columnBandBottom = 900 - ISLAND_GAP * 2 - rulerReserve;
    // The rail's entry slides it in over 200ms; measure once it has landed.
    // A taller rail lifts just enough to clear the bottom-left scale ruler.
    await expect
      .poll(async () => {
        const bounds = await column.boundingBox();
        const centre = Math.min(
          stageMiddle,
          columnBandBottom - bounds!.height / 2
        );
        return bounds!.y + bounds!.height / 2 - centre;
      })
      .toBeCloseTo(0, 0);
    const columnBounds = await column.boundingBox();
    expect(columnBounds!.y).toBeGreaterThanOrEqual(stageTop - 0.5);
    // The instrument rail rises into place too; within 2px once it has,
    // since the translate lands on a half pixel for an odd height. It stands
    // centred while it fits above the bottom-right corner — the right lane
    // beside it ends there — and past that it lifts just enough for its
    // foot to stand on the lane's: with Revisions and Diagnostics it is
    // 522px tall, which at a phone width reached the view cube.
    const rail = page.locator('.instrument-rail');
    const band = await page.locator('.stage-right').boundingBox();
    const corner = await page.locator('.viewer-rail-stack').boundingBox();
    // Phone inspection panels occupy a separate bottom sheet. The cube's
    // 4px inset still leaves the rail an island gap above its corner band.
    const bandBottom = Math.min(
      band!.y + band!.height,
      corner!.y - ISLAND_GAP - 4
    );
    await expect
      .poll(async () => {
        const bounds = await rail.boundingBox();
        const centre = Math.min(stageMiddle, bandBottom - bounds!.height / 2);
        return Math.abs(bounds!.y + bounds!.height / 2 - centre);
      })
      .toBeLessThanOrEqual(2);
    const cube = await page
      .getByRole('group', { name: 'View orientation' })
      .boundingBox();
    const railBounds = await rail.boundingBox();
    expect(railBounds!.y + railBounds!.height).toBeLessThanOrEqual(
      cube!.y - ISLAND_GAP
    );
    if (width === 1440) {
      // A wide stage has the room: centred, as the verb rail is.
      expect(
        Math.abs(railBounds!.y + railBounds!.height / 2 - stageMiddle)
      ).toBeLessThanOrEqual(2);
    }
    await expect
      .poll(async () => (await column.boundingBox())!.x)
      .toBeCloseTo(ISLAND_GAP, 1);
    // Search lives in the bar at the foot of the stage now: a slash lists
    // the commands on it.
    await page.locator('.command-bar').click();
    const search = page.getByRole('combobox', { name: 'Search commands' });
    await expect(search).toBeFocused();
    await search.fill('/');
    await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('listbox', { name: 'Commands' })).toBeHidden();
    if (process.env.DIVIDER_SCREENSHOT_DIR) {
      await page.screenshot({
        path: `${process.env.DIVIDER_SCREENSHOT_DIR}/column-island-${width}.png`
      });
    }
  });
}
