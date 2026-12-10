import type { Page } from '@playwright/test';
import {
  addSketchFeature,
  createProjectDocument,
  findFeature,
  findSketch,
  helicalSweepProfile,
  loftSections,
  mirrorBody,
  resolveParamValue,
  sweepProfile,
  transformBody
} from '@openzcad/document-core';
import { computeSketchProfileAnalysis } from '@openzcad/geometry';
import {
  FEATURE_SUPPRESSED_METADATA_KEY,
  toUserId,
  type ProjectDocument,
  type SketchSectionReference
} from '@openzcad/shared';
import {
  test,
  expect,
  stubApi,
  bodyCardFromHistory,
  enterCommandValue,
  finishInPlaceCommand,
  modelPanel,
  revealModelPanel
} from './openzcad-fixtures';

function section(
  document: ProjectDocument,
  name: string,
  offset: number,
  width: number
) {
  const result = addSketchFeature(document, {
    name,
    plane: 'XY',
    offset,
    object: {
      objectKind: 'rectangle',
      width,
      height: width,
      centerX: 0,
      centerY: 0
    }
  });
  const sketch = findSketch(result.document, result.sketchId)!;
  const objects = sketch.objectIds.map((id) => {
    const node = result.document.nodes[id];
    if (node?.kind !== 'sketch-object')
      throw new Error('Expected sketch object');
    return { id, data: node.data };
  });
  const profile = computeSketchProfileAnalysis(objects, (value) =>
    resolveParamValue(value, {}, 'dimension')
  ).profiles[0]!;
  const reference: SketchSectionReference = {
    sketchId: result.sketchId,
    profile: {
      profileId: profile.profileId,
      regionFingerprint: profile.regionFingerprint,
      samplePoint: profile.samplePoint,
      sourceArea: profile.area,
      sourceEntityIds: profile.sourceEntityIds
    }
  };
  return { document: result.document, reference };
}

function fixture(kind: 'loft' | 'sweep' | 'helical-sweep') {
  const distractor = section(
    createProjectDocument('Profile editing', toUserId('user_e2e')),
    'Other profile',
    30,
    6
  );
  const lower = section(distractor.document, 'Lower profile', 0, 2);
  const upper = section(lower.document, 'Upper profile', 10, 4);
  const path = addSketchFeature(upper.document, {
    name: 'Authored path',
    plane: 'XZ',
    offset: 0,
    objects: [
      { objectKind: 'line', x1: 50, y1: 0, x2: 50, y2: 10 },
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 20 }
    ]
  });
  const result =
    kind === 'loft'
      ? loftSections(path.document, {
          name: 'Authored feature',
          sections: [upper.reference, lower.reference],
          mode: 'ruled'
        })
      : kind === 'sweep'
        ? sweepProfile(path.document, {
            name: 'Authored feature',
            profile: lower.reference,
            path: {
              sketchId: path.sketchId,
              entityIds: [
                findSketch(path.document, path.sketchId)!.objectIds[1]!
              ]
            },
            mode: 'standard'
          })
        : helicalSweepProfile(path.document, {
            name: 'Authored feature',
            profile: lower.reference,
            axisOrigin: { x: '0 / 2', y: 0, z: 0 },
            axisDirection: { x: 0, y: 0, z: '2 / 2' },
            radius: '20 / 2',
            pitch: '10 / 2',
            turns: '4 / 2'
          });
  // An actual downstream exact feature must continue to rebuild after Apply.
  const mirrored =
    kind === 'helical-sweep'
      ? transformBody(result.document, {
          name: 'Downstream move',
          targetBodyId: result.bodyId,
          translation: { x: 40, y: 0, z: 0 }
        })
      : mirrorBody(result.document, {
          name: 'Downstream mirror',
          targetBodyId: result.bodyId,
          plane: { origin: { x: 40, y: 0, z: 0 }, normal: { x: 1, y: 0, z: 0 } }
        });
  // Later sketches must not become upstream dependencies through the editor.
  const later = section(mirrored.document, 'Later profile', 40, 8);
  return {
    document: later.document,
    featureId: result.document.featureOrder.at(-1)!,
    lower,
    upper,
    distractor
  };
}

async function openFixture(page: Page, document: ProjectDocument) {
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
  await expect(
    page.locator('.feature-row-main', { hasText: 'Authored feature' })
  ).toBeVisible();
}

