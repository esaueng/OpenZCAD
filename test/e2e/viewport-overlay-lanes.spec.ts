import { expect, test, type Page } from '@playwright/test';
import {
  createProject,
  seedDismissedWorkspaceTour,
  stubApi,
  MODEL_ONLY
} from './openzcad-fixtures';

/*
  The workspace column floats over the viewport's left edge rather than
  claiming a grid track, so every overlay drawn on the canvas has to start
  from `--column-w`. Three of them had been positioned against the window
  instead, and each regression is invisible to a type or unit test: the
  offsets are correct CSS that lands in the wrong place.
*/

/** Left edge of the floating column, which every canvas overlay must clear. */
async function columnRight(page: Page) {
  const column = page.locator('.workspace-column');
  await expect(column).toBeVisible();
  const box = await column.boundingBox();
  expect(box).not.toBeNull();
  return box!.x + box!.width;
}

for (const width of [1440, 1024]) {
  test(`first-run tour card clears the workspace column at ${width}px`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page, { workspaceTour: true });
    await createProject(page, 'Tour lane');

    const tour = page.locator('.workspace-tour');
    await expect(tour).toBeVisible();
    const box = await tour.boundingBox();
    expect(box).not.toBeNull();
    // The whole card, not merely its right half: a partial overlap clipped
    // the heading's first word ("Create your first feature" read as "our
    // first feature").
    expect(box!.x).toBeGreaterThanOrEqual(await columnRight(page));
    // And it still fits on screen once it has been pushed clear.
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await expect(tour).toContainText('Create your first feature');

    // Clearing the column sideways is only half of it. The card outranks the
    // stage chrome (--z-inspector-float over --z-viewer-overlay), so any
    // overlap silently eats buttons: in the old bottom dock it covered four of
    // ten, including the projection toggle cloud-sync.spec.ts clicks. The
    // chrome now lives in the instrument rail, the readout and the search bar.
    const obscured = await page.evaluate(() =>
      [
        ...document.querySelectorAll(
          '.instrument-rail button, .viewport-readout button, .command-bar'
        )
      ]
        .filter((button) => {
          const r = button.getBoundingClientRect();
          const top = document.elementFromPoint(
            r.x + r.width / 2,
            r.y + r.height / 2
          );
          return !!top && top !== button && !button.contains(top);
        })
        .map((button) => button.getAttribute('aria-label') ?? '')
    );
    expect(obscured).toEqual([]);

    // Nor the notice lane above the search bar. The card sat in the lane's
    // bottom-left corner, so the status toast ("Created Tour lane.") and the
    // selection chip it asks for in step 2 ran under it at 1024px.
    //
    // Measure the lane's status row, not the message in it. Every status the
    // toast shows is drawn inside that row, which is laid out whether or not
    // a message is up. The creation message itself is an 8 s transient whose
    // clock runs while the geometry worker's own status covers it: on a cold
    // CI runner the worker took longer than that to start, and the message
    // had already expired, blank, by the time the tour was measured.
    const row = page.locator('.workspace-toast');
    const statusBox = await row.boundingBox();
    const card = (await tour.boundingBox())!;
    expect(statusBox).not.toBeNull();
    expect(statusBox!.width).toBeGreaterThan(0);
    expect(statusBox!.height).toBeGreaterThan(0);
    const overlaps =
      statusBox!.x < card.x + card.width &&
      card.x < statusBox!.x + statusBox!.width &&
      statusBox!.y < card.y + card.height &&
      card.y < statusBox!.y + statusBox!.height;
    expect(overlaps).toBe(false);

    // And the lane stays on the search bar's centre line. Wide viewports
    // used to start the notice rows after the card, so with the guide up
    // every toast sat off to the right of the bar it reports over.
    const bar = (await page.locator('.command-bar').boundingBox())!;
    expect(
      Math.abs(
        statusBox!.x + statusBox!.width / 2 - (bar.x + bar.width / 2)
      )
    ).toBeLessThanOrEqual(2);
  });
}

