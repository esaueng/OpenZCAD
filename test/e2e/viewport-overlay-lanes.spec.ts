import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  addAssemblyComponents,
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { newCompactProject, preferCompact } from './compactHelpers';
import {
  createPrimitiveInPlace,
  createProject,
  deleteFeatureFromHistory,
  expectBodyCount,
  revealModelPanel,
  seedDismissedWorkspaceTour,
  stubApi,
  waitForSurfacesToSettle,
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

/** The horizontal centre of a box. */
const centreX = (box: { x: number; width: number }) => box.x + box.width / 2;

/** Whether two boxes share any area. */
function overlap(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number }
) {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Whether a press at the control's centre reaches the control itself. */
function reachable(control: Locator) {
  return control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2
    );
    return hit !== null && element.contains(hit);
  });
}

/**
 * Every notice row that is up stands centred on the search bar, and clear
 * of the guide's card. The card used to push the rows' start past itself
 * at wide stages, which put every notice ~154 px right of the bar at
 * 1440 × 900 (owner review).
 */
async function expectNoticesCentredClearOf(page: Page, tour: Locator) {
  const bar = (await page.locator('.command-bar').boundingBox())!;
  const card = (await tour.boundingBox())!;
  const rows = page.locator(
    '.workspace-toast, .toast:not(.closing), .activity-pill'
  );
  let measured = 0;
  for (const row of await rows.all()) {
    const box = await row.boundingBox();
    if (!box || box.width === 0 || box.height === 0) continue;
    measured += 1;
    expect(Math.abs(centreX(box) - centreX(bar))).toBeLessThanOrEqual(2);
    expect(overlap(box, card)).toBe(false);
  }
  expect(measured).toBeGreaterThan(0);
}

for (const width of [1440, 1024]) {
  test(`first-run tour card clears the workspace column at ${width}px`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page, { workspaceTour: true });
    await createProject(page, 'Tour lane');

    // The guide waits for the first shape (the empty stage invites it).
    const tour = page.locator('.workspace-tour');
    await expect(tour).toHaveCount(0);
    await createPrimitiveInPlace(page, 'box');
    await expect(tour).toBeVisible();
    const box = await tour.boundingBox();
    expect(box).not.toBeNull();
    // The whole card, not merely its right half: a partial overlap clipped
    // the heading's first word.
    expect(box!.x).toBeGreaterThanOrEqual(await columnRight(page));
    // And it still fits on screen once it has been pushed clear.
    expect(box!.x + box!.width).toBeLessThanOrEqual(width);
    await expect(tour).toContainText('Select to edit');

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

    // Clear, and centred on the search bar: the status row and the Undo
    // toast both keep the bar's centre line with the guide up.
    await expectNoticesCentredClearOf(page, tour);
  });
}

// The guide comes back when an import ends, and an error pill that wraps
// is taller than the stack the card's lift was sized for. A Box started
// with the pill up raises the notices onto its bar: the card rises with
// them, above the pill, and the pill keeps the bar's centre (review on
// #2602, 1240 × 740 with the right column docked).
test('the guide stands above a failed import’s pill, with and without a Box bar', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1240, height: 740 });
  await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
  await createProject(page, 'Tour import pill');
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  const tour = page.locator('.workspace-tour');
  await expect(tour).toBeVisible();
  await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
    name: 'unsupported.FCStd',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('unsupported archive')
  });
  const pill = page.locator('.activity-pill');
  await expect(pill).toContainText('Not imported');
  await expect(tour).toBeVisible();
  await expectNoticesCentredClearOf(page, tour);
  await expect
    .poll(() => reachable(pill.getByRole('button').first()))
    .toBe(true);

  await page.keyboard.press('b');
  const bar = page.getByRole('group', { name: 'Box command' });
  await expect(bar).toBeVisible();
  await expect(pill).toBeVisible();
  await expectNoticesCentredClearOf(page, tour);
  const card = (await tour.boundingBox())!;
  expect(overlap(card, (await bar.boundingBox())!)).toBe(false);
  await test.info().attach('guide-over-import-pill-and-box-bar', {
    body: await page.screenshot(),
    contentType: 'image/png'
  });
});

// The empty stage's invitation is the guide's first step, so the two never
// share the stage: at 1280 × 740 with the right column docked a lifted
// card stood over the invitation's Box (review on #2602). Asked for by
// hand there, the guide waits for the shape too.
test('the guide never covers the empty stage’s invitation', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 740 });
  await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
  await createProject(page, 'Tour invitation');
  const invitation = page.locator('.stage-empty');
  await expect(invitation).toBeVisible();
  const tour = page.locator('.workspace-tour');
  await expect(tour).toHaveCount(0);
  await page.keyboard.press('?');
  await page.getByRole('button', { name: 'Open modeling guide' }).click();
  await expect(tour).toHaveCount(0);
  for (const name of [
    'Start with a box',
    'Start a sketch',
    'Import CAD files to start from'
  ]) {
    await expect
      .poll(() => reachable(invitation.getByRole('button', { name })))
      .toBe(true);
  }
});

// The Tools drawer opens beside the rail, over the card's corner: at
// 1280 × 550 the two-column drawer covered the lifted card's Next (review
// on #2602). The card moves past the drawer, and the notices stay centred.
test('the guide moves past the open Tools drawer in a short window', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 550 });
  await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
  await createProject(page, 'Tour drawer');
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  const tour = page.locator('.workspace-tour');
  await expect(tour).toBeVisible();
  await page.getByRole('button', { name: /^More tools/ }).click();
  const drawer = page.locator('.command-flyout');
  await expect(drawer).toHaveClass(/is-advanced/);
  await expect
    .poll(async () =>
      overlap((await tour.boundingBox())!, (await drawer.boundingBox())!)
    )
    .toBe(false);
  for (const control of [
    tour.getByRole('button', { name: 'Next' }),
    tour.getByRole('button', { name: 'Close modeling guide' })
  ]) {
    await expect.poll(() => reachable(control)).toBe(true);
  }
  expect(
    (await tour.boundingBox())!.x + (await tour.boundingBox())!.width
  ).toBeLessThanOrEqual(1280);
  await expectNoticesCentredClearOf(page, tour);
});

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
// In use, a bar that gave way takes the lane back, up to its usual 520px
// (492px of it at 1024px), over the cube until it closes: its list is as
// wide as the bar, and stood on a 292px one as a second, wider box.
for (const { width, bar, open = bar, height, type, key } of [
  { width: 900, bar: 474, height: 34, type: '14px', key: true },
  { width: 1024, bar: 292, open: 492, height: 34, type: '14px', key: false },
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
      .toBe(open);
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

    // Left, it rests where it did: what it stood over is clear again.
    await page.keyboard.press('Escape');
    await page.locator('.command-bar-input').blur();
    await expect
      .poll(async () => Math.round((await searchBar.boundingBox())!.width))
      .toBe(Math.min(bar, 360));
  });
}

