import {
  addPrimitiveFeature,
  addSketchFeature,
  createProjectDocument,
  helicalSweepProfile,
  listFeaturesInOrder
} from '@openzcad/document-core';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import { findSketch, resolveParamValue } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import {
  toUserId,
  type BodyId,
  type DerivedState,
  type ProjectDocument
} from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  chooseBarOption,
  stubApi,
  expectBodyCount,
  MODEL_ONLY,
  revealModelPanel,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * M04: sweeps are exact. A sweep picked in place (a profile, then the path's
 * curves) is built in place from exact surfaces — an L path is two
 * cylinders mitred on an exact ellipse, at the area times the centre line —
 * and a faceted helix saved before exact coils existed is rebuilt exact
 * from its History edit (Build: Exact) and its height dragged.
 */

async function openDocument(page: Page, document: ProjectDocument) {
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

async function pickProfile(canvas: Locator, index: number) {
  await canvas.evaluate(
    (element, detail) =>
      element.dispatchEvent(
        new CustomEvent('openzcad:e2e-select-profile', { detail })
      ),
    { index, additive: false }
  );
}

async function projected(
  canvas: Locator,
  point: [number, number, number]
): Promise<{ x: number; y: number }> {
  return canvas.evaluate(
    (element, points) =>
      new Promise<{ x: number; y: number }>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points[0]!)
            }
          })
        );
      }),
    [point]
  );
}

/** Each command handle's grip on screen, with its value. */
async function commandHandles(
  canvas: Locator
): Promise<Record<string, { x: number; y: number; value: number }>> {
  return canvas.evaluate((element) =>
    element.dataset.e2eCommandHandles
      ? (JSON.parse(element.dataset.e2eCommandHandles) as Record<
          string,
          { x: number; y: number; value: number }
        >)
      : {}
  );
}

async function exportedDocument(page: Page): Promise<ProjectDocument> {
  const menu = page.locator('details.file-menu');
  await menu.locator('summary').click();
  const pending = page.waitForEvent('download', { timeout: 15_000 });
  await menu.getByRole('button', { name: /Export project/ }).click();
  const download = await pending;
  if ((await menu.getAttribute('open')) !== null) {
    await menu.locator('summary').click();
  }
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return (
    JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      document: ProjectDocument;
    }
  ).document;
}

/** Opens `document`, fits it, folds the extra tools away, starts `tool`. */
async function startTool(
  page: Page,
  document: ProjectDocument,
  tool: RegExp
): Promise<{ canvas: Locator; bar: Locator }> {
  await openDocument(page, document);
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
    timeout: 30_000
  });
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  const moreTools = page.getByRole('button', { name: /^More tools/ });
  if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
    await moreTools.click();
  }
  await page.getByRole('button', { name: tool }).click();
  if ((await moreTools.getAttribute('aria-expanded')) === 'true') {
    await moreTools.click();
  }
  return { canvas, bar: page.locator('.in-place-command') };
}

/** The export carries no derived state; rebuild it exactly here. */
async function rebuilt(document: ProjectDocument) {
  const derived = await (
    await createExactKernelAdapter()
  ).syncDocument(document);
  expect(derived.warnings).toEqual([]);
  return derived;
}

function surfaces(derived: DerivedState, bodyId: BodyId): string[] {
  return (derived.bodyRepresentations[bodyId]?.topology?.faces ?? [])
    .map((face) => face.geometry?.surfaceType ?? 'unknown')
    .sort();
}

test('a picked sweep along an L path is exact and mitred', async ({ page }) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  let document = addPrimitiveFeature(
    createProjectDocument('Exact sweep', toUserId('user_e2e')),
    {
      name: 'Marker',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    }
  );
  document = addSketchFeature(document, {
    name: 'Profile',
    plane: 'XY',
    offset: 0,
    object: { objectKind: 'circle', radius: 2, centerX: 30, centerY: 0 }
  }).document;
  document = addSketchFeature(document, {
    name: 'Path',
    plane: 'XZ',
    offset: 0,
    objects: [
      { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: 20 },
      { objectKind: 'line', x1: 30, y1: 20, x2: 45, y2: 20 }
    ]
  }).document;
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  for (const [index, point] of (
    [
      [30, 0, -10],
      [37.5, 0, -20]
    ] as [number, number, number][]
  ).entries()) {
    await page
      .getByRole('button', { name: 'Fit view (F)', exact: true })
      .click();
    await waitForStillViewport(page);
    const on = await projected(canvas, point);
    await page.mouse.move(on.x, on.y);
    await page.mouse.click(on.x, on.y);
    await expect(bar).toContainText(`Path of ${index + 1}`);
  }
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  await expectBodyCount(page, 2);
  const saved = await exportedDocument(page);
  const sweep = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'sweep'
  )!;
  if (sweep.data.featureKind !== 'sweep') throw new Error('Expected a sweep.');
  expect(sweep.data.construction).toBe('in-place');
  const derived = await rebuilt(saved);
  expect(surfaces(derived, sweep.bodyId!)).toEqual([
    'cylinder',
    'cylinder',
    'plane',
    'plane'
  ]);
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    Math.PI * 4 * 35,
    6
  );
});

