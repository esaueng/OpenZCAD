import {
  addConfigurationRow,
  addSketchConstraint,
  setConfigurationCell
} from '@openzcad/document-core';
import type { ProjectDocument } from '@openzcad/shared';
import { Buffer } from 'node:buffer';
import type { Page } from '@playwright/test';
import { drivenSketchesDocument } from '../support/driven-sketches';
import { expect, expectBodyCount, stubApi, test } from './openzcad-fixtures';

const BUILT = { timeout: 60_000 };

/**
 * F06 (#2463, PR 3): a drawing view on another configuration row draws, and
 * its mass readout weighs, that row's one row build, the build Assemble
 * draws and an export writes. The driven-sketches model's Boss circle is
 * locked at x = 30 and held `gap` from the origin; Copy is the last of a
 * pattern spaced `pitch * 2`. Small (active) is gap 30, pitch 12; Pitch is
 * gap 30, pitch 15, so its pattern must be solved again (Copy at x = 70,
 * not Small's 58); Large is gap 45, which the lock cannot hold: it fails.
 */
export function rowDrawingsDocument(): ProjectDocument {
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
  document = addConfigurationRow(document, {
    rowId: 'row_pitch',
    name: 'Pitch'
  });
  document = setConfigurationCell(document, {
    rowId: 'row_pitch',
    column: driven.columnOf('gap'),
    value: '30 mm'
  });
  return setConfigurationCell(document, {
    rowId: 'row_pitch',
    column: driven.columnOf('pitch'),
    value: '15 mm'
  });
}

/** Opens `document` from an imported project file. */
export async function importProject(page: Page, document: ProjectDocument) {
  await stubApi(page);
  await page.goto('/');
  await expect(page).toHaveTitle('OpenZCAD');
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    page.getByRole('button', { name: 'Import project', exact: true }).click()
  ]);
  await chooser.setFiles({
    name: 'row-drawings.openzcad',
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
  ).toContainText(document.name, { timeout: 30_000 });
  await expectBodyCount(page, 2, 30_000);
}

/** Opens Draw on a new sheet and selects its Front view. */
export async function drawFront(page: Page) {
  await page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: 'Draw', exact: true })
    .click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  const canvas = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
  await expect(
    canvas.locator('[data-view="front"]:not(.is-placeholder)')
  ).toHaveCount(1, { timeout: 30_000 });
  await canvas.getByRole('button', { name: 'Front view' }).click();
  const panel = drawings.getByRole('complementary', {
    name: 'Drawing properties'
  });
  return { drawings, canvas, panel };
}

test(
  'a drawing view on another row draws and weighs that row’s build, and a failed row shows no geometry or numbers',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importProject(page, rowDrawingsDocument());
    const { canvas, panel } = await drawFront(page);
    const front = canvas.locator('[data-view="front"]');

    // Pitch: drawn from its own build, its pattern solved again, and
    // weighed from that build: Copy's centre is at x = 70.
    await panel.getByLabel('Configuration').selectOption({ label: 'Pitch' });
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
    const pitch = panel.getByRole('group', {
      name: 'Mass properties · Pitch'
    });
    await expect(pitch.getByText('volume')).toHaveCount(2, BUILT);
    // Copy: π · 1² · 5 about x = 70; Boss: π · 2² · 5 about x = 30.
    await expect(pitch).toContainText(/volume15\.7\d* mm³center of mass70, /);
    await expect(pitch).toContainText(/volume62\.8\d* mm³center of mass30, /);

    // Large: its sketch cannot be solved. The view draws nothing and says
    // why in the configuration table's words; the readout shows no number.
    await panel.getByLabel('Configuration').selectOption({ label: 'Large' });
    const reason = "Failed — Large: sketch Distance can't be solved —";
    await expect(front).toContainText(`Front — ${reason}`, BUILT);
    await expect(front).toHaveClass(/is-placeholder/);
    const large = panel.getByRole('group', {
      name: 'Mass properties · Large'
    });
    await expect(large.getByRole('alert')).toContainText(reason, BUILT);
    await expect(large.getByRole('alert')).toContainText('No mass properties.');
    await expect(large.getByText('volume')).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Export SVG' })
    ).toBeDisabled();

    // Back on the model's row: no row readout, and the view draws again.
    await panel.getByLabel('Configuration').selectOption({ index: 0 });
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
    await expect(
      panel.getByRole('group', { name: /^Mass properties/ })
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
