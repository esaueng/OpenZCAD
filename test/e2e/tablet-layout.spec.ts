import {
  createProject,
  expect,
  modelPanel,
  seedPanelLayout,
  stubAnonymousApi,
  test
} from './openzcad-fixtures';
import type { Page } from '@playwright/test';

/**
 * L02 slice 1 (docs/plans/ipad-touch-plan-2026-11-05.md): the workspace at
 * iPad sizes under touch emulation, which gives Chromium `pointer: coarse`
 * and `hover: none` as iPadOS Safari reports them. This is layout evidence
 * only; Safari's own toolbars and keyboard need a real device.
 */
const IPAD_SIZES = [
  { width: 820, height: 1180, smoke: true },
  { width: 1180, height: 820, smoke: true },
  { width: 768, height: 1024, smoke: false },
  { width: 1024, height: 768, smoke: false },
  { width: 1024, height: 1366, smoke: false },
  { width: 1366, height: 1024, smoke: false }
];

test.describe('the workspace on an iPad', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const { width, height, smoke } of IPAD_SIZES) {
    test(
      `fits ${width}×${height} with touch-sized targets`,
      smoke ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        await page.setViewportSize({ width, height });
        await stubAnonymousApi(page);
        await createProject(page, 'Tablet layout');

        const layout = await page.evaluate(() => {
          const shell = document
            .querySelector('.app-shell')!
            .getBoundingClientRect();
          const visible = (element: Element) => {
            const box = element.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.height > 0 &&
              getComputedStyle(element).visibility !== 'hidden'
            );
          };
          const name = (element: Element) =>
            element.getAttribute('aria-label') ??
            element.textContent?.trim() ??
            '';
          // A list that scrolls (the Tools catalog) reaches its own rows.
          const inScroller = (element: Element) => {
            for (
              let parent = element.parentElement;
              parent;
              parent = parent.parentElement
            ) {
              const style = getComputedStyle(parent);
              const scrolls = (overflow: string) =>
                overflow === 'auto' || overflow === 'scroll';
              if (
                (scrolls(style.overflowY) &&
                  parent.scrollHeight > parent.clientHeight) ||
                (scrolls(style.overflowX) &&
                  parent.scrollWidth > parent.clientWidth)
              ) {
                return true;
              }
            }
            return false;
          };
          const offScreen = [...document.querySelectorAll('button')]
            .filter(visible)
            .filter((button) => !inScroller(button))
            .filter((button) => {
              const box = button.getBoundingClientRect();
              return (
                box.left < -0.5 ||
                box.top < -0.5 ||
                box.right > innerWidth + 0.5 ||
                box.bottom > innerHeight + 0.5
              );
            })
            .map(name);
          const smallRailTargets = [
            ...document.querySelectorAll(
              '.instrument-rail .rail-button, button.command-rail'
            )
          ]
            .filter(visible)
            .filter((button) => {
              const box = button.getBoundingClientRect();
              return box.width < 44 || box.height < 44;
            })
            .map(name);
          return {
            coarse: matchMedia('(pointer: coarse)').matches,
            shell: { width: shell.width, height: shell.height },
            scrollWidth: document.documentElement.scrollWidth,
            offScreen,
            smallRailTargets
          };
        });

        expect(layout.coarse).toBe(true);
        expect(layout.shell.width).toBeCloseTo(width, 0);
        expect(layout.shell.height).toBeCloseTo(height, 0);
        expect(layout.scrollWidth).toBeLessThanOrEqual(width);
        expect(layout.offScreen).toEqual([]);
        expect(layout.smallRailTargets).toEqual([]);

        // A smaller focused field makes iOS zoom the page into it.
        const search = page.getByRole('combobox', { name: 'Search commands' });
        expect(
          await search.evaluate((field) =>
            parseFloat(getComputedStyle(field).fontSize)
          )
        ).toBeGreaterThanOrEqual(16);
      }
    );
  }

  /** The demo in Build, its Parameters panel docked. */
  async function openDemoParameters(page: Page) {
    await seedPanelLayout(page, { right: [['parameters']] });
    await stubAnonymousApi(page);
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .tap();
    const panel = modelPanel(page, 'Parameters');
    await expect(panel.getByText('Plate thickness')).toBeVisible({
      timeout: 60_000
    });
    return panel;
  }

  /*
   * An iPad in Split View. At half its width the project read "M…" beside
   * the mode switch, or was gone under it with the save state, and the
   * docked panel gave a parameter's name 0 to 43px, a letter to a line.
   */
  test('reads whole in half an iPad’s width', async ({ page }) => {
    await page.setViewportSize({ width: 590, height: 834 });
    const panel = await openDemoParameters(page);
    for (const width of [507, 540, 590, 639]) {
      await page.setViewportSize({ width, height: 834 });
      const identity = page.locator('.topbar-identity');
      const title = identity.locator('.project-title-button');
      await expect
        .poll(() =>
          title.evaluate((button) =>
            [button, ...button.querySelectorAll('*')].every(
              (part) => part.scrollWidth <= part.clientWidth + 1
            )
          )
        )
        .toBe(true);
      const island = (await identity.boundingBox())!;
      const save = (await identity.locator('.save-state').boundingBox())!;
      expect(save.x + save.width).toBeLessThanOrEqual(island.x + island.width);
      const modes = (await page
        .locator('.topbar > .mode-switch')
        .boundingBox())!;
      expect(modes.y).toBeGreaterThanOrEqual(island.y + island.height);
      // Under 521px the panel is a sheet of its own width.
      const name = (await panel.getByText('Plate thickness').boundingBox())!;
      expect(name.height).toBeLessThan(24);
    }
  });

  /*
   * The app's web view gets shorter as the keyboard opens. The docked panel
   * shrinks with it, and the field being typed in stood under its foot.
   */
  test('keeps the field being typed in clear of the keyboard', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1194, height: 834 });
    const panel = await openDemoParameters(page);
    const fields = panel.locator('.param-expression');
    const body = panel.locator('.model-panel-body');
    for (const index of [0, 3, (await fields.count()) - 1]) {
      await page.setViewportSize({ width: 1194, height: 834 });
      const field = fields.nth(index);
      await field.tap();
      await expect(field).toBeFocused();
      await page.setViewportSize({ width: 1194, height: 434 });
      await expect
        .poll(async () => {
          const box = (await field.boundingBox())!;
          const view = (await body.boundingBox())!;
          return (
            box.y >= view.y - 1 &&
            box.y + box.height <= view.y + view.height + 1
          );
        })
        .toBe(true);
      await field.blur();
    }
  });

  /*
   * On an English page Chromium drops the comma of an `<input type="number">`
   * and keeps the digits, so a cut typed at 2,5 landed at 25.
   */
  test('takes a decimal comma in a number field', async ({ page }) => {
    await page.setViewportSize({ width: 1180, height: 820 });
    await openDemoParameters(page);
    await page.getByRole('button', { name: /^Section view — now:/ }).tap();
    const panel = page.getByRole('group', {
      name: 'Section view',
      exact: true
    });
    const cut = panel.getByRole('spinbutton', { name: 'Cut position' });
    await cut.fill('');
    await cut.pressSequentially('2,5');
    await cut.press('Enter');
    await expect(cut).toHaveValue('2.5');

    // One that could be two numbers is not guessed at: it stays, and says so.
    await cut.fill('');
    await cut.pressSequentially('1,234');
    await cut.press('Enter');
    await expect(cut).toHaveValue('1,234');
    await expect(cut).toHaveAttribute('aria-invalid', 'true');
    await expect(panel.getByRole('alert')).toContainText('1.234 or 1234');
  });
});
