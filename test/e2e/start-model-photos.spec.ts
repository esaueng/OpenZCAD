import type { Page } from '@playwright/test';
import { expect, stubAnonymousApi, stubApi, test } from './openzcad-fixtures';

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
    [1180, 820],
    // One column: a phone, a single column of examples, a window narrower than
    // a tablet, where a name took a second line under the account line, and one
    // too low.
    [390, 844],
    [700, 1100],
    [721, 1100],
    [724, 1100],
    [743, 1133],
    [768, 954]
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

const UPRIGHT_TABLETS = [
  [744, 1133],
  [768, 1024],
  [820, 1180],
  [1024, 1366]
] as const;

/** The e2e build lists a fifth example for its own specs. The app ships four,
 *  two rows of two, and those are what a tablet's page is laid out around. */
const shippedExamplesOnly = (page: Page) =>
  page.addStyleTag({
    content: '.demo-item:nth-child(n + 5) { display: none !important; }'
  });

test.describe('on an upright tablet', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true });

  test(
    'the photos stand under the examples with every action still in view',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await openFirstRun(page, 768, 1024);
      await shippedExamplesOnly(page);
      const row = photoRow(page);
      for (const [width, height] of UPRIGHT_TABLETS) {
        await page.setViewportSize({ width, height });
        const at = `at ${width}x${height}`;
        await expect(row, at).toBeVisible();
        await expect(row.getByRole('link'), at).toHaveCount(4);
        expect(await overflow(page), at).toEqual({ page: 0, screen: 0 });

        for (const action of [
          page.getByRole('button', { name: 'New project' }),
          page.getByRole('button', { name: /^Open demo: Mounting Bracket/ }),
          page.getByRole('button', { name: /^Open demo: Scissors/ }),
          row.getByRole('link').last(),
          page.getByRole('button', { name: 'Storage details' }),
          page.getByRole('button', { name: /^About OpenZCAD/ })
        ])
          await expect(action, at).toBeInViewport({ ratio: 1 });

        const layout = await page.evaluate(() => {
          const boxes = (selector: string) =>
            [...document.querySelectorAll(selector)]
              .map((item) => item.getBoundingClientRect())
              .filter((box) => box.height > 0);
          const cards = boxes('.demo-item');
          const photos = boxes('.start-model-photo');
          return {
            left: photos[0]!.left - cards[0]!.left,
            right: photos.at(-1)!.right - cards[1]!.right,
            under: photos[0]!.top - cards.at(-1)!.bottom,
            // Half its width at least: less is a strip, not a photo.
            shape: Math.min(...photos.map((box) => box.height / box.width)),
            cut: [...document.querySelectorAll('.start-model-name')].filter(
              (name) => name.scrollWidth > name.clientWidth
            ).length
          };
        });
        expect(Math.abs(layout.left), at).toBeLessThan(1);
        expect(Math.abs(layout.right), at).toBeLessThan(1);
        expect(layout.under, at).toBeGreaterThan(0);
        expect(layout.shape, at).toBeGreaterThanOrEqual(0.5);
        expect(layout.cut, at).toBe(0);
      }

      // The account line now ends the page: its details open over it.
      await page.setViewportSize({ width: 768, height: 1024 });
      await page.getByRole('button', { name: 'Storage details' }).click();
      const details = page.getByRole('dialog', { name: 'Storage' });
      await expect(details).toBeInViewport({ ratio: 1 });
      expect(await overflow(page)).toEqual({ page: 0, screen: 0 });
    }
  );

  test('news of an update joins the account line, and the photos stay', async ({
    page
  }) => {
    // Every read names another build (start-screen-update-notice.spec.ts).
    let reads = 0;
    await page.route('**/build-meta.json*', (route) =>
      route.fulfill({ json: { commit: `newer-build-${++reads}` } })
    );
    await openFirstRun(page, 768, 1024);
    await shippedExamplesOnly(page);
    const notice = page.locator('.start-update');
    await expect(async () => {
      await page.evaluate(() =>
        document.dispatchEvent(new Event('visibilitychange'))
      );
      await expect(notice).toBeVisible({ timeout: 500 });
    }).toPass();
    await expect(photoRow(page)).toBeVisible();
    expect(await overflow(page)).toEqual({ page: 0, screen: 0 });
    const [reload, storage] = await Promise.all([
      notice.getByRole('button', { name: 'Reload' }).boundingBox(),
      page.getByRole('button', { name: 'Storage details' }).boundingBox()
    ]);
    expect(reload!.x + reload!.width).toBeLessThanOrEqual(storage!.x);
  });

  test('another shelf has neither the examples nor the photos', async ({
    page
  }) => {
    await openFirstRun(page, 768, 1024);
    await shippedExamplesOnly(page);
    await expect(photoRow(page)).toBeVisible();
    await page.getByRole('tab', { name: /^Archive/ }).click();
    await expect(page.getByText('Nothing archived.')).toBeVisible();
    await expect(page.locator('.start-models')).toHaveCount(0);
    // The account line follows the shelf: no room is kept for the photos.
    const [shelf, foot] = await page.evaluate(() =>
      ['.start-body', '.start-column-foot'].map(
        (selector) =>
          document
            .querySelector(selector)!
            .getBoundingClientRect()
            .toJSON() as DOMRect
      )
    );
    expect(foot!.top - shelf!.bottom).toBeLessThan(24);
  });

  test('a library with a project has no photos', async ({ page }) => {
    await stubApi(page);
    await page.route('**/api/projects', (route) =>
      route.fulfill({
        json: {
          projects: [
            {
              projectId: 'saved-1',
              name: 'Lid',
              revisionCount: 1,
              updatedAt: '2026-12-13T12:00:00.000Z',
              organization: { status: 'active', pinned: false, sortOrder: 0 }
            }
          ]
        }
      })
    );
    await page.goto('/');
    await expect(
      page.locator('.start-tile-name', { hasText: 'Lid' })
    ).toBeVisible();
    for (const [width, height] of UPRIGHT_TABLETS) {
      await page.setViewportSize({ width, height });
      const at = `at ${width}x${height}`;
      await expect(page.locator('.start-models'), at).toHaveCount(0);
      // About keeps its own line under the account.
      const [account, about] = await page.evaluate(() =>
        ['.start-cloud', '.start-about-button'].map(
          (selector) =>
            document
              .querySelector(selector)!
              .getBoundingClientRect()
              .toJSON() as DOMRect
        )
      );
      expect(about!.top, at).toBeGreaterThanOrEqual(account!.bottom);
      await expect(
        page.getByRole('button', { name: 'New project' }),
        at
      ).toBeInViewport({ ratio: 1 });
    }
  });
});
