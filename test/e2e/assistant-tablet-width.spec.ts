import type { Page } from '@playwright/test';
import {
  ALL_PANELS_DOCKED,
  askAssistant,
  expect,
  MODEL_ONLY,
  openAssistant,
  promptField,
  stubApi,
  stubAssistant,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * On a tablet the assistant is as wide as the command bar it stands on, and
 * the view cube steps clear of it (owner decision 14, 31 Dec 2026). With
 * panels docked at 1024 × 768 it was 280px on a 492px bar; upright it covered
 * the cube. No unit test lays CSS out, so this measures.
 */
const TABLETS = [
  { width: 1024, height: 768 },
  { width: 768, height: 1024 }
];

/** What the cube may not stand on, or under. */
const AROUND_THE_CUBE = {
  assistant: '.assistant-panel',
  'command bar': '.command-bar',
  suggestions: '.command-bar-float',
  "a command's bar": '.in-place-command',
  'a rail':
    'div.command-rail, .sketch-rail, .sketch-relations, .instrument-rail > .viewer-rail',
  'a docked panel': '.model-panel',
  'a card': '.stage-right > *, .rail-section-panel',
  'a notice': '.workspace-toast:not(.hidden) .workspace-toast-pill, .toast',
  'the ruler': '.viewport-scale-indicator',
  'the top bar': '.topbar > *'
};

const CUBE = '.viewer-rail-stack';

async function openBracket(page: Page, docked: boolean) {
  await stubApi(page, {
    assistantEnabled: true,
    commandFoldClosed: true,
    panelLayout: docked ? ALL_PANELS_DOCKED : MODEL_ONLY
  });
  await stubAssistant(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator(CUBE)).toBeVisible({ timeout: 60_000 });
  await waitForStillViewport(page);
}

/** The faults in how the stream, the bar and the cube stand together. */
function faults(page: Page) {
  return page.evaluate(
    ([around, cubeSelector]) => {
      const boxes = (selector: string) =>
        [...document.querySelectorAll(selector)]
          .filter((node) => node.checkVisibility({ visibilityProperty: true }))
          .map((node) => node.getBoundingClientRect())
          .filter((box) => box.width > 0 && box.height > 0);
      const found: string[] = [];
      const [stream] = boxes('.assistant-panel');
      const [bar] = boxes('.command-bar');
      const [cube] = boxes(cubeSelector);
      if (!bar || !cube) return ['no bar or no cube'];
      if (
        stream &&
        (Math.abs(stream.left - bar.left) > 1 ||
          Math.abs(stream.right - bar.right) > 1)
      ) {
        found.push(
          `the assistant runs ${stream.left} to ${stream.right}, the bar ${bar.left} to ${bar.right}`
        );
      }
      if (
        cube.left < 0 ||
        cube.top < 0 ||
        cube.right > innerWidth ||
        cube.bottom > innerHeight
      ) {
        found.push('the cube is off the stage');
      }
      for (const [name, selector] of Object.entries(around)) {
        for (const box of boxes(selector)) {
          if (
            cube.left < box.right - 0.5 &&
            box.left < cube.right - 0.5 &&
            cube.top < box.bottom - 0.5 &&
            box.top < cube.bottom - 0.5
          ) {
            found.push(`the cube meets ${name}`);
          }
        }
      }
      return found;
    },
    [AROUND_THE_CUBE, CUBE] as const
  );
}

/** Polled: the bar grows as it takes focus, over its own transition. */
async function expectClear(page: Page, state: string) {
  await expect.poll(() => faults(page), { message: state }).toEqual([]);
}

/** Every place the cube has stood since, one entry a move. */
async function watchCube(page: Page) {
  await page.evaluate((selector) => {
    const places: string[] = [];
    (window as unknown as { cubePlaces: string[] }).cubePlaces = places;
    const look = () => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      const place = `${Math.round(box.left)},${Math.round(box.top)}`;
      if (places.at(-1) !== place) places.push(place);
      requestAnimationFrame(look);
    };
    look();
  }, CUBE);
  return () =>
    page.evaluate(
      () => (window as unknown as { cubePlaces: string[] }).cubePlaces
    );
}

