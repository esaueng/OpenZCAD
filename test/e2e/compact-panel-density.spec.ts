import type { Locator, Page } from '@playwright/test';
import {
  allToolsTile,
  chooseCompactMode,
  compactModePill,
  expectReachable,
  preferCompact,
  smallTargets,
  waitForSheetToSettle
} from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';
import { smallTouchTargets } from './touch-hit-area';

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
    document.getAnimations().every(
      (animation) =>
        animation.playState !== 'running' ||
        // Tied to a scroll, not the clock (a dialog's more-below cue): it
        // stands where the reader scrolled and never finishes.
        !(animation.timeline instanceof DocumentTimeline) ||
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
      // A row's actions stand in it, level with its name and its swatch and
      // clear of both: laid over the row, Hide sat on the swatch.
      const parts = [
        '.body-row-main',
        '.row-hover-actions button',
        '.object-color-swatch'
      ].map((part) => body.locator('.body-row').first().locator(part));
      const line = (
        await Promise.all(
          parts.map(async (part) =>
            Promise.all((await part.all()).map((one) => box(one)))
          )
        )
      ).flat();
      expect(line.length).toBeGreaterThan(3);
      for (const [index, part] of line.entries()) {
        expect((part.top + part.bottom) / 2).toBeCloseTo(
          (rowBox.top + rowBox.bottom) / 2,
          0
        );
        if (index)
          expect(part.left).toBeGreaterThanOrEqual(line[index - 1]!.right);
      }

      // N9: Revisions' actions in secondary type with 18px glyphs, the time
      // not in mono, and "This device" said once, not on every row. A
      // closed row is its name over its time as a caption; its actions show
      // once a tap opens it (the iPhone polish review).
      await openPanel(page, 'Revisions');
      await settled(page);
      expect(await smallTargets(page, '.compact-panel-body')).toEqual([]);
      await expect(body.locator('.revision-action').first()).toBeHidden();
      // Its mark on the rail stands on the middle of its name.
      const dot = await box(body.locator('.revision-dot').first());
      const name = await box(body.locator('.revision-reason').first());
      expect(
        Math.abs((dot.top + dot.bottom) / 2 - (name.top + name.bottom) / 2)
      ).toBeLessThanOrEqual(1);
      const time = body.locator('.revision-time').first();
      await expect(time).toHaveCSS('font-size', '13px');
      expect(
        await time.evaluate((element) => getComputedStyle(element).fontFamily)
      ).not.toMatch(/mono/i);
      await body.locator('.revision-reason').first().tap();
      const action = body.locator('.revision-row.is-open .revision-action');
      await expect(action.first()).toBeVisible();
      await expect(action.first()).toHaveCSS('font-size', '15px');
      expect(await smallTargets(page, '.compact-panel-body')).toEqual([]);
      for (const [width] of await sizes(
        page,
        '.compact-panel-body .revision-row.is-open .revision-action svg'
      )) {
        expect(width).toBe(18);
      }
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

// The iPhone 17 Pro Max simulator review: History beside the model slid it
// left, closing History left it there, and turned upright the narrower
// stage carried it off the screen, or cropped both of its sides. Each case
// opens the bracket afresh: a second demo opened in one test reopens the
// same project and stalls (the recheck's log).

/** The bracket opened upright and held landscape, the camera at rest. */
async function bracketHeldLandscape(page: Page) {
  await page.setViewportSize(PORTRAIT);
  await openBracket(page);
  await restingModel(page);
  await page.setViewportSize(LANDSCAPE);
  await settled(page);
  await restingModel(page);
}

const middle = (model: Box) => (model.left + model.right) / 2;

/** History opened beside the model, and the model slid clear of it. */
async function historyBeside(page: Page) {
  await openPanel(page, 'History');
  await settled(page);
  const sheet = await box(page.locator('.compact-sheet'));
  await expect
    .poll(async () => (await restingModel(page)).right, { timeout: 20_000 })
    .toBeLessThanOrEqual(sheet.left);
}

function closeSheet(page: Page) {
  return page.getByRole('button', { name: 'Close sheet' }).tap();
}

/** The model back in the middle of the landscape stage. */
async function expectMiddleOfStage(page: Page) {
  const stage = await box(page.locator('.viewer-host canvas'));
  await expect
    .poll(async () => middle(await restingModel(page)), { timeout: 20_000 })
    .toBeGreaterThan(stage.left + (stage.right - stage.left) * 0.4);
}

/** Turned upright: the whole model on the stage above the tray. */
async function expectWholeOnUprightStage(page: Page) {
  await page.setViewportSize(PORTRAIT);
  await settled(page);
  await expect
    .poll(
      async () => {
        const model = await restingModel(page);
        const sheet = await box(page.locator('.compact-sheet'));
        return (
          model.left >= 0 &&
          model.right <= PORTRAIT.width &&
          model.bottom <= sheet.top + 1
        );
      },
      { timeout: 20_000 }
    )
    .toBe(true);
}

test('landscape: closing the side sheet gives the model its room back', async ({
  page
}) => {
  test.setTimeout(180_000);
  await bracketHeldLandscape(page);
  // Longer than the turned stage's settle and the viewer's two frames.
  await page.waitForTimeout(1_000);
  const width = (model: Box) => model.right - model.left;
  const turned = width(await restingModel(page));
  await historyBeside(page);
  await closeSheet(page);
  await expectMiddleOfStage(page);
  // At the size the turn gave it, not the upright view's.
  await expect
    .poll(async () => Math.abs(width(await restingModel(page)) - turned), {
      timeout: 20_000
    })
    .toBeLessThan(2);
});

// The simulator's exact sequence: opened upright, History held landscape,
// closed, settled, turned upright. Landscape was centred; upright, the
// camera kept landscape's distance and cropped both sides.
test(
  'turned upright after History closed held landscape, the whole model is framed',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await bracketHeldLandscape(page);
    await historyBeside(page);
    await closeSheet(page);
    await expectMiddleOfStage(page);
    await settled(page);
    await expectWholeOnUprightStage(page);
  }
);

