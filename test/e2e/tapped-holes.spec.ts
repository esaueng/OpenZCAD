import {
  addPrimitiveFeature,
  createProjectDocument,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  expectBodyCount,
  finishInPlaceCommand,
  MODEL_ONLY,
  revealModelPanel,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * M01 tapped holes, with U11's pick-and-drag interaction: the Hole tool
 * takes the block's top face where it is clicked, Options choose ISO metric,
 * M6, Tap drill and Tapped, and the thread's arrow is dragged short of the
 * blind bore. The M15 thread generator cuts it. Nothing is typed.
 */

const BLOCK = { x: 40, y: 30, z: 20 };
const ENTRY: [number, number, number] = [20, 15, BLOCK.z];

async function openBlock(page: Page): Promise<Locator> {
  const document: ProjectDocument = addPrimitiveFeature(
    createProjectDocument('Tapped hole', toUserId('user_e2e')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: BLOCK.x, height: BLOCK.y, depth: BLOCK.z }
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
  return canvas;
}

/** Clicks the block's top face at the middle, as the viewport's pick does. */
async function pickTop(canvas: Locator): Promise<boolean> {
  return canvas.evaluate(
    (element, point) =>
      new Promise<boolean>((resolve) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-planar-face', {
            detail: {
              normal: { x: 0, y: 0, z: 1 },
              point: { x: point[0], y: point[1], z: point[2] },
              select: true,
              resolve: (selection: unknown) => resolve(selection !== null)
            }
          })
        )
      ),
    ENTRY
  );
}

/** Choose an Options choice, shown as segments or, when crowded, a menu. */
async function choose(bar: Locator, label: string, choice: string) {
  const segments = bar.getByRole('radiogroup', { name: label });
  if ((await segments.count()) > 0) {
    await segments.getByRole('radio', { name: choice, exact: true }).click();
    return;
  }
  await bar
    .getByRole('combobox', { name: label })
    .selectOption({ label: choice });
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

/** A command handle's ball on screen, and the value it stands at. */
async function commandHandle(
  canvas: Locator,
  valueId: string
): Promise<{ x: number; y: number; value: number; text?: string } | null> {
  return canvas.evaluate(
    (element, id) =>
      element.dataset.e2eCommandHandles
        ? ((
            JSON.parse(element.dataset.e2eCommandHandles) as Record<
              string,
              { x: number; y: number; value: number; text?: string }
            >
          )[id] ?? null)
        : null,
    valueId
  );
}

test(
  'a tapped M6 Hole: its thread dragged short of the blind bore',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    const canvas = await openBlock(page);

    const moreTools = page.getByRole('button', { name: /^More tools/ });
    if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
      await moreTools.click();
    }
    await page.getByRole('button', { name: /^Hole/ }).click();
    const bar = page.getByRole('group', { name: 'Hole command' });
    await expect(bar).toBeVisible();
    if ((await moreTools.getAttribute('aria-expanded')) === 'true') {
      await moreTools.click();
    }
    await expect.poll(() => pickTop(canvas), { timeout: 60_000 }).toBe(true);

    await bar.locator('summary').click();
    await choose(bar, 'Depth', 'Blind');
    await choose(bar, 'Standard', 'ISO metric');
    await choose(bar, 'Screw', 'M6');
    await choose(bar, 'For', 'Tap drill');
    await choose(bar, 'Thread', 'Tapped');
    await bar.locator('summary').click();
    await expect(bar).toContainText('M6×1 tap drill ⌀ 5');

    // Both arrows hang 10 mm down the bore: the depth's from the entry, the
    // thread's beside it. A millimetre down the bore is the depth arrow's
    // tenth on screen; drag the thread's up by four of them.
    await expect.poll(() => commandHandle(canvas, 'tapLength')).not.toBeNull();
    const depth = (await commandHandle(canvas, 'depth'))!;
    const thread = (await commandHandle(canvas, 'tapLength'))!;
    expect(depth.value).toBe(10);
    expect(thread.value).toBe(10);
    const entry = await projected(canvas, ENTRY);
    const perMm = {
      x: (depth.x - entry.x) / 10,
      y: (depth.y - entry.y) / 10
    };
    await page.mouse.move(thread.x, thread.y);
    await page.mouse.down();
    await page.mouse.move(thread.x - perMm.x * 4, thread.y - perMm.y * 4, {
      steps: 16
    });
    await page.mouse.up();
    await expect
      .poll(async () => (await commandHandle(canvas, 'tapLength'))?.value ?? 10)
      .toBeLessThan(8);
    const length = (await commandHandle(canvas, 'tapLength'))!.value;
    expect(length).toBeGreaterThan(4);
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 60_000
    });
    await finishInPlaceCommand(page, 'Hole');
    await expectBodyCount(page, 1);

    const saved = await exportedDocument(page);
    const hole = listFeaturesInOrder(saved).find(
      (feature) => feature.data.featureKind === 'hole'
    );
    expect(hole?.data).toMatchObject({
      depthMode: 'blind',
      depth: 10,
      diameter: 5,
      standard: { system: 'iso', size: 'M6', kind: 'tap-drill' }
    });
    const tapped = (hole!.data as { tapped?: { length?: number } }).tapped;
    expect(tapped?.length).toBeCloseTo(length, 6);
    await revealModelPanel(page, 'History');
    await expect(
      page.locator('.feature-row', { hasText: 'M6×1 tapped' })
    ).toBeVisible();
    // The thread built: only print advice, no refusal.
    await expect(page.getByRole('contentinfo')).not.toContainText(
      'build failed'
    );
  }
);

