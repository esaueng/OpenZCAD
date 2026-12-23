import type { Dialog, Page, Request } from '@playwright/test';
import type { ProjectDocument } from '@openzcad/shared';
import {
  installAnonymousShareRoutes,
  ownerWithShareLink
} from './encrypted-share-links-fixtures';
import {
  WORKSPACE_SESSION_STORAGE_KEY,
  createPrimitiveInPlace,
  createProject,
  expect,
  expectBodyCount,
  stubApi,
  test,
  pressTool
} from './openzcad-fixtures';

const SAVE_BUDGET_MS = process.env.CI ? 30_000 : 10_000;

/**
 * Reload the real page, cancelling any native warning. Edge can leave the
 * Playwright reload command pending after cancellation, so observe the actual
 * browser outcome instead of waiting on that command's navigation promise.
 */
async function attemptReload(page: Page): Promise<boolean> {
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  type Departure = { dialog: Dialog } | { loaded: true };
  let onDialog!: (dialog: Dialog) => void;
  let onLoad!: () => void;
  let onRequestFailed!: (request: Request) => void;
  let timer!: ReturnType<typeof setTimeout>;
  const outcome = new Promise<Departure>((resolve, reject) => {
    onDialog = (dialog) => resolve({ dialog });
    onLoad = () => resolve({ loaded: true });
    onRequestFailed = (request) => {
      if (
        request.isNavigationRequest() &&
        request.frame() === page.mainFrame()
      ) {
        reject(
          new Error(
            `Reload failed: ${request.failure()?.errorText ?? 'unknown navigation failure'}`
          )
        );
      }
    };
    page.on('dialog', onDialog);
    page.on('load', onLoad);
    page.on('requestfailed', onRequestFailed);
    timer = setTimeout(
      () =>
        reject(
          new Error('Reload produced neither a load nor a native warning.')
        ),
      SAVE_BUDGET_MS
    );
  });
  let result: Departure;
  try {
    // The timer lets evaluation return before native beforeunload runs. This
    // is an actual reload, not a synthetic lifecycle event or app hook.
    await page.evaluate(() => {
      window.setTimeout(() => window.location.reload(), 0);
    });
    result = await outcome;
  } finally {
    clearTimeout(timer);
    page.off('dialog', onDialog);
    page.off('load', onLoad);
    page.off('requestfailed', onRequestFailed);
  }
  if ('dialog' in result) {
    const type = result.dialog.type();
    await result.dialog.dismiss();
    expect(type).toBe('beforeunload');
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(timeOrigin);
    return true;
  }
  expect(await page.evaluate(() => performance.timeOrigin)).not.toBe(
    timeOrigin
  );
  return false;
}

async function prepareLocalBox(page: Page, name: string) {
  await stubApi(page);
  await page.route('**/api/session', (route) => route.fulfill({ json: null }));
  await createProject(page, name);
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  await expect(
    page.getByRole('status', { name: 'Local only', exact: true })
  ).toBeVisible({ timeout: SAVE_BUDGET_MS });
  await expect
    .poll(async () => (await storedProject(page))?.featureOrder.length)
    .toBe(1);
}

async function expectBoxAndSphere(page: Page) {
  await expectBodyCount(page, 2);
  await expect(
    page.getByRole('heading', { name: 'History 2', exact: true })
  ).toBeVisible();
  await expect(
    page.locator('.feature-row-main', { hasText: 'Box' })
  ).toHaveCount(1);
  await expect(
    page.locator('.feature-row-main', { hasText: 'Sphere' })
  ).toHaveCount(1);
}

/** Reads the committed document, independently of the workspace save chip. */
async function storedProject(
  page: Page,
  name?: string
): Promise<ProjectDocument | null> {
  return page.evaluate(
    (projectName) =>
      new Promise<ProjectDocument | null>((resolve, reject) => {
        const open = indexedDB.open('openzcad-v2');
        open.onerror = () =>
          reject(open.error ?? new Error('IndexedDB could not open.'));
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('projects', 'readonly');
          const all = transaction.objectStore('projects').getAll();
          let document: ProjectDocument | null = null;
          all.onsuccess = () => {
            document =
              (all.result as ProjectDocument[]).find(
                (project) =>
                  projectName === null || project.name === projectName
              ) ?? null;
          };
          transaction.oncomplete = () => {
            database.close();
            resolve(document);
          };
          transaction.onabort = () => {
            database.close();
            reject(transaction.error ?? new Error('Project read aborted.'));
          };
        };
      }),
    name ?? null
  );
}