test('a faceted helix rebuilds exact from its edit, its height dragged', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const start = addSketchFeature(
    createProjectDocument('Exact coil', toUserId('user_e2e')),
    {
      name: 'Wire',
      plane: 'XZ',
      offset: 0,
      object: { objectKind: 'circle', radius: 1.5, centerX: 12, centerY: 0 }
    }
  );
  const sketch = findSketch(start.document, start.sketchId)!;
  const [profile] = computeSketchProfileAnalysis(
    sketch.objectIds.map((id) => {
      const node = start.document.nodes[id];
      if (node?.kind !== 'sketch-object')
        throw new Error('Expected an object.');
      return { id, data: node.data };
    }),
    (value) => resolveParamValue(value, {}, 'dimension')
  ).profiles;
  // Saved before exact coils existed: no construction, so faceted.
  const document = helicalSweepProfile(start.document, {
    name: 'Spring',
    profile: {
      sketchId: start.sketchId,
      profile: {
        profileId: profile!.profileId,
        regionFingerprint: profile!.regionFingerprint,
        samplePoint: profile!.samplePoint,
        sourceArea: profile!.area,
        sourceEntityIds: profile!.sourceEntityIds
      }
    },
    axisOrigin: { x: 0, y: 0, z: 0 },
    axisDirection: { x: 0, y: 0, z: 1 },
    radius: 12,
    pitch: 5,
    turns: 2
  }).document;
  await openDocument(page, document);
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
    timeout: 30_000
  });
  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row', { hasText: 'Spring' })
    .locator('.feature-row-main')
    .click();
  const bar = page.getByRole('group', { name: 'Edit Spring command' });
  await expect(bar).toBeVisible();
  // Build: Exact, behind Options while the helix is still faceted.
  await bar.locator('summary').click();
  await bar.getByRole('radio', { name: 'Exact' }).click();
  await bar.locator('summary').click();
  // The height arrow, dragged up from 10 along the axis.
  await expect
    .poll(async () => (await commandHandles(canvas)).height !== undefined)
    .toBe(true);
  const grip = (await commandHandles(canvas)).height!;
  const [from, to] = await Promise.all([
    projected(canvas, [0, 0, 10]),
    projected(canvas, [0, 0, 14])
  ]);
  await page.mouse.move(grip.x, grip.y);
  await page.mouse.down();
  await page.mouse.move(grip.x + to.x - from.x, grip.y + to.y - from.y, {
    steps: 12
  });
  await page.mouse.up();
  await expect
    .poll(async () => (await commandHandles(canvas)).height?.value ?? 0)
    .toBeGreaterThan(11);
  const height = (await commandHandles(canvas)).height!.value;
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const saved = await exportedDocument(page);
  const helix = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'helical-sweep'
  )!;
  if (helix.data.featureKind !== 'helical-sweep')
    throw new Error('Expected a helix.');
  expect(helix.data.construction).toBe('in-place');
  const derived = await rebuilt(saved);
  // Wound exact: two caps and one round side, not hundreds of facets.
  expect(surfaces(derived, helix.bodyId!).length).toBeLessThan(6);
  const turns = Number(helix.data.turns);
  expect(Number(helix.data.pitch) * turns).toBeCloseTo(height, 6);
  // Pappus: π r² · 2π R · turns.
  expect(derived.bodyRepresentations[helix.bodyId!]!.volume).toBeCloseTo(
    Math.PI * 2.25 * 2 * Math.PI * 12 * turns,
    3
  );
});

