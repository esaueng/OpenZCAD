import {
  addSketchFeature,
  createProjectDocument,
  extrudeSketch
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { CDPSession, Locator, Page } from '@playwright/test';
import { LAYOUT_PREFERENCE_STORAGE_KEY } from '../../apps/web/src/lib/layoutPreference';
import {
  createHoleInPlace,
  enableFullRender,
  expect,
  pickPlanarFace,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * L02 slice 3 (docs/plans/ipad-touch-plan-2026-11-05.md): fingers on the 3D
 * viewport, driven as real multi-touch through Chromium's input domain. This
 * is gesture-routing evidence; iPadOS Safari's own event timing needs a
 * device.
 */

/**
 * Opens a 40×30×20 block. `compact` is a page whose layout preference is
 * the phone's: its library's head + asks for no name, and the stubbed
 * create names the project after its document either way.
 */
async function openBlock(page: Page, { compact = false, elevation = 0 } = {}) {
  await stubApi(page, { commandFoldClosed: true });
  const sketch = addSketchFeature(
    createProjectDocument('Touch fixture', toUserId('user_e2e')),
    {
      name: 'Sketch 01',
      plane: 'XY',
      offset: elevation,
      objects: [
        {
          objectKind: 'rectangle',
          width: 40,
          height: 30,
          centerX: 0,
          centerY: 0
        }
      ]
    }
  );
  const document = extrudeSketch(sketch.document, {
    name: 'Extrude',
    sketchId: sketch.sketchId,
    distance: '20'
  }).document;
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
      : route.fulfill({ json: { projects: [] } })
  );
  await page.goto('/');
  if (compact) {
    await page
      .locator('.compact-library-head')
      .getByRole('button', { name: 'New project' })
      .click();
  } else {
    await page.getByLabel('Project name').fill(document.name);
    await page.getByRole('button', { name: 'New project' }).click();
  }
  const canvas = page.locator('.viewer-host canvas').first();
  await expect(canvas).toHaveAttribute('data-e2e-camera-distance', /.+/, {
    timeout: 30_000
  });
  // The camera reports before the startup splash leaves. Fingers that land
  // on the splash pinch-zoom the page, not the view.
  await expect(page.locator('.startup-screen')).toHaveCount(0, {
    timeout: 30_000
  });
  // Let the opening fit settle so every reading below starts still.
  await page.waitForTimeout(800);
  return canvas;
}

type Point = [number, number];

/** Real touch points, one id per finger, through the input domain. */
type TouchEventType = 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel';

async function touch(
  cdp: CDPSession,
  type: TouchEventType,
  points: Point[],
  /** When it lands, in epoch ms; as it is sent without one. */
  at?: number
) {
  await cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: points.map(([x, y], id) => ({ x, y, id })),
    ...(at === undefined ? {} : { timestamp: at / 1000 })
  });
}

/** Fingers from `from` to `to` in even steps, then lifted. */
async function swipe(cdp: CDPSession, from: Point[], to: Point[], steps = 8) {
  await touch(cdp, 'touchStart', from);
  for (let step = 1; step <= steps; step += 1) {
    await touch(
      cdp,
      'touchMove',
      from.map(([x, y], index) => [
        x + ((to[index]![0] - x) * step) / steps,
        y + ((to[index]![1] - y) * step) / steps
      ])
    );
  }
  await touch(cdp, 'touchEnd', []);
}

/**
 * Two fingers moving together from `from` to `to`, the second landing
 * `apart` ms after the first, which has come `ahead` of its way by then.
 * The events carry those times: on a busy runner the page may take longer
 * over each one than a hand takes between its fingers.
 */
async function pairOfFingers(
  cdp: CDPSession,
  from: [Point, Point],
  to: [Point, Point],
  { apart = 0, ahead = 0 } = {}
) {
  const along = (index: 0 | 1, share: number): Point => [
    from[index][0] + (to[index][0] - from[index][0]) * share,
    from[index][1] + (to[index][1] - from[index][1]) * share
  ];
  let at = Date.now();
  if (apart > 0) {
    await touch(cdp, 'touchStart', [from[0]], at);
    at += apart;
    if (ahead > 0) await touch(cdp, 'touchMove', [along(0, ahead)], at);
  }
  await touch(cdp, 'touchStart', [along(0, ahead), from[1]], at);
  for (let step = 1; step <= 8; step += 1) {
    at += 16;
    await touch(
      cdp,
      'touchMove',
      [along(0, ahead + ((1 - ahead) * step) / 8), along(1, step / 8)],
      at
    );
  }
  await touch(cdp, 'touchEnd', [], at);
}

async function cameraState(canvas: Locator) {
  return canvas.evaluate((element) => {
    const camera = element as HTMLCanvasElement & {
      __orientations?: number[][];
    };
    return {
      distance: Number(element.dataset.e2eCameraDistance),
      orientations: camera.__orientations ?? []
    };
  });
}

