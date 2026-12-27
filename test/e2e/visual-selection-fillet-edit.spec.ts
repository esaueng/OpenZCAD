import type { Locator } from '@playwright/test';
import {
  addPrimitiveFeature,
  createProjectDocument,
  filletEdges
} from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { toUserId } from '@openzcad/shared';
import {
  createPrimitiveInPlace,
  expect,
  test,
  stubApi
} from './openzcad-fixtures';

type BlendResult = {
  topologyId: string;
  blendRadius: number;
  producingFeatureId?: string;
  lineageName?: string;
};

function readBlend(
  canvas: Locator,
  select = false
): Promise<BlendResult | null> {
  return canvas.evaluate(
    (element, shouldSelect) =>
      new Promise<BlendResult | null>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-blend', {
            detail: {
              select: shouldSelect,
              inspectOnly: !shouldSelect,
              resolve
            }
          })
        );
      }),
    select
  );
}

async function editableImportedBlendStep(): Promise<string> {
  const adapter = await createExactKernelAdapter();
  try {
    const source = addPrimitiveFeature(
      createProjectDocument('Imported blend fixture', toUserId('e2e')),
      {
        name: 'Blend block',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 20 }
      }
    );
    const sourceBodyId = source.bodyOrder[0]!;
    const derived = await adapter.syncDocument(source);
    const edgeHash = derived.bodyRepresentations[
      sourceBodyId
    ]?.topology?.edges.find((edge) => edge.displayRole !== 'seam')?.hash;
    if (edgeHash === undefined) {
      throw new Error('Generated blend fixture has no editable edge.');
    }
    const filleted = filletEdges(source, {
      name: 'Source fillet',
      targetBodyId: sourceBodyId,
      edgeHashes: [edgeHash],
      size: 3
    }).document;
    return adapter.exportStep(filleted, [filleted.bodyOrder.at(-1)!]);
  } finally {
    adapter.dispose();
  }
}

test('creates, re-edits twice, and removes a selected history fillet', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Fillet Select To Edit');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'cylinder', {
    sizes: { radius: '10', height: '20' }
  });

  const canvas = page.locator('.viewer-host canvas');
  const status = page.getByRole('contentinfo');
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 30_000 }
  );

  const selectCircularEdge = () =>
    canvas.evaluate(
      (element) =>
        new Promise<boolean>((resolve) => {
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-edge', {
              detail: {
                curve: 'circle',
                resolve: (selection: unknown) => resolve(selection !== null)
              }
            })
          );
        })
    );
  await expect.poll(selectCircularEdge, { timeout: 30_000 }).toBe(true);
  await expect(
    page.getByRole('region', { name: 'Fillet operation' })
  ).toBeVisible();
  const chip = page.getByTestId('direct-manipulation-value');
  await expect(chip).toHaveText('Radius 0 mm');
  await chip.click();
  let keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('1');
  await expect
    .poll(
      () =>
        canvas.evaluate((element) =>
          Number(element.dataset.e2ePreviewBlendCount ?? 0)
        ),
      { timeout: 30_000 }
    )
    .toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: 'History 1' })).toBeVisible();
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(status).toContainText('Filleted 1 edge at 1 mm.');
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 30_000 }
  );

  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(1, 6);
  // A radius query must not search for clickable pixels. Repeating the old
  // triangle-by-triangle raycast here exhausted the CI budget during re-edit.
  const probes = await canvas.evaluate((element) => {
    const started = performance.now();
    const values: (BlendResult | null)[] = [];
    for (let index = 0; index < 20; index += 1) {
      element.dispatchEvent(
        new CustomEvent('openzcad:e2e-select-blend', {
          detail: {
            inspectOnly: true,
            select: false,
            resolve: (value: BlendResult | null) => values.push(value)
          }
        })
      );
    }
    return { values, elapsedMs: performance.now() - started };
  });
  expect(probes.values).toHaveLength(20);
  for (const value of probes.values) {
    expect(value?.blendRadius).toBeCloseTo(1, 6);
    expect(value?.producingFeatureId).toBeTruthy();
  }
  expect(probes.elapsedMs).toBeLessThan(250);
  expect((await readBlend(canvas))?.producingFeatureId).toBeTruthy();
  const selectedLineage = (await readBlend(canvas))?.lineageName;
  expect(selectedLineage).toMatch(/^modifier\.fillet\.face\.band-between\./);
  expect(await readBlend(canvas, true)).not.toBeNull();

  const editFillet = page.getByRole('region', {
    name: 'Edit Fillet operation'
  });
  await expect(editFillet).toBeVisible();
  await expect(chip).toHaveText('Radius 1 mm');
  await expect(canvas).toHaveAttribute('data-e2e-selected-face', /.+/);

  await chip.click();
  keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('2');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(2, 6);
  expect((await readBlend(canvas))?.lineageName).toBe(selectedLineage);
  await expect(canvas).toHaveAttribute('data-e2e-selected-face', /.+/);
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(status).toContainText('Set Fillet radius to R 2 mm.');
  await expect(editFillet).toBeVisible();
  await expect(chip).toHaveText('Radius 2 mm');

  // The second edit uses the still-armed, re-resolved blend face. No viewport
  // selection event is dispatched between the two commits.
  await chip.click();
  keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('3');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(3, 6);
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(status).toContainText('Set Fillet radius to R 3 mm.');
  await expect(editFillet).toBeVisible();
  await expect(chip).toHaveText('Radius 3 mm');
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();

  await chip.click();
  keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('0');
  await expect.poll(() => readBlend(canvas), { timeout: 30_000 }).toBeNull();
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(status).toContainText('Removed Fillet.');
  await expect(
    page.locator('.feature-row', { hasText: /^Fillet/ })
  ).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'History 1' })).toBeVisible();
  await expect.poll(() => readBlend(canvas), { timeout: 30_000 }).toBeNull();
  expect(consoleErrors).toEqual([]);
});