test('search bar and toast clear the column at phone width', async ({
  page
}) => {
  // 390px sits inside the <=520px branch, where the bottom lanes run from the
  // column to the window's right edge, clear of the scale bar in the corner.
  await page.setViewportSize({ width: 390, height: 844 });
  await stubApi(page);
  await seedDismissedWorkspaceTour(page);
  await createProject(page, 'Phone dock');

  await columnRight(page);
  const columnBox = (await page.locator('.workspace-column').boundingBox())!;
  const clearsColumn = (bounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) =>
    bounds.x >= columnBox.x + columnBox.width ||
    bounds.y >= columnBox.y + columnBox.height;

  const bar = page.locator('.command-bar');
  await expect(bar).toBeVisible();
  const barBox = await bar.boundingBox();
  expect(barBox).not.toBeNull();
  // Portrait phones place the search row below the rail, using the width
  // it leaves vertically rather than reserving an empty strip beside it.
  expect(clearsColumn(barBox!)).toBe(true);
  expect(barBox!.x + barBox!.width).toBeLessThanOrEqual(390);

  const toast = page.locator('.workspace-toast');
  const toastBox = await toast.boundingBox();
  expect(toastBox).not.toBeNull();
  expect(clearsColumn(toastBox!)).toBe(true);

  // Outside a sketch the readout has nothing to say and does not draw; the
  // ruler stands in the bottom-left corner, beside the search row.
  const readout = page.locator('.viewport-readout');
  await expect(readout).toBeHidden();
  const ruler = page.getByTestId('viewport-scale-indicator');
  await expect(ruler).toBeVisible();
  const rulerBox = (await ruler.boundingBox())!;
  expect(
    rulerBox.x + rulerBox.width <= barBox!.x ||
      rulerBox.y + rulerBox.height <= barBox!.y
  ).toBe(true);
  const covered = await readout.evaluate((el) =>
    [...el.querySelectorAll('button')]
      .filter((button) => {
        const r = button.getBoundingClientRect();
        const top = document.elementFromPoint(
          r.x + r.width / 2,
          r.y + r.height / 2
        );
        return !!top && top !== button && !button.contains(top);
      })
      .map((button) => button.getAttribute('aria-label') ?? '')
  );
  expect(covered).toEqual([]);
});

