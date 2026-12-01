import { Buffer } from 'node:buffer';
import {
  addConfigurationRow,
  addSketchConstraint,
  setConfigurationCell
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import type { ProjectDocument } from '@openzcad/shared';
import type { Page } from '@playwright/test';
import {
  createStarterSheet,
  drawingSourceFingerprint
} from '../../apps/web/src/lib/drawing/sheetSources';
import { rowFencedFingerprint } from '../../apps/web/src/lib/drawing/viewConfigurations';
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

/**
 * `document` with a sheet saved while its Front view drew `rowId`: fenced
 * to what the model and that row build, as a sheet drawn there is.
 */
export async function withPinnedSheet(
  document: ProjectDocument,
  rowId: string
): Promise<ProjectDocument> {
  const adapter = await createExactKernelAdapter();
  try {
    const bodies = (await adapter.syncDocument(document)).bodyRepresentations;
    const sheet = createStarterSheet({
      name: 'Sheet 1',
      bodyIds: document.bodyOrder,
      bodies,
      units: 'mm',
      paper: { size: 'A3', orientation: 'landscape' },
      projectionAngle: 'first',
      fingerprint: drawingSourceFingerprint(bodies, document.bodyOrder)!
    });
    const views = sheet.views.map((view) =>
      view.orientation === 'front' ? { ...view, configurationId: rowId } : view
    );
    return {
      ...document,
      drawings: {
        sheets: [
          {
            ...sheet,
            source: {
              fingerprint: rowFencedFingerprint(
                sheet.source.fingerprint,
                { views },
                document
              )
            },
            views
          }
        ]
      }
    };
  } finally {
    adapter.dispose();
  }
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

/** Opens Draw, on a new sheet unless the project has one. */
export async function openDraw(page: Page, newSheet: boolean) {
  await page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: 'Draw', exact: true })
    .click();
  const drawings = page.getByRole('region', { name: 'Drawings' });
  if (newSheet)
    await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
  const canvas = drawings.getByRole('application', { name: 'Sheet Sheet 1' });
  const panel = drawings.getByRole('complementary', {
    name: 'Drawing properties'
  });
  return { drawings, canvas, panel };
}

test(
  'a drawing view on another row draws and weighs that row’s own build',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importProject(page, rowDrawingsDocument());
    const { canvas, panel } = await openDraw(page, true);
    const front = canvas.locator('[data-view="front"]');
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
    await canvas.getByRole('button', { name: 'Front view' }).click();

    // Pitch: drawn from its own build, its pattern solved again, and
    // weighed from that build: Copy's centre is at x = 70, not Small's 58.
    await panel.getByLabel('Configuration').selectOption({ label: 'Pitch' });
    const pitch = panel.getByRole('group', {
      name: 'Mass properties · Pitch'
    });
    await expect(pitch.getByText('volume')).toHaveCount(2, BUILT);
    // Copy: π · 1² · 5 about x = 70; Boss: π · 2² · 5 about x = 30.
    await expect(pitch).toContainText(/volume15\.7\d* mm³center of mass70, /);
    await expect(pitch).toContainText(/volume62\.8\d* mm³center of mass30, /);
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);

    // Back on the model's row: no row readout, and the view draws again.
    await panel.getByLabel('Configuration').selectOption({ index: 0 });
    await expect(
      panel.getByRole('group', { name: /^Mass properties/ })
    ).toHaveCount(0);
    await expect(front).not.toHaveClass(/is-placeholder/, BUILT);
    expect(errors).toEqual([]);
  }
);

test(
  'a drawing view on a failed row draws nothing, and its readout shows no numbers',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Saved while its Front view drew Large, whose sketch cannot be solved.
    await importProject(
      page,
      await withPinnedSheet(rowDrawingsDocument(), 'row_large')
    );
    const { drawings, canvas, panel } = await openDraw(page, false);
    const reason = "Failed — Large: sketch Distance can't be solved —";
    const front = canvas.locator('[data-view="front"]');
    // The view says why, in the configuration table's words, and draws
    // nothing: never the model's own Small boss in Large's place.
    // Labelled short, so it never runs off the paper; the reason is the
    // view's tooltip. Outlined only, with no tint.
    await expect(front.locator('.drawing-view-label')).toHaveText(
      'Front — Not built',
      BUILT
    );
    await expect(front.locator('title')).toContainText(`Front — ${reason}`);
    await expect(front).toHaveClass(/is-placeholder/);
    await expect(front.locator('.drawing-view-outline')).toHaveCSS(
      'fill',
      'none'
    );
    await expect(front.locator('polyline')).toHaveCount(0);
    // The Top view, projected from it, follows it; the isometric view,
    // on the model's own row, draws the model as ever.
    await expect(canvas.locator('[data-view="top"]')).toHaveClass(
      /is-placeholder/
    );
    await expect(
      canvas.locator('[data-view="iso"]:not(.is-placeholder)')
    ).toHaveCount(1, BUILT);
    // The sheet names the row once, in the same words.
    await expect(
      drawings.getByText(
        /^The configuration “Large” cannot be built, so this sheet would not show it: sketch Distance can't be solved — /
      )
    ).toBeVisible();
    await expect(
      drawings.getByRole('button', { name: 'Export SVG' })
    ).toBeDisabled();

    // Its mass readout says the same, with no number.
    await canvas.getByRole('button', { name: 'Front view' }).click();
    const large = panel.getByRole('group', {
      name: 'Mass properties · Large'
    });
    await expect(large.getByRole('alert')).toContainText(reason, BUILT);
    await expect(large.getByRole('alert')).toContainText('No mass properties.');
    await expect(large.getByText('volume')).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
