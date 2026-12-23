import { revealModelPanel } from './openzcad-fixtures';
import {
  createPrimitiveInPlace,
  test,
  expect,
  stubApi,
  expectBodyCount,
  modelPanel,
  railPanelButton,
  createShellInPlace,
  enterCommandValue,
  finishInPlaceCommand,
  editExtrudeFromHistory,
  setBarValues
} from './openzcad-fixtures';

test('explains a failed downstream edit and opens the exact feature for repair', { tag: '@ci-smoke' }, async ({
  page
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await expect(page).toHaveTitle(/OpenZCAD/);
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  // The extrude's edit runs in place; its refusals are said in its bar.
  const extrudeEdit = await editExtrudeFromHistory(
    page,
    page.locator('.feature-row-main', { hasText: 'Extrude base' }),
    'Extrude base'
  );
  await revealModelPanel(page, 'History');
  const details = page.getByRole('region', { name: 'History details' });
  await expect(
    details.getByRole('button', { name: 'Inspect Base corner fillets' })
  ).toBeVisible();
  const inspector = page.getByRole('region', { name: 'Feature inspector' });
  // A base thicker than the fins are tall swallows them, so the corners the
  // fillet saved belong to a different shape and it cannot follow. (A plain
  // thickening such as `base_t + 1` carries the fillet to the same corners;
  // test/upstream-resize-carried-edges.test.ts checks that against a fresh
  // pick.)
  await setBarValues(page, extrudeEdit, { Distance: 'base_t + fin_h' });
  await expect(extrudeEdit).toContainText('Base corner fillets', {
    timeout: 30_000
  });
  await extrudeEdit.getByRole('button', { name: 'Done' }).click();
  await expect(details.getByRole('alert')).toContainText(
    'The model is unchanged',
    { timeout: 30_000 }
  );
  await details
    .getByRole('button', { name: 'Edit Base corner fillets' })
    .click();
  await revealModelPanel(page, 'History');
  // The fillet's edit is the bar under the model alone; no card repeats it.
  await expect(
    page.getByRole('group', { name: 'Edit Base corner fillets command' })
  ).toBeVisible();
  await expect(inspector).toHaveCount(0);
  await expect(
    details.getByRole('button', { name: 'Inspect Union fin field' })
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Undo', exact: true })
  ).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('history-repair.png') });
  await page.setViewportSize({ width: 960, height: 720 });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth
    )
  ).toBe(true);
  await page.screenshot({
    path: test.info().outputPath('history-repair-compact.png')
  });
  await page.setViewportSize({ width: 1280, height: 720 });
  await details.getByRole('button', { name: 'Dismiss failure' }).click();
  await expect(
    details.getByText('Edit not saved', { exact: false })
  ).toHaveCount(0);
  // U09 phase 7: the fillet's edit runs in place. A radius its edges cannot
  // take is refused in the bar, and Done waits; its stored radius commits.
  const edit = page.getByRole('group', {
    name: 'Edit Base corner fillets command'
  });
  const chip = page.getByTestId('command-handle-radius');
  await expect(edit).toBeVisible();
  const originalRadius = (await chip.textContent())!.replace(/[^\d.]/g, '');
  await enterCommandValue(page, 'radius', '1000');
  await expect(page.locator('.in-place-command.refused')).toBeVisible({
    timeout: 30_000
  });
  await expect(edit.getByRole('button', { name: /Done/ })).toBeDisabled();
  await enterCommandValue(page, 'radius', originalRadius);
  await finishInPlaceCommand(page, 'Edit Base corner fillets');
  await expect(page.getByRole('contentinfo')).toContainText(
    'Edited Base corner fillets',
    { timeout: 30_000 }
  );
  await expect(
    details.getByText('Edit not saved', { exact: false })
  ).toHaveCount(0);
  await expectBodyCount(page, 1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await page
    .locator('.feature-row-main', { hasText: 'Base corner fillets' })
    .click();
  await expect(chip).toHaveText(`Radius ${originalRadius} mm`);
  expect(errors).toEqual([]);
});

