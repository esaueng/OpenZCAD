import {
  addPrimitiveFeature,
  addSketchFeature,
  extrudeSketch,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import type { Locator, Page } from '@playwright/test';
import {
  compactModePill,
  expectCompactWorkspace,
  LAYOUT_KEY,
  newCompactProject
} from './compactHelpers';
import { expect, MODEL_ONLY, stubApi, test } from './openzcad-fixtures';

/**
 * The inspection palette (U12, U13) beside work in progress: Measure in
 * Build is a command of its own, so with a command's input open it says
 * why rather than ending that command and its unapplied value; Display
 * stands over the running command as a page, and Back finds the command
 * and its value as they were.
 */

/** A 20 mm box, so there is something to inspect. */
function boxDocument(name: string): ProjectDocument {
  return addPrimitiveFeature(
    createProjectDocument(name, toUserId('user_e2e')),
    {
      name: 'Block',
      primitiveKind: 'box',
      dimensions: { width: 20, height: 20, depth: 20 }
    }
  );
}

/** Opens the box in the phone's touch workspace. */
async function openBox(page: Page, document = boxDocument('Guarded block')) {
  await stubApi(page, { panelLayout: MODEL_ONLY });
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
  await page.addInitScript(
    ({ key }) => {
      if (sessionStorage.getItem('guards-seeded')) return;
      sessionStorage.setItem('guards-seeded', '1');
      localStorage.setItem(key, 'compact');
    },
    { key: LAYOUT_KEY }
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await newCompactProject(page);
  await expectCompactWorkspace(page);
  await expect(page.locator('.viewer-host canvas')).toHaveAttribute(
    'data-e2e-rendered-bodies',
    '1',
    { timeout: 60_000 }
  );
}

function sheet(page: Page): Locator {
  return page.locator('.compact-sheet');
}

function tool(page: Page, name: string): Locator {
  return page
    .getByRole('toolbar', { name: 'Inspection tools' })
    .getByRole('button', { name, exact: true });
}

/** Starts Box from All tools and types a width into its Options. */
async function startBoxWithWidth(page: Page, value: string) {
  await sheet(page)
    .getByRole('group', { name: 'Build tray' })
    .getByRole('button', { name: 'All tools' })
    .tap();
  await sheet(page)
    .getByRole('region', { name: 'Create' })
    .getByRole('button', { name: 'Box', exact: true })
    .tap();
  const row = sheet(page).locator('.compact-command-row .compact-tray-row');
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: 'Box options' }).tap();
  const bar = sheet(page).getByRole('group', { name: 'Box command' });
  const width = bar.getByRole('textbox', { name: 'Width', exact: true });
  await width.tap();
  await width.fill(value);
  await width.blur();
  await expect(width).toHaveValue(value);
  return { bar, row, width };
}

test.describe('the inspection palette beside a running command', () => {
  test.use({ hasTouch: true, isMobile: true });

  test(
    'says why Measure waits in Build, keeping the command and its value',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      await openBox(page);
      const { bar, row, width } = await startBoxWithWidth(page, '32');

      const measure = tool(page, 'Measure');
      await expect(measure).toHaveAttribute('aria-disabled', 'true');
      // A disabled locator waits for enablement. Touch the actual target to request its explanation.
      const box = (await measure.boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.locator('.workspace-toast-body')).toContainText(
        'Finish or cancel the running command, then measure.'
      );
      await expect(measure).toHaveAttribute('aria-pressed', 'false');
      // The command and its unapplied value are as they were.
      await expect(bar).toBeVisible();
      await expect(width).toHaveValue('32');
      await expect(row.getByRole('button', { name: 'Done' })).toBeVisible();
      await expect(compactModePill(page)).toHaveAccessibleName(
        'Workspace mode: Build'
      );

      // Cancelled, the command goes and Measure runs.
      await row.getByRole('button', { name: 'Cancel' }).tap();
      await expect(bar).toHaveCount(0);
      await expect(measure).toHaveAttribute('aria-disabled', 'false');
      await measure.tap();
      await expect(measure).toHaveAttribute('aria-pressed', 'true');
    }
  );

  test(
    'Measure preserves a distance edited from History',
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(120_000);
      const sketch = addSketchFeature(
        createProjectDocument('Edit from History', toUserId('user_e2e')),
        {
          name: 'Profile',
          plane: 'XY',
          offset: 0,
          objects: [
            {
              objectKind: 'rectangle',
              width: 20,
              height: 15,
              centerX: 0,
              centerY: 0
            }
          ]
        }
      );
      await openBox(
        page,
        extrudeSketch(sketch.document, {
          name: 'Post',
          sketchId: sketch.sketchId,
          distance: 10
        }).document
      );
      await page
        .locator('.compact-tabs')
        .getByRole('button', { name: 'History' })
        .tap();
      await sheet(page)
        .locator('.compact-row-main')
        .filter({ hasText: 'Post' })
        .tap();
      await sheet(page)
        .getByRole('button', { name: /^Edit Post options/ })
        .tap();
      const distance = sheet(page).getByRole('button', {
        name: 'Distance',
        exact: true
      });
      await distance.tap();
      await page.keyboard.press('7');
      await page.keyboard.press('Enter');
      // Accepting the keypad folds Options. The handle shows the draft.
      const handle = page.getByRole('button', { name: '7 mm', exact: true });
      await expect(handle).toBeVisible();
      // Beside a pick's chip a phone's palette waits folded in the row.
      await tool(page, 'Show inspection tools').tap();
      const measure = tool(page, 'Measure');
      await expect(measure).toHaveAttribute('aria-disabled', 'true');
      const target = (await measure.boundingBox())!;
      await page.touchscreen.tap(
        target.x + target.width / 2,
        target.y + target.height / 2
      );
      await expect(page.locator('.workspace-toast-body')).toContainText(
        'Finish or cancel the running command'
      );
      await expect(measure).toHaveAttribute('aria-pressed', 'false');
      await expect(
        sheet(page).getByRole('group', { name: 'Edit Post command' })
      ).toBeVisible();
      await expect(handle).toBeVisible();
    }
  );

  test('opens Display over a running command, which Close brings back', async ({
    page
  }) => {
    test.setTimeout(120_000);
    await openBox(page);
    const { bar, width } = await startBoxWithWidth(page, '32');

    await tool(page, 'Display').tap();
    await expect(
      sheet(page).getByRole('heading', { name: 'Display' })
    ).toBeVisible();
    await sheet(page)
      .getByRole('button', { name: 'Close sheet', exact: true })
      .tap();
    await expect(bar).toBeVisible();
    await expect(width).toHaveValue('32');
  });
});
