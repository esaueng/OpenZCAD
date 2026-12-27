import type { Download, Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  promptField,
  test,
  expect,
  stubApi,
  selectBodyFromObjects
} from './openzcad-fixtures';

/**
 * D01: a drawing sheet with the four-view starter, view placement, the scale
 * transform, PDF and SVG export, and the model fence — an edited model makes
 * the sheet stale and refuses export until an explicit Update.
 */

async function readDownload(download: Download): Promise<Buffer> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

function inspectorOf(page: Page) {
  return page.getByRole('region', { name: 'Feature inspector' });
}

function mode(page: Page, name: 'View' | 'Build' | 'Draw') {
  return page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name, exact: true });
}

async function viewCentreX(panel: Locator): Promise<number> {
  return Number(await panel.getByLabel('Center X (mm)').inputValue());
}

test(
  'lays out, places, exports and fences a drawing sheet',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Drawing sheet');
    await page.getByRole('button', { name: 'New project' }).click();

    const inspector = inspectorOf(page);
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '30', depth: '20', height: '10' }
    });
    await expect(
      page.locator('.feature-row-main', { hasText: 'Box' })
    ).toBeVisible();

    await mode(page, 'Draw').click();
    const drawings = page.getByRole('region', { name: 'Drawings' });
    await drawings.getByRole('button', { name: 'New drawing sheet' }).click();

    // The starter: front, top, a side view and the isometric, all drawn.
    const canvas = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
    for (const orientation of ['front', 'top', 'left', 'iso'])
      await expect(
        canvas.locator(`[data-view="${orientation}"]:not(.is-placeholder)`)
      ).toHaveCount(1, { timeout: 20_000 });
    await expect(
      canvas.locator('.drawing-strokes.is-visible polyline').first()
    ).toBeAttached();
    await expect(canvas.locator('.drawing-texts')).toContainText(
      'Drawing sheet'
    );
    await expect(canvas.locator('.drawing-texts')).toContainText('First angle');

    // Placement: the front view moves by field and by arrow key, and the top
    // view projected from it keeps its column.
    const panel = drawings.getByRole('complementary', {
      name: 'Drawing properties'
    });
    await canvas.getByRole('button', { name: 'Front view' }).click();
    await panel.getByLabel('Center X (mm)').fill('120');
    await panel.getByLabel('Center X (mm)').press('Enter');
    await expect.poll(() => viewCentreX(panel)).toBe(120);
    await canvas.focus();
    await page.keyboard.press('ArrowRight');
    await expect.poll(() => viewCentreX(panel)).toBe(121);
    await canvas.getByRole('button', { name: 'Top view' }).click();
    await expect.poll(() => viewCentreX(panel)).toBe(121);

    // Scale: 1:2 halves the drawn span through the shared page transform.
    // Escape leaves the view for the sheet's own settings.
    await page.keyboard.press('Escape');
    const frontBox = canvas.locator('[data-view="front"] .drawing-view-hit');
    const scale = panel.getByLabel('Scale');
    const initial = await scale.inputValue();
    // The hit box pads 3 mm each side around the drawn span.
    const span = async () => Number(await frontBox.getAttribute('width')) - 6;
    await scale.selectOption('1:1');
    await expect.poll(span).toBeCloseTo(30, 3);
    await scale.selectOption('1:2');
    await expect.poll(span).toBeCloseTo(15, 3);
    await scale.selectOption(initial);

    // A plain box hides nothing face-on; the isometric hides its far corner
    // once its hidden lines are switched on.
    await canvas.getByRole('button', { name: 'Isometric view' }).click();
    await panel.getByLabel('Hidden lines').check();
    await expect(
      canvas.locator('.drawing-strokes.is-hidden polyline')
    ).toHaveCount(3, {
      timeout: 20_000
    });

    // Export: a vector PDF on A3 and an SVG in millimetres.
    let downloadPromise = page.waitForEvent('download');
    await drawings.getByRole('button', { name: 'Export PDF' }).click();
    let download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Drawing-sheet-Sheet-1.pdf');
    const pdf = (await readDownload(download)).toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(pdf).toContain('/MediaBox [0 0 1190.551 841.89]');
    await expect(page.getByRole('contentinfo')).toContainText(
      'Exported the drawing to Drawing-sheet-Sheet-1.pdf.'
    );
    downloadPromise = page.waitForEvent('download');
    await drawings.getByRole('button', { name: 'Export SVG' }).click();
    download = await downloadPromise;
    const svg = (await readDownload(download)).toString('utf8');
    expect(svg).toContain('width="420mm" height="297mm"');
    expect(svg).toContain(
      '<g class="hidden" fill="none" stroke="#000000" stroke-width="0.25"'
    );
    expect(svg).toContain('stroke-dasharray="3 1.5"');

    // The fence: widen the box in Build, and the sheet goes stale. It keeps
    // the drawing it made of the narrower box, usable and exportable, until
    // the explicit Update.
    await mode(page, 'Build').click();
    await page.locator('.feature-row-main', { hasText: /^Box/ }).click();
    await inspector.getByRole('textbox', { name: 'Width (X)' }).fill('45');
    await inspector.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(page.getByRole('contentinfo')).toContainText('Edited Box');
    await mode(page, 'Draw').click();
    const banner = drawings.getByRole('status');
    await expect(banner).toContainText(
      'The model changed. Update to redraw the views.',
      {
        timeout: 20_000
      }
    );
    await expect(
      drawings.getByRole('button', { name: 'Export PDF' })
    ).toBeEnabled();
    await expect(canvas.locator('.drawing-view.is-placeholder')).toHaveCount(0);
    await expect(drawings.locator('.drawing-banner')).toHaveCount(0);

    await banner.getByRole('button', { name: 'Update' }).click();
    await expect(banner).toHaveCount(0);
    await expect(
      drawings.getByRole('button', { name: 'Export PDF' })
    ).toBeEnabled({
      timeout: 20_000
    });
    await expect(canvas.locator('.drawing-view.is-placeholder')).toHaveCount(0);

    // Undo in the Drawing workspace takes back the sheet's own Update: stale
    // again. The model edit underneath it is Build's and stays.
    await page.keyboard.press('ControlOrMeta+z');
    await expect(banner).toContainText(
      'The model changed. Update to redraw the views.'
    );

    // Reopen: the sheet and its placement come back from the saved document.
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(banner).toHaveCount(0);
    // The redo must reach the device store before the tab goes away.
    await expect(page.locator('.save-state')).toHaveClass(
      /is-(synced|local)\b/
    );
    await page.reload();
    const reopened = page.getByRole('region', { name: 'Drawings' });
    await expect(
      reopened.getByRole('application', { name: 'Sheet Sheet 1' })
    ).toBeVisible({
      timeout: 30_000
    });
    await reopened
      .getByRole('application', { name: 'Sheet Sheet 1' })
      .getByRole('button', { name: 'Front view' })
      .click();
    await expect
      .poll(() =>
        viewCentreX(
          reopened.getByRole('complementary', { name: 'Drawing properties' })
        )
      )
      .toBe(121);
    // The reopened model rebuilds before the sheet can read ready; headless
    // runs stall seconds on first open, past the default 5 s.
    await expect(reopened.getByRole('status')).toHaveCount(0, {
      timeout: 30_000
    });
  }
);

