import type { Page } from '@playwright/test';
import {
  askAssistant,
  expect,
  expectBodyCount,
  openAssistant,
  stubApi,
  test
} from './openzcad-fixtures';
import { loadRemusTranslators } from '../../packages/kernel-adapter/src/remus-runtime';
import {
  BUSY_PLATE_HOLES,
  plateStepText,
  type DrilledHole
} from '../support/parametric-parts';

/** Imports a drilled STEP plate with no AI configured, and opens the assistant. */
async function importPlate(page: Page, holes?: readonly DrilledHole[]) {
  await loadRemusTranslators();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await stubApi(page, { assistantEnabled: true });
  await page.route('**/api/assistant/status', (route) =>
    route.fulfill({
      json: {
        configured: false,
        provider: null,
        model: 'offline',
        reasoningEffort: 'high'
      }
    })
  );
  let requests = 0;
  await page.route('**/api/assistant/proposals*', (route) => {
    requests++;
    return route.abort();
  });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  await page.getByLabel('Project name').fill('Drilled plate');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.save-state')).toHaveClass(/is-synced/);
  await page.getByLabel(/^Import STEP or /).setInputFiles({
    name: 'plate.step',
    mimeType: 'application/step',
    buffer: Buffer.from(plateStepText(holes))
  });
  await expectBodyCount(page, 1);
  await openAssistant(page);
  return {
    /** The AI was never asked and the page never threw. */
    expectQuiet: () => {
      expect(requests).toBe(0);
      expect(errors).toEqual([]);
    }
  };
}

const parameter = (page: Page, name: string) =>
  page.getByLabel(`Expression for ${name}`, { exact: true });

test(
  'parameterizes an imported STEP part from one misspelled sentence, without an AI',
  { tag: '@ci-smoke' },
  async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const { expectQuiet } = await importPlate(page);

    await askAssistant(page, 'paramiterize this part');
    const proposal = page.locator('.assistant-card.proposal.open').last();
    await expect(proposal).toContainText('hole_diameter', { timeout: 60_000 });
    await page.screenshot({ path: testInfo.outputPath('proposal.png') });
    await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
    await expect(
      page.locator('.assistant-card.proposal.applied').last()
    ).toContainText('Applied');

    // Nothing changed size: each parameter starts at what the part measures.
    await expect(parameter(page, 'length')).toHaveValue('120');
    await expect(parameter(page, 'width')).toHaveValue('80');
    await expect(parameter(page, 'thickness')).toHaveValue('8');
    // The four equal holes share one parameter.
    await expect(parameter(page, 'hole_diameter')).toHaveValue('5.5');

    const sizes = (text: string) =>
      page.locator('.history-row-value').filter({ hasText: text });
    for (const [name, from, value, features] of [
      ['length', '120', '150', 1],
      ['hole_diameter', '5.5', '7', 4]
    ] as const) {
      await expect(sizes(`${from} mm`)).toHaveCount(features);
      await parameter(page, name).fill(value);
      await parameter(page, name).press('Enter');
      // The rebuilt history reads the new size on every feature it drives.
      await expect(sizes(`${value} mm`)).toHaveCount(features, {
        timeout: 30_000
      });
      await expect(page.getByText('Checking geometry…')).toHaveCount(0);
      await expect(page.getByRole('contentinfo')).toContainText('warnings0');
    }
    await page.screenshot({ path: testInfo.outputPath('resized.png') });
    expectQuiet();
  }
);

test('asks which dimensions matter when a part has many', async ({
  page
}, testInfo) => {
  test.setTimeout(120_000);
  const { expectQuiet } = await importPlate(page, BUSY_PLATE_HOLES);

  await askAssistant(page, 'parameterize this part');
  const card = page.locator('.assistant-card.questions').last();
  await expect(card).toContainText(
    'Which dimensions should become parameters?',
    { timeout: 60_000 }
  );
  const size = card.getByRole('button', { name: 'Overall size (3)' });
  await size.click();
  await expect(size).toHaveAttribute('aria-pressed', 'true');
  await page.screenshot({ path: testInfo.outputPath('question.png') });
  await card.getByRole('button', { name: 'Build it' }).click();

  const proposal = page.locator('.assistant-card.proposal.open').last();
  await expect(proposal).toContainText('thickness', { timeout: 60_000 });
  await proposal.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(parameter(page, 'length')).toHaveValue('120');
  await expect(parameter(page, 'width')).toHaveValue('80');
  await expect(parameter(page, 'thickness')).toHaveValue('8');
  await expect(page.getByLabel(/^Expression for /)).toHaveCount(3);
  expectQuiet();
});
