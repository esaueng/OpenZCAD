import type { Page } from '@playwright/test';
import {
  addAssemblyComponents,
  addAssemblyJoint,
  addPrimitiveFeature,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import {
  DEFAULT_APP_SETTINGS,
  axisAngleQuaternion,
  toUserId,
  transformPoint,
  type AssemblyFrame,
  type AssemblyPlacement,
  type BodyId,
  type ProjectDocument,
  type Vector3
} from '@openzcad/shared';
import { APP_SETTINGS_STORAGE_KEY } from '../../apps/web/src/lib/appSettings';
import {
  clickWorldPoint,
  createProject,
  expect,
  expectBodyCount,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * AS01/AS02/AS06 in a real browser: bodies become components from the
 * first-run card, a revolute joint takes a typed value as one undo step and
 * actually turns its part on screen, and Play animates it without saving.
 */
const PIVOT: AssemblyFrame = {
  origin: { x: 0, y: 0, z: 0 },
  zAxis: { x: 0, y: 0, z: 1 },
  xAxis: { x: 1, y: 0, z: 0 }
};

function blades(name: string, joined: boolean, screw = false): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  for (const bodyName of ['Blade A', 'Blade B']) {
    document = addPrimitiveFeature(document, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions: { width: 60, height: 4, depth: 12 }
    });
  }
  if (screw)
    document = addPrimitiveFeature(document, {
      name: 'Pivot screw',
      bodyName: 'Pivot screw',
      primitiveKind: 'cylinder',
      dimensions: { radius: 3, height: 10 }
    });
  if (!joined) return document;
  const [a, b] = document.bodyOrder as [BodyId, BodyId];
  document = addAssemblyComponents(document, {
    components: [
      { componentId: 'comp_a', name: 'Blade A', bodyId: a, grounded: true },
      { componentId: 'comp_b', name: 'Blade B', bodyId: b, grounded: false }
    ]
  });
  return addAssemblyJoint(document, {
    joint: {
      id: 'joint_pivot',
      name: 'Pivot',
      kind: 'revolute',
      parent: { componentId: 'comp_a', frame: PIVOT },
      child: { componentId: 'comp_b', frame: PIVOT },
      values: [0],
      limits: [{ min: 0, max: 35 }]
    }
  });
}

async function openDocument(page: Page, document: ProjectDocument) {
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
}

const assemble = (page: Page) =>
  page.getByRole('button', { name: 'Assemble', exact: true }).click();

const panel = (page: Page) =>
  page.getByRole('complementary', { name: 'Assembly' });

// Before an assembly exists Assemble's own viewport does not hold the
// pointer, and a click on a body fell through to Build's pick: a face was
// selected and its edit armed under the hood, so the handle stood ready the
// moment the workspace changed. A click there picks the whole part.
test(
  'a click on a part before an assembly exists picks the part, not a face to edit',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    let document = createProjectDocument('Part pick', toUserId('user_e2e'));
    document = addPrimitiveFeature(document, {
      name: 'Block',
      bodyName: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 20 }
    });
    await openDocument(page, document);
    const canvas = page.locator('.viewer-host canvas');
    const picked = (name: string) =>
      canvas.evaluate(
        (element, key) => (element as HTMLElement).dataset[key] ?? null,
        name
      );
    const clickPart = async () => {
      const box = (await canvas.boundingBox())!;
      const [at] = await canvas.evaluate(
        (element) =>
          new Promise<{ x: number; y: number }[]>((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-project-points', {
                detail: {
                  points: [[20, 15, 20]],
                  resolve: (state: { points: { x: number; y: number }[] }) =>
                    resolve(state.points)
                }
              })
            );
          })
      );
      expect(at!.x).toBeGreaterThan(box.x);
      await page.mouse.click(at!.x, at!.y);
    };

    // Build, for contrast: the same click picks a face.
    await clickPart();
    await expect.poll(() => picked('e2eSelectedFace')).not.toBeNull();
    await page.keyboard.press('Escape');
    await expect.poll(() => picked('e2eSelectedFace')).toBeNull();

    await assemble(page);
    await expect(page.getByText('Start an assembly')).toBeVisible({
      timeout: 30_000
    });
    await clickPart();
    await expect.poll(() => picked('e2eSelectedBodies')).not.toBeNull();
    expect(await picked('e2eSelectedFace')).toBeNull();
    await expect(page.locator('.selection-callout')).not.toContainText(
      /face|edge/i
    );
    // Nothing was armed behind the workspace: Build opens on the part with
    // no face's handle or value chip waiting.
    await page.getByRole('button', { name: 'Build', exact: true }).click();
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(await picked('e2eSelectedFace')).toBeNull();
    expect(await picked('e2eHandleX')).toBeNull();
    await expect(page.locator('.selection-readout')).not.toContainText(
      /face|edge/i
    );
  }
);

