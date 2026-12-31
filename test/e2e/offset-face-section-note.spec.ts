import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  expect,
  expectBodyCount,
  MODEL_ONLY,
  stubApi,
  test
} from './openzcad-fixtures';
import { chooseCompactMode } from './compactHelpers';

const ready = { timeout: 30_000 };

/** The +X face's world bounds along X, read from the rendered body. */
async function boxSpanX(canvas: Locator, axis = 0) {
  return canvas.evaluate(
    (element, axis) =>
      new Promise<{ min: number; max: number }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              resolve: (state: {
                bodyFaces: { worldBounds: { min: number[]; max: number[] } }[];
              }) => {
                const bounds = state.bodyFaces[0]!.worldBounds;
                resolve({ min: bounds.min[axis]!, max: bounds.max[axis]! });
              }
            }
          })
        );
      }),
    axis
  );
}

/** Arms the offset handle on the box's +X face, as a click on it would. */
async function armSideFace(canvas: Locator, normal = { x: 1, y: 0, z: 0 }) {
  await expect
    .poll(async () => {
      await canvas.evaluate(
        (element, normal) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-planar-face', {
              detail: { normal }
            })
          ),
        normal
      );
      return canvas.getAttribute('data-e2e-handle-x');
    }, ready)
    .not.toBeNull();
}

/** Puts a Right (YZ) cut at `position`, then puts the controls away. */
async function cutSideAt(
  page: Page,
  position: number,
  flipped = false,
  plane = 'Right (YZ plane)'
) {
  const toggle = page.getByRole('button', { name: /^Section view — now:/ });
  const panel = page.getByRole('group', { name: 'Section view', exact: true });
  await toggle.click();
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: plane }).click();
  const offset = panel.getByRole('spinbutton', { name: 'Cut position' });
  await offset.fill(String(position));
  await offset.press('Enter');
  if (flipped) {
    const flip = panel.getByRole('button', { name: 'Flip cut direction' });
    await flip.click();
    await expect(flip).toHaveAttribute('aria-pressed', 'true');
  }
  await toggle.click();
  await expect(panel).toBeHidden();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
}

/** Where the armed offset handle is on screen, and its screen direction. */
async function handleGrab(canvas: Locator) {
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY),
    dx: Number(element.dataset.e2eHandleDx),
    dy: Number(element.dataset.e2eHandleDy),
    perUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
  }));
  const rect = (await canvas.boundingBox())!;
  const start = { x: rect.x + handle.x, y: rect.y + handle.y };
  return {
    start,
    /** The screen point `units` along the handle from where it is. */
    at: (units: number) => ({
      x: start.x + handle.dx * handle.perUnit * units,
      y: start.y + handle.dy * handle.perUnit * units
    })
  };
}

async function openBlock(
  page: Page,
  dimensions = { width: 40, height: 20, depth: 10 },
  { compact = false }: { compact?: boolean } = {}
) {
  const document = addPrimitiveFeature(
    createProjectDocument('Section note block', toUserId('user_e2e')),
    {
      name: 'Block',
      bodyName: 'Block',
      primitiveKind: 'box',
      dimensions
    }
  );
  await page.goto('/');
  // A phone's library keeps Import in its ⋯ sheet; the file goes straight
  // to the same input there.
  if (!compact)
    await page.getByRole('button', { name: 'Import project' }).click();
  await page.getByLabel('Import project backup').setInputFiles({
    name: 'block.openzcad',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document,
        files: []
      })
    )
  });
  await expectBodyCount(page, 1);
}

