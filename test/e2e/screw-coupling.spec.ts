import type { Page } from '@playwright/test';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import {
  toUserId,
  type AssemblyFrame,
  type BodyId,
  type ProjectDocument
} from '@openzcad/shared';
import { expect, expectBodyCount, stubApi, test } from './openzcad-fixtures';

/**
 * AS08 screw coupling in a real browser: a lead screw turning in a fixed
 * housing and a nut sliding along it. Couple with another joint makes a
 * 2 mm right-hand screw from the screw's details; a quarter turn draws the
 * nut back 0.5 mm, and the coupling survives a reload.
 */
const UP: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

function leadScrew(): ProjectDocument {
  let document = createProjectDocument('Lead screw', toUserId('user_e2e'));
  for (const [name, width] of [
    ['Housing', 60],
    ['Screw', 8],
    ['Nut', 20]
  ] as const)
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width, height: width, depth: 10 }
    });
  const [housing, screw, nut] = document.bodyOrder as [BodyId, BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'comp_housing',
        name: 'Housing',
        bodyId: housing,
        grounded: true
      },
      {
        componentId: 'comp_screw',
        name: 'Screw',
        bodyId: screw,
        grounded: false
      },
      { componentId: 'comp_nut', name: 'Nut', bodyId: nut, grounded: false }
    ]
  });
  for (const [id, name, kind, child] of [
    ['turn', 'Screw turn', 'revolute', 'comp_screw'],
    ['slide', 'Nut slide', 'slider', 'comp_nut']
  ] as const)
    document = addAssemblyJoint(document, {
      joint: {
        id,
        name,
        kind,
        parent: { componentId: 'comp_housing', frame: UP },
        child: { componentId: child, frame: UP },
        values: [0],
        limits: [null]
      }
    });
  return document;
}

async function openDocument(page: Page, document: ProjectDocument) {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Import project' }).click();
  await page.getByLabel('Import project backup').setInputFiles({
    name: 'lead-screw.openzcad',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document,
        files: []
      })
    )
  });
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    String(document.bodyOrder.length),
    { timeout: 30_000 }
  );
  await expectBodyCount(page, document.bodyOrder.length);
}

const panel = (page: Page) =>
  page.getByRole('complementary', { name: 'Assembly' });

test(
  'couples a lead screw to its nut by lead and hand (AS08)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await openDocument(page, leadScrew());
    await page.getByRole('button', { name: 'Assemble', exact: true }).click();
    const joints = panel(page).getByRole('region', { name: 'Joints' });
    await joints.getByRole('button', { name: /^Screw turn\b/ }).click();
    const details = panel(page).getByLabel('Screw turn details');
    await details
      .getByRole('button', { name: 'Couple with another joint' })
      .click();
    const form = details.getByRole('form', { name: 'Couple Screw turn' });
    await form
      .getByRole('combobox', { name: 'Coupling type' })
      .selectOption('screw');
    await expect(
      form.getByRole('combobox', { name: 'Slider joint' })
    ).toHaveValue('slide');
    await form.getByRole('textbox', { name: 'Lead' }).fill('2');
    await form
      .getByRole('combobox', { name: 'Thread hand' })
      .selectOption('right');
    await form.getByRole('button', { name: 'Couple', exact: true }).click();
    await expect(form).toHaveCount(0);
    await expect(details).toContainText(
      'Screw: moves with Nut slide · screw, 2 mm lead, right-hand'
    );

    // A quarter turn of a right-hand screw draws the nut back 0.5 mm.
    const angle = panel(page).getByRole('textbox', {
      name: 'Angle',
      exact: true
    });
    await angle.fill('90');
    await angle.press('Enter');
    await expect(angle).toHaveValue('90');
    await joints.getByRole('button', { name: /^Nut slide\b/ }).click();
    const distance = panel(page).getByRole('textbox', {
      name: 'Distance',
      exact: true
    });
    await expect(distance).toHaveValue('-0.5');

    // Saved on the device, it reopens as the same screw.
    await expect(page.locator('.save-state')).toHaveClass(
      /\bis-(?:local|local-source|synced)(?:\s|$)/
    );
    await page.reload();
    await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
      'data-e2e-rendered-bodies',
      '3',
      { timeout: 30_000 }
    );
    await page.getByRole('button', { name: 'Assemble', exact: true }).click();
    await joints.getByRole('button', { name: /^Nut slide\b/ }).click();
    await expect(distance).toHaveValue('-0.5');
    await expect(panel(page).getByLabel('Nut slide details')).toContainText(
      'Screw: moves with Screw turn · screw, 2 mm lead, right-hand'
    );
  }
);
