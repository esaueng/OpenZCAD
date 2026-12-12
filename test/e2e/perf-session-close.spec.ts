import { test, expect, type Page } from '@playwright/test';
import { directEditBody } from '@openzcad/document-core';
import { createExactKernelAdapter } from '@openzcad/kernel-adapter/exact';
import { roundedPlateDocument } from '../support/rounded-plate';
import { MODEL_ONLY, stubApi } from './openzcad-fixtures';
import { KERNEL_SESSION_DATABASE_NAME } from '../../apps/web/src/lib/kernelSessionStore';
import { perfBrowserArgs } from '../../scripts/perf-host.mjs';

test.skip(!process.env.OZ_PERF, 'Opt-in saved session benchmark');
test.use({
  launchOptions: { args: perfBrowserArgs() },
  viewport: { width: 1440, height: 1000 }
});

// Keep each change as a separate feature, as in an older saved history.
async function fixture() {
  const adapter = await createExactKernelAdapter();
  try {
    const { document: plate, bodyId } = await roundedPlateDocument();
    let document = plate;
    while (document.featureOrder.length < 34) {
      const derived = await adapter.syncDocument(document);
      expect(derived.warnings).toEqual([]);
      const wall = derived.bodyRepresentations[bodyId]!.topology!.faces.find(
        (f) =>
          f.geometry?.surfaceType === 'cylinder' &&
          Math.abs(f.geometry.axisStart!.x - 40) < 1e-5
      )!;
      const g = wall.geometry!;
      document = directEditBody(document, {
        name: 'Resize bore',
        targetBodyId: bodyId,
        operation: {
          kind: 'resize-cylindrical-face',
          faceHash: wall.hash,
          sourceRadius: g.radius!,
          sourceAxisStart: g.axisStart!,
          sourceAxisEnd: g.axisEnd!,
          concavity: 'hole',
          radius: 5 + document.featureOrder.length / 20
        }
      }).document;
    }
    return Buffer.from(
      JSON.stringify({
        format: 'openzcad-project',
        version: 1,
        document,
        files: []
      })
    );
  } finally {
    adapter.dispose();
  }
}

type EditMeasure = PerformanceEntry & {
  detail: { version: number; analysis?: string };
};

type CacheEvent = {
  sessionRestore?: string;
  replayed: number;
  restored: number;
};

async function offset(page: Page, features: number, width: number) {
  const handle = await page.waitForFunction((first) => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '.viewer-host canvas'
    );
    if (!canvas) return;
    if (!canvas.dataset.e2eHandleX)
      canvas.dispatchEvent(
        new CustomEvent('openzcad:e2e-select-planar-face', {
          detail: {
            normal: first ? { x: 0, y: 1, z: 0 } : { x: 1, y: 0, z: 0 }
          }
        })
      );
    if (canvas.dataset.e2eHandleX) return performance.now();
  }, features === 35);
  await page.getByTestId('direct-manipulation-value').click();
  const pad = page.getByRole('dialog', { name: 'Offset value' });
  await pad.getByRole('textbox').fill('2');
  await page.evaluate(() => {
    performance.clearMeasures('oz:edit.frame');
    performance.clearMeasures('oz:edit.analysis-ready');
  });
  await pad.getByRole('button', { name: 'Apply offset' }).click();
  const accepted = await page.waitForFunction(
    ({ features, width }) => {
      if (
        !document
          .querySelector('.workspace-status-summary [title]')
          ?.getAttribute('title')
          ?.includes(features + ' features')
      )
        return;
      let changed = false;
      document.querySelector('.viewer-host canvas')?.dispatchEvent(
        new CustomEvent('openzcad:e2e-render-policy', {
          detail: {
            resolve: (state: {
              bodyFaces: { worldBounds: { min: number[]; max: number[] } }[];
            }) => {
              const b = state.bodyFaces[0]?.worldBounds;
              const axis = features === 35 ? 1 : 0;
              changed =
                !!b && Math.abs(b.max[axis]! - b.min[axis]! - width) < 0.001;
            }
          }
        })
      );
      if (!changed) return;
      const ready = performance
        .getEntriesByName('oz:edit.analysis-ready')
        .at(-1) as EditMeasure | undefined;
      if (!ready) return;
      const frame = (
        performance.getEntriesByName('oz:edit.frame') as EditMeasure[]
      ).find(
        (entry) =>
          entry.detail.version === ready.detail.version &&
          entry.detail.analysis === 'ready'
      );
      if (frame) return frame.startTime + frame.duration;
    },
    { features, width }
  );
  await expect(page.getByRole('contentinfo')).toContainText('warnings0');
  return {
    handle: await handle.jsonValue(),
    accepted: await accepted.jsonValue()
  };
}

