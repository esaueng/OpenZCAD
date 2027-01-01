import type { Locator, Page } from '@playwright/test';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addDatumPlane,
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
  createPrimitiveInPlace,
  createProject,
  expect,
  expectBodyCount,
  ghostPlanePoint,
  MODEL_ONLY,
  seedDismissedWorkspaceTour,
  stubApi,
  test,
  waitForStillViewport,
  waitForSurfacesToSettle
} from './openzcad-fixtures';

/**
 * What stands over what on a phone's stage: the plane chooser, the tool rail
 * and the view cube, a running command's bar and the cube, a new shape's
 * values and all of those, and the cube as it is painted against the cube as
 * it is tapped.
 */
const PHONES = [
  { width: 360, height: 640 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 844, height: 390 }
];

const SIDEWAYS = [
  { width: 568, height: 320 },
  { width: 667, height: 375 },
  { width: 740, height: 360 },
  { width: 932, height: 430 }
];

const cube = (page: Page) => page.locator('.orientation-cube');
const canvas = (page: Page) => page.locator('.viewer-host canvas');

async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

async function expectApart(one: Locator, other: Locator) {
  const [a, b] = [await boxOf(one), await boxOf(other)];
  const apart =
    a.x + a.width <= b.x ||
    b.x + b.width <= a.x ||
    a.y + a.height <= b.y ||
    b.y + b.height <= a.y;
  expect(apart, `${JSON.stringify(a)} over ${JSON.stringify(b)}`).toBe(true);
}

/** The shown buttons under `selector` whose centre press lands elsewhere. */
const taken = (page: Page, selector: string) =>
  page.evaluate(
    (buttons) =>
      [...document.querySelectorAll(buttons)].flatMap((button) => {
        if (!button.checkVisibility()) return [];
        const box = button.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.x + box.width / 2,
          box.y + box.height / 2
        );
        return hit && button.contains(hit)
          ? []
          : [button.getAttribute('aria-label') ?? button.className];
      }),
    selector
  );

/** The cube's shown facets whose centre press lands on something else. */
const facetsTaken = (page: Page) =>
  cube(page).evaluate((element) => {
    const facets = [
      ...element.querySelectorAll<SVGElement>('.cube-face, .cube-corner-hit')
    ].filter((facet) => facet.style.display !== 'none');
    if (facets.length === 0) return ['no facet is shown'];
    return facets.flatMap((facet) => {
      const box = facet.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.x + box.width / 2,
        box.y + box.height / 2
      );
      return hit && element.contains(hit)
        ? []
        : [facet.getAttribute('aria-label') ?? 'facet'];
    });
  });

/** The values on the shape being made. */
const values = (page: Page) =>
  page.locator('.viewer-host .handle-value-chip:visible');

const CHIPS = '.viewer-host .handle-value-chip:not([hidden])';

/** Sketch's plane chooser, open and at rest. */
async function choosePlane(page: Page) {
  await page.getByRole('button', { name: /^Sketch \(S\)/ }).tap();
  const chooser = page.locator('.sketch-plane-prompt');
  await expect(chooser).toBeVisible();
  await waitForSurfacesToSettle(page, ['.sketch-plane-prompt']);
  await waitForStillViewport(page);
  return chooser;
}

/**
 * Arms `tool` from the search bar, and waits for its first preview's view:
 * `bodies` drawn with it, and the camera at rest on them. On a busy machine
 * the values stand on the empty stage for longer than a still view takes to
 * prove, and move as the shape is framed.
 */
