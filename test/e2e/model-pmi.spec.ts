import {
  clickWorldPoint,
  createPrimitiveInPlace,
  expect,
  modelPanel,
  pickPlanarFace,
  revealModelPanel,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';
import type { Page } from '@playwright/test';

/**
 * D07 slice C (schema v106): model-based definition. Datum A on a box's
 * bottom face and a frame on its top, made parallel to A in Objects; both
 * label the viewport and come back from the saved document after a reload.
 */
test(
  'puts a datum and a feature control frame on the model',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Toleranced block');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '30', depth: '20', height: '10' }
    });
    await expect(
      page.locator('.feature-row-main', { hasText: 'Box' })
    ).toBeVisible();
    await revealModelPanel(page, 'Objects');
    const objects = modelPanel(page, 'Objects');

    // A face Measure reads is clicked, not selected: Objects offers nothing
    // to add to it, then or once Measure closes.
    const measure = page.getByRole('button', { name: /^Measure/ }).first();
    await measure.click();
    await waitForStillViewport(page);
    await clickWorldPoint(page, [15, 10, 10]);
    await expect(page.getByRole('contentinfo')).toContainText('selected');
    await expect(objects.getByText('Selected face:')).toHaveCount(0);
    await measure.click();
    await expect(page.getByRole('contentinfo')).toContainText('Measure off');
    await expect(objects.getByText('Selected face:')).toHaveCount(0);

    // Datum A on the bottom face.
    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: -1 }))
      .not.toBeNull();
    await objects.getByRole('button', { name: 'Datum feature' }).click();
    await expect(
      objects.getByRole('button', { name: 'Datum A', exact: true })
    ).toBeVisible();
    await expect(page.locator('.pmi-label[aria-label="Datum A"]')).toHaveCount(
      1
    );

    // A frame on the top face, made parallel to A.
    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }))
      .not.toBeNull();
    await objects
      .getByRole('button', { name: 'Feature control frame' })
      .click();
    await expect(
      objects.getByRole('button', { name: 'Flatness | 0.1', exact: true })
    ).toBeVisible();
    await objects
      .getByRole('combobox', { name: 'Characteristic' })
      .selectOption('parallelism');
    const frame = objects.getByRole('button', {
      name: 'Parallelism | 0.1 | A',
      exact: true
    });
    await expect(frame).toBeVisible();
    await expect(
      page.locator('.pmi-label[aria-label="Parallelism | 0.1 | A"]')
    ).toHaveCount(1);
    await expect(page.locator('.pmi-label.is-broken')).toHaveCount(0);

    await expect(page.locator('.save-state')).toHaveClass(
      /is-(synced|local)\b/
    );
    await page.reload();
    await revealModelPanel(page, 'Objects');
    const reopened = modelPanel(page, 'Objects');
    await expect(
      reopened.getByRole('button', {
        name: 'Parallelism | 0.1 | A',
        exact: true
      })
    ).toBeVisible({ timeout: 30_000 });
    await expect(
      reopened.getByRole('button', { name: 'Datum A', exact: true })
    ).toBeVisible();
    await expect(page.locator('.pmi-label')).toHaveCount(2);
    expect(errors).toEqual([]);
  }
);

/**
 * #2375: renaming a datum carries every frame naming it, in one undoable
 * step; #2321: a planar face offers no cylindricity.
 */
test(
  'renames a datum with the frames that reference it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Renamed datum block');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '30', depth: '20', height: '10' }
    });
    await expect(
      page.locator('.feature-row-main', { hasText: 'Box' })
    ).toBeVisible();
    await revealModelPanel(page, 'Objects');
    const objects = modelPanel(page, 'Objects');

    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: -1 }))
      .not.toBeNull();
    await objects.getByRole('button', { name: 'Datum feature' }).click();
    await expect(
      objects.getByRole('button', { name: 'Datum A', exact: true })
    ).toBeVisible();

    await expect
      .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }))
      .not.toBeNull();
    await objects
      .getByRole('button', { name: 'Feature control frame' })
      .click();
    const characteristic = objects.getByRole('combobox', {
      name: 'Characteristic'
    });
    // A flat face takes flatness, never cylindricity.
    await expect(
      characteristic.locator('option[value="cylindricity"]')
    ).toHaveJSProperty('disabled', true);
    await characteristic.selectOption('parallelism');
    await expect(
      objects.getByRole('button', {
        name: 'Parallelism | 0.1 | A',
        exact: true
      })
    ).toBeVisible();

    // Datum A becomes F, and the frame follows it.
    await objects.getByRole('button', { name: 'Datum A', exact: true }).click();
    await objects.getByRole('combobox', { name: 'Letter' }).selectOption('F');
    await expect(
      objects.getByRole('button', { name: 'Datum F', exact: true })
    ).toBeVisible();
    await expect(
      objects.getByRole('button', {
        name: 'Parallelism | 0.1 | F',
        exact: true
      })
    ).toBeVisible();
    await expect(page.locator('.pmi-label.is-broken')).toHaveCount(0);

    // One undo restores both.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(
      objects.getByRole('button', { name: 'Datum A', exact: true })
    ).toBeVisible();
    await expect(
      objects.getByRole('button', {
        name: 'Parallelism | 0.1 | A',
        exact: true
      })
    ).toBeVisible();
    await expect(page.locator('.pmi-label.is-broken')).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