test(
  'an offset face says when the section view hides part of it, and only then',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openBlock(page);
    const canvas = page.locator('.viewer-host canvas');
    const span = await boxSpanX(canvas);
    const note = page.locator('.section-hidden-notice');

    // A cut beyond the face keeps all of it: nothing is said.
    await cutSideAt(page, span.max + 5);
    await armSideFace(canvas);
    await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();
    await expect(note).toHaveCount(0);
    await page.keyboard.press('Escape');

    // A cut through the block hides the +X face: the bar says so.
    await cutSideAt(page, (span.min + span.max) / 2);
    await armSideFace(canvas);
    await expect(note).toBeVisible(ready);
    await expect(note).toContainText('Section view hides part of this face');
    await expect(note).toContainText('Turn the section view off');

    // At a phone's width the note wraps inside the window, uncovered.
    await page.setViewportSize({ width: 390, height: 844 });
    const closeDrawer = page.getByRole('button', {
      name: 'Close tools drawer'
    });
    if (await closeDrawer.isVisible()) await closeDrawer.click();
    await expect(note).toBeVisible(ready);
    const turnOff = note.getByRole('button', { name: 'Turn off section' });
    await expect(turnOff).toBeVisible();
    for (const part of [
      note.locator('strong'),
      note.locator('.section-hidden-notice-detail'),
      turnOff
    ]) {
      const box = (await part.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(844);
      // Nothing stands over it, and its words are not cut short.
      expect(
        await part.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          const top = element.ownerDocument.elementFromPoint(
            rect.left + rect.width / 2,
            rect.top + rect.height / 2
          );
          return (
            top !== null &&
            element.contains(top) &&
            element.scrollWidth <= element.clientWidth + 1
          );
        })
      ).toBe(true);
    }

    // Its way out turns the cut off, and the note goes with it.
    await turnOff.click();
    await expect(note).toHaveCount(0);
  }
);

test(
  'a face held past the cut mid-drag brings the note before release',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openBlock(page);
    const canvas = page.locator('.viewer-host canvas');
    const span = await boxSpanX(canvas);
    const note = page.locator('.section-hidden-notice');

    // A cut 1 mm beyond the +X face: the face at rest is whole.
    await cutSideAt(page, span.max + 1);
    await armSideFace(canvas);
    await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();
    await expect(note).toHaveCount(0);

    // Drag the face 3 mm outward and hold it there, never releasing: the
    // viewer's own mesh preview draws it past the cut, and the bar says so.
    const handle = await canvas.evaluate((element) => ({
      x: Number(element.dataset.e2eHandleX),
      y: Number(element.dataset.e2eHandleY),
      dx: Number(element.dataset.e2eHandleDx),
      dy: Number(element.dataset.e2eHandleDy),
      perUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
    }));
    const rect = (await canvas.boundingBox())!;
    const start = { x: rect.x + handle.x, y: rect.y + handle.y };
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(
      start.x + handle.dx * handle.perUnit * 3,
      start.y + handle.dy * handle.perUnit * 3,
      { steps: 12 }
    );
    // The drawn body reaches past the cut while the hand holds it.
    await expect
      .poll(async () => (await boxSpanX(canvas)).max, ready)
      .toBeGreaterThan(span.max + 1.5);
    await expect(note).toBeVisible(ready);
    await expect(note).toContainText('Section view hides part of this face');
    await page.mouse.up();
  }
);

test(
  'a release the edit refuses takes the note down with the restored face',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await openBlock(page);
    const canvas = page.locator('.viewer-host canvas');
    const span = await boxSpanX(canvas);
    const width = span.max - span.min;
    const note = page.locator('.section-hidden-notice');

    // A flipped cut keeps x ≥ min + 10: the +X face at rest is whole.
    await cutSideAt(page, span.min + 10, true);
    await armSideFace(canvas);
    await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();
    await expect(note).toHaveCount(0);

    // Push the face in until the viewer draws it inside the cut-away side.
    const grab = await handleGrab(canvas);
    await page.mouse.move(grab.start.x, grab.start.y);
    await page.mouse.down();
    const inside = grab.at(-(width - 6));
    await page.mouse.move(inside.x, inside.y, { steps: 8 });
    await expect(canvas).toHaveAttribute(
      'data-e2e-height-proxy-offset',
      /^-\d/,
      ready
    );
    await expect(note).toBeVisible(ready);

    // On past zero width in one move: the viewer cannot draw that and keeps
    // the last clipped mesh, so the note stays while it is on screen.
    const past = grab.at(-(width + 6));
    await page.mouse.move(past.x, past.y);
    const kept = await canvas.getAttribute('data-e2e-height-proxy-offset');
    expect(Number(kept)).toBeLessThan(-(width - 10));
    await expect(note).toBeVisible();
    await page.waitForTimeout(300);
    await expect(note).toBeVisible();

    // Let go there: the edit is refused and the viewer draws the block as
    // it was, whole on the kept side, so the note goes with the moved mesh.
    await page.mouse.up();
    await expect
      .poll(async () => (await boxSpanX(canvas)).max, ready)
      .toBeCloseTo(span.max, 3);
    await expect(canvas).not.toHaveAttribute(
      'data-e2e-height-proxy-offset',
      /.+/
    );
    // The face is whole again, so the note is gone and stays gone.
    await expect(note).toHaveCount(0);
    await page.waitForTimeout(500);
    await expect(note).toHaveCount(0);
  }
);