test("runs Draw's tools from the command bar as their keys do, in Draw only (U12)", async ({
  page
}) => {
  test.setTimeout(180_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Draw commands');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '30', depth: '20', height: '10' }
  });
  const field = promptField(page);
  const options = page.getByRole('listbox', { name: 'Commands' });
  // By the row's own name: Draw's Section view sits beside View's
  // "Section view: on".
  const row = (name: string) =>
    options.getByRole('option').filter({
      has: page.locator('.palette-label', {
        hasText: new RegExp(`^${name}$`)
      })
    });
  const search = async (name: string) => {
    await field.fill(`/${name}`);
    await expect(options).toBeVisible();
    return row(name);
  };

  // Outside Draw there are no Draw rows.
  await field.fill('/Horizontal dimension');
  await expect(
    page.locator('.palette-label', { hasText: /^Horizontal dimension/ })
  ).toHaveCount(0);
  await expect(field).toHaveValue('/Horizontal dimension');
  await page.keyboard.press('Escape');

  await mode(page, 'Draw').click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  // Before a sheet, every tool's row says why it cannot start.
  const early = await search('Note');
  await expect(early).toHaveAttribute('aria-disabled', 'true');
  await expect(early.locator('.palette-reason')).toHaveText(
    'Add a sheet first.'
  );
  await page.keyboard.press('Escape');
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  const canvas = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
  await expect(
    canvas.locator('[data-view="front"]:not(.is-placeholder)')
  ).toHaveCount(1, { timeout: 20_000 });
  const railButton = (name: string) =>
    drawings.getByRole('button', { name, exact: true });

  // A row starts the tool, and the running tool's row ends it, as H does.
  const horizontal = railButton('Horizontal');
  await expect(horizontal).toHaveAttribute('aria-pressed', 'false');
  const start = await search('Horizontal dimension');
  await expect(start.locator('kbd')).toHaveText('H');
  await start.click();
  await expect(horizontal).toHaveAttribute('aria-pressed', 'true');
  await (await search('Horizontal dimension: off')).click();
  await expect(horizontal).toHaveAttribute('aria-pressed', 'false');

  // The view tools too: the row and S start the same section tool.
  const section = railButton('Section view');
  await (await search('Section view')).click();
  await expect(section).toHaveAttribute('aria-pressed', 'true');
  await canvas.focus();
  await page.keyboard.press('s');
  await expect(section).toHaveAttribute('aria-pressed', 'false');

  // A tool the sheet cannot take shows the toolbar's reason, unrun.
  const image = await search('Sheet image');
  await expect(image).toHaveAttribute('aria-disabled', 'true');
  await expect(image.locator('.palette-reason')).toHaveText(
    (await railButton('Image').getAttribute('title'))!
  );
  // Clicked anyway (it is aria-disabled, which Playwright waits out), it
  // starts nothing.
  await image.click({ force: true });
  await expect(railButton('Image')).toHaveAttribute('aria-pressed', 'false');
});

