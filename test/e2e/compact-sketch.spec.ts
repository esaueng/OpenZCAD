import type { Locator, Page } from '@playwright/test';
import { COMPACT_ENTRIES } from '../../apps/web/src/lib/actions/registry';
import {
  allToolsTile,
  compactModePill,
  expectCompactWorkspace,
  expectReachable,
  preferCompact,
  smallTargets,
  waitForSheetToSettle,
  newCompactProject
} from './compactHelpers';
import {
  expect,
  ghostPlanePoint,
  MODEL_ONLY,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * The sketch in the compact workspace (U12 slice 6): it takes over the
 * shell. The header names the sketch with its solve state and Finish, the
 * mode menu and the panel bar go, the tray is the draw tools, the relations
 * that fit the pick stand as chips on the stage and everything else is on the sheet's pages.
 * Driven by taps only, at the phone sizes the compact frame is built for:
 * no key, hover, right button or double-click reaches a control here.
 */
const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 640 },
  { width: 844, height: 390 }
] as const;

type Size = (typeof SIZES)[number];

async function openCompact(page: Page, size: Size) {
  // No model panel shown: the sheet at rest is the tray alone.
  await stubApi(page, { panelLayout: MODEL_ONLY });
  await preferCompact(page);
  await page.setViewportSize(size);
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
}

function sheet(page: Page) {
  return page.locator('.compact-sheet');
}

function sketchTools(page: Page) {
  return page.getByRole('toolbar', { name: 'Sketch tools' });
}

function finish(page: Page) {
  return page.getByRole('button', { name: 'Finish sketch', exact: true });
}

function status(page: Page) {
  return page.locator('[role="contentinfo"]');
}

/** Sketch from All tools on the Top plane, by taps. */
async function sketchOnTop(page: Page) {
  await page
    .getByRole('group', { name: 'Build tray' })
    .getByRole('button', { name: 'All tools' })
    .tap();
  await allToolsTile(page, 'Create', 'Sketch').tap();
  await sheet(page).getByRole('button', { name: 'Top (XY)' }).tap();
  await expect(sketchTools(page)).toBeVisible({ timeout: 30_000 });
}

interface SketchState {
  objects: { id: string; data: { objectKind: string } }[];
  screen: { x: number; y: number }[];
}

/** The open sketch's entities, and `points` on its plane in client pixels. */
async function sketchState(
  page: Page,
  points: [number, number][] = []
): Promise<SketchState> {
  return page.locator('.viewer-host canvas').evaluate(
    (element, project) =>
      new Promise<SketchState>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-sketch-state', {
            detail: {
              project: project.map(([x, y]) => ({ x, y })),
              resolve: (state: SketchState | null) =>
                resolve(state ?? { objects: [], screen: [] })
            }
          })
        );
      }),
    points
  );
}

async function entityCount(page: Page) {
  return (await sketchState(page)).objects.length;
}

/**
 * Taps each plane point in turn, as a finger would. Each must land on the
 * canvas: not under the sheet, a chip or the header.
 */
async function tapPlane(page: Page, points: [number, number][]) {
  // A page that just closed leaves the sheet sliding back to its row: a
  // point read mid-slide was under it (the flake: the tap landed on the
  // sheet, not the canvas).
  await waitForSheetToSettle(page);
  const { screen } = await sketchState(page, points);
  for (const point of screen) {
    const onCanvas = await page.evaluate(
      ({ x, y }) =>
        Boolean(document.elementFromPoint(x, y)?.closest('.viewer-host')),
      point
    );
    expect(onCanvas, `(${point.x}, ${point.y}) is on the canvas`).toBe(true);
    await page.touchscreen.tap(point.x, point.y);
  }
}

/** A tool in the tray, scrolled into its row's view first. */
async function tapTool(page: Page, name: string | RegExp) {
  const tool = sketchTools(page).getByRole('button', { name, exact: true });
  await tool.scrollIntoViewIfNeeded();
  await expectReachable(tool);
  await tool.tap();
  return tool;
}

async function openAllSketchTools(page: Page) {
  const heading = sheet(page).getByRole('heading', {
    name: 'Sketch',
    exact: true
  });
  if (await heading.isVisible()) return;
  const all = sketchTools(page).getByRole('button', {
    name: 'All sketch tools'
  });
  await all.tap();
  await expect(
    sheet(page).getByRole('heading', { name: 'Sketch' })
  ).toBeVisible();
}

/** A control on the All sketch tools page, scrolled into the sheet's view. */
async function pageControl(page: Page, name: string, within?: Locator) {
  const control = (within ?? sheet(page)).getByRole('button', {
    name,
    exact: true
  });
  await control.scrollIntoViewIfNeeded();
  await expectReachable(control);
  return control;
}

/** Every target in the compact frame at least 44 px either way. */
async function expectLargeTargets(page: Page) {
  expect(
    await smallTargets(
      page,
      '.app-shell[data-shell="compact"] :is(.compact-header, .compact-stage-controls, .compact-sheet:not([hidden]))'
    )
  ).toEqual([]);
}

/**
 * The share of the clear stage's width the canvas takes taps across, read
 * along its middle: no rail stands on it. The plan's floor is 90%.
 */
