import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accountEntitlements } from '@openzcad/cloudflare-adapters';
import {
  FREE_PLAN,
  PLANS_PRIVATE_AI_NOTE,
  PREMIUM_PLAN,
  planRows,
  type PlanAllowances
} from '../apps/web/src/lib/planAllowances';

/**
 * About › Plans states the default allowances as copy, since the client
 * bundle cannot import the server's tier policy. This keeps the copy honest:
 * a changed default fails here until the table says the same.
 */
function asPlan(
  entitlements: ReturnType<typeof accountEntitlements>
): Omit<PlanAllowances, 'privateAi'> {
  return {
    projectLimit: entitlements.projectLimit,
    storageLimitBytes: entitlements.storageLimitBytes,
    aiMonthlyCredits: entitlements.ai.monthlyCredits!,
    aiConcurrencyLimit: entitlements.ai.concurrencyLimit
  };
}

const withoutPrivacy = ({ privateAi: _privateAi, ...plan }: PlanAllowances) =>
  plan;

describe('About › Plans allowances', () => {
  it('match the server defaults for Free and Premium', () => {
    expect(withoutPrivacy(FREE_PLAN)).toEqual(asPlan(accountEntitlements({})));
    const member = 'member@example.com';
    expect(withoutPrivacy(PREMIUM_PLAN)).toEqual(
      asPlan(accountEntitlements({ PREMIUM_USER_EMAILS: member }, member))
    );
  });

  it('claim private AI for both plans only where both official channels route it', () => {
    // The zero-data-retention route is configuration, not a tier default:
    // the table may say Yes only while beta and stable set it, and it
    // serves every tier.
    for (const config of ['wrangler.jsonc', 'wrangler.stable.jsonc']) {
      const text = readFileSync(
        new URL(`../${config}`, import.meta.url),
        'utf8'
      );
      expect(text, config).toMatch(/^ {4}"AI_ZDR_MODEL": "[^"]+",$/m);
      expect(text, config).toMatch(/^ {4}"AI_ZDR_PROVIDER_ORDER": "[^"]+",$/m);
      expect(text, config).toMatch(/^ {4}"AI_ZDR_FALLBACK_MODEL": "[^"]+",$/m);
      expect(text, config).toMatch(
        /^ {4}"AI_ZDR_FALLBACK_PROVIDER_ORDER": "[^"]+",$/m
      );
      // No free route that may train is left for Free to fall back to.
      expect(text, config).not.toMatch(/"AI_DEPLOYMENT_FREE_ENABLED"/);
      expect(text, config).not.toMatch(/"AI_ENCRYPTED_FREE_TRAINING_ENABLED"/);
    }
    expect(FREE_PLAN.privateAi).toBe(true);
    expect(PREMIUM_PLAN.privateAi).toBe(true);
  });

  it('says the built-in assistant is private on both plans, and never that it trains', () => {
    expect(PLANS_PRIVATE_AI_NOTE).toMatch(/On both plans/);
    expect(PLANS_PRIVATE_AI_NOTE).toMatch(/zero-data-retention/);
    expect(PLANS_PRIVATE_AI_NOTE).toMatch(/OpenRouter passes each request/);
    expect(PLANS_PRIVATE_AI_NOTE).not.toMatch(/may (keep|use|train)/i);
  });

  it('word each allowance for the table', () => {
    const rows = Object.fromEntries(
      planRows().map((row) => [row.label, [row.free, row.premium]])
    );
    expect(rows['Account storage']).toEqual(['100 MB', '1 GB']);
    expect(rows['AI credits per month']).toEqual(['25', '250']);
    expect(rows['Private AI (zero data retention)']).toEqual(['Yes', 'Yes']);
    expect(rows['Assistant requests at once']).toEqual(['2', '8']);
    expect(rows['Hosted assistant requests']).toBeUndefined();
  });
});