// Reopened at once, the closing sheet's give-back ran over the new one and
// the viewer forgot it had slid the model: closed again, it stayed left,
// and upright it was off the screen.
test(
  'History reopened at once after closing still gives the model its room back',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await bracketHeldLandscape(page);
    await historyBeside(page);
    await closeSheet(page);
    // Reopen before the closing sheet has settled. historyBeside taps
    // History and waits for the model to clear the reopened sheet.
    await historyBeside(page);
    await closeSheet(page);
    await expectMiddleOfStage(page);
    await expectWholeOnUprightStage(page);
  }
);

test('landscape: a view the user asked for beside the side sheet stays when it closes', async ({
  page
}) => {
  test.setTimeout(180_000);
  await bracketHeldLandscape(page);
  await historyBeside(page);
  await page.locator('.compact-fit').tap();
  const chosen = await restingModel(page);
  await closeSheet(page);
  await settled(page);
  // Longer than the sheet's settle and the viewer's two frames.
  await page.waitForTimeout(1_000);
  expect(middle(await restingModel(page))).toBeCloseTo(middle(chosen), 0);
});

// Fit beside the sheet framed the model left of the middle: upright, the
// narrow stage carried it off the screen. The view the user chose stands
// where it still shows part of the model; a model it leaves wholly off the
// screen is brought back. Either way, some of it shows.
for (const duringFillet of [false, true]) {
  test(
    duringFillet
      ? 'Fit beside History keeps the model on screen when turning upright during Fillet'
      : 'Fit beside the side sheet, closed and turned upright, leaves the model on screen',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await bracketHeldLandscape(page);
      await historyBeside(page);
      await page.locator('.compact-fit').tap();
      await restingModel(page);
      await closeSheet(page);
      await settled(page);
      // Longer than the sheet's settle and the viewer's two frames.
      await page.waitForTimeout(1_000);
      if (duringFillet) {
        await page.getByRole('button', { name: 'Fillet', exact: true }).tap();
        await expect(
          page.getByRole('group', { name: 'Fillet command' })
        ).toBeVisible();
      }
      await page.setViewportSize(PORTRAIT);
      await settled(page);
      await page.waitForTimeout(1_000);
      const model = await restingModel(page);
      expect(model.right).toBeGreaterThan(0);
      expect(model.left).toBeLessThan(PORTRAIT.width);
      expect(model.bottom).toBeGreaterThan(0);
      expect(model.top).toBeLessThan(PORTRAIT.height);
    }
  );
}

test('turned upright with History open, the model stays on screen', async ({
  page
}) => {
  test.setTimeout(180_000);
  await bracketHeldLandscape(page);
  await historyBeside(page);
  await expectWholeOnUprightStage(page);
});

