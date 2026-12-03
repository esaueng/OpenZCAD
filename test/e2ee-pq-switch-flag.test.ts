/**
 * E2EE_PQ_SWITCH_ENABLED (ADR-024 stage b): the per-account post-quantum
 * switch stays closed in the official config, and `/api/e2ee/config`
 * reports `pqSwitchEnabled` only while the flag and the key routes are
 * both open to the account.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import {
  isE2eePqSwitchEnabled,
  type CloudflareEnv
} from '@openzcad/cloudflare-adapters';
import { toUserId } from '@openzcad/shared';
import worker from '../apps/web/worker/index';
import { migratedDatabase, sqliteD1 } from './support/sqlite-d1';

function fixture(vars: Partial<CloudflareEnv>) {
  const db = migratedDatabase();
  db.prepare('INSERT INTO users (id, email, created_at) VALUES (?, ?, ?)').run(
    toUserId('user_beta_dev'),
    'owner@example.test',
    '2026-12-03T00:00:00.000Z'
  );
  const env: CloudflareEnv = {
    DB: sqliteD1(db),
    ENVIRONMENT: 'development',
    AUTH_MODE: 'development',
    ...vars
  };
  return async () =>
    (await (
      await worker.fetch(
        new Request('https://example.com/api/e2ee/config'),
        env
      )
    ).json()) as Record<string, unknown>;
}

describe('E2EE_PQ_SWITCH_ENABLED', () => {
  it('is off in every official config', () => {
    for (const path of ['wrangler.jsonc', 'wrangler.stable.jsonc']) {
      const source = readFileSync(path, 'utf8');
      const config = ts.parseConfigFileTextToJson(path, source).config as {
        vars: CloudflareEnv;
        previews?: { vars?: CloudflareEnv };
      };
      expect(config.vars.E2EE_PQ_SWITCH_ENABLED, path).toBe('false');
      expect(isE2eePqSwitchEnabled(config.vars, 'a@example.test')).toBe(false);
      // Temporary (PR #2617 preview review): Previews open the switch.
      // Reverted with the commit that opened it.
      if (config.previews?.vars)
        expect(config.previews.vars.E2EE_PQ_SWITCH_ENABLED, path).toBe(
          path === 'wrangler.jsonc' ? 'true' : 'false'
        );
    }
  });

  it('is reported only while open to the account', async () => {
    expect(await fixture({ E2EE_KEYS_ENABLED: 'true' })()).not.toHaveProperty(
      'pqSwitchEnabled'
    );
    expect(
      await fixture({
        E2EE_KEYS_ENABLED: 'true',
        E2EE_PQ_SWITCH_ENABLED: 'false'
      })()
    ).not.toHaveProperty('pqSwitchEnabled');
    // The key routes closed: nothing to switch.
    expect(
      await fixture({ E2EE_PQ_SWITCH_ENABLED: 'true' })()
    ).not.toHaveProperty('pqSwitchEnabled');
    expect(
      await fixture({
        E2EE_KEYS_ENABLED: 'true',
        E2EE_PQ_SWITCH_ENABLED: 'true'
      })()
    ).toMatchObject({ enabled: true, pqSwitchEnabled: true });
  });
});
