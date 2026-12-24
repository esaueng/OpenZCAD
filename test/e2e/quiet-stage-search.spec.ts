import { expect, test } from '@playwright/test';
import {
  newCompactProject,
  openCompactSearch,
  preferCompact
} from './compactHelpers';
import {
  askAssistant,
  createPrimitiveInPlace,
  createProject,
  expectBodyCount,
  MODEL_ONLY,
  modelPanel,
  promptField,
  stubApi,
  stubAssistant,
  finishInPlaceCommand
} from './openzcad-fixtures';

/*
  Search and the assistant are one prompt line on the quiet stage: plain
  words typed into it are a question for the assistant, a leading slash
  lists the commands, and both the command list and the conversation stand
  on the bar instead of covering or taking a column from the model. Search
  also names what the model is made of, so a feature can be reached by name.
*/
test('a question typed into the prompt goes to the stream standing on it', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Ask Part');

  // Tucked away, the assistant is nothing but the prompt line.
  const search = promptField(page);
  await expect(search).toBeVisible({ timeout: 30_000 });
  await expect(search).toHaveAttribute(
    'placeholder',
    'Search commands or ask'
  );
  await expect(page.locator('.assistant-panel')).toHaveCount(0);
  const viewerBefore = await page.locator('.viewer-area').boundingBox();

  // Plain words never list commands; nothing modal covers the model.
  await search.fill('Add a 10 mm cube');
  await expect(page.getByRole('listbox', { name: 'Commands' })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await search.press('Enter');
  await expect(search).toHaveValue('');

  const panel = page.locator('.assistant-panel');
  await expect(panel).toBeVisible();
  await expect(page.locator('.assistant-thread')).toContainText(
    'Add a 10 mm cube'
  );
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );

  // It floats: the model keeps its width, and the stream stands on the
  // prompt line with no second field of its own.
  const viewerAfter = await page.locator('.viewer-area').boundingBox();
  expect(Math.abs(viewerAfter!.width - viewerBefore!.width)).toBeLessThan(1);
  const panelBox = await panel.boundingBox();
  const barBox = await page.locator('.command-bar').boundingBox();
  expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(barBox!.y + 0.5);
  await expect(panel.locator('textarea')).toHaveCount(0);

  // Stream and bar are one surface: the stream meets the bar's top edge
  // with the bar's width, names itself in a header that holds its actions,
  // and the bar carries attach and the Enter key while it stands there.
  expect(Math.abs(panelBox!.y + panelBox!.height - barBox!.y)).toBeLessThan(1);
  expect(Math.abs(panelBox!.width - barBox!.width)).toBeLessThan(1);
  await expect(panel.locator('.assistant-head')).toContainText('Assistant');
  const attach = page.getByRole('button', { name: 'Attach a drawing' });
  await expect(attach).toHaveCount(1);
  await expect(page.locator('.command-bar').locator(attach)).toBeVisible();

  // The proposal waiting at the foot of the stream is driven from the
  // empty prompt: Enter applies it.
  await expect(
    page.getByRole('button', { name: 'Apply', exact: true })
  ).toBeVisible();
  await search.focus();
  await search.press('Enter');
  await expect(page.locator('.assistant-card.proposal.applied')).toContainText(
    'Add a 10 mm cube.'
  );

  // A slash typed with the stream up replaces it with the command list:
  // the conversation is hidden rather than showing through around the
  // list, and the list stands on the bar where the stream stood. Clearing
  // the slash brings the stream straight back, thread intact.
  await search.focus();
  await search.fill('/');
  const list = page.getByRole('listbox', { name: 'Commands' });
  await expect(list).toBeVisible();
  await expect(panel).toBeHidden();
  await expect(panel).toHaveCount(1);
  // Polled: the list rises into place over a short animation.
  await expect
    .poll(async () => {
      const listBox = await page.locator('.command-bar-float').boundingBox();
      const barBoxWithList = await page.locator('.command-bar').boundingBox();
      return Math.abs(listBox!.y + listBox!.height - barBoxWithList!.y);
    })
    .toBeLessThan(1);
  await search.fill('');
  await expect(list).toHaveCount(0);
  await expect(panel).toBeVisible();
  await expect(page.locator('.assistant-thread')).toContainText(
    'Add a 10 mm cube'
  );

  // Once the status goes quiet the guidance hint would read in the idle
  // bar, but the bar is the stream's composer: the hint waits until the
  // stream is tucked away.
  const hint = page.locator('.workspace-hint');
  await expect(page.locator('.workspace-toast')).toHaveClass(/\bhidden\b/, {
    timeout: 15_000
  });
  await expect(hint).toHaveCount(1);
  await expect(hint).toBeHidden();

  await page.getByRole('button', { name: 'Hide the assistant' }).click();
  await expect(panel).toHaveCount(0);
  await expect(search).toBeVisible();
  // Tucked away, the bar is search again: attach goes with the stream.
  await expect(attach).toBeHidden();
  // The hint is the idle bar's resting line: it reads in the field once the
  // bar lets go of focus, where the placeholder stands while it has it.
  await search.blur();
  await expect(hint).toBeVisible();
});

