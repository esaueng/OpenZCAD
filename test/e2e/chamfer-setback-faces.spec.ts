import {
  addPrimitiveFeature,
  booleanBodies,
  chamferEdges,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type EdgeTopology,
  type GeometryBodyRepresentation
} from '@openzcad/shared';
import type { Page } from '@playwright/test';
import {
  expect,
  expectBodyCount,
  finishInPlaceCommand,
  revealModelPanel,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * #2273: a 60 × 44 × 26 mm block bored through twice, with a 2 × 5 mm
 * two-distance Chamfer on the edge its Top and Right faces share. The kernel
 * puts Distance on the Right face there (the bevel starts at z = 24) and
 * Second distance on Top (x = 55), and nothing in the bar said so. Each value
 * is now named by its face, and keeps it when Swap the two faces trades the
 * numbers. An invented block.
 */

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

async function openBoredBlock(page: Page) {
  const adapter = await createExactKernelAdapter();
  let backup: Buffer;
  try {
    let document = addPrimitiveFeature(
      createProjectDocument('Setback faces', toUserId('user_e2e')),
      {
        name: 'Block',
        bodyName: 'Block',
        primitiveKind: 'box',
        dimensions: { width: 60, height: 44, depth: 26 }
      }
    );
    const blockId = document.bodyOrder[0]!;
    const bores: BodyId[] = [];
    for (const x of [15, 45]) {
      document = addPrimitiveFeature(document, {
        name: `Bore ${x}`,
        primitiveKind: 'cylinder',
        dimensions: { radius: 4, height: 30 }
      });
      const bore = document.bodyOrder.at(-1)!;
      document = transformBody(document, {
        name: `Place bore ${x}`,
        targetBodyId: bore,
        translation: { x, y: 22, z: -2 }
      }).document;
      bores.push(bore);
    }
    const cut = booleanBodies(document, {
      name: 'Bores',
      operation: 'subtract',
      targetBodyIds: [blockId, ...bores]
    });
    const derived = await adapter.syncDocument(cut.document);
    const edge = derived.bodyRepresentations[cut.bodyId]!.topology!.edges.find(
      (candidate) => along(candidate, [60, 0, 26], [60, 44, 26])
    )!;
    const chamfered = chamferEdges(cut.document, {
      name: 'Chamfer',
      targetBodyId: cut.bodyId,
      edgeHashes: [edge.hash],
      ...(edge.reference ? { edgeReferences: [edge.reference] } : {}),
      size: 2,
      distance2: 5
    });
    backup = Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document: chamfered.document,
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
    name: 'setback-faces.openzcad',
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

/** Where the bevel meets the Right face (its z) and the Top face (its x). */
async function bevelStarts(page: Page) {
  const edges = await drawnEdges(page);
  const right = [21, 24].filter((z) =>
    edges.some((edge) => along(edge, [60, 0, z], [60, 44, z]))
  );
  const top = [55, 58].filter((x) =>
    edges.some((edge) => along(edge, [x, 0, 26], [x, 44, 26]))
  );
  return { right, top };
}

test(
  'a two-distance Chamfer names the face each setback lands on',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await openBoredBlock(page);
    // As built: Distance 2 on Right (z = 24), Second distance 5 on Top.
    await expect
      .poll(() => bevelStarts(page), { timeout: 30_000 })
      .toEqual({ right: [24], top: [55] });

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
    const options = edit.locator('details.in-place-command-options');
    await options.locator('summary').click();
    await expect(options).toHaveAttribute('open', '');
    const distance = edit.getByRole('textbox', {
      name: 'Right face',
      exact: true
    });
    const second = edit.getByRole('textbox', {
      name: 'Top face',
      exact: true
    });
    await expect(distance).toHaveValue('2');
    await expect(second).toHaveValue('5');

    // Swapping trades the numbers; each value keeps its face.
    await edit.getByRole('button', { name: 'Swap the two faces' }).click();
    await expect(distance).toHaveValue('5');
    await expect(second).toHaveValue('2');
    await finishInPlaceCommand(page, 'Edit Chamfer');
    await expect(page.getByRole('contentinfo')).toContainText('warnings0', {
      timeout: 60_000
    });
    // Distance 5 on Right (z = 21), Second distance 2 on Top (x = 58).
    await expect
      .poll(() => bevelStarts(page), { timeout: 30_000 })
      .toEqual({ right: [21], top: [58] });
    expect(errors).toEqual([]);
  }
);
