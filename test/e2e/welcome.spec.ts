import type { Page } from '@playwright/test';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * The first-visit welcome on the Start screen and About OpenZCAD, which
 * keeps its content once the card is closed. E2E builds keep the card off
 * unless the page asks for it, so every other spec on a fresh profile is
 * not stopped by it.
 */
async function requestWelcome(page: Page) {
  await page.addInitScript(() => {
    (window as { __ozWelcome?: boolean }).__ozWelcome = true;
  });
}

const welcomeDialog = (page: Page) =>
  page.getByRole('dialog', { name: 'Welcome to OpenZCAD' });

test(
  'a first visit sees the welcome once, and About keeps it afterwards',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    await requestWelcome(page);
    await page.goto('/');

    const welcome = welcomeDialog(page);
    await expect(welcome).toBeVisible({ timeout: 30_000 });
    await expect(welcome).toContainText('You can find this again in About.');
    await welcome.getByRole('button', { name: 'Close' }).click();
    await expect(welcome).toBeHidden();

    // Its content stays one click away in the column's foot. The hint that
    // says so shares the label's line, so the row does not grow, and it fits
    // inside the row.
    const aboutButton = page.getByRole('button', { name: /About OpenZCAD/ });
    const hint = aboutButton.getByText('Find it here');
    await expect(hint).toBeVisible();
    const row = await aboutButton.evaluate((button) => ({
      height: button.getBoundingClientRect().height,
      minHeight: parseFloat(getComputedStyle(button).minHeight),
      overflow: button.scrollWidth - button.clientWidth
    }));
    expect(row.height).toBe(row.minHeight);
    expect(row.overflow).toBeLessThanOrEqual(0);
    await aboutButton.click();
    const about = page.getByRole('dialog', { name: 'About OpenZCAD' });
    await expect(about).toContainText('Exact parametric modeling');
    await about.getByRole('tab', { name: 'Plans' }).click();
    await expect(about.getByRole('tabpanel')).toContainText('Cloud projects');
    await page.keyboard.press('Escape');
    await expect(about).toBeHidden();

    // Seen once on this device: a reload goes straight to the library.
    await page.reload();
    await expect(page.getByLabel('Project name')).toBeVisible({
      timeout: 30_000
    });
    await expect(welcomeDialog(page)).toHaveCount(0);
  }
);

test('an invitation link is not covered by the welcome, even after Settings closes', async ({
  page
}) => {
  await stubApi(page);
  await requestWelcome(page);
  // A well-formed token: the invitation is taken off the address bar on the
  // app's first render and Settings opens on Account for it.
  await page.goto(`/#invite=${'i'.repeat(43)}`);
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible({ timeout: 30_000 });
  await expect(welcomeDialog(page)).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Close settings and go back to projects' })
    .click();
  await expect(settings).toHaveCount(0);
  // The library has loaded (its empty state is drawn) before the absence
  // is checked, so the card had every chance to appear.
  await expect(page.getByText('No projects yet')).toBeVisible({
    timeout: 30_000
  });
  await expect(welcomeDialog(page)).toHaveCount(0);
});

test('an invitation link opened in the same tab is not covered by an open welcome', async ({
  page
}) => {
  await stubApi(page);
  await requestWelcome(page);
  await page.goto('/');
  await expect(welcomeDialog(page)).toBeVisible({ timeout: 30_000 });
  await page.evaluate((token) => {
    window.location.hash = `invite=${token}`;
  }, 'i'.repeat(43));
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect(welcomeDialog(page)).toHaveCount(0);
});

test('About is reachable from Settings', async ({ page }) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await page.getByRole('button', { name: 'About', exact: true }).click();
  const about = page.getByRole('dialog', { name: 'About OpenZCAD' });
  await expect(about).toContainText('open-source parametric CAD');
  // Settings cannot show the Start screen's card, so it does not offer to.
  await expect(
    about.getByRole('button', { name: 'Show welcome again' })
  ).toHaveCount(0);
});
