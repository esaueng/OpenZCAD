import type { Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  createProject,
  expect,
  MODEL_ONLY,
  promptField,
  stubApi,
  test
} from './openzcad-fixtures';
import { smallTouchTargets, type SmallTarget } from './touch-hit-area';

/**
 * A phone held upright, as the 13 November design review measured it
 * (docs/reviews/design-review-2026-11-13.md, I1, I12, I23): 390 × 844 with
 * touch, which gives Chromium `pointer: coarse` and `hover: none`.
 *
 * I1: outside the Build rails nearly every control was desktop-sized on
 * touch — start-screen tile controls at 20–24 px, the top bar's Share,
 * File and Settings at 28, the View and Tweak rails at 30, the drawer
 * filters at 22 — and some appeared only on hover. Each scan below fails on
 * any control whose hit area, measured from its centre the way a finger
 * meets it, is under 44 px on either axis, or that is drawn transparent.
 */
test.use({
  hasTouch: true,
  isMobile: true,
  viewport: { width: 390, height: 844 }
});

/**
 * Controls the 44 px rule does not cover, each for a stated reason.
 *
 * The view cube's faces are transparent hit polygons over the cube the
 * renderer draws: a direct-manipulation widget whose faces are as large as
 * the cube, and whose 88 px whole is the target a finger orbits with. Every
 * face it names is also under Standard views at 44 px.
 */
const ALLOWED: ReadonlyArray<{ kind: string; reason: string }> = [
  { kind: 'polygon[button]', reason: 'view cube face (see above)' }
];

function unexplained(small: SmallTarget[]) {
  return small
    .filter(
      (target) => !ALLOWED.some((allowed) => allowed.kind === target.kind)
    )
    .map(
      (target) =>
        `${target.kind} "${target.name}" ${target.hit.width}×${target.hit.height}${
          target.hidden ? ' (drawn transparent: hover-only)' : ''
        } — ${target.blockedBy.join('; ')}`
    );
}

/** Every finite animation at rest: a menu fading in reads as transparent. */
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

async function expectTouchSized(page: Page, where: string, within?: string) {
  await settled(page);
  expect(
    unexplained(await smallTouchTargets(page, { within })),
    `controls under 44 px on touch: ${where}`
  ).toEqual([]);
}

async function openDemo(page: Page) {
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expect(page.locator('.command-more-toggle')).toBeVisible({
    timeout: 60_000
  });
}

/** Whether two boxes share any area. */
function overlaps(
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

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found).not.toBeNull();
  return found!;
}

test(
  'every start-screen control is a 44 px touch target, with no action behind hover',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    await page.goto('/');
    await expect(page.getByLabel('Project name')).toBeVisible();
    await expectTouchSized(page, 'empty start screen');

    // A project in the library brings its tile's pick box, pin and menu.
    await createProject(page, 'Touch Part');
    await page.getByTitle('Back to projects').click();
    await expect(
      page.getByRole('button', { name: 'Actions for Touch Part' })
    ).toBeVisible();
    await expectTouchSized(page, 'library with a project');

    await page.getByRole('button', { name: 'Actions for Touch Part' }).click();
    const menu = page.locator('.start-tile-menu');
    await expect(menu).toBeVisible();
    await expectTouchSized(page, 'tile menu', '.start-tile-menu');
    await page.keyboard.press('Escape');

    const demoActions = page.getByRole('button', {
      name: 'More actions for Mounting Bracket'
    });
    const copyDemo = page.getByRole('button', {
      name: /^Save a copy of Mounting Bracket/
    });
    const resetDemo = page.getByRole('button', {
      name: /^Reset Mounting Bracket/
    });
    await demoActions.tap();
    await expect(copyDemo).toBeVisible();
    await expect(resetDemo).toBeVisible();
    await expectTouchSized(page, 'opened example actions');

    // Opening the example and returning drops the disclosure state.
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .tap();
    await expect(page.locator('.viewer-host canvas')).toBeVisible({
      timeout: 120_000
    });
    await page.getByTitle('Back to projects').click();
    await expect(demoActions).toHaveAttribute('aria-expanded', 'false');
    await expect(copyDemo).toBeHidden();
    await expect(resetDemo).toBeHidden();
    await expectTouchSized(page, 'library with an opened demo');
    await demoActions.tap();
    await expect(copyDemo).toBeVisible();
    await expect(resetDemo).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(demoActions).toBeFocused();
    await expect(copyDemo).toBeHidden();

    const selection = page.getByRole('checkbox', { name: 'Select Touch Part' });
    await selection.tap();
    await expect(selection).toBeChecked();
    await demoActions.tap();
    await page.keyboard.press('Escape');
    await expect(copyDemo).toBeHidden();
    await expect(selection).toBeChecked();
    await page.keyboard.press('Escape');

    // At tablet width the examples move into the library sidebar.
    await page.setViewportSize({ width: 1024, height: 768 });
    await demoActions.tap();
    await expect(copyDemo).toBeVisible();
    await expect(resetDemo).toBeVisible();
    expect(overlaps(await box(copyDemo), await box(resetDemo))).toBe(false);
    await expectTouchSized(page, 'tablet example actions', '.demo-item');
  }
);

