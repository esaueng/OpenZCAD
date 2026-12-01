import { Buffer } from 'node:buffer';
import {
  addAssemblyComponents,
  addSketchConstraint,
  setConfigurationCell,
  updateAssemblyComponent
} from '@openzcad/document-core';
import type { ProjectDocument } from '@openzcad/shared';
import type { Page } from '@playwright/test';
import { drivenSketchesDocument } from '../support/driven-sketches';
import { expect, expectBodyCount, stubApi, test } from './openzcad-fixtures';

const READY = { timeout: 30_000 };
const CHECKED = { timeout: 60_000 };

/**
 * F06 (#2463): a configuration row's health shows in the table as the model
 * is edited, not at export. The driven-sketches model's circle is locked at
 * x = 30, and its distance dimension is `gap`. The Boss part is pinned to
 * Large, so Large is checked in the background: it builds while Large's
 * gap is 30 mm, and its sketch cannot be solved once the table sets 45 mm.
 */
export function rowHealthDocument(): ProjectDocument {
  const driven = drivenSketchesDocument();
  let document = addSketchConstraint(driven.document, {
    sketchId: driven.distanceSketch,
    constraint: {
      constraintKind: 'lock',
      point: { objectId: driven.circleId as never, point: 'center' },
      x: 30,
      y: 0
    }
  }).document;
  document = setConfigurationCell(document, {
    rowId: 'row_large',
    column: driven.columnOf('gap'),
    value: '30 mm'
  });
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'c_boss',
        name: 'Boss part',
        bodyId: driven.circleBody,
        grounded: true
      },
      {
        componentId: 'c_copy',
        name: 'Copy part',
        bodyId: driven.copyBody,
        grounded: true
      }
    ]
  });
  return updateAssemblyComponent(document, {
    componentId: 'c_boss',
    configurationId: 'row_large'
  });
}

/** Opens `document` from an imported project file. */
export async function importProject(
  page: Page,
  document: ProjectDocument,
  bodies = 2
) {
  await stubApi(page);
  await page.goto('/');
  await expect(page).toHaveTitle('OpenZCAD');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Import project', exact: true }).click()
  ]);
  await chooser.setFiles({
    name: 'row-health.openzcad',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document,
        files: [],
        sources: [],
        saveStates: []
      })
    )
  });
  await expect(
    page.getByRole('button', { name: 'Rename project' })
  ).toContainText(document.name, READY);
  await expectBodyCount(page, bodies, 30_000);
}

/** The names of the bodies the viewport draws (E2E builds only). */
async function drawnBodies(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Object.keys(
      JSON.parse(
        window.document.documentElement.dataset.e2eDrawnBodies ?? '{}'
      ) as Record<string, unknown>
    ).sort()
  );
}

/** Sets Large's gap in the table and commits it. */
async function setLargeGap(page: Page, value: string) {
  const cell = page.getByLabel('gap, Large');
  await cell.fill(value);
  await cell.press('Enter');
  await expect(cell).toHaveValue(value);
}

test(
  'an edit that breaks a pinned row shows it failed in the table, and fixing it shows OK',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importProject(page, rowHealthDocument());

    // Large is pinned and builds; Small is the model and has no indicator.
    await expect(
      page.getByRole('button', { name: 'Large: OK', exact: true })
    ).toBeVisible(CHECKED);
    await expect(page.getByRole('button', { name: /^Small: / })).toHaveCount(0);

    // An edit Large cannot hold: its sketch no longer solves.
    await setLargeGap(page, '45 mm');
    const failed = page.getByRole('button', {
      name: 'Large: Failed',
      exact: true
    });
    await expect(failed).toBeVisible(CHECKED);
    const problems = page.getByRole('list', {
      name: 'Configuration problems'
    });
    await expect(problems).toContainText(
      "Large: sketch Distance can't be solved —"
    );
    // Hover gives the detail, and the indicator leads to the sketch.
    await failed.hover();
    await expect(page.getByRole('tooltip')).toContainText(
      "Large: sketch Distance can't be solved —"
    );
    await expect(
      problems.getByRole('button', { name: 'Go to sketch Distance' })
    ).toBeVisible();

    // Assemble leaves the part out and says why, rather than draw the
    // active row's circle for Large.
    await page.getByRole('button', { name: 'Assemble', exact: true }).click();
    const panel = page.getByRole('complementary', { name: 'Assembly' });
    const boss = panel.getByRole('button', {
      name: 'Boss part Not built',
      exact: true
    });
    await expect(boss).toBeVisible(CHECKED);
    // Only the Copy part is drawn: Boss is not drawn as Small's circle.
    await expect.poll(() => drawnBodies(page), CHECKED).toEqual(['Copy Body']);
    await boss.click();
    await expect(panel.getByLabel('Boss part details')).toContainText(
      "Not shown: configuration “Large” can't be built."
    );
    await page.getByRole('button', { name: 'Build', exact: true }).click();

    // Fixing the value clears it.
    await setLargeGap(page, '30 mm');
    await expect(
      page.getByRole('button', { name: 'Large: OK', exact: true })
    ).toBeVisible(CHECKED);
    await expect(problems).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