async function backup(page: Page): Promise<ProjectDocument> {
  const menu = page.locator('details.file-menu');
  await menu.locator('summary').click();
  const pending = page.waitForEvent('download', { timeout: 15_000 });
  await menu.getByRole('button', { name: /Export project/ }).click();
  const download = await pending;
  if ((await menu.getAttribute('open')) !== null)
    await menu.locator('summary').click();
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return (
    JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
      document: ProjectDocument;
    }
  ).document;
}

for (const kind of ['loft', 'sweep', 'helical-sweep'] as const) {
  test(`edits ${kind} with authored selections, exact rebuild, cancel and undo`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    const data = fixture(kind);
    const original = findFeature(data.document, data.featureId)!;
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openFixture(page, data.document);
    // A helical sweep is built from facets, and Diagnostics says so
    // (production QA CAD-003); the line and arc-free fixtures stay exact.
    const expectedWarnings =
      kind === 'helical-sweep' ? 'warnings1' : 'warnings0';
    await expect(page.getByRole('contentinfo')).toContainText(
      expectedWarnings,
      { timeout: 30_000 }
    );
    if (kind === 'helical-sweep')
      await expect(page.locator('.diagnostic-row')).toContainText(
        'This helical sweep is a faceted approximation'
      );
    // U09 phase 7: the row re-arms the command in place, seeded from what
    // the feature stores; no form opens.
    const bar = page.getByRole('group', {
      name: 'Edit Authored feature command'
    });
    const canvas = page.locator('.viewer-host canvas');
    const openEditor = async () => {
      await page
        .locator('.feature-row-main', { hasText: 'Authored feature' })
        .click();
      await expect(bar).toBeVisible();
      await expect(page.locator('form.feature-form')).toHaveCount(0);
    };
    const apply = async () => {
      // Done waits for the exact check of exactly what it commits.
      await finishInPlaceCommand(page, 'Edit Authored feature');
      await expect(page.getByRole('contentinfo')).toContainText(
        'Edited Authored feature.',
        { timeout: 30_000 }
      );
      await expect(page.getByRole('contentinfo')).toContainText(
        expectedWarnings
      );
    };
    const volume = async () => {
      const readout = (await bodyCardFromHistory(page))
        .getByText(/mm³/)
        .first();
      await expect(readout).toBeVisible();
      const text = await readout.textContent();
      // The row re-armed the last feature's command; leave it as it was.
      await page.keyboard.press('Escape');
      return text;
    };
    const pickRegion = (sketchId: string) =>
      canvas.evaluate(
        (element, detail) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-profile', { detail })
          ),
        { sketchId, index: 0, additive: false }
      );
    const originalVolume = await volume();
    await openEditor();
    if (kind === 'loft') {
      await expect(bar).toContainText('2 sections');
      await bar.locator('summary').click();
      await expect(bar.getByRole('radio', { name: 'Ruled' })).toHaveAttribute(
        'aria-checked',
        'true'
      );
      await bar.locator('summary').click();
    } else if (kind === 'sweep') {
      await expect(bar).toContainText('Path of 1');
      await bar.locator('summary').click();
      await expect(
        bar.getByRole('radio', { name: 'Standard' })
      ).toHaveAttribute('aria-checked', 'true');
      await bar.locator('summary').click();
    } else {
      // The stored expressions are what the chips hold. A typed pitch
      // reopens as a pitch; the radius has no chip (it stays as stored).
      await expect(page.getByTestId('command-handle-radius')).toHaveCount(0);
      await expect(page.getByTestId('command-handle-pitch')).toHaveText(
        'Pitch 5 mm'
      );
      await expect(page.getByTestId('command-handle-turns')).toHaveText(
        '2 turns'
      );
    }
    // Opening and canceling a changed value must leave the document as it was.
    if (kind === 'helical-sweep') {
      await enterCommandValue(page, 'turns', '5');
    } else {
      await pickRegion(data.distractor.reference.sketchId);
    }
    await bar.getByRole('button', { name: /Cancel/ }).click();
    await expect(bar).toHaveCount(0);
    expect(findFeature(await backup(page), data.featureId)?.data).toEqual(
      original.data
    );
    // An untouched Done writes the feature back exactly as stored. The one
    // addition is deliberate: a sampled sweep saved before #2841 (this
    // fixture, built without `pathOrder`) is chained on its next edit, as
    // #2949 and its owner decision set out. Its path is drawn from the
    // profile's end, so the chained solid is the same one.
    const asEdited =
      kind === 'sweep'
        ? { ...original.data, pathOrder: 'chained' }
        : original.data;
    await openEditor();
    await apply();
    const unchanged = await backup(page);
    expect(findFeature(unchanged, data.featureId)?.data).toEqual(asEdited);
    expect(unchanged.featureOrder).toEqual(data.document.featureOrder);
    expect(unchanged.bodyOrder).toEqual(data.document.bodyOrder);
    expect(await volume()).toEqual(originalVolume);
    if (kind === 'sweep') {
      // Once chained, an untouched Done changes nothing at all.
      await openEditor();
      await apply();
      expect(findFeature(await backup(page), data.featureId)?.data).toEqual(
        asEdited
      );
    }
    // A later sketch is a forward reference, which the edit refuses by name.
    await openEditor();
    if (kind !== 'helical-sweep') {
      const later = data.document.sketchOrder.at(-1)!;
      await pickRegion(later);
      await expect(page.getByRole('contentinfo')).toContainText(
        'can only use sketches made before it in History'
      );
    }
    if (kind === 'helical-sweep') {
      await enterCommandValue(page, 'turns', '6 / 2');
    } else {
      if (kind === 'loft') {
        // Clicking a section takes it out; the other one replaces it.
        await pickRegion(data.upper.reference.sketchId);
        await expect(bar).toContainText('Pick the next section');
      }
      await pickRegion(data.distractor.reference.sketchId);
    }
    await apply();
    expect(await volume()).not.toEqual(originalVolume);
    const changed = await backup(page);
    // Measured against the untouched Done, so the sweep's added path order
    // alone cannot pass it; the sweep keeps that order and takes the pick.
    expect(findFeature(changed, data.featureId)?.data).not.toEqual(asEdited);
    if (kind === 'sweep')
      expect(findFeature(changed, data.featureId)?.data).toMatchObject({
        pathOrder: 'chained',
        profile: { sketchId: data.distractor.reference.sketchId }
      });
    expect(changed.featureOrder).toEqual(data.document.featureOrder);
    expect(changed.bodyOrder).toEqual(data.document.bodyOrder);
    await expect(
      page
        .locator('.feature-row', { hasText: /Downstream (mirror|move)/ })
        .getByTitle('Feature failed to build')
    ).toHaveCount(0);
    // Undo goes back to the feature as the untouched Done left it.
    await page.getByRole('button', { name: 'Undo', exact: true }).click();
    expect(findFeature(await backup(page), data.featureId)?.data).toEqual(
      asEdited
    );
    await page.getByRole('button', { name: 'Redo', exact: true }).click();
    expect(findFeature(await backup(page), data.featureId)?.data).toEqual(
      findFeature(changed, data.featureId)?.data
    );
    expect(errors).toEqual([]);
  });
}