for (const primary of ['mouse', 'touch'] as const) {
  test(`both pointer hover and the touch menu reach example actions with primary ${primary}`, async ({
    playwright,
    baseURL,
    browserName
  }) => {
    test.skip(browserName !== 'chromium', 'Uses Chromium pointer settings.');
    const browser = await playwright.chromium.launch({
      args: [
        `--blink-settings=primaryHoverType=${primary === 'mouse' ? 2 : 1},availableHoverTypes=3,primaryPointerType=${primary === 'mouse' ? 4 : 2},availablePointerTypes=6`
      ]
    });
    try {
      const page = await browser.newPage({
        baseURL,
        hasTouch: false,
        isMobile: false,
        viewport: { width: 1440, height: 900 }
      });
      await stubApi(page);
      await page.goto('/');
      expect(
        await page.evaluate(
          () =>
            matchMedia(
              '(any-hover: hover) and (any-pointer: fine) and (any-pointer: coarse)'
            ).matches
        )
      ).toBe(true);
      expect(
        await page.evaluate(() => matchMedia('(pointer: coarse)').matches)
      ).toBe(primary === 'touch');
      const example = page.getByRole('button', {
        name: /^Open demo: Mounting Bracket/
      });
      const toggle = page.getByRole('button', {
        name: 'More actions for Mounting Bracket'
      });
      const copy = page.getByRole('button', {
        name: /^Save a copy of Mounting Bracket/
      });
      const reset = page.getByRole('button', {
        name: /^Reset Mounting Bracket/
      });
      await expect(example).toBeEnabled();
      expect((await box(toggle)).width).toBe(44);
      await expect(copy).toHaveCSS('pointer-events', 'none');
      await example.hover();
      await expect(copy.locator('..')).toHaveCSS('opacity', '1');
      expect(overlaps(await box(reset), await box(toggle))).toBe(false);
      await example.dispatchEvent('pointerdown', { pointerType: 'touch' });
      await expect(copy.locator('..')).toHaveCSS('opacity', '0');
      await toggle.click();
      await expect(copy).toHaveCSS('min-height', '44px');
      await expect(reset).toHaveCSS('min-height', '44px');
    } finally {
      await browser.close();
    }
  });
}