test('Delete removes the fillet whose face is picked in the viewport', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const consoleErrors: string[] = [];
  page.on('pageerror', (error) => consoleErrors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Fillet Delete Key');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'cylinder', {
    sizes: { radius: '10', height: '20' }
  });

  const canvas = page.locator('.viewer-host canvas');
  const status = page.getByRole('contentinfo');
  const rebuilding =
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i;
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await expect(status).not.toContainText(rebuilding, { timeout: 30_000 });
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    curve: 'circle',
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
  const chip = page.getByTestId('direct-manipulation-value');
  await chip.click();
  const keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('1');
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(status).toContainText('Filleted 1 edge at 1 mm.');
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await expect(status).not.toContainText(rebuilding, { timeout: 30_000 });
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(1, 6);

  // The pick alone names the fillet; Delete removes it, not the cylinder.
  expect(await readBlend(canvas, true)).not.toBeNull();
  await expect(chip).toHaveText('Radius 1 mm');
  await page.keyboard.press('Delete');
  const toast = page.locator('.toast');
  await expect(toast).toContainText('Deleted Fillet');
  await expect(page.getByRole('heading', { name: 'History 1' })).toBeVisible();
  await expect(
    page.locator('.feature-row', { hasText: /^Fillet/ })
  ).toHaveCount(0);
  await expect.poll(() => readBlend(canvas), { timeout: 30_000 }).toBeNull();

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(1, 6);
  expect(consoleErrors).toEqual([]);
});

