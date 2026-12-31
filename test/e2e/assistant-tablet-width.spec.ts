import type { Page } from '@playwright/test';
import {
  ALL_PANELS_DOCKED,
  askAssistant,
  expect,
  featureCardFromHistory,
  MODEL_ONLY,
  openAssistant,
  promptField,
  stubApi,
  stubAssistant,
  test,
  type SeedPanelLayout,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * On a tablet the assistant is as wide as the command bar it stands on, and
 * the view cube steps clear of it (owner decision 14, 31 Dec 2026). With
 * panels docked at 1024 × 768 it was 280px on a 492px bar; upright it covered
 * the cube. A desktop window has the same rule: there it was 292px on the
 * same bar. No unit test lays CSS out, so this measures.
 */
const TABLETS = [
  { width: 1024, height: 768 },
  { width: 768, height: 1024 }
];

/** The tablets, and a desktop window docked panels leave as little room. */
const STAGES = [
  ...TABLETS.map((viewport) => ({ viewport, hasTouch: true })),
  { viewport: { width: 1024, height: 768 }, hasTouch: false }
];

const pointerName = (hasTouch: boolean) => (hasTouch ? 'touch' : 'a mouse');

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

/** The cards on the right, which share the stage's height with the stream. */
const CARDS =
  '.stage-right > .inspector-float, .stage-right > .command-float > *, .panel-unpinned, .comments-panel';

/** What a card needs to be worked in: a model panel's own least height. */
const USABLE_HEIGHT = 180;

async function openBracket(
  page: Page,
  docked: boolean | SeedPanelLayout,
  options: SeedPanelLayout['options'] = {}
) {
  const layout =
    typeof docked === 'object'
      ? docked
      : docked
        ? ALL_PANELS_DOCKED
        : MODEL_ONLY;
  await stubApi(page, {
    assistantEnabled: true,
    commandFoldClosed: true,
    panelLayout: { ...layout, options }
  });
  await stubAssistant(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator(CUBE)).toBeVisible({ timeout: 60_000 });
  await waitForStillViewport(page);
}

/** The faults in how the stream, the bar, the cube and any card stand. */
function faults(page: Page) {
  return page.evaluate(
    ([around, cubeSelector, cards, usable]) => {
      const shown = (selector: string) =>
        [...document.querySelectorAll(selector)]
          .filter((node) => node.checkVisibility({ visibilityProperty: true }))
          .map((node) => node.getBoundingClientRect());
      const boxes = (selector: string) =>
        shown(selector).filter((box) => box.width > 0 && box.height > 0);
      const found: string[] = [];
      const [stream] = boxes('.assistant-panel');
      const [bar] = boxes('.command-bar');
      const [cube] = boxes(cubeSelector);
      if (!bar) return ['no bar'];
      // Measured with the ones that have no height left: a card squeezed to
      // nothing is the fault, not a card that is not there.
      for (const card of shown(cards)) {
        const met =
          stream && stream.left < card.right && card.left < stream.right;
        const clear =
          (met ? Math.min(card.bottom, stream.top) : card.bottom) - card.top;
        if (clear < usable) {
          found.push(`a card has ${Math.round(clear)}px clear of the stream`);
        }
      }
      if (
        stream &&
        (Math.abs(stream.left - bar.left) > 1 ||
          Math.abs(stream.right - bar.right) > 1)
      ) {
        found.push(
          `the assistant runs ${stream.left} to ${stream.right}, the bar ${bar.left} to ${bar.right}`
        );
      }
      // A narrow stage puts the cube away while an inspector is open, and one
      // that is short as well does while any card stands on the right.
      if (!cube) {
        const away =
          innerWidth < 900 && innerHeight < 800
            ? '.stage-right > .inspector-float, .command-float > *'
            : '.inspector-float';
        return shown(away).length > 0 ? found : [...found, 'no cube'];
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
    [AROUND_THE_CUBE, CUBE, CARDS, USABLE_HEIGHT] as const
  );
}

/** Polled: a command's card and the conversation arrive in their own time. */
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

/**
 * Samples every frame from here on for the stream's edges against the bar's,
 * and for the stream over the cube, and says which frames were wrong. A look
 * at where things settle misses both: they met for the 200ms of a glide.
 */
async function watchFrames(page: Page) {
  expect(
    await page.evaluate(
      () =>
        matchMedia('(prefers-reduced-motion: reduce)').matches ||
        document.querySelector('[data-reduced-motion="true"]') !== null
    ),
    'motion is on'
  ).toBe(false);
  await page.evaluate((cubeSelector) => {
    const seen = { withStream: 0, wrong: [] as string[] };
    (window as unknown as { streamFrames: typeof seen }).streamFrames = seen;
    const box = (selector: string) => {
      const node = document.querySelector(selector);
      return node?.checkVisibility({ visibilityProperty: true })
        ? node.getBoundingClientRect()
        : null;
    };
    const look = () => {
      const stream = box('.assistant-panel');
      const bar = box('.command-bar');
      const cube = box(cubeSelector);
      if (stream && bar) {
        seen.withStream += 1;
        if (
          Math.abs(stream.left - bar.left) > 1 ||
          Math.abs(stream.right - bar.right) > 1
        ) {
          seen.wrong.push(
            `stream ${Math.round(stream.width)}px on a ${Math.round(bar.width)}px bar`
          );
        }
      }
      if (
        stream &&
        cube &&
        cube.left < stream.right - 0.5 &&
        stream.left < cube.right - 0.5 &&
        cube.top < stream.bottom - 0.5 &&
        stream.top < cube.bottom - 0.5
      ) {
        seen.wrong.push(
          `stream over ${Math.round(cube.bottom - Math.max(cube.top, stream.top))}px of the cube`
        );
      }
      requestAnimationFrame(look);
    };
    look();
  }, CUBE);
  return async (state: string, { shown = false } = {}) => {
    // Past the longest a glide here has taken, and with frames to show: a
    // busy machine draws few of them in that time.
    await page.waitForTimeout(400);
    if (shown) {
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                (
                  window as unknown as {
                    streamFrames: { withStream: number };
                  }
                ).streamFrames.withStream
            ),
          { message: `${state}: frames with the assistant`, timeout: 20_000 }
        )
        .toBeGreaterThan(5);
    }
    const seen = await page.evaluate(() => {
      const all = (
        window as unknown as {
          streamFrames: { withStream: number; wrong: string[] };
        }
      ).streamFrames;
      const now = { ...all };
      all.withStream = 0;
      all.wrong = [];
      return now;
    });
    expect(seen.wrong, state).toEqual([]);
  };
}

/** Turns enough to fill the stage, so History has a height to take. */
async function talkAtLength(page: Page) {
  for (const [index, text] of [
    'Add a 10 mm cube on the top face',
    'Add another beside it',
    'And one more behind them'
  ].entries()) {
    await askAssistant(page, text);
    await expect(page.locator('.assistant-card.proposal')).toHaveCount(
      index + 1
    );
  }
}

const historyButton = (page: Page) =>
  page.locator('.assistant-head').getByRole('button', { name: 'History' });

const streamHeight = (page: Page) =>
  page
    .locator('.assistant-panel')
    .evaluate((panel) => panel.getBoundingClientRect().height);

for (const { viewport, hasTouch } of STAGES) {
  test.describe(`${viewport.width} × ${viewport.height}, ${pointerName(hasTouch)}`, () => {
    test.use({ viewport, hasTouch });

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
          await historyButton(page).click();
          await expectClear(page, 'with the history open');

          // Tucked away, the cube is back where it was.
          await page.keyboard.press('Control+j');
          await expect(page.locator('.assistant-panel')).toBeHidden();
          await promptField(page).evaluate((field) => field.blur());
          await expect.poll(async () => (await places()).at(-1)).toBe(rest);
        }
      );
    }

    test('the bar has the assistant’s edges on every frame it opens and closes', async ({
      page
    }) => {
      await openBracket(page, true);
      const framesAreRight = await watchFrames(page);
      const hide = async () => {
        await page.getByRole('button', { name: 'Hide the assistant' }).click();
        await expect(page.locator('.assistant-panel')).toBeHidden();
        await promptField(page).evaluate((field) => field.blur());
      };

      // From the bar's narrow rest width, by the key and by a tap.
      await page.keyboard.press('Control+j');
      await expect(page.locator('.assistant-panel')).toBeVisible();
      await framesAreRight('opening by key', { shown: true });
      await hide();
      await framesAreRight('closing');
      if (hasTouch) await promptField(page).tap();
      else await promptField(page).click();
      await expect(page.locator('.assistant-panel')).toBeVisible();
      await framesAreRight('opening by a press', { shown: true });
      await hide();
      await framesAreRight('closing again');
    });

    test('History opens and closes clear of the cube on every frame', async ({
      page
    }) => {
      await openBracket(page, true);
      await openAssistant(page);
      await talkAtLength(page);
      await expectClear(page, 'before History');
      const everyday = await streamHeight(page);
      const framesAreRight = await watchFrames(page);

      for (const round of ['once', 'again']) {
        await historyButton(page).click();
        await framesAreRight(`opening History ${round}`, { shown: true });
        expect(await streamHeight(page)).toBeGreaterThan(everyday + 100);
        await historyButton(page).click();
        await framesAreRight(`closing History ${round}`, { shown: true });
        expect(
          Math.abs((await streamHeight(page)) - everyday)
        ).toBeLessThanOrEqual(1);
      }
    });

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
      const face = {
        x: box.x + box.width / 2 - 14,
        y: box.y + box.height / 2 + 12
      };
      if (hasTouch) await page.touchscreen.tap(face.x, face.y);
      else await page.mouse.click(face.x, face.y);
      await expect.poll(async () => before.equals(await drawn())).toBe(false);
      await expect(page.locator('.assistant-panel')).toBeVisible();
      await expectClear(page, 'after a turn');
    });
  });
}