async function openSameProject(
  contender: Page,
  { projectId, name }: ProjectDocument,
  holdClaim = false,
  handoff = false
) {
  await stubApi(contender);
  await contender.route('**/api/session', (route) =>
    route.fulfill({ json: null })
  );
  await contender.addInitScript(
    ({ projectId, key, holdClaim, handoff }) => {
      sessionStorage.setItem(
        key,
        JSON.stringify({
          version: 1,
          activeProjectId: projectId,
          views: {}
        })
      );
      // These cases are about a tab that does not own the project. Without a
      // channel to the owner a tab cannot ask for it, and keeps waiting
      // read-only — the state a handoff the owner refuses also leaves.
      if (!handoff) Reflect.deleteProperty(window, 'BroadcastChannel');
      if (!holdClaim) return;
      // Hold the first ownership answer until the workspace has accepted
      // an edit and the user tries to leave. The native lock still decides
      // who owns the project.
      const request = navigator.locks.request.bind(navigator.locks);
      let release: () => void = () => undefined;
      const ready = new Promise<void>((resolve) => {
        release = resolve;
      });
      const fixtureWindow = window as typeof window & {
        releaseProjectClaim: () => void;
      };
      fixtureWindow.releaseProjectClaim = release;
      navigator.locks.request = function <T>(
        lockName: string,
        options: LockOptions | LockGrantedCallback<T>,
        callback?: LockGrantedCallback<T>
      ) {
        if (!callback)
          return request(lockName, options as LockGrantedCallback<T>);
        const settings = options as LockOptions;
        if (
          lockName === `openzcad-project:${projectId}` &&
          settings.ifAvailable
        ) {
          return ready.then(() => request(lockName, settings, callback));
        }
        return request(lockName, settings, callback);
      };
    },
    { projectId, key: WORKSPACE_SESSION_STORAGE_KEY, holdClaim, handoff }
  );
  await contender.goto('/');
  await expect(
    contender.getByRole('banner').getByText(name, { exact: true })
  ).toBeVisible({ timeout: 30_000 });
}

