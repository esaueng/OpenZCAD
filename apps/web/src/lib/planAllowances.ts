import { formatBytes } from './formatBytes';

/**
 * The official deployment's default Free and Premium allowances, as the
 * About panel's Plans table states them. They are display copy of the
 * server's defaults in `packages/cloudflare-adapters/src/account-tiers.ts`
 * (docs/plans/account-tiers.md), which the client bundle must not import;
 * `test/plan-allowances.test.ts` fails when the two disagree. A deployment
 * may override them, and Settings › Account shows an account's effective
 * allowances.
 */
export interface PlanAllowances {
  projectLimit: number;
  storageLimitBytes: number;
  /** Assistant credits per calendar month (UTC). */
  aiMonthlyCredits: number;
  aiConcurrencyLimit: number;
  /**
   * The built-in assistant runs on a zero-data-retention route. Premium's
   * comes from the official deployments' `AI_PREMIUM_*` configuration, which
   * the test checks; it is not a tier default.
   */
  privateAi: boolean;
}

export const FREE_PLAN: PlanAllowances = {
  projectLimit: 100,
  storageLimitBytes: 100 * 1024 * 1024,
  aiMonthlyCredits: 25,
  aiConcurrencyLimit: 2,
  privateAi: false
};

export const PREMIUM_PLAN: PlanAllowances = {
  projectLimit: 10_000,
  storageLimitBytes: 1024 ** 3,
  aiMonthlyCredits: 250,
  aiConcurrencyLimit: 8,
  privateAi: true
};

export interface PlanRow {
  label: string;
  free: string;
  premium: string;
}

/** The table, worded: one row per allowance, Free beside Premium. */
export function planRows(
  free: PlanAllowances = FREE_PLAN,
  premium: PlanAllowances = PREMIUM_PLAN
): PlanRow[] {
  return [
    {
      label: 'Modeling and export on this device',
      free: 'Included',
      premium: 'Included'
    },
    {
      label: 'Cloud projects',
      free: free.projectLimit.toLocaleString(),
      premium: premium.projectLimit.toLocaleString()
    },
    {
      label: 'Account storage',
      free: formatBytes(free.storageLimitBytes),
      premium: formatBytes(premium.storageLimitBytes)
    },
    {
      label: 'AI credits per month',
      free: free.aiMonthlyCredits.toLocaleString(),
      premium: premium.aiMonthlyCredits.toLocaleString()
    },
    {
      label: 'Private AI (zero data retention)',
      free: free.privateAi ? 'Yes' : 'No',
      premium: premium.privateAi ? 'Yes' : 'No'
    },
    {
      label: 'Assistant requests at once',
      free: free.aiConcurrencyLimit.toLocaleString(),
      premium: premium.aiConcurrencyLimit.toLocaleString()
    }
  ];
}