test(
  'groups rigid copies and retains a missing assembly part in the BOM and CSV',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    let document = blades('Missing assembly part', true);
    const missingId = document.bodyOrder[1]!;
    document.bodyOrder = document.bodyOrder.filter((id) => id !== missingId);
    document.assembly!.joints = [];
    const copied = transformBody(document, {
      name: 'Copy blade',
      targetBodyId: document.bodyOrder[0]!,
      translation: { x: 80, y: 0, z: 0 },
      copy: true
    });
    document = addAssemblyComponents(copied.document, {
      components: [
        {
          componentId: 'comp_copy',
          name: 'Blade copy',
          bodyId: copied.bodyId,
          grounded: false
        }
      ]
    });
    await openDocument(page, document);
    await assemble(page);
    const bom = panel(page).getByRole('region', { name: 'Bill of materials' });
    await expect(bom.getByRole('listitem')).toHaveText([
      '1Blade A×2',
      '2Blade BMissing×1'
    ]);
    const pending = page.waitForEvent('download');
    await bom
      .getByRole('button', { name: 'Download bill of materials as CSV' })
      .click();
    const download = await pending;
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).toString('utf8')).toContain(
      `2,1,Blade B,Blade B,${missingId},missing`
    );
  }
);

for (const width of [1440, 390]) {
  test(
    `scissors opens with back-and-forth pivot motion at ${width}px`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await page.setViewportSize({ width, height: 900 });
      await stubApi(page);
      await page.route('**/api/session', (route) =>
        route.fulfill({ status: 401, json: { error: 'Not signed in' } })
      );
      await page.goto('/');
      const sample = page.getByRole('button', { name: /^Open demo: Scissors/ });
      const angle = panel(page).getByRole('textbox', {
        name: 'Angle',
        exact: true
      });
      const backToProjects = () =>
        page
          .getByRole('banner')
          .getByRole('button', { name: /^OpenZCAD/ })
          .click();
      const ready = async (value: string) => {
        // Cold tool/worker loading has its own startup allowance; the mode
        // and visible controls below still use the normal UI assertions.
        await expect(
          page.getByRole('group', { name: 'Workspace mode' })
        ).toBeVisible({ timeout: 30_000 });
        await expect(
          page.getByRole('button', { name: 'Assemble', exact: true })
        ).toHaveAttribute('aria-pressed', 'true');
        // Whole in the sidebar, and in a phone's half-height sheet.
        await expect(angle).toBeInViewport({ ratio: 1 });
        const pause = panel(page).getByRole('button', {
          name: 'Pause',
          exact: true
        });
        await expect(pause).toBeInViewport({ ratio: 1 });
        await expect(
          panel(page).getByRole('combobox', { name: 'Playback' })
        ).toHaveValue('ping-pong');
        const shown = new Set<string>();
        await expect
          .poll(async () => {
            shown.add(await angle.inputValue());
            return shown.size;
          })
          .toBeGreaterThan(2);
        // The demonstration is finite (three cycles, about 9 s): it pauses
        // itself on the saved pose instead of redrawing forever.
        await expect(
          panel(page).getByRole('button', { name: 'Play', exact: true })
        ).toBeInViewport({ timeout: 20_000 });
        await expect(pause).toHaveCount(0);
        await expect(angle).toHaveValue(value);
        await expectBodyCount(page, 3);
      };

      await sample.click();
      await ready('30');
      await angle.fill('45');
      await angle.press('Enter');
      await angle.blur();
      await expect(
        panel(page).getByRole('region', { name: 'Joints' })
      ).toContainText('45.0°');
      await panel(page)
        .getByRole('combobox', { name: 'Playback' })
        .selectOption('once');

      // An edited local copy still opens in the sample's workspace, even
      // after the user changed modes and collapsed its pivot controls.
      await panel(page)
        .getByRole('button', { name: /^Pivot / })
        .click();
      await expect(angle).toHaveCount(0);
      await page.getByRole('button', { name: 'Build', exact: true }).click();
      await backToProjects();
      await sample.click();
      await ready('45');
      await page.reload();
      await ready('45');

      await page.getByRole('button', { name: 'Build', exact: true }).click();
      await backToProjects();
      const reset = page.getByRole('button', {
        name: 'Reset Scissors to the original'
      });
      await sample.hover();
      await reset.click();
      await page
        .getByRole('alertdialog', { name: 'Reset the Scissors sample?' })
        .getByRole('button', { name: 'Reset sample' })
        .click();
      await expect(
        page
          .locator('.toast')
          .getByText('Reset Scissors. It opens as the original.')
      ).toBeVisible();
      await sample.click();
      await ready('30');
    }
  );
}

