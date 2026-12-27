import type { Page } from '@playwright/test';
import { DEFAULT_APP_SETTINGS } from '@openzcad/shared';
import { ACCOUNT_STATISTICS_VERSION } from '../../apps/web/src/lib/glimpseContract';
import {
  askAssistant,
  createPrimitiveInPlace,
  createProject,
  expect,
  expectBodyCount,
  openAssistant,
  promptField,
  stubApi,
  stubAssistant,
  test,
  waitForSurfacesToSettle,
  finishInPlaceCommand,
  pickObjectsBody,
  revealModelPanel
} from './openzcad-fixtures';

for (const scope of ['profile', 'all'] as const) {
  test(
    `erases ${scope} despite a failed settings upload`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      await stubApi(page);
      await page.route('**/api/session', (route) =>
        route.fulfill({
          json: {
            userId: 'user_e2e',
            email: 'reset@example.test',
            mode: 'email-code'
          }
        })
      );
      await page.route('**/api/health', (route) =>
        route.fulfill({
          json: {
            status: 'ok',
            environment: 'beta',
            time: new Date().toISOString(),
            accountErasureReady: true,
            projectErasureReady: true
          }
        })
      );
      let failedUploads = 0;
      await page.route('**/api/settings', (route) => {
        if (route.request().method() !== 'PATCH') return route.fallback();
        failedUploads++;
        return route.fulfill({
          status: 403,
          json: { error: 'Device is locked' }
        });
      });
      await page.route('**/api/account/deletion-preview?*', (route) =>
        route.fulfill({
          json: {
            confirmationKind: 'email',
            confirmationText: 'reset@example.test',
            projectCount: 0,
            documentBytes: 0,
            revisionBytes: 0,
            revisionCount: 0,
            collaboratorCount: 0
          }
        })
      );
      const deletions: unknown[] = [];
      await page.route('**/api/account/delete-data', (route) => {
        deletions.push(route.request().postDataJSON());
        return route.fulfill({
          json: { ok: true, scope, deletedProjectIds: [], signedOut: true }
        });
      });
      await page.goto('/');
      await page.getByRole('button', { name: 'Open settings' }).click();
      await page
        .getByRole('radiogroup', { name: 'Default units', exact: true })
        .getByRole('radio', { name: 'Inches', exact: true })
        .check();
      await expect.poll(() => failedUploads).toBeGreaterThan(0);
      await page
        .getByRole('button', { name: 'Privacy & data', exact: true })
        .click();
      await page
        .getByLabel(scope === 'profile' ? 'Profile' : 'Everything', {
          exact: true
        })
        .check();
      await page
        .getByRole('button', {
          name: scope === 'profile' ? 'Delete profile' : 'Delete all data',
          exact: true
        })
        .click();
      const dialog = page.getByRole('dialog', {
        name:
          scope === 'profile'
            ? 'Delete your cloud profile?'
            : 'Delete all cloud data?',
        exact: true
      });
      await dialog
        .getByLabel('Deletion confirmation')
        .fill('reset@example.test');
      await dialog
        .getByRole('button', {
          name:
            scope === 'profile'
              ? 'Delete cloud profile'
              : 'Delete all cloud data',
          exact: true
        })
        .click();
      await expect
        .poll(() => deletions)
        .toEqual([
          {
            scope,
            confirmation: 'reset@example.test',
            // A profile deletion acknowledges the encrypted projects the
            // preview listed (issue #1704); this preview lists none.
            ...(scope === 'profile'
              ? { acknowledgedEncryptedProjectCount: 0 }
              : {})
          }
        ]);
      await expect(dialog).toHaveCount(0);
      await page.getByRole('button', { name: 'General', exact: true }).click();
      await expect(
        page
          .getByRole('radiogroup', { name: 'Default units', exact: true })
          .getByRole('radio', { name: 'Inches', exact: true })
      ).toBeChecked();
    }
  );
}

test(
  'discloses free built-in AI data use and lets users choose a personal model',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page, { assistantEnabled: true });
    await page.route('**/api/settings', (route) =>
      route.fulfill({
        json: {
          settings: {
            ...DEFAULT_APP_SETTINGS,
            assistant: { ...DEFAULT_APP_SETTINGS.assistant, enabled: true }
          },
          revision: 1,
          synced: true,
          credential: { stored: false, storageAvailable: true },
          effectiveAssistant: {
            configured: true,
            source: 'deployment',
            provider: 'openrouter',
            model: 'minimax/minimax-m3.1-flash:free',
            reasoningEffort: 'high'
          }
        }
      })
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page
      .getByRole('button', { name: 'AI Assistant', exact: true })
      .click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    await expect(settings).toContainText('minimax/minimax-m3.1-flash:free');
    await expect(
      settings.getByText(/Free to use, with usage limits/)
    ).toBeVisible();
    await expect(
      settings.getByText(
        /That provider’s data policy decides whether it keeps them or uses them for training/
      )
    ).toBeVisible();
    await expect(
      settings.getByRole('link', { name: 'OpenRouter data policies' })
    ).toHaveAttribute(
      'href',
      'https://openrouter.ai/docs/guides/privacy/provider-logging'
    );
    await settings.getByRole('radio', { name: 'Personal token' }).click();
    await expect(
      settings.getByLabel('AI model', { exact: true })
    ).toBeVisible();
    await settings
      .getByLabel('AI model', { exact: true })
      .fill('another/model');
    await expect(settings.getByLabel('AI model', { exact: true })).toHaveValue(
      'another/model'
    );
    await expect(
      settings.getByLabel('Personal API token', { exact: true })
    ).toBeVisible();
    await expect(
      settings.getByText(/Your provider’s data retention, training policies/)
    ).toBeVisible();
  }
);