test('a hidden profile name and email are each a 44 px reveal target', async ({
  page
}) => {
  await stubApi(page);
  await page.route('**/api/session', (route) =>
    route.fulfill({
      json: {
        userId: 'user_touch',
        displayName: 'Touch Person',
        email: 'touch@example.com',
        mode: 'email-code'
      }
    })
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  const reveal = page.locator('.setting-copy .private-text');
  await expect(reveal).toHaveCount(2);
  await expectTouchSized(
    page,
    'profile name and email',
    '.setting-copy:has(.private-text)'
  );
  // Stacked, neither reaches over the other.
  expect(overlaps(await box(reveal.first()), await box(reveal.last()))).toBe(
    false
  );
});

test(
  'every workspace control is a 44 px touch target in Build, View, Measure and Tweak',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    await stubApi(page, { commandFoldClosed: true });
    await openDemo(page);
    await expectTouchSized(page, 'Build');

    // Box's dimension chips stand on the stage.
    await page.locator('button.command-rail[aria-label^="Box"]').click();
    const width = page.locator('.handle-value-chip[role="button"]', {
      hasText: /^Width/
    });
    await expect(width).toBeVisible();
    await expectTouchSized(page, 'Box armed');
    await page.getByRole('button', { name: /^Cancel/ }).click();
    await expect(width).toHaveCount(0);

    await page.locator('.topbar-menu > summary').click();
    await expect(page.locator('.topbar-menu-panel')).toBeVisible();
    // On touch, STEP and IGES say "Checking…" in a line under their row
    // while the menu reads their plan (#2460); measure the menu once that
    // settles, as the animations above, not while the rows below it move.
    await expect(
      page.locator('.topbar-menu-reason', { hasText: 'Checking…' })
    ).toHaveCount(0, { timeout: 30_000 });
    await expectTouchSized(page, 'File menu', '.topbar-menu-panel');
    await page.locator('.topbar-menu > summary').click();

    // View and Tweak first stand a loading rail of the same class, swapped
    // for the loaded one a moment later; between the two no animation runs,
    // so waiting for the placeholder can measure the real rail at the start
    // of its fade-in, as if it were drawn transparent.
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await expect(
      page.locator('.view-mode-bar:not(.view-tools-loading)')
    ).toBeVisible();
    await expectTouchSized(page, 'View');

    await page
      .locator('.view-mode-bar')
      .getByRole('button', { name: 'Measure', exact: true })
      .click();
    await expect(page.locator('.measurement-dock')).toBeVisible();
    await expectTouchSized(page, 'Measure', '.measurement-dock');

    await page.getByRole('button', { name: 'Tweak', exact: true }).click();
    await expect(
      page.locator('.tweak-rail:not(.tweak-rail-loading)')
    ).toBeVisible();
    await expectTouchSized(page, 'Tweak rail', '.tweak-rail');
  }
);

test(
  'the phone tour stays on screen and off the rails, in touch words',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page, {
      workspaceTour: true,
      panelLayout: null,
      commandFoldClosed: true
    });
    test.setTimeout(120_000);
    await createProject(page, 'Tour on a phone');
    // The guide arrives with the first shape, folded to its line on a
    // phone, which is touch-sized too.
    await createPrimitiveInPlace(page, 'box');
    const tour = page.locator('.workspace-tour');
    await expect(tour).toBeVisible();
    await expect(tour.locator('.workspace-tour-label')).toHaveText(
      'Select to edit'
    );
    await expectTouchSized(page, 'folded tour', '.workspace-tour');
    await tour.getByRole('button', { name: 'Expand modeling guide' }).tap();
    const rails = [
      page.locator('.workspace-column-float'),
      page.locator('.instrument-rail')
    ];

    // Every step: inside the screen, clear of both rails, its controls at
    // 44 px, and no key, click or right-click a finger cannot do.
    const steps = [
      /Tap a face or an edge/,
      /History lists every feature.*touch and hold a row/,
      /File › Export/
    ];
    for (const [index, words] of steps.entries()) {
      await expect(tour).toContainText(`${index + 2}/4`);
      // The card eases in; measure where it comes to rest.
      await settled(page);
      const card = await box(tour);
      expect(card.x, 'tour card left edge').toBeGreaterThanOrEqual(0);
      expect(card.x + card.width, 'tour card right edge').toBeLessThanOrEqual(
        390
      );
      for (const rail of rails) {
        const railBox = await box(rail);
        expect(overlaps(card, railBox), 'tour card over a rail').toBe(false);
      }
      const body = await tour.locator('.workspace-tour-body').innerText();
      expect(body).toMatch(words);
      expect(body).not.toMatch(/\bpress\b|\bclick|right-click|\bEnter\b/i);
      await expectTouchSized(page, `tour step ${index + 2}`, '.workspace-tour');
      if (index < steps.length - 1) {
        await tour.getByRole('button', { name: 'Next' }).click();
      }
    }
    // Step three's History stays in view beside the card it was under.
    await expect(
      page.getByRole('button', { name: 'History panel', exact: true })
    ).toBeVisible();
  }
);

