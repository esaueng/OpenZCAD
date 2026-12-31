import { readFileSync } from 'node:fs';
import type { Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expectBodyCount,
  test,
  expect,
  createProject,
  MODEL_ONLY,
  revealModelPanel,
  seedDismissedWorkspaceTour,
  modelPanel,
  stubApi,
  waitForStillViewport,
  waitForSurfacesToSettle
} from './openzcad-fixtures';

test(
  'first-model tour rides the real workflow and never returns',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page, {
      workspaceTour: true,
      panelLayout: null,
      commandFoldClosed: true
    });
    await createProject(page, 'Tour Part');

    // The empty stage's invitation is the first step: the guide waits for
    // a shape instead of repeating it over the stage, and rings no rail.
    const tour = page.locator('.workspace-tour');
    await expect(page.locator('.stage-empty')).toBeVisible();
    await expect(tour).toHaveCount(0);
    await expect(page.locator('.tour-target')).toHaveCount(0);
    await expect(modelPanel(page, 'History')).toBeVisible();

    // The first shape brings it in, on the step after it, the first ticked.
    await createPrimitiveInPlace(page, 'box');
    await expect(tour).toContainText('Select to edit');
    await expect(tour.locator('.workspace-tour-count')).toHaveText('2/4');
    await expect(page.locator('.tour-target')).toHaveCount(0);

    // So does selecting geometry once the exact build is ready.
    await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();
    const canvas = page.locator('.viewer-host canvas');
    const bounds = await canvas.boundingBox();
    expect(bounds).not.toBeNull();
    await canvas.click({
      position: { x: bounds!.width / 2, y: bounds!.height / 2 }
    });
    await expect(tour).toContainText('The history is the model');
    // History is pinned on a fresh device. Teach its contents directly
    // without asking the user to toggle it closed from the rail.
    const history = page.getByRole('button', {
      name: 'History panel',
      exact: true
    });
    await expect(history).toHaveAttribute('aria-pressed', 'true');
    await expect(
      modelPanel(page, 'History').getByRole('heading', { name: 'History 1' })
    ).toBeVisible();
    await expect(page.locator('.feature-row')).toHaveCount(1);
    await expect(page.getByText(/^Loading feature history/)).toBeHidden();
    await test.info().attach('history-tour-opened-panel', {
      body: await page.screenshot(),
      contentType: 'image/png'
    });

    // The lesson remains visible until Next even though History was open
    // before the tour reached this step (I16).
    await expect(tour).toContainText('The history is the model');
    await expect(tour).toContainText(
      'History lists every feature in build order'
    );
    await expect(tour).toContainText('Drag a grip to reorder');
    // The open panel is the lesson: nothing is ringed, not the panel, not
    // the button that would open it.
    await expect(page.locator('.tour-target')).toHaveCount(0);
    await tour.getByRole('button', { name: 'Next' }).click();
    // The last step shows where Export lives; Finish on it is the same
    // dismissal as skipping.
    await expect(tour).toContainText('Take it with you');
    await expect(tour).toContainText('File › Export');
    await expect(page.locator('.file-menu > summary')).toHaveClass(
      /tour-target/
    );
    await expect(page.locator('.tour-target')).toHaveCount(1);
    await tour.getByRole('button', { name: 'Finish' }).click();
    await expect(tour).toHaveCount(0);

    // The dismissal is a device habit: the restored workspace stays clean.
    await page.reload();
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeVisible();
    await expect(tour).toHaveCount(0);
    // A restored model is independently ineligible, so a second EMPTY project
    // proves Finish was persisted as a device habit rather than merely hidden.
    await page.getByTitle('Back to projects').click();
    await page.getByLabel('Project name').fill('Another Tour Part');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeVisible();
    await expect(tour).toHaveCount(0);
  }
);

