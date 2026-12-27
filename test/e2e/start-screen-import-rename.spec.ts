import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import type {
  ProjectDocument,
  ProjectStatus,
  ProjectSummary
} from '@openzcad/shared';
import {
  expect,
  expectBodyCount,
  promptField,
  stubAnonymousApi,
  stubApi,
  test
} from './openzcad-fixtures';

const STL = readFileSync(
  fileURLToPath(new URL('../../samples/simple-block.stl', import.meta.url)),
  'utf8'
);

/** Drops a file on the start screen as Finder would; false: default prevented. */
async function dropOnStartScreen(page: Page, name: string, text: string) {
  return page.evaluate(
    ({ name, text }) => {
      const target = document.querySelector('.start-screen')!;
      const transfer = new DataTransfer();
      transfer.items.add(new File([text], name));
      let accepted = true;
      for (const type of ['dragenter', 'dragover', 'drop']) {
        accepted = target.dispatchEvent(
          new DragEvent(type, {
            bubbles: true,
            cancelable: true,
            dataTransfer: transfer
          })
        );
      }
      return accepted;
    },
    { name, text }
  );
}

// 13 November design review I13: a file dropped on the start screen went to
// the browser, which opened or downloaded it in place of the library.
test(
  'a CAD file dropped on the start screen becomes a project named for it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    await page.goto('/');
    await expect(page.locator('.start-screen')).toBeVisible();
    // The drop target is lazy; it mounts with the screen.
    await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
      1
    );

    expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);

    // Signed in, the project's home is asked before it is made (#2099).
    await page
      .getByRole('dialog', { name: 'Where should simple-block be kept?' })
      .getByRole('button', { name: 'Save to my account' })
      .click();

    // The import Import CAD files runs, with its own units question, in
    // the project made for it.
    const prompt = page.getByRole('dialog', {
      name: 'Units for simple-block.stl'
    });
    await expect(prompt).toBeVisible();
    await prompt.getByRole('button', { name: 'Import in millimeters' }).click();
    await expectBodyCount(page, 1);
    await expect(
      page.getByRole('region', { name: '3D viewport' })
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Rename project simple-block' })
    ).toBeVisible();
  }
);

// #2099: signed in, a Library import made an account project without
// asking. "On this device only" makes it here and sends nothing; Cancel
// makes nothing at all.
test(
  'a signed-in Library import can stay on this device only',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    // Any write to the account — a project, an artifact, an upload — counts:
    // device-only must send none.
    const created: string[] = [];
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (request.method() !== 'GET' && pathname.startsWith('/api/projects'))
        created.push(`${request.method()} ${pathname}`);
    });
    await page.goto('/');
    await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
      1
    );

    expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);
    const question = page.getByRole('dialog', {
      name: 'Where should simple-block be kept?'
    });
    // A reflex Enter keeps the file here.
    await expect(
      question.getByRole('button', { name: 'On this device only' })
    ).toBeFocused();
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(question).toHaveCount(0);
    await expect(page.locator('.start-screen')).toBeVisible();
    await expect(
      page.locator('.start-tile-name', { hasText: 'simple-block' })
    ).toHaveCount(0);

    expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);
    await question.getByRole('button', { name: 'On this device only' }).click();
    const prompt = page.getByRole('dialog', {
      name: 'Units for simple-block.stl'
    });
    await prompt.getByRole('button', { name: 'Import in millimeters' }).click();
    await expectBodyCount(page, 1);
    await expect(
      page.getByRole('button', { name: 'Rename project simple-block' })
    ).toBeVisible();
    // Kept here, with the account a labelled step away.
    await expect(
      page.getByRole('button', { name: 'Save to my account', exact: true })
    ).toBeVisible();
    expect(created).toEqual([]);
  }
);