test('resumes rollback without resuming manually suppressed features and supports undo', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('History recovery');
  await page.getByRole('button', { name: 'New project' }).click();
  for (const kind of ['box', 'cylinder', 'sphere'] as const) {
    await createPrimitiveInPlace(page, kind);
  }
  await expectBodyCount(page, 3);
  await page
    .getByRole('button', { name: 'Suppress Cylinder', exact: true })
    .click();
  await expectBodyCount(page, 2);
  await page
    .getByRole('button', { name: 'Roll back history after Box', exact: true })
    .click();
  await expectBodyCount(page, 1);
  const rollback = page.locator('.history-rollback');
  await expect(rollback).toContainText('2 later features paused');
  await rollback.getByRole('button', { name: 'Resume full history' }).click();
  await expectBodyCount(page, 2);
  await expect(
    page.locator('.feature-row', { hasText: /^Cylinder/ })
  ).toContainText('suppressed');
  // The viewer bar's Undo: the suppress toast carries an Undo of its own.
  await page
    .getByRole('toolbar', { name: 'Viewer bar' })
    .getByRole('button', { name: 'Undo', exact: true })
    .click();
  await expectBodyCount(page, 1);
  await expect(rollback).toContainText('2 later features paused');
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expectBodyCount(page, 2);
});

/**
 * ADR-017, November 2026: an edit made while rolled back is checked only
 * against the steps that build, so Resume rebuilds the paused ones first and
 * asks before bringing back a model with failures in it.
 */
test('asks before resuming a rollback whose edit breaks a paused feature', async ({
  page
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  const base = page.locator('.feature-row', { hasText: /^Extrude base/ });
  await base.hover();
  await base
    .getByRole('button', {
      name: 'Roll back history after Extrude base',
      exact: true
    })
    .click();
  const rollback = page.locator('.history-rollback');
  await expect(rollback).toContainText('later features paused');
  // As in the repair test above: a base thicker than the fins are tall leaves
  // the corner fillet nothing to follow. Paused, the fillet is not checked.
  const extrudeEdit = await editExtrudeFromHistory(
    page,
    page.locator('.feature-row-main', { hasText: 'Extrude base' }),
    'Extrude base'
  );
  await setBarValues(page, extrudeEdit, { Distance: 'base_t + fin_h' });
  await finishInPlaceCommand(page, 'Edit Extrude base');
  await revealModelPanel(page, 'History');
  await expect(rollback).toContainText('later features paused');

  await rollback.getByRole('button', { name: 'Resume full history' }).click();
  const dialog = page.getByRole('alertdialog', {
    name: 'Resume full history?'
  });
  await expect(dialog).toContainText('would not rebuild', { timeout: 30_000 });
  await expect(dialog).toContainText('Base corner fillets');
  await dialog.getByRole('button', { name: 'Keep rolled back' }).click();
  await expect(dialog).toBeHidden();
  await expect(rollback).toContainText('later features paused');
  await expect(
    page.locator('.feature-row.needs-repair, .feature-row.failed')
  ).toHaveCount(0);

  await rollback.getByRole('button', { name: 'Resume full history' }).click();
  await dialog.getByRole('button', { name: 'Resume anyway' }).click();
  await expect(rollback).toBeHidden();
  const fillets = page.locator('.feature-row', {
    hasText: /^Base corner fillets/
  });
  await expect(fillets).toHaveClass(/\b(failed|needs-repair)\b/, {
    timeout: 30_000
  });
  // The fillet is the first failure: the one loud row, and the one the
  // header's repair chip shows first. Its value stays beside its name.
  await expect(page.locator('.feature-row.is-failure-root')).toHaveCount(1);
  await expect(fillets).toHaveClass(/\bis-failure-root\b/);
  await expect(fillets.locator('.history-row-value')).not.toHaveText('');
  await page
    .getByRole('button', {
      name: /need(s)? repair\. Show Base corner fillets$/
    })
    .click();
  await expect(fillets).toHaveClass(/\bselected\b/);
  expect(errors).toEqual([]);
});

/** The same preflight for a row's own Resume (ADR-017, November 2026). */
test('asks before resuming a suppressed row that an edit since breaks', async ({
  page
}) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  const fillets = page.locator('.feature-row', {
    hasText: /^Base corner fillets/
  });
  await fillets.hover();
  await fillets
    .getByRole('button', { name: 'Suppress Base corner fillets', exact: true })
    .click();
  await expect(fillets).toContainText('suppressed');
  // Suppressed, the fillet is not checked against the edit.
  const extrudeEdit = await editExtrudeFromHistory(
    page,
    page.locator('.feature-row-main', { hasText: 'Extrude base' }),
    'Extrude base'
  );
  await setBarValues(page, extrudeEdit, { Distance: 'base_t + fin_h' });
  await finishInPlaceCommand(page, 'Edit Extrude base');
  await revealModelPanel(page, 'History');

  const resume = () =>
    fillets
      .getByRole('button', { name: 'Resume Base corner fillets', exact: true })
      .click();
  await fillets.hover();
  await resume();
  const dialog = page.getByRole('alertdialog', {
    name: 'Resume Base corner fillets?'
  });
  await expect(dialog).toContainText('1 feature would not rebuild', {
    timeout: 30_000
  });
  await expect(dialog).toContainText('Base corner fillets');
  const keep = dialog.getByRole('button', { name: 'Keep suppressed' });
  await expect(keep).toBeFocused();
  await keep.click();
  await expect(dialog).toBeHidden();
  await expect(fillets).toContainText('suppressed');
  await expect(
    page.locator('.feature-row.needs-repair, .feature-row.failed')
  ).toHaveCount(0);

  await fillets.hover();
  await resume();
  await dialog.getByRole('button', { name: 'Resume anyway' }).click();
  await expect(dialog).toBeHidden();
  await expect(fillets).not.toContainText('suppressed');
  await expect(fillets).toHaveClass(/\b(failed|needs-repair)\b/, {
    timeout: 30_000
  });
  // One undo step suppresses it again.
  await page
    .getByRole('toolbar', { name: 'Viewer bar' })
    .getByRole('button', { name: 'Undo', exact: true })
    .click();
  await expect(fillets).toContainText('suppressed');
  expect(errors).toEqual([]);
});