function capture(page: Page) {
  return page.waitForEvent('console', {
    predicate: (msg) =>
      msg.text().startsWith('[kernel session]') &&
      msg.text().includes('"stored":true'),
    timeout: 30000
  });
}

// OPENZCAD_BUILD_COMMIT=$(git rev-parse HEAD) OZ_PERF=1 pnpm exec playwright
// test perf-session-close --workers=1 --repeat-each=3
for (const mode of ['recent', 'cold', 'warm']) {
  test(
    'saved bore from library to accepted offset: ' + mode,
    async ({ page, browser }) => {
      test.setTimeout(120_000);
      await stubApi(page, { panelLayout: MODEL_ONLY });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.name));
      await page.goto('/');
      await page.getByRole('button', { name: 'Import project' }).click();
      const buffer = await fixture();
      await Promise.all([
        capture(page),
        page.getByLabel('Import project backup').setInputFiles({
          name: 'saved.openzcad',
          mimeType: 'application/json',
          buffer
        })
      ]);
      // Commit on Y first. A second edit on that face could fold into the tip.
      await offset(page, 35, 42);
      const home = page.getByTitle('Back to projects', { exact: true });
      const card = page.locator('.start-tile-project .start-tile-open').first();
      await home.click();
      await expect(card).toBeVisible();
      // Fixed library dwell, independent of whether close wrote a cache entry.
      await page.waitForTimeout(500);
      await page.reload();
      await expect(card).toBeVisible();
      if (mode !== 'recent') {
        // Only the disposable browser context's derived cache. For the warm
        // control, seed it from a fresh worker's ordinary idle capture.
        await page.evaluate(
          (name) =>
            new Promise<void>((resolve, reject) => {
              const request = indexedDB.deleteDatabase(name);
              request.onsuccess = () => resolve();
              request.onerror = () =>
                reject(
                  request.error ?? new Error('Failed to clear session cache')
                );
            }),
          KERNEL_SESSION_DATABASE_NAME
        );
        if (mode === 'warm') {
          await Promise.all([capture(page), card.click()]);
          await home.click();
          await expect(card).toBeVisible();
          await page.reload();
          await expect(card).toBeVisible();
        }
      }
      let first: CacheEvent | undefined;
      page.on('console', (message) => {
        const prefix = '[geometry cache] ';
        if (!first && message.text().startsWith(prefix))
          first = JSON.parse(message.text().slice(prefix.length)) as CacheEvent;
      });
      await page.evaluate(() =>
        document.addEventListener('click', () => performance.mark('open'), {
          once: true,
          capture: true
        })
      );
      await card.click();
      const { handle, accepted } = await offset(page, 36, 82);
      const start = await page.evaluate(
        () => performance.getEntriesByName('open')[0]!.startTime
      );
      console.log(
        'sample',
        JSON.stringify({
          browser: browser.version(),
          mode,
          handle: Math.round(handle! - start),
          accepted: Math.round(accepted! - start),
          replayed: first?.replayed,
          restored: first?.restored
        })
      );
      expect(errors).toEqual([]);
      expect(first).toMatchObject(
        mode === 'cold'
          ? { replayed: 35, restored: 0 }
          : { replayed: 0, restored: 35, sessionRestore: 'restored' }
      );
    }
  );
}
