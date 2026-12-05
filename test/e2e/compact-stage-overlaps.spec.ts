import type { Locator, Page } from '@playwright/test';
import {
  expectCompactWorkspace,
  newCompactProject,
  preferCompact,
  waitForSheetToSettle
} from './compactHelpers';
import { expect, MODEL_ONLY, stubApi, test } from './openzcad-fixtures';

const PHONE = { width: 440, height: 956 };

async function openCompact(page: Page, scheme: 'light' | 'dark') {
  await stubApi(page, { panelLayout: MODEL_ONLY });
  await preferCompact(page);
  await page.emulateMedia({ colorScheme: scheme });
  await page.setViewportSize(PHONE);
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
}

function sheet(page: Page) {
  return page.locator('.compact-sheet');
}

function sketchTools(page: Page) {
  return page.getByRole('toolbar', { name: 'Sketch tools' });
}

/** The open sketch's plane points in client pixels. */
async function planeToScreen(page: Page, points: [number, number][]) {
  const state = await page.locator('.viewer-host canvas').evaluate(
    (element, project) =>
      new Promise<{ screen: { x: number; y: number }[] }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-sketch-state', {
            detail: {
              project: project.map(([x, y]) => ({ x, y })),
              resolve: (value: { screen: { x: number; y: number }[] } | null) =>
                resolve(value ?? { screen: [] })
            }
          })
        );
      }),
    points
  );
  return state.screen;
}

/** A circle on Top, finished: one region ready to extrude. */
async function circleSketch(page: Page) {
  await page
    .getByRole('group', { name: 'Build tray' })
    .getByRole('button', { name: 'All tools' })
    .tap();
  await sheet(page)
    .getByRole('region', { name: 'Create' })
    .getByRole('button', { name: 'Sketch', exact: true })
    .tap();
  await sheet(page).getByRole('button', { name: 'Top (XY)' }).tap();
  await expect(sketchTools(page)).toBeVisible({ timeout: 30_000 });
  await sketchTools(page)
    .getByRole('button', { name: /^Circle:/, exact: true })
    .tap();
  await waitForSheetToSettle(page);
  for (const point of await planeToScreen(page, [
    [0, 0],
    [15, 0]
  ])) {
    await page.touchscreen.tap(point.x, point.y);
  }
  await sketchTools(page)
    .getByRole('button', { name: 'Select', exact: true })
    .tap();
  await page.getByRole('button', { name: 'Finish Sketch', exact: true }).tap();
  await expect(sketchTools(page)).toHaveCount(0);
}

/** Extrude from Build's tray, the circle's region picked. */
async function startExtrude(page: Page): Promise<Locator> {
  await sheet(page)
    .getByRole('group', { name: 'Build tray' })
    .getByRole('button', { name: 'Extrude' })
    .tap();
  const bar = sheet(page).getByRole('group', { name: 'Extrude command' });
  const centre = await page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<{ x: number; y: number }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points: [[0, 0, 0]],
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points[0]!)
            }
          })
        );
      })
  );
  await expect
    .poll(
      async () => {
        if ((await bar.count()) === 0) {
          await page.touchscreen.tap(centre.x, centre.y);
        }
        return bar.count();
      },
      { timeout: 60_000 }
    )
    .toBe(1);
  return bar;
}

/** The armed arrow's grab point and the value chip, in client pixels. */
async function handleAndChip(page: Page) {
  const canvas = page.locator('.viewer-host canvas');
  const box = (await canvas.boundingBox())!;
  const handles = JSON.parse(
    (await canvas.getAttribute('data-e2e-region-handles')) ?? '[]'
  ) as { x: number; y: number }[];
  const chip = await page
    .getByTestId('direct-manipulation-value')
    .first()
    .boundingBox();
  return {
    grab: handles[0]
      ? { x: box.x + handles[0].x, y: box.y + handles[0].y }
      : null,
    chip
  };
}