async function canvasShare(page: Page): Promise<number> {
  return page.evaluate(() => {
    const host = document.querySelector('.viewer-host')!;
    const stage = document
      .querySelector('.app-shell[data-shell="compact"] .viewer-area')!
      .getBoundingClientRect();
    const header = document
      .querySelector('.compact-header')!
      .getBoundingClientRect();
    const chips = document.querySelector('.compact-stage-controls');
    const sheetBox = document.querySelector('.compact-sheet');
    const top = Math.max(stage.top, header.bottom);
    let bottom = stage.bottom;
    for (const element of [chips, sheetBox]) {
      const box = element?.getBoundingClientRect();
      // A side sheet stands beside the stage, not under it.
      if (box && box.width > stage.width * 0.75) {
        bottom = Math.min(bottom, box.top);
      }
    }
    const y = (top + bottom) / 2;
    let hits = 0;
    const samples = 200;
    for (let i = 0; i < samples; i += 1) {
      const x = stage.left + ((i + 0.5) / samples) * stage.width;
      const hit = document.elementFromPoint(x, y);
      if (hit && host.contains(hit)) hits += 1;
    }
    return hits / samples;
  });
}

/** Types `digits` on the keypad by its keys, then applies. */
async function keypadEntry(page: Page, keypad: Locator, digits: string) {
  const toggle = keypad.locator('.keypad-grid-toggle');
  if (
    (await toggle.count()) > 0 &&
    (await toggle.getAttribute('aria-expanded')) === 'false'
  ) {
    await toggle.tap();
  }
  const field = keypad.getByRole('textbox').first();
  const backspace = keypad.getByRole('button', { name: 'Backspace' });
  for (let i = (await field.inputValue()).length; i > 0; i -= 1) {
    await backspace.tap();
  }
  for (const digit of digits) {
    await keypad
      .locator('.keypad-key')
      .filter({ hasText: new RegExp(`^${digit}$`) })
      .tap();
  }
  await expect(field).toHaveValue(digits);
  await keypad.getByRole('button', { name: /^Apply/ }).tap();
  await expect(keypad).toHaveCount(0);
}

/** Waits for the entity count to settle at `count`. */
async function expectEntities(page: Page, count: number) {
  await expect.poll(() => entityCount(page), { timeout: 30_000 }).toBe(count);
}

/** Waits for more entities than `count`, and returns how many there are. */
async function expectMoreThan(page: Page, count: number) {
  await expect
    .poll(() => entityCount(page), { timeout: 30_000 })
    .toBeGreaterThan(count);
  return entityCount(page);
}

/** Two fingers tapped together on the stage: Undo, by default (L02). */
async function twoFingerTap(page: Page) {
  await waitForSheetToSettle(page);
  const header = (await page.locator('.compact-header').boundingBox())!;
  const canvas = (await page.locator('.viewer-host canvas').boundingBox())!;
  const x = canvas.x + canvas.width / 2;
  const y = header.y + header.height + 80;
  for (const point of [
    { x: x - 30, y },
    { x: x + 30, y }
  ]) {
    const onCanvas = await page.evaluate(
      ({ x, y }) =>
        document.elementFromPoint(x, y)?.closest('.viewer-host') !== null,
      point
    );
    expect(onCanvas, `(${point.x}, ${point.y}) is on the canvas`).toBe(true);
  }
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [
      { x: x - 30, y, id: 0 },
      { x: x + 30, y, id: 1 }
    ]
  });
  await cdp.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: []
  });
  await cdp.detach();
}

/** The free degrees the header's solve dot reports, or null. */
async function freedom(page: Page): Promise<number | null> {
  const label = await page
    .getByRole('img', { name: /^Sketch state:/ })
    .getAttribute('aria-label');
  const match = /(\d+) DOF/.exec(label ?? '');
  return match ? Number(match[1]) : null;
}