test('refuses a saved section that cannot resolve to an upstream sketch', async ({
  page
}) => {
  const data = fixture('loft');
  const feature = findFeature(data.document, data.featureId)!;
  if (feature.data.featureKind !== 'loft') throw new Error('fixture');
  feature.data.sections[0]!.sketchId = data.document.sketchOrder.at(-1)!;
  // A later sketch exists and has a plausible profile, but cannot be an upstream reference.
  await openFixture(page, data.document);
  await page
    .locator('.feature-row-main', { hasText: 'Authored feature' })
    .click();
  // The edit arms without it and says so. It was the first section, so a
  // new pick would land after the one kept: the sections are picked again,
  // in order, and it cannot finish meanwhile.
  const bar = page.getByRole('group', {
    name: 'Edit Authored feature command'
  });
  await expect(bar).toContainText('Pick the first section');
  await expect(page.getByRole('contentinfo')).toContainText(
    'its saved profile no longer resolves · pick its sections again, in order'
  );
  await expect(bar.getByRole('button', { name: /Done/ })).toBeDisabled();
  expect(findFeature(await backup(page), data.featureId)?.data).toEqual(
    feature.data
  );
});

test('a suppressed loft edits in place and stays suppressed', async ({
  page
}) => {
  test.setTimeout(120_000);
  const data = fixture('loft');
  const node = Object.values(data.document.nodes).find(
    (candidate) =>
      candidate.kind === 'feature' && candidate.featureId === data.featureId
  )!;
  // Suppressed: it makes no body, so no exact rebuild could find one.
  const document: ProjectDocument = {
    ...data.document,
    nodes: {
      ...data.document.nodes,
      [node.id]: {
        ...node,
        metadata: { ...node.metadata, [FEATURE_SUPPRESSED_METADATA_KEY]: true }
      }
    }
  };
  await openFixture(page, document);
  await page
    .locator('.feature-row-main', { hasText: 'Authored feature' })
    .click();
  const bar = page.getByRole('group', {
    name: 'Edit Authored feature command'
  });
  await expect(bar).toContainText('2 sections');
  await bar.locator('summary').click();
  await bar.getByRole('radio', { name: 'Smooth' }).click();
  await bar.locator('summary').click();
  await finishInPlaceCommand(page, 'Edit Authored feature');
  await expect
    .poll(
      async () => {
        const stored = findFeature(await backup(page), data.featureId);
        return stored?.data.featureKind === 'loft'
          ? [
              stored.data.mode,
              stored.metadata?.[FEATURE_SUPPRESSED_METADATA_KEY]
            ]
          : null;
      },
      { timeout: 30_000 }
    )
    .toEqual(['smooth', true]);
});

