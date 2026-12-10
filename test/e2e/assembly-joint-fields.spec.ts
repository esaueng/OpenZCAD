import type { Locator, Page } from '@playwright/test';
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
import {
  createProject,
  expect,
  expectBodyCount,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * A cylindrical joint's details in a real browser, at desktop and
 * portrait-tablet widths: its fields show their whole value (#2312) and
 * its Animate selects their whole choice (#2317).
 */
const PIVOT: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

function slider(
  values: [number, number],
  distance = { min: -8.75, max: 22.125 }
): ProjectDocument {
  let document = createProjectDocument('Slide joint', toUserId('user_e2e'));
  for (const bodyName of ['Carriage', 'Follower'])
    document = addPrimitiveFeature(document, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions: { width: 60, height: 4, depth: 12 }
    });
  const [a, b] = document.bodyOrder as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'comp_a', name: 'Carriage', bodyId: a, grounded: true },
      { componentId: 'comp_b', name: 'Follower', bodyId: b, grounded: false }
    ]
  });
  return addAssemblyJoint(document, {
    joint: {
      id: 'joint_slide',
      name: 'Slide',
      kind: 'cylindrical',
      parent: { componentId: 'comp_a', frame: PIVOT },
      child: { componentId: 'comp_b', frame: PIVOT },
      values,
      limits: [null, distance]
    }
  });
}

async function openJoint(page: Page, document: ProjectDocument) {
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
  await createProject(page, document.name);
  await expectBodyCount(page, document.bodyOrder.length);
  await page.getByRole('button', { name: 'Assemble', exact: true }).click();
  const joints = page
    .getByRole('complementary', { name: 'Assembly' })
    .getByRole('region', { name: 'Joints' });
  await joints.getByText('Slide', { exact: true }).click();
  return page.getByLabel('Slide details');
}

/**
 * How far a text field's value runs past the room inside its padding, in
 * CSS pixels: above zero, its last characters are cut off.
 */
const textOverflow = (field: Locator) =>
  field.evaluate((input: HTMLInputElement) => {
    const style = getComputedStyle(input);
    const context = document.createElement('canvas').getContext('2d')!;
    context.font = style.font;
    // Its border box less borders and padding: Chromium reports a text
    // field's clientWidth as its inner editor's, not its padding box.
    const room =
      input.getBoundingClientRect().width -
      parseFloat(style.borderLeftWidth) -
      parseFloat(style.borderRightWidth) -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight);
    return context.measureText(input.value).width - room;
  });

/**
 * How much narrower a select is than the width it takes on its own (its
 * widest option and its dropdown arrow): above zero, a long choice is cut.
 */
const selectShortfall = (select: Locator) =>
  select.evaluate((element: HTMLSelectElement) => {
    const probe = element.cloneNode(true) as HTMLSelectElement;
    probe.style.cssText =
      'position:absolute;visibility:hidden;width:auto;min-width:0;max-width:none;flex:none';
    element.parentElement!.append(probe);
    const natural = probe.getBoundingClientRect().width;
    probe.remove();
    return natural - element.getBoundingClientRect().width;
  });

/**
 * Each named field shows its value whole and stays inside the details,
 * however much it widened for it.
 */
async function expectWhole(details: Locator, fields: Record<string, string>) {
  const outer = (await details.boundingBox())!;
  for (const [name, value] of Object.entries(fields)) {
    const field = details.getByRole('textbox', { name, exact: true });
    await expect(field).toHaveValue(value);
    expect(await textOverflow(field), `${name} is cut off`).toBeLessThanOrEqual(
      0
    );
    const box = (await field.boundingBox())!;
    expect(box.x + box.width, `${name} spills`).toBeLessThanOrEqual(
      outer.x + outer.width + 0.5
    );
  }
}

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'portrait tablet', width: 820, height: 1180 }
];

for (const viewport of VIEWPORTS) {
  test(
    `joint fields show whole signed values at ${viewport.name} width (#2312)`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      const details = await openJoint(page, slider([-23.75, 22.125]));
      await expectWhole(details, {
        Angle: '-23.75',
        Distance: '22.125',
        'Distance minimum': '-8.75',
        'Distance maximum': '22.125'
      });
    }
  );

  test(
    `the longest limits wrap inside the details at ${viewport.name} width (#2312)`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      const details = await openJoint(
        page,
        slider([0, 999999999.125], {
          min: -999999999.125,
          max: 999999999.125
        })
      );
      await expectWhole(details, {
        Distance: '999999999.125',
        'Distance minimum': '-999999999.125',
        'Distance maximum': '999999999.125'
      });
    }
  );

  test(
    `the Speed and Playback selects show their choice at ${viewport.name} width (#2317)`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      const details = await openJoint(page, slider([0, 4.25]));
      const outer = (await details.boundingBox())!;
      const animate = details.getByRole('group', { name: 'Animate' });
      const speed = animate.getByRole('combobox', { name: 'Speed' });
      await speed.selectOption({ label: 'Normal · 1.5 s' });
      await expect(speed).toHaveValue('1.5');
      for (const name of ['Speed', 'Playback']) {
        const select = animate.getByRole('combobox', { name });
        expect(
          await selectShortfall(select),
          `${name} is cut off`
        ).toBeLessThanOrEqual(0.5);
        const box = (await select.boundingBox())!;
        expect(box.x + box.width, `${name} spills`).toBeLessThanOrEqual(
          outer.x + outer.width + 0.5
        );
      }
    }
  );
}