// Review of #2099: files waiting for the account to create their project
// were imported into whichever project opened first, so leaving for an
// existing project while the create was slow put the file there.
test(
  'a Library import waits for its own project, not the next one opened',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Existing part');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: 'Rename project Existing part' })
    ).toBeVisible();
    await page.getByTitle('Back to projects').click();
    await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
      1
    );

    let releaseCreate!: () => void;
    const createHeld = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });
    let createRequested!: () => void;
    const createSeen = new Promise<void>((resolve) => {
      createRequested = resolve;
    });
    await page.route('**/api/projects', async (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      createRequested();
      await createHeld;
      return route.fallback();
    });

    expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);
    await page
      .getByRole('dialog', { name: 'Where should simple-block be kept?' })
      .getByRole('button', { name: 'Save to my account' })
      .click();
    await createSeen;
    // The creating screen offers Back to projects; leave it before the
    // account answers and open another one.
    await page
      .getByRole('status', { name: 'Creating project' })
      .locator('..')
      .getByRole('button', { name: 'Back to projects' })
      .click();
    await page
      .locator('.start-tile-project', { hasText: 'Existing part' })
      .locator('.start-tile-open')
      .first()
      .click();
    await expect(
      page.getByRole('button', { name: 'Rename project Existing part' })
    ).toBeVisible();
    const units = page.getByRole('dialog', {
      name: 'Units for simple-block.stl'
    });
    // Opening another project is not where the file goes.
    await page.waitForTimeout(1_000);
    await expect(units).toHaveCount(0);
    const created = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === '/api/projects' &&
        response.request().method() === 'POST'
    );
    releaseCreate();
    await created;
    await page.waitForTimeout(1_000);
    await expect(units).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: 'Rename project Existing part' })
    ).toBeVisible();
    await expectBodyCount(page, 0);
  }
);

// Re-check of #2099: the import read the live project after loading its
// naming helper, so switching projects during that load imported the file
// into the project switched to.
test(
  'an import started in its project does not follow a switch to another',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    let releaseChunk!: () => void;
    const chunkHeld = new Promise<void>((resolve) => {
      releaseChunk = resolve;
    });
    let chunkRequested!: () => void;
    const chunkSeen = new Promise<void>((resolve) => {
      chunkRequested = resolve;
    });
    // The naming helper rides in the file-import run (#2861), loaded where
    // the helper alone was.
    await page.route('**/assets/fileImportRun-*.js', async (route) => {
      chunkRequested();
      await chunkHeld;
      return route.fallback();
    });
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Existing part');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: 'Rename project Existing part' })
    ).toBeVisible();
    await page.getByTitle('Back to projects').click();
    await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
      1
    );

    expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);
    await page
      .getByRole('dialog', { name: 'Where should simple-block be kept?' })
      .getByRole('button', { name: 'On this device only' })
      .click();
    await expect(
      page.getByRole('button', { name: 'Rename project simple-block' })
    ).toBeVisible();
    // The import has started and is waiting on the held helper.
    await chunkSeen;
    await page.getByTitle('Back to projects').click();
    await page
      .locator('.start-tile-project', { hasText: 'Existing part' })
      .locator('.start-tile-open')
      .first()
      .click();
    await expect(
      page.getByRole('button', { name: 'Rename project Existing part' })
    ).toBeVisible();
    releaseChunk();
    // The import says it stopped, rather than asking for units here.
    await expect(page.getByRole('contentinfo')).toContainText(
      'simple-block.stl was not imported: another project was opened.'
    );
    await expect(
      page.getByRole('dialog', { name: 'Units for simple-block.stl' })
    ).toHaveCount(0);
    await expectBodyCount(page, 0);
  }
);

// #2266: the workspace is remembered across projects, so a Library import
// after a project left in Assemble opened an empty Assemble workspace and
// the file waited there, unseen, until Build was chosen by hand.
for (const workspace of ['Assemble', 'Draw'] as const) {
  test(`a Library import after a project left in ${workspace} runs in Build`, async ({
    page
  }) => {
    test.setTimeout(90_000);
    await stubAnonymousApi(page);
    await page.setViewportSize({ width: 820, height: 1180 });
    await page.goto('/');
    await page.getByLabel('Project name').fill(`Left in ${workspace}`);
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: `Rename project Left in ${workspace}` })
    ).toBeVisible();
    const switcher = (name: string) =>
      page.getByRole('button', { name, exact: true }).first();
    await switcher(workspace).click();
    await expect(switcher(workspace)).toHaveAttribute('aria-pressed', 'true');
    await page.getByTitle('Back to projects').click();
    await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
      1
    );

    expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);
    await page
      .getByRole('dialog', { name: 'Units for simple-block.stl' })
      .getByRole('button', { name: 'Import in millimeters' })
      .click();
    await expectBodyCount(page, 1);
    await expect(
      page.getByRole('button', { name: 'Rename project simple-block' })
    ).toBeVisible();
    await expect(switcher('Build')).toHaveAttribute('aria-pressed', 'true');
  });
}