async function exportSheet(
  page: Page,
  drawings: Locator
): Promise<{ pdf: Buffer; svg: Buffer }> {
  const bytes: Buffer[] = [];
  for (const format of ['PDF', 'SVG']) {
    const downloadPromise = page.waitForEvent('download');
    await drawings.getByRole('button', { name: `Export ${format}` }).click();
    bytes.push(await readDownload(await downloadPromise));
  }
  return { pdf: bytes[0]!, svg: bytes[1]! };
}

test('exports the same bytes after a reload re-meshes the model', async ({
  page
}) => {
  test.setTimeout(180_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Drawing bytes');
  await page.getByRole('button', { name: 'New project' }).click();

  // A broad, thin disc: its rim is faceted by the chordal deflection, not
  // the angular limit, so a different deflection samples it differently.
  const inspector = inspectorOf(page);
  await createPrimitiveInPlace(page, 'cylinder', {
    sizes: { radius: '20', height: '4' }
  });
  await expect(
    page.locator('.feature-row-main', { hasText: 'Cylinder' })
  ).toBeVisible();
  // Edit only once the creation has rebuilt: an edit opened against the
  // rebuilding model is refused ("The model changed").
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '1',
    { timeout: 60_000 }
  );
  await expect(page.getByRole('contentinfo')).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 60_000 }
  );
  // R20 → R21 stays inside the display mesh's held-deflection band, so this
  // session keeps meshing the disc at the R20 value; a reload meshes it at
  // the R21 nominal value.
  await page.locator('.feature-row-main', { hasText: 'Cylinder' }).click();
  await inspector
    .getByRole('textbox', { name: 'Radius', exact: true })
    .fill('21');
  await inspector.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('contentinfo')).toContainText('Edited Cylinder');

  await mode(page, 'Draw').click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  const canvas = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
  const panel = drawings.getByRole('complementary', {
    name: 'Drawing properties'
  });
  await canvas.getByRole('button', { name: 'Isometric view' }).click();
  await panel.getByLabel('Hidden lines').check();
  await expect(canvas.locator('.drawing-view.is-placeholder')).toHaveCount(0, {
    timeout: 20_000
  });
  await expect(
    canvas.locator('.drawing-strokes.is-hidden polyline').first()
  ).toBeAttached();
  const before = await exportSheet(page, drawings);

  await expect(page.locator('.save-state')).toHaveClass(/is-(synced|local)\b/);
  await page.reload();
  const reopened = page.getByRole('region', { name: 'Drawings' });
  const reopenedCanvas = reopened.getByRole('application', {
    name: 'Sheet Sheet 1'
  });
  await expect(reopenedCanvas).toBeVisible({ timeout: 30_000 });
  // The reopened model rebuilds before the sheet can read ready; headless
  // runs stall seconds on first open, past the default 5 s.
  await expect(reopened.getByRole('status')).toHaveCount(0, {
    timeout: 30_000
  });
  await expect(
    reopenedCanvas.locator('.drawing-view.is-placeholder')
  ).toHaveCount(0, { timeout: 30_000 });
  await expect(
    reopened.getByRole('button', { name: 'Export PDF' })
  ).toBeEnabled();
  const after = await exportSheet(page, reopened);
  expect(after.svg.toString('utf8')).toBe(before.svg.toString('utf8'));
  expect(after.pdf.equals(before.pdf)).toBe(true);
});