/** The cards that can stand on the right with the assistant open. */
const CARDS_TO_OPEN = [
  {
    name: 'a feature’s inspector',
    docked: true,
    card: '.stage-right > .inspector-float',
    open: async (page: Page) => {
      await featureCardFromHistory(
        page,
        page
          .locator('.feature-row, .history-timeline li')
          .filter({ hasText: 'Base plate' })
          .first()
      );
    }
  },
  {
    name: 'Measure',
    docked: true,
    card: '.command-float > .measurement-dock',
    open: async (page: Page) => {
      await promptField(page).fill('/measure');
      await page.keyboard.press('Enter');
    }
  },
  {
    name: 'an unpinned panel',
    docked: false,
    card: '.panel-unpinned',
    open: async (page: Page) => {
      await page
        .locator('.instrument-rail')
        .getByRole('button', { name: /^Parameters/ })
        .click();
    }
  }
];

/** Too short for a card, the cube and the assistant one over another. */
const SHORT = { width: 800, height: 600 };

for (const { viewport, hasTouch } of [
  ...STAGES,
  { viewport: { width: 1366, height: 1024 }, hasTouch: true },
  { viewport: SHORT, hasTouch: true }
]) {
  test.describe(`a card at ${viewport.width} × ${viewport.height}, ${pointerName(hasTouch)}`, () => {
    test.use({ viewport, hasTouch });

    // Upright, History took all of the stage over the prompt and the cube,
    // and left the inspector no height at all.
    for (const { name, docked, card, open } of CARDS_TO_OPEN) {
      test(
        `${name} keeps a height to work in beside the assistant`,
        (viewport.width === 768 && name.endsWith('inspector')) ||
          (viewport === SHORT && name === 'Measure')
          ? { tag: '@ci-smoke' }
          : {},
        async ({ page }) => {
          test.setTimeout(90_000);
          await openBracket(page, docked);
          await openAssistant(page);
          await talkAtLength(page);
          await open(page);
          await expect(page.locator(card)).toBeVisible();
          const settled = async (state: string) => {
            await expect(page.locator(card), state).toHaveCount(1);
            await expectClear(page, state);
          };
          await openAssistant(page);
          await settled('with the assistant open');
          await historyButton(page).click();
          await expect(historyButton(page)).toHaveAttribute(
            'aria-pressed',
            'true'
          );
          await settled('with the history open');
          await historyButton(page).click();
          await settled('with the history closed again');
          await promptField(page).fill('/');
          await expect(page.locator('.command-bar-float')).toBeVisible();
          await settled('with the list open');
        }
      );
    }
  });
}

