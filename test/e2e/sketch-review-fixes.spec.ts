import type { Page } from '@playwright/test';
import { expect, revealModelPanel, stubApi, test } from './openzcad-fixtures';

/**
 * Sketch findings from the 13 November design review: a selected line takes
 * a driving length from the Dimension key (I39); the sketch's state stays in
 * view as a DOF chip that follows each commit (I38); a refused value leaves
 * the committed sketch, its colours and its state exactly as they were
 * (I35); and a sketch re-opened from History starts in Select, so the first
 * drag never draws a stray line (I36).
 */

async function newSketch(page: Page) {
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Sketch review');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);
}

/** Draws a rectangle away from the rail's cards; returns its top edge. */
async function placeRectangle(page: Page) {
  const canvas = page.locator('.viewer-host canvas');
  const bounds = (await canvas.boundingBox())!;
  const a = {
    x: bounds.x + bounds.width * 0.55,
    y: bounds.y + bounds.height * 0.4
  };
  const b = {
    x: bounds.x + bounds.width * 0.68,
    y: bounds.y + bounds.height * 0.55
  };
  await page.keyboard.press('r');
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  return {
    top: { x: (a.x + b.x) / 2, y: a.y },
    bottom: { x: (a.x + b.x) / 2, y: b.y }
  };
}

async function drawRectangle(page: Page) {
  const edges = await placeRectangle(page);
  await expect(page.getByRole('contentinfo')).toContainText(/Sketch 01/);
  await page.keyboard.press('v');
  return edges;
}

async function dimensionSelectedLine(page: Page, value: string) {
  await page.keyboard.press('d');
  const keypad = page.getByRole('dialog', { name: 'Distance value' });
  await expect(keypad).toBeVisible();
  await keypad.getByRole('textbox').fill(value);
  await keypad.getByRole('button', { name: 'Apply distance' }).click();
}

test(
  'a selected line takes its length from D, and a refused value changes nothing',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await newSketch(page);
    const edges = await drawRectangle(page);
    const status = page.getByRole('contentinfo');
    const chip = page.getByRole('button', { name: /^Sketch state:/ });

    await page.mouse.click(edges.top.x, edges.top.y);
    await dimensionSelectedLine(page, '50');
    await expect(status).toContainText('Distance dimension added', {
      timeout: 30_000
    });
    // I38: the state is on screen after the commit, not only in a toast.
    await expect(chip).toHaveText(/\d+ DOF/);
    await expect(chip).toHaveAttribute('data-state', 'free');

    // A rectangle's opposite sides are equal, so 60 on the bottom fights the
    // top's 50 and is refused.
    await page.keyboard.press('Escape');
    await page.mouse.click(edges.bottom.x, edges.bottom.y);
    await dimensionSelectedLine(page, '60');
    await expect(status).toContainText('Distance 60 mm was not added', {
      timeout: 30_000
    });
    // I35: nothing was committed, so nothing paints as conflicted.
    await expect(chip).toHaveAttribute('data-state', 'free');
    await expect(
      page.getByRole('region', { name: 'Constraint feedback' })
    ).toHaveCount(0);
    await expect(status).not.toContainText('profile');
  }
);

test('a refused relation names the relation it fights, not a length beside it', async ({
  page
}) => {
  test.setTimeout(90_000);
  await newSketch(page);
  const edges = await drawRectangle(page);
  const status = page.getByRole('contentinfo');
  const refusal = page.locator('.form-error');
  const relations = page.getByRole('toolbar', { name: 'Relations' });

  // The solver meets Horizontal and Vertical at once only by shrinking the
  // side to a point, and answers that with an error of its own.
  await page.mouse.click(edges.top.x, edges.top.y);
  await relations.getByRole('button', { name: 'Vertical' }).click();
  const named =
    /^Vertical was not added: it conflicts with Horizontal · Rectangle 1 side \d\. /;
  await expect(refusal).toHaveText(named, { timeout: 30_000 });

  // With a length on the side the shrinking is that length's, all 50 mm of
  // it, and it alone was named.
  await dimensionSelectedLine(page, '50');
  await expect(status).toContainText('Distance dimension added', {
    timeout: 30_000
  });
  await expect(refusal).toHaveCount(0);
  await page.keyboard.press('Escape');
  await page.mouse.click(edges.top.x, edges.top.y);
  await relations.getByRole('button', { name: 'Vertical' }).click();
  await expect(refusal).toHaveText(named, { timeout: 30_000 });
});