for (const [scenario, title] of [
  [
    'home',
    'keeps a recovery copy before leaving when another tab owns the project'
  ],
  [
    'promotion',
    'preserves both edits after the previous owner saves and closes'
  ],
  [
    'encrypted-share',
    'returns to the project when recovery fails while opening an encrypted link'
  ]
] as const) {
  test(title, async ({ browser, page }) => {
    const shareOwner =
      scenario === 'encrypted-share' ? await ownerWithShareLink(browser) : null;
    const name = 'Claim recovery';
    await prepareLocalBox(page, name);
    const original = (await storedProject(page, name))!;
    let boxThumbnail: string | null = null;
    if (scenario === 'home') {
      await page.getByTitle('Back to projects', { exact: true }).click();
      const tile = page.locator('.start-tile').filter({
        has: page.getByText(name, { exact: true })
      });
      const image = tile.locator('.start-tile-thumb img');
      await expect(image).toHaveAttribute('src', /^data:image\/webp;base64,/);
      boxThumbnail = await image.getAttribute('src');
      await tile.locator('.start-tile-open').click();
      await expectBodyCount(page, 1);
    }
    const contender = await page.context().newPage();
    try {
      if (shareOwner) {
        await installAnonymousShareRoutes(page.context(), shareOwner.server);
      }
      await openSameProject(contender, original, true);
      await createPrimitiveInPlace(contender, 'sphere');
      await expectBodyCount(contender, 2);
      if (scenario !== 'home') {
        await contender.evaluate((recoveryName) => {
          const put = IDBObjectStore.prototype.put;
          const fixtureWindow = window as typeof window & {
            restoreRecoveryWrites: () => void;
          };
          fixtureWindow.restoreRecoveryWrites = () => {
            IDBObjectStore.prototype.put = put;
          };
          IDBObjectStore.prototype.put = function (
            this: IDBObjectStore,
            value: unknown,
            key?: IDBValidKey
          ) {
            if (
              this.name === 'projects' &&
              (value as ProjectDocument).name === recoveryName
            ) {
              throw new DOMException(
                'Test device storage is full.',
                'QuotaExceededError'
              );
            }
            return key === undefined
              ? put.call(this, value)
              : put.call(this, value, key);
          };
        }, `${name} (copy)`);
      }
      // Observe the actual close request even if the worker has no cache
      // support. A recovery copy never authorizes a flush under the old id.
      const closeRequests = await contender.evaluateHandle(() => {
        const requests: (string | null)[] = [];
        const send = Worker.prototype.postMessage;
        Worker.prototype.postMessage = function (message, transfer) {
          const input = message as {
            type?: string;
            requestId?: string;
            saveSessionFor?: string;
          };
          if (input?.type === 'cancel' && input.requestId === undefined)
            requests.push(input.saveSessionFor ?? null);
          return send.call(this, message, transfer as StructuredSerializeOptions);
        };
        return requests;
      });
      const home = contender.getByTitle('Back to projects', { exact: true });
      if (shareOwner) {
        await contender.evaluate((hash) => {
          window.location.hash = hash;
        }, new URL(shareOwner.link).hash);
      } else {
        await home.click();
      }
      await expect(
        contender.getByRole('button', { name: 'New project', exact: true })
      ).toHaveCount(0);
      await contender.evaluate(() =>
        (
          window as typeof window & { releaseProjectClaim: () => void }
        ).releaseProjectClaim()
      );
      let ownerVersion = original.featureOrder;
      if (scenario !== 'home') {
        await expect(
          contender.getByText(/Export it, or try again\./)
        ).toBeVisible({ timeout: SAVE_BUDGET_MS });
        await expectBoxAndSphere(contender);
        await expect(
          contender.getByRole('status', { name: 'Not saved', exact: true })
        ).toBeVisible();
        if (shareOwner) {
          expect(new URL(contender.url()).hash).toBe('');
          await expect(
            contender.getByRole('main', { name: 'Shared model' })
          ).toHaveCount(0);
        }
      }
      if (scenario === 'promotion') {
        await createPrimitiveInPlace(page, 'cylinder');
        await expect
          .poll(
            async () => (await storedProject(page, name))?.featureOrder.length
          )
          .toBe(2);
        ownerVersion = (await storedProject(page, name))!.featureOrder;
        await page.close();
        await expect
          .poll(() =>
            contender.evaluate(async (lockName) => {
              const { held } = await navigator.locks.query();
              return held?.some((lock) => lock.name === lockName) ?? false;
            }, `openzcad-project:${original.projectId}`)
          )
          .toBe(true);
      }
      if (scenario !== 'home') {
        await contender.evaluate(() =>
          (
            window as typeof window & { restoreRecoveryWrites: () => void }
          ).restoreRecoveryWrites()
        );
        await home.click();
      }
      await expect(
        contender.getByRole('button', { name: 'New project', exact: true })
      ).toBeVisible({ timeout: SAVE_BUDGET_MS });
      const recoveryName = `${name} (copy)`;
      await expect(
        contender.getByText(recoveryName, { exact: true })
      ).toBeVisible();
      if (boxThumbnail) {
        const cardImage = (projectName: string) =>
          contender
            .locator('.start-tile')
            .filter({ has: contender.getByText(projectName, { exact: true }) })
            .locator('.start-tile-thumb img');
        await expect(cardImage(recoveryName)).toHaveAttribute(
          'src',
          /^data:image\/webp;base64,/
        );
        await expect(cardImage(name)).toHaveAttribute('src', boxThumbnail);
        await expect(cardImage(recoveryName)).not.toHaveAttribute(
          'src',
          boxThumbnail
        );
      }
      await expect.poll(() => closeRequests.jsonValue()).toEqual([null]);
      const recovery = await storedProject(contender, recoveryName);
      expect(recovery?.projectId).toBeTruthy();
      expect(recovery?.projectId).not.toBe(original.projectId);
      expect(recovery?.featureOrder).toHaveLength(2);
      expect(recovery?.featureOrder[0]).toBe(original.featureOrder[0]);
      if (scenario === 'promotion') {
        expect(recovery?.featureOrder[1]).not.toBe(ownerVersion[1]);
      }
      expect((await storedProject(contender, name))?.featureOrder).toEqual(
        ownerVersion
      );
    } finally {
      await contender.close();
      await shareOwner?.context.close();
    }
  });
}