for (const source of ['setting', 'OS'] as const) {
  test(
    `Reduce motion (${source}) leaves the scissors paused with manual Play available`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      if (source === 'OS') await page.emulateMedia({ reducedMotion: 'reduce' });
      await stubApi(page);
      await page.route('**/api/session', (route) =>
        route.fulfill({ status: 401, json: { error: 'Not signed in' } })
      );
      if (source === 'setting')
        await page.addInitScript(
          ({ key, defaults }) => {
            localStorage.setItem(
              key,
              JSON.stringify({
                settings: {
                  ...defaults,
                  appearance: { ...defaults.appearance, reducedMotion: true }
                },
                syncedRevision: null
              })
            );
          },
          { key: APP_SETTINGS_STORAGE_KEY, defaults: DEFAULT_APP_SETTINGS }
        );
      await page.goto('/');
      await page.getByRole('button', { name: /^Open demo: Scissors/ }).click();
      await expect(
        page.getByRole('group', { name: 'Workspace mode' })
      ).toBeVisible({ timeout: 30_000 });
      const angle = panel(page).getByRole('textbox', {
        name: 'Angle',
        exact: true
      });
      await expect(angle).toHaveValue('30');
      await panel(page)
        .getByRole('button', { name: 'Play', exact: true })
        .click();
      await panel(page)
        .getByRole('button', { name: 'Pause', exact: true })
        .click();
      await expect(angle).toHaveValue('30');
    }
  );
}

test(
  'turns bodies into parts from the first run in the sidebar (AS01)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await openDocument(page, blades('Assembly first run', false));
    await expect(
      page.getByRole('button', { name: 'Build', exact: true })
    ).toHaveAttribute('aria-pressed', 'true');
    await assemble(page);
    await panel(page).getByRole('button', { name: 'Add 2 parts' }).click();
    const parts = panel(page).getByRole('region', { name: 'Parts' });
    await expect(parts).toContainText('Blade A');
    await expect(parts).toContainText('Blade B');
    await expect(
      parts.getByRole('button', { name: 'Blade A is fixed' })
    ).toBeVisible();
  }
);

test(
  'adds a body that is not in the assembly yet and lists it in the BOM (regression, AS03)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await openDocument(page, blades('Assembly add body', true, true));
    await assemble(page);
    const parts = panel(page).getByRole('region', { name: 'Parts' });
    await expect(
      parts.getByRole('group', { name: 'Not in the assembly' })
    ).toContainText('Pivot screw');
    await parts.getByRole('button', { name: 'Add Pivot screw' }).click();
    await expect(
      parts.getByRole('group', { name: 'Not in the assembly' })
    ).toHaveCount(0);
    await expect(parts).toContainText('Pivot screw');
    await expect(parts).toContainText('Not joined');
    // AS03: the bill of materials lists the new part and exports as CSV.
    const bom = panel(page).getByRole('region', { name: 'Bill of materials' });
    await expect(bom.getByRole('listitem')).toHaveText([
      '1Blade A×1',
      '2Blade B×1',
      '3Pivot screw×1'
    ]);
    const pending = page.waitForEvent('download');
    await bom
      .getByRole('button', { name: 'Download bill of materials as CSV' })
      .click();
    const download = await pending;
    expect(download.suggestedFilename()).toBe('Assembly-add-body.bom.csv');
    const chunks: Buffer[] = [];
    for await (const chunk of await download.createReadStream())
      chunks.push(chunk as Buffer);
    const csv = Buffer.concat(chunks).toString('utf8').trim().split('\n');
    expect(csv[0]).toBe('item,quantity,part,instances,source_body,status');
    expect(csv.slice(1).every((line) => line.endsWith(',ready'))).toBe(true);
    expect(csv.slice(1).map((line) => line.split(',').slice(0, 4))).toEqual([
      ['1', '1', 'Blade A', 'Blade A'],
      ['2', '1', 'Blade B', 'Blade B'],
      ['3', '1', 'Pivot screw', 'Pivot screw']
    ]);
    // One undo takes the added part back out.
    await page.keyboard.press('ControlOrMeta+z');
    await expect(
      parts.getByRole('group', { name: 'Not in the assembly' })
    ).toContainText('Pivot screw');
  }
);

test(
  'sets, undoes and animates a revolute joint that really turns its part (AS02/AS06)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await openDocument(page, blades('Assembly joint', true));
    await assemble(page);
    const joints = panel(page).getByRole('region', { name: 'Joints' });
    await expect(joints).toContainText('Pivot');
    await expect(joints).toContainText('0.0°');
    await joints.getByText('Pivot', { exact: true }).click();

    const canvas = page.locator('canvas').first();
    const before = await canvas.screenshot();

    const angle = page.getByRole('textbox', { name: 'Angle', exact: true });
    await angle.fill('30');
    await angle.press('Enter');
    await expect(joints).toContainText('30.0°');
    await expect
      .poll(async () => Buffer.compare(await canvas.screenshot(), before) !== 0)
      .toBe(true);

    // Past the limit clamps; then one undo returns the typed value.
    await angle.fill('90');
    await angle.press('Enter');
    await expect(joints).toContainText('35.0°');
    // Undo is the app's, not the text field's: leave the field first.
    await angle.blur();
    await page.keyboard.press('ControlOrMeta+z');
    await expect(joints).toContainText('30.0°');

    // Play animates the joint without writing the document.
    await page.getByRole('button', { name: 'Play', exact: true }).click();
    const shown = new Set<string>();
    await expect
      .poll(async () => {
        shown.add((await joints.textContent()) ?? '');
        return shown.size;
      })
      .toBeGreaterThan(2);
    await page.getByRole('button', { name: 'Pause', exact: true }).click();
    await expect(joints).toContainText('30.0°');
  }
);

