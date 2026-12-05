import type { Page } from '@playwright/test';
import { preferCompact } from './compactHelpers';
import { expect, stubAnonymousApi, test } from './openzcad-fixtures';

/**
 * About OpenZCAD on a phone (the 4 Dec 2026 overhaul): a full-screen page
 * inside the safe areas, 44px tabs, and links that stay reachable and
 * fully outlined on a short screen.
 */
test.use({ hasTouch: true, isMobile: true });

async function openAbout(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await preferCompact(page);
  await stubAnonymousApi(page);
  await page.goto('/');
  const welcome = page.getByRole('dialog', { name: 'Welcome to OpenZCAD' });
  const about = page.getByRole('button', { name: /About OpenZCAD/ });
  await expect(welcome.or(about)).toBeVisible({ timeout: 30_000 });
  if (await welcome.isVisible()) {
    await welcome.getByRole('button', { name: 'Close' }).tap();
  }
  await about.scrollIntoViewIfNeeded();
  await about.tap();
  const dialog = page.getByRole('dialog', { name: 'About OpenZCAD' });
  await expect(dialog).toBeVisible();
  return dialog;
}

test(
  'About fills a phone with 44px tabs',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const dialog = await openAbout(page, { width: 390, height: 844 });
    // After its entrance (a short scale-in), the page is the whole screen.
    await expect
      .poll(async () => {
        const box = await dialog.boundingBox();
        return box && [box.x, box.y, box.width, box.height].map(Math.round);
      })
      .toEqual([0, 0, 390, 844]);
    for (const name of ['Overview', 'Plans']) {
      const tab = await dialog.getByRole('tab', { name }).boundingBox();
      expect(tab!.height).toBeGreaterThanOrEqual(44);
    }
    const close = await dialog
      .getByRole('button', { name: 'Close' })
      .boundingBox();
    expect(close!.height).toBeGreaterThanOrEqual(44);
    expect(close!.width).toBeGreaterThanOrEqual(44);
  }
);

test('a short screen scrolls About to its links, and their focus ring shows whole', async ({
  page
}) => {
  const dialog = await openAbout(page, { width: 844, height: 300 });
  const link = dialog.getByRole('link', { name: 'Privacy policy' });
  await link.scrollIntoViewIfNeeded();
  const linkBox = await link.boundingBox();
  expect(linkBox!.height).toBeGreaterThanOrEqual(44);
  // The whole row is on screen once scrolled to: nothing clips it.
  expect(linkBox!.y).toBeGreaterThanOrEqual(0);
  expect(linkBox!.y + linkBox!.height).toBeLessThanOrEqual(300);
  // No ancestor between the row and the page clips its outline.
  const clipped = await link.evaluate((row) => {
    const dialogEl = row.closest('[role="dialog"]');
    for (
      let el = row.parentElement;
      el && el !== dialogEl;
      el = el.parentElement
    ) {
      const style = getComputedStyle(el);
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
        return el.className;
      }
    }
    return null;
  });
  expect(clipped).toBeNull();
});