// Review of #2266: the switch to Build left Measure on from View, so the
// first click on the imported part took a measurement.
test('a Library import after measuring in View opens Build without Measure', async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubAnonymousApi(page);
  await page.setViewportSize({ width: 820, height: 1180 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Left measuring');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(
    page.getByRole('button', { name: 'Rename project Left measuring' })
  ).toBeVisible();
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true }).first();
  await button('View').click();
  await expect(button('View')).toHaveAttribute('aria-pressed', 'true');
  await button('Measure').click();
  await expect(button('Measure')).toHaveAttribute('aria-pressed', 'true');
  await page.getByTitle('Back to projects').click();
  await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
    1
  );

  expect(await dropOnStartScreen(page, 'simple-block.stl', STL)).toBe(false);
  await page
    .getByRole('dialog', { name: 'Units for simple-block.stl' })
    .getByRole('button', { name: 'Import in millimeters' })
    .click();
  await expectBodyCount(page, 1);
  await expect(button('Build')).toHaveAttribute('aria-pressed', 'true');
  await expect(button('Measure')).toHaveAttribute('aria-pressed', 'false');
});

// An unreadable mesh left an empty project named after it, open and listed.
for (const file of ['broken.stl', 'broken.3mf'])
  test(`a Library import of ${file} goes back to the library and leaves no project in it`, async ({
    page
  }) => {
    test.setTimeout(90_000);
    await stubAnonymousApi(page);
    await page.goto('/');
    await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
      1
    );
    expect(await dropOnStartScreen(page, file, 'not a mesh')).toBe(false);
    const toast = page.locator('.toast.warning');
    await expect(toast).toContainText('Its empty project is in the trash.');
    // The importer's own reason comes first, and is said once.
    await expect(toast).toContainText(/STL|3MF/);
    await expect(page.locator('.toast')).toHaveCount(1);
    await expect(page.locator('.activity-pill')).toHaveCount(0);
    await expect(page.locator('.start-screen')).toBeVisible();
    await expect(page.getByText('No projects on this shelf')).toBeVisible();
    await page.reload();
    await expect(page.getByText('No projects on this shelf')).toBeVisible();
  });

test('a file the import cannot take makes no project', async ({ page }) => {
  await stubApi(page);
  await page.goto('/');
  await expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(
    1
  );
  expect(await dropOnStartScreen(page, 'notes.txt', 'hello')).toBe(false);
  await expect(page.locator('.toast.warning')).toContainText(
    'OpenZCAD can’t import .txt files.'
  );
  await expect(page.locator('.start-screen')).toBeVisible();
});

// #2246: a DXF whose only entity the sketch importer refuses was reported
// correctly, but the project made for it stayed saved in the Library as
// "No geometry", one more each time. It now goes to the trash.
const DEGREE_FOUR_SPLINE_DXF = [
  ['0', 'SECTION'],
  ['2', 'HEADER'],
  ['9', '$INSUNITS'],
  ['70', '4'],
  ['0', 'ENDSEC'],
  ['0', 'SECTION'],
  ['2', 'ENTITIES'],
  ['0', 'SPLINE'],
  ['70', '8'],
  ['71', '4'],
  ['72', '10'],
  ['73', '5'],
  ['74', '0'],
  ...[0, 0, 0, 0, 0, 1, 1, 1, 1, 1].map((knot) => ['40', String(knot)]),
  ...[
    [0, 0],
    [10, 4],
    [20, 12],
    [30, 8],
    [40, 0]
  ].flatMap(([x, y]) => [
    ['10', String(x)],
    ['20', String(y)],
    ['30', '0']
  ]),
  ['0', 'ENDSEC'],
  ['0', 'EOF']
]
  .flat()
  .join('\r\n');

/** An account that keeps its projects, as the Worker would, and their shelf. */
async function stubAccountLibrary(page: Page) {
  const rows = new Map<string, ProjectSummary>();
  const patched: [string, unknown][] = [];
  const state = {
    rows,
    patched,
    /** Runs while the account is taking a move to the trash. */
    onPatch: null as ((projectId: string) => Promise<void>) | null,
    /** Runs before the account lists its projects. */
    onList: null as (() => Promise<void>) | null
  };
  await page.route('**/api/projects', async (route) => {
    if (route.request().method() !== 'POST') {
      await state.onList?.();
      return route.fulfill({ json: { projects: [...rows.values()] } });
    }
    const { initialDocument: document } = route.request().postDataJSON() as {
      initialDocument: ProjectDocument;
    };
    const project: ProjectSummary = {
      projectId: document.projectId,
      name: document.name,
      revisionCount: 1,
      documentVersion: document.version,
      updatedAt: new Date().toISOString(),
      organization: { status: 'active', pinned: false, sortOrder: 0 }
    };
    rows.set(document.projectId, project);
    return route.fallback();
  });
  await page.route('**/api/projects/*', async (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback();
    const projectId = decodeURIComponent(
      new URL(route.request().url()).pathname.split('/').at(-1)!
    );
    await state.onPatch?.(projectId);
    const row = rows.get(projectId);
    if (!row)
      return route.fulfill({
        status: 404,
        json: { error: 'Project not found.', code: 'PROJECT_NOT_FOUND' }
      });
    const { status } = route.request().postDataJSON() as {
      status: ProjectStatus;
    };
    patched.push([projectId, status]);
    const project: ProjectSummary = {
      ...row,
      organization: {
        status,
        pinned: false,
        sortOrder: 0,
        ...(status === 'deleted' ? { deletedAt: new Date().toISOString() } : {})
      }
    };
    rows.set(projectId, project);
    return route.fulfill({ json: { project } });
  });
  return state;
}