test('drags a part about its joint and soft-stops at the limit (AS02)', async ({
  page
}) => {
  test.setTimeout(120_000);
  // The camera fit, and so where Blade B lands on screen, follows the size.
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDocument(page, blades('Assembly drag', true));
  await assemble(page);
  const joints = panel(page).getByRole('region', { name: 'Joints' });
  await joints.getByText('Pivot', { exact: true }).click();
  const angle = page.getByRole('textbox', { name: 'Angle', exact: true });
  await angle.fill('25');
  await angle.press('Enter');
  await angle.blur();
  await expect(joints).toContainText('25.0°');

  // Grab Blade B's free end and swing it past the 35° limit.
  await page.mouse.move(930, 445);
  await page.mouse.down();
  await page.mouse.move(925, 420, { steps: 5 });
  await page.mouse.move(900, 330, { steps: 10 });
  await expect(page.getByText('35.0° · max')).toBeVisible();
  await page.mouse.up();
  await expect(joints).toContainText('35.0°');

  // The whole drag was one undo step.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(joints).toContainText('25.0°');
});

/** The device copy's assembly, read straight from IndexedDB. */
function storedAssembly(page: Page, name: string) {
  return page.evaluate(
    (projectName) =>
      new Promise<ProjectDocument['assembly']>((resolve, reject) => {
        const open = indexedDB.open('openzcad-v2');
        open.onerror = () => reject(new Error('Could not open storage.'));
        open.onsuccess = () => {
          const database = open.result;
          const all = database
            .transaction('projects', 'readonly')
            .objectStore('projects')
            .getAll();
          all.onerror = () => {
            database.close();
            reject(new Error('Could not read projects.'));
          };
          all.onsuccess = () => {
            database.close();
            const project = (all.result as ProjectDocument[]).find(
              (entry) => entry.name === projectName
            );
            resolve(project?.assembly);
          };
        };
      }),
    name
  );
}

async function storedJointValue(page: Page, name: string, jointId: string) {
  const assembly = await storedAssembly(page, name);
  return (
    assembly?.joints.find((joint) => joint.id === jointId)?.values[0] ?? null
  );
}

test(
  'adds and moves a shared-source instance, then reopens the assembly offline (AS01)',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const name = 'Shared source assembly';
    await openDocument(page, blades(name, true));
    await assemble(page);
    const sidebar = panel(page);
    const canvas = page.locator('.viewer-host canvas');
    const activate = (part: string) =>
      sidebar.getByRole('button', { name: `Activate ${part}`, exact: true });
    const placement = sidebar.getByRole('form', {
      name: 'Placement of Blade A 2'
    });

    await context.setOffline(true);
    try {
      await activate('Blade A').focus();
      await page.keyboard.press('Enter');
      await sidebar
        .getByRole('button', { name: 'Add another instance' })
        .click();
      await expect(activate('Blade A 2')).toHaveAttribute(
        'aria-pressed',
        'true'
      );
      await expect(activate('Blade A 2')).toBeFocused();
      await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '3');

      // The active part's row offers nothing to activate: over "Not joined"
      // the word read "Not Active". Another part's row still does.
      const xField = placement.getByRole('spinbutton', { name: 'X' });
      await xField.focus();
      const offered = async (part: string) => {
        const row = activate(part).locator('..');
        await row.hover({ position: { x: 20, y: 10 } });
        // Once its fade is over: at the start of it either answer reads 0.
        return row.evaluate(async (element) => {
          await new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(done))
          );
          await Promise.all(
            element
              .getAnimations({ subtree: true })
              .map((each) => each.finished)
          );
          return getComputedStyle(
            element.querySelector('.assembly-row-text-action')!
          ).opacity;
        });
      };
      expect(await offered('Blade A 2')).toBe('0');
      expect(await offered('Blade A')).toBe('1');

      await xField.fill('45');
      const before = await canvas.screenshot();
      await xField.press('Enter');
      await expect(xField).toBeFocused();
      await expect
        .poll(async () => (await canvas.screenshot()).equals(before))
        .toBe(false);

      await expect
        .poll(async () => {
          const parts = (await storedAssembly(page, name))?.components ?? [];
          return parts
            .filter(
              (part) => part.name === 'Blade A' || part.name === 'Blade A 2'
            )
            .map((part) => [part.grounded, part.placement.translation.x]);
        })
        .toEqual([
          [true, 0],
          [false, 45]
        ]);

      await page.getByTitle('Back to projects', { exact: true }).click();
      await page.locator('.start-tile-open', { hasText: name }).click();
      await expectBodyCount(page, 2);
      await assemble(page);
      await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '3');
      await activate('Blade A 2').click();
      await expect(
        placement.getByRole('spinbutton', { name: 'X' })
      ).toHaveValue('45');
      await expect(
        sidebar.getByRole('button', { name: 'Blade A is fixed' })
      ).toHaveAttribute('aria-pressed', 'true');
    } finally {
      await context.setOffline(false);
    }
  }
);

