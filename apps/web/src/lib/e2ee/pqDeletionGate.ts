import type { PqAccountStatus } from './pqSwitch';

/** Why an account's pre-switch records must stay. */
export type PreSwitchDeletionBlocker =
  /** The account has not switched: they are its current records. */
  | 'not-switched'
  /** No recovery test has passed through a path that survives device loss. */
  | 'recovery-test'
  /** A credential is neither migrated nor retired (`pendingTargetIds`). */
  | 'credentials-pending';

export interface PreSwitchDeletion {
  readonly allowed: boolean;
  readonly blockers: readonly PreSwitchDeletionBlocker[];
  /** Credentials still pending: each keeps only its historical unlock. */
  readonly pendingTargetIds: readonly string[];
}

/**
 * Whether an account's pre-switch records (its Seal 1 records and other
 * pre-floor material) may be deleted (ADR-024, Per-credential migration:
 * "No pre-switch record is deleted until two conditions hold"): every
 * credential is migrated or explicitly retired by the user, and a recovery
 * test has opened K₂ and both identity halves through Seal 2 on a migrated
 * recovery key or a migrated passkey not bound to this device.
 *
 * Deletion itself is stage (d), not approved; anything that ever deletes
 * those records asks this first. `commitPqSwitch` appends the floor only
 * after such a recovery test, so for a switched account the caller passes
 * `recoveryTested: true` on that evidence. Reads only; no crypto.
 */
export function preSwitchDeletion(
  status: Pick<PqAccountStatus, 'switched' | 'credentials'>,
  evidence: { readonly recoveryTested: boolean }
): PreSwitchDeletion {
  const blockers: PreSwitchDeletionBlocker[] = [];
  if (!status.switched) blockers.push('not-switched');
  if (!evidence.recoveryTested) blockers.push('recovery-test');
  const pendingTargetIds = status.credentials
    .filter((credential) => credential.state === 'pending')
    .map((credential) => credential.targetId);
  if (pendingTargetIds.length > 0) blockers.push('credentials-pending');
  return { allowed: blockers.length === 0, blockers, pendingTargetIds };
}
