import type { Locator, Page } from '@playwright/test';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addPrimitiveFeature,
  createProjectDocument,
  setAssemblyStudy
} from '@openzcad/document-core';
import {
  toUserId,
  type AssemblyFrame,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import {
  createProject,
  expect,
  expectBodyCount,
  seedDismissedWorkspaceTour,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * Assemble on a phone held upright (decision 20): its panel is a sheet over
 * the foot of the stage, half of it, as Tweak's is, and what it moves stays
 * in view above it.
 */
const LONG_NAME = 'Lift carriage with a long name';
const CARRIAGE = { width: 30, height: 30, depth: 20 };
const PLATE_DEPTH = 8;

const at = (z: number): AssemblyFrame => ({
  origin: { x: 0, y: 0, z },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
});

/** A carriage that slides 150 mm either way out of an 80 mm plate. */
function rig(joined = true): ProjectDocument {
  let document = createProjectDocument('Slide rig', toUserId('user_e2e'));
  for (const [bodyName, dimensions] of [
    ['Base plate', { width: 80, height: 50, depth: PLATE_DEPTH }],
    [LONG_NAME, CARRIAGE]
  ] as const)
    document = addPrimitiveFeature(document, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions
    });
  if (!joined) return document;
  const [plate, carriage] = document.bodyOrder as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'plate',
        name: 'Base plate',
        bodyId: plate,
        grounded: true
      },
      {
        componentId: 'carriage',
        name: LONG_NAME,
        bodyId: carriage,
        grounded: false
      }
    ]
  });
  document = addAssemblyJoint(document, {
    joint: {
      id: 'lift',
      name: 'Lift',
      kind: 'slider',
      parent: { componentId: 'plate', frame: at(PLATE_DEPTH) },
      child: { componentId: 'carriage', frame: at(0) },
      values: [0],
      limits: [{ min: -150, max: 150 }]
    }
  });
  return setAssemblyStudy(document, {
    study: {
      id: 'study',
      name: 'Animation 1',
      durationS: 2,
      playback: 'ping-pong',
      tracks: [
        {
          jointId: 'lift',
          dof: 0,
          keys: [
            { t: 0, value: 0, easing: 'linear' },
            { t: 2, value: -120, easing: 'linear' }
          ]
        }
      ]
    }
  });
}

async function openAssemble(page: Page, document: ProjectDocument) {
  await stubApi(page);
  await seedDismissedWorkspaceTour(page);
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
  await createProject(page, document.name);
  await expectBodyCount(page, document.bodyOrder.length);
  await waitForStillViewport(page);
  await page.getByRole('button', { name: 'Assemble', exact: true }).tap();
  await expect(sheet(page).getByRole('heading').first()).toBeVisible();
  // The model glides clear of the sheet.
  await waitForStillViewport(page);
}

const sheet = (page: Page) =>
  page.getByRole('complementary', { name: 'Assembly' });
const canvas = (page: Page) => page.locator('.viewer-host canvas');
const jointRow = (page: Page) =>
  sheet(page)
    .getByRole('region', { name: 'Joints' })
    .getByRole('button', { name: /^Lift / })
    .first();
const partRow = (page: Page) =>
  sheet(page)
    .getByRole('region', { name: 'Parts' })
    .getByRole('button', { name: new RegExp(`^${LONG_NAME}`) })
    .first();

/** World points on screen, in page pixels. */
const project = (page: Page, points: number[][]) =>
  canvas(page).evaluate(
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

/** The carriage on screen with its joint at `value`. */
async function carriage(page: Page, value: number) {
  const corners = await project(
    page,
    [0, CARRIAGE.width].flatMap((x) =>
      [0, CARRIAGE.height].flatMap((y) =>
        [0, CARRIAGE.depth].map((z) => [x, y, PLATE_DEPTH + value + z])
      )
    )
  );
  const xs = corners.map(({ x }) => x);
  const ys = corners.map(({ y }) => y);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    top: Math.min(...ys),
    bottom: Math.max(...ys)
  };
}

