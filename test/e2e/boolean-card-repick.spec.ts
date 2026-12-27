import type { Page } from '@playwright/test';
import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';
import {
  expect,
  test,
  stubApi,
  barChoice,
  chooseBarOption,
  expectFeatureMeasurement,
  finishInPlaceCommand,
  modelPanel,
  pickObjectsBody,
  pressTool,
  revealModelPanel
} from './openzcad-fixtures';

/**
 * M11 through the Boolean's card: its Base and Tool labels switched off and
 * on, its type switched in History, and a re-pick refused by name where a
 * later feature reads the operand it would move.
 *
 * Cube pair, mm: Left [0,10]³ and Right moved (5, 5, 0) share a 5 × 5 × 10
 * column: union 1750, subtract 750, intersect 250, each cube 1000.
 * Fixture B: Block [0,20] × [0,10] × [0,10] (2000) and Post
 * [15,25] × [5,15] × [0,30] (3000) share 250, so Block − Post = 1750, and a
 * 2 mm offset of the wall Post cut gives back 2 × 5 × 10 = 100 (1850).
 */
async function openSeeded(page: Page, document: ProjectDocument) {
  await stubApi(page);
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

function cubePair(name: string): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  for (const body of ['Left', 'Right']) {
    document = addPrimitiveFeature(document, {
      name: body,
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 10 }
    });
  }
  return transformBody(document, {
    name: 'Offset Right',
    targetBodyId: document.bodyOrder[1]!,
    translation: { x: 5, y: 5, z: 0 }
  }).document;
}

/** The live bodies the viewport draws, with their volumes. */
async function drawnVolumes(page: Page): Promise<number[]> {
  const bodies = await page.locator('.viewer-host canvas').evaluate(
    (element) =>
      new Promise<{ volume?: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-render-policy', {
            detail: {
              includeBodies: true,
              resolve: (state: {
                bodies?: { volume?: number; consumed?: boolean }[];
              }) =>
                resolve((state.bodies ?? []).filter((body) => !body.consumed))
            }
          })
        );
      })
  );
  return bodies.map(
    (body) => Math.round((body.volume ?? Number.NaN) * 100) / 100
  );
}

test(
  'Base and Tool labels switch off and on, and go with the command',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    await openSeeded(page, cubePair('Boolean labels'));
    const canvas = page.locator('.viewer-host canvas');
    await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '2', {
      timeout: 30_000
    });
    const callouts = page.locator('.body-order-callout');
    const role = (name: string) =>
      callouts.filter({ hasText: name }).locator('.callout-order');

    await pressTool(page, /^Subtract \(X\)/);
    await pickObjectsBody(page, 'Left');
    await pickObjectsBody(page, 'Right');
    const bar = page.getByRole('group', { name: 'Subtract command' });
    await expect(callouts).toHaveCount(2);
    await expect(role('Left')).toHaveText('Base');
    await expect(role('Right')).toHaveText('Tool');

    await bar.getByLabel('Subtract options').click();
    const labels = bar.getByRole('checkbox', {
      name: 'Base and Tool labels on the model'
    });
    await expect(labels).toBeChecked();
    await labels.click();
    await expect(labels).not.toBeChecked();
    await expect(callouts).toHaveCount(0);
    // The picks themselves stand: Options still names both.
    await expect(
      bar.getByRole('list', { name: 'Boolean operands' }).getByRole('listitem')
    ).toHaveText([/Base · Left/, /Tool · Right/]);
    await labels.click();
    await expect(callouts).toHaveCount(2);
    await expect(role('Left')).toHaveText('Base');
    // Hidden again, then Done: the labels go with the command.
    await labels.click();
    await expect(callouts).toHaveCount(0);
    await bar.getByLabel('Subtract options').click();
    await finishInPlaceCommand(page, 'Subtract');
    await expect(callouts).toHaveCount(0);

    // The edit from History starts with them shown again; Escape clears them.
    const row = page
      .locator('.feature-row-main', { hasText: 'Subtract' })
      .last();
    await row.click();
    const edit = page.getByRole('group', { name: 'Edit Subtract command' });
    await expect(edit).toBeVisible();
    await expect(callouts).toHaveCount(2);
    await expect(role('Left')).toHaveText('Base');
    await expect(role('Right')).toHaveText('Tool');
    await page.keyboard.press('Escape');
    await expect(edit).toHaveCount(0);
    await expect(callouts).toHaveCount(0);
  }
);

