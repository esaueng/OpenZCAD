import type { Page } from '@playwright/test';
import { DEFAULT_APP_SETTINGS, type AppSettings } from '@openzcad/shared';
import { expect, stubApi, stubEmailLoginApi, test } from './openzcad-fixtures';

/**
 * ADR-024 amendment 2026-12-22: a save sends only what changed on this
 * device, over what the account holds.
 */

type Change = (settings: AppSettings) => void;
const sharing =
  (enabled: boolean): Change =>
  (settings) => {
    settings.collaboration.enabled = enabled;
  };
const inches: Change = (settings) => {
  settings.general.defaultUnits = 'inch';
};
const lightTheme: Change = (settings) => {
  settings.appearance.theme = 'light';
};

function withChanges(...changes: Change[]): AppSettings {
  const settings = structuredClone(DEFAULT_APP_SETTINGS);
  for (const change of changes) change(settings);
  return settings;
}

interface SettingsServer {
  settings: AppSettings;
  revision: number;
  uploads: AppSettings[];
  /** Saves are handled as usual, but their answers never arrive. */
  losesAnswers: boolean;
  /** Another device saves. */
  change(change: Change): void;
  /** Serves the account to `page`, over the fixture's own settings route. */
  serve(page: Page): Promise<void>;
}

/** The account's settings row: a save lands only at the revision it names. */
function settingsServer(
  settings: AppSettings,
  { encrypted = false } = {}
): SettingsServer {
  const server: SettingsServer = {
    settings,
    revision: 5,
    uploads: [],
    losesAnswers: false,
    change(change) {
      server.settings = structuredClone(server.settings);
      change(server.settings);
      server.revision += 1;
    },
    async serve(page) {
      if (encrypted) {
        await page.route('**/api/e2ee/config', (route) =>
          route.fulfill({ json: { enabled: true, projectsEnabled: true } })
        );
        await page.route('**/api/e2ee/project-preferences', (route) =>
          route.fulfill({ json: { preference: null, libraryEncrypted: true } })
        );
      }
      await page.route('**/api/settings', (route) => {
        if (route.request().method() === 'PATCH') {
          const upload = route.request().postDataJSON() as {
            settings: AppSettings;
            expectedRevision: number;
          };
          if (upload.expectedRevision !== server.revision)
            return route.fulfill({
              status: 409,
              json: {
                error: 'Settings changed elsewhere. Reload and try again.'
              }
            });
          server.uploads.push(upload.settings);
          server.settings = upload.settings;
          server.revision += 1;
          if (server.losesAnswers) return route.abort();
        }
        return route.fulfill({
          json: {
            settings: server.settings,
            revision: server.revision,
            synced: true,
            credential: { stored: false, storageAvailable: true },
            effectiveAssistant: {
              configured: false,
              source: 'deployment',
              provider: 'openrouter',
              model: 'openai/gpt-5.6-sol',
              reasoningEffort: 'high'
            },
            // A record this device holds no key for.
            ...(encrypted ? { sealedSettings: 'AQ' } : {})
          }
        });
      });
    }
  };
  return server;
}

const STORAGE_KEY = 'openzcad-app-settings:v1';

function storedRevision(page: Page): Promise<number | null | undefined> {
  return page.evaluate((key) => {
    const stored = localStorage.getItem(key);
    return stored
      ? (JSON.parse(stored) as { syncedRevision: number | null }).syncedRevision
      : undefined;
  }, STORAGE_KEY);
}

async function openSignedIn(page: Page, server: SettingsServer) {
  await stubApi(page);
  await server.serve(page);
  await page.goto('/');
}

async function openSettings(page: Page, section: 'General' | 'Account') {
  const open = page.getByRole('button', { name: 'Open settings' });
  if (await open.isVisible()) await open.click();
  await page.getByRole('button', { name: section, exact: true }).click();
}

const sharingSwitch = (page: Page) =>
  page.getByRole('checkbox', { name: 'Project sharing' });

async function changeAnotherSetting(page: Page) {
  await openSettings(page, 'General');
  await page
    .getByRole('checkbox', { name: 'Reopen the last project' })
    .uncheck();
}

