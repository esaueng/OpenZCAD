import {
  addPrimitiveFeature,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { GeometryWorkerRequest } from '../../apps/web/src/worker/geometryWorker';
import {
  test,
  expect,
  expectBodyCount,
  stubApi,
  stubAnonymousApi
} from './openzcad-fixtures';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

for (const width of [1440, 390]) {
  test(`new project immediately shows progress while account creation is pending at ${width}px`, async ({
    page
  }) => {
    await page.setViewportSize({ width, height: 900 });
    await stubApi(page);
    await page.goto('/');
    await expect(page).toHaveTitle('OpenZCAD');
    expect(new URL(page.url()).pathname).toBe('/');
    await page.getByLabel('Project name').fill('New blank project');
    // The library offers New project once its first account read is in.
    // Holding the session before then would hold that read as well, and
    // New project would stay disabled behind its own held response.
    await expect(
      page.getByRole('button', { name: 'New project', exact: true })
    ).toBeEnabled();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    const session = deferred();
    const create = deferred();
    let configRequested = false;
    let createRequests = 0;
    let viewerRequested = false;
    page.on('request', (request) => {
      if (/\/assets\/ViewerShell-[^/]+\.js$/.test(request.url()))
        viewerRequested = true;
    });
    await page.route('**/api/session', async (route) => {
      await session.promise;
      await route.fallback();
    });
    await page.route('**/api/e2ee/config', async (route) => {
      configRequested = true;
      await route.fulfill({ json: { enabled: false } });
    });
    await page.route('**/api/projects', async (route) => {
      if (route.request().method() === 'POST') {
        createRequests++;
        await create.promise;
      }
      await route.fallback();
    });
    try {
      await page
        .getByRole('button', { name: 'New project', exact: true })
        .click();
      // The account session is still held: feedback cannot depend on any
      // account round-trip, and independent configuration must start too.
      await expect(
        page.getByRole('status', { name: 'Creating project' })
      ).toContainText('New blank project');
      await expect(page.getByText('Creating your project')).toBeVisible();
      await expect(
        page.getByRole('button', { name: 'New project', exact: true })
      ).toHaveCount(0);
      await expect.poll(() => configRequested).toBe(true);
      await expect.poll(() => viewerRequested).toBe(true);
      session.resolve();
      await expect.poll(() => createRequests).toBe(1);
      await expect(
        page.getByRole('status', { name: 'Creating project' })
      ).toBeVisible();
      if (process.env.OZ_CREATE_SCREENSHOTS)
        await page.screenshot({
          path: `${process.env.OZ_CREATE_SCREENSHOTS}/new-project-${width}-loading.png`
        });
    } finally {
      session.resolve();
      create.resolve();
    }
    await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
      timeout: 30_000
    });
    await expect(page.locator('.breadcrumb')).toContainText(
      'New blank project'
    );
    await expect(
      page.getByRole('combobox', { name: 'Search commands' })
    ).toBeVisible();
    await expect(
      page.getByRole('status', { name: 'Creating project' })
    ).toHaveCount(0);
    expect(createRequests).toBe(1);
    expect(errors).toEqual([]);
    if (process.env.OZ_CREATE_SCREENSHOTS)
      await page.screenshot({
        path: `${process.env.OZ_CREATE_SCREENSHOTS}/new-project-${width}-ready.png`
      });
  });
}

test('refused creation returns to the library with the error and allows retry', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Retry project');
  await page.route('**/api/e2ee/config', (route) =>
    route.fulfill({ json: { enabled: false } })
  );
  let refuse = true;
  await page.route('**/api/projects', (route) =>
    refuse && route.request().method() === 'POST'
      ? route.fulfill({
          status: 400,
          json: { error: 'Creation refused for this test.' }
        })
      : route.fallback()
  );
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(page.getByText('Creation refused for this test.')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'New project', exact: true })
  ).toBeEnabled();
  refuse = false;
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
    timeout: 30_000
  });
});

test('canceling a pending creation keeps a late response from opening the workspace', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Canceled blank');
  const gate = deferred();
  let requested = false;
  await page.route('**/api/projects', async (route) => {
    if (route.request().method() === 'POST') {
      requested = true;
      await gate.promise;
    }
    await route.fallback();
  });
  try {
    await page
      .getByRole('button', { name: 'New project', exact: true })
      .click();
    await expect.poll(() => requested).toBe(true);
    await page
      .getByRole('button', { name: 'Back to projects', exact: true })
      .click();
    await expect(
      page.getByRole('button', { name: 'New project', exact: true })
    ).toBeEnabled();
    const response = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname === '/api/projects'
    );
    gate.resolve();
    await response;
    // A second create proves the stale navigation has released its busy owner.
    await page.getByLabel('Project name').fill('After cancellation');
    await page
      .getByRole('button', { name: 'New project', exact: true })
      .click();
    await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
      timeout: 30_000
    });
    await expect(page.locator('.breadcrumb')).toContainText(
      'After cancellation'
    );
  } finally {
    gate.resolve();
  }
});

