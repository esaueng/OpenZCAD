import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { importedDetail } from '../fixtures/imported-detail';
import {
  clickWorldPoint,
  expect,
  expectBodyCount,
  revealModelPanel,
  setSelectionFilter,
  stubAnonymousApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

async function openStep(page: Page, step: string) {
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('STEP removal');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel(/^Import STEP or /).setInputFiles({
    name: 'detail.step',
    mimeType: 'model/step',
    buffer: Buffer.from(step)
  });
  await expect(
    page
      .getByRole('group', { name: 'Workspace status' })
      .getByLabel(/ · \d+ features? · 1 body\. Sync /)
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('contentinfo')).not.toContainText(
    /Preparing model|Loading exact Remus kernel|Rebuilding|Starting geometry worker/,
    { timeout: 30_000 }
  );
  await revealModelPanel(page, 'History');
  await setSelectionFilter(page, 'Face');
}

test.describe('picked imported STEP deletion', { tag: '@ci-smoke' }, () => {
  for (const kind of ['hole', 'chamfer', 'fillet'] as const) {
    test(`Delete heals an imported ${kind} and preserves Undo, Redo and reload`, async ({
      page
    }, testInfo) => {
      test.setTimeout(120_000);
      const adapter = await createExactKernelAdapter();
      try {
        const fixture = await importedDetail(adapter, kind);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(error.message));
        await openStep(page, fixture.step);
        const canvas = page.locator('.viewer-host canvas');
        await expect
          .poll(
            () =>
              canvas.evaluate(
                (element, detail) =>
                  new Promise<boolean>((resolve) => {
                    element.dispatchEvent(
                      new CustomEvent(detail.event, {
                        detail: {
                          ...detail.target,
                          resolve: (face: unknown) => resolve(face !== null)
                        }
                      })
                    );
                  }),
                kind === 'fillet'
                  ? {
                      event: 'openzcad:e2e-select-blend',
                      target: { select: true }
                    }
                  : kind === 'hole'
                    ? {
                        event: 'openzcad:e2e-select-cylinder',
                        target: { surface: 'wall', radius: 3 }
                      }
                    : {
                        event: 'openzcad:e2e-select-planar-face',
                        target: { normal: fixture.face.geometry!.normal }
                      }
              ),
            { timeout: 30_000 }
          )
          .toBe(true);
        await expect(
          page.getByRole('region', { name: /operation$/ })
        ).toBeVisible();
        await page.screenshot({
          path: testInfo.outputPath(`${kind}-selected.png`)
        });
        await page.keyboard.press(kind === 'chamfer' ? 'Backspace' : 'Delete');
        await expect(page.locator('.toast')).toContainText(
          'Removed the selected imported'
        );
        await expect(
          page.getByRole('heading', { name: 'History 2', exact: true })
        ).toBeVisible();
        await expectBodyCount(page, 1);
        await expect(page.locator('.feature-row').first()).not.toHaveClass(
          /failed/
        );
        await page.screenshot({
          path: testInfo.outputPath(`${kind}-removed.png`)
        });
        // Measure the actual UI download, independently of the visible toast.
        await page.locator('details.file-menu > summary').click();
        const download = page.waitForEvent('download');
        await page
          .getByRole('button', { name: 'Export STEP all bodies', exact: true })
          .click();
        const file = await download;
        const path = testInfo.outputPath(`${kind}-removed.step`);
        await file.saveAs(path);
        const exported = await adapter.inspectStep(
          await readFile(path, 'utf8')
        );
        expect(exported.valid).toBe(true);
        expect(exported.solid).toBe(true);
        expect(exported.volume).toBeCloseTo(12960, 5);
        await page.keyboard.press('ControlOrMeta+z');
        await expect(
          page.getByRole('heading', { name: 'History 1', exact: true })
        ).toBeVisible();
        await page.keyboard.press('ControlOrMeta+Shift+z');
        await expect(
          page.getByRole('heading', { name: 'History 2', exact: true })
        ).toBeVisible();
        await page.keyboard.press('ControlOrMeta+s');
        await expect(
          page.getByRole('group', { name: 'Workspace status' })
        ).not.toContainText('Saving');
        await page.reload();
        await expectBodyCount(page, 1);
        await revealModelPanel(page, 'History');
        await expect(
          page.getByRole('heading', { name: 'History 2', exact: true })
        ).toBeVisible();
        expect(errors).toEqual([]);
      } finally {
        adapter.dispose();
      }
    });
  }

  test('Delete refuses an unsupported face without removing its STEP import', async ({
    page
  }) => {
    test.setTimeout(120_000);
    const adapter = await createExactKernelAdapter();
    const { step } = await importedDetail(adapter, 'hole');
    adapter.dispose();
    await openStep(page, step);
    const canvas = page.locator('.viewer-host canvas');
    await expect
      .poll(() =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-planar-face', {
                  detail: {
                    normal: { x: 0, y: 0, z: 1 },
                    resolve: (face: unknown) => resolve(face !== null)
                  }
                })
              );
            })
        )
      )
      .toBe(true);
    await expect(
      page.getByRole('region', { name: /operation$/ })
    ).toBeVisible();
    await page.keyboard.press('Delete');
    await expect(page.locator('.toast')).toContainText(
      /Removing|remove|only supports/
    );
    await expect(
      page.getByRole('heading', { name: 'History 1', exact: true })
    ).toBeVisible();
    await expectBodyCount(page, 1);
  });
});

