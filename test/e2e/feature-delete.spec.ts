import type { Page } from '@playwright/test';
import {
  clickHistoryEndRow,
  expect,
  expectBodyCount,
  modelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

/**
 * The Undo toast, the status toast and the search bar share one lane. Each
 * notice used to carry a fixed offset of its own, so the Undo toast was drawn
 * over the status toast ("Deleted … Undo" across "Measuring … as stale"),
 * over the selection chip that then lived in the lane, and over the chrome
 * under the lane.
 * Every visible notice now has pixels of its own, and the toast stands clear
 * above the search bar and beside the readout.
 */
async function expectNoticeLaneClear(page: Page) {
  const lane = await page.evaluate(async () => {
    const selectors = [
      '.toast',
      '.workspace-toast',
      '.workspace-toast-body',
      '.activity-pill'
    ];
    // Past the pop-in and the status fade: the pop-in's transform nudges the
    // toast's box while it runs.
    await Promise.all(
      selectors
        .flatMap((selector) => [...document.querySelectorAll(selector)])
        .flatMap((element) => element.getAnimations())
        .map((animation) => animation.finished)
    );
    const box = (selector: string) => {
      const element = document.querySelector(selector);
      if (!element) return null;
      for (
        let node: Element | null = element;
        node;
        node = node.parentElement
      ) {
        if (Number(getComputedStyle(node).opacity) === 0) return null;
      }
      const { top, bottom, left, right, width } =
        element.getBoundingClientRect();
      // `display: none` (a hint with nothing to say).
      if (width === 0) return null;
      return { top, bottom, left, right };
    };
    return {
      toast: box('.toast'),
      bar: box('.command-bar-row'),
      ruler: box('.viewport-scale-indicator'),
      rows: {
        status: box('.workspace-toast-body'),
        pill: box('.activity-pill'),
        hint: box('.workspace-hint')
      }
    };
  });
  expect(lane.toast).not.toBeNull();
  // The search bar is the chrome the lane stands on.
  expect(lane.bar).not.toBeNull();
  expect(lane.toast!.bottom).toBeLessThanOrEqual(lane.bar!.top);
  // The scale bar stands in the bottom-left corner, under the column (the
  // readout there draws only in a sketch).
  expect(lane.ruler).not.toBeNull();
  expect(
    lane.toast!.right <= lane.ruler!.left ||
      lane.toast!.left >= lane.ruler!.right ||
      lane.toast!.bottom <= lane.ruler!.top
  ).toBe(true);
  // A running or warning status keeps its own row under the toast (a
  // settled one steps aside rather than repeat it), as do the activity pill
  // and the guidance hint.
  for (const [name, row] of Object.entries(lane.rows)) {
    if (!row) continue;
    expect(lane.toast!.bottom, `toast clears the ${name}`).toBeLessThanOrEqual(
      row.top
    );
  }
}

/**
 * Deleting a feature from its history row used to be instant, silent and
 * unguarded: the row's trash icon removed the feature and everything built
 * on it, and the only trace was one line in the status log. The toast is
 * what makes that reversible without knowing the shortcut, and it says how
 * much was resting on the feature before the model shows it.
 */
test('deleting a history feature raises an undoable toast that counts its dependents', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();

  const status = page.getByRole('contentinfo');
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 60_000 }
  );
  const summary = page.getByRole('group', { name: 'Workspace status' });
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible();

  const bossRow = page.locator('.feature-row', { hasText: 'Boss' }).first();
  await bossRow.hover();
  // Delete is in the row's ⋯ menu. The load-bearing delete confirms first,
  // in-page, naming what builds on the feature. It was a native confirm,
  // which embedded browsers answer with Cancel unseen: every delete of a
  // load-bearing feature did nothing and said nothing.
  await bossRow
    .getByRole('button', { name: 'More actions for Boss', exact: true })
    .click();
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Delete “Boss”?' });
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText(/\d+ later features build on it/);
  await expect(confirm.getByRole('listitem').first()).toBeVisible();
  // The dialog owns the keyboard as well as pointer input. A tool shortcut
  // must not open a workspace form behind the confirmation.
  await page.keyboard.press('b');
  // Cancel keeps the feature.
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirm).toHaveCount(0);
  await expect(
    page
      .getByRole('region', { name: 'Feature inspector' })
      .getByRole('textbox', { name: /^Width/ })
  ).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Box command' })).toHaveCount(0);
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible();
  // The Del key reaches the same dialog from a selected history row.
  await page.locator('.feature-row-main', { hasText: /^Boss/ }).first().click();
  await page.keyboard.press('Delete');
  await expect(confirm).toBeVisible();
  // Focus starts on Cancel: a reflex Enter after Del keeps every dependent.
  await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(confirm).toHaveCount(0);
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible();
  await page.keyboard.press('Delete');
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete' }).click();

  const toast = page.locator('.toast');
  await expect(toast).toHaveText(/Deleted Boss · \d+ features depended on it/);
  const count = Number(
    (await toast.textContent())?.match(/(\d+) features/)?.[1] ?? '0'
  );
  expect(count).toBeGreaterThanOrEqual(4);
  await expect(summary.getByLabel(/ · 16 features · /)).toBeVisible();
  await expectNoticeLaneClear(page);

  // The full stack: a selection, a rebuild still running and the Undo
  // toast at once. The selection is named beside the pick now, not in the
  // lane, and the lane must still stack cleanly with it. Holding the toast under the pointer keeps it up while the
  // pick lands. The running tone is set directly: a real rebuild is over
  // before a spec could measure it, and the lane keys on the tone alone.
  await toast.hover();
  const canvas = page.locator('.viewer-host canvas');
  const canvasBox = (await canvas.boundingBox())!;
  await page.mouse.click(
    canvasBox.x + canvasBox.width / 2,
    canvasBox.y + canvasBox.height / 2
  );
  await expect(page.locator('.selection-callout-chip')).toBeVisible();
  await toast.hover();
  await status.evaluate((footer) => {
    footer.classList.remove('ready', 'hidden');
    footer.classList.add('running');
  });
  await expectNoticeLaneClear(page);

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(toast).toHaveCount(0);
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible({
    timeout: 60_000
  });
  await expect(status).toContainText('Undid Delete Boss.');
});