test('carries each tab’s edits and undo history to the tab the user switches to', async ({
  page
}) => {
  const name = 'Tab handoff';
  await prepareLocalBox(page, name);
  const original = (await storedProject(page, name))!;
  const second = await page.context().newPage();
  try {
    // Opening the project in a second tab moves editing there.
    await openSameProject(second, original, false, true);
    await expect(
      second.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeEnabled();
    await expect(
      page.getByRole('button', { name: /^Box.*open in another tab/ })
    ).toBeDisabled();
    await createPrimitiveInPlace(second, 'sphere');
    await expectBodyCount(second, 2);
    await expect
      .poll(
        async () => (await storedProject(second, name))?.featureOrder.length
      )
      .toBe(2);
    // The first tab shows the second tab's Sphere without a reload.
    await expectBodyCount(page, 2);

    // Working in the first tab takes editing back, Sphere included, and
    // undo there reaches the step the other tab made.
    await expect(
      page.locator('.workspace-toast-body [role="status"]')
    ).toContainText('Editing moved to another tab.');
    await page.keyboard.press('Shift');
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeEnabled();
    // The tab editing again no longer says editing moved away.
    await expect(page.getByText('Editing moved to another tab.')).toHaveCount(
      0
    );
    await page.keyboard.press('ControlOrMeta+z');
    await expectBodyCount(page, 1);
    await expect
      .poll(async () => (await storedProject(page, name))?.featureOrder.length)
      .toBe(1);
    await expectBodyCount(second, 1);
  } finally {
    await second.close();
  }
});

test('says how to edit here when the tab editing the project never answers', async ({
  page
}) => {
  // A tab loaded before tabs could hand editing over listens on no channel:
  // it keeps the project, and the tab asking for it must say what to do.
  await page.addInitScript(() =>
    Reflect.deleteProperty(window, 'BroadcastChannel')
  );
  const name = 'Unanswered handoff';
  await prepareLocalBox(page, name);
  const original = (await storedProject(page, name))!;
  const second = await page.context().newPage();
  try {
    await openSameProject(second, original, false, true);
    const status = second.locator('.workspace-toast-body [role="status"]');
    // Pressing a disabled tool asks again, and says so while it waits.
    await second
      .getByRole('button', { name: /^Box.*open in another tab/ })
      .click({ force: true });
    await expect(status).toContainText('Moving editing to this tab');
    await expect(status).toContainText('Reload or close it to edit here.', {
      timeout: 15_000
    });
    await expect(
      second.getByRole('button', { name: /^Box.*open in another tab/ })
    ).toBeDisabled();
    // The tab that kept the project still edits it.
    await expect(
      page.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeEnabled();
  } finally {
    await second.close();
  }
});

/**
 * Opens `original` in a second tab of `owner`'s context, asks the owner for
 * it, and — the owner never answering — takes editing over from it.
 */
async function takeOverFromSilentOwner(
  owner: Page,
  original: ProjectDocument
): Promise<Page> {
  const second = await owner.context().newPage();
  await openSameProject(second, original, false, true);
  const status = second.locator('.workspace-toast-body [role="status"]');
  await second
    .getByRole('button', { name: /^Box.*open in another tab/ })
    .click({ force: true });
  await expect(status).toContainText('Reload or close it to edit here.', {
    timeout: 15_000
  });
  // Reached by keyboard too: moving focus to it does not ask again.
  const takeOver = second.getByRole('button', {
    name: 'Take over editing',
    exact: true
  });
  await takeOver.focus();
  await second.keyboard.press('Shift+Tab');
  await second.keyboard.press('Tab');
  await expect(takeOver).toBeVisible();
  await takeOver.click();
  const confirm = second.getByRole('alertdialog', {
    name: 'Take over editing in this tab?'
  });
  await expect(confirm).toContainText("edits it hasn't saved yet may be lost");
  await confirm
    .getByRole('button', { name: 'Take over editing', exact: true })
    .click();
  await expect(confirm).toHaveCount(0);
  await expect(second.getByRole('button', { name: /^Box \(B\)/ })).toBeEnabled({
    timeout: SAVE_BUDGET_MS
  });
  return second;
}

test('takes over editing from a tab that never answers', async ({ page }) => {
  // The owner listens on no channel, as a tab loaded before tabs could hand
  // editing over: only taking the project from it lets this tab edit.
  await page.addInitScript(() =>
    Reflect.deleteProperty(window, 'BroadcastChannel')
  );
  const name = 'Taken over';
  await prepareLocalBox(page, name);
  const original = (await storedProject(page, name))!;
  const second = await takeOverFromSilentOwner(page, original);
  try {
    await expect(
      second.locator('.workspace-toast-body [role="status"]')
    ).not.toContainText('Reload or close it');
    await createPrimitiveInPlace(second, 'sphere');
    await expectBodyCount(second, 2);
    await expect
      .poll(
        async () => (await storedProject(second, name))?.featureOrder.length
      )
      .toBe(2);
    // The owner runs this build: it hears of the takeover from its lock,
    // with no channel, and stops editing.
    await expect(
      page.locator('.workspace-toast-body [role="status"]')
    ).toContainText('Another tab took over editing.');
    await expect(
      page.getByRole('button', { name: /^Box.*open in another tab/ })
    ).toBeDisabled();
  } finally {
    await second.close();
  }
});

test('keeps an unsaved edit apart when another tab takes the project over', async ({
  page
}) => {
  await page.addInitScript(() =>
    Reflect.deleteProperty(window, 'BroadcastChannel')
  );
  const name = 'Taken with an edit';
  await prepareLocalBox(page, name);
  const original = (await storedProject(page, name))!;
  // The owner's next device save of the project fails, so its Sphere is
  // still unsaved when the project is taken from it.
  await page.evaluate((projectId) => {
    const put = IDBObjectStore.prototype.put;
    const fixtureWindow = window as typeof window & {
      restoreProjectWrites: () => void;
    };
    fixtureWindow.restoreProjectWrites = () => {
      IDBObjectStore.prototype.put = put;
    };
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey
    ) {
      if (
        this.name === 'projects' &&
        (value as ProjectDocument).projectId === projectId
      ) {
        throw new DOMException(
          'Test device storage is full.',
          'QuotaExceededError'
        );
      }
      return key === undefined
        ? put.call(this, value)
        : put.call(this, value, key);
    };
  }, original.projectId);
  await createPrimitiveInPlace(page, 'sphere');
  await expectBodyCount(page, 2);
  expect((await storedProject(page, name))?.featureOrder).toEqual(
    original.featureOrder
  );

  const second = await takeOverFromSilentOwner(page, original);
  try {
    await expectBodyCount(second, 1);
    await createPrimitiveInPlace(second, 'cylinder');
    await expect
      .poll(
        async () => (await storedProject(second, name))?.featureOrder.length
      )
      .toBe(2);
    const taken = (await storedProject(second, name))!.featureOrder;

    // The previous owner stops editing, and its Sphere becomes a project
    // of its own rather than landing on the new owner's copy.
    await expect(
      page.locator('.workspace-toast-body [role="status"]')
    ).toContainText('Another tab took over editing.');
    await expect(
      page.getByRole('button', { name: /^Box.*open in another tab/ })
    ).toBeDisabled();
    const recoveryName = `${name} (copy)`;
    await expect
      .poll(
        async () =>
          (await storedProject(page, recoveryName))?.featureOrder.length,
        { timeout: SAVE_BUDGET_MS }
      )
      .toBe(2);
    const recovery = (await storedProject(page, recoveryName))!;
    expect(recovery.projectId).not.toBe(original.projectId);
    expect(recovery.featureOrder[0]).toBe(original.featureOrder[0]);
    expect(recovery.featureOrder[1]).not.toBe(taken[1]);

    // With its device writes working again, it still writes nothing to
    // the project: the new owner's copy stands.
    await page.evaluate(() =>
      (
        window as typeof window & { restoreProjectWrites: () => void }
      ).restoreProjectWrites()
    );
    await page.keyboard.press('Shift');
    await page.waitForTimeout(1_500);
    expect((await storedProject(second, name))?.featureOrder).toEqual(taken);

    // #2152: the Library says the kept edit is a recovery copy of the
    // project, not a duplicate, and keeps saying so after a reload.
    await second.close();
    await page.getByTitle('Back to projects', { exact: true }).click();
    for (const reload of [false, true]) {
      if (reload) await page.reload();
      const copyMark = page
        .locator('.start-tile', { hasText: recoveryName })
        .getByRole('img', { name: 'Recovery copy' });
      await expect(copyMark).toHaveAttribute(
        'title',
        `Recovery copy of ${name}`
      );
      await expect(
        page.getByRole('button', {
          name: `Show ${name} with its 1 recovery copy`
        })
      ).toBeVisible();
      await expect(
        page
          .getByRole('group', { name: 'Show projects' })
          .getByRole('button', { name: /Needs attention/ })
      ).toBeVisible();
    }
  } finally {
    if (!second.isClosed()) await second.close();
  }
});

// #2151: an owner whose edit could not be written to this device kept the
// project, and the asking tab said it was finishing a save and to try again.
test(
  'sends the user back to the owner tab when its device save failed',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const name = 'Handoff after a failed save';
    await prepareLocalBox(page, name);
    const original = (await storedProject(page, name))!;
    const second = await page.context().newPage();
    try {
      await openSameProject(second, original, false, true);
      // Editing moves to the second tab on open: wait for it to land, so the
      // first tab is not mid-yield, then take it back and make this tab's
      // next device save of the project fail.
      await expect(
        second.getByRole('button', { name: /^Box \(B\)/ })
      ).toBeEnabled();
      await expect(
        page.getByRole('button', { name: /^Box.*open in another tab/ })
      ).toBeDisabled();
      await page.keyboard.press('Shift');
      await expect(
        page.getByRole('button', { name: /^Box \(B\)/ })
      ).toBeEnabled();
      await page.evaluate((projectId) => {
        const put = IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put = function (
          this: IDBObjectStore,
          value: unknown,
          key?: IDBValidKey
        ) {
          if (
            this.name === 'projects' &&
            (value as ProjectDocument).projectId === projectId
          ) {
            throw new DOMException(
              'Test device storage is full.',
              'QuotaExceededError'
            );
          }
          return key === undefined
            ? put.call(this, value)
            : put.call(this, value, key);
        };
      }, original.projectId);
      await createPrimitiveInPlace(page, 'sphere');
      await expect(
        page.getByRole('status', { name: 'Not saved', exact: true })
      ).toBeVisible({ timeout: SAVE_BUDGET_MS });

      await second
        .getByRole('button', { name: /^Box.*open in another tab/ })
        .click({ force: true });
      const status = second.locator('.workspace-toast-body [role="status"]');
      await expect(status).toContainText(
        'couldn’t save its latest edits to this device. Go back to that tab to keep them.',
        { timeout: 15_000 }
      );
      await expect(status).not.toContainText('finishing a save');
      // The edit stays in the tab that has it, which keeps editing.
      await expect(
        second.getByRole('button', { name: /^Box.*open in another tab/ })
      ).toBeDisabled();
      await expect(
        page.getByRole('button', { name: /^Box \(B\)/ })
      ).toBeEnabled();
      await expectBodyCount(page, 2);
    } finally {
      await second.close();
    }
  }
);