test(
  'a refused release keeps the note beside the refusal while its last preview is cut away',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1440, height: 1000 });
    // The default box, 30 × 18 × 24 mm, with the flipped top cut at 20 mm
    // of its height: the cut keeps everything above it.
    await openBlock(page, { width: 30, height: 18, depth: 24 });
    const canvas = page.locator('.viewer-host canvas');
    const span = await boxSpanX(canvas, 2);
    const cut = span.min + 20;
    const note = page.locator('.section-hidden-notice');
    await cutSideAt(page, cut, true, 'Top (XY plane)');
    await armSideFace(canvas, { x: 0, y: 0, z: 1 });
    // Offset the face itself, not the box's Resize.
    const offsetVerb = page
      .locator('.selection-rail')
      .getByRole('button', { name: 'Selection: Offset', exact: true });
    await offsetVerb.click();
    await expect(offsetVerb).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('direct-manipulation-value')).toBeVisible();
    await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
    await expect(note).toHaveCount(0);

    // Pull the top down through the cut and hold: the note shows.
    const grab = await handleGrab(canvas);
    await page.mouse.move(grab.start.x, grab.start.y);
    await page.mouse.down();
    const low = grab.at(-22);
    await page.mouse.move(low.x, low.y, { steps: 12 });
    await expect(note).toBeVisible(ready);
    // The exact frame for that value lands in place of the viewer's proxy.
    await expect(canvas).not.toHaveAttribute(
      'data-e2e-height-proxy-offset',
      /.+/,
      ready
    );
    await expect
      .poll(async () => (await boxSpanX(canvas, 2)).max, ready)
      .toBeLessThan(cut);
    await expect(note).toBeVisible();

    // On past zero height and let go: the edit is refused, and its last
    // valid preview stays drawn below the cut, so the note stays beside
    // the refusal rather than giving way to it.
    const past = grab.at(-30);
    await page.mouse.move(past.x, past.y);
    await page.mouse.up();
    const refusal = page.locator('.workspace-notice .edit-refusal');
    await expect(refusal).toBeVisible(ready);
    await expect(refusal).toContainText('Not built');
    await expect
      .poll(async () => (await boxSpanX(canvas, 2)).max, ready)
      .toBeLessThan(cut);
    await expect(note).toBeVisible();
    await expect(note).toContainText('Section view hides part of this face');
    await page.waitForTimeout(300);
    await expect(note).toBeVisible();

    // Turning the cut off from the note shows that preview, and the note goes.
    await note.getByRole('button', { name: 'Turn off section' }).click();
    await expect(note).toHaveCount(0);
    await expect(refusal).toBeVisible();
  }
);

type Box = { x: number; y: number; width: number; height: number };

function intersects(a: Box, b: Box) {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

/** Whether a press anywhere on `control`, its centre and its corners, lands on it. */
async function pressableWhole(control: Locator) {
  return control.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const inset = 2;
    return [
      [rect.left + rect.width / 2, rect.top + rect.height / 2],
      [rect.left + inset, rect.top + inset],
      [rect.right - inset, rect.top + inset],
      [rect.left + inset, rect.bottom - inset],
      [rect.right - inset, rect.bottom - inset]
    ].every(([x, y]) => {
      const top = element.ownerDocument.elementFromPoint(x!, y!);
      return top !== null && element.contains(top);
    });
  });
}

/** Whether a press at the centre of `control` lands on it. */
async function pressableAtCentre(control: Locator) {
  return control.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const top = element.ownerDocument.elementFromPoint(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2
    );
    return top !== null && element.contains(top);
  });
}