/** Permanent deletions asked of the account: this cleanup sends none. */
function projectDeletions(page: Page) {
  const deleted: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (request.method() === 'DELETE' && pathname.startsWith('/api/projects/'))
      deleted.push(pathname);
  });
  return deleted;
}

const libraryShown = (page: Page) =>
  expect(page.locator('.start-screen > .file-drop-target')).toHaveCount(1);
const tileNames = (page: Page) => page.locator('.start-tile-name');
const openShelf = (page: Page, name: 'Projects' | 'Trash') =>
  page.getByRole('tab', { name: new RegExp(`^${name}`) }).click();

/**
 * Clicks the card's own button: it is disabled until startup is ready, which
 * Playwright waits out for the button but not for the card around it, where
 * the click was lost.
 */
const openFirstProject = (page: Page) =>
  page.locator('.start-tile-project .start-tile-open').first().click();

async function makeExistingPart(page: Page) {
  await page.getByLabel('Project name').fill('Existing part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(
    page.getByRole('button', { name: 'Rename project Existing part' })
  ).toBeVisible();
  await page.getByTitle('Back to projects').click();
  await libraryShown(page);
  await expect(tileNames(page)).toHaveText(['Existing part']);
}

async function dropRefusedSpline(page: Page, toAccount: boolean) {
  expect(
    await dropOnStartScreen(page, 'spline.dxf', DEGREE_FOUR_SPLINE_DXF)
  ).toBe(false);
  if (toAccount)
    await page
      .getByRole('dialog', { name: 'Where should spline be kept?' })
      .getByRole('button', { name: 'Save to my account' })
      .click();
}

/** Back on the Library with the importer's own reason, and where it went. */
async function expectRefusedIntoTrash(page: Page) {
  const toast = page.locator('.toast.warning');
  await expect(toast).toContainText('SPLINE (degree 4)', { timeout: 30_000 });
  await expect(toast).toContainText('Its empty project is in the trash.');
  await expect(page.locator('.start-screen')).toBeVisible();
}

for (const account of [false, true]) {
  test(
    `a Library DXF import with nothing to sketch leaves the Library as it was${account ? ', in the account too' : ''}`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(90_000);
      if (account) await stubApi(page);
      else await stubAnonymousApi(page);
      const library = account ? await stubAccountLibrary(page) : null;
      const deleted = projectDeletions(page);
      await page.goto('/');
      await makeExistingPart(page);
      await dropRefusedSpline(page, account);
      await expectRefusedIntoTrash(page);
      await expect(tileNames(page)).toHaveText(['Existing part']);

      // The same after a reload, with the empty project in the trash alone.
      for (const reload of [false, true]) {
        if (reload) {
          await page.reload();
          await libraryShown(page);
        }
        await expect(tileNames(page)).toHaveText(['Existing part']);
        await openShelf(page, 'Trash');
        await expect(tileNames(page)).toHaveText(['spline']);
        await openShelf(page, 'Projects');
      }
      if (library) {
        // Exactly the project made for the file, never the one before it.
        const spline = [...library.rows.values()].find(
          ({ name }) => name === 'spline'
        )!;
        expect(library.patched).toEqual([[spline.projectId, 'deleted']]);
      }
      expect(deleted).toEqual([]);
    }
  );
}

