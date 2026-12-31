import type { Page } from '@playwright/test';
import {
  ALL_PANELS_DOCKED,
  askAssistant,
  expect,
  openAssistant,
  stubApi,
  stubAssistant,
  test
} from './openzcad-fixtures';

/**
 * A Markdown table in a reply is a table, which scrolls sideways inside
 * itself where the panel is narrower and never widens the panel. It showed as
 * a run of pipes. No unit test lays CSS out, so this measures.
 */
const SMALL = `The plate's sizes:

| Size | Value |
|---|---:|
| Width | 80 mm |
| Depth | 40 mm |`;

const WIDE = `Here is each feature with what sets it:

| Feature | Parameter | Value | Tolerance | Material | Depends on |
|:---|:---|---:|:---:|---|---|
| Base plate | \`plate_thickness\` | 8 mm | ±0.1 | Aluminium 6061 | nothing |
| Wall plate | \`wall_height\` | 32 mm | ±0.2 | Aluminium 6061 | **Base plate** |
| Boss | \`boss_outer_diameter_including_clearance_for_the_bushing\` | 18 mm | H7 \\| g6 | Aluminium 6061 | Wall plate |
| Bore | \`bore\` |

The bore follows the boss.`;

async function reply(page: Page, message: string) {
  await page.route('**/api/assistant/proposals*', (route) =>
    route.fulfill({
      contentType: 'text/event-stream',
      body: `data: ${JSON.stringify({
        type: 'response.output_text.done',
        text: JSON.stringify({
          replyKind: 'message',
          proposal: null,
          questions: null,
          message,
          readings: null
        })
      })}\n\ndata: ${JSON.stringify({ type: 'response.completed' })}\n\n`
    })
  );
}

async function openBracket(page: Page) {
  await stubApi(page, {
    assistantEnabled: true,
    panelLayout: ALL_PANELS_DOCKED
  });
  await stubAssistant(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator('.viewer-rail-stack')).toBeVisible({
    timeout: 60_000
  });
}

const widths = (page: Page) =>
  page.evaluate(() => {
    const width = (selector: string) =>
      document.querySelector(selector)!.getBoundingClientRect().width;
    const thread = document.querySelector('.assistant-thread')!;
    const box = document.querySelector('.assistant-table')!;
    return {
      panel: width('.assistant-panel'),
      box: width('.assistant-table'),
      prose: width('.assistant-prose'),
      threadOverflow: thread.scrollWidth - thread.clientWidth,
      tableOverflow: box.scrollWidth - box.clientWidth
    };
  });

for (const { name, viewport, hasTouch, tag } of [
  {
    name: 'a desktop window',
    viewport: { width: 1024, height: 768 },
    hasTouch: false,
    tag: '@ci-smoke'
  },
  // The narrowest the assistant is drawn: 280px, on an upright tablet.
  {
    name: 'an upright tablet',
    viewport: { width: 768, height: 1024 },
    hasTouch: true
  },
  { name: 'a phone', viewport: { width: 390, height: 844 }, hasTouch: true }
]) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch });

    test(
      'a wide table scrolls inside itself and the panel keeps its width',
      tag ? { tag } : {},
      async ({ page }) => {
        await openBracket(page);
        await openAssistant(page);
        const before = (await page.locator('.assistant-panel').boundingBox())!
          .width;
        await reply(page, WIDE);
        await askAssistant(page, 'What sets each feature?');
        const box = page.getByRole('group', { name: 'Table' });
        await expect(box.getByRole('columnheader')).toHaveText([
          'Feature',
          'Parameter',
          'Value',
          'Tolerance',
          'Material',
          'Depends on'
        ]);
        await expect(box.getByRole('row')).toHaveCount(5);
        await expect(
          box.getByRole('cell', { name: 'H7 | g6', exact: true })
        ).toBeVisible();
        await expect(page.locator('.assistant-prose')).not.toContainText(
          '|---'
        );

        const wide = await widths(page);
        expect(wide.panel).toBeCloseTo(before, 0);
        expect(wide.box).toBeLessThanOrEqual(wide.prose + 0.5);
        expect(wide.threadOverflow).toBe(0);
        expect(wide.tableOverflow).toBeGreaterThan(20);

        // The last column comes into reach, by the keyboard too.
        const last = box.getByRole('columnheader', { name: 'Depends on' });
        const inReach = () =>
          last.evaluate(
            (cell) =>
              cell.getBoundingClientRect().right <=
              cell.closest('.assistant-table')!.getBoundingClientRect().right +
                1
          );
        expect(await inReach()).toBe(false);
        await box.focus();
        await expect
          .poll(async () => {
            for (let press = 0; press < 10; press += 1) {
              await page.keyboard.press('ArrowRight');
            }
            return inReach();
          })
          .toBe(true);

        // A value keeps to its line, prose wraps at a width that reads, and
        // no one name takes the whole panel.
        const cells = await box.locator('td').evaluateAll((all) =>
          all.map((cell) => {
            const text = document.createRange();
            text.selectNodeContents(cell);
            return {
              text: cell.textContent,
              width: cell.getBoundingClientRect().width,
              lines: new Set(
                [...text.getClientRects()].map((rect) => Math.round(rect.top))
              ).size
            };
          })
        );
        const cell = (text: string) =>
          cells.find((each) => each.text === text)!;
        for (const value of ['Base plate', '32 mm', 'H7 | g6']) {
          expect(cell(value).lines, value).toBe(1);
        }
        const name = cells.find((each) => each.text?.startsWith('boss_outer'))!;
        expect(name.lines).toBeGreaterThan(1);
        expect(name.width).toBeGreaterThan(100);
        // The empty cell that ends a short row spans the columns it leaves out.
        const written = cells.filter((each) => each.text);
        expect(Math.max(...written.map((each) => each.width))).toBeLessThan(
          wide.panel * 0.75
        );
      }
    );

    test('a small table fits without a scroll', async ({ page }) => {
      await openBracket(page);
      await openAssistant(page);
      await reply(page, SMALL);
      await askAssistant(page, 'How big is the plate?');
      const box = page.getByRole('group', { name: 'Table' });
      await expect(box.getByRole('row')).toHaveCount(3);
      const small = await widths(page);
      expect(small.tableOverflow).toBe(0);
      expect(small.box).toBeCloseTo(small.prose, 0);
      await expect(
        box.getByRole('cell', { name: '80 mm', exact: true })
      ).toHaveCSS('text-align', 'right');
    });
  });
}