/** The refusal behind the question is the dialog's to say, once. */
test('leaves no warning behind when suppressing with dependents is cancelled', async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  const base = page.locator('.feature-row', { hasText: /^Extrude base/ });
  await base.hover();
  await base
    .getByRole('button', { name: 'Suppress Extrude base', exact: true })
    .click();
  const dialog = page.getByRole('alertdialog', {
    name: 'Suppress “Extrude base”?'
  });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(base).not.toContainText('suppressed');
  await expect(page.locator('.workspace-toast:not(.hidden)')).toHaveCount(0);
});

/**
 * F1 follow-up from the 1 October 2026 design review: suppressing a feature
 * that replaces its body used to take the body away from everything built on
 * it, so every later row read "needs repair · … target is unavailable". A
 * suppressed boolean now hands its target through: the heat sink rebuilds
 * as its base, the corner fillets after it keep building, and the fin field
 * the union no longer consumes is back on screen.
 */
test('a suppressed feature passes its body through to the features after it', async ({
  page
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);

  const drill = page.locator('.feature-row', {
    hasText: /^Union fin field/
  });
  const fillet = page.locator('.feature-row', {
    hasText: /^Base corner fillets/
  });
  await drill.hover();
  await drill
    .getByRole('button', { name: 'Suppress Union fin field', exact: true })
    .click();
  await expect(drill).toContainText('suppressed');
  // The base and the fin field it no longer joins: the rebuild has landed.
  await expectBodyCount(page, 2);
  await expect(fillet).not.toContainText('needs repair');
  await expect(fillet).not.toHaveClass(/\bfailed\b/);

  await drill.hover();
  await drill
    .getByRole('button', { name: 'Resume Union fin field', exact: true })
    .click();
  await expect(drill).not.toContainText('suppressed');
  await expectBodyCount(page, 1);
  await expect(fillet).not.toHaveClass(/\bfailed\b/);
  expect(errors).toEqual([]);
});

test('refuses suppression with dependent details and keeps the current model and history', async ({
  page
}) => {
  test.setTimeout(90_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page);
  await page.goto('/');
  await expect(page).toHaveTitle(/OpenZCAD/);
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  const source = page.locator('.feature-row', { hasText: /^Base profile/ });
  await source.hover();
  await source
    .getByRole('button', { name: 'Suppress Base profile', exact: true })
    .click();
  const dialog = page.getByRole('alertdialog', {
    name: 'Suppress “Base profile”?'
  });
  await expect(dialog).toContainText(
    /Base profile is used by \d+ later features that cannot rebuild without it/,
    { timeout: 30_000 }
  );
  await expect(dialog).toContainText('Extrude base');
  await expect(dialog).toContainText('Base corner fillets');
  await page.screenshot({
    path: test.info().outputPath('suppression-refused.png')
  });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  await expect(source).not.toContainText('suppressed');
  await expect(
    page.locator('.feature-row.needs-repair, .feature-row.failed')
  ).toHaveCount(0);
  await expect(
    page
      .getByRole('toolbar', { name: 'Viewer bar' })
      .getByRole('button', { name: 'Undo', exact: true })
  ).toBeDisabled();
  await expectBodyCount(page, 1);
  expect(errors).toEqual([]);
});