/** Where the controls riding the sheet start: the stage's clear foot. */
async function ridingTop(page: Page) {
  return page.evaluate(() =>
    Math.min(
      ...[...document.querySelectorAll('.compact-stage-controls > *')]
        .map((element) => element.getBoundingClientRect())
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .map((rect) => rect.top),
      document.querySelector('.compact-sheet')!.getBoundingClientRect().top
    )
  );
}

test.describe('the compact stage over a running Extrude (iPhone review)', () => {
  test.use({ hasTouch: true, isMobile: false });

  for (const scheme of ['dark', 'light'] as const) {
    test(
      `keeps the stage's own controls off each other at 440×956, ${scheme}`,
      scheme === 'dark' ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        test.setTimeout(240_000);
        await openCompact(page, scheme);
        await circleSketch(page);
        const bar = await startExtrude(page);
        const row = sheet(page).locator(
          '.compact-command-row .compact-tray-row'
        );

        // N4: the row says the operation once, on Options; the chip says the
        // step.
        const options = row.getByRole('button', { name: /^Extrude options, / });
        const operation = ((await options.textContent()) ?? '').trim();
        expect(operation).toBe('Auto');
        await expect(row.locator('.compact-step-chip')).not.toHaveText(
          operation
        );

        // N2: the keypad raises the sheet; the arrow and its value stand
        // clear above the controls riding its edge.
        await options.tap();
        await bar.getByRole('button', { name: 'Distance', exact: true }).tap();
        const keypad = bar.getByRole('dialog', { name: /value$/ });
        await expect(keypad).toBeVisible();
        await waitForSheetToSettle(page);
        await page.screenshot({
          path: test.info().outputPath(`${scheme}-keypad.png`)
        });
        await expect
          .poll(
            async () => {
              const floor = await ridingTop(page);
              const { grab, chip } = await handleAndChip(page);
              return (
                grab !== null &&
                grab.y < floor &&
                (chip === null || chip.y + chip.height <= floor)
              );
            },
            { timeout: 10_000 }
          )
          .toBe(true);

        // N3: the value waits to be replaced without a selection in the
        // field (a phone draws drag handles around one), and the first key
        // still replaces it.
        const field = keypad.getByRole('textbox').first();
        await expect(field).toHaveAttribute('data-replace', 'true');
        expect(
          await field.evaluate(
            (input: HTMLInputElement) =>
              input.selectionEnd! - input.selectionStart!
          )
        ).toBe(0);
        for (const digit of '12') {
          await keypad
            .locator('.keypad-key')
            .filter({ hasText: new RegExp(`^${digit}$`) })
            .tap();
        }
        await expect(field).toHaveValue('12');
        await keypad.getByRole('button', { name: /^Apply/ }).tap();
        await expect(keypad).toHaveCount(0);
        const done = row.getByRole('button', { name: 'Done' });
        await expect(done).toBeEnabled({ timeout: 30_000 });
        await done.tap();
        await expect(bar).toHaveCount(0);
        await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
          'data-e2e-rendered-bodies',
          '1',
          { timeout: 60_000 }
        );

        // N1: the result's status line stands alone at the stage's top: the
        // desktop's Edit Sketch shortcut is not drawn over it, nor left bare
        // on the model after it.
        const status = page.locator('.workspace-toast:not(.hidden)');
        await expect(status).toContainText('Extruded');
        await expect(page.locator('.revert-sketch-pill')).toBeHidden();
        await page.screenshot({
          path: test.info().outputPath(`${scheme}-after-done.png`)
        });
      }
    );
  }

  test(
    'lets More rest again once its sheet closes, light',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(240_000);
      await openCompact(page, 'light');
      const more = page
        .locator('.compact-header')
        .getByRole('button', { name: 'More' });
      const rest = await more.evaluate(
        (el) => getComputedStyle(el).backgroundColor
      );
      await more.tap();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await more.tap();
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      // N14: a touch leaves :hover standing on what it tapped; the button
      // must not keep the hover's filled circle.
      await expect
        .poll(() => more.evaluate((el) => getComputedStyle(el).backgroundColor))
        .toBe(rest);
    }
  );
});
