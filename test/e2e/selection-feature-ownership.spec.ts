import { revealModelPanel } from './openzcad-fixtures';
import type { Locator } from '@playwright/test';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { twoFilletCylinder } from '../fixtures/two-fillet-cylinder';
import {
  expect,
  test,
  stubApi,
  setSelectionFilter,
  enterCommandValue,
  deleteFeatureFromHistory
} from './openzcad-fixtures';
import { DEFAULT_APP_SETTINGS } from '@openzcad/shared';

function blend(canvas: Locator, radius: number, pixel = false) {
  return canvas.evaluate(
    (element, request) =>
      new Promise<{
        topologyId: string;
        blendRadius: number;
        producingFeatureId?: string;
        x?: number;
        y?: number;
      } | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-blend', {
            detail: {
              blendRadius: request.radius,
              inspectOnly: !request.pixel,
              select: false,
              resolve
            }
          })
        );
      }),
    { radius, pixel }
  );
}

function planarFace(
  canvas: Locator,
  normal: { x: number; y: number; z: number },
  select = true
) {
  return canvas.evaluate(
    (element, request) =>
      new Promise<{
        hasReference: boolean;
        lineageName?: string;
      } | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-planar-face', {
            detail: { normal: request.normal, select: request.select, resolve }
          })
        );
      }),
    { normal, select }
  );
}