async function signIn(page: Page) {
  await openSettings(page, 'Account');
  await page.getByLabel('Email address').fill('maker@example.com');
  await page.getByRole('button', { name: 'Email me a code' }).click();
  await page.getByLabel('Email sign-in code').fill('123456');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test(
  'an open tab keeps Project sharing off when it saves another setting',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const server = settingsServer(withChanges());
    await openSignedIn(page, server);
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).toBeChecked();
    await expect.poll(() => storedRevision(page)).toBe(5);

    server.change(sharing(false));
    await changeAnotherSetting(page);
    await expect.poll(() => server.uploads.length).toBe(1);

    expect(server.settings).toEqual(
      withChanges(sharing(false), (settings) => {
        settings.general.reopenLastProject = false;
      })
    );
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).not.toBeChecked();
  }
);

test(
  'opening Settings shows what another device changed, and the next save keeps it',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const server = settingsServer(withChanges());
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);

    server.change(sharing(false));
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).not.toBeChecked();
    expect(server.uploads).toEqual([]);

    await changeAnotherSetting(page);
    await expect.poll(() => server.uploads.length).toBe(1);
    expect(server.settings.collaboration.enabled).toBe(false);
  }
);

test(
  'an edit made before the page shows Project sharing off never turns it on again',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const server = settingsServer(withChanges());
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);

    let answer: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/settings', async (route) => {
      await reading;
      return route.fallback();
    });
    await openSettings(page, 'General');
    await page
      .getByRole('checkbox', { name: 'Reopen the last project' })
      .evaluate((checkbox, key) => {
        // The device copy is written as soon as the account's settings are
        // taken, before React renders them: the page still shows sharing on.
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          write.call(this, name, value);
          if (name !== key || !value.includes('"syncedRevision":6')) return;
          Storage.prototype.setItem = write;
          (checkbox as HTMLInputElement).click();
        };
      }, STORAGE_KEY);
    server.change(sharing(false));
    answer();

    await expect.poll(() => server.uploads.length).toBe(1);
    expect(server.settings).toEqual(
      withChanges(sharing(false), (settings) => {
        settings.general.reopenLastProject = false;
      })
    );
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).not.toBeChecked();
  }
);

for (const stored of ['now', 'before this change'] as const) {
  test(
    `a locked device with unsaved settings keeps Project sharing off when it reopens (stored ${stored})`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      const server = settingsServer(withChanges(), { encrypted: true });
      await openSignedIn(page, server);
      await changeAnotherSetting(page);
      await expect(page.locator('.settings-save-message')).toContainText(
        'unlock encryption to save your private settings'
      );
      await expect.poll(() => storedRevision(page)).toBeNull();
      await page.goto('about:blank');

      server.change(sharing(false));
      server.uploads.length = 0;
      if (stored === 'before this change')
        await page.addInitScript((key) => {
          const copy = JSON.parse(localStorage.getItem(key) ?? 'null') as {
            base?: unknown;
          } | null;
          if (!copy || sessionStorage.getItem('older-copy')) return;
          sessionStorage.setItem('older-copy', 'yes');
          delete copy.base;
          localStorage.setItem(key, JSON.stringify(copy));
        }, STORAGE_KEY);
      await page.goto('/');
      await expect.poll(() => server.uploads.length).toBeGreaterThan(0);
      expect(
        server.uploads.map(({ collaboration }) => collaboration.enabled)
      ).not.toContain(true);
      await openSettings(page, 'Account');
      await expect(sharingSwitch(page)).not.toBeChecked();
      // The unsaved private setting is still this device's.
      await openSettings(page, 'General');
      await expect(
        page.getByRole('checkbox', { name: 'Reopen the last project' })
      ).not.toBeChecked();

      // Turned on here on purpose, it saves without unlocking.
      await openSettings(page, 'Account');
      await sharingSwitch(page).check();
      await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    }
  );
}

test(
  'signing in never takes over the settings another account left unsaved here',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const accountSettings = withChanges(lightTheme);
    const server = settingsServer(accountSettings);
    await stubEmailLoginApi(page);
    await server.serve(page);
    await page.addInitScript(
      ([key, left, held]) => {
        localStorage.setItem(
          key,
          JSON.stringify({
            settings: left,
            syncedRevision: null,
            base: { userId: 'user_other', revision: 3, settings: held }
          })
        );
      },
      [STORAGE_KEY, withChanges(sharing(false), inches), withChanges()] as const
    );
    await page.goto('/');
    await signIn(page);

    await expect(sharingSwitch(page)).toBeChecked();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(() => storedRevision(page)).toBe(5);
    await changeAnotherSetting(page);
    await expect.poll(() => server.uploads.length).toBe(1);
    expect(server.settings).toEqual(
      withChanges(lightTheme, (settings) => {
        settings.general.reopenLastProject = false;
      })
    );
  }
);