// The sketch readout stands at the head of the right-hand rails, snap over
// grid, each led by its glyph: over both rails where one column of
// instruments fits under it, over the relations alone at 960px and narrower. It no longer
// takes the bottom-left corner, so the search lane keeps its width, and
// below 664px the bar drops its ⌘K glyph as on a phone.
for (const { width, above, minLane, phoneBar } of [
  { width: 1440, above: true, minLane: 520, phoneBar: false },
  { width: 1024, above: true, minLane: 520, phoneBar: false },
  { width: 600, above: false, minLane: 320, phoneBar: true }
]) {
  test(`sketch readout stands at the head of the rails at ${width}px`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Readout row');
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await page.getByRole('button', { name: 'Top (XY)' }).click();
    await expect(page.locator('.sketch-rail')).toBeVisible();

    const readout = page.locator('.viewport-readout');
    const grid = readout.locator('.viewport-dock-grid');
    await expect(grid).toBeVisible();
    await expect(grid).toHaveText(/^Grid \S+ mm$/);

    const icons = readout.locator('.viewport-readout-icon');
    await expect(icons).toHaveCount(2);
    for (const icon of await icons.all()) {
      await expect(icon).toBeVisible();
    }
    // Hidden words stay in the accessibility tree: 1px and clipped, never
    // display: none.
    const snapWord = readout.locator(
      '.viewport-dock-snap .viewport-readout-word'
    );
    const wordWidth = await snapWord.evaluate(
      (el) => el.getBoundingClientRect().width
    );
    expect(wordWidth).toBeLessThanOrEqual(1);

    // Snap stands over grid, both inside the island.
    const segments = await readout.evaluate((el) =>
      [...el.querySelectorAll('.viewport-dock-snap, .viewport-dock-grid')].map(
        (segment) => {
          const { top, left, right } = segment.getBoundingClientRect();
          return { top, left, right };
        }
      )
    );
    expect(segments).toHaveLength(2);
    expect(segments[1]!.top).toBeGreaterThan(segments[0]!.top + 20);
    expect(Math.abs(segments[1]!.left - segments[0]!.left)).toBeLessThan(1);

    // Under the top islands, and clear of both rails it stands by.
    const readoutBox = await readout.boundingBox();
    const topbarBox = await page.locator('.topbar').boundingBox();
    const railBox = await page
      .locator('.instrument-rail > .viewer-rail')
      .first()
      .boundingBox();
    const relationsBox = await page.locator('.sketch-relations').boundingBox();
    const barBox = await page.locator('.command-bar').boundingBox();
    expect(readoutBox).not.toBeNull();
    expect(topbarBox).not.toBeNull();
    expect(railBox).not.toBeNull();
    expect(relationsBox).not.toBeNull();
    expect(barBox).not.toBeNull();
    expect(readoutBox!.y).toBeGreaterThanOrEqual(
      topbarBox!.y + topbarBox!.height
    );
    for (const segment of segments) {
      expect(segment.right).toBeLessThanOrEqual(
        readoutBox!.x + readoutBox!.width
      );
    }
    const bottom = readoutBox!.y + readoutBox!.height;
    expect(bottom).toBeLessThanOrEqual(relationsBox!.y);
    if (above) {
      expect(bottom).toBeLessThanOrEqual(railBox!.y);
      expect(
        Math.abs(
          readoutBox!.x + readoutBox!.width - (railBox!.x + railBox!.width)
        )
      ).toBeLessThan(2);
    } else {
      // Over the relations alone, beside the instruments.
      expect(readoutBox!.x + readoutBox!.width).toBeLessThanOrEqual(railBox!.x);
    }
    const laneBox = await page.locator('.command-bar-lane').boundingBox();
    expect(laneBox).not.toBeNull();
    expect(laneBox!.width).toBeGreaterThanOrEqual(minLane);
    // The ruler never sits under the search row.
    const ruler = page.locator('.viewport-scale-indicator');
    if (await ruler.isVisible()) {
      const rulerBox = await ruler.boundingBox();
      expect(rulerBox).not.toBeNull();
      const overlaps =
        rulerBox!.x < barBox!.x + barBox!.width &&
        barBox!.x < rulerBox!.x + rulerBox!.width &&
        rulerBox!.y < barBox!.y + barBox!.height &&
        barBox!.y < rulerBox!.y + rulerBox!.height;
      expect(overlaps).toBe(false);
    }
    const searchKey = page.locator('.command-bar > kbd');
    await (phoneBar
      ? expect(searchKey).toBeHidden()
      : expect(searchKey).toBeVisible());
  });
}