for (const filter of ['Face', 'Any'] as const) {
  test(`viewport faces and blends with ${filter} selection pin and edit their owning features`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    const adapter = await createExactKernelAdapter();
    const fixture = await twoFilletCylinder(adapter);
    adapter.dispose();
    await stubApi(page);
    await page.addInitScript((defaults) => {
      localStorage.setItem(
        'openzcad-app-settings:v1',
        JSON.stringify({
          ...defaults,
          experiments: { ...defaults.experiments, directManipulation: false }
        })
      );
    }, DEFAULT_APP_SETTINGS);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto('/');
    await page.getByLabel('Project name').fill('Selection fixture');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: 'Rename project' })
    ).toContainText('Selection fixture');
    await page.getByLabel('Import project backup').setInputFiles({
      name: 'two-rims.openzcad',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'openzcad-project',
          version: 1,
          document: fixture.document,
          files: []
        })
      )
    });
    await expect(
      page.getByRole('button', { name: 'Rename project' })
    ).toContainText('Two rim fillets');
    const canvas = page.locator('.viewer-host canvas');
    const inspector = page.getByRole('region', { name: 'Feature inspector' });
    // A pick opens no card: History marks the row that owns it, and that
    // row opens the owner's editor.
    const openOwner = async (row: number) => {
      await expect(inspector).toHaveCount(0);
      await revealModelPanel(page, 'History');
      const owner = page.locator('.feature-row').nth(row);
      await expect(owner).toHaveClass(/selected/);
      await owner.locator('.feature-row-main').click();
      await revealModelPanel(page, 'History');
    };
    await expect
      .poll(async () => (await blend(canvas, 3))?.blendRadius, {
        timeout: 30_000
      })
      .toBe(3);
    await setSelectionFilter(page, filter);
    const topOwner = (await blend(canvas, 3))?.producingFeatureId;
    const bottomOwner = (await blend(canvas, 4))?.producingFeatureId;
    expect(topOwner).toBeTruthy();
    expect(bottomOwner).toBeTruthy();
    expect(topOwner).not.toBe(bottomOwner);

    await expect
      .poll(() => planarFace(canvas, { x: 0, y: 0, z: 1 }, false))
      .toMatchObject({
        hasReference: true,
        lineageName: 'modifier.cylinder.face.cap.end'
      });
    await planarFace(canvas, { x: 0, y: 0, z: 1 });
    await openOwner(0);
    await expect(inspector.getByLabel('Radius', { exact: true })).toHaveValue(
      '46'
    );
    await expect(inspector.getByLabel('Height', { exact: true })).toHaveValue(
      '33'
    );
    await expect(page.locator('.feature-row').first()).toHaveClass(/selected/);
    await inspector.getByLabel('Radius', { exact: true }).fill('48');
    await inspector.getByRole('button', { name: /^Apply/ }).click();
    await expect(page.getByRole('contentinfo')).toContainText(
      'Edited Cylinder.'
    );
    await expect
      .poll(async () => (await blend(canvas, 3))?.producingFeatureId, {
        timeout: 30_000
      })
      .toBe(topOwner);
    expect((await blend(canvas, 4))?.producingFeatureId).toBe(bottomOwner);

    // U09 phase 7: a fillet's owner row re-arms it in place, its radius on
    // the chip; Done patches it.
    const editBar = page.getByRole('group', { name: /^Edit .* command$/ });
    const radiusChip = page.getByTestId('command-handle-radius');
    async function editRadius(value: string) {
      await enterCommandValue(page, 'radius', value);
      const done = editBar.getByRole('button', { name: /Done/ });
      await expect(done).toBeEnabled({ timeout: 30_000 });
      await done.click();
      await expect(editBar).toHaveCount(0);
    }

    async function clickBlend(
      radius: number,
      button: 'left' | 'right' = 'left'
    ) {
      const point = await blend(canvas, radius, true);
      expect(point?.x).toBeDefined();
      const bounds = await canvas.boundingBox();
      await page.mouse.click(bounds!.x + point!.x!, bounds!.y + point!.y!, {
        button
      });
    }
    await clickBlend(3);
    if (filter === 'Face')
      await expect(canvas).toHaveAttribute('data-e2e-selected-face', /.+/);
    await openOwner(1);
    await expect(radiusChip).toHaveText('Radius 3 mm');
    await expect(page.locator('.feature-row').nth(1)).toHaveClass(/selected/);
    await page.screenshot({
      path: `/tmp/openzcad-selection-top-${filter}.png`
    });
    await editRadius('2');
    await expect
      .poll(async () => (await blend(canvas, 2))?.producingFeatureId, {
        timeout: 30_000
      })
      .toBe(topOwner);
    expect((await blend(canvas, 4))?.producingFeatureId).toBe(bottomOwner);
    await clickBlend(4);
    await openOwner(2);
    await expect(radiusChip).toHaveText('Radius 4 mm');
    await expect(page.locator('.feature-row').nth(2)).toHaveClass(/selected/);
    await editRadius('5');
    await expect
      .poll(async () => (await blend(canvas, 5))?.producingFeatureId, {
        timeout: 30_000
      })
      .toBe(bottomOwner);
    expect((await blend(canvas, 2))?.producingFeatureId).toBe(topOwner);
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect
      .poll(async () => (await blend(canvas, 4))?.producingFeatureId)
      .toBe(bottomOwner);
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    await expect
      .poll(async () => (await blend(canvas, 5))?.producingFeatureId)
      .toBe(bottomOwner);
    await clickBlend(2);
    await openOwner(1);
    await expect(radiusChip).toHaveText('Radius 2 mm');
    await page.screenshot({ path: '/tmp/openzcad-selection-top-fillet.png' });
    // The armed edit owns the model's clicks and shows its preview: leave it
    // before aiming at the other blend.
    await page.keyboard.press('Escape');
    await expect(editBar).toHaveCount(0);
    await clickBlend(5, 'right');
    // The blend's menu names its owner both ways: Delete removes the step,
    // as the Del key does with this pick (#1611); Edit re-arms it.
    await expect(
      page.getByRole('menuitem', { name: /^Delete Fillet edges/ })
    ).toHaveCount(1);
    await page.getByRole('menuitem', { name: /Edit Fillet edges/ }).click();
    await expect(radiusChip).toHaveText('Radius 5 mm');
    // The armed edit has no card; its pinned row's menu deletes it.
    await deleteFeatureFromHistory(
      page,
      page.locator('.feature-row.selected')
    );
    await expect(page.locator('.feature-row')).toHaveCount(2);
    await expect
      .poll(async () => (await blend(canvas, 2))?.producingFeatureId)
      .toBe(topOwner);
    expect(await blend(canvas, 5)).toBeNull();
    expect(errors).toEqual([]);
  });
}