for (const profile of [
  'an empty profile',
  'opened before this change',
  'opened under an earlier release’s defaults'
] as const) {
  test(
    `a browser with untouched settings takes the account’s and saves nothing (${profile})`,
    { tag: '@ci-smoke' },
    async ({ page }) => {
      const server = settingsServer(
        withChanges(sharing(false), inches, lightTheme, (settings) => {
          settings.assistant.model = 'openai/gpt-chosen-elsewhere';
        })
      );
      const held = server.settings;
      await stubEmailLoginApi(page);
      await server.serve(page);
      if (profile !== 'an empty profile')
        await page.addInitScript(
          ([key, settings]) => {
            if (localStorage.getItem(key)) return;
            // Older versions stored their defaults as an unsaved change.
            localStorage.setItem(
              key,
              JSON.stringify({ settings, syncedRevision: null })
            );
          },
          [
            STORAGE_KEY,
            withChanges((settings) => {
              if (profile !== 'opened under an earlier release’s defaults')
                return;
              settings.assistant.model = 'openai/gpt-5.6-sol';
              settings.layout.sidebarWidth = 252;
            })
          ] as const
        );
      await page.goto('/');
      await signIn(page);
      await expect.poll(() => storedRevision(page)).toBe(5);
      await expect(sharingSwitch(page)).not.toBeChecked();
      await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

      // Reading the account again finds nothing to save either.
      await page.reload();
      await openSettings(page, 'General');
      await expect(
        page
          .getByRole('radiogroup', { name: 'Default units', exact: true })
          .getByRole('radio', { name: 'Inches', exact: true })
      ).toBeChecked();
      expect(server.uploads).toEqual([]);
      expect(server.settings).toEqual(held);
    }
  );
}

test(
  'a browser that never signed in keeps the account’s settings and adds its own',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const server = settingsServer(
      withChanges(sharing(false), inches, lightTheme)
    );
    await stubEmailLoginApi(page);
    await server.serve(page);
    await page.goto('/');
    // Chosen here before signing in.
    await changeAnotherSetting(page);
    await signIn(page);

    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(sharingSwitch(page)).not.toBeChecked();
    await expect.poll(() => server.uploads.length).toBe(1);
    expect(server.settings).toEqual(
      withChanges(sharing(false), inches, lightTheme, (settings) => {
        settings.general.reopenLastProject = false;
      })
    );
  }
);

test(
  'Project sharing turned on from any device stays on',
  { tag: '@ci-smoke' },
  async ({ page, browser }) => {
    const server = settingsServer(withChanges(sharing(false)));
    await openSignedIn(page, server);
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).not.toBeChecked();

    const other = await browser.newContext();
    try {
      const second = await other.newPage();
      await openSignedIn(second, server);
      await openSettings(second, 'Account');
      await sharingSwitch(second).check();
      await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    } finally {
      await other.close();
    }

    // The first device still showed it off; its next save leaves it on.
    await changeAnotherSetting(page);
    await expect.poll(() => server.uploads.length).toBe(2);
    expect(server.settings.collaboration.enabled).toBe(true);
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).toBeChecked();
  }
);

test(
  'keeps Project sharing switched on while startup is still reading the account',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const server = settingsServer(withChanges(sharing(false)));
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);

    server.change(inches);
    let answer: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await page.route('**/api/settings', async (route) => {
      if (route.request().method() === 'GET') await reading;
      return route.fallback();
    });
    await page.reload();
    await openSettings(page, 'Account');
    await sharingSwitch(page).check();
    answer();

    await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    expect(server.settings).toEqual(withChanges(inches));
    await expect(sharingSwitch(page)).toBeChecked();
  }
);

test(
  'a save whose answer was lost never turns Project sharing on again',
  { tag: '@ci-smoke' },
  async ({ page }) => {
    const server = settingsServer(withChanges(sharing(false)));
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);
    await openSettings(page, 'Account');
    server.losesAnswers = true;
    await sharingSwitch(page).check();
    await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    await page.goto('about:blank');

    server.losesAnswers = false;
    server.change(sharing(false));
    await page.goto('/');
    await expect.poll(() => storedRevision(page)).toBe(7);
    await openSettings(page, 'Account');
    await expect(sharingSwitch(page)).not.toBeChecked();
    expect(server.settings.collaboration.enabled).toBe(false);
    expect(server.uploads).toHaveLength(1);
  }
);