/** Keeps every frame's camera orientation from here on. */
async function recordOrientation(canvas: Locator) {
  await canvas.evaluate((element) => {
    const camera = element as HTMLCanvasElement & {
      __orientations?: number[][];
    };
    camera.__orientations = [];
    element.addEventListener('openzcad:e2e-camera-frame', (event) => {
      camera.__orientations!.push(
        (event as CustomEvent<{ orientation: number[] }>).detail.orientation
      );
    });
  });
}

async function points(canvas: Locator) {
  const box = (await canvas.boundingBox())!;
  return {
    /** The block, framed at the centre of the stage. */
    body: [box.x + box.width / 2, box.y + box.height / 2] as Point,
    /** Grid only: the open stage up and left of the block, clear of the
     * tool rail and of the docked panels on the right. */
    empty: [box.x + box.width * 0.3, box.y + box.height * 0.25] as Point
  };
}

const angleBetween = (a: number[], b: number[]) =>
  2 *
  Math.acos(
    Math.min(
      1,
      Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! + a[3]! * b[3]!)
    )
  );

test.describe('touch on the 3D viewport', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('phone controls quiet only during a sustained orbit and recover on cancellation', async ({
    page
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.addInitScript(
      (key) => localStorage.setItem(key, 'compact'),
      LAYOUT_PREFERENCE_STORAGE_KEY
    );
    const canvas = await openBlock(page, { compact: true });
    const cdp = await page.context().newCDPSession(page);
    const header = page.locator('.compact-header');
    const { empty } = await points(canvas);
    await touch(cdp, 'touchStart', [empty]);
    await expect(header).toHaveCSS('opacity', '1');
    await touch(cdp, 'touchMove', [[empty[0] + 80, empty[1]]]);
    await expect(header).toHaveCSS('opacity', '0.28');
    await touch(cdp, 'touchCancel', []);
    await expect(header).toHaveCSS('opacity', '1');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await touch(cdp, 'touchStart', [empty]);
    await touch(cdp, 'touchMove', [[empty[0] + 80, empty[1]]]);
    await expect(canvas).toHaveAttribute('data-touch-orbit', 'true');
    await expect(header).toHaveCSS('transition-delay', '0s');
    await expect(header).toHaveCSS('opacity', '1');
    await touch(cdp, 'touchEnd', []);
    await cdp.detach();
  });

  test(
    'one finger on empty space orbits instead of drawing a selection band',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await page.setViewportSize({ width: 1180, height: 820 });
      const canvas = await openBlock(page);
      await recordOrientation(canvas);
      const cdp = await page.context().newCDPSession(page);
      const { empty } = await points(canvas);
      const before = await cameraState(canvas);
      await swipe(cdp, [empty], [[empty[0] + 160, empty[1] + 40]]);
      await page.waitForTimeout(400);
      const after = await cameraState(canvas);
      const frames = after.orientations;
      expect(frames.length).toBeGreaterThan(2);
      expect(angleBetween(frames[0]!, frames.at(-1)!)).toBeGreaterThan(0.2);
      // An orbit keeps the viewing distance.
      expect(after.distance).toBeCloseTo(before.distance, 3);
      await expect(page.locator('.selection-callout')).toHaveCount(0);
    }
  );

  test(
    'a finger orbits on the selected face and edits only from its handle after drilling',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await page.setViewportSize({ width: 1180, height: 820 });
      const canvas = await openBlock(page);
      await createHoleInPlace(page, { diameter: '6' });
      await expect(page.getByRole('contentinfo')).toContainText(
        'Drilled hole.'
      );
      await expect
        .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }))
        .not.toBeNull();
      await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
      await waitForStillViewport(page);
      // On the top face, away from the hole, edges and the offset handle.
      const face = await canvas.evaluate(
        (element) =>
          new Promise<Point>((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-project-points', {
                detail: {
                  points: [[-12, -6, 20]],
                  resolve: ({
                    points
                  }: {
                    points: { x: number; y: number }[];
                  }) => resolve([points[0]!.x, points[0]!.y])
                }
              })
            );
          })
      );
      const cdp = await page.context().newCDPSession(page);
      await recordOrientation(canvas);
      await swipe(cdp, [face], [[face[0] + 110, face[1] + 20]]);
      await waitForStillViewport(page);
      const frames = (await cameraState(canvas)).orientations;
      expect(frames.length).toBeGreaterThan(1);
      expect(angleBetween(frames[0]!, frames.at(-1)!)).toBeGreaterThan(0.2);
      await expect(page.getByTestId('direct-manipulation-value')).toHaveText(
        /^\+0 /
      );

      const handle = await canvas.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        const { dataset } = element;
        return {
          x: rect.x + Number(dataset.e2eHandleX),
          y: rect.y + Number(dataset.e2eHandleY),
          dx: Number(dataset.e2eHandleDx),
          dy: Number(dataset.e2eHandleDy),
          pixelsPerUnit: Number(dataset.e2eHandlePixelsPerUnit)
        };
      });
      await swipe(
        cdp,
        [[handle.x, handle.y]],
        [
          [
            handle.x + handle.dx * handle.pixelsPerUnit * 3,
            handle.y + handle.dy * handle.pixelsPerUnit * 3
          ]
        ]
      );
      await expect(page.getByRole('contentinfo')).toContainText(
        'Offset face by'
      );
      const afterEdit = (await cameraState(canvas)).orientations.at(-1)!;
      expect(angleBetween(frames.at(-1)!, afterEdit)).toBeLessThan(1e-3);
    }
  );

  for (const [layout, width, height] of [
    ['compact', 393, 852],
    ['tablet', 1194, 834]
  ] as const) {
    test(
      `a tap that picks a face never presses the value it brings up, ${layout}`,
      { tag: '@ci-smoke' },
      async ({ page }) => {
        test.setTimeout(120_000);
        // The browser sends the tap's click to whatever stands under the
        // finger once it lifts, and the pick has just put a value there, if
        // it was drawn in time: on some of these taps, not on all.
        await page.setViewportSize({ width, height });
        await page.addInitScript(
          ([key, value]) => localStorage.setItem(key!, value!),
          [LAYOUT_PREFERENCE_STORAGE_KEY, layout]
        );
        const canvas = await openBlock(page, { compact: true });
        const value = page
          .locator('.handle-value-chip')
          .filter({ visible: true });
        const keypad = page.locator('.numeric-keypad');
        const face = await canvas.evaluate(
          (element) =>
            new Promise<{ x: number; y: number }[]>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-project-points', {
                  detail: {
                    // The block's top, 40 × 30 at z 20: its near left
                    // corner, where the value stands on the pick, and the
                    // middle, where it stands beside it.
                    points: [
                      [-14, -10, 20],
                      [-13, -8, 20],
                      [-15, -11, 20],
                      [-12, -11, 20],
                      [0, 0, 20]
                    ],
                    resolve: (state: { points: { x: number; y: number }[] }) =>
                      resolve(state.points)
                  }
                })
              );
            })
        );
        for (const { x, y } of face) {
          await page.touchscreen.tap(x, y);
          await expect(value.first()).toBeVisible();
          await page.waitForTimeout(300);
          await expect(keypad).toHaveCount(0);
          await expect(page.getByText(/^Edit not applied/)).toHaveCount(0);
          await page.keyboard.press('Escape');
          await expect(value).toHaveCount(0);
          await waitForStillViewport(page);
        }
        // Tapped for itself, the value opens.
        await page.touchscreen.tap(face.at(-1)!.x, face.at(-1)!.y);
        await value.first().tap();
        await expect(keypad).toBeVisible();
      }
    );
  }

  test(
    'two fingers spread apart zoom in and keep the view direction',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await page.setViewportSize({ width: 1180, height: 820 });
      const canvas = await openBlock(page);
      await recordOrientation(canvas);
      const cdp = await page.context().newCDPSession(page);
      const { body } = await points(canvas);
      const before = await cameraState(canvas);
      await swipe(
        cdp,
        [
          [body[0] - 40, body[1]],
          [body[0] + 40, body[1]]
        ],
        [
          [body[0] - 120, body[1]],
          [body[0] + 120, body[1]]
        ]
      );
      await page.waitForTimeout(400);
      const after = await cameraState(canvas);
      // Spread 80 → 240 px: a third of the distance, within damping.
      expect(after.distance).toBeLessThan(before.distance * 0.5);
      expect(after.distance).toBeGreaterThan(before.distance * 0.2);
      const frames = after.orientations;
      expect(frames.length).toBeGreaterThan(0);
      expect(angleBetween(frames[0]!, frames.at(-1)!)).toBeLessThan(1e-3);
      await expect(page.locator('.selection-callout')).toHaveCount(0);
    }
  );

  test(
    'tablet pinch zoom survives rotation, panel changes and Split View',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 1180, height: 820 });
      await page.addInitScript(
        (key) => localStorage.setItem(key, 'tablet'),
        LAYOUT_PREFERENCE_STORAGE_KEY
      );
      const canvas = await openBlock(page, { compact: true });
      const cdp = await page.context().newCDPSession(page);
      const {
        body: [x, y]
      } = await points(canvas);
      const before = await cameraState(canvas);
      await swipe(
        cdp,
        [
          [x - 40, y],
          [x + 40, y]
        ],
        [
          [x - 160, y],
          [x + 160, y]
        ]
      );
      await waitForStillViewport(page);
      const zoom = (await cameraState(canvas)).distance;
      expect(zoom).toBeLessThan(before.distance * 0.5);
      const expectCloseUp = async () => {
        await waitForStillViewport(page);
        expect((await cameraState(canvas)).distance).toBeCloseTo(zoom, 3);
      };
      await page.getByRole('button', { name: 'Fillet', exact: true }).tap();
      const command = page.getByRole('group', { name: 'Fillet command' });
      await expect(command).toBeVisible();
      await page
        .locator('.compact-command-row')
        .getByRole('button', { name: 'Cancel' })
        .tap();
      await expect(command).toBeHidden();
      await expectCloseUp();
      const modes = page.locator('.tablet-modes');
      await modes.getByRole('button', { name: 'View', exact: true }).tap();
      await page
        .getByRole('button', { name: 'Display mode', exact: true })
        .tap();
      await expect(
        page.getByRole('group', { name: 'Display mode' })
      ).toBeVisible();
      await expectCloseUp();
      await page.getByRole('button', { name: 'Close sheet' }).tap();
      await modes.getByRole('button', { name: 'Build', exact: true }).tap();
      await page.setViewportSize({ width: 820, height: 1180 });
      await expectCloseUp();
      await page
        .locator('.compact-tabs')
        .getByRole('button', { name: 'History' })
        .tap();
      await expect(page.locator('.compact-sheet-title')).toHaveText('History');
      await expectCloseUp();
      // The short landscape fallback also has a side-sheet fit on phones.
      await page.setViewportSize({ width: 844, height: 390 });
      await expectCloseUp();
      await page.getByRole('button', { name: 'Close sheet' }).tap();
      await expectCloseUp();
      await page.setViewportSize({ width: 390, height: 844 });
      await expectCloseUp();
    }
  );

  for (const dropEnding of [false, true]) {
    test(
      dropEnding
        ? 'tapping and orbiting recover when the last pinch release is missing'
        : 'tapping and orbiting recover after a pinch ends over the phone tray',
      { tag: '@ci-smoke' },
      async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript(
          (key) => localStorage.setItem(key, 'compact'),
          LAYOUT_PREFERENCE_STORAGE_KEY
        );
        const canvas = await openBlock(page, { compact: true });
        const tray = page.locator('.compact-sheet.is-row');
        await expect(tray).toBeVisible();
        const bounds = (await tray.boundingBox())!;
        const left = bounds.x + bounds.width * 0.4;
        const right = bounds.x + bounds.width * 0.8;
        // Above the controls riding the tray's edge, which are not canvas.
        const riding = await page
          .locator('.compact-stage-controls > *')
          .evaluateAll((controls) =>
            Math.min(
              ...controls
                .map((control) => control.getBoundingClientRect())
                .filter((box) => box.height > 0)
                .map((box) => box.top)
            )
          );
        const startY = Math.min(bounds.y, riding) - 14;
        const intoTray = bounds.y + 14 - startY;
        await tray.evaluate((element, dropEnding) => {
          // Observe the real release before it reaches the viewport's document
          // listener. Drop it in one run to model a missing terminal event.
          window.addEventListener(
            'pointerup',
            (event) => {
              if (
                event.pointerType !== 'touch' ||
                !element.contains(event.target as Node)
              )
                return;
              element.setAttribute('data-e2e-touch-ended', 'true');
              if (dropEnding) event.stopImmediatePropagation();
            },
            { capture: true }
          );
        }, dropEnding);
        const cdp = await page.context().newCDPSession(page);
        await swipe(
          cdp,
          [
            [left, startY],
            [right, startY]
          ],
          [
            [left, startY + intoTray],
            [right, startY - intoTray]
          ]
        );
        await expect(tray).toHaveAttribute('data-e2e-touch-ended', 'true');
        await waitForStillViewport(page);

        const { body, empty } = await points(canvas);
        await page.touchscreen.tap(...body);
        await expect(page.locator('.compact-selection-chip')).toBeVisible();

        await recordOrientation(canvas);
        await swipe(cdp, [empty], [[empty[0] + 100, empty[1] + 25]]);
        await waitForStillViewport(page);
        const frames = (await cameraState(canvas)).orientations;
        expect(frames.length).toBeGreaterThan(1);
        expect(angleBetween(frames[0]!, frames.at(-1)!)).toBeGreaterThan(0.2);
      }
    );
  }

  test('a tap on the block selects it', async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    const canvas = await openBlock(page);
    const { body } = await points(canvas);
    await page.touchscreen.tap(body[0], body[1]);
    await expect(
      page.locator('.selection-readout .selection-callout-name')
    ).toBeVisible();
  });

  test('a held finger opens the context menu, not a selection', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    const canvas = await openBlock(page);
    const cdp = await page.context().newCDPSession(page);
    const { body } = await points(canvas);
    await touch(cdp, 'touchStart', [body]);
    await page.waitForTimeout(700);
    await expect(page.getByRole('menu')).toBeVisible();
    await touch(cdp, 'touchEnd', []);
    await expect(page.getByRole('menu')).toBeVisible();
  });
});

