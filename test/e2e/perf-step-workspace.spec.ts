import { test, expect, expectBodyCount, stubApi } from './openzcad-fixtures';
import { perfBrowserArgs } from '../../scripts/perf-host.mjs';

test.skip(process.env.OZ_PERF !== '1', 'Opt-in STEP workspace timings.');
test.use({ launchOptions: { args: perfBrowserArgs() } });

test('tracked STEP holder through local save and reopen', async ({ page }) => {
  test.setTimeout(120_000);
  await stubApi(page);
  await page.addInitScript(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args: Parameters<typeof put>) {
      const doc = args[0] as { bodyOrder?: unknown[] } | undefined;
      // Ignore pending writes of the empty workspace, even if their
      // transactions complete after the selection.
      if (
        this.name === 'projects' &&
        doc?.bodyOrder?.length === 1 &&
        performance.getEntriesByName('step-selected').length
      ) {
        const start = performance.now();
        this.transaction.addEventListener(
          'complete',
          () => {
            performance.measure('step-local-save', { start });
          },
          { once: true }
        );
      }
      return put.apply(this, args);
    };
  });
  await page.goto('/');
  await page.getByLabel('Project name').fill('STEP workspace timing');
  await page.getByRole('button', { name: 'New project' }).click();
  await expectBodyCount(page, 0);
  const input = page.getByLabel(/^Import STEP or /);
  await input.evaluate((el) =>
    el.addEventListener('change', () => performance.mark('step-selected'), {
      capture: true,
      once: true
    })
  );
  await input.setInputFiles(
    'test/fixtures/hammer-holder/synthetic-holder.step'
  );
  const ready = async () => {
    await expectBodyCount(page, 1, 30_000);
    await expect(page.getByRole('contentinfo')).toContainText('warnings0');
    await page.waitForFunction(
      () => performance.getEntriesByName('oz:input-ready').length > 0
    );
    return page.evaluate(() => {
      const start =
        performance.getEntriesByName('step-selected')[0]?.startTime ?? 0;
      const visible = performance.getEntriesByName('oz:model-visible')[0]!;
      const input = performance.getEntriesByName('oz:input-ready')[0]!;
      return {
        visibleMs: visible.startTime - start,
        inputMs: input.startTime - start
      };
    });
  };
  const imported = await ready();
  await page.waitForFunction(
    () => performance.getEntriesByName('step-local-save').length > 0
  );
  const save = await page.evaluate(() => {
    const selected =
      performance.getEntriesByName('step-selected')[0]!.startTime;
    const write = performance.getEntriesByName('step-local-save')[0]!;
    return {
      putToCompleteMs: write.duration,
      selectionToCompleteMs: write.startTime + write.duration - selected
    };
  });
  await page.reload();
  const reopened = await ready();
  console.log('STEP workspace', JSON.stringify({ imported, save, reopened }));
});