async function arm(page: Page, tool: string, bodies = 1) {
  const bar = page.getByRole('group', { name: `${tool} command` });
  await expect(async () => {
    await page.keyboard.press('ControlOrMeta+k');
    await page
      .getByRole('combobox', { name: 'Search commands' })
      .fill(tool, { timeout: 2_000 });
    await page
      .getByRole('option', { name: new RegExp(`^${tool}\\b`) })
      .first()
      .click({ timeout: 2_000 });
    await expect(bar).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await waitForSurfacesToSettle(page, [
    '.in-place-command',
    '.viewer-rail-stack'
  ]);
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    String(bodies),
    { timeout: 30_000 }
  );
  await waitForStillViewport(page);
}

/** Has New project open `document`. */
const createsProject = (page: Page, document: ProjectDocument) =>
  page.route('**/api/projects', (route) =>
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

/** How far the painted cube stands from its click targets, in CSS px. */
const paintedOff = (page: Page) =>
  canvas(page).evaluate((element) => {
    const [left, top] = ((element as HTMLElement).dataset.e2eCubeAt ?? '')
      .split(',')
      .map(Number);
    const stage = element.getBoundingClientRect();
    const box = document
      .querySelector('.orientation-cube')!
      .getBoundingClientRect();
    return Math.max(
      Math.abs(box.left - stage.left - left!),
      Math.abs(box.top - stage.top - top!)
    );
  });

for (const { width, height } of PHONES) {
  test.describe(`a phone at ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test.beforeEach(async ({ page }) => {
      test.setTimeout(120_000);
      await stubApi(page, { commandFoldClosed: true, panelLayout: MODEL_ONLY });
      await seedDismissedWorkspaceTour(page);
      await createProject(page, 'Phone overlaps');
    });

    test(
      'the plane chooser and the tool rail leave each other clear',
      width === 390 ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        const rail = page.locator('.workspace-column-float');
        const before = await boxOf(rail);
        const chooser = await choosePlane(page);
        await expectApart(chooser, rail);
        await expectApart(chooser, page.locator('.instrument-rail'));
        await expectApart(chooser, cube(page));
        expect(await facetsTaken(page)).toEqual([]);
        // The rail stays where it was, whole.
        expect(await boxOf(rail)).toEqual(before);
        expect(await taken(page, '.command-rail button')).toEqual([]);
        // And the chooser is all there: no word of a tile is cut short.
        expect(await taken(page, '.sketch-plane-prompt button')).toEqual([]);
        expect(
          await chooser
            .locator('.sketch-plane-name')
            .evaluateAll((names) =>
              names.filter((name) => name.scrollWidth > name.clientWidth)
            )
        ).toEqual([]);
        await chooser.getByRole('button', { name: 'Front (XZ)' }).tap();
        await expect(page.locator('.sketch-rail')).toBeVisible();
      }
    );

    test(
      'the view cube stays in view and in reach while Box is armed',
      width === 390 ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        await page.keyboard.press('b');
        const bar = page.getByRole('group', { name: 'Box command' });
        await expect(bar).toBeVisible();
        const clear = async () => {
          await waitForSurfacesToSettle(page, [
            '.in-place-command',
            '.viewer-rail-stack'
          ]);
          for (const other of [
            bar,
            page.locator('.workspace-column-float'),
            page.locator('.instrument-rail'),
            page.locator('.topbar')
          ])
            await expectApart(cube(page), other);
          expect(await facetsTaken(page)).toEqual([]);
          // Nor does it take the presses meant for the box's own values.
          for (const value of await values(page).all())
            await expectApart(cube(page), value);
        };
        await clear();
        await waitForStillViewport(page);
        expect(await paintedOff(page)).toBeLessThan(1);
        // Nor under what the last command said, which stands on the bar. It
        // is gone after eight seconds, so a slow machine tries again.
        await expect(async () => {
          await bar.getByRole('button', { name: /^Done/ }).tap();
          await expect(bar).toBeHidden();
          await page.keyboard.press('b');
          await expect(bar).toBeVisible();
          const said = page.locator('.workspace-toast:not(.hidden)');
          await expect(said).toContainText('Added box', { timeout: 2_000 });
          await clear();
          await expectApart(cube(page), said.locator('.workspace-toast-body'));
        }).toPass({ timeout: 60_000 });
        // A tap on it turns the view, and leaves the command running.
        const facing = () =>
          canvas(page).evaluate(
            (element) => (element as HTMLElement).dataset.e2eCameraQuaternion
          );
        const before = await facing();
        await cube(page).getByRole('button', { name: 'Front view' }).tap();
        await expect.poll(facing).not.toBe(before);
        await expect(bar).toBeVisible();
      }
    );
  });
}

// Held sideways, the chooser is one row: a card covered the cube and the
// planes it asks to be tapped.
for (const { width, height } of SIDEWAYS) {
  test.describe(`a phone on its side at ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test(
      'the planes and the view cube stand clear of the plane chooser',
      width === 667 ? { tag: '@ci-smoke' } : {},
      async ({ page }) => {
        test.setTimeout(120_000);
        await stubApi(page, {
          commandFoldClosed: true,
          panelLayout: MODEL_ONLY
        });
        await seedDismissedWorkspaceTour(page);
        // The least of them has no Box on its rail to wait for.
        await page.setViewportSize({ width: 844, height: 600 });
        await createProject(page, 'Phone on its side');
        await page.setViewportSize({ width, height });
        await waitForStillViewport(page);
        const chooser = await choosePlane(page);
        for (const other of [
          cube(page),
          page.locator('.workspace-column-float'),
          page.locator('.instrument-rail'),
          page.locator('.command-bar'),
          page.locator('.topbar')
        ])
          await expectApart(chooser, other);
        expect(await facetsTaken(page)).toEqual([]);
        expect(await taken(page, '.sketch-plane-prompt button')).toEqual([]);
        for (const button of await chooser.getByRole('button').all())
          expect((await boxOf(button)).height).toBeGreaterThanOrEqual(44);
        expect(
          await chooser
            .locator('.sketch-plane-name')
            .evaluateAll((names) =>
              names.filter((name) => name.scrollWidth > name.clientWidth)
            )
        ).toEqual([]);
        // Each plane shows somewhere it can be tapped, over the bar.
        for (const plane of ['XY', 'XZ', 'YZ'] as const)
          await ghostPlanePoint(page, plane);
        await chooser.getByRole('button', { name: 'Right (YZ)' }).tap();
        await expect(page.locator('.sketch-rail')).toBeVisible();
      }
    );
  });
}

// The least of them, and those with a browser's own bars up, have no height
// for both: the chooser ends beside the cube.
for (const { width, height } of [
  { width: 740, height: 360 },
  { width: 568, height: 320 },
  { width: 667, height: 331 },
  { width: 844, height: 342 }
]) {
  test.describe(`datum planes on a phone on its side at ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test('the datums keep to one line, clear of the view cube', async ({
      page
    }) => {
      test.setTimeout(120_000);
      let document = createProjectDocument('Datums', toUserId('user_e2e'));
      for (const [index, name] of [
        'Parting plane',
        'Upper bearing seat',
        'Lower bearing seat',
        'Mounting face',
        'Lid underside'
      ].entries())
        document = addDatumPlane(document, {
          name,
          definition: {
            kind: 'offset',
            source: { type: 'canonical', plane: 'XY', offset: 0 },
            offset: (index + 1) * 10
          }
        }).document;
      await stubApi(page, { commandFoldClosed: true, panelLayout: MODEL_ONLY });
      await seedDismissedWorkspaceTour(page);
      await createsProject(page, document);
      // The least of them has no Box on its rail to wait for.
      await page.setViewportSize({ width: 844, height: 600 });
      await createProject(page, document.name);
      await page.setViewportSize({ width, height });
      await waitForStillViewport(page);
      const chooser = await choosePlane(page);
      await expectApart(chooser, cube(page));
      expect(await facetsTaken(page)).toEqual([]);
      // That line and one more, with nothing over the rest of it.
      expect((await boxOf(chooser)).height).toBeLessThan(120);
      expect(
        await taken(page, '.sketch-plane-tile, .sketch-plane-dismiss')
      ).toEqual([]);
      await chooser
        .getByLabel('Sketch plane offset')
        .tap({ trial: true, timeout: 5_000 });
      // The last of them is a swipe away.
      const last = chooser.getByRole('button', {
        name: 'Sketch on Lid underside'
      });
      await expect(last).toBeEnabled();
      expect((await boxOf(last)).height).toBeGreaterThanOrEqual(44);
      await last.scrollIntoViewIfNeeded();
      await last.tap();
      await expect(page.locator('.sketch-rail')).toBeVisible();
    });
  });
}

// A tall shape is framed the stage's height, so its Height stood under the
// mode switch, and its radius over the cube.
for (const { width, height } of [
  { width: 360, height: 640 },
  { width: 375, height: 667 }
]) {
  test.describe(`a tall shape at ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    for (const guide of [false, true])
      for (const tool of ['Cylinder', 'Cone'])
        test(
          `${tool} keeps its values in reach${guide ? ' over the modeling guide' : ''}`,
          tool === 'Cylinder' && width === 360 ? { tag: '@ci-smoke' } : {},
          async ({ page }) => {
            test.setTimeout(120_000);
            await stubApi(page, {
              commandFoldClosed: true,
              panelLayout: MODEL_ONLY,
              workspaceTour: guide
            });
            if (!guide) await seedDismissedWorkspaceTour(page);
            await createProject(page, 'Tall shape');
            if (guide) await createPrimitiveInPlace(page, 'box');
            await arm(page, tool, guide ? 2 : 1);
            await expect(values(page)).toHaveCount(tool === 'Cone' ? 3 : 2);
            expect(await taken(page, CHIPS)).toEqual([]);
            for (const value of await values(page).all())
              for (const other of [
                cube(page),
                page.locator('.mode-switch'),
                page.locator('.workspace-column-float'),
                page.locator('.instrument-rail')
              ])
                await expectApart(value, other);
            // A value out of its own place is still the one it was.
            const top = values(page).filter({ hasText: 'Height' });
            await top.tap();
            await expect(page.locator('.numeric-keypad')).toBeVisible();
          }
        );
  });
}

