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
  wordW: number;
}

function readSpot(el: Element): BrandSpot {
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
  return {
    markX: mark.x,
    markY: mark.y,
    wordX: text.x,
    wordY: text.y,
    wordW: text.width
  };
}

/** The spot once the fonts are in and two reads 150ms apart agree. */
async function settledSpot(page: Page, scope: string): Promise<BrandSpot> {
  const brand = page.locator(`${scope} .brand`).first();
  await expect(brand).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  let last = '';
  let spot: BrandSpot | undefined;
  await expect
    .poll(
      async () => {
        spot = await brand.evaluate(readSpot);
        const key = JSON.stringify(spot);
        const stable = key === last;
        last = key;
        return stable;
      },
      { intervals: [150] }
    )
    .toBe(true);
  return spot!;
}

// Below 1200px the workspace folds its wordmark to the mark alone, so 900px
// compares the mark; 1440px must show the wordmark everywhere and compare it.
for (const { width, wordmark } of [
  { width: 1440, wordmark: true },
  { width: 900, wordmark: false }
]) {
  test(`the logo sits on the same pixels in the library, the workspace and Settings at ${width}px`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page);
    await page.goto('/');
    await expect(page.locator('.start-library')).toBeVisible();
    const library = await settledSpot(page, '.start-brand');

    await page.getByLabel('Project name').fill('Brand Spot');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(page.locator('.breadcrumb')).toBeVisible();
    const workspace = await settledSpot(page, '.topbar');

    await page.getByRole('button', { name: 'Open settings' }).click();
    const settings = await settledSpot(page, '.settings-nav-head');

    for (const spot of [library, settings]) {
      expect(spot.markX).toBeCloseTo(workspace.markX, 0);
      expect(spot.markY).toBeCloseTo(workspace.markY, 0);
      if (wordmark) {
        expect(workspace.wordW).toBeGreaterThan(0);
        expect(spot.wordW).toBeGreaterThan(0);
        expect(spot.wordX).toBeCloseTo(workspace.wordX, 0);
        expect(spot.wordY).toBeCloseTo(workspace.wordY, 0);
      }
    }
  });
}
