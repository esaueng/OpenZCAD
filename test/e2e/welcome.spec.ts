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

    // Its content stays one click away in the column's foot.
    await page.getByRole('button', { name: /About OpenZCAD/ }).click();
    const about = page.getByRole('dialog', { name: 'About OpenZCAD' });
    await expect(about).toContainText('Exact parametric modeling');
    await about.getByRole('tab', { name: 'Plans' }).click();
    await expect(about.getByRole('table')).toContainText('Cloud projects');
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

test('a link that opens something of its own is not covered by the welcome', async ({
  page
}) => {
  await stubApi(page);
  await requestWelcome(page);
  await page.goto('/#invite=not-a-real-token');
  await expect(page.getByLabel('Project name')).toBeVisible({
    timeout: 30_000
  });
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
