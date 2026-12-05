import type { Page } from '@playwright/test';
import type {
  ProjectDocument,
  SketchConstraintData,
  SketchObjectData
} from '@openzcad/shared';
import {
  expect,
  MODEL_ONLY,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * S07 drag-to-create relations: a selected line dragged by its end and
 * released on another line's end is joined to it (coincident), and released
 * on another line between its points is held on it (point on curve). The
 * snap hint names the relation before the release, the move and the
 * relation are one undo step, and Escape mid-drag adds nothing. Solver
 * oracles (no duplicates, redundant relations dropped, a relation the solve
 * cannot keep) live in test/sketch-drag-relations.test.ts.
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

async function exportSketch(page: Page): Promise<{
  lines: Line[];
  constraints: SketchConstraintData[];
}> {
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
  const lines = sketch.objectIds.map((id) => {
    const node = document.nodes[id];
    if (node?.kind !== 'sketch-object' || node.data.objectKind !== 'line')
      throw new Error('Not a line.');
    return node.data;
  });
  return {
    lines,
    constraints: (sketch.constraints ?? []).map(({ data }) => data)
  };
}

const undo = (page: Page) =>
  page.getByRole('button', { name: 'Undo', exact: true }).click();

/** Selects a line by clicking between its points. */
async function selectLine(page: Page, a: Point, b: Point) {
  await page.mouse.click((a.x + b.x) / 2, (a.y + b.y) / 2);
  await expect(page.getByRole('form', { name: 'Edit line' })).toBeVisible();
  await waitForStillViewport(page);
}

/** Presses a selected line's end and moves it (held) towards `to`. */
async function holdEndAt(page: Page, from: Point, to: Point) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 12 });
}

test(
  'a line end dropped on another end is joined to it in one undoable edit',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const at = await startSketch(page, 'Drag Relations');
    const held = [at(0.3, 0.55), at(0.45, 0.55)] as const;
    const dragged = [at(0.55, 0.35), at(0.65, 0.35)] as const;
    await drawLine(page, ...held);
    await drawLine(page, ...dragged);
    // Off Line, onto Select.
    await page.keyboard.press('Escape');
    await expect
      .poll(async () => (await exportSketch(page)).lines.length)
      .toBe(2);
    const original = await exportSketch(page);
    expect(original.constraints).toEqual([]);
    const status = page.getByRole('contentinfo');
    const marker = page.locator('.sketch-snap-marker');

    // Escape mid-drag: the hint offered a relation, but nothing is added
    // and nothing moves.
    await selectLine(page, ...dragged);
    await holdEndAt(page, dragged[0], {
      x: held[1].x + 3,
      y: held[1].y - 2
    });
    await expect(marker).toHaveAttribute('data-relation', 'coincident');
    await expect(marker).toHaveAttribute('data-label', 'Endpoint · coincident');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    expect(await exportSketch(page)).toEqual(original);

    // Released there, the ends are joined by one coincident relation.
    await selectLine(page, ...dragged);
    await holdEndAt(page, dragged[0], {
      x: held[1].x + 3,
      y: held[1].y - 2
    });
    await expect(marker).toHaveAttribute('data-relation', 'coincident');
    await page.mouse.up();
    await expect(status).toContainText('Moved line. Added coincident');
    const joined = await exportSketch(page);
    const [first, second] = joined.lines as [Line, Line];
    expect(Number(second.x1)).toBeCloseTo(Number(first.x2), 9);
    expect(Number(second.y1)).toBeCloseTo(Number(first.y2), 9);
    // The rest of the line moved rigidly with its end.
    expect(Number(second.x2) - Number(second.x1)).toBeCloseTo(
      Number(original.lines[1]!.x2) - Number(original.lines[1]!.x1),
      6
    );
    expect(joined.constraints).toHaveLength(1);
    expect(joined.constraints[0]).toMatchObject({
      constraintKind: 'coincident',
      a: { point: 'end' },
      b: { point: 'start' }
    });

    // One undo takes the move and the relation together.
    await undo(page);
    await expect
      .poll(async () => JSON.stringify(await exportSketch(page)))
      .toBe(JSON.stringify(original));
  }
);

test('a line end dropped between another line’s points is held on it', async ({
  page
}) => {
  test.setTimeout(120_000);
  const at = await startSketch(page, 'Drag Onto Curve');
  const held = [at(0.3, 0.55), at(0.5, 0.55)] as const;
  const dragged = [at(0.55, 0.35), at(0.65, 0.35)] as const;
  await drawLine(page, ...held);
  await drawLine(page, ...dragged);
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await exportSketch(page)).lines.length)
    .toBe(2);
  const status = page.getByRole('contentinfo');
  const marker = page.locator('.sketch-snap-marker');

  await selectLine(page, ...dragged);
  // A quarter of the way along, clear of its ends and midpoint.
  const onto = {
    x: held[0].x + (held[1].x - held[0].x) * 0.25,
    y: held[0].y - 4
  };
  await holdEndAt(page, dragged[0], onto);
  await expect(marker).toHaveAttribute('data-kind', 'on-curve');
  await expect(marker).toHaveAttribute('data-relation', 'on-curve');
  await page.mouse.up();
  await expect(status).toContainText('Moved line. Added point on curve');
  const { lines, constraints } = await exportSketch(page);
  const [first, second] = lines as [Line, Line];
  expect(constraints).toHaveLength(1);
  expect(constraints[0]).toMatchObject({
    constraintKind: 'point-on-object',
    point: { point: 'start' }
  });
  // The dropped end lies on the held line.
  expect(Number(second.y1)).toBeCloseTo(Number(first.y1), 6);
  expect(Number(second.x1)).toBeGreaterThan(Number(first.x1));
  expect(Number(second.x1)).toBeLessThan(Number(first.x2));
});
