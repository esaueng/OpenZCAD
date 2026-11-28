import type { Page } from '@playwright/test';
import {
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  importMeshBody,
  setConfigurationCell
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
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

/**
 * A plate and a mesh reference in two configurations: Small (active) shows
 * the reference alone, Large shows the plate beside it.
 */
function scanConfigurations(scanInSmall = true) {
  let document = addPrimitiveFeature(
    createProjectDocument('Scan rows', toUserId('user_e2e')),
    {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 4 }
    }
  );
  const [plate] = document.bodyOrder;
  document = importMeshBody(document, {
    name: 'Scan',
    artifactId: 'artifact_scan_rows',
    sourceName: 'scan.stl',
    ...coincidentBoxSoup()
  }).document;
  document = createConfigurations(document, { rowId: 'small', name: 'Small' });
  document = addConfigurationRow(document, { rowId: 'large', name: 'Large' });
  document = addConfigurationColumn(document, {
    column: { kind: 'body', bodyId: plate! }
  });
  for (const [rowId, value] of [
    ['small', false],
    ['large', true]
  ] as const)
    document = setConfigurationCell(document, {
      rowId,
      column: { kind: 'body', bodyId: plate! },
      value
    });
  if (!scanInSmall) {
    const scan = document.bodyOrder.at(-1)!;
    document = addConfigurationColumn(document, {
      column: { kind: 'body', bodyId: scan }
    });
    for (const [rowId, value] of [
      ['small', false],
      ['large', true]
    ] as const)
      document = setConfigurationCell(document, {
        rowId,
        column: { kind: 'body', bodyId: scan },
        value
      });
  }
  return document;
}

/** Opens `document` as a new project and waits for its build. */
async function openScanRows(page: Page, document: ProjectDocument) {
  await stubApi(page);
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
  await page.setViewportSize({ width: 1440, height: 1000 });
  await createProject(page, document.name);
  await expect(
    page
      .getByRole('group', { name: 'Workspace status' })
      .getByLabel(/ · \d+ features? · \d+ bod(y|ies)\. Sync /)
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole('radio', { name: 'Use Small' })).toBeChecked();
}

/**
 * #2097, #2102 with configurations: each STEP and IGES control reads the
 * row its export writes. The active row's selector STEP is off for a
 * reference alone; another row's STEP counts and names what that row's
 * file holds; View's row decides the File menu and the palette.
 */
test(
  'STEP and IGES of a configuration row read that row, not the active one',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openScanRows(page, scanConfigurations());

    const only =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    const note =
      'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
    // Small shows the reference alone: its STEP is off, saying why.
    const smallStep = page
      .getByLabel('Export Small')
      .locator('option[value="step"]');
    await expect(smallStep).toBeDisabled();
    await expect(smallStep).toHaveAttribute('title', only);
    await expect(
      page.getByLabel('Export Large').locator('option[value="step"]')
    ).toBeEnabled();

    // Large's STEP writes its plate, counted and named as Large's file,
    // while the active row has no exact body at all.
    const large = await download(page, async () => {
      await page.getByLabel('Export Large').selectOption('step');
    });
    const solids = await reimportSolids('step', Uint8Array.from(large));
    expect(solids.bodyCount).toBe(1);
    await expect(page.getByRole('contentinfo')).toContainText(
      /Exported configuration Large to .*Large.*\.step\. Mesh reference “Scan” is left out of STEP and IGES/
    );
    await expect(
      page.getByText('1 body; 1 mesh reference not exported')
    ).toBeVisible();

    // View shows Large: the File menu's STEP and IGES and the palette are
    // Large's, on and naming the reference.
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'View', exact: true })
      .click();
    await page
      .locator('.view-mode-rail-configuration select')
      .selectOption('large');
    const menu = page.locator('details.file-menu');
    const step = menu.getByRole('button', { name: /^Export STEP/ });
    const iges = menu.getByRole('button', { name: 'Export IGES' });
    await expect
      .poll(async () => {
        if ((await menu.getAttribute('open')) === null)
          await menu.locator('summary').click();
        return step.getAttribute('title');
      })
      .toContain(note);
    await expect(step).toBeEnabled();
    await expect(iges).toBeEnabled();
    const igesFile = await download(page, () => iges.click());
    expect(
      (await reimportSolids('iges', Uint8Array.from(igesFile))).bodyCount
    ).toBe(1);
    await expect(page.getByRole('contentinfo')).toContainText(
      /Exported 1 body to .*Large.*\.igs\. Mesh reference “Scan” is left out of STEP and IGES/
    );
    expect(errors).toEqual([]);
  }
);

/**
 * F06: the File menu gates STEP and IGES by the row View shows. Small
 * (active) hides every body, so its own export has nothing; View on Large
 * still exports Large's plate.
 */
test("File STEP and IGES follow View's row when the active row shows no body", async ({
  page
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await openScanRows(page, scanConfigurations(false));
  const menu = page.locator('details.file-menu');
  const step = menu.getByRole('button', { name: /^Export STEP/ });
  const iges = menu.getByRole('button', { name: 'Export IGES' });
  await menu.locator('summary').click();
  await expect(step).toBeDisabled();
  await expect(iges).toBeDisabled();
  await page.keyboard.press('Escape');

  await page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: 'View', exact: true })
    .click();
  await page
    .locator('.view-mode-rail-configuration select')
    .selectOption('large');
  await expect
    .poll(async () => {
      if ((await menu.getAttribute('open')) === null)
        await menu.locator('summary').click();
      return step.isEnabled();
    })
    .toBe(true);
  await expect(iges).toBeEnabled();
  // The mesh export still reads the active row, which shows nothing.
  await expect(
    menu.getByRole('button', { name: /^Export mesh/ })
  ).toBeDisabled();
  const file = await download(page, () => step.click());
  expect((await reimportSolids('step', Uint8Array.from(file))).bodyCount).toBe(
    1
  );
  expect(errors).toEqual([]);
});
