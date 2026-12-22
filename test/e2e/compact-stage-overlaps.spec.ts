import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  expectCompactWorkspace,
  newCompactProject,
  preferCompact,
  waitForSheetToSettle
} from './compactHelpers';
import {
  expect,
  MODEL_ONLY,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

const PHONE = { width: 440, height: 956 };

async function openCompact(
  page: Page,
  scheme: 'light' | 'dark',
  document: ProjectDocument | null = null,
  size = PHONE
) {
  await stubApi(page, { panelLayout: MODEL_ONLY });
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
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize(size);
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
  if (document) {
    await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
      'data-e2e-rendered-bodies',
      String(document.bodyOrder.length),
      { timeout: 60_000 }
    );
  }
}

function sheet(page: Page) {
  return page.locator('.compact-sheet');
}

function sketchTools(page: Page) {
  return page.getByRole('toolbar', { name: 'Sketch tools' });
}

/** The open sketch's plane points in client pixels. */
async function planeToScreen(page: Page, points: [number, number][]) {
  const state = await page.locator('.viewer-host canvas').evaluate(
    (element, project) =>
      new Promise<{ screen: { x: number; y: number }[] }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-sketch-state', {
            detail: {
              project: project.map(([x, y]) => ({ x, y })),
              resolve: (value: { screen: { x: number; y: number }[] } | null) =>
                resolve(value ?? { screen: [] })
            }
          })
        );
      }),
    points
  );
  return state.screen;
}

/** A circle on Top, finished: one region ready to extrude. */
async function circleSketch(page: Page) {
  await page
    .getByRole('group', { name: 'Build tray' })
    .getByRole('button', { name: 'All tools' })
    .tap();
  await sheet(page)
    .getByRole('region', { name: 'Create' })
    .getByRole('button', { name: 'Sketch', exact: true })
    .tap();
  await sheet(page).getByRole('button', { name: 'Top (XY)' }).tap();
  await expect(sketchTools(page)).toBeVisible({ timeout: 30_000 });
  await sketchTools(page)
    .getByRole('button', { name: /^Circle:/, exact: true })
    .tap();
  await waitForSheetToSettle(page);
  for (const point of await planeToScreen(page, [
    [0, 0],
    [15, 0]
  ])) {
    await page.touchscreen.tap(point.x, point.y);
  }
  await sketchTools(page)
    .getByRole('button', { name: 'Select', exact: true })
    .tap();
  await page.getByRole('button', { name: 'Finish sketch', exact: true }).tap();
  await expect(sketchTools(page)).toHaveCount(0);
}

/** Extrude from Build's tray, the circle's region picked. */
async function startExtrude(page: Page): Promise<Locator> {
  await sheet(page)
    .getByRole('group', { name: 'Build tray' })
    .getByRole('button', { name: 'Extrude' })
    .tap();
  const bar = sheet(page).getByRole('group', { name: 'Extrude command' });
  const centre = await page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<{ x: number; y: number }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points: [[0, 0, 0]],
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
          await page.touchscreen.tap(centre.x, centre.y);
        }
        return bar.count();
      },
      { timeout: 60_000 }
    )
    .toBe(1);
  return bar;
}

/** The armed arrow's grab point and the value chip, in client pixels. */
async function handleAndChip(page: Page) {
  const canvas = page.locator('.viewer-host canvas');
  const box = (await canvas.boundingBox())!;
  const handles = JSON.parse(
    (await canvas.getAttribute('data-e2e-region-handles')) ?? '[]'
  ) as { x: number; y: number }[];
  const chip = await page
    .getByTestId('direct-manipulation-value')
    .first()
    .boundingBox();
  return {
    grab: handles[0]
      ? { x: box.x + handles[0].x, y: box.y + handles[0].y }
      : null,
    chip
  };
}

/** Where the controls riding the sheet start: the stage's clear foot. */
async function ridingTop(page: Page) {
  return page.evaluate(() =>
    Math.min(
      ...[...document.querySelectorAll('.compact-stage-controls > *')]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => rect.top),
      document.querySelector('.compact-sheet')!.getBoundingClientRect().top
    )
  );
}

