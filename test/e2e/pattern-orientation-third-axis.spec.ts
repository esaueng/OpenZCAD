import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import {
  toUserId,
  type FeatureNode,
  type ProjectDocument
} from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  clickWorldPoint,
  enterCommandValue,
  expectBodyCount,
  finishInPlaceCommand,
  MODEL_ONLY,
  pickPlanarFace,
  revealModelPanel,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * M02 (schema v159), with U11's pick-and-drag interaction: a Grid pattern
 * given a third direction in Options drags its layer spacing and skips a
 * copy of the second layer by its chip; a Circular pattern set to Uniform
 * keeps each copy's orientation. Both survive undo, redo and reload.
 */

async function openBlock(
  page: Page,
  size: { x: number; y: number; z: number }
): Promise<{ canvas: Locator }> {
  const document: ProjectDocument = addPrimitiveFeature(
    createProjectDocument('Orientation and layers', toUserId('user_e2e')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: size.x, height: size.y, depth: size.z }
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
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
    timeout: 30_000
  });
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  return { canvas };
}

async function startTool(page: Page, tool: RegExp, title: string) {
  const moreTools = page.getByRole('button', { name: /^More tools/ });
  if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
    await moreTools.click();
  }
  await page.getByRole('button', { name: tool }).click();
  const bar = page.getByRole('group', { name: `${title} command` });
  await expect(bar).toBeVisible();
  if ((await moreTools.getAttribute('aria-expanded')) === 'true') {
    await moreTools.click();
  }
  return bar;
}

async function exportedDocument(page: Page): Promise<ProjectDocument> {
  const menu = page.locator('details.file-menu');
  await menu.locator('summary').click();
  const pending = page.waitForEvent('download', { timeout: 15_000 });
  await menu.getByRole('button', { name: /Export project/ }).click();
  const download = await pending;
  if ((await menu.getAttribute('open')) !== null) {
    await menu.locator('summary').click();
  }
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return (
    JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      document: ProjectDocument;
    }
  ).document;
}

async function projected(
  canvas: Locator,
  point: [number, number, number]
): Promise<{ x: number; y: number }> {
  return canvas.evaluate(
    (element, points) =>
      new Promise<{ x: number; y: number }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points[0]!)
            }
          })
        );
      }),
    [point]
  );
}

async function commandHandle(
  canvas: Locator,
  valueId: string
): Promise<{ x: number; y: number; value: number } | null> {
  return canvas.evaluate(
    (element, id) =>
      element.dataset.e2eCommandHandles
        ? ((
            JSON.parse(element.dataset.e2eCommandHandles) as Record<
              string,
              { x: number; y: number; value: number }
            >
          )[id] ?? null)
        : null,
    valueId
  );
}

function patterns(document: ProjectDocument): FeatureNode[] {
  return listFeaturesInOrder(document).filter(
    (feature) => feature.data.featureKind === 'pattern'
  );
}

/** Undo removes the pattern, Redo restores it, and a reload keeps it. */
async function survivesUndoRedoReload(page: Page, row: RegExp) {
  const history = page.locator('.feature-row', { hasText: row });
  await expect(history).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'History 1' })).toBeVisible();
  await expect(history).toHaveCount(0);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await expect(page.locator('.save-state')).not.toHaveClass(/is-saving/);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible({
    timeout: 30_000
  });
  await revealModelPanel(page, 'History');
  await expect(history).toBeVisible({ timeout: 30_000 });
  await expectBodyCount(page, 1);
}

test(
  'a Grid pattern stacks layers along a third direction and skips one by its chip',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(240_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    const { canvas } = await openBlock(page, { x: 10, y: 10, z: 10 });

    const bar = await startTool(page, /^Grid pattern/, 'Grid pattern');
    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }), {
        timeout: 60_000
      })
      .not.toBeNull();
    const options = bar.getByLabel('Grid pattern options');
    await options.click();
    const third = bar.locator('section[aria-label="Third"]');
    await third.getByRole('radio', { name: 'Z', exact: true }).click();
    await expect(
      third.getByRole('radio', { name: 'Between layers' })
    ).toHaveAttribute('aria-checked', 'true');
    await options.click();
    await enterCommandValue(page, 'count', '2');
    await enterCommandValue(page, 'count2', '2');

    // The Z arrow drags the layer spacing off its first 20.
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press('f');
    await waitForStillViewport(page);
    const grip = (await commandHandle(canvas, 'spacing3'))!;
    expect(grip.value).toBe(20);
    const target = await projected(canvas, [5, 5, 5 + 32]);
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    await page.mouse.move(target.x, target.y, { steps: 16 });
    await page.mouse.up();
    await expect
      .poll(async () => (await commandHandle(canvas, 'spacing3'))?.value ?? 0)
      .toBeGreaterThan(25);

    // The second layer's far copy wears its own chip, labelled past the
    // first layer's.
    const chip = page.getByTestId('command-handle-instance:1-1-1');
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(chip).toHaveAttribute('aria-pressed', 'false');
    await finishInPlaceCommand(page, 'Grid pattern');
    await expectBodyCount(page, 1);

    const saved = await exportedDocument(page);
    const [pattern] = patterns(saved);
    expect(pattern?.data).toMatchObject({
      patternKind: 'grid',
      count: 2,
      count2: 2,
      axis3: 'z',
      count3: 2,
      skippedInstances: ['1-1-1']
    });
    const spacing3 =
      pattern?.data.featureKind === 'pattern' ? pattern.data.spacing3 : null;
    expect(typeof spacing3 === 'number' && spacing3 > 25 && spacing3 < 45).toBe(
      true
    );
    await revealModelPanel(page, 'History');
    await survivesUndoRedoReload(page, /2 × 2 × 2 · 1 skipped/);
  }
);

test(
  'a Circular pattern set to Uniform keeps each copy square to the original',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(240_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openBlock(page, { x: 30, y: 10, z: 10 });

    const bar = await startTool(page, /^Circular pattern/, 'Circular pattern');
    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }), {
        timeout: 60_000
      })
      .not.toBeNull();
    await expect(bar).toContainText('Pick an axis');
    // The Z axis line stands on the block's corner, above it.
    await clickWorldPoint(page, [0, 0, 14]);
    await expect(bar).toContainText('Drag the angle');
    // Four copies first: the default six, kept square, would overlap some
    // neighbours and only touch others, which the overlap fuse refuses.
    await enterCommandValue(page, 'count', '4');
    const options = bar.getByLabel('Circular pattern options');
    await options.click();
    await bar.getByRole('radio', { name: 'Uniform' }).click();
    await options.click();
    await finishInPlaceCommand(page, 'Circular pattern');
    await expectBodyCount(page, 1);
    await expect(page.getByRole('contentinfo')).not.toContainText(
      /cannot|did not build|Union produced/
    );

    const saved = await exportedDocument(page);
    const [pattern] = patterns(saved);
    expect(pattern?.data).toMatchObject({
      patternKind: 'circular',
      count: 4,
      axis: 'z',
      angleDeg: 360,
      orientation: 'uniform'
    });
    await revealModelPanel(page, 'History');
    await survivesUndoRedoReload(page, /× 4 uniform/);
  }
);
