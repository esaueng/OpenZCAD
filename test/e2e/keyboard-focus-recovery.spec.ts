import type { Page } from '@playwright/test';
import {
  createPrimitiveInPlace,
  expect,
  expectBodyCount,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * Keyboard recovery found by production QA (2026-10-29):
 * - F004: drawing on the sketch canvas left focus on the toolbar tile last
 *   tabbed to, so Enter pressed that tile and switched the sketch tool.
 * - F012: Escape did not close the Controls sheet, though the sheet itself
 *   lists Escape as "Close the active dialog".
 * - F010: command search could turn a section cut on in View mode, which
 *   has no instrument rail, leaving nothing that showed or ended the cut.
 */

async function createProject(
  page: Page,
  name: string,
  api: Parameters<typeof stubApi>[1] = {}
) {
  page.setDefaultTimeout(15_000);
  await stubApi(page, api);
  await page.goto('/');
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(
    page.getByRole('button', { name: /^Sketch \(S\)/ })
  ).toBeVisible();
}

test(
  'a canvas press takes focus off a tabbed-to sketch tile, so Enter keeps the tool',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await createProject(page, 'Sketch focus');
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await page.getByRole('button', { name: 'Top (XY)' }).click();
    const tools = page.getByRole('toolbar', { name: 'Sketch tools' });
    await expect(tools).toBeVisible();
    const line = tools.getByRole('button', { name: 'Line', exact: true });
    const arc = tools.getByRole('button', { name: 'Arc', exact: true });
    await expect(line).toHaveAttribute('aria-pressed', 'true');

    // Keyboard focus parked on another tile, as Tab leaves it.
    await arc.focus();
    await expect(arc).toBeFocused();

    const bounds = (await page.locator('.viewer-host canvas').boundingBox())!;
    await page.mouse.click(
      bounds.x + bounds.width * 0.4,
      bounds.y + bounds.height * 0.5
    );
    await expect(arc).not.toBeFocused();
    await page.mouse.click(
      bounds.x + bounds.width * 0.55,
      bounds.y + bounds.height * 0.5
    );
    await page.keyboard.press('Enter');

    await expect(line).toHaveAttribute('aria-pressed', 'true');
    await expect(arc).not.toHaveAttribute('aria-pressed', 'true');
  }
);

test(
  'Escape closes the Controls sheet, with focus on Close or in the list',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await createProject(page, 'Controls sheet');
    const controls = page.getByRole('dialog', {
      name: 'Help & controls',
      exact: true
    });

    await page.keyboard.press('?');
    await expect(controls).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(controls).toHaveCount(0);

    // Focus inside the sheet, as Tab leaves it, still closes on Escape.
    await page.keyboard.press('?');
    await expect(controls).toBeVisible();
    await controls.getByRole('region', { name: 'Controls list' }).focus();
    await page.keyboard.press('Escape');
    await expect(controls).toHaveCount(0);
  }
);

test(
  'a cut turned on from command search in View mode shows there and turns off',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await createProject(page, 'View section');
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'View' })
      .click();

    const section = page.getByRole('group', { name: 'Section view' });
    await expect(section).toHaveCount(0);
    await page
      .getByRole('combobox', { name: 'Search commands' })
      .fill('/Section view');
    await page.keyboard.press('Enter');
    // View has no section controls: the status line says the cut is on, on
    // its first plane, Front (XZ).
    const line = page.locator('.workspace-toast:not(.hidden)');
    await expect(line.getByRole('status')).toHaveText('Section · XZ plane');
    await expect(section).toHaveCount(0);

    const turnOff = line.getByRole('button', { name: 'Turn off section view' });
    await turnOff.click();
    await expect(turnOff).toHaveCount(0);
  }
);

test('Ctrl+J twice gives the next shortcut back to the workspace', async ({
  page
}) => {
  await createProject(page, 'Assistant key', { assistantEnabled: true });
  const field = page.getByRole('combobox', { name: 'Search commands' });
  const panel = page.locator('.assistant-panel');
  await page.keyboard.press('Control+j');
  await expect(panel).toBeVisible();
  await expect(field).toBeFocused();
  await page.keyboard.press('Control+j');
  await expect(panel).toBeHidden();
  await expect(field).not.toBeFocused();
  await page.keyboard.press('b');
  await expect(field).toHaveValue('');
  await expect(page.getByRole('group', { name: 'Box command' })).toBeVisible();
});

test('Turn on opens the assistant with its field ready to type', async ({
  page
}) => {
  await createProject(page, 'Assistant off');
  await page.keyboard.press('Control+j');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.locator('.assistant-panel')).toBeVisible();
  await expect(
    page.getByRole('combobox', { name: 'Search commands' })
  ).toBeFocused();
});