test('an exact coil takes a typed turn count over its rounded text, and keeps its direction through the sizing switch', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const start = addSketchFeature(
    createProjectDocument('Exact coil options', toUserId('user_e2e')),
    {
      name: 'Wire',
      plane: 'XZ',
      offset: 0,
      // Sketch +Y runs down world Z here: the wire stands at (27.6, 0, −11.2).
      object: {
        objectKind: 'circle',
        radius: 1.5,
        centerX: 27.6,
        centerY: 11.2
      }
    }
  );
  const sketch = findSketch(start.document, start.sketchId)!;
  const [profile] = computeSketchProfileAnalysis(
    sketch.objectIds.map((id) => {
      const node = start.document.nodes[id];
      if (node?.kind !== 'sketch-object')
        throw new Error('Expected an object.');
      return { id, data: node.data };
    }),
    (value) => resolveParamValue(value, {}, 'dimension')
  ).profiles;
  // #2190 and #2191's coil: wound in place about an oblique axis, its pitch
  // running against the axis, at a turn count that shows rounded.
  const axisOrigin = { x: 18, y: 0, z: -4 };
  const axisDirection = { x: 0.6, y: 0, z: 0.8 };
  const document = helicalSweepProfile(start.document, {
    name: 'Spring',
    profile: {
      sketchId: start.sketchId,
      profile: {
        profileId: profile!.profileId,
        regionFingerprint: profile!.regionFingerprint,
        samplePoint: profile!.samplePoint,
        sourceArea: profile!.area,
        sourceEntityIds: profile!.sourceEntityIds
      }
    },
    axisOrigin,
    axisDirection,
    radius: 12,
    pitch: -4.2,
    turns: 1.001,
    construction: 'in-place'
  }).document;
  await openDocument(page, document);
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
    timeout: 30_000
  });
  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row', { hasText: 'Spring' })
    .locator('.feature-row-main')
    .click();
  const bar = page.getByRole('group', { name: 'Edit Spring command' });
  await expect(bar).toBeVisible();
  await bar.locator('summary').click();
  // A reversed pitch reopens as a pitch, signed; 1.001 turns shows as 1.
  await expect(bar.getByRole('radio', { name: 'Pitch & turns' })).toBeChecked();
  await expect(bar.getByRole('textbox', { name: 'Pitch' })).toHaveValue('-4.2');
  const turns = bar.getByRole('textbox', { name: 'Turns' });
  await expect(turns).toHaveValue('1');
  // #2118: the rise is between the wire's centres; the Ø3 mm wire adds its
  // own 3 mm along the axis to the spring's overall height (7.204 mm, read
  // from the sampled wire about this oblique axis as about 7.201).
  await expect(bar).toContainText(
    'Climbs 4.204 mm along its axis · about 7.201 mm overall'
  );
  // Typed over the selected text, "1" leaves the field reading as it did.
  await turns.click();
  await page.keyboard.type('1');
  await page.keyboard.press('Tab');
  await expect(bar).toContainText('Climbs 4.2 mm along its axis');
  // #2188, #2189: at one turn a 2.997 mm pitch would overlap the Ø3 mm
  // wire's end caps. The bar says so, with what clears it, and Done waits.
  const pitch = bar.getByRole('textbox', { name: 'Pitch' });
  await pitch.click();
  await page.keyboard.type('-2.997');
  await page.keyboard.press('Tab');
  await expect(bar).toContainText(
    'The coils would overlap: one turn must climb further than the profile is tall.',
    { timeout: 30_000 }
  );
  await expect(bar.getByRole('button', { name: /Done/ })).toBeDisabled();
  await pitch.click();
  await page.keyboard.type('-4.2');
  await page.keyboard.press('Tab');
  await expect(bar).not.toContainText('The coils would overlap', {
    timeout: 30_000
  });
  // Sized by height instead: a size, with the coil still running back.
  await bar.getByRole('radio', { name: 'Rise & turns' }).click();
  await expect(bar.getByRole('textbox', { name: 'Rise' })).toHaveValue('4.2');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const saved = await exportedDocument(page);
  const helix = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'helical-sweep'
  )!;
  if (helix.data.featureKind !== 'helical-sweep')
    throw new Error('Expected a helix.');
  expect(helix.data).toMatchObject({
    turns: 1,
    pitch: -4.2,
    axisOrigin,
    axisDirection,
    construction: 'in-place'
  });
  // Built from what was saved, the far cap stands 4.2 mm back along the axis.
  const derived = await rebuilt(saved);
  const caps = (
    derived.bodyRepresentations[helix.bodyId!]!.topology?.faces ?? []
  ).filter((face) => face.geometry?.surfaceType === 'plane');
  expect(caps).toHaveLength(2);
  const along = caps
    .map((cap) => cap.geometry!.centroid!)
    .map(
      (centre) =>
        (centre.x - axisOrigin.x) * axisDirection.x +
        (centre.z - axisOrigin.z) * axisDirection.z
    )
    .sort((a, b) => a - b);
  expect(along[0]).toBeCloseTo(-4.2, 6);
  expect(along[1]).toBeCloseTo(0, 6);
});

test('a picked straight sweep takes a typed twist and end scale, exactly (M04, v132)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  let document = addPrimitiveFeature(
    createProjectDocument('Twisted sweep', toUserId('user_e2e')),
    {
      name: 'Marker',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    }
  );
  document = addSketchFeature(document, {
    name: 'Profile',
    plane: 'XY',
    offset: 0,
    object: {
      objectKind: 'rectangle',
      width: 4,
      height: 4,
      centerX: 30,
      centerY: 0
    }
  }).document;
  document = addSketchFeature(document, {
    name: 'Path',
    plane: 'XZ',
    offset: 0,
    object: { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: 20 }
  }).document;
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  await page.getByRole('button', { name: 'Fit view (F)', exact: true }).click();
  await waitForStillViewport(page);
  const on = await projected(canvas, [30, 0, -10]);
  await page.mouse.move(on.x, on.y);
  await page.mouse.click(on.x, on.y);
  await expect(bar).toContainText('Path of 1');

  // Each chip opens the keypad; the values are typed exactly.
  const keypad = page.locator('.numeric-keypad');
  for (const [valueId, typed] of [
    ['twist', '90'],
    ['endScale', '0.5']
  ] as const) {
    const chip = page.getByTestId(`command-handle-${valueId}`);
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(keypad).toBeVisible();
    await keypad.locator('input').fill(typed);
    await keypad.locator('input').press('Enter');
    await expect(keypad).toHaveCount(0);
  }
  await expect(page.getByTestId('command-handle-twist')).toHaveText(/90/);
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  await expectBodyCount(page, 2);

  const saved = await exportedDocument(page);
  const sweep = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'sweep'
  )!;
  if (sweep.data.featureKind !== 'sweep') throw new Error('Expected a sweep.');
  expect(sweep.data).toMatchObject({
    construction: 'in-place',
    twistDeg: 90,
    endScale: 0.5
  });
  const derived = await rebuilt(saved);
  // Two flat caps and four twisted walls; Cavalieri: A·L·(1 + σ + σ²)/3.
  expect(
    surfaces(derived, sweep.bodyId!).filter((type) => type === 'plane')
  ).toHaveLength(2);
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    (16 * 20 * (1 + 0.5 + 0.25)) / 3,
    4
  );
});