// A fitted band is a B-spline in STEP. Pick the actual surface, without
// using a test selector that assumes a blend was already recognized.
test('the fitted pipe tee fillet can be resized and removed from the face panel', async ({
  page
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() !== 'error') return;
    // stubAnonymousApi intentionally answers the session probe with 401.
    if (
      message.location().url.endsWith('/api/session') &&
      message.text().includes('401 (Unauthorized)')
    )
      return;
    errors.push(message.text());
  });
  const adapter = await createExactKernelAdapter();
  try {
    await openStep(
      page,
      await readFile(
        new URL('../fixtures/step/pipe-tee-10-mm-fillet.step', import.meta.url),
        'utf8'
      )
    );
    await page
      .getByRole('button', {
        name: 'Top front right isometric view',
        exact: true
      })
      .click();
    await page
      .getByRole('button', { name: 'Fit view (F)', exact: true })
      .click();
    await expect(page).toHaveTitle(/OpenZCAD/);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    const panel = page.getByLabel('Feature reading', { exact: true });
    const radius = panel.getByLabel('Radius (mm)');
    const apply = panel.getByRole('button', { name: 'Apply' });
    const selectBand = async () => {
      await waitForStillViewport(page);
      // Midway around the round joining the two outer 15 mm walls.
      await clickWorldPoint(page, [18, 0, 18]);
      await page
        .getByRole('button', { name: 'Selection: Edit face' })
        .click({ timeout: 15_000 });
      await expect(panel).toContainText('Fillet', { timeout: 90_000 });
      await expect(panel).toContainText('2 faces');
      await expect(panel).toContainText('Approximate, within 0.072 mm');
      await expect(radius).toHaveValue('9.988');
      await expect(apply).toBeDisabled();
    };
    const checkExport = async (key: string, expectedVolume: number) => {
      await expectBodyCount(page, 1);
      const menu = page.locator('details.file-menu');
      await menu.locator('summary').click();
      // The edit leaves the tee selected, so the scope can be its name.
      const step = menu.getByRole('button', { name: /^Export STEP/ });
      await expect(step).toBeEnabled({ timeout: 30_000 });
      const download = page.waitForEvent('download', { timeout: 60_000 });
      await step.click();
      const path = testInfo.outputPath(`tee-${key}.step`);
      await (await download).saveAs(path);
      const exported = await adapter.inspectStep(await readFile(path, 'utf8'));
      expect(exported).toMatchObject({ valid: true, solid: true });
      expect(exported.volume).toBeCloseTo(expectedVolume, 3);
    };
    await selectBand();
    await radius.fill('8');
    await expect(apply).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath('tee-edit.png') });
    await apply.click();
    await expect(
      page.getByRole('button', { name: 'Edit fillet radius', exact: true })
    ).toBeVisible({ timeout: 60_000 });
    await checkExport('R8', 34281.381326);
    await page.screenshot({ path: testInfo.outputPath('tee-R8.png') });
    await page.keyboard.press('ControlOrMeta+z');
    await expect(
      page.getByRole('heading', { name: 'History 1', exact: true })
    ).toBeVisible();
    await selectBand();
    await panel.getByRole('button', { name: 'Delete fillet' }).click();
    await expect(
      page
        .getByRole('region', { name: 'History', exact: true })
        .getByRole('button', { name: 'Delete fillet', exact: true })
    ).toBeVisible({ timeout: 60_000 });
    await checkExport('sharp', 33778.350741);
    await page.screenshot({ path: testInfo.outputPath('tee-sharp.png') });
    expect(errors).toEqual([]);
  } finally {
    adapter.dispose();
  }
});
