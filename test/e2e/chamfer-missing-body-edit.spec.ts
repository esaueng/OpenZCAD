import {
  addPrimitiveFeature,
  chamferEdges,
  createProjectDocument,
  listFeaturesInOrder,
  setNodeMetadata
} from '@openzcad/document-core';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import type { Page } from '@playwright/test';
import { revealModelPanel } from './openzcad-fixtures';
import { test, expect, stubApi } from './openzcad-fixtures';
import { editTargetMissingSentence } from '../../apps/web/src/lib/refusalLanguage';

/**
 * A Chamfer whose body is not built (the box that makes it is suppressed)
 * carries the adapter's typed `target_body_unavailable`. Opening its edit
 * from History used to arm edge picking and ask for edges on a body the
 * viewport does not have. It now says, from the code, that the body is not
 * built and how to recover, asks for no pick, and leaves Done disabled. A
 * second box keeps the viewport from being empty. Resuming the box while the
 * edit is open unblocks it in place. Both boxes are invented: a 1-unit cube
 * whose first edge takes a small chamfer, and a plate.
 */

const SENTENCE = editTargetMissingSentence(
  { code: 'target_body_unavailable' },
  'chamfer'
)!;

/** The cube's first edge on the pinned kernel. */
const FIRST_EDGE = 3231434560;

/** A suppressed box with a Chamfer on it, beside a live plate. */
async function openChamferWithoutBody(page: Page): Promise<void> {
  let document: ProjectDocument = addPrimitiveFeature(
    createProjectDocument('Chamfer without body', toUserId('user_e2e')),
    {
      name: 'Box',
      bodyName: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    }
  );
  const box = listFeaturesInOrder(document)[0]!;
  document = chamferEdges(document, {
    name: 'Chamfer',
    targetBodyId: document.bodyOrder[0]!,
    edgeHashes: [FIRST_EDGE],
    size: 0.2
  }).document;
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    bodyName: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 12, height: 12, depth: 2 }
  });
  document = setNodeMetadata(document, {
    nodeId: box.id,
    metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
  });
  await stubApi(page);
  await page.route('**/api/projects/*/artifacts', (route) =>
    route.fulfill({ json: { artifacts: [] } })
  );
  await page.route('**/api/projects/*/revisions/*', (route) =>
    route.fulfill({ status: 404, json: { error: 'Revision not stored' } })
  );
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
      : route.fulfill({ json: { projects: [] } })
  );
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill(document.name);
  await page.getByRole('button', { name: 'New project' }).click();
}

test(
  'opens the edit of a Chamfer whose body is not built with a typed refusal, not an edge pick',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openChamferWithoutBody(page);
    await revealModelPanel(page, 'History');
    const chamfer = page.locator('.feature-row', { hasText: /^Chamfer/ });
    await expect(chamfer).toHaveClass(/\b(failed|needs-repair)\b/, {
      timeout: 30_000
    });

    await chamfer.locator('.feature-row-main').click();
    const edit = page.getByRole('group', { name: 'Edit Chamfer command' });
    await expect(edit).toBeVisible({ timeout: 30_000 });
    const status = edit.getByRole('status');
    await expect(status).toContainText(SENTENCE, { timeout: 30_000 });
    await expect(status).not.toContainText(/click the edges/i);
    await expect(edit).toContainText('Needs attention');
    await expect(edit.getByRole('button', { name: 'Done' })).toBeDisabled();
    // No "pick it again" on the status line either.
    await expect(page.getByText(/no longer resolves/)).toHaveCount(0);

    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

test(
  'unblocks an open Chamfer edit once its body is resumed',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openChamferWithoutBody(page);
    await revealModelPanel(page, 'History');
    const chamfer = page.locator('.feature-row', { hasText: /^Chamfer/ });
    await expect(chamfer).toHaveClass(/\b(failed|needs-repair)\b/, {
      timeout: 30_000
    });
    await chamfer.locator('.feature-row-main').click();
    const edit = page.getByRole('group', { name: 'Edit Chamfer command' });
    const status = edit.getByRole('status');
    await expect(status).toContainText(SENTENCE, { timeout: 30_000 });

    // The box is resumed with the edit still open: the model rebuilds with
    // it, and the edit follows without being reopened.
    await revealModelPanel(page, 'History');
    const box = page.locator('.feature-row', { hasText: /^Box/ });
    await box.hover();
    await box.getByRole('button', { name: 'Resume Box', exact: true }).click();
    await expect(box).not.toContainText('suppressed', { timeout: 30_000 });
    await expect(edit).toBeVisible();
    await expect(status).not.toContainText(SENTENCE, { timeout: 30_000 });
    await expect(edit).not.toContainText('Needs attention');
    // Its stored edge resolves on the rebuilt box, so Done can apply it.
    await expect(edit.getByRole('button', { name: 'Done' })).toBeEnabled({
      timeout: 30_000
    });

    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
