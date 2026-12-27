import {
  test,
  expect,
  createProject,
  enterCommandValue,
  expectBodyCount,
  finishInPlaceCommand,
  ghostPlanePoint,
  stubApi,
  waitForStillViewport
} from './openzcad-fixtures';
import type { Page } from '@playwright/test';

/** World points as the viewport draws them, in page pixels. */
const onPage = (page: Page, points: number[][]) =>
  page.locator('.viewer-host canvas').evaluate(
    (element, world) =>
      new Promise<{ x: number; y: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points: world,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points)
            }
          })
        );
      }),
    points
  );

/** How far the plane chooser's panels reach from the origin, on screen. */
const PLANE_PANEL_PX = 150;

/** The three panels' outer corners: each a square on two of the axes. */
async function ghostPlaneCorners(page: Page) {
  const step = 0.01;
  const [origin, ...axes] = await onPage(page, [
    [0, 0, 0],
    [step, 0, 0],
    [0, step, 0],
    [0, 0, step]
  ]);
  // Two of the three unit vectors' worth of length survive any projection.
  const pixels = Math.sqrt(
    axes.reduce(
      (sum, { x, y }) => sum + (x - origin!.x) ** 2 + (y - origin!.y) ** 2,
      0
    ) / 2
  );
  const reach = (PLANE_PANEL_PX * step) / pixels;
  return onPage(page, [
    [0, 0, 0],
    [reach, 0, 0],
    [0, reach, 0],
    [0, 0, reach],
    [reach, reach, 0],
    [reach, 0, reach],
    [0, reach, reach]
  ]);
}

for (const size of [
  { width: 1280, height: 720 },
  { width: 1024, height: 768 }
]) {
  test(`the plane chooser's planes stand clear of its card and the rails at ${size.width} px`, async ({
    page
  }) => {
    await page.setViewportSize(size);
    await stubApi(page);
    await createProject(page, 'Plane chooser');
    await waitForStillViewport(page);
    const [before] = await onPage(page, [[0, 0, 0]]);

    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    const card = page.locator('.sketch-plane-prompt');
    await expect(card).toBeVisible();
    await waitForStillViewport(page);
    const cover = (await card.boundingBox())!;
    const rail = (await page.locator('.instrument-rail').boundingBox())!;
    await expect
      .poll(async () => {
        const corners = await ghostPlaneCorners(page);
        return {
          belowCard:
            Math.min(...corners.map(({ y }) => y)) > cover.y + cover.height,
          leftOfRail: Math.max(...corners.map(({ x }) => x)) < rail.x
        };
      })
      .toEqual({ belowCard: true, leftOfRail: true });
    for (const plane of ['XY', 'XZ', 'YZ'] as const)
      await ghostPlanePoint(page, plane);

    // Put away, the tool gives the view back.
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect
      .poll(async () => {
        const [after] = await onPage(page, [[0, 0, 0]]);
        return Math.hypot(after!.x - before!.x, after!.y - before!.y);
      })
      .toBeLessThan(2);
  });
}

for (const end of ['finished', 'cancelled'] as const) {
  test(`a box too large for the view is framed, and ${end} ${
    end === 'finished' ? 'keeps' : 'gives back'
  } the view`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1280, height: 720 });
    await stubApi(page);
    await createProject(page, 'Framed box');
    await waitForStillViewport(page);
    const place = async () => (await onPage(page, [[0, 0, 0]]))[0]!;
    const apart = async (from: { x: number; y: number }) => {
      const { x, y } = await place();
      return Math.hypot(x - from.x, y - from.y);
    };
    const empty = await place();
    await page.getByRole('button', { name: /^Box/ }).first().click();
    const bar = page.getByRole('group', { name: 'Box command' });
    // The first body is fitted once its preview is built.
    await expect.poll(() => apart(empty)).toBeGreaterThan(20);
    await waitForStillViewport(page);
    const opened = await place();

    await enterCommandValue(page, 'height', '120');
    await expect.poll(() => apart(opened)).toBeGreaterThan(20);
    await waitForStillViewport(page);
    const framed = await place();
    const [foot] = await onPage(page, [[20, 0, 0]]);
    expect(foot!.y).toBeLessThan((await bar.boundingBox())!.y);

    if (end === 'finished') {
      await finishInPlaceCommand(page, 'Box');
      await expectBodyCount(page, 1);
      await waitForStillViewport(page);
      expect(await apart(framed)).toBeLessThan(2);
      return;
    }
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    await expect.poll(() => apart(opened)).toBeLessThan(2);
  });
}

test('a new sketch opens with its origin midway between the rails', async ({
  page
}) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await stubApi(page);
  await createProject(page, 'Sketch origin');
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  const tools = (await page
    .getByRole('toolbar', { name: 'Sketch tools' })
    .boundingBox())!;
  const relations = (await page
    .getByRole('toolbar', { name: 'Relations' })
    .boundingBox())!;
  const middle = (tools.x + tools.width + relations.x) / 2;
  await expect
    .poll(async () => {
      const [origin] = await onPage(page, [[0, 0, 0]]);
      return Math.abs(origin!.x - middle);
    })
    .toBeLessThan(20);
});

test('a size entered for a sketch shape leaves it clear of its card and the relations', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await createProject(page, 'Dimensioned rectangle');
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
  await expect(tools).toBeVisible();
  await waitForStillViewport(page);
  await tools.getByRole('button', { name: /^Rectangle/ }).click();
  await page.mouse.click(600, 320);
  await page.mouse.move(840, 500, { steps: 5 });
  await page.mouse.click(840, 500);
  await tools.getByRole('button', { name: /^Select/ }).click();
  await page.mouse.click(720, 320);
  const dock = page.locator('.sketch-entity-dock');
  await expect(dock).toBeVisible();

  for (const length of ['50', '60']) {
    await dock.getByRole('textbox', { name: 'Width' }).fill(length);
    await dock
      .getByRole('form', { name: 'Resize rectangle' })
      .getByRole('button', { name: 'Apply' })
      .click();
    const cards = (await dock.boundingBox())!;
    const relations = (await page
      .getByRole('toolbar', { name: 'Relations' })
      .boundingBox())!;
    await expect
      .poll(async () => {
        // The side the card edits, as it reads its ends.
        const ends = await Promise.all(
          (['Start', 'End'] as const).map(async (end) => [
            Number(await dock.getByLabel(new RegExp(`^${end} X`)).inputValue()),
            Number(await dock.getByLabel(new RegExp(`^${end} Y`)).inputValue()),
            0
          ])
        );
        const span = Math.abs(ends[0]![0]! - ends[1]![0]!);
        const xs = (await onPage(page, ends)).map(({ x }) => x);
        return {
          span: Math.round(span),
          clear:
            Math.min(...xs) > cards.x + cards.width &&
            Math.max(...xs) < relations.x
        };
      })
      .toEqual({ span: Number(length), clear: true });
  }
});