// AS01/AS02 offline save and reopen: a drag made with the network down is a
// saved transform on the device, and the reopened project shows that pose
// with the drag still one undo step.
test(
  'a part dragged offline reopens at the dragged pose and undoes as one step (AS01/AS02)',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    const name = 'Assembly offline drag';
    await openDocument(page, blades(name, true));
    await assemble(page);
    const joints = panel(page).getByRole('region', { name: 'Joints' });
    await joints.getByText('Pivot', { exact: true }).click();
    const angle = page.getByRole('textbox', { name: 'Angle', exact: true });
    await angle.fill('25');
    await angle.press('Enter');
    await angle.blur();
    await expect(joints).toContainText('25.0°');
    await expect
      .poll(() => storedJointValue(page, name, 'joint_pivot'))
      .toBe(25);

    await context.setOffline(true);
    try {
      expect(await page.evaluate(() => navigator.onLine)).toBe(false);
      await page.mouse.move(930, 445);
      await page.mouse.down();
      await page.mouse.move(925, 420, { steps: 5 });
      await page.mouse.move(900, 330, { steps: 10 });
      await expect(page.getByText('35.0° · max')).toBeVisible();
      await page.mouse.up();
      await expect(joints).toContainText('35.0°');
      // Saved on the device while still offline.
      await expect
        .poll(() => storedJointValue(page, name, 'joint_pivot'))
        .toBe(35);
    } finally {
      // Static preview has no offline app-shell cache: reconnect for the
      // reload itself. The edit and its device save happened offline.
      await context.setOffline(false);
    }

    await page.reload();
    await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
      'data-e2e-rendered-bodies',
      '2',
      { timeout: 30_000 }
    );
    await assemble(page);
    await expect(joints).toContainText('35.0°');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(joints).toContainText('25.0°');
  }
);

test(
  'sets up a lift-out motion from the sidebar and plays it back and forth (AS02/AS06)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const loose = blades('Assembly motion setup', false);
    const [a, b] = loose.bodyOrder as [BodyId, BodyId];
    await openDocument(
      page,
      addAssemblyComponents(loose, {
        components: [
          { componentId: 'comp_a', name: 'Blade A', bodyId: a, grounded: true },
          { componentId: 'comp_b', name: 'Blade B', bodyId: b, grounded: false }
        ]
      })
    );
    await assemble(page);
    const joints = panel(page).getByRole('region', { name: 'Joints' });
    const canvas = page.locator('canvas').first();
    const before = await canvas.screenshot();
    await joints.getByRole('button', { name: 'Make it move' }).click();

    const setup = panel(page).getByRole('region', { name: 'Make it move' });
    await expect(
      setup.getByRole('combobox', { name: 'Part that stays put' })
    ).toHaveValue('comp_a');
    await expect(
      setup.getByRole('combobox', { name: 'Part that moves' })
    ).toHaveValue('comp_b');
    await expect(setup.getByRole('combobox', { name: 'Playback' })).toHaveValue(
      'ping-pong'
    );
    // The preview moves the part on screen before anything is saved.
    await expect
      .poll(async () => Buffer.compare(await canvas.screenshot(), before) !== 0)
      .toBe(true);
    const to = setup.getByRole('textbox', { name: 'Slide to' });
    await to.fill('30');
    await to.press('Enter');
    await setup.getByRole('button', { name: 'Create and play' }).click();

    await expect(setup).toHaveCount(0);
    await expect(joints).toContainText('Blade B slide');
    const shown = new Set<string>();
    await expect
      .poll(async () => {
        shown.add((await joints.textContent()) ?? '');
        return shown.size;
      })
      .toBeGreaterThan(2);
    await joints
      .getByRole('button', { name: 'Pause Blade B slide', exact: true })
      .click();
    await expect(joints).toContainText('0.0 mm');
    // Playback saved nothing: one undo removes the motion it set up.
    await page.keyboard.press('ControlOrMeta+z');
    await expect(joints).not.toContainText('Blade B slide');
  }
);