/**
 * History rows select one at a time, so clearing out a run of abandoned
 * steps meant one menu, one confirm and one toast per row. Shift-click
 * picks a range, Delete removes it as one undoable step, and one Undo
 * brings every step back.
 */
test('shift-click selects a run of history rows that delete and undo together', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  const status = page.getByRole('contentinfo');
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 60_000 }
  );
  const summary = page.getByRole('group', { name: 'Workspace status' });
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible();

  const rows = page.locator('.history-timeline .feature-row-main');
  await clickHistoryEndRow(page, rows.nth(-3));
  await rows.nth(-1).click({ modifiers: ['Shift'] });
  const bar = page.getByRole('toolbar', { name: 'Selected steps' });
  await expect(bar).toContainText('3 selected');
  await expect(
    page.locator('.history-timeline .feature-row.in-batch')
  ).toHaveCount(3);
  // The batch stands alone: no edit card stays open on one of its steps.
  await expect(
    page.locator('.history-timeline .feature-row.selected')
  ).toHaveCount(0);
  await page.keyboard.press('Delete');
  const confirm = page.getByRole('alertdialog', { name: 'Delete 3 features?' });
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.getByRole('button', { name: 'Delete' }).click();
  }
  const toast = page.locator('.toast');
  await expect(toast).toHaveText(/Deleted 3 features/);
  await expect(summary.getByLabel(/ · 14 features · /)).toBeVisible({
    timeout: 60_000
  });
  await expect(bar).toHaveCount(0);

  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible({ timeout: 60_000 });
});

/**
 * The workspace and the project library share one toast slot. Going back to
 * the projects used to leave a workspace notice standing on the shelf, over
 * the cards, its lifetime restarted by the remount — and an Undo there had
 * no document left to undo in. Leaving the model now takes its notice too.
 */
test('going back to the projects leaves the workspace notice behind', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  const status = page.getByRole('contentinfo');
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 60_000 }
  );
  const summary = page.getByRole('group', { name: 'Workspace status' });
  await expect(
    summary.getByLabel(/ · 17 features · 1 body\. Sync /)
  ).toBeVisible();

  await clickHistoryEndRow(
    page,
    page.locator('.history-timeline .feature-row-main').last()
  );
  await page.keyboard.press('Delete');
  const confirm = page.getByRole('alertdialog', { name: /^Delete “/ });
  if (await confirm.isVisible().catch(() => false)) {
    await confirm.getByRole('button', { name: 'Delete' }).click();
  }
  const toast = page.locator('.toast');
  await expect(toast).toHaveText(/Deleted /);
  // Held under the pointer, as a user reading it would: the toast's own
  // lifetime must not be what clears it below.
  await toast.hover();

  await page.getByTitle('Back to projects', { exact: true }).click();
  await expect(
    page.getByRole('button', { name: /^Open demo: Mounting Bracket/ })
  ).toBeVisible({ timeout: 60_000 });
  await expect(toast).toHaveCount(0);
});

/**
 * The history list is a CSS grid, and its one implicit `auto` track sized
 * itself to the longest nowrap feature name. A long name (an imported part's
 * "Hammer Holder 46mm v4.step opening: negativeEnd mask placement") widened
 * every row past the sidebar and carried the suppress, rollback and delete
 * buttons off-screen; at a 200px column even the demo's own names did it.
 * Now the row keeps to the list, the name takes the ellipsis, and every
 * control stays inside the sidebar no matter how narrow it is.
 */
