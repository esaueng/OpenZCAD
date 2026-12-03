import { describe, expect, it } from 'vitest';
import { toHex } from '@openzcad/crypto';
import { commitPreparation } from '../apps/web/src/lib/e2ee/pagePqSwitch';
import type { PreparedPqSwitch } from '../apps/web/src/lib/e2ee/pqSwitchPrepare';

const bytes = (value: number) => new Uint8Array(32).fill(value);

const prepared = (
  projects: PreparedPqSwitch['projects']
): PreparedPqSwitch => ({
  version: 1,
  userId: 'user-1',
  generation: 2,
  preparedAt: 10,
  recovery: { verified: true, targetId: 'rk-1' },
  preSwitchKey: { generation: 2, keySequence: 5, commitment: bytes(1) },
  deviceListHead: {
    identityKeyHash: bytes(2),
    sequence: 7,
    entryHash: bytes(3)
  },
  contactsHead: null,
  projects,
  ready: !projects.some((p) => p.outcome === 'gap')
});

describe('the page’s handoff from the prepare phase to the commit phase', () => {
  it('names the same head, key and coverage the preparation read', () => {
    expect(
      commitPreparation(
        prepared([
          {
            projectId: 'p-1',
            outcome: 'covered',
            firstKeyEpoch: 0,
            caughtUpKeyEpoch: 1
          }
        ])
      )
    ).toEqual({
      userId: 'user-1',
      generation: 2,
      recoveryVerified: true,
      deviceListHead: { sequence: 7, entryHash: toHex(bytes(3)) },
      accountKey: { keySequence: 5, commitment: toHex(bytes(1)) },
      projects: [{ projectId: 'p-1', outcome: 'covered' }]
    });
  });

  it('never hands over a preparation with a gap', () => {
    expect(() =>
      commitPreparation(
        prepared([
          {
            projectId: 'p-1',
            outcome: 'gap',
            reason: 'upload-failed',
            missingKeyEpochs: [1],
            detail: 'Refused.',
            firstKeyEpoch: 0,
            caughtUpKeyEpoch: 1
          }
        ])
      )
    ).toThrow();
  });
});