test('a press off the stream tucks it away, and the prompt brings it back', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Click Off Part');

  const search = promptField(page);
  await expect(search).toBeVisible({ timeout: 30_000 });
  await askAssistant(page, 'Add a 10 mm cube');
  const panel = page.locator('.assistant-panel');
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );

  // A press inside the stream keeps it up.
  await page.locator('.assistant-thread').click({ position: { x: 4, y: 4 } });
  await expect(panel).toBeVisible();

  // A press on the model tucks it away, conversation intact.
  const viewer = await page.locator('.viewer-area').boundingBox();
  await page.mouse.click(viewer!.x + viewer!.width / 2, viewer!.y + 80);
  await expect(panel).toHaveCount(0);

  // Focusing the empty prompt brings it back without asking anything.
  await search.click();
  await expect(panel).toBeVisible();
  await expect(search).toHaveValue('');
  await expect(page.locator('.assistant-thread')).toContainText(
    'Add a 10 mm cube'
  );
});

test('the stream scrolls back to turns older than it can show', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Scrollback Part');

  await expect(promptField(page)).toBeVisible({ timeout: 30_000 });
  for (let turn = 0; turn < 6; turn += 1) {
    await askAssistant(page, `Question ${turn}`);
    await expect(page.locator('.assistant-card.proposal')).toHaveCount(
      turn + 1
    );
  }

  // It stands on the prompt, newest turn in view, and the oldest one is
  // off the top — but reachable, not stranded above the scroll origin.
  const thread = page.locator('.assistant-thread');
  const first = thread.getByText('Question 0', { exact: true });
  await expect(
    thread.getByText('Question 5', { exact: true })
  ).toBeInViewport();
  await expect(first).not.toBeInViewport({ ratio: 1 });
  const metrics = await thread.evaluate((el) => ({
    overflow: el.scrollHeight - el.clientHeight,
    fromBottom: el.scrollHeight - el.scrollTop - el.clientHeight
  }));
  expect(metrics.overflow).toBeGreaterThan(0);
  expect(metrics.fromBottom).toBeLessThan(2);

  const box = await thread.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, -metrics.overflow - 200);
  await expect.poll(() => thread.evaluate((el) => el.scrollTop)).toBe(0);
  await expect(first).toBeInViewport();
});

test('search names a feature and opens History unpinned on it', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { panelLayout: MODEL_ONLY });
  await createProject(page, 'Find Part');

  await createPrimitiveInPlace(page, 'box', { name: 'Base plate' });
  await expect(page.getByRole('button', { name: /^Fillet/ })).toBeEnabled();
  await expect(page.locator('.model-panel')).toHaveCount(0);

  // The feature's row says where it goes, so a feature named after its
  // tool never reads as a second copy of that tool.
  await promptField(page).fill('/base');
  await page
    .getByRole('option')
    .filter({ hasText: 'Go to Base plate' })
    .filter({ hasText: 'Feature' })
    .click();

  // A closed panel opens unpinned, beside the rail.
  await expect(modelPanel(page, 'History')).toBeVisible();
  await expect(modelPanel(page, 'History')).toHaveClass(/is-unpinned/);
  await expect(
    page
      .getByRole('toolbar', { name: 'Model panels' })
      .getByRole('button', { name: 'History panel' })
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.locator('.feature-row.selected', { hasText: 'Base plate' })
  ).toBeVisible();
});

test('search names a parameter and focuses it in a panel that has not loaded yet', async ({
  page
}) => {
  // The panels' bodies load lazily, so on the first open the field mounts
  // a few frames after the panel does; focus has to wait for it.
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { panelLayout: MODEL_ONLY });
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expectBodyCount(page, 1);
  await expect(page.locator('.model-panel')).toHaveCount(0);

  await promptField(page).fill('/plate_t');
  await page
    .getByRole('option')
    .filter({ hasText: 'plate_t' })
    .filter({ hasText: 'Parameter' })
    .click();

  await expect(
    page.getByRole('textbox', { name: 'Expression for plate_t' })
  ).toBeFocused();
});

