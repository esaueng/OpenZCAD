import { expect, test } from './openzcad-fixtures';
import {
  importProject,
  openDraw,
  rowDrawingsDocument,
  withPinnedSheet
} from './row-drawings-fixtures';

const BUILT = { timeout: 60_000 };

test(
  'a drawing view on another row draws and weighs that row’s own build',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importProject(page, rowDrawingsDocument());
    const { canvas, panel } = await openDraw(page, true);
    const front = canvas.locator('[data-view="front"]');
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
    await canvas.getByRole('button', { name: 'Front view' }).click();

    // Pitch: drawn from its own build, its pattern solved again, and
    // weighed from that build: Copy's centre is at x = 70, not Small's 58.
    await panel.getByLabel('Configuration').selectOption({ label: 'Pitch' });
    const pitch = panel.getByRole('group', {
      name: 'Mass properties · Pitch'
    });
    await expect(pitch.getByText('volume')).toHaveCount(2, BUILT);
    // Copy: π · 1² · 5 about x = 70; Boss: π · 2² · 5 about x = 30.
    await expect(pitch).toContainText(/volume15\.7\d* mm³center of mass70, /);
    await expect(pitch).toContainText(/volume62\.8\d* mm³center of mass30, /);
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);

    // Back on the model's row: no row readout, and the view draws again.
    await panel.getByLabel('Configuration').selectOption({ index: 0 });
    await expect(
      panel.getByRole('group', { name: /^Mass properties/ })
    ).toHaveCount(0);
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
    expect(errors).toEqual([]);
  }
);

test(
  'a drawing view on a failed row draws nothing, and its readout shows no numbers',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Saved while its Front view drew Large, whose sketch cannot be solved.
    await importProject(
      page,
      await withPinnedSheet(rowDrawingsDocument(), 'row_large')
    );
    const { drawings, canvas, panel } = await openDraw(page, false);
    const reason = "Failed — Large: sketch Distance can't be solved —";
    const front = canvas.locator('[data-view="front"]');
    // The view says why, in the configuration table's words, and draws
    // nothing: never the model's own Small boss in Large's place.
    // Labelled short, so it never runs off the paper; the reason is the
    // view's tooltip. Outlined only, with no tint.
    await expect(front.locator('.drawing-view-label')).toHaveText(
      'Front · Large — Not built',
      BUILT
    );
    await expect(front.locator('title')).toContainText(
      `Front · Large — ${reason}`
    );
    await expect(front).toHaveClass(/is-placeholder/);
    await expect(front.locator('.drawing-view-outline')).toHaveCSS(
      'fill',
      'none'
    );
    await expect(front.locator('polyline')).toHaveCount(0);
    // The Top view, projected from it, follows it; the isometric view,
    // on the model's own row, draws the model as ever.
    await expect(canvas.locator('[data-view="top"]')).toHaveClass(
      /is-placeholder/
    );
    await expect(
      canvas.locator('[data-view="iso"]:not(.is-placeholder)')
    ).toHaveCount(1, BUILT);
    // The sheet names the row once, in the same words.
    await expect(
      drawings.getByText(
        /^The configuration “Large” cannot be built, so this sheet would not show it: sketch Distance can't be solved — /
      )
    ).toBeVisible();
    await expect(
      drawings.getByRole('button', { name: 'Export SVG' })
    ).toBeDisabled();

    // Its mass readout says the same, with no number.
    await canvas.getByRole('button', { name: 'Front · Large view' }).click();
    const large = panel.getByRole('group', {
      name: 'Mass properties · Large'
    });
    await expect(large.getByRole('alert')).toContainText(reason, BUILT);
    await expect(large.getByRole('alert')).toContainText('No mass properties.');
    await expect(large.getByText('volume')).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