/** The camera's pose: where it stands and what it looks at. */
async function cameraPose(page: Page) {
  return page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<{ position: number[]; target: number[] }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-input-state', {
            detail: {
              resolve: (state: {
                camera: { position: number[]; target: number[] };
              }) => resolve(state.camera)
            }
          })
        );
      })
  );
}

/**
 * A mouse button held on the camera, routed through its orbit controls: an
 * orbit held still. Says whether the controls took it.
 */
async function holdCamera(
  page: Page,
  type: 'pointerdown' | 'pointerup',
  at: { x: number; y: number }
) {
  return page.locator('.viewer-host canvas').evaluate(
    (element, { type, at }) =>
      new Promise<number | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-control-pointer', {
            detail: {
              type,
              init: {
                button: 0,
                buttons: type === 'pointerdown' ? 1 : 0,
                clientX: at.x,
                clientY: at.y,
                pointerId: 1
              },
              resolve: (state: { controlState: number | null }) =>
                resolve(state.controlState)
            }
          })
        );
      }),
    { type, at }
  );
}

/**
 * A pan of the view by `by` pixels, routed through the orbit controls on
 * whichever mouse button pans: content follows the pointer.
 */
async function panView(page: Page, by: { x: number; y: number }) {
  await page.locator('.viewer-host canvas').evaluate(
    (element, by) =>
      new Promise<void>((resolve) => {
        const send = (
          type: 'pointerdown' | 'pointermove' | 'pointerup',
          init: PointerEventInit
        ) =>
          new Promise<{ mouseButtons: Record<string, number> }>((done) =>
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-control-pointer', {
                detail: { type, init: { pointerId: 1, ...init }, resolve: done }
              })
            )
          );
        void (async () => {
          const bounds = element.getBoundingClientRect();
          const from = {
            x: bounds.left + bounds.width / 2,
            y: bounds.top + bounds.height / 3
          };
          // Read which button pans (THREE.MOUSE.PAN is 2).
          const { mouseButtons } = await send('pointermove', {
            clientX: from.x,
            clientY: from.y
          });
          const button = (['LEFT', 'MIDDLE', 'RIGHT'] as const).findIndex(
            (name) => mouseButtons[name] === 2
          );
          const buttons = [1, 4, 2][button]!;
          await send('pointerdown', {
            button,
            buttons,
            clientX: from.x,
            clientY: from.y
          });
          for (let index = 1; index <= 8; index++) {
            await send('pointermove', {
              button: -1,
              buttons,
              clientX: from.x + (by.x * index) / 8,
              clientY: from.y + (by.y * index) / 8
            });
          }
          await send('pointerup', {
            button,
            buttons: 0,
            clientX: from.x + by.x,
            clientY: from.y + by.y
          });
          resolve();
        })();
      }),
    by
  );
}

/** Pans the view until the armed handle's grab point stands at `y`. */
async function panHandleTo(
  page: Page,
  grab: () => Promise<{ x: number; y: number } | null>,
  y: number
) {
  await expect
    .poll(
      async () => {
        const from = await grab();
        if (from === null) return Infinity;
        const off = y - from.y;
        if (Math.abs(off) >= 12) {
          await panView(page, { x: 0, y: off });
          await waitForStillViewport(page);
        }
        return Math.abs(off);
      },
      { timeout: 20_000 }
    )
    .toBeLessThan(12);
}

/** The region arrow's grab point, in client pixels. */
async function regionGrab(page: Page) {
  return (await handleAndChip(page)).grab;
}

/** The top of the compact sheet, in client pixels. */
function sheetTop(page: Page) {
  return sheet(page).evaluate((element) => element.getBoundingClientRect().top);
}

/** A 30 × 20 rectangle on Top about the origin: one region to extrude. */
function rectangleDocument(): ProjectDocument {
  const document = createProjectDocument('Compact lift', toUserId('user_e2e'));
  return addSketchFeature(document, {
    name: 'Plate sketch',
    plane: 'XY',
    offset: 0,
    objects: [
      {
        objectKind: 'rectangle',
        width: 30,
        height: 20,
        centerX: 0,
        centerY: 0
      }
    ]
  }).document;
}

/**
 * Extrude running on the rectangle, its tray row alone at peek, the view
 * panned until the arrow stands just above the controls riding the sheet:
 * clear now, under the sheet once its options raise it to half.
 */