test('refuses a parameter-only undo or redo in the Draw workspace', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Draw undo guard');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByLabel('New parameter name').fill('w');
  await page.getByLabel('New parameter expression').fill('30');
  await page.getByRole('button', { name: 'Add parameter' }).click();
  await expect(page.locator('.param-row')).toContainText('w');

  // The newest history entry only sets a parameter; Draw edits sheets only,
  // so Undo names the step and where to undo it (#3229).
  await mode(page, 'Draw').click();
  await expect(page.getByRole('region', { name: 'Drawings' })).toBeVisible();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('contentinfo')).toContainText(
    "Undo the model's Set parameter w in Tweak first"
  );
  await mode(page, 'Build').click();
  await expect(page.locator('.param-row')).toContainText('w');
});

test('refuses a drawing-only undo in the View workspace', async ({ page }) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('View undo guard');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  await expect(
    page.locator('.feature-row-main', { hasText: 'Box' })
  ).toBeVisible();
  await mode(page, 'Draw').click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  await expect(
    drawings.getByRole('application', { name: 'Sheet Sheet 1' })
  ).toBeVisible();

  // The newest entry adds the sheet; View is read-only for sheets too.
  await mode(page, 'View').click();
  await page.keyboard.press('ControlOrMeta+z');
  await expect(page.getByRole('contentinfo')).toContainText('Cannot undo');
  await mode(page, 'Draw').click();
  await expect(
    drawings.getByRole('application', { name: 'Sheet Sheet 1' })
  ).toBeVisible();
});

test('a notice that lasts stands above the paper, and holds still under a drag', async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Notice');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '60', depth: '60', height: '60' }
  });
  await mode(page, 'Draw').click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  const canvas = drawings.getByRole('application', { name: /^Sheet / });
  await expect(
    canvas.locator('.drawing-view:not(.is-placeholder)')
  ).toHaveCount(4, { timeout: 30_000 });

  // Fits the paper at this scale, but not where it is.
  const iso = canvas.getByRole('button', { name: 'Isometric view' });
  await iso.click();
  const ratio = drawings.getByLabel('Custom ratio');
  await ratio.fill('14:5');
  await ratio.press('Tab');
  const banner = drawings.locator('.drawing-banner.is-blocked');
  await expect(banner).toContainText('runs off the paper');

  // At 100% the sheet cannot be moved, so what stood over its top edge until
  // the view was fixed could not be read.
  const paper = canvas.locator('.drawing-paper');
  const box = async (of: Locator) => (await of.boundingBox())!;
  const blocked = await box(paper);
  const notice = await box(banner);
  expect(notice.y + notice.height).toBeLessThanOrEqual(blocked.y);

  // A step hint hangs under the notice, over the paper, and moves neither.
  await drawings
    .getByRole('toolbar', { name: 'Annotation tools' })
    .getByRole('button', { name: 'Note' })
    .click();
  const hint = drawings.locator('.drawing-tool-hint');
  await expect(hint).toBeVisible();
  expect((await box(hint)).y).toBeGreaterThanOrEqual(blocked.y);
  expect(await box(paper)).toEqual(blocked);
  expect(await box(banner)).toEqual(notice);
  await page.keyboard.press('Escape');
  await expect(hint).toHaveCount(0);

  // The drag that answers it does not resize the paper under the pointer.
  const held = await box(iso);
  const x = held.x + held.width / 2;
  const y = held.y + held.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 30, y - 60, { steps: 6 });
  await expect.poll(async () => (await box(iso)).y).toBeLessThan(held.y);
  expect(await box(paper)).toEqual(blocked);
  await page.mouse.up();
  await expect(banner).toHaveCount(0);
  const clear = await box(paper);
  expect(clear.height).toBeGreaterThan(blocked.height);

  // Nor does a note carried over the paper's edge, until it is let go there.
  await drawings
    .getByRole('toolbar', { name: 'Annotation tools' })
    .getByRole('button', { name: 'Note' })
    .click();
  await page.mouse.click(
    clear.x + clear.width * 0.5,
    clear.y + clear.height * 0.5
  );
  const words = drawings
    .getByRole('complementary', { name: 'Drawing properties' })
    .getByLabel('Text');
  await words.fill('DEBURR');
  await words.press('Enter');
  const note = canvas.getByRole('button', { name: /^Note/ });
  await expect(note).toBeVisible();
  const at = await box(note);
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await page.mouse.move(clear.x + clear.width + 20, at.y, { steps: 8 });
  expect(await box(paper)).toEqual(clear);
  await expect(banner).toHaveCount(0);
  await page.mouse.up();
  await expect(banner).toContainText('off the paper');
});

