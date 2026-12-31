import type { Page } from '@playwright/test';
import { expect, stubAnonymousApi, test } from './openzcad-fixtures';

const photoRow = (page: Page) =>
  page.getByRole('region', { name: 'From the Model library' });

async function openFirstRun(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await stubAnonymousApi(page);
  await page.goto('/');
  await expect(page.locator('.start-screen.is-fresh')).toBeVisible();
  await expect(
    page.getByRole('button', { name: /Open demo: Mounting Bracket/ })
  ).toBeVisible();
}

const overflow = (page: Page) =>
  page.evaluate(() => {
    const screen = document.querySelector('.start-screen')!;
    return {
      page: document.documentElement.scrollHeight - innerHeight,
      screen: screen.scrollHeight - screen.clientHeight
    };
  });

test(
  'a tall first run shows Model library photos under the examples',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.addInitScript(() => {
      const shifts: number[] = [];
      Object.assign(window, { __shifts: shifts });
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const shift = entry as PerformanceEntry & {
            value: number;
            sources?: { node?: Node | null }[];
          };
          if (
            shift.sources?.some(
              ({ node }) =>
                node instanceof Element && node.closest('.start-models')
            )
          )
            shifts.push(shift.value);
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await openFirstRun(page, 1920, 1080);
    const row = photoRow(page);
    await expect(row).toBeVisible();
    await expect(row.getByRole('link')).toHaveCount(5);
    // Every photo arrives, and none moves the page as it does.
    await expect
      .poll(() =>
        row
          .locator('img')
          .evaluateAll(
            (photos) =>
              (photos as HTMLImageElement[]).filter(
                (photo) => photo.complete && photo.naturalWidth === 1248
              ).length
          )
      )
      .toBe(5);
    expect(
      await page.evaluate(
        () => (window as unknown as { __shifts: number[] }).__shifts
      )
    ).toEqual([]);
    expect(await overflow(page)).toEqual({ page: 0, screen: 0 });

    // Under the cards, on their column lines.
    const cards = await page
      .locator('.demo-item')
      .evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().toJSON() as DOMRect)
      );
    const photos = await row
      .locator('.start-model-photo')
      .evaluateAll((items) =>
        items.map((item) => item.getBoundingClientRect().toJSON() as DOMRect)
      );
    photos.forEach((photo, index) => {
      expect(photo.left).toBeCloseTo(cards[index]!.left, 0);
      expect(photo.width).toBeCloseTo(cards[index]!.width, 0);
      expect(photo.top).toBeGreaterThan(cards[index]!.bottom);
    });

    // Tab goes from the last example into the photos, then on to the account.
    const first = row.getByRole('link', { name: 'Hammer Holder Wall Mount' });
    await first.focus();
    await page.keyboard.press('Shift+Tab');
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest('.demo-item'))
      )
    ).toBe(true);
    await row
      .getByRole('link', { name: 'Security Camera Weather Shield' })
      .focus();
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest('.start-column-foot'))
      )
    ).toBe(true);

    await first.click();
    await expect(page).toHaveURL(/\/models\/hammer-holder-wall-mount$/);
    await expect(
      page.getByRole('heading', { name: 'Hammer Holder Wall Mount', level: 1 })
    ).toBeVisible();
  }
);

test('the photos follow the room: four over four cards, none in a short window', async ({
  page
}) => {
  const fetched: string[] = [];
  page.on('request', (request) => {
    if (/\/models\/.*\.webp$/.test(request.url())) fetched.push(request.url());
  });
  await openFirstRun(page, 1100, 700);
  const row = page.locator('.start-models-row');
  for (const [width, height] of [
    [1100, 700],
    [1024, 768],
    [1440, 900],
    [820, 1180],
    [390, 844]
  ] as const) {
    await page.setViewportSize({ width, height });
    await expect(row, `at ${width}x${height}`).toBeHidden();
    expect((await overflow(page)).page, `at ${width}x${height}`).toBe(0);
  }
  // Not drawn, so not fetched and not a Tab stop either.
  expect(fetched).toEqual([]);
  await expect(photoRow(page)).toHaveCount(0);

  await page.setViewportSize({ width: 1440, height: 1100 });
  await expect(row).toBeVisible();
  await expect(row.getByRole('link')).toHaveCount(4);
  // A frame shorter than 3:2 crops the photo; it never hangs out of it.
  const frame = row.locator('.start-model-photo').first();
  const outer = (await frame.boundingBox())!;
  const photo = (await frame.locator('img').boundingBox())!;
  expect(outer.width / outer.height).toBeGreaterThan(1.6);
  expect(photo.y + photo.height).toBeLessThanOrEqual(outer.y + outer.height);
  expect(await overflow(page)).toEqual({ page: 0, screen: 0 });
});

test('the first run is the same length with and without the photos', async ({
  page
}) => {
  await openFirstRun(page, 1100, 700);
  const lengths = () =>
    page.evaluate(() => {
      const screen = document.querySelector('.start-screen')!;
      return [
        screen.scrollHeight,
        ...[...document.querySelectorAll('.demo-item, .start-column-foot')].map(
          (item) => Math.round(item.getBoundingClientRect().top)
        )
      ];
    });
  for (const [width, height] of [
    [1100, 700],
    [1024, 768],
    [1920, 1080]
  ] as const) {
    await page.setViewportSize({ width, height });
    const shown = await lengths();
    const style = await page.addStyleTag({
      content: '.start-models { display: none !important; }'
    });
    expect(await lengths(), `at ${width}x${height}`).toEqual(shown);
    await style.evaluate((node) => (node as Element).remove());
  }
});

test('a photo that does not load leaves its name, its link and its space', async ({
  page
}) => {
  await page.route('**/models/walking-stick-foot.webp', (route) =>
    route.abort()
  );
  await openFirstRun(page, 1920, 1080);
  const row = photoRow(page);
  const link = row.getByRole('link', { name: 'Walking Stick Foot' });
  await expect(link.locator('.start-model-photo > svg')).toBeVisible();
  await expect(link.locator('img')).toHaveCount(0);
  const heights = await row
    .locator('.start-model-photo')
    .evaluateAll((photos) =>
      photos.map((photo) => photo.getBoundingClientRect().height)
    );
  expect(new Set(heights).size).toBe(1);
  await expect(link).toHaveAttribute('href', '/models/walking-stick-foot');
});
