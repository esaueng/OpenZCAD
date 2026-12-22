import { DEFAULT_APP_SETTINGS, type AppSettings } from '@openzcad/shared';
import type { Page } from '@playwright/test';
import { APP_SETTINGS_STORAGE_KEY } from '../../apps/web/src/lib/appSettings';
import { expect, stubEmailLoginApi, test } from './openzcad-fixtures';

/** Set on another device: nothing here is a default. */
const ACCOUNT_SETTINGS: AppSettings = {
  ...DEFAULT_APP_SETTINGS,
  general: { ...DEFAULT_APP_SETTINGS.general, defaultUnits: 'inch' },
  appearance: { ...DEFAULT_APP_SETTINGS.appearance, density: 'comfortable' },
  collaboration: { enabled: false }
};

interface Upload {
  settings: AppSettings;
  expectedRevision: number;
}

/** An account at settings revision 8, and every upload it receives. */
async function stubAccountWithSettings(page: Page): Promise<Upload[]> {
  await stubEmailLoginApi(page);
  const uploads: Upload[] = [];
  let account = {
    settings: ACCOUNT_SETTINGS,
    revision: 8,
    synced: true,
    credential: { stored: false, storageAvailable: true },
    effectiveAssistant: {
      configured: false,
      source: 'deployment',
      provider: 'openrouter',
      model: 'openai/gpt-6-luna',
      reasoningEffort: 'high'
    }
  };
  await page.route('**/api/settings', (route) => {
    if (route.request().method() === 'PATCH') {
      const upload = route.request().postDataJSON() as Upload;
      uploads.push(upload);
      account = {
        ...account,
        settings: upload.settings,
        revision: account.revision + 1
      };
    }
    return route.fulfill({ json: account });
  });
  return uploads;
}

async function signIn(page: Page) {
  await page.getByRole('button', { name: 'Account', exact: true }).click();
  await page.getByLabel('Email address').fill('maker@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('Email sign-in code').fill('123456');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

function storedRevision(page: Page) {
  return page.evaluate(
    (key) =>
      (
        JSON.parse(localStorage.getItem(key) ?? '{}') as {
          syncedRevision?: number | null;
        }
      ).syncedRevision,
    APP_SETTINGS_STORAGE_KEY
  );
}

async function expectAccountSettingsShown(page: Page) {
  await page.getByRole('button', { name: 'General', exact: true }).click();
  await expect(
    page
      .getByRole('radiogroup', { name: 'Default units', exact: true })
      .getByRole('radio', { name: 'Inches', exact: true })
  ).toBeChecked();
  await expect(page.locator('html')).toHaveAttribute(
    'data-density',
    'comfortable'
  );
}

for (const profile of ['empty', 'opened before the fix'] as const) {
  test(
    `signing in on a browser with untouched settings adopts the account’s (${profile})`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      const uploads = await stubAccountWithSettings(page);
      if (profile === 'opened before the fix') {
        // Older builds stored the defaults as an unsaved change.
        await page.addInitScript(
          ({ key, settings }) => {
            if (localStorage.getItem(key)) return;
            localStorage.setItem(
              key,
              JSON.stringify({ settings, syncedRevision: null })
            );
          },
          { key: APP_SETTINGS_STORAGE_KEY, settings: DEFAULT_APP_SETTINGS }
        );
      }
      await page.goto('/');
      await page.getByRole('button', { name: 'Open settings' }).click();
      await signIn(page);
      await expect.poll(() => storedRevision(page)).toBe(8);
      await expect(
        page.getByRole('checkbox', { name: 'Project sharing' })
      ).not.toBeChecked();
      await expectAccountSettingsShown(page);

      // A reload, with Settings still open, reads the account again and still
      // has nothing to save.
      await page.reload();
      await expectAccountSettingsShown(page);
      expect(uploads).toEqual([]);
    }
  );
}

test(
  'signing in keeps a setting changed before and takes the account’s for the rest',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const uploads = await stubAccountWithSettings(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Open settings' }).click();
    await page.getByRole('button', { name: 'General', exact: true }).click();
    await page
      .getByRole('checkbox', { name: 'Reopen the last project' })
      .uncheck();
    await signIn(page);
    await expect.poll(() => storedRevision(page)).toBe(9);

    expect(uploads).toEqual([
      {
        settings: {
          ...ACCOUNT_SETTINGS,
          general: { ...ACCOUNT_SETTINGS.general, reopenLastProject: false }
        },
        expectedRevision: 8
      }
    ]);
    await expectAccountSettingsShown(page);
    await expect(
      page.getByRole('checkbox', { name: 'Reopen the last project' })
    ).not.toBeChecked();
  }
);

test('a session confirmed after startup gave up adopts the account’s settings', async ({
  page
}) => {
  const uploads = await stubAccountWithSettings(page);
  let reachable = false;
  await page.route('**/api/session', (route) =>
    reachable
      ? route.fulfill({
          json: {
            userId: 'user_email_e2e',
            displayName: 'maker@example.com',
            email: 'maker@example.com',
            mode: 'email-code'
          }
        })
      : route.fulfill({ status: 503, json: { error: 'Unavailable.' } })
  );
  await page.goto('/');
  await expect(page.locator('.start-account-text')).toHaveText(
    'Cloud unavailable'
  );
  reachable = true;
  await page.getByRole('button', { name: 'Open settings' }).click();
  await expectAccountSettingsShown(page);
  expect(uploads).toEqual([]);

  await page
    .getByRole('checkbox', { name: 'Reopen the last project' })
    .uncheck();
  await expect.poll(() => storedRevision(page)).toBe(9);
  expect(uploads.map(({ settings }) => settings)).toEqual([
    {
      ...ACCOUNT_SETTINGS,
      general: { ...ACCOUNT_SETTINGS.general, reopenLastProject: false }
    }
  ]);
});