// #3024: a sampled sweep saved before #2841 (no `pathOrder`) is chained by
// its next edit, an untouched Done included, and in the wrong pick order
// that changes its solid. With its body hidden the preview was hidden too,
// so the change landed unseen. The open edit now draws the body it rebuilds.
test('a hidden legacy sweep is drawn while its untouched edit is open', async ({
  page
}) => {
  test.setTimeout(120_000);
  const profile = section(
    createProjectDocument('Hidden legacy sweep', toUserId('user_e2e')),
    'Sweep profile',
    0,
    2
  );
  // Z 0 → 7 → 20 (sketch y is world Z), picked last line first.
  const path = addSketchFeature(profile.document, {
    name: 'Sweep path',
    plane: 'XZ',
    offset: 0,
    objects: [
      { objectKind: 'line', x1: 0, y1: 0, x2: 0, y2: 7 },
      { objectKind: 'line', x1: 0, y1: 7, x2: 0, y2: 20 }
    ]
  });
  const [first, second] = findSketch(path.document, path.sketchId)!.objectIds;
  const swept = sweepProfile(path.document, {
    name: 'Authored feature',
    bodyName: 'Legacy sweep',
    profile: profile.reference,
    path: { sketchId: path.sketchId, entityIds: [second!, first!] },
    mode: 'standard'
  });
  const featureId = swept.document.featureOrder.at(-1)!;
  expect(findFeature(swept.document, featureId)?.data).not.toHaveProperty(
    'pathOrder'
  );
  await openFixture(page, swept.document);
  const drawn = () =>
    page.evaluate(() =>
      Object.keys(
        JSON.parse(
          window.document.documentElement.dataset.e2eDrawnBodies ?? '{}'
        ) as Record<string, unknown>
      )
    );
  // What App hands the viewer, and what the viewer itself reports drawing.
  const canvas = page.locator('.viewer-host canvas');
  await expect.poll(drawn, { timeout: 30_000 }).toEqual(['Legacy sweep']);
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1');
  await revealModelPanel(page, 'Objects');
  await modelPanel(page, 'Objects')
    .getByRole('button', { name: 'Hide body Legacy sweep', exact: true })
    .click();
  await expect.poll(drawn).toEqual([]);
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '0');

  await revealModelPanel(page, 'History');
  await page
    .locator('.feature-row-main', { hasText: 'Authored feature' })
    .click();
  const bar = page.getByRole('group', {
    name: 'Edit Authored feature command'
  });
  await expect(bar).toBeVisible();
  // What Done would commit is on screen before it can be pressed.
  await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
    timeout: 30_000
  });
  await expect.poll(drawn).toEqual(['Legacy sweep']);
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1');
  // The body is still listed hidden: only the drawing follows the edit.
  await revealModelPanel(page, 'Objects');
  await expect(
    modelPanel(page, 'Objects').getByRole('button', {
      name: 'Show body Legacy sweep',
      exact: true
    })
  ).toBeVisible();

  await finishInPlaceCommand(page, 'Edit Authored feature');
  await expect(page.getByRole('contentinfo')).toContainText(
    'Edited Authored feature.',
    { timeout: 30_000 }
  );
  // The untouched Done chains the path (#2949), and the body is hidden again.
  expect(findFeature(await backup(page), featureId)?.data).toMatchObject({
    pathOrder: 'chained'
  });
  await expect.poll(drawn).toEqual([]);
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '0');
});
