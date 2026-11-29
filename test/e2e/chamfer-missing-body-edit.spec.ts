import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  listFeaturesInOrder,
  mirrorBody,
  setNodeMetadata
} from '@openzcad/document-core';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type ProjectDocument
} from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import { revealModelPanel } from './openzcad-fixtures';
import { test, expect, stubApi } from './openzcad-fixtures';
import { editTargetMissingSentence } from '../../apps/web/src/lib/refusalLanguage';
import { REBUILD_PROGRESS_LABELS } from '../../apps/web/src/lib/rebuildProgressLabel';

/**
 * A Chamfer whose body is not built (the box that makes it is suppressed)
 * carries the adapter's typed `target_body_unavailable`. Opening its edit
 * from History used to arm edge picking and ask for edges on a body the
 * viewport does not have. It now says, from the code, that the body is not
 * built and how to recover, asks for no pick, and leaves Done disabled. A
 * second box keeps the viewport from being empty. Resuming the box while the
 * edit is open unblocks it in place. Both boxes are invented: a 1-unit cube
 * whose first edge takes a small chamfer, and a plate.
 *
 * A feature suppressed together with its body's feature is not built at all,
 * so it carries no typed record: its edit reads the absence from the model,
 * under the same code. That path is covered for a Chamfer, a Mirror (whose
 * plane mode switch must not reopen picking) and a Union (which keeps its
 * re-pick but names the bodies that are missing). All invented boxes.
 */

const SENTENCE = editTargetMissingSentence(
  { code: 'target_body_unavailable' },
  'chamfer'
)!;

/** The cube's first edge on the pinned kernel. */
const FIRST_EDGE = 3231434560;

/** A suppressed box with a Chamfer on it, beside a live plate. */
async function openChamferWithoutBody(
  page: Page,
  chamferSuppressed = false
): Promise<void> {
  let document: ProjectDocument = addPrimitiveFeature(
    createProjectDocument('Chamfer without body', toUserId('user_e2e')),
    {
      name: 'Box',
      bodyName: 'Box',
      primitiveKind: 'box',
      dimensions: { width: 1, height: 1, depth: 1 }
    }
  );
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
  document = suppressed(
    document,
    chamferSuppressed ? ['Box', 'Chamfer'] : ['Box']
  );
  await openDocument(page, document);
}

/** `document` with the named features suppressed. */
function suppressed(
  document: ProjectDocument,
  names: readonly string[]
): ProjectDocument {
  for (const feature of listFeaturesInOrder(document)) {
    if (!names.includes(feature.name)) continue;
    document = setNodeMetadata(document, {
      nodeId: feature.id,
      metadata: { [FEATURE_SUPPRESSED_METADATA_KEY]: true }
    });
  }
  return document;
}