/** Whether the whole carriage stands between the top bar and the sheet. */
async function expectCarriageInView(page: Page, value: number) {
  const [part, bar, panel] = [
    await carriage(page, value),
    (await page.locator('.app-shell > .topbar').boundingBox())!,
    (await sheet(page).boundingBox())!
  ];
  expect(part.top).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(part.bottom).toBeLessThanOrEqual(panel.y);
  expect(part.left).toBeGreaterThanOrEqual(0);
  expect(part.right).toBeLessThanOrEqual(page.viewportSize()!.width);
}

/** The same once the camera has come to rest, to poll for. */
async function inView(page: Page, value: number) {
  await waitForStillViewport(page);
  return expectCarriageInView(page, value).then(
    () => true,
    () => false
  );
}

/** Where the camera is, by where it puts two corners of the plate. */
const view = async (page: Page) =>
  (
    await project(page, [
      [0, 0, 0],
      [80, 50, 0]
    ])
  ).map(({ x, y }) => [Math.round(x), Math.round(y)]);

/** Whether a press on the middle of `control` lands on it. */
const reachable = (control: Locator) =>
  control.evaluate((element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    const hit = document.elementFromPoint(left + width / 2, top + height / 2);
    return hit !== null && element.contains(hit);
  });

for (const [width, height] of [
  [390, 844],
  [360, 640]
] as const) {
  test.describe(`${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test(
      `Assemble’s sheet keeps to half the stage, and the model over it, at ${width}px`,
      { tag: '@ci-smoke' },
      async ({ page }) => {
        await openAssemble(page, rig());
        const panel = (await sheet(page).boundingBox())!;
        const bar = (await page.locator('.command-bar-row').boundingBox())!;
        // The stage's width, over the search bar and the notice row.
        expect([panel.x, panel.x + panel.width]).toEqual([10, width - 10]);
        expect([bar.x, bar.x + bar.width]).toEqual([10, width - 10]);
        expect(Math.round(bar.y - (panel.y + panel.height))).toBe(44);
        expect(panel.height).toBeLessThanOrEqual(height / 2);
        await expectCarriageInView(page, 0);

        // Whatever is opened in it, neither it nor the camera moves.
        const seen = await view(page);
        const still = async () => {
          await waitForStillViewport(page);
          expect(await sheet(page).boundingBox()).toEqual(panel);
          expect(await view(page)).toEqual(seen);
        };
        await partRow(page).tap();
        await still();
        await jointRow(page).tap();
        // Its value is on screen, not a scroll away.
        await expect(
          sheet(page).getByRole('textbox', { name: 'Distance', exact: true })
        ).toBeInViewport({ ratio: 1 });
        await still();
        await sheet(page)
          .getByRole('button', { name: 'Joint', exact: true })
          .tap();
        const create = sheet(page).getByRole('button', { name: 'Create' });
        // The buttons that end it stay put over what scrolls.
        await expect(create).toBeInViewport({ ratio: 1 });
        await sheet(page).getByText('Limits').tap();
        await sheet(page).getByRole('checkbox', { name: 'Angle' }).tap();
        const least = sheet(page).getByRole('textbox', {
          name: 'Angle minimum'
        });
        await least.scrollIntoViewIfNeeded();
        await expect.poll(() => reachable(least)).toBe(true);
        await expect(create).toBeInViewport({ ratio: 1 });
        await still();
      }
    );

    test(`the first run, its notice and Make it move share the foot of the stage at ${width}px`, async ({
      page
    }) => {
      await openAssemble(page, rig(false));
      const bar = (await page.locator('.command-bar-row').boundingBox())!;
      const gap = async () => {
        const panel = (await sheet(page).boundingBox())!;
        return Math.round(bar.y - (panel.y + panel.height));
      };
      expect(await gap()).toBe(44);
      const add = sheet(page).getByRole('button', { name: 'Add 2 parts' });
      await expect.poll(() => reachable(add)).toBe(true);
      await add.tap();
      // The toast has the row the status had, and the sheet stays put.
      const toast = page.locator('.toast:not(.closing)');
      await expect(toast).toContainText('2 parts');
      await expect(partRow(page)).toBeVisible();
      await expect.poll(gap).toBe(44);
      const [panel, note] = [
        (await sheet(page).boundingBox())!,
        (await toast.boundingBox())!
      ];
      expect(note.y).toBeGreaterThanOrEqual(panel.y + panel.height);
      expect(note.y + note.height).toBeLessThanOrEqual(bar.y);

      const start = sheet(page).getByRole('button', {
        name: 'Make it move',
        exact: true
      });
      await start.scrollIntoViewIfNeeded();
      await start.tap();
      const setup = sheet(page).getByRole('region', { name: 'Make it move' });
      const create = setup.getByRole('button', { name: 'Create and play' });
      await expect(create).toBeInViewport({ ratio: 1 });
      await expect.poll(() => reachable(create)).toBe(true);
      // The buttons that end it take one row of the sheet; the link to
      // picking on the model scrolls with the rest.
      expect(
        (await setup.locator('.assembly-actions').boundingBox())!.height
      ).toBeLessThan(72);
      const pick = setup.getByRole('button', { name: 'Pick on the model' });
      await pick.scrollIntoViewIfNeeded();
      await expect.poll(() => reachable(pick)).toBe(true);
    });

    test(
      `a part stays in view above the sheet while its joint moves at ${width}px`,
      { tag: '@ci-smoke' },
      async ({ page }) => {
        await openAssemble(page, rig());
        await jointRow(page).tap();
        const value = sheet(page).getByRole('textbox', {
          name: 'Distance',
          exact: true
        });
        // Typed: down under the sheet, then up behind the top bar.
        for (const distance of [-140, 140]) {
          await value.fill(String(distance));
          await value.press('Enter');
          await expect(jointRow(page)).toContainText(`${distance}.0 mm`);
          await expect.poll(() => inView(page, distance)).toBe(true);
        }
        await value.fill('0');
        await value.press('Enter');
        await expect(jointRow(page)).toContainText('0.0 mm');

        // Dragged from one end to the other: in view all the way, and once
        // the travel is framed the camera leaves it alone.
        const slider = sheet(page).getByRole('slider', { name: /Distance/ });
        const track = (await slider.boundingBox())!;
        const y = track.y + track.height / 2;
        await page.mouse.move(track.x + track.width / 2, y);
        await page.mouse.down();
        await page.mouse.move(track.x - 20, y, { steps: 6 });
        await expect(value).toHaveValue('-150');
        await expect.poll(() => inView(page, -150)).toBe(true);
        const framed = await view(page);
        await page.mouse.move(track.x + track.width + 20, y, { steps: 12 });
        await expect(value).toHaveValue('150');
        expect(await inView(page, 150)).toBe(true);
        expect(await view(page)).toEqual(framed);
        await page.mouse.up();
      }
    );
  });
}

test.describe('a phone held upright', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true
  });

  test('a playing motion is framed whole, once', async ({ page }) => {
    await openAssemble(page, rig());
    await sheet(page)
      .getByRole('button', { name: /^Animation 1/ })
      .tap();
    const timeline = page.locator('.motion-timeline-floating');
    const play = timeline.getByRole('button', { name: 'Play', exact: true });
    await play.tap();
    const pause = timeline.getByRole('button', { name: 'Pause', exact: true });
    await expect(pause).toBeVisible();
    // The two ends of its way, while it plays.
    await expect
      .poll(async () => {
        try {
          await expectCarriageInView(page, 0);
          await expectCarriageInView(page, -120);
          return true;
        } catch {
          return false;
        }
      })
      .toBe(true);
    await expect(pause).toBeVisible();
    // Both can be in view before the glide has ended.
    let framed = await view(page);
    await expect
      .poll(async () => {
        const before = framed;
        framed = await view(page);
        return JSON.stringify(framed) === JSON.stringify(before);
      })
      .toBe(true);
    await page.waitForTimeout(1500);
    expect(await view(page)).toEqual(framed);
  });

  test('a view the user placed is left alone while the part shows in it', async ({
    page
  }) => {
    await openAssemble(page, rig());
    await jointRow(page).tap();
    const box = (await canvas(page).boundingBox())!;
    await page.mouse.move(box.x + 160, box.y + 250);
    await page.mouse.wheel(0, 240);
    await waitForStillViewport(page);
    const placed = await view(page);
    const value = sheet(page).getByRole('textbox', {
      name: 'Distance',
      exact: true
    });
    await value.fill('10');
    await value.press('Enter');
    await expect(jointRow(page)).toContainText('10.0 mm');
    await page.waitForTimeout(400);
    await waitForStillViewport(page);
    expect(await view(page)).toEqual(placed);
  });

  test(
    'the sheet closes and comes back, and a joint tool brings it up',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await openAssemble(page, rig());
      const seen = await view(page);
      // The viewer paints the view cube wherever its box is, even one that is
      // not visible: under the sheet it has none.
      const cube = page.locator('.orientation-widget');
      expect(await cube.boundingBox()).toBeNull();
      await page.getByRole('button', { name: 'Close Assembly panel' }).tap();
      await expect(sheet(page)).toBeHidden();
      const open = page.getByRole('button', { name: 'Assembly', exact: true });
      await expect(open).toBeFocused();
      await expect(cube).toBeVisible();
      const button = (await open.boundingBox())!;
      expect(button.height).toBeGreaterThanOrEqual(44);
      // Closing leaves the camera where it is.
      await page.waitForTimeout(400);
      await waitForStillViewport(page);
      expect(await view(page)).toEqual(seen);

      await open.tap();
      await expect(sheet(page)).toBeVisible();
      await expect(open).toHaveCount(0);
      const close = page.getByRole('button', { name: 'Close Assembly panel' });
      await expect(close).toBeFocused();
      await close.tap();
      await expect(sheet(page)).toBeHidden();
      await page.keyboard.press('j');
      await expect(
        sheet(page).getByRole('heading', { name: 'Add joint' })
      ).toBeVisible();
      // One way out at a time: the tool's own.
      await expect(close).toHaveCount(0);
      await sheet(page)
        .getByRole('button', { name: 'Close the joint tool' })
        .tap();
      await expect(sheet(page)).toBeHidden();
      // The tool went with the focus in it: the way back has it, not nothing.
      await expect(open).toBeFocused();
    }
  );

  test('a press on the model stops a glide where it is', async ({ page }) => {
    await openAssemble(page, rig());
    await jointRow(page).tap();
    const value = sheet(page).getByRole('textbox', {
      name: 'Distance',
      exact: true
    });
    const [plate] = await project(page, [[60, 25, PLATE_DEPTH]]);
    // Pressed from inside the page, a few frames into the glide the value
    // starts, and held for longer than the glide has left.
    const pressed = canvas(page).evaluate(
      (element: HTMLElement, { x, y }) =>
        new Promise<{ before: number; at: number; after: number }>(
          (resolve) => {
            const distance = () => Number(element.dataset.e2eCameraDistance);
            const before = distance();
            const press = (type: string, buttons: number) =>
              element.dispatchEvent(
                new PointerEvent(type, {
                  bubbles: true,
                  cancelable: true,
                  pointerId: 1,
                  isPrimary: true,
                  button: 0,
                  buttons,
                  clientX: x,
                  clientY: y
                })
              );
            const onFrame = () => {
              if (Math.abs(distance() - before) < 1) return;
              element.removeEventListener('openzcad:e2e-camera-frame', onFrame);
              setTimeout(() => {
                press('pointerdown', 1);
                const at = distance();
                setTimeout(() => {
                  resolve({ before, at, after: distance() });
                  press('pointerup', 0);
                }, 1000);
              });
            };
            element.addEventListener('openzcad:e2e-camera-frame', onFrame);
          }
        ),
      plate
    );
    await value.fill('-140');
    await value.press('Enter');
    const { before, at, after } = await pressed;
    expect(at).not.toBeCloseTo(before, 1);
    expect(after).toBeCloseTo(at, 3);
  });

  test('the timeline, the notices and the sheet stand clear of each other', async ({
    page
  }) => {
    await openAssemble(page, rig());
    await jointRow(page).tap();
    const animation = sheet(page).getByRole('button', { name: /^Animation 1/ });
    await animation.tap();
    const timeline = page.locator('.motion-timeline-floating');
    await expect(timeline).toBeVisible();
    // The row that opened it is still in the shorter sheet, clear of the
    // fade at its foot.
    await expect
      .poll(async () => {
        const row = (await sheet(page)
          .locator('.assembly-study-row')
          .boundingBox())!;
        const panel = (await sheet(page).boundingBox())!;
        return panel.y + panel.height - (row.y + row.height);
      })
      .toBeGreaterThanOrEqual(16);
    // What the joint tool asks for, over the timeline.
    await sheet(page).getByRole('button', { name: 'Joint', exact: true }).tap();
    const notice = page.locator('.workspace-toast:not(.hidden)');
    await expect(notice).toBeVisible();
    await expect
      .poll(async () => {
        const [panel, note, track] = await Promise.all(
          [sheet(page), notice, timeline].map((item) => item.boundingBox())
        );
        return (
          panel!.y + panel!.height <= note!.y &&
          note!.y + note!.height <= track!.y
        );
      })
      .toBe(true);
    for (const name of ['Play', 'Close animation'])
      await expect
        .poll(() =>
          reachable(timeline.getByRole('button', { name, exact: true }))
        )
        .toBe(true);
  });

  test('the sheet stands on the keyboard with its field in view', async ({
    page
  }) => {
    await page.addInitScript(() => {
      const viewport = Object.assign(new EventTarget(), {
        height: innerHeight,
        width: innerWidth,
        offsetTop: 0,
        offsetLeft: 0,
        pageTop: 0,
        pageLeft: 0,
        scale: 1
      });
      Object.defineProperty(window, 'visualViewport', { value: viewport });
    });
    await openAssemble(page, rig());
    const rest = (await sheet(page).boundingBox())!;
    await jointRow(page).tap();
    const value = sheet(page).getByRole('textbox', {
      name: 'Distance',
      exact: true
    });
    await value.tap();
    const keyboard = (height: number) =>
      page.evaluate((shown) => {
        const viewport = window.visualViewport as unknown as EventTarget & {
          height: number;
        };
        viewport.height = innerHeight - shown;
        viewport.dispatchEvent(new Event('resize'));
      }, height);
    await keyboard(336);
    const top = 844 - 336;
    await expect
      .poll(async () => {
        const panel = (await sheet(page).boundingBox())!;
        const field = (await value.boundingBox())!;
        return (
          panel.y + panel.height <= top &&
          field.y >= panel.y + 49 &&
          field.y + field.height <= panel.y + panel.height
        );
      })
      .toBe(true);
    // The model is still over it.
    await expectCarriageInView(page, 0);
    await keyboard(0);
    await expect.poll(() => sheet(page).boundingBox()).toEqual(rest);
  });

  test('on its side and on a tablet the panel is the sidebar it was', async ({
    page
  }) => {
    await openAssemble(page, rig());
    const close = page.getByRole('button', { name: 'Close Assembly panel' });
    await expect(close).toBeVisible();
    for (const [width, height] of [
      [844, 390],
      [820, 1180]
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(close).toHaveCount(0);
      const panel = (await sheet(page).boundingBox())!;
      expect(panel.x).toBe(10);
      expect(panel.width).toBe(304);
    }
  });
});