test('keeps the previous owner’s copy when the storage read on promotion fails', async ({
  page
}) => {
  const name = 'Unreadable handoff';
  await prepareLocalBox(page, name);
  const original = (await storedProject(page, name))!;
  const contender = await page.context().newPage();
  try {
    await openSameProject(contender, original);
    await expect(
      contender.getByRole('button', { name: /^Box.*open in another tab/ })
    ).toBeDisabled();
    await createPrimitiveInPlace(page, 'cylinder');
    await expect
      .poll(async () => (await storedProject(page, name))?.featureOrder.length)
      .toBe(2);
    const saved = (await storedProject(page, name))!;
    await contender.evaluate((projectId) => {
      const get = IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get = function (
        this: IDBObjectStore,
        key: IDBValidKey | IDBKeyRange
      ) {
        if (this.name === 'projects' && key === projectId) {
          IDBObjectStore.prototype.get = get;
          throw new DOMException('Test device read failure.', 'UnknownError');
        }
        return get.call(this, key);
      };
    }, original.projectId);
    await page.close();
    await expect(
      contender.getByText(/Could not read the saved project on this device/)
    ).toBeVisible();
    await expectBodyCount(contender, 1);
    expect((await storedProject(contender, name))?.featureOrder).toEqual(
      saved.featureOrder
    );
    await contender.reload();
    await expectBodyCount(contender, 2);
  } finally {
    await contender.close();
  }
});

