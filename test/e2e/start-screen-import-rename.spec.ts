import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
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
// "No geometry", one more each time.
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

for (const account of [false, true]) {
  test(
    `a Library DXF import with nothing to sketch leaves no project behind${account ? ' in the account' : ''}`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(90_000);
      if (account) await stubApi(page);
      else await stubAnonymousApi(page);
      // The account's copy is destroyed too, not just this device's.
      const destroyed: [string, unknown][] = [];
      page.on('request', (request) => {
        const { pathname } = new URL(request.url());
        if (
          request.method() === 'DELETE' &&
          pathname.startsWith('/api/projects/')
        )
          destroyed.push([pathname, request.postDataJSON()]);
      });
      await page.goto('/');
      await page.getByLabel('Project name').fill('Existing part');
      await page.getByRole('button', { name: 'New project' }).click();
      await expect(
        page.getByRole('button', { name: 'Rename project Existing part' })
      ).toBeVisible();
      await page.getByTitle('Back to projects').click();
      await expect(
        page.locator('.start-screen > .file-drop-target')
      ).toHaveCount(1);
      const tiles = page.locator('.start-tile-project');
      await expect(tiles).toHaveCount(1);

      expect(
        await dropOnStartScreen(page, 'spline.dxf', DEGREE_FOUR_SPLINE_DXF)
      ).toBe(false);
      let spline: {
        projectId: string;
        version: number;
        storedAt: string;
      } | null = null;
      if (account) {
        const created = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/projects' &&
            response.request().method() === 'POST'
        );
        await page
          .getByRole('dialog', { name: 'Where should spline be kept?' })
          .getByRole('button', { name: 'Save to my account' })
          .click();
        const body = (await (await created).json()) as {
          project: { updatedAt: string };
          document: { projectId: string; name: string; version: number };
        };
        expect(body.document.name).toBe('spline');
        spline = { ...body.document, storedAt: body.project.updatedAt };
      }
      // Back on the Library with the importer's own reason.
      await expect(page.locator('.toast.warning')).toContainText(
        'SPLINE (degree 4)',
        { timeout: 30_000 }
      );
      await expect(page.locator('.start-screen')).toBeVisible();
      await expect(tiles).toHaveCount(1);
      await expect(tiles).toContainText(['Existing part']);
      await expect(
        page.locator('.start-tile-name', { hasText: 'spline' })
      ).toHaveCount(0);
      // Exactly the project made for the file, never the one before it, and
      // only while the account holds it as it was made (#3159).
      expect(destroyed).toEqual(
        spline
          ? [
              [
                `/api/projects/${encodeURIComponent(spline.projectId)}`,
                {
                  expectedVersion: spline.version,
                  expectedUpdatedAt: spline.storedAt
                }
              ]
            ]
          : []
      );

      // Nothing was saved either: a reload lists the same one project.
      await page.reload();
      await expect(page.locator('.start-screen')).toBeVisible();
      await expect(tiles).toHaveCount(1);
      await expect(tiles).toContainText(['Existing part']);
    }
  );
}

// #3159: the cleanup above read the saved version, then deleted both copies
// whatever they had become. Here the edit is saved while the account DELETE
// is under way, after everything the page itself could have checked.
for (const place of ['another device', 'another tab'] as const) {
  test(
    `a refused Library import keeps its project once ${place} edits it`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      test.setTimeout(90_000);
      await stubApi(page);
      let deletions = 0;
      await page.route('**/api/projects/*', async (route) => {
        if (route.request().method() !== 'DELETE') return route.fallback();
        const body = route.request().postDataJSON() as {
          expectedVersion: number;
        } | null;
        if (place === 'another tab') {
          await page.evaluate(
            async (projectId) => {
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
                  const document = projects.get(projectId) as IDBRequest<
                    { version: number } | undefined
                  >;
                  document.onsuccess = () => {
                    // Already deleted: there is nothing left to edit.
                    if (!document.result) return;
                    projects.put({
                      ...document.result,
                      name: 'spline edited',
                      version: document.result.version + 1
                    });
                  };
                  const summary = summaries.get(projectId) as IDBRequest<
                    { documentVersion: number } | undefined
                  >;
                  summary.onsuccess = () => {
                    if (!summary.result) return;
                    summaries.put({
                      ...summary.result,
                      name: 'spline edited',
                      documentVersion: summary.result.documentVersion + 1
                    });
                  };
                  tx.oncomplete = () => resolve();
                  tx.onerror = () =>
                    reject(tx.error ?? new Error('Store write failed'));
                });
              } finally {
                db.close();
              }
            },
            decodeURIComponent(
              new URL(route.request().url()).pathname.split('/').at(-1)!
            )
          );
        }
        await (place === 'another tab'
          ? route.fulfill({ status: 204 })
          : route.fulfill({
              status: 409,
              json: {
                error: 'The project has a newer remote revision.',
                code: 'REVISION_CONFLICT',
                currentVersion: (body?.expectedVersion ?? 0) + 1
              }
            }));
        deletions += 1;
      });
      await page.goto('/');
      await expect(
        page.locator('.start-screen > .file-drop-target')
      ).toHaveCount(1);
      expect(
        await dropOnStartScreen(page, 'spline.dxf', DEGREE_FOUR_SPLINE_DXF)
      ).toBe(false);
      await page
        .getByRole('dialog', { name: 'Where should spline be kept?' })
        .getByRole('button', { name: 'Save to my account' })
        .click();
      await expect.poll(() => deletions, { timeout: 30_000 }).toBe(1);
      await expect(page.locator('.start-screen')).toBeVisible();
      await expect(
        page.getByText('Its empty project could not be removed')
      ).toHaveCount(0);

      // Still on this device, as last saved: a reload lists it.
      await page.reload();
      await expect(page.locator('.start-screen')).toBeVisible();
      await expect(page.locator('.start-tile-project')).toHaveCount(1);
      await expect(page.locator('.start-tile-name')).toHaveText(
        place === 'another tab' ? 'spline edited' : 'spline'
      );
    }
  );
}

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
    page.getByText('Mounting Bracket is already at the original.')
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
    .getByRole('button', { name: 'Rename project Demo · Mounting Bracket' })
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
    page.getByText('Reset Mounting Bracket. It opens as the original.')
  ).toBeVisible();
  await expect(copy).toHaveCount(1);
  await example.click();
  await expect(
    page.getByRole('button', { name: 'Rename project Demo · Mounting Bracket' })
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
    other.getByText('Reset Mounting Bracket. It opens as the original.')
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
