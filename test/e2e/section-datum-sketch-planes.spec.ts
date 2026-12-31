import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Download, Page } from '@playwright/test';
import {
  clickGhostPlane,
  clickWorldPoint,
  expect,
  ghostPlanePoint,
  revealModelPanel,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * Section view cut on a datum's, a sketch's or an origin plane: Pick takes a
 * datum plane or a ghost plane clicked in the viewport, and a sketch row's
 * "Section on this plane" cuts on the sketch's own plane. Each cut is at the
 * plane itself, through the middle of a 40 mm cube, and the kernel's exact
 * section of it is what the DXF export writes.
 */

async function readDownload(download: Download): Promise<string> {
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks).toString('utf8');
}

/** Every LINE entity's endpoints in a DXF drawing. */
function dxfLinePoints(text: string): Array<[number, number]> {
  const values = text.split(/\r?\n/).filter((line) => line.length > 0);
  const points: Array<[number, number]> = [];
  for (let index = 0; index + 1 < values.length; index += 2) {
    if (Number(values[index]) !== 0 || values[index + 1] !== 'LINE') continue;
    const fields = new Map<number, number>();
    for (let next = index + 2; next + 1 < values.length; next += 2) {
      const code = Number(values[next]);
      if (code === 0) break;
      fields.set(code, Number(values[next + 1]));
    }
    points.push([fields.get(10)!, fields.get(20)!]);
    points.push([fields.get(11)!, fields.get(21)!]);
  }
  return points;
}

/**
 * A 40 mm cube on the origin, a datum through its middle, an empty sketch
 * at x = 10, and a sketch on XY with a square beside the cube.
 */
async function openSeededCube(page: Page, name: string) {
  await stubApi(page);
  let document = createProjectDocument(name, toUserId('user_e2e'));
  document = addPrimitiveFeature(document, {
    name: 'Cube',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 40, depth: 40 }
  });
  document = addDatumPlane(document, {
    name: 'Mid plane',
    definition: {
      kind: 'offset',
      source: { type: 'canonical', plane: 'XY', offset: 0 },
      offset: 20
    }
  }).document;
  document = addSketchFeature(document, {
    name: 'Rib sketch',
    planeRef: { type: 'canonical', plane: 'YZ', offset: 10 }
  }).document;
  document = addSketchFeature(document, {
    name: 'Tab sketch',
    planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
    objects: [
      {
        objectKind: 'rectangle',
        centerX: 20,
        centerY: 50,
        width: 10,
        height: 10
      }
    ]
  }).document;
  await openSeeded(page, document);
  // The datum is drawn once the exact build has resolved it.
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      async () => {
        const raw = await canvas.getAttribute('data-e2e-datum-planes');
        return raw ? (JSON.parse(raw) as unknown[]).length : 0;
      },
      { timeout: 30_000 }
    )
    .toBe(1);
}

/** Opens `document` as a new project. */
async function openSeeded(page: Page, document: ProjectDocument) {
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
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(document.name);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible();
}

/** The exact section's DXF, as the panel's export writes it. */
async function exportedSection(page: Page): Promise<Array<[number, number]>> {
  await expect(page.locator('.rail-section-state-kind')).toHaveText('Exact', {
    timeout: 30_000
  });
  const exportButton = page.getByRole('button', {
    name: 'Export the section as DXF'
  });
  await expect(exportButton).toBeEnabled();
  const downloadPromise = page.waitForEvent('download');
  await exportButton.click();
  return dxfLinePoints(await readDownload(await downloadPromise));
}

function expectSquare(points: Array<[number, number]>, side: number) {
  expect(points).toHaveLength(8);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(side, 2);
  expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(side, 2);
}

