import {
  DEFAULT_APP_SETTINGS,
  deepClone,
  type AppSettings
} from '@openzcad/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from './api';

const fetchStub = vi.hoisted(() => vi.fn());
vi.mock('./desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  desktopFetch: fetchStub
}));

describe('the sharing switch in a settings save', () => {
  const uploads: { settings: AppSettings }[] = [];

  beforeEach(() => {
    uploads.length = 0;
  });

  it.each([
    ['readable', undefined, false],
    ['readable', null, false],
    ['readable', true, true],
    ['encrypted, locked', undefined, false],
    ['encrypted, locked', true, true]
  ])(
    'leaves the browser as a boolean, off unless it is on (%s, %s)',
    async (account, enabled, sent) => {
      const encrypted = account !== 'readable';
      fetchStub.mockImplementation(
        async (input: string, init?: { method?: string; body?: string }) => {
          const url = String(input);
          if (url.includes('/api/e2ee/project-preferences'))
            return Response.json({
              preference: null,
              libraryEncrypted: encrypted
            });
          if (url.includes('/api/session'))
            return Response.json({ userId: 'user_a', mode: 'email-code' });
          if (url.includes('/api/settings')) {
            if (init?.method === 'PATCH')
              uploads.push(
                JSON.parse(init.body ?? '') as { settings: AppSettings }
              );
            return Response.json({
              settings: DEFAULT_APP_SETTINGS,
              revision: 6,
              synced: true
            });
          }
          return Response.json({}, { status: 404 });
        }
      );
      const settings = deepClone(DEFAULT_APP_SETTINGS);
      settings.collaboration = { enabled: enabled as boolean };
      // A locked device reports the private part as kept here.
      await api
        .updateSettings({ settings, expectedRevision: 5 })
        .catch((error: unknown) => {
          if (!encrypted) throw error;
        });
      expect(uploads.map((upload) => upload.settings.collaboration)).toEqual([
        { enabled: sent }
      ]);
    }
  );
});
