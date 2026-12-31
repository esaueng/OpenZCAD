import type { Locator, Page } from '@playwright/test';
import { expect, stubAnonymousApi, test } from './openzcad-fixtures';

/**
 * What a screenshot of Assemble, Tweak, Draw and the timeline showed and a
 * style sheet cannot: rows that share no edge, a second solid accent beside
 * the one to press, and controls grown for a finger until one wrapped alone
 * (design polish round, 30 Dec 2026).
 */

async function openDemo(page: Page, demo: RegExp, mode: string) {
  await stubAnonymousApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: demo }).click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 30_000
  });
  await page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: mode, exact: true })
    .click();
}

/** The left or right edge of each match, rounded to the pixel. */
const edges = (matches: Locator, side: 'left' | 'right') =>
  matches.evaluateAll(
    (elements, edge) => [
      ...new Set(
        elements.map((element) =>
          Math.round(element.getBoundingClientRect()[edge])
        )
      )
    ],
    side
  );

for (const { name, touch, size } of [
  { name: 'mouse', touch: false, size: { width: 1440, height: 900 } },
  { name: 'tablet', touch: true, size: { width: 1024, height: 768 } },
  { name: 'phone', touch: true, size: { width: 390, height: 844 } }
]) {
  test.describe(`${name}`, () => {
    test.use({ hasTouch: touch, isMobile: touch, viewport: size });

    test(
      'the start card has one solid accent, and its rows share both edges',
      { tag: '@ci-smoke' },
      async ({ page }) => {
        await openDemo(page, /^Open demo: Mounting Bracket/, 'Assemble');
        const card = page.getByRole('region', { name: 'Start an assembly' });
        const fixed = card.getByRole('button', { name: /^Fix .* in place$/ });
        const add = card.getByRole('button', { name: 'Add 1 part' });
        await expect(fixed).toHaveAttribute('aria-pressed', 'true');
        await expect(add).toBeVisible();
        const accent = await add.evaluate(
          (element) => getComputedStyle(element).backgroundColor
        );
        expect(
          await card
            .getByRole('button')
            .evaluateAll(
              (buttons, color) =>
                buttons.filter(
                  (button) => getComputedStyle(button).backgroundColor === color
                ).length,
              accent
            )
        ).toBe(1);
        const box = (await add.boundingBox())!;
        const [left] = await edges(
          card.getByRole('heading', { name: 'Start an assembly' }),
          'left'
        );
        const [check] = await edges(card.getByRole('checkbox'), 'left');
        const [pin] = await edges(fixed.locator('svg'), 'right');
        expect(Math.abs(left! - box.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(check! - box.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(pin! - (box.x + box.width))).toBeLessThanOrEqual(2);
      }
    );
  });
}

test.describe('tablet', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 1024, height: 768 }
  });

  test(
    "Tweak's fields keep one line down the panel, whatever a row works out to",
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await openDemo(page, /^Open demo: Mounting Bracket/, 'Tweak');
      const fields = page.locator('.tweak-panel .param-expression');
      await expect(fields.first()).toBeVisible();
      const depth = page.getByLabel('Expression for depth', { exact: true });
      await depth.fill('width / 2');
      await depth.press('Enter');
      // The worked-out value stands beside the field, wider than a unit.
      await expect(
        page.locator('.tweak-panel .param-value', { hasText: '40 mm' })
      ).toBeVisible({ timeout: 30_000 });
      expect(await edges(fields, 'left')).toHaveLength(1);
      expect(await edges(fields, 'right')).toHaveLength(1);
    }
  );

  test(
    'drawing properties open beside the sheet, not over it',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await openDemo(page, /^Open demo: Mounting Bracket/, 'Draw');
      const drawings = page.getByRole('region', { name: 'Drawings' });
      await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
      const paper = drawings.locator('.drawing-paper');
      await expect(paper).toBeVisible();
      await drawings
        .getByRole('button', { name: 'Properties', exact: true })
        .click();
      const panel = drawings.getByRole('complementary', {
        name: 'Drawing properties'
      });
      await expect(panel).toBeVisible();
      // It was a 170px thumbnail, with the tools over the panel's heading.
      await expect
        .poll(async () => (await paper.boundingBox())!.width)
        .toBeGreaterThan(400);
      expect(
        await panel
          .getByRole('heading', { name: 'Sheet', exact: true })
          .evaluate((heading) => {
            const box = heading.getBoundingClientRect();
            return heading.contains(
              document.elementFromPoint(box.x + 4, box.y + box.height / 2)
            );
          })
      ).toBe(true);
    }
  );

  test(
    "the timeline's Key and Close stay on the clock's line",
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await openDemo(page, /^Open demo: Scissors/, 'Assemble');
      await page
        .getByRole('complementary', { name: 'Assembly' })
        .getByRole('region', { name: 'Animations' })
        .getByRole('button')
        .first()
        .click();
      const close = page.getByRole('button', { name: 'Close animation' });
      await expect(close).toBeVisible();
      const middle = async (control: Locator) => {
        const box = (await control.boundingBox())!;
        return Math.round(box.y + box.height / 2);
      };
      const clock = await middle(
        page.getByRole('button', { name: 'Back to start' })
      );
      expect(Math.abs((await middle(close)) - clock)).toBeLessThanOrEqual(1);
      expect(
        Math.abs(
          (await middle(
            page.getByRole('button', { name: 'Key at playhead' })
          )) - clock
        )
      ).toBeLessThanOrEqual(1);
    }
  );
});

test.describe('phone, Tweak', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 }
  });

  test('the first field follows the tabs under one line, not two', async ({
    page
  }) => {
    await openDemo(page, /^Open demo: Mounting Bracket/, 'Tweak');
    const rows = page.locator('.tweak-panel-params');
    await expect(rows).toBeVisible();
    await expect(rows).toHaveCSS('border-top-width', '0px');
    await expect(rows).toHaveCSS('margin-top', '0px');
  });
});

test.describe('phone, Draw', () => {
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 390, height: 844 }
  });

  test('Export stands before the zoom, and the focus takes the same order', async ({
    page
  }) => {
    await openDemo(page, /^Open demo: Mounting Bracket/, 'Draw');
    const drawings = page.getByRole('region', { name: 'Drawings' });
    await drawings.getByRole('button', { name: 'New drawing sheet' }).click();
    // Drawn first: the chip of a sheet still drawing takes room in the row.
    const upToDate = drawings.locator('.drawing-sync.is-current');
    await expect(upToDate).toBeAttached({ timeout: 30_000 });
    await expect(upToDate).toBeHidden();
    const actions = drawings.locator('.drawing-stage-actions button');
    const lefts = await actions.evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().left)
    );
    expect(lefts.length).toBeGreaterThan(5);
    expect(lefts).toEqual([...lefts].sort((a, b) => a - b));
    const pdf = await drawings
      .getByRole('button', { name: 'Export PDF' })
      .boundingBox();
    expect(pdf!.x + pdf!.width).toBeLessThanOrEqual(390);
  });
});
