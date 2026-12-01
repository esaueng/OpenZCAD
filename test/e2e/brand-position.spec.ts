import type { Page } from '@playwright/test';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * The logo and the wordmark hold one spot on every desktop screen: the
 * library, the workspace and Settings. The library's head once stretched
 * with its grid row and carried the logo 6px down after the projects
 * loaded, and the library and Settings started it 3px and 6px off the
 * workspace's.
 */

interface BrandSpot {
  markX: number;
  markY: number;
  wordX: number;
  wordY: number;
}

async function brandSpot(page: Page, scope: string): Promise<BrandSpot> {
  const brand = page.locator(`${scope} .brand`).first();
  await expect(brand).toBeVisible();
  return brand.evaluate((el) => {
    const mark = el.querySelector('svg')!.getBoundingClientRect();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let word: Text | null = null;
    while (walker.nextNode()) {
      if (walker.currentNode.textContent?.includes('OpenZCAD')) {
        word = walker.currentNode as Text;
        break;
      }
    }
    const range = document.createRange();
    range.selectNodeContents(word!);
    const text = range.getBoundingClientRect();
    return { markX: mark.x, markY: mark.y, wordX: text.x, wordY: text.y };
  });
}

test('the logo sits on the same pixels in the library, the workspace and Settings', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await page.goto('/');
  await expect(page.locator('.start-library')).toBeVisible();
  // Let the column fill: the stretch came after the first frame.
  await page.waitForTimeout(300);
  const library = await brandSpot(page, '.start-brand');

  await page.getByLabel('Project name').fill('Brand Spot');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.breadcrumb')).toBeVisible();
  const workspace = await brandSpot(page, '.topbar');

  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = await brandSpot(page, '.settings-nav-head');

  for (const spot of [library, settings]) {
    expect(spot.markX).toBeCloseTo(workspace.markX, 0);
    expect(spot.markY).toBeCloseTo(workspace.markY, 0);
    expect(spot.wordX).toBeCloseTo(workspace.wordX, 0);
    expect(spot.wordY).toBeCloseTo(workspace.wordY, 0);
  }
});
