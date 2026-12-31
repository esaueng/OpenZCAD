import type { Download, Page } from '@playwright/test';
import {
  clickWorldPoint,
  createPrimitiveInPlace,
  expect,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * Section view cut at a picked face: Pick arms it, a flat face becomes the
 * plane one slider step inside, and the kernel's exact section of that cut
 * is what the DXF export writes.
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

async function selectTopFace(page: Page) {
  const canvas = page.locator('.viewer-host canvas');
  return canvas.evaluate(
    (element) =>
      new Promise<{ center: { x: number; y: number; z: number } } | null>(
        (resolve) => {
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-planar-face', {
              detail: { normal: { x: 0, y: 0, z: 1 }, resolve }
            })
          );
        }
      )
  );
}

test('cuts one step inside a picked top face and exports its exact section', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Face Pick Section');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '40', depth: '30', height: '20' },
    name: 'Plate'
  });
  await expect(
    page.locator('.feature-row-main', { hasText: 'Plate' })
  ).toBeVisible();

  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'true');
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  const status = page.getByRole('contentinfo');

  // Armed, then Escape: the panel stays and the cut is unchanged.
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect(status).toContainText(
    'Section: click a flat face or a plane · Esc cancels'
  );
  await page.keyboard.press('Escape');
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await expect(
    page.getByRole('button', { name: 'Front (XZ plane)' })
  ).toHaveAttribute('aria-pressed', 'true');

  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => selectTopFace(page)).not.toBeNull();
  await expect(pick).toHaveAttribute('aria-pressed', 'false');

  // A pick names the plane, never a selection.
  await expect(page.locator('.pmi-add')).toHaveCount(0);
  // Named by the face, with no axis pressed.
  await expect(page.locator('.rail-section-source strong')).toHaveText(
    /^Face \d+ · .+/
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
  // 20 mm deep along the face's outward normal: a 0.1 mm step, one inside.
  const position = page.getByLabel('Cut position', { exact: true });
  await expect(position).toHaveValue('-0.1');
  await expect(page.locator('.rail-section-state-kind')).toHaveText('Exact', {
    timeout: 30_000
  });
  await expect(status).toContainText('Section view on: Face');

  const exportButton = page.getByRole('button', {
    name: 'Export the section as DXF'
  });
  await expect(exportButton).toBeEnabled();
  const downloadPromise = page.waitForEvent('download');
  await exportButton.click();
  const dxf = await readDownload(await downloadPromise);
  const points = dxfLinePoints(dxf);
  expect(points).toHaveLength(8);
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  // The whole 40 × 30 footprint, just under the top.
  expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(40, 2);
  expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(30, 2);

  // Back onto the face itself, the cut only touches the body.
  await position.fill('0');
  await position.press('Enter');
  await expect(page.locator('.rail-section-state-detail')).toHaveText(
    'The cut lies on the picked face · move it into the body.',
    { timeout: 30_000 }
  );
  await expect(exportButton).toBeDisabled();

  // An axis replaces the face, the nearest one too, and carries how far
  // through the model the cut was: 5 of 20 mm down from the top face is
  // z = 15 on Top.
  await position.fill('-5');
  await position.press('Enter');
  const top = page.getByRole('button', { name: 'Top (XY plane)' });
  await top.click();
  await expect(top).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.rail-section-source strong')).toHaveCount(0);
  await expect(position).toHaveValue('15');
  await expect(page.locator('.rail-section-state-kind')).toHaveText('Exact', {
    timeout: 30_000
  });
});

test('refuses a curved face and stays armed', async ({ page }) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Curved Pick Section');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible();
  await createPrimitiveInPlace(page, 'cylinder');
  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  const canvas = page.locator('.viewer-host canvas');
  await canvas.evaluate((element) =>
    element.dispatchEvent(
      new CustomEvent('openzcad:e2e-select-cylinder', {
        detail: { surface: 'wall' }
      })
    )
  );
  await expect(page.getByRole('contentinfo')).toContainText(
    'Pick a flat face or a plane'
  );
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('button', { name: 'Front (XZ plane)' })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.pmi-add')).toHaveCount(0);
});