// A 721 × 550 touch window keeps two-column rails, and the 400px drawer
// left the card no room beside it: pushed past the drawer, its 220px floor
// ran Close off the screen (review on #2605). With no room it keeps inside
// the instrument rail's lane, over the drawer's edge and above it.
test.describe('a short touch window with the Tools drawer open', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('the guide keeps Next and Close on screen beside or over the drawer at 721 × 550', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 721, height: 550 });
    await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
    await createProject(page, 'Tour drawer narrow');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    const tour = page.locator('.workspace-tour');
    await expect(tour).toBeVisible();
    await page
      .getByRole('button', { name: /^More tools/ })
      .first()
      .click();
    await expect(page.locator('.command-flyout')).toHaveClass(/is-advanced/);
    await expect
      .poll(async () => {
        const card = (await tour.boundingBox())!;
        const rail = (await page.locator('.instrument-rail').boundingBox())!;
        return card.x >= 0 && card.x + card.width <= rail.x + 0.5;
      })
      .toBe(true);
    for (const control of [
      tour.getByRole('button', { name: 'Next' }),
      tour.getByRole('button', { name: 'Close modeling guide' }),
      tour.getByRole('heading', { name: 'Select to edit' })
    ]) {
      await expect(control).toBeInViewport({ ratio: 1 });
      await expect.poll(() => reachable(control)).toBe(true);
    }
  });
});

