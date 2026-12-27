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
      expect(Math.round(tab!.height)).toBeGreaterThanOrEqual(44);
    }
    const close = await dialog
      .getByRole('button', { name: 'Close' })
      .boundingBox();
    expect(Math.round(close!.height)).toBeGreaterThanOrEqual(44);
    expect(Math.round(close!.width)).toBeGreaterThanOrEqual(44);
  }
);

test('scrolled text never shows above the sticky title, under the clock', async ({
  page,
  browserName
}) => {
  test.skip(
    browserName !== 'chromium',
    'safe-area insets are emulated over CDP'
  );
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setSafeAreaInsetsOverride', {
    insets: { left: 0, right: 0, top: 59, bottom: 34 }
  });
  const dialog = await openAbout(page, { width: 390, height: 700 });
  await dialog.evaluate((element) => element.scrollTo(0, 150));
  const top = await dialog.evaluate((element) => {
    const head = element.querySelector('.about-header')!;
    return {
      scrolled: element.scrollTop,
      // What is drawn in the inset strip, from the glass's edge to the title.
      covered: [2, 20, 40, 57].every((y) =>
        head.contains(document.elementFromPoint(innerWidth / 2, y))
      ),
      title: head.querySelector('h1, h2')!.getBoundingClientRect().top
    };
  });
  expect(top.scrolled).toBeGreaterThan(0);
  expect(top.covered).toBe(true);
  expect(top.title).toBeGreaterThanOrEqual(59);
});

test('the plan cards keep their figures level on a phone', async ({ page }) => {
  const dialog = await openAbout(page, { width: 390, height: 844 });
  await dialog.getByRole('tab', { name: 'Plans' }).tap();
  // Premium's head carries a badge that wraps at this width; its figures
  // still start level with Free's, so the cards compare row by row.
  const tops = async (name: string) =>
    dialog
      .getByRole('listitem', { name })
      .locator('dd')
      .evaluateAll((figures) =>
        figures.map((figure) => Math.round(figure.getBoundingClientRect().y))
      );
  const free = await tops('Free');
  const premium = await tops('Premium');
  expect(free).toHaveLength(premium.length);
  expect(free.length).toBeGreaterThan(0);
  expect(premium).toEqual(free);
});

test('a short screen scrolls About to its links, and their focus ring shows whole', async ({
  page
}) => {
  const dialog = await openAbout(page, { width: 844, height: 300 });
  const link = dialog.getByRole('link', { name: 'Privacy policy' });
  await link.scrollIntoViewIfNeeded();
  const linkBox = await link.boundingBox();
  expect(Math.round(linkBox!.height)).toBeGreaterThanOrEqual(44);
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

test('a short screen keeps a focused tab clear of the sticky head', async ({
  page
}) => {
  const dialog = await openAbout(page, { width: 844, height: 300 });
  // Scrolled down so the tabs sit under the head, then Tab from Close.
  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await dialog.getByRole('button', { name: 'Close' }).focus();
  await page.keyboard.press('Tab');
  const tab = dialog.getByRole('tab', { name: 'Overview' });
  await expect(tab).toBeFocused();
  const head = await dialog.locator('.about-header').boundingBox();
  const headFoot = head!.y + head!.height;
  await expect
    .poll(async () => (await tab.boundingBox())!.y)
    .toBeGreaterThanOrEqual(headFoot);
  // What a focus move or find-in-page asks for: the tab at the top of the
  // page. It lands under the head's foot, not behind it.
  await dialog.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await tab.evaluate((element) => element.scrollIntoView({ block: 'start' }));
  expect((await tab.boundingBox())!.y).toBeGreaterThanOrEqual(headFoot - 1);
});

test('the welcome on a short phone opens at its words, its answers in reach', async ({
  page
}) => {
  await page.setViewportSize({ width: 844, height: 300 });
  await preferCompact(page);
  await stubAnonymousApi(page);
  await page.addInitScript(() => {
    (window as { __ozWelcome?: boolean }).__ozWelcome = true;
  });
  await page.goto('/');
  const welcome = page.getByRole('dialog', { name: 'Welcome to OpenZCAD' });
  await expect(welcome).toBeVisible({ timeout: 30_000 });
  const getStarted = welcome.getByRole('button', { name: 'Get started' });
  await expect(getStarted).toBeFocused();
  await expect
    .poll(() => welcome.evaluate((element) => element.scrollTop))
    .toBe(0);
  const box = await getStarted.boundingBox();
  expect(box!.y + box!.height).toBeLessThanOrEqual(300);
});
