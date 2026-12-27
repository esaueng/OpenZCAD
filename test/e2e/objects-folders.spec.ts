import type { Locator, Page } from '@playwright/test';
import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId, type ProjectDocument } from '@openzcad/shared';
import {
  createProject,
  expect,
  expectBodyCount,
  promptField,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

/** Three 10 mm boxes, opened as a fresh project. */
function threeBoxes(name: string): ProjectDocument {
  let document = createProjectDocument(name, toUserId('user_e2e'));
  for (const [index, bodyName] of ['Base', 'Lug', 'Pin'].entries()) {
    document = addPrimitiveFeature(document, {
      name: bodyName,
      bodyName,
      primitiveKind: 'box',
      dimensions: { width: 10 + index * 10, height: 10, depth: 10 }
    });
  }
  return document;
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
  await expectBodyCount(page, 3);
}

const objectsList = (page: Page) => page.getByRole('list', { name: 'Objects' });

/** The names of the Objects rows, folders and bodies, top to bottom. */
async function rowNames(page: Page): Promise<string[]> {
  return objectsList(page)
    .locator('[role="listitem"] .feature-name')
    .allTextContents();
}

const row = (page: Page, name: string) =>
  objectsList(page)
    .getByRole('listitem')
    .filter({
      has: page.locator('.feature-name', { hasText: new RegExp(`^${name}$`) })
    });

/** An HTML5 drag with the real mouse: the drop target appears mid-drag. */
async function dragRow(page: Page, source: Locator, target: () => Locator) {
  // The Objects list scrolls inside its dock panel: a row below the fold
  // has a box under the next panel's header.
  await source.scrollIntoViewIfNeeded();
  const from = await source.locator('.feature-name').boundingBox();
  await page.mouse.move(from!.x + 4, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(from!.x + 12, from!.y + from!.height / 2 + 6, {
    steps: 4
  });
  // The drop target can be one that appears only once the drag starts.
  // The browser scrolls the list by itself while a drag is near its edge, so
  // a row can leave the spot it was measured at: follow it until it says it
  // would take the drop.
  await expect(async () => {
    await target().scrollIntoViewIfNeeded();
    const to = await target().boundingBox();
    await page.mouse.move(to!.x + 20, to!.y + to!.height / 2, { steps: 8 });
    await expect(target()).toHaveClass(/drop-target/, { timeout: 500 });
    expect(await target().boundingBox()).toEqual(to);
  }).toPass({ timeout: 30_000 });
  await page.mouse.up();
}

test('renames a body and files bodies in folders, through undo and a reload (U06)', async ({
  page
}) => {
  test.setTimeout(120_000);
  await openDocument(page, threeBoxes('Objects folders'));
  const list = objectsList(page);
  await expect.poll(() => rowNames(page)).toEqual(['Base', 'Lug', 'Pin']);

  // ZC-127: rename in place, one undoable step.
  await list.getByRole('button', { name: 'Rename body Base' }).click();
  const field = list.getByRole('textbox', { name: 'Rename body Base' });
  await expect(field).toBeFocused();
  await field.fill('Frame base');
  await field.press('Enter');
  await expect(
    list.getByRole('button', { name: 'Frame base', exact: true })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect(
    list.getByRole('button', { name: 'Base', exact: true })
  ).toBeVisible();
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect(
    list.getByRole('button', { name: 'Frame base', exact: true })
  ).toBeVisible();

  // ZC-128: a folder made from the selection, named in place.
  await list.getByRole('button', { name: 'Lug', exact: true }).click();
  await list
    .getByRole('button', { name: 'Pin', exact: true })
    .click({ modifiers: ['Shift'] });
  await page.getByRole('button', { name: 'New folder' }).click();
  const folderField = list.getByRole('textbox', {
    name: 'Rename folder Folder 1'
  });
  await expect(folderField).toBeFocused();
  await folderField.fill('Hardware');
  await folderField.press('Enter');
  await expect
    .poll(() => rowNames(page))
    .toEqual(['Hardware', 'Lug', 'Pin', 'Frame base']);

  // Drag a body in, then out again by the top-level target.
  await dragRow(page, row(page, 'Frame base'), () => row(page, 'Hardware'));
  // Inside a folder, bodies keep their history order.
  await expect
    .poll(() => rowNames(page))
    .toEqual(['Hardware', 'Frame base', 'Lug', 'Pin']);
  await expect(row(page, 'Hardware').locator('.feature-flag')).toHaveText('3');
  await dragRow(page, row(page, 'Frame base'), () =>
    list.getByText('Move to top level')
  );
  await expect(row(page, 'Hardware').locator('.feature-flag')).toHaveText('2');
  await expect(list.getByText('Move to top level')).toHaveCount(0);

  // The folder's eye hides everything in it; collapsing folds its rows.
  await list.getByRole('button', { name: 'Hide folder Hardware' }).click();
  await expect(
    list.getByRole('button', { name: 'Show body Lug' })
  ).toBeAttached();
  await list.getByRole('button', { name: 'Collapse folder Hardware' }).click();
  await expect.poll(() => rowNames(page)).toEqual(['Hardware', 'Frame base']);

  // The model and the folders reach the device store, then reload.
  await expect(page.locator('.save-state')).toHaveClass(/is-(synced|local)\b/);
  await page.reload();
  await expect
    .poll(() => rowNames(page), { timeout: 30_000 })
    .toEqual(['Hardware', 'Frame base']);
  // Still hidden: the folder's eye is view state kept with the project view.
  await expect(
    list.getByRole('button', { name: 'Show folder Hardware' })
  ).toHaveAttribute('aria-pressed', 'true');
  await list.getByRole('button', { name: 'Expand folder Hardware' }).click();
  await expect
    .poll(() => rowNames(page))
    .toEqual(['Hardware', 'Lug', 'Pin', 'Frame base']);
});

test(
  'a folder click replaces the pick, toggles with Shift, and feeds an open Union',
  {
    tag: '@ci-smoke'
  },
  async ({ page }) => {
    test.setTimeout(120_000);
    await openDocument(page, threeBoxes('Folder picks'));
    const list = objectsList(page);
    const folder = (name: string) =>
      row(page, name).locator('[data-folder-row]');
    const selected = (name: string) => row(page, name);

    async function makeFolder(name: string) {
      await page.getByRole('button', { name: 'New folder' }).click();
      const field = list.getByRole('textbox', { name: /^Rename folder / });
      await expect(field).toBeFocused();
      await field.fill(name);
      await field.press('Enter');
    }

    // An empty folder, then one holding Lug and Pin.
    await makeFolder('Empty');
    await list.getByRole('button', { name: 'Lug', exact: true }).click();
    await list
      .getByRole('button', { name: 'Pin', exact: true })
      .click({ modifiers: ['Shift'] });
    await makeFolder('Hardware');
    await expect
      .poll(() => rowNames(page))
      .toEqual(['Empty', 'Hardware', 'Lug', 'Pin', 'Base']);

    // A plain click on an empty folder leaves nothing picked, not the old pick.
    await list.getByRole('button', { name: 'Base', exact: true }).click();
    await expect(selected('Base')).toHaveClass(/\bselected\b/);
    await folder('Empty').click();
    await expect(selected('Base')).not.toHaveClass(/\bselected\b/);

    // A folder picks its bodies; Shift on a wholly picked folder takes them out.
    await folder('Hardware').click();
    await expect(folder('Hardware')).toHaveAttribute('aria-pressed', 'true');
    await expect(selected('Lug')).toHaveClass(/\bselected\b/);
    await folder('Hardware').click({ modifiers: ['Shift'] });
    await expect(folder('Hardware')).toHaveAttribute('aria-pressed', 'false');
    await expect(selected('Lug')).not.toHaveClass(/\bselected\b/);
    await expect(selected('Pin')).not.toHaveClass(/\bselected\b/);

    // With Union open, the folder goes to the command's operands: in, then out,
    // so Done cannot commit bodies the list no longer shows as picked.
    await list.getByRole('button', { name: 'Base', exact: true }).click();
    await promptField(page).fill('/');
    await page
      .getByRole('listbox', { name: 'Commands' })
      .getByRole('option')
      .filter({ has: page.locator('.palette-label', { hasText: /^Union$/ }) })
      .click();
    const bar = page.getByRole('group', { name: 'Union command' });
    await expect(bar).toBeVisible();
    await revealModelPanel(page, 'Objects');
    await folder('Hardware').click();
    await expect(bar).toContainText('3 bodies');
    await expect(selected('Pin')).toHaveClass(/\bselected\b/);
    await folder('Hardware').click({ modifiers: ['Shift'] });
    await expect(bar).toContainText('Click the next body');
    await expect(bar.getByRole('button', { name: /Done/ })).toBeDisabled();
    await expect(selected('Lug')).not.toHaveClass(/\bselected\b/);
    await expect(selected('Base')).toHaveClass(/\bselected\b/);
  }
);

for (const operation of ['Union', 'Subtract', 'Intersect'] as const) {
  test(`single-body command browsing keeps ${operation} and seeds its first operand`, async ({
    page
  }, testInfo) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await openDocument(page, threeBoxes(`Seeded ${operation}`));
    await expect(page).toHaveURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    await expect(page).toHaveTitle(`Seeded ${operation} · OpenZCAD`);
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    await objectsList(page)
      .getByRole('button', { name: 'Base', exact: true })
      .click();
    await promptField(page).fill('/');
    await expect(page.locator('.command-bar-keys')).toContainText('For 1 body');
    const command = page
      .getByRole('listbox', { name: 'Commands' })
      .getByRole('option')
      .filter({
        has: page.locator('.palette-label', {
          hasText: new RegExp(`^${operation}$`)
        })
      });
    await expect(command).toHaveCount(1);
    await command.click();
    // U09: the boolean runs in place. The picked body is its first operand,
    // the bar asks for the next, and Done waits for a second body.
    const bar = page.getByRole('group', { name: `${operation} command` });
    await expect(bar).toBeVisible();
    await expect(page.locator('form.feature-form')).toHaveCount(0);
    await expect(bar).toContainText(
      operation === 'Subtract'
        ? 'Click the bodies to cut away'
        : 'Click the next body'
    );
    await expect(bar.getByRole('button', { name: /Done/ })).toBeDisabled();
    await revealModelPanel(page, 'Objects');
    await objectsList(page)
      .getByRole('button', { name: 'Lug', exact: true })
      .click();
    if (operation === 'Subtract') {
      // Every box sits at the origin and Lug encloses Base, so Base − Lug
      // leaves nothing: the preview refuses it and Done stays off.
      await expect(bar).toHaveClass(/\brefused\b/, { timeout: 30_000 });
      await expect(bar.getByRole('button', { name: /Done/ })).toBeDisabled();
    } else {
      // The row names both operands where it would only have counted them.
      await expect(bar).toContainText(
        operation === 'Union'
          ? 'Join Base and Lug'
          : 'Keep what Base and Lug share'
      );
      await expect(bar.getByRole('button', { name: /Done/ })).toBeEnabled({
        timeout: 30_000
      });
    }
    expect(errors).toEqual([]);
    const screenshotPath = testInfo.outputPath(
      `seeded-${operation.toLowerCase()}.png`
    );
    await page.screenshot({ path: screenshotPath });
    await testInfo.attach(`seeded-${operation.toLowerCase()}`, {
      path: screenshotPath,
      contentType: 'image/png'
    });
  });
}

test('command search lists recent commands first and filters to the pick (U05)', async ({
  page
}) => {
  test.setTimeout(90_000);
  await openDocument(page, threeBoxes('Command search'));
  const search = promptField(page);
  const options = page
    .getByRole('listbox', { name: 'Commands' })
    .getByRole('option');

  // Initials find a command; running one from search makes it recent.
  await search.fill('/lp');
  await expect(options.first()).toContainText('Linear pattern');
  await search.fill('/fit');
  await expect(options.first()).toContainText('Fit view');
  await search.press('Enter');
  await search.fill('/');
  await expect(options.first()).toContainText('Fit view');
  await expect(options.first()).toContainText('Recent');

  // With a body picked, the empty search lists what acts on a body.
  await page.keyboard.press('Escape');
  await objectsList(page)
    .getByRole('button', { name: 'Lug', exact: true })
    .click();
  await search.fill('/');
  await expect(page.locator('.command-bar-keys')).toContainText('For 1 body');
  await expect(
    options.filter({
      has: page.locator('.palette-label', { hasText: /^Shell$/ })
    })
  ).toHaveCount(1);
  await expect(
    options.filter({
      has: page.locator('.palette-label', { hasText: /^Box$/ })
    })
  ).toHaveCount(0);
  // A typed search still reaches it.
  await search.fill('/box');
  await expect(options.first()).toContainText('Box');
});
