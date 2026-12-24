import type { Page } from '@playwright/test';
import {
  addAssemblyComponents,
  addConfigurationColumn,
  addConfigurationRow,
  addPrimitiveFeature,
  createConfigurations,
  createProjectDocument,
  findBodyNode,
  importMeshBody,
  listParameters,
  setConfigurationCell,
  setParameter,
  updateAssemblyComponent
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
async function openScanRows(
  page: Page,
  document: ProjectDocument,
  /** The configuration row in use, or null for a project without rows. */
  activeRow: string | null = 'Small'
) {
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
  if (activeRow === null) return;
  await expect(
    page.getByRole('radio', { name: `Use ${activeRow}` })
  ).toBeChecked();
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
    // Small shows the reference alone: opened, its STEP reads the kernel's
    // plan and is off, saying why.
    const smallStep = page
      .getByLabel('Export Small')
      .locator('option[value="step"]');
    await page.getByLabel('Export Small').focus();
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
  await expect(step).toHaveAttribute('title', 'Show a body before exporting.');
  await page.keyboard.press('Escape');
  // The active row's own export selector gates STEP as File does; Large's,
  // which shows its plate, stays on.
  const smallStep = page
    .getByLabel('Export Small')
    .locator('option[value="step"]');
  await expect(smallStep).toBeDisabled();
  await expect(smallStep).toHaveAttribute(
    'title',
    'Show a body before exporting.'
  );
  await expect(
    page.getByLabel('Export Large').locator('option[value="step"]')
  ).toBeEnabled();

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

/**
 * #2942: View switches from Large (plate and scan, STEP on) to Small (the
 * scan alone). The switch closes the File menu; opened again, its STEP and
 * IGES say Checking… until Small's plan is read, then its refusal. The
 * browser shows the menu open a task before its `toggle`, and STEP showed
 * on ("Export all bodies as STEP") for that frame.
 */
test(
  'File STEP is never on while the mesh-only row View switched to is read',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openScanRows(page, scanConfigurations());
    await page.getByRole('radio', { name: 'Use Large' }).click();
    await expect(page.getByRole('radio', { name: 'Use Large' })).toBeChecked();
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'View', exact: true })
      .click();
    const menu = page.locator('details.file-menu');
    const step = menu.getByRole('button', { name: /^Export STEP/ });
    await menu.locator('summary').click();
    await expect(step).toHaveAttribute('title', /left out of STEP and IGES/);
    await expect(step).not.toHaveAttribute('aria-disabled', 'true');

    // Moving to View's configuration closes the menu; switch to Small.
    const rows = page.locator('.view-mode-rail-configuration select');
    await rows.focus();
    await expect(menu).not.toHaveAttribute('open');
    await rows.selectOption('small');

    // Every state STEP and IGES pass through, from the press that opens
    // the menu until Small's plan is read.
    await menu.evaluate((details: HTMLDetailsElement) => {
      const seen: string[] = [];
      (window as unknown as { __exactSeen: string[] }).__exactSeen = seen;
      const record = () => {
        if (!details.open) return;
        for (const button of details.querySelectorAll('button'))
          if (
            /^Export (STEP|IGES)/.test(button.textContent ?? '') ||
            button.getAttribute('aria-label') === 'Export IGES'
          )
            seen.push(
              button.getAttribute('aria-disabled') === 'true'
                ? `off: ${button.getAttribute('title')}`
                : `on: ${button.getAttribute('title')}`
            );
      };
      new MutationObserver(record).observe(details, {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true
      });
    });
    await menu.locator('summary').click();
    const only =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    await expect(step).toHaveAttribute('title', only);
    const seen = await page.evaluate(
      () => (window as unknown as { __exactSeen: string[] }).__exactSeen
    );
    expect(seen.length).toBeGreaterThan(0);
    expect([...new Set(seen)]).toEqual([`off: Checking…`, `off: ${only}`]);
    expect(errors).toEqual([]);
  }
);

/**
 * F06: STEP and IGES read every row an assembly part pins, in any
 * workspace, as the exporter does. Narrow (active) shows the block and
 * suppresses the scan; the scan's part shows Wide (a mesh reference there),
 * the block's part shows Tall, which hides it. Assemble draws the scan
 * alone, so STEP and IGES are off there and in Build alike.
 */