test.describe('touch stand-ins for keys and right-click', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('Multi-select makes a second tap on the block take it back out', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    const canvas = await openBlock(page);
    const { body } = await points(canvas);
    const picked = page.locator('.selection-readout .selection-callout-name');
    await page.touchscreen.tap(body[0], body[1]);
    await expect(picked).toBeVisible();
    // Without the toggle a second tap is a plain click: still selected.
    await page.waitForTimeout(400);
    await page.touchscreen.tap(body[0], body[1]);
    await expect(picked).toBeVisible();
    const multi = page.getByRole('button', { name: 'Multi-select' });
    await multi.tap();
    await expect(multi).toHaveAttribute('aria-pressed', 'true');
    await page.waitForTimeout(400);
    await page.touchscreen.tap(body[0], body[1]);
    await expect(picked).toHaveCount(0);
  });

  test('a held finger on a History row opens its menu', async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await openBlock(page);
    const row = page.locator('.feature-row').filter({ hasText: 'Extrude' });
    await expect(row).toBeVisible();
    // The list may be shorter than its rows: under its fold, a finger at the
    // row's place is on the bar below.
    await row.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await expect(row).toBeInViewport({ ratio: 0.9 });
    const box = (await row.boundingBox())!;
    const grip = (await row.locator('.feature-row-grip').boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    // On the step's name: a hold on the grip lifts the step to reorder it,
    // and opens no menu.
    const at: Point = [box.x + box.width / 2, box.y + box.height / 2];
    expect(at[0]).toBeGreaterThan(grip.x + grip.width);
    const onGrip: Point = [grip.x + grip.width / 2, at[1]];
    // Timed in the page: on a busy runner a wait in this process can end, and
    // lift the finger, before the page has run its own hold timer.
    const holdInPage = () =>
      page.evaluate(() => new Promise<void>((done) => setTimeout(done, 800)));
    await touch(cdp, 'touchStart', [onGrip]);
    await holdInPage();
    await expect(page.getByRole('menu')).toHaveCount(0);
    await touch(cdp, 'touchEnd', []);
    await expect(page.getByRole('menu')).toHaveCount(0);
    await touch(cdp, 'touchStart', [at]);
    await holdInPage();
    await expect(page.getByRole('menu')).toBeVisible();
    await touch(cdp, 'touchEnd', []);
    // The lift was the hold's, not a click on the row.
    await expect(page.getByRole('menu')).toBeVisible();
  });
});