test('a slash lists commands with ghost completion, and Tab accepts it', async ({
  page
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Tab Part');

  const search = promptField(page);
  await expect(search).toBeVisible({ timeout: 30_000 });
  // ⌘K focuses the bar in place rather than opening a dialog over the model,
  // and lists the commands that run here (#1445, I20).
  await page.locator('.viewer-area').hover();
  await page.keyboard.press('Control+k');
  await expect(search).toBeFocused();
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();

  // "/bo" is the start of Box: the rest shows as a ghost, Tab takes it.
  await search.pressSequentially('/bo');
  await expect(page.getByRole('listbox', { name: 'Commands' })).toBeVisible();
  await expect(page.locator('.command-bar-ghost')).toContainText('/box', {
    ignoreCase: true
  });
  await page.keyboard.press('Tab');
  await expect(search).toBeFocused();
  await expect(search).toHaveValue('/Box');
  await page.keyboard.press('Enter');
  // The command ran: the Box command is up (U09) and the field is clear.
  await expect(page.getByRole('group', { name: 'Box command' })).toBeVisible();
  await expect(search).toHaveValue('');
  await finishInPlaceCommand(page, 'Box');

  // The same words without the slash list the command above an ask row,
  // but Enter asks: the ask row is the one highlighted.
  await search.fill('box');
  await expect(
    page.getByRole('option', { name: /^Box/ }).first()
  ).toBeVisible();
  await expect(
    page.getByRole('option', { name: /^Ask “box”/ })
  ).toHaveAttribute('aria-selected', 'true');
  await search.press('Enter');
  await expect(search).toHaveValue('');
  await expect(page.locator('.assistant-thread')).toContainText('box');
  await expect(page.locator('.assistant-card.proposal')).toContainText(
    'Add a 10 mm cube.'
  );
});

test('without an assistant, plain words search the commands and Enter runs one', async ({
  page
}) => {
  // Signed out, "fil" and Enter did nothing: only "/fil" listed Fillet.
  await page.setViewportSize({ width: 1440, height: 900 });
  await stubApi(page);
  await createProject(page, 'Plain Search Part');

  const search = promptField(page);
  await expect(search).toBeVisible({ timeout: 30_000 });
  await expect(search).toHaveAttribute('placeholder', 'Search commands');

  await search.fill('cyl');
  const list = page.getByRole('listbox', { name: 'Commands' });
  await expect(list).toBeVisible();
  await expect(list.getByRole('option').first()).toContainText('Cylinder');
  await expect(page.getByRole('option', { name: /^Ask/ })).toHaveCount(0);
  await search.press('Enter');

  await expect(
    page.getByRole('group', { name: 'Cylinder command' })
  ).toBeVisible();
  await expect(search).toHaveValue('');
});

test('the conversation stands over the open tools drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await stubApi(page, { assistantEnabled: true });
  await stubAssistant(page);
  await createProject(page, 'Ask Part');
  await expect(page.locator('.command-flyout.is-advanced')).toBeVisible();

  const search = promptField(page);
  await search.fill('Add a 10 mm cube');
  await search.press('Enter');
  await expect(page.locator('.assistant-card.proposal')).toBeVisible();

  // The drawer reaches into the conversation's column at this width, and lay
  // across the start of every line.
  const covered = await page.locator('.assistant-panel').evaluate((panel) => {
    const box = panel.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + 24, box.top + 16);
    const middle = document.elementFromPoint(
      box.left + 24,
      box.top + box.height / 2
    );
    return [top, middle].some((element) => !panel.contains(element));
  });
  expect(covered).toBe(false);
});

test.describe('on a phone', () => {
  test.use({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true
  });

  test('the prompt line stays under the conversation after asking', async ({
    page
  }) => {
    await stubApi(page, { assistantEnabled: true, panelLayout: null });
    await stubAssistant(page);
    await preferCompact(page);
    await page.goto('/');
    await newCompactProject(page);

    await openCompactSearch(page, { tap: true });
    const search = promptField(page);
    await search.fill('Add a 10 mm cube');
    await search.press('Enter');
    await expect(page.locator('.assistant-card.proposal')).toContainText(
      'Add a 10 mm cube.'
    );

    // Still focused, the field used to go to the top of the screen, where
    // the conversation covered it: there was nowhere to type a reply.
    await expect(search).toBeFocused();
    const panel = (await page.locator('.assistant-panel').boundingBox())!;
    const field = (await search.boundingBox())!;
    expect(field.y).toBeGreaterThanOrEqual(panel.y + panel.height - 1);
    expect(field.y + field.height).toBeLessThanOrEqual(852);
    // A tap reaches it, so nothing lies over it, and a word that names
    // commands lists them in the conversation's place, not the field's.
    await search.tap();
    await search.fill('box');
    const list = page.getByRole('listbox', { name: 'Commands' });
    await expect(list).toBeVisible();
    await expect(page.locator('.assistant-panel')).toBeHidden();
    const listing = (await search.boundingBox())!;
    expect(Math.abs(listing.y - field.y)).toBeLessThan(1);
    const rows = (await page.locator('.command-bar-float').boundingBox())!;
    expect(rows.y + rows.height).toBeLessThanOrEqual(listing.y + 1);
  });
});
