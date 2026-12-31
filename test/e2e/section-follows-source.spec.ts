import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  deleteFeatureFromHistory,
  expect,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * A cut on a picked face follows the face through a rebuild, at the same
 * distance from it, and is cut exactly there. When the face is gone the
 * cut stays where it was, the section panel says so, and Re-pick arms a
 * new pick.
 */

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

test('a face cut follows a height edit and stays when the face is gone', async ({
  page
}) => {
  test.setTimeout(180_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Section Follows Face');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible();
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '40', depth: '30', height: '20' },
    name: 'Plate'
  });
  // A second, lower body beside it, so a cut is left to show once the
  // Plate is gone.
  await createPrimitiveInPlace(page, 'box', {
    sizes: { width: '30', depth: '30', height: '10' },
    at: { x: 80 },
    name: 'Base'
  });
  const plateRow = page.locator('.feature-row-main', { hasText: 'Plate' });
  await expect(plateRow).toBeVisible();
  await expect(
    page.locator('.feature-row-main', { hasText: 'Base' })
  ).toBeVisible();

  const sectionButton = page.getByRole('button', { name: /^Section view/ });
  await sectionButton.click();
  await expect(sectionButton).toHaveAttribute('aria-pressed', 'true');
  const pick = page.getByRole('button', {
    name: 'Pick a face or plane to cut on'
  });
  await pick.click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  // The Plate is the first body: its top face, 20 up.
  await expect
    .poll(async () => (await selectTopFace(page))?.center.z ?? null)
    .toBe(20);
  await expect(pick).toHaveAttribute('aria-pressed', 'false');

  const source = page.locator('.rail-section-source strong');
  await expect(source).toHaveText(/^Face \d+ · Plate/);
  const label = await source.textContent();
  const position = page.getByLabel('Cut position', { exact: true });
  const ends = page.locator('.rail-section-ends span');
  const state = page.locator('.rail-section-state-kind');
  // One 0.1 mm step under the top face; the slider spans both bodies below
  // it, down to the floor 20 under the face.
  await expect(position).toHaveValue('-0.1');
  await expect(ends).toHaveText(['-20', '0']);
  await expect(state).toHaveText('Exact', { timeout: 30_000 });

  // The Plate grows to 30 tall: its top face, and the cut with it, rise 10.
  const inspector = page.getByRole('region', { name: 'Feature inspector' });
  await plateRow.click();
  await inspector.getByRole('textbox', { name: 'Height (Z)' }).fill('30');
  await inspector.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('contentinfo')).toContainText('Edited Plate');
  // Still 0.1 under the face, which is now 30 above the floor. A cut left
  // on the old plane would span -30 to 10 here.
  await expect(ends).toHaveText(['-30', '0'], { timeout: 30_000 });
  await expect(position).toHaveValue('-0.1');
  await expect(source).toHaveText(label!);
  await expect(state).toHaveText('Exact', { timeout: 30_000 });
  await expect(page.locator('.rail-section-state-detail')).not.toContainText(
    'is gone'
  );
  await page.keyboard.press('Escape');

  // The Plate is deleted: its face is gone, and the cut stays on its plane,
  // 30 up, above the Base.
  await deleteFeatureFromHistory(
    page,
    page.locator('.feature-row', { has: plateRow })
  );
  await expect(plateRow).toHaveCount(0);
  const note = page.locator('.rail-section-state-detail');
  await expect(note).toHaveText(
    `${label} is gone · the cut stays where it was.`,
    { timeout: 30_000 }
  );
  await expect(source).toHaveText(label!);
  await expect(position).toHaveValue('-0.1');
  // The slider runs from the Base's floor out to the kept cut, its thumb
  // at the cut rather than pinned at the Base's top, 20 under it.
  await expect(ends).toHaveText(['-30', '-0.1']);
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

  // Re-pick arms Pick; a face of the Base takes the note away.
  await page.getByRole('button', { name: 'Re-pick' }).click();
  await expect(pick).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('contentinfo')).toContainText(
    'Section: click a flat face or a plane · Esc cancels'
  );
  await expect(page.getByRole('button', { name: 'Re-pick' })).toHaveCount(0);
  await expect
    .poll(async () => (await selectTopFace(page))?.center.z ?? null)
    .toBe(10);
  await expect(source).toHaveText(/^Face \d+ · Base/);
  await expect(note).not.toContainText('is gone');
  await expect(state).toHaveText('Exact', { timeout: 30_000 });
});