test.describe('touch sketching', () => {
  test.use({ hasTouch: true, isMobile: true });

  /** The open sketch's entity count, and plane points in client pixels. */
  const sketchState = (canvas: Locator, project: Point[] = []) =>
    canvas.evaluate(
      (element, project) =>
        new Promise<{ entities: number; screen: { x: number; y: number }[] }>(
          (resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-sketch-state', {
                detail: {
                  project: project.map(([x, y]) => ({ x, y })),
                  resolve: (
                    state: {
                      objects: unknown[];
                      screen: { x: number; y: number }[];
                    } | null
                  ) =>
                    resolve({
                      entities: state?.objects.length ?? 0,
                      screen: state?.screen ?? []
                    })
                }
              })
            );
          }
        ),
      project
    );

  /** The compact workspace with a sketch open on Top, Line armed. */
  async function openSketch(page: Page, layout: 'compact' | 'tablet') {
    await page.addInitScript(
      ([key, value]) => localStorage.setItem(key!, value!),
      [LAYOUT_PREFERENCE_STORAGE_KEY, layout]
    );
    const canvas = await openBlock(page, { compact: true });
    await page.getByRole('button', { name: 'All tools', exact: true }).tap();
    const sheet = page.locator('.compact-sheet');
    await sheet
      .getByRole('region', { name: 'Pinned' })
      .getByRole('button', { name: 'Sketch', exact: true })
      .tap();
    await sheet.getByRole('button', { name: 'Top (XY)' }).tap();
    const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
    await expect(
      tools.getByRole('button', { name: 'Line', exact: true })
    ).toHaveAttribute('aria-pressed', 'true', { timeout: 30_000 });
    await waitForStillViewport(page);
    return { canvas, tools };
  }

  for (const [layout, width, height] of [
    ['compact', 393, 852],
    ['tablet', 1194, 834]
  ] as const) {
    test(
      `two fingers move the view and draw nothing with a drawing tool armed, ${layout}`,
      { tag: '@ci-smoke' },
      async ({ page }) => {
        test.setTimeout(120_000);
        await page.setViewportSize({ width, height });
        const { canvas, tools } = await openSketch(page, layout);
        const cdp = await page.context().newCDPSession(page);
        const x = width / 2;
        const y = height * 0.35;
        const undo = page.getByRole('button', { name: 'Undo', exact: true });
        /** Where the sketch's plane is drawn, and 10 mm of it in pixels. */
        const plane = async () => {
          const [origin, along] = (
            await sketchState(canvas, [
              [0, 0],
              [10, 0]
            ])
          ).screen;
          return { y: origin!.y, scale: along!.x - origin!.x };
        };

        for (const name of ['Line', /^Circle:/]) {
          const tool = tools.getByRole('button', { name, exact: true });
          await tool.tap();
          await expect(tool).toHaveAttribute('aria-pressed', 'true');
          // Together, a moment apart, and with the first finger already on
          // its way as the second lands.
          for (const landing of [
            {},
            { apart: 40 },
            { apart: 120, ahead: 0.4 }
          ]) {
            const told = `${String(name)} ${JSON.stringify(landing)}`;
            const from = await plane();
            await pairOfFingers(
              cdp,
              [
                [x - 40, y],
                [x + 40, y]
              ],
              [
                [x - 40, y + 60],
                [x + 40, y + 60]
              ],
              landing
            );
            await waitForStillViewport(page);
            // The plane follows the pair: the drag, less what one finger had
            // covered alone.
            expect((await plane()).y - from.y, told).toBeGreaterThan(20);

            const before = await plane();
            await pairOfFingers(
              cdp,
              [
                [x - 70, y],
                [x + 70, y]
              ],
              [
                [x - 35, y],
                [x + 35, y]
              ],
              landing
            );
            await waitForStillViewport(page);
            expect((await plane()).scale, told).toBeLessThan(
              before.scale * 0.85
            );
            await page.getByRole('button', { name: 'Fit view' }).tap();
            await waitForStillViewport(page);
          }
          expect((await sketchState(canvas)).entities).toBe(0);
          await expect(undo).toBeDisabled();
        }

        // One finger still draws, and a stray touch beside a stroke well
        // under way neither ends it nor moves the view.
        const still = await plane();
        let at = Date.now() - 1_000;
        await touch(cdp, 'touchStart', [[x - 60, y]], at);
        for (let step = 1; step <= 6; step += 1) {
          at += 100;
          await touch(cdp, 'touchMove', [[x - 60 + step * 10, y]], at);
        }
        await touch(
          cdp,
          'touchStart',
          [
            [x, y],
            [x + 80, y + 90]
          ],
          at
        );
        await touch(
          cdp,
          'touchMove',
          [
            [x + 20, y],
            [x + 80, y + 90]
          ],
          at + 16
        );
        await touch(cdp, 'touchEnd', [], at + 32);
        await expect
          .poll(async () => (await sketchState(canvas)).entities)
          .toBeGreaterThan(0);
        expect((await plane()).y).toBeCloseTo(still.y, 1);
        expect((await plane()).scale).toBeCloseTo(still.scale, 2);

        // Two fingers tapped take it back, the tool still armed.
        await waitForStillViewport(page);
        at = Date.now();
        await touch(
          cdp,
          'touchStart',
          [
            [x - 30, y],
            [x + 30, y]
          ],
          at
        );
        await touch(cdp, 'touchEnd', [], at + 90);
        await expect
          .poll(async () => (await sketchState(canvas)).entities)
          .toBe(0);
        await cdp.detach();
      }
    );
  }

  test(
    'two fingers move the view while a new box waits for its footprint',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize({ width: 393, height: 852 });
      await page.addInitScript(
        (key) => localStorage.setItem(key, 'compact'),
        LAYOUT_PREFERENCE_STORAGE_KEY
      );
      const canvas = await openBlock(page, { compact: true });
      await page.getByRole('button', { name: 'All tools', exact: true }).tap();
      await page
        .locator('.compact-sheet')
        .getByRole('region', { name: 'Pinned' })
        .getByRole('button', { name: 'Box', exact: true })
        .tap();
      const step = page.locator('.compact-step-chip');
      const values = page
        .locator('.handle-value-chip')
        .filter({ visible: true });
      await expect(step).toHaveText('Drag footprint');
      await expect(values).toHaveCount(3);
      await waitForStillViewport(page);
      const sizes = await values.allTextContents();
      const origin = () =>
        canvas.evaluate(
          (element) =>
            new Promise<number>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-project-points', {
                  detail: {
                    points: [[0, 0, 0]],
                    resolve: (state: { points: { y: number }[] }) =>
                      resolve(state.points[0]!.y)
                  }
                })
              );
            })
        );
      const cdp = await page.context().newCDPSession(page);
      // Clear of the block and the box, over the grid.
      const pair: [Point, Point] = [
        [110, 170],
        [190, 170]
      ];
      const lowered: [Point, Point] = [
        [110, 230],
        [190, 230]
      ];
      for (const landing of [{ apart: 40 }, { apart: 120, ahead: 0.4 }]) {
        const from = await origin();
        await pairOfFingers(cdp, pair, lowered, landing);
        await waitForStillViewport(page);
        expect((await origin()) - from).toBeGreaterThan(20);
        await expect(step).toHaveText('Drag footprint');
        expect(await values.allTextContents()).toEqual(sizes);
      }

      // With one of the two on a value standing over the model, the other
      // is alone on the canvas, and draws nothing either.
      const chip = (await values.first().boundingBox())!;
      const on: Point = [chip.x + chip.width / 2, chip.y + chip.height / 2];
      await pairOfFingers(
        cdp,
        [on, pair[0]],
        [[on[0], on[1] + 40], lowered[0]],
        { apart: 40 }
      );
      await waitForStillViewport(page);
      await expect(page.locator('.numeric-keypad')).toHaveCount(0);
      await expect(step).toHaveText('Drag footprint');
      expect(await values.allTextContents()).toEqual(sizes);

      // One finger still draws it.
      await swipe(cdp, [[100, 300]], [[180, 360]]);
      await expect(step).not.toHaveText('Drag footprint');
      await cdp.detach();
    }
  );

  test('a finger draws a circle with a magnifier over the point it hides', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Touch sketch');
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).tap();
    await page.getByRole('button', { name: 'Top (XY)' }).tap();
    const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
    await expect(tools).toBeVisible();
    const circle = tools.getByRole('button', { name: /^Circle/ });
    await circle.tap();
    await expect(circle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.viewport-dock-grid')).not.toHaveText('');

    const box = (await page
      .locator('.viewer-host canvas')
      .first()
      .boundingBox())!;
    const center: Point = [box.x + box.width * 0.4, box.y + box.height * 0.5];
    const cdp = await page.context().newCDPSession(page);
    const loupe = page.locator('.touch-loupe');
    await touch(cdp, 'touchStart', [center]);
    for (let step = 1; step <= 6; step += 1) {
      await touch(cdp, 'touchMove', [[center[0] + step * 12, center[1]]]);
    }
    await expect(loupe).toBeVisible();
    // It sits clear of the finger, never under it.
    const shown = (await loupe.boundingBox())!;
    expect(shown.y + shown.height).toBeLessThan(center[1]);
    await touch(cdp, 'touchEnd', []);
    await expect(loupe).toBeHidden();
    await expect(page.getByRole('contentinfo')).toContainText(
      'Sketch 01 started.'
    );
  });
});