test('Turn on in View says where the assistant works', async ({ page }) => {
  await createProject(page, 'Assistant in View');
  const modes = page.getByRole('group', { name: 'Workspace mode' });
  // View locks the model, and the assistant with it: the field that opened
  // here was an ordinary search.
  await modes.getByRole('button', { name: 'View' }).click();
  await page.keyboard.press('Control+j');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.locator('.toast-message')).toContainText(
    'The assistant works in Build and Draw.'
  );
  await expect(
    page.getByRole('combobox', { name: 'Search commands' })
  ).not.toBeFocused();
  await modes.getByRole('button', { name: 'Build' }).click();
  await expect(page.locator('.assistant-panel')).toBeVisible();
});

test('Undo on a dropped command waits for a workspace that can edit', async ({
  page
}) => {
  await createProject(page, 'Dropped command');
  const box = page.getByRole('group', { name: 'Box command' });
  await page.keyboard.press('b');
  await expect(box).toBeVisible();
  await page.keyboard.type('35');
  await page.keyboard.press('Enter');
  await page
    .getByRole('button', { name: /^Sphere/ })
    .first()
    .click();
  const notice = page.locator('.toast', { hasText: 'Box canceled' });
  await expect(notice).toBeVisible();
  // Its Undo stays up while it is hovered or focused.
  await page.keyboard.press('v');
  const view = page
    .getByRole('group', { name: 'Workspace mode' })
    .getByRole('button', { name: 'View', exact: true });
  await view.click();
  await expect(view).toHaveAttribute('aria-pressed', 'true');
  await notice.getByRole('button', { name: 'Undo' }).click();
  await expect(page.getByRole('contentinfo')).toContainText(
    'Cannot go back to Box'
  );
  await expect(box).toHaveCount(0);
});

test(
  'a shortcut that closes the Display or Standard views menu leaves the keyboard on its button',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    await createProject(page, 'Menu focus');
    const field = page.getByRole('combobox', { name: 'Search commands' });
    const grid = page.getByRole('button', { name: /^Toggle grid/ });
    const box = page.getByRole('group', { name: 'Box command' });

    const closesOnShortcut = async (
      opener: ReturnType<Page['getByRole']>,
      menu: ReturnType<Page['getByRole']>
    ) => {
      // Opened from the keyboard, with Tab on its first item.
      const openOnItem = async () => {
        await opener.focus();
        await page.keyboard.press('Enter');
        await expect(menu).toBeVisible();
        await page.keyboard.press('Tab');
        await expect(menu.getByRole('button').first()).toBeFocused();
      };
      const shown = await grid.getAttribute('aria-pressed');
      await openOnItem();
      await page.keyboard.press('g');
      await expect(menu).toHaveCount(0);
      await expect(grid).not.toHaveAttribute('aria-pressed', shown!);
      await expect(opener).toBeFocused();

      // A press elsewhere keeps what it pressed.
      await openOnItem();
      await field.click();
      await expect(menu).toHaveCount(0);
      await expect(field).toBeFocused();
      await page.keyboard.press('Escape');
      return openOnItem;
    };

    const display = page.getByRole('button', { name: /^Display mode/ });
    const displayMenu = page.getByRole('group', { name: 'Display' });
    const views = page.getByRole('button', { name: 'Standard views' });
    const viewsMenu = page.getByRole('group', { name: 'Standard views' });

    // Build's viewer bar. A tool that takes the keyboard for itself has it.
    const openDisplay = await closesOnShortcut(display, displayMenu);
    await openDisplay();
    await page.keyboard.press('b');
    await expect(displayMenu).toHaveCount(0);
    await expect(box).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(box).toHaveCount(0);
    await closesOnShortcut(views, viewsMenu);

    // View's bar.
    await page
      .getByRole('group', { name: 'Workspace mode' })
      .getByRole('button', { name: 'View' })
      .click();
    await expect(
      page.getByRole('toolbar', { name: 'View tools' })
    ).toBeVisible();
    await closesOnShortcut(display, displayMenu);
    await closesOnShortcut(views, viewsMenu);
  }
);

test('the same menus opened from More, on a rail too short for them, leave it there too', async ({
  page
}) => {
  await createProject(page, 'Menu focus, short');
  await page.setViewportSize({ width: 1280, height: 420 });
  for (const [tool, name] of [
    [/^Standard views/, 'Standard views'],
    [/^Display mode/, 'Display']
  ] as const) {
    await page.getByRole('button', { name: 'More view tools' }).click();
    await page
      .getByRole('group', { name: 'More view tools' })
      .getByRole('button', { name: tool })
      .press('Enter');
    const menu = page.getByRole('group', { name, exact: true });
    await expect(menu).toBeVisible();
    await menu.getByRole('button').first().focus();
    await page.keyboard.press('g');
    await expect(menu).toHaveCount(0);
    await expect(
      page.getByRole('button', { name: tool }).and(page.locator('.rail-button'))
    ).toBeFocused();
  }
});
