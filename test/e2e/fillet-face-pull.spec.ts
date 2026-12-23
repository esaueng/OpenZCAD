import type { Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expect,
  test,
  stubApi
} from './openzcad-fixtures';

/**
 * A picked fillet's arrow stands off the corner it rounds and is pulled away
 * from the part to grow the radius, the way a sharp edge's arrow is. It used
 * to stand on the picked point along the radial line there, which faces the
 * camera wherever the pick could see the face: a pixel of drag jumped the
 * radius, and nothing said which way grew it.
 */

const SHOTS = process.env.FILLET_PULL_SHOTS;

/** A review capture, whole and close round the handle; none in CI. */
async function capture(page: Page, canvas: Locator, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  const box = (await canvas.boundingBox())!;
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY)
  }));
  const size = page.viewportSize()!;
  const width = Math.min(480, size.width);
  const height = 320;
  await page.screenshot({
    path: `${SHOTS}/${name}-close.png`,
    clip: {
      x: Math.max(
        0,
        Math.min(size.width - width, box.x + handle.x - width / 2)
      ),
      y: Math.max(
        0,
        Math.min(size.height - height, box.y + handle.y - height / 2)
      ),
      width,
      height
    }
  });
}

function readBlendRadius(
  canvas: Locator,
  select = false
): Promise<number | null> {
  return canvas.evaluate(
    (element, shouldSelect) =>
      new Promise<number | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-blend', {
            detail: {
              select: shouldSelect,
              inspectOnly: !shouldSelect,
              resolve: (value: { blendRadius: number } | null) =>
                resolve(value?.blendRadius ?? null)
            }
          })
        );
      }),
    select
  );
}

function bodyCenterOnScreen(canvas: Locator) {
  return canvas.evaluate(
    (element) =>
      new Promise<{ x: number; y: number } | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points: [],
              resolve: (value: {
                box: { min: number[]; max: number[] } | null;
              }) => {
                if (!value.box) {
                  resolve(null);
                  return;
                }
                const center = value.box.min.map(
                  (low, axis) => (low + value.box!.max[axis]!) / 2
                ) as [number, number, number];
                element.dispatchEvent(
                  new CustomEvent('openzcad:e2e-project-points', {
                    detail: {
                      points: [center],
                      resolve: (projected: {
                        points: { x: number; y: number }[];
                      }) => resolve(projected.points[0] ?? null)
                    }
                  })
                );
              }
            }
          })
        );
      })
  );
}

async function filletedBox(page: Page) {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Fillet Pull');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 60_000 }
    )
    .toBe(true);
  const chip = page.getByTestId('direct-manipulation-value');
  await expect(chip).toHaveText('Radius 0 mm');
  if (SHOTS) {
    await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
    await capture(page, canvas, `edge-${page.viewportSize()!.width}`);
  }
  await chip.click();
  const keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('3');
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect
    .poll(() => readBlendRadius(canvas), { timeout: 30_000 })
    .toBeCloseTo(3, 6);
  return { canvas, chip };
}

test('a picked fillet grows as its arrow is pulled away from the part', async ({
  page
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const { canvas, chip } = await filletedBox(page);
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();

  await expect
    .poll(() => readBlendRadius(canvas, true), { timeout: 30_000 })
    .toBeCloseTo(3, 6);
  await expect(
    page.getByRole('region', { name: 'Edit Fillet operation' })
  ).toBeVisible();
  await expect(chip).toHaveText('Radius 3 mm');
  await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY),
    dx: Number(element.dataset.e2eHandleDx),
    dy: Number(element.dataset.e2eHandleDy),
    pixelsPerUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
  }));
  expect(Object.values(handle).every(Number.isFinite)).toBe(true);
  await capture(page, canvas, 'desktop-rest');

  // The arrow points away from the part: out of the rounded corner.
  const box = (await canvas.boundingBox())!;
  const center = (await bodyCenterOnScreen(canvas))!;
  expect(center).not.toBeNull();
  const away =
    (box.x + handle.x - center.x) * handle.dx +
    (box.y + handle.y - center.y) * handle.dy;
  expect(away).toBeGreaterThan(0);

  const start = { x: box.x + handle.x, y: box.y + handle.y };
  const dragTo = (distance: number) =>
    page.mouse.move(
      start.x + handle.dx * handle.pixelsPerUnit * distance,
      start.y + handle.dy * handle.pixelsPerUnit * distance,
      { steps: 4 }
    );
  const chipRadius = async () =>
    Number(/Radius ([\d.]+) mm/.exec((await chip.textContent()) ?? '')?.[1]);

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // Away from the part: a larger fillet, by about the distance pulled.
  await dragTo(2);
  await expect.poll(chipRadius, { timeout: 30_000 }).toBeGreaterThan(4);
  expect(await chipRadius()).toBeLessThan(6);
  await expect
    .poll(() => readBlendRadius(canvas), { timeout: 30_000 })
    .toBeCloseTo(await chipRadius(), 2);
  await page.waitForTimeout(SHOTS ? 400 : 0);
  await capture(page, canvas, 'desktop-pulled');
  // Back toward it: smaller than it started.
  await dragTo(-1.5);
  await expect.poll(chipRadius, { timeout: 30_000 }).toBeLessThan(2);
  expect(await chipRadius()).toBeGreaterThan(0);
  await dragTo(1);
  await expect.poll(chipRadius, { timeout: 30_000 }).toBeCloseTo(4, 0);
  await page.mouse.up();
  await expect
    .poll(() => readBlendRadius(canvas), { timeout: 30_000 })
    .toBeCloseTo(await chipRadius(), 2);
  // One Fillet, resized: no new step in History.
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await capture(page, canvas, 'desktop-released');
});

test('the phone layout pulls a picked fillet the same way', async ({
  page
}) => {
  test.skip(!SHOTS, 'screenshot capture for review only');
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 430, height: 932 });
  const { canvas, chip } = await filletedBox(page);
  const closeDrawer = page.getByRole('button', { name: 'Close tools drawer' });
  if (await closeDrawer.isVisible()) await closeDrawer.click();
  await expect
    .poll(() => readBlendRadius(canvas, true), { timeout: 30_000 })
    .toBeCloseTo(3, 6);
  await expect(chip).toHaveText('Radius 3 mm');
  await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY),
    dx: Number(element.dataset.e2eHandleDx),
    dy: Number(element.dataset.e2eHandleDy),
    pixelsPerUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
  }));
  await capture(page, canvas, 'phone-rest');
  const box = (await canvas.boundingBox())!;
  const start = { x: box.x + handle.x, y: box.y + handle.y };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(
    start.x + handle.dx * handle.pixelsPerUnit * 2,
    start.y + handle.dy * handle.pixelsPerUnit * 2,
    { steps: 4 }
  );
  await expect
    .poll(() => readBlendRadius(canvas), { timeout: 30_000 })
    .toBeGreaterThan(4);
  await page.waitForTimeout(500);
  await capture(page, canvas, 'phone-pulled');
  await page.mouse.up();
});