test(
  'the note’s Turn off section stands clear of the folded guide and above a phone’s keypad',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await page.setViewportSize({ width: 1280, height: 800 });
    await openBlock(page);
    const canvas = page.locator('.viewer-host canvas');
    const span = await boxSpanX(canvas);
    const note = page.locator('.section-hidden-notice');
    const turnOff = note.getByRole('button', { name: 'Turn off section' });

    // The guide, asked for again and folded, in the stage's lower-left corner.
    await page.keyboard.press('?');
    await page.getByRole('button', { name: 'Open modeling guide' }).click();
    const guide = page.locator('.workspace-tour');
    await expect(guide).toBeVisible();
    await guide
      .getByRole('button', { name: 'Minimize modeling guide' })
      .dispatchEvent('click');
    await expect(
      guide.getByRole('button', { name: 'Expand modeling guide' })
    ).toBeVisible();

    await cutSideAt(page, (span.min + span.max) / 2);
    await armSideFace(canvas);
    await expect(turnOff).toBeVisible(ready);

    // At 1280 × 800 the folded guide stood over the button's first letters.
    for (const size of [
      { width: 1280, height: 800 },
      { width: 1024, height: 768 },
      { width: 1440, height: 1000 }
    ]) {
      await page.setViewportSize(size);
      await expect(turnOff).toBeVisible();
      await expect(guide).toBeVisible();
      await expect
        .poll(async () =>
          intersects((await guide.boundingBox())!, (await note.boundingBox())!)
        )
        .toBe(false);
      expect(await pressableWhole(turnOff)).toBe(true);
    }

    // On a phone's width the value's keypad docks at the screen's foot,
    // over the guidance row: it covered the button's last 8 px. The note
    // stands in the keypad's sheet instead, whole, and the row's copy goes.
    await page.setViewportSize({ width: 390, height: 844 });
    const closeDrawer = page.getByRole('button', {
      name: 'Close tools drawer'
    });
    if (await closeDrawer.isVisible()) await closeDrawer.click();
    await page.getByTestId('direct-manipulation-value').click();
    await expectNoteInKeypadSheet(page);
  }
);

/** The section note stands in the keypad's sheet, whole and on screen. */
async function expectNoteInKeypadSheet(page: Page) {
  const keypad = page.locator('.numeric-keypad[data-placement="sheet"]');
  await expect(keypad).toBeVisible();
  // Wherever it is drawn, the one note shown can be pressed in full.
  const shown = page.locator('.section-hidden-notice:visible');
  await expect(shown).toHaveCount(1);
  const turnOff = shown.getByRole('button', { name: 'Turn off section' });
  await expect(turnOff).toBeInViewport({ ratio: 1 });
  expect(await pressableWhole(turnOff)).toBe(true);
  // It is the sheet's; the guidance row's copy, under the sheet, steps aside.
  await expect(keypad.locator('.section-hidden-notice')).toBeVisible();
  // Its way out turns the cut off and leaves the value open.
  await turnOff.click();
  await expect(page.locator('.section-hidden-notice')).toHaveCount(0);
  await expect(keypad).toBeVisible();
}