test('loads a save point added under the same document version when promoted', async ({
  page
}) => {
  const name = 'Same version handoff';
  await prepareLocalBox(page, name);
  const original = (await storedProject(page, name))!;
  const contender = await page.context().newPage();
  try {
    await openSameProject(contender, original);
    await expect(
      contender.getByRole('button', { name: /^Box.*open in another tab/ })
    ).toBeDisabled();
    await page.keyboard.press('ControlOrMeta+Shift+s');
    const dialog = page.getByRole('dialog', { name: 'Name this save' });
    const saveName = 'Before handing over';
    await dialog.getByLabel('Save name').fill(saveName);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect
      .poll(
        async () =>
          (await storedProject(page, name))?.checkpoints.at(-1)?.reason
      )
      .toBe(saveName);
    expect((await storedProject(page, name))?.version).toBe(original.version);
    await page.close();
    await expect(
      contender.getByRole('button', { name: /^Box \(B\)/ })
    ).toBeEnabled();
    await expect(
      contender.getByRole('button', { name: saveName, exact: true })
    ).toBeVisible();
    await createPrimitiveInPlace(contender, 'sphere');
    await expect
      .poll(
        async () => (await storedProject(contender, name))?.featureOrder.length
      )
      .toBe(2);
    expect(
      (await storedProject(contender, name))?.checkpoints.at(-1)?.reason
    ).toBe(saveName);
  } finally {
    await contender.close();
  }
});

