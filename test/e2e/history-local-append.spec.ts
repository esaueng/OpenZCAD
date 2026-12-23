import { addDatumPlane, listFeaturesInOrder } from '@openzcad/document-core';
import { FEATURE_SUPPRESSED_METADATA_KEY } from '@openzcad/shared';
import { roundedPlateDocument } from '../support/rounded-plate';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  expectBodyCount,
  modelPanel,
  switchFaceOffsetToTotal
} from './openzcad-fixtures';

/**
 * Selects the plate's +X face (or its -X face) so its offset handle is
 * armed. A push that repeats the last Offset face's face folds into that
 * feature, so a test that needs one new History step per drag alternates.
 */
async function armFaceOffset(canvas: Locator, x: 1 | -1 = 1) {
  const handleAt = () =>
    canvas.evaluate(
      (el) => `${el.dataset.e2eHandleX ?? ''},${el.dataset.e2eHandleY ?? ''}`
    );
  const before = await handleAt();
  await expect
    .poll(() =>
      canvas.evaluate(
        (el, x) =>
          new Promise((resolve) =>
            el.dispatchEvent(
              new CustomEvent('openzcad:e2e-select-planar-face', {
                detail: { normal: { x, y: 0, z: 0 }, resolve }
              })
            )
          ),
        x
      )
    )
    .not.toBeNull();
  // Armed on that face: a handle drawn, and not the one already there.
  await expect
    .poll(async () => {
      const at = await handleAt();
      return at !== ',' && at !== before;
    })
    .toBe(true);
}

/**
 * Drags the armed face handle out by 4 units: one new History step, unless
 * it repeats the last Offset face's face.
 */
async function dragFaceOffset(page: Page, canvas: Locator) {
  const handle = await canvas.evaluate((el) => ({
    x: Number(el.dataset.e2eHandleX),
    y: Number(el.dataset.e2eHandleY),
    dx: Number(el.dataset.e2eHandleDx),
    dy: Number(el.dataset.e2eHandleDy),
    scale: Number(el.dataset.e2eHandlePixelsPerUnit)
  }));
  const bounds = (await canvas.boundingBox())!;
  await page.mouse.move(bounds.x + handle.x, bounds.y + handle.y);
  await page.mouse.down();
  await page.mouse.move(
    bounds.x + handle.x + handle.dx * handle.scale * 4,
    bounds.y + handle.y + handle.dy * handle.scale * 4,
    { steps: 8 }
  );
  await page.mouse.up();
}

/** Imports the rounded plate after `references` suppressed datum planes. */
async function importPlateWithReferences(page: Page, references: number) {
  let { document } = await roundedPlateDocument();
  // Suppressed reference steps lengthen history without altering the solid.
  for (let index = 1; index <= references; index++) {
    document = addDatumPlane(document, {
      name: `Reference ${index}`,
      definition: {
        kind: 'offset',
        source: { type: 'canonical', plane: 'XY', offset: 0 },
        offset: index
      }
    }).document;
    listFeaturesInOrder(document).at(-1)!.metadata = {
      [FEATURE_SUPPRESSED_METADATA_KEY]: true
    };
  }
  await page.goto('/');
  await page.getByRole('button', { name: 'Import project' }).click();
  await page.getByLabel('Import project backup').setInputFiles({
    name: 'history-follow.openzcad',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document,
        files: []
      })
    )
  });
  await expectBodyCount(page, 1);
}