test('an armed pick neither resizes on a drag nor outlives a saved view', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Pick Drag Section');
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toBeVisible();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '40', depth: '30', height: '20' },
    name: 'Plate'
  });
  await expect(
    page.locator('.feature-row-main', { hasText: 'Plate' })
  ).toBeVisible();
  await waitForStillViewport(page);
  const before = await selectTopFace(page);
  expect(before).not.toBeNull();
  const top: [number, number, number] = [
    before!.center.x,
    before!.center.y,
    before!.center.z
  ];
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // A view kept with the cut off.
  await page
    .getByRole('toolbar', { name: 'Viewer bar' })
    .getByRole('button', { name: 'Standard views' })
    .click();
  await page.getByRole('button', { name: /Save view/ }).click();
  await page.keyboard.type('Uncut');
  await page.keyboard.press('Enter');
  const goUncut = page.getByRole('button', { name: 'Go to Uncut' });
  await expect(goUncut).toBeVisible();
  await page.keyboard.press('Escape');

  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'true');
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');

  // A drag up the top face along its normal: the face's resize is not
  // offered while the pick only reads faces, and a drag picks nothing.
  await waitForStillViewport(page);
  const [start] = await canvas.evaluate(
    (element, points) =>
      new Promise<{ x: number; y: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points)
            }
          })
        );
      }),
    [[top[0], top[1] - 7.5, top[2]]]
  );
  await page.mouse.move(start!.x, start!.y);
  await page.mouse.down();
  await page.mouse.move(start!.x, start!.y - 90, { steps: 12 });
  await page.mouse.up();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('button', { name: 'Front (XZ plane)' })
  ).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(1_500);
  await expect(page.getByRole('contentinfo')).not.toContainText('Rebuilding');
  const after = await selectTopFace(page);
  expect(after?.center.z).toBeCloseTo(top[2], 6);

  // The same drag over the face selected before Pick: its handle is put
  // away while the pick is armed, so the face does not move either.
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await waitForStillViewport(page);
  await page.mouse.move(start!.x, start!.y);
  await page.mouse.down();
  await page.mouse.move(start!.x, start!.y - 90, { steps: 12 });
  await page.mouse.up();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Escape');
  await expect(pick).toHaveAttribute('aria-pressed', 'false');
  await page.waitForTimeout(1_500);
  await expect(page.getByRole('contentinfo')).not.toContainText('Rebuilding');
  const selectedAfter = await selectTopFace(page);
  expect(selectedAfter?.center.z).toBeCloseTo(top[2], 6);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  // Armed, then the uncut view: the cut goes, and the pick with it, so the
  // next face click is no cut.
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await page
    .getByRole('toolbar', { name: 'Viewer bar' })
    .getByRole('button', { name: 'Standard views' })
    .click();
  await goUncut.click();
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'false');
  await waitForStillViewport(page);
  await clickWorldPoint(page, top);
  await page.waitForTimeout(1_000);
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'false');
});

test('Assemble refuses a section pick and ends one armed in Build', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Assemble Pick Section');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible();
  await createPrimitiveInPlace(page, 'box');
  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'true');
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');

  // Assemble's viewport takes the primary click for its own picks: the
  // pick ends there, and the palette's Pick is disabled, saying why.
  const assemble = page.getByRole('button', { name: 'Assemble', exact: true });
  await assemble.click();
  await expect(assemble).toHaveAttribute('aria-pressed', 'true');
  const field = page.getByRole('combobox', { name: 'Search commands' });
  const options = page.getByRole('listbox', { name: 'Commands' });
  await field.fill('/section pick');
  const row = options.getByRole('option', {
    name: /^Section: pick a face or plane/
  });
  await expect(row).toHaveAttribute('aria-disabled', 'true');
  await expect(row).toContainText('Pick a section plane in Build or View.');
});

test('a held face resize refuses a section pick from the palette', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Held Resize Section');
  await page.getByRole('button', { name: 'New project' }).click();
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toBeVisible();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '40', depth: '30', height: '20' },
    name: 'Plate'
  });
  await expect(
    page.locator('.feature-row-main', { hasText: 'Plate' })
  ).toBeVisible();
  await waitForStillViewport(page);
  const before = await selectTopFace(page);
  expect(before).not.toBeNull();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await waitForStillViewport(page);
  const [start] = await canvas.evaluate(
    (element, points) =>
      new Promise<{ x: number; y: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points)
            }
          })
        );
      }),
    [[before!.center.x, before!.center.y - 7.5, before!.center.z]]
  );

  // The unselected top face's resize, held mid-drag: the palette's Pick
  // is disabled, saying why, since the release writes the new height.
  await page.mouse.move(start!.x, start!.y);
  await page.mouse.down();
  await page.mouse.move(start!.x, start!.y - 40, { steps: 6 });
  const field = page.getByRole('combobox', { name: 'Search commands' });
  const options = page.getByRole('listbox', { name: 'Commands' });
  await field.fill('/section pick');
  const row = options.getByRole('option', {
    name: /^Section: pick a face or plane/
  });
  await expect(row).toHaveAttribute('aria-disabled', 'true');
  await expect(row).toContainText(
    'Let go of the handle, then pick the section plane.'
  );
  await field.press('Enter');
  await page.mouse.up();

  // The release resized the box and picked no section plane.
  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('.rail-section-source strong')).toHaveCount(0);

  // Let go, Pick arms again.
  await field.fill('/section pick');
  await expect(row).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');

  // The drag was the face's resize: its release raised the top.
  await expect
    .poll(async () => (await selectTopFace(page))?.center.z ?? 0, {
      timeout: 30_000
    })
    .toBeGreaterThan(before!.center.z + 1);
  const raised = (await selectTopFace(page))!;
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await waitForStillViewport(page);

  // A resize Escape cancels mid-drag lets Pick arm once the hand lets go.
  const [again] = await canvas.evaluate(
    (element, points) =>
      new Promise<{ x: number; y: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points)
            }
          })
        );
      }),
    [[raised.center.x, raised.center.y - 7.5, raised.center.z]]
  );
  await page.mouse.move(again!.x, again!.y);
  await page.mouse.down();
  await page.mouse.move(again!.x, again!.y - 40, { steps: 6 });
  // Held: the resize's readout shows, so Escape has a drag to cancel.
  const readout = page.locator('.viewer-host .direct-edit-hud');
  await expect(readout).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(readout).toBeHidden();
  await page.mouse.up();
  await field.fill('/section pick');
  await expect(row).not.toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
});