for (const connectivity of ['online', 'offline edit'] as const) {
  test(`preserves an accepted Sphere through an immediate reload (${connectivity})`, async ({
    page
  }) => {
    await prepareLocalBox(page, `Local departure ${connectivity}`);
    // Open the Sphere command before disconnecting: this isolates device
    // saving from fetching its lazy UI chunk and building its preview.
    await pressTool(page, /^Sphere/);
    const create = page
      .getByRole('group', { name: 'Sphere command' })
      .getByRole('button', { name: /Done/ });
    await expect(create).toBeEnabled({ timeout: 30_000 });
    if (connectivity === 'offline edit') {
      await page.context().setOffline(true);
      expect(await page.evaluate(() => navigator.onLine)).toBe(false);
    }
    try {
      await create.click();
      await expectBoxAndSphere(page);
      // No save-indicator wait or grace period before departing. Static
      // preview has no offline app-shell cache, so reconnect for the reload
      // itself; the accepted edit was made with real networking disabled.
      if (connectivity === 'offline edit') {
        await page.context().setOffline(false);
      }
      const warned = await attemptReload(page);
      test.info().annotations.push({
        type: 'local-save-departure',
        description: `${connectivity}: ${Number(warned)} native unload warning(s)`
      });
      if (warned) {
        // Work still in flight is protected by cancelling the departure, then
        // departing once the device confirms it has actually saved the edit.
        await expectBoxAndSphere(page);
        await expect(
          page.getByRole('status', { name: 'Local only', exact: true })
        ).toBeVisible({ timeout: SAVE_BUDGET_MS });
        expect(await attemptReload(page)).toBe(false);
      }
      await expectBoxAndSphere(page);
      expect((await storedProject(page))?.featureOrder).toHaveLength(2);
      await expect(
        page.getByRole('button', { name: 'Undo', exact: true })
      ).toBeEnabled();
    } finally {
      await page.context().setOffline(false);
    }
  });
}

/**
 * Keep an actual IndexedDB writer ahead of the app's save. Repeated requests
 * keep this transaction alive without changing data or replacing app APIs.
 * The extra page serves only this fixture, so it never claims project ownership.
 */
async function holdProjectStorage(page: Page, projectId: string) {
  await page.route('**/__local-save-storage-blocker', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Storage gate</title>'
    })
  );
  await page.goto('/__local-save-storage-blocker');
  await page.evaluate(
    (id) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('openzcad-v2');
        open.onerror = () =>
          reject(open.error ?? new Error('IndexedDB could not open.'));
        open.onsuccess = () => {
          const database = open.result;
          const transaction = database.transaction('projects', 'readwrite');
          const store = transaction.objectStore('projects');
          let holding = true;
          let acquired = false;
          const completed = new Promise<void>((finish, fail) => {
            transaction.oncomplete = () => {
              database.close();
              finish();
            };
            transaction.onabort = () => {
              database.close();
              fail(transaction.error ?? new Error('Storage gate aborted.'));
            };
          });
          const fixtureWindow = window as typeof window & {
            releaseProjectStorage: () => Promise<void>;
          };
          fixtureWindow.releaseProjectStorage = () => {
            holding = false;
            return completed;
          };
          const pulse = () => {
            if (!holding) return;
            const request = store.get(id);
            request.onsuccess = () => {
              if (!acquired) {
                acquired = true;
                resolve();
              }
              pulse();
            };
            request.onerror = () =>
              reject(request.error ?? new Error('Storage gate read failed.'));
          };
          pulse();
        };
      }),
    projectId
  );
}

async function releaseProjectStorage(page: Page) {
  await page.evaluate(() => {
    const fixtureWindow = window as typeof window & {
      releaseProjectStorage?: () => Promise<void>;
    };
    return fixtureWindow.releaseProjectStorage?.();
  });
}