/** Opens `document` as a new project. */
async function openDocument(
  page: Page,
  document: ProjectDocument
): Promise<void> {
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

/** Opens a suppressed row's edit from its menu, as Edit properties does. */
async function editFromMenu(page: Page, row: Locator): Promise<void> {
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  await row.getByRole('button', { name: /^More actions for / }).click();
  await page.getByRole('menuitem', { name: 'Edit properties' }).click();
}

/**
 * What the status bar says while the exact model is still being built: the
 * worker's phases, and each rebuild stage's own label ("Building history:",
 * "Measuring:", …) read from the module that writes them.
 */
const GEOMETRY_PENDING = new RegExp(
  [
    'Preparing model',
    'Starting geometry worker',
    'Loading exact Remus kernel',
    'Rebuilding exact geometry',
    'Waiting for exact geometry',
    'Rebuilding geometry',
    ...Object.values(REBUILD_PROGRESS_LABELS).map(
      (label) => `${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`
    )
  ].join('|'),
  'i'
);

/**
 * Opens a suppressed row's edit once the exact model is ready. The History
 * row and the canvas can both show before the exact result is accepted, and
 * an edit asked for in that window is refused (it waits for exact geometry),
 * so the menu action is asked for again until the edit's bar opens.
 */
async function editWhenReady(
  page: Page,
  row: Locator,
  edit: Locator
): Promise<void> {
  await expect(page.getByRole('contentinfo')).not.toContainText(
    GEOMETRY_PENDING,
    { timeout: 60_000 }
  );
  await expect(async () => {
    if (!(await edit.isVisible())) await editFromMenu(page, row);
    await expect(edit).toBeVisible({ timeout: 3_000 });
    // Bounded: a few spaced asks, never an open-ended loop.
  }).toPass({ timeout: 60_000, intervals: [1_000, 2_000, 5_000] });
}

/** A row of History by its feature's name. */
function historyRow(page: Page, name: string): Locator {
  return page.locator('.feature-row', { hasText: new RegExp(`^${name}`) });
}

test(
  'blocks the edit of a Chamfer suppressed together with its box',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openChamferWithoutBody(page, true);
    await revealModelPanel(page, 'History');
    const chamfer = historyRow(page, 'Chamfer');
    await expect(chamfer).toContainText('suppressed', { timeout: 30_000 });

    const edit = page.getByRole('group', { name: 'Edit Chamfer command' });
    await editWhenReady(page, chamfer, edit);
    const status = edit.getByRole('status');
    await expect(status).toContainText(SENTENCE, { timeout: 30_000 });
    await expect(status).not.toContainText(/click the edges/i);
    await expect(edit.getByRole('button', { name: 'Done' })).toBeDisabled();
    await expect(page.getByText(/no longer resolves/)).toHaveCount(0);

    // The box is resumed with the edit still open: it unblocks.
    await revealModelPanel(page, 'History');
    const box = historyRow(page, 'Box');
    await box.hover();
    await box.getByRole('button', { name: 'Resume Box', exact: true }).click();
    await expect(status).not.toContainText(SENTENCE, { timeout: 30_000 });

    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

test(
  'keeps a suppressed Mirror of a suppressed box blocked across a plane mode switch',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let document: ProjectDocument = addPrimitiveFeature(
      createProjectDocument('Mirror without body', toUserId('user_e2e')),
      {
        name: 'Box',
        bodyName: 'Box',
        primitiveKind: 'box',
        dimensions: { width: 6, height: 4, depth: 3 }
      }
    );
    document = mirrorBody(document, {
      name: 'Mirror',
      targetBodyId: document.bodyOrder[0]!,
      plane: {
        origin: { x: 10, y: 0, z: 0 },
        normal: { x: 1, y: 0, z: 0 }
      }
    }).document;
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 12, height: 12, depth: 2 }
    });
    await openDocument(page, suppressed(document, ['Box', 'Mirror']));
    await revealModelPanel(page, 'History');
    const mirror = historyRow(page, 'Mirror');
    await expect(mirror).toContainText('suppressed', { timeout: 30_000 });

    const edit = page.getByRole('group', { name: 'Edit Mirror command' });
    await editWhenReady(page, mirror, edit);
    const status = edit.getByRole('status');
    const sentence = editTargetMissingSentence(
      { code: 'mirror_source_unavailable' },
      'mirror'
    )!;
    await expect(status).toContainText(sentence, { timeout: 30_000 });
    // Its plane typed or picked, the edit still has nothing to pick.
    await edit.getByLabel('Mirror options').click();
    await edit.getByRole('radio', { name: 'Picked', exact: true }).click();
    await edit.getByLabel('Mirror options').click();
    await expect(status).toContainText(sentence);
    await expect(status).not.toContainText(/pick a plane/i);
    await expect(edit.getByRole('button', { name: 'Done' })).toBeDisabled();

    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);

test(
  'names the bodies a suppressed Union of suppressed boxes is missing',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    let document: ProjectDocument = createProjectDocument(
      'Union without bodies',
      toUserId('user_e2e')
    );
    for (const name of ['Block', 'Peg'])
      document = addPrimitiveFeature(document, {
        name,
        bodyName: name,
        primitiveKind: 'box',
        dimensions: { width: 6, height: 4, depth: 3 }
      });
    document = booleanBodies(document, {
      name: 'Union',
      operation: 'union',
      targetBodyIds: [...document.bodyOrder]
    }).document;
    document = addPrimitiveFeature(document, {
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 12, height: 12, depth: 2 }
    });
    await openDocument(page, suppressed(document, ['Block', 'Peg', 'Union']));
    await revealModelPanel(page, 'History');
    const union = historyRow(page, 'Union');
    await expect(union).toContainText('suppressed', { timeout: 30_000 });

    const edit = page.getByRole('group', { name: 'Edit Union command' });
    await editWhenReady(page, union, edit);
    await expect(
      page.getByText(
        "Union: Block and Peg aren't built at this point in the history · restore their features in History, or pick other bodies in their place."
      )
    ).toBeVisible({ timeout: 30_000 });
    await expect(page.getByText(/no longer resolves/)).toHaveCount(0);

    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
