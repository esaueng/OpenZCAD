import {
  expect,
  createPrimitiveInPlace,
  enableFullRender,
  revealModelPanel,
  stubAnonymousApi,
  test
} from './openzcad-fixtures';

test(
  'cross-mode Fillet frames the whole model between Build rails',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await enableFullRender(page);
    await stubAnonymousApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page
      .getByRole('button', { name: /Open demo: Mounting Bracket/ })
      .click();
    await expect(
      page.getByRole('button', { name: 'Tweak', exact: true })
    ).toBeVisible({ timeout: 90_000 });
    await revealModelPanel(page, 'Revisions');
    await page.getByRole('button', { name: 'Tweak', exact: true }).click();
    await page.keyboard.press('ControlOrMeta+k');
    await page
      .getByRole('combobox', { name: 'Search commands', exact: true })
      .fill('fillet');
    await expect(
      page.getByRole('option', { name: /Fillet.*Switch to Build/ })
    ).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(
      page.getByRole('group', { name: 'Fillet command', exact: true })
    ).toBeFocused();
    await expect
      .poll(
        () =>
          page.locator('.viewer-host canvas').evaluate(async (canvas) => {
            const state = await new Promise<{
              bodyFaces: {
                visible: boolean;
                worldBounds?: { min: number[]; max: number[] };
              }[];
            }>((resolve) =>
              canvas.dispatchEvent(
                new CustomEvent('openzcad:e2e-render-policy', {
                  detail: { resolve }
                })
              )
            );
            const boxes = state.bodyFaces
              .filter((face) => face.visible && face.worldBounds)
              .map((face) => face.worldBounds!);
            if (!boxes.length) return false;
            const min = [0, 1, 2].map((axis) =>
              Math.min(...boxes.map((box) => box.min[axis]!))
            );
            const max = [0, 1, 2].map((axis) =>
              Math.max(...boxes.map((box) => box.max[axis]!))
            );
            const points = [min[0], max[0]].flatMap((x) =>
              [min[1], max[1]].flatMap((y) =>
                [min[2], max[2]].map((z) => [x, y, z])
              )
            );
            const projected = await new Promise<{
              points: { x: number; y: number }[];
            }>((resolve) =>
              canvas.dispatchEvent(
                new CustomEvent('openzcad:e2e-project-points', {
                  detail: { points, resolve }
                })
              )
            );
            const left = document
              .querySelector('.command-rail')!
              .getBoundingClientRect().right;
            const right = document
              .querySelector('.instrument-rail')!
              .getBoundingClientRect().left;
            return projected.points.every(
              (point) => point.x > left + 8 && point.x < right - 8
            );
          }),
        { timeout: 20_000 }
      )
      .toBe(true);
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('region', { name: '3D viewport', exact: true })
    ).toBeFocused();
  }
);

test(
  'fillet value stays reachable after resizing during edge selection',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await enableFullRender(page);
    await stubAnonymousApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page
      .getByRole('button', { name: 'New project', exact: true })
      .click();
    await createPrimitiveInPlace(page, 'box');
    const canvas = page.locator('.viewer-host canvas');
    await expect
      .poll(() =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        )
      )
      .toBe(true);
    const operation = page.locator('.selection-callout-chip');
    await operation
      .getByRole('button', { name: 'Selection: Chamfer', exact: true })
      .click();
    await page.setViewportSize({ width: 390, height: 844 });
    await operation
      .getByRole('button', { name: 'Select all 12 edges', exact: true })
      .click();
    await operation
      .getByRole('button', { name: 'Selection: Fillet', exact: true })
      .click();
    await page.setViewportSize({ width: 1440, height: 1000 });
    // Normal pointer input must reach this control; the viewer rail used to
    // intercept it after the width change. Do not force the click.
    await page.getByTestId('direct-manipulation-value').click();
    const keypad = page.getByRole('dialog', {
      name: 'Radius value',
      exact: true
    });
    await keypad.getByRole('textbox').fill('1');
    await expect
      .poll(
        () =>
          canvas.evaluate((element) =>
            Number((element as HTMLElement).dataset.e2ePreviewBlendCount ?? 0)
          ),
        { timeout: 30_000 }
      )
      .toBe(12);
    await keypad
      .getByRole('button', { name: 'Apply radius', exact: true })
      .click();
    await expect(page.getByRole('contentinfo')).toContainText(
      'Filleted 12 edges at 1 mm.'
    );
  }
);

