import { expect, test } from '@playwright/test';
import {
  createPrimitiveInPlace,
  createProject,
  expectBodyCount,
  seedDismissedWorkspaceTour,
  seedOpenCommandFold,
  stubApi
} from './openzcad-fixtures';

/*
  Menus whose geometry outlived the layout they were written for. Both are
  correct CSS that lands in the wrong place, so no type or unit test sees
  them: the File menu kept a 320px cap after it grew past it,
  and View mode's standard-views panel still opened upward after its bar
  moved to the top of the viewport.
*/

test('the File menu shows every section on a desktop window', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await seedDismissedWorkspaceTour(page);
  await seedOpenCommandFold(page);
  await createProject(page, 'File menu');

  await page.locator('details.file-menu > summary').click();
  const panel = page.locator('.topbar-menu-panel');
  await expect(panel).toBeVisible();
  const { clientHeight, scrollHeight } = await panel.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight
  }));
  expect(scrollHeight).toBeLessThanOrEqual(clientHeight);
  // Stored files closes the menu now that the support exports live in
  // Settings › Advanced; its last line is the menu's last.
  await expect(
    panel.getByText('No archived imports or exports yet.')
  ).toBeInViewport();
  await expect(panel.getByText('Troubleshooting')).toHaveCount(0);
});

test('View mode opens its standard views inside the window', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await seedDismissedWorkspaceTour(page);
  await seedOpenCommandFold(page);
  await createProject(page, 'Views panel');
  await createPrimitiveInPlace(page, 'box');
  await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();

  await page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: 'View' })
    .click();
  await page
    .locator('.view-mode-bar')
    .getByRole('button', { name: 'Standard views' })
    .click();
  const front = page
    .locator('.view-mode-views-panel')
    .getByRole('button', { name: 'Front' });
  // Opened upward it sat at -67px: Front was off the top of the window.
  await expect(front).toBeInViewport({ ratio: 1 });
  await front.click();
  await expect(page.locator('.view-mode-views-panel')).toHaveCount(0);
});

test('every mode has Undo and Redo on its bar', async ({ page }) => {
  // The desktop had them in Build alone: an edit made in Tweak, or a part
  // placed in Assemble, could be taken back only with the key.
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await seedDismissedWorkspaceTour(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expectBodyCount(page, 1);
  const modes = page.getByRole('group', { name: 'Workspace mode' });
  const step = (name: 'Undo' | 'Redo') =>
    page.getByRole('button', { name, exact: true });
  for (const mode of ['View', 'Assemble', 'Draw', 'Tweak']) {
    await modes.getByRole('button', { name: mode, exact: true }).click();
    await expect(step('Undo'), `${mode} has Undo`).toBeInViewport();
    await expect(step('Redo'), `${mode} has Redo`).toBeInViewport();
  }

  const width = page.getByRole('textbox', { name: 'Expression for width' });
  await width.fill('90');
  await width.press('Enter');
  await expect(step('Undo')).toHaveAttribute('aria-disabled', 'false');
  // Each workspace steps its own edits: Assemble leaves this one alone.
  await modes.getByRole('button', { name: 'Assemble', exact: true }).click();
  await expect(step('Undo')).toHaveAttribute('aria-disabled', 'true');
  await modes.getByRole('button', { name: 'Tweak', exact: true }).click();
  await step('Undo').click();
  await expect(width).toHaveValue('80');
  await expect(step('Redo')).toHaveAttribute('aria-disabled', 'false');
  await step('Redo').click();
  await expect(width).toHaveValue('90');
});
