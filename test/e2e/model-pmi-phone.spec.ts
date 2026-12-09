import {
  addModelPmi,
  addSketchFeature,
  createProjectDocument,
  extrudeSketch
} from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type ModelPmiAnnotation,
  type ModelPmiId
} from '@openzcad/shared';
import type { Locator } from '@playwright/test';
import {
  createProject,
  expect,
  modelPanel,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * #2444: in a 390×844 window the PMI editor's menus show their whole chosen
 * value. In the Objects dock a frame naming a datum that no longer exists
 * cut its Primary datum's "A (undeclared)", and Material condition its
 * "Regardless of size", in light and dark.
 */

/** How much wider the select must be to show its selected text whole. */
function clippedBy(select: Locator): Promise<number> {
  return select.evaluate((element) => {
    // The same select sized to its selected option, beside the original so
    // it takes the same rules; out of flow, so it moves nothing.
    const probe = element.cloneNode(true) as HTMLSelectElement;
    probe.removeAttribute('aria-label');
    probe.setAttribute('aria-hidden', 'true');
    Object.assign(probe.style, {
      position: 'absolute',
      visibility: 'hidden',
      width: 'auto',
      minWidth: '0',
      maxWidth: 'none',
      fieldSizing: 'content'
    });
    element.parentElement!.append(probe);
    probe.value = (element as HTMLSelectElement).value;
    const needed = probe.getBoundingClientRect().width;
    probe.remove();
    return needed - element.getBoundingClientRect().width;
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`PMI editor menus show their chosen value at 390×844 (${colorScheme})`, async ({
    page
  }, testInfo) => {
    test.setTimeout(120_000);
    await page.emulateMedia({ colorScheme });
    const profile = addSketchFeature(
      createProjectDocument('PMI phone', toUserId('user_e2e')),
      {
        name: 'Plate outline',
        plane: 'XY',
        object: {
          objectKind: 'rectangle',
          width: 60,
          height: 40,
          centerX: 0,
          centerY: 0
        }
      }
    );
    const plate = extrudeSketch(profile.document, {
      name: 'Plate',
      sketchId: profile.sketchId,
      distance: 8
    });
    // A position frame naming datum A, whose datum feature is gone.
    const frame: ModelPmiAnnotation = {
      pmiId: 'pmi_phone_frame' as ModelPmiId,
      kind: 'feature-control-frame',
      face: { bodyId: 'body_gone' as BodyId, hash: 1 },
      anchor: { x: 0, y: 0, z: 8 },
      characteristic: 'position',
      amount: 0.1,
      datums: [{ letter: 'A' }]
    };
    const document = addModelPmi(plate.document, { annotation: frame });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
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
    // Opened wide, then narrowed, as objects-browser.spec does: the dock
    // keeps the open entry's editor.
    await page.setViewportSize({ width: 1440, height: 1000 });
    await createProject(page, document.name);
    await revealModelPanel(page, 'Objects');
    const objects = modelPanel(page, 'Objects');
    await objects
      .getByRole('button', { name: 'Position | 0.1 | A', exact: false })
      .first()
      .click();
    const primary = objects.getByRole('combobox', { name: 'Primary datum' });
    const material = objects.getByRole('combobox', {
      name: 'Material condition'
    });
    await expect(primary.locator('option:checked')).toHaveText(
      'A (undeclared)'
    );
    await expect(material.locator('option:checked')).toHaveText(
      'Regardless of size'
    );

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(primary).toBeVisible();
    await primary.scrollIntoViewIfNeeded();
    await page.screenshot({ path: testInfo.outputPath('pmi-editor.png') });
    for (const [name, select] of [
      ['Primary datum', primary],
      ['Material condition', material]
    ] as const) {
      // Before #2444 the menus fell 14px and 36px short of their values.
      expect(
        await clippedBy(select),
        `${name} shows its value`
      ).toBeLessThanOrEqual(0.5);
      const box = await select.boundingBox();
      expect(box!.x + box!.width, `${name} stays on screen`).toBeLessThan(390);
    }
    expect(errors).toEqual([]);
  });
}
