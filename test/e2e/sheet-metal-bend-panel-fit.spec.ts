import {
  addSketchFeature,
  createProjectDocument,
  findSketch,
  sheetMetalBody
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  MODEL_ONLY,
  expectBodyCount,
  revealModelPanel
} from './openzcad-fixtures';

/**
 * #2309: the Sheet metal bend table, editing a valid two-bend channel (the
 * second bend with an obround relief override), shows every select whole
 * inside the panel at desktop and portrait-tablet widths, with no
 * horizontal scrolling.
 */

const READ = { timeout: 120_000 };

function channel() {
  const { document: withSketch, sketchId } = addSketchFeature(
    createProjectDocument('Bend panel fit', toUserId('user_e2e')),
    {
      name: 'Blank',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: [
        {
          objectKind: 'rectangle',
          width: 120,
          height: 40,
          centerX: 60,
          centerY: 20
        },
        {
          objectKind: 'line',
          x1: 40,
          y1: 0,
          x2: 40,
          y2: 40,
          construction: true
        },
        {
          objectKind: 'line',
          x1: 80,
          y1: 0,
          x2: 80,
          y2: 40,
          construction: true
        }
      ]
    }
  );
  const [rectangleId, first, second] = findSketch(
    withSketch,
    sketchId
  )!.objectIds;
  return sheetMetalBody(withSketch, {
    name: 'Channel',
    sketchId,
    profiles: [{ all: true, sourceEntityIds: [rectangleId!] }],
    thickness: 2,
    bendRadius: 2,
    kFactor: 0.44,
    relief: { shape: 'rectangular' },
    bends: [
      {
        id: 'b1',
        line: { sketchId, objectId: first! },
        angleDeg: 90,
        direction: 'up'
      },
      {
        id: 'b2',
        line: { sketchId, objectId: second! },
        angleDeg: 90,
        direction: 'up',
        relief: { shape: 'obround' }
      }
    ]
  }).document;
}

async function openBendTable(page: Page) {
  await stubApi(page, { panelLayout: MODEL_ONLY });
  await page.goto('/');
  await page.getByRole('button', { name: 'Import project' }).click();
  await page.getByLabel('Import project backup').setInputFiles({
    name: 'channel.openzcad',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document: channel(),
        files: []
      })
    )
  });
  await expectBodyCount(page, 1, 60_000);
  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row', { hasText: 'Channel' })
    .locator('.feature-row-main')
    .click();
  const bend = page.getByRole('group', { name: 'Edit Channel command' });
  await expect(bend).toBeVisible(READ);
  const table = bend.getByRole('region', { name: 'Bend table' });
  await expect(table).toContainText('2 bends');
  await expect(
    table.getByRole('combobox', { name: 'Bend 2 relief', exact: true })
  ).toHaveValue('obround');
  // The preview is valid: Done is offered.
  await expect(bend.getByRole('button', { name: /Done/ })).toBeEnabled(READ);
  return table;
}

/**
 * How much narrower a select is than the width it takes on its own (its
 * widest option and its dropdown arrow): above zero, a choice is cut.
 */
const selectShortfall = (select: Locator) =>
  select.evaluate((element: HTMLSelectElement) => {
    const probe = element.cloneNode(true) as HTMLSelectElement;
    probe.style.cssText =
      'position:absolute;visibility:hidden;width:auto;min-width:0;max-width:none;flex:none';
    element.parentElement!.append(probe);
    const natural = probe.getBoundingClientRect().width;
    probe.remove();
    return natural - element.getBoundingClientRect().width;
  });

/** How far the control's right edge runs past the panel's visible inside. */
const spill = async (panel: Locator, control: Locator) =>
  control.evaluate(
    (element, outer) => {
      const box = outer.getBoundingClientRect();
      const visibleRight = box.left + outer.clientLeft + outer.clientWidth;
      return element.getBoundingClientRect().right - visibleRight;
    },
    await panel.elementHandle()
  );

async function expectSelectsWhole(table: Locator) {
  expect(
    await table.evaluate(
      (element) => element.scrollWidth - element.clientWidth
    ),
    'the bend table scrolls sideways'
  ).toBeLessThanOrEqual(0);
  expect(await table.evaluate((element) => element.scrollLeft)).toBe(0);
  const selects = table.getByRole('combobox');
  await expect(selects).toHaveCount(4);
  for (const name of [
    'Bend 1 position',
    'Bend 1 relief',
    'Bend 2 position',
    'Bend 2 relief'
  ]) {
    const select = table.getByRole('combobox', { name, exact: true });
    expect(
      await selectShortfall(select),
      `${name} is cut off`
    ).toBeLessThanOrEqual(0.5);
    expect(await spill(table, select), `${name} spills`).toBeLessThanOrEqual(
      0.5
    );
  }
}

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'portrait tablet', width: 820, height: 1180 }
];

for (const viewport of VIEWPORTS) {
  test(
    `the bend table's position and relief selects show whole at ${viewport.name} width (#2309)`,
    { tag: '@ci-smoke' },
    async ({ page }, testInfo) => {
      test.setTimeout(180_000);
      await page.setViewportSize(viewport);
      const table = await openBendTable(page);
      await expectSelectsWhole(table);

      // Tabbing from a K-factor lands on that bend's relief, still whole
      // and with the panel unscrolled.
      await table.getByLabel('Bend 1 K-factor').focus();
      await page.keyboard.press('Tab');
      await expect(
        table.getByRole('combobox', { name: 'Bend 1 relief', exact: true })
      ).toBeFocused();
      await expectSelectsWhole(table);

      await testInfo.attach(`bend-table-${viewport.width}`, {
        body: await table.screenshot({
          path: testInfo.outputPath(`bend-table-${viewport.width}.png`)
        }),
        contentType: 'image/png'
      });
    }
  );
}