// Every notice keeps the search bar's centre on a phone too: from the tool
// rail, the toast stood 22px left of the bar at 390 × 844, and 31px with
// the panels hidden (review and preview check on #2605).
test.describe('notices on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  const centredOnBar = async (page: Page, selector: string) => {
    const bar = (await page.locator('.command-bar').boundingBox())!;
    const row = page.locator(selector).first();
    await expect(row).toBeVisible();
    const box = (await row.boundingBox())!;
    expect(
      Math.abs(centreX(box) - centreX(bar)),
      `${selector} centred on the search bar`
    ).toBeLessThanOrEqual(2);
  };

  test('the status row and the Undo toast centre on the search bar at 390 × 844', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Phone notices');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await centredOnBar(page, '.workspace-toast');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 2);

    // A delete's Undo toast, History open in the lane.
    const history = page
      .getByRole('toolbar', { name: 'Model panels' })
      .getByRole('button', { name: 'History panel' });
    if ((await history.getAttribute('aria-pressed')) !== 'true') {
      await history.tap();
    }
    const row = page.locator('.feature-row').last();
    await row
      .getByRole('button', { name: /^More actions for / })
      .click({ force: true });
    await page.getByRole('menuitem', { name: /^Delete/ }).click();
    await expectBodyCount(page, 1);
    await centredOnBar(page, '.toast:not(.closing)');

    await page
      .locator('.toast:not(.closing)')
      .getByRole('button', { name: 'Dismiss' })
      .tap();
    await expect(page.locator('.toast')).toHaveCount(0);

    // With the panels hidden the row ends before the "Panels hidden" pill.
    // A span centred on the bar is too narrow there for the import card
    // (re-check on #2605), so the row keeps the lane the pill leaves.
    await page.keyboard.press('Control+\\');
    await expect(page.locator('.panels-hidden-pill')).toBeVisible();
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 2);
    const pill = (await page.locator('.panels-hidden-pill').boundingBox())!;
    const status = (await page.locator('.workspace-toast').boundingBox())!;
    expect(overlap(status, pill)).toBe(false);
    await expectWhole(page.locator('.workspace-toast'), 200);
  });

  /**
   * A notice row whole: at least `least` px wide, no line of it cut, and
   * every control in it taking its tap.
   */
  async function expectWhole(row: Locator, least: number) {
    await expect(row).toBeVisible();
    const box = (await row.boundingBox())!;
    expect(box.width, 'notice width').toBeGreaterThanOrEqual(least);
    expect(
      await row.evaluate((element) =>
        [element, ...element.querySelectorAll<HTMLElement>('*')]
          .filter(
            (child) =>
              getComputedStyle(child).overflowX !== 'visible' &&
              // A visually hidden summary is 1px by design.
              child.clientWidth > 1
          )
          .filter((child) => child.scrollWidth > child.clientWidth + 1)
          .map(
            (child) =>
              `${child.className}:${child.scrollWidth}/${child.clientWidth}:${getComputedStyle(child).overflowX}:${child.textContent?.slice(0, 40)}`
          )
          .join(' | ')
      ),
      'no notice text cut'
    ).toBe('');
    for (const control of await row.getByRole('button').all()) {
      if (!(await control.isVisible())) continue;
      await expect
        .poll(() => reachable(control), {
          message: `${await control.getAttribute('aria-label')} ${await control.textContent()} ${await control.evaluate(
            (e) => {
              const r = e.getBoundingClientRect();
              const h = document.elementFromPoint(
                r.x + r.width / 2,
                r.y + r.height / 2
              );
              return `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} hit=${h?.className}`;
            }
          )}`
        })
        .toBe(true);
    }
  }

  // The bar's centre lay near or past the space the pill leaves at these
  // sizes, and the span centred on it came to nothing: the status row 0px,
  // the import card and Undo squeezed past their own controls (re-check on
  // #2605). Each keeps the lane the pill leaves, whole.
  for (const [width, height] of [
    [390, 640],
    [320, 844]
  ] as const) {
    test(`with the panels hidden the notices stay whole at ${width} × ${height}`, async ({
      page
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width, height });
      await stubApi(page, { commandFoldClosed: true });
      await seedDismissedWorkspaceTour(page);
      await createProject(page, `Hidden notices ${width}`);
      await createPrimitiveInPlace(page, 'box');
      await createPrimitiveInPlace(page, 'box');
      await expectBodyCount(page, 2);
      // A delete's Undo, from History.
      const history = page
        .getByRole('toolbar', { name: 'Model panels' })
        .getByRole('button', { name: 'History panel' });
      if ((await history.getAttribute('aria-pressed')) !== 'true') {
        await history.tap();
      }
      await page
        .locator('.feature-row')
        .last()
        .getByRole('button', { name: /^More actions for / })
        .click({ force: true });
      await page.getByRole('menuitem', { name: /^Delete/ }).click();
      await expectBodyCount(page, 1);
      await page.keyboard.press('Control+\\');
      await expect(page.locator('.panels-hidden-pill')).toBeVisible();
      await expectWhole(page.locator('.toast:not(.closing)'), 110);
      // The status row, once the Undo toast it repeats has gone (while that
      // is up the settled status steps aside, unseen).
      await page
        .locator('.toast:not(.closing)')
        .getByRole('button', { name: 'Dismiss' })
        .tap();
      await expect(page.locator('.toast')).toHaveCount(0);
      await createPrimitiveInPlace(page, 'box');
      await expectBodyCount(page, 2);
      await expectWhole(page.locator('.workspace-toast'), 110);
      // The import card.
      await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
        name: 'x.FCStd',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('unsupported archive')
      });
      const card = page.locator('.activity-pill');
      await expect(card).toContainText('Not imported');
      await expectWhole(card, 110);
    });
  }

  // The preview check's own flow (re-check on #2605): beside the pill the
  // centred import card was 140px wide and 554px tall, its file name one
  // letter to a line over the model. On beta the card is 246 × 148.
  // A running import's card has its clock and Cancel beside the name: in
  // that lane they took the whole row, and the file name and the phase
  // stood 0px wide, even in the 246px card at 390 × 844 (re-check on #2605).
  // A long hyphenated name then broke at every hyphen and stood the card
  // 730px tall, and the taller card covered the orientation cube beside it
  // (re-check and preview check on #2605). The name keeps one line, the
  // card a sane height on screen, and the cube its taps.
  for (const [width, height] of [
    [390, 844],
    [390, 640],
    [320, 844]
  ] as const) {
    test(`a running import’s card stays readable beside the panels hidden pill at ${width} × ${height}`, async ({
      page
    }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width, height });
      await stubApi(page, { commandFoldClosed: true });
      await seedDismissedWorkspaceTour(page);
      await createProject(page, `Hidden import card ${width}`);
      await createPrimitiveInPlace(page, 'box');
      await expectBodyCount(page, 1);
      const history = page
        .getByRole('toolbar', { name: 'Model panels' })
        .getByRole('button', { name: 'History panel' });
      if ((await history.getAttribute('aria-pressed')) !== 'true') {
        await history.tap();
      }
      await page.keyboard.press('Control+\\');
      await expect(page.locator('.panels-hidden-pill')).toBeVisible();
      // Held open while it runs, the card is measured at its running size.
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(/remus_wasm_io_bg-[^/]*\.wasm$/, async (route) => {
        await held;
        await route.continue();
      });
      await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
        name: 'customer-order-1042-rev-c-left-hand-mounting-bracket-assembly-final-final.step',
        mimeType: 'application/step',
        buffer: readFileSync(
          fileURLToPath(
            new URL('../../samples/parametric-bracket.step', import.meta.url)
          )
        )
      });
      const card = page.locator('.activity-pill');
      await expect(card.locator('.activity-pill-time')).toBeVisible();
      await waitForSurfacesToSettle(page, ['.activity-pill']);
      const box = (await card.boundingBox())!;
      await test.info().attach(`running-import-${width}x${height}`, {
        body: await page.screenshot(),
        contentType: 'image/png'
      });
      if (width === 390 && height === 844) {
        // The preview check's own flow: on beta the card is 246 × 148.
        expect(box.width).toBeGreaterThanOrEqual(246);
        expect(box.height).toBeLessThanOrEqual(80);
      } else {
        // About 125px wide, its words stack: still a card, not a column.
        expect(box.height).toBeLessThanOrEqual(200);
      }
      // On screen, under the top bar, whatever the name.
      const top = (await page.locator('.topbar').boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(top.y + top.height);
      const pill = (await page.locator('.panels-hidden-pill').boundingBox())!;
      expect(overlap(box, pill)).toBe(false);
      // The words themselves, not the card: the name and the phase each
      // have room to read, and the clock and Cancel stay in the card.
      for (const part of ['.activity-pill-name', '.activity-pill-detail']) {
        const rendered = (await card.locator(part).boundingBox())!;
        expect(rendered.width, `${part} width`).toBeGreaterThanOrEqual(60);
        expect(rendered.x).toBeGreaterThanOrEqual(box.x - 0.5);
        expect(rendered.x + rendered.width).toBeLessThanOrEqual(
          box.x + box.width + 0.5
        );
      }
      // The phase is not cut: the one on screen, and every common phase
      // a run passes through, measured in the phase's own font against
      // its room (the clock beside it cut "Building geometry" at 390 ×
      // 844, re-check on #2605).
      const phase = card.locator('.activity-pill-detail');
      expect(
        await phase.evaluate((element) => element.scrollWidth),
        'phase not cut'
      ).toBeLessThanOrEqual(
        (await phase.evaluate((element) => element.clientWidth)) + 1
      );
      if (width === 390 && height === 844) {
        const cut = await phase.evaluate((element) => {
          const style = getComputedStyle(element);
          const context = document.createElement('canvas').getContext('2d')!;
          context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return [
            'Reading the file',
            'Building geometry',
            'Archiving a copy',
            'Saving to this device'
          ].filter(
            (words) => context.measureText(words).width > element.clientWidth
          );
        });
        expect(cut, 'common phases that would be cut').toEqual([]);
      }
      for (const part of ['.activity-pill-time', '.activity-pill-cancel']) {
        const rendered = (await card.locator(part).boundingBox())!;
        expect(rendered.width, `${part} width`).toBeGreaterThan(0);
        expect(rendered.x + rendered.width).toBeLessThanOrEqual(
          box.x + box.width + 0.5
        );
      }
      await expect
        .poll(() => reachable(card.getByRole('button', { name: 'Cancel' })))
        .toBe(true);
      if (height === 844) await expectCubeTakesItsTaps(page);
      release();
      await expectBodyCount(page, 2);
      // The finished card, still up for its moment, leaves the cube too,
      // and says how the run ended: its verb is drawn again, whole.
      if (height === 844 && (await card.isVisible())) {
        await expectCubeTakesItsTaps(page);
        await expectOutcomeVerb(card);
      }
    });
  }

  /** The ended card draws its outcome verb, uncut, before the name. */
  async function expectOutcomeVerb(card: Locator) {
    const verb = card.locator('.activity-pill-verb');
    await expect(verb).toHaveText(/^(Imported|Not imported|Import cancelled)/);
    const box = (await verb.boundingBox())!;
    expect(box.width, 'outcome verb width').toBeGreaterThan(30);
    expect(box.height, 'outcome verb height').toBeGreaterThan(8);
    expect(
      await verb.evaluate(
        (element) => element.scrollWidth <= element.clientWidth + 1
      ),
      'outcome verb not cut'
    ).toBe(true);
  }

  // A clean STEP import ends on a quiet card: with the glyph and the verb
  // both gone it said only the file's name and "1 body", nothing of having
  // been imported (re-check on #2605).
  test('a finished import’s card says Imported beside the panels hidden pill at 390 × 844', async ({
    page
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Hidden import done');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await page.keyboard.press('Control+\\');
    await expect(page.locator('.panels-hidden-pill')).toBeVisible();
    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: 'occt-box-20x16x12.step',
      mimeType: 'application/step',
      buffer: readFileSync(
        fileURLToPath(
          new URL('../fixtures/step/occt-box-20x16x12.step', import.meta.url)
        )
      )
    });
    const card = page.locator('.activity-pill:is(.ok, .warning)');
    await expect(card).toBeVisible();
    await expectOutcomeVerb(card);
    await expect(card.locator('.activity-pill-name')).toHaveText(
      'occt-box-20x16x12.step'
    );
  });

  /** A press at the orientation cube's centre reaches the cube. */
  async function expectCubeTakesItsTaps(page: Page) {
    const cube = page.locator('.viewer-rail-stack');
    await expect
      .poll(() =>
        cube.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2
          );
          return hit !== null && element.contains(hit)
            ? true
            : `${hit?.className} at ${Math.round(box.x + box.width / 2)},${Math.round(box.y + box.height / 2)}`;
        })
      )
      .toBe(true);
  }

  // In a phone's sketch the status row stands where the Undo toast does.
  // A settled status steps aside under it, unseen, but its card kept its
  // taps: a tap on Undo's centre landed there and the delete stood
  // (preview check on #2605, as on beta).
  test('Undo takes a tap at its centre in a sketch at 390 × 844', async ({
    page
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Sketch Undo tap');
    await createPrimitiveInPlace(page, 'box');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 2);
    const history = page
      .getByRole('toolbar', { name: 'Model panels' })
      .getByRole('button', { name: 'History panel' });
    if ((await history.getAttribute('aria-pressed')) !== 'true') {
      await history.tap();
    }
    await page.keyboard.press('s');
    await page.getByRole('button', { name: 'Top (XY)' }).tap();
    await expect(
      page.getByRole('toolbar', { name: 'Sketch tools' })
    ).toBeVisible();
    await page
      .locator('.feature-row', { hasText: 'Box 2' })
      .getByRole('button', { name: /^More actions for / })
      .click({ force: true });
    await page.getByRole('menuitem', { name: /^Delete/ }).click();
    await expectBodyCount(page, 1);
    const undo = page
      .locator('.toast:not(.closing)')
      .getByRole('button', { name: /^Undo/ });
    await expect(undo).toBeVisible();
    await centredOnBar(page, '.toast:not(.closing)');
    await expect.poll(() => reachable(undo)).toBe(true);
    const box = (await undo.boundingBox())!;
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await expectBodyCount(page, 2);
  });

  // A command's bar hides the pill (phone-stage.css), so the notices on
  // that bar keep its centre: keyed on the pill's element alone, they kept
  // the pill's lane and stood 31px off it (re-check on #2605).
  for (const width of [390, 320]) {
    test(`with the panels hidden, a Box bar’s notices keep its centre at ${width} × 844`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height: 844 });
      await stubApi(page, { commandFoldClosed: true });
      await seedDismissedWorkspaceTour(page);
      await createProject(page, 'Hidden pill Box');
      await createPrimitiveInPlace(page, 'box');
      await expectBodyCount(page, 1);
      await page.keyboard.press('Control+\\');
      await expect(page.locator('.panels-hidden-pill')).toBeVisible();
      await page.keyboard.press('b');
      await expect(
        page.getByRole('group', { name: 'Box command' })
      ).toBeVisible();
      await expect(page.locator('.panels-hidden-pill')).toBeHidden();
      await centredOnBar(page, '.workspace-toast');
    });
  }
});