async function armedExtrudeAboveSheet(page: Page) {
  await openCompact(page, 'dark', rectangleDocument());
  const bar = await startExtrude(page);
  await waitForSheetToSettle(page);
  await waitForStillViewport(page);
  await panHandleTo(page, () => regionGrab(page), (await ridingTop(page)) - 40);
  await waitForSheetToSettle(page);
  const options = sheet(page)
    .locator('.compact-command-row .compact-tray-row')
    .getByRole('button', { name: /^Extrude options, / });
  return { bar, options };
}

test.describe('the compact stage over a running Extrude (iPhone review)', () => {
  test.use({ hasTouch: true, isMobile: false });

  for (const scheme of ['dark', 'light'] as const) {
    test(
      `keeps the stage's own controls off each other at 440×956, ${scheme}`,
      scheme === 'dark' ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        test.setTimeout(240_000);
        await openCompact(page, scheme);
        await circleSketch(page);
        const bar = await startExtrude(page);
        const row = sheet(page).locator(
          '.compact-command-row .compact-tray-row'
        );

        // N4: the row says the operation once, on Options; the chip says the
        // step.
        const options = row.getByRole('button', { name: /^Extrude options, / });
        const operation = ((await options.textContent()) ?? '').trim();
        expect(operation).toBe('Auto');
        await expect(row.locator('.compact-step-chip')).not.toHaveText(
          operation
        );

        // N2: the keypad raises the sheet; the arrow and its value stand
        // clear above the controls riding its edge.
        await options.tap();
        await bar.getByRole('button', { name: 'Distance', exact: true }).tap();
        const keypad = bar.getByRole('dialog', { name: /value$/ });
        await expect(keypad).toBeVisible();
        await waitForSheetToSettle(page);
        await page.screenshot({
          path: test.info().outputPath(`${scheme}-keypad.png`)
        });
        await expect
          .poll(
            async () => {
              const floor = await ridingTop(page);
              const { grab, chip } = await handleAndChip(page);
              return (
                grab !== null &&
                grab.y < floor &&
                (chip === null || chip.y + chip.height <= floor)
              );
            },
            { timeout: 10_000 }
          )
          .toBe(true);

        // N3: the value waits to be replaced without a selection in the
        // field (a phone draws drag handles around one), and the first key
        // still replaces it.
        const field = keypad.getByRole('textbox').first();
        await expect(field).toHaveAttribute('data-replace', 'true');
        expect(
          await field.evaluate(
            (input: HTMLInputElement) =>
              input.selectionEnd! - input.selectionStart!
          )
        ).toBe(0);
        // Text the field itself writes (Playwright's insertText, as an
        // emoji keyboard, a paste or an IME commit does) replaces it too.
        await page.keyboard.insertText('7');
        await expect(field).toHaveValue('7');
        await expect(field).not.toHaveAttribute('data-replace');
        await keypad.getByRole('button', { name: 'Backspace' }).tap();
        await expect(field).toHaveValue('');
        for (const digit of '12') {
          await keypad
            .locator('.keypad-key')
            .filter({ hasText: new RegExp(`^${digit}$`) })
            .tap();
        }
        await expect(field).toHaveValue('12');
        await keypad.getByRole('button', { name: /^Apply/ }).tap();
        await expect(keypad).toHaveCount(0);
        const done = row.getByRole('button', { name: 'Done' });
        await expect(done).toBeEnabled({ timeout: 30_000 });
        await done.tap();
        await expect(bar).toHaveCount(0);
        await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
          'data-e2e-rendered-bodies',
          '1',
          { timeout: 60_000 }
        );

        // N1: the result's status line stands alone at the stage's top: the
        // desktop's Edit sketch shortcut is not drawn over it, nor left bare
        // on the model after it.
        const status = page.locator('.workspace-toast:not(.hidden)');
        await expect(status).toContainText('Extruded');
        await expect(page.locator('.revert-sketch-pill')).toBeHidden();
        await page.screenshot({
          path: test.info().outputPath(`${scheme}-after-done.png`)
        });
      }
    );
  }

  test(
    'lets More rest again once its sheet closes, light',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(240_000);
      await openCompact(page, 'light');
      const more = page
        .locator('.compact-header')
        .getByRole('button', { name: 'More' });
      const rest = await more.evaluate(
        (el) => getComputedStyle(el).backgroundColor
      );
      await more.tap();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await more.tap();
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      // N14: a touch leaves :hover standing on what it tapped; the button
      // must not keep the hover's filled circle.
      await expect
        .poll(() => more.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(rest);
    }
  );
  test('lifts nothing under a camera held while the sheet rises', async ({
    page
  }) => {
    // Review on #2710: an orbit started before the sheet settled had the
    // lift start under it, and its frames overwrite what the hand did.
    test.setTimeout(240_000);
    const { options } = await armedExtrudeAboveSheet(page);
    const before = (await regionGrab(page))!;
    expect(
      await holdCamera(page, 'pointerdown', { x: PHONE.width / 2, y: 260 })
    ).not.toBe(-1);
    await options.tap();
    await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
    await waitForSheetToSettle(page);
    await page.waitForTimeout(1_200);
    // The arrow is under the risen sheet, where a lift would have moved
    // it: held, the camera stays where the hand has it.
    const held = (await regionGrab(page))!;
    expect(held.y).toBeGreaterThan(await ridingTop(page));
    expect(Math.abs(held.y - before.y)).toBeLessThan(2);
    // Let go, the view the hand left is the one it chose.
    await holdCamera(page, 'pointerup', { x: PHONE.width / 2, y: 260 });
    await page.waitForTimeout(1_200);
    expect(Math.abs((await regionGrab(page))!.y - before.y)).toBeLessThan(2);
  });

  test('lets a View Cube glide reach its view before the lift', async ({
    page
  }) => {
    // Review on #2710: the lift replaced a glide in flight, which ended
    // short of the view asked for.
    test.setTimeout(240_000);
    await armedExtrudeAboveSheet(page);
    // The sheet raised and a view asked for together: the glide (the
    // longest, to the view opposite) is still running when the sheet
    // settles over the arrow.
    await page.evaluate(() => {
      document
        .querySelector<HTMLButtonElement>(
          '.compact-command-row .compact-tray-row button[aria-label^="Extrude options, "]'
        )!
        .click();
      document
        .querySelector('.orientation-cube [aria-label="Bottom view"]')!
        .dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
    await waitForSheetToSettle(page);
    await page.waitForTimeout(1_500);
    await waitForStillViewport(page);
    const { position, target } = await cameraPose(page);
    const view = position.map((value, axis) => value - target[axis]!);
    const length = Math.hypot(...view);
    // Bottom looks up the world's Z: the camera stands straight below.
    expect(view[0]! / length).toBeCloseTo(0, 3);
    expect(view[1]! / length).toBeCloseTo(0, 3);
    expect(view[2]! / length).toBeCloseTo(-1, 3);
    // And the lift waited for it rather than being dropped: from the view
    // reached, the arrow and its value stand clear above the risen sheet.
    const floor = await ridingTop(page);
    const { grab, chip } = await handleAndChip(page);
    expect(grab).not.toBeNull();
    expect(grab!.y).toBeLessThan(floor);
    if (chip) expect(chip.y + chip.height).toBeLessThanOrEqual(floor);
  });

  // In the PR set (re-check on #2710): the case that drives the viewer's
  // input count through a real swipe.
  test(
    'lifts nothing once a trackpad pan cuts a View Cube glide short',
    {
      tag: '@ci-smoke'
    },
    async ({ page }) => {
      // Review on #2710: the pan cancels the glide but holds nothing, so the
      // lift waiting on the glide ran next and moved the view off the pose
      // the pan had just chosen.
      test.setTimeout(240_000);
      await armedExtrudeAboveSheet(page);
      const canvas = page.locator('.viewer-host canvas');
      const panned = await canvas.evaluate(
        (element) =>
          new Promise<boolean>((resolve) => {
            const tweening = () => {
              let active = false;
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-input-state', {
                  detail: {
                    resolve: (state: { tweenActive: boolean }) => {
                      active = state.tweenActive;
                    }
                  }
                })
              );
              return active;
            };
            const sheet = document.querySelector('.compact-sheet')!;
            const rest = sheet.getBoundingClientRect().top;
            document
              .querySelector<HTMLButtonElement>(
                '.compact-command-row .compact-tray-row button[aria-label^="Extrude options, "]'
              )!
              .click();
            document
              .querySelector('.orientation-cube [aria-label="Bottom view"]')!
              .dispatchEvent(new MouseEvent('click', { bubbles: true }));
            const started = performance.now();
            // Frames since the sheet was first seen rising.
            let rising = 0;
            const wait = () => {
              if (rising > 0 || sheet.getBoundingClientRect().top < rest - 1) {
                rising += 1;
              }
              // The swipe comes once the sheet is on its way, the glide still
              // running: the lift is waiting on both.
              if (rising < 3 || !tweening()) {
                if (performance.now() - started > 5_000) resolve(false);
                else requestAnimationFrame(wait);
                return;
              }
              // A two-finger swipe, mid-glide: fine deltas on both axes, the
              // content (the arrow with it) moved down and a little across.
              for (let packet = 0; packet < 4; packet++) {
                element.dispatchEvent(
                  new WheelEvent('wheel', {
                    deltaX: 2,
                    deltaY: 15,
                    deltaMode: 0,
                    bubbles: true,
                    cancelable: true
                  })
                );
              }
              resolve(!tweening());
            };
            requestAnimationFrame(wait);
          })
      );
      // The swipe took the camera from the glide, short of Bottom.
      expect(panned).toBe(true);
      await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
      await waitForSheetToSettle(page);
      await page.waitForTimeout(1_500);
      await waitForStillViewport(page);
      // The arrow stays under the risen sheet, where a lift would have moved
      // it clear: the camera holds the pose the swipe left.
      expect((await regionGrab(page))!.y).toBeGreaterThan(
        await ridingTop(page)
      );
      const { position, target } = await cameraPose(page);
      const view = position.map((value, axis) => value - target[axis]!);
      expect(view[2]! / Math.hypot(...view)).toBeGreaterThan(-0.99);
    }
  );

  test('keeps the first hardware key undoable in the held value', async ({
    page
  }) => {
    // Review on #2710: a hardware key over the held value was written here
    // rather than by the field, which left no undo step back to it.
    test.setTimeout(240_000);
    const { bar, options } = await armedExtrudeAboveSheet(page);
    await options.tap();
    await bar.getByRole('button', { name: 'Distance', exact: true }).tap();
    const keypad = bar.getByRole('dialog', { name: /value$/ });
    const field = keypad.getByRole('textbox').first();
    await expect(field).toHaveAttribute('data-replace', 'true');
    const held = await field.inputValue();
    expect(held).not.toBe('');
    expect(held).not.toBe('7');
    await page.keyboard.press('7');
    await expect(field).toHaveValue('7');
    await expect(field).not.toHaveAttribute('data-replace');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(field).toHaveValue(held);
  });

  test('lifts nothing for a sheet held above the arrow mid-drag', async ({
    page
  }) => {
    // Review on #2710: a pause mid-drag read as a settled sheet and lifted
    // the view, which stayed raised after the drag came back down.
    test.setTimeout(240_000);
    const { options } = await armedExtrudeAboveSheet(page);
    // From half, the arrow just above it (lifted there, if it was under).
    await options.tap();
    await waitForSheetToSettle(page);
    await waitForStillViewport(page);
    await panHandleTo(
      page,
      () => regionGrab(page),
      (await ridingTop(page)) - 40
    );
    await waitForSheetToSettle(page);
    const detent = await sheet(page).getAttribute('data-detent');
    const before = (await regionGrab(page))!;
    const grabber = await sheet(page)
      .getByRole('slider', { name: 'Sheet height' })
      .boundingBox();
    const start = {
      x: grabber!.x + grabber!.width / 2,
      y: grabber!.y + grabber!.height / 2
    };
    const top = start.y - (start.y - before.y + 160);
    const cdp = await page.context().newCDPSession(page);
    const move = async (y: number) =>
      cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: start.x, y }]
      });
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [start]
    });
    for (let index = 1; index <= 10; index++) {
      await move(start.y + ((top - start.y) * index) / 10);
    }
    // Held still over the arrow for a while.
    await page.waitForTimeout(800);
    expect(await sheetTop(page)).toBeLessThan(before.y);
    for (let index = 9; index >= 0; index--) {
      await move(start.y + ((top - start.y) * index) / 10);
    }
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: []
    });
    await cdp.detach();
    await expect(sheet(page)).toHaveAttribute('data-detent', detent!);
    await waitForSheetToSettle(page);
    await page.waitForTimeout(1_200);
    expect(Math.abs((await regionGrab(page))!.y - before.y)).toBeLessThan(2);
  });

  test('lifts a face re-armed by its commit when its value reopens', async ({
    page
  }) => {
    // Review on #2710: the face a commit re-arms carries `movedFrom`, and
    // the sheet raised again for its value covered its arrow.
    test.setTimeout(240_000);
    let document = createProjectDocument(
      'Compact re-arm',
      toUserId('user_e2e')
    );
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 20 }
    });
    const bodyId = document.bodyOrder[0]!;
    await openCompact(page, 'dark', document);
    const canvas = page.locator('.viewer-host canvas');
    const selectTop = () =>
      canvas.evaluate(
        (element, bodyId) =>
          new Promise<{ lineageName?: string } | null>((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-select-planar-face', {
                detail: {
                  bodyId,
                  normal: { x: 0, y: 0, z: 1 },
                  select: true,
                  resolve
                }
              })
            );
          }),
        bodyId
      );
    await expect
      .poll(selectTop, { timeout: 60_000 })
      .toMatchObject({ lineageName: 'primitive.box.face.z-max' });
    const faceGrab = () =>
      canvas.evaluate((element) => {
        const data = (element as HTMLElement).dataset;
        if (data.e2eHandleY === undefined) return null;
        const bounds = element.getBoundingClientRect();
        return {
          x: bounds.left + Number(data.e2eHandleX),
          y: bounds.top + Number(data.e2eHandleY)
        };
      });
    const chip = page.getByTestId('direct-manipulation-value').first();
    const keypad = sheet(page).getByRole('dialog');
    const apply = async (digits: string) => {
      await chip.tap();
      await expect(keypad).toBeVisible();
      for (const digit of digits) {
        await keypad
          .locator('.keypad-key')
          .filter({ hasText: new RegExp(`^${digit}$`) })
          .tap();
      }
      await keypad.getByRole('button', { name: /^Apply/ }).tap();
      await expect(keypad).toHaveCount(0);
    };
    await expect.poll(faceGrab, { timeout: 30_000 }).not.toBeNull();
    const picked = (await faceGrab())!;
    await apply('30');
    // Re-armed on the moved face: its arrow is drawn where the face went.
    await expect
      .poll(
        async () => Math.abs(((await faceGrab())?.y ?? picked.y) - picked.y),
        {
          timeout: 30_000
        }
      )
      .toBeGreaterThan(5);
    await waitForSheetToSettle(page);
    await waitForStillViewport(page);
    // Low on the stage, clear of the lowered sheet.
    await panHandleTo(page, faceGrab, (await sheetTop(page)) - 60);
    await chip.tap();
    await expect(keypad).toBeVisible();
    await waitForSheetToSettle(page);
    await expect
      .poll(
        async () => {
          const floor = await ridingTop(page);
          const grab = await faceGrab();
          const value = await chip.boundingBox();
          return (
            grab !== null &&
            grab.y < floor &&
            (value === null || value.y + value.height <= floor)
          );
        },
        { timeout: 10_000 }
      )
      .toBe(true);
  });

  test('keeps Move’s gizmo clear of the Options its sheet rises for', async ({
    page
  }) => {
    test.setTimeout(240_000);
    const document = addPrimitiveFeature(
      createProjectDocument('Compact move', toUserId('user_e2e')),
      {
        name: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 20 }
      }
    );
    await openCompact(page, 'dark', document);
    await sheet(page)
      .getByRole('group', { name: 'Build tray' })
      .getByRole('button', { name: 'All tools' })
      .tap();
    // In the suggestions too, once there is a body.
    await sheet(page)
      .getByRole('button', { name: 'Move', exact: true })
      .first()
      .tap();
    const canvas = page.locator('.viewer-host canvas');
    await expect(canvas).toHaveAttribute('data-e2e-move-gizmo-y', /.+/, {
      timeout: 60_000
    });
    // The gizmo stands at the block's centre.
    const centre = () =>
      canvas.evaluate(
        (element) =>
          new Promise<{ x: number; y: number }>((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-project-points', {
                detail: {
                  points: [[10, 10, 10]],
                  resolve: (state: { points: { x: number; y: number }[] }) =>
                    resolve(state.points[0]!)
                }
              })
            );
          })
      );
    await waitForSheetToSettle(page);
    await waitForStillViewport(page);
    await panHandleTo(page, centre, (await ridingTop(page)) - 60);
    await sheet(page)
      .locator('.compact-command-row')
      .getByRole('button', { name: /^Move options/ })
      .tap();
    await expect(sheet(page)).toHaveAttribute('data-detent', 'half');
    await waitForSheetToSettle(page);
    // Its arrows and rings reach that far below the centre at any zoom.
    await expect
      .poll(async () => (await ridingTop(page)) - (await centre()).y, {
        timeout: 10_000
      })
      .toBeGreaterThan(60);
  });

  for (const size of [
    { width: 375, height: 667 },
    { width: 852, height: 393 }
  ]) {
    test(`keeps a new box's Height value under the header once it is typed, ${size.width}×${size.height}`, async ({
      page
    }) => {
      test.setTimeout(240_000);
      await openCompact(page, 'light', null, size);
      await sheet(page)
        .getByRole('group', { name: 'Build tray' })
        .getByRole('button', { name: 'Box', exact: true })
        .tap();
      const height = page
        .locator('.handle-value-chip')
        .filter({ hasText: 'Height' });
      await height.tap();
      const keypad = page.locator('.numeric-keypad');
      await expect(keypad).toBeVisible();
      await waitForSheetToSettle(page);
      for (const digit of ['9', '0']) {
        await keypad.getByRole('button', { name: digit, exact: true }).tap();
      }
      await keypad.getByRole('button', { name: /^Apply/ }).tap();
      await expect(keypad).toHaveCount(0);
      await expect(height).toContainText('90');
      await waitForSheetToSettle(page);
      // The box is fitted again in the room the keypad leaves; its chip
      // ended under the header's pills.
      await expect
        .poll(
          async () => {
            await waitForStillViewport(page);
            const chip = (await height.boundingBox())!;
            const header = (await page
              .locator('.compact-header')
              .boundingBox())!;
            return chip.y - (header.y + header.height);
          },
          { timeout: 20_000 }
        )
        .toBeGreaterThanOrEqual(0);
    });
  }

  test('puts an empty stage’s starters away while a phone’s sheet is up', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await openCompact(page, 'light', null, { width: 375, height: 667 });
    const starters = page.locator('.stage-empty');
    await expect(starters).toBeVisible();
    const tabs = page.locator('.compact-tabs');
    for (const panel of ['History', 'Parameters']) {
      await tabs.getByRole('button', { name: panel, exact: true }).tap();
      await expect(page.locator('.compact-sheet-title')).toHaveText(panel);
      await expect(starters).toBeHidden();
    }
    await page.getByRole('button', { name: 'Close sheet' }).tap();
    await expect(starters).toBeVisible();
  });

  test('fills the home indicator’s strip under a landscape keypad', async ({
    page,
    browserName
  }) => {
    test.skip(
      browserName !== 'chromium',
      'safe-area insets are emulated over CDP'
    );
    test.setTimeout(240_000);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setSafeAreaInsetsOverride', {
      insets: { left: 59, right: 59, top: 0, bottom: 21 }
    });
    await openCompact(page, 'light', null, { width: 852, height: 393 });
    await sheet(page)
      .getByRole('group', { name: 'Build tray' })
      .getByRole('button', { name: 'Box', exact: true })
      .tap();
    await page.locator('.handle-value-chip').filter({ hasText: 'Width' }).tap();
    await expect(page.locator('.numeric-keypad')).toBeVisible();
    await waitForSheetToSettle(page);
    // The tabs, which painted it, are away: the grid showed there.
    const strip = await sheet(page).evaluate((element) => {
      const box = element.getBoundingClientRect();
      return {
        below: window.innerHeight - box.bottom,
        shadow: getComputedStyle(element).boxShadow
      };
    });
    expect(strip.below).toBeGreaterThan(0);
    expect(strip.shadow).toContain(` 0px ${strip.below}px 0px 0px`);
  });
});