test('previews and reverses a box fillet backed by verified evolution lineage', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  const consoleErrors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text());
    }
  });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Box Fillet Evolution');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');

  const canvas = page.locator('.viewer-host canvas');
  const status = page.getByRole('contentinfo');
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 30_000 }
  );
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);

  const chip = page.getByTestId('direct-manipulation-value');
  await expect(chip).toHaveText('Radius 0 mm');
  await chip.click();
  let keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('1');
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(1, 6);
  expect((await readBlend(canvas))?.producingFeatureId).toBeTruthy();
  expect(await readBlend(canvas, true)).not.toBeNull();

  const editFillet = page.getByRole('region', {
    name: 'Edit Fillet operation'
  });
  await expect(editFillet).toBeVisible();
  await expect(chip).toHaveText('Radius 1 mm');
  await chip.click();
  keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('2');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(2, 6);
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();

  // A radius the kernel cannot build on this box is refused at the handle:
  // the control says Not built, its Why? gives the cause in plain words, the
  // Selection card marks the operation Failed, the chip
  // turns to its warning state, and the last radius that built stays on
  // screen instead of the blend vanishing. 30 is wider than the narrower of
  // the two faces beside any edge of the default 30 × 18 × 24 box, so no
  // round fits. (This used to be 12, which does fit: it was refused only
  // while the round's cylinder face reported a full-circle bounding box.)
  await keypad.getByRole('textbox').fill('30');
  const refusal = keypad.getByRole('alert');
  await expect(refusal).toContainText('Not built', { timeout: 30_000 });
  await keypad.getByRole('button', { name: 'Why?' }).click();
  await expect(keypad.getByRole('group')).toContainText(
    /Try a smaller radius|too large here/
  );
  await keypad.getByRole('button', { name: 'Why?' }).click();
  await expect(editFillet).toContainText('Failed');
  await expect(chip).toHaveAttribute('data-state', 'warning');
  expect((await readBlend(canvas))?.blendRadius ?? null).toBeCloseTo(2, 6);
  await expect(
    keypad.getByRole('button', { name: 'Apply radius' })
  ).toBeDisabled();
  // The next radius that builds recovers the gesture where it stood.
  await keypad.getByRole('textbox').fill('3');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(3, 6);
  await expect(chip).not.toHaveAttribute('data-state', 'warning');
  await expect(refusal).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null)
    .toBeCloseTo(1, 6);

  await chip.click();
  keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('2');
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(status).toContainText('Set Fillet radius to R 2 mm.');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null)
    .toBeCloseTo(2, 6);

  // A direct pick opens no card, so nothing covers the quick-actions rail
  // at this viewport before global history is exercised.
  await expect(
    page.getByRole('region', { name: 'Feature inspector' })
  ).toHaveCount(0);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null)
    .toBeCloseTo(1, 6);
  await page.getByRole('button', { name: 'Redo' }).click();
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null)
    .toBeCloseTo(2, 6);
  expect(consoleErrors).toEqual([]);
});