// The project may be open elsewhere, so it is never deleted: what another tab
// or device saves while the cleanup runs comes back with Restore.
for (const place of ['another device', 'another tab'] as const) {
  test(
    `an edit ${place} saves while a refused import is cleaned up comes back with Restore`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(90_000);
      await stubApi(page);
      const library = await stubAccountLibrary(page);
      const deleted = projectDeletions(page);
      let edits = 0;
      library.onPatch = async (projectId) => {
        if (edits++) return;
        if (place === 'another device') {
          const row = library.rows.get(projectId)!;
          library.rows.set(projectId, {
            ...row,
            name: 'spline edited',
            documentVersion: row.documentVersion! + 1,
            updatedAt: new Date().toISOString()
          });
          return;
        }
        await page.evaluate(async (id) => {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('openzcad-v2');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () =>
              reject(request.error ?? new Error('Store open failed'));
          });
          try {
            await new Promise<void>((resolve, reject) => {
              const tx = db.transaction(
                ['projects', 'projectSummaries'],
                'readwrite'
              );
              const projects = tx.objectStore('projects');
              const summaries = tx.objectStore('projectSummaries');
              // As a save does, both move the version and the time.
              const updatedAt = new Date().toISOString();
              const document = projects.get(id) as IDBRequest<{
                version: number;
                derived: object;
              }>;
              document.onsuccess = () =>
                projects.put({
                  ...document.result,
                  name: 'spline edited',
                  version: document.result.version + 1,
                  derived: { ...document.result.derived, updatedAt }
                });
              const summary = summaries.get(id) as IDBRequest<{
                documentVersion: number;
              }>;
              summary.onsuccess = () =>
                summaries.put({
                  ...summary.result,
                  name: 'spline edited',
                  documentVersion: summary.result.documentVersion + 1,
                  updatedAt
                });
              tx.oncomplete = () => resolve();
              tx.onerror = () =>
                reject(tx.error ?? new Error('Store write failed'));
            });
          } finally {
            db.close();
          }
        }, projectId);
      };
      await page.goto('/');
      await libraryShown(page);
      await dropRefusedSpline(page, true);
      await expectRefusedIntoTrash(page);
      expect(edits).toBe(1);

      await page.reload();
      await libraryShown(page);
      await expect(tileNames(page)).toHaveCount(0);
      await openShelf(page, 'Trash');
      await expect(tileNames(page)).toHaveText(['spline edited']);
      await page.getByRole('button', { name: 'Restore spline edited' }).click();
      await openShelf(page, 'Projects');
      await expect(tileNames(page)).toHaveText(['spline edited']);
      await page.reload();
      await libraryShown(page);
      await expect(tileNames(page)).toHaveText(['spline edited']);
      if (place === 'another tab') {
        // The document itself, not only its tile.
        await openFirstProject(page);
        await expect(
          page.getByRole('button', { name: 'Rename project spline edited' })
        ).toBeVisible();
      }
      expect(deleted).toEqual([]);
    }
  );
}

// A save point leaves the document's version as it was, so the version alone
// would call this project untouched.
for (const account of [false, true]) {
  test(
    `a save point named while a refused import reads keeps its project${account ? ', in the account too' : ''}`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(90_000);
      if (account) await stubApi(page);
      else await stubAnonymousApi(page);
      if (account) await stubAccountLibrary(page);
      // The file is read only once the save point is made.
      await page.addInitScript(() => {
        const read = File.prototype.text;
        const released = new Promise<void>((resolve) =>
          window.addEventListener('test:read-file', () => resolve())
        );
        File.prototype.text = async function (this: File) {
          await released;
          return read.call(this);
        };
      });
      await page.goto('/');
      await libraryShown(page);
      await dropRefusedSpline(page, account);
      const rename = page.getByRole('button', {
        name: 'Rename project spline'
      });
      await expect(rename).toBeVisible();
      await page.keyboard.press('ControlOrMeta+Shift+s');
      const dialog = page.getByRole('dialog', { name: 'Name this save' });
      await dialog.getByLabel('Save name').fill('Before the outline');
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(
        page.getByText(/^Made (a )?save point/).first()
      ).toBeVisible();

      await page.evaluate(() =>
        window.dispatchEvent(new Event('test:read-file'))
      );
      await expect(page.getByText(/SPLINE \(degree 4\)/).first()).toBeVisible({
        timeout: 30_000
      });
      await page.getByTitle('Back to projects').click();
      await libraryShown(page);
      await expect(tileNames(page)).toHaveText(['spline']);
    }
  );
}

