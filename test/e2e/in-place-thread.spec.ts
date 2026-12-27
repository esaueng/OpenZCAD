import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  listFeaturesInOrder,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type BodyId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  test,
  expect,
  stubApi,
  MODEL_ONLY,
  clickWorldPoint,
  enterCommandValue,
  finishInPlaceCommand,
  modelPanel,
  revealModelPanel,
  setSelectionFilter,
  waitForStillViewport,
  pressTool
} from './openzcad-fixtures';

/**
 * U11: the Thread tool works as Helical sweep does. One pick in the model
 * (the cylinder, near the end the thread starts at), nothing the face
 * already says is asked for, and one arrow on the thread's free end that
 * stops it short of the face's far end. The first journey uses only picks
 * and drags; the advisory journey also checks Offset in Options.
 */

/**
 * A boss 12 tall, standing up +Z. The default M12 has no crest advisory;
 * radius 3 is an M6 that exercises the non-blocking printing note.
 */
function boss(radius = 6): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument('In-place thread', toUserId('user_e2e')),
    {
      name: 'Boss',
      primitiveKind: 'cylinder',
      dimensions: { radius, height: 12 }
    }
  );
}

/** The boss placed by an upstream Transform, which History text can move. */
function placedBoss(): ProjectDocument {
  const document = boss();
  return transformBody(document, {
    name: 'Place the boss',
    targetBodyId: document.bodyOrder.at(-1) as BodyId,
    translation: { x: 20, y: 0, z: 0 },
    rotationDeg: { x: 0, y: 0, z: 0 }
  }).document;
}

function bore(): ProjectDocument {
  let document = addPrimitiveFeature(
    createProjectDocument('Internal thread', toUserId('user_e2e')),
    {
      name: 'Stock',
      primitiveKind: 'cylinder',
      dimensions: { radius: 9, height: 8 }
    }
  );
  document = addPrimitiveFeature(document, {
    name: 'Tap drill',
    primitiveKind: 'cylinder',
    dimensions: { radius: 2.5, height: 12 }
  });
  return booleanBodies(document, {
    name: 'Bore',
    bodyName: 'Bored stock',
    operation: 'subtract',
    targetBodyIds: listFeaturesInOrder(document).flatMap((feature) =>
      feature.bodyId ? [feature.bodyId] : []
    )
  }).document;
}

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
  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toHaveAttribute('data-e2e-rendered-bodies', '1', {
    timeout: 30_000
  });
  await page.keyboard.press('f');
  await waitForStillViewport(page);
  return canvas;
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

async function storedThreads(page: Page) {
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
  const { document } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
    document: ProjectDocument;
  };
  return listFeaturesInOrder(document).flatMap((feature) =>
    feature.data.featureKind === 'thread' ? [feature.data] : []
  );
}