test(
  'resizes an imported analytic blend twice without reselection',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const consoleErrors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') {
        consoleErrors.push(message.text());
      }
    });
    await page.goto('/');
    await page.getByLabel('Project name').fill('Imported Blend Boundary');
    await page.getByRole('button', { name: 'New project' }).click();
    await page.getByLabel(/^Import STEP or /).setInputFiles({
      name: 'remus-fillet.step',
      mimeType: 'model/step',
      buffer: Buffer.from(await editableImportedBlendStep())
    });

    // PRODUCT names vary by exporter; this fixture still produces exactly one
    // imported history feature, which is the invariant this flow needs.
    const importedRow = page.locator('.feature-row').first();
    await expect(importedRow).toBeVisible({ timeout: 30_000 });
    await expect(importedRow.getByTitle('Feature failed to build')).toHaveCount(
      0
    );
    const canvas = page.locator('.viewer-host canvas');
    const status = page.getByRole('contentinfo');
    await expect(canvas).toBeVisible({ timeout: 120_000 });
    await expect
      .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
        timeout: 30_000
      })
      .toBeCloseTo(3, 6);
    // Imported faces name the imported-step feature for stable topology. That
    // reference must not be mistaken for a native Fillet feature below.
    expect((await readBlend(canvas))?.producingFeatureId).toBeTruthy();
    expect(await readBlend(canvas, true)).not.toBeNull();

    // A direct pick opens no card: the Selection card names the blend, and
    // its armed edit is made at the handle, so the card offers no Edit face.
    const inspector = page.getByRole('region', { name: 'Feature inspector' });
    await expect(inspector).toHaveCount(0);
    await expect(
      page.locator('.selection-readout .selection-callout-name')
    ).toContainText('Blend face R3');
    await expect(
      page.getByRole('button', { name: 'Selection: Edit face' })
    ).toHaveCount(0);
    await expect(
      page.getByRole('region', { name: 'Selected face properties' })
    ).toHaveCount(0);
    const editFillet = page.getByRole('region', {
      name: 'Edit Fillet operation'
    });
    await expect(editFillet).toBeVisible();
    const chip = page.getByTestId('direct-manipulation-value');
    await expect(chip).toHaveText('Radius 3 mm');

    await chip.click();
    let keypad = page.getByRole('dialog', { name: 'Radius value' });
    await keypad.getByRole('textbox').fill('2');
    await expect
      .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
        timeout: 30_000
      })
      .toBeCloseTo(2, 6);
    await keypad.getByRole('button', { name: 'Apply radius' }).click();
    await expect(status).toContainText('Set imported blend radius to R 2 mm.');
    await expect(editFillet).toBeVisible();
    await expect(chip).toHaveText('Radius 2 mm');

    // The import's persistent warning must leave the rearmed value clickable.
    await expect
      .poll(() =>
        chip.evaluate((element) => {
          const rect = element.getBoundingClientRect();
          return element.contains(
            document.elementFromPoint(
              rect.left + rect.width / 2,
              rect.top + rect.height / 2
            )
          );
        })
      )
      .toBe(true);
    // The analytic carrier identity, not the changed face hash, keeps the same
    // band armed for a second edit.
    await chip.click();
    keypad = page.getByRole('dialog', { name: 'Radius value' });
    await keypad.getByRole('textbox').fill('1.5');
    await keypad.getByRole('button', { name: 'Apply radius' }).click();
    await expect(status).toContainText(
      'Set imported blend radius to R 1.5 mm.'
    );
    await expect
      .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
        timeout: 30_000
      })
      .toBeCloseTo(1.5, 6);
    await expect(editFillet).toBeVisible();
    await expect(chip).toHaveText('Radius 1.5 mm');
    await expect(
      page.getByRole('heading', { name: 'History 3' })
    ).toBeVisible();
    // The latest body's source tag is now direct-edit. Its original STEP
    // feature still owns the imported edit path, including on the pinned kernel.
    await page.keyboard.press('Escape');
    await expect(editFillet).not.toBeVisible();
    expect(await readBlend(canvas, true)).not.toBeNull();
    await expect(editFillet).toBeVisible();
    await expect(chip).toHaveText('Radius 1.5 mm');
    expect(consoleErrors.filter((message) => !message.includes('404'))).toEqual(
      []
    );
  }
);

test('still refuses an oversize radius after a slow blend preview', async ({
  page
}) => {
  test.setTimeout(process.env.CI ? 240_000 : 120_000);
  // Every rebuild counts as slow, so the first exact preview degrades the
  // gesture on purpose. The edge preview used to stop consuming values after
  // that, which swallowed the oversize radius and left the Edit Fillet card
  // waiting in exact-entry until the assertion timed out — the shape of the
  // shard-4 flake this pins. Same steps as the first test, slow.
  await page.addInitScript(() => {
    window.__openzcadE2ESlowFrameMs = 0;
  });
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Slow blend refusal');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);

  const chip = page.getByTestId('direct-manipulation-value');
  await chip.click();
  let keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('1');
  await keypad.getByRole('button', { name: 'Apply radius' }).click();
  await expect(page.getByRole('heading', { name: 'History 2' })).toBeVisible();
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(1, 6);
  // Selecting the new blend face arms Edit Fillet, as the first test does.
  expect(await readBlend(canvas, true)).not.toBeNull();

  const editFillet = page.getByRole('region', {
    name: 'Edit Fillet operation'
  });
  await expect(editFillet).toBeVisible();
  await chip.click();
  keypad = page.getByRole('dialog', { name: 'Radius value' });
  await keypad.getByRole('textbox').fill('2');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(2, 6);

  // The gesture is degraded now. Before the fix nothing after this line could
  // pass: the next value was dropped and no refusal ever reached the card.
  // 30 is genuinely oversize for this box; see the first test.
  await keypad.getByRole('textbox').fill('30');
  await expect(keypad.getByRole('alert')).toContainText('Not built', {
    timeout: 30_000
  });
  await expect(editFillet).toContainText('Failed');
  await expect(chip).toHaveAttribute('data-state', 'warning');
  expect((await readBlend(canvas))?.blendRadius ?? null).toBeCloseTo(2, 6);
  await keypad.getByRole('textbox').fill('3');
  await expect
    .poll(async () => (await readBlend(canvas))?.blendRadius ?? null, {
      timeout: 30_000
    })
    .toBeCloseTo(3, 6);
  await expect(chip).not.toHaveAttribute('data-state', 'warning');
});