test('keeps every history row control inside a narrow sidebar', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  // 820px caps the column at 200px (workspace-column.css).
  await page.setViewportSize({ width: 820, height: 768 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  const history = modelPanel(page, 'History');
  const rows = history.locator('.feature-row');
  await expect(rows).toHaveCount(17);

  const sidebar = await history.boundingBox();
  const list = await history
    .locator('.feature-row')
    .first()
    .locator('..')
    .boundingBox();
  expect(sidebar).not.toBeNull();
  expect(list).not.toBeNull();
  const sidebarRight = sidebar!.x + sidebar!.width;
  for (const row of await rows.all()) {
    const box = await row.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(list!.width + 0.5);
    const more = await row.locator('.row-more').boundingBox();
    expect(more!.x + more!.width).toBeLessThanOrEqual(sidebarRight);
  }

  // The controls themselves still show on hover, at this width, on the
  // row whose readable name must fit without displacing those controls.
  const longest = page.locator('.feature-row', {
    hasText: 'Aim bore through boss'
  });
  await longest.hover();
  await expect(
    longest.getByRole('button', {
      name: 'More actions for Aim bore through boss'
    })
  ).toBeVisible();
  const name = longest.locator('.feature-name');
  await expect(name).toHaveText('Aim bore through boss');
  expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true
  );
});

/**
 * F20: suppressing Boss on the demo turned six later rows "needs repair" and
 * the warning count to 7 with no message at all. Unsafe suppression now
 * refuses before changing the model; a safe toggle still offers Undo.
 *
 * G1 (11 Oct review): the refusal was then one lane sentence cut off after a
 * few words, carrying raw body ids, and filed under the first dependent. It
 * is now a dialog that names the dependents and suppresses the whole branch
 * in one undoable step.
 */
test('unsafe suppression names its dependents and safe suppression offers undo', async ({
  page
}) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  const status = page.getByRole('contentinfo');
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expect(status).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 60_000 }
  );
  const failedRows = page.locator('.feature-row.failed');
  await expect(failedRows).toHaveCount(0);

  const bossRow = page.locator('.feature-row', { hasText: 'Boss' }).first();
  await bossRow.hover();
  await bossRow
    .getByRole('button', { name: 'Suppress Boss', exact: true })
    .click();
  const dialog = page.getByRole('alertdialog', { name: 'Suppress “Boss”?' });
  await expect(dialog).toContainText(
    /Boss is used by \d+ later features? that cannot rebuild without it/,
    { timeout: 60_000 }
  );
  await expect(dialog).toContainText('Place boss on wall');
  await expect(dialog).not.toContainText(/body_[0-9a-f]/);
  // Escape cancels, and the refusal leaves nothing behind: no red record
  // under a dependent, no change to the model.
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  const details = page.getByRole('region', { name: 'History details' });
  await expect(details.getByRole('alert')).toHaveCount(0);
  await expect(bossRow).not.toContainText('suppressed');
  await expect(failedRows).toHaveCount(0);
  // The rail's Undo: the toast carries an Undo button of its own.
  const undo = page.getByLabel('Undo', { exact: true });
  await expect(undo).toBeDisabled();
  await expectBodyCount(page, 1);

  // Suppress them too: the branch goes in one step and comes back in one.
  await bossRow.hover();
  await bossRow
    .getByRole('button', { name: 'Suppress Boss', exact: true })
    .click();
  await dialog
    .getByRole('button', { name: /^Suppress (them|it) too$/ })
    .click();
  await expect(bossRow).toHaveClass(/\bsuppressed\b/, { timeout: 60_000 });
  await expect(page.locator('.toast .toast-message')).toHaveText(
    /^Suppressed Boss and \d+ later features?$/
  );
  await expect(failedRows).toHaveCount(0);
  const suppressedRows = await page.locator('.feature-row.suppressed').count();
  expect(suppressedRows).toBeGreaterThan(1);
  await page.locator('.toast').getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.feature-row.suppressed')).toHaveCount(0);
  await expect(failedRows).toHaveCount(0);
  await expect(undo).toBeDisabled();

  // With nothing resting on it, the toast names the feature alone, and
  // resuming it says so too.
  const lastRow = page.locator('.feature-row').last();
  await lastRow.hover();
  const suppress = lastRow.getByRole('button', { name: /^Suppress / });
  const name = (await suppress.getAttribute('aria-label'))!.replace(
    /^Suppress /,
    ''
  );
  await suppress.click();
  const toast = page.locator('.toast');
  const message = toast.locator('.toast-message');
  await expect(message).toHaveText(`Suppressed ${name}`, { timeout: 60_000 });
  await expect(toast.getByRole('button', { name: 'Undo' })).toBeVisible();
  await toast.getByRole('button', { name: 'Undo' }).click();
  await expect(lastRow).not.toContainText('suppressed');
  await expect(failedRows).toHaveCount(0);
  await lastRow.hover();
  await suppress.click();
  await expect(message).toHaveText(`Suppressed ${name}`, { timeout: 60_000 });
  await lastRow.hover();
  await lastRow
    .getByRole('button', { name: `Resume ${name}`, exact: true })
    .click();
  await expect(message).toHaveText(`Resumed ${name}`, { timeout: 60_000 });
  await expect(failedRows).toHaveCount(0);
});