// An import's error card under a Box bar on a phone stood under the folded
// guide, its recovery text with it (preview check on #2605): the guide
// rises with the notice stack.
test.describe('the guide over a phone’s notice stack', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('the folded guide clears a failed import’s card under a Box bar at 390 × 844', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
    await createProject(page, 'Phone guide over error');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    const tour = page.locator('.workspace-tour');
    await expect(tour).toBeVisible();
    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: 'x.FCStd',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from('unsupported archive')
    });
    const pill = page.locator('.activity-pill');
    await expect(pill).toContainText('Not imported');
    await page.keyboard.press('b');
    await expect(
      page.getByRole('group', { name: 'Box command' })
    ).toBeVisible();
    await expect(pill).toBeVisible();
    await expect(tour).toBeVisible();
    await expect
      .poll(async () =>
        overlap((await tour.boundingBox())!, (await pill.boundingBox())!)
      )
      .toBe(false);
    await expectNoticesCentredClearOf(page, tour);
  });
});

/*
  The import's completion card in the notice lane took the orientation
  cube's taps (#2608): the Front and Right faces at 390 × 844, the
  top-front-left corner at 1024 × 768. Every face and corner of the cube is
  pressed at its centre while the card is up, and each press must reach the
  cube itself: not a notice row, the rail, the top bar or the drawer.
*/