test('a refused fillet drag leaves no ghost behind', async ({ page }) => {
  test.setTimeout(process.env.CI ? 240_000 : 120_000);
  // Every preview of an oversize radius is refused, and so is its release:
  // the part never changes, so only the handle re-arming can drop the ghost
  // of the part the drag took. It used to stay in the scene.
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Refused blend ghost');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  const canvas = page.locator('.viewer-host canvas');
  await expect
    .poll(
      () =>
        canvas.evaluate(
          (element) =>
            new Promise<boolean>((resolve) => {
              element.dispatchEvent(
                new CustomEvent('openzcad:e2e-select-edge', {
                  detail: {
                    resolve: (selection: unknown) => resolve(selection !== null)
                  }
                })
              );
            })
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
  const chip = page.getByTestId('direct-manipulation-value');
  await expect(chip).toHaveText('Radius 0 mm');
  await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
  const handle = await canvas.evaluate((element) => ({
    x: Number(element.dataset.e2eHandleX),
    y: Number(element.dataset.e2eHandleY),
    dx: Number(element.dataset.e2eHandleDx),
    dy: Number(element.dataset.e2eHandleDy),
    pixelsPerUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
  }));
  const box = (await canvas.boundingBox())!;
  const start = { x: box.x + handle.x, y: box.y + handle.y };
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  // 30 is genuinely oversize for this box; see the first test.
  await page.mouse.move(
    start.x + handle.dx * handle.pixelsPerUnit * 30,
    start.y + handle.dy * handle.pixelsPerUnit * 30,
    { steps: 1 }
  );
  await expect(canvas).toHaveAttribute('data-e2e-edge-ghost', '1');
  await expect(chip).toHaveAttribute('data-state', 'warning', {
    timeout: 30_000
  });
  await page.mouse.up();
  await expect(canvas).not.toHaveAttribute('data-e2e-edge-ghost', /.*/, {
    timeout: 30_000
  });
  expect(await readBlend(canvas)).toBeNull();
});

interface BlendPreviewGate {
  hold: boolean;
  held: number;
  release(): void;
}

test(
  'says catching up while a slow blend drag still shows the previous radius',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(process.env.CI ? 240_000 : 120_000);
    // Every rebuild counts as slow, so the drag degrades on its first frame.
    // The gate then holds one preview-geometry reply, keeping the next radius
    // genuinely in flight while the earlier radius's geometry stays on screen.
    await page.addInitScript(() => {
      window.__openzcadE2ESlowFrameMs = 0;
      const scope = window as typeof window & {
        blendPreviewGate: BlendPreviewGate;
      };
      const held: (() => void)[] = [];
      scope.blendPreviewGate = {
        hold: false,
        held: 0,
        release() {
          this.hold = false;
          for (const deliver of held.splice(0)) deliver();
        }
      };
      const descriptor = Object.getOwnPropertyDescriptor(
        Worker.prototype,
        'onmessage'
      )!;
      Object.defineProperty(Worker.prototype, 'onmessage', {
        ...descriptor,
        set(listener: (event: MessageEvent) => void) {
          descriptor.set!.call(this, (event: MessageEvent) => {
            const gate = scope.blendPreviewGate;
            if (
              gate.hold &&
              (event.data as { type?: string }).type === 'preview-geometry'
            ) {
              gate.held += 1;
              held.push(() => listener.call(this, event));
            } else listener.call(this, event);
          });
        }
      });
    });
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page.getByLabel('Project name').fill('Slow blend catch-up');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box');
    const canvas = page.locator('.viewer-host canvas');
    await expect
      .poll(
        () =>
          canvas.evaluate(
            (element) =>
              new Promise<boolean>((resolve) => {
                element.dispatchEvent(
                  new CustomEvent('openzcad:e2e-select-edge', {
                    detail: {
                      resolve: (selection: unknown) =>
                        resolve(selection !== null)
                    }
                  })
                );
              })
          ),
        { timeout: 30_000 }
      )
      .toBe(true);

    const chip = page.getByTestId('direct-manipulation-value');
    await expect(chip).toHaveText('Radius 0 mm');
    await expect(canvas).toHaveAttribute('data-e2e-handle-x', /.+/);
    const handle = await canvas.evaluate((element) => ({
      x: Number(element.dataset.e2eHandleX),
      y: Number(element.dataset.e2eHandleY),
      dx: Number(element.dataset.e2eHandleDx),
      dy: Number(element.dataset.e2eHandleDy),
      pixelsPerUnit: Number(element.dataset.e2eHandlePixelsPerUnit)
    }));
    expect(Object.values(handle).every(Number.isFinite)).toBe(true);
    const box = (await canvas.boundingBox())!;
    const start = { x: box.x + handle.x, y: box.y + handle.y };
    const dragTo = (distance: number) =>
      page.mouse.move(
        start.x + handle.dx * handle.pixelsPerUnit * distance,
        start.y + handle.dy * handle.pixelsPerUnit * distance,
        { steps: 1 }
      );
    const shownRadius = async () => (await readBlend(canvas))?.blendRadius ?? 0;
    const chipRadius = async () =>
      Number(/Radius ([\d.]+) mm/.exec((await chip.textContent()) ?? '')?.[1]);

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await dragTo(2);
    await expect.poll(shownRadius, { timeout: 30_000 }).toBeGreaterThan(0);
    const first = await shownRadius();
    expect(first).toBeCloseTo(await chipRadius(), 2);
    // The part keeps its own shading over a ghost of its sharp edge.
    await expect(canvas).toHaveAttribute('data-e2e-edge-ghost', '1');
    // The slow first frame landed where the hand is: nothing to catch up on.
    await expect(chip).toHaveAttribute('data-state', 'ready');

    await page.evaluate(() => {
      (
        window as typeof window & { blendPreviewGate: BlendPreviewGate }
      ).blendPreviewGate.hold = true;
    });
    await dragTo(3.5);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as typeof window & { blendPreviewGate: BlendPreviewGate })
              .blendPreviewGate.held
        )
      )
      .toBe(1);
    // The chip names the new radius over the previous radius's geometry. It
    // used to stay ready here, with nothing saying the shape was behind.
    expect(await chipRadius()).toBeGreaterThan(first + 0.5);
    await expect(chip).toHaveAttribute('data-state', 'deferred');
    await expect(chip).toHaveAttribute('aria-busy', 'true');
    expect(await shownRadius()).toBeCloseTo(first, 6);

    await page.evaluate(() =>
      (
        window as typeof window & { blendPreviewGate: BlendPreviewGate }
      ).blendPreviewGate.release()
    );
    const second = await chipRadius();
    await expect.poll(shownRadius, { timeout: 30_000 }).toBeCloseTo(second, 2);
    await expect(chip).toHaveAttribute('data-state', 'ready');
    await page.keyboard.press('Escape');
    await page.mouse.up();
    await expect(canvas).not.toHaveAttribute('data-e2e-edge-ghost', /.*/);
  }
);