test('a second empty project picks the tour up where the first left it', async ({
  page
}) => {
  await stubApi(page, {
    workspaceTour: true,
    panelLayout: null,
    commandFoldClosed: true
  });
  await createProject(page, 'Tour First Part');
  const tour = page.locator('.workspace-tour');
  await createPrimitiveInPlace(page, 'box');
  await expect(tour).toContainText('Select to edit');
  await expect(tour.locator('.workspace-tour-count')).toHaveText('2/4');
  await tour.getByRole('button', { name: 'Next' }).click();
  await expect(tour.locator('.workspace-tour-count')).toHaveText('3/4');

  // It began again at 1/4 in every new empty project (I16). The second
  // empty project shows the guide once its first shape is in, at the
  // step the first project reached.
  await page.getByTitle('Back to projects').click();
  await page.getByLabel('Project name').fill('Tour Second Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();
  await expect(tour).toHaveCount(0);
  await createPrimitiveInPlace(page, 'box');
  await expect(tour).toContainText('The history is the model');
  await expect(tour.locator('.workspace-tour-count')).toHaveText('3/4');
});

test(
  'manual tour advance reveals a closed History control without moving keyboard focus',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page, {
      workspaceTour: true,
      panelLayout: MODEL_ONLY,
      commandFoldClosed: true
    });
    await createProject(page, 'Tour Keyboard Part');

    await createPrimitiveInPlace(page, 'box');

    const tour = page.locator('.workspace-tour');
    await expect(tour).toContainText('Select to edit');
    const next = tour.getByRole('button', { name: 'Next' });
    await next.focus();
    await page.keyboard.press('Enter');
    await expect(tour).toContainText('The history is the model');
    await expect(next).toBeFocused();
    await expect(modelPanel(page, 'History')).toHaveCount(0);
    const history = page.getByRole('button', {
      name: 'History panel',
      exact: true
    });
    await expect(history).toBeVisible();
    await expect(history).toHaveClass(/tour-target/);
    await history.click();
    await expect(modelPanel(page, 'History')).toBeVisible();
    await expect(page.locator('.feature-row')).toHaveCount(1);
    await tour.getByRole('button', { name: 'Close modeling guide' }).click();
    await expect(tour).toHaveCount(0);
    await expect(history).not.toHaveClass(/tour-target/);
    // Opening the temporary History panel moves the keyboard into it; leaving
    // the guide returns there rather than back to its rail opener.
    await expect(modelPanel(page, 'History')).toBeFocused();

    await page.reload();
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeVisible();
    await expect(tour).toHaveCount(0);
    await page.getByTitle('Back to projects').click();
    await page.getByLabel('Project name').fill('Another Keyboard Tour Part');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeVisible();
    await expect(tour).toHaveCount(0);
  }
);

const OCCT_BOX_STEP = readFileSync(
  new URL('../fixtures/step/occt-box-20x16x12.step', import.meta.url)
);

/**
 * Holds the STEP import in flight: its reader's WebAssembly is fetched when
 * the run starts, so the run stays running until `release` is called.
 */
async function holdStepImport(page: Page) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/remus_wasm_io_bg-[^/]*\.wasm$/, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

/**
 * Counts every moment, across the whole run, that the guide's card stands
 * while an import still runs (its pill's spinner, or the empty stage's
 * "Importing …" note): sampling would miss a card that mounts on the same
 * render as the imported feature.
 */
async function watchGuideDuringImport(page: Page) {
  const seen = { running: 0, guideWhileRunning: 0 };
  await page.exposeFunction(
    'ozTourImport',
    (running: boolean, guide: boolean) => {
      if (running) seen.running += 1;
      if (running && guide) seen.guideWhileRunning += 1;
    }
  );
  await page.evaluate(() => {
    const report = () =>
      (
        window as unknown as {
          ozTourImport(running: boolean, guide: boolean): void;
        }
      ).ozTourImport(
        document.querySelector(
          '.activity-pill .activity-spin, .stage-empty.is-incoming'
        ) !== null,
        document.querySelector('.workspace-tour') !== null
      );
    new MutationObserver(report).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class']
    });
  });
  return seen;
}

// Owner review: importing a STEP file into a new project, the guide said
// "click Box" all through the import. The import is the first step: the
// guide stays off the stage while it runs and arrives with the model, on
// the step after it.
test(
  'an import into an empty project is the guide’s first step',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, {
      workspaceTour: true,
      panelLayout: null,
      commandFoldClosed: true
    });
    await createProject(page, 'Tour Import');
    const tour = page.locator('.workspace-tour');
    const seen = await watchGuideDuringImport(page);
    const release = await holdStepImport(page);
    await page.getByLabel(/^Import STEP or /).setInputFiles({
      name: 'occt-box-20x16x12.step',
      mimeType: 'application/step',
      buffer: OCCT_BOX_STEP
    });
    // Running: the stage says the file is coming, and no guide stands.
    await expect(page.locator('.stage-empty.is-incoming')).toBeVisible();
    await expect(page.locator('.activity-pill .activity-spin')).toBeVisible();
    await expect(tour).toHaveCount(0);
    release();
    await expectBodyCount(page, 1);
    await expect(tour).toContainText('Select to edit');
    await expect(tour.locator('.workspace-tour-count')).toHaveText('2/4');
    expect(seen.running).toBeGreaterThan(0);
    expect(seen.guideWhileRunning).toBe(0);
  }
);