// Make it move's first step stood on over the joint card it opened.
test('a card opened from another takes the place of its first step', async ({
  page
}) => {
  let loose = createProjectDocument('Card steps', toUserId('user_e2e'));
  for (const bodyName of ['Base', 'Slider'])
    loose = addPrimitiveFeature(loose, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions: { width: 40, height: 10, depth: 20 }
    });
  const [a, b] = loose.bodyOrder as [BodyId, BodyId];
  await openDocument(
    page,
    addAssemblyComponents(loose, {
      components: [
        { componentId: 'comp_a', name: 'Base', bodyId: a, grounded: true },
        { componentId: 'comp_b', name: 'Slider', bodyId: b, grounded: false }
      ]
    })
  );
  await assemble(page);
  const line = page.locator('.workspace-toast-body');
  await panel(page)
    .getByRole('region', { name: 'Joints' })
    .getByRole('button', { name: 'Make it move' })
    .click();
  await expect(line).toContainText('Make it move · choose what moves and how.');
  await panel(page).getByRole('button', { name: 'Pick on the model' }).click();
  await expect(line).not.toContainText('Make it move ·', { timeout: 2_000 });
});

// Review I55/I56: a slide's values are model coordinates, so an inch
// project's "5" is 5 in — the card and the joint row said "mm". And once
// every part is fixed or already moving, the header's Motion opened a card
// already in an error; it now says why instead.
test(
  'sets up motion in an inch project in inches, then says Motion has nothing left to move',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const moving = 'Upper blade and thumb loop';
    let loose = createProjectDocument(
      'Inch motion setup',
      toUserId('user_e2e'),
      'inch'
    );
    for (const bodyName of ['Base', 'Slider'])
      loose = addPrimitiveFeature(loose, {
        name: bodyName,
        bodyName,
        primitiveKind: 'box',
        dimensions: { width: 4, height: 1, depth: 2 }
      });
    const [a, b] = loose.bodyOrder as [BodyId, BodyId];
    await openDocument(
      page,
      addAssemblyComponents(loose, {
        components: [
          { componentId: 'comp_a', name: 'Base', bodyId: a, grounded: true },
          { componentId: 'comp_b', name: moving, bodyId: b, grounded: false }
        ]
      })
    );
    await assemble(page);
    const joints = panel(page).getByRole('region', { name: 'Joints' });
    await joints.getByRole('button', { name: 'Make it move' }).click();
    const setup = panel(page).getByRole('region', { name: 'Make it move' });
    // Sized in inches: the 1 in tall base, or 2 in before its size is
    // read — never 5 or 50, the millimetre defaults read as inches.
    const slideTo = Number(
      await setup.getByRole('textbox', { name: 'Slide to' }).inputValue()
    );
    expect(slideTo).toBeGreaterThan(0);
    expect(slideTo).toBeLessThanOrEqual(2);
    await expect(setup.locator('.assembly-unit')).toHaveText('in');
    await setup.getByRole('button', { name: 'Create and play' }).click();
    await expect(setup).toHaveCount(0);
    await joints
      .getByRole('button', { name: `Pause ${moving} slide`, exact: true })
      .click();
    // The joint is named after the part: in the part's own row it gives way,
    // where it left the part as "Upper bla…".
    const named = panel(page)
      .getByRole('region', { name: 'Parts' })
      .locator('.assembly-row-name', { hasText: moving });
    expect(
      await named.evaluate((name) => name.scrollWidth <= name.clientWidth)
    ).toBe(true);
    await expect(joints).toContainText(/\d\.\d\d in/);
    await expect(joints).not.toContainText(' mm');

    // Every part is fixed or already moves on a joint: there is nothing to
    // set up, so nothing offers to.
    await expect(
      panel(page).getByRole('button', { name: 'Make it move', exact: true })
    ).toHaveCount(0);
  }
);

// #2374: with both ends of a joint fixed, the header's "1 can’t move"
// warning pushed the Joint button about 28 px past the 304px sidebar's right
// edge, its label cut and part of it unclickable. The header is one row at
// every width that draws the panel: the title, the warning, Joint whole, and
// on a phone, where the panel is a sheet, the sheet's close after it.
for (const [width, height] of [
  [1440, 900],
  [1280, 800],
  [820, 1180],
  [390, 844],
  [360, 640]
] as const) {
  test(
    `keeps the Joint button whole inside the panel while a joint can’t move at ${width}px (#2374)`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await page.setViewportSize({ width, height });
      const blocked = blades('Blocked joint header', true);
      blocked.assembly!.components = blocked.assembly!.components.map(
        (component) => ({ ...component, grounded: true })
      );
      blocked.assembly!.joints = blocked.assembly!.joints.map((joint) => ({
        ...joint,
        kind: 'planar',
        values: [0, 0, 0],
        limits: [null, null, null]
      }));
      await openDocument(page, blocked);
      await assemble(page);
      const sidebar = panel(page);
      await expect(
        sidebar.getByRole('status', { name: /^Assembly status: 1 can’t move/ })
      ).toBeVisible({ timeout: 30_000 });
      const header = sidebar.locator('.assembly-panel-header');
      const joint = header.getByRole('button', { name: 'Joint', exact: true });
      await expect(joint).toBeEnabled();
      const outer = (await sidebar.boundingBox())!;
      const box = (await joint.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(outer.x);
      expect(box.x + box.width).toBeLessThanOrEqual(outer.x + outer.width);
      expect(box.y).toBeGreaterThanOrEqual(outer.y);
      expect(box.y + box.height).toBeLessThanOrEqual(outer.y + outer.height);
      // Its label stays on one line, beside the title rather than under it.
      expect(box.height).toBeLessThan(32);
      const title = (await header
        .getByRole('heading', { name: 'Assembly' })
        .boundingBox())!;
      expect(
        Math.abs(box.y + box.height / 2 - (title.y + title.height / 2))
      ).toBeLessThan(2);
      // The whole Joint button takes the pointer: its far edge is the
      // button, not the stage beneath a clipped sidebar.
      const hit = await page.evaluate(
        ([x, y]) =>
          document.elementFromPoint(x!, y!)?.closest('button')?.textContent,
        [box.x + box.width - 2, box.y + box.height / 2]
      );
      expect(hit?.trim()).toBe('Joint');

      const close = header.getByRole('button', {
        name: 'Close Assembly panel'
      });
      if (width > 520) {
        await expect(close).toHaveCount(0);
        return;
      }
      const end = (await close.boundingBox())!;
      expect(end.width).toBeGreaterThanOrEqual(44);
      expect(end.height).toBeGreaterThanOrEqual(44);
      expect(end.x).toBeGreaterThanOrEqual(box.x + box.width);
      expect(end.x + end.width).toBeLessThanOrEqual(outer.x + outer.width);
      await close.click();
      await expect(sidebar).toBeHidden();
    }
  );
}

