import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  expectBodyCount,
  finishInPlaceCommand,
  MODEL_ONLY,
  pressTool,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * A new Path pattern's copies share its path out. It used to start from the
 * bare number 20 whatever the path: 20 mm, which ran wide copies together
 * and was refused on a short path, or 20 in in an inch project.
 */

async function openDocument(page: Page, document: ProjectDocument) {
  await stubApi(page, { panelLayout: MODEL_ONLY });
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
  await expect(canvas).toHaveAttribute(
    'data-e2e-rendered-bodies',
    String(
      listFeaturesInOrder(document).filter(
        (feature) => feature.data.featureKind === 'primitive'
      ).length
    ),
    { timeout: 30_000 }
  );
  // The view a project opens with is close on the cube, and undoes a Fit
  // pressed before it. Fitted after it, the path is in view as well.
  await waitForStillViewport(page);
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  return canvas;
}

function box(document: ProjectDocument, name: string, side: number) {
  return addPrimitiveFeature(document, {
    name,
    primitiveKind: 'box',
    dimensions: { width: side, height: side, depth: side }
  });
}

type Line = readonly [number, number, number, number];

/** A cube on the ground at the origin, and a sketch of lines beside it. */
function cubeAndPath(
  side: number,
  lines: readonly Line[],
  units: UnitSystem = 'mm'
): ProjectDocument {
  return addSketchFeature(
    box(
      createProjectDocument('Path start', toUserId('user_e2e'), units),
      'Block',
      side
    ),
    {
      name: 'Path',
      planeRef: { type: 'canonical', plane: 'XY', offset: 0 },
      objects: lines.map(([x1, y1, x2, y2]) => ({
        objectKind: 'line' as const,
        x1,
        y1,
        x2,
        y2
      }))
    }
  ).document;
}

/** Where `point` is drawn, in page pixels. */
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

/**
 * Path pattern on the cube, with each line of the sketch clicked, `share` of
 * the way along it: the chips of the lines before must not stand there.
 */
async function startAlong(
  page: Page,
  canvas: Locator,
  lines: readonly Line[],
  share = 0.5
): Promise<Locator> {
  await pressTool(page, /^Path pattern/);
  const bar = page.getByRole('group', { name: 'Path pattern command' });
  await expect(canvas).toHaveAttribute(
    'data-e2e-curve-picker',
    String(lines.length)
  );
  for (const [x1, y1, x2, y2] of lines) {
    await waitForStillViewport(page);
    const at = await projected(canvas, [
      x1 + (x2 - x1) * share,
      y1 + (y2 - y1) * share,
      0
    ]);
    await page.mouse.move(at.x, at.y);
    await page.mouse.click(at.x, at.y);
  }
  return bar;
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
  "a new Path pattern's copies share the path out",
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    // 30 mm cubes 20 mm apart were one block; the path has room for 60.
    const lines: Line[] = [[0, -10, 120, -10]];
    const canvas = await openDocument(page, cubeAndPath(30, lines));
    const bar = await startAlong(page, canvas, lines);
    await expect(page.getByTestId('command-handle-spacing')).toHaveText(
      'Spacing 60 mm'
    );
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 60_000
    });
    await finishInPlaceCommand(page, 'Path pattern');
    await expectBodyCount(page, 1);

    const saved = await exportedDocument(page);
    const pattern = listFeaturesInOrder(saved).at(-1)!;
    expect(pattern.data).toMatchObject({
      featureKind: 'pattern',
      patternKind: 'path',
      count: 3,
      spacing: 60
    });
    // Three whole cubes, the last at the path's far end.
    const adapter = await createExactKernelAdapter();
    const built = (await adapter.syncDocument(saved)).bodyRepresentations[
      pattern.bodyId!
    ]!;
    adapter.dispose();
    expect(built.topology!.faces).toHaveLength(3 * 6);
    expect(built.volume).toBeCloseTo(3 * 30 ** 3, 3);
    expect(built.bbox.max.x - built.bbox.min.x).toBeCloseTo(150, 3);
  }
);

test('a new Path pattern fits a path too short for 20 mm steps', async ({
  page
}) => {
  test.setTimeout(90_000);
  // An L 32 mm long: three copies 20 mm apart were refused as it opened.
  // The far leg first: picked second, the spacing chip can stand over it.
  const lines: Line[] = [
    [20, -4, 20, 8],
    [0, -4, 20, -4]
  ];
  const canvas = await openDocument(page, cubeAndPath(8, lines));
  const bar = await startAlong(page, canvas, lines, 0.9);
  await expect(page.getByTestId('command-handle-spacing')).toHaveText(
    'Spacing 16 mm'
  );
  await expect(bar).toContainText('click a copy to skip it');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 60_000
  });
});

test('a new Path pattern in an inch project is spaced in inches', async ({
  page
}) => {
  test.setTimeout(90_000);
  // Half-inch cubes along 5 in: the bare 20 was 20 in, half a metre.
  const lines: Line[] = [[0, -0.25, 5, -0.25]];
  const canvas = await openDocument(page, cubeAndPath(0.5, lines, 'inch'));
  const bar = await startAlong(page, canvas, lines);
  await expect(page.getByTestId('command-handle-spacing')).toHaveText(
    'Spacing 2.5 in'
  );
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 60_000
  });
});