test(
  'a second tab never repeats a Project sharing change the first has undone',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    const server = settingsServer(withChanges(sharing(false)));
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);
    await openSettings(page, 'Account');
    const setOnline = (online: boolean) =>
      page.evaluate((value) => {
        Object.defineProperty(navigator, 'onLine', {
          configurable: true,
          value
        });
        dispatchEvent(new Event(value ? 'online' : 'offline'));
      }, online);
    await setOnline(false);
    await sharingSwitch(page).check();
    await expect.poll(() => storedRevision(page)).toBeNull();

    // Opened with the unsaved change, and slow to reach the account.
    const second = await context.newPage();
    let answer: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await stubApi(second);
    await server.serve(second);
    await second.route('**/api/settings', async (route) => {
      await reading;
      return route.fallback();
    });
    await second.goto('/');
    await openSettings(second, 'Account');
    await expect(sharingSwitch(second)).toBeChecked();

    await setOnline(true);
    await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    await sharingSwitch(page).uncheck();
    await expect.poll(() => server.settings.collaboration.enabled).toBe(false);

    answer();
    await changeAnotherSetting(second);
    await expect.poll(() => server.uploads.length).toBe(3);
    expect(server.settings).toEqual(
      withChanges(sharing(false), (settings) => {
        settings.general.reopenLastProject = false;
      })
    );
    await openSettings(second, 'Account');
    await expect(sharingSwitch(second)).not.toBeChecked();
  }
);

test(
  'a second tab whose save was held up never turns Project sharing on again',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    const server = settingsServer(withChanges(sharing(false)));
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);
    await openSettings(page, 'Account');
    // Saved by the first tab only once the second has opened with it.
    let save: () => void = () => undefined;
    const saving = new Promise<void>((resolve) => {
      save = resolve;
    });
    await page.route('**/api/settings', async (route) => {
      await saving;
      return route.fallback();
    });
    await sharingSwitch(page).check();
    await expect.poll(() => storedRevision(page)).toBeNull();

    const second = await context.newPage();
    let send: () => void = () => undefined;
    const sending = new Promise<void>((resolve) => {
      send = resolve;
    });
    let held = 0;
    await stubApi(second);
    await server.serve(second);
    await second.route('**/api/settings', async (route) => {
      if (route.request().method() === 'PATCH') {
        held += 1;
        await sending;
      }
      return route.fallback();
    });
    await second.goto('/');
    await expect.poll(() => held).toBe(1);

    save();
    await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    await sharingSwitch(page).uncheck();
    await expect.poll(() => server.settings.collaboration.enabled).toBe(false);
    const saved = server.uploads.length;

    send();
    await changeAnotherSetting(second);
    await expect
      .poll(() => server.settings.general.reopenLastProject)
      .toBe(false);
    expect(
      server.uploads
        .slice(saved)
        .map(({ collaboration }) => collaboration.enabled)
    ).not.toContain(true);
    await openSettings(second, 'Account');
    await expect(sharingSwitch(second)).not.toBeChecked();
  }
);

test(
  'a second tab keeps Project sharing turned on in it before it reached the account',
  { tag: '@ci-smoke' },
  async ({ page, context }) => {
    const server = settingsServer(withChanges(sharing(false)));
    await openSignedIn(page, server);
    await expect.poll(() => storedRevision(page)).toBe(5);

    const second = await context.newPage();
    let answer: () => void = () => undefined;
    const reading = new Promise<void>((resolve) => {
      answer = resolve;
    });
    await stubApi(second);
    await server.serve(second);
    await second.route('**/api/settings', async (route) => {
      await reading;
      return route.fallback();
    });
    await second.goto('/');
    await openSettings(second, 'Account');
    await sharingSwitch(second).check();

    await changeAnotherSetting(page);
    await expect.poll(() => server.uploads.length).toBe(1);
    expect(server.settings.collaboration.enabled).toBe(false);

    answer();
    await expect.poll(() => server.settings.collaboration.enabled).toBe(true);
    await expect(sharingSwitch(second)).toBeChecked();
    expect(server.settings.general.reopenLastProject).toBe(false);
  }
);
