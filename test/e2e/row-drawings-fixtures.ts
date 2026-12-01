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
import { expect, expectBodyCount, stubApi } from './openzcad-fixtures';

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
