import type { Locator, Page } from '@playwright/test';
import {
  addDatumPlane,
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  test,
  expect,
  stubApi,
  expectBodyCount,
  waitForStillViewport,
  chooseInPlaceOption,
  extrudeBar,
  expectFeatureMeasurement
} from './openzcad-fixtures';

/**
 * F01: an extrude that starts at a datum plane picked in the Extrude bar
 * (schema v172) and ends on a sphere face picked in the viewport (the exact
 * curved to-face path beyond cylinders). Every volume is a closed form; the
 * unit suites (`extrude-start-plane.test.ts`,
 * `extrude-to-face-curved-surfaces.test.ts`) hold the exact oracles.
 */

async function open(page: Page, document: ProjectDocument) {
  await stubApi(page);
  // Served as a saved document: canonical content only, no derived meshes.
  const served = {
    ...document,
    derived: createProjectDocument(document.name, toUserId('user_e2e')).derived
  };
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 201,
          json: {
            project: {
              projectId: served.projectId,
              name: served.name,
              revisionCount: 1,
              updatedAt: new Date().toISOString()
            },
            document: served
          }
        })
      : route.fulfill({ json: { projects: [] } })
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(document.name);
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', /./, {
    timeout: 60_000
  });
  await expect(page.getByRole('contentinfo')).not.toContainText('Rebuilding', {
    timeout: 60_000
  });
  return canvas;
}

/** A viewport point whose click selects one of the faces `topologyIds`. */
async function pointOverFace(
  page: Page,
  canvas: Locator,
  topologyIds: readonly string[]
): Promise<{ x: number; y: number }> {
  const bounds = (await canvas.boundingBox())!;
  for (let row = 2; row < 9; row += 1) {
    for (let column = 2; column < 9; column += 1) {
      const x = bounds.x + (bounds.width * column) / 10;
      const y = bounds.y + (bounds.height * row) / 10;
      await page.mouse.click(x, y);
      await page.waitForTimeout(120);
      const selected = await canvas.getAttribute('data-e2e-selected-face');
      if (selected && topologyIds.includes(selected)) {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        return { x, y };
      }
    }
  }
  throw new Error(`No viewport point selects faces ${topologyIds.join(', ')}.`);
}

test(
  'starts an extrude at a datum plane and ends it on a sphere face picked in the viewport',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let document = createProjectDocument(
      'Start plane to a sphere',
      toUserId('user_e2e')
    );
    // A ball of radius 10 centred at z = 30.
    document = addPrimitiveFeature(document, {
      name: 'Ball',
      primitiveKind: 'sphere',
      dimensions: { radius: 10 }
    });
    const ballId = document.bodyOrder.at(-1)!;
    document = transformBody(document, {
      name: 'Raise',
      targetBodyId: ballId,
      translation: { x: 0, y: 0, z: 30 }
    }).document;
    document = addDatumPlane(document, {
      name: 'Shelf plane',
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset: 5
      }
    }).document;
    document = addSketchFeature(document, {
      name: 'Post sketch',
      plane: 'XY',
      offset: 0,
      objects: [
        {
          objectKind: 'rectangle',
          width: 10,
          height: 10,
          centerX: 0,
          centerY: 0
        }
      ]
    }).document;
    const adapter = await createExactKernelAdapter();
    const spheres = (await adapter.syncDocument(document)).bodyRepresentations[
      ballId
    ]!.topology!.faces.filter(
      (face) => face.geometry?.surfaceType === 'sphere'
    );
    expect(spheres.length).toBeGreaterThan(0);
    const canvas = await open(page, document);
    const bar = extrudeBar(page);
    await page.locator('.feature-row-main', { hasText: 'Post sketch' }).click();
    await page.keyboard.press('e');
    await expect(bar).toBeVisible();
    await waitForStillViewport(page);
    await page.keyboard.press('Escape');
    await expect(bar).toHaveCount(0);
    const point = await pointOverFace(
      page,
      canvas,
      spheres.map((face) => face.topologyId)
    );

    await page.locator('.feature-row-main', { hasText: 'Post sketch' }).click();
    await page.keyboard.press('e');
    await chooseInPlaceOption(page, 'Extrude', 'Operation', 'New body');
    // Start at the datum plane 5 above the sketch.
    await chooseInPlaceOption(page, 'Extrude', 'Start', 'Shelf plane');
    await chooseInPlaceOption(page, 'Extrude', 'Extent', 'To face');
    await expect(bar).toContainText('Click a face facing the sketch');
    await page.mouse.click(point.x, point.y);
    await expect(bar).toContainText(
      'Up to Ball Body · face · from Shelf plane'
    );
    await bar.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('contentinfo')).toContainText(
      'Extruded region up to the face as a new body.',
      { timeout: 60_000 }
    );
    await expect(page.getByRole('contentinfo')).toContainText('warnings0');
    await expectBodyCount(page, 2);
    const post = page.locator('.feature-row', { hasText: 'Extrude' }).last();
    await expect(post).toContainText('To face · starts at a datum plane');
    // From z = 5 up to the ball's underside z = 30 − √(100 − x² − y²) over
    // the 10 × 10 square: 100 · 25 − 4·S(5, 5, 10) = 1589.03 (closed form;
    // the kernel's volume quadrature reads it 9e-3 high).
    await expectFeatureMeasurement(page, post, '1589.0');
    await waitForStillViewport(page);
    await page.keyboard.press('ControlOrMeta+z');
    await expectBodyCount(page, 1);
    expect(errors).toEqual([]);
  }
);