/** A real pen stroke through the input domain (pointerType "pen"). */
async function penStroke(
  cdp: CDPSession,
  from: Point,
  to: Point,
  { release = true, steps = 6 } = {}
) {
  await cdp.send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: from[0],
    y: from[1],
    button: 'left',
    buttons: 1,
    clickCount: 1,
    pointerType: 'pen'
  });
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseMoved',
      x: from[0] + ((to[0] - from[0]) * step) / steps,
      y: from[1] + ((to[1] - from[1]) * step) / steps,
      button: 'left',
      buttons: 1,
      pointerType: 'pen'
    });
  }
  if (release) {
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: to[0],
      y: to[1],
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'pen'
    });
  }
}

test.describe('Apple Pencil', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('once a Pencil draws, a finger in a drawing tool only moves the view', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Pencil sketch');
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).tap();
    await page.getByRole('button', { name: 'Top (XY)' }).tap();
    const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
    const circle = tools.getByRole('button', { name: /^Circle/ });
    await circle.tap();
    await expect(circle).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.viewport-dock-grid')).not.toHaveText('');
    const canvas = page.locator('.viewer-host canvas').first();
    const box = (await canvas.boundingBox())!;
    const cdp = await page.context().newCDPSession(page);
    const status = page.getByRole('contentinfo');

    const penAt: Point = [box.x + box.width * 0.35, box.y + box.height * 0.5];
    await penStroke(cdp, penAt, [penAt[0] + 60, penAt[1]]);
    await expect(status).toContainText('Sketch 01 started.');

    await circle.tap();
    await expect(circle).toHaveAttribute('aria-pressed', 'true');
    // Long enough after the pen lifted that the finger is not a palm.
    await page.waitForTimeout(400);
    const finger: Point = [box.x + box.width * 0.55, box.y + box.height * 0.4];
    await swipe(cdp, [finger], [[finger[0] + 80, finger[1] + 30]]);
    await page.waitForTimeout(500);
    await expect(status).not.toContainText('Added circle.');
    await expect(circle).toHaveAttribute('aria-pressed', 'true');
  });

  test('a palm on the glass while the Pencil is down does nothing', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    const canvas = await openBlock(page);
    await recordOrientation(canvas);
    const cdp = await page.context().newCDPSession(page);
    const box = (await canvas.boundingBox())!;
    const pen: Point = [box.x + box.width * 0.3, box.y + box.height * 0.25];
    // The pen rests without moving: a press, not yet a band.
    await penStroke(cdp, pen, pen, { release: false, steps: 1 });
    const palm: Point = [box.x + box.width * 0.35, box.y + box.height * 0.7];
    await swipe(cdp, [palm], [[palm[0] + 150, palm[1] - 40]]);
    await page.waitForTimeout(400);
    const after = await cameraState(canvas);
    const frames = after.orientations;
    if (frames.length > 1) {
      expect(angleBetween(frames[0]!, frames.at(-1)!)).toBeLessThan(1e-3);
    }
    await cdp.send('Input.dispatchMouseEvent', {
      type: 'mouseReleased',
      x: pen[0],
      y: pen[1],
      button: 'left',
      buttons: 0,
      clickCount: 1,
      pointerType: 'pen'
    });
  });
});