// Nothing draws the model again for a message: held upright it lifts the
// cube up into the shape's Radius, sideways it stands on the value itself.
for (const { width, height } of [
  { width: 320, height: 568 },
  { width: 740, height: 360 }
]) {
  test.describe(`a message over a still model at ${width} × ${height}`, () => {
    test.use({ viewport: { width, height }, hasTouch: true, isMobile: true });

    test('the values step clear of it and the cube, and back', async ({
      page
    }) => {
      test.setTimeout(120_000);
      await stubApi(page, { commandFoldClosed: true, panelLayout: MODEL_ONLY });
      await seedDismissedWorkspaceTour(page);
      await createProject(page, 'Message');
      await arm(page, 'Cylinder');
      const radius = values(page).filter({ hasText: 'Radius' });
      const place = await boxOf(radius);
      const message = page.locator(
        '.workspace-toast:not(.hidden) .workspace-toast-pill'
      );
      await expect(message).toHaveCount(0);
      await page.keyboard.press('ControlOrMeta+s');
      await expect(message).toContainText('Made a save point.');
      await expect
        .poll(() => boxOf(radius), { timeout: 2_000 })
        .not.toEqual(place);
      for (const value of await values(page).all())
        for (const other of [message, cube(page)])
          await expectApart(value, other);
      await message.getByRole('button', { name: 'Dismiss' }).tap();
      await expect(message).toHaveCount(0);
      await expect.poll(() => boxOf(radius), { timeout: 2_000 }).toEqual(place);
    });
  });
}

