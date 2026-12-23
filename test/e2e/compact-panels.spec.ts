import {
  addDatumAxis,
  addDatumPlane,
  addPrimitiveFeature,
  addReferenceImage,
  addSketchFeature,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type ArtifactId,
  type ProjectDocument,
  type ReferenceImageId
} from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  chooseCompactMode,
  dropTapAfterFling,
  expectReachable,
  openCompactSearch,
  smallTargets,
  newCompactProject
} from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * The compact workspace's panels, selection sheet and action sheets (U12
 * slice 5), driven by touch alone: taps, swipes and holds, never a key, a
 * hover, a right button or a double-click.
 *
 * Each `reached(id)` names the registry action the steps just above it ran.
 * `lib/actions/registry.test.ts` reads them: every action this slice marks
 * as reached from the panel, selection or action sheet must be one of them.
 */
function reached(action: string) {
  void action;
}

/**
 * An action these sheets also run whose compact home is another surface
 * (View's tray, slice 7): named for the reader, not counted as reached here.
 */
function alsoReached(action: string) {
  void action;
}

const LAYOUT_KEY = 'openzcad.layout:v1';

async function preferCompact(page: Page) {
  await page.addInitScript((key) => {
    if (!sessionStorage.getItem('compact-seeded')) {
      sessionStorage.setItem('compact-seeded', '1');
      localStorage.setItem(key, 'compact');
    }
  }, LAYOUT_KEY);
}

async function openCompactProject(
  page: Page,
  document: ProjectDocument | null = null
) {
  await stubApi(page);
  if (document) {
    // A stubbed create opens this document.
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
  }
  await preferCompact(page);
  await page.goto('/');
  await newCompactProject(page);
}

const sheet = (page: Page) => page.locator('.compact-sheet');

/** Runs a command-bar row from More › Search, by taps. */
async function searchAndTap(page: Page, query: string, option: RegExp) {
  await openCompactSearch(page, { tap: true });
  const field = page.getByRole('combobox', { name: 'Search commands' });
  await expect(field).toBeFocused();
  await field.fill(query);
  await page.getByRole('option', { name: option }).first().tap();
}

async function placeBox(page: Page) {
  await searchAndTap(page, 'Box', /^Box/);
  const bar = sheet(page).getByRole('group', { name: 'Box command' });
  const done = bar.getByRole('button', { name: /Done/ });
  await expect(done).toBeEnabled({ timeout: 30_000 });
  await done.tap();
  await expect(bar).toHaveCount(0);
}

/** A finger on the screen, through the browser's own touch input. */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }]
    });
  return { send, detach: () => cdp.detach() };
}

/** Swipes the row's face across by `dx` pixels, from `from` on it. */
async function swipe(
  page: Page,
  row: Locator,
  dx: number,
  from = '.compact-row-main'
) {
  await row.scrollIntoViewIfNeeded();
  const box = (await row.locator(from).boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const touch = await finger(page);
  await touch.send('touchStart', x, y);
  for (let step = 1; step <= 8; step += 1) {
    await touch.send('touchMove', x + (dx * step) / 8, y);
  }
  await touch.send('touchEnd');
  await touch.detach();
}

/** Holds a finger still at a point until the action sheet opens. */
async function holdAt(page: Page, x: number, y: number) {
  // The last sheet fades out first: still drawn, it is no sign of this one.
  await expect(page.locator('.compact-action-sheet-scrim')).toHaveCount(0);
  const touch = await finger(page);
  await touch.send('touchStart', x, y);
  const actions = page.locator(
    '.compact-action-sheet-scrim:not(.closing) .compact-action-sheet'
  );
  await expect(actions).toBeVisible({ timeout: 10_000 });
  await touch.send('touchEnd');
  await touch.detach();
  return actions;
}

/**
 * A long press on the model, as the browser reports one: a touch
 * `contextmenu` (Chrome on Android fires it; the viewer's own touch layer
 * opens the same menu where the browser fires none). A finger held through
 * this harness's touch input lifts outside the canvas once the sheet is up,
 * which the viewer never hears, so the model takes the browser's route.
 */
async function holdModel(page: Page, x: number, y: number) {
  await expect(page.locator('.compact-action-sheet-scrim')).toHaveCount(0);
  await page.locator('.viewer-host canvas').evaluate(
    (element, point) => {
      element.dispatchEvent(
        new PointerEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: point.x,
          clientY: point.y,
          pointerType: 'touch'
        })
      );
    },
    { x, y }
  );
  const actions = page.locator(
    '.compact-action-sheet-scrim:not(.closing) .compact-action-sheet'
  );
  await expect(actions).toBeVisible();
  return actions;
}

/**
 * A hold on a face of the model, near `around`: the first of a few nearby
 * points whose menu is a face's. A hold resolves an edge within a
 * fingertip of the point, and where the model's edges fall on screen moves
 * with its framing (a shorter sheet frames it taller), so a fixed point
 * can land on an edge. Each menu that is not a face's is cancelled.
 */