test(
  'Thread in place: pick the boss near its top, drag the end short, edit it back unchanged',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(300_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    const canvas = await openDocument(page, boss());
    const moreTools = page.getByRole('button', { name: /^More tools/ });
    if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
      await moreTools.click();
    }
    await pressTool(page, /^Thread\b/);
    const bar = page.getByRole('group', { name: 'Thread command' });
    await expect(bar).toBeVisible();
    await expect(page.locator('form.feature-form')).toHaveCount(0);
    await expect(bar).toContainText('near the end the thread starts at');

    // One pick: the boss's side, near its top. Its diameter, its length and
    // where the thread starts all come from that face.
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, [0, -6, 10]);
    await expect(bar.getByRole('status')).toContainText(
      'External thread · Ø12 mm nominal · 1.75 mm pitch'
    );
    await expect(bar).toContainText('Drag the arrow');
    const length = page.getByTestId('command-handle-length');
    await expect(length).toHaveText('Length 12 mm');
    // Options reads out what the pick decided.
    await bar.locator('summary').click();
    await expect(bar).toContainText('Sized from the Ø12 mm face');
    await expect(bar).toContainText('Threads the full 12 mm');
    await bar.locator('summary').click();
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 60_000
    });

    // Drag the arrow (at the bottom: the thread runs down from the top) up
    // the face to 4 above the bottom: 8 threaded.
    await waitForStillViewport(page);
    const grip = (await commandHandles(canvas)).length!;
    expect(grip.value).toBeCloseTo(12, 6);
    // Nothing over the model takes the press meant for it.
    expect(
      await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.tagName,
        grip
      )
    ).toBe('CANVAS');
    await page.mouse.move(grip.x, grip.y);
    await page.mouse.down();
    for (let step = 1; step <= 8; step += 1) {
      const at = await projected(canvas, [0, -6, (4 * step) / 8]);
      await page.mouse.move(at.x, at.y, { steps: 2 });
    }
    await page.mouse.up();
    await expect
      .poll(async () => (await commandHandles(canvas)).length?.value ?? 0)
      .toBeLessThan(8.5);
    const dragged = (await commandHandles(canvas)).length!.value;
    expect(dragged).toBeGreaterThan(7.5);
    await bar.locator('summary').click();
    await expect(bar).toContainText(
      /Threads [\d.]+ of 12 mm, runs out where it stops/
    );
    await bar.locator('summary').click();
    // A thread is slow to build and mesh: give the dragged frame its time.
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 120_000
    });
    await finishInPlaceCommand(page, 'Thread');
    await setSelectionFilter(page, 'Any');

    const [created, ...others] = await storedThreads(page);
    expect(others).toHaveLength(0);
    expect(created).toMatchObject({
      profile: 'printable',
      clearance: 0.1,
      anchor: 'end'
    });
    expect(Number(created!.length)).toBeCloseTo(dragged, 6);
    expect(created!.majorDiameter).toBeUndefined();
    // Chamfered at the top it starts from, run out where it stops short.
    expect(created!.chamferStart).toBeUndefined();
    expect(created!.runoutStart).toBe(true);
    expect(created!.chamferEnd).toBe(true);

    // Re-armed from History and finished untouched, it is stored as it was.
    await revealModelPanel(page, 'History');
    await page
      .locator('.feature-row', { hasText: 'Thread' })
      .locator('.feature-row-main')
      .click();
    const edit = page.getByRole('group', { name: 'Edit Thread command' });
    await expect(edit).toBeVisible();
    await expect(edit.getByRole('status')).toContainText(
      'External thread · Ø12 mm nominal · 1.75 mm pitch'
    );
    await expect(page.getByTestId('command-handle-length')).toBeVisible();
    await expect(edit.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 120_000
    });
    await finishInPlaceCommand(page, 'Edit Thread');
    await expect(page.getByRole('contentinfo')).toContainText('Edited Thread', {
      timeout: 30_000
    });
    expect(await storedThreads(page)).toEqual([created]);
  }
);

test(
  'Edit Thread commits a typed length after History as text rebuilds the boss under it (#2272)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(300_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openDocument(page, boss());
    const more = page.getByRole('button', { name: /^More tools/ });
    if ((await more.getAttribute('aria-expanded')) !== 'true')
      await more.click();
    await pressTool(page, /^Thread\b/);
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, [0, -6, 10]);
    const bar = page.getByRole('group', { name: 'Thread command' });
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 120_000
    });
    await finishInPlaceCommand(page, 'Thread');
    await setSelectionFilter(page, 'Any');
    const [created] = await storedThreads(page);
    expect(created?.length).toBeUndefined();

    // Edit Thread from its row, and keep it open.
    await revealModelPanel(page, 'History');
    const history = modelPanel(page, 'History');
    await history
      .locator('.feature-row', { hasText: 'Thread' })
      .locator('.feature-row-main')
      .click();
    const edit = page.getByRole('group', { name: 'Edit Thread command' });
    await expect(edit.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 120_000
    });

    // An upstream change applied as text rebuilds the boss under the edit.
    await history.getByRole('button', { name: 'History as text' }).click();
    const dialog = page.getByRole('dialog', { name: 'History as text' });
    const text = dialog.getByLabel(/History text, \d+ lines/);
    const printed = await text.inputValue();
    expect(printed).toContain('dimensions: { radius: 6, height: 12 }');
    await text.fill(
      printed.replace(
        'dimensions: { radius: 6, height: 12 }',
        'dimensions: { radius: 6, height: 14 }'
      )
    );
    await dialog.getByRole('button', { name: 'Check' }).click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog.getByRole('status')).toHaveText(
      'Applied as one undo step.',
      { timeout: 60_000 }
    );
    await dialog.getByRole('button', { name: 'Close' }).click();

    // The edit is still open: a typed length is previewed and Done lands it.
    await expect(edit).toBeVisible();
    await enterCommandValue(page, 'length', '8.25');
    await expect(page.getByTestId('command-handle-length')).toHaveText(
      'Length 8.25 mm'
    );
    const done = edit.getByRole('button', { name: /Done/ });
    await expect(done).toBeEnabled({ timeout: 120_000 });
    await done.click();
    // Before the fix Done checked geometry and fell back to the open
    // preview, saying nothing and storing nothing.
    await expect(edit).toHaveCount(0, { timeout: 120_000 });
    await expect(page.getByRole('contentinfo')).toContainText('Edited Thread', {
      timeout: 30_000
    });
    const [edited, ...others] = await storedThreads(page);
    expect(others).toHaveLength(0);
    expect(Number(edited?.length)).toBeCloseTo(8.25, 6);
  }
);