test('a loft picked with a straight guide line connects the corners it joins (M04, v133)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  let document = addPrimitiveFeature(
    createProjectDocument('Guided loft', toUserId('user_e2e')),
    {
      name: 'Marker',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    }
  );
  for (const [name, offset] of [
    ['Bottom', 0],
    ['Top', 10]
  ] as const) {
    document = addSketchFeature(document, {
      name,
      plane: 'XY',
      offset,
      object: {
        objectKind: 'rectangle',
        width: 2,
        height: 2,
        centerX: 30,
        centerY: 0
      }
    }).document;
  }
  // From the bottom's corner (29, −1, 0) to the top's next corner round,
  // (31, −1, 10), on the front plane at y = −1 (sketch y runs along −Z).
  document = addSketchFeature(document, {
    name: 'Guide',
    plane: 'XZ',
    offset: -1,
    object: { objectKind: 'line', x1: 29, y1: 0, x2: 31, y2: -10 }
  }).document;
  const { canvas, bar } = await startTool(page, document, /^Loft\b/);
  for (const index of [0, 1]) {
    await canvas.evaluate(
      (element, detail) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-profile', { detail })
        ),
      { index, additive: index > 0 }
    );
  }
  await expect(bar).toContainText('2 sections');
  await page.getByRole('button', { name: 'Fit view (F)', exact: true }).click();
  await waitForStillViewport(page);
  const on = await projected(canvas, [30, -1, 5]);
  await page.mouse.move(on.x, on.y);
  await page.mouse.click(on.x, on.y);
  await expect(bar).toContainText('guided by a curve');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const saved = await exportedDocument(page);
  const loft = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'loft'
  )!;
  if (loft.data.featureKind !== 'loft') throw new Error('Expected a loft.');
  expect(loft.data.guides).toHaveLength(1);
  const derived = await rebuilt(saved);
  // A quarter-turn ruled loft: h/6·(A₀ + 4·A_m + A₁) with a diamond of 2.
  expect(derived.bodyRepresentations[loft.bodyId!]!.volume).toBeCloseTo(
    (10 / 6) * (4 + 4 * 2 + 4),
    6
  );
});

test('a loft picked with a curved guide arc follows it exactly (M04)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  let document = addPrimitiveFeature(
    createProjectDocument('Arc-guided loft', toUserId('user_e2e')),
    {
      name: 'Marker',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    }
  );
  for (const [name, offset] of [
    ['Bottom', 0],
    ['Top', 10]
  ] as const) {
    document = addSketchFeature(document, {
      name,
      plane: 'XY',
      offset,
      object: {
        objectKind: 'rectangle',
        width: 2,
        height: 2,
        centerX: 30,
        centerY: 0
      }
    }).document;
  }
  // An arc from the bottom's corner (29, −1, 0) to the top's same corner
  // (29, −1, 10), bulging out to x = 34 − √50, on the front plane at y = −1
  // (sketch y runs along −Z).
  document = addSketchFeature(document, {
    name: 'Guide',
    plane: 'XZ',
    offset: -1,
    object: {
      objectKind: 'arc',
      centerX: 34,
      centerY: -5,
      radius: Math.sqrt(50),
      startAngleDeg: 135,
      endAngleDeg: 225
    }
  }).document;
  const { canvas, bar } = await startTool(page, document, /^Loft\b/);
  for (const index of [0, 1]) {
    await canvas.evaluate(
      (element, detail) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-profile', { detail })
        ),
      { index, additive: index > 0 }
    );
  }
  await expect(bar).toContainText('2 sections');
  await page.getByRole('button', { name: 'Fit view (F)', exact: true }).click();
  await waitForStillViewport(page);
  const on = await projected(canvas, [34 - Math.sqrt(50), -1, 5]);
  await page.mouse.move(on.x, on.y);
  await page.mouse.click(on.x, on.y);
  await expect(bar).toContainText('guided by a curve');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const saved = await exportedDocument(page);
  const loft = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'loft'
  )!;
  if (loft.data.featureKind !== 'loft') throw new Error('Expected a loft.');
  expect(loft.data.guides).toHaveLength(1);
  const derived = await rebuilt(saved);
  // Every slice is the 2 × 2 square carried along the arc: area × height.
  const body = derived.bodyRepresentations[loft.bodyId!]!;
  expect(body.volume).toBeCloseTo(40, 6);
  // The mesh box sits just inside the arc's bulge, never beyond it.
  expect(body.bbox.min.x).toBeGreaterThanOrEqual(34 - Math.sqrt(50) - 1e-9);
  expect(body.bbox.min.x).toBeLessThan(34 - Math.sqrt(50) + 1e-3);
});