test.describe('the compact sketch', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const size of SIZES) {
    const smoke = size.width === 360 ? { tag: '@ci-smoke' } : {};
    test(
      `sketches and extrudes by taps alone at ${size.width}×${size.height}`,
      smoke,
      async ({ page }) => {
        test.setTimeout(300_000);
        await openCompact(page, size);
        await sketchOnTop(page);

        // The sketch takes over the shell.
        await expect(finish(page)).toBeVisible();
        await expectReachable(finish(page));
        // No mode pill in the header and no panel bar at the foot.
        await expect(compactModePill(page)).toHaveCount(0);
        await expect(page.getByRole('group', { name: 'Panels' })).toHaveCount(
          0
        );
        await expect(
          page.getByRole('img', { name: /^Sketch state:/ })
        ).toBeVisible();
        await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
        await expect(
          page.getByRole('button', { name: 'Show inspection tools' })
        ).toBeVisible();
        // No rail stands on the stage: the canvas keeps its width.
        expect(await canvasShare(page)).toBeGreaterThanOrEqual(0.9);
        await expectLargeTargets(page);

        // A line chain of two segments, ended by choosing Select.
        await tapTool(page, 'Line');
        await tapPlane(page, [
          [-25, 0],
          [25, 0],
          [22, 14]
        ]);
        await tapTool(page, 'Select');
        let count = await expectMoreThan(page, 1);

        // A rectangle across the first segment.
        await tapTool(page, 'Rectangle');
        await tapPlane(page, [
          [-10, -6],
          [10, 6]
        ]);
        count = await expectMoreThan(page, count);

        // A circle, clear of the rest.
        await tapTool(page, /^Circle:/);
        await tapPlane(page, [
          [20, 24],
          [24, 24]
        ]);
        count = await expectMoreThan(page, count);

        // A fit spline: its type chosen in the tray's own row, never over
        // the canvas, and finished with the tray's ✓.
        const curve = await tapTool(page, /^Curve:/);
        await curve.tap();
        const types = sketchTools(page).getByRole('radiogroup', {
          name: 'Curve type'
        });
        await expect(types).toBeVisible();
        const canvas = (await page
          .locator('.viewer-host canvas')
          .boundingBox())!;
        const sheetBox = (await sheet(page).boundingBox())!;
        const typesBox = (await types.boundingBox())!;
        // Inside the sheet's box: the drawing area stays clear.
        expect(typesBox.y).toBeGreaterThanOrEqual(sheetBox.y - 0.5);
        expect(typesBox.x).toBeGreaterThanOrEqual(sheetBox.x - 0.5);
        expect(canvas.width).toBeGreaterThan(0);
        await expectLargeTargets(page);
        await types.getByRole('radio', { name: 'Fit spline' }).tap();
        await expect(types).toHaveCount(0);
        await tapPlane(page, [
          [-22, 24],
          [-12, 30],
          [-2, 24]
        ]);
        const finishSpline = sketchTools(page).getByRole('button', {
          name: 'Finish spline'
        });
        await expect(finishSpline).toBeVisible();
        await finishSpline.tap();
        await expectMoreThan(page, count);
        await expect(finishSpline).toHaveCount(0);

        // Trim the first segment's end outside the rectangle, before any
        // relation moves it.
        await openAllSketchTools(page);
        await (
          await pageControl(
            page,
            'Trim',
            sheet(page).getByRole('region', { name: 'Modify' })
          )
        ).tap();
        await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
        const before = await entityCount(page);
        const untrimmed = JSON.stringify((await sketchState(page)).objects);
        await tapPlane(page, [[-24, 0]]);
        await expect
          .poll(async () => JSON.stringify((await sketchState(page)).objects), {
            timeout: 30_000
          })
          .not.toBe(untrimmed);

        // Pick the slanted segment: the relations that fit it stand as
        // chips on the stage, and Horizontal holds it.
        await tapTool(page, 'Select');
        await tapPlane(page, [[23.5, 7]]);
        const relations = page.getByRole('toolbar', { name: 'Relations' });
        await expect(relations).toBeVisible({ timeout: 15_000 });
        // Only what applies to a line: no Radius, no Concentric.
        await expect(
          relations.getByRole('button', { name: 'Radius', exact: true })
        ).toHaveCount(0);
        await expect(
          relations.getByRole('button', { name: 'Concentric', exact: true })
        ).toHaveCount(0);
        const horizontal = relations.getByRole('button', {
          name: 'Horizontal',
          exact: true
        });
        await expectReachable(horizontal);
        await expectLargeTargets(page);
        // The header's dot reads the solve: one freedom fewer.
        await expect.poll(() => freedom(page)).not.toBeNull();
        const free = (await freedom(page))!;
        await horizontal.tap();
        await expect
          .poll(() => freedom(page), { timeout: 30_000 })
          .toBe(free - 1);

        // A dimension on the rectangle's top side: its length, typed on
        // the keypad (the length it has, so the rest stays put).
        await tapTool(page, 'Select');
        await tapPlane(page, [[0, 6]]);
        await expect(
          page.getByRole('button', { name: /^Selection: / })
        ).not.toHaveText('Line 2', { timeout: 15_000 });
        await openAllSketchTools(page);
        await expectLargeTargets(page);
        const held = (await freedom(page))!;
        await (await pageControl(page, 'Dimension')).tap();
        const keypad = page.getByRole('dialog', { name: /value$/ });
        await expect(keypad).toBeVisible({ timeout: 30_000 });
        await keypadEntry(page, keypad, '20');
        await expect
          .poll(() => freedom(page), { timeout: 30_000 })
          .toBe(held - 1);

        // Construction, from the page: the next geometry is construction.
        await openAllSketchTools(page);
        const construction = await pageControl(page, 'Construction');
        await construction.tap();
        await expect(construction).toHaveAttribute('aria-pressed', 'true');
        await construction.tap();
        await expect(construction).toHaveAttribute('aria-pressed', 'false');

        // Select all, copy and paste, from the page.
        const all = await entityCount(page);
        expect(all).toBeGreaterThanOrEqual(before);
        await openAllSketchTools(page);
        await (await pageControl(page, 'Select all')).tap();
        await expect(
          page.getByRole('button', { name: `Selection: ${all} entities` })
        ).toBeVisible();
        await (await pageControl(page, 'Copy')).tap();
        await expect(status(page)).toContainText(`Copied ${all} sketch`);
        await (await pageControl(page, 'Paste')).tap();
        await expectEntities(page, all * 2);
        await expect(status(page)).toContainText(`Pasted ${all} sketch`);

        // The selection chip opens the pick's page with the same actions.
        await sheet(page)
          .getByRole('button', { name: 'Close sheet', exact: true })
          .tap();
        await page
          .getByRole('button', { name: `Selection: ${all} entities` })
          .tap();
        await expect(
          sheet(page).getByRole('list', { name: 'Selection actions' })
        ).toBeVisible();
        await expectLargeTargets(page);
        await sheet(page)
          .getByRole('button', { name: 'Close sheet', exact: true })
          .tap();

        // Finish, then Extrude the circle's region from Build's tray.
        await finish(page).tap();
        await expect(
          page.getByRole('button', { name: 'Move or fold inspection tools' })
        ).toBeVisible();
        await expect(sketchTools(page)).toHaveCount(0);
        await expect(compactModePill(page)).toBeVisible();
        await expect(page.getByRole('group', { name: 'Panels' })).toBeVisible();
        const buildTray = sheet(page).getByRole('group', {
          name: 'Build tray'
        });
        await expect(buildTray).toBeVisible();
        await buildTray.getByRole('button', { name: 'Extrude' }).tap();
        const bar = sheet(page).getByRole('group', { name: 'Extrude command' });
        const circleCentre = await page.locator('.viewer-host canvas').evaluate(
          (element) =>
            new Promise<{ x: number; y: number }>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-project-points', {
                  detail: {
                    points: [[20, 24, 0]],
                    resolve: (state: { points: { x: number; y: number }[] }) =>
                      resolve(state.points[0]!)
                  }
                })
              );
            })
        );
        await expect
          .poll(
            async () => {
              if ((await bar.count()) === 0) {
                await page.touchscreen.tap(circleCentre.x, circleCentre.y);
              }
              return bar.count();
            },
            { timeout: 60_000 }
          )
          .toBe(1);
        const row = sheet(page).locator(
          '.compact-command-row .compact-tray-row'
        );
        await row.getByRole('button', { name: /^Extrude options, / }).tap();
        await bar.getByRole('button', { name: 'Distance', exact: true }).tap();
        await keypadEntry(
          page,
          bar.getByRole('dialog', { name: /value$/ }),
          '8'
        );
        const done = row.getByRole('button', { name: 'Done' });
        await expect(done).toBeEnabled({ timeout: 30_000 });
        await done.tap();
        await expect(bar).toHaveCount(0);
        await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
          'data-e2e-rendered-bodies',
          '1',
          { timeout: 60_000 }
        );
      }
    );
  }

  test(
    'reaches every sketch action the registry gives the sketch, by taps',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await openCompact(page, SIZES[0]);
      await sketchOnTop(page);
      // A closed profile, so the modify tools, relations and Extrude are
      // live.
      await tapTool(page, 'Rectangle');
      await tapPlane(page, [
        [-10, -6],
        [10, 6]
      ]);
      await tapTool(page, 'Select');
      await expectMoreThan(page, 0);

      const tray = (name: string | RegExp) => async () =>
        sketchTools(page).getByRole('button', { name, exact: true });
      const typeIn =
        (slot: string | RegExp, group: string, radio: string) => async () => {
          const tool = sketchTools(page).getByRole('button', {
            name: slot,
            exact: true
          });
          await tool.scrollIntoViewIfNeeded();
          // A hold opens the types of a tool that is not live yet.
          const box = (await tool.boundingBox())!;
          await tool.dispatchEvent('pointerdown', {
            button: 0,
            pointerType: 'touch',
            isPrimary: true
          });
          // Held: the row turns into the slot's types.
          expect(box.width).toBeGreaterThanOrEqual(43.5);
          return sketchTools(page)
            .getByRole('radiogroup', { name: group })
            .getByRole('radio', { name: radio, exact: true });
        };
      const onPage = (name: string, region?: string) => async () => {
        if (
          (await sheet(page)
            .getByRole('heading', { name: 'Sketch', exact: true })
            .count()) === 0
        ) {
          await openAllSketchTools(page);
        }
        const scope = region
          ? sheet(page).getByRole('region', { name: region })
          : sheet(page);
        return scope.getByRole('button', { name, exact: true });
      };
      const back = async () => {
        const close = sheet(page).getByRole('button', {
          name: 'Close sheet',
          exact: true
        });
        if ((await close.count()) > 0 && (await close.isVisible())) {
          await close.tap();
        }
        const closeTypes = sketchTools(page).getByRole('button', {
          name: 'Back to the sketch tools'
        });
        if ((await closeTypes.count()) > 0) await closeTypes.tap();
      };
      const routes: Record<string, () => Promise<Locator>> = {
        'sketch-select': tray('Select'),
        'sketch-line': tray('Line'),
        'sketch-arc': tray('Arc'),
        'sketch-circle': tray(/^Circle:/),
        'sketch-rectangle': tray('Rectangle'),
        'sketch-polygon': typeIn('Rectangle', 'Shape type', 'Polygon'),
        'sketch-ellipse': typeIn(/^Curve:/, 'Curve type', 'Ellipse'),
        'sketch-spline': typeIn(/^Curve:/, 'Curve type', 'Fit spline'),
        'sketch-text': tray('Text'),
        'sketch-project': tray('Project edges'),
        'sketch-finish': async () => finish(page),
        'sketch-extrude': onPage('Extrude'),
        'sketch-dimension': onPage('Dimension'),
        'sketch-construction': onPage('Construction'),
        'sketch-trim': onPage('Trim', 'Modify'),
        'sketch-extend': onPage('Extend', 'Modify'),
        'sketch-offset': onPage('Offset', 'Modify'),
        'sketch-select-all': onPage('Select all'),
        'sketch-copy': onPage('Copy'),
        'sketch-paste': onPage('Paste')
      };
      const marked = Object.entries(COMPACT_ENTRIES)
        .filter(
          ([id, surface]) =>
            surface === 'sketch-tray' ||
            surface === 'sketch-sheet' ||
            (surface === 'header' && id.startsWith('sketch-'))
        )
        .map(([id]) => id);
      expect(marked.sort()).toEqual(Object.keys(routes).sort());
      for (const [id, reach] of Object.entries(routes)) {
        const control = await reach();
        await control.scrollIntoViewIfNeeded();
        await expect(control, id).toBeVisible();
        await expectReachable(control);
        if (id !== 'sketch-copy') await expect(control, id).toBeEnabled();
        await back();
      }
    }
  );

  for (const size of [SIZES[1], SIZES[2]]) {
    test(`places a spline by touch at ${size.width}×${size.height}: ✓ once it can finish, the row still, its words on the status line`, async ({
      page
    }) => {
      test.setTimeout(180_000);
      await openCompact(page, size);
      await sketchOnTop(page);

      // A lone line: its open ends are the overview's profile issues, each
      // a row to tap, with Highlight gaps under them, at a finger's size.
      await tapTool(page, 'Line');
      await tapPlane(page, [
        [-20, -4],
        [20, -4]
      ]);
      await tapTool(page, 'Select');
      const drawn = await expectMoreThan(page, 0);
      await openAllSketchTools(page);
      await sheet(page)
        .getByRole('group', { name: 'Sketch tools page' })
        .getByRole('button', { name: 'Settings', exact: true })
        .tap();
      const issues = sheet(page).locator('.sketch-workflow-problems');
      const summary = issues.locator('summary');
      await summary.scrollIntoViewIfNeeded();
      await summary.tap();
      const gaps = issues.getByRole('button', { name: 'Highlight gaps' });
      await gaps.scrollIntoViewIfNeeded();
      await expect(gaps).toBeVisible();
      await expect(issues.locator('li button').first()).toBeVisible();
      await expectLargeTargets(page);
      await sheet(page)
        .getByRole('button', { name: 'Close sheet', exact: true })
        .tap();

      // Fit spline, from the Curve tile's types: the row comes back with
      // the live tile in view, not past the row's end under All sketch
      // tools.
      const curve = await tapTool(page, /^Curve:/);
      await curve.tap();
      await sketchTools(page)
        .getByRole('radiogroup', { name: 'Curve type' })
        .getByRole('radio', { name: 'Fit spline' })
        .tap();
      const live = sketchTools(page).getByRole('button', { name: /^Curve:/ });
      await expect(live).toHaveAttribute('aria-pressed', 'true');
      await expectReachable(live);

      // ✓ waits for a spline it can finish, in a slot held from the start:
      // nothing in the row moves under a finger as it arrives.
      const finishSpline = sketchTools(page).getByRole('button', {
        name: 'Finish spline'
      });
      const select = sketchTools(page).getByRole('button', {
        name: 'Select',
        exact: true
      });
      const row = async () =>
        JSON.stringify([await select.boundingBox(), await live.boundingBox()]);
      const before = await row();
      // The count and a refusal are said on the status line, worded for a
      // finger, never at the pointer, whose label ran off the stage here.
      const said = page.locator('.workspace-toast-body');
      const label = page.locator('.sketch-dim-label');
      await tapPlane(page, [[-22, 10]]);
      await expect(said).toHaveText('Spline · 1 point · tap the next point');
      await expect(said).toBeInViewport({ ratio: 1 });
      await tapPlane(page, [[-12, 16]]);
      await expect(said).toHaveText('Spline · 2 points · tap the next point');
      await expect(finishSpline).toHaveCount(0);
      expect(await row()).toBe(before);
      // The last point again asks to finish two points: refused, and said.
      await tapPlane(page, [[-12, 16]]);
      await expect(said).toHaveText(
        'A spline needs at least three distinct points.'
      );
      await expect(said).toBeInViewport({ ratio: 1 });
      await expect(label).not.toContainText(/points|Enter/);
      expect(await entityCount(page)).toBe(drawn);
      await tapPlane(page, [[-2, 10]]);
      await expect(finishSpline).toBeVisible();
      await expect(said).toHaveText(
        'Spline · 3 points · Finish, or tap the first point to close'
      );
      expect(await row()).toBe(before);
      await expectReachable(finishSpline);
      await finishSpline.tap();
      await expectEntities(page, drawn + 1);
      await expect(finishSpline).toHaveCount(0);
    });
  }

  // The sheet says to tap a plane of the origin: held landscape it stood over
  // all but a sliver of them, and upright Top ran off the screen.
  test('stands the origin’s planes clear of the sheet, and gives the view back', async ({
    page
  }) => {
    test.setTimeout(120_000);
    const [upright, , landscape] = SIZES;
    await openCompact(page, landscape);
    const canvas = page.locator('.viewer-host canvas');
    const onScreen = (points: [number, number, number][]) =>
      canvas.evaluate(
        (element, at) =>
          new Promise<{ x: number; y: number }[]>((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-project-points', {
                detail: {
                  points: at,
                  resolve: (state: { points: { x: number; y: number }[] }) =>
                    resolve(state.points)
                }
              })
            );
          }),
        points
      );
    const chooser = async () => {
      await page
        .getByRole('group', { name: 'Build tray' })
        .getByRole('button', { name: 'All tools' })
        .tap();
      await allToolsTile(page, 'Create', 'Sketch').tap();
      await expect(
        sheet(page).getByRole('button', { name: 'Top (XY)' })
      ).toBeVisible();
    };
    /** Each plane's outer corner, where its name is, and what is on top. */
    const planes = async () => {
      await waitForSheetToSettle(page);
      await waitForStillViewport(page);
      const points = [];
      for (const plane of ['XY', 'XZ', 'YZ'] as const)
        points.push(await ghostPlanePoint(page, plane));
      const at = await onScreen(points);
      return {
        at,
        clear: await page.evaluate(
          (spots) =>
            spots.map(({ x, y }) =>
              Boolean(document.elementFromPoint(x, y)?.closest('.viewer-host'))
            ),
          at
        )
      };
    };
    const [before] = await onScreen([[0, 0, 0]]);
    await chooser();
    await expect
      .poll(async () => (await planes()).clear, { timeout: 20_000 })
      .toEqual([true, true, true]);
    await page.setViewportSize(upright);
    await expect
      .poll(async () => (await planes()).clear, { timeout: 20_000 })
      .toEqual([true, true, true]);
    await page.setViewportSize(landscape);
    await sheet(page).getByRole('button', { name: 'Cancel sketch' }).tap();
    await waitForSheetToSettle(page);
    await expect
      .poll(async () => {
        const [after] = await onScreen([[0, 0, 0]]);
        return Math.hypot(after!.x - before!.x, after!.y - before!.y) < 2;
      })
      .toBe(true);

    await chooser();
    const { at } = await planes();
    await page.touchscreen.tap(at[1]!.x, at[1]!.y);
    await expect(sketchTools(page)).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('.app-shell')).toContainText('Front');
  });

  test('marks its types beside the icon, shows that its row goes on, and covers what scrolls under its page tabs', async ({
    page
  }) => {
    await openCompact(page, SIZES[0]);
    await sketchOnTop(page);
    // The corner mark of a tool with types stood on the last letter of
    // "Circle" and "Curve" once the tray had words (v-iphone-7).
    const marks = await sketchTools(page).evaluate((row) =>
      [...row.querySelectorAll<HTMLElement>('.has-types')].map((tool) => {
        const at = tool.getBoundingClientRect();
        const mark = getComputedStyle(tool, '::before');
        const text = document.createRange();
        text.selectNodeContents(tool.querySelector('.compact-tray-caption')!);
        return {
          word: tool.textContent,
          clear:
            text.getBoundingClientRect().top -
            (at.top + parseFloat(mark.top) + parseFloat(mark.height))
        };
      })
    );
    expect(marks.length).toBeGreaterThanOrEqual(3);
    for (const { word, clear } of marks)
      expect(clear, String(word)).toBeGreaterThanOrEqual(0);
    // Part of a chip shows at the row's end where more follow (iphone-23).
    const cut = await page.locator('.compact-sketch-tools').evaluate((row) => {
      const end = row.getBoundingClientRect().right;
      return [...row.children]
        .map((chip) => chip.getBoundingClientRect())
        .filter((chip) => chip.left < end && chip.right > end + 1)
        .map((chip) => (end - chip.left) / chip.width);
    });
    expect(cut).toHaveLength(1);
    expect(cut[0]).toBeGreaterThan(0.3);
    expect(cut[0]).toBeLessThan(0.7);

    await openAllSketchTools(page);
    await sheet(page)
      .getByRole('group', { name: 'Sketch tools page' })
      .getByRole('button', { name: 'Constraints' })
      .tap();
    await waitForSheetToSettle(page);
    // Rows scrolled past the tabs showed in a strip above them (v-iphone-8).
    const over = await page.locator('.compact-sketch-parts').evaluate((bar) => {
      let body = bar.parentElement!;
      while (body.scrollHeight <= body.clientHeight || body.scrollTop !== 0)
        body = body.parentElement!;
      body.scrollTop = 40;
      const top = body.getBoundingClientRect().top;
      const tabs = bar.firstElementChild!.getBoundingClientRect();
      const seen = [];
      for (let y = Math.ceil(top) + 0.5; y < tabs.top; y += 1)
        for (const x of [tabs.left + 2, tabs.left + tabs.width / 2])
          seen.push(bar.contains(document.elementFromPoint(x, y)));
      return { scrolled: body.scrollTop, seen };
    });
    expect(over.scrolled).toBe(40);
    expect(over.seen.length).toBeGreaterThan(0);
    expect(over.seen).not.toContain(false);
  });

  test('says on screen which relation a refused one fights', async ({
    page
  }) => {
    await openCompact(page, SIZES[0]);
    await sketchOnTop(page);
    await tapTool(page, 'Rectangle');
    await tapPlane(page, [
      [-10, -6],
      [10, 6]
    ]);
    await expectMoreThan(page, 0);
    await tapTool(page, 'Select');
    await tapPlane(page, [[0, 6]]);
    await page
      .getByRole('toolbar', { name: 'Relations' })
      .getByRole('button', { name: 'Parallel', exact: true })
      .tap();
    await tapPlane(page, [[10, 0]]);
    // The card that says it in full is in the pick's page, which is closed.
    await expect(status(page)).toContainText(
      /Parallel was not added: it conflicts with (Horizontal|Vertical) · Rectangle 1 side \d\./,
      { timeout: 30_000 }
    );
  });

  test('gives a relation glyph a finger’s target away from the line it holds', async ({
    page
  }) => {
    await openCompact(page, SIZES[0]);
    await sketchOnTop(page);
    await tapTool(page, 'Rectangle');
    await tapPlane(page, [
      [-10, -6],
      [10, 6]
    ]);
    await expectMoreThan(page, 0);
    await openAllSketchTools(page);
    await sheet(page)
      .getByRole('group', { name: 'Sketch tools page' })
      .getByRole('button', { name: 'Settings' })
      .tap();
    const shown = sheet(page).getByRole('combobox', {
      name: 'Relation glyphs',
      exact: true
    });
    await shown.selectOption('always');
    // The keys under it, one per kind of relation, stood against the menu.
    const menu = (await shown.boundingBox())!;
    const keys = (await sheet(page)
      .locator('.relation-glyph-filter')
      .boundingBox())!;
    expect(keys.y - (menu.y + menu.height)).toBeGreaterThanOrEqual(4);
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();
    await waitForSheetToSettle(page);
    const glyphs = page.locator(
      '.sketch-relation-chip:not([style*="hidden"]) .sketch-relation-glyph'
    );
    await expect(glyphs).toHaveCount(8);
    const reach = await glyphs.evaluateAll((elements) =>
      elements.map((glyph) => {
        const box = glyph.getBoundingClientRect();
        const centre = [box.x + box.width / 2, box.y + box.height / 2] as const;
        const far = (dx: number, dy: number) => {
          let last = 0;
          for (let step = 0.5; step < 40; step += 0.5) {
            const at = document.elementFromPoint(
              centre[0] + dx * step,
              centre[1] + dy * step
            );
            if (at !== glyph) break;
            last = step;
          }
          return last;
        };
        const away = glyph.parentElement!.dataset.away ?? '';
        const [up, down, left, right] = [
          far(0, -1),
          far(0, 1),
          far(-1, 0),
          far(1, 0)
        ];
        return {
          name: glyph.getAttribute('aria-label'),
          away,
          wide: left + right,
          tall: up + down,
          // Towards the geometry: no more than the chip's standoff.
          near: Math.max(
            away.includes('up') ? down : 0,
            away.includes('down') ? up : 0,
            away.includes('left') ? right : 0,
            away.includes('right') ? left : 0
          )
        };
      })
    );
    for (const glyph of reach) {
      expect(glyph.away, String(glyph.name)).not.toBe('');
      expect(glyph.wide, String(glyph.name)).toBeGreaterThanOrEqual(42);
      expect(glyph.tall, String(glyph.name)).toBeGreaterThanOrEqual(42);
      expect(glyph.near, String(glyph.name)).toBeLessThanOrEqual(15);
    }
    // And no further: a browser hands a finger's press to a button up to
    // 10px off, so a tap on a line past that reach took its relation.
    await page.evaluate(() => {
      const presses: string[] = [];
      Object.assign(window, { presses });
      window.addEventListener(
        'pointerdown',
        (event) => presses.push((event.target as Element).tagName),
        true
      );
    });
    let tapped = 0;
    for (let index = 0; index < 8; index += 1) {
      // Found afresh for each: the pick a tap makes can move the glyphs.
      const spot = await glyphs.nth(index).evaluate((glyph) => {
        const box = glyph.getBoundingClientRect();
        for (const [dx, dy] of [
          [-1, 0],
          [1, 0],
          [0, -1],
          [0, 1]
        ] as const) {
          const point = (step: number) => ({
            x: box.x + box.width / 2 + dx * step,
            y: box.y + box.height / 2 + dy * step
          });
          const at = (step: number) => {
            const { x, y } = point(step);
            return document.elementFromPoint(x, y);
          };
          let edge = 0;
          while (edge < 40 && at(edge) === glyph) edge += 0.5;
          if (
            at(edge) instanceof HTMLCanvasElement &&
            at(edge + 5) === at(edge)
          )
            return point(edge + 5);
        }
        return null;
      });
      if (!spot) continue;
      await page.touchscreen.tap(spot.x, spot.y);
      tapped += 1;
    }
    expect(tapped).toBeGreaterThanOrEqual(4);
    expect(
      await page.evaluate(
        () => (window as unknown as { presses: string[] }).presses
      )
    ).toEqual(Array.from({ length: tapped }, () => 'CANVAS'));
  });

  test('keeps Undo and Redo inside the sketch, even an empty one (audit #6)', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await openCompact(page, SIZES[0]);
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    const redo = page.getByRole('button', { name: 'Redo', exact: true });

    // Earlier project work: a finished sketch, the last step in history.
    await sketchOnTop(page);
    await tapTool(page, 'Rectangle');
    await tapPlane(page, [
      [-10, -6],
      [10, 6]
    ]);
    await tapTool(page, 'Select');
    await expectMoreThan(page, 0);
    await finish(page).tap();
    await expect(sketchTools(page)).toHaveCount(0);
    await expect(undo).toBeEnabled();
    await expect(redo).toBeDisabled();

    // A new sketch records nothing until something is drawn: Undo has
    // nothing of its own, and reaches past the sketch by no route.
    await sketchOnTop(page);
    await expectEntities(page, 0);
    await expect(undo).toBeDisabled();
    await expect(redo).toBeDisabled();
    await twoFingerTap(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expect(status(page)).toContainText(
      'Nothing to undo in this sketch · Finish it to undo earlier work.'
    );
    await expectEntities(page, 0);

    // The sketch's own work steps as before, back to where it opened.
    await tapTool(page, 'Line');
    await tapPlane(page, [
      [-20, 12],
      [20, 12]
    ]);
    await tapTool(page, 'Select');
    const drawn = await expectMoreThan(page, 0);
    await expect(undo).toBeEnabled();
    await undo.tap();
    await expectEntities(page, 0);
    await expect(undo).toBeDisabled();
    await expect(redo).toBeEnabled();
    await twoFingerTap(page);
    await expectEntities(page, 0);
    await redo.tap();
    await expectEntities(page, drawn);
    await undo.tap();
    await expectEntities(page, 0);

    // Finished, the earlier sketch is still the step Undo takes: nothing
    // was undone from inside the empty one.
    await finish(page).tap();
    await expect(sketchTools(page)).toHaveCount(0);
    await expect(undo).toBeEnabled();
  });

  test('finishes a spline that ends where it began, open, on its last point again', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await openCompact(page, SIZES[1]);
    await sketchOnTop(page);
    const curve = await tapTool(page, /^Curve:/);
    await curve.tap();
    await sketchTools(page)
      .getByRole('radiogroup', { name: 'Curve type' })
      .getByRole('radio', { name: 'Fit spline' })
      .tap();
    const finishSpline = sketchTools(page).getByRole('button', {
      name: 'Finish spline'
    });
    const drawn = await entityCount(page);
    // A, B, then A again, snapped onto the first point: an open spline
    // that can finish. Its close would add a zero-length chord.
    await tapPlane(page, [
      [-20, 6],
      [0, 16],
      [-20, 6]
    ]);
    await expect(finishSpline).toBeVisible();
    // A once more is the last point again: it finishes the spline open,
    // rather than retrying a close that is refused and hiding Finish.
    await tapPlane(page, [[-20, 6]]);
    await expectEntities(page, drawn + 1);
    const spline = (await sketchState(page)).objects.find(
      (object) => object.data.objectKind === 'spline'
    ) as { data: { closed?: boolean; points: unknown[] } } | undefined;
    expect(spline?.data.points).toHaveLength(3);
    expect(spline?.data.closed ?? false).toBe(false);
    await expect(finishSpline).toHaveCount(0);
  });

  test('keeps Enter, a text draft and the pick true to what is on the sketch', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await openCompact(page, SIZES[0]);
    await sketchOnTop(page);
    await tapTool(page, 'Rectangle');
    await tapPlane(page, [
      [-10, -6],
      [10, 6]
    ]);
    await tapTool(page, 'Select');
    const drawn = await expectMoreThan(page, 0);

    // A paste undone takes its entities, and so the pick, away: the chip
    // and Copy read the live pick, not the ids the session still names.
    await openAllSketchTools(page);
    await (await pageControl(page, 'Select all')).tap();
    await (await pageControl(page, 'Copy')).tap();
    await (await pageControl(page, 'Paste')).tap();
    await expectEntities(page, drawn * 2);
    const chip = page.getByRole('button', { name: /^Selection: / });
    await expect(chip).toHaveAccessibleName(`Selection: ${drawn} entities`);
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();
    await page.getByRole('button', { name: 'Undo', exact: true }).tap();
    await expectEntities(page, drawn);
    await expect(chip).toHaveCount(0);
    await openAllSketchTools(page);
    await expect(await pageControl(page, 'Copy')).toBeDisabled();
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();

    // Enter on All sketch tools opens its page; it does not finish the
    // spline being placed.
    const curve = await tapTool(page, /^Curve:/);
    await curve.tap();
    await sketchTools(page)
      .getByRole('radiogroup', { name: 'Curve type' })
      .getByRole('radio', { name: 'Fit spline' })
      .tap();
    await tapPlane(page, [
      [-22, 24],
      [-12, 30],
      [-2, 24]
    ]);
    const finishSpline = sketchTools(page).getByRole('button', {
      name: 'Finish spline'
    });
    await expect(finishSpline).toBeVisible();
    await sketchTools(page)
      .getByRole('button', { name: 'All sketch tools' })
      .focus();
    await page.keyboard.press('Enter');
    await expect(
      sheet(page).getByRole('heading', { name: 'Sketch', exact: true })
    ).toBeVisible();
    expect(await entityCount(page)).toBe(drawn);
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();
    await expect(finishSpline).toBeVisible();
    await finishSpline.tap();
    await expectEntities(page, drawn + 1);

    // Enter on the type the chooser opens on finishes the spline, as on
    // the rail's type strip: it does not re-arm Fit spline and drop the
    // points placed.
    await tapPlane(page, [
      [-22, 36],
      [-12, 42],
      [-2, 36]
    ]);
    await expect(finishSpline).toBeVisible();
    await curve.tap();
    const fitTile = sketchTools(page)
      .getByRole('radiogroup', { name: 'Curve type' })
      .getByRole('radio', { name: 'Fit spline' });
    await expect(fitTile).toBeFocused();
    await page.keyboard.press('Enter');
    await expectEntities(page, drawn + 2);
    await expect(finishSpline).toHaveCount(0);
    const splines = (await sketchState(page)).objects.filter(
      ({ data }) => data.objectKind === 'spline'
    ) as unknown as { data: { points: unknown[] } }[];
    expect(splines.at(-1)!.data.points).toHaveLength(3);
    await sketchTools(page)
      .getByRole('button', { name: 'Back to the sketch tools' })
      .tap();

    // Select all, unavailable while Offset collects its picks, says why on
    // a tap: a phone has no hover to show its title.
    await openAllSketchTools(page);
    const offset = await pageControl(
      page,
      'Offset',
      sheet(page).getByRole('region', { name: 'Modify' })
    );
    await offset.tap();
    await expect(offset).toHaveAttribute('aria-pressed', 'true');
    const selectAll = await pageControl(page, 'Select all');
    await expect(selectAll).toHaveAttribute('aria-disabled', 'true');
    // A finger on it: Playwright's own tap waits for an enabled control.
    const at = (await selectAll.boundingBox())!;
    await page.touchscreen.tap(at.x + at.width / 2, at.y + at.height / 2);
    const why = sheet(page).getByRole('status').filter({
      hasText: 'Finish or cancel Offset first.'
    });
    await expect(why).toBeVisible();
    await expectReachable(why);
    expect(await entityCount(page)).toBe(drawn + 2);
    await offset.scrollIntoViewIfNeeded();
    await offset.tap();
    await expect(offset).toHaveAttribute('aria-pressed', 'false');
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();

    // A text draft outlives its card closing, and Text brings it back.
    await tapTool(page, 'Text');
    const card = page.getByRole('form', { name: 'Place text' });
    await expect(card).toBeVisible();
    await card.getByLabel('Text', { exact: true }).fill('AB');
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();
    await expect(card).toBeHidden();
    await tapTool(page, 'Text');
    await expect(card).toBeVisible();
    await expect(card.getByLabel('Text', { exact: true })).toHaveValue('AB');
  });
});