test(
  'Edit Thread moves its arrow with the face when History as text moves the body (#2270)',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(300_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    const canvas = await openDocument(page, placedBoss());
    const more = page.getByRole('button', { name: /^More tools/ });
    if ((await more.getAttribute('aria-expanded')) !== 'true')
      await more.click();
    await pressTool(page, /^Thread\b/);
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, [20, -6, 10]);
    const bar = page.getByRole('group', { name: 'Thread command' });
    // A stored length, as in the report: the arrow stops short of the face.
    await enterCommandValue(page, 'length', '10');
    await expect(page.getByTestId('command-handle-length')).toHaveText(
      'Length 10 mm'
    );
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 120_000
    });
    await finishInPlaceCommand(page, 'Thread');
    await setSelectionFilter(page, 'Any');

    // Edit Thread from its row, and keep it open.
    await revealModelPanel(page, 'History');
    const history = modelPanel(page, 'History');
    const openEdit = async () => {
      await history
        .locator('.feature-row', { hasText: 'Thread' })
        .locator('.feature-row-main')
        .click();
      const edit = page.getByRole('group', { name: 'Edit Thread command' });
      await expect(edit.getByRole('button', { name: /Done/ })).toBeEnabled({
        timeout: 120_000
      });
      await waitForStillViewport(page);
      return edit;
    };
    const grip = async () => (await commandHandles(canvas)).length!;
    const edit = await openEdit();
    const before = await grip();
    expect(before.value).toBeCloseTo(10, 6);

    // The upstream Transform moves the boss 6 along X, applied as text: the
    // face keeps its lineage, its length and its radial.
    await history.getByRole('button', { name: 'History as text' }).click();
    const dialog = page.getByRole('dialog', { name: 'History as text' });
    const text = dialog.getByLabel(/History text, \d+ lines/);
    const printed = await text.inputValue();
    expect(printed).toContain('translation: { x: 20, y: 0, z: 0 }');
    await text.fill(
      printed.replace(
        'translation: { x: 20, y: 0, z: 0 }',
        'translation: { x: 26, y: 0, z: 0 }'
      )
    );
    await dialog.getByRole('button', { name: 'Check' }).click();
    await dialog.getByRole('button', { name: 'Apply' }).click();
    await expect(dialog.getByRole('status')).toHaveText(
      'Applied as one undo step.',
      { timeout: 60_000 }
    );
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(edit).toBeVisible();

    // The still-open arrow follows the rebuilt face: off its old place...
    await expect
      .poll(
        async () => {
          const now = await grip();
          return Math.hypot(now.x - before.x, now.y - before.y);
        },
        { timeout: 60_000 }
      )
      .toBeGreaterThan(20);
    await waitForStillViewport(page);
    const followed = await grip();
    // ...to where reopening the editor on the same model puts it.
    await edit.getByRole('button', { name: 'Cancel' }).click();
    await expect(edit).toHaveCount(0);
    await openEdit();
    const reopened = await grip();
    expect(followed.value).toBeCloseTo(10, 6);
    expect(reopened.value).toBeCloseTo(10, 6);
    expect(Math.abs(reopened.x - followed.x)).toBeLessThan(2);
    expect(Math.abs(reopened.y - followed.y)).toBeLessThan(2);
  }
);