/** A document with a marker box, a profile sketch and the given path sketches. */
function sweepDocument(
  name: string,
  profile: Parameters<typeof addSketchFeature>[1]['object'],
  paths: {
    name: string;
    plane: 'XZ';
    offset: number;
    objects: NonNullable<Parameters<typeof addSketchFeature>[1]['objects']>;
  }[]
): ProjectDocument {
  let document = addPrimitiveFeature(
    createProjectDocument(name, toUserId('user_e2e')),
    {
      name: 'Marker',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    }
  );
  document = addSketchFeature(document, {
    name: 'Profile',
    plane: 'XY',
    offset: 0,
    object: profile
  }).document;
  for (const path of paths) {
    document = addSketchFeature(document, {
      name: path.name,
      plane: path.plane,
      offset: path.offset,
      objects: path.objects
    }).document;
  }
  return document;
}

/** Click the sketch curve passing through `point`, and expect the bar to say so. */
async function pickCurve(
  page: Page,
  canvas: Locator,
  bar: Locator,
  point: [number, number, number],
  says: string
) {
  await page.getByRole('button', { name: 'Fit view (F)', exact: true }).click();
  await waitForStillViewport(page);
  const on = await projected(canvas, point);
  await page.mouse.move(on.x, on.y);
  await page.mouse.click(on.x, on.y);
  // The first click after the Options panel closes can go to the panel.
  if (!((await bar.textContent()) ?? '').includes(says)) {
    await page.waitForTimeout(500);
    if (!((await bar.textContent()) ?? '').includes(says)) {
      await page.mouse.move(on.x + 1, on.y);
      await page.mouse.move(on.x, on.y);
      await page.mouse.click(on.x, on.y);
    }
  }
  await expect(bar).toContainText(says);
}

/** Choose an option in the bar's Options panel. */
async function chooseOption(bar: Locator, name: string) {
  const options = bar.locator('summary[aria-label*=" options"]');
  await options.click();
  await bar.getByRole('radio', { name, exact: true }).click();
  await options.click();
}

async function savedSweep(page: Page) {
  const saved = await exportedDocument(page);
  const sweep = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'sweep'
  )!;
  if (sweep.data.featureKind !== 'sweep') throw new Error('Expected a sweep.');
  return { saved, sweep, data: sweep.data };
}

test('a picked straight sweep follows a picked straight rail, exactly (M04)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const document = sweepDocument(
    'Railed sweep',
    { objectKind: 'rectangle', width: 4, height: 4, centerX: 30, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [{ objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: -20 }]
      },
      {
        name: 'Rail',
        plane: 'XZ',
        offset: 0,
        objects: [{ objectKind: 'line', x1: 36, y1: 0, x2: 33, y2: -20 }]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  await pickCurve(page, canvas, bar, [30, 0, 10], 'Path of 1');
  await chooseOption(bar, 'Rail');
  await pickCurve(page, canvas, bar, [34.5, 0, 10], 'Rail of 1');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  await expectBodyCount(page, 2);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data.construction).toBe('in-place');
  expect(data.guide).toBeDefined();
  const derived = await rebuilt(saved);
  // The rail from 6 to 3 off the path halves the profile: a frustum.
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    (16 * 20 * (1 + 0.5 + 0.25)) / 3,
    6
  );
});

test('a picked spline path sweeps with the profile kept parallel, exactly (M04, v134)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const document = sweepDocument(
    'Parallel sweep',
    { objectKind: 'circle', radius: 2, centerX: 30, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [
          {
            objectKind: 'spline',
            method: 'control',
            degree: 3,
            points: [
              { x: 30, y: 0 },
              { x: 33, y: -5 },
              { x: 28, y: -12 },
              { x: 34, y: -20 }
            ]
          }
        ]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  // The spline's midpoint, C(1/2) = (P0 + 3·P1 + 3·P2 + P3)/8. Turning
  // with the path, a spline has no exact sweep: the preview refuses it by
  // name and points at Parallel.
  await pickCurve(
    page,
    canvas,
    bar,
    [30.875, 0, 8.875],
    'set Orientation to Parallel'
  );
  await chooseOption(bar, 'Parallel');
  await expect(bar).toContainText('Path of 1');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data).toMatchObject({
    construction: 'in-place',
    orientation: 'parallel'
  });
  const derived = await rebuilt(saved);
  // The profile's area times the spline's rise along the profile normal.
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    Math.PI * 4 * 20,
    4
  );
});