test(
  'the phone command bar and File menu speak touch, and nothing they say is cut',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page, { commandFoldClosed: true });
    await openDemo(page);

    await promptField(page).click();
    await promptField(page).fill('ex');
    const keys = page.locator('.command-bar-keys');
    await expect(keys).toHaveText('Tap a command to run it');
    // Disabled commands say why, on a line of their own, uncut.
    const reasons = page.locator('.palette-reason');
    await expect(reasons.first()).toBeVisible();
    const clipped = await page
      .locator('.palette-reason, .command-bar-keys')
      .evaluateAll((elements) =>
        elements
          .filter((element) => element.scrollWidth > element.clientWidth + 1)
          .map((element) => element.textContent)
      );
    expect(clipped, 'hint and reasons cut short').toEqual([]);
    // No key a phone has not got.
    await expect(page.locator('.palette-row kbd').first()).toBeHidden();
    await expectTouchSized(page, 'command list', '.command-bar-row');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');

    await page.locator('.topbar-menu > summary').click();
    const save = page.getByRole('button', { name: /^Save revision/ }).first();
    await expect(save).toBeVisible();
    await expect(save.locator('.topbar-menu-key')).toBeHidden();
    await expect(save).not.toContainText(/Ctrl|⌘/, { useInnerText: true });
  }
);

test(
  'a disabled command’s wrapped reason stays inside its own row on a phone',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    // An empty project: Export STEP and Export mesh are disabled with
    // "Create a body before exporting.", which wraps to two lines at 390 px.
    // The rows kept the list's 44 px track and that second line ran over
    // the next command's name (13 November review recheck, I23).
    await stubApi(page);
    await createProject(page, 'Wrapped reasons');
    await promptField(page).click();
    await promptField(page).fill('ex');
    const rows = page.locator('.palette-row');
    await expect(
      page.locator('.palette-row', { hasText: 'Create a body before' }).first()
    ).toBeVisible();
    const overflowing = await rows.evaluateAll((elements) =>
      elements
        .filter((element) => element.scrollHeight > element.clientHeight + 1)
        .map((element) => element.textContent)
    );
    expect(overflowing, 'rows whose text runs past them').toEqual([]);
  }
);

test(
  'a touch tablet keeps each top-bar label inside its action',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    // Wide enough to label File and Settings, coarse enough for the 44 px
    // rule: each action was held to exactly 44 px and drew its label over
    // the next one (13 November review recheck, I1).
    await page.setViewportSize({ width: 1366, height: 1024 });
    await stubApi(page);
    await createProject(page, 'Tablet labels');
    const actions = page.locator(
      '.topbar-actions > :is(button, .topbar-action), .topbar-actions .topbar-menu > summary'
    );
    await expect(actions.first()).toBeVisible();
    await expect(
      page.locator('.topbar-actions').getByText('Settings', { exact: true })
    ).toBeVisible();
    const cut = await actions.evaluateAll((elements) =>
      elements
        .filter(
          (element) =>
            element.getBoundingClientRect().width > 0 &&
            element.scrollWidth > element.clientWidth + 1
        )
        .map((element) => element.textContent?.trim())
    );
    expect(cut, 'top-bar actions drawn past their box').toEqual([]);
    for (const action of await actions.all()) {
      if (!(await action.isVisible())) continue;
      expect((await box(action)).width).toBeGreaterThanOrEqual(44);
    }
  }
);