/**
 * G10 (11 Oct review): the row menu offered Edit properties and Delete only,
 * although the tour sends people there for the row's actions. It now carries
 * the hover buttons too, and Rename.
 */
test("a history row's menu suppresses, rolls back and renames", async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  // A cold demo build can outlast the 5 s local assertion default.
  await expect(
    page
      .getByRole('group', { name: 'Workspace status' })
      .getByLabel(/ · \d+ features? · 1 body\. Sync /)
  ).toBeVisible({ timeout: 60_000 });
  const rows = page.locator('.feature-row');
  const last = rows.last();
  const lastName = (await last.locator('.feature-name').textContent())!.trim();
  const menu = page.getByRole('menu');

  await last.click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toContainText([
    'Edit properties',
    'Rename',
    'Suppress',
    'Delete'
  ]);
  // The last row has nothing after it to roll back.
  await expect(
    menu.getByRole('menuitem', { name: 'Roll back to here' })
  ).toHaveCount(0);
  await menu.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: `Rename ${lastName}` });
  await expect(field).toBeFocused();
  await field.fill('Renamed step');
  await field.press('Enter');
  await expect(last.locator('.feature-name')).toHaveText('Renamed step');

  await last.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Suppress' }).click();
  await expect(last).toHaveClass(/\bsuppressed\b/, { timeout: 60_000 });
  await last.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(last).not.toHaveClass(/\bsuppressed\b/, { timeout: 60_000 });

  const first = rows.first();
  await first.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Roll back to here' }).click();
  await expect(page.locator('.history-rollback')).toContainText('Rolled back', {
    timeout: 60_000
  });
  await first.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Resume full history' }).click();
  await expect(page.locator('.history-rollback')).toHaveCount(0, {
    timeout: 60_000
  });
});

test.describe('on a touch screen', () => {
  test.use({ hasTouch: true });

  test("shows a history row's actions at rest, since nothing can hover", async ({
    page
  }) => {
    await stubApi(page);
    await page.goto('/');
    await page.getByLabel('Project name').fill('Touch history');
    await page.getByRole('button', { name: 'New project' }).click();
    await createPrimitiveInPlace(page, 'box');
    await expectBodyCount(page, 1);
    expect(
      await page.evaluate(() => window.matchMedia('(hover: none)').matches)
    ).toBe(true);
    // Deselect, so the row is at rest rather than showing its actions
    // because it is selected.
    await page.keyboard.press('Escape');
    const row = page.locator('.feature-row', { hasText: /^Box/ });
    await expect(row).not.toHaveClass(/selected/);
    // Invisible but tappable controls were the hazard: they must be seen.
    await expect
      .poll(() =>
        row
          .locator('.history-row-actions')
          .evaluate((el) => getComputedStyle(el).opacity)
      )
      .toBe('1');
  });
});

test('names a deleted sketch input and restores the dependent model with undo', { tag: '@ci-smoke' }, async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  await page.locator('.feature-row-main', { hasText: 'Base profile' }).click();
  const details = page.getByRole('region', { name: 'History details' });
  await expect(details.getByText(/Affects [1-9]/)).toBeVisible();
  // Delete is in the row's ⋯ menu. Load-bearing deletes confirm first, in
  // a dialog that names the dependents.
  await page
    .getByRole('button', { name: 'More actions for Base profile' })
    .click();
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  const confirm = page.getByRole('alertdialog', {
    name: 'Delete “Base profile”?'
  });
  await expect(confirm.getByText('Extrude base')).toBeVisible();
  await confirm.getByRole('button', { name: 'Delete' }).click();
  await page.locator('.feature-row-main', { hasText: 'Extrude base' }).click();
  await revealModelPanel(page, 'History');
  await expect(
    details.getByText(/An input sketch is missing\. Undo its deletion/)
  ).toBeVisible();
  await page.keyboard.press('Control+z');
  await expectBodyCount(page, 1);
  await page.locator('.feature-row-main', { hasText: 'Extrude base' }).click();
  await revealModelPanel(page, 'History');
  await expect(
    details.getByRole('button', { name: 'Inspect Base profile' })
  ).toBeVisible();
  await expect(details.getByText(/An input sketch is missing/)).toHaveCount(0);
});