test('starts a sheet from the bodies on screen, not the export scope', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Drawing scope');
  await page.getByRole('button', { name: 'New project' }).click();
  for (const name of ['Lower', 'Upper']) {
    await createPrimitiveInPlace(page, 'box', { name: name });
    await expect(
      page.locator('.feature-row-main', { hasText: name })
    ).toBeVisible();
  }
  // Hide Upper. A new drawing shows the visible bodies regardless of the
  // selected body used by model exports.
  await selectBodyFromObjects(page, 'Upper');
  await page
    .locator('.body-row', { hasText: 'Upper' })
    .getByRole('button', { name: /^Hide body / })
    .click();
  await expect(page.locator('.body-row.hidden-body')).toHaveCount(1);
  await mode(page, 'Draw').click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  await drawings
    .getByRole('application', { name: 'Sheet Sheet 1' })
    .getByRole('button', { name: 'Front view' })
    .click();
  const bodies = drawings.getByRole('group', { name: 'Bodies' });
  await expect(bodies.getByRole('checkbox', { name: /^Lower/ })).toBeChecked();
  await expect(
    bodies.getByRole('checkbox', { name: /^Upper/ })
  ).not.toBeChecked();

  // A second saved sheet draws the other body alone. Returning to Draw
  // keeps that sheet instead of projecting the first body's sheet again.
  // Hidden by hand rather than isolated: isolation's hiding is never saved
  // (#1498), and the reload below needs Lower to stay hidden.
  await mode(page, 'Build').click();
  await page.getByRole('button', { name: /^Show body Upper/ }).click();
  await page
    .locator('.body-row', { hasText: 'Lower' })
    .getByRole('button', { name: /^Hide body / })
    .click();
  await expect(
    page.locator('.body-row.hidden-body', { hasText: 'Lower' })
  ).toHaveCount(1);
  await mode(page, 'Draw').click();
  await drawings
    .getByRole('button', { name: 'New sheet', exact: true })
    .click();
  const second = drawings.getByRole('application', { name: 'Sheet Sheet 2' });
  await expect(
    second.locator('.drawing-view:not(.is-placeholder)')
  ).toHaveCount(4);
  await expect(drawings.getByLabel('Sheet bodies')).toHaveText(
    'Bodies: Upper 1'
  );
  await mode(page, 'Build').click();
  await mode(page, 'Draw').click();
  await expect(second).toBeVisible();
  await expect(second.locator('.drawing-view.is-placeholder')).toHaveCount(0);

  // A cold reopen has no retained sheet selection or geometry yet. Once
  // rebuilt it chooses the unique sheet of the still-shown Upper body. Forget
  // the sheet this device remembers (#2104), which would choose it instead.
  await page.addInitScript(() =>
    window.localStorage.removeItem('openzcad-drawing-active-sheet:v1')
  );
  await page.reload();
  await expect(
    second.locator('.drawing-view:not(.is-placeholder)')
  ).toHaveCount(4, { timeout: 30_000 });
  await expect(drawings.getByLabel('Sheet bodies')).toHaveText(
    'Bodies: Upper 1'
  );
});

