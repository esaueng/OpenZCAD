import { describe, expect, it } from 'vitest';
import { preSwitchDeletion } from '../apps/web/src/lib/e2ee/pqDeletionGate';
import type { PqAccountStatus } from '../apps/web/src/lib/e2ee/pqSwitch';

const credentials = (
  ...states: PqAccountStatus['credentials'][number]['state'][]
): PqAccountStatus['credentials'] =>
  states.map((state, index) => ({
    targetId: index === 0 ? 'rk' : `pk-${index}`,
    kind: index === 0 ? 'recovery-key' : 'passkey',
    state
  }));

describe('deleting pre-switch records (ADR-024, Per-credential migration)', () => {
  it('deletion stays blocked until every credential is migrated or retired and the recovery test succeeds', () => {
    expect(
      preSwitchDeletion(
        { switched: false, credentials: credentials('pending', 'pending') },
        { recoveryTested: false }
      )
    ).toEqual({
      allowed: false,
      blockers: ['not-switched', 'recovery-test', 'credentials-pending'],
      pendingTargetIds: ['rk', 'pk-1']
    });
    // Switched, but one passkey still has only its historical unlock.
    const pending = preSwitchDeletion(
      {
        switched: true,
        credentials: credentials('migrated', 'pending', 'migrated')
      },
      { recoveryTested: true }
    );
    expect(pending.allowed).toBe(false);
    expect(pending.blockers).toEqual(['credentials-pending']);
    expect(pending.pendingTargetIds).toEqual(['pk-1']);
    // Every credential migrated or retired, but no recovery test.
    expect(
      preSwitchDeletion(
        {
          switched: true,
          credentials: credentials('migrated', 'retired', 'migrated')
        },
        { recoveryTested: false }
      )
    ).toMatchObject({ allowed: false, blockers: ['recovery-test'] });
    // Both conditions hold.
    expect(
      preSwitchDeletion(
        {
          switched: true,
          credentials: credentials('migrated', 'retired', 'migrated')
        },
        { recoveryTested: true }
      )
    ).toEqual({ allowed: true, blockers: [], pendingTargetIds: [] });
  });
});