test.describe('the cube put away at 800 × 600, touch', () => {
  test.use({ viewport: SHORT, hasTouch: true });

  test('it is back once the assistant or Measure closes', async ({ page }) => {
    test.setTimeout(90_000);
    const cube = page.locator('.orientation-widget');
    const measure = page.locator('.command-float > .measurement-dock');
    const toggleMeasure = async () => {
      await promptField(page).fill('/measure');
      await page.keyboard.press('Enter');
    };
    await openBracket(page, true);
    await openAssistant(page);
    await expect(cube).toBeVisible();
    await toggleMeasure();
    await expect(measure).toBeVisible();
    await openAssistant(page);
    await expect(cube).toBeHidden();

    await page.keyboard.press('Control+j');
    await expect(page.locator('.assistant-panel')).toBeHidden();
    await expect(measure).toBeVisible();
    await expect(cube).toBeVisible();

    await openAssistant(page);
    await expect(cube).toBeHidden();
    await toggleMeasure();
    await expect(measure).toHaveCount(0);
    await openAssistant(page);
    await expect(cube).toBeVisible();
    await expectClear(page, 'with Measure closed again');
  });
});

// Panels can be set to 256, 296 or 360px (View options, Column width). At the
// widest, History ran over the panel's left edge from a guess of 300px.
test.describe('the widest panel at 1280 × 800, touch', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: true });

  test('an unpinned panel is clear of the assistant and its history', async ({
    page
  }) => {
    test.setTimeout(90_000);
    await openBracket(page, false, { width: 'wide' });
    await openAssistant(page);
    await talkAtLength(page);
    await page
      .locator('.instrument-rail')
      .getByRole('button', { name: /^History/ })
      .click();
    const panel = page.locator('.panel-unpinned');
    await expect(panel).toBeVisible();
    expect((await panel.boundingBox())!.width).toBe(360);
    await openAssistant(page);
    await expectClear(page, 'with the assistant open');
    await historyButton(page).click();
    await expect(historyButton(page)).toHaveAttribute('aria-pressed', 'true');
    await expectClear(page, 'with the history open');
  });
});