/** The cube's facets whose centre press lands on something else. */
function cubeFacetsTaken(page: Page) {
  return page.evaluate(() => {
    const cube = document.querySelector('.orientation-cube')!;
    return [...cube.querySelectorAll('.cube-face, .cube-corner-hit')].flatMap(
      (facet) => {
        const box = facet.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return [];
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2
        );
        return hit && cube.contains(hit)
          ? []
          : [
              `${facet.getAttribute('aria-label') ?? 'facet'} → ${
                hit ? hit.className.toString() : 'nothing'
              }`
            ];
      }
    );
  });
}

/** Closes the Tools drawer an empty project opens with, if it is open. */
async function closeToolsDrawer(page: Page) {
  const close = page.getByRole('button', {
    name: 'Close tools drawer',
    exact: true
  });
  if (await close.isVisible()) await close.click();
  await expect(close).toBeHidden();
}

async function importBracket(page: Page, name = 'parametric-bracket.step') {
  await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
    name,
    mimeType: 'application/step',
    buffer: readFileSync(
      fileURLToPath(
        new URL('../../samples/parametric-bracket.step', import.meta.url)
      )
    )
  });
}

for (const [width, height] of [
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1440, 900]
] as const) {
  test(
    `the import card and its Undo leave the orientation cube its taps at ${width} × ${height}`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width, height });
      await stubApi(page);
      await seedDismissedWorkspaceTour(page);
      await createProject(page, `Cube clear ${width}`);
      await importBracket(page);
      const card = page.locator('.activity-pill:is(.ok, .warning, .error)');
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expectBodyCount(page, 1);
      await closeToolsDrawer(page);
      await waitForSurfacesToSettle(page, [
        '.activity-pill',
        '.viewer-rail-stack'
      ]);
      await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
      const cube = page.locator('.orientation-cube');
      expect(
        overlap((await card.boundingBox())!, (await cube.boundingBox())!)
      ).toBe(false);
      const bar = (await page.locator('.command-bar').boundingBox())!;
      expect(
        Math.abs(centreX((await card.boundingBox())!) - centreX(bar))
      ).toBeLessThanOrEqual(2);

      // A delete's Undo stacks over the card (review of #2624).
      await createPrimitiveInPlace(page, 'box');
      await expectBodyCount(page, 2);
      await deleteFeatureFromHistory(page, page.locator('.feature-row').last());
      await expectBodyCount(page, 1);
      await expect(card).toBeVisible();
      // A phone's History stands over the stage; put it away again.
      const history = page
        .getByRole('toolbar', { name: 'Model panels' })
        .getByRole('button', { name: 'History panel' });
      if (
        width < 521 &&
        (await history.getAttribute('aria-pressed')) === 'true'
      ) {
        await history.click();
      }
      const undo = page.locator('.toast:not(.closing)');
      await expect(undo).toBeVisible();
      await waitForSurfacesToSettle(page, ['.viewer-rail-stack']);
      await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
      expect(
        overlap((await undo.boundingBox())!, (await cube.boundingBox())!)
      ).toBe(false);
      expect(
        overlap((await card.boundingBox())!, (await cube.boundingBox())!)
      ).toBe(false);
    }
  );
}

/*
  A refusal's card wraps its reason in full, and a long file name with it
  (review of #2624): the cube rises over the card it makes, but never under
  the top bar, and it keeps left of the instrument rail on a short phone.
*/
for (const [width, height, touch] of [
  [390, 844, false],
  [390, 550, true],
  [844, 390, false]
] as const) {
  test(`a wrapped import refusal leaves the cube its taps at ${width} × ${height}`, async ({
    browser
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      colorScheme: 'dark'
    });
    const page = await context.newPage();
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, `Cube refusal ${width}`);
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: `${'customer-order-1042-rev-c-left-hand-mounting-bracket-'.repeat(4)}final.step`,
      mimeType: 'application/step',
      buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
    });
    const card = page.locator('.activity-pill.error');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await waitForSurfacesToSettle(page, [
      '.activity-pill',
      '.viewer-rail-stack'
    ]);
    await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
    await context.close();
  });
}