test('hides profile details by default, keeps disclosure across reopen and resets it on reload', async ({
  page
}) => {
  await stubApi(page);
  await page.route('**/api/session', (route) =>
    route.fulfill({
      json: {
        userId: 'user_screenshot',
        displayName: 'Screenshot Person',
        email: 'screenshot@example.com',
        mode: 'email-code'
      }
    })
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const profile = settings.locator('.setting-row', {
    has: page.getByRole('button', { name: 'Sign out' })
  });
  const hidden = profile.getByRole('button', { name: 'Show personal info' });
  // The name and the email, each blurred and each its own switch.
  await expect(hidden).toHaveCount(2);
  await expect(settings).not.toContainText('Screenshot Person');
  await expect(settings).not.toContainText('screenshot@example.com');
  await hidden.last().click();
  await expect(
    profile.getByRole('button', { name: 'Screenshot Person', exact: true })
  ).toBeVisible();
  await expect(
    profile.getByRole('button', {
      name: 'screenshot@example.com',
      exact: true
    })
  ).toBeVisible();
  await profile
    .getByRole('button', { name: 'screenshot@example.com', exact: true })
    .click();
  await expect(settings).not.toContainText('Screenshot Person');
  await expect(settings).not.toContainText('screenshot@example.com');
  await hidden.first().click();
  await page
    .getByRole('button', {
      name: 'Close settings and go back to projects',
      exact: true
    })
    .click();
  await page.getByRole('button', { name: 'Open settings' }).click();
  // The choice lasts the session (project sharing follows it) but not a reload.
  await expect(
    settings.getByText('Screenshot Person', { exact: true })
  ).toBeVisible();
  await page.reload();
  await expect(
    profile.getByRole('button', { name: 'Show personal info' })
  ).toHaveCount(2);
  await expect(settings).not.toContainText('Screenshot Person');
});

test('suggests a part name without focusing it, a fresh one on reload, and keeps a typed name', async ({
  page
}) => {
  await page.addInitScript(() => {
    const storageKey = '__openzcad_e2e_cute_name_seed';
    const seed = Number(window.sessionStorage.getItem(storageKey) ?? '0') + 1;
    window.sessionStorage.setItem(storageKey, String(seed));
    const getRandomValues: Crypto['getRandomValues'] =
      window.crypto.getRandomValues.bind(window.crypto);
    Object.defineProperty(window.crypto, 'getRandomValues', {
      configurable: true,
      value: <T extends ArrayBufferView<ArrayBuffer>>(array: T): T => {
        if (array instanceof Uint32Array && array.length === 1) {
          array[0] = seed;
          return array;
        }
        return getRandomValues(array);
      }
    });
  });
  await stubApi(page);
  await page.goto('/');

  const projectName = page.getByLabel('Project name');
  await expect(projectName).toBeVisible();
  await expect(projectName).not.toBeFocused();
  await expect(projectName).not.toHaveValue('New Part');
  const initialName = await projectName.inputValue();

  // A reload suggests a new name rather than the previous one (#1576).
  await page.reload();
  await expect(projectName).toBeVisible();
  await expect(projectName).not.toBeFocused();
  await expect(projectName).not.toHaveValue('New Part');
  await expect(projectName).not.toHaveValue(initialName);

  // A name the user typed is a draft, and survives the reload.
  await projectName.fill('Typed Bracket');
  await page.reload();
  await expect(projectName).toBeVisible();
  await expect(projectName).toHaveValue('Typed Bracket');
});

test('keeps command names visible at the compact desktop breakpoint', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Palette Part');
  await page.getByRole('button', { name: 'New project' }).click();

  const search = page.getByRole('combobox', { name: 'Search commands' });
  // A slash lists every command; more letters narrow it.
  await search.fill('/');
  const palette = page.getByRole('listbox', { name: 'Commands' });
  await expect(
    palette.locator('.palette-label', { hasText: 'Box' })
  ).toBeVisible();
  await search.fill('/box');
  await expect(
    palette.locator('.palette-label', { hasText: 'Box' })
  ).toBeVisible();
});

test('keeps the top-bar order fixed and dismisses the file menu outside', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Top Bar Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();

  const topbar = page.locator('.topbar');
  const actions = topbar.getByRole('group', {
    name: 'Workspace actions'
  });
  const actionSlots = actions.locator(':scope > *');
  // The save status follows the project name in the identity island; the
  // actions are presence and the two commands. Signed in is the happy
  // default, so the account chip (rendered only when the account needs
  // attention) is absent.
  const saveStatus = topbar.locator('.topbar-identity > .save-state');
  await expect(saveStatus).toBeVisible();
  await expect(actions.locator('.save-state')).toHaveCount(0);
  await expect(actionSlots).toHaveCount(3);
  await expect(topbar).not.toContainText('Signed in');
  await expect(topbar).not.toContainText('E2E user');
  await expect(actionSlots.nth(0)).toHaveAttribute(
    'aria-label',
    'Open project sharing · Offline'
  );
  await expect(actionSlots.nth(1)).toHaveClass(/file-menu/);
  await expect(actionSlots.nth(2)).toHaveAttribute(
    'aria-label',
    'Open settings'
  );

  const fileMenu = topbar.locator('details.file-menu');
  await fileMenu.locator('summary').click();
  await expect(fileMenu).toHaveAttribute('open', '');

  // The identity island's divider, between the brand and the project name,
  // is the neutral outside-click this dismissal needs.
  await topbar.locator('.topbar-divider').first().click();
  await expect(fileMenu).not.toHaveAttribute('open', '');

  // A longer save label grows the identity island only: the actions island
  // keeps its place and its order.
  const actionsBox = () =>
    actions.evaluate((group) => {
      const box = group.getBoundingClientRect();
      return { left: Math.round(box.left), width: Math.round(box.width) };
    });
  const before = await actionsBox();
  await saveStatus.locator('.stable-label-text').evaluate((element) => {
    element.lastChild!.textContent = 'Autosave off';
  });
  await expect(saveStatus).toContainText('Autosave off');
  expect(await actionsBox()).toEqual(before);
  await actions.locator('.collaboration-state').evaluate((element) => {
    element.lastChild!.textContent = 'Update required';
  });
  await expect(actionSlots.nth(0)).toHaveClass(/collaboration-state/);
  await expect(actionSlots.nth(1)).toHaveClass(/file-menu/);
  await expect(actionSlots.nth(2)).toHaveAttribute(
    'aria-label',
    'Open settings'
  );
});

test('collapses the top-bar actions at 959px without overflow or lost labels', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Narrow Bar Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();

  const topbar = page.locator('.topbar');
  const actions = topbar.getByRole('group', {
    name: 'Workspace actions'
  });
  await expect(actions.locator(':scope > *')).toHaveCount(3);

  // The save status follows the project name; it keeps a name at every width.
  const saveAction = topbar.locator('.topbar-identity > .save-state');
  await expect(saveAction).toHaveAttribute('aria-label', /\S/);
  await expect(saveAction).toHaveAccessibleName(/\S/);
  await expect(
    actions.getByRole('button', {
      name: 'Open project sharing · Offline'
    })
  ).toBeVisible();
  await expect(actions.getByLabel(/^File/)).toBeVisible();
  await expect(
    actions.getByRole('button', { name: 'Open settings' })
  ).toBeVisible();

  // Exercise both sides of the exact collapse point, then narrower layouts.
  // Signed in the row carries three controls, so every direct child must own
  // exactly its content width without overlapping a neighbour or escaping the
  // bar. At 959px and below, all three become 28px icon squares at once.
  // The mode names stay while they fit beside the project name, down to
  // 721px (view-mode.css), and never touch the groups on either side.
  for (const width of [960, 959, 820, 721, 720, 600]) {
    await page.setViewportSize({ width, height: 800 });
    await expect
      .poll(
        () =>
          actions.evaluate((group) => {
            const slots = [...group.children].map((child) =>
              child.getBoundingClientRect()
            );
            const first = slots.at(0);
            const last = slots.at(-1);
            if (!first || !last) {
              throw new Error('the top bar action row rendered no controls');
            }
            let overlap = 0;
            let previousRight = first.right;
            for (const slot of slots.slice(1)) {
              overlap = Math.max(overlap, previousRight - slot.left);
              previousRight = slot.right;
            }
            const row = group.getBoundingClientRect();
            return {
              overlap: Math.round(Math.max(0, overlap)),
              unclaimedWidth: Math.round(row.width - (last.right - first.left)),
              overflow: Math.round(
                Math.max(0, -row.left, row.right - window.innerWidth)
              ),
              compact: slots.every((slot) => Math.abs(slot.width - 28) < 0.1)
            };
          }),
        { message: `top bar action row at ${width}px` }
      )
      .toEqual({
        overlap: 0,
        unclaimedWidth: 0,
        overflow: 0,
        compact: width <= 959
      });
    await expect(topbar.locator('.mode-switch-label').first()).toBeVisible({
      visible: width > 720
    });
    // Icons alone still name each mode.
    await expect(
      topbar.getByRole('button', { name: /^Build\b/ })
    ).toBeVisible();
    const modes = topbar.locator('.mode-switch-option');
    await expect(modes).toHaveCount(5);
    const firstMode = (await modes.first().boundingBox())!;
    const lastMode = (await modes.last().boundingBox())!;
    const actionsBox = (await actions.boundingBox())!;
    const nameBox = (await topbar
      .getByText('Narrow Bar Part', { exact: true })
      .first()
      .boundingBox())!;
    expect(firstMode.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);
    expect(lastMode.x + lastMode.width).toBeLessThanOrEqual(actionsBox.x);
  }
});

