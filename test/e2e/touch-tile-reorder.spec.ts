import type { CDPSession, Locator, Page } from '@playwright/test';
import { preferCompact } from './compactHelpers';
import { expect, stubApi, test } from './openzcad-fixtures';

/*
 * The library's cards dragged by a finger, as the mouse drags them: held
 * still until the card lifts, then moved to a new place, or rested on
 * another card to make a folder of the two. A touch that moves before the
 * hold is the page's scroll, never a drag. On a phone (the compact
 * library) and on a tablet (the regular one, by touch).
 */
test.use({ hasTouch: true });

interface Point {
  x: number;
  y: number;
}

/** A finger on the page, by Chromium's touch input. */
class Finger {
  private constructor(private readonly cdp: CDPSession) {}

  static async on(page: Page) {
    return new Finger(await page.context().newCDPSession(page));
  }

  down(at: Point) {
    return this.cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [at]
    });
  }

  /** Slides there in even steps, as a finger moves. */
  async slide(from: Point, to: Point, steps = 12) {
    for (let step = 1; step <= steps; step += 1) {
      await this.cdp.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [
          {
            x: from.x + ((to.x - from.x) * step) / steps,
            y: from.y + ((to.y - from.y) * step) / steps
          }
        ]
      });
      await new Promise((resolve) => setTimeout(resolve, 16));
    }
  }

  up() {
    return this.cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: []
    });
  }

  detach() {
    return this.cdp.detach();
  }
}

const NAMES = Array.from({ length: 12 }, (_, index) => `Touch part ${index}`);

/**
 * The account's shelf, kept as the app saves it: a reorder posted to the
 * account is what the next load lists.
 */
async function serveShelf(page: Page) {
  await stubApi(page);
  let projects = NAMES.map((name, index) => ({
    projectId: `touch-${index}`,
    name,
    revisionCount: 1,
    updatedAt: '2026-12-01T12:00:00.000Z',
    organization: { status: 'active', pinned: false, sortOrder: index }
  }));
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { projects } })
      : route.fallback()
  );
  await page.route('**/api/projects/reorder', (route) => {
    const { projectIds } = route.request().postDataJSON() as {
      projectIds: string[];
    };
    projects = projects.map((project) => ({
      ...project,
      organization: {
        ...project.organization,
        sortOrder: projectIds.indexOf(project.projectId)
      }
    }));
    return route.fulfill({ json: { projects } });
  });
}

const card = (page: Page, name: string) =>
  page.locator('.start-tile-project', {
    has: page.getByRole('button', { name: new RegExp(`^${name},`) })
  });

function cardOrder(page: Page) {
  return page.locator('.start-tile-project .start-tile-name').allTextContents();
}

async function centre(locator: Locator, across = 0.5): Promise<Point> {
  const box = (await locator.boundingBox())!;
  return { x: box.x + box.width * across, y: box.y + box.height / 2 };
}

/** The page's scroll, wherever the library scrolls. */
function scrolled(page: Page) {
  return page.evaluate(
    () =>
      (document.scrollingElement?.scrollTop ?? 0) +
      [...document.querySelectorAll('.start-screen, .start-body')].reduce(
        (sum, element) => sum + element.scrollTop,
        0
      )
  );
}

/**
 * Holds a finger on `from` until the card lifts, then slides it to `to`'s
 * near (`across` < 0.5) or far side, or its middle, and rests there.
 */
async function holdAndDrag(
  page: Page,
  from: string,
  to: string,
  { across, rest = 0 }: { across: number; rest?: number }
) {
  const start = await centre(card(page, from));
  const finger = await Finger.on(page);
  await finger.down(start);
  await expect(card(page, from)).toHaveClass(/is-dragging/);
  await expect(page.locator('html')).toHaveClass(/is-tile-lifted/);
  const end = await centre(card(page, to), across);
  await finger.slide(start, end);
  if (rest) await page.waitForTimeout(rest);
  return finger;
}

