import type { Page } from '@playwright/test';
import type { ProjectDocument, SketchObjectData } from '@openzcad/shared';
import { expect, MODEL_ONLY, stubApi, test } from './openzcad-fixtures';

/**
 * S05: several sketch entities selected together move together. A box
 * selects two lines; dragging either one moves both by one rigid offset
 * through the same solve and entity-edit path a single drag takes, as one
 * undo step. Escape mid-drag puts everything back and records nothing.
 * The solver oracle (a rectangle stays a rectangle, a locked member holds
 * the whole selection) lives in test/sketch-selection-move.test.ts; this
 * proves the wiring for mouse and touch.
 */

const READ_TIMEOUT = { timeout: 30_000 };

type Point = { x: number; y: number };
type Line = Extract<SketchObjectData, { objectKind: 'line' }>;

async function startSketch(page: Page, name: string) {
  page.setDefaultTimeout(15_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  // Signed out, so Export project is a plain local download.
  await page.route('**/api/session', (route) =>
    route.fulfill({ status: 401, json: { error: 'Not signed in' } })
  );
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
  await page.getByRole('button', { name: 'Top (XY)' }).click();
  await expect(
    page.getByRole('toolbar', { name: 'Sketch tools' })
  ).toBeVisible();
  await page.waitForTimeout(800);
  // Grid snapping would move the drawn points; geometry snaps stay on.
  const palette = page.getByRole('button', { name: /Sketch palette/ });
  if (
    !(await page.getByRole('checkbox', { name: 'Snap to grid' }).isVisible())
  ) {
    await palette.click();
  }
  const gridSnap = page.getByRole('checkbox', { name: 'Snap to grid' });
  if (await gridSnap.isChecked()) await gridSnap.uncheck();
  await palette.click();
  await expect(gridSnap).toBeHidden();
  const bounds = (await page.locator('.viewer-host canvas').boundingBox())!;
  return (fx: number, fy: number) => ({
    x: bounds.x + bounds.width * fx,
    y: bounds.y + bounds.height * fy
  });
}

async function drawLine(page: Page, a: Point, b: Point) {
  await page
    .getByRole('toolbar', { name: 'Sketch tools' })
    .getByRole('button', { name: /^Line/ })
    .click();
  await page.mouse.click(a.x, a.y);
  await page.mouse.click(b.x, b.y);
  await page.keyboard.press('Escape');
}

async function exportLines(page: Page): Promise<Line[]> {
  const menu = page.locator('details.file-menu');
  if ((await menu.getAttribute('open')) === null)
    await menu.locator('summary').click();
  const [download] = await Promise.all([
    page.waitForEvent('download', READ_TIMEOUT),
    menu.getByRole('button', { name: /^Export project/ }).click()
  ]);
  const stream = await download.createReadStream();
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  if ((await menu.getAttribute('open')) !== null)
    await menu.locator('summary').click();
  const document = (
    JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      document: ProjectDocument;
    }
  ).document;
  const sketch = Object.values(document.nodes).find(
    (node) => node.kind === 'sketch'
  );
  if (sketch?.kind !== 'sketch') throw new Error('No sketch exported.');
  return sketch.objectIds.map((id) => {
    const node = document.nodes[id];
    if (node?.kind !== 'sketch-object' || node.data.objectKind !== 'line')
      throw new Error('Not a line.');
    return node.data;
  });
}

const undo = (page: Page) =>
  page.getByRole('button', { name: 'Undo', exact: true }).click();

/** Two short horizontal lines to box-select, and a third one well clear. */
async function drawThreeLines(page: Page, name: string) {
  const at = await startSketch(page, name);
  await drawLine(page, at(0.35, 0.42), at(0.45, 0.42));
  await drawLine(page, at(0.35, 0.56), at(0.45, 0.56));
  await drawLine(page, at(0.7, 0.42), at(0.7, 0.62));
  // Off Line, onto Select.
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await exportLines(page)).length).toBe(3);
  return at;
}

/** A left-to-right box takes only what lies wholly inside it. */
async function boxSelectFirstTwo(
  page: Page,
  at: (fx: number, fy: number) => Point
) {
  const from = at(0.3, 0.36);
  const to = at(0.5, 0.62);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 10 });
  await page.mouse.up();
}

function offset(before: Line, after: Line) {
  const n = (value: unknown) => Number(value);
  return {
    dx1: n(after.x1) - n(before.x1),
    dy1: n(after.y1) - n(before.y1),
    dx2: n(after.x2) - n(before.x2),
    dy2: n(after.y2) - n(before.y2)
  };
}

/** Both selected lines moved by the same nonzero offset; the third stayed. */
function expectRigidMove(before: Line[], after: Line[]) {
  const first = offset(before[0]!, after[0]!);
  const second = offset(before[1]!, after[1]!);
  expect(Math.hypot(first.dx1, first.dy1)).toBeGreaterThan(1e-3);
  for (const move of [first, second]) {
    expect(move.dx1).toBeCloseTo(first.dx1, 6);
    expect(move.dy1).toBeCloseTo(first.dy1, 6);
    expect(move.dx2).toBeCloseTo(first.dx1, 6);
    expect(move.dy2).toBeCloseTo(first.dy1, 6);
  }
  expect(after[2]).toEqual(before[2]);
}

test(
  'a box-selected pair drags together, undoes in one step, and Escape restores it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const at = await drawThreeLines(page, 'Selection Drag');
    const status = page.getByRole('contentinfo');
    const original = await exportLines(page);

    await boxSelectFirstTwo(page, at);
    // Press on the first line (not the primary) and drag it.
    const grab = at(0.4, 0.42);
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x + 70, grab.y + 45, { steps: 12 });
    await page.mouse.up();
    await expect(status).toContainText('Moved 2 entities.');
    expectRigidMove(original, await exportLines(page));

    // One undo puts both lines back exactly.
    await undo(page);
    await expect
      .poll(async () => JSON.stringify(await exportLines(page)))
      .toBe(JSON.stringify(original));

    // Escape mid-drag drops the drag: nothing moves and nothing is recorded.
    await boxSelectFirstTwo(page, at);
    const second = at(0.4, 0.56);
    await page.mouse.move(second.x, second.y);
    await page.mouse.down();
    await page.mouse.move(second.x - 60, second.y + 30, { steps: 10 });
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await exportLines(page)).toEqual(original);
    // The next undo takes the last drawn line, not a move.
    await undo(page);
    await expect.poll(async () => (await exportLines(page)).length).toBe(2);
    const remaining = await exportLines(page);
    expect(remaining).toEqual(original.slice(0, 2));
  }
);

test.describe('touch', () => {
  test.use({ hasTouch: true });

  test(
    'one finger drags a box-selected pair together',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      const at = await drawThreeLines(page, 'Selection Touch Drag');
      const status = page.getByRole('contentinfo');
      const original = await exportLines(page);
      await boxSelectFirstTwo(page, at);

      const from = at(0.4, 0.56);
      const to = { x: from.x + 60, y: from.y - 40 };
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [from]
      });
      for (let index = 1; index <= 12; index++) {
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [
            {
              x: from.x + ((to.x - from.x) * index) / 12,
              y: from.y + ((to.y - from.y) * index) / 12
            }
          ]
        });
      }
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchEnd',
        touchPoints: []
      });
      await cdp.detach();

      await expect(status).toContainText('Moved 2 entities.');
      expectRigidMove(original, await exportLines(page));
    }
  );
});
