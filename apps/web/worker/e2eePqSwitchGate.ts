/**
 * The server half of the post-quantum switch's rollout gate (ADR-024 stage
 * b).
 *
 * `isE2eePqSwitchEnabled(env, email)` decides whether an account may
 * *start* the switch. Here that is the deployment-wide E2EE_PQ_SWITCH_ENABLED
 * flag (with the key routes open to the account) and nothing else: no
 * per-account canary list is read yet, so turning the flag on opens the
 * switch to every account the key routes serve. The Worker enforces it
 * here, not only in the UI: every write that would create an account's PQ
 * floor, or prepare one, calls `requirePqSwitchOpen` first.
 *
 * Closing the gate never reaches an account that already switched. The
 * switch is one way (Anti-downgrade): once the account has a PQ floor in any
 * identity generation, its version 4 appends, Seal 2 deliveries, credential
 * migrations, hybrid approvals, hybrid contacts records and version 4
 * replacement identities all keep working, because refusing them would
 * leave it no write path at all (its classical paths are refused after the
 * floor). So "off" means: no new floors and no new switch preparation.
 */
import { accountPastFloor } from './e2eePqAccountKeys';
import { RouteError } from './e2eeProjects';

/**
 * 403: a write that would start the switch, for an account the deployment
 * has not opened it to. Not retryable until the rollout reaches the account.
 */
export const PQ_SWITCH_CLOSED_CODE = 'E2EE_PQ_SWITCH_CLOSED';

/**
 * Refuses a write that would start (or prepare) the post-quantum switch
 * unless it is open to this account (`open`, from `isE2eePqSwitchEnabled`)
 * or the account has already switched. Call it before anything is stored,
 * on every route that accepts:
 *
 * - a version 4 device-list entry (`isPqEntryBytes`): a first setup, an
 *   append, or a replacement identity — the PQ floor itself, or a later
 *   version 4 entry of a switched account (which passes);
 * - a device's post-quantum key announcement, which only exists before the
 *   floor (the switch's preparation).
 *
 * Routes that serve a switched account only (Seal 2 deliveries, hybrid
 * approvals and contacts records) need no call: they already refuse an
 * account without a floor.
 */
export async function requirePqSwitchOpen(
  db: D1Database,
  userId: string,
  open: boolean
): Promise<void> {
  if (open) return;
  if (await accountPastFloor(db, userId)) return;
  throw new RouteError(
    403,
    PQ_SWITCH_CLOSED_CODE,
    'Post-quantum protection is not available for this account yet.'
  );
}