// A zoom the user pinched in stands through turns that still show part of
// the model: only a model wholly off the screen is brought back.
test('a deliberate zoom stays through a turn and back', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PORTRAIT);
  await openBracket(page);
  await restingModel(page);
  const canvas = page.locator('.viewer-host canvas');
  const distance = () =>
    canvas.evaluate((element) =>
      Number((element as HTMLElement).dataset.e2eCameraDistance)
    );
  const before = await distance();
  const stage = await box(canvas);
  const x = (stage.left + stage.right) / 2;
  const y = (stage.top + stage.bottom) / 2;
  const cdp = await page.context().newCDPSession(page);
  const fingers = (spread: number) => [
    { x: x - spread, y, id: 0 },
    { x: x + spread, y, id: 1 }
  ];
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: fingers(40)
  });
  for (let step = 1; step <= 8; step += 1) {
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: fingers(40 + 15 * step)
    });
  }
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: []
  });
  await restingModel(page);
  const zoomed = await distance();
  expect(zoomed).toBeLessThan(before * 0.6);
  const closeUp = await restingModel(page);
  // Cropped on both sides, as meant, yet on the screen.
  expect(closeUp.left).toBeLessThan(0);
  expect(closeUp.right).toBeGreaterThan(PORTRAIT.width);

  await page.setViewportSize(LANDSCAPE);
  await settled(page);
  // Longer than the sheet's settle and the viewer's two frames.
  await page.waitForTimeout(1_000);
  await restingModel(page);
  expect(await distance()).toBeCloseTo(zoomed, 3);
  await page.setViewportSize(PORTRAIT);
  await settled(page);
  await page.waitForTimeout(1_000);
  await restingModel(page);
  expect(await distance()).toBeCloseTo(zoomed, 3);
});