test(
  'Enter finishes a drawn sketch and History reopens it in Select',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await newSketch(page);
    const rail = page.getByRole('toolbar', { name: 'Sketch tools' });
    const status = page.getByRole('contentinfo');
    await expect(rail.getByRole('button', { name: 'Line' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await placeRectangle(page);
    // Do not wait for the drawing command between the final click and Enter.
    await page.keyboard.press('Enter');
    await expect(rail).toHaveCount(0);
    await expect(status).toContainText('Sketch 01 finished.');

    await revealModelPanel(page, 'History');
    const history = page
      .getByRole('region', { name: 'History', exact: true })
      .locator('.feature-row-main');
    const row = history.filter({ hasText: 'Sketch 01' });
    await expect(row).toHaveCount(1);
    await row.dblclick();
    await expect(rail).toBeVisible();
    await expect(rail.getByRole('button', { name: 'Select' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(rail.getByRole('button', { name: 'Line' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    // Its rectangle and internal relations are still present.
    await expect(
      page.getByRole('button', { name: /^Sketch state:/ })
    ).toHaveText('4 DOF');
    await page.keyboard.press('l');
    await expect(rail.getByRole('button', { name: 'Line' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.keyboard.press('Escape');
    await expect(rail.getByRole('button', { name: 'Select' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.keyboard.press('Escape');
    await expect(status).toContainText('Esc again leaves the sketch');
    await expect(rail).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(rail).toHaveCount(0);
    await expect(row).toHaveCount(1);

    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await page.getByRole('button', { name: 'Top (XY)' }).click();
    await page
      .getByRole('button', { name: 'Finish sketch', exact: true })
      .click();
    await expect(rail).toHaveCount(0);
    await expect(status).toContainText('Sketch closed.');
    await revealModelPanel(page, 'History');
    await expect(history).toHaveCount(1);
  }
);

test('a value prompt in a sketch says Esc cancels it, and its Escape stays in the sketch (I43)', async ({
  page
}) => {
  test.setTimeout(90_000);
  await newSketch(page);
  const edges = await drawRectangle(page);
  const status = page.getByRole('contentinfo');
  const finish = page.getByRole('button', {
    name: 'Finish sketch',
    exact: true
  });

  await page.mouse.click(edges.top.x, edges.top.y);
  await page.keyboard.press('d');
  const keypad = page.getByRole('dialog', { name: 'Distance value' });
  await expect(keypad).toBeVisible();
  // The hint is the open prompt's keys, not the sketch ladder's last rung.
  await expect(status).toContainText('Enter apply · Esc cancel');
  await expect(status).not.toContainText('leaves the sketch');

  // Escape cancels the value only: the sketch stays open.
  await keypad.getByRole('textbox').press('Escape');
  await expect(keypad).toBeHidden();
  await expect(finish).toBeVisible();
  await expect(status).not.toContainText('Esc again');

  // Finish leaves in one click.
  await finish.click();
  await expect(finish).toBeHidden();
});

test('a two-digit DOF count stays inside the state chip (I38)', async ({
  page
}) => {
  test.setTimeout(90_000);
  await newSketch(page);
  const canvas = page.locator('.viewer-host canvas');
  const bounds = (await canvas.boundingBox())!;
  const at = (fx: number, fy: number) => ({
    x: bounds.x + bounds.width * fx,
    y: bounds.y + bounds.height * fy
  });
  // Three free rectangles: 4 DOF each.
  const chip = page.getByRole('button', { name: /^Sketch state:/ });
  let dof = 0;
  for (const [x, y] of [
    [0.45, 0.3],
    [0.6, 0.3],
    [0.45, 0.55]
  ] as const) {
    await page.keyboard.press('v');
    await page.keyboard.press('r');
    const a = at(x, y);
    const b = at(x + 0.08, y + 0.1);
    for (const point of [a, b]) {
      await page.mouse.move(point.x, point.y, { steps: 2 });
      // On the stage: the step chip, the toast and the lane over the bar
      // stand clear of it (U13 decisions 7 and 8).
      expect(
        await page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.tagName,
          point
        ),
        `the click at ${Math.round(point.x)},${Math.round(point.y)} lands on the stage`
      ).toBe('CANVAS');
      await page.mouse.click(point.x, point.y);
      await page.waitForTimeout(250);
    }
    // Each commit lands before the next shape is drawn: while its rebuild
    // runs the workspace says editing waits until the model is ready, and
    // a click then is not taken as the next corner.
    dof += 4;
    await expect(chip).toHaveText(`${dof} DOF`, { timeout: 30_000 });
  }
  await page.keyboard.press('v');
  await expect(chip).toHaveText(/^\d{2,} DOF$/, { timeout: 30_000 });
  const fit = await chip.evaluate((element) => ({
    overflowX: element.scrollWidth - element.clientWidth,
    overflowY: element.scrollHeight - element.clientHeight
  }));
  expect(fit).toEqual({ overflowX: 0, overflowY: 0 });
});