// #2408: a session request that never settled kept New project disabled for
// as long as it stayed open, though a device-only project needs no account.
test(
  'a session request that never answers still lets a local project start',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    const never = new Promise<void>(() => undefined);
    let sessionRequests = 0;
    await page.route('**/api/session', async (route) => {
      sessionRequests++;
      await never;
      await route.fallback();
    });
    let createdInAccount = false;
    page.on('request', (request) => {
      if (
        request.method() === 'POST' &&
        new URL(request.url()).pathname === '/api/projects'
      )
        createdInAccount = true;
    });
    try {
      await page.goto('/');
      await expect.poll(() => sessionRequests).toBeGreaterThan(0);
      // Past the session check's deadline (8 s) the shelf treats the account
      // as unreachable, never as signed out, and local work can start.
      await expect(
        page.getByRole('button', { name: 'New project', exact: true })
      ).toBeEnabled({ timeout: 20_000 });
      await page.getByLabel('Project name').fill('Stalled session part');
      await page
        .getByRole('button', { name: 'New project', exact: true })
        .click();
      await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
        timeout: 30_000
      });
      await expect(page.locator('.breadcrumb')).toContainText(
        'Stalled session part'
      );
      expect(createdInAccount).toBe(false);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  }
);

// The startup check's deadline must not undo an account another read
// confirmed while it waited (closing Settings refreshes the connection): not
// its session, not its shelf, and not by waiting on an account request of
// its own.
test(
  'a session confirmed while the startup check hangs stays signed in past its deadline',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    const never = new Promise<void>(() => undefined);
    let sessionRequests = 0;
    await page.route('**/api/session', async (route) => {
      sessionRequests++;
      if (sessionRequests === 1) await never;
      await route.fallback();
    });
    // The confirming read lists the account; any later listing stalls.
    let listings = 0;
    await page.route('**/api/projects', async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      listings++;
      if (listings > 1) await never;
      await route.fulfill({
        json: {
          projects: [
            {
              projectId: 'proj_account_only',
              name: 'Account only part',
              revisionCount: 1,
              updatedAt: new Date().toISOString()
            }
          ]
        }
      });
    });
    try {
      await page.goto('/');
      await expect.poll(() => sessionRequests).toBe(1);
      await page
        .getByRole('button', { name: 'Open settings', exact: true })
        .click();
      await page
        .getByRole('button', { name: /Back to workspace|Close settings/ })
        .click();
      await expect.poll(() => sessionRequests).toBeGreaterThan(1);
      await expect.poll(() => listings).toBe(1);
      // Past the first check's deadline (8 s) the Library is ready, still
      // signed in, and still shows the account's projects.
      await expect(
        page.getByRole('button', { name: 'New project', exact: true })
      ).toBeEnabled({ timeout: 20_000 });
      await page.waitForTimeout(500);
      await expect(page.getByText('Account only part')).toBeVisible();
      await expect(
        page.getByText('Cloud unavailable', { exact: true })
      ).toHaveCount(0);
      await expect(
        page.getByText('On this device only', { exact: true })
      ).toHaveCount(0);
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
    }
  }
);

test('a signed-out blank project opens locally without account creation', async ({
  page
}) => {
  await stubAnonymousApi(page);
  let createdInAccount = false;
  page.on('request', (request) => {
    if (
      request.method() === 'POST' &&
      new URL(request.url()).pathname === '/api/projects'
    )
      createdInAccount = true;
  });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Local blank');
  await page.getByRole('button', { name: 'New project', exact: true }).click();
  await expect(page.locator('.workspace-reveal')).toHaveClass(/is-ready/, {
    timeout: 30_000
  });
  await expect(page.locator('.breadcrumb')).toContainText('Local blank');
  expect(createdInAccount).toBe(false);
});

test(
  'opening a saved model starts one rebuild before viewport setup',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const model = addPrimitiveFeature(
      createProjectDocument('Saved box', toUserId('user_e2e')),
      {
        name: 'Stock',
        primitiveKind: 'box',
        dimensions: { width: 20, height: 10, depth: 5 }
      }
    );
    await stubApi(page);
    await page.route('**/api/projects', (route) =>
      route.fulfill({
        json: {
          projects: [
            {
              projectId: model.projectId,
              name: model.name,
              revisionCount: 1,
              updatedAt: new Date().toISOString()
            }
          ]
        }
      })
    );
    await page.route('**/api/projects/' + model.projectId, (route) =>
      route.fulfill({ json: model })
    );
    await page.route(
      '**/api/projects/' + model.projectId + '/version',
      (route) => route.fulfill({ json: { documentVersion: model.version } })
    );
    await page.addInitScript((projectId) => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message: unknown, options?) {
        const request = message as GeometryWorkerRequest | null;
        if (
          request?.type === 'sync' &&
          !request.requestId &&
          request.document.projectId === projectId
        )
          performance.mark('test:opening-sync', {
            detail: request.persistSession
          });
        post.call(this, message, options as StructuredSerializeOptions);
      };
    }, model.projectId);

    await page.goto('/');
    await page
      .getByRole('button', { name: /^Saved box/ })
      .and(page.locator('.start-tile-open'))
      .click();
    await expectBodyCount(page, 1);
    await page.waitForFunction(
      () => performance.getEntriesByName('oz:model-visible').length > 0
    );
    const result = await page.evaluate(() => {
      const posts = performance.getEntriesByName(
        'test:opening-sync'
      ) as PerformanceMark[];
      const [init] = performance.getEntriesByName('oz:viewer.init:begin');
      return {
        policies: posts.map((mark) => mark.detail === true),
        beforeSetup: Boolean(
          init && posts[0] && posts[0].startTime <= init.startTime
        )
      };
    });
    expect(result).toEqual({ policies: [true], beforeSetup: true });
  }
);
