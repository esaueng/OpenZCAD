import type { Locator, Page } from '@playwright/test';
import { roundedPlateDocument } from '../support/rounded-plate';
import {
  test,
  expect,
  stubApi,
  expectBodyCount,
  revealModelPanel
} from './openzcad-fixtures';

function maxX(canvas: Locator): Promise<number> {
  return canvas.evaluate(
    (element) =>
      new Promise<number>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              resolve: (state: {
                bodyFaces: { worldBounds: { max: number[] } }[];
              }) =>
                resolve(
                  Math.max(
                    ...state.bodyFaces.map((face) => face.worldBounds.max[0]!)
                  )
                )
            }
          })
        );
      })
  );
}

/** Drags the armed face handle `amount` model units along its normal. */
async function dragHandle(page: Page, canvas: Locator, amount: number) {
  await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY),
    dx: Number(element.dataset.e2eHandleDx),
    dy: Number(element.dataset.e2eHandleDy),
    perUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
  }));
  const box = (await canvas.boundingBox())!;
  const start = { x: box.x + handle.x, y: box.y + handle.y };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  for (let step = 1; step <= amount; step++) {
    await page.mouse.move(
      start.x + handle.dx * handle.perUnit * step,
      start.y + handle.dy * handle.perUnit * step
    );
  }
  await page.mouse.up();
}

test(
  'dragging the same face twice keeps one Offset face row with the sum',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const { document } = await roundedPlateDocument();
    await page.goto('/');
    await page.getByRole('button', { name: 'Import project' }).click();
    await page.getByLabel('Import project backup').setInputFiles({
      name: 'plate.openzcad',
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
    const canvas = page.locator('.viewer-host canvas');
    await expect(canvas).toHaveAttribute('data-e2e-camera-distance', /.+/);
    await expect
      .poll(async () => {
        await canvas.evaluate((element) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-planar-face', {
              detail: { normal: { x: 1, y: 0, z: 0 } }
            })
          )
        );
        return canvas.getAttribute('data-e2e-handle-x');
      })
      .not.toBeNull();
    expect(await maxX(canvas)).toBeCloseTo(80, 3);

    // The imported side meets R5 corner rounds: a local Offset face.
    await dragHandle(page, canvas, 6);
    await expect(
      page.getByText('Offset face by +6 mm', { exact: false })
    ).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => maxX(canvas)).toBeCloseTo(86, 3);

    // The moved face stays armed; the second drag moves it again.
    await dragHandle(page, canvas, 4);
    await expect(
      page.getByText('Offset face by +4 mm', { exact: false })
    ).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => maxX(canvas)).toBeCloseTo(90, 3);

    // One History row carries both drags.
    await revealModelPanel(page, 'History');
    const offsets = page.locator('.feature-row', { hasText: /^Offset face/ });
    await expect(offsets).toHaveCount(1);
    await expect(offsets.locator('.history-row-value')).toContainText('+10 mm');

    // Undo steps back one drag, redo brings it back.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect.poll(() => maxX(canvas)).toBeCloseTo(86, 3);
    await expect(offsets).toHaveCount(1);
    await expect(offsets.locator('.history-row-value')).toContainText('+6 mm');
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect.poll(() => maxX(canvas)).toBeCloseTo(90, 3);
    await expect(offsets.locator('.history-row-value')).toContainText('+10 mm');
    expect(errors).toEqual([]);
  }
);