test(
  'Tablet keeps the model clear through rotation and the same viewer in Split View',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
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
    // Gaps between controls are part of the actual canvas. They must
    // accept a drag, including the empty area above the rail.
    expect(
      await canvas.evaluate(
        (el) =>
          document.elementFromPoint(24, 150) === el &&
          document.elementFromPoint(330, 30) === el
      )
    ).toBe(true);
    const ruler = await box(page.locator('.viewport-scale-indicator'));
    const undo = page.locator('.compact-history');
    expect(overlaps(ruler, await box(panelBar(page)))).toBe(false);
    expect(overlaps(ruler, await box(undo))).toBe(false);
    expect(await smallTargets(page, '.compact-tabs')).toEqual([]);
    const rail = await box(panelBar(page));
    await openPanel(page, 'History');
    expect(await box(panelBar(page))).toEqual(rail);
    const switches = page.getByRole('tablist', { name: 'Panels' });
    const pinned = page.locator('.compact-stage-controls .compact-tray');
    for (const size of [
      { width: 1180, height: 820 },
      { width: 900, height: 600 },
      { width: 768, height: 1024 },
      { width: 744, height: 1024 },
      { width: 600, height: 900 }
    ]) {
      await page.setViewportSize(size);
      await settled(page);
      const sheet = await box(page.locator('.compact-sheet'));
      const stage = await box(canvas);
      expect(stage.left).toBe(0);
      expect(stage.top).toBe(0);
      // The scene runs on under the sheet, to the screen's edge; the model
      // is kept to the part of it in view (below), which the sheet beside or
      // under it leaves wide and high enough to work in.
      expect(stage.right).toBe(size.width);
      const inView = size.width > size.height ? sheet.left : size.width;
      expect(inView - stage.left).toBeGreaterThanOrEqual(
        Math.max(360, size.width * 0.4)
      );
      if (size.width < size.height)
        expect(sheet.top - stage.top).toBeGreaterThanOrEqual(size.height * 0.4);
      if (size.width > size.height) {
        await expect(
          panelBar(page).getByRole('button', { name: 'History', exact: true })
        ).toHaveAttribute('aria-pressed', 'true');
        expect(await smallTargets(page, '.compact-tabs')).toEqual([]);
      } else {
        await expect(switches).toBeVisible();
        await expect(switches.getByRole('tab')).toHaveCount(5);
        expect(
          await switches
            .locator('.compact-segment-label')
            .evaluateAll((labels) =>
              labels
                .filter((label) => label.scrollWidth > label.clientWidth + 1)
                .map((label) => label.textContent)
            )
        ).toEqual([]);
      }
      await expect(pinned).toBeVisible();
      expect(overlaps(await box(pinned), sheet)).toBe(false);
      expect(
        overlaps(await box(pinned), await box(page.locator('.compact-history')))
      ).toBe(false);
      expect(await smallTargets(page, '.compact-header')).toEqual([]);
      expect(await smallTargets(page, '.compact-segments')).toEqual([]);
      expect(await smallTargets(page, '.compact-stage-controls')).toEqual([]);
      await expect
        .poll(
          async () => {
            const model = await restingModel(page);
            return (
              model.left >=
                (size.width > size.height
                  ? (await box(panelBar(page))).right
                  : stage.left) &&
              model.right <= inView &&
              model.top >=
                (await box(page.locator('.compact-header'))).bottom &&
              model.bottom <= (await box(pinned)).top
            );
          },
          { timeout: 20000 }
        )
        .toBe(true);
    }
    await switches.getByRole('tab', { name: 'Objects' }).tap();
    await expect(page.locator('.compact-sheet-title')).toHaveText('Objects');
    await pinned.getByRole('button', { name: 'All tools' }).tap();
    await expect(
      page.getByRole('searchbox', { name: 'Search tools' })
    ).toBeVisible();
    expect(overlaps(await box(panelBar(page)), await box(undo))).toBe(false);
    expect(
      overlaps(
        await box(panelBar(page)),
        await box(page.locator('.compact-sheet'))
      )
    ).toBe(false);
    await page.getByRole('button', { name: 'Back', exact: true }).tap();
    await switches.getByRole('tab', { name: 'History' }).tap();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(compactModePill(page)).toBeVisible();
    await expect(page.locator('.compact-sheet-title')).toHaveText('History');
    await expect
      .poll(
        async () => {
          const model = await restingModel(page);
          return (
            model.left >= 8 &&
            model.right <= 382 &&
            model.bottom <= (await box(page.locator('.compact-sheet'))).top
          );
        },
        { timeout: 20000 }
      )
      .toBe(true);
    await page.getByRole('button', { name: 'Close sheet' }).tap();
    // The viewer made room for History. Return to the larger stage when
    // the user has left the automatic framing alone.
    await expect
      .poll(
        async () => {
          const model = await restingModel(page);
          return (model.top + model.bottom) / 2;
        },
        { timeout: 20000 }
      )
      .toBeGreaterThan(300);
    expect((await restingModel(page)).right).toBeLessThan(382);
    // After a second automatic move, an explicit Fit owns the camera.
    // Closing the panel must leave that view where the user put it.
    await openPanel(page, 'History');
    await expect
      .poll(async () => (await restingModel(page)).bottom, { timeout: 20000 })
      .toBeLessThan(419);
    await page.locator('.compact-fit').tap();
    const chosen = await restingModel(page);
    await page.getByRole('button', { name: 'Close sheet' }).tap();
    await settled(page);
    expect((await restingModel(page)).top).toBeCloseTo(chosen.top, 0);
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
    await page.getByRole('button', { name: 'Close sheet' }).tap();
    await openPanel(page, 'History');
    await pinned.getByRole('button', { name: 'Fillet', exact: true }).tap();
    await expect(
      page.getByRole('group', { name: 'Fillet command' })
    ).toBeVisible();
    await expect(switches).toBeHidden();
  }
);

test('a step’s edit leads with its name, keeps its actions in reach and returns to History', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openBracket(page);
  await openPanel(page, 'History');
  const sheet = page.locator('.compact-sheet');
  await sheet.getByRole('button', { name: /^Boss/ }).first().tap();
  const card = sheet.locator('.edit-card');
  await expect(card).toBeVisible();
  await waitForSheetToSettle(page);
  // Its Cancel and Apply were a scroll away, under the fields.
  const cancel = card.getByRole('button', { name: 'Cancel', exact: true });
  await expectReachable(cancel);
  await expectReachable(card.getByRole('button', { name: /^Apply/ }));
  // Each field, brought into view, stands clear of them.
  const fields = card.getByRole('textbox');
  const last = fields.last();
  await last.focus();
  await waitForSheetToSettle(page);
  expect(overlaps(await box(last), await box(cancel))).toBe(false);
  await expectReachable(last);
  // Lowered to its row, over the whole model, it is its name and the same
  // two ways out, wherever the form had been scrolled to.
  await sheet.getByRole('slider', { name: 'Sheet height' }).press('Home');
  await expect(sheet).toHaveAttribute('data-detent', 'peek');
  await waitForSheetToSettle(page);
  await expectReachable(card.getByRole('button', { name: /^Apply/ }));
  await expectReachable(cancel);
  await cancel.tap();
  // The edit was opened from History: History comes back, not the tray.
  await expect(page.locator('.compact-sheet-title')).toHaveText('History');
  await expect(
    sheet.getByRole('button', { name: /^Boss/ }).first()
  ).toBeInViewport();
});