test('undo inside a text field edits the text, not the document', { tag: '@ci-smoke' }, async ({
  page
}) => {
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  const rows = page.locator('.feature-row');
  // The panels' bodies load as their own chunk, so the rows can land a
  // moment after the model; a bare count() would read an empty list.
  await expect(rows.first()).toBeVisible();
  const featureCount = await rows.count();
  expect(featureCount).toBeGreaterThan(0);
  await page.getByRole('button', { name: 'Add parameter' }).click();
  const name = page.getByRole('textbox', { name: 'New parameter name' });
  await name.click();
  await name.pressSequentially('abc');
  await expect(name).toHaveValue('abc');
  await page.keyboard.press('ControlOrMeta+z');
  // The document is untouched: same history, no "Undid …" outcome.
  await expect(rows).toHaveCount(featureCount);
  await expect(page.getByRole('contentinfo')).not.toContainText(/Undid /);
  await expectBodyCount(page, 1);
});

test('a seeded demo stores every revision it promises, and restores one', async ({
  page
}) => {
  // ZCAD-002: the launcher walks a part through revisions A → C, but only the
  // final save state used to be stored, so Rev A and Rev B read "not stored".
  test.setTimeout(120_000);
  await stubApi(page);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expectBodyCount(page, 1);
  await expect(page.getByText('history only')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Restore Rev A — L-bracket blank' })
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Restore Rev B — Boss + holes' })
  ).toBeVisible();
  await page
    .getByRole('button', { name: 'Restore Rev A — L-bracket blank' })
    .click();
  await expect(
    page.locator('.feature-row-main', { hasText: 'Union L bracket' })
  ).toBeVisible({ timeout: 60_000 });
  await expect(
    page.locator('.feature-row-main', { hasText: 'Boss' })
  ).toHaveCount(0);
  await expectBodyCount(page, 1);
});

test('renaming a modeling feature closes its stale editor and keeps the new name on the next edit', async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByLabel('Project name').fill('Rename open shell');
  await page.getByRole('button', { name: 'New project' }).click();
  await createPrimitiveInPlace(page, 'box');
  // U09: a new shell is made in place; editing it still opens its card.
  await createShellInPlace(page, {
    normals: [{ x: 0, y: 0, z: 1 }],
    thickness: '2'
  });
  const row = page.locator('.feature-row', { hasText: 'Shell' }).first();
  await row.locator('.feature-row-main').click();
  // U09 phase 7: the row re-arms the Shell command in place.
  const editBar = page.getByRole('group', { name: /^Edit .* command$/ });
  await expect(editBar).toHaveAccessibleName('Edit Shell command');
  await revealModelPanel(page, 'History');
  // Reach the history action through the keyboard while the command holds
  // the viewport.
  const actions = row.getByRole('button', { name: 'More actions for Shell' });
  await actions.focus();
  await actions.press('Enter');
  await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  const rename = page.getByRole('textbox', { name: 'Rename Shell' });
  await rename.fill('Renamed wall');
  await rename.press('Enter');
  // The edit was armed with the old name, so the rename ends it.
  await expect(editBar).toHaveCount(0);
  const renamed = page
    .locator('.feature-row', { hasText: 'Renamed wall' })
    .first();
  await renamed.locator('.feature-row-main').click();
  await expect(editBar).toHaveAccessibleName('Edit Renamed wall command');
  await enterCommandValue(page, 'thickness', '1.5');
  await finishInPlaceCommand(page, 'Edit Renamed wall');
  await expect(renamed.locator('.feature-name')).toHaveText('Renamed wall');
});

test('a failed edit brings a closed History panel forward with its record', async ({
  page
}) => {
  test.setTimeout(90_000);
  await stubApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: /^Open demo: Heat Sink/ }).click();
  await expectBodyCount(page, 1);
  const edit = await editExtrudeFromHistory(
    page,
    page.locator('.feature-row-main', { hasText: 'Extrude base' }),
    'Extrude base'
  );
  // The record and its dismiss control live only in History.
  await revealModelPanel(page, 'History');
  await page.getByRole('button', { name: 'Close History' }).click();
  await expect(railPanelButton(page, 'History')).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  // Swallowing the fins strands the corner fillets (see the first test).
  await setBarValues(page, edit, { Distance: 'base_t + fin_h' });
  await expect(edit).toContainText('Base corner fillets', {
    timeout: 30_000
  });
  await edit.getByRole('button', { name: 'Done' }).click();
  await expect(railPanelButton(page, 'History')).toHaveAttribute(
    'aria-pressed',
    'true',
    { timeout: 30_000 }
  );
  await expect(
    modelPanel(page, 'History')
      .getByRole('region', { name: 'History details' })
      .getByRole('alert')
  ).toContainText('The model is unchanged');
});
