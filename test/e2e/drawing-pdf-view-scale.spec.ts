import { readDrawingPdf } from '../helpers/drawing-pdf';
import {
  createPrimitiveInPlace,
  expect,
  stubApi,
  test
} from './openzcad-fixtures';

test(
  'exports mixed-size sheets together and reopens a view scale override',
  {
    tag: '@ci-smoke'
  },
  async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Drawing set');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '30', depth: '20', height: '10' }
    });
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'Draw', exact: true })
      .click();

    const drawings = page.getByRole('region', { name: 'Drawings' });
    const panel = drawings.getByRole('complementary', {
      name: 'Drawing properties'
    });
    const first = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
    const front = first.locator('[data-view="front"]');
    const span = async () =>
      Number(await front.locator('.drawing-view-hit').getAttribute('width')) -
      6;
    await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
    await expect(
      drawings.getByRole('button', { name: 'Export PDF', exact: true })
    ).toBeEnabled({ timeout: 30_000 });
    await front
      .getByRole('button', { name: 'Front view', exact: true })
      .click();
    await panel
      .getByRole('combobox', { name: 'View scale', exact: true })
      .selectOption('1:2');
    await expect.poll(span).toBeCloseTo(15);
    await panel.getByLabel('Custom ratio').fill('3:2');
    await panel.getByLabel('Custom ratio').press('Enter');
    await expect.poll(span).toBeCloseTo(45);
    await expect(front.locator('.drawing-view-label')).toHaveText(
      'Front (3:2)'
    );
    await first.focus();
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(span).toBeCloseTo(15);
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(span).toBeCloseTo(45);

    await drawings
      .getByRole('button', { name: 'New sheet', exact: true })
      .click();
    const second = drawings.getByRole('application', { name: 'Sheet Sheet 2' });
    await expect(second).toBeVisible();
    await panel
      .getByRole('combobox', { name: 'Paper', exact: true })
      .selectOption('A4');
    await panel
      .getByRole('combobox', { name: 'Orientation', exact: true })
      .selectOption('portrait');
    await expect(
      drawings.getByRole('button', { name: 'Export PDF', exact: true })
    ).toBeEnabled({ timeout: 30_000 });
    await expect(page.locator('.save-state')).toHaveClass(
      /is-(synced|local)\b/
    );
    await page.reload();

    const tabs = drawings.getByRole('tablist', { name: 'Drawing sheets' });
    // #2104: the reload reopens the sheet last shown, not the first one.
    await expect(second).toBeVisible({ timeout: 30_000 });
    await expect(tabs.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    // Export directly after reload. The other sheet has never been drawn in this session.
    const downloadPromise = page.waitForEvent('download', { timeout: 30_000 });
    await drawings
      .getByRole('button', { name: 'Export all sheets PDF', exact: true })
      .click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toBe('Drawing-set-all-sheets.pdf');
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const [firstPage, secondPage, ...rest] = readDrawingPdf(
      Buffer.concat(chunks)
    );
    expect(rest).toHaveLength(0);
    expect(firstPage?.mediaBox).toEqual([0, 0, 1190.551, 841.89]);
    expect(secondPage?.mediaBox).toEqual([0, 0, 595.276, 841.89]);
    expect(firstPage?.contents).toContain('1 / 2');
    expect(firstPage?.contents).toContain('(SCALE 3:2) Tj');
    expect(secondPage?.contents).toContain('2 / 2');
    // The export of the set leaves the sheet shown where it was.
    await expect(tabs.getByRole('tab', { name: 'Sheet 2' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    await tabs.getByRole('tab', { name: 'Sheet 1' }).click();
    await expect(first).toBeVisible();
    await expect.poll(span).toBeCloseTo(45);
    await expect(front.locator('.drawing-view-label')).toHaveText(
      'Front (3:2)'
    );
  }
);
