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
  ALL_PANELS_DOCKED,
  MODEL_ONLY,
  expectBodyCount,
  revealModelPanel,
  type SeedPanelLayout
} from './openzcad-fixtures';

/**
 * #2309: the Sheet metal bend table, editing a valid two-bend channel (the
 * second bend with an obround relief override), shows every select whole
 * inside the panel and within a pointer's reach at desktop and
 * portrait-tablet widths, with no horizontal scrolling.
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

async function openBendTable(page: Page, panelLayout: SeedPanelLayout) {
  await stubApi(page, { panelLayout });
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
  // The Tools drawer stays open over the left of the stage, as it does by
  // default on a first visit: the selects must stay clear of it.
  const moreTools = page.getByRole('button', { name: /^More tools/ });
  if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
    await moreTools.click();
  }
  await expect(moreTools).toHaveAttribute('aria-expanded', 'true');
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

/**
 * Whether a pointer at the control's middle and at its dropdown arrow
 * reaches it: a control can sit inside the panel and still lie under
 * another surface, such as the open Tools drawer.
 */
const reachable = (control: Locator) =>
  control.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const y = box.top + box.height / 2;
    return [box.left + box.width / 2, box.right - 8].every((x) => {
      const top = document.elementFromPoint(x, y);
      return top !== null && (top === element || element.contains(top));
    });
  });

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
  // The panel's left can lie under the open Tools drawer when the model
  // panels are docked; the relief controls stay at its right, in reach.
  for (const control of [
    table.getByRole('combobox', { name: 'Bend 1 relief', exact: true }),
    table.getByRole('combobox', { name: 'Bend 2 relief', exact: true }),
    table.getByRole('textbox', { name: 'Bend 2 relief width (mm)' }),
    table.getByRole('textbox', { name: 'Bend 2 relief extension (mm)' })
  ]) {
    expect(
      await reachable(control),
      `${await control.getAttribute('aria-label')} is covered`
    ).toBe(true);
  }
}

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'portrait tablet', width: 820, height: 1180 }
];
const LAYOUTS = [
  { name: 'model only', layout: MODEL_ONLY },
  { name: 'panels docked', layout: ALL_PANELS_DOCKED }
];

for (const viewport of VIEWPORTS) {
  for (const { name, layout } of LAYOUTS) {
    test(
      `the bend table's selects show whole at ${viewport.name} width, ${name} (#2309)`,
      { tag: '@ci-smoke' },
      async ({ page }, testInfo) => {
        test.setTimeout(180_000);
        await page.setViewportSize(viewport);
        const table = await openBendTable(page, layout);
        await expectSelectsWhole(table);

        // Tabbing from a K-factor lands on that bend's relief, still whole
        // and with the panel unscrolled.
        await table.getByLabel('Bend 1 K-factor').focus();
        await page.keyboard.press('Tab');
        await expect(
          table.getByRole('combobox', { name: 'Bend 1 relief', exact: true })
        ).toBeFocused();
        await expectSelectsWhole(table);

        const shot = `bend-table-${viewport.width}-${name.replace(' ', '-')}`;
        await testInfo.attach(shot, {
          body: await page.screenshot({
            path: testInfo.outputPath(`${shot}.png`)
          }),
          contentType: 'image/png'
        });
      }
    );
  }
}