test(
  'opens new projects blank with the assistant collapsed',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page, { assistantEnabled: true });
    await createProject(page, 'First Blank Part');

    const workspace = page.locator('.workspace');
    await expect(page.locator('.viewer-notice')).toHaveCount(0);
    await expect(page.getByText('No geometry yet')).toHaveCount(0);
    await expect(page.locator('.assistant-panel')).toHaveCount(0);
    await expect(page.locator('.command-bar')).toBeVisible();
    await expect(workspace).not.toHaveClass(/with-assistant/);

    await openAssistant(page);
    await expect(workspace).toHaveClass(/with-assistant/);

    await page.getByTitle('Back to projects').click();
    await expect(
      page.getByRole('button', { name: 'New project' })
    ).toBeVisible();
    await page.getByLabel('Project name').fill('Second Blank Part');
    await page.getByRole('button', { name: 'New project' }).click();

    await expect(page.locator('.assistant-panel')).toHaveCount(0);
    await expect(page.locator('.command-bar')).toBeVisible();
    await expect(workspace).not.toHaveClass(/with-assistant/);
    await expect(page.locator('.viewer-notice')).toHaveCount(0);
  }
);

test(
  'keeps every workspace surface inside a narrow viewport',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await stubApi(page, { assistantEnabled: true });
    await page.goto('/');
    await page.getByLabel('Project name').fill('Narrow Part');
    await page.getByRole('button', { name: 'New project' }).click();
    // A workspace opened on a phone shows no panel until one is asked for
    // (phone-stage.spec.ts); the lane is a surface here once it is.
    await expect(page.locator('.panel-lane-float')).toHaveCount(0);
    await revealModelPanel(page, 'History');
    await openAssistant(page);

    const selectors = [
      '.topbar',
      '.workspace',
      '.workspace-column',
      // Nothing docks at a phone width: the one panel that shows is in the lane.
      '.panel-lane-float',
      '.viewer-area',
      '.assistant-panel',
      // The readout draws only in a sketch; the scale bar holds the corner.
      '.viewport-scale-indicator',
      '.command-bar',
      '.instrument-rail'
    ];
    // What has to hold is where these surfaces come to rest. The assistant
    // opens with a 200 ms rise from `translateY(8px)`, so measure once that
    // has landed.
    await waitForSurfacesToSettle(page, selectors);
    for (const selector of selectors) {
      const bounds = await page.locator(selector).boundingBox();
      expect(bounds, `${selector} should be laid out`).not.toBeNull();
      expect(
        bounds!.x,
        `${selector} should not start offscreen`
      ).toBeGreaterThanOrEqual(0);
      expect(
        bounds!.x + bounds!.width,
        `${selector} should not end offscreen`
      ).toBeLessThanOrEqual(390.5);
    }

    // The column floats over the viewport at every width; on a phone it must
    // still fit, leaving canvas beside it.
    const sidebarBounds = await page.locator('.workspace-column').boundingBox();
    const viewerBounds = await page.locator('.viewer-area').boundingBox();
    expect(sidebarBounds!.x + sidebarBounds!.width).toBeLessThan(
      viewerBounds!.x + viewerBounds!.width - 100
    );
    // The bottom chrome is the scale bar upright in the corner beside the
    // search bar (the readout draws only in a sketch); on a phone they must
    // not overlap.
    const rulerBounds = await page
      .locator('.viewport-scale-indicator')
      .boundingBox();
    const barBounds = await page.locator('.command-bar').boundingBox();
    expect(
      rulerBounds!.x + rulerBounds!.width <= barBounds!.x + 0.5 ||
        rulerBounds!.y + rulerBounds!.height <= barBounds!.y + 0.5
    ).toBe(true);
    await expect(page.locator('.viewer-rail-stack')).toBeVisible();

    // The three top islands keep to themselves: with equal-width flanks the
    // actions ran into the mode switch at this width. On a phone the mode
    // switch takes a second row, so islands are compared within a row.
    const islands = await page
      .locator('.topbar > .topbar-island')
      .evaluateAll((elements) =>
        elements.map((element) => {
          const bounds = element.getBoundingClientRect();
          return {
            left: bounds.left,
            right: bounds.right,
            top: bounds.top,
            bottom: bounds.bottom
          };
        })
      );
    expect(islands).toHaveLength(3);
    for (const [index, island] of islands.entries()) {
      for (const other of islands.slice(index + 1)) {
        const sameRow = island.top < other.bottom && other.top < island.bottom;
        const apart =
          other.left >= island.right - 0.5 || island.left >= other.right - 0.5;
        expect(sameRow && !apart, 'top islands overlap').toBe(false);
      }
    }
    // The project name keeps its room: two rows show it in full, where one
    // row cut every name to 26px at this width.
    const name = await page
      .locator('.topbar .breadcrumb strong')
      .evaluate((element) => ({
        shown: element.clientWidth,
        full: element.scrollWidth
      }));
    expect(name.shown).toBeGreaterThan(0);
    expect(name.shown).toBe(name.full);

    const overflowingTopbarChildren = await page.locator('.topbar').evaluate(
      (topbar) =>
        [...topbar.children].filter((element) => {
          const bounds = element.getBoundingClientRect();
          return bounds.left < -0.5 || bounds.right > window.innerWidth + 0.5;
        }).length
    );
    expect(overflowingTopbarChildren).toBe(0);
  }
);

test('refuses an invalid project name instead of working locally', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');

  // The form itself blocks an over-long name and explains the limit.
  await page.getByLabel('Project name').fill('n'.repeat(201));
  await expect(page.getByRole('alert')).toContainText('at most 200 characters');
  await expect(
    page.getByRole('button', { name: 'New project' })
  ).toBeDisabled();

  // A server-side rejection must surface too. It used to be swallowed into
  // local mode, persisting the very project the API had just refused.
  await page.route('**/api/projects', (route) =>
    route.request().method() === 'POST'
      ? route.fulfill({
          status: 400,
          json: { error: '"name" must be at most 200 characters.' }
        })
      : route.fulfill({ json: { projects: [] } })
  );
  await page.getByLabel('Project name').fill('Rejected Part');
  await page.getByRole('button', { name: 'New project' }).click();

  await expect(page.locator('.toast')).toContainText('at most 200 characters');
  // Still on the start screen: no workspace, and nothing persisted locally.
  await expect(page.getByLabel('Project name')).toBeVisible();
  await expect(page.locator('.toast')).not.toContainText('Working locally');
});