// The import gate on its own: in a project that already has a body, the
// guide is up, steps aside while a file comes in, and comes back at the
// same step once the file has landed (review on #2605).
test('a running import hides the guide in a project that has a body', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page, {
    workspaceTour: true,
    panelLayout: null,
    commandFoldClosed: true
  });
  await createProject(page, 'Tour Import Second');
  await createPrimitiveInPlace(page, 'box');
  const tour = page.locator('.workspace-tour');
  await expect(tour).toContainText('Select to edit');
  const seen = await watchGuideDuringImport(page);
  const release = await holdStepImport(page);
  await page.getByLabel(/^Import STEP or /).setInputFiles({
    name: 'occt-box-20x16x12.step',
    mimeType: 'application/step',
    buffer: OCCT_BOX_STEP
  });
  await expect(page.locator('.activity-pill .activity-spin')).toBeVisible();
  await expect(tour).toHaveCount(0);
  release();
  await expectBodyCount(page, 2);
  await expect(tour).toContainText('Select to edit');
  expect(seen.running).toBeGreaterThan(0);
  expect(seen.guideWhileRunning).toBe(0);
});

// A Box's footprint dragged out but not yet Done is drawn as a body: the
// guide opened in the very command that makes the first body, and left
// again on Cancel (re-check on #2605). It waits for the committed body.
test('a Box preview does not bring the guide; its Done does', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, {
    workspaceTour: true,
    panelLayout: null,
    commandFoldClosed: true
  });
  await createProject(page, 'Tour Box Preview');
  const tour = page.locator('.workspace-tour');
  const canvas = page.locator('.viewer-host canvas');
  const bar = page.getByRole('group', { name: 'Box command' });
  // Every moment of the command, not a sample: a guide mounted while the
  // preview is drawn counts.
  const seen = { previewed: 0, guideDuringPreview: 0 };
  await page.exposeFunction(
    'ozTourPreview',
    (previewed: boolean, guide: boolean) => {
      if (previewed) seen.previewed += 1;
      if (previewed && guide) seen.guideDuringPreview += 1;
    }
  );
  await page.evaluate(() => {
    const report = () => {
      const canvas = document.querySelector('.viewer-host canvas');
      (
        window as unknown as {
          ozTourPreview(previewed: boolean, guide: boolean): void;
        }
      ).ozTourPreview(
        document.querySelector('[aria-label="Box command"]') !== null &&
          canvas?.getAttribute('data-e2e-rendered-bodies') === '1',
        document.querySelector('.workspace-tour') !== null
      );
    };
    new MutationObserver(report).observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-e2e-rendered-bodies', 'class']
    });
  });

  const dragFootprint = async () => {
    await page.keyboard.press('b');
    await expect(bar).toBeVisible();
    await waitForStillViewport(page);
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.45, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.6, {
      steps: 12
    });
    await page.mouse.up();
    // The footprint is drawn as a body while the command is still open.
    await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1');
  };

  await dragFootprint();
  await page.waitForTimeout(800);
  await expect(tour).toHaveCount(0);
  await bar.getByRole('button', { name: /^Cancel/ }).click();
  await expect(bar).toBeHidden();
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '0');
  await expect(tour).toHaveCount(0);

  await dragFootprint();
  await expect(tour).toHaveCount(0);
  await bar.getByRole('button', { name: /^Done/ }).click();
  await expectBodyCount(page, 1);
  await expect(tour).toContainText('Select to edit');
  expect(seen.previewed).toBeGreaterThan(0);
  expect(seen.guideDuringPreview).toBe(0);
});