test(
  'the type switches in History, keeps Keep originals and undoes in one step',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    page.setDefaultTimeout(15_000);
    const seeded = cubePair('Boolean type switch');
    const [left, right] = seeded.bodyOrder as [BodyId, BodyId];
    const document = booleanBodies(seeded, {
      name: 'Subtract',
      operation: 'subtract',
      targetBodyIds: [left, right],
      keepOriginals: 'target'
    }).document;
    await openSeeded(page, document);
    const canvas = page.locator('.viewer-host canvas');
    // The result and the kept Left.
    await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '2', {
      timeout: 30_000
    });
    const row = page
      .locator('.feature-row-main', { hasText: 'Subtract' })
      .last();
    const featureRow = page.locator('.feature-row', { has: row });
    const history = page.locator('.feature-row');
    const rows = await history.count();
    await expectFeatureMeasurement(page, featureRow, '750');
    const undo = page
      .getByRole('toolbar', { name: 'Viewer bar' })
      .getByRole('button', { name: 'Undo' });
    await expect(undo).toBeDisabled();

    for (const [operation, volume] of [
      ['Union', '1750'],
      ['Intersect', '250']
    ] as const) {
      await row.click();
      const edit = page.getByRole('group', { name: 'Edit Subtract command' });
      await expect(edit).toBeVisible();
      await chooseBarOption(edit, 'Operation', operation);
      await expect(edit.getByRole('status')).toContainText(
        'Keep originals: Base body'
      );
      await finishInPlaceCommand(page, 'Edit Subtract');
      // Rebuilt in place: no new History row, Left still kept beside it.
      await expect(history).toHaveCount(rows);
      await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '2', {
        timeout: 30_000
      });
      await expectFeatureMeasurement(page, featureRow, volume);
    }

    // Reopened, the card holds the switched type and the same keep choice.
    await row.click();
    const edit = page.getByRole('group', { name: 'Edit Subtract command' });
    await expect(edit).toBeVisible();
    await expect(barChoice(edit, 'Operation', 'Intersect')).toHaveAttribute(
      'aria-checked',
      'true'
    );
    await expect(edit.getByRole('status')).toContainText(
      'Keep originals: Base body'
    );
    await page.keyboard.press('Escape');
    await expect(edit).toHaveCount(0);

    // Each switch was one step: one Undo is Union again, another Subtract.
    await undo.click();
    await expectFeatureMeasurement(page, featureRow, '1750');
    await undo.click();
    await expectFeatureMeasurement(page, featureRow, '750');
    await expect(undo).toBeDisabled();
  }
);

test(
  'a re-pick that would move a later offset onto another body is refused by name',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(150_000);
    page.setDefaultTimeout(15_000);
    let document = createProjectDocument(
      'Refused repick',
      toUserId('user_e2e')
    );
    document = addPrimitiveFeature(document, {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 10, depth: 10 }
    });
    document = addPrimitiveFeature(document, {
      name: 'Post',
      primitiveKind: 'box',
      dimensions: { width: 10, height: 10, depth: 30 }
    });
    const [block, post] = document.bodyOrder as [BodyId, BodyId];
    document = transformBody(document, {
      name: 'Place Post',
      targetBodyId: post,
      translation: { x: 15, y: 5, z: 0 }
    }).document;
    document = booleanBodies(document, {
      name: 'Subtract',
      operation: 'subtract',
      targetBodyIds: [block, post]
    }).document;
    await openSeeded(page, document);
    const canvas = page.locator('.viewer-host canvas');
    await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
      timeout: 30_000
    });

    // The wall Post cut (x = 15), offset 2 mm: a later feature that reads
    // the Subtract's Tool slot by name.
    await expect
      .poll(async () => {
        await canvas.evaluate((element) =>
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-select-planar-face', {
              detail: {
                normal: { x: 1, y: 0, z: 0 },
                near: { x: 15, y: 7.5, z: 5 }
              }
            })
          )
        );
        return canvas.getAttribute('data-e2e-handle-x');
      })
      .not.toBeNull();
    const value = page.getByTestId('direct-manipulation-value');
    await expect(value).toHaveText(/^\+0 /);
    await value.click();
    const keypad = page.getByRole('dialog', { name: 'Offset value' });
    await keypad.getByRole('textbox').fill('2');
    await keypad.getByRole('button', { name: 'Apply offset' }).click();
    await expect(keypad).toBeHidden();
    await expect(page.locator('.feature-row-main')).toHaveText([
      'Block',
      'Post',
      'Place Post',
      'Subtract',
      'Offset face'
    ]);
    await expect.poll(() => drawnVolumes(page)).toEqual([1850]);
    await page.keyboard.press('Escape');
    const undo = page
      .getByRole('toolbar', { name: 'Viewer bar' })
      .getByRole('button', { name: 'Undo' });
    await expect(undo).toBeEnabled();

    // Edit Subtract: Block out as the Base, then back in as the Tool.
    await page.locator('.feature-row-main', { hasText: 'Subtract' }).click();
    const edit = page.getByRole('group', { name: 'Edit Subtract command' });
    await expect(edit).toBeVisible();
    const done = edit.getByRole('button', { name: 'Done' });
    await expect(done).toBeEnabled({ timeout: 30_000 });
    await edit.locator('summary').click();
    const operands = edit.getByRole('list', { name: 'Boolean operands' });
    await operands
      .getByRole('button', { name: /Remove 1 Base · Block/ })
      .click();
    await expect(canvas).toHaveAttribute('data-e2e-selected-bodies', post);
    await revealModelPanel(page, 'Objects');
    await modelPanel(page, 'Objects')
      .locator(`.body-row-main[data-body-row="${block}"]`)
      .click();
    await expect(canvas).toHaveAttribute(
      'data-e2e-selected-bodies',
      `${post},${block}`
    );
    await expect(operands.getByRole('listitem')).toHaveText([
      /Base · Post/,
      /Tool · Block/
    ]);
    // Refused, naming what reads the moved operand, and Done stays off.
    await expect(edit.getByRole('status')).toContainText(
      'Offset face uses faces or edges from Post Body',
      { timeout: 30_000 }
    );
    await expect(edit.getByRole('status')).toContainText(
      'Edit or delete Offset face first.'
    );
    await expect(done).toBeDisabled();

    // Escape: the open Options first, with the edit kept.
    await page.keyboard.press('Escape');
    await expect(operands).toBeHidden();
    await expect(edit).toBeVisible();
    // Then the edit: nothing written, the cut and its offset as they were.
    await page.keyboard.press('Escape');
    await expect(edit).toHaveCount(0);
    await expect(page.locator('.feature-row-main')).toHaveCount(5);
    await expect.poll(() => drawnVolumes(page)).toEqual([1850]);
  }
);
