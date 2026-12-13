import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expect,
  locateEdge,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * Picking an edge arms its fillet, and a plain click on a second edge used
 * to replace the first: only Shift added edges, so on a desktop edges that
 * meet were easily rounded one feature at a time. While the fillet holds
 * edges, a click on another edge of the body now adds it, a click on a held
 * edge drops it, and a click on empty space still clears the selection.
 */

/** Clicks an edge on the stage, clear of the chrome; returns its id. */
async function clickOpenEdge(page: Page, exclude: string[]) {
  const skipped = [...exclude];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const edge = await locateEdge(page, { exclude: skipped });
    const onStage = await page.evaluate(
      ({ x, y }) =>
        document.elementFromPoint(x, y)?.closest('.viewer-host') !== null,
      edge
    );
    if (onStage) {
      await page.mouse.click(edge.x, edge.y);
      return edge;
    }
    skipped.push(edge.topologyId);
  }
  throw new Error('No edge of the model is clear of the workspace chrome');
}

test.describe('Click to add edges on a desktop', () => {
  test(
    'adds a clicked edge to the fillet, drops a held one, and clears on empty space',
    { tag: '@ci-smoke' },
    async ({ page }, testInfo) => {
      test.setTimeout(180_000);
      await stubApi(page);
      await page.setViewportSize({ width: 1440, height: 1000 });
      await page.goto('/');
      await page.getByLabel('Project name').fill('Click edges');
      await page.getByRole('button', { name: 'New project' }).click();
      await createPrimitiveInPlace(page, 'box');
      const canvas = page.locator('.viewer-host canvas');
      await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
        timeout: 60_000
      });
      const status = page.getByRole('contentinfo');
      const held = (count: number) =>
        expect(canvas).toHaveAttribute(
          'data-e2e-selected-edges',
          new RegExp(`^[^,]+${',[^,]+'.repeat(count - 1)}$`),
          { timeout: 30_000 }
        );

      const first = await clickOpenEdge(page, []);
      await expect(status).toContainText('1 edge selected.', {
        timeout: 30_000
      });
      await expect(status).toContainText(
        'Click more edges to round them together.'
      );
      await held(1);

      const second = await clickOpenEdge(page, [first.topologyId]);
      await expect(status).toContainText('2 edges selected.', {
        timeout: 30_000
      });
      await held(2);

      const third = await clickOpenEdge(page, [
        first.topologyId,
        second.topologyId
      ]);
      await expect(status).toContainText('3 edges selected.', {
        timeout: 30_000
      });
      await held(3);
      await page.screenshot({
        path: testInfo.outputPath('desktop-three-edges.png')
      });

      // A click on a held edge drops it. (A repeat click at the very spot
      // just clicked is still "select other": it steps to what is behind.)
      await page.waitForTimeout(600);
      await page.mouse.click(first.x, first.y);
      await expect(status).toContainText('2 edges selected.', {
        timeout: 30_000
      });
      await held(2);
      await expect(canvas).not.toHaveAttribute(
        'data-e2e-selected-edges',
        new RegExp(first.topologyId)
      );

      // Empty space still clears the selection.
      const empty = await canvas.evaluate((element) => {
        const box = element.getBoundingClientRect();
        for (const [fx, fy] of [
          [0.08, 0.5],
          [0.92, 0.5],
          [0.5, 0.12],
          [0.5, 0.88],
          [0.15, 0.15],
          [0.85, 0.85]
        ] as const) {
          const x = box.left + box.width * fx;
          const y = box.top + box.height * fy;
          if (document.elementFromPoint(x, y) === element) return { x, y };
        }
        return null;
      });
      if (!empty) throw new Error('No empty spot on the viewport canvas');
      await page.waitForTimeout(600);
      await page.mouse.click(empty.x, empty.y);
      await expect(canvas).not.toHaveAttribute('data-e2e-selected-edges', {
        timeout: 30_000
      });
    }
  );
});