async function holdFace(page: Page, around: { x: number; y: number }) {
  for (const [dx, dy] of [
    [0, 0],
    [0, 32],
    [0, -32],
    [32, 0],
    [-32, 0],
    [0, 64],
    [0, -64]
  ] as const) {
    const point = { x: around.x + dx, y: around.y + dy };
    const actions = await holdModel(page, point.x, point.y);
    const look = actions.getByRole('menuitem', { name: 'Look at face' });
    if ((await look.count()) > 0) return { actions, point };
    await actions.getByRole('menuitem', { name: 'Cancel' }).tap();
    await expect(actions).toHaveCount(0);
  }
  throw new Error(`No hold near ${JSON.stringify(around)} lands on a face`);
}

async function holdRow(page: Page, row: Locator) {
  await row.scrollIntoViewIfNeeded();
  const box = (await row.locator('.compact-row-main').boundingBox())!;
  return holdAt(page, box.x + box.width / 2, box.y + box.height / 2);
}

/** The action sheet's fade at rest, so its box is where it stays. */
function settledSheet(page: Page) {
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

/** A point on the stage clear of the model and the floating controls. */
async function emptyStagePoint(page: Page) {
  const stage = (await page.locator('.viewer-host canvas').boundingBox())!;
  return { x: stage.x + 20, y: stage.y + 72 };
}

/**
 * The middle of the model's front face on the page: a tap there takes the
 * face, well clear of its edges, wherever the opening fit framed the model.
 */
async function modelCenter(page: Page) {
  type Projection = {
    box: { min: number[]; max: number[] } | null;
    points: { x: number; y: number }[];
  };
  const canvas = page.locator('.viewer-host canvas');
  const project = (points: [number, number, number][]) =>
    canvas.evaluate(
      (element, list) =>
        new Promise<Projection>((resolve) => {
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-project-points', {
              detail: { points: list, resolve }
            })
          );
        }),
      points
    );
  const { box } = await project([]);
  expect(box, 'the model has bounds').not.toBeNull();
  const { min, max } = box!;
  const front: [number, number, number] = [
    (min[0]! + max[0]!) / 2,
    min[1]!,
    (min[2]! + max[2]!) / 2
  ];
  const [point] = (await project([front])).points;
  return { x: point!.x, y: point!.y };
}

/** Where the stage's own controls stand: the handles' value and mode chips. */
function stageControlRects(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        '.viewer-area button, [data-testid^="direct-manipulation"]'
      )
    ].map((element) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return [x, y, width, height].map(Math.round).join(',');
    })
  );
}

/**
 * A point on the model that a tap picks: its middle, or the nearest point to
 * it that a fingertip's width away still lands on the canvas. A picked
 * face's handles stand their value chips on the model, and a tap on one
 * opens the keypad rather than picking. The chips are read once they stand
 * still, so none moves under the point after it is chosen.
 */
async function modelPoint(page: Page) {
  let last = '';
  await expect
    .poll(
      async () => {
        const now = JSON.stringify(await stageControlRects(page));
        const still = now === last;
        last = now;
        return still;
      },
      { intervals: [300] }
    )
    .toBe(true);
  const center = await modelCenter(page);
  const point = await page
    .locator('.viewer-host canvas')
    .evaluate((canvas, middle) => {
      const reach = 16;
      const clear = (x: number, y: number) =>
        [-reach, 0, reach].every((dx) =>
          [-reach, 0, reach].every(
            (dy) => document.elementFromPoint(x + dx, y + dy) === canvas
          )
        );
      const offsets: [number, number][] = [];
      for (let dx = -64; dx <= 64; dx += 16) {
        for (let dy = -48; dy <= 48; dy += 16) offsets.push([dx, dy]);
      }
      offsets.sort(
        ([ax, ay], [bx, by]) => ax * ax + ay * ay - bx * bx - by * by
      );
      for (const [dx, dy] of offsets) {
        if (clear(middle.x + dx, middle.y + dy)) {
          return { x: middle.x + dx, y: middle.y + dy };
        }
      }
      return null;
    }, center);
  expect(point, 'a point on the model clear of the handles').not.toBeNull();
  return point!;
}

/** The bottom panel bar, which switches panels outside a sketch. */
const panelBar = (page: Page) => page.getByRole('group', { name: 'Panels' });

/** The panel bar's button for one panel. */
const panelButton = (page: Page, name: string) =>
  panelBar(page).getByRole('button', { name, exact: true });

