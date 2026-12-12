import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  createProject,
  expect,
  modelPanel,
  promptField,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

test('a remapped shortcut works, refuses a taken key by name and survives a reload', async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await createProject(page, 'Keymap remap');
  const grid = page.getByRole('button', { name: /^Toggle grid/ });
  await expect(grid).toHaveAccessibleName('Toggle grid (G)');

  await page.getByRole('button', { name: 'Open settings' }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  await settings.getByRole('button', { name: 'Controls', exact: true }).click();
  const add = settings.getByRole('button', {
    name: 'Add a shortcut for Toggle the grid'
  });
  await add.click();
  // F is Fit view's: refused, with the holder named, and still listening.
  await page.keyboard.press('f');
  await expect(settings.getByRole('alert')).toHaveText(
    'F is already Fit view. Remove it there first.'
  );
  await page.keyboard.press('h');
  await settings
    .getByRole('button', { name: 'Remove G from Toggle the grid' })
    .click();
  await expect(
    settings.locator('[data-keymap-command="view-grid"] kbd')
  ).toHaveText(['H']);
  await page
    .getByRole('button', { name: /Back to workspace|Close settings/ })
    .first()
    .click();

  // Every surface that names the key names the new one.
  await expect(grid).toHaveAccessibleName('Toggle grid (H)');
  const before = await grid.getAttribute('aria-pressed');
  // G no longer toggles the grid and H does: one flip across both presses.
  await page.keyboard.press('g');
  await page.keyboard.press('h');
  await expect(grid).not.toHaveAttribute('aria-pressed', before ?? '');

  await page.reload();
  await expect(grid).toHaveAccessibleName('Toggle grid (H)', {
    timeout: 30_000
  });
  const reloaded = await grid.getAttribute('aria-pressed');
  // The command owns its key: a remap onto a chord the browser also uses
  // (Ctrl+P prints) must not do both, so the keydown is consumed.
  await page.evaluate(() => {
    window.addEventListener(
      'keydown',
      (event) => {
        (window as { lastKeyConsumed?: boolean }).lastKeyConsumed =
          event.defaultPrevented;
      },
      { once: true }
    );
  });
  await page.keyboard.press('h');
  await expect(grid).not.toHaveAttribute('aria-pressed', reloaded ?? '');
  expect(
    await page.evaluate(
      () => (window as { lastKeyConsumed?: boolean }).lastKeyConsumed
    )
  ).toBe(true);

  // The shortcut reference shows the live binding.
  await page.keyboard.press('?');
  const reference = page.getByRole('dialog', { name: 'Help & controls' });
  await expect(
    reference.locator('.shortcut-row', { hasText: 'Toggle the grid' })
  ).toContainText('H');
});

async function selectCylinderCap(page: Page, name: string) {
  await stubApi(page);
  await createProject(page, name);
  await createPrimitiveInPlace(page, 'cylinder', {
    sizes: { radius: '14', height: '28' }
  });
  const cylinder = page.locator('.feature-row-main', { hasText: 'Cylinder' });
  await expect(cylinder).toBeVisible();
  await cylinder.click();
  // A held topology pick reports no selection while the exact model is
  // updating. Wait for the cap acknowledgement before exercising shortcuts.
  await expect
    .poll(() =>
      page.locator('.viewer-host canvas').evaluate(
        (element) =>
          new Promise<string | null>((resolve) => {
            element.dispatchEvent(
              new CustomEvent('openzcad:e2e-select-cylinder', {
                detail: {
                  surface: 'cap',
                  resolve: (geometry: { surfaceType: string } | null) =>
                    resolve(geometry?.surfaceType ?? null)
                }
              })
            );
          })
      )
    )
    .toBe('plane');
  await expect(
    page.getByRole('region', { name: 'Offset Face operation' })
  ).toBeVisible();
}

test('a second key for Normal to face works while a button has focus', async ({
  page
}) => {
  // Space yields to a focused button, which presses on it; a remapped key
  // has no such claim and must still turn the view.
  await page.addInitScript(() => {
    if (localStorage.getItem('openzcad-app-settings:v1')) return;
    localStorage.setItem(
      'openzcad-app-settings:v1',
      JSON.stringify({
        settings: {
          keymap: { overrides: { 'view-normal-to-face': ['Space', 'N'] } }
        },
        syncedRevision: null
      })
    );
  });
  await selectCylinderCap(page, 'Keymap normal');
  await page.getByRole('button', { name: /^Fit view/ }).focus();
  await page.keyboard.press('n');
  await expect(page.getByRole('contentinfo')).toContainText(
    'viewing normal to face'
  );
});

test('Space turns to the face from a number field that keeps focus', async ({
  page
}) => {
  // A number or expression field takes no spaces, so Space still reaches
  // Normal to face; only controls that use Space keep it.
  await selectCylinderCap(page, 'Keymap numeric');
  // No such field stays up after a face pick today, so one stands in: the
  // contract is the handler's, whichever field holds focus.
  await page.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'number';
    input.setAttribute('aria-label', 'Stand-in number field');
    document.body.append(input);
  });
  const field = page.getByRole('spinbutton', { name: 'Stand-in number field' });
  await field.focus();
  await expect(field).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('contentinfo')).toContainText(
    'viewing normal to face'
  );
});