test('Pick cuts on a clicked datum plane and on a clicked origin plane', async ({
  page
}) => {
  test.setTimeout(150_000);
  await openSeededCube(page, 'Datum Pick Section');
  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'true');
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  const status = page.getByRole('contentinfo');

  // Straight down, orthographic: the datum's corner beside the cube has
  // nothing of the model under it (in perspective the cube's top overhangs).
  await page.keyboard.press('p');
  await page.keyboard.press('2');
  await waitForStillViewport(page);
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toContainText(
    'Section: click a flat face or a plane · Esc cancels'
  );
  await waitForStillViewport(page);
  await clickWorldPoint(page, [-3, -3, 20]);
  await expect(pick).toHaveAttribute('aria-pressed', 'false');

  // Named by the datum, with no axis pressed, cut at the datum itself.
  await expect(page.locator('.rail-section-source strong')).toHaveText(
    'Mid plane'
  );
  for (const name of [
    'Top (XY plane)',
    'Front (XZ plane)',
    'Right (YZ plane)'
  ]) {
    await expect(page.getByRole('button', { name })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
  }
  await expect(page.getByLabel('Cut position', { exact: true })).toHaveValue(
    '0'
  );
  await expect(status).toContainText('Section view on: Mid plane');
  // A datum picked names the plane, never a selection.
  await expect(
    page.locator('.feature-row.selected', { hasText: 'Mid plane' })
  ).toHaveCount(0);
  expectSquare(await exportedSection(page), 40);

  // An origin plane is its axis button: XY, whose panel the cube stands on,
  // seen at an angle so a face above the panel is what the ray meets
  // first (from the top, through the cut, it would meet the cube's bottom,
  // flush with the panel, and the face takes a click on its own plane).
  await page.keyboard.press('4');
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await waitForStillViewport(page);
  await clickGhostPlane(page, 'XY');
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await expect(
    page.getByRole('button', { name: 'Top (XY plane)' })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.rail-section-source strong')).toHaveCount(0);
  await expect(page.locator('.rail-section-state-kind')).toHaveText('Exact', {
    timeout: 30_000
  });

  // A sketch's profile is its sketch's plane. This one lies on the cube's
  // bottom, where it cuts nothing, so the cut starts halfway up.
  await page.keyboard.press('2');
  await waitForStillViewport(page);
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await waitForStillViewport(page);
  await clickWorldPoint(page, [20, 50, 0]);
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.rail-section-source strong')).toHaveText(
    'Tab sketch'
  );
  await expect(page.getByLabel('Cut position', { exact: true })).toHaveValue(
    '20'
  );
  expectSquare(await exportedSection(page), 40);
});

test('a sketch row cuts on its plane and turns the cut on', async ({
  page
}) => {
  test.setTimeout(150_000);
  await openSeededCube(page, 'Sketch Row Section');
  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'false');

  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row-main', { hasText: 'Rib sketch' })
    .click({ button: 'right' });
  const item = page.getByRole('menuitem', { name: /^Section on this plane/ });
  await expect(item).toBeEnabled();
  await item.click();

  await expect(sectionButton).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.rail-section-source strong')).toHaveText(
    'Rib sketch'
  );
  // The sketch sits 10 mm into the cube: the cut is on it.
  await expect(page.getByLabel('Cut position', { exact: true })).toHaveValue(
    '0'
  );
  await expect(page.getByRole('contentinfo')).toContainText(
    'Section view on: Rib sketch'
  );
  expectSquare(await exportedSection(page), 40);

  // A datum's row offers the same, on the datum.
  await page
    .locator('.feature-row-main', { hasText: 'Mid plane' })
    .click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Section on this plane/ }).click();
  await expect(page.locator('.rail-section-source strong')).toHaveText(
    'Mid plane'
  );
  await expect(page.locator('.rail-section-state-kind')).toHaveText('Exact', {
    timeout: 30_000
  });
});

test('Pick takes a sketch profile on a face over the origin plane behind it', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page);
  let document = createProjectDocument(
    'Lid Pick Section',
    toUserId('user_e2e')
  );
  document = addPrimitiveFeature(document, {
    name: 'Cube',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 40, depth: 40 }
  });
  // A profile over the whole top of the cube, which the XY ghost plane, at
  // the cube's bottom, lies behind.
  document = addSketchFeature(document, {
    name: 'Top sketch',
    planeRef: { type: 'canonical', plane: 'XY', offset: 40 },
    objects: [
      {
        objectKind: 'rectangle',
        centerX: 20,
        centerY: 20,
        width: 36,
        height: 36
      }
    ]
  }).document;
  await openSeeded(page, document);
  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  await page.keyboard.press('p');
  await page.keyboard.press('2');
  await waitForStillViewport(page);
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await waitForStillViewport(page);

  // Straight down, where the XY ghost plane shows through the profile.
  const ghost = await ghostPlanePoint(page, 'XY');
  expect(ghost[0]).toBeGreaterThan(2);
  expect(ghost[0]).toBeLessThan(38);
  expect(ghost[1]).toBeGreaterThan(2);
  expect(ghost[1]).toBeLessThan(38);
  await clickWorldPoint(page, [ghost[0], ghost[1], 40]);
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.rail-section-source strong')).toHaveText(
    'Top sketch'
  );
  await expect(
    page.getByRole('button', { name: 'Top (XY plane)' })
  ).toHaveAttribute('aria-pressed', 'false');
});
