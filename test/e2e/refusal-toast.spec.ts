import type { Locator, Page } from '@playwright/test';
import {
  expect,
  modelPanel,
  pickPlanarFace,
  revealModelPanel,
  stubApi,
  test
} from './openzcad-fixtures';
import { STATUS_LIFETIME_MS } from '../../apps/web/src/lib/statusLifetime';

/**
 * The stage's toast in the real app, from the preview check of #2546 (U13
 * owner decisions 7 and 8): a refusal's Why? opens its reason, a refusal is
 * seen whatever is picked, the ⓘ's instructions fold at a new step, Sketch's
 * plane pick says its step, and a section cut keeps its line.
 */

async function openDemo(page: Page, size = { width: 1440, height: 900 }) {
  await stubApi(page);
  await page.setViewportSize(size);
  await page.goto('/');
  await page
    .getByRole('button', { name: /^Open demo: Mounting Bracket/ })
    .click();
  await expect(page.locator('.viewer-host canvas')).toBeVisible({
    timeout: 120_000
  });
  await expect(page.getByRole('contentinfo')).not.toContainText(
    /Preparing model|Starting geometry worker|Loading exact Remus kernel|Rebuilding exact geometry|Waiting for exact geometry|Rebuilding geometry|Exact geometry is still rebuilding/i,
    { timeout: 90_000 }
  );
}

const toast = (page: Page) => page.locator('.workspace-toast:not(.hidden)');

/** Types an expression the fillet radius cannot take, in `within`. */
async function refuseFilletRadius(page: Page, within: Locator | null) {
  const field = (within ? within : page)
    .getByRole('textbox', { name: 'Expression for fillet_r', exact: true })
    .first();
  await field.scrollIntoViewIfNeeded();
  await field.fill('unknown_parameter');
  await field.press('Enter');
  await expect(toast(page)).toContainText(
    'Parameter Fillet radius was not changed.',
    { timeout: 20_000 }
  );
}

test(
  'a refusal’s Why? opens its reason',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await openDemo(page);
    await page.getByRole('button', { name: 'Tweak', exact: true }).click();
    await expect(
      page.getByRole('complementary', { name: 'Parameters', exact: true })
    ).toBeVisible({ timeout: 30_000 });
    await refuseFilletRadius(page, null);
    const why = toast(page).getByRole('button', { name: 'Why?', exact: true });
    await why.click();
    await expect(why).toHaveAttribute('aria-expanded', 'true');
    const reason = toast(page).locator('.workspace-toast-detail');
    await expect(reason).toBeVisible();
    // More than the line: the reason the line stands for.
    const said = (await reason.textContent())!.trim();
    expect(said.length).toBeGreaterThan(0);
    expect(said).not.toBe('Parameter Fillet radius was not changed.');
    await expect(why).toHaveAttribute(
      'aria-controls',
      (await reason.getAttribute('id'))!
    );
  }
);

test(
  'a refusal shows with a face picked and its card up',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await openDemo(page);
    await revealModelPanel(page, 'Parameters');
    expect(await pickPlanarFace(page, { x: 0, y: 0, z: 1 })).not.toBeNull();
    await refuseFilletRadius(page, modelPanel(page, 'Parameters'));
    await expect(toast(page)).toBeVisible();
    await expect(
      toast(page).getByRole('button', { name: 'Dismiss', exact: true })
    ).toBeVisible();
  }
);

test(
  'Sketch’s plane pick says its step, with its ⓘ',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await openDemo(page);
    await page.getByRole('button', { name: /^Sketch \(S\)/ }).click();
    await expect(page.locator('.sketch-plane-prompt')).toBeVisible();
    await expect(page.locator('.command-bar-lane .oz-step-chip')).toHaveText(
      'Pick a plane'
    );
    const info = page.locator('.workspace-hint-help > summary');
    await expect(info).toBeVisible();
    await info.click();
    await expect(page.locator('.workspace-hint-help > p')).toContainText(
      'Pick a plane or a flat face to sketch on'
    );
  }
);

test(
  'a cut left on keeps its line with Turn off, past the message’s life',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    test.setTimeout(180_000);
    await openDemo(page);
    const toggle = page.getByRole('button', { name: /^Section view — now:/ });
    await toggle.click();
    await expect(
      page.getByRole('group', { name: 'Section view', exact: true })
    ).toBeVisible();
    await expect(toast(page)).toContainText('Section view on:');
    await expect(
      toast(page).getByRole('button', { name: 'Dismiss', exact: true })
    ).toHaveCount(0);
    await page.waitForTimeout(STATUS_LIFETIME_MS + 1_500);
    const line = toast(page);
    await expect(line.getByRole('status')).toHaveText(
      /^Section · (XY|XZ|YZ) plane/
    );
    await expect(
      line.getByRole('button', { name: 'Turn off section view' })
    ).toBeVisible();
    await expect(
      line.getByRole('button', { name: 'Dismiss', exact: true })
    ).toHaveCount(0);
  }
);

test.describe('on a touch phone', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const size of [
    { width: 320, height: 568 },
    { width: 360, height: 640 }
  ])
    test(`the ⓘ’s instructions fold at a mode switch, clear of a refusal, at ${size.width}×${size.height}`, async ({
      page
    }) => {
      test.setTimeout(180_000);
      await openDemo(page, size);
      await expect(
        page.locator('.app-shell[data-shell="compact"]')
      ).toHaveCount(0);
      await page
        .getByRole('group', { name: 'Workspace mode' })
        .getByRole('button', { name: 'Draw', exact: true })
        .click();
      await page
        .getByRole('button', { name: 'New drawing sheet' })
        .click({ timeout: 30_000 });
      const help = page.locator('.workspace-hint-help');
      await help.locator('summary').tap();
      await expect(help).toHaveAttribute('open', '');
      await page
        .getByRole('group', { name: 'Workspace mode' })
        .getByRole('button', { name: 'Tweak', exact: true })
        .click();
      await expect(help).not.toHaveAttribute('open', '');
    });
});