// PR #2716 re-check: a search from another section opened the closed group
// and scrolled to the row, then the switch's own scroll restore (run once
// fonts settled) put the pane back at its top, the row out of sight.
test('a search from another section shows the setting inside a closed group', async ({
  page
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'General', exact: true }).click();

  await page.getByLabel('Find a setting').fill('Dead zone');
  await expect(
    page.getByRole('button', { name: 'Controls', exact: true })
  ).toHaveAttribute('aria-current', 'page');
  const fold = page.locator(
    'details.settings-more[data-fold="3D mouse and key reference"]'
  );
  await expect(fold).toHaveAttribute('open', '');
  // After fonts settle, and a few frames on, the row is still in view.
  await page.evaluate(async () => {
    await document.fonts.ready;
    for (let frame = 0; frame < 5; frame++)
      await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  const row = page
    .locator('.setting-row')
    .filter({ has: page.getByText('Dead zone', { exact: true }) });
  await expect(row).toBeInViewport();
  expect(
    await page.locator('.settings-content').evaluate((el) => el.scrollTop)
  ).toBeGreaterThan(0);
});

test('settings name their sections and search individual settings', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  const settingsTrigger = page.getByRole('button', { name: 'Open settings' });
  await settingsTrigger.click();

  const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
  await expect(settingsDialog).toBeVisible();
  await expect(settingsDialog.locator(':focus')).toHaveCount(1);
  await expect(page.locator('.start-screen')).toHaveAttribute('inert', '');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Settings' })
  ).toBeVisible();

  // "Default units" is a setting title, not a section label; searching it used
  // to empty the nav while the setting stayed visible in an unchanged section.
  await page.getByLabel('Find a setting').fill('Default units');
  await expect(
    page.getByRole('button', { name: 'General', exact: true })
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Viewport', exact: true })
  ).toHaveCount(0);

  await page.getByLabel('Find a setting').fill('zzzz-no-match');
  await expect(page.locator('.settings-nav-empty')).toContainText(
    'No settings match'
  );
  await page.getByLabel('Find a setting').fill('');

  await page.getByRole('button', { name: 'Sketching', exact: true }).click();
  await page.getByLabel('Linear snap increment').fill('0');
  await page.getByRole('button', { name: 'Viewport', exact: true }).click();
  await page.getByRole('button', { name: 'Sketching', exact: true }).click();
  // Leaving the field pulls a refused value to the nearest bound storage
  // keeps, rather than showing it while the default is what gets saved.
  await expect(page.getByLabel('Linear snap increment')).toHaveValue('0.001');

  // I69 (13 November review): field of view 500 became 90 in silence. The
  // range is printed under the field, and the pull to a bound is announced.
  await page.getByRole('button', { name: 'Viewport', exact: true }).click();
  const fieldOfView = page.getByLabel('Perspective field of view');
  await expect(fieldOfView).toHaveAccessibleDescription(/^\d+° – \d+°$/);
  await fieldOfView.fill('500');
  await fieldOfView.press('Tab');
  await expect(fieldOfView).not.toHaveValue('500');
  await expect(
    page.getByRole('status').filter({ hasText: '500° is above the maximum' })
  ).toBeVisible();
  await page.getByRole('button', { name: 'General', exact: true }).click();

  // Below 580px the nav narrows to a rail. Its buttons once reached the
  // accessibility tree with no name; then they showed icons alone, and the
  // search went with the labels (13 November review, I70). Each section now
  // reads by name under its icon, and the search stays in the head.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole('button', { name: 'General', exact: true })
  ).toHaveAttribute('aria-current', 'page');
  await expect(
    page.getByRole('button', { name: 'Viewport', exact: true })
  ).toBeVisible();
  for (const label of ['Viewport', 'Privacy & data', 'Advanced']) {
    await expect(
      page.locator('.settings-nav nav button span', { hasText: label })
    ).toBeVisible();
  }
  await expect(page.getByLabel('Find a setting')).toBeVisible();
  await page.getByLabel('Find a setting').fill('Default units');
  await expect(
    page.getByRole('button', { name: 'Viewport', exact: true })
  ).toHaveCount(0);
  await page.getByLabel('Find a setting').fill('');
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);

  await page
    .getByRole('button', {
      name: 'Close settings and go back to projects',
      exact: true
    })
    .click();
  await expect(settingsTrigger).toBeFocused();
  await expect(page.locator('.start-screen')).not.toHaveAttribute('inert', '');
});

// The page ground and an island surface in each palette (theme/tokens.css).
// One palette for every layout since U13 slice 1.
const DARK_GROUND = 'rgb(24, 25, 28)';
const LIGHT_GROUND = 'rgb(243, 242, 239)';
const DARK_SURFACE = 'rgb(32, 33, 37)';
const LIGHT_SURFACE = 'rgb(255, 255, 255)';
// The 3D stage behind the canvas turns with the chrome. The dark stage is
// the neutral graphite `--color-viewport-bg` (#18191c, #1293), not the ground.
const DARK_STAGE = 'rgb(24, 25, 28)';
const LIGHT_STAGE = 'rgb(238, 238, 238)';

function pageGround(page: Page) {
  return page.evaluate(() => getComputedStyle(document.body).backgroundColor);
}

test(
  'theme setting repaints the chrome and follows the system preference',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await stubApi(page);
    await page.goto('/');
    // The root carries the setting; the stylesheet resolves 'system'.
    const root = page.locator('html');
    await expect(root).toHaveAttribute('data-theme', 'system');
    expect(await pageGround(page)).toBe(DARK_GROUND);

    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByRole('button', { name: 'Appearance', exact: true }).click();
    const theme = page.getByRole('radiogroup', { name: 'Theme' });
    await theme.getByRole('radio', { name: 'Light' }).check();
    await expect(root).toHaveAttribute('data-theme', 'light');
    // The tokens really repaint — the page ground leaves the dark ramp.
    expect(await pageGround(page)).toBe(LIGHT_GROUND);

    // 'system' tracks a live OS appearance change without a reload.
    await theme.getByRole('radio', { name: 'System' }).check();
    await expect(root).toHaveAttribute('data-theme', 'system');
    expect(await pageGround(page)).toBe(DARK_GROUND);
    await page.emulateMedia({ colorScheme: 'light' });
    expect(await pageGround(page)).toBe(LIGHT_GROUND);

    // The choice persists across a reload from device storage, and an
    // explicit choice ignores the OS.
    await theme.getByRole('radio', { name: 'Dark' }).check();
    await page.reload();
    await expect(root).toHaveAttribute('data-theme', 'dark');
    expect(await pageGround(page)).toBe(DARK_GROUND);
  }
);

test('System follows a light OS on the start screen and in the workspace alike', async ({
  page
}) => {
  // The review's case: System under a light OS painted a light start screen
  // and a dark workspace until Light was chosen explicitly.
  await page.emulateMedia({ colorScheme: 'light' });
  await stubApi(page);
  await page.goto('/');
  await expect(page.locator('.start-screen')).toBeVisible();
  expect(await pageGround(page)).toBe(LIGHT_GROUND);

  await page.getByLabel('Project name').fill('System Theme Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();
  const island = page.locator('.topbar-island').first();
  const surface = () =>
    island.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await surface()).toBe(LIGHT_SURFACE);
  const viewer = page.locator('.viewer-shell').first();
  const stage = () =>
    viewer.evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await stage()).toBe(LIGHT_STAGE);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'system');

  // An OS change repaints the workspace on the frame it lands, with no
  // listener to wait for: read straight after the switch, never polled.
  await page.emulateMedia({ colorScheme: 'dark' });
  expect(await surface()).toBe(DARK_SURFACE);
  expect(await stage()).toBe(DARK_STAGE);
  await page.emulateMedia({ colorScheme: 'light' });
  expect(await surface()).toBe(LIGHT_SURFACE);
  expect(await stage()).toBe(LIGHT_STAGE);
});

