import {
  addPrimitiveFeature,
  chamferEdges,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type EdgeTopology,
  type GeometryBodyRepresentation
} from '@openzcad/shared';
import type { Page } from '@playwright/test';
import {
  RemusKernel,
  loadRemusTranslators
} from '../../packages/kernel-adapter/src/remus-runtime';
import {
  clickWorldPoint,
  expect,
  expectBodyCount,
  finishInPlaceCommand,
  revealModelPanel,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * #2275: a 60 × 44 × 26 mm block with a 5 × 2 mm two-distance Chamfer on its
 * Top · Right edge. Reopening the Chamfer and clicking the Top · Front edge,
 * which the chamfer cuts 5 mm short at their shared corner, was refused as
 * "reshaped": the shortened edge's fingerprint is not on the input block.
 * The click now names the input edge it lies along, and the edit builds
 * both setbacks meeting at the corner. An invented block.
 */

/** The block less two 5 × 2 bands (44 and 60 long) plus their mitred overlap. */
const TWO_EDGE_VOLUME = 60 * 44 * 26 - 5 * (44 + 60) + 50 / 3;

const along = (
  edge: EdgeTopology,
  from: readonly number[],
  to: readonly number[]
) => {
  const p = edge.points;
  const a = p.slice(0, 3);
  const b = p.slice(-3);
  const same = (u: number[], v: readonly number[]) =>
    u.every((value, index) => Math.abs(value - v[index]!) < 1e-6);
  return (same(a, from) && same(b, to)) || (same(a, to) && same(b, from));
};

/**
 * The block, its Chamfer and, when `moved`, a later Move that slides the
 * chamfered block 44 mm along −Y: its back edge then lies where the input's
 * front edge was.
 */
async function openChamferedBlock(page: Page, moved = false) {
  const adapter = await createExactKernelAdapter();
  let backup: Buffer;
  try {
    const base = addPrimitiveFeature(
      createProjectDocument('Adjoining chamfer', toUserId('user_e2e')),
      {
        name: 'Block',
        bodyName: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 44, depth: 26 }
      }
    );
    const blockId = base.bodyOrder[0]!;
    const derived = await adapter.syncDocument(base);
    const right = derived.bodyRepresentations[blockId]!.topology!.edges.find(
      (edge) => along(edge, [60, 0, 26], [60, 44, 26])
    )!;
    const chamfered = chamferEdges(base, {
      name: 'Chamfer',
      targetBodyId: blockId,
      edgeHashes: [right.hash],
      edgeReferences: [right.reference!],
      size: 5,
      distance2: 2
    });
    const document = moved
      ? transformBody(chamfered.document, {
          name: 'Move',
          targetBodyId: chamfered.bodyId,
          translation: { x: 0, y: -44, z: 0 }
        }).document
      : chamfered.document;
    backup = Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document,
        files: []
      })
    );
  } finally {
    adapter.dispose();
  }
  await stubApi(page, { panelLayout: null });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await expect(page).toHaveTitle('OpenZCAD');
  await page
    .getByRole('button', { name: 'Import project', exact: true })
    .click();
  await page.getByLabel('Import project backup').setInputFiles({
    name: 'adjoining.openzcad',
    mimeType: 'application/json',
    buffer: backup
  });
  await page
    .getByRole('button', { name: 'History panel', exact: true })
    .waitFor({ state: 'visible', timeout: 60_000 });
  await expectBodyCount(page, 1);
}

/** The live bodies' edges as the viewport holds them. */
function drawnEdges(page: Page): Promise<EdgeTopology[]> {
  return page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<EdgeTopology[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              includeBodies: true,
              resolve: ({ bodies }: { bodies: GeometryBodyRepresentation[] }) =>
                resolve(
                  bodies
                    .filter((body) => !body.consumed)
                    .flatMap((body) => body.topology?.edges ?? [])
                )
            }
          })
        );
      })
  );
}

/** Opens the Chamfer's edit from History, holding its one saved edge. */
async function openEdit(page: Page) {
  await page
    .getByRole('button', {
      name: 'Top front left isometric view',
      exact: true
    })
    .click();
  await page.getByRole('button', { name: 'Fit view (F)' }).click();
  await waitForStillViewport(page);
  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row-main', { hasText: 'Chamfer' })
    .last()
    .click();
  const edit = page.getByRole('group', { name: 'Edit Chamfer command' });
  await expect(edit.getByRole('status')).toContainText('1 edge', {
    timeout: 30_000
  });
  await waitForStillViewport(page);
  return edit;
}

test(
  'Edit Chamfer adds the adjoining edge the chamfer shortened',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await openChamferedBlock(page);
    const edit = await openEdit(page);
    const status = edit.getByRole('status');

    // The Top · Front edge as the result draws it: x 0–55 at y 0, z 26.
    await clickWorldPoint(page, [27.5, 0, 26]);
    await expect(status).toContainText('2 edges', { timeout: 30_000 });
    await expect(page.getByText(/reshaped that edge/)).toHaveCount(0);
    await finishInPlaceCommand(page, 'Edit Chamfer');
    const footer = page.getByRole('contentinfo');
    await expect(footer).toContainText('warnings0', { timeout: 60_000 });
    // The new setback is on the front edge (Top · Back gives the same
    // volume): the two oblique faces meet from (55, 5, 26) to (60, 0, 24).
    await expect
      .poll(
        async () =>
          (await drawnEdges(page)).some((edge) =>
            along(edge, [55, 5, 26], [60, 0, 24])
          ),
        { timeout: 30_000 }
      )
      .toBe(true);

    // The exported solid holds both setbacks meeting at the corner.
    await expect(page.locator('.save-state')).not.toHaveClass(/is-saving/);
    const file = page.locator('details.file-menu');
    await file.locator('summary').click();
    const downloadPromise = page.waitForEvent('download');
    await file.getByRole('button', { name: /STEP/ }).click();
    const download = await downloadPromise;
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk as Buffer);
    const bytes = Buffer.concat(chunks);
    const kernel = new RemusKernel();
    try {
      const io = await loadRemusTranslators();
      const solids = kernel.deserializeSolids(io.importStep(bytes));
      expect(solids).toHaveLength(1);
      expect(kernel.validateSolid(solids[0]!)).toBe(0);
      expect(kernel.volume(solids[0]!, 1e-5)).toBeCloseTo(TWO_EDGE_VOLUME, 3);
    } finally {
      kernel.free();
    }
    expect(errors).toEqual([]);
  }
);

test(
  'Edit Chamfer does not map an edge a later Move put on an input edge',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openChamferedBlock(page, true);
    const edit = await openEdit(page);
    const status = edit.getByRole('status');
    // Review of #2275: the moved block's shortened back edge (x 0–55 at
    // y 0, z 26) lies along the input's front edge, and was added as it.
    await expect
      .poll(
        async () =>
          (await drawnEdges(page)).some((edge) =>
            along(edge, [0, 0, 26], [55, 0, 26])
          ),
        { timeout: 30_000 }
      )
      .toBe(true);
    await clickWorldPoint(page, [27.5, 0, 26]);
    await expect(page.getByText(/reshaped that edge/)).toBeVisible({
      timeout: 30_000
    });
    await expect(status).toContainText('1 edge');
    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    expect(errors).toEqual([]);
  }
);