/**
 * The area every pair of viewport PMI cards shares, CSS px², the count, and
 * whether every card lies whole inside the label layer (a card pushed past
 * its edge is clipped, as unreadable as a covered one).
 */
async function pmiCardOverlap(page: Page) {
  return page.locator('.pmi-label-frame').evaluateAll((frames) => {
    const boxes = frames.map((frame) => frame.getBoundingClientRect());
    const layer = frames[0]
      ?.closest('.viewer-label-layer')
      ?.getBoundingClientRect();
    const inView =
      !!layer &&
      boxes.every(
        (box) =>
          box.left >= layer.left &&
          box.right <= layer.right &&
          box.top >= layer.top &&
          box.bottom <= layer.bottom
      );
    let shared = 0;
    for (let i = 0; i < boxes.length; i += 1)
      for (let j = i + 1; j < boxes.length; j += 1) {
        const a = boxes[i]!;
        const b = boxes[j]!;
        const width = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const height = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        shared += Math.max(width, 0) * Math.max(height, 0);
      }
    return { cards: boxes.length, shared, inView };
  });
}

/**
 * #2376: two frames on one face anchor at the same point, and their cards
 * were drawn over each other. They stack instead, at desktop and tablet
 * widths and after the camera moves, the raised one with a leader.
 */
test(
  'stacks two frames on one face instead of overlapping them',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.setViewportSize({ width: 1280, height: 800 });
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Stacked frames block');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box', {
      sizes: { width: '30', depth: '20', height: '10' }
    });
    await expect(
      page.locator('.feature-row-main', { hasText: 'Box' })
    ).toBeVisible();
    await revealModelPanel(page, 'Objects');
    const objects = modelPanel(page, 'Objects');

    for (let count = 1; count <= 2; count += 1) {
      await expect
        .poll(() => pickPlanarFace(page, { x: 0, y: 0, z: 1 }))
        .not.toBeNull();
      await objects
        .getByRole('button', { name: 'Feature control frame' })
        .click();
      await expect(page.locator('.pmi-label')).toHaveCount(count);
    }
    await expect(page.locator('.pmi-label.is-broken')).toHaveCount(0);

    for (const size of [
      { width: 1280, height: 800 },
      { width: 820, height: 1180 }
    ]) {
      await page.setViewportSize(size);
      await waitForStillViewport(page);
      await expect
        .poll(() => pmiCardOverlap(page), { message: `${size.width}px` })
        .toEqual({ cards: 2, shared: 0, inView: true });
    }
    await expect(page.locator('.pmi-label-leader:visible')).toHaveCount(1);

    // An orbit (Shift+drag off the model) re-lays the cards for the new view.
    await page.setViewportSize({ width: 1280, height: 800 });
    await waitForStillViewport(page);
    const dot = async () =>
      page
        .locator('.pmi-label')
        .first()
        .evaluate((label) => label.getBoundingClientRect().left);
    const dotBefore = await dot();
    const canvas = page.locator('.viewer-host canvas');
    const bounds = (await canvas.boundingBox())!;
    const x = bounds.x + bounds.width * 0.3;
    const y = bounds.y + bounds.height * 0.2;
    await page.mouse.move(x, y);
    await page.keyboard.down('Shift');
    await page.mouse.down();
    // Vertically: the frames sit on the orbit's vertical axis, which a
    // sideways drag turns about without moving them on screen.
    for (let step = 1; step <= 10; step += 1)
      await page.mouse.move(x + 2 * step, y + 8 * step);
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await waitForStillViewport(page);
    expect(await dot()).not.toBeCloseTo(dotBefore, 0);
    await expect
      .poll(() => pmiCardOverlap(page))
      .toEqual({ cards: 2, shared: 0, inView: true });
    expect(errors).toEqual([]);
  }
);