/** The panel bar's first panel, History, opens in the sheet. */
async function openHistory(page: Page) {
  await panelButton(page, 'History').tap();
  await expect(
    sheet(page).getByRole('tabpanel', { name: 'History' })
  ).toBeVisible();
  await expect(panelButton(page, 'History')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  // The bar switches panels: the page draws no segments of its own.
  await expect(
    sheet(page).getByRole('tablist', { name: 'Panels' })
  ).toHaveCount(0);
}

/**
 * What a finger lands on across the bottom panel bar once the panel's rows
 * have scrolled to their end: at its corners and its middle. Null where it
 * lands on the bar (or anything else outside the panel); a row's class
 * where a row shows through. `scroll: false` reads the list where the
 * user's own scrolling left it instead of setting it to its end.
 */
function aroundTabs(page: Page, { scroll = true } = {}) {
  return page.evaluate((scrollToEnd) => {
    const tabs = document.querySelector('.compact-tabs[aria-label="Panels"]')!;
    const body = document
      .querySelector('.compact-sheet .compact-panel-body')!
      .closest<HTMLElement>('.compact-sheet-body')!;
    if (scrollToEnd) body.scrollTop = body.scrollHeight;
    const box = tabs.getBoundingClientRect();
    const hits = [
      [box.left + 3, box.top + 3],
      [box.right - 3, box.bottom - 3],
      [box.left + box.width / 2, box.top + box.height / 2]
    ].map(([x, y]) => {
      const hit = document.elementFromPoint(x!, y!);
      return hit?.closest('.compact-panel-body') ? hit.className : null;
    });
    const rows = body.querySelectorAll('.compact-row');
    return {
      scrolled: body.scrollTop,
      end: body.scrollHeight - body.clientHeight,
      lastRowBottom: rows[rows.length - 1]?.getBoundingClientRect().bottom,
      barTop: box.top,
      hits
    };
  }, scroll);
}

async function closeSheet(page: Page) {
  await sheet(page).getByRole('button', { name: 'Close sheet' }).tap();
  await expect(sheet(page).locator('[data-page="panels"]')).toHaveCount(0);
}

const PANELS = [
  ['History'],
  ['Objects'],
  ['Parameters'],
  ['Revisions'],
  ['Diagnostics'],
  ['Comments']
] as const;

/** The bottom panel bar's panels: every one but Diagnostics. */
const BAR_PANELS = PANELS.map(([title]) => title).filter(
  (title) => title !== 'Diagnostics'
);

test.describe('the compact workspace panels', () => {
  test.use({ hasTouch: true, isMobile: true });
  // The row swipes here end in taps CI's Linux Chromium drops.
  test.beforeEach(({ page }) => dropTapAfterFling(page));

  for (const size of [
    { width: 390, height: 844 },
    { width: 360, height: 640 }
  ]) {
    const smoke = size.width === 390 ? { tag: '@ci-smoke' } : {};
    test(
      `opens every panel from More and from the command bar at ${size.width}×${size.height}`,
      smoke,
      async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(size);
        await openCompactProject(page);
        const layoutBefore = await page.evaluate(() =>
          localStorage.getItem('openzcad-panel-layout:v1')
        );
        await placeBox(page);

        // History opens the sheet; the bottom panel bar switches between
        // the panels (Diagnostics is the header's warning
        // count's and the command bar's, below).
        await openHistory(page);
        const tabs = panelBar(page);
        await expect(tabs.getByRole('button')).toHaveCount(BAR_PANELS.length);
        for (const title of BAR_PANELS) {
          const tab = panelButton(page, title);
          if ((await tab.getAttribute('aria-pressed')) !== 'true') {
            await tab.tap();
          }
          await expect(tab).toHaveAttribute('aria-pressed', 'true');
          await expect(
            sheet(page).getByRole('tabpanel', { name: title })
          ).toBeVisible();
          // Its word, whole, under every button; a finger's size on every
          // button, the inactive ones too (at 360px segments shrank to 31px).
          await expect(tab).toHaveText(title);
          expect(
            await tab
              .locator('.compact-tab-label')
              .evaluate((label) => label.scrollWidth <= label.clientWidth),
            `${title}'s word is whole`
          ).toBe(true);
          expect(
            await tabs.getByRole('button').evaluateAll((all) =>
              all
                .map((each) => {
                  const box = each.getBoundingClientRect();
                  return { name: each.getAttribute('aria-label'), box };
                })
                .filter(({ box }) => box.width < 44 || box.height < 44)
                .map(
                  ({ name, box }) =>
                    `${name} ${Math.round(box.width)}×${Math.round(box.height)}`
                )
            ),
            `tabs under 44 px with ${title} open`
          ).toEqual([]);
        }
        // The sheet shuts as it opened: Hide or show the model panels.
        await closeSheet(page);
        reached('panels-hide-all');

        // Each panel has a command-bar row of its own; the bar marks the
        // one it opened (Diagnostics has no button there).
        for (const [title] of PANELS) {
          await searchAndTap(page, title, new RegExp(`^${title}`));
          await expect(
            sheet(page).getByRole('tabpanel', { name: title })
          ).toBeVisible();
          const pressed = tabs.locator('button[aria-pressed="true"]');
          if (title === 'Diagnostics') {
            await expect(pressed).toHaveCount(0);
          } else {
            await expect(pressed).toHaveCount(1);
            await expect(pressed).toHaveAccessibleName(title);
          }
        }
        // Every panel, from More and from its own row.
        reached('panel-history');
        reached('panel-objects');
        reached('panel-parameters');
        reached('panel-revisions');
        reached('panel-diagnostics');
        reached('panel-comments');
        await closeSheet(page);

        // The regular workspace's panel layout was never rewritten.
        expect(
          await page.evaluate(() =>
            localStorage.getItem('openzcad-panel-layout:v1')
          )
        ).toBe(layoutBefore);
      }
    );
  }

  test(
    'edits, suppresses, rolls back, renames and deletes History steps by touch',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(150_000);
      await page.setViewportSize({ width: 360, height: 640 });
      await openCompactProject(page);
      await placeBox(page);
      await placeBox(page);
      await placeBox(page);
      await openHistory(page);
      const rows = sheet(page).locator('.compact-row');
      await expect(rows).toHaveCount(3);
      // Scrolled to their end, the rows stay in the sheet: none shows
      // through the panel bar under it. The page lost its segment strip to
      // the bar, and History as text its row to the page's head, so three
      // rows may no longer scroll at all: what counts is that the list is
      // at its end, its last row above the bar, and nothing shows through.
      const around = await aroundTabs(page);
      expect(around.scrolled).toBeGreaterThanOrEqual(around.end - 1);
      expect(around.lastRowBottom).toBeLessThanOrEqual(around.barTop);
      expect(around.hits).toEqual([null, null, null]);
      await page.evaluate(() => {
        document
          .querySelector('.compact-sheet .compact-panel-body')!
          .closest('.compact-sheet-body')!.scrollTop = 0;
      });
      const first = rows.nth(0);
      const second = rows.nth(1);
      const firstName = (await first
        .locator('.compact-row-name')
        .textContent())!.trim();
      const secondName = (await second
        .locator('.compact-row-name')
        .textContent())!.trim();

      // Swipe left: Suppress.
      await swipe(page, second, -170);
      await second
        .getByRole('button', { name: `Suppress ${secondName}` })
        .tap();
      await expect(second).toHaveClass(/is-suppressed/);
      // The row's long press offers it too, without a swipe.
      let actions = await holdRow(page, second);
      await expect(actions).toHaveAccessibleName(secondName);
      await actions.getByRole('menuitem', { name: 'Resume' }).tap();
      await expect(actions).toHaveCount(0);
      await expect(second).not.toHaveClass(/is-suppressed/);
      reached('feature-suppress');

      // Swipe right: Roll back to here, then resume.
      await swipe(page, first, 120);
      await first
        .getByRole('button', { name: `Roll back to ${firstName}` })
        .tap();
      await expect(second).toHaveClass(/is-paused/);
      await sheet(page)
        .getByRole('button', { name: 'Resume full history' })
        .tap();
      await expect(second).not.toHaveClass(/is-paused/);
      reached('history-rollback');

      // The long press holds the row's whole menu, Duplicate among it
      // (which covers Move and Mirror steps, and says so on a Box).
      actions = await holdRow(page, first);
      await expect(
        actions.getByRole('menuitem', { name: /^Duplicate/ })
      ).toBeDisabled();
      await actions.getByRole('menuitem', { name: 'Rename' }).tap();
      const field = sheet(page).getByRole('textbox', {
        name: `Rename ${firstName}`
      });
      await expect(field).toBeFocused();
      await field.fill('Base plate');
      // Leaving the field keeps the name, as a phone's keyboard does. Not
      // by a tap on the sheet's title: it sits in the grabber, whose tap
      // moves the sheet between peek and half.
      await field.blur();
      await expect(first.locator('.compact-row-name')).toHaveText('Base plate');
      reached('feature-rename');

      actions = await holdRow(page, first);
      await actions.getByRole('menuitem', { name: 'Hide body' }).tap();
      actions = await holdRow(page, first);
      await expect(
        actions.getByRole('menuitem', { name: 'Show body' })
      ).toBeVisible();
      await actions.getByRole('menuitem', { name: 'Cancel' }).tap();
      await expect(actions).toHaveCount(0);
      alsoReached('body-visibility');

      // The menu moves a step one place: the second up, then back down.
      actions = await holdRow(page, second);
      await expect(
        actions.getByRole('menuitem', { name: 'Move down' })
      ).toBeVisible();
      await actions.getByRole('menuitem', { name: 'Move up' }).tap();
      await expect(actions).toHaveCount(0);
      await expect(rows.nth(0).locator('.compact-row-name')).toHaveText(
        secondName
      );
      actions = await holdRow(page, rows.nth(0));
      await expect(
        actions.getByRole('menuitem', { name: 'Move up' })
      ).toHaveCount(0);
      await actions.getByRole('menuitem', { name: 'Move down' }).tap();
      await expect(actions).toHaveCount(0);
      await expect(rows.nth(0).locator('.compact-row-name')).toHaveText(
        'Base plate'
      );
      reached('feature-reorder');

      // Swipe left: Delete.
      const last = rows.nth(2);
      const lastName = (await last
        .locator('.compact-row-name')
        .textContent())!.trim();
      await swipe(page, last, -170);
      await last.getByRole('button', { name: `Delete ${lastName}` }).tap();
      await expect(rows).toHaveCount(2);
      reached('feature-delete');

      // A tap opens the step's edit: the panel gives way to its form, and
      // so does More, which Panels was opened from. Nothing covers it.
      await second.locator('.compact-row-main').tap();
      await expect(sheet(page).locator('[data-page]')).toHaveCount(0);
      await expect(sheet(page)).toHaveAttribute('data-detent', /half|full/);
      const form = sheet(page).locator('.compact-sheet-body:not([data-page])');
      await expect(form).toBeVisible();
      const inspector = form.getByRole('region', { name: 'Feature inspector' });
      await expect(inspector).toBeVisible();
      await expect(
        inspector.getByRole('heading', { name: secondName })
      ).toBeVisible();
      await expect(
        sheet(page).getByRole('heading', { name: 'More' })
      ).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: `Selection: ${secondName}` })
      ).toBeVisible();
      reached('feature-edit');
    }
  );

  // Review of #2712: three steps no longer overflow the sheet, so the
  // case above stopped proving the list scrolls. Enough of them must, and
  // the last is then reached and taken by a finger above the panel bar.
  test('scrolls a long History to its last step, above the bar and tappable', async ({
    page
  }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 360, height: 640 });
    await openCompactProject(page);
    const steps = 9;
    for (let step = 0; step < steps; step += 1) await placeBox(page);
    await openHistory(page);
    const rows = sheet(page).locator('.compact-row');
    await expect(rows).toHaveCount(steps);
    // Scrolled by input, as a hand would (review of #2712): the list, not
    // the viewport behind it, takes it.
    const list = sheet(page)
      .locator('.compact-sheet-body')
      .filter({
        has: page.locator('.compact-panel-body')
      });
    const box = (await rows.first().boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await expect(async () => {
      await page.mouse.wheel(0, 400);
      expect(
        await list.evaluate(
          (body) => body.scrollHeight - body.clientHeight - body.scrollTop
        )
      ).toBeLessThanOrEqual(1);
    }).toPass();
    const around = await aroundTabs(page, { scroll: false });
    // It had to scroll, by more than a row, to reach its end.
    expect(around.end).toBeGreaterThan(44);
    expect(around.scrolled).toBeGreaterThanOrEqual(around.end - 1);
    expect(around.lastRowBottom).toBeLessThanOrEqual(around.barTop);
    expect(around.hits).toEqual([null, null, null]);
    const last = rows.nth(steps - 1);
    const lastName = (await last
      .locator('.compact-row-name')
      .textContent())!.trim();
    const face = last.locator('.compact-row-main');
    await expectReachable(face);
    await face.tap();
    const inspector = sheet(page).getByRole('region', {
      name: 'Feature inspector'
    });
    await expect(inspector).toBeVisible();
    await expect(
      inspector.getByRole('heading', { name: lastName })
    ).toBeVisible();
  });

  // Review of #2712: held landscape on a 360pt-wide phone, with Comments in
  // the bar each tab is about 70px, and "Parameters" beside its icon ran
  // past its button. Names give way to icons alone; each keeps its name.
  test('keeps every panel’s name inside its tab, landscape at 360 × 320', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 320 });
    await openCompactProject(page);
    const tabs = panelBar(page);
    await expect(tabs.getByRole('button')).toHaveCount(BAR_PANELS.length);
    for (const title of BAR_PANELS) {
      await expect(panelButton(page, title)).toBeVisible();
    }
    const spills = await tabs.getByRole('button').evaluateAll((all) =>
      all.flatMap((button) => {
        const box = button.getBoundingClientRect();
        const label = button.querySelector<HTMLElement>('.compact-tab-label');
        const parts = [
          ...button.querySelectorAll<HTMLElement | SVGElement>('svg'),
          ...(label && getComputedStyle(label).display !== 'none'
            ? [label]
            : [])
        ];
        const out = parts.filter((part) => {
          const inner = part.getBoundingClientRect();
          return inner.left < box.left - 0.5 || inner.right > box.right + 0.5;
        });
        const cut =
          label !== null &&
          getComputedStyle(label).display !== 'none' &&
          label.scrollWidth > label.clientWidth + 1;
        return out.length > 0 || cut || box.width < 44 || box.height < 44
          ? [
              `${button.getAttribute('aria-label')} ${Math.round(box.width)}×${Math.round(box.height)}`
            ]
          : [];
      })
    );
    expect(spills).toEqual([]);
    expect(
      await tabs
        .getByRole('button')
        .evaluateAll((all) =>
          all.every(
            (button) =>
              button.scrollWidth <= button.clientWidth + 1 &&
              button.parentElement!.scrollWidth <=
                button.parentElement!.clientWidth + 1
          )
        )
    ).toBe(true);
    // Wide enough, the names stand beside their icons again.
    await page.setViewportSize({ width: 956, height: 440 });
    await expect(
      panelButton(page, 'Parameters').locator('.compact-tab-label')
    ).toBeVisible();
  });

  test('takes a finger in Parameters and Revisions at 360px, with whole names and values', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 640 });
    await openCompactProject(page);
    await placeBox(page);
    await openHistory(page);
    await panelButton(page, 'Parameters').tap();
    const panel = sheet(page).getByRole('tabpanel', { name: 'Parameters' });
    for (const [name, expression] of [
      ['wall_thickness', '12.5 mm + 3 mm'],
      ['h', '120 mm']
    ] as const) {
      await panel
        .getByRole('textbox', { name: 'New parameter name' })
        .fill(name);
      await panel
        .getByRole('textbox', { name: 'New parameter expression' })
        .fill(expression);
      await panel.getByRole('button', { name: 'Add parameter' }).tap();
      await expect(
        panel.getByRole('button', {
          name: `More actions for parameter ${name}`
        })
      ).toBeVisible();
    }
    // Away from the rows, so nothing there is hovered: the panel's own
    // top corner, which neither scrolls it nor holds a control (the
    // sheet's title is the grabber, whose tap moves the sheet; the panel
    // bar's Parameters would shut the panel).
    await panel.tap({ position: { x: 2, y: 2 } });
    expect(
      await smallTargets(page, '.compact-panel-list.is-parameters')
    ).toEqual([]);
    // Each name, expression and value whole: at 360px the regular row gave
    // the name a letter's width ("h" drew 2px wide).
    const cut = await panel.evaluate((root) =>
      [
        ...root.querySelectorAll<HTMLElement>(
          '.param-row :is(.param-name-button, .param-readable-name > *, .param-expression, .param-value-text:not(:empty))'
        )
      ]
        .filter(
          (element) =>
            element.clientWidth < 6 ||
            element.scrollWidth > element.clientWidth + 1
        )
        .map(
          (element) =>
            `${element.className} "${(element as HTMLInputElement).value ?? element.textContent}" ${element.scrollWidth}/${element.clientWidth}`
        )
    );
    expect(cut).toEqual([]);
    // One line a parameter: the name, its field and its type side by side.
    const row = panel.locator('.param-swipe').filter({
      has: page.getByRole('button', { name: 'More actions for parameter h' })
    });
    const [nameBox, fieldBox] = await Promise.all([
      row.locator('.param-name-button').boundingBox(),
      row.locator('.param-expression').boundingBox()
    ]);
    const fieldMiddle = fieldBox!.y + fieldBox!.height / 2;
    expect(fieldMiddle).toBeGreaterThan(nameBox!.y);
    expect(fieldMiddle).toBeLessThan(nameBox!.y + nameBox!.height);
    // Its actions are not icons on it: the name opens its menu.
    await row.locator('.param-name-button').tap();
    const menu = page.locator(
      '.compact-action-sheet-scrim:not(.closing) .compact-action-sheet'
    );
    await expect(menu).toHaveAccessibleName('h');
    await menu.getByRole('menuitem', { name: 'Hide from Tweak' }).tap();
    await expect(menu).toHaveCount(0);
    // Swiped left, the row uncovers Tweak (now off) and Delete; a tap
    // deletes.
    await swipe(page, row, -170, '.param-name-button');
    await expect(
      row.getByRole('button', { name: 'Show h in Tweak mode' })
    ).toHaveAttribute('aria-pressed', 'false');
    const remove = row.getByRole('button', { name: 'Delete parameter h' });
    await expectReachable(remove);
    await remove.tap();
    await expect(
      panel.getByRole('button', { name: 'More actions for parameter h' })
    ).toHaveCount(0);

    // The panel bar stands aside while a sheet field takes text, and the
    // delete moves the focus on to the new parameter's name (on a tick):
    // typing done, the bar is back, and Revisions is a tap away.
    const nameField = panel.getByRole('textbox', {
      name: 'New parameter name'
    });
    await expect(nameField).toBeFocused();
    await nameField.blur();
    await expect(panelButton(page, 'Revisions')).toBeVisible();
    await panelButton(page, 'Revisions').tap();
    const revisions = sheet(page).getByRole('tabpanel', { name: 'Revisions' });
    await expect(revisions.locator('.revision-row').first()).toBeVisible();
    expect(
      await smallTargets(page, '.compact-panel-list.is-revisions')
    ).toEqual([]);
  });

  test('keeps a long press’s action sheet on a short screen, its items scrolling', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 844, height: 390 });
    await openCompactProject(page);
    await placeBox(page);
    await openHistory(page);
    const actions = await holdRow(
      page,
      sheet(page).locator('.compact-row').first()
    );
    await settledSheet(page);
    const box = (await actions.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(390);
    // The heading and Cancel stay put; the items scroll between them.
    const cancel = actions.getByRole('menuitem', { name: 'Cancel' });
    await expectReachable(cancel);
    const items = actions.locator('.compact-action-sheet-items');
    expect(
      await items.evaluate((list) => list.scrollHeight > list.clientHeight)
    ).toBe(true);
    const remove = actions.getByRole('menuitem', { name: 'Delete' });
    // Its last item, Delete, scrolled up into reach.
    await items.evaluate((list) => {
      list.scrollTop = list.scrollHeight;
    });
    await expectReachable(cancel);
    await remove.tap();
    await expect(actions).toHaveCount(0);
    await expect(sheet(page).locator('.compact-row')).toHaveCount(0);
  });

  test('keeps a card’s ways out on the row it is lowered to', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 320, height: 568 });
    let document = createProjectDocument('Lowered', toUserId('user_e2e'));
    document = addPrimitiveFeature(document, {
      name: 'Cube',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 40, depth: 40 }
    });
    document = addDatumPlane(document, {
      name: 'Mid plane',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset: 20
      }
    }).document;
    document = addDatumAxis(document, {
      name: 'Cube axis',
      definition: {
        kind: 'two-point',
        points: [
          { type: 'point', point: { x: 0, y: 0, z: 0 } },
          { type: 'point', point: { x: 0, y: 0, z: 40 } }
        ]
      }
    }).document;
    document = addReferenceImage(document, {
      image: {
        imageId: 'rimg_plan' as ReferenceImageId,
        name: 'Site plan',
        contentType: 'image/png',
        source: {
          marker: 'openzcad-source-ref',
          version: 1,
          hashAlgorithm: 'sha256',
          checksumSha256: 'c'.repeat(64),
          logicalBytes: 10
        },
        artifactId: 'artifact_plan' as ArtifactId,
        pixelWidth: 200,
        pixelHeight: 100,
        plane: { type: 'canonical', plane: 'XY', offset: 0 },
        center: { u: 0, v: 0 },
        rotationDeg: 0,
        width: 40,
        opacity: 0.8
      }
    });
    await openCompactProject(page, document);
    // A plane's, an axis's and a picture's actions stand in a footer with
    // the message that answers them, a box's in the form alone: the first
    // three were a bare title on the row.
    for (const [panel, name, primary] of [
      ['History', 'Mid plane', 'Apply'],
      ['History', 'Cube axis', 'Apply'],
      ['Objects', 'Site plan', 'Done'],
      ['History', 'Cube', 'Apply']
    ] as const) {
      await panelButton(page, panel).tap();
      await sheet(page)
        .getByRole('tabpanel', { name: panel })
        .getByText(name, { exact: true })
        .tap();
      const heading = sheet(page).getByRole('heading', { name, exact: true });
      await expect(heading).toBeVisible();
      await settledSheet(page);
      // More actions in the heading is its own: a tap there opens its menu
      // over a card that stays up. It lowered the card, and Delete could not
      // be reached.
      const more = sheet(page).getByLabel('More actions', { exact: true });
      await more.tap();
      await settledSheet(page);
      await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
      await expectReachable(
        sheet(page).getByRole('button', { name: /^Delete (feature|image)$/ })
      );
      await more.tap();
      // A tap on the heading lowers the card, as one on the grip does.
      await heading.tap();
      await expect(sheet(page)).toHaveAttribute('data-detent', 'peek');
      await settledSheet(page);
      const cancel = sheet(page).getByRole('button', {
        name: 'Cancel',
        exact: true
      });
      await expectReachable(cancel);
      await expectReachable(
        sheet(page).getByRole('button', { name: primary, exact: true })
      );
      // And another brings it back.
      await heading.tap();
      await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
      await heading.tap();
      await settledSheet(page);
      await cancel.tap();
      await expect(heading).toHaveCount(0);
      // The panel the card was opened from comes back.
      await expect(
        sheet(page).getByRole('tabpanel', { name: panel })
      ).toBeVisible();
      await closeSheet(page);
    }
  });

  test('cuts the section on a sketch’s plane from its row’s long press', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    // A 40 mm cube, and an empty sketch on a plane through it.
    let document = createProjectDocument(
      'Compact Sketch Section',
      toUserId('user_e2e')
    );
    document = addPrimitiveFeature(document, {
      name: 'Cube',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 40, depth: 40 }
    });
    document = addSketchFeature(document, {
      name: 'Rib sketch',
      planeRef: { type: 'canonical', plane: 'YZ', offset: 10 }
    }).document;
    await openCompactProject(page, document);
    await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
      'data-e2e-rendered-bodies',
      '1',
      { timeout: 60_000 }
    );
    await openHistory(page);
    const row = sheet(page).locator('.compact-row', { hasText: 'Rib sketch' });
    const actions = await holdRow(page, row);
    const item = actions.getByRole('menuitem', {
      name: /^Section on this plane/
    });
    await expect(item).toBeEnabled({ timeout: 30_000 });
    await item.tap();
    await expect(actions).toHaveCount(0);
    reached('view-section-on-plane');

    // The cut is on, named by the sketch, on View's Section page.
    await closeSheet(page);
    await chooseCompactMode(page, 'View', { tap: true });
    await page
      .getByRole('toolbar', { name: 'View tools' })
      .getByRole('button', { name: 'Section view', exact: true })
      .tap();
    await expect(sheet(page).locator('.rail-section-source strong')).toHaveText(
      'Rib sketch'
    );
    await expect(
      sheet(page).getByRole('switch', { name: 'Section cut' })
    ).toHaveAttribute('aria-checked', 'true');
  });

  test('opens the selection sheet from the chip and the model’s long press as action sheets', async ({
    page
  }) => {
    test.setTimeout(150_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    await placeBox(page);

    // A hold on empty stage: the viewport's menu, as an action sheet.
    const empty = await emptyStagePoint(page);
    for (const item of [
      /^Fit view$/,
      /^(Show|Hide) grid$/,
      /^Switch to (orthographic|perspective)$/,
      /^Turn X-ray (on|off)$/
    ]) {
      const actions = await holdModel(page, empty.x, empty.y);
      const row = actions.getByRole('menuitem', { name: item });
      const box = (await row.boundingBox())!;
      expect(box.height).toBeGreaterThanOrEqual(44);
      await row.tap();
      await expect(actions).toHaveCount(0);
    }
    alsoReached('view-fit');
    alsoReached('view-grid');
    alsoReached('view-projection');
    alsoReached('view-xray');
    // The loop left X-ray on, and an X-ray tap picks through faces to the
    // edges and body behind them; the face picks below need it off again.
    {
      const actions = await holdModel(page, empty.x, empty.y);
      await actions.getByRole('menuitem', { name: /^Turn X-ray off$/ }).tap();
      await expect(actions).toHaveCount(0);
    }

    // A tap on the model picks; the chip opens the selection sheet.
    let center = await modelPoint(page);
    await page.touchscreen.tap(center.x, center.y);
    const chip = page.locator('.compact-selection-chip');
    await expect(chip).toBeVisible();
    await chip.tap();
    const filter = sheet(page).getByRole('radiogroup', {
      name: 'Selection filter'
    });
    await expect(filter).toBeVisible();
    await filter.getByRole('radio', { name: 'Face' }).tap();
    await expect(filter.getByRole('radio', { name: 'Face' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await filter.getByRole('radio', { name: 'Any' }).tap();
    await expect(filter.getByRole('radio', { name: 'Any' })).toHaveAttribute(
      'aria-checked',
      'true'
    );
    reached('selection-filter');

    // A face pick: Select body takes its whole body, as a double-click does.
    await sheet(page).getByRole('button', { name: 'Close sheet' }).tap();
    // The first pick's handles are up now: the tap keeps clear of them.
    center = await modelPoint(page);
    await page.touchscreen.tap(center.x, center.y);
    await expect(chip).toHaveAccessibleName(/face/i);
    await chip.tap();
    await sheet(page)
      .getByRole('button', { name: 'Select body', exact: true })
      .tap();
    await expect(chip).not.toHaveAccessibleName(/face/i);
    reached('selection-whole-body');

    // A hold on the model: the selection's menu.
    const held = await holdFace(page, center);
    center = held.point;
    let actions = held.actions;
    await actions.getByRole('menuitem', { name: 'Look at face' }).tap();
    await expect(actions).toHaveCount(0);
    reached('view-normal-to-face');

    // The view has turned and framed the face: hold where it stands now.
    center = await modelPoint(page);
    actions = await holdModel(page, center.x, center.y);
    await actions.getByRole('menuitem', { name: 'Isolate body' }).tap();
    await expect(actions).toHaveCount(0);
    alsoReached('view-isolate-body');

    actions = await holdModel(page, center.x, center.y);
    await actions.getByRole('menuitem', { name: 'Exit isolation' }).tap();
    await expect(actions).toHaveCount(0);

    // With the body hidden, Show all bodies brings it back.
    actions = await holdModel(page, center.x, center.y);
    await actions.getByRole('menuitem', { name: 'Hide body' }).tap();
    await expect(actions).toHaveCount(0);
    actions = await holdModel(page, empty.x, empty.y);
    await actions.getByRole('menuitem', { name: 'Show all bodies' }).tap();
    await expect(actions).toHaveCount(0);
    alsoReached('view-show-all');
  });
});
