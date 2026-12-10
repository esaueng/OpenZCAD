import type { Locator, Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expect,
  expectBodyCount,
  pressTool,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * #2271: exact entry docked at the stage's foot stands on the running
 * command's bar, and stays clear of it when the bar grows under it. A value
 * the kernel refuses adds the bar's sentence ("R: …"), and the bar rose
 * over the docked control's row, Apply included: at report time the bar
 * took Apply's clicks, and since #2451 lifted the control over the lane the
 * control covered the sentence instead. The control now rises with the bar.
 *
 * The issue's tablet size, where the bar is narrow and the sentence wraps:
 * at 820 × 1180 the refused radius grows Fillet's bar by about 70 px.
 */
test.use({ viewport: { width: 820, height: 1180 } });

/** The command value handles, in page pixels. */
async function commandHandles(page: Page) {
  const raw = await page
    .locator('.viewer-host canvas')
    .getAttribute('data-e2e-command-handles');
  return JSON.parse(raw ?? '{}') as Record<string, { x: number; y: number }>;
}

/** Whether the middle of `locator` is drawn on top, hit by a pointer there. */
function onTop(locator: Locator) {
  return locator.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const hit = document.elementFromPoint(
      box.x + box.width / 2,
      box.y + box.height / 2
    );
    return hit !== null && element.contains(hit);
  });
}

test(
  'a docked value stays clear of the command bar as a refusal grows it (#2271)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Docked keypad clearance');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'cylinder', {
      sizes: { radius: '10', height: '20' }
    });
    await expectBodyCount(page, 1);

    await pressTool(page, /^Fillet/);
    const bar = page.getByRole('group', { name: 'Fillet command' });
    await bar.locator('summary').click();
    await bar.getByRole('button', { name: 'Select all 2 edges' }).click();
    await bar.locator('summary').click();
    await expect
      .poll(async () => (await commandHandles(page)).radius)
      .toBeTruthy();

    // Zoom in on empty stage until the radius handle leaves the screen: its
    // chip, kept on the canvas at the edge, is no place for the value, which
    // opens at the stage's foot instead.
    await page.mouse.move(410, 177);
    for (let step = 0; step < 10; step += 1) {
      await page.mouse.wheel(0, -500);
      await page.waitForTimeout(100);
    }
    await expect
      .poll(async () => {
        const radius = (await commandHandles(page)).radius;
        return (
          !radius ||
          radius.x < 0 ||
          radius.x > 820 ||
          radius.y < 0 ||
          radius.y > 1180
        );
      })
      .toBe(true);

    // A radius that builds, typed into the running command: the value
    // opens near the stage's foot, clear of the bar (docked on it, or over
    // its chip kept at the canvas's edge just above it).
    const keypad = page.locator('.numeric-keypad');
    const apply = keypad.getByRole('button', { name: /^Apply/ });
    const done = bar.getByRole('button', { name: /Done/ });
    const barTop = async () => (await bar.boundingBox())?.y ?? null;
    const clearance = async () => {
      const [pad, top] = await Promise.all([keypad.boundingBox(), barTop()]);
      return pad && top !== null ? top - (pad.y + pad.height) : null;
    };
    await page.keyboard.type('1');
    await expect(keypad).toBeVisible();
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    // That radius built, so the bar is at its resting height.
    await expect(done).toBeEnabled({ timeout: 30_000 });
    const resting = await clearance();
    const restingTop = await barTop();
    expect(resting).not.toBeNull();
    expect(resting!).toBeGreaterThanOrEqual(0);

    // Far more than the 10 mm cylinder can take: the kernel refuses it and
    // the bar grows by its sentence.
    await keypad.locator('input').fill('1000');
    const status = bar.getByRole('status');
    await expect(status).toContainText(/^R: \S/, { timeout: 30_000 });

    // The bar grew past the gap the value stood in, so a value left where it
    // was placed would be under it: the case this guards.
    await expect
      .poll(async () => restingTop! - (await barTop())!)
      .toBeGreaterThan(resting!);

    // The control rises with the bar: its row ends above the bar's top, and
    // both the sentence and the control take a pointer where they are drawn.
    await expect.poll(clearance).toBeGreaterThanOrEqual(0);
    expect(await onTop(status)).toBe(true);
    expect(await onTop(keypad.locator('input'))).toBe(true);

    // A radius that builds again: the enabled Apply takes a pointer click.
    await keypad.locator('input').fill('1.5');
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    expect(await onTop(apply)).toBe(true);
    const box = (await apply.boundingBox())!;
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect(keypad).toHaveCount(0);
    await expect(done).toBeEnabled({
      timeout: 30_000
    });
  }
);