for (const directManipulation of [true, false]) {
  test(
    `A picked shaft offers Thread on its card, starting at the picked end (direct manipulation ${directManipulation ? 'on' : 'off'})`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(180_000);
      await stubApi(page, { panelLayout: MODEL_ONLY });
      await page.addInitScript((enabled) => {
        const key = 'openzcad-app-settings:v1';
        const stored = JSON.parse(localStorage.getItem(key) ?? '{}') as {
          experiments?: Record<string, unknown>;
        };
        localStorage.setItem(
          key,
          JSON.stringify({
            ...stored,
            experiments: {
              ...stored.experiments,
              directManipulation: enabled
            }
          })
        );
      }, directManipulation);
      const canvas = await openDocument(page, boss());
      // No tool first: the wall is picked near its top, and its card
      // names what it is for.
      await setSelectionFilter(page, 'Face');
      await clickWorldPoint(page, [0, -6, 10]);
      const card = page.locator('.selection-rail');
      const thread = card.getByRole('button', { name: 'Selection: Thread' });
      await expect(thread).toBeEnabled({ timeout: 60_000 });
      // A curved wall takes no sketch and no hole.
      await expect(
        card.getByRole('button', { name: 'Selection: Sketch' })
      ).toHaveCount(0);
      await expect(
        card.getByRole('button', { name: 'Selection: Hole' })
      ).toHaveCount(0);

      // The pick is the thread's face: no second click, sized at once.
      await thread.click();
      const bar = page.getByRole('group', { name: 'Thread command' });
      await expect(bar).toBeVisible();
      await expect(bar).not.toContainText('near the end the thread starts at');
      await expect(page.getByTestId('command-handle-length')).toHaveText(
        'Length 12 mm'
      );
      // It starts at the top, where the wall was clicked: the arrow on its
      // free end stands at the bottom.
      await waitForStillViewport(page);
      await expect
        .poll(async () => (await commandHandles(canvas)).length?.value ?? 0)
        .toBeCloseTo(12, 6);
      const grip = (await commandHandles(canvas)).length!;
      const top = await projected(canvas, [0, -6, 12]);
      const bottom = await projected(canvas, [0, -6, 0]);
      expect(Math.hypot(grip.x - bottom.x, grip.y - bottom.y)).toBeLessThan(
        Math.hypot(grip.x - top.x, grip.y - top.y)
      );
      await bar.locator('summary').click();
      await expect(bar).toContainText('Sized from the Ø12 mm face');
      await bar.getByRole('button', { name: 'Cancel' }).click();
      await expect(bar).toHaveCount(0);
      expect(await storedThreads(page)).toEqual([]);
    }
  );
}

test(
  'Thread readout shows the bore’s inferred nominal and pitch through History',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openDocument(page, bore());
    const moreTools = page.getByRole('button', { name: /^More tools/ });
    if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
      await moreTools.click();
    }
    await pressTool(page, /^Thread\b/);
    const bar = page.getByRole('group', { name: 'Thread command' });
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, [0, 2.5, 7]);
    const size = 'Internal thread · Ø6 mm nominal · 1 mm pitch';
    await expect(bar.getByRole('status')).toContainText(size);
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 60_000
    });
    await finishInPlaceCommand(page, 'Thread');
    const [created] = await storedThreads(page);
    expect(created).toBeDefined();
    expect(created!.majorDiameter).toBeUndefined();
    expect(created!.pitch).toBeUndefined();

    await revealModelPanel(page, 'History');
    await page
      .locator('.feature-row', { hasText: 'Thread' })
      .locator('.feature-row-main')
      .click();
    const edit = page.getByRole('group', { name: 'Edit Thread command' });
    await expect(edit.getByRole('status')).toContainText(size);
    await edit.getByRole('button', { name: 'Cancel' }).click();
    expect(await storedThreads(page)).toEqual([created]);
  }
);

test(
  'Thread takes a bore wall hidden behind the host, through the face in front',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openDocument(page, bore());
    // Deep on the bore's far wall: from this view the stock's flat top is
    // in front of it, so an ordinary click takes the top.
    const HIDDEN_WALL: [number, number, number] = [0, 2.5, 0.4];
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, HIDDEN_WALL);
    const rail = page.locator('.selection-rail');
    await expect(
      rail.getByRole('button', { name: 'Selection: Sketch' })
    ).toBeVisible({ timeout: 60_000 });
    await expect(
      rail.getByRole('button', { name: 'Selection: Thread' })
    ).toHaveCount(0);
    // A second click on the same spot would step down through what is under
    // it; a click elsewhere first keeps the next one a plain pick.
    await clickWorldPoint(page, [-8, -5, 8]);
    await page.keyboard.press('Escape');

    // Thread waits for a cylinder: the same click goes through the top to
    // the wall behind it, and the bore is sized at once.
    const moreTools = page.getByRole('button', { name: /^More tools/ });
    if ((await moreTools.getAttribute('aria-expanded')) !== 'true') {
      await moreTools.click();
    }
    await pressTool(page, /^Thread\b/);
    const bar = page.getByRole('group', { name: 'Thread command' });
    await expect(bar).toBeVisible();
    await clickWorldPoint(page, HIDDEN_WALL);
    await expect(bar.getByRole('status')).toContainText(
      'Internal thread · Ø6 mm nominal · 1 mm pitch'
    );
    await bar.getByRole('button', { name: 'Cancel' }).click();
    await expect(bar).toHaveCount(0);
    expect(await storedThreads(page)).toEqual([]);
  }
);