test.describe('touch editing', () => {
  test.use({ hasTouch: true, isMobile: true });
  test(
    'phone editing keeps real model pixels visible and every parameter reachable',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewportSize({ width: 390, height: 844 });
      await enableFullRender(page);
      await stubAnonymousApi(page);
      // Let the mode render before its lazy sheet, as on a cold connection.
      // The sheet's mount must reframe even if the mode's first fit ran early.
      await page.route(
        /\/(?:src\/components\/TweakPanel\.tsx|assets\/TweakPanel-[^/]+\.js)(?:\?.*)?$/,
        async (route) => {
          await new Promise((resolve) => setTimeout(resolve, 350));
          await route.continue();
        }
      );
      await page.goto('/');
      await page
        .getByRole('button', { name: /Open demo: Mounting Bracket/ })
        .click();
      await expect(
        page.getByRole('button', { name: 'Tweak', exact: true })
      ).toBeVisible({ timeout: 90_000 });
      await page.keyboard.press('ControlOrMeta+k');
      await page
        .getByRole('combobox', { name: 'Search commands', exact: true })
        .fill('Plate thickness');
      await expect(
        page.getByRole('option', { name: /plate_t = 8/ })
      ).toBeVisible();
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Tweak', exact: true }).click();
      const panel = page.getByRole('complementary', {
        name: 'Parameters',
        exact: true
      });
      await expect(panel).toBeVisible({ timeout: 30_000 });
      await expect(
        page.getByRole('button', { name: 'Show the parts list', exact: true })
      ).toHaveAttribute('aria-expanded', 'false');
      // Check painted face pixels, not just a canvas or body count. An opaque
      // scroll-card backdrop used to cover this entire region above the sheet.
      await expect
        .poll(
          async () => {
            const screenshot = await page.screenshot({
              animations: 'disabled'
            });
            return page.evaluate(async (base64) => {
              const image = new Image();
              image.src = `data:image/png;base64,${base64}`;
              await image.decode();
              const sample = document.createElement('canvas');
              sample.width = image.naturalWidth;
              sample.height = image.naturalHeight;
              const context = sample.getContext('2d')!;
              context.drawImage(image, 0, 0);
              const top = document
                .querySelector('.topbar')!
                .getBoundingClientRect().bottom;
              const bottom = document
                .querySelector('.tweak-flyouts')!
                .getBoundingClientRect().top;
              const { data } = context.getImageData(
                60,
                Math.ceil(top),
                270,
                Math.floor(bottom - top)
              );
              let painted = 0;
              for (let index = 0; index < data.length; index += 4) {
                const [red, green, blue] = [
                  data[index]!,
                  data[index + 1]!,
                  data[index + 2]!
                ];
                if (red > 120 && red > green + 15 && green > blue + 30)
                  painted++;
              }
              return painted;
            }, screenshot.toString('base64'));
          },
          {
            timeout: 20_000,
            message: 'The bracket must remain painted above the editing sheet'
          }
        )
        .toBeGreaterThan(3000);
      const last = panel.getByRole('textbox', {
        name: 'Expression for fillet_r',
        exact: true
      });
      await last.scrollIntoViewIfNeeded();
      const inputBounds = await last.boundingBox();
      const sheetBounds = await page.locator('.tweak-flyouts').boundingBox();
      expect(inputBounds!.y + inputBounds!.height).toBeLessThan(
        sheetBounds!.y + sheetBounds!.height
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        await last.fill('unknown_parameter');
        await last.press('Enter');
        await expect(panel.getByRole('alert')).toContainText(
          'No change applied.'
        );
        await expect(last).toHaveValue('unknown_parameter');
        await expect(last).toHaveAttribute('aria-invalid', 'true');
        const feedback = panel.getByRole('alert');
        const feedbackBounds = await feedback.boundingBox();
        expect(feedbackBounds!.y + feedbackBounds!.height).toBeLessThanOrEqual(
          sheetBounds!.y + sheetBounds!.height
        );
        const details = feedback.getByRole('button', {
          name: 'View details',
          exact: true
        });
        await expect(details).toBeInViewport({ ratio: 1 });
        const toast = page.locator('.workspace-toast:not(.hidden)');
        await expect(toast).toContainText(
          'Parameter Fillet radius was not changed.'
        );
        expect((await toast.boundingBox())!.y).toBeGreaterThanOrEqual(
          sheetBounds!.y + sheetBounds!.height + 6
        );
      }
      const switcher = page.getByRole('group', {
        name: 'Tweak panels',
        exact: true
      });
      await switcher
        .getByRole('button', { name: 'Parts', exact: true })
        .click();
      await expect(
        page.getByRole('button', { name: 'Hide the parts list', exact: true })
      ).toHaveAttribute('aria-expanded', 'true');
      await expect(
        page
          .getByRole('toolbar', { name: 'Tweak tools', exact: true })
          .getByRole('button', { name: 'Parameters', exact: true })
      ).toHaveAttribute('aria-expanded', 'false');
      await expect(
        page.getByRole('complementary', { name: 'Parts', exact: true })
      ).toBeVisible();
      const part = page.getByRole('button', {
        name: 'Mounting Bracket',
        exact: true
      });
      await expect(part).toBeVisible();
      expect((await part.boundingBox())!.height).toBeGreaterThanOrEqual(24);
      await page
        .getByRole('button', { name: 'Close Tweak panel', exact: true })
        .click();
      await expect(
        page.getByRole('complementary', { name: 'Parts', exact: true })
      ).toHaveCount(0);
      await expect(panel).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Parameters', exact: true })
      ).toBeFocused();
      await page.setViewportSize({ width: 1024, height: 768 });
      await page
        .getByRole('button', { name: 'Parameters', exact: true })
        .click();
      const laptopLast = page.getByRole('textbox', {
        name: 'Expression for fillet_r',
        exact: true
      });
      await laptopLast.fill('unknown_parameter');
      await laptopLast.press('Enter');
      const laptopFeedback = page.getByRole('alert');
      await expect(laptopFeedback).toContainText('No change applied.');
      const laptopDetails = laptopFeedback.getByRole('button', {
        name: 'View details',
        exact: true
      });
      await expect(laptopDetails).toBeInViewport({ ratio: 1 });
      await expect(
        page.getByRole('button', { name: 'Close parameters', exact: true })
      ).toBeInViewport({ ratio: 1 });
      await laptopDetails.click();
      await expect(
        page.getByRole('heading', { name: 'Activity log', exact: true })
      ).toBeVisible();
      expect(errors).toEqual([]);
    }
  );
});