test('a chosen theme is painted before the app runs, and colours the browser bars', async ({
  page
}) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await stubApi(page);
  await page.goto('/');
  const barColors = () =>
    page
      .locator('meta[name="theme-color"]')
      .evaluateAll((metas) =>
        metas.map((meta) => meta.getAttribute('content'))
      );
  expect(await barColors()).toEqual(['#18191c', '#f3f2ef']);
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Appearance', exact: true }).click();
  const theme = page.getByRole('radiogroup', { name: 'Theme' });
  await theme.getByRole('radio', { name: 'Light' }).check();
  expect(await barColors()).toEqual(['#f3f2ef', '#f3f2ef']);

  // The app's own bundle held back: this is what a launch shows before it.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/assets\/index-[^/]+\.js$/, async (route) => {
    await held;
    await route.continue();
  });
  await page.reload({ waitUntil: 'commit' });
  await expect(page.locator('#root')).toBeAttached();
  await expect(page.locator('#root > *')).toHaveCount(0);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS(
    'background-color',
    'rgb(243, 242, 239)'
  );
  expect(await barColors()).toEqual(['#f3f2ef', '#f3f2ef']);
  release();
  await expect(page.locator('#root > *').first()).toBeAttached();
});

test('turns project sharing off without disabling cloud saves', async ({
  page
}) => {
  await stubApi(page, { collaborationRole: 'owner' });
  await page.goto('/');

  await expect(
    page.getByRole('form', { name: 'Join a shared project' })
  ).toHaveCount(0);
  await expect(page.getByLabel('Invitation token')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Join project' })).toHaveCount(
    0
  );
  await page.getByLabel('Project name').fill('Private Local Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(
    page.getByRole('button', { name: 'Open project sharing' })
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __e2eCollaborationSocketUrls: string[];
            }
          ).__e2eCollaborationSocketUrls.length
      )
    )
    .toBe(1);

  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByRole('checkbox', { name: 'Project sharing' }).uncheck();
  await page.getByRole('button', { name: 'Saving', exact: true }).click();
  await expect(
    page.getByRole('checkbox', { name: 'Cloud autosave' })
  ).toBeChecked();
  await page
    .getByRole('button', {
      name: 'Close settings and go back to workspace',
      exact: true
    })
    .click();

  await expect(
    page.getByRole('button', { name: 'Open project sharing' })
  ).toHaveCount(0);
  await expect(page.locator('.save-state')).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as typeof window & {
              __e2eCollaborationOpenSocketCount: number;
            }
          ).__e2eCollaborationOpenSocketCount
      )
    )
    .toBe(0);

  await page.getByTitle('Back to projects').click();
  await expect(
    page.getByRole('form', { name: 'Join a shared project' })
  ).toHaveCount(0);
});

test('settings restore the exact non-sensitive view after reload', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Controls', exact: true }).click();
  await page.getByLabel('Find a setting').fill('mouse');

  await expect(
    page.getByRole('heading', { level: 2, name: 'Controls', exact: true })
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const scrollTop = await page
    .locator('.settings-content')
    .evaluate((content) => {
      content.scrollTop = 240;
      content.dispatchEvent(new Event('scroll'));
      return content.scrollTop;
    });
  expect(scrollTop).toBeGreaterThan(0);

  await page.reload();

  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  await expect(page.getByLabel('Find a setting')).toHaveValue('mouse');
  await expect(
    page.getByRole('button', { name: 'Controls', exact: true })
  ).toHaveAttribute('aria-current', 'page');
  await expect(
    page.getByRole('heading', { level: 2, name: 'Controls', exact: true })
  ).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const restoredScroll = await page
    .locator('.settings-content')
    .evaluate((content) => ({
      scrollTop: content.scrollTop,
      maximum: content.scrollHeight - content.clientHeight
    }));
  expect(restoredScroll.scrollTop).toBe(
    Math.min(scrollTop, restoredScroll.maximum)
  );

  await page
    .getByRole('button', {
      name: 'Close settings and go back to projects',
      exact: true
    })
    .click();
  await page.reload();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);
});

test('command palette and shortcut overlay behave as modal dialogs', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('A11y Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.getByRole('button', { name: /^Box \(B\)/ })).toBeVisible();

  const paletteInput = page.getByRole('combobox', { name: 'Search commands' });
  await paletteInput.fill('/');
  const palette = page.getByRole('listbox', { name: 'Commands' });
  await expect(paletteInput).toHaveAttribute('aria-expanded', 'true');
  await expect(paletteInput).toHaveAttribute(
    'aria-controls',
    'command-palette-list'
  );
  // The highlighted row is now exposed, not merely styled.
  await expect(palette.locator('.palette-row.active')).toHaveAttribute(
    'aria-selected',
    'true'
  );
  await expect(paletteInput).toHaveAttribute(
    'aria-activedescendant',
    /command-palette-option-\d+/
  );
  await expect(paletteInput).toBeFocused();
  // One Escape clears the field, closes the list and leaves it. It used to
  // keep the focus, so the "?" the status bar advertises typed into the
  // field instead of opening the shortcuts.
  await page.keyboard.press('Escape');
  await expect(paletteInput).toHaveValue('');
  await expect(palette).toHaveCount(0);
  await expect(paletteInput).not.toBeFocused();

  await page.keyboard.press('?');
  await expect(paletteInput).toHaveValue('');
  const shortcuts = page.getByRole('dialog', {
    name: 'Help & controls',
    exact: true
  });
  await expect(shortcuts).toHaveAttribute('aria-modal', 'true');
  // Focus used to stay on BODY, leaving the dialog unreachable by keyboard.
  await expect(shortcuts.locator(':focus')).toHaveCount(1);
});

test('launcher semantics, empty states, and demo cards hold at mobile width', async ({
  page
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await stubApi(page);
  await page.goto('/');

  await expect(
    page.getByRole('heading', { level: 1, name: 'OpenZCAD' })
  ).toBeVisible();
  await page.getByLabel('Project name').fill('Search Fixture');
  await page.getByRole('button', { name: 'New project' }).click();
  await page.getByRole('button', { name: /^OpenZCAD/ }).click();
  await page.getByLabel('Search projects').fill('no-match');
  await page.getByRole('tab', { name: 'Archive 0' }).click();

  await expect(
    page.getByText('Nothing archived.', { exact: false })
  ).toBeVisible();
  await expect(
    page.getByText('No projects match', { exact: false })
  ).toHaveCount(0);

  const widths = await page.evaluate(() => {
    const body = document.querySelector<HTMLElement>('.start-body');
    const demos = document.querySelector<HTMLElement>('.demo-list');
    return {
      body: body
        ? { client: body.clientWidth, scroll: body.scrollWidth }
        : null,
      demos: demos
        ? { client: demos.clientWidth, scroll: demos.scrollWidth }
        : null,
      document: {
        client: document.documentElement.clientWidth,
        scroll: document.documentElement.scrollWidth
      }
    };
  });
  expect(widths.body?.scroll).toBeLessThanOrEqual(widths.body?.client ?? 0);
  expect(widths.demos?.scroll).toBeLessThanOrEqual(widths.demos?.client ?? 0);
  expect(widths.document.scroll).toBeLessThanOrEqual(widths.document.client);
});

test('settings leave the conversation and its in-flight reply intact', async ({
  page
}) => {
  await stubApi(page, { assistantEnabled: true });
  let releaseReply!: () => void;
  await stubAssistant(
    page,
    new Promise<void>((resolve) => {
      releaseReply = resolve;
    })
  );
  await createProject(page, 'Shell State Part');
  await openAssistant(page);

  await askAssistant(page, 'Add a 10 mm cube');
  const thread = page.locator('.assistant-thread');
  await expect(thread).toContainText('Add a 10 mm cube');

  // Settings used to replace the whole shell. That unmounted the panel, which
  // aborts the request on its way out and takes the thread with it.
  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await expect(settings).toBeVisible();

  releaseReply();
  await page
    .getByRole('button', {
      name: 'Close settings and go back to workspace',
      exact: true
    })
    .click();
  await expect(settings).toHaveCount(0);

  // The press on Settings tucked the stream away; the reply that landed
  // behind it lights the prompt's dot, and focusing the prompt brings it up.
  await expect(page.locator('.command-bar.unread')).toBeVisible();
  await promptField(page).click();
  await expect(thread).toContainText('Add a 10 mm cube');
  // The reply that landed while Settings was up survived the round trip.
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );
});