test(
  'STEP and IGES read every pinned row, in Assemble and in Build',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let document = addPrimitiveFeature(
      createProjectDocument('Pinned rows', toUserId('user_e2e')),
      {
        name: 'Block',
        bodyName: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 4 }
      }
    );
    const [block] = document.bodyOrder;
    const imported = importMeshBody(document, {
      name: 'Scan',
      artifactId: 'artifact_pinned_rows',
      sourceName: 'scan.stl',
      ...coincidentBoxSoup()
    });
    document = imported.document;
    const suppressed = {
      kind: 'suppression',
      featureId: findBodyNode(document, imported.bodyId)!.featureId
    } as const;
    const blockShown = { kind: 'body', bodyId: block! } as const;
    document = createConfigurations(document, {
      rowId: 'narrow',
      name: 'Narrow'
    });
    for (const column of [suppressed, blockShown])
      document = addConfigurationColumn(document, { column });
    document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
    document = addConfigurationRow(document, { rowId: 'tall', name: 'Tall' });
    for (const [rowId, column, value] of [
      ['narrow', suppressed, true],
      ['wide', suppressed, false],
      ['tall', blockShown, false]
    ] as const)
      document = setConfigurationCell(document, { rowId, column, value });
    document = addAssemblyComponents(document, {
      components: [
        {
          componentId: 'c_block',
          name: 'Block',
          bodyId: block!,
          grounded: true
        },
        {
          componentId: 'c_scan',
          name: 'Scan',
          bodyId: imported.bodyId,
          grounded: true
        }
      ]
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_scan',
      configurationId: 'wide'
    });
    document = updateAssemblyComponent(document, {
      componentId: 'c_block',
      configurationId: 'tall'
    });
    await openScanRows(page, document, 'Narrow');

    const only =
      'STEP and IGES need an exact solid, and “Scan” is a mesh reference. Export it as STL from Export mesh… instead.';
    const menu = page.locator('details.file-menu');
    const step = menu.getByRole('button', { name: /^Export STEP/ });
    const iges = menu.getByRole('button', { name: 'Export IGES' });
    const workspace = (name: string) =>
      page
        .getByRole('group', { name: 'Workspace mode' })
        .getByRole('button', { name, exact: true })
        .click();
    const downloads: unknown[] = [];
    page.on('download', (file) => downloads.push(file));
    for (const mode of ['Assemble', 'Build']) {
      await workspace(mode);
      await expect
        .poll(async () => {
          if ((await menu.getAttribute('open')) === null)
            await menu.locator('summary').click();
          return step.getAttribute('title');
        })
        .toBe(only);
      await expect(step).toBeDisabled();
      await expect(iges).toBeDisabled();
      await page.keyboard.press('Escape');
      // #2421: the palette's Export IGES is off with File's refusal, and
      // picking it writes nothing.
      const row = await paletteIges(page);
      await expect(row).toHaveAttribute('aria-disabled', 'true');
      await expect(row).toHaveAttribute('title', only);
      // Enter on the highlighted row: a click waits for it to turn on.
      await expect(row).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Enter');
      // Not run at all: the palette stays open on the same row, so the
      // exporter's own refusal is never what keeps the file from writing.
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute('aria-selected', 'true');
      await expect(row).toHaveAttribute('aria-disabled', 'true');
      await page.keyboard.press('Escape');
      expect(downloads).toEqual([]);
    }
    expect(errors).toEqual([]);
  }
);

/** The command palette's Export IGES row, searched for by its format. */
async function paletteIges(page: Page) {
  await page
    .getByRole('combobox', { name: 'Search commands' })
    .fill('Export IGES');
  const row = page
    .getByRole('listbox', { name: 'Commands' })
    .getByRole('option', { name: /^Export IGES/ });
  await expect(row).toHaveCount(1);
  return row;
}

/**
 * #2421: Assemble's command palette offers Export IGES as File does: on
 * once an exact part is in scope, naming the mesh reference it leaves out,
 * and run through File's IGES export.
 */
