import type { Locator, Page } from '@playwright/test';
import {
  clickGhostPlane,
  createPrimitiveInPlace,
  createProject,
  enterCommandValue,
  expect,
  finishInPlaceCommand,
  pickDatumRow,
  pickPlanarFace,
  pressTool,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * S06 idle entry and re-entry. With no command running, S (or the Sketch
 * tile) follows the pick: a selected flat face or datum plane is entered at
 * once, normal to it, and the plane prompt opens only with nothing usable
 * picked. A double-click on a finished sketch's geometry re-opens it in
 * Select, as its History row does; a double-click on a body still selects
 * the body. While sketching, a click on a body neither selects it nor
 * leaves the sketch: the quiet-stage mode boundary stays until the
 * sketch-overlay prototype (design review B1) has been measured.
 */

/** World points as client pixels, through the viewer's e2e projection. */
async function screenPoints(
  canvas: Locator,
  points: [number, number, number][]
): Promise<{ x: number; y: number }[]> {
  return canvas.evaluate(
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
}

async function blurFocus(page: Page) {
  await page.evaluate(() =>
    (document.activeElement as HTMLElement | null)?.blur()
  );
}

async function finishSketch(page: Page) {
  await page
    .getByRole('button', { name: 'Finish Sketch', exact: true })
    .click();
  await expect(page.getByRole('toolbar', { name: 'Sketch tools' })).toHaveCount(
    0
  );
}

/**
 * A 20 mm box whose corner sits at (-40, -40, 0), away from the origin, and
 * a view that shows the origin beside it.
 */
async function offsetBox(page: Page) {
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '20', depth: '20', height: '20' },
    at: { x: '-40', y: '-40', z: '0' }
  });
  await showOriginBesideBox(page, [
    [0, 0, 0],
    [20, -20, 0],
    [20, 0, 0],
    [0, 20, 0]
  ]);
}

/**
 * The specs pick the datum planes and draw a sketch at the origin, clear of
 * the box. A framing holds the box alone, as Fit does (#2394), so zoom out
 * over the box until every one of `world` lands on open canvas rather than
 * under a panel or a card. A step is five wheel notches: one notch zooms
 * about 5%, and each step waits for the view to settle.
 */
async function showOriginBesideBox(
  page: Page,
  world: [number, number, number][]
) {
  const canvas = page.locator('.viewer-host canvas');
  await waitForStillViewport(page);
  const [box] = await screenPoints(canvas, [[-30, -30, 10]]);
  await page.mouse.move(box!.x, box!.y);
  await expect
    .poll(
      async () => {
        const points = await screenPoints(canvas, world);
        const clear = await page.evaluate(
          (at) =>
            at.every((point) => {
              const hit = document.elementFromPoint(point.x, point.y);
              return hit?.matches('.viewer-host canvas') ?? false;
            }),
          points
        );
        if (!clear) {
          await page.mouse.wheel(0, 500);
          await waitForStillViewport(page);
        }
        return clear;
      },
      { timeout: 60_000, intervals: [0] }
    )
    .toBe(true);
}