// View and Tweak drew every part where it was modelled, so an assembly
// jumped apart on the way to them and back on the way to Assemble.
test('View and Tweak show the pose Assemble shows', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const document = blades('Saved pose', true);
  const assembly = document.assembly!;
  await openDocument(page, {
    ...document,
    assembly: {
      ...assembly,
      joints: assembly.joints.map((joint) => ({ ...joint, values: [30] }))
    }
  });
  const parts = async () => {
    await waitForStillViewport(page);
    return page.locator('.viewer-host canvas').evaluate(
      (element) =>
        new Promise<number[]>((resolve) => {
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-bodies-in-view', {
              detail: {
                resolve: ({
                  screen
                }: {
                  screen: Record<'left' | 'top' | 'right' | 'bottom', number>;
                }) =>
                  resolve([
                    screen.left,
                    screen.top,
                    screen.right,
                    screen.bottom
                  ])
              }
            })
          );
        })
    );
  };
  const furthest = (a: number[], b: number[]) =>
    Math.max(...a.map((value, index) => Math.abs(value - b[index]!)));
  const mode = (name: string) =>
    page.getByRole('button', { name, exact: true }).click();

  const modelled = await parts();
  await assemble(page);
  await expect(panel(page)).toContainText('30.0°');
  const assembled = await parts();
  expect(furthest(assembled, modelled)).toBeGreaterThan(20);
  for (const name of ['View', 'Tweak']) {
    await mode(name);
    expect(furthest(await parts(), assembled), name).toBeLessThan(1);
  }
  // Build edits each part where it is modelled.
  await mode('Build');
  expect(furthest(await parts(), modelled)).toBeLessThan(1);
});

/**
 * A block, and one arm used twice, each turned and moved well away from where
 * it was modelled. The poses tilt the arm's top face, so a point and a normal
 * read in the wrong space cannot pass for the right ones.
 */
const ARM_POSES: Record<'arm' | 'copy', AssemblyPlacement> = {
  arm: {
    translation: { x: 45, y: 25, z: 30 },
    rotation: axisAngleQuaternion({ x: 1, y: 0, z: 0 }, (35 * Math.PI) / 180)
  },
  copy: {
    translation: { x: -45, y: -30, z: 40 },
    rotation: axisAngleQuaternion({ x: 0, y: 1, z: 0 }, (30 * Math.PI) / 180)
  }
};

function posedArms(name: string, armDepth = 8): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  for (const [bodyName, dimensions] of [
    ['Block', { width: 30, height: 30, depth: 10 }],
    ['Arm', { width: 40, height: 24, depth: armDepth }]
  ] as const)
    document = addPrimitiveFeature(document, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions
    });
  const [block, arm] = document.bodyOrder as [BodyId, BodyId];
  return addAssemblyComponents(document, {
    components: [
      { componentId: 'block', name: 'Block', bodyId: block, grounded: true },
      ...(['arm', 'copy'] as const).map((componentId) => ({
        componentId,
        name: componentId === 'arm' ? 'Arm 1' : 'Arm 2',
        bodyId: arm,
        grounded: true,
        placement: ARM_POSES[componentId]
      }))
    ]
  });
}