// Home shows the project's tile while it waits for the account's listing.
test(
  'a refused import keeps its project when it is opened again before the Library is listed',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    const library = await stubAccountLibrary(page);
    await page.goto('/');
    await libraryShown(page);
    // Startup reads the listing too: held before that read, it kept startup
    // from finishing, and the import never asked where to keep the project.
    await expect(
      page.getByRole('button', { name: 'New project' })
    ).toBeEnabled();
    let answerListing = () => {};
    const listing = new Promise<void>((resolve) => (answerListing = resolve));
    let answerOpening = () => {};
    const opening = new Promise<void>((resolve) => (answerOpening = resolve));
    let opened = false;
    library.onList = () => listing;
    await page.route('**/api/projects/*', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      opened = true;
      await opening;
      return route.fallback();
    });
    await dropRefusedSpline(page, true);
    await expect(tileNames(page)).toHaveText(['spline'], { timeout: 30_000 });
    await openFirstProject(page);
    await expect.poll(() => opened).toBe(true);

    // The listing answers while the project is still loading.
    const listed = page.waitForResponse(
      (response) => new URL(response.url()).pathname === '/api/projects'
    );
    answerListing();
    await listed;
    await page.waitForTimeout(500);
    answerOpening();
    await expect(
      page.getByRole('button', { name: 'Rename project spline' })
    ).toBeVisible();
    expect(library.patched).toEqual([]);
    await page.getByTitle('Back to projects').click();
    await libraryShown(page);
    await expect(tileNames(page)).toHaveText(['spline']);
  }
);

// I14: renaming meant opening the project; copies of a sample kept "Demo ·".
test(
  'a project is renamed from its tile menu, with a hint at a taken name',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    await page.goto('/');
    for (const name of ['Rename alpha', 'Rename bravo']) {
      await page.getByLabel('Project name').fill(name);
      await page.getByRole('button', { name: 'New project' }).click();
      await expect(
        page.getByRole('region', { name: '3D viewport' })
      ).toBeVisible();
      await page.getByTitle('Back to projects').click();
      await expect(page.locator('.start-screen')).toBeVisible();
    }

    await page
      .getByRole('button', { name: 'Actions for Rename alpha' })
      .click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const field = page.getByRole('textbox', { name: 'Rename Rename alpha' });
    await expect(field).toBeFocused();
    await field.fill('rename BRAVO');
    await expect(field).toHaveAccessibleDescription(
      'Another project is already called “Rename bravo”.'
    );
    await field.fill('Rename charlie');
    await field.press('Enter');
    await expect(page.locator('.start-tile-name')).toContainText([
      'Rename charlie'
    ]);
    await expect(
      page.locator('.start-tile-name', { hasText: 'Rename alpha' })
    ).toHaveCount(0);

    // Stored, not just drawn: the name survives a reload and opens with it.
    await page.reload();
    await page
      .locator('.start-tile-project', { hasText: 'Rename charlie' })
      .locator('.start-tile-open')
      .click();
    await expect(
      page.getByRole('button', { name: 'Rename project Rename charlie' })
    ).toBeVisible();
  }
);

// I14 and I17: a sample's copy was "Demo · Mounting Bracket (copy)", and a
// copy showed the bare placeholder cube until it was opened.
test('an unopened example exposes both actions and copies its original revisions', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const example = page.getByRole('button', {
    name: /^Open demo: Mounting Bracket/
  });
  const reset = page.getByRole('button', {
    name: 'Reset Mounting Bracket to the original'
  });
  const saveCopy = page.getByRole('button', {
    name: 'Save a copy of Mounting Bracket to your projects'
  });
  await expect(example).toBeEnabled();
  await expect(saveCopy).toHaveCSS('pointer-events', 'none');
  await example.hover();
  await expect(saveCopy.locator('..')).toHaveCSS('opacity', '1');
  await reset.click();
  await expect(
    page
      .locator('.toast')
      .getByText('Mounting Bracket is already at the original.')
  ).toBeVisible();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.getByRole('heading', { name: 'Example projects' }).hover();
  await expect(saveCopy.locator('..')).toHaveCSS('opacity', '0');
  await example.focus();
  await page.keyboard.press('Tab');
  await expect(saveCopy).toBeFocused();
  await expect(saveCopy.locator('..')).toHaveCSS('opacity', '1');
  await page.keyboard.press('Enter');
  const copy = page.locator('.start-tile-project', {
    hasText: 'Mounting Bracket (copy)'
  });
  await expect(copy).toHaveCount(1);
  await expect(copy).not.toContainText('Demo ·');
  await expect(copy.locator('.start-tile-thumb img')).toHaveCount(1);
  await example.hover();
  await reset.click();
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await copy.locator('.start-tile-open').click();
  await expectBodyCount(page, 1);
  await expect(
    page.getByRole('button', { name: 'Restore Rev A — L-bracket blank' })
  ).toBeVisible();
});