// A saved version open for preview is read only and draws its own model:
// a sketch-only version had no body, but the live Box kept the guide up on
// "Select to edit" over it (re-check on #2605). It stands aside while the
// version is on screen, and comes back when the preview closes.
test('a saved version’s preview puts the guide aside', async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
  await createProject(page, 'Tour Version Preview');
  const tour = page.locator('.workspace-tour');
  await page
    .getByRole('button', { name: /^Sketch \(S\)/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);
  const canvas = page.locator('.viewer-host canvas');
  const bounds = (await canvas.boundingBox())!;
  await page.keyboard.press('r');
  await page.mouse.click(
    bounds.x + bounds.width * 0.55,
    bounds.y + bounds.height * 0.4
  );
  await page.mouse.click(
    bounds.x + bounds.width * 0.68,
    bounds.y + bounds.height * 0.55
  );
  await page.getByRole('button', { name: /^Finish sketch/i }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeHidden();
  await page.keyboard.press('ControlOrMeta+s');
  const saved = page.locator('.revision-row', {
    has: page.locator('.revision-reason', { hasText: 'Manual save' })
  });
  await expect(saved).toBeVisible();

  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  await expect(tour).toContainText('Select to edit');

  await revealModelPanel(page, 'Revisions');
  await saved.hover();
  await saved.getByRole('button', { name: 'Preview Manual save' }).click();
  const notice = page.getByRole('region', { name: 'Save preview' });
  await expect(notice).toContainText('Previewing “Manual save”');
  // The version on screen has no body: the viewport draws its sketch alone.
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '0');
  await expect(tour).toHaveCount(0);

  await notice.getByRole('button', { name: 'Close preview' }).click();
  await expect(notice).toHaveCount(0);
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1');
  await expect(tour).toContainText('Select to edit');
});

// A finished sketch is a History step with nothing to select: the guide
// opened on "Select to edit" over it (review on #2605). It waits for a
// body.
test('a sketch alone does not bring the guide; its first body does', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, {
    workspaceTour: true,
    panelLayout: null,
    commandFoldClosed: true
  });
  await createProject(page, 'Tour Sketch First');
  const tour = page.locator('.workspace-tour');
  await page
    .getByRole('button', { name: /^Sketch \(S\)/ })
    .first()
    .click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);
  const canvas = page.locator('.viewer-host canvas');
  const bounds = (await canvas.boundingBox())!;
  await page.keyboard.press('r');
  await page.mouse.click(
    bounds.x + bounds.width * 0.55,
    bounds.y + bounds.height * 0.4
  );
  await page.mouse.click(
    bounds.x + bounds.width * 0.68,
    bounds.y + bounds.height * 0.55
  );
  await page.getByRole('button', { name: /^Finish sketch/i }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeHidden();
  await expect(page.locator('.feature-row')).toHaveCount(1);
  await expectBodyCount(page, 0);
  // Give the guide every chance to (wrongly) mount.
  await page.waitForTimeout(800);
  await expect(tour).toHaveCount(0);
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  await expect(tour).toContainText('Select to edit');
});

// Opened by hand on a phone before the first Box, the guide arrived
// expanded over it (preview check on #2605): it keeps the phone's folded
// first look.
test.describe('on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('opened by hand before the first shape, it arrives folded', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
    await seedDismissedWorkspaceTour(page);
    await createProject(page, 'Phone Tour Reopened');
    await page.keyboard.press('?');
    await page.getByRole('button', { name: 'Open modeling guide' }).tap();
    const tour = page.locator('.workspace-tour');
    await expect(tour).toHaveCount(0);
    await createPrimitiveInPlace(page, 'box');
    await expect(tour).toBeVisible();
    await expect(
      tour.getByRole('button', { name: 'Expand modeling guide' })
    ).toHaveAttribute('aria-expanded', 'false');
    await expect(tour.locator('.workspace-tour-label')).toHaveText(
      'Select to edit'
    );
  });
});

// With both panels docked on an upright tablet, the 296px card ran 6px over
// the rail and the edge of its Objects and History buttons.
test.describe('on an upright tablet', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('the card stops short of the panel rail', async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 768, height: 1024 });
    await stubApi(page, {
      workspaceTour: true,
      panelLayout: null,
      commandFoldClosed: true
    });
    await createProject(page, 'Tablet Tour');
    await createPrimitiveInPlace(page, 'box');
    const tour = page.locator('.workspace-tour');
    await expect(tour).toContainText('Select to edit');
    await waitForSurfacesToSettle(page, ['.workspace-tour']);
    const card = (await tour.boundingBox())!;
    const rail = (await page.locator('.instrument-rail').boundingBox())!;
    expect(card.x + card.width).toBeLessThan(rail.x);
  });
});

