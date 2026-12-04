import { describe, expect, it, vi } from 'vitest';
import {
  accountKeyCommitment,
  fromBase64Url,
  INVITATION_TOMBSTONES_RECORD,
  readSealedRecordHeader,
  sealRecord,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import type { E2eeInvitationTombstonesSnapshot } from '@openzcad/shared';
import {
  InvitationTombstonesUnavailable,
  sealedInvitationTombstones
} from './invitationTombstones';
import { memoryInvitationStore } from './invitationStore';

/**
 * #2618: a cancelled-invitations record sealed under a replaced account key
 * is used only when it is the one this device already accepted (its pin),
 * and is then resealed under the current key. Newer content under a
 * replaced key (a removed device's, or a K₁ recovered from a Seal 1 copy)
 * is refused.
 */
const USER = 'user_alice';
const CURRENT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const REPLACED = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);

async function sealedBook(
  key: Uint8Array,
  sequence: number,
  invitations: Record<string, number>
): Promise<string> {
  return toBase64Url(
    await sealRecord(
      INVITATION_TOMBSTONES_RECORD,
      key,
      USER,
      sequence,
      new TextEncoder().encode(JSON.stringify({ version: 1, invitations }))
    )
  );
}

function memoryApi(stored: E2eeInvitationTombstonesSnapshot) {
  const api = {
    stored,
    saves: 0,
    tombstones: async () => ({ ...api.stored }),
    async saveTombstones(request: {
      expectedRevision: number;
      record: string;
    }) {
      const { sequence } = readSealedRecordHeader(
        INVITATION_TOMBSTONES_RECORD,
        fromBase64Url(request.record)
      );
      api.saves += 1;
      api.stored = {
        revision: request.expectedRevision + 1,
        sequence,
        record: request.record,
        updatedAt: null
      };
      return { ...api.stored };
    }
  };
  return api;
}

function deps(
  api: ReturnType<typeof memoryApi>,
  pin: number,
  extra: { previousKey?: Uint8Array } = {}
) {
  let pinned = pin;
  const keyFor = vi.fn(async (commitment: Uint8Array) => {
    const hex = toHex(commitment);
    if (hex === toHex(await accountKeyCommitment(CURRENT)))
      return CURRENT.slice();
    if (hex === toHex(await accountKeyCommitment(REPLACED)))
      return REPLACED.slice();
    return null;
  });
  return {
    keyFor,
    pin: () => pinned,
    tombstones: sealedInvitationTombstones({
      userId: USER,
      api,
      local: memoryInvitationStore(),
      pins: {
        read: () => pinned,
        write: (sequence: number) => {
          pinned = Math.max(pinned, sequence);
        }
      },
      currentKey: () => CURRENT.slice(),
      keyFor,
      now: () => 1_000,
      ...extra
    })
  };
}

const sealedUnder = async (record: string | null) =>
  toHex(
    readSealedRecordHeader(INVITATION_TOMBSTONES_RECORD, fromBase64Url(record!))
      .commitment
  );

describe('cancelled invitations across an account-key rotation', () => {
  it('uses the record it accepted before the rotation and reseals it', async () => {
    const api = memoryApi({
      revision: 3,
      sequence: 4,
      record: await sealedBook(REPLACED, 4, { inv_before: 500 }),
      updatedAt: null
    });
    const device = deps(api, 4);
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_before']);
    expect(api.saves).toBe(1);
    expect(api.stored.sequence).toBe(5);
    expect(await sealedUnder(api.stored.record)).toBe(
      toHex(await accountKeyCommitment(CURRENT))
    );
    // Read again: under the current key now, nothing more to write.
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_before']);
    expect(api.saves).toBe(1);
  });

  it('refuses newer content sealed under a replaced key', async () => {
    for (const pin of [0, 4]) {
      const api = memoryApi({
        revision: 3,
        sequence: 5,
        record: await sealedBook(REPLACED, 5, { inv_forged: 900 }),
        updatedAt: null
      });
      const device = deps(api, pin);
      await expect(device.tombstones.cancelled()).rejects.toBeInstanceOf(
        InvitationTombstonesUnavailable
      );
      expect(device.keyFor).not.toHaveBeenCalled();
      expect(device.pin()).toBe(pin);
      expect(api.saves).toBe(0);
    }
  });

  it('opens under the key this page held until a rotation, at or above the pin', async () => {
    const api = memoryApi({
      revision: 1,
      sequence: 4,
      record: await sealedBook(REPLACED, 4, { inv_just_before: 700 }),
      updatedAt: null
    });
    const previousKey = REPLACED.slice();
    const device = deps(api, 2, { previousKey });
    expect([...(await device.tombstones.cancelled())]).toEqual([
      'inv_just_before'
    ]);
    expect(await sealedUnder(api.stored.record)).toBe(
      toHex(await accountKeyCommitment(CURRENT))
    );
    // The caller's copy is its own to wipe.
    expect(previousKey).toEqual(REPLACED);
  });
});