test('copying an edited example keeps the edits after resetting the example', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const example = page.getByRole('button', {
    name: /^Open demo: Mounting Bracket/
  });
  await example.click();
  await expectBodyCount(page, 1);
  await page
    .getByRole('button', { name: 'Rename project Mounting Bracket' })
    .click();
  const field = page.getByRole('textbox', {
    name: 'Project name',
    exact: true
  });
  await field.fill('Edited mounting bracket');
  await field.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Rename project Edited mounting bracket' })
  ).toBeVisible();

  await page.getByTitle('Back to projects').click();
  await example.hover();
  await page
    .getByRole('button', {
      name: 'Save a copy of Mounting Bracket to your projects'
    })
    .click();
  const copy = page.locator('.start-tile-project', {
    hasText: 'Edited mounting bracket (copy)'
  });
  await expect(copy).toHaveCount(1);
  await example.hover();
  await page
    .getByRole('button', { name: 'Reset Mounting Bracket to the original' })
    .click();
  await page
    .getByRole('alertdialog', { name: 'Reset the Mounting Bracket sample?' })
    .getByRole('button', { name: 'Reset sample' })
    .click();
  await expect(
    page
      .locator('.toast')
      .getByText('Reset Mounting Bracket. It opens as the original.')
  ).toBeVisible();
  await expect(copy).toHaveCount(1);
  await example.click();
  await expect(
    page.getByRole('button', { name: 'Rename project Mounting Bracket' })
  ).toBeVisible();
});

test('example actions read the working copy after another tab opens or resets it', async ({
  page,
  context
}) => {
  test.setTimeout(120_000);
  const other = await context.newPage();
  await Promise.all([stubAnonymousApi(page), stubAnonymousApi(other)]);
  await Promise.all([page.goto('/'), other.goto('/')]);
  const demo = (tab: Page) =>
    tab.getByRole('button', { name: /^Open demo: Mounting Bracket/ });
  await expect(demo(other)).toBeEnabled();
  await demo(page).click();
  await expectBodyCount(page, 1);
  await page.getByTitle('Back to projects').click();

  await demo(other).hover();
  await other
    .getByRole('button', { name: 'Reset Mounting Bracket to the original' })
    .click();
  await other
    .getByRole('alertdialog', { name: 'Reset the Mounting Bracket sample?' })
    .getByRole('button', { name: 'Reset sample' })
    .click();
  await expect(
    other
      .locator('.toast')
      .getByText('Reset Mounting Bracket. It opens as the original.')
  ).toBeVisible();

  await demo(page).hover();
  await page
    .getByRole('button', {
      name: 'Save a copy of Mounting Bracket to your projects'
    })
    .click();
  await expect(
    page.locator('.start-tile-project', { hasText: 'Mounting Bracket (copy)' })
  ).toHaveCount(1);
});

// U12 polish: Duplicate project right after a rename in the workspace named
// the copy from the library's row, which still held the old name.
test('Duplicate project right after a rename names the copy from the new name', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Copy source');
  await page.getByRole('button', { name: 'New project' }).click();
  const title = page.getByRole('button', {
    name: 'Rename project Copy source'
  });
  await expect(title).toBeVisible({ timeout: 60_000 });
  await title.click();
  const field = page.getByRole('textbox', {
    name: 'Project name',
    exact: true
  });
  await field.fill('Copy renamed');
  await field.press('Enter');
  await expect(
    page.getByRole('button', { name: 'Rename project Copy renamed' })
  ).toBeVisible();

  await page.locator('.viewer-host canvas').click();
  await page.keyboard.press('Control+k');
  await promptField(page).fill('/Duplicate project');
  await expect(
    page.getByRole('listbox', { name: 'Commands' }).getByRole('option').first()
  ).toContainText('Duplicate project');
  await page.keyboard.press('Enter');

  await page.getByTitle('Back to projects').click();
  const copies = page.locator('.start-tile-project', { hasText: '(copy)' });
  await expect(copies).toHaveCount(1, { timeout: 60_000 });
  await expect(copies).toContainText('Copy renamed (copy)');
  await expect(
    page.locator('.start-tile-project', { hasText: 'Copy source' })
  ).toHaveCount(0);
});