// Picks and Normal to face read View's posed parts; Build edits them as
// modelled. A point taken off the posed part stood the arrow, a new hole and
// a PMI leader off it, and Space looked at where the part was modelled.
test.describe('a face picked where the assembly stands', () => {
  // Off the middle of the arm's top face, as the arm was modelled.
  const PICKED = { x: 29, y: 6, z: 8 };
  const viewerData = (page: Page) =>
    page
      .locator('.viewer-host canvas')
      .evaluate((element) => ({ ...(element as HTMLElement).dataset }));
  const onScreen = (page: Page, points: readonly Vector3[]) =>
    page.locator('.viewer-host canvas').evaluate(
      (element, at) =>
        new Promise<{ x: number; y: number }[]>((resolve) => {
          element.dispatchEvent(
            new CustomEvent('openzcad:e2e-project-points', {
              detail: {
                points: at,
                resolve: (state: { points: { x: number; y: number }[] }) =>
                  resolve(state.points)
              }
            })
          );
        }),
      points.map(({ x, y, z }) => [x, y, z])
    );

  for (const part of ['arm', 'copy'] as const) {
    test(`is looked at there, and armed on the ${part === 'arm' ? 'part' : "part's second copy"} as modelled in Build`, async ({
      page
    }) => {
      const { rotation: q, translation: t } = ARM_POSES[part];
      const placed = (point: Vector3) => transformPoint({ q, t }, point);
      await page.setViewportSize({ width: 1440, height: 900 });
      await openDocument(page, posedArms('Posed pick'));
      await page.getByRole('button', { name: 'View', exact: true }).click();
      await page.keyboard.press('f');
      await waitForStillViewport(page);
      const at = placed(PICKED);
      await clickWorldPoint(page, [at.x, at.y, at.z]);
      // The occurrence under the pointer is the one that lights up.
      const shown = expect.poll(
        async () => (await viewerData(page)).e2eSelectedBodies ?? ''
      );
      if (part === 'arm') await shown.toMatch(/^body_/);
      else await shown.toMatch(/^assembly-instance:copy:/);

      await page.keyboard.press('Space');
      await waitForStillViewport(page);
      // Head-on: the face's own normal runs straight at the eye.
      const [middle, above] = await onScreen(page, [
        placed({ x: 20, y: 12, z: 8 }),
        placed({ x: 20, y: 12, z: 18 })
      ]);
      expect(
        Math.hypot(above!.x - middle!.x, above!.y - middle!.y)
      ).toBeLessThan(3);

      await page.getByRole('button', { name: 'Build', exact: true }).click();
      await expect
        .poll(async () => {
          const data = await viewerData(page);
          return ['X', 'Y', 'Z'].map(
            (axis) =>
              Math.round(Number(data[`e2eChipAnchorWorld${axis}`]) * 100) / 100
          );
        })
        .toEqual([PICKED.x, PICKED.y, PICKED.z]);
    });
  }

  // Everything after the first click lit the arm's first occurrence: a second
  // face, another part added, even a menu that selects nothing.
  test('stays lit on the copy picked as more is picked, and no longer', async ({
    page
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    // Deep enough for its side to be clicked clear of the edges.
    const document = posedArms('Picked copy', 20);
    const [block, arm] = document.bodyOrder;
    await openDocument(page, document);
    await page.getByRole('button', { name: 'View', exact: true }).click();
    await page.keyboard.press('f');
    await waitForStillViewport(page);
    const { rotation: q, translation: t } = ARM_POSES.copy;
    const onCopy = (point: Vector3) => transformPoint({ q, t }, point);
    const press = async (
      { x, y, z }: Vector3,
      options: Parameters<Page['mouse']['click']>[2] = {}
    ) => {
      const [at] = await onScreen(page, [{ x, y, z }]);
      await page.mouse.move(at!.x, at!.y);
      await page.mouse.click(at!.x, at!.y, options);
    };
    const lit = async () => {
      const data = await viewerData(page);
      return [data.e2eSelectedBodies, data.e2eFocusBody];
    };
    const copy = expect.stringMatching(/^assembly-instance:copy:/);

    await press(onCopy({ x: 29, y: 6, z: 20 }));
    await expect.poll(lit).toEqual([copy, undefined]);

    // The viewport's menu, opened over another part.
    const onBlock = { x: 24, y: 6, z: 10 };
    await press(onBlock, { button: 'right' });
    await expect(page.getByRole('menu')).toBeVisible();
    await page.waitForTimeout(200);
    expect(await lit()).toEqual([copy, undefined]);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);

    // Shift: a second face of the copy, then another part beside it.
    await page.keyboard.down('Shift');
    await press(onCopy({ x: 29, y: 0, z: 10 }));
    await expect.poll(lit).toEqual([copy, copy]);
    await press(onBlock);
    await page.keyboard.up('Shift');
    await expect
      .poll(async () => (await lit())[0]?.split(',').sort())
      .toEqual([copy, block]);

    // Let go, and chosen by name: the part itself, not the copy clicked before.
    await page.keyboard.press('Escape');
    await expect.poll(lit).toEqual([undefined, undefined]);
    await page
      .getByRole('complementary', { name: 'Parts' })
      .getByRole('button', { name: 'Arm', exact: true })
      .click();
    await expect.poll(lit).toEqual([arm, undefined]);
  });
});
