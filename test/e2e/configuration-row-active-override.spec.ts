import type { Download, Page } from '@playwright/test';
import {
  addAssemblyComponents,
  updateAssemblyComponent
} from '@openzcad/document-core';
import type { ProjectDocument } from '@openzcad/shared';
import { expect, test } from './openzcad-fixtures';
import {
  importProject,
  openDraw,
  rowDrawingsDocument,
  withPinnedSheet
} from './row-drawings-fixtures';

const BUILT = { timeout: 60_000 };

/**
 * #2463 (PR 4): an export refused because a part is pinned to a row that
 * cannot be built offers, never by default, to export once more using the
 * active configuration for exactly that part, and the file records it.
 *
 * PR 3's model: Small is active; Large's gap cannot hold the locked Boss,
 * so Large fails. Here the Boss part is pinned to Large.
 */
function pinnedBossDocument(): ProjectDocument {
  let document = rowDrawingsDocument();
  const boss = document.bodyOrder[0]!;
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'c_boss', name: 'Boss', bodyId: boss, grounded: true }
    ]
  });
  return updateAssemblyComponent(document, {
    componentId: 'c_boss',
    configurationId: 'row_large'
  });
}

async function text(file: Download): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of await file.createReadStream())
    chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('latin1');
}

async function exportStep(page: Page) {
  const menu = page.locator('details.file-menu');
  if ((await menu.getAttribute('open')) === null)
    await menu.locator('summary').click();
  const step = menu.getByRole('button', { name: /^Export STEP/ });
  await expect(step).toBeEnabled(BUILT);
  await step.click();
}

test(
  'STEP refused for a part on a failed row exports the active row only when chosen, and says so in the file',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(240_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importProject(page, pinnedBossDocument());
    const downloads: Download[] = [];
    page.on('download', (file) => downloads.push(file));

    // The click is refused, and the refusal offers the choice, unticked.
    await exportStep(page);
    const dialog = page.getByRole('dialog', { name: 'STEP export refused' });
    await expect(dialog).toBeVisible(BUILT);
    // Said as the configuration table says it, not the solver's words.
    await expect(dialog.locator('#row-override-refusal')).toHaveText(
      "Export refused: Boss is shown in configuration “Large”, which cannot be built: sketch Distance can't be solved — constraints conflict."
    );
    await expect(dialog.getByRole('listitem')).toHaveText([
      'Bosspinned to “Large”, which cannot be built. The file would hold it as in “Small”.'
    ]);
    const choice = dialog.getByRole('checkbox', {
      name: 'Export using the active configuration for Boss (Large)'
    });
    await expect(choice).not.toBeChecked();
    const confirm = dialog.getByRole('button', {
      name: 'Export STEP using “Small”'
    });
    await expect(confirm).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();

    // Cancel keeps the refusal: nothing is written.
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(downloads).toEqual([]);

    // Chosen and confirmed, the file is written once, and records it.
    await exportStep(page);
    await dialog.getByRole('checkbox').check();
    await expect(dialog.getByRole('status')).toContainText(
      'This export only: Boss (Large) is written as in “Small”'
    );
    const pending = page.waitForEvent('download');
    await confirm.click();
    const step = await text(await pending);
    expect(step).toContain(
      'Boss: pinned to configuration "Large", which cannot be built; exported using the active configuration "Small".'
    );
    expect(step).toMatch(/^FILE_DESCRIPTION\(\('OpenZCAD STEP export', 'Configuration substitution: /m);
    await expect(page.getByRole('contentinfo')).toContainText(
      'Exported using the active configuration for Boss (Large), as the file records.',
      BUILT
    );

    // Never remembered: the next export is refused and asks again.
    await exportStep(page);
    await expect(dialog).toBeVisible(BUILT);
    await expect(dialog.getByRole('checkbox')).not.toBeChecked();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    expect(downloads).toHaveLength(1);
    expect(errors).toEqual([]);
  }
);

test('a drawing view on a failed row is drawn from the active row for one export, with the note on the sheet', async ({
  page
}) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 1000 });
  await importProject(
    page,
    await withPinnedSheet(rowDrawingsDocument(), 'row_large')
  );
  const { drawings, canvas, panel } = await openDraw(page, false);
  const front = canvas.locator('[data-view="front"]');
  await expect(front.locator('.drawing-view-label')).toHaveText(
    'Front — Not built',
    BUILT
  );
  const pdf = drawings.getByRole('button', { name: 'Export PDF' });
  await expect(pdf).toBeDisabled();

  // The refusal offers the views, never by default.
  await drawings
    .getByRole('button', { name: 'Export using the active configuration…' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Drawing export refused' });
  await expect(dialog.getByRole('listitem')).toHaveText([
    /^Front viewpinned to “Large”, which cannot be built\./,
    /^Top viewpinned to “Large”, which cannot be built\./,
    /^Left viewpinned to “Large”, which cannot be built\./
  ]);
  await dialog.getByRole('checkbox').check();
  await dialog
    .getByRole('button', { name: 'Draw with “Small” for the next export' })
    .click();

  // The views draw the active row, and the sheet says so on the paper.
  await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
  await expect(canvas).toContainText(
    'Front view: pinned to configuration "Large", which cannot be built;'
  );
  await expect(drawings.getByRole('status').first()).toContainText(
    'The next export draws Front view, Top view, Left view using the active configuration “Small”'
  );
  // The mass readout still weighs Large, which has none: export only.
  await canvas.getByRole('button', { name: 'Front view' }).click();
  await expect(
    panel
      .getByRole('group', { name: 'Mass properties · Large' })
      .getByRole('alert')
  ).toContainText('No mass properties.', BUILT);

  const pending = page.waitForEvent('download');
  await expect(pdf).toBeEnabled(BUILT);
  await pdf.click();
  const file = await text(await pending);
  // The subject is UTF-16 (a name keeps every character): read it back.
  const subject = /\/Subject <FEFF([0-9A-F]*)>/.exec(file)?.[1] ?? '';
  const units: number[] = [];
  for (let at = 0; at < subject.length; at += 4)
    units.push(parseInt(subject.slice(at, at + 4), 16));
  expect(String.fromCharCode(...units)).toMatch(
    /^Configuration substitution: .* Front view: pinned to configuration "Large"/
  );
  expect(file).toContain('(Front view: pinned to configuration');

  // One export: the sheet is refused again afterwards.
  await expect(front.locator('.drawing-view-label')).toHaveText(
    'Front — Not built',
    BUILT
  );
  await expect(pdf).toBeDisabled();
  expect(errors).toEqual([]);
});