/*
  Very short windows (#2783). An Undo stacked on a wrapped refusal took the
  lifted cube's bottom-front-right corner at 768 × 350: the cube's lift
  stops under the top bar, and the stack grew past it. And the instrument
  rail, whose foot reaches the notice band in a window this short, covered
  the card's Dismiss at 844 × 390 and 768 × 600. The card is capped below
  the cube's room, with its reason scrolling inside it, and the rows end
  clear of the rail.
*/
for (const [width, height] of [
  [768, 350],
  [844, 390],
  [768, 600]
] as const) {
  test(`a refusal and its Undo leave the cube and Dismiss their taps at ${width} × ${height}`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, `Short refusal ${width}`);
    await createPrimitiveInPlace(page, 'box');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 2);
    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: `${'customer-order-1042-rev-c-left-hand-mounting-bracket-'.repeat(4)}final.step`,
      mimeType: 'application/step',
      buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
    });
    const card = page.locator('.activity-pill.error');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await closeToolsDrawer(page);
    await waitForSurfacesToSettle(page, [
      '.activity-pill',
      '.viewer-rail-stack'
    ]);
    const dismiss = card.getByRole('button', {
      name: 'Dismiss import status'
    });
    const cube = page.locator('.orientation-cube');
    await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
    await expect.poll(() => reachable(dismiss)).toBe(true);

    await deleteFeatureFromHistory(page, page.locator('.feature-row').last());
    await expectBodyCount(page, 1);
    const undo = page.locator('.toast:not(.closing)');
    await expect(undo).toBeVisible();
    await expect(card).toBeVisible();
    await waitForSurfacesToSettle(page, [
      '.activity-pill',
      '.viewer-rail-stack'
    ]);
    await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
    await expect.poll(() => reachable(dismiss)).toBe(true);
    await expect
      .poll(() => reachable(undo.getByRole('button', { name: 'Undo' })))
      .toBe(true);
    const cubeBox = (await cube.boundingBox())!;
    expect(overlap((await undo.boundingBox())!, cubeBox)).toBe(false);
    expect(overlap((await card.boundingBox())!, cubeBox)).toBe(false);
    // Capped, the reason is still all there, scrolling inside the card.
    const reasonShown = await card
      .locator('.activity-pill-main')
      .evaluate((main) => {
        main.scrollTop = main.scrollHeight;
        const room = main.getBoundingClientRect();
        const reason = main
          .querySelector('.activity-pill-detail')!
          .getBoundingClientRect();
        return reason.top >= room.top - 1 && reason.bottom <= room.bottom + 1;
      });
    expect(reasonShown).toBe(true);
    // And the keyboard reaches it: clipped, and only then, the words take
    // a tab stop (768 × 350 clips them; the taller windows do not).
    const main = card.locator('.activity-pill-main');
    const clipped = await main.evaluate(
      (element) => element.scrollHeight > element.clientHeight + 1
    );
    if (width === 768 && height === 350) expect(clipped).toBe(true);
    if (clipped) await expect(main).toHaveAttribute('tabindex', '0');
    else await expect(main).not.toHaveAttribute('tabindex');
  });
}

/*
  A lane 220px wide or less is too narrow for Dismiss beside the words: it
  wraps to a line of its own, outside the words that scroll, and the cap
  that keeps a wider card under the cube clipped it at 320 × 390 (review of
  #2783). The card keeps its full height there, Dismiss inside it. (At
  this size the phone's two-island rail still stands over the card's end,
  as on main: a lane ending before it would leave the card about 96px.)
*/
test('a narrow refusal under its Undo keeps Dismiss inside the card at 320 × 390', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 320, height: 390 });
  await stubApi(page, { commandFoldClosed: true });
  await seedDismissedWorkspaceTour(page);
  await createProject(page, 'Narrow refusal');
  await createPrimitiveInPlace(page, 'box');
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 2);
  await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
    name: `${'customer-order-1042-rev-c-left-hand-mounting-bracket-'.repeat(4)}final.step`,
    mimeType: 'application/step',
    buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
  });
  const card = page.locator('.activity-pill.error');
  await expect(card).toBeVisible({ timeout: 60_000 });
  await closeToolsDrawer(page);
  await deleteFeatureFromHistory(page, page.locator('.feature-row').last());
  await expectBodyCount(page, 1);
  const history = page
    .getByRole('toolbar', { name: 'Model panels' })
    .getByRole('button', { name: 'History panel' });
  if ((await history.getAttribute('aria-pressed')) === 'true') {
    await history.click();
  }
  await expect(page.locator('.toast:not(.closing)')).toBeVisible();
  await waitForSurfacesToSettle(page, ['.activity-pill', '.viewer-rail-stack']);
  const dismiss = (await card
    .getByRole('button', { name: 'Dismiss import status' })
    .boundingBox())!;
  const box = (await card.boundingBox())!;
  expect(dismiss.y).toBeGreaterThanOrEqual(box.y);
  expect(dismiss.y + dismiss.height).toBeLessThanOrEqual(box.y + box.height);
  await expect(card.locator('.activity-pill-main')).not.toHaveAttribute(
    'tabindex'
  );
});

/*
  An import into an empty project brings the modeling guide, which stands
  over the notice stack; with the cube lifted into that band the guide took
  its top facets at 390 × 844 and 768 × 1024 (preview check on #2624). It
  stands over the lifted cube as well.
*/
for (const [width, height, touch] of [
  [390, 844, false],
  [390, 844, true],
  [768, 1024, false]
] as const) {
  test(`the modeling guide stands clear of the lifted cube at ${width} × ${height}${touch ? ' (touch)' : ''}`, async ({
    browser
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      colorScheme: 'dark'
    });
    const page = await context.newPage();
    await stubApi(page, { workspaceTour: true });
    await createProject(page, `Guide over cube ${width}`);
    await importBracket(page);
    const card = page.locator('.activity-pill:is(.ok, .warning, .error)');
    await expect(card).toBeVisible({ timeout: 60_000 });
    const tour = page.locator('.workspace-tour');
    await expect(tour).toBeVisible();
    await closeToolsDrawer(page);
    await waitForSurfacesToSettle(page, [
      '.activity-pill',
      '.viewer-rail-stack',
      '.workspace-tour'
    ]);
    await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
    const cube = (await page.locator('.orientation-cube').boundingBox())!;
    expect(overlap((await tour.boundingBox())!, cube)).toBe(false);
    expect(
      overlap((await tour.boundingBox())!, (await card.boundingBox())!)
    ).toBe(false);
    await context.close();
  });
}

/*
  The compact shell keeps the cube in the stage's top corner. The lift for
  the regular stage's notice lane gave its wrapper a foot as well as that
  top, and the stretched box took the canvas's taps under the cube (review
  of #2624).
*/
test('the compact shell keeps its cube in the corner while an import card is up', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await stubApi(page);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('compact-seeded')) {
      sessionStorage.setItem('compact-seeded', '1');
      localStorage.setItem('openzcad.layout:v1', 'compact');
    }
  });
  await page.goto('/');
  await newCompactProject(page, { tap: false });
  await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
    name: 'x.step',
    mimeType: 'application/step',
    buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
  });
  await expect(page.locator('.activity-pill.error')).toBeVisible({
    timeout: 60_000
  });
  const stack = (await page.locator('.viewer-rail-stack').boundingBox())!;
  const cube = (await page.locator('.orientation-cube').boundingBox())!;
  expect(stack.height).toBeLessThanOrEqual(cube.height + 40);
  expect(
    await page.evaluate(
      () => !!document.elementFromPoint(350, 400)?.closest('.viewer-rail-stack')
    )
  ).toBe(false);
});