test(
  'local face edits follow history while older reading keeps its place',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await importPlateWithReferences(page, 40);
    const panel = modelPanel(page, 'History');
    const host = panel.locator('.model-panel-body');
    const rows = panel.locator('.feature-row');
    await expect(rows).toHaveCount(41);
    await expect
      .poll(() => host.evaluate((el) => el.scrollHeight > el.clientHeight))
      .toBe(true);
    const canvas = page.locator('.viewer-host canvas');
    // Alternate faces: each drag is then a new History row, never a fold.
    let face: 1 | -1 = -1;
    const arm = () => armFaceOffset(canvas, (face = face === 1 ? -1 : 1));
    const span = () =>
      canvas.evaluate(
        (el) =>
          new Promise<number>((resolve) =>
            el.dispatchEvent(
              new CustomEvent('openzcad:e2e-render-policy', {
                detail: {
                  resolve: (state: {
                    bodyFaces: {
                      worldBounds: { min: number[]; max: number[] };
                    }[];
                  }) => {
                    const box = state.bodyFaces[0]!.worldBounds;
                    resolve(box.max[0]! - box.min[0]!);
                  }
                }
              })
            )
          )
      );
    const drag = () => dragFaceOffset(page, canvas);
    // The distance the newest row records: a drag on the far -X face does
    // not land on exactly 4 units, and the span follows what was recorded.
    const recorded = async () => {
      const text = await rows.last().innerText();
      const match = /([+-]?\d+(?:\.\d+)?) mm/.exec(text);
      expect(match, text).not.toBeNull();
      return Math.abs(Number(match![1]));
    };
    const inside = async () => {
      const a = (await rows.last().boundingBox())!;
      const b = (await host.boundingBox())!;
      return a.y >= b.y && a.y + a.height <= b.y + b.height;
    };
    await arm();
    await drag();
    await expect(rows).toHaveCount(42);
    await expect.poll(span).toBeCloseTo(84, 1);
    await expect.poll(inside).toBe(true);
    await page.screenshot({
      path: test.info().outputPath('history-following.png')
    });
    await arm();
    const bounds = (await host.boundingBox())!;
    await page.mouse.move(
      bounds.x + bounds.width / 2,
      bounds.y + bounds.height / 2
    );
    await page.mouse.wheel(0, -300);
    await expect.poll(inside).toBe(false);
    const before = await host.evaluate((el) => el.scrollTop);
    await drag();
    await expect(rows).toHaveCount(43);
    // A row of its own on the -X face, which widens the plate by its offset.
    await expect(rows.last()).toContainText('Left');
    const second = 84 + (await recorded());
    await expect.poll(span).toBeCloseTo(second, 1);
    await expect
      .poll(() => host.evaluate((el) => el.scrollTop))
      .toBeCloseTo(before, 0);
    const notice = panel.getByRole('button', { name: /Show new operation:/ });
    await expect(notice).toBeVisible();
    const noticeBox = (await notice.boundingBox())!;
    const hostBox = (await host.boundingBox())!;
    // The shortcut has its own footer. It must stay entirely inside the
    // panel without intercepting any part of a visible History row.
    const panelBox = (await panel.boundingBox())!;
    expect(noticeBox.y).toBeGreaterThanOrEqual(hostBox.y + hostBox.height);
    expect(noticeBox.y + noticeBox.height).toBeLessThanOrEqual(
      panelBox.y + panelBox.height
    );
    expect(noticeBox.x).toBeGreaterThanOrEqual(panelBox.x);
    expect(noticeBox.x + noticeBox.width).toBeLessThanOrEqual(
      panelBox.x + panelBox.width
    );
    await page.screenshot({
      path: test.info().outputPath('history-reading-older.png')
    });
    const selection = () =>
      panel
        .locator('.feature-row.selected')
        .evaluateAll((elements) =>
          elements.map((el) => el.getAttribute('data-node-id'))
        );
    const selected = await selection();
    await notice.press('Enter');
    await expect(page.locator('.numeric-keypad')).toHaveCount(0);
    await expect.poll(inside).toBe(true);
    expect(await selection()).toEqual(selected);
    await expect(
      panel.getByRole('button', { name: /Show new operation:/ })
    ).toHaveCount(0);
    // The untouched Total prefill is a cancel/no-op, not another history arrival.
    // (A face starts on Offset, whose field starts empty; Total prefills.)
    await switchFaceOffsetToTotal(page);
    await page.getByTestId('direct-manipulation-value').click();
    const keypad = page.getByRole('dialog', { name: 'Total value' });
    await keypad.getByRole('button', { name: 'Apply total' }).click();
    await expect(keypad).toBeHidden();
    await expect(rows).toHaveCount(43);
    await expect(
      panel.getByRole('button', { name: /Show new operation:/ })
    ).toHaveCount(0);
    // Explicit reveal resumes following subsequent local operations.
    await arm();
    await drag();
    await expect(rows).toHaveCount(44);
    await expect(rows.last()).toContainText('Right');
    await expect.poll(span).toBeCloseTo(second + 4, 1);
    await expect.poll(inside).toBe(true);
    await expect(
      panel.getByRole('button', { name: /Show new operation:/ })
    ).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

test('a new step already in view takes the first click on its row (#2344)', async ({
  page
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  // The reported desktop size: the panel's foot is where a new row lands.
  await page.setViewportSize({ width: 1280, height: 800 });
  await importPlateWithReferences(page, 2);
  const panel = modelPanel(page, 'History');
  const host = panel.locator('.model-panel-body');
  const rows = panel.locator('.feature-row');
  await expect(rows).toHaveCount(3);
  // Reading an older step: History stops following, so an append that
  // would have been out of view is offered rather than scrolled to.
  await rows.nth(1).locator('.feature-row-main').click();
  await expect(rows.nth(1)).toHaveClass(/\bselected\b/);
  // Put the step down again; History still does not follow.
  await page.keyboard.press('Escape');
  await expect(panel.locator('.feature-row.selected')).toHaveCount(0);
  const canvas = page.locator('.viewer-host canvas');
  await armFaceOffset(canvas);
  await dragFaceOffset(page, canvas);
  await expect(rows).toHaveCount(4);
  const added = rows.last();
  const rowBox = (await added.boundingBox())!;
  const hostBox = (await host.boundingBox())!;
  // The new step lies wholly in view at the foot of the list...
  expect(rowBox.y).toBeGreaterThanOrEqual(hostBox.y);
  expect(rowBox.y + rowBox.height).toBeLessThanOrEqual(
    hostBox.y + hostBox.height
  );
  // ...so the point at its middle is the row's, not a floating shortcut's,
  // and the first click there selects it.
  const x = rowBox.x + rowBox.width / 2;
  const y = rowBox.y + rowBox.height / 2;
  expect(
    await page.evaluate(
      ([px, py]) =>
        document.elementFromPoint(px!, py!)?.closest('.feature-row') !== null,
      [x, y]
    )
  ).toBe(true);
  await page.mouse.click(x, y);
  await expect(added).toHaveClass(/\bselected\b/);
  await expect(
    panel.getByRole('button', { name: /Show new operation:/ })
  ).toHaveCount(0);
  expect(errors).toEqual([]);
});