// 14 Nov 2026 recording: a copy made before copies carried their source's
// picture kept the placeholder until it was opened. Settings redraws it.
test(
  'Regenerate project thumbnails redraws a card this device lost',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto('/');
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .click();
    await expectBodyCount(page, 1);
    await page.getByTitle('Back to projects').click();
    await page
      .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
      .hover();
    await page
      .getByRole('button', {
        name: 'Save a copy of Mounting Bracket to your projects'
      })
      .click();
    const copy = page.locator('.start-tile-project', {
      hasText: 'Mounting Bracket (copy)'
    });
    await expect(copy.locator('.start-tile-thumb img')).toHaveCount(1);

    // Lose every card this device drew, as a copy made before the fix had.
    await page.evaluate(async () => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('openzcad-v2');
        request.onsuccess = () => resolve(request.result);
        request.onerror = () =>
          reject(request.error ?? new Error('Cache open failed'));
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = db.transaction('projectThumbnails', 'readwrite');
          tx.objectStore('projectThumbnails').clear();
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(tx.error ?? new Error('Cache clear failed'));
        });
      } finally {
        db.close();
      }
    });
    await page.reload();
    await expect(copy).toHaveCount(1);
    await expect(copy.locator('.start-tile-thumb img')).toHaveCount(0);

    await page.getByRole('button', { name: 'Open settings' }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await settings.getByRole('button', { name: 'Advanced' }).click();
    await settings.getByRole('button', { name: 'Regenerate' }).click();
    await expect(settings).toContainText(/Redrew \d+ project cards?\./, {
      timeout: 60_000
    });
    await settings.getByRole('button', { name: 'Back to projects' }).click();
    await expect(copy.locator('.start-tile-thumb img')).toHaveCount(1);
  }
);

// 14 Nov 2026: New project and then Import kept the suggested name ("Lucky
// Quokka"), and a library of them could not be searched by what they were.
test(
  'a part imported into a new project with its suggested name names it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    await page.goto('/');
    const suggested = await page.getByLabel('Project name').inputValue();
    expect(suggested).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: `Rename project ${suggested}` })
    ).toBeVisible();

    await page
      .getByLabel(/^Import STEP or /)
      .setInputFiles('samples/simple-block.stl');
    await page
      .getByRole('dialog', { name: 'Units for simple-block.stl' })
      .getByRole('button', { name: 'Import in millimeters' })
      .click();
    await expectBodyCount(page, 1);
    await expect(
      page.getByRole('button', { name: 'Rename project simple-block' })
    ).toBeVisible();
  }
);

test('a part imported into a project someone named keeps that name', async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Gearbox lid');
  await page.getByRole('button', { name: 'New project' }).click();
  await page
    .getByLabel(/^Import STEP or /)
    .setInputFiles('samples/simple-block.stl');
  await page
    .getByRole('dialog', { name: 'Units for simple-block.stl' })
    .getByRole('button', { name: 'Import in millimeters' })
    .click();
  await expectBodyCount(page, 1);
  await expect(
    page.getByRole('button', { name: 'Rename project Gearbox lid' })
  ).toBeVisible();
});

// Review of #1512: a rename kept the size of the version before it, and a
// duplicate read "Not measured yet", until the library was next listed.
test(
  'a renamed or duplicated project shows its own size at once',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Size alpha');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('region', { name: '3D viewport' })
    ).toBeVisible();
    await page.getByTitle('Back to projects').click();
    await expect(page.locator('.start-screen')).toBeVisible();
    await page.getByRole('button', { name: 'List' }).click();

    const size = (name: string) =>
      page
        .locator('.start-tile-project')
        .filter({
          has: page.locator('.start-tile-name', {
            hasText: new RegExp(`^${name}$`)
          })
        })
        .locator('data.start-tile-size');
    const bytes = async (name: string) =>
      Number(await size(name).getAttribute('value'));

    await expect(size('Size alpha')).toHaveCount(1);
    const before = await bytes('Size alpha');
    expect(before).toBeGreaterThan(0);

    const renamedName = 'Size alpha with a longer name';
    await page.getByRole('button', { name: 'Actions for Size alpha' }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const field = page.getByRole('textbox', { name: 'Rename Size alpha' });
    await field.fill(renamedName);
    await field.press('Enter');
    // A longer name and one more undo entry: a larger document, shown at once.
    await expect(size(renamedName)).toHaveCount(1);
    await expect.poll(() => bytes(renamedName)).toBeGreaterThan(before);
    const renamed = await bytes(renamedName);

    await page
      .getByRole('button', { name: `Actions for ${renamedName}` })
      .click();
    await page
      .getByRole('menuitem', { name: 'Duplicate', exact: true })
      .click();
    const copyName = `${renamedName} \\(copy\\)`;
    await expect(size(copyName)).toHaveCount(1);
    const copied = await bytes(copyName);
    expect(copied).toBeGreaterThan(0);

    // What the device stored agrees with what the rows showed.
    await page.reload();
    await expect(size(copyName)).toHaveCount(1);
    expect(await bytes(renamedName)).toBe(renamed);
    expect(await bytes(copyName)).toBe(copied);
  }
);