/*
  Simulator QA of 2026.1.835 (iPhone 17 and iPad Pro 11-inch): the running
  card cut its file name and clock on a phone, an open History stood over
  the card in a narrow iPad window, and Objects' search cut its own hint.
*/
test.describe('on a touch screen', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'a running card holds its name and clock whole in the compact shell at 402 × 874',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 402, height: 874 });
      await stubApi(page);
      await preferCompact(page);
      await page.goto('/');
      await newCompactProject(page);
      // Held open while it runs, the card is measured at its running size.
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      await page.route(/remus_wasm_io_bg-[^/]*\.wasm$/, async (route) => {
        await held;
        await route.continue();
      });
      await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
        name: 'Spry-Hare.step',
        mimeType: 'application/step',
        buffer: readFileSync(
          fileURLToPath(
            new URL('../../samples/parametric-bracket.step', import.meta.url)
          )
        )
      });
      const card = page.locator('.activity-pill');
      await expect(card.locator('.activity-pill-time')).toBeVisible({
        timeout: 60_000
      });
      await waitForSurfacesToSettle(page, ['.activity-pill']);
      const box = (await card.boundingBox())!;
      for (const part of [
        '.activity-pill-name',
        '.activity-pill-detail',
        '.activity-pill-time',
        '.activity-pill-cancel'
      ]) {
        const drawn = (await card.locator(part).boundingBox())!;
        expect(drawn.y, `${part} top`).toBeGreaterThanOrEqual(box.y);
        expect(drawn.y + drawn.height, `${part} foot`).toBeLessThanOrEqual(
          box.y + box.height
        );
      }
      release();
    }
  );

  test(
    'an open History stands clear of the import card in a narrow window at 375 × 818',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 375, height: 818 });
      await stubApi(page, { panelLayout: { right: [['history']] } });
      await seedDismissedWorkspaceTour(page);
      await createProject(page, 'Narrow window import');
      await createPrimitiveInPlace(page, 'box');
      await expectBodyCount(page, 1);
      await revealModelPanel(page);
      const history = page.getByRole('region', {
        name: 'History',
        exact: true
      });
      await expect(history).toBeVisible();
      await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
        name: 'broken.step',
        mimeType: 'application/step',
        buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
      });
      const card = page.locator('.activity-pill.error');
      await expect(card).toBeVisible({ timeout: 60_000 });
      await expect
        .poll(async () =>
          overlap((await card.boundingBox())!, (await history.boundingBox())!)
        )
        .toBe(false);
      // Still a panel, with its Hide panels in reach.
      await expect
        .poll(() =>
          reachable(history.getByRole('button', { name: 'Hide panels' }))
        )
        .toBe(true);
    }
  );

  test('an open Objects stands clear of the import card over a running command at 375 × 818', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 375, height: 818 });
    await stubApi(page, { panelLayout: { right: [['objects']] } });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Narrow window command');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await revealModelPanel(page, 'Objects');
    const objects = page.getByRole('region', { name: 'Objects', exact: true });
    await expect(objects).toBeVisible();
    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: 'broken.step',
      mimeType: 'application/step',
      buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
    });
    const card = page.locator('.activity-pill.error');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await page.keyboard.press('b');
    const command = page.getByRole('group', { name: 'Box command' });
    await expect(command).toBeVisible();
    await expect(card).toBeVisible();
    await expect(objects).toBeVisible();
    for (const other of [card, command]) {
      await expect
        .poll(async () =>
          overlap((await other.boundingBox())!, (await objects.boundingBox())!)
        )
        .toBe(false);
    }
  });

  test('the Objects search shows its whole hint on an upright iPad', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 834, height: 1210 });
    await stubApi(page, { panelLayout: { right: [['objects', 'history']] } });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Objects hint');
    await createPrimitiveInPlace(page, 'box');
    await revealModelPanel(page, 'Objects');
    const find = page.getByRole('searchbox', {
      name: 'Find an object by name'
    });
    await expect(find).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    const { words, room } = await find.evaluate((element) => {
      const input = element as HTMLInputElement;
      const style = getComputedStyle(input);
      const context = document.createElement('canvas').getContext('2d')!;
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      return {
        words: context.measureText(input.placeholder).width,
        room:
          input.clientWidth -
          parseFloat(style.paddingLeft) -
          parseFloat(style.paddingRight)
      };
    });
    expect(room).toBeGreaterThanOrEqual(words);
  });
});

/*
  Re-check on #2624: raised over the lifted cube, the guide kept its
  Minimize and Close under the top bar at 768 × 520; and a phone's opened
  instrument rail reached over the lifted cube at 390 × 550.
*/
test('the raised guide keeps its header controls below the top bar at 768 × 520', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 768, height: 520 });
  await stubApi(page, { workspaceTour: true });
  await createProject(page, 'Guide header 768');
  await importBracket(page);
  await expect(
    page.locator('.activity-pill:is(.ok, .warning, .error)')
  ).toBeVisible({ timeout: 60_000 });
  const tour = page.locator('.workspace-tour');
  await expect(tour).toBeVisible();
  await closeToolsDrawer(page);
  await waitForSurfacesToSettle(page, [
    '.activity-pill',
    '.viewer-rail-stack',
    '.workspace-tour'
  ]);
  const close = tour.getByRole('button', { name: 'Close modeling guide' });
  await expect.poll(() => reachable(close)).toBe(true);
  await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
  const top = (await page.locator('.topbar').boundingBox())!;
  expect((await tour.boundingBox())!.y).toBeGreaterThanOrEqual(
    top.y + top.height
  );
});

