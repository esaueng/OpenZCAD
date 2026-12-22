import type { Locator, Page } from '@playwright/test';
import {
  expect,
  pickPlanarFace,
  stubApi,
  test,
  waitForSurfacesToSettle
} from './openzcad-fixtures';
import {
  chooseCompactMode,
  compactModeItem,
  compactModeMenu,
  compactModePill,
  openCompactSearch,
  tabTo,
  newCompactProject
} from './compactHelpers';
import { smallTouchTargets } from './touch-hit-area';

/**
 * The compact workspace's frame (U12 slice 2): a header with its mode menu,
 * the panel bar, the stage's floating controls and one bottom sheet, turned on for this device
 * with Settings › Appearance › Layout (`openzcad.layout:v1`). Automatic still
 * means the regular workspace, so every other spec runs as before.
 */
const SIZES = [
  { width: 390, height: 844 },
  { width: 375, height: 667 },
  { width: 360, height: 640 },
  { width: 430, height: 932 },
  { width: 844, height: 390 }
];

const LAYOUT_KEY = 'openzcad.layout:v1';
const PANEL_LAYOUT_KEY = 'openzcad-panel-layout:v1';
const PANEL_STATE_KEY = 'openzcad-panel-state:v1';

async function preferCompact(page: Page) {
  await page.addInitScript((key) => {
    // Only the first load: a later choice in Settings must stick.
    if (!sessionStorage.getItem('compact-seeded')) {
      sessionStorage.setItem('compact-seeded', '1');
      localStorage.setItem(key, 'compact');
    }
  }, LAYOUT_KEY);
}

/** A new project in the compact workspace; `name` only where it is read. */
async function openCompactProject(page: Page, name?: string) {
  await stubApi(page);
  await preferCompact(page);
  await page.goto('/');
  await newCompactProject(page, {
    ...(name !== undefined && { name }),
    tap: false
  });
  await expect(compactModePill(page)).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 60_000
  });
}

/** Runs a command from More › Search, as a phone does. */
async function startCommand(page: Page, name: string) {
  await openCompactSearch(page);
  const field = page.getByRole('combobox', { name: 'Search commands' });
  await expect(field).toBeFocused();
  await field.fill(name);
  await page
    .getByRole('option', { name: new RegExp(`^${name}`) })
    .first()
    .click();
  const bar = page
    .locator('.compact-sheet')
    .getByRole('group', { name: `${name} command` });
  await expect(bar).toBeVisible();
  return bar;
}

/**
 * On screen and the topmost thing at its middle: a control the sheet
 * clips, or something stands over, is not reachable.
 */
async function expectReachable(control: Locator) {
  await control.scrollIntoViewIfNeeded();
  await expect(control).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      control.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2
        );
        return hit !== null && element.contains(hit);
      })
    )
    .toBe(true);
}

async function placeBox(page: Page) {
  const bar = await startCommand(page, 'Box');
  const done = bar.getByRole('button', { name: /Done/ });
  await expect(done).toBeEnabled({ timeout: 30_000 });
  await done.click();
  await expect(bar).toHaveCount(0);
}

interface FrameReport {
  header: DOMRect | null;
  tabs: DOMRect | null;
  overlaps: string[];
  offScreen: string[];
  smallTargets: string[];
  sheets: number;
  regularChrome: string[];
}