test('disabling the assistant takes its live preview with it', async ({
  page
}) => {
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Orphan Preview Part');
  await openAssistant(page);

  await askAssistant(page, 'Add a 10 mm cube');
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );

  const status = page.getByRole('contentinfo');
  // Exact-valid patches are previewed before an Apply action is ever offered.
  await expect(
    page.getByRole('button', { name: 'Hide preview', exact: true })
  ).toBeVisible();
  await expect(status).toContainText('Previewing exact proposed geometry.');
  // The preview is unapplied geometry: it shows a body the document does not
  // have, which is what makes an orphaned preview visible at all.
  await expectBodyCount(page, 0);
  await expect(
    page.locator('canvas[data-e2e-rendered-bodies]')
  ).toHaveAttribute('data-e2e-rendered-bodies', '1');

  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'AI Assistant', exact: true }).click();
  await page.getByRole('checkbox', { name: 'AI assistant' }).uncheck();
  await expect(
    page.getByRole('heading', { level: 2, name: 'AI Assistant' })
  ).toBeVisible();
  await expect(
    page.getByRole('checkbox', { name: 'AI assistant' })
  ).not.toBeChecked();
  await page
    .getByRole('button', {
      name: 'Close settings and go back to workspace',
      exact: true
    })
    .click();

  // The panel is gone, so nothing is left that could retire the preview — the
  // workspace has to drop it rather than render a proposal forever.
  await expect(page.locator('.assistant-panel')).toHaveCount(0);
  await expectBodyCount(page, 0);
  await expect(
    page.locator('canvas[data-e2e-rendered-bodies]')
  ).toHaveAttribute('data-e2e-rendered-bodies', '0');
});

test('settings swallow workspace shortcuts instead of editing behind them', async ({
  page
}) => {
  await stubApi(page);
  await createProject(page, 'Shortcut Guard Part');

  await createPrimitiveInPlace(page, 'box');
  const feature = page.locator('.feature-row', { hasText: 'Box' });
  await expect(feature).toBeVisible();

  await page.getByRole('button', { name: 'Open settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  // Move focus off the search field so nothing is merely absorbed by an input.
  await page.getByRole('heading', { level: 1, name: 'Settings' }).click();

  await page.keyboard.press('Backspace');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+k');
  await page.keyboard.press('b');

  await page
    .getByRole('button', {
      name: 'Close settings and go back to workspace',
      exact: true
    })
    .click();

  // Every one of those keys edited or opened something behind the settings UI
  // before the workspace map learned to stand down.
  await expect(feature).toBeVisible();
  await expect(page.getByRole('listbox', { name: 'Commands' })).toHaveCount(0);
  await expect(
    page.getByRole('combobox', { name: 'Search commands' })
  ).not.toBeFocused();
  await expect(page.getByRole('region', { name: 'Box operation' })).toHaveCount(
    0
  );
  await expect(page.getByRole('group', { name: 'Box command' })).toHaveCount(0);
});

test('a direct mode hides the assistant without ending the conversation', async ({
  page
}) => {
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Direct Mode Part');
  await openAssistant(page);

  await askAssistant(page, 'Add a 10 mm cube');
  const thread = page.locator('.assistant-thread');
  await expect(thread).toContainText('Add a 10 mm cube');
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );

  await createPrimitiveInPlace(page, 'box');
  await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();
  // Pressing the Box tool tucked the stream away; bring it back up.
  await openAssistant(page);

  const panel = page.locator('.assistant-panel');
  // Its key put the caret in the composer. Escape hides the proposal's
  // preview, then hands the keys back to the workspace; the stream stays up.
  await expect(promptField(page)).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(promptField(page)).not.toBeFocused();
  await expect(panel).toBeVisible();
  await page.keyboard.press('m');
  await expect(page.getByRole('form', { name: 'Move controls' })).toBeVisible();
  // Hidden, not unmounted: the panel owns the conversation, so entering a
  // direct-manipulation mode has to give back its column without dropping it.
  await expect(panel).toBeHidden();
  await expect(panel).toHaveCount(1);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('form', { name: 'Move controls' })).toBeHidden();
  await expect(panel).toBeVisible();
  await expect(thread).toContainText('Add a 10 mm cube');
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );
});

test('collapsing the assistant tucks it behind the prompt and keeps the thread', async ({
  page
}) => {
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Collapse Part');
  await openAssistant(page);

  await askAssistant(page, 'Add a 10 mm cube');
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );

  await page.getByRole('button', { name: 'Hide the assistant' }).click();

  // The conversation tucks away behind the prompt line, which stays.
  await expect(page.locator('.assistant-panel')).toHaveCount(0);
  await expect(page.locator('.workspace.with-assistant')).toHaveCount(0);
  await expect(page.locator('.command-bar')).toBeVisible();

  await openAssistant(page);
  await expect(page.locator('.assistant-thread')).toContainText(
    'Add a 10 mm cube'
  );

  // The thread belongs to the project, not to the tab that was open at the
  // time: it has to survive a reload, proposal and all.
  await page.reload();
  await expect(page.locator('.assistant-thread')).toContainText(
    'Add a 10 mm cube'
  );
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );
});

test('forcing mouse navigation makes a trackpad-style scroll zoom again', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Wheel Preference Part');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  await expect(
    page.locator('.feature-row-main', { hasText: 'Box' })
  ).toBeVisible();

  const canvas = page.locator('.viewer-host canvas');
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  const pose = async () =>
    page.evaluate(() => {
      const raw = localStorage.getItem('openzcad-workspace-session:v1');
      const views = raw
        ? (
            JSON.parse(raw) as {
              views?: Record<
                string,
                { camera: { position: number[]; target: number[] } }
              >;
            }
          ).views
        : undefined;
      const first = views ? Object.values(views)[0] : undefined;
      return first ? first.camera : null;
    });
  const distance = (camera: { position: number[]; target: number[] }) =>
    Math.hypot(
      camera.position[0]! - camera.target[0]!,
      camera.position[1]! - camera.target[1]!,
      camera.position[2]! - camera.target[2]!
    );

  await canvas.dispatchEvent('wheel', { deltaY: 120, deltaMode: 0 });
  await expect.poll(async () => (await pose()) !== null).toBe(true);

  // That fine two-axis deltas pan under the default classification is covered
  // in the viewport suite. What matters here is that the preference overrides
  // it — the escape hatch for hardware the classification reads wrongly.
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page.getByRole('button', { name: 'Controls', exact: true }).click();
  await page
    .getByRole('radiogroup', { name: 'Scroll wheel' })
    .getByRole('radio', { name: 'Mouse wheel' })
    .check();
  await page
    .getByRole('button', { name: /Back to workspace|Close settings/ })
    .first()
    .click();
  await expect(canvas).toBeVisible();

  const beforeForced = (await pose())!;
  for (let step = 0; step < 8; step += 1) {
    await canvas.dispatchEvent('wheel', { deltaX: 5, deltaY: 4, deltaMode: 0 });
  }
  await expect
    .poll(async () => {
      const now = await pose();
      return now ? Math.abs(distance(now) - distance(beforeForced)) : 0;
    })
    .toBeGreaterThan(0.01);
});