test(
  'the palette offers Export IGES in Assemble, gated and run as File’s',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let document = addPrimitiveFeature(
      createProjectDocument('Palette IGES', toUserId('user_e2e')),
      {
        name: 'Block',
        bodyName: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 4 }
      }
    );
    const [block] = document.bodyOrder;
    const imported = importMeshBody(document, {
      name: 'Scan',
      artifactId: 'artifact_palette_iges',
      sourceName: 'scan.stl',
      ...coincidentBoxSoup()
    });
    document = addAssemblyComponents(imported.document, {
      components: [
        {
          componentId: 'c_block',
          name: 'Block',
          bodyId: block!,
          grounded: true
        },
        {
          componentId: 'c_scan',
          name: 'Scan',
          bodyId: imported.bodyId,
          grounded: true
        }
      ]
    });
    await openScanRows(page, document, null);
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'Assemble', exact: true })
      .click();

    const note =
      'Mesh reference “Scan” is left out of STEP and IGES: it has no exact solid. Export it as STL from Export mesh… instead.';
    const menu = page.locator('details.file-menu');
    const iges = menu.getByRole('button', { name: 'Export IGES' });
    await expect
      .poll(async () => {
        if ((await menu.getAttribute('open')) === null)
          await menu.locator('summary').click();
        return iges.getAttribute('title');
      })
      .toContain(note);
    await expect(iges).toBeEnabled();
    await page.keyboard.press('Escape');

    const row = await paletteIges(page);
    await expect(row).not.toHaveAttribute('aria-disabled', 'true');
    await expect(row).toHaveAttribute('title', note);
    const file = await download(page, () => row.click());
    expect(
      (await reimportSolids('iges', Uint8Array.from(file))).bodyCount
    ).toBe(1);
    await expect(page.getByRole('contentinfo')).toContainText(
      /Exported 1 body to .+\.igs\. Mesh reference “Scan” is left out of STEP and IGES/
    );
    expect(errors).toEqual([]);
  }
);

/**
 * #2097, #2102, #2464: the kernel's plan decides, and the exporter follows
 * it. Narrow (active) has a valid box, pinned to Wide, whose width names a
 * parameter that does not exist. A part pinned to a row that fails refuses
 * File's STEP and IGES, naming the part, the row and the error, rather than
 * writing Narrow's box in its place (P2 used to); Wide's own export is
 * refused with its error. #2463: the refusal is said beside STEP and IGES,
 * which stay on so a click can offer to export using the active row; that
 * offer is never taken without the user's choice.
 */
test('STEP of a part pinned to a failing row is refused, naming the part, the row and its error', async ({
  page
}) => {
  test.setTimeout(150_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let document = setParameter(
    createProjectDocument('Failing pin', toUserId('user_e2e')),
    { name: 'width', expression: '20' }
  );
  document = addPrimitiveFeature(document, {
    name: 'Box',
    bodyName: 'Box',
    primitiveKind: 'box',
    dimensions: { width: 'width', height: 10, depth: 4 }
  });
  const [box] = document.bodyOrder;
  const width = {
    kind: 'parameter',
    parameterId: listParameters(document)[0]!.parameterId
  } as const;
  document = createConfigurations(document, {
    rowId: 'narrow',
    name: 'Narrow'
  });
  document = addConfigurationColumn(document, { column: width });
  document = addConfigurationRow(document, { rowId: 'wide', name: 'Wide' });
  document = setConfigurationCell(document, {
    rowId: 'wide',
    column: width,
    value: 'nosuch * 2'
  });
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_box', name: 'Box', bodyId: box!, grounded: true }
    ]
  });
  document = updateAssemblyComponent(document, {
    componentId: 'c_box',
    configurationId: 'wide'
  });
  await openScanRows(page, document, 'Narrow');

  const refusal =
    'Configuration "Wide": Parameter "width": Unknown identifier "nosuch" in expression.';
  const menu = page.locator('details.file-menu');
  const step = menu.getByRole('button', { name: /^Export STEP/ });
  const iges = menu.getByRole('button', { name: 'Export IGES' });
  await menu.locator('summary').click();
  const said = `Export refused: Box is shown in configuration “Wide”, which cannot be built: ${refusal}`;
  await expect
    .poll(() => step.getAttribute('title'))
    .toContain(
      `${said} Export to choose whether to use the active configuration for them.`
    );
  await expect(iges).toBeEnabled();
  // The click is refused, naming the part, and writes nothing unless the
  // user chooses to export it using Narrow.
  const downloads: unknown[] = [];
  page.on('download', (file) => downloads.push(file));
  await step.click();
  const offer = page.getByRole('dialog', { name: 'STEP export refused' });
  // The dialog says why as the configuration table does.
  await expect(offer.locator('#row-override-refusal')).toHaveText(
    `Export refused: Box is shown in configuration “Wide”, which cannot be built: its values can't be applied — Parameter "width": Unknown identifier "nosuch" in expression.`
  );
  await expect(offer.getByRole('checkbox')).not.toBeChecked();
  await offer.getByRole('button', { name: 'Cancel' }).click();
  expect(downloads).toEqual([]);

  // Wide's own export applies Wide, which fails: refused with its error.
  const wide = page.getByLabel('Export Wide');
  await wide.focus();
  const wideStep = wide.locator('option[value="step"]');
  await expect(wideStep).toBeDisabled();
  await expect(wideStep).toHaveAttribute('title', refusal);
  expect(errors).toEqual([]);
});