function frameReport(page: Page): Promise<FrameReport> {
  return page.evaluate(() => {
    const shown = (element: Element) => {
      const box = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return (
        box.width > 0 &&
        box.height > 0 &&
        style.display !== 'none' &&
        style.visibility !== 'hidden'
      );
    };
    const rect = (selector: string) => {
      const element = document.querySelector(selector);
      return element && shown(element) ? element.getBoundingClientRect() : null;
    };
    const parts: [string, string][] = [
      ['header', '.compact-header'],
      ['tabs', '.compact-tabs'],
      ['undo', '.compact-history'],
      ['cube', '.viewer-rail-stack'],
      ['sheet', '.compact-sheet:not([hidden])']
    ];
    const boxes = parts
      .map(([name, selector]) => [name, rect(selector)] as const)
      .filter((entry): entry is [string, DOMRect] => entry[1] !== null);
    const overlaps: string[] = [];
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        const [a, boxA] = boxes[i]!;
        const [b, boxB] = boxes[j]!;
        const x =
          Math.min(boxA.right, boxB.right) - Math.max(boxA.left, boxB.left);
        const y =
          Math.min(boxA.bottom, boxB.bottom) - Math.max(boxA.top, boxB.top);
        if (x > 1 && y > 1) overlaps.push(`${a}/${b}`);
      }
    }
    const offScreen = boxes
      .filter(
        ([, box]) =>
          box.left < -1 ||
          box.top < -1 ||
          box.right > window.innerWidth + 1 ||
          box.bottom > window.innerHeight + 1
      )
      .map(([name]) => name);
    const targets = [
      ...document.querySelectorAll<HTMLElement>(
        '.compact-header button, .compact-tabs button, .compact-stage-controls button, .compact-sheet:not([hidden]) .compact-sheet-head > *'
      )
    ].filter(shown);
    const smallTargets = targets
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return box.width < 44 || box.height < 44;
      })
      .map(
        (element) =>
          `${element.getAttribute('aria-label') ?? element.className} ${Math.round(element.getBoundingClientRect().width)}×${Math.round(element.getBoundingClientRect().height)}`
      );
    const regularChrome = [
      '.app-shell > .topbar',
      '.instrument-rail',
      '.workspace-column',
      '.stage-right'
    ].filter((selector) =>
      [...document.querySelectorAll(selector)].some(shown)
    );
    return {
      header: rect('.compact-header'),
      tabs: rect('.compact-tabs'),
      overlaps,
      offScreen,
      smallTargets,
      sheets: document.querySelectorAll('.compact-sheet').length,
      regularChrome
    };
  });
}