for (const viewport of TABLETS) {
  test.describe(`${viewport.width} × ${viewport.height}, touch`, () => {
    test.use({ viewport, hasTouch: true });

    for (const docked of [true, false]) {
      test(
        `the assistant is the bar's width and the cube clear of it, ${docked ? 'panels docked' : 'no panel open'}`,
        docked ? { tag: '@ci-smoke' } : {},
        async ({ page }) => {
          test.setTimeout(120_000);
          await openBracket(page, docked);
          const places = await watchCube(page);
          const [rest] = await places();

          await openAssistant(page);
          await expectClear(page, 'empty');
          await askAssistant(page, 'Add a 10 mm cube on the top face');
          await expect(page.locator('.assistant-card.proposal')).toBeVisible();
          await expectClear(page, 'with a card');

          // The whole list of commands, over the same place.
          await promptField(page).fill('/');
          await expect(page.locator('.command-bar-float')).toBeVisible();
          await expectClear(page, 'with the list open');
          // Once, as the stream opened, and not again for what came after.
          // Landscape with no panel open there is room for both.
          const moves = (await places()).length - 1;
          expect(moves).toBe(docked || viewport.width < 960 ? 1 : 0);

          await promptField(page).fill('/box');
          await page.keyboard.press('Enter');
          await expect(page.locator('.in-place-command')).toBeVisible();
          await openAssistant(page);
          await expectClear(page, 'with Box running');
          await page.keyboard.press('Escape');
          await expect(page.locator('.in-place-command')).toHaveCount(0);

          await openAssistant(page);
          await page
            .locator('.assistant-head')
            .getByRole('button', { name: 'History' })
            .click();
          await expectClear(page, 'with the history open');

          // Tucked away, the cube is back where it was.
          await page.keyboard.press('Control+j');
          await expect(page.locator('.assistant-panel')).toBeHidden();
          await promptField(page).evaluate((field) => field.blur());
          await expect.poll(async () => (await places()).at(-1)).toBe(rest);
        }
      );
    }

    test('the assistant ends at the relations in a sketch, with the bar', async ({
      page
    }) => {
      await openBracket(page, true);
      await page.keyboard.press('s');
      await page
        .locator('.sketch-plane-prompt .sketch-plane-tile')
        .first()
        .click();
      await expect(page.locator('.sketch-relations')).toBeVisible();
      await openAssistant(page);
      await expectClear(page, 'in a sketch');
      const gap = await page.evaluate(
        () =>
          document.querySelector('.sketch-relations')!.getBoundingClientRect()
            .left -
          document.querySelector('.assistant-panel')!.getBoundingClientRect()
            .right
      );
      expect(gap).toBeGreaterThanOrEqual(0);
    });

    test('the lifted cube turns the view and leaves the assistant open', async ({
      page
    }) => {
      await openBracket(page, true);
      const drawn = () => page.locator(CUBE).screenshot();
      await openAssistant(page);
      await expectClear(page, 'open');
      const box = (await page.locator(CUBE).boundingBox())!;
      const before = await drawn();
      await page.touchscreen.tap(
        box.x + box.width / 2 - 14,
        box.y + box.height / 2 + 12
      );
      await expect.poll(async () => before.equals(await drawn())).toBe(false);
      await expect(page.locator('.assistant-panel')).toBeVisible();
      await expectClear(page, 'after a turn');
    });
  });
}

for (const { name, viewport, hasTouch } of [
  {
    name: 'a window with a mouse',
    viewport: { width: 1024, height: 768 },
    hasTouch: false
  },
  { name: 'a phone', viewport: { width: 390, height: 844 }, hasTouch: true }
]) {
  test.describe(name, () => {
    test.use({ viewport, hasTouch });
    test('the cube keeps its place as the assistant opens', async ({
      page
    }) => {
      await openBracket(page, hasTouch === false);
      const places = await watchCube(page);
      await openAssistant(page);
      await waitForStillViewport(page);
      expect(await places()).toHaveLength(1);
    });
  });
}

/**
 * The stage over the tallest the stream may be, between the rails, as a
 * checksum. Cut from a picture of the whole window: a clipped one is painted
 * afresh, without the strip this looks for.
 */
async function stageOverStream(page: Page) {
  const picture = await page.screenshot();
  return page.evaluate(async (base64) => {
    const image = await createImageBitmap(
      new Blob([Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))], {
        type: 'image/png'
      })
    );
    const { width, height } = { width: 500, height: 270 };
    const sample = document.createElement('canvas');
    Object.assign(sample, { width, height });
    const context = sample.getContext('2d')!;
    context.drawImage(image, 260, 70, width, height, 0, 0, width, height);
    const { data } = context.getImageData(0, 0, width, height);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return [...new Uint8Array(digest)].join(' ');
  }, picture.toString('base64'));
}

test.describe('a reply with code', () => {
  test.use({ viewport: TABLETS[0], hasTouch: true });

  // The block's fill was painted where it stood before the scroll, as a dark
  // strip over the model and the cube.
  test('scrolls without a trace over the stage', async ({ page }) => {
    await openBracket(page, false);
    const filler = 'A line that takes a little room in the reply.';
    const message = `${filler}\n\n${filler}\n\n${filler}\n\n${filler}\n\n${filler}\n\n\`\`\`\nupright_height = base_width * 0.6667 + fillet_radius * 2 - tolerance_fit_allowance\nboss_center_z = upright_height / 2 + base_thickness\n\`\`\`\n\n${filler}\n\n${filler}\n\n${filler}\n\n${filler}`;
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
    await openAssistant(page);
    await waitForStillViewport(page);
    const before = await stageOverStream(page);
    await askAssistant(page, 'How do the values depend on each other?');
    const code = page.locator('.assistant-prose pre');
    await expect(code).toBeAttached();
    // The thread glides there, as it does to its latest turn.
    await code.evaluate((node) => node.scrollIntoView({ block: 'center' }));
    await expect(code).toBeInViewport({ ratio: 1 });
    await waitForStillViewport(page);
    expect(await stageOverStream(page)).toBe(before);
  });
});