for (const width of [1440, 390]) {
  test(
    `readable parameters and cross-mode discovery at ${width}px`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      const errors: string[] = [];
      test.setTimeout(90_000);
      page.on('pageerror', (error) => errors.push(error.message));
      await page.setViewportSize({ width, height: 900 });
      await stubAnonymousApi(page);
      await page.goto('/');
      await page
        .getByRole('textbox', { name: 'Project name', exact: true })
        .fill('Design polish');
      // A phone's start screen offers it once, from its first row.
      await page
        .getByRole('button', {
          name: width === 390 ? 'New project' : 'Create a project',
          exact: true
        })
        .click();
      await expect(
        page.getByRole('button', { name: 'Build', exact: true })
      ).toBeVisible({ timeout: 30_000 });
      await revealModelPanel(page, 'Parameters');
      await page
        .getByRole('textbox', { name: 'New parameter name' })
        .fill('plate_t');
      await page
        .getByRole('textbox', { name: 'New parameter expression' })
        .fill('8');
      await page
        .getByRole('button', { name: 'Add parameter', exact: true })
        .click();
      await page.getByRole('button', { name: 'Tweak', exact: true }).click();
      await expect(page.getByText('Plate t', { exact: true })).toBeVisible();
      const field = page.getByRole('textbox', {
        name: 'Expression for plate_t',
        exact: true
      });
      await field.fill('unknown_parameter');
      await field.press('Enter');
      await expect(page.getByRole('alert')).toContainText('No change applied.');
      await expect(field).toHaveValue('unknown_parameter');
      await expect(field).toHaveAttribute('aria-invalid', 'true');
      await page.keyboard.press('ControlOrMeta+k');
      await page
        .getByRole('combobox', { name: 'Search commands', exact: true })
        .fill('box');
      await expect(
        page.getByRole('option', { name: /Box.*Switch to Build/ })
      ).toBeVisible();
      await page.keyboard.press('Enter');
      await expect(
        page.getByRole('button', { name: 'Build', exact: true })
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(
        page.getByRole('group', { name: 'Box command', exact: true })
      ).toBeVisible();
      await page.keyboard.press('Escape');
      expect(errors).toEqual([]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth)
      ).toBe(width);
    }
  );
}

