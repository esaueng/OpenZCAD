import {
  addPrimitiveFeature,
  booleanBodies,
  createProjectDocument,
  listParameters,
  setParameter
} from '@openzcad/document-core';
import { toUserId } from '@openzcad/shared';
import type { GeometryWorkerRequest } from '../../apps/web/src/worker/geometryWorker';
import type { DirectEditFixture } from '../../apps/web/src/lib/directEditFixture';
import { test, expect, stubApi } from './openzcad-fixtures';

test(
  'a refused parameter exports only its own candidate and withdraws on success',
  { tag: '@ci-smoke' },
  async ({ page }, testInfo) => {
    await stubApi(page);
    await page.setViewportSize({ width: 1440, height: 1000 });
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    // Two boxes, each cut by another as wide as a parameter: a width that
    // covers the box leaves nothing, a refusal of the build's own. A 0 or a
    // negative size is the value's fault, and offers no file.
    let document = createProjectDocument(
      'Private reproduction project',
      toUserId('local')
    );
    for (const name of ['height', 'width']) {
      document = setParameter(document, { name, expression: '4' });
      const targetBodyIds = [10, name].map((width) => {
        document = addPrimitiveFeature(document, {
          name: 'Private box',
          primitiveKind: 'box',
          dimensions: { width, depth: 10, height: 10 }
        });
        return document.bodyOrder.at(-1)!;
      });
      document = booleanBodies(document, {
        name: 'Private cut',
        operation: 'subtract',
        targetBodyIds
      }).document;
    }
    await page.goto('/');
    await page.getByLabel('Project name').fill('Reproduction check');
    await page.getByRole('button', { name: 'New project' }).click();
    await expect(
      page.getByRole('button', { name: 'Rename project' })
    ).toContainText('Reproduction check');
    await page.getByLabel('Import project backup').setInputFiles({
      name: 'reproduction.openzcad',
      mimeType: 'application/json',
      buffer: Buffer.from(
        JSON.stringify({
          format: 'openzcad-project',
          version: 1,
          document,
          files: []
        })
      )
    });
    await expect(
      page.getByRole('button', { name: 'Rename project' })
    ).toContainText('Private reproduction project');
    await expect(page.locator('.body-row')).toHaveCount(2);
    await expect(page.getByRole('contentinfo')).toContainText('warnings0');
    const height = page.getByLabel('Expression for height');
    const width = page.getByLabel('Expression for width');
    await height.fill('0');
    await height.press('Enter');
    await expect(
      page
        .locator('.parameter-feedback')
        .filter({ hasText: 'Height must be more than 0. No change applied.' })
    ).toHaveCount(1);
    await expect(
      page.getByRole('button', { name: 'Save reproduction' })
    ).toHaveCount(0);
    await height.fill('12');
    await height.press('Enter');
    const heightParameter = listParameters(document).find(
      (parameter) => parameter.name === 'height'
    )!;
    const heightFeedback = page.locator(
      `#parameter-feedback-${heightParameter.parameterId}`
    );
    await expect(heightFeedback).toHaveCount(1);
    const heightSave = heightFeedback.getByRole('button', {
      name: 'Save reproduction'
    });
    await expect(heightSave).toBeVisible();
    await expect(height).toHaveValue('12');

    // A second row can retain an error on screen. Only the latest attempt owns
    // the file; the first row must not download the second row's candidate.
    await width.fill('14');
    await width.press('Enter');
    await expect(
      page
        .locator('.parameter-feedback')
        .filter({ hasText: 'No change applied' })
    ).toHaveCount(2);
    await expect(
      page.getByRole('button', { name: 'Save reproduction' })
    ).toHaveCount(1);
    await expect(heightSave).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Save reproduction' }).click();
    const stream = await (await download).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const fixture = JSON.parse(
      Buffer.concat(chunks).toString('utf8')
    ) as DirectEditFixture;
    expect(fixture.edit.op).toBe('feature-build');
    expect(fixture.document).not.toBeNull();
    const parameters = listParameters(fixture.document!);
    expect(
      parameters.find((parameter) => parameter.name === 'height')?.expression
    ).toBe('4');
    expect(
      parameters.find((parameter) => parameter.name === 'width')?.expression
    ).toBe('14');
    expect(JSON.stringify(fixture)).not.toContain('Private box');
    expect(JSON.stringify(fixture)).not.toContain(
      'Private reproduction project'
    );

    await expect(page).toHaveTitle(/OpenZCAD/);
    await expect(
      page.getByRole('region', { name: '3D viewport' })
    ).toBeVisible();
    await expect(page.locator('vite-error-overlay')).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath('owned-refusal-reproduction.png')
    });
    // Observe the real parameter preflight after the refusal has settled.
    await page.evaluate(() => {
      performance.clearMeasures('oz:edit.analysis-ready');
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message: unknown, options?) {
        const request = message as GeometryWorkerRequest | null;
        if (request?.type === 'sync' && request.requestId) {
          if (Array.isArray(request.lineageDemand))
            performance.mark('test:parameter-live-lineage', {
              detail: {
                projectId: request.document.projectId,
                version: request.document.version
              }
            });
          Worker.prototype.postMessage = post;
        }
        post.call(this, message, options as StructuredSerializeOptions);
      };
    });
    await width.fill('6');
    await width.press('Enter');
    await expect(
      page.getByRole('button', { name: 'Save reproduction' })
    ).toHaveCount(0);
    await expect(width).toHaveValue('6');
    await expect
      .poll(() =>
        page.evaluate(() => {
          const check = (
            performance.getEntriesByName('test:parameter-live-lineage')[0] as
              PerformanceMark | undefined
          )?.detail as { projectId: string; version: number } | undefined;
          if (!check) return 'missing live lineage demand';
          const commits = performance
            .getEntriesByName('oz:edit.analysis-ready', 'measure')
            .map(
              (entry) =>
                (entry as PerformanceMeasure).detail as {
                  projectId: string;
                  version: number;
                  adopted?: number;
                }
            )
            .filter(
              (detail) =>
                detail.projectId === check.projectId &&
                detail.version > check.version
            );
          return commits.map((detail) =>
            detail.adopted === 1 ? 'adopted' : 'rebuilt'
          );
        })
      )
      .toEqual(['adopted']);
    expect(errors).toEqual([]);
  }
);