for (const tier of ['free', 'premium'] as const) {
  test(`shows ${tier} membership and effective account limits @ci-smoke`, async ({
    page
  }) => {
    await stubApi(page);
    const premium = tier === 'premium';
    await page.route('**/api/session', (route) =>
      route.fulfill({
        json: {
          userId: 'user_e2e',
          displayName: 'E2E user',
          mode: 'email-code',
          email: 'member@example.com',
          entitlements: {
            tier,
            projectLimit: premium ? 10_000 : 100,
            storageLimitBytes: premium ? 1024 ** 3 : 100 * 1024 ** 2,
            projectStorageLimitBytes: premium ? 1024 ** 3 : 100 * 1024 ** 2,
            artifactLimitBytes: premium ? 1024 ** 3 : 100 * 1024 ** 2,
            ai: {
              requestLimit: premium ? 600 : 6,
              costLimitUnits: premium ? 2400 : 24,
              windowSeconds: 600,
              concurrencyLimit: premium ? 8 : 2
            }
          }
        }
      })
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByLabel('Find a setting').fill('Membership');
    await page.getByRole('button', { name: 'Account', exact: true }).click();
    const membership = page
      .locator('.setting-row')
      .filter({ hasText: 'Membership' });
    await expect(membership).toContainText(premium ? 'Premium' : 'Free');
    await expect(membership).toContainText(
      `${premium ? '10,000' : '100'} cloud projects · ${premium ? '1 GB' : '100 MB'} storage · ${premium ? 600 : 6} hosted AI requests per 10 minutes`
    );
    // One allowance for everything the account stores, not two.
    await expect(membership).not.toContainText('cloud file storage');
    await expect(membership).not.toContainText('project storage');
  });
}

test(
  'optional Glimpse analytics require a new opt-in and withdraw immediately',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await stubApi(page);
    await page.route('**/api/glimpse/usage', (route) =>
      route.fulfill({ status: 204 })
    );
    const requests: unknown[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/api/glimpse/usage'))
        requests.push(request.postDataJSON());
    });
    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page
      .getByRole('button', { name: 'Privacy & data', exact: true })
      .click();
    const consent = page.getByRole('checkbox', {
      name: 'Optional usage analytics',
      exact: true
    });
    const row = page.locator('.setting-row').filter({ has: consent });
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 1000 });
      const copy = await row.locator('.setting-copy').boundingBox();
      const control = await row.locator('.setting-control').boundingBox();
      if (!copy || !control)
        throw new Error('Analytics setting is not visible');
      expect(copy.width).toBeGreaterThan(200);
      expect(
        control.x >= copy.x + copy.width - 1 ||
          control.y >= copy.y + copy.height - 1
      ).toBe(true);
    }
    await expect(consent).not.toBeChecked();
    expect(requests).toEqual([]);
    await consent.check();
    await expect(consent).toBeChecked();
    await page.reload();
    await expect(consent).toBeChecked();
    await expect.poll(() => requests.length).toBe(1);
    expect(requests[0]).toEqual({ event: 'workspace_opened', bucket: 'none' });
    await consent.uncheck();
    await page.reload();
    await expect(consent).not.toBeChecked();
    expect(requests).toHaveLength(1);
  }
);

for (const privacySignal of ['doNotTrack', 'globalPrivacyControl'] as const) {
  test(`analytics consent can be revoked with ${privacySignal} enabled`, async ({
    page
  }) => {
    await stubApi(page);
    await page.addInitScript((signal) => {
      Object.defineProperty(navigator, signal, {
        configurable: true,
        value: signal === 'doNotTrack' ? '1' : true
      });
    }, privacySignal);
    await page.goto('/');
    await page.evaluate(() =>
      localStorage.setItem('openzcad.glimpse.consent.v1', 'granted-v2')
    );
    await page.reload();
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page
      .getByRole('button', { name: 'Privacy & data', exact: true })
      .click();
    const consent = page.getByRole('checkbox', {
      name: 'Optional usage analytics',
      exact: true
    });
    await expect(consent).toBeChecked();
    await consent.uncheck();
    await page.reload();
    await expect(consent).not.toBeChecked();
    expect(
      await page.evaluate(() =>
        localStorage.getItem('openzcad.glimpse.consent.v1')
      )
    ).toBeNull();
  });
}

