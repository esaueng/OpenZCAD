import {
  deleteFeatureFromHistory,
  enterCommandValue,
  expect,
  finishInPlaceCommand,
  pressTool,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * #2338: a datum that a later feature still reads cannot be deleted, so
 * History says so up front. It never opens the destructive confirmation,
 * which would promise a delete the command then refuses. The refusal names
 * what reads the datum and stays as a refusal.
 */
test('History refuses a datum delete it cannot run instead of confirming it', async ({
  page
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Datum delete refused');
  await page.getByRole('button', { name: 'New project' }).click();

  // Point 1, then Point 2 offset from it: Point 2 reads Point 1.
  await pressTool(page, /^Point — /);
  const pointBar = page.getByRole('group', { name: 'Point command' });
  await expect(pointBar).toContainText('Drag X, Y, Z');
  await enterCommandValue(page, 'x', '10');
  await finishInPlaceCommand(page, 'Point');
  const first = page.locator('.feature-row', { hasText: 'Point 1' });
  await expect(first).toBeVisible({ timeout: 20_000 });
  await pressTool(page, /^Point — /);
  await expect(pointBar).toContainText('Drag X, Y, Z');
  await page.locator('.feature-row-main', { hasText: 'Point 1' }).click();
  await expect(pointBar).toContainText('from the picked point');
  await enterCommandValue(page, 'z', '5');
  await finishInPlaceCommand(page, 'Point');
  await expect(
    page.locator('.feature-row', { hasText: 'Point 2' })
  ).toBeVisible({ timeout: 20_000 });

  await deleteFeatureFromHistory(page, first);
  await expect(
    page.locator('.workspace-toast.is-refusal', {
      hasText: 'Cannot delete datum point "Point 1"'
    })
  ).toBeVisible();
  await expect(
    page.getByRole('alertdialog', { name: 'Delete “Point 1”?' })
  ).toHaveCount(0);
  await expect(first).toBeVisible();

  expect(errors).toEqual([]);
});