for (const [width, height] of [
  [390, 550],
  [320, 550],
  [320, 621]
] as const) {
  test(`the lifted cube steps past an opened phone rail at ${width} × ${height}`, async ({
    browser
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: true,
      isMobile: true,
      colorScheme: 'dark'
    });
    const page = await context.newPage();
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, `Opened rail ${width}x${height}`);
    await importBracket(page);
    await expect(
      page.locator('.activity-pill:is(.ok, .warning, .error)')
    ).toBeVisible({ timeout: 60_000 });
    await closeToolsDrawer(page);
    const more = page.locator('.rail-more-toggle');
    await more.tap();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await waitForSurfacesToSettle(page, ['.viewer-rail-stack']);
    if (width !== 320 || height !== 550) {
      await expect.poll(() => cubeFacetsTaken(page)).toEqual([]);
    } else {
      // 51px between the tool column and the opened rail leave the cube no
      // place clear of both: it keeps its folded place under the rail's
      // foot, and never steps into the tool column (re-check on #2624).
      const intoColumn = await page.evaluate(() => {
        const cube = document.querySelector('.orientation-cube')!;
        return [...cube.querySelectorAll('.cube-face, .cube-corner-hit')]
          .map((facet) => {
            const box = facet.getBoundingClientRect();
            return box.width === 0
              ? null
              : document.elementFromPoint(
                  box.x + box.width / 2,
                  box.y + box.height / 2
                );
          })
          .filter((hit) => hit?.closest('.workspace-column-float')).length;
      });
      expect(intoColumn).toBe(0);
    }
    await context.close();
  });
}

/*
  The Assembly sidebar is 304px wide and ran to the stage's foot, while the
  notice rows started 200px in: at 390 × 844 the open sidebar covered most
  of an import's refusal, and through what was left its file name read a
  few letters a line (#2420); at 1024 × 768 it still took the card's first
  32px. While a notice is up the sidebar ends above it, and on a phone the
  rows take the stage's width.
*/
function fiveParts(name: string) {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  for (let index = 1; index <= 5; index += 1)
    document = addPrimitiveFeature(document, {
      name: `Box ${index}`,
      bodyName: `Box ${index}`,
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 4 }
    });
  return addAssemblyComponents(document, {
    components: document.bodyOrder.map((bodyId, index) => ({
      componentId: `part_${index + 1}`,
      name: `Box ${index + 1}`,
      bodyId,
      grounded: index === 0
    }))
  });
}

for (const [width, height, touch] of [
  [390, 844, false],
  [390, 844, true],
  [1024, 768, false],
  [390, 380, false]
] as const) {
  // In a window this short (390 × 380) the card and the sidebar's header and first
  // rows do not both fit over the search bar: the sidebar keeps those
  // (review of #2961) and the card its Dismiss, past the sidebar's end.
  const short = height < 500;
  test(`a long refusal stays clear of the open Assembly sidebar at ${width} × ${height}${touch ? ' (touch)' : ''}`, async ({
    browser
  }) => {
    test.setTimeout(120_000);
    const context = await browser.newContext({
      viewport: { width, height },
      hasTouch: touch,
      isMobile: touch,
      colorScheme: 'dark'
    });
    const page = await context.newPage();
    const project = fiveParts(`Sidebar notice ${width}`);
    await stubApi(page, { commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await page.route('**/api/projects', (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 201,
            json: {
              project: {
                projectId: project.projectId,
                name: project.name,
                revisionCount: 1,
                updatedAt: new Date().toISOString()
              },
              document: project
            }
          })
        : route.fulfill({ json: { projects: [] } })
    );
    await createProject(page, project.name);
    await expectBodyCount(page, 5);
    // Assemble edits the assembly only, so the import is refused in Build
    // and its card stays up into Assemble.
    const fileName = `${'customer-order-1042-rev-c-left-hand-mounting-bracket-'.repeat(2)}final.step`;
    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: fileName,
      mimeType: 'application/step',
      buffer: Buffer.from('ISO-10303-21;\nnot a step file\n')
    });
    const card = page.locator('.activity-pill.error');
    await expect(card).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: 'Assemble', exact: true }).click();
    const sidebar = page.getByRole('complementary', { name: 'Assembly' });
    await expect(
      sidebar.getByRole('button', { name: 'Box 1', exact: false }).first()
    ).toBeVisible({
      timeout: 60_000
    });
    await expect(card).toBeVisible();
    await waitForSurfacesToSettle(page, [
      '.activity-pill',
      '.assembly-panel-float'
    ]);
    const panel = page.locator('.assembly-panel');
    await expect
      .poll(() => reachable(card.getByRole('button', { name: /^Dismiss/ })))
      .toBe(true);
    // The sidebar keeps its header and its first part to a press.
    await expect
      .poll(() => reachable(panel.locator('.assembly-row-name').first()))
      .toBe(true);
    if (short) {
      expect((await panel.boundingBox())!.height).toBeGreaterThanOrEqual(131);
      await context.close();
      return;
    }
    await expect
      .poll(async () =>
        overlap((await card.boundingBox())!, (await panel.boundingBox())!)
      )
      .toBe(false);
    // Every letter of the file name shows, none under the sidebar, and a
    // line of it holds more than a few of them.
    const name = card.locator('.activity-pill-name');
    await expect(name).toContainText(fileName);
    const letters = await name.evaluate((element) => {
      const lines = new Map<number, number>();
      let hidden = 0;
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = node.textContent ?? '';
        for (let index = 0; index < text.length; index += 1) {
          if (!text[index]!.trim()) continue;
          const range = document.createRange();
          range.setStart(node, index);
          range.setEnd(node, index + 1);
          const box = range.getBoundingClientRect();
          if (box.width === 0) continue;
          const hit = document.elementFromPoint(
            box.x + box.width / 2,
            box.y + box.height / 2
          );
          if (!hit || !element.contains(hit)) hidden += 1;
          const top = Math.round(box.y);
          lines.set(top, (lines.get(top) ?? 0) + 1);
        }
      }
      const counts = [...lines.entries()]
        .sort(([a], [b]) => a - b)
        .map(([, count]) => count);
      return { hidden, fewest: Math.min(...counts.slice(0, -1)) };
    });
    expect(letters.hidden).toBe(0);
    expect(letters.fewest).toBeGreaterThan(12);
    await context.close();
  });
}