test(
  'S starts a sketch on a selected face or datum plane, and asks with nothing picked',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await createProject(page, 'Idle sketch entry');
    await offsetBox(page);
    const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
    const status = page.getByRole('contentinfo');
    const prompt = page.getByText('Pick a sketch plane', { exact: true });

    // A face picked first: S enters on it, with no plane prompt between.
    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }), {
        timeout: 60_000
      })
      .not.toBeNull();
    await blurFocus(page);
    await page.keyboard.press('s');
    await expect(rail).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await expect(status).toContainText('Sketching on the selected face');
    await expect(rail.getByRole('button', { name: 'Line' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await finishSketch(page);

    // A datum plane picked first: the Sketch tile enters on it.
    await pressTool(page, /^Plane — /);
    const planeBar = page.getByRole('group', { name: 'Plane command' });
    await expect(planeBar).toContainText('Pick a plane');
    await clickGhostPlane(page, 'XY');
    await expect(planeBar).toContainText('Drag the offset');
    await enterCommandValue(page, 'offset', '30');
    await finishInPlaceCommand(page, 'Plane');
    await expect(
      page.locator('.feature-row', { hasText: 'Plane 1' })
    ).toContainText('30 mm');
    await pickDatumRow(page, 'Plane 1');
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await expect(rail).toBeVisible();
    await expect(prompt).toHaveCount(0);
    await expect(status).toContainText('Sketching on Plane 1');
    await finishSketch(page);

    // Nothing picked: the prompt asks for a plane as before.
    await blurFocus(page);
    await page.keyboard.press('s');
    await expect(prompt).toBeVisible();
    await expect(rail).toHaveCount(0);
    await page.getByRole('button', { name: 'Top (XY)' }).click();
    await expect(status).toContainText('Sketching on the XY plane');
    await finishSketch(page);
    expect(errors).toEqual([]);
  }
);

test(
  'a double-click re-enters a finished sketch, and a body pick keeps its meaning',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await createProject(page, 'Sketch double-click');
    await offsetBox(page);
    const canvas = page.locator('.viewer-host canvas');
    const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
    const status = page.getByRole('contentinfo');
    const chip = page.getByRole('button', { name: /^Sketch state:/ });

    // A 10 mm square on Top (XY), clear of the box, where the isometric
    // view it returns to draws it below the origin, away from the panels.
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await page.getByRole('button', { name: 'Top (XY)' }).click();
    await expect(rail).toBeVisible();
    await waitForStillViewport(page);
    const [from, to] = await screenPoints(canvas, [
      [5, -15, 0],
      [15, -5, 0]
    ]);
    await page.keyboard.press('r');
    await page.mouse.click(from!.x, from!.y);
    await page.mouse.move(to!.x, to!.y, { steps: 4 });
    await page.mouse.click(to!.x, to!.y);
    await expect(status).toContainText(/Sketch 01/);
    await page.keyboard.press('Enter');
    await expect(rail).toHaveCount(0);
    await expect(status).toContainText('Sketch 01 finished.');
    await waitForStillViewport(page);

    // The rectangle's region, double-clicked, re-opens Sketch 01 in Select
    // with its relations, as History's double-click does.
    const [inside] = await screenPoints(canvas, [[10, -10, 0]]);
    await page.mouse.dblclick(inside!.x, inside!.y);
    await expect(rail).toBeVisible();
    await expect(status).toContainText('Editing Sketch 01');
    await expect(rail.getByRole('button', { name: 'Select' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(chip).toHaveText('4 DOF');
    await waitForStillViewport(page);

    // A click on the box while sketching neither selects it nor leaves.
    const [boxTop] = await screenPoints(canvas, [[-30, -30, 20]]);
    await page.mouse.click(boxTop!.x, boxTop!.y);
    await expect(rail).toBeVisible();
    await expect(canvas).not.toHaveAttribute('data-e2e-selected-bodies', /.+/);
    // Nor does a double-click on it: it stays a quiet stage.
    await page.mouse.dblclick(boxTop!.x, boxTop!.y);
    await expect(rail).toBeVisible();
    await expect(canvas).not.toHaveAttribute('data-e2e-selected-bodies', /.+/);
    await expect(chip).toHaveText('4 DOF');
    await finishSketch(page);
    await expect(
      page.locator('.feature-row-main', { hasText: /^Sketch 01/ })
    ).toHaveCount(1);

    // Outside a sketch a double-click on the body still selects the body.
    await waitForStillViewport(page);
    const [boxAgain] = await screenPoints(canvas, [[-30, -30, 20]]);
    await page.mouse.dblclick(boxAgain!.x, boxAgain!.y);
    await expect(rail).toHaveCount(0);
    await expect(canvas).toHaveAttribute('data-e2e-selected-bodies', /.+/);

    // With the plane prompt open, a double-click on the sketch keeps the
    // prompt and opens nothing.
    await page.keyboard.press('Escape');
    await blurFocus(page);
    await page.keyboard.press('s');
    const prompt = page.getByText('Pick a sketch plane', { exact: true });
    await expect(prompt).toBeVisible();
    await waitForStillViewport(page);
    const [region] = await screenPoints(canvas, [[10, -10, 0]]);
    await page.mouse.dblclick(region!.x, region!.y);
    await page.waitForTimeout(500);
    await expect(prompt).toBeVisible();
    await expect(rail).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);

    // A pair whose first click answers an armed section pick cuts on the
    // sketch's plane and stays out of the sketch: the double-click is judged
    // by the state its first press found, not by the one that click left.
    const sectionButton = page.getByRole('button', { name: /^Section view/ });
    await sectionButton.click();
    await page.getByRole('button', { name: 'Top (XY plane)' }).click();
    const pick = page.getByRole('button', {
      name: 'Pick a face or plane to cut on'
    });
    await pick.click();
    await expect(pick).toHaveAttribute('aria-pressed', 'true');
    await waitForStillViewport(page);
    // The cut moves the box clear of the Section card and leaves the sketch
    // beside the origin behind it; the pair has to land on the sketch.
    await showOriginBesideBox(page, [
      [5, -15, 0],
      [15, -5, 0],
      [10, -10, 0]
    ]);
    const [cutAt] = await screenPoints(canvas, [[10, -10, 0]]);
    await page.mouse.dblclick(cutAt!.x, cutAt!.y);
    await expect(status).toContainText('Section · Sketch 01');
    await page.waitForTimeout(500);
    await expect(rail).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
