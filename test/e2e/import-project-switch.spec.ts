import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { Page } from '@playwright/test';
import { expect, expectBodyCount, stubApi, test } from './openzcad-fixtures';

/**
 * An import belongs to the project it was started in. Its lazy pieces load
 * after it starts, and a project opened during that load used to receive the
 * file: the import read whichever project was on screen when it resumed.
 */

const STEP = readFileSync(
  fileURLToPath(
    new URL('../../samples/parametric-bracket.step', import.meta.url)
  )
);

/**
 * Holds one lazily loaded chunk until released; `seen` once requested,
 * `loaded` once its response has reached the page.
 */
async function holdChunk(page: Page, pattern: string) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let requested!: () => void;
  const seen = new Promise<void>((resolve) => {
    requested = resolve;
  });
  await page.route(pattern, async (route) => {
    requested();
    await held;
    return route.fallback();
  });
  const glob = new RegExp(
    pattern
      .replace(/^\*\*/, '')
      .replace(/[.]/g, '\\.')
      .replace(/\*/g, '[^/]*') + '$'
  );
  const loaded = () =>
    page.waitForResponse((response) => glob.test(response.url()));
  return { release, seen, loaded };
}

async function createProject(page: Page, name: string) {
  await page.getByLabel('Project name').fill(name);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(
    page.getByRole('button', { name: `Rename project ${name}` })
  ).toBeVisible();
}

async function switchTo(page: Page, name: string) {
  await page.getByTitle('Back to projects').click();
  await page
    .locator('.start-tile-project', { hasText: name })
    .locator('.start-tile-open')
    .first()
    .click();
  await expect(
    page.getByRole('button', { name: `Rename project ${name}` })
  ).toBeVisible();
}

test(
  'a STEP import does not follow a switch to another project',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    const chunk = await holdChunk(page, '**/assets/stepImportRun-*.js');
    await stubApi(page);
    await page.goto('/');
    await createProject(page, 'Other part');
    await page.getByTitle('Back to projects').click();
    await createProject(page, 'Step target');

    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: 'parametric-bracket.step',
      mimeType: 'application/step',
      buffer: STEP
    });
    await chunk.seen;
    await switchTo(page, 'Other part');
    chunk.release();
    await expect(page.getByRole('contentinfo')).toContainText(
      'parametric-bracket.step was not imported: another project was opened.'
    );
    await expectBodyCount(page, 0);
  }
);

test(
  'a Shapr3D preview is dropped when its project is left',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(90_000);
    const chunk = await holdChunk(page, '**/assets/ShaprImportDialog-*.js');
    await stubApi(page);
    await page.goto('/');
    await createProject(page, 'Other part');
    await page.getByTitle('Back to projects').click();
    await createProject(page, 'Shapr target');

    await page.getByLabel('Import STEP or a mesh file…').setInputFiles([
      {
        name: 'bracket.shapr',
        mimeType: 'application/octet-stream',
        buffer: Buffer.from('not a real Shapr3D project')
      },
      {
        name: 'bracket.step',
        mimeType: 'application/step',
        buffer: STEP
      }
    ]);
    await chunk.seen;
    await switchTo(page, 'Other part');
    const loaded = chunk.loaded();
    chunk.release();
    await loaded;
    // The dialog's code has landed; nothing of the preview follows.
    const dialog = page.getByRole('dialog', {
      name: 'Preview Shapr3D migration'
    });
    await page.waitForTimeout(1_500);
    await expect(dialog).toHaveCount(0);
    await expectBodyCount(page, 0);
  }
);

test(
  'a STEP import does not land in a project opened during its inspection',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(120_000);
    const worker = await holdChunk(page, '**/assets/stepImportWorker-*.js');
    await stubApi(page);
    await page.goto('/');
    await createProject(page, 'Other part');
    await page.getByTitle('Back to projects').click();
    await createProject(page, 'Step target');

    await page.getByLabel('Import STEP or a mesh file…').setInputFiles({
      name: 'parametric-bracket.step',
      mimeType: 'application/step',
      buffer: STEP
    });
    // Past the import's own load: the inspection is starting its worker.
    await worker.seen;
    await switchTo(page, 'Other part');
    worker.release();
    await expect(page.getByRole('contentinfo')).toContainText(
      'parametric-bracket.step was not imported',
      { timeout: 60_000 }
    );
    await expectBodyCount(page, 0);
  }
);