test.describe('with the modeling guide up', () => {
  test.use({
    viewport: { width: 360, height: 640 },
    hasTouch: true,
    isMobile: true
  });

  test('the view cube stands on the guide, and the box keeps its values', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await stubApi(page, {
      workspaceTour: true,
      commandFoldClosed: true,
      panelLayout: MODEL_ONLY
    });
    await createProject(page, 'Guide under cube');
    await createPrimitiveInPlace(page, 'box');
    const guide = page.locator('.workspace-tour');
    await expect(guide).toBeVisible();
    await page.keyboard.press('b');
    await expect(
      page.getByRole('group', { name: 'Box command' })
    ).toBeVisible();
    await expect(guide).toHaveClass(/is-minimized/);
    const clear = async () => {
      await waitForSurfacesToSettle(page, [
        '.workspace-tour',
        '.viewer-rail-stack',
        '.in-place-command'
      ]);
      await waitForStillViewport(page);
      await expectApart(cube(page), guide);
      expect(await facetsTaken(page)).toEqual([]);
      expect(await taken(page, '.workspace-tour button')).toEqual([]);
      expect(await paintedOff(page)).toBeLessThan(1);
    };
    await clear();
    // Raised over the cube instead, the guide shrank the stage the model is
    // framed in, and stood over the width and pushed the height off it.
    await expect(values(page)).toHaveCount(3);
    expect(await taken(page, CHIPS)).toEqual([]);
    await page.getByRole('button', { name: 'Expand modeling guide' }).tap();
    await clear();
    // Opened, it leaves 120px of stage, and they still all show.
    expect(await taken(page, CHIPS)).toEqual([]);
  });
});

