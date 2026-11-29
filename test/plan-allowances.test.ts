import { describe, expect, it } from 'vitest';
import { accountEntitlements } from '@openzcad/cloudflare-adapters';
import {
  FREE_PLAN,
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
): PlanAllowances {
  return {
    projectLimit: entitlements.projectLimit,
    storageLimitBytes: entitlements.storageLimitBytes,
    aiRequestLimit: entitlements.ai.requestLimit,
    aiWindowSeconds: entitlements.ai.windowSeconds,
    aiConcurrencyLimit: entitlements.ai.concurrencyLimit
  };
}

describe('About › Plans allowances', () => {
  it('match the server defaults for Free and Premium', () => {
    expect(FREE_PLAN).toEqual(asPlan(accountEntitlements({})));
    const member = 'member@example.com';
    expect(PREMIUM_PLAN).toEqual(
      asPlan(accountEntitlements({ PREMIUM_USER_EMAILS: member }, member))
    );
  });

  it('word each allowance for the table', () => {
    const rows = Object.fromEntries(
      planRows().map((row) => [row.label, [row.free, row.premium]])
    );
    expect(rows['Account storage']).toEqual(['100 MB', '1 GB']);
    expect(rows['Hosted assistant requests']).toEqual([
      '6 per 10 minutes',
      '600 per 10 minutes'
    ]);
    expect(rows['Assistant requests at once']).toEqual(['2', '8']);
  });
});