test.describe('rendering on a tablet', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('Apple touch shadow leaves the floor clear and has a soft edge @ci-smoke', async ({
    page
  }) => {
    await page.setViewportSize({ width: 960, height: 720 });
    await enableFullRender(page);
    const errors: string[] = [];
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /shader|webglprogram/i.test(message.text())
      )
        errors.push(message.text());
    });
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgent', {
        value: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)'
      });
      Object.defineProperty(navigator, 'maxTouchPoints', { value: 5 });
      // Measure just the catcher's contribution over the grid, independent
      // of theme, camera position, overlaid controls and body colours.
      const proto = WebGL2RenderingContext.prototype;
      const draw = proto.drawElements;
      proto.drawElements = function (...args) {
        const canvas = this.canvas;
        if (
          args[1] !== 6 ||
          !(canvas instanceof HTMLCanvasElement) ||
          canvas.dataset.shadowPixels !== 'armed'
        )
          return draw.apply(this, args);
        const program = this.getParameter(this.CURRENT_PROGRAM) as WebGLProgram;
        const basic = this.getAttachedShaders(program)?.some((shader) => {
          const source = this.getShaderSource(shader) ?? '';
          return (
            source.includes('#define SHADOWMAP_TYPE_BASIC') &&
            source.includes('ozShadowTap')
          );
        });
        if (!basic) return draw.apply(this, args);
        const read = () => {
          const pixels = new Uint8Array(
            this.drawingBufferWidth * this.drawingBufferHeight * 4
          );
          this.readPixels(
            0,
            0,
            this.drawingBufferWidth,
            this.drawingBufferHeight,
            this.RGBA,
            this.UNSIGNED_BYTE,
            pixels
          );
          return pixels;
        };
        const before = read();
        draw.apply(this, args);
        const after = read();
        const opacity = this.getUniform(
          program,
          this.getUniformLocation(program, 'opacity')!
        ) as number;
        let solid = 0,
          soft = 0,
          clear = 0;
        for (let i = 0; i < before.length; i += 4) {
          if (before[i]! < 15) continue;
          const coverage = (before[i]! - after[i]!) / (before[i]! * opacity);
          if (coverage > 0.9) solid++;
          if (coverage > 0.15 && coverage < 0.85) soft++;
          if (coverage === 0) clear++;
        }
        if (solid > 0)
          canvas.dataset.shadowPixels = JSON.stringify({
            solid,
            soft,
            clear,
            total: before.length / 4
          });
      };
    });
    // Lift the block so the camera can see the shadow behind it.
    const canvas = await openBlock(page, { elevation: 24 });
    await waitForStillViewport(page);
    // Request a fresh frame after the opening camera animation settles.
    await canvas.evaluate((node) => {
      node.dataset.shadowPixels = 'armed';
    });
    await page.setViewportSize({ width: 962, height: 720 });
    await waitForStillViewport(page);
    expect(errors).toEqual([]);
    const pixels = await canvas.getAttribute('data-shadow-pixels');
    expect(pixels).toMatch(/^\{/);
    const { solid, soft, clear, total } = JSON.parse(pixels!) as Record<
      'solid' | 'soft' | 'clear' | 'total',
      number
    >;
    expect(solid).toBeGreaterThan(100);
    expect(soft).toBeGreaterThan(20);
    expect(clear / total).toBeGreaterThan(0.95);
  });

  test('a lost WebGL context comes back drawing, with its shadows rebuilt', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await enableFullRender(page);
    const canvas = await openBlock(page);
    const refreshes = async () =>
      Number(
        await canvas.evaluate(
          (element) => element.dataset.e2eShadowRefreshes ?? '0'
        )
      );
    const before = await refreshes();
    // What iPadOS does to a backgrounded tab under memory pressure.
    await canvas.evaluate((element) => {
      const gl = (element as HTMLCanvasElement).getContext('webgl2')!;
      const lose = gl.getExtension('WEBGL_lose_context')!;
      (window as Window & { __ozLose?: WEBGL_lose_context }).__ozLose = lose;
      lose.loseContext();
    });
    await expect(canvas).toHaveAttribute('data-context-lost', 'true');
    await canvas.evaluate(() =>
      (
        window as Window & { __ozLose?: WEBGL_lose_context }
      ).__ozLose!.restoreContext()
    );
    await expect(canvas).not.toHaveAttribute('data-context-lost');
    await expect.poll(refreshes).toBeGreaterThan(before);
    // It draws again: the frame counter moves after the restore.
    const frames = Number(await canvas.getAttribute('data-e2e-frames'));
    await page.getByRole('button', { name: /^Fit view/ }).click();
    await expect
      .poll(async () => Number(await canvas.getAttribute('data-e2e-frames')))
      .toBeGreaterThan(frames);
  });
});