test('sheet tabs edit the set, the title block numbers it, paper refits and the wheel zooms (review I62–I66, I2)', async ({
  page
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Sheet set');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '120', depth: '80', height: '60' }
  });
  await mode(page, 'Draw').click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  const canvas = drawings.getByRole('application', { name: /^Sheet / });
  await expect(
    canvas.locator('.drawing-view:not(.is-placeholder)')
  ).toHaveCount(4, { timeout: 30_000 });
  const panel = drawings.getByRole('complementary', {
    name: 'Drawing properties'
  });
  const tabs = drawings.getByRole('tablist', { name: 'Drawing sheets' });
  const texts = canvas.locator('.drawing-texts');

  // I63: the SHEET cell numbers the sheet and names it; it printed "A3".
  await expect(texts).toContainText('1 / 1 · Sheet 1');

  // I65: Add view offers the orientation the starter lacks.
  await expect(panel.getByLabel('New view')).toHaveValue('right');

  // I66: a plain wheel zooms a fitted sheet, as in Build.
  const fitted = await canvas.getAttribute('viewBox');
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -240);
  await expect.poll(() => canvas.getAttribute('viewBox')).not.toBe(fitted);
  await drawings.getByRole('button', { name: 'Fit sheet' }).click();

  // I64: A4 refits the views in the same step, so export stays available.
  await panel.getByLabel('Paper').selectOption('A4');
  await expect(page.getByRole('contentinfo')).toContainText(
    /Changed the paper to A4 landscape and fitted the views/
  );
  await expect(
    drawings.getByRole('button', { name: 'Export PDF' })
  ).toBeEnabled();

  // I62: duplicate, rename and reorder from the tab.
  await tabs.getByRole('tab', { name: 'Sheet 1' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Duplicate/ }).click();
  await expect(tabs.getByRole('tab')).toHaveText(['Sheet 1', 'Sheet 1 copy']);
  await expect(texts).toContainText('2 / 2 · Sheet 1 copy');
  await tabs.getByRole('tab', { name: 'Sheet 1 copy' }).dblclick();
  await drawings
    .getByRole('textbox', { name: 'Rename Sheet 1 copy' })
    .fill('Details');
  await page.keyboard.press('Enter');
  await drawings.getByRole('button', { name: 'Sheet actions' }).click();
  await page.getByRole('menuitem', { name: /Move left/ }).click();
  await expect(tabs.getByRole('tab')).toHaveText(['Details', 'Sheet 1']);
  await expect(texts).toContainText('1 / 2 · Details');

  // I2: a delete says what went, and Undo brings it back.
  await canvas.getByRole('button', { name: 'Front view' }).click();
  await panel.getByRole('button', { name: /Delete view/ }).click();
  await expect(page.locator('.toast-message')).toContainText(
    'Deleted Front view'
  );
  await page.locator('.toast-action', { hasText: 'Undo' }).click();
  await expect(
    canvas.locator('.drawing-view:not(.is-placeholder)')
  ).toHaveCount(4);
  await tabs.getByRole('tab', { name: 'Details' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Delete sheet/ }).click();
  await expect(page.locator('.toast-message')).toContainText(
    'Deleted Details and its 4 views.'
  );
  await expect(tabs.getByRole('tab')).toHaveText(['Sheet 1']);
  await page.locator('.toast-action', { hasText: 'Undo' }).click();
  await expect(tabs.getByRole('tab')).toHaveText(['Details', 'Sheet 1']);

  // I62: a new sheet takes the next unused name, never a second "Sheet 2".
  await tabs.getByRole('tab', { name: 'Sheet 1' }).click();
  await drawings.getByRole('button', { name: 'Delete sheet' }).click();
  await drawings
    .getByRole('button', { name: 'New sheet', exact: true })
    .click();
  await drawings
    .getByRole('button', { name: 'New sheet', exact: true })
    .click();
  // Details is now on A4, so the tabs also show each sheet's paper.
  await expect(tabs.locator('.drawing-sheet-tab-name')).toHaveText([
    'Details',
    'Sheet 2',
    'Sheet 3'
  ]);
});