test('a picked L path takes a round corner with a typed radius, exactly (M04, v135)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const document = sweepDocument(
    'Round sweep',
    { objectKind: 'circle', radius: 1, centerX: 30, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [
          { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: -20 },
          { objectKind: 'line', x1: 30, y1: -20, x2: 50, y2: -20 }
        ]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  await pickCurve(page, canvas, bar, [30, 0, 10], 'Path of 1');
  await pickCurve(page, canvas, bar, [40, 0, 20], 'Path of 2');
  await chooseOption(bar, 'Round');
  await bar.locator('summary[aria-label*=" options"]').click();
  const radius = bar.getByRole('textbox', { name: /Corner radius/ });
  await radius.fill('5');
  await radius.press('Enter');
  await bar.locator('summary[aria-label*=" options"]').click();
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data).toMatchObject({ construction: 'in-place', cornerRadius: 5 });
  const derived = await rebuilt(saved);
  expect(surfaces(derived, sweep.bodyId!)).toEqual([
    'cylinder',
    'cylinder',
    'plane',
    'plane',
    'torus'
  ]);
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    Math.PI * (30 + 5 * (Math.PI / 2)),
    6
  );
});

test('a picked line and arc take a round corner beside the arc, exactly (M04, v135)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  // Up 20, then a radius-10 arc leaving square to the line: the corner sits
  // beside the arc, where a mitre has no exact construction.
  const document = sweepDocument(
    'Round by an arc',
    { objectKind: 'circle', radius: 1, centerX: 30, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [
          { objectKind: 'line', x1: 30, y1: 0, x2: 30, y2: -20 },
          {
            objectKind: 'arc',
            centerX: 30,
            centerY: -30,
            radius: 10,
            startAngleDeg: 0,
            endAngleDeg: 90
          }
        ]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  // Round first, so the arc's pick is confirmed by the path count alone.
  await chooseOption(bar, 'Round');
  await pickCurve(page, canvas, bar, [30, 0, 10], 'Path of 1');
  // The arc's midpoint: sketch (30 + 5√2, −30 + 5√2).
  await pickCurve(
    page,
    canvas,
    bar,
    [30 + 5 * Math.SQRT2, 0, 30 - 5 * Math.SQRT2],
    'Path of 2'
  );
  // A mitre beside the arc is refused by name; no click depends on it.
  await chooseOption(bar, 'Mitre');
  await expect(bar).toContainText(
    'A mitre is cut only between straight lines',
    {
      timeout: 30_000
    }
  );
  await chooseOption(bar, 'Round');
  // A radius other than the default, so the typed value is what builds.
  await bar.locator('summary[aria-label*=" options"]').click();
  const radius = bar.getByRole('textbox', { name: /Corner radius/ });
  await radius.fill('3');
  await radius.press('Enter');
  await bar.locator('summary[aria-label*=" options"]').click();
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data).toMatchObject({ construction: 'in-place', cornerRadius: 3 });
  const derived = await rebuilt(saved);
  expect(derived.featureWarnings ?? []).toEqual([]);
  // The line offset by 3 meets the arc's circle offset to 13: the line
  // keeps 30 − √160, the fillet and the arc each π/2 − θ, sin θ = 3/13.
  const theta = Math.asin(3 / 13);
  const centreLine =
    30 -
    Math.sqrt(160) +
    3 * (Math.PI / 2 - theta) +
    10 * (Math.PI / 2 - theta);
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    Math.PI * centreLine,
    6
  );
});

test('a path picked through the profile sweeps both ways from the crossing (M04, v136)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  const document = sweepDocument(
    'Placed sweep',
    { objectKind: 'circle', radius: 1, centerX: 30, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [{ objectKind: 'line', x1: 30, y1: 8, x2: 30, y2: -12 }]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  await pickCurve(page, canvas, bar, [30, 0, 6], 'Path of 1');
  // The five choices stand side by side while they fit on one line.
  await bar.locator('summary[aria-label*=" options"]').click();
  const profileAt = bar.getByRole('radiogroup', { name: 'Profile at' });
  await expect(profileAt.getByRole('radio')).toHaveCount(5);
  await profileAt.getByRole('radio', { name: 'Crossing' }).click();
  await expect(
    profileAt.getByRole('radio', { name: 'Crossing' })
  ).toBeChecked();
  await bar.locator('summary[aria-label*=" options"]').click();
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data).toMatchObject({ profilePosition: 'intersection' });
  const derived = await rebuilt(saved);
  const body = derived.bodyRepresentations[sweep.bodyId!]!;
  expect(body.volume).toBeCloseTo(Math.PI * 20, 6);
  // Both sides of the profile: z from −8 to 12.
  expect(body.bbox.min.z).toBeCloseTo(-8, 4);
  expect(body.bbox.max.z).toBeCloseTo(12, 4);
});

