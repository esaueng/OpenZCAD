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
  aiRequestLimit: number;
  aiWindowSeconds: number;
  aiConcurrencyLimit: number;
}

export const FREE_PLAN: PlanAllowances = {
  projectLimit: 100,
  storageLimitBytes: 100 * 1024 * 1024,
  aiRequestLimit: 6,
  aiWindowSeconds: 600,
  aiConcurrencyLimit: 2
};

export const PREMIUM_PLAN: PlanAllowances = {
  projectLimit: 10_000,
  storageLimitBytes: 1024 ** 3,
  aiRequestLimit: 600,
  aiWindowSeconds: 600,
  aiConcurrencyLimit: 8
};

export interface PlanRow {
  label: string;
  free: string;
  premium: string;
}

function windowLabel(seconds: number): string {
  return seconds % 60 === 0 ? `${seconds / 60} minutes` : `${seconds} seconds`;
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
      label: 'Hosted assistant requests',
      free: `${free.aiRequestLimit.toLocaleString()} per ${windowLabel(free.aiWindowSeconds)}`,
      premium: `${premium.aiRequestLimit.toLocaleString()} per ${windowLabel(premium.aiWindowSeconds)}`
    },
    {
      label: 'Assistant requests at once',
      free: free.aiConcurrencyLimit.toLocaleString(),
      premium: premium.aiConcurrencyLimit.toLocaleString()
    }
  ];
}
