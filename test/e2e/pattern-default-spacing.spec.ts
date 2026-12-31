import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  chooseInPlaceOption,
  expectBodyCount,
  finishInPlaceCommand,
  MODEL_ONLY,
  pressTool,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * A new Linear pattern starts wide enough that its copies stand apart. At
 * the fixed 20 mm it used to start from, three copies of a 30 mm box came
 * out as one 70 mm block.
 */

const SIDE = 30;

async function openBox(page: Page) {
  const document: ProjectDocument = addPrimitiveFeature(
    createProjectDocument('Default spacing', toUserId('user_e2e')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: SIDE, height: SIDE, depth: SIDE }
    }
  );
  await page.route('**/api/projects/*/artifacts', (route) =>
    route.fulfill({ json: { artifacts: [] } })
  );
  await page.route('**/api/projects/*/revisions/*', (route) =>
    route.fulfill({ status: 404, json: { error: 'Revision not stored' } })
  );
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
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(document.name);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '1',
    { timeout: 30_000 }
  );
  await page.keyboard.press('f');
  await waitForStillViewport(page);
}

async function exportedDocument(page: Page): Promise<ProjectDocument> {
  const menu = page.locator('details.file-menu');
  await menu.locator('summary').click();
  const pending = page.waitForEvent('download', { timeout: 15_000 });
  await menu.getByRole('button', { name: /Export project/ }).click();
  const download = await pending;
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return (
    JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      document: ProjectDocument;
    }
  ).document;
}

test(
  "a new Linear pattern's copies stand apart",
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openBox(page);

    await pressTool(page, /^Linear pattern/);
    const spacing = page.getByTestId('command-handle-spacing');
    await expect(spacing).toHaveText('Spacing 40 mm');
    // Over a total length the copies stand where they stood.
    await chooseInPlaceOption(
      page,
      'Linear pattern',
      'Spacing',
      'Total length'
    );
    await expect(page.getByTestId('command-handle-total')).toHaveText(
      'Total 80 mm'
    );
    await chooseInPlaceOption(
      page,
      'Linear pattern',
      'Spacing',
      'Between copies'
    );
    await expect(spacing).toHaveText('Spacing 40 mm');
    await finishInPlaceCommand(page, 'Linear pattern');
    await expectBodyCount(page, 1);

    const saved = await exportedDocument(page);
    const pattern = listFeaturesInOrder(saved).at(-1)!;
    expect(pattern.data).toMatchObject({
      featureKind: 'pattern',
      patternKind: 'linear',
      count: 3,
      spacing: 40
    });
    // Three whole boxes, 10 mm between each: nothing met, so nothing fused.
    const adapter = await createExactKernelAdapter();
    const built = (await adapter.syncDocument(saved)).bodyRepresentations[
      pattern.bodyId!
    ]!;
    adapter.dispose();
    expect(built.topology!.faces).toHaveLength(3 * 6);
    expect(built.volume).toBeCloseTo(3 * SIDE ** 3, 3);
    expect(built.bbox.max.x - built.bbox.min.x).toBeCloseTo(110, 3);
  }
);