for (const device of [
  { label: 'phone', width: 390, height: 844, compact: true },
  { label: 'tablet', width: 1024, height: 1366, compact: false }
] as const) {
  test.describe(`touch drag on a ${device.label}`, () => {
    test.use({ isMobile: device.compact });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({
        width: device.width,
        height: device.height
      });
      await serveShelf(page);
      if (device.compact) await preferCompact(page);
      await page.goto('/');
      await expect.poll(() => cardOrder(page)).toEqual(NAMES);
      if (device.compact) {
        await expect(page.locator('html')).toHaveAttribute(
          'data-shell',
          'compact'
        );
      } else {
        await expect(page.locator('html')).not.toHaveAttribute(
          'data-shell',
          'compact'
        );
      }
    });

    test(
      `a held card dragged to a new place keeps it after a reload (${device.label})`,
      device.compact ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        const [first, second] = NAMES as [string, string];
        // Past the second card's far side: the first takes its place.
        const finger = await holdAndDrag(page, first, second, {
          across: 0.9
        });
        await expect
          .poll(async () => (await cardOrder(page)).slice(0, 2))
          .toEqual([second, first]);
        // The page held still under the lifted card.
        expect(await scrolled(page)).toBe(0);
        // The account has the order before the reload asks for it.
        const saved = page.waitForResponse('**/api/projects/reorder');
        await finger.up();
        await finger.detach();
        await expect(card(page, first)).not.toHaveClass(/is-dragging/);
        await expect(page.locator('html')).not.toHaveClass(/is-tile-lifted/);
        // The drop opened nothing, and a phone's hold-pick gave way.
        await expect(page.locator('.start-tile-project')).toHaveCount(
          NAMES.length
        );
        await expect(
          page.getByRole('toolbar', { name: /selected/ })
        ).toHaveCount(0);
        const moved = [second, first, ...NAMES.slice(2)];
        await expect.poll(() => cardOrder(page)).toEqual(moved);

        await saved;
        await page.reload();
        await expect.poll(() => cardOrder(page)).toEqual(moved);
      }
    );

    test(`a held card rested on another makes a folder (${device.label})`, async ({
      page
    }) => {
      const [first, , third] = NAMES as [string, string, string];
      const finger = await holdAndDrag(page, first, third, {
        across: 0.5,
        rest: 700
      });
      await expect(card(page, third)).toHaveClass(/is-drop-target/);
      // The lifted card keeps its shadow and carries the hint over its top
      // edge, uncut: a phone's row clipped it and dropped the shadow.
      const dragged = card(page, first);
      await expect(dragged.locator('.start-tile-merge-hint')).toHaveText(
        'Release to make a folder'
      );
      await expect(dragged).toHaveCSS('overflow-y', 'visible');
      await expect(dragged).not.toHaveCSS('box-shadow', 'none');
      await finger.up();
      await finger.detach();
      const field = page.getByRole('textbox', { name: 'Folder name' });
      await expect(field).toBeVisible();
      await field.fill('Touch pair');
      await field.press('Enter');
      await expect(
        page.getByRole('button', {
          name: 'Open folder Touch pair, 2 projects'
        })
      ).toBeVisible();
      await expect(card(page, first)).toHaveCount(0);
      await expect(card(page, third)).toHaveCount(0);
    });

    test(`an ordinary swipe scrolls the shelf and lifts nothing (${device.label})`, async ({
      page
    }) => {
      // Short enough to scroll at either size.
      await page.setViewportSize({ width: device.width, height: 600 });
      const start = await centre(card(page, NAMES[3]!));
      const finger = await Finger.on(page);
      await finger.down(start);
      await finger.slide(start, { x: start.x, y: start.y - 300 }, 10);
      // Held where the swipe ended, past the hold: still no lift.
      await page.waitForTimeout(700);
      await expect(page.locator('.start-tile-project.is-dragging')).toHaveCount(
        0
      );
      await expect(page.locator('html')).not.toHaveClass(/is-tile-lifted/);
      await finger.up();
      await finger.detach();
      await expect.poll(() => scrolled(page)).toBeGreaterThan(100);
      expect(await cardOrder(page)).toEqual(NAMES);
    });
  });
}