test.describe('on a touch phone in the regular workspace', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'with the digits and the system keyboard up the note stays on screen in the keypad',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await stubApi(page, { panelLayout: MODEL_ONLY });
      await page.addInitScript(() =>
        localStorage.setItem('openzcad.layout:v1', 'full')
      );
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openBlock(page);
      await expect(
        page.locator('.app-shell[data-shell="compact"]')
      ).toHaveCount(0);
      const canvas = page.locator('.viewer-host canvas');
      const span = await boxSpanX(canvas);
      await cutSideAt(page, (span.min + span.max) / 2);
      await armSideFace(canvas);
      await expect(page.locator('.section-hidden-notice')).toBeVisible(ready);

      // A phone, its visual viewport standing in for the browser's own so
      // the system keyboard can be raised: browsers that make room for the
      // keyboard shrink the visual viewport and leave the layout one alone.
      await page.setViewportSize({ width: 390, height: 664 });
      const closeDrawer = page.getByRole('button', {
        name: 'Close tools drawer'
      });
      if (await closeDrawer.isVisible()) await closeDrawer.tap();
      await page.evaluate(() => {
        const visual = new EventTarget();
        const state = { height: window.innerHeight };
        Object.defineProperties(visual, {
          height: { get: () => state.height },
          width: { get: () => window.innerWidth },
          offsetTop: { get: () => 0 },
          offsetLeft: { get: () => 0 },
          pageTop: { get: () => window.scrollY },
          pageLeft: { get: () => window.scrollX },
          scale: { get: () => 1 }
        });
        Object.defineProperty(window, 'visualViewport', {
          configurable: true,
          get: () => visual
        });
        (
          window as unknown as { raiseKeyboard(px: number): void }
        ).raiseKeyboard = (px: number) => {
          state.height = window.innerHeight - px;
          visual.dispatchEvent(new Event('resize'));
        };
      });
      const sectionLine = page.locator('.workspace-toast[data-section-line]');
      await expect(sectionLine).toBeVisible();
      await page.getByTestId('direct-manipulation-value').tap();
      const keypad = page.locator('.numeric-keypad[data-placement="sheet"]');
      await expect(keypad).toHaveAttribute('data-grid', 'open');
      // The sheet carries the note, so the status line's own section line,
      // the same way out behind the open digits, is not left reachable by
      // Tab; the footer's status summary is still read out.
      await expect(
        sectionLine.getByRole('button', { name: 'Turn off section view' })
      ).toBeHidden();
      expect(
        await sectionLine
          .locator('.workspace-status-summary')
          .evaluate((element) => getComputedStyle(element).visibility)
      ).toBe('visible');

      // The keyboard comes up, leaving 304 px: the sheet rides above it and
      // the value and the note stay inside what is shown, the digits under.
      await page.evaluate(() =>
        (
          window as unknown as { raiseKeyboard(px: number): void }
        ).raiseKeyboard(360)
      );
      const visibleBottom = 664 - 360;
      const value = keypad.getByRole('textbox');
      const turnOff = keypad
        .locator('.section-hidden-notice')
        .getByRole('button', { name: 'Turn off section' });
      await expect
        .poll(async () => {
          const boxes = [
            await keypad.boundingBox(),
            await value.boundingBox(),
            await turnOff.boundingBox()
          ];
          return boxes.every(
            (box) =>
              box !== null && box.y >= 0 && box.y + box.height <= visibleBottom
          );
        })
        .toBe(true);
      expect(await pressableWhole(turnOff)).toBe(true);
      await expect(
        page.locator('.command-bar-lane .section-hidden-notice')
      ).toBeHidden();

      // Pressed, it turns the cut off and the value keeps the focus, so the
      // keyboard stays up for it.
      await value.focus();
      await turnOff.tap();
      await expect(page.locator('.section-hidden-notice')).toHaveCount(0);
      await expect(value).toBeFocused();
    }
  );

  test(
    'a keypad without the note leaves the section line and its Turn off in place',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await stubApi(page, { panelLayout: MODEL_ONLY });
      await page.addInitScript(() =>
        localStorage.setItem('openzcad.layout:v1', 'full')
      );
      await page.setViewportSize({ width: 1440, height: 1000 });
      await openBlock(page);
      const canvas = page.locator('.viewer-host canvas');
      const span = await boxSpanX(canvas);
      await cutSideAt(page, (span.min + span.max) / 2);

      // A Fillet's radius on a phone: its keypad has no section note.
      await page.setViewportSize({ width: 390, height: 664 });
      const closeDrawer = page.getByRole('button', {
        name: 'Close tools drawer'
      });
      if (await closeDrawer.isVisible()) await closeDrawer.tap();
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
          ready
        )
        .toBe(true);
      const sectionLine = page.locator('.workspace-toast[data-section-line]');
      const turnOff = sectionLine.getByRole('button', {
        name: 'Turn off section view'
      });
      expect(await pressableAtCentre(turnOff)).toBe(true);
      await page.getByTestId('direct-manipulation-value').tap();
      const keypad = page.locator('.numeric-keypad[data-placement="sheet"]');
      await expect(keypad).toHaveAttribute('data-grid', 'open');
      await expect(keypad.locator('.section-hidden-notice')).toHaveCount(0);
      // The open digits stand over the status line, as they did before the
      // note had a place in the sheet; the line is not hidden for it, so it
      // stays in the tab order.
      expect(
        await turnOff.evaluate(
          (element) => getComputedStyle(element).visibility
        )
      ).toBe('visible');
      // Folded, the sheet leaves the line's Turn off to a press, and it works.
      await keypad.getByRole('button', { name: 'Keypad' }).tap();
      await expect(keypad).toHaveAttribute('data-grid', 'closed');
      await expect.poll(() => pressableAtCentre(turnOff)).toBe(true);
      await turnOff.tap();
      await expect(sectionLine).toHaveCount(0);
    }
  );
});

