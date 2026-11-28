import type { Page } from '@playwright/test';
import { writeAsciiStl } from '@openzcad/io-stl';
import { coincidentBoxSoup } from '../support/mesh-import-fixtures';
import { reimportSolids } from '../support/exchange-harness';
import {
  test,
  expect,
  stubApi,
  seedUnitlessImportUnits,
  createProject,
  createPrimitiveInPlace,
  expectBodyCount
} from './openzcad-fixtures';

async function download(page: Page, click: () => Promise<void>) {
  const pending = page.waitForEvent('download');
  await click();
  const file = await pending;
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream()) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/**
 * #2097: a project of mesh references alone has STEP and IGES off in the
 * File menu, saying why and pointing to the mesh export, which stays on.
 * #2102: with an exact solid beside the reference, STEP writes the solid
 * and names the reference it leaves out.
 */
test(
  'STEP and IGES leave mesh references out, and are off for references alone',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    await seedUnitlessImportUnits(page);
    await page.route('**/api/session', (route) =>
      route.fulfill({ json: null })
    );
    await createProject(page, 'Mesh reference scope');
    await page.getByLabel(/^Import STEP or /).setInputFiles({
      name: 'scan.stl',
      mimeType: 'model/stl',
      buffer: Buffer.from(
        writeAsciiStl('scan', [{ name: 'scan', ...coincidentBoxSoup() }])
      )
    });
    await expectBodyCount(page, 1);

    const menu = page.locator('details.file-menu');
    const openMenu = async () => {
      if ((await menu.getAttribute('open')) === null)
        await menu.locator('summary').click();
    };
    await openMenu();
    const step = menu.getByRole('button', { name: /^Export STEP/ });
    const iges = menu.getByRole('button', { name: 'Export IGES' });
    for (const button of [step, iges]) {
      await expect(button).toBeDisabled();
      await expect(button).toHaveAttribute(
        'title',
        /^STEP and IGES need an exact solid, and “.+” is a mesh reference\. Export it as STL from Export mesh… instead\.$/
      );
    }
    await expect(
      menu.getByRole('button', { name: /^Export mesh/ })
    ).toBeEnabled();
    await page.keyboard.press('Escape');

    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 2);
    // Clear the new box's selection, so the scope is every body.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await openMenu();
    await expect(step).toBeEnabled();
    await expect(step).toContainText(
      'exact bodies (1, 1 mesh reference left out)'
    );
    await expect(step).toHaveAttribute(
      'title',
      /Mesh reference “.+” is left out of STEP and IGES: it has no exact solid\./
    );
    await expect(iges).toBeEnabled();
    const bytes = await download(page, () => step.click());
    const solids = await reimportSolids('step', Uint8Array.from(bytes));
    // The box alone: the reference would be a second body.
    expect(solids.bodyCount).toBe(1);
    expect(solids.watertight).toBe(true);
    await expect(page.getByRole('contentinfo')).toContainText(
      /Exported 1 body to .+\.step\. Mesh reference “.+” is left out of STEP and IGES/
    );
    expect(errors).toEqual([]);
  }
);