test.describe('the compact workspace frame', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const size of SIZES) {
    const smoke = size.width === 390 ? { tag: '@ci-smoke' } : {};
    test(
      `fits its header, panel bar and floating controls at ${size.width}×${size.height}`,
      smoke,
      async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize(size);
        await openCompactProject(page);
        // The undo pair rises above the sheet on a transition once the
        // sheet first reports its height: measure the frame at rest.
        await page.waitForFunction(() => {
          const controls = document.querySelector('.compact-stage-controls');
          return controls !== null && controls.getAnimations().length === 0;
        });
        const report = await frameReport(page);
        expect(report.header).not.toBeNull();
        expect(report.tabs).not.toBeNull();
        expect(report.header!.top).toBeGreaterThanOrEqual(0);
        expect(report.tabs!.bottom).toBeLessThanOrEqual(size.height + 1);
        expect(report.overlaps).toEqual([]);
        expect(report.offScreen).toEqual([]);
        expect(report.smallTargets).toEqual([]);
        expect(report.sheets).toBe(1);
        expect(report.regularChrome).toEqual([]);
        // The panel bar's every panel, and the header's mode pill.
        const panelButtons = page
          .getByRole('group', { name: 'Panels' })
          .getByRole('button');
        expect(await panelButtons.count()).toBeGreaterThan(0);
        for (const button of await panelButtons.all()) {
          await expect(button).toBeInViewport();
        }
        await expect(compactModePill(page)).toBeInViewport({ ratio: 1 });
        // Its menu holds every mode, each whole on screen.
        await compactModePill(page).click();
        for (const label of ['View', 'Tweak', 'Build', 'Assemble', 'Draw']) {
          await expect(compactModeItem(page, label)).toBeInViewport({
            ratio: 1
          });
        }
        await page.keyboard.press('Escape');
        await expect(compactModeMenu(page)).toHaveCount(0);
        await expect(
          page.getByRole('button', { name: 'Undo', exact: true })
        ).toBeInViewport();
        await expect(
          page.getByRole('button', { name: 'Redo', exact: true })
        ).toBeInViewport();
      }
    );
  }

  for (const withWarnings of [false, true]) {
    test(
      `keeps the header’s “Edit not applied” whole across phone sizes${
        withWarnings ? ' beside the warning count' : ''
      }, and the name a finger’s width`,
      { tag: '@ci-smoke' },
      async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width: 360, height: 640 });
        await openCompactProject(
          page,
          'A long project name for a phone header'
        );
        // Mirror the lone refusal or the single combined alert trigger.
        await page.locator('.compact-header').evaluate((header, warnings) => {
          const pill = header.querySelector('.compact-mode-switch');
          header.querySelector('.compact-quick-search')?.remove();
          const alerts = document.createElement('div');
          alerts.className = 'compact-alerts';
          // Beside the mode pill, in the header's own group of controls.
          pill!.before(alerts);
          const chip = document.createElement('button');
          chip.type = 'button';
          chip.className = 'compact-refusal-chip';
          chip.setAttribute(
            'aria-label',
            warnings
              ? 'Project alerts: edit not applied, 12 warnings'
              : 'Edit not applied: reopen it'
          );
          chip.innerHTML = warnings
            ? '<svg width="18" height="18" aria-hidden="true"></svg><span class="compact-warning-count mono">13</span>'
            : '<svg width="19" height="19" aria-hidden="true"></svg><span class="compact-refusal-text">Edit not applied</span>';
          alerts.append(chip);
        }, withWarnings);
        for (const width of [320, 360, 390, 414, 430, 440, 540, 600]) {
          await page.setViewportSize({ width, height: 844 });
          const fit = await page
            .locator('.compact-header')
            .evaluate((header) => {
              const words = header.querySelector<HTMLElement>(
                '.compact-refusal-text, .compact-warning-count'
              )!;
              const name = header.querySelector('.compact-project-button')!;
              // The name's tappable width as drawn: its box cut by every box
              // around it that clips, up to the header.
              let { left, right } = name.getBoundingClientRect();
              for (
                let clip = name.parentElement;
                clip;
                clip = clip === header ? null : clip.parentElement
              ) {
                if (getComputedStyle(clip).overflowX === 'visible') continue;
                const box = clip.getBoundingClientRect();
                left = Math.max(left, box.left);
                right = Math.min(right, box.right);
              }
              return {
                // Whole, or (with no room for them) not drawn at all: never cut.
                wordsWhole:
                  words.getClientRects().length === 0 ||
                  words.scrollWidth <= words.clientWidth,
                nameShown: Math.round(right - left),
                headerFits: header.scrollWidth <= header.clientWidth
              };
            });
          expect(fit.wordsWhole).toBe(true);
          expect(fit.nameShown).toBeGreaterThanOrEqual(44);
          expect(fit.headerFits).toBe(true);
          // Every header control a finger's size, measured as a finger meets
          // it: the name's clipped box included. Polled, as the header fades in.
          await expect
            .poll(async () =>
              (
                await smallTouchTargets(page, { within: '.compact-header' })
              ).map(
                (target) =>
                  `${target.kind} "${target.name}" ${target.hit.width}×${target.hit.height}${target.hidden ? ' hidden' : ''}`
              )
            )
            .toEqual([]);
          if (!withWarnings && width >= 360) {
            await expect(page.locator('.compact-refusal-text')).toBeVisible();
          }
          if (width === 440 && withWarnings) {
            await expect(page.locator('.compact-refusal-text')).toBeHidden();
            await expect(page.locator('.compact-warning-count')).toBeVisible();
            expect(fit.nameShown).toBeGreaterThanOrEqual(140);
            await expect(page.locator('.compact-mode-label')).toBeVisible();
          }
        }
      }
    );
  }

  test('moves the undo pair with the sheet, never on a clock of its own', async ({
    page
  }) => {
    // The undo pair rides the sheet's top edge through `--compact-sheet-h`,
    // which the sheet writes on every drawn frame. The pair once eased its
    // own `bottom` behind that height, so it stood inside the sheet whenever
    // the sheet came up at once (at load), for as long as a busy main thread
    // stalled the transition, and a settled read could miss it. The cause is
    // the transition itself, so the pair must carry none on its position;
    // reading the computed style needs no frame sampling, which could itself
    // change how the page resizes. Then, settled at each height, the pair
    // stands clear of the sheet.
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 430, height: 932 });
    await openCompactProject(page);
    const pair = page.locator('.compact-stage-controls');
    const easedPosition = await pair.evaluate((element) => {
      const style = getComputedStyle(element);
      const properties = style.transitionProperty
        .split(',')
        .map((name) => name.trim());
      const durations = style.transitionDuration
        .split(',')
        .map((value) => parseFloat(value) || 0);
      const delays = style.transitionDelay
        .split(',')
        .map((value) => parseFloat(value) || 0);
      return properties.filter(
        (name, index) =>
          [
            'all',
            'bottom',
            'top',
            'inset',
            'inset-block',
            'transform',
            'translate'
          ].includes(name) &&
          (durations[index % durations.length] ?? 0) +
            (delays[index % delays.length] ?? 0) >
            0
      );
    });
    expect(easedPosition).toEqual([]);

    const sheet = page.locator('.compact-sheet');
    const grabber = sheet.getByRole('slider', { name: 'Sheet height' });
    const surfaces = ['.compact-sheet', '.compact-stage-controls'];
    const clearance = async (when: string) => {
      await waitForSurfacesToSettle(page, surfaces);
      const [pairBox, sheetBox] = await Promise.all([
        pair.boundingBox(),
        sheet.boundingBox()
      ]);
      expect(pairBox, `the undo pair ${when}`).not.toBeNull();
      expect(sheetBox, `the sheet ${when}`).not.toBeNull();
      expect(
        pairBox!.y + pairBox!.height - sheetBox!.y,
        `the undo pair's overlap with the sheet ${when}`
      ).toBeLessThanOrEqual(1);
    };
    await clearance('after the project opens');
    for (const detent of ['half', 'peek']) {
      await grabber.focus();
      await page.keyboard.press('Enter');
      await expect(sheet).toHaveAttribute('data-detent', detent);
      await clearance(`at ${detent}`);
    }
  });

  test(
    'runs Box to Done through the sheet, then undoes and redoes it',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await openCompactProject(page);
      const history = page.getByRole('group', { name: 'History' });
      const undo = history.getByRole('button', { name: 'Undo', exact: true });
      const redo = history.getByRole('button', { name: 'Redo', exact: true });
      await expect(undo).toBeDisabled();

      // More › Search opens the workspace's own command bar.
      await openCompactSearch(page);
      const field = page.getByRole('combobox', { name: 'Search commands' });
      await expect(field).toBeFocused();
      await field.fill('Box');
      await page.getByRole('option', { name: /^Box/ }).first().click();

      // The in-place bar comes up in the one sheet as its tray, at peek
      // (U12 slice 4): the model stays in view to pick on.
      const sheet = page.locator('.compact-sheet');
      await expect(sheet).toHaveAttribute('data-detent', 'peek');
      const bar = sheet.getByRole('group', { name: 'Box command' });
      const done = bar.getByRole('button', { name: /Done/ });
      await expect(done).toBeEnabled({ timeout: 30_000 });
      await expect(done).toBeInViewport();
      await done.click();
      await expect(bar).toHaveCount(0);
      // Back to Build's tray at rest.
      await expect(sheet).toHaveAttribute('data-detent', 'peek');

      await expect(undo).toBeEnabled();
      await undo.click();
      await expect(undo).toBeDisabled();
      await expect(redo).toBeEnabled();
      await redo.click();
      await expect(undo).toBeEnabled();
      await expect(redo).toBeDisabled();
    }
  );

  test(
    "keeps a command's Options in the sheet, reachable and editable",
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await openCompactProject(page);
      const bar = await startCommand(page, 'Box');
      const sheet = page.locator('.compact-sheet');
      await expect(sheet).toHaveAttribute('data-detent', 'peek');
      await bar.getByLabel('Box options').click();
      // Options raise the sheet to half, in its flow (U12 slice 4).
      await expect(sheet).toHaveAttribute('data-detent', 'half');
      await expect(
        bar.locator('details.in-place-command-options')
      ).toHaveAttribute('open', '');
      // Every value the Options hold can be reached in the sheet and typed.
      for (const name of ['Width', 'Depth', 'Height']) {
        await expectReachable(bar.getByRole('textbox', { name, exact: true }));
      }
      const width = bar.getByRole('textbox', { name: 'Width', exact: true });
      await width.fill('32');
      await width.press('Enter');
      await expect(width).not.toHaveAttribute('aria-invalid', 'true');
      await expect(width).toHaveValue('32');
      // The panel lies in the sheet, not over the stage above it.
      const inside = await bar
        .locator('.in-place-command-options-panel')
        .evaluate((panel) => {
          const sheetBox = panel
            .closest('.compact-sheet')!
            .getBoundingClientRect();
          const box = panel.getBoundingClientRect();
          return (
            box.left >= sheetBox.left - 1 && box.right <= sheetBox.right + 1
          );
        });
      expect(inside).toBe(true);
      const done = bar.getByRole('button', { name: /Done/ });
      await expectReachable(done);
      await expect(done).toBeEnabled({ timeout: 30_000 });
      await done.click();
      await expect(bar).toHaveCount(0);
    }
  );

  test(
    'opens the keypad over a full-height sheet, usable there',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width: 390, height: 844 });
      await openCompactProject(page);
      await placeBox(page);
      const bar = await startCommand(page, 'Hole');
      await expect
        .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }), {
          timeout: 60_000
        })
        .not.toBeNull();
      await expect(bar).toContainText('drag the diameter');

      // Raised to full, the stage under the sheet is inert.
      const sheet = page.locator('.compact-sheet');
      const grabber = sheet.getByRole('slider', { name: 'Sheet height' });
      await grabber.focus();
      await grabber.press('End');
      await expect(sheet).toHaveAttribute('data-detent', 'full');
      await expect(page.locator('.app-shell > .workspace')).toHaveAttribute(
        'inert',
        ''
      );
      // Raised from its row, the tool's sheet opens its Options: the row
      // alone stood over blank space (the iPhone review).
      const options = bar.getByLabel('Hole options');
      await expect(options).toHaveAttribute('aria-expanded', 'true');

      // The bar's exact entry opens the keypad on the diameter.
      const precise = bar.getByRole('button', { name: 'Precise values…' });
      await expectReachable(precise);
      await precise.click();
      const keypad = page.getByRole('dialog', { name: 'Diameter value' });
      await expect(keypad).toBeVisible();
      // Drawn outside the inert stage, so its field and Apply take focus
      // and taps.
      expect(
        await keypad.evaluate((element) => element.closest('[inert]') === null)
      ).toBe(true);
      const field = keypad.getByRole('textbox', {
        name: 'Diameter',
        exact: true
      });
      await expect(field).toBeFocused();
      await expect(field).toHaveValue('6');
      await expectReachable(field);
      await field.fill('7');
      const apply = keypad.getByRole('button', { name: /^Apply/ });
      await expectReachable(apply);
      await apply.click();
      await expect(keypad).toHaveCount(0);
      // The keypad took over from Options, so the sheet comes down to the
      // tool's row and the new size is seen on the model; Options has it.
      await expect(options).toHaveAttribute('aria-expanded', 'false');
      await expect(sheet).toHaveAttribute('data-detent', 'peek');
      await options.click();
      await expect(
        bar.getByRole('textbox', { name: 'Diameter', exact: true })
      ).toHaveValue('7');
    }
  );

  test('keeps the status line and its Undo in reach over a full-height sheet', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    await placeBox(page);
    // "Added box." offers its Undo on the status line.
    const undo = page
      .getByRole('contentinfo')
      .getByRole('button', { name: /^Undo: Added box/ });
    await expect(undo).toHaveCount(1);

    // Raised to full, the stage under the sheet is inert; the status line
    // is no longer on it, and stands at the sheet's foot, its Undo taking a
    // tap and focus there.
    const sheet = page.locator('.compact-sheet');
    const grabber = sheet.getByRole('slider', { name: 'Sheet height' });
    await grabber.focus();
    await grabber.press('End');
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    await expect(page.locator('.app-shell > .workspace')).toHaveAttribute(
      'inert',
      ''
    );
    await expect(undo).toBeVisible();
    expect(
      await undo.evaluate((element) => element.closest('[inert]') === null)
    ).toBe(true);
    await expectReachable(undo);
    // By keyboard from inside the sheet: its focus trap takes the notice
    // layer in, both ways round, and Enter runs the Undo (review case: the
    // trap wrapped inside the sheet, leaving the Undo out of reach).
    await grabber.focus();
    await tabTo(page, undo, 'Tab');
    await grabber.focus();
    await tabTo(page, undo, 'Shift+Tab');
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    await page.keyboard.press('Enter');
    // The Undo ran: the stage's Redo, hidden under the full sheet, can now
    // take it back, and is there to press once the sheet is lowered.
    await expect(
      page.locator('.compact-history button[aria-label="Redo"]')
    ).toBeEnabled();
    await page
      .getByRole('button', { name: 'Close sheet', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Redo', exact: true })
    ).toBeEnabled();
  });

  test('Escape with More open steps back the page and leaves the tool running', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    const bar = await startCommand(page, 'Box');
    const sheet = page.locator('.compact-sheet');
    const more = page.getByRole('button', { name: 'More', exact: true });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    // Focus moved into the page as it opened, on its first row.
    await expect(
      sheet.getByRole('button', { name: 'Search', exact: true })
    ).toBeFocused();

    // Focus back on the header's More: Escape still closes the page first,
    // and the Box under it keeps running.
    await more.focus();
    await page.keyboard.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(bar).toBeVisible();
    await expect(sheet.getByRole('heading', { name: 'More' })).toHaveCount(0);

    // From inside the page as well.
    await more.click();
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(bar).toBeVisible();

    // With no page open, Escape is the tool's again: it cancels the Box.
    await bar.focus();
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
  });

  test('Enter on More opens it over a spline in progress, which stays open', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    await openCompactSearch(page);
    const field = page.getByRole('combobox', { name: 'Search commands' });
    await field.fill('Sketch');
    await page
      .getByRole('option', { name: /^Sketch/ })
      .first()
      .click();
    await page.getByRole('button', { name: 'Top (XY)' }).click();
    // Read whether shown or not: the status line says what each gesture did.
    const status = page.locator('[role="contentinfo"]');
    await expect(status).toContainText('Sketch', { timeout: 30_000 });
    await page.waitForTimeout(800);
    const blur = () =>
      page.evaluate(() =>
        (document.activeElement as HTMLElement | null)?.blur()
      );
    // S arms the fit spline; three points are placed on open canvas. The
    // curve types stand in the sketch rail, not over these points.
    await blur();
    await page.keyboard.press('s');
    const bounds = (await page.locator('.viewer-host canvas').boundingBox())!;
    for (const [fx, fy] of [
      [0.3, 0.35],
      [0.5, 0.3],
      [0.65, 0.42]
    ] as const) {
      const x = bounds.x + bounds.width * fx;
      const y = bounds.y + bounds.height * fy;
      await page.mouse.move(x, y, { steps: 3 });
      await page.mouse.click(x, y);
    }

    // Enter on the header's More is More's own: it opens the page and the
    // spline under it is not finished.
    const more = page.getByRole('button', { name: 'More', exact: true });
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(more).toHaveAttribute('aria-expanded', 'true');
    await expect(status).not.toContainText('Sketch 01 started.');
    await expect(status).toContainText('tap the first point to close');
    await page.keyboard.press('Escape');
    await expect(more).toHaveAttribute('aria-expanded', 'false');
    await expect(status).toContainText('tap the first point to close');

    // Focus on nothing in particular, Enter still finishes it through the
    // points placed.
    await blur();
    await page.keyboard.press('Enter');
    // The sketch's first curve is announced as the sketch starting.
    await expect(status).toContainText('Sketch 01 started.');
  });

  test('shows one operation switch while a Fillet value is typed', async ({
    page
  }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    await placeBox(page);
    const canvas = page.locator('.viewer-host canvas');
    await expect
      .poll(
        () =>
          canvas.evaluate(
            (element) =>
              new Promise<boolean>((resolve) => {
                element.dispatchEvent(
                  new CustomEvent('openzcad:e2e-select-edge', {
                    detail: {
                      curve: 'any',
                      resolve: (value: unknown) => resolve(value !== null)
                    }
                  })
                );
              })
          ),
        { timeout: 60_000 }
      )
      .toBe(true);
    const tag = page.locator('.handle-label-chip');
    await expect(tag).toHaveText('Fillet ▾');
    await expect(tag).toBeVisible();
    await page.getByTestId('direct-manipulation-value').click();
    const keypad = page.getByRole('dialog', { name: 'Radius value' });
    await expect(keypad).toBeVisible();
    // The keypad is the sheet's content (U12 slice 4).
    await expect(page.locator('.compact-sheet .numeric-keypad')).toHaveCount(1);
    // The keypad carries the switch; the stage's own tag steps aside, so
    // exactly one is seen and reached by Tab.
    const carried = keypad.getByRole('button', { name: /Fillet/ });
    await expect(carried).toBeVisible();
    await expect(tag).toBeHidden();
    expect(
      await page.evaluate(
        () =>
          [
            ...document.querySelectorAll<HTMLElement>(
              '.handle-label-chip, .keypad-operation'
            )
          ].filter(
            (element) =>
              getComputedStyle(element).visibility !== 'hidden' &&
              element.getClientRects().length > 0
          ).length
      )
    ).toBe(1);
  });

  test('gives focus back inside the sheet as a page steps back', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    const sheet = page.locator('.compact-sheet');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    const grabber = sheet.getByRole('slider', { name: 'Sheet height' });
    await grabber.focus();
    await grabber.press('End');
    await expect(sheet).toHaveAttribute('data-detent', 'full');
    const row = sheet.getByRole('button', {
      name: 'Project & file',
      exact: true
    });
    await row.click();
    await expect(
      sheet.getByRole('heading', { name: 'Project & file' })
    ).toBeVisible();
    const action = sheet.getByRole('button', { name: /Export STEP/ }).first();
    await action.focus();
    await page.keyboard.press('Escape');
    await expect(sheet.getByRole('heading', { name: 'More' })).toBeVisible();
    // Not dropped on the body: back on the row that opened the page.
    await expect(row).toBeFocused();
  });

  test('marks the document compact for portalled dialogs, and unmarks it for Full', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    await expect(page.locator('html')).toHaveAttribute('data-shell', 'compact');
    await page.getByRole('button', { name: 'More', exact: true }).click();
    await page
      .locator('.compact-sheet')
      .getByRole('button', { name: 'Settings', exact: true })
      .click();
    const settings = page.getByRole('dialog', {
      name: 'Settings',
      exact: true
    });
    await settings.getByLabel('Find a setting').fill('Layout');
    // A phone's search lists results alone; the row's page opens on a tap.
    await settings
      .getByRole('list', { name: 'Matching settings' })
      .getByRole('button', { name: /^Layout/ })
      .click();
    await settings
      .getByRole('radiogroup', { name: 'Layout' })
      .getByRole('radio', { name: 'Full' })
      .check();
    await expect(page.locator('html')).not.toHaveAttribute('data-shell');
  });

  test('switches modes from the header’s mode menu', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 360, height: 640 });
    await openCompactProject(page);
    for (const label of ['View', 'Tweak', 'Assemble', 'Draw', 'Build']) {
      await chooseCompactMode(page, label);
      await compactModePill(page).click();
      await expect(compactModeItem(page, label)).toHaveAttribute(
        'aria-checked',
        'true'
      );
      await page.keyboard.press('Escape');
      await expect(compactModeMenu(page)).toHaveCount(0);
    }
    // Draw's sheet takes the stage; Build gives it back.
    await expect(page.locator('.stage-takeover')).toHaveCount(0);

    // The largest text zooms the narrowest phone to 320px: the menu, wider
    // than the room left of its pill, ran off the screen's left edge.
    for (const width of [320, 339, 340]) {
      await page.setViewportSize({ width, height: 568 });
      await compactModePill(page).click();
      const menu = compactModeMenu(page);
      await expect(menu).toBeVisible();
      await expect
        .poll(async () => {
          const box = (await menu.boundingBox())!;
          return box.x >= 0 && box.x + box.width <= width;
        })
        .toBe(true);
      await page.keyboard.press('Escape');
    }
  });

  test('switching the layout back to Full restores the regular workspace untouched', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await openCompactProject(page);
    const storedBefore = await page.evaluate(
      ([layout, state]): [string | null, string | null] => [
        localStorage.getItem(layout!),
        localStorage.getItem(state!)
      ],
      [PANEL_LAYOUT_KEY, PANEL_STATE_KEY]
    );

    await page.getByRole('button', { name: 'More', exact: true }).click();
    const sheet = page.locator('.compact-sheet');
    await sheet.getByRole('button', { name: 'Settings', exact: true }).click();
    const settings = page.getByRole('dialog', {
      name: 'Settings',
      exact: true
    });
    // Found by its setting's name: the section's rail label hyphenates at
    // a phone's width.
    await settings.getByLabel('Find a setting').fill('Layout');
    // A phone's search lists results alone; the row's page opens on a tap.
    await settings
      .getByRole('list', { name: 'Matching settings' })
      .getByRole('button', { name: /^Layout/ })
      .click();
    const layout = settings.getByRole('radiogroup', { name: 'Layout' });
    await expect(
      layout.getByRole('radio', { name: 'Phone', exact: true })
    ).toBeChecked();
    await layout.getByRole('radio', { name: 'Full' }).check();
    await expect(layout.getByRole('radio', { name: 'Full' })).toBeChecked();
    expect(
      await page.evaluate((key) => localStorage.getItem(key), LAYOUT_KEY)
    ).toBe('full');
    await settings
      .getByRole('button', { name: /^Close settings and go back/ })
      .first()
      .click();

    await expect(page.locator('.app-shell[data-shell="compact"]')).toHaveCount(
      0
    );
    await expect(page.locator('.compact-chrome')).toHaveCount(0);
    await expect(page.locator('.app-shell > .topbar')).toBeVisible();
    await expect(
      page.locator('.topbar').getByRole('group', { name: 'Workspace mode' })
    ).toBeVisible();
    const storedAfter = await page.evaluate(
      ([layoutKey, state]): [string | null, string | null] => [
        localStorage.getItem(layoutKey!),
        localStorage.getItem(state!)
      ],
      [PANEL_LAYOUT_KEY, PANEL_STATE_KEY]
    );
    // The compact workspace stored nothing: the layout is still the seed as
    // written, not the normalised form the regular workspace saves. Back in
    // the regular workspace, that save holds the same arrangement.
    expect(storedBefore[0]).not.toContain('"options"');
    const before = JSON.parse(storedBefore[0]!) as Record<string, unknown>;
    const after = JSON.parse(storedAfter[0]!) as Record<string, unknown>;
    expect(after.right).toEqual(before.right);
    expect(after.left ?? []).toEqual(before.left ?? []);
    // Likewise the panel state: never written while the compact workspace
    // was up, and its seeded choices are kept by the regular save.
    if (storedBefore[1] !== null) {
      expect(storedBefore[1]).not.toContain('"workspaceMode"');
      expect(JSON.parse(storedAfter[1]!)).toMatchObject(
        JSON.parse(storedBefore[1]) as Record<string, unknown>
      );
    }
  });
});