test('a picked arc that ends on the profile plane stands the profile at its crossing (M04)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  // The arc about (30, 0) crosses the profile's plane under the disc at
  // x = 20, rises over the top and ends on the plane at x = 40.
  const document = sweepDocument(
    'End and crossing',
    { objectKind: 'circle', radius: 1, centerX: 20, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [
          {
            objectKind: 'arc',
            centerX: 30,
            centerY: 0,
            radius: 10,
            startAngleDeg: 150,
            endAngleDeg: 360
          }
        ]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  // The top of the arc: sketch (30, −10) is world (30, 0, 10).
  await pickCurve(page, canvas, bar, [30, 0, 10], 'Path of 1');
  await bar.locator('summary[aria-label*=" options"]').click();
  const profileAt = bar.getByRole('radiogroup', { name: 'Profile at' });
  await expect(profileAt.getByRole('radio')).toHaveCount(5);
  await profileAt.getByRole('radio', { name: 'Crossing' }).click();
  await expect(
    profileAt.getByRole('radio', { name: 'Crossing' })
  ).toBeChecked();
  await bar.locator('summary[aria-label*=" options"]').click();
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data).toMatchObject({ profilePosition: 'intersection' });
  const derived = await rebuilt(saved);
  expect(derived.featureWarnings ?? []).toEqual([]);
  const body = derived.bodyRepresentations[sweep.bodyId!]!;
  // Pappus over the whole 210° arc, swept both ways from the disc.
  expect(body.volume).toBeCloseTo(Math.PI * 10 * ((7 * Math.PI) / 6), 6);
  // The tube passes under the disc (x = 19) and over the top (z = 11).
  expect(body.bbox.min.x).toBeLessThan(19.01);
  expect(body.bbox.max.z).toBeGreaterThan(10.99);
});

test('a picked sketch circle sweeps a closed ring, and its edit keeps the path (#2332)', async ({
  page
}) => {
  test.setTimeout(180_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  // The circle about (30, 0) passes under the disc at x = 20, where it
  // crosses the profile's plane square to it.
  const document = sweepDocument(
    'Ring sweep',
    { objectKind: 'circle', radius: 1, centerX: 20, centerY: 0 },
    [
      {
        name: 'Path',
        plane: 'XZ',
        offset: 0,
        objects: [{ objectKind: 'circle', centerX: 30, centerY: 0, radius: 10 }]
      }
    ]
  );
  const { canvas, bar } = await startTool(page, document, /^Sweep\b/);
  await expect
    .poll(async () => {
      await pickProfile(canvas, 0);
      return bar.textContent();
    })
    .toContain('Pick the path');
  // The top of the circle: sketch (30, −10) is world (30, 0, 10).
  await pickCurve(page, canvas, bar, [30, 0, 10], 'Path of 1');
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await bar.getByRole('button', { name: /Done/ }).click();
  await expect(bar).toHaveCount(0);
  await expectBodyCount(page, 2);
  const { saved, sweep, data } = await savedSweep(page);
  expect(data.construction).toBe('in-place');
  expect(
    data.path.entityIds.map((id) => {
      const node = saved.nodes[id];
      return node?.kind === 'sketch-object' ? node.data.objectKind : null;
    })
  ).toEqual(['circle']);
  const derived = await rebuilt(saved);
  expect(derived.featureWarnings ?? []).toEqual([]);
  // A capless ring: every face is toroidal, at Pappus's volume.
  expect(new Set(surfaces(derived, sweep.bodyId!))).toEqual(new Set(['torus']));
  expect(derived.bodyRepresentations[sweep.bodyId!]!.volume).toBeCloseTo(
    Math.PI * 2 * Math.PI * 10,
    6
  );

  // Its History edit opens with the circle still its path, ready to apply.
  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row', { hasText: sweep.name })
    .locator('.feature-row-main')
    .click();
  const edit = page.getByRole('group', {
    name: `Edit ${sweep.name} command`
  });
  await expect(edit).toBeVisible();
  await expect(edit).toContainText('Path of 1');
  await expect(edit).not.toContainText('Pick the path curves');
  await expect(edit.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
});

test(
  'Loft operation badge overrides inference and reopens the stored operation',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    let document = addPrimitiveFeature(
      createProjectDocument('Loft operation', toUserId('user_e2e')),
      {
        name: 'Stock',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 20, depth: 20 }
      }
    );
    const targetBodyId = listFeaturesInOrder(document).at(-1)!.bodyId;
    for (const [name, offset] of [
      ['Start', 3],
      ['End', 8]
    ] as const) {
      document = addSketchFeature(document, {
        name,
        plane: 'XY',
        offset,
        object: {
          objectKind: 'rectangle',
          centerX: 8,
          centerY: 8,
          width: 4,
          height: 4
        }
      }).document;
    }
    const { canvas, bar } = await startTool(page, document, /^Loft\b/);
    for (const index of [0, 1]) {
      await canvas.evaluate(
        (element, detail) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-profile', { detail })
          ),
        { index, additive: index > 0 }
      );
    }
    const badge = bar.locator('summary[aria-label^="Loft options"]');
    await expect(badge).toHaveAccessibleName('Loft options, Cut', {
      timeout: 45_000
    });
    await badge.click();
    await chooseBarOption(bar, 'Operation', 'New body');
    const done = bar.getByRole('button', { name: /Done/ });
    await expect(done).toBeEnabled();
    await done.click();
    await expect(bar).toHaveCount(0);
    await expectBodyCount(page, 2);

    await revealModelPanel(page, 'History');
    const row = page.locator('.feature-row-main').filter({ hasText: /^Loft/ });
    await row.click();
    const edit = page.getByRole('group', { name: 'Edit Loft command' });
    const editBadge = edit.locator('summary[aria-label^="Edit Loft options"]');
    await expect(editBadge).toHaveAccessibleName('Edit Loft options, New body');
    await editBadge.click();
    await chooseBarOption(edit, 'Operation', 'Cut');
    await editBadge.click();
    await expect(edit.getByText('Target', { exact: true })).toBeVisible();
    await editBadge.click();
    const apply = edit.getByRole('button', { name: /Done/ });
    await expect(apply).toBeEnabled({ timeout: 30_000 });
    await apply.click();
    await expect(edit).toHaveCount(0);
    await expectBodyCount(page, 1);

    await page.getByRole('button', { name: /^Undo\b/ }).click();
    await expectBodyCount(page, 2);
    await page.getByRole('button', { name: /^Redo\b/ }).click();
    await expectBodyCount(page, 1);
    const exported = await exportedDocument(page);
    expect(listFeaturesInOrder(exported).at(-1)?.data).toMatchObject({
      featureKind: 'loft',
      operation: 'cut',
      targetBodyId
    });

    await expect(
      page.getByRole('group', { name: 'Workspace status' })
    ).not.toContainText('Saving');
    await page.reload();
    await expectBodyCount(page, 1);
    await revealModelPanel(page, 'History');
    await row.click();
    await expect(editBadge).toHaveAccessibleName('Edit Loft options, Cut');
  }
);