test(
  'a tapped M8 through the 20 mm block: its thread arrow reads the whole bore, not the blind depth',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    const canvas = await openBlock(page);

    const moreTools = page.getByRole('button', { name: /^More tools/ });
    if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
      await moreTools.click();
    }
    await page.getByRole('button', { name: /^Hole/ }).click();
    const bar = page.getByRole('group', { name: 'Hole command' });
    await expect(bar).toBeVisible();
    if ((await moreTools.getAttribute('aria-expanded')) === 'true') {
      await moreTools.click();
    }
    await expect.poll(() => pickTop(canvas), { timeout: 60_000 }).toBe(true);

    // Depth stays Through all: the blind depth (10 mm) is inactive.
    await bar.locator('summary').click();
    await choose(bar, 'Standard', 'ISO metric');
    await choose(bar, 'Screw', 'M8');
    await choose(bar, 'For', 'Tap drill');
    await choose(bar, 'Thread', 'Tapped');
    await bar.locator('summary').click();
    await expect(bar).toContainText('M8×1.25 tap drill ⌀ 6.8');

    // U01: the arrow reaches the block's far side and its chip shows no
    // number until one is set: Done threads the whole bore.
    await expect
      .poll(async () => (await commandHandle(canvas, 'tapLength'))?.text)
      .toBe('Thread whole bore');
    const thread = (await commandHandle(canvas, 'tapLength'))!;
    expect(thread.value).toBeCloseTo(BLOCK.z, 6);
    expect(await commandHandle(canvas, 'depth')).toBeNull();
    // Its keypad opens empty, so Enter cannot store the arrow's estimate;
    // Escape leaves the thread untouched.
    await page.getByTestId('command-handle-tapLength').click();
    const keypad = page.locator('.numeric-keypad');
    await expect(keypad).toBeVisible();
    await expect(keypad.locator('input')).toHaveValue('');
    await keypad.locator('input').press('Escape');
    await expect(keypad).toHaveCount(0);
    await expect(bar).toBeVisible();
    await expect
      .poll(async () => (await commandHandle(canvas, 'tapLength'))?.text)
      .toBe('Thread whole bore');

    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 60_000
    });
    await finishInPlaceCommand(page, 'Hole');
    await expectBodyCount(page, 1);

    const saved = await exportedDocument(page);
    const hole = listFeaturesInOrder(saved).find(
      (feature) => feature.data.featureKind === 'hole'
    );
    expect(hole?.data).toMatchObject({
      depthMode: 'through',
      standard: { system: 'iso', size: 'M8', kind: 'tap-drill' },
      tapped: {}
    });
    // The whole bore, which test/tapped-holes.test.ts proves is the 20 mm
    // plate's thickness on the exact build.
    expect(
      (hole!.data as { tapped?: { length?: unknown } }).tapped
    ).not.toHaveProperty('length');
    await expect(page.getByRole('contentinfo')).not.toContainText(
      'build failed'
    );
  }
);
