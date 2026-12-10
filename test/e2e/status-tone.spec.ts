/**
 * #2449 (re-check of #2438): a status takes the tone its source gave it,
 * not one read from the words it carries. A success naming a feature
 * "Error Check" was drawn as a warning. The hook and the classifier have
 * unit tests, but only the app joins them: `setStatus` dropping the tone
 * it is handed brings the warning back with every unit test still green.
 * The progress line before it ("Checking the copy of Error Check…") had no
 * tone at all and stood as a warning too.
 */
import { CommandManager, commandFactories } from '@openzcad/command-system';
import {
  createBodyFeatureIds,
  createFeatureOnlyIds,
  createProjectDocument
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import { projectBackup } from '../support/history-reorder';
import {
  expect,
  expectBodyCount,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';

declare global {
  interface Window {
    __statusLines?: { tone: string; text: string }[];
  }
}

const MOVE = 'Error Check';

/** A plate and a Move whose name reads like a warning. */
function errorCheckProject() {
  const manager = new CommandManager(
    createProjectDocument('Tone check', toUserId('user_2449'), 'mm')
  );
  const plate = createBodyFeatureIds();
  manager.execute(
    commandFactories.addPrimitive({
      name: 'Plate',
      bodyName: 'Plate',
      primitiveKind: 'box',
      dimensions: { width: 40, height: 30, depth: 6 },
      ids: plate
    })
  );
  manager.execute(
    commandFactories.transformBody({
      name: MOVE,
      targetBodyId: plate.bodyId,
      translation: { x: 10, y: 0, z: 0 },
      ids: createFeatureOnlyIds()
    })
  );
  return manager.document;
}

test(
  'draws a duplicated "Error Check" as the success it is',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await stubApi(page, { panelLayout: { right: [['history']] } });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/');
    await page
      .getByRole('button', { name: 'Import project', exact: true })
      .click();
    await page.getByLabel('Import project backup').setInputFiles({
      name: 'tone-check.openzcad',
      mimeType: 'application/json',
      buffer: projectBackup(errorCheckProject())
    });
    const status = page.getByRole('contentinfo');
    await page
      .getByRole('button', { name: 'History panel', exact: true })
      .waitFor({ state: 'visible', timeout: 60_000 });
    await revealModelPanel(page);
    const rows = page.locator('.feature-row');
    await expect(rows).toHaveCount(2, { timeout: 30_000 });
    await expectBodyCount(page, 1);
    await expect(status).toContainText('warnings0', { timeout: 60_000 });

    // Every line drawn from here on, with the tone it is drawn in.
    await page.evaluate(() => {
      const lines: { tone: string; text: string }[] = [];
      window.__statusLines = lines;
      const read = () => {
        const toast = document.querySelector('.workspace-toast');
        if (!toast || toast.classList.contains('hidden')) return;
        const text =
          toast.querySelector('.workspace-toast-body > [role="status"]')
            ?.textContent ?? '';
        const tone =
          ['ready', 'warning', 'running'].find((name) =>
            toast.classList.contains(name)
          ) ?? '';
        const last = lines.at(-1);
        if (text && (last?.text !== text || last.tone !== tone))
          lines.push({ tone, text });
      };
      new MutationObserver(read).observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true
      });
    });
    await rows.filter({ hasText: MOVE }).first().click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Duplicate' }).click();
    await expect(rows).toHaveCount(3, { timeout: 30_000 });

    // The success stands in the ready tone once the copy has rebuilt (the
    // line reads `running` until then), and neither it nor the progress
    // line before it is ever drawn as a warning.
    const drawn = () => page.evaluate(() => window.__statusLines ?? []);
    await expect
      .poll(drawn, { timeout: 30_000 })
      .toContainEqual({ tone: 'ready', text: `Duplicated ${MOVE}.` });
    const lines = await drawn();
    expect(
      lines.filter((entry) => entry.tone === 'warning'),
      JSON.stringify(lines)
    ).toEqual([]);
    await expect(status).toContainText('warnings0');
    expect(errors).toEqual([]);
  }
);
