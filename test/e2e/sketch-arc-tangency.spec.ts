import type { Locator, Page } from '@playwright/test';
import type { SketchObjectData } from '@openzcad/shared';
import { expect, stubApi, test } from './openzcad-fixtures';

/**
 * S07 arc tangency and the diameter dimension through the real rail, keys
 * and keypad: Tangent takes two circles and brings them together from
 * outside, as they were (undone in one step); D on a selected circle pins
 * its diameter, whose label edits as Ø and switches to R on the same
 * constraint. Closed-form solves live in test/sketch-arc-tangency.test.ts;
 * this proves the wiring.
 */

type Circle = Extract<SketchObjectData, { objectKind: 'circle' }>;

async function liveCircles(canvas: Locator): Promise<Circle[]> {
  const state = await canvas.evaluate(
    (element) =>
      new Promise<{ objects: { data: SketchObjectData }[] }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-sketch-state', {
            detail: { resolve }
          })
        );
      })
  );
  return state.objects
    .map(({ data }) => data)
    .filter((data): data is Circle => data.objectKind === 'circle');
}

const centreGap = ([a, b]: Circle[]) =>
  Math.hypot(
    Number(b!.centerX) - Number(a!.centerX),
    Number(b!.centerY) - Number(a!.centerY)
  ) -
  Number(a!.radius) -
  Number(b!.radius);

async function newSketch(page: Page, name: string) {
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);
  if (
    !(await page.getByRole('checkbox', { name: 'Snap to grid' }).isVisible())
  ) {
    await page.getByRole('button', { name: /Sketch palette/ }).click();
  }
  const gridSnap = page.getByRole('checkbox', { name: 'Snap to grid' });
  if (await gridSnap.isChecked()) await gridSnap.uncheck();
  await page.getByRole('button', { name: /Sketch palette/ }).click();
  await expect(gridSnap).toBeHidden();
}

test(
  'Tangent brings two circles together from outside, and D pins a circle’s diameter that switches to a radius',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await newSketch(page, 'Arc tangency');
    const canvas = page.locator('.viewer-host canvas');
    const bounds = (await canvas.boundingBox())!;
    const at = (fx: number, fy: number) => ({
      x: bounds.x + bounds.width * fx,
      y: bounds.y + bounds.height * fy
    });
    const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
    // Two circles apart: radii 60 and 40 px, centres ~300 px apart.
    const centres = [at(0.35, 0.6), at(0.35, 0.6)] as const;
    centres[1].x += 300;
    const radii = [60, 40] as const;
    for (const [index, centre] of centres.entries()) {
      await rail.getByRole('button', { name: /^Circle/ }).click();
      await page.mouse.move(centre.x, centre.y);
      await page.mouse.down();
      await page.mouse.move(centre.x + radii[index]!, centre.y, { steps: 6 });
      await page.mouse.up();
    }
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await liveCircles(canvas)).length).toBe(2);
    const drawn = await liveCircles(canvas);
    expect(centreGap(drawn)).toBeGreaterThan(1);

    const relations = page.getByRole('toolbar', { name: 'Relations' });
    const status = page.getByRole('contentinfo');
    await relations
      .getByRole('button', { name: 'Tangent', exact: true })
      .click();
    // Picked on their left rims, away from each other's.
    await page.mouse.click(centres[0].x - radii[0], centres[0].y);
    await expect(status).toContainText('Tangent: pick 2 of 2.');
    await page.mouse.click(centres[1].x, centres[1].y + radii[1]);
    await expect(status).toContainText('Tangent constraint added and applied', {
      timeout: 30_000
    });
    const touching = await liveCircles(canvas);
    // From outside, as they lay: the centres are rA + rB apart.
    expect(Math.abs(centreGap(touching))).toBeLessThan(1e-6);
    // The first pick held where it was; the second came to meet it.
    expect(touching[0]).toEqual(drawn[0]);
    // One undo removes the relation and its applied geometry together.
    await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(async () => liveCircles(canvas)).toEqual(drawn);

    // D on a selected circle pins its diameter.
    await page.keyboard.press('v');
    await page.mouse.click(centres[0].x, centres[0].y - radii[0]);
    await page.keyboard.press('d');
    await expect(status).toContainText('Diameter constraint added', {
      timeout: 30_000
    });
    const label = page.getByRole('button', { name: /^Edit driving diameter:/ });
    await expect(label).toContainText('Ø');
    const constraintId = await label.getAttribute('data-constraint-id');
    expect(constraintId).toBeTruthy();

    await label.click();
    const diameterEditor = page.getByRole('dialog', { name: 'Diameter value' });
    await expect(diameterEditor).toBeVisible();
    await diameterEditor.getByRole('textbox').fill('30');
    await diameterEditor
      .getByRole('button', { name: 'Apply diameter' })
      .click();
    await expect(label).toContainText('Ø 30 mm');
    await expect
      .poll(async () => Number((await liveCircles(canvas))[0]!.radius))
      .toBeCloseTo(15, 8);

    // Switched to R on its editor, the same dimension becomes a radius.
    await label.click();
    await expect(diameterEditor).toBeVisible();
    await page
      .locator('.numeric-keypad')
      .getByRole('radio', { name: 'R Radius' })
      .click();
    const radiusEditor = page.getByRole('dialog', { name: 'Radius value' });
    await expect(radiusEditor.getByRole('textbox')).toHaveValue('15');
    await radiusEditor.getByRole('textbox').fill('12');
    await radiusEditor.getByRole('button', { name: 'Apply radius' }).click();
    const radius = page.getByRole('button', { name: /^Edit driving radius:/ });
    await expect(radius).toContainText('R 12 mm');
    await expect(radius).toHaveAttribute('data-constraint-id', constraintId!);
    await expect(label).toHaveCount(0);
    await expect
      .poll(async () => Number((await liveCircles(canvas))[0]!.radius))
      .toBeCloseTo(12, 8);
    expect(pageErrors).toEqual([]);
  }
);