test.describe('in the compact workspace', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'Enter and Space on a refusal’s Why? open its explanation, never the keypad',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await stubApi(page);
      await page.addInitScript(() => {
        if (!sessionStorage.getItem('compact-seeded')) {
          sessionStorage.setItem('compact-seeded', '1');
          localStorage.setItem('openzcad.layout:v1', 'compact');
        }
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await openBlock(page, undefined, { compact: true });
      await expect(
        page.locator('.app-shell[data-shell="compact"]')
      ).toBeVisible(ready);
      const canvas = page.locator('.viewer-host canvas');
      const span = await boxSpanX(canvas);
      const sheet = page.locator('.compact-sheet');

      // A Right cut through the block, from View's Section view.
      await chooseCompactMode(page, 'View', { tap: true });
      await page
        .getByRole('toolbar', { name: 'View tools' })
        .getByRole('button', { name: 'Section view', exact: true })
        .tap();
      const cut = sheet.getByRole('switch', { name: 'Section cut' });
      await cut.tap();
      await expect(cut).toHaveAttribute('aria-checked', 'true');
      await sheet.getByRole('button', { name: 'Right (YZ plane)' }).tap();
      const position = sheet.getByRole('spinbutton', { name: 'Cut position' });
      await position.fill(String((span.min + span.max) / 2));
      await position.press('Enter');
      await sheet
        .getByRole('button', { name: 'Close sheet', exact: true })
        .tap();
      await chooseCompactMode(page, 'Build', { tap: true });

      // The +X face pushed in past the block's width: refused on release.
      await armSideFace(canvas);
      const grab = await handleGrab(canvas);
      await page.mouse.move(grab.start.x, grab.start.y);
      await page.mouse.down();
      const inside = grab.at(-(span.max - span.min) * 0.75);
      await page.mouse.move(inside.x, inside.y, { steps: 8 });
      const past = grab.at(-(span.max - span.min + 10));
      await page.mouse.move(past.x, past.y, { steps: 4 });
      await page.mouse.up();
      const refusal = sheet.locator('.edit-refusal');
      const why = refusal.getByRole('button', { name: 'Why?' });
      await expect(why).toBeVisible(ready);
      await expect(sheet.locator('.section-hidden-notice')).toBeVisible();
      const keypad = page.locator('.numeric-keypad');
      await expect(keypad).toHaveCount(0);

      // Enter on Why? opens the explanation, and only that.
      await why.focus();
      await page.keyboard.press('Enter');
      await expect(why).toHaveAttribute('aria-expanded', 'true');
      await expect(refusal.locator('.edit-refusal-card')).toBeVisible();
      await page.waitForTimeout(300);
      await expect(keypad).toHaveCount(0);
      // Again closes it; Space opens it the same way.
      await page.keyboard.press('Enter');
      await expect(why).toHaveAttribute('aria-expanded', 'false');
      await page.keyboard.press(' ');
      await expect(why).toHaveAttribute('aria-expanded', 'true');
      await page.waitForTimeout(300);
      await expect(keypad).toHaveCount(0);

      // Enter on the note's Turn off section turns the cut off.
      await sheet.getByRole('button', { name: 'Turn off section' }).focus();
      await page.keyboard.press('Enter');
      await expect(page.locator('.section-hidden-notice')).toHaveCount(0);
      await expect(keypad).toHaveCount(0);
    }
  );
});