test('landscape: the keypad shows its value and every key', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 844, height: 390 });
  await openBracket(page);
  await chooseCompactMode(page, 'Tweak', { tap: true });
  await page
    .getByRole('toolbar', { name: 'Tweak tools' })
    .getByRole('button', { name: 'Parameters', exact: true })
    .tap();
  const sheet = page.locator('.compact-sheet');
  await sheet.getByRole('button', { name: 'Edit Boss radius' }).tap();
  const keypad = page.getByRole('dialog', { name: /value$/ });
  await expect(keypad).toBeVisible();
  await waitForSheetToSettle(page);
  await expectReachable(keypad.getByRole('textbox'));
  // The lower rows stood under the screen's edge, and scrolled.
  const keys = keypad.locator('.keypad-key');
  expect(await keys.count()).toBeGreaterThan(12);
  for (const key of await keys.all()) await expectReachable(key);
});

test('Tablet panels are as tall as what they hold, and a row’s menu opens beside it', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.addInitScript(() =>
    localStorage.setItem('openzcad.layout:v1', 'tablet')
  );
  await page.setViewportSize({ width: 1180, height: 820 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .tap();
  await expect(page.locator('.tablet-modes')).toBeVisible({ timeout: 60_000 });
  const sheet = page.locator('.compact-sheet');
  // More's few rows stood in a panel the height of the screen.
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await expect(sheet.getByRole('button', { name: 'Settings' })).toBeVisible();
  await waitForSheetToSettle(page);
  const panel = await box(sheet);
  const last = await box(sheet.locator('.compact-menu li').last());
  expect(panel.bottom).toBeGreaterThanOrEqual(last.bottom);
  expect(panel.bottom - last.bottom).toBeLessThan(48);
  await sheet.getByRole('button', { name: 'Close sheet' }).tap();

  await openPanel(page, 'History');
  await waitForSheetToSettle(page);
  const row = sheet.locator('.compact-row', { hasText: 'Boss' }).first();
  const more = row.getByRole('button', { name: /^More actions for/ });
  await more.tap();
  const menu = page.locator(
    '.compact-action-sheet-scrim.is-popover .compact-action-sheet'
  );
  await expect(menu).toBeVisible();
  await settled(page);
  const at = await box(menu);
  const from = await box(more);
  expect(at.right - at.left).toBeLessThanOrEqual(320);
  expect(at.right).toBeLessThanOrEqual(1180);
  expect(at.bottom).toBeLessThanOrEqual(820);
  // Within a finger of the ⋯ it came from, not at the foot of the screen.
  expect(at.left - from.right).toBeLessThan(44);
  expect(from.left - at.right).toBeLessThan(44);
  expect(at.top - from.bottom).toBeLessThan(44);
});

test('Tablet keeps its modes, tray and Undo in place in every mode', async ({
  page
}) => {
  test.setTimeout(180_000);
  await stubApi(page);
  await page.addInitScript(() =>
    localStorage.setItem('openzcad.layout:v1', 'tablet')
  );
  const width = 1180;
  await page.setViewportSize({ width, height: 820 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .tap();
  const modes = page.locator('.tablet-modes');
  await expect(modes).toBeVisible({ timeout: 60_000 });
  const sheet = page.locator('.compact-sheet');
  const tray = sheet.locator('.compact-tray');
  /** Where the modes, the tray's row and Undo stand. */
  const chrome = async () => {
    const bar = await box(modes);
    const pill = await box(sheet);
    const undo = await box(page.locator('.compact-history'));
    const middle = (pill.top + pill.bottom) / 2;
    const buttons = await tray
      .locator('.compact-tray-button')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const rect = element.getBoundingClientRect();
          return { top: rect.top, bottom: rect.bottom };
        })
      );
    return {
      // Off the window's centre line, in whole pixels. A sub-pixel to the
      // left rounds to -0, which toEqual tells from 0.
      modesOff: Math.round((bar.left + bar.right) / 2 - width / 2) + 0,
      // The header is the same floating row: nothing drawn behind it.
      header: await page
        .locator('.compact-header')
        .evaluate((element) => getComputedStyle(element).backgroundColor),
      // Every button on the pill's middle, and inside it.
      buttonsOff: buttons
        .map(({ top, bottom }) => Math.round((top + bottom) / 2 - middle))
        .filter((off) => off !== 0),
      clipped: buttons.filter(
        ({ top, bottom }) => top < pill.top || bottom > pill.bottom
      ).length,
      height: pill.bottom - pill.top,
      undoOff: Math.round((undo.top + undo.bottom) / 2 - middle) + 0
    };
  };
  const still = {
    modesOff: 0,
    header: 'rgba(0, 0, 0, 0)',
    buttonsOff: [],
    clipped: 0,
    height: 72,
    undoOff: 0
  };
  for (const mode of ['View', 'Tweak', 'Build', 'Assemble', 'Draw']) {
    const choice = modes.getByRole('button', { name: mode, exact: true });
    await choice.tap();
    await expect(choice).toHaveAttribute('aria-pressed', 'true');
    await expect(tray.first()).toBeVisible();
    await settled(page);
    expect(await chrome(), mode).toEqual(still);
  }
  // A sketch keeps them there too.
  await modes.getByRole('button', { name: 'Build', exact: true }).tap();
  await sheet.getByRole('button', { name: 'All tools' }).tap();
  await allToolsTile(page, 'Create', 'Sketch').tap();
  await sheet.getByRole('button', { name: /^Top\b/ }).tap();
  await expect(
    page.getByRole('button', { name: 'Finish sketch' })
  ).toBeVisible();
  await expect(sheet).toHaveAttribute('data-detent', 'peek');
  await settled(page);
  expect(await chrome(), 'a sketch').toEqual(still);
});