test.describe('an iPad in the regular workspace', () => {
  // Its default layout, on its side: the desktop's, under a finger.
  test.use({ viewport: { width: 1194, height: 834 } });

  /**
   * A parameter's type is a transparent select over the chip that shows it:
   * found by sight, so only its size counts.
   */
  async function expectTabletSized(page: Page, where: string, within?: string) {
    await settled(page);
    const small = (await smallTouchTargets(page, { within })).filter(
      ({ className, hit }) =>
        !(
          className.includes('param-quantity') &&
          hit.width >= 44 &&
          hit.height >= 44
        )
    );
    expect(
      unexplained(small),
      `controls under 44 px on a tablet: ${where}`
    ).toEqual([]);
  }

  test('every mode, panel, parameter and relation is a 44 px target', async ({
    page
  }) => {
    test.slow();
    await stubApi(page, {
      panelLayout: { right: [['parameters']] },
      commandFoldClosed: true
    });
    await openDemo(page);
    const parameters = page.getByRole('region', { name: 'Parameters' });
    await expect(
      parameters.getByRole('button', {
        name: 'More actions for parameter width'
      })
    ).toBeVisible();
    await expectTabletSized(page, 'Build with Parameters');

    // What left the row and the header is one tap away.
    await parameters
      .getByRole('button', { name: 'More actions for parameter width' })
      .tap();
    await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    await page.keyboard.press('Escape');
    await parameters.getByRole('button', { name: 'Move Parameters' }).tap();
    await expect(
      page.getByRole('menuitem', { name: 'Pop out Parameters' })
    ).toBeVisible();
    await page.keyboard.press('Escape');

    for (const mode of ['View', 'Tweak', 'Assemble', 'Draw']) {
      await page
        .locator('.mode-switch')
        .getByRole('button', { name: mode })
        .tap();
      // The loaded rail, not its placeholder (see the phone's scan above).
      const rail = { View: '.view-mode-bar', Tweak: '.tweak-rail' }[mode];
      if (rail)
        await expect(
          page.locator(`${rail}:not(.view-tools-loading, .tweak-rail-loading)`)
        ).toBeVisible();
      await expectTabletSized(page, mode);
    }
  });

  test('the Assemble panel, its open rows and the joint tool are 44 px targets', async ({
    page
  }) => {
    test.slow();
    await stubApi(page);
    // Tall enough to hold the whole panel: a control cut by the panel's
    // scrolling edge measures short.
    await page.setViewportSize({ width: 834, height: 1900 });
    await page.goto('/');
    await page.getByRole('button', { name: /^Open demo: Scissors/ }).tap();
    await expect(page.locator('.viewer-host canvas')).toBeVisible({
      timeout: 120_000
    });
    const panel = page.locator('.assembly-panel');
    await expect(panel).toBeVisible({ timeout: 60_000 });
    const joint = panel
      .getByRole('region', { name: 'Joints' })
      .getByRole('button', { name: /^Pivot/ })
      .first();
    if ((await joint.getAttribute('aria-expanded')) !== 'true')
      await joint.tap();
    await expect(
      panel.getByRole('button', { name: 'Delete joint' })
    ).toBeVisible();
    await expectTabletSized(page, 'a joint open', '.assembly-panel');

    await panel
      .getByRole('region', { name: 'Parts' })
      .getByRole('button', { name: /^Upper blade/ })
      .first()
      .tap();
    await expect(
      panel.getByRole('button', { name: 'Remove from assembly' })
    ).toBeVisible();
    await expectTabletSized(page, 'a part open', '.assembly-panel');

    await panel.getByRole('button', { name: 'Joint', exact: true }).tap();
    await panel.getByText('Limits (optional)').tap();
    await expectTabletSized(page, 'Add joint', '.assembly-panel');
  });

  test('a tap leaves no hover standing on what it switched off', async ({
    page
  }) => {
    test.slow();
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openDemo(page);
    const grid = page.getByRole('button', { name: /^Toggle grid/ });
    await expect(grid).toHaveAttribute('aria-pressed', 'true');
    await grid.tap();
    await expect(grid).toHaveAttribute('aria-pressed', 'false');
    // The browser still calls it hovered; it must not be painted so.
    await expect
      .poll(() => grid.evaluate((element) => element.matches(':hover')))
      .toBe(true);
    await settled(page);
    await expect(grid).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  });
});
