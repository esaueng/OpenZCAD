import type { Page } from '@playwright/test';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addPrimitiveFeature,
  createProjectDocument,
  setAssemblyStudy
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
 * The timeline's Add track menu in a real browser, at desktop and
 * portrait-tablet sizes (#2156). It opened above the button inside the
 * track grid, which scrolls, so the grid clipped it: the joint was in the
 * DOM, the toolbar took the click at its place, and no track was added.
 */
const PIVOT: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

/** A grounded base, an arm turning on it, and an animation of nothing yet. */
function untrackedHinge(): ProjectDocument {
  let document = createProjectDocument('Add track', toUserId('user_e2e'));
  for (const bodyName of ['Base', 'Arm'])
    document = addPrimitiveFeature(document, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions: { width: 40, height: 4, depth: 12 }
    });
  const [base, arm] = document.bodyOrder as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'comp_base', name: 'Base', bodyId: base, grounded: true },
      { componentId: 'comp_arm', name: 'Arm', bodyId: arm, grounded: false }
    ]
  });
  document = addAssemblyJoint(document, {
    joint: {
      id: 'joint_hinge',
      name: 'Hinge',
      kind: 'revolute',
      parent: { componentId: 'comp_base', frame: PIVOT },
      child: { componentId: 'comp_arm', frame: PIVOT },
      values: [0],
      limits: [{ min: 0, max: 90 }]
    }
  });
  return setAssemblyStudy(document, {
    study: {
      id: 'study_swing',
      name: 'Swing',
      durationS: 2,
      playback: 'once',
      tracks: []
    }
  });
}

async function openTimeline(page: Page, document: ProjectDocument) {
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
  await page
    .getByRole('list', { name: 'Animations' })
    .getByRole('button', { name: /^Swing/ })
    .click();
  const timeline = page.getByRole('region', { name: 'Animation Swing' });
  await expect(timeline).toBeVisible();
  return timeline;
}

const VIEWPORTS = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'portrait tablet', width: 820, height: 1180 }
];

for (const viewport of VIEWPORTS) {
  test(
    `Add track's joint is clickable at ${viewport.name} size (#2156)`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await page.setViewportSize(viewport);
      const timeline = await openTimeline(page, untrackedHinge());
      const tracks = timeline.getByRole('group', { name: /^Track / });
      await expect(tracks).toHaveCount(0);
      const add = timeline.getByRole('button', { name: 'Add track' });
      const menu = page.getByRole('menu', { name: 'Joint motions' });
      // A press elsewhere dismisses it.
      await add.click();
      await expect(menu).toBeVisible();
      const ruler = timeline.getByTestId('motion-ruler');
      const rulerBox = (await ruler.boundingBox())!;
      await ruler.click({ position: { x: rulerBox.width - 8, y: 4 } });
      await expect(menu).toHaveCount(0);
      await expect(add).toHaveAttribute('aria-expanded', 'false');

      await add.click();
      await expect(add).toHaveAttribute('aria-expanded', 'true');
      // Wholly in the window, above the button it opened from.
      const menuBox = (await menu.boundingBox())!;
      const addBox = (await add.boundingBox())!;
      expect(menuBox.y).toBeGreaterThanOrEqual(0);
      expect(menuBox.y + menuBox.height).toBeLessThanOrEqual(addBox.y + 0.5);
      expect(menuBox.x + menuBox.width).toBeLessThanOrEqual(viewport.width);
      const option = menu.getByRole('menuitem', { name: /Hinge/ });
      // A real pointer click, not a dispatched one: it lands on whatever is
      // drawn at the option's centre, which is what the clipping broke
      // (the transport took it).
      await option.click({ trial: true, timeout: 10_000 });
      await option.click();
      await expect(
        timeline.getByRole('group', { name: 'Track Hinge' })
      ).toBeVisible();
      await expect(menu).toHaveCount(0);
    }
  );

  test(`Add track's menu works from the keyboard at ${viewport.name} size (#2156)`, async ({
    page
  }) => {
    test.setTimeout(120_000);
    await page.setViewportSize(viewport);
    const timeline = await openTimeline(page, untrackedHinge());
    const add = timeline.getByRole('button', { name: 'Add track' });
    const menu = page.getByRole('menu', { name: 'Joint motions' });
    await add.focus();
    await page.keyboard.press('Enter');
    // The menu takes focus, so the arrows reach its options at once, and
    // Escape returns focus to the button.
    await expect(menu).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(add).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(menu).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu.getByRole('menuitem', { name: /Hinge/ })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(
      timeline.getByRole('group', { name: 'Track Hinge' })
    ).toBeVisible();
  });
}

test('a value that shortens as it is kept leaves a click on Ease there', async ({
  page
}) => {
  const timeline = await openTimeline(page, untrackedHinge());
  await timeline.getByRole('button', { name: 'Add track' }).click();
  await page
    .getByRole('menu', { name: 'Joint motions' })
    .getByRole('menuitem', { name: /Hinge/ })
    .click();
  await timeline
    .getByRole('button', { name: /^Key at 0/ })
    .first()
    .click();
  const value = timeline.getByLabel('Key value');
  const ease = timeline.getByRole('button', { name: 'Ease' });
  const width = async () => (await value.boundingBox())!.width;
  for (const [typed, kept, eased] of [
    ['00000000001', '1', 'true'],
    ['30.00000000', '30', 'false']
  ] as const) {
    await value.fill(typed);
    const wide = await width();
    await ease.click();
    await expect(value).toHaveValue(kept);
    await expect(ease).toHaveAttribute('aria-pressed', eased);
    // Then it is as wide as what it says again.
    await expect.poll(width).toBeLessThan(wide - 20);
  }
});