test('opened by hand on an empty project, the guide waits for the first shape', async ({
  page
}) => {
  await stubApi(page, { workspaceTour: true, commandFoldClosed: true });
  await seedDismissedWorkspaceTour(page);
  await createProject(page, 'Tour Reopened Empty');
  const tour = page.locator('.workspace-tour');
  await page.keyboard.press('?');
  await page.getByRole('button', { name: 'Open modeling guide' }).click();
  // The invitation stays the stage's one voice, and says the first step;
  // the status says when the guide comes.
  await expect(page.locator('.stage-empty')).toBeVisible();
  await expect(tour).toHaveCount(0);
  await expect(page.getByRole('contentinfo')).toContainText(
    'Modeling guide on'
  );
  await createPrimitiveInPlace(page, 'box');
  await expect(tour).toContainText('Select to edit');
  // Closed part way, it says where it comes back from.
  await tour.getByRole('button', { name: 'Close modeling guide' }).click();
  await expect(tour).toHaveCount(0);
  await expect(page.getByRole('contentinfo')).toContainText(
    'Help & keyboard shortcuts opens it again'
  );
});

test('a project that opens with history never shows the tour', async ({
  page
}) => {
  await stubApi(page, { workspaceTour: true });
  await createProject(page, 'Veteran Part');
  await createPrimitiveInPlace(page, 'box');
  await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();

  // Leave WITHOUT skipping — the exit through the project list flushes the
  // local save, and the dismissal flag stays unset.
  await page.getByTitle('Back to projects').click();
  const savedProject = page.locator('.start-tile-open', {
    hasText: 'Veteran Part'
  });
  await expect(savedProject).toBeVisible();
  await savedProject.click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();

  // The tour was skipped by nobody — the project simply reopens WITH history,
  // so eligibility never latches even though the flag is still unset.
  await expect(page.locator('.feature-row')).toHaveCount(1);
  await expect(page.locator('.workspace-tour')).toHaveCount(0);
});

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

// The guide unmounted for every in-place command, so the card vanished as
// a Box began, its step and Close with it (#1947). It stays up now, above
// the command's bar: whole on a desktop, folded to its line on a phone
// (where it starts folded anyway), and back as it was when the command ends.
for (const view of [
  { width: 1440, height: 900, touch: false },
  { width: 360, height: 640, touch: true }
]) {
  test.describe(`at ${view.width}px`, () => {
    test.use({ hasTouch: view.touch, isMobile: view.touch });

    test(`the guide stays up above an in-place command's bar at ${view.width}px (#1947)`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: view.width, height: view.height });
      await stubApi(page, {
        workspaceTour: true,
        panelLayout: null,
        commandFoldClosed: true
      });
      await createProject(page, 'Tour In Place');
      const tour = page.locator('.workspace-tour');
      await createPrimitiveInPlace(page, 'box');
      await expect(tour).toContainText('Select to edit');
      const toggle = tour.getByRole('button', {
        name: /^(Expand|Minimize) modeling guide$/
      });
      // A phone's stage is the model's: the guide starts as its one line,
      // which still names the step.
      await expect(toggle).toHaveAttribute(
        'aria-expanded',
        view.touch ? 'false' : 'true'
      );

      await page.keyboard.press('b');
      const bar = page.getByRole('group', { name: 'Box command' });
      await expect(bar).toBeVisible();
      await expect(tour).toBeVisible();
      await expect(toggle).toHaveAttribute(
        'aria-expanded',
        view.touch ? 'false' : 'true'
      );
      await waitForSurfacesToSettle(page, ['.workspace-tour']);
      await test.info().attach(`guide-over-box-bar-${view.width}`, {
        body: await page.screenshot(),
        contentType: 'image/png'
      });
      // Clear of the bar, each taking its own presses.
      const card = (await tour.boundingBox())!;
      const barBox = (await bar.boundingBox())!;
      expect(card.y + card.height).toBeLessThanOrEqual(barBox.y + 0.5);
      for (const control of [
        toggle,
        tour.getByRole('button', { name: 'Close modeling guide' }),
        bar.getByRole('button', { name: /^Done/ }),
        bar.getByRole('button', { name: /^Cancel/ })
      ]) {
        await expect.poll(() => reachable(control)).toBe(true);
      }

      // Done makes the Box, and the guide is back as it was.
      await bar.getByRole('button', { name: /^Done/ }).click();
      await expect(bar).toBeHidden();
      await expect(tour).toContainText('Select to edit');
      await expect(toggle).toHaveAttribute(
        'aria-expanded',
        view.touch ? 'false' : 'true'
      );

      // Enter on the guide's own buttons is theirs, not the command's Done:
      // on Close it made another Box and left the guide open (PR review).
      if (!view.touch) {
        await page.keyboard.press('b');
        await expect(bar).toBeVisible();
        await expect(bar.getByRole('button', { name: /^Done/ })).toBeEnabled();
        await tour
          .getByRole('button', { name: 'Close modeling guide' })
          .focus();
        await page.keyboard.press('Enter');
        await expect(tour).toHaveCount(0);
        await expect(bar).toBeVisible();
        await expect(page.locator('.feature-row')).toHaveCount(2);
      }
    });
  });
}

