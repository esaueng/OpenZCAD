import {
  addPrimitiveFeature,
  createProjectDocument,
  transformBody
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  chooseCompactMode,
  expectCompactWorkspace,
  newCompactProject,
  preferCompact
} from './compactHelpers';
import {
  expect,
  MODEL_ONLY,
  stubApi,
  test,
  waitForStillViewport
} from './openzcad-fixtures';

/**
 * A section cut on a picked face on a phone: Pick from the View tray's
 * Section page, a tap on the model, the face's name and an exact cut on
 * the page, the slider dragged by a finger, and Cancel and Escape. When the
 * face is gone, the page says so and Re-pick arms a new pick.
 */

/**
 * A 40 × 20 × 30 plate on the origin, its front face on Y 0, and a small
 * base 80 along X and 30 behind it: once the plate is gone, all that is
 * left lies 30 to 35 behind the front face's plane.
 */
function plateAndBase(name: string): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  document = addPrimitiveFeature(document, {
    name: 'Plate',
    primitiveKind: 'box',
    dimensions: { width: 40, height: 20, depth: 30 }
  });
  document = addPrimitiveFeature(document, {
    name: 'Base',
    primitiveKind: 'box',
    dimensions: { width: 20, height: 5, depth: 10 }
  });
  return transformBody(document, {
    name: 'Base placement',
    targetBodyId: document.bodyOrder[1]!,
    translation: { x: 80, y: 30, z: 0 }
  }).document;
}

async function openCompact(page: Page, document: ProjectDocument) {
  await stubApi(page, { panelLayout: MODEL_ONLY });
  // A stubbed create opens this document.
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
      : route.fallback()
  );
  await preferCompact(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    String(document.bodyOrder.length),
    { timeout: 60_000 }
  );
}

const sheet = (page: Page) => page.locator('.compact-sheet');

function viewTool(page: Page, name: string): Locator {
  return page
    .getByRole('toolbar', { name: 'View tools' })
    .getByRole('button', { name, exact: true });
}

/** Where a world point is drawn on the screen. */
async function screenPoint(page: Page, at: [number, number, number]) {
  const canvas = page.locator('.viewer-host canvas');
  const [point] = await canvas.evaluate(
    (element, points) =>
      new Promise<{ x: number; y: number }[]>((resolve) => {
        element.dispatchEvent(
          new CustomEvent('openzcad:e2e-project-points', {
            detail: {
              points,
              resolve: (state: { points: { x: number; y: number }[] }) =>
                resolve(state.points)
            }
          })
        );
      }),
    [at]
  );
  return point!;
}

/** A finger on the screen, through the browser's own touch input. */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', x = 0, y = 0) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: type === 'touchEnd' ? [] : [{ x, y }]
    });
  return { send, detach: () => cdp.detach() };
}

/**
 * View, from the front, with the Section page up and the cut on. The
 * plate's front face lies on the XZ ghost plane, and a tap on a face on a
 * ghost plane's own plane takes the face.
 */
async function sectionFromFront(page: Page) {
  await chooseCompactMode(page, 'View', { tap: true });
  await viewTool(page, 'Standard views').tap();
  await sheet(page).getByRole('button', { name: 'Front view' }).tap();
  await viewTool(page, 'Section view').tap();
  const cut = sheet(page).getByRole('switch', { name: 'Section cut' });
  await cut.tap();
  await expect(cut).toHaveAttribute('aria-checked', 'true');
}

/** With Pick armed, a tap on the plate's front face. */
async function tapPlateFront(page: Page) {
  const prompt = page.locator('.compact-section-pick');
  await expect(prompt).toHaveText(/Tap a face or a plane to cut on/);
  await waitForStillViewport(page);
  const front = await screenPoint(page, [30, 0, 20]);
  await page.touchscreen.tap(front.x, front.y);
  await expect(prompt).toHaveCount(0);
}