for (const connectivity of ['online', 'offline edit'] as const) {
  test(`warns before reload while a device save is blocked and keeps work after cancellation (${connectivity})`, async ({
    page
  }) => {
    await prepareLocalBox(page, `Blocked local departure ${connectivity}`);
    const baseline = await storedProject(page);
    expect(baseline).not.toBeNull();
    const blocker = await page.context().newPage();
    try {
      await holdProjectStorage(blocker, baseline!.projectId);
      await page.bringToFront();
      // Open the command before disconnecting so the offline case exercises
      // saving and departure, independently of fetching the tool's UI chunk.
      await pressTool(page, /^Sphere/);
      const done = page
        .getByRole('group', { name: 'Sphere command' })
        .getByRole('button', { name: /Done/ });
      await expect(done).toBeEnabled({ timeout: 30_000 });
      if (connectivity === 'offline edit') {
        await page.context().setOffline(true);
      }
      await done.click();
      await expectBoxAndSphere(page);
      await expect(page.getByRole('status', { name: /^Saving/ })).toBeVisible();

      // A real navigation exercises the browser's native unload decision; a
      // synthetic pagehide leaves JavaScript alive and cannot prove this guard.
      expect(await attemptReload(page)).toBe(true);
      await expectBoxAndSphere(page);

      await releaseProjectStorage(blocker);
      await expect(
        page.getByRole('status', { name: 'Local only', exact: true })
      ).toBeVisible({ timeout: SAVE_BUDGET_MS });
      const committed = await storedProject(page);
      expect(committed?.featureOrder).toHaveLength(2);
      expect(committed?.projectId).toBe(baseline!.projectId);
      if (connectivity === 'offline edit') {
        // The edit, native warning, cancellation and device commit all happen
        // offline. Reconnect only to fetch the app shell for the actual reload.
        expect(await page.evaluate(() => navigator.onLine)).toBe(false);
        await page.context().setOffline(false);
      }
      expect(await attemptReload(page)).toBe(false);
      await expectBoxAndSphere(page);
      expect((await storedProject(page))?.featureOrder).toEqual(
        committed!.featureOrder
      );
      // The accepted edit's replay history must survive alongside its geometry.
      await page.getByRole('button', { name: 'Undo', exact: true }).click();
      await expectBodyCount(page, 1);
      await expect(
        page.locator('.feature-row-main', { hasText: 'Sphere' })
      ).toHaveCount(0);
      await page.getByRole('button', { name: 'Redo', exact: true }).click();
      await expectBoxAndSphere(page);
    } finally {
      await page.context().setOffline(false);
      await releaseProjectStorage(blocker);
      await blocker.close();
    }
  });
}

test('keeps the failed workspace open on internal departure and retries before reload', async ({
  page
}, testInfo) => {
  const name = 'Failed local departure';
  await prepareLocalBox(page, name);
  // Fail the browser's real document write, without replacing the app's save
  // controller. Metadata/thumbnail writes remain available, as with a device
  // that cannot fit the next project snapshot.
  await page.evaluate(() => {
    const nativePut = IDBObjectStore.prototype.put;
    const fixtureWindow = window as typeof window & {
      failProjectWrites: boolean;
      projectWriteFailures: number;
    };
    fixtureWindow.failProjectWrites = true;
    fixtureWindow.projectWriteFailures = 0;
    IDBObjectStore.prototype.put = function (
      this: IDBObjectStore,
      value: unknown,
      key?: IDBValidKey
    ) {
      if (this.name === 'projects' && fixtureWindow.failProjectWrites) {
        fixtureWindow.projectWriteFailures += 1;
        throw new DOMException(
          'Test device storage is full.',
          'QuotaExceededError'
        );
      }
      return key === undefined
        ? nativePut.call(this, value)
        : nativePut.call(this, value, key);
    };
  });
  const writeFailures = () =>
    page.evaluate(
      () =>
        (window as typeof window & { projectWriteFailures: number })
          .projectWriteFailures
    );
  await createPrimitiveInPlace(page, 'sphere');
  await expectBoxAndSphere(page);
  await expect(
    page.getByRole('status', { name: 'Not saved', exact: true })
  ).toBeVisible();
  const failuresBeforeLeaving = await writeFailures();
  await page.screenshot({
    path: testInfo.outputPath('local-save-refused.png')
  });

  // An internal departure must await the failed retry and leave the only
  // unsaved document in place rather than replacing it with the project shelf.
  await page.getByTitle('Back to projects', { exact: true }).click();
  await expect.poll(writeFailures).toBeGreaterThan(failuresBeforeLeaving);
  await expectBoxAndSphere(page);
  await expect(
    page.getByRole('button', { name: 'Rename project' })
  ).toContainText(name);
  await expect(
    page.getByRole('button', { name: 'New project', exact: true })
  ).toHaveCount(0);

  const cancelDeparture = async () => {
    expect(await attemptReload(page)).toBe(true);
    await expectBoxAndSphere(page);
  };
  await cancelDeparture();
  await expect(
    page.getByRole('status', { name: 'Not saved', exact: true })
  ).toBeVisible();

  await page.evaluate(() => {
    (
      window as typeof window & { failProjectWrites: boolean }
    ).failProjectWrites = false;
  });
  // beforeunload retries the re-parked write. Cancelling its native warning
  // gives the actual device transaction time to commit before departure.
  await cancelDeparture();
  await expect(
    page.getByRole('status', { name: 'Local only', exact: true })
  ).toBeVisible({ timeout: SAVE_BUDGET_MS });
  await page.screenshot({
    path: testInfo.outputPath('local-save-recovered.png')
  });
  expect((await storedProject(page))?.featureOrder).toHaveLength(2);
  expect(await attemptReload(page)).toBe(false);
  await expectBoxAndSphere(page);
});