// The prompt line is a share of the window, 38vw between 520px and 760px,
// not the fixed 520px that read as a sliver on a wide monitor. From 1600px
// it also stands taller with larger type, and the hint reads inside it; every lane offset reads the bar's height, so the stack
// follows it. The bar is centred between the docks (here one right column,
// which runs the window's full height), and where they leave little room it
// gives way before anything else: it shrinks (to 292px at 1024px, dropping
// its ⌘K badge under 360px) rather than run under the cube and the ruler
// standing on it, and only from 1011px down, where the cube steps up above
// the search row, does the bar have the lane again (to the dock's edge).
for (const { width, bar, height, type, key } of [
  { width: 900, bar: 474, height: 34, type: '14px', key: true },
  { width: 1024, bar: 292, height: 34, type: '14px', key: false },
  { width: 1280, bar: 520, height: 34, type: '14px', key: true },
  { width: 1920, bar: 730, height: 38, type: '15px', key: true },
  { width: 2560, bar: 760, height: 38, type: '15px', key: true }
]) {
  test(`search bar scales with the window at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page);
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Bar width');

    const searchBar = page.locator('.command-bar');
    await expect(searchBar).toBeVisible();
    // Idle with nothing to say, it rests folded to 360px (or the full
    // measure, where that is less); focus gives it the full measure below.
    await expect(page.locator('.command-bar-lane')).toHaveClass(
      /\bis-resting\b/
    );
    await expect
      .poll(async () => Math.round((await searchBar.boundingBox())!.width))
      .toBe(Math.min(bar, 360));
    const barBox = await searchBar.boundingBox();
    expect(barBox).not.toBeNull();
    expect(Math.round(barBox!.height)).toBe(height);
    await expect(page.locator('.command-bar-input')).toHaveCSS(
      'font-size',
      type
    );

    // Centred on the lane, whatever its width.
    const laneBox = await page.locator('.command-bar-lane').boundingBox();
    expect(laneBox).not.toBeNull();
    const barMid = barBox!.x + barBox!.width / 2;
    const laneMid = laneBox!.x + laneBox!.width / 2;
    expect(Math.abs(barMid - laneMid)).toBeLessThan(1);

    // The guidance reads inside the idle bar, on its line; the status toast
    // that takes its place while a message is live stands above the bar and
    // keeps to its column.
    const row = page
      .locator(
        '.workspace-hint, .workspace-toast:not(.hidden) .workspace-toast-body'
      )
      .first();
    await expect(row).toBeVisible();
    const rowBox = await row.boundingBox();
    expect(rowBox).not.toBeNull();
    expect(rowBox!.width).toBeLessThanOrEqual(Math.max(bar + 40, 440));
    if (await row.evaluate((el) => el.classList.contains('workspace-hint'))) {
      expect(Math.abs(rowBox!.y - barBox!.y)).toBeLessThan(2);
      expect(rowBox!.x).toBeGreaterThanOrEqual(barBox!.x - 1);
      expect(rowBox!.x + rowBox!.width).toBeLessThanOrEqual(
        barBox!.x + barBox!.width + 1
      );
    } else {
      expect(rowBox!.y + rowBox!.height).toBeLessThanOrEqual(barBox!.y);
    }

    const searchKey = page.locator('.command-bar > kbd');
    await (key
      ? expect(searchKey).toBeVisible()
      : expect(searchKey).toBeHidden());

    // The ruler is never under the bar: the bar narrows for it first, and
    // the ruler moves only once the bar has nothing left to give.
    const ruler = page.getByTestId('viewport-scale-indicator');
    await expect(ruler).toBeVisible();
    const rulerBox = await ruler.boundingBox();
    expect(rulerBox).not.toBeNull();
    const overlaps =
      rulerBox!.x < barBox!.x + barBox!.width &&
      barBox!.x < rulerBox!.x + rulerBox!.width &&
      rulerBox!.y < barBox!.y + barBox!.height &&
      barBox!.y < rulerBox!.y + rulerBox!.height;
    expect(overlaps).toBe(false);

    // Focused, it takes the full measure, still centred and still clear of
    // the ruler.
    await page.locator('.command-bar-input').focus();
    await expect
      .poll(async () => Math.round((await searchBar.boundingBox())!.width))
      .toBe(bar);
    const openBox = (await searchBar.boundingBox())!;
    expect(
      Math.abs(
        openBox.x + openBox.width / 2 - (laneBox!.x + laneBox!.width / 2)
      )
    ).toBeLessThan(1);
    const openRuler = (await ruler.boundingBox())!;
    expect(
      openRuler.x < openBox.x + openBox.width &&
        openBox.x < openRuler.x + openRuler.width &&
        openRuler.y < openBox.y + openBox.height &&
        openBox.y < openRuler.y + openRuler.height
    ).toBe(false);
  });
}