/** Panels on one side, on neither, on both, and two columns on one. */
const DESKTOP_LAYOUTS: Record<string, SeedPanelLayout> = {
  'panels docked': ALL_PANELS_DOCKED,
  'no panel open': MODEL_ONLY,
  'panels docked on both sides': {
    left: [['bodies']],
    right: [['parameters', 'history']]
  },
  'two columns docked': { right: [['bodies'], ['parameters', 'history']] }
};

/** Laptop and desktop windows, across the widths the bar gives way in. */
const WINDOWS = [
  { width: 1024, height: 768 },
  { width: 1100, height: 700 },
  { width: 1200, height: 800 },
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
  { width: 1600, height: 900 }
];

test.describe('a desktop window', () => {
  test.use({ viewport: WINDOWS[0], hasTouch: false });

  for (const [name, layout] of Object.entries(DESKTOP_LAYOUTS)) {
    test(`the assistant is the bar's width at every size, ${name}`, async ({
      page
    }) => {
      test.setTimeout(90_000);
      await openBracket(page, layout);
      await openAssistant(page);
      const everySize = async (state: string) => {
        for (const size of WINDOWS) {
          await page.setViewportSize(size);
          await expectClear(page, `${state} at ${size.width}`);
        }
      };
      await everySize('open');
      await page.setViewportSize(WINDOWS[0]!);
      await page.keyboard.press('Control+j');
      await promptField(page).evaluate((field) => field.blur());
      await page.keyboard.press('s');
      await page
        .locator('.sketch-plane-prompt .sketch-plane-tile')
        .first()
        .click();
      await expect(page.locator('.sketch-relations')).toBeVisible();
      await openAssistant(page);
      await everySize('in a sketch');
    });
  }
});

for (const { name, viewport, hasTouch } of [
  {
    name: 'a desktop window with the room',
    viewport: { width: 1280, height: 800 },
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