test('a Loft point apex a micrometre off its closing plane keeps its digits through commit and reopen (#2327)', async ({
  page
}) => {
  test.setTimeout(150_000);
  await stubApi(page, { panelLayout: MODEL_ONLY });
  let document = addPrimitiveFeature(
    createProjectDocument('Near-plane loft apex', toUserId('user_e2e')),
    {
      name: 'Marker',
      primitiveKind: 'box',
      dimensions: { width: 2, height: 2, depth: 2 }
    }
  );
  // The issue's squares on Front planes through Y = 0, −20 and −40, centred
  // at Z = 0, −4 and −8 (sketch y runs along −Z), moved 60 along X off the
  // marker.
  for (const [name, offset, side, centerX, centerY] of [
    ['Base', 0, 32, 60, 0],
    ['Middle', -20, 24, 65, 4],
    ['Top', -40, 16, 70, 8]
  ] as const) {
    document = addSketchFeature(document, {
      name,
      plane: 'XZ',
      offset,
      object: {
        objectKind: 'rectangle',
        width: side,
        height: side,
        centerX,
        centerY
      }
    }).document;
  }
  const { canvas, bar } = await startTool(page, document, /^Loft\b/);
  for (const index of [0, 1, 2]) {
    await canvas.evaluate(
      (element, detail) =>
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-select-profile', { detail })
        ),
      { index, additive: index > 0 }
    );
  }
  await expect(bar).toContainText('3 sections');
  await chooseBarOption(bar, 'End', 'Point');
  const done = bar.getByRole('button', { name: /Done/ });
  // Typed in the Options' parameters (a refusal's Technical details fold
  // shares the options class, so the shared helper would find two).
  const parameters = bar.locator('details.in-place-command-parameters');
  const typePoint = async (axis: 'X' | 'Y' | 'Z', value: string) => {
    if ((await parameters.getAttribute('open')) === null) {
      await parameters.locator('summary').click();
    }
    const field = bar.getByRole('textbox', {
      name: `Point ${axis}`,
      exact: true
    });
    await field.fill(value);
    await field.press('Enter');
    await expect(field).not.toHaveAttribute('aria-invalid', 'true');
    await field.blur();
    // What was typed is what the field reads after it.
    await expect(field).toHaveValue(value);
  };
  // On the closing plane: refused, and Done with it.
  await typePoint('X', '73');
  await typePoint('Y', '-40');
  await typePoint('Z', '-7');
  await expect(bar).toContainText(/lies on the plane of the section/, {
    timeout: 30_000
  });
  await expect(done).toBeDisabled();
  // Two micrometres off it: built, and the field still reads what was typed.
  await typePoint('Y', '-40.000002');
  await expect(done).toBeEnabled({ timeout: 30_000 });
  await expect(bar).not.toContainText(/lies on the plane of the section/);
  await done.click();
  await expect(bar).toHaveCount(0);
  const saved = await exportedDocument(page);
  const loft = listFeaturesInOrder(saved).find(
    (feature) => feature.data.featureKind === 'loft'
  )!;
  if (loft.data.featureKind !== 'loft') throw new Error('Expected a loft.');
  expect(loft.data.endPoint).toEqual({ x: 73, y: -40.000002, z: -7 });

  // Reopened, the field reads the stored value, not the refused −40.
  await revealModelPanel(page, 'History');
  await page.locator('.feature-row-main').filter({ hasText: /^Loft/ }).click();
  const edit = page.getByRole('group', { name: 'Edit Loft command' });
  await edit.locator('details.in-place-command-parameters summary').click();
  await expect(
    edit.getByRole('textbox', { name: 'Point Y', exact: true })
  ).toHaveValue('-40.000002');
  await expect(edit.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
});