test(
  'a temporary panel shares the pinned column, which stays open, and gives the room back',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await stubAnonymousApi(page);
    await page.goto('/');
    await page
      .getByRole('button', { name: 'Create a project', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'Build', exact: true })
    ).toBeVisible({ timeout: 30_000 });
    await page
      .getByRole('button', { name: 'Panel layout', exact: true })
      .click();
    await page.getByRole('menuitemradio', { name: /^Essentials/ }).click();
    await page.keyboard.press('Escape');
    await expect(
      page.getByRole('group', { name: 'Box command', exact: true })
    ).toBeHidden();
    await revealModelPanel(page, 'Parameters');
    const parameters = page.getByRole('region', {
      name: 'Parameters',
      exact: true
    });
    const parametersRail = page.getByRole('button', {
      name: 'Parameters panel',
      exact: true
    });
    const historyRail = page.getByRole('button', {
      name: 'History panel',
      exact: true
    });
    const before = await parameters.boundingBox();
    expect(before).not.toBeNull();
    await expect(parametersRail).toHaveAttribute('aria-pressed', 'true');

    for (const dismiss of ['close', 'escape'] as const) {
      await historyRail.click();
      const history = page.getByRole('region', {
        name: 'History',
        exact: true
      });
      await expect(history).toBeVisible();
      await expect(history).toBeFocused();
      // Essentials at 1440px has no room for a third column. The temporary
      // panel used to cover Parameters, pinned or not, and its rail button
      // read as closed; it stands under it now, in the same column.
      await expect(parameters).toBeVisible();
      await expect(parametersRail).toHaveAttribute('aria-pressed', 'true');
      await expect(
        parameters.getByRole('button', { name: 'Pin Parameters', exact: true })
      ).toHaveAttribute('aria-pressed', 'true');
      await expect(
        page.locator('.panel-column[data-side="right"]')
      ).not.toHaveAttribute('inert');
      await expect
        .poll(async () => {
          const pinned = (await parameters.boundingBox())!;
          const temporary = (await history.boundingBox())!;
          return (
            Math.abs(temporary.x - before!.x) < 0.5 &&
            Math.abs(pinned.x - before!.x) < 0.5 &&
            Math.abs(pinned.y - before!.y) < 0.5 &&
            pinned.y + pinned.height <= temporary.y &&
            // A one-row History takes little: Parameters keeps most of it.
            temporary.height < pinned.height
          );
        })
        .toBe(true);
      // Stated once, on the header's own Pin.
      await expect(history.locator('footer')).toHaveCount(0);
      await expect(history.getByRole('button', { name: /^Pin/ })).toHaveCount(
        1
      );
      // Parameters still takes input beside it.
      await parameters
        .getByRole('textbox', { name: 'New parameter name' })
        .fill('gap');
      await expect(
        parameters.getByRole('textbox', { name: 'New parameter name' })
      ).toHaveValue('gap');
      await parameters
        .getByRole('textbox', { name: 'New parameter name' })
        .fill('');

      if (dismiss === 'close') {
        await page
          .getByRole('button', { name: 'Close History', exact: true })
          .click();
      } else {
        await history.focus();
        await page.keyboard.press('Escape');
      }
      await expect(history).toHaveCount(0);
      await expect(historyRail).toBeFocused();
      // The room comes back: Parameters is where and as tall as it was.
      await expect
        .poll(async () => {
          const pinned = (await parameters.boundingBox())!;
          return (
            Math.abs(pinned.y - before!.y) < 0.5 &&
            Math.abs(pinned.height - before!.height) < 0.5
          );
        })
        .toBe(true);
      await expect(parametersRail).toHaveAttribute('aria-pressed', 'true');
    }
  }
);
