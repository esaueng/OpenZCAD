import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Page } from '@playwright/test';
import {
  expectCompactWorkspace,
  newCompactProject,
  preferCompact
} from './compactHelpers';
import {
  expect,
  locateEdge,
  MODEL_ONLY,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * A finger has no Shift. Picking an edge arms its fillet, and a tap on a
 * second edge used to replace the first, so on a phone each edge was rounded
 * on its own (and edges that meet were refused one after the other). While
 * the fillet holds edges, a tap on another edge of the body now adds it, and
 * a tap on a held edge drops it.
 */

function boxDocument(): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument('Tap edges', toUserId('user_e2e')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 20 }
    }
  );
}

async function openCompactBox(page: Page) {
  const document = boxDocument();
  await stubApi(page, { panelLayout: MODEL_ONLY });
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 201,
          json: {
            project: {
              projectId: document.projectId,
              name: document.name,
              revisionCount: 1,
              updatedAt: new Date().toISOString()
            },
            document
          }
        })
      : route.fallback()
  );
  await preferCompact(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '1',
    { timeout: 60_000 }
  );
}

/** Taps an edge on the stage, clear of the chrome; returns its id. */
async function tapOpenEdge(page: Page, exclude: string[]) {
  const skipped = [...exclude];
  for (let attempt = 0; attempt < 12; attempt += 1) {
    const edge = await locateEdge(page, { exclude: skipped });
    const onStage = await page.evaluate(
      ({ x, y }) =>
        document.elementFromPoint(x, y)?.closest('.viewer-host') !== null,
      edge
    );
    if (onStage) {
      await page.touchscreen.tap(edge.x, edge.y);
      return edge;
    }
    skipped.push(edge.topologyId);
  }
  throw new Error('No edge of the model is clear of the compact chrome');
}

test.describe('Tap to add edges on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'adds a tapped edge to the fillet, and drops a held one',
    { tag: '@ci-smoke' },
    async ({ page }, testInfo) => {
      test.setTimeout(180_000);
      await openCompactBox(page);
      const chip = page.locator('.compact-selection-chip');

      const first = await tapOpenEdge(page, []);
      await expect(chip).toContainText('1 edge', { timeout: 30_000 });
      await page.screenshot({ path: testInfo.outputPath('1-one-edge.png') });

      const second = await tapOpenEdge(page, [first.topologyId]);
      await expect(chip).toContainText('2 edges', { timeout: 30_000 });
      await page.screenshot({ path: testInfo.outputPath('2-two-edges.png') });

      const third = await tapOpenEdge(page, [
        first.topologyId,
        second.topologyId
      ]);
      await expect(chip).toContainText('3 edges', { timeout: 30_000 });
      await page.screenshot({
        path: testInfo.outputPath('3-three-edges.png')
      });

      // A tap on a held edge drops it, even at the very spot it was just
      // tapped, past the double-tap window: a second click there would
      // otherwise step to the face behind the edge (review).
      await page.waitForTimeout(400);
      await page.touchscreen.tap(third.x, third.y);
      await expect(chip).toContainText('2 edges', { timeout: 30_000 });
    }
  );
});
