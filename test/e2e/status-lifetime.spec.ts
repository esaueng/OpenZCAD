import {
  createPrimitiveInPlace,
  expect,
  openActivityLogFromSettings,
  stubApi,
  test
} from './openzcad-fixtures';
import { STATUS_LIFETIME_MS } from '../../apps/web/src/lib/statusLifetime';
import { WORKSPACE_MODE_OPTIONS } from '../../apps/web/src/lib/topBarPresentation';

test(
  'workspace modes explain themselves on demand without bottom banners',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Quiet workspace modes');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'cylinder');

    const modes = page.getByRole('group', { name: 'Workspace mode' });
    const status = page.locator('.workspace-toast-body');
    // Match the recording's rapid switches, then return from Draw to Build.
    for (const label of ['Tweak', 'View', 'Build', 'Draw', 'Build']) {
      const button = modes.getByRole('button', { name: label, exact: true });
      await button.click();
      await expect(button).toHaveAttribute('aria-pressed', 'true');
      await expect(status).toHaveClass(/quiet/);
      await expect(page.locator('.toast')).toHaveCount(0);
    }

    // Pointer help stays by the controls; keyboard users get the same text
    // without changing modes, and Escape dismisses it without moving focus.
    for (const { label, hint } of WORKSPACE_MODE_OPTIONS) {
      const button = modes.getByRole('button', { name: label, exact: true });
      await button.hover();
      await expect(page.getByRole('tooltip')).toContainText(hint);
      const description = page
        .getByRole('tooltip')
        .locator('.tooltip-description');
      expect(
        await description.evaluate(
          (element) => element.scrollWidth <= element.clientWidth
        )
      ).toBe(true);
      await page.mouse.move(10, 200);
      await button.focus();
      // Real keyboard navigation establishes :focus-visible; a programmatic
      // focus after hovering deliberately does not open the shared tooltip.
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await expect(page.getByRole('tooltip')).toContainText(hint);
      await page.keyboard.press('Escape');
      await expect(page.getByRole('tooltip')).toHaveCount(0);
      await expect(button).toBeFocused();
      await button.blur();
    }
    await expect(
      modes.getByRole('button', { name: 'Build', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    await expect(status).toHaveClass(/quiet/);
  }
);

/**
 * The status line used to keep whatever it last said for the rest of the
 * session: "Selection cleared." was still up after the next face pick, and
 * "Checking geometry…" after the drag it described was cancelled. Now a
 * message is retired by the next change of selection and expires on its own
 * after its lifetime; only mode text stays.
 */
test('status messages are retired by the next selection and expire on their own', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Quiet Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');

  const statusLine = page.locator('.workspace-toast-body');
  await expect(statusLine).toContainText('Added box.');

  // Selecting the body retires the command message; the pick's own message
  // takes its place rather than sitting beside a stale one.
  await page.locator('.body-row-main').first().click();
  await expect(statusLine).not.toContainText('Added box.');

  // Left alone, an informational message goes quiet after its lifetime and
  // the bar reads as nothing happening, but the log still has it.
  await expect(statusLine).toHaveClass(/quiet/, {
    timeout: STATUS_LIFETIME_MS + 5_000
  });
  const log = await openActivityLogFromSettings(page);
  await expect(log).toContainText('Added box.');
  await page.keyboard.press('Escape');

  // Mode text describes where the user still is, so it never expires.
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(statusLine).toContainText('Sketching on the XY plane');
  await page.waitForTimeout(STATUS_LIFETIME_MS + 500);
  await expect(statusLine).toContainText('Sketching on the XY plane');
});

/** The pick's card over the bar already names the body and counts the pick. */
test('a bare count of the selection is read out, not drawn over the pick', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('One notice');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  const toast = page.locator('.workspace-toast');
  await expect(toast).not.toHaveClass(/hidden/);
  await expect(toast).toContainText('Added box.');

  await page.locator('.body-row-main').first().click();
  await expect(page.locator('.workspace-hint.is-selection')).toBeVisible();
  await expect(page.getByRole('contentinfo')).toContainText('1 body selected.');
  await expect(toast).toHaveClass(/hidden/);

  // What the heading does not say is still a notice.
  await page.keyboard.press('Escape');
  await expect(page.locator('.workspace-hint.is-selection')).toHaveCount(0);
  await expect(toast).not.toHaveClass(/hidden/);
});

test('a joint card’s first step goes with the card', async ({ page }) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Scissors/ }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: 'Assemble', exact: true })
    .click();
  const line = page.locator('.workspace-toast-body');
  await page.keyboard.press('j');
  await expect(line).toContainText('Joint · pick the part that moves.');
  await page.keyboard.press('Escape');
  await expect(line).not.toContainText('Joint ·', { timeout: 2_000 });
});

test.describe('a tablet with no keys', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 1180, height: 820 }
  });

  test('the search bar at rest names no key', async ({ page }) => {
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('No keys');
    await page.getByRole('button', { name: 'New project' }).click();
    const resting = page.locator('.command-bar-lane .workspace-hint-text');
    await expect(resting).toBeVisible({ timeout: 60_000 });
    await expect
      .poll(() => resting.evaluate((node: HTMLElement) => node.innerText))
      .toBe('Search commands');
  });
});