/**
 * Preview P2: on a phone, Project › Export's STEP and IGES rows wrap their
 * reason inside the row. Kept to one line, the omission note and the
 * mesh-only refusal set the sheet's width once "Checking…" resolved: the
 * STEP row grew from 374 to 996 px, and the text ran offscreen or was cut
 * short.
 */
test.describe('the compact project sheet at 390 px', () => {
  test.use({ hasTouch: true, isMobile: true });

  function scanProject(name: string, withBox: boolean) {
    let document = createProjectDocument(name, toUserId('user_e2e'));
    if (withBox)
      document = addPrimitiveFeature(document, {
        name: 'Plate',
        bodyName: 'Plate',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 4 }
      });
    return importMeshBody(document, {
      name: 'Scan of the left-hand mounting bracket',
      artifactId: 'artifact_compact_scan',
      sourceName: 'scan.stl',
      ...coincidentBoxSoup()
    }).document;
  }

  for (const { withBox, reason } of [
    {
      withBox: false,
      reason:
        /^STEP and IGES need an exact solid, and “.+” is a mesh reference\. Export it as STL from Export mesh… instead\.$/
    },
    {
      withBox: true,
      reason:
        /^Mesh reference “.+” is left out of STEP and IGES: it has no exact solid\. Export it as STL from Export mesh… instead\.$/
    }
  ])
    test(`keeps STEP and IGES rows on screen with ${withBox ? 'the omission note' : 'the mesh-only refusal'} wrapped`, async ({
      page
    }) => {
      test.setTimeout(120_000);
      const document = scanProject(
        withBox ? 'Bracket and scan' : 'Bracket scan',
        withBox
      );
      await page.setViewportSize({ width: 390, height: 844 });
      await page.addInitScript(() =>
        localStorage.setItem('openzcad.layout:v1', 'compact')
      );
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
      await page.goto('/');
      // The stubbed create names the project after its document.
      await page
        .locator('.compact-library-head')
        .getByRole('button', { name: 'New project' })
        .tap();
      await expect(
        page.locator('.app-shell[data-shell="compact"]')
      ).toBeVisible({ timeout: 60_000 });
      await expect(page.locator('.viewer-host canvas')).toBeVisible({
        timeout: 60_000
      });
      await page
        .locator('.compact-header')
        .getByRole('button', { name: document.name, exact: true })
        .tap();
      const sheet = page.locator('.compact-sheet');
      await expect(
        sheet.getByRole('heading', { name: 'Project & file' })
      ).toBeVisible();
      const rows = ['file-export-step', 'file-export-iges'].map((id) =>
        sheet.locator(`[data-sheet-row="${id}"]`)
      );
      if (withBox) {
        for (const row of rows)
          await expect(row.locator('.compact-menu-detail')).toHaveText(reason, {
            timeout: 60_000
          });
      } else {
        // A refusal both rows share is said once, over them, and still
        // describes each row (4 Dec 2026 phone review).
        const shared = sheet.locator('.compact-menu-shared-reason');
        await expect(shared).toHaveText(reason, { timeout: 60_000 });
        await expect(shared).toHaveCount(1);
        for (const row of rows) {
          await expect(row.locator('.compact-menu-detail')).toHaveCount(0);
          await expect(row).toHaveAccessibleDescription(reason);
        }
        const box = (await shared.boundingBox())!;
        expect(box.x, 'shared reason left edge').toBeGreaterThanOrEqual(0);
        expect(
          box.x + box.width,
          'shared reason right edge'
        ).toBeLessThanOrEqual(390);
      }
      await rows[0]!.scrollIntoViewIfNeeded();
      const widths = await sheet
        .locator('.compact-menu-row')
        .evaluateAll((elements) =>
          elements.map((element) => {
            const box = element.getBoundingClientRect();
            const detail = element.querySelector('.compact-menu-detail');
            return {
              row: element.getAttribute('data-sheet-row'),
              left: Math.round(box.left),
              right: Math.round(box.right),
              // A detail cut short scrolls past its own box.
              cut: detail
                ? detail.scrollWidth > detail.clientWidth + 1 ||
                  detail.scrollHeight > detail.clientHeight + 1
                : false
            };
          })
        );
      expect(widths.length).toBeGreaterThan(2);
      for (const entry of widths) {
        expect(entry.left, `${entry.row} left edge`).toBeGreaterThanOrEqual(0);
        expect(entry.right, `${entry.row} right edge`).toBeLessThanOrEqual(390);
        expect(entry.cut, `${entry.row} detail cut short`).toBe(false);
      }
      // The page never scrolls sideways.
      expect(
        await page.evaluate(
          () => window.document.documentElement.scrollWidth <= window.innerWidth
        )
      ).toBe(true);
    });
});