test('reset settings revokes analytics consent and persists the default', async ({
  page
}) => {
  await stubApi(page);
  await page.route('**/api/glimpse/usage', (route) =>
    route.fulfill({ status: 204 })
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page
    .getByRole('button', { name: 'Privacy & data', exact: true })
    .click();
  const consent = page.getByRole('checkbox', {
    name: 'Optional usage analytics',
    exact: true
  });
  await consent.check();
  await page.getByRole('button', { name: 'Advanced', exact: true }).click();
  await page
    .getByRole('button', { name: 'Reset settings', exact: true })
    .click();
  // Asked in-page, never with a native confirm.
  await page
    .getByRole('alertdialog', { name: 'Reset settings on this device?' })
    .getByRole('button', { name: 'Reset settings', exact: true })
    .click();
  await page
    .getByRole('button', { name: 'Privacy & data', exact: true })
    .click();
  await expect(consent).not.toBeChecked();
  await page.reload();
  await expect(consent).not.toBeChecked();
  expect(
    await page.evaluate(() =>
      localStorage.getItem('openzcad.glimpse.consent.v1')
    )
  ).toBeNull();
});

test('analytics consent follows a new cross-tab opt-in after withdrawal', async ({
  page,
  context
}) => {
  const second = await context.newPage();
  for (const tab of [page, second]) {
    await stubApi(tab);
    await tab.route('**/api/glimpse/usage', (route) =>
      route.fulfill({ status: 204 })
    );
    await tab.goto('/');
    await expect(
      tab.getByRole('button', { name: 'Open settings' })
    ).toBeVisible();
  }
  // Load both tabs before opening settings: that overlay's navigation state
  // is persisted and would otherwise already be open in the second tab.
  for (const tab of [page, second]) {
    await tab.getByRole('button', { name: 'Open settings' }).click();
    await tab
      .getByRole('button', { name: 'Privacy & data', exact: true })
      .click();
  }
  const consent = page.getByRole('checkbox', {
    name: 'Optional usage analytics',
    exact: true
  });
  const secondConsent = second.getByRole('checkbox', {
    name: 'Optional usage analytics',
    exact: true
  });
  await consent.check();
  await expect(secondConsent).toBeChecked();
  await consent.uncheck();
  await expect(secondConsent).not.toBeChecked();
  await secondConsent.check();
  await expect(consent).toBeChecked();
});

test('cloud-off suppresses analytics while keeping the saved consent revocable', async ({
  page
}) => {
  await stubApi(page);
  const usage: unknown[] = [];
  await page.route('**/api/glimpse/usage', (route) => {
    usage.push(route.request().postDataJSON());
    return route.fulfill({ status: 204 });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page
    .getByRole('button', { name: 'Privacy & data', exact: true })
    .click();
  const consent = page.getByRole('checkbox', {
    name: 'Optional usage analytics',
    exact: true
  });
  await consent.check();
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page
    .getByRole('checkbox', { name: 'Cloud features', exact: true })
    .uncheck();
  expect(usage).toEqual([]);
  expect(
    await page.evaluate(() =>
      localStorage.getItem('openzcad-cloud-functions-enabled:v1')
    )
  ).toBe('false');
  await page.reload();
  await expect(
    page.getByRole('checkbox', { name: 'Cloud features', exact: true })
  ).not.toBeChecked();
  expect(usage).toEqual([]);
  await page
    .getByRole('button', { name: 'Privacy & data', exact: true })
    .click();
  await expect(consent).toBeChecked();
  await consent.uncheck();
  expect(
    await page.evaluate(() =>
      localStorage.getItem('openzcad.glimpse.consent.v1')
    )
  ).toBeNull();
});

test('cloud statistics require acknowledged consent and keep a failed withdrawal visible', async ({
  page
}) => {
  await stubApi(page);
  const changes: unknown[] = [];
  let enabled = false;
  let failWithdrawal = true;
  let releaseGrant!: () => void;
  const grantGate = new Promise<void>((resolve) => {
    releaseGrant = resolve;
  });
  const expiresAt = new Date(Date.now() + 30 * 86400000).toISOString();
  await page.route('**/api/glimpse/account-consent', async (route) => {
    if (route.request().method() === 'POST') {
      const input = route.request().postDataJSON() as {
        enabled: boolean;
        version: number;
      };
      changes.push(input);
      if (input.enabled) await grantGate;
      if (!input.enabled && failWithdrawal) {
        failWithdrawal = false;
        await route.fulfill({ status: 503, json: { error: 'Unavailable' } });
        return;
      }
      enabled = input.enabled;
    }
    await route.fulfill({
      json: { enabled, expiresAt: enabled ? expiresAt : null }
    });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Open settings' }).click();
  await page
    .getByRole('button', { name: 'Privacy & data', exact: true })
    .click();
  const consent = page.getByRole('checkbox', {
    name: 'Cloud account statistics for 30 days',
    exact: true
  });
  const row = page.locator('.setting-row').filter({ has: consent });
  await expect(consent).toBeEnabled();
  await expect(consent).not.toBeChecked();
  await consent.click();
  try {
    await expect(consent).toBeDisabled();
    await expect(consent).not.toBeChecked();
  } finally {
    releaseGrant();
  }
  await expect(consent).toBeChecked();
  await expect(row).toContainText(
    `Enabled until ${expiresAt.slice(0, 10)} UTC.`
  );
  await consent.click();
  await expect(row).toContainText(
    'Could not confirm this change. Refresh before trying again.'
  );
  await expect(consent).toBeChecked();
  await expect(consent).toBeEnabled();
  await consent.click();
  await expect(consent).not.toBeChecked();
  await expect(row).toContainText(
    'Withdrawn. Future cloud snapshots exclude this account.'
  );
  // Version 3 names save activity (Glimpse review, 13 Nov 2026).
  expect(changes).toEqual([
    { enabled: true, version: ACCOUNT_STATISTICS_VERSION },
    { enabled: false, version: ACCOUNT_STATISTICS_VERSION },
    { enabled: false, version: ACCOUNT_STATISTICS_VERSION }
  ]);
});

test('consented diagnostics count transaction edits without sending names', async ({
  page
}) => {
  await stubApi(page);
  await page.addInitScript(() =>
    localStorage.setItem('openzcad.glimpse.consent.v1', 'granted-v2')
  );
  const requests: Array<{ event: string; bucket: string }> = [];
  await page.route('**/api/glimpse/usage', (route) => {
    requests.push(
      route.request().postDataJSON() as { event: string; bucket: string }
    );
    return route.fulfill({ status: 204 });
  });
  await createProject(page, 'Private diagnostic project');
  await createPrimitiveInPlace(page, 'box');
  await expectBodyCount(page, 1);
  const observations = (event: string) =>
    requests.filter((row) => row.event === event);
  await expect
    .poll(() => observations('feature_operation'))
    .toEqual([{ event: 'feature_operation', bucket: 'primitive.add' }]);
  await expect
    .poll(() => observations('part_count'))
    .toEqual([{ event: 'part_count', bucket: '1' }]);
  const row = page
    .locator('.feature-row')
    .filter({ has: page.locator('.feature-name', { hasText: /^Box$/ }) });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const name = page.getByRole('textbox', { name: 'Rename Box', exact: true });
  await name.fill('Private renamed feature');
  await name.press('Enter');
  await expect(
    page.locator('.feature-name', { hasText: /^Private renamed feature$/ })
  ).toBeVisible();
  await expect
    .poll(() => observations('feature_operation'))
    .toEqual([
      { event: 'feature_operation', bucket: 'primitive.add' },
      { event: 'feature_operation', bucket: 'node.rename' }
    ]);
  await expect
    .poll(() => observations('part_count'))
    .toEqual([
      { event: 'part_count', bucket: '1' },
      { event: 'part_count', bucket: '1' }
    ]);
  await expect.poll(() => observations('feature_used')).toHaveLength(2);
  await createPrimitiveInPlace(page, 'cylinder');
  await expectBodyCount(page, 2);
  await expect
    .poll(() => observations('part_count').at(-1)?.bucket)
    .toBe('2_10');
  // U09: Union runs in place: two bodies, then Done.
  await page.getByRole('button', { name: /^Union \(U\)/ }).click();
  await pickObjectsBody(page, 'Box 1');
  await pickObjectsBody(page, 'Cylinder 1');
  await finishInPlaceCommand(page, 'Union');
  await expectBodyCount(page, 1);
  await expect
    .poll(() => observations('feature_operation').at(-1))
    .toEqual({
      event: 'feature_operation',
      bucket: 'feature.boolean'
    });
  await expect.poll(() => observations('part_count').at(-1)?.bucket).toBe('1');
  expect(JSON.stringify(requests)).not.toContain('Private');
});

test(
  'Anthropic provider selects its official API and persists after reload',
  { tag: '@smoke' },
  async ({ page }) => {
    await stubApi(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page
      .getByRole('button', { name: 'AI Assistant', exact: true })
      .click();
    await page.getByRole('checkbox', { name: 'AI assistant' }).check();
    await page
      .getByRole('radio', { name: 'Personal token', exact: true })
      .click();
    await page
      .getByLabel('AI provider', { exact: true })
      .selectOption('anthropic');
    await expect(page.getByLabel('AI model', { exact: true })).toHaveValue(
      'claude-sonnet-5-5'
    );
    await expect(page.getByLabel('AI API endpoint')).toHaveCount(0);
    await page.getByLabel('AI reasoning level').selectOption('off');
    await page.getByLabel('AI model', { exact: true }).fill('claude-opus-5-5');
    await expect(page.getByLabel('AI reasoning level')).toHaveValue(
      'provider-default'
    );
    await expect(
      page.getByRole('option', { name: 'Off', exact: true })
    ).toBeDisabled();
    await page
      .getByLabel('AI model', { exact: true })
      .fill('claude-sonnet-5-5');
    await page.reload();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(page.getByLabel('AI provider', { exact: true })).toHaveValue(
      'anthropic'
    );
    await expect(page.getByLabel('AI model', { exact: true })).toHaveValue(
      'claude-sonnet-5-5'
    );
  }
);