// The desktop's corner card stood over part of the new box it asks to be
// clicked too, at 1280 × 800 and an undocked 768 × 1024 under a mouse. The
// box is framed above or beside the card now.
for (const [width, height] of [
  [1280, 800],
  [768, 1024]
] as const) {
  test(`the guide leaves the new box clear on a ${width} × ${height} desktop`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height });
    await stubApi(page, { workspaceTour: true });
    await createProject(page, 'Desktop guide box');
    const tour = page.locator('.workspace-tour');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await expect(tour).toContainText('Select to edit');
    await waitForSurfacesToSettle(page, ['.workspace-tour']);
    const canvas = page.locator('.viewer-host canvas');
    const card = (await tour.boundingBox())!;
    await expect
      .poll(async () => {
        const view = await canvas.evaluate(
          (element) =>
            new Promise<{
              screen: {
                left: number;
                right: number;
                top: number;
                bottom: number;
              } | null;
            }>((resolve) =>
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-bodies-in-view', {
                  detail: { resolve }
                })
              )
            )
        );
        const box = view.screen;
        if (box === null) return null;
        return (
          box.bottom <= card.y + 0.5 ||
          box.left >= card.x + card.width - 0.5 ||
          box.right <= card.x + 0.5
        );
      })
      .toBe(true);
  });
}

// A box panned beside the card, clear of it but past the one-rectangle
// clear stage above it, was reframed when Next was pressed (preview check
// on #1969). In plain view, it stays where the user put it.
test('Next leaves a box panned clear beside the guide where it is', async ({
  page
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await stubApi(page, {
    workspaceTour: true,
    panelLayout: null,
    commandFoldClosed: true
  });
  await createProject(page, 'Desktop guide next');
  const tour = page.locator('.workspace-tour');
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  await expect(tour).toContainText('Select to edit');
  await waitForSurfacesToSettle(page, ['.workspace-tour']);
  await waitForStillViewport(page);
  const canvas = page.locator('.viewer-host canvas');
  const inView = () =>
    canvas.evaluate(
      (element) =>
        new Promise<{
          screen: {
            left: number;
            right: number;
            top: number;
            bottom: number;
          } | null;
        }>((resolve) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-bodies-in-view', {
              detail: { resolve }
            })
          )
        )
    );
  const card = (await tour.boundingBox())!;
  const before = (await inView()).screen!;
  // Pan the box until its foot is past the card's top, beside it. The card
  // stands above the notice lane, so a box framed on the stage's middle is
  // often past its top already: it is then panned up a little, never under
  // the top bar, where it would no longer be in plain view.
  const dy =
    before.bottom > card.y + 100
      ? -Math.min(60, Math.max(0, before.top - 120))
      : card.y + 40 - before.bottom;
  const dx = Math.max(0, card.x + card.width + 20 - before.left);
  const x = (before.left + before.right) / 2;
  const y = (before.top + before.bottom) / 2;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(x + dx, y + dy, { steps: 16 });
  await page.mouse.up({ button: 'right' });
  await waitForStillViewport(page);
  const panned = (await inView()).screen!;
  // The setup this guards: beside the card, past its top, off the card.
  expect(panned.bottom).toBeGreaterThan(card.y);
  expect(panned.left).toBeGreaterThanOrEqual(card.x + card.width);
  expect(panned.right).toBeLessThan(1280);
  await tour.getByRole('button', { name: 'Next' }).click();
  await waitForSurfacesToSettle(page, ['.workspace-tour']);
  await page.waitForTimeout(600);
  await waitForStillViewport(page);
  const after = (await inView()).screen!;
  expect(Math.abs(after.left - panned.left)).toBeLessThan(1);
  expect(Math.abs(after.top - panned.top)).toBeLessThan(1);
  expect(Math.abs(after.right - panned.right)).toBeLessThan(1);
});