test.describe('section pick on a phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('arms Pick from the View tray, cuts on a tapped face, and cancels', async ({
    page
  }) => {
    test.setTimeout(150_000);
    await openCompact(page, plateAndBase('Compact Section Pick'));
    await sectionFromFront(page);
    const pick = sheet(page).getByRole('button', {
      name: 'Pick a face or plane to cut on'
    });
    await pick.tap();

    // Armed, the page lowers to the stage's prompt with Cancel, said once:
    // the status line does not say it again above the model.
    const prompt = page.locator('.compact-section-pick');
    await expect(prompt).toHaveText(/Tap a face or a plane to cut on/);
    await expect(
      sheet(page).getByRole('heading', { name: 'Section' })
    ).toHaveCount(0);
    await expect(page.getByText(/Esc cancels/)).toHaveCount(0);
    await expect(page.getByText(/a face or a plane/)).toHaveCount(1);

    // A tap on the plate's front: the page is back, named by the face, a
    // step inside it, cut exactly.
    await tapPlateFront(page);
    const source = sheet(page).locator('.rail-section-source strong');
    await expect(source).toHaveText(/^Face \d+ · Plate/);
    const label = await source.textContent();
    const position = sheet(page).getByLabel('Cut position', { exact: true });
    const state = sheet(page).locator('.rail-section-state-kind');
    await expect(position).toHaveValue('-0.2');
    await expect(state).toHaveText('Exact', { timeout: 30_000 });
    await expect(pick).toHaveAttribute('aria-pressed', 'false');

    // A finger drags the slider deeper into the plate: the cut moves with
    // it and is cut exactly where it stops.
    const slider = sheet(page).getByRole('slider', {
      name: 'Section plane offset'
    });
    await slider.scrollIntoViewIfNeeded();
    const box = (await slider.boundingBox())!;
    const y = box.y + box.height / 2;
    const touch = await finger(page);
    await touch.send('touchStart', box.x + box.width - 4, y);
    for (let step = 1; step <= 10; step += 1) {
      await touch.send('touchMove', box.x + box.width - 4 - step * 15, y);
    }
    await touch.send('touchEnd');
    await touch.detach();
    await expect
      .poll(async () => Number(await position.inputValue()))
      .toBeLessThan(-1);
    await expect(source).toHaveText(label!);
    await expect(state).toHaveText('Exact', { timeout: 30_000 });

    // Cancel puts the page back on the same cut.
    await pick.tap();
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Cancel' }).tap();
    await expect(prompt).toHaveCount(0);
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await expect(source).toHaveText(label!);

    // So does Escape, from a keyboard on the phone.
    await pick.tap();
    await expect(prompt).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(prompt).toHaveCount(0);
    await expect(pick).toHaveAttribute('aria-pressed', 'false');
    await expect(source).toHaveText(label!);
  });

  test('says when the face is gone, with Re-pick, and keeps the cut', async ({
    page
  }) => {
    test.setTimeout(150_000);
    await openCompact(page, plateAndBase('Compact Section Lost'));
    await sectionFromFront(page);
    await sheet(page)
      .getByRole('button', { name: 'Pick a face or plane to cut on' })
      .tap();
    await tapPlateFront(page);
    const source = sheet(page).locator('.rail-section-source strong');
    await expect(source).toHaveText(/^Face \d+ · Plate/);
    const label = await source.textContent();

    // The plate's step is deleted from History's long press, in Build.
    await chooseCompactMode(page, 'Build', { tap: true });
    await page.getByRole('button', { name: 'More', exact: true }).tap();
    await sheet(page)
      .getByRole('button', { name: 'Panels', exact: true })
      .tap();
    await expect(
      sheet(page).getByRole('tabpanel', { name: 'History' })
    ).toBeVisible();
    const row = sheet(page).locator('.compact-row', { hasText: 'Plate' });
    await row.scrollIntoViewIfNeeded();
    const rowBox = (await row.locator('.compact-row-main').boundingBox())!;
    const touch = await finger(page);
    await touch.send(
      'touchStart',
      rowBox.x + rowBox.width / 2,
      rowBox.y + rowBox.height / 2
    );
    const actions = page.locator(
      '.compact-action-sheet-scrim:not(.closing) .compact-action-sheet'
    );
    await expect(actions).toBeVisible({ timeout: 10_000 });
    await touch.send('touchEnd');
    await touch.detach();
    await actions.getByRole('menuitem', { name: 'Delete' }).tap();
    await expect(actions).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await sheet(page).getByRole('button', { name: 'Close sheet' }).tap();
    await chooseCompactMode(page, 'View', { tap: true });

    // The Section page says so, keeps the cut on the plate's old front,
    // and its slider runs out to it from the base behind.
    await viewTool(page, 'Section view').tap();
    const note = sheet(page).locator('.rail-section-state-detail');
    await expect(note).toHaveText(
      `${label} is gone · the cut stays where it was.`,
      { timeout: 30_000 }
    );
    await expect(source).toHaveText(label!);
    await expect(
      sheet(page).getByLabel('Cut position', { exact: true })
    ).toHaveValue('-0.2');
    await expect(sheet(page).locator('.rail-section-ends span')).toHaveText([
      '-35',
      '-0.2'
    ]);

    // Re-pick arms Pick: the page lowers to the stage's prompt.
    await sheet(page).getByRole('button', { name: 'Re-pick' }).tap();
    const prompt = page.locator('.compact-section-pick');
    await expect(prompt).toHaveText(/Tap a face or a plane to cut on/);
    await prompt.getByRole('button', { name: 'Cancel' }).tap();
    await expect(prompt).toHaveCount(0);
    await expect(note).toContainText('is gone');
  });
});