test('a configuration is picked with a finger beside its dot, and every button in its row is 44 px', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 390, height: 844 });
  await openBracket(page);
  await openPanel(page, 'Parameters');
  await page.getByRole('button', { name: /^Add configurations/ }).tap();
  await page.getByRole('button', { name: 'Add configuration' }).tap();
  const table = page.locator('.configuration-table');
  await expect(
    table.getByRole('button', { name: 'Delete Configuration 2' })
  ).toBeVisible();
  await table.evaluate((element) => element.scrollIntoView({ block: 'end' }));
  await settled(page);
  // Export is an unseen select over its icon: only its size counts.
  const small = await smallTouchTargets(page, {
    within: '.configuration-table'
  });
  expect(
    small
      .filter(({ hit }) => hit.width < 44 || hit.height < 44)
      .map(({ name, hit }) => `${name} ${hit.width}×${hit.height}`)
  ).toEqual([]);

  // Each row's Export stays in one column, with or without a Delete after it.
  const [first, second] = await Promise.all([
    box(table.getByLabel('Export Default')),
    box(table.getByLabel('Export Configuration 2'))
  ]);
  expect(Math.abs(first.left - second.left)).toBeLessThan(1);

  // A finger beside the 13 px radio picked nothing, or began a rename.
  const pick = table.getByRole('radio', { name: 'Use Configuration 2' });
  const dot = await box(pick);
  await page.touchscreen.tap(
    (dot.left + dot.right) / 2 + 14,
    (dot.top + dot.bottom) / 2 + 14
  );
  await expect(pick).toBeChecked();
  await expect(table.getByLabel('Name of Configuration 2')).not.toBeFocused();
});

test('the guide on an iPad stands clear of the panel rail', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.addInitScript(() =>
    localStorage.setItem('openzcad.layout:v1', 'tablet')
  );
  await page.setViewportSize({ width: 1194, height: 834 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .tap();
  await expect(page.locator('.tablet-modes')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'More', exact: true }).tap();
  await page
    .locator('.compact-sheet')
    .getByRole('button', { name: /^Guide/ })
    .tap();
  const tour = page.locator('.workspace-tour');
  const toggle = tour.getByRole('button', {
    name: /^(Expand|Minimize) modeling guide$/
  });
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  // From the stage's edge the card lay under the rail: a tap on Minimize
  // opened Comments, the rail's last button.
  await settled(page);
  await expectReachable(toggle);
  await toggle.tap();
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expectReachable(
    tour.getByRole('button', { name: 'Close modeling guide' })
  );
  // The scale bar, whose ends showed above and below it, gives it the place.
  await expect(page.locator('.viewport-scale-indicator')).toBeHidden();
});