/** Two parts, a joint and an animation, which View shows a player for. */
function animated(): ProjectDocument {
  const at = (z: number): AssemblyFrame => ({
    origin: { x: 0, y: 0, z },
    zAxis: { x: 0, y: 0, z: 1 },
    xAxis: { x: 1, y: 0, z: 0 }
  });
  let document = createProjectDocument('Slide', toUserId('user_e2e'));
  for (const name of ['Plate', 'Carriage'])
    document = addPrimitiveFeature(document, {
      name,
      bodyName: name,
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 10 }
    });
  const [plate, carriage] = document.bodyOrder as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      {
        componentId: 'plate',
        name: 'Plate',
        bodyId: plate,
        grounded: true
      },
      {
        componentId: 'carriage',
        name: 'Carriage',
        bodyId: carriage,
        grounded: false
      }
    ]
  });
  document = addAssemblyJoint(document, {
    joint: {
      id: 'lift',
      name: 'Lift',
      kind: 'slider',
      parent: { componentId: 'plate', frame: at(10) },
      child: { componentId: 'carriage', frame: at(0) },
      values: [0],
      limits: [{ min: 0, max: 40 }]
    }
  });
  return setAssemblyStudy(document, {
    study: {
      id: 'study',
      name: 'Animation 1',
      durationS: 2,
      playback: 'ping-pong',
      tracks: [
        {
          jointId: 'lift',
          dof: 0,
          keys: [
            { t: 0, value: 0, easing: 'linear' },
            { t: 2, value: 40, easing: 'linear' }
          ]
        }
      ]
    }
  });
}

test.describe('leaving Assemble', () => {
  test.use({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true
  });

  // View's player loads as it is first shown, and lifts the cube by its being
  // there: no class or style of an ancestor changes, and the still view was
  // not drawn again. The cube stayed painted 66px under its click targets.
  // What hears of the lift is measured from the window's edges, so it has to
  // be set again once the window has another size.
  for (const grown of [false, true]) {
    test(
      `the view cube is painted where it stands${grown ? ', in a window that has grown' : ''}`,
      { tag: '@ci-smoke' },
      async ({ page }) => {
        test.setTimeout(120_000);
        const document = animated();
        await stubApi(page, { commandFoldClosed: true });
        await seedDismissedWorkspaceTour(page);
        await createsProject(page, document);
        // Held until the view has come to rest without it.
        let arrive = () => {};
        const held = new Promise<void>((resolve) => (arrive = resolve));
        await page.route('**/AssemblyPlayer-*.js', async (route) => {
          await held;
          await route.continue();
        });
        await createProject(page, document.name);
        await expectBodyCount(page, 2);
        await page.getByRole('button', { name: 'Assemble', exact: true }).tap();
        await expect(
          page.getByRole('complementary', { name: 'Assembly' })
        ).toBeVisible();
        await waitForStillViewport(page);
        await page.getByRole('button', { name: 'View', exact: true }).tap();
        await expect(cube(page)).toBeVisible();
        await waitForStillViewport(page);
        if (grown) {
          // As a browser's own bars slide away.
          await page.setViewportSize({ width: 390, height: 944 });
          await waitForStillViewport(page);
        }
        const rest = await boxOf(cube(page));
        expect(await paintedOff(page)).toBeLessThan(1);

        arrive();
        await expect(page.locator('.assembly-player')).toBeVisible();
        await expect
          .poll(async () => rest.y - (await boxOf(cube(page))).y)
          .toBeGreaterThan(40);
        await expect
          .poll(() => paintedOff(page), { timeout: 2_000 })
          .toBeLessThan(1);
        // It asked for the frames it needed, and no more.
        await waitForStillViewport(page);
      }
    );
  }
});