test('Space bound to another command yields to a focused button', async ({
  page
}) => {
  // One key press, one action: with a button focused, Space presses it and
  // runs nothing else, whichever command the keymap gives Space to.
  await page.addInitScript(() => {
    if (localStorage.getItem('openzcad-app-settings:v1')) return;
    localStorage.setItem(
      'openzcad-app-settings:v1',
      JSON.stringify({
        settings: {
          keymap: {
            overrides: { 'view-normal-to-face': [], 'view-grid': ['Space'] }
          }
        },
        syncedRevision: null
      })
    );
  });
  await stubApi(page);
  await createProject(page, 'Keymap space');
  const grid = page.getByRole('button', { name: /^Toggle grid/ });
  await expect(grid).toHaveAccessibleName('Toggle grid (Space)');

  const before = await grid.getAttribute('aria-pressed');
  await page.locator('body').click({ position: { x: 1, y: 1 } });
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.keyboard.press('Space');
  await expect(grid).not.toHaveAttribute('aria-pressed', before ?? '');

  // Focused on the grid button itself: Space presses it once, so the grid
  // flips back exactly once rather than twice.
  const after = await grid.getAttribute('aria-pressed');
  await grid.focus();
  await page.keyboard.press('Space');
  await expect(grid).not.toHaveAttribute('aria-pressed', after ?? '');
});

for (const modifier of ['Control', 'Meta'] as const) {
  test(`Ctrl+A bound to the command bar selects a field's text and opens the bar elsewhere (${modifier}, #2150)`, async ({
    page
  }) => {
    // One custom binding, two paths: from a text field the chord edits the
    // field, as it does unbound; from the workspace it runs the command.
    await page.addInitScript(() => {
      if (localStorage.getItem('openzcad-app-settings:v1')) return;
      localStorage.setItem(
        'openzcad-app-settings:v1',
        JSON.stringify({
          settings: {
            keymap: { overrides: { 'command-palette': ['Ctrl+K', 'Ctrl+A'] } }
          },
          syncedRevision: null
        })
      );
    });
    await stubApi(page);
    await createProject(page, `Keymap select all ${modifier}`);
    const options = page.getByRole('listbox', { name: 'Commands' });

    await revealModelPanel(page, 'Objects');
    const find = modelPanel(page, 'Objects').getByLabel(
      'Find an object by name'
    );
    await find.click();
    await page.keyboard.type('spindle');
    await page.keyboard.press(`${modifier}+a`);
    await expect(find).toBeFocused();
    await expect(options).toHaveCount(0);
    // Chromium selects all on Cmd on macOS and on Ctrl elsewhere (Control+A
    // moves to the start there); both spell one chord to the keymap, so for
    // the other modifier it is enough that the bar stayed shut.
    if (modifier === (process.platform === 'darwin' ? 'Meta' : 'Control')) {
      expect(
        await find.evaluate((element: HTMLInputElement) => [
          element.selectionStart,
          element.selectionEnd
        ])
      ).toEqual([0, 7]);
    }

    await page.locator('.viewer-host canvas').click();
    await page.keyboard.press(`${modifier}+a`);
    await expect(promptField(page)).toBeFocused();
    await expect(options).toBeVisible();
  });
}

test('on a Mac, Control+E bound to the command bar stays with a text field and ⌘+E does not (#3179)', async ({
  page
}) => {
  // Control+E moves a Mac field's caret to the line's end; ⌘+E spells the
  // same chord to the keymap and still runs the binding, as Control+E does
  // from the workspace.
  await page.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', {
      get: () => 'MacIntel'
    });
    if (localStorage.getItem('openzcad-app-settings:v1')) return;
    localStorage.setItem(
      'openzcad-app-settings:v1',
      JSON.stringify({
        settings: {
          keymap: { overrides: { 'command-palette': ['Ctrl+K', 'Ctrl+E'] } }
        },
        syncedRevision: null
      })
    );
  });
  await stubApi(page);
  await createProject(page, 'Keymap Mac Control');
  const options = page.getByRole('listbox', { name: 'Commands' });

  await revealModelPanel(page, 'Objects');
  const find = modelPanel(page, 'Objects').getByLabel('Find an object by name');
  await find.click();
  await page.keyboard.type('spindle');
  await page.keyboard.press('Control+e');
  await expect(find).toBeFocused();
  await expect(options).toHaveCount(0);

  await page.keyboard.press('Meta+e');
  await expect(options).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toHaveCount(0);

  await page.locator('.viewer-host canvas').click();
  await page.keyboard.press('Control+e');
  await expect(promptField(page)).toBeFocused();
  await expect(options).toBeVisible();
});