test(
  'M6 printing advice stays visible while Done accepts a thread to the far end',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    await openDocument(page, boss(3));
    const more = page.getByRole('button', { name: /^More tools/ });
    if ((await more.getAttribute('aria-expanded')) !== 'true')
      await more.click();
    await pressTool(page, /^Thread\b/);
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, [0, -3, 10]);
    const bar = page.getByRole('group', { name: 'Thread command' });
    await expect(bar.getByRole('status')).toContainText(
      /Note:.*crest.*extrusion line/i,
      { timeout: 60_000 }
    );
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled();
    await expect(bar).not.toHaveClass(/refused/);
    await bar.locator('summary').click();
    const offset = bar.getByRole('textbox', { name: 'Offset', exact: true });
    await offset.fill('2');
    await offset.press('Enter');
    await expect(bar).toContainText('To end · Threads 10 of 12 mm');
    await expect(bar.getByRole('status')).toContainText(/Note:.*crest/i, {
      timeout: 60_000
    });
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled();
    await finishInPlaceCommand(page, 'Thread');
    const [thread] = await storedThreads(page);
    expect(thread).toMatchObject({
      profile: 'printable',
      anchor: 'end',
      offset: 2,
      chamferStart: true
    });
    expect(thread?.length).toBeUndefined();
    expect(thread?.chamferEnd).toBeUndefined();
    // Set off from the top, it runs out there (schema v57).
    expect(thread?.runoutEnd).toBe(true);
  }
);

/** Choose an Options choice, shown as segments or, when crowded, a menu. */
async function choose(bar: Locator, label: string, choice: string) {
  const segments = bar.getByRole('radiogroup', { name: label });
  if ((await segments.count()) > 0) {
    await segments.getByRole('radio', { name: choice, exact: true }).click();
    return;
  }
  await bar
    .getByRole('combobox', { name: label })
    .selectOption({ label: choice });
}

test(
  'NPT in place: a pipe boss takes its size, the standard length and an exact fit',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(300_000);
    await stubApi(page, { panelLayout: MODEL_ONLY });
    // A 1/4 NPT pipe: 0.540 in across, 12 mm tall.
    const radius = (0.54 * 25.4) / 2;
    await openDocument(page, boss(radius));
    const more = page.getByRole('button', { name: /^More tools/ });
    if ((await more.getAttribute('aria-expanded')) !== 'true')
      await more.click();
    await pressTool(page, /^Thread\b/);
    await setSelectionFilter(page, 'Face');
    await clickWorldPoint(page, [0, -radius, 10]);
    const bar = page.getByRole('group', { name: 'Thread command' });
    await expect(bar).toContainText('Drag the arrow');
    await bar.locator('summary').click();
    await choose(bar, 'Profile', 'NPT');
    await expect(bar.getByRole('status')).toContainText(
      'External thread · 1/4-18 NPT · 1.411 mm pitch'
    );
    // Sized from the pipe; it stops where its crest meets the boss, short of
    // the standard's length, and runs out there.
    await expect(bar).toContainText('1/4-18 NPT from the Ø13.716 mm face');
    await expect(bar).toContainText(
      /Threads 7\.\d+ of 12 mm, runs out where it stops/
    );
    await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
      timeout: 120_000
    });
    await finishInPlaceCommand(page, 'Thread');
    await setSelectionFilter(page, 'Any');
    const [thread] = await storedThreads(page);
    expect(thread).toMatchObject({
      profile: 'npt',
      anchor: 'end',
      chamferEnd: true,
      runoutStart: true
    });
    expect(thread?.pipeSize).toBeUndefined();
    expect(thread?.clearance).toBeUndefined();
    expect(Number(thread?.length)).toBeCloseTo(
      (0.2278 + 16 * (0.54 - 0.49163 - 0.8 / 18)) * 25.4,
      3
    );
  }
);
