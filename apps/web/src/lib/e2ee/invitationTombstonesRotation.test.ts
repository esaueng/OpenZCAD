import { describe, expect, it, vi } from 'vitest';
import {
  accountKeyCommitment,
  fromBase64Url,
  INVITATION_TOMBSTONES_RECORD,
  openRecord,
  readSealedRecordHeader,
  sealRecord,
  toBase64Url,
  toHex
} from '@openzcad/crypto';
import type { E2eeInvitationTombstonesSnapshot } from '@openzcad/shared';
import { recordDigest } from './acceptedRecords';
import {
  InvitationTombstonesUnavailable,
  sealedInvitationTombstones
} from './invitationTombstones';
import { memoryInvitationStore } from './invitationStore';

/**
 * #2618: a cancelled-invitations record sealed under a replaced account key
 * is used only when it is exactly the record this device accepted (by
 * digest), and is then sealed again under the current key. Any other
 * record under a replaced key, whatever its sequence (a removed device's,
 * or one from a K₁ recovered from a Seal 1 copy), vouches for nothing:
 * this device answers from its own copy and its next write replaces it.
 */
const USER = 'user_alice';
const CURRENT = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
const REPLACED = Uint8Array.from({ length: 32 }, (_, i) => 0x80 + i);
const NEWER = Uint8Array.from({ length: 32 }, (_, i) => 0x40 + i);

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

async function bookOf(record: string, key = CURRENT) {
  const { plaintext } = await openRecord(
    INVITATION_TOMBSTONES_RECORD,
    key,
    USER,
    fromBase64Url(record)
  );
  return (
    JSON.parse(new TextDecoder().decode(plaintext)) as {
      invitations: Record<string, number>;
    }
  ).invitations;
}

function memoryApi(stored: E2eeInvitationTombstonesSnapshot) {
  const api = {
    stored,
    saves: 0,
    failing: false,
    tombstones: async () => ({ ...api.stored }),
    async saveTombstones(request: {
      expectedRevision: number;
      record: string;
    }) {
      if (api.failing) throw new Error('offline');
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
  options: {
    pin?: number;
    accepted?: string | null;
    previousKey?: Uint8Array;
    local?: Record<string, number>;
    /** The page's current account key; CURRENT unless given. */
    current?: () => Uint8Array;
    /**
     * Which key is current, read at once (`keyEpoch`); unless given, the
     * current key's bytes, read synchronously.
     */
    epoch?: () => string;
    /** Runs inside the awaited key lookup, before it answers. */
    duringLookup?: () => void;
    /** The history also holds NEWER (this page caught up with it). */
    knowsNewer?: () => boolean;
    /** Told of every pin and digest write. */
    onAccept?: () => void;
    /** Runs as this device's own copy is read. */
    duringLocal?: () => void;
  } = {}
) {
  let pinned = options.pin ?? 0;
  let accepted = options.accepted ?? null;
  const keyFor = vi.fn(async (commitment: Uint8Array) => {
    options.duringLookup?.();
    const hex = toHex(commitment);
    if (hex === toHex(await accountKeyCommitment(CURRENT)))
      return CURRENT.slice();
    if (hex === toHex(await accountKeyCommitment(REPLACED)))
      return REPLACED.slice();
    if (
      options.knowsNewer?.() &&
      hex === toHex(await accountKeyCommitment(NEWER))
    )
      return NEWER.slice();
    return null;
  });
  const currentKey = () => (options.current ? options.current() : CURRENT);
  const local = memoryInvitationStore();
  const seeded = Promise.all(
    Object.entries(options.local ?? {}).map(([invitationId, cancelledAt]) =>
      local.rememberCancelled(USER, { invitationId, cancelledAt })
    )
  );
  const tombstones = sealedInvitationTombstones({
    userId: USER,
    api,
    local: {
      rememberCancelled: (userId, entry) =>
        local.rememberCancelled(userId, entry),
      cancelledHere: (userId) => {
        options.duringLocal?.();
        return local.cancelledHere(userId);
      }
    },
    pins: {
      read: () => pinned,
      write: (sequence: number) => {
        options.onAccept?.();
        pinned = Math.max(pinned, sequence);
      }
    },
    accepted: {
      read: () => accepted,
      write: (digest: string) => {
        options.onAccept?.();
        accepted = digest;
      }
    },
    currentKey: () => currentKey().slice(),
    keyEpoch: options.epoch ?? (() => toHex(currentKey())),
    keyFor,
    now: () => 1_000,
    ...(options.previousKey ? { previousKey: options.previousKey } : {})
  });
  return {
    keyFor,
    pin: () => pinned,
    seeded,
    tombstones,
    accepted: () => accepted
  };
}

const sealedUnder = async (record: string | null) =>
  toHex(
    readSealedRecordHeader(INVITATION_TOMBSTONES_RECORD, fromBase64Url(record!))
      .commitment
  );

describe('cancelled invitations across an account-key rotation', () => {
  it('uses the record it accepted before the rotation and reseals it', async () => {
    const record = await sealedBook(REPLACED, 4, { inv_before: 500 });
    const api = memoryApi({
      revision: 3,
      sequence: 4,
      record,
      updatedAt: null
    });
    const device = deps(api, { pin: 4, accepted: await recordDigest(record) });
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_before']);
    expect(api.saves).toBe(1);
    expect(api.stored.sequence).toBe(5);
    expect(await sealedUnder(api.stored.record)).toBe(
      toHex(await accountKeyCommitment(CURRENT))
    );
    expect(device.accepted()).toBe(await recordDigest(api.stored.record!));
    // Read again: under the current key now, nothing more to write.
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_before']);
    expect(api.saves).toBe(1);
  });

  it('never takes a substituted record at the sequence it pinned (#2618 review)', async () => {
    // This device accepted record 5 under K₁. The server, with a removed
    // device, serves other content under K₁ at the same sequence: a
    // pending invitation passed off as cancelled.
    const accepted = await sealedBook(REPLACED, 5, { inv_real: 400 });
    const substituted = await sealedBook(REPLACED, 5, {
      inv_real: 400,
      inv_pending: 900
    });
    const api = memoryApi({
      revision: 3,
      sequence: 5,
      record: substituted,
      updatedAt: null
    });
    const device = deps(api, {
      pin: 5,
      accepted: await recordDigest(accepted),
      // This device's own copy holds what it accepted.
      local: { inv_real: 400 }
    });
    await device.seeded;
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_real']);
    // Nothing of it is kept here, or sealed under the current key.
    expect(api.saves).toBe(0);
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_real']);
  });

  it('answers from its own copy for newer content under a replaced key, and its next cancellation replaces it', async () => {
    for (const pin of [0, 4]) {
      const api = memoryApi({
        revision: 3,
        sequence: 5,
        record: await sealedBook(REPLACED, 5, { inv_forged: 900 }),
        updatedAt: null
      });
      const device = deps(api, { pin, local: { inv_mine: 300 } });
      await device.seeded;
      // Not stuck: renewal goes on with what this device itself accepted.
      expect([...(await device.tombstones.cancelled())]).toEqual(['inv_mine']);
      expect(device.pin()).toBe(pin);
      expect(api.saves).toBe(0);
      // A cancellation here replaces the record, past its sequence.
      await device.tombstones.cancel('inv_new');
      expect(api.stored.sequence).toBe(6);
      expect(Object.keys(await bookOf(api.stored.record!)).sort()).toEqual([
        'inv_mine',
        'inv_new'
      ]);
    }
  });

  it('opens under the key this page held until a rotation only the record it accepted', async () => {
    const accepted = await sealedBook(REPLACED, 4, { inv_accepted: 700 });
    const later = await sealedBook(REPLACED, 6, { inv_later: 800 });
    // The page's previous key opens the later record, but vouches for none
    // of it.
    const forgedApi = memoryApi({
      revision: 1,
      sequence: 6,
      record: later,
      updatedAt: null
    });
    const previousKey = REPLACED.slice();
    const device = deps(forgedApi, {
      pin: 4,
      accepted: await recordDigest(accepted),
      previousKey
    });
    expect([...(await device.tombstones.cancelled())]).toEqual([]);
    expect(forgedApi.saves).toBe(0);
    // The record it accepted opens under it and is carried over.
    const api = memoryApi({
      revision: 1,
      sequence: 4,
      record: accepted,
      updatedAt: null
    });
    const carrier = deps(api, {
      pin: 4,
      accepted: await recordDigest(accepted),
      previousKey
    });
    await carrier.tombstones.carryOver();
    expect(await bookOf(api.stored.record!)).toEqual({ inv_accepted: 700 });
    // The caller's copy is its own to wipe.
    expect(previousKey).toEqual(REPLACED);
  });

  it('carries over what it holds, leaves a record it cannot vouch for when it has nothing, and reports a failed write', async () => {
    // Nothing of its own: the unvouched record stays for a device that
    // accepted it.
    const unvouched = await sealedBook(REPLACED, 3, { inv_other: 100 });
    const idle = memoryApi({
      revision: 1,
      sequence: 3,
      record: unvouched,
      updatedAt: null
    });
    await deps(idle).tombstones.carryOver();
    expect(idle.saves).toBe(0);
    // Under the current key but lacking a cancellation this device holds:
    // added, so a device whose copy another overwrote puts it back.
    const current = memoryApi({
      revision: 1,
      sequence: 2,
      record: await sealedBook(CURRENT, 2, { inv_a: 100 }),
      updatedAt: null
    });
    const holder = deps(current, { pin: 2, local: { inv_b: 200 } });
    await holder.seeded;
    await holder.tombstones.carryOver();
    expect(await bookOf(current.stored.record!)).toEqual({
      inv_a: 100,
      inv_b: 200
    });
    // A write that fails is reported, so the carry-over runs again.
    const accepted = await sealedBook(REPLACED, 4, { inv_c: 100 });
    const offline = memoryApi({
      revision: 1,
      sequence: 4,
      record: accepted,
      updatedAt: null
    });
    offline.failing = true;
    await expect(
      deps(offline, {
        pin: 4,
        accepted: await recordDigest(accepted)
      }).tombstones.carryOver()
    ).rejects.toThrow('offline');
  });

  it('accepts before a rotation a record another device wrote, with nothing of its own (#2618 re-check)', async () => {
    // Device A cancelled an invitation under K₁. This device (B) never
    // opened the record and cancelled nothing: no pin, no digest, no local
    // copy. B is about to remove A, which replaces K₁.
    const record = await sealedBook(REPLACED, 3, { inv_by_a: 500 });
    const api = memoryApi({
      revision: 2,
      sequence: 3,
      record,
      updatedAt: null
    });
    let current = REPLACED;
    const device = deps(api, { current: () => current });
    // The read before the rotation commits: under the current K₁, the
    // account's own content.
    await device.tombstones.carryOver();
    expect(device.pin()).toBe(3);
    expect(device.accepted()).toBe(await recordDigest(record));
    expect(api.saves).toBe(0);
    // The rotation commits. A's cancellation stays cancelled here, and is
    // carried over under K₂, not read as superseded.
    current = CURRENT;
    expect([...(await device.tombstones.cancelled())]).toEqual(['inv_by_a']);
    expect(await sealedUnder(api.stored.record)).toBe(
      toHex(await accountKeyCommitment(CURRENT))
    );
    expect(await bookOf(api.stored.record!)).toEqual({ inv_by_a: 500 });
    // Without that read, the same device would have nothing to vouch for.
    const skipped = deps(
      memoryApi({ revision: 2, sequence: 3, record, updatedAt: null })
    );
    expect([...(await skipped.tombstones.cancelled())]).toEqual([]);
  });

  it('accepts nothing as current-key content when the key changed while it read (#2618 re-check)', async () => {
    // A removed device wrote this under K₁. The page took K₁ as current,
    // then the rotation committed during the awaited key lookup.
    const record = await sealedBook(REPLACED, 3, { inv_forged: 900 });
    for (const withEpoch of [true, false]) {
      const api = memoryApi({
        revision: 2,
        sequence: 3,
        record,
        updatedAt: null
      });
      let current = REPLACED;
      const device = deps(api, {
        current: () => current,
        ...(withEpoch
          ? { epoch: () => (current === REPLACED ? 'k1' : 'k2') }
          : {}),
        duringLookup: () => {
          current = CURRENT;
        }
      });
      await expect(device.tombstones.carryOver()).rejects.toBeInstanceOf(
        InvitationTombstonesUnavailable
      );
      // Not accepted, not kept here, not resealed under K₂.
      expect(device.pin()).toBe(0);
      expect(device.accepted()).toBeNull();
      expect(api.saves).toBe(0);
      // Read again under K₂: a record under the key it replaced that this
      // device never accepted vouches for nothing.
      expect([...(await device.tombstones.cancelled())]).toEqual([]);
      expect(api.saves).toBe(0);
    }
  });

  it('accepts nothing once the key it classified against is replaced, however late in the read (#2661 re-check)', async () => {
    // The production reader once checked by copying the current key and
    // hashing it again: K₂ could arrive during that last await, and the
    // record was accepted under K₁ with K₂ already current. Here K₂
    // arrives right after the read's second look at which key is current
    // (the old check's own copy), so it lands during an await.
    const record = await sealedBook(REPLACED, 3, { inv_a: 500 });
    for (const rotates of [false, true]) {
      const api = memoryApi({
        revision: 2,
        sequence: 3,
        record,
        updatedAt: null
      });
      let current = REPLACED;
      let looks = 0;
      const atAccept: Uint8Array[] = [];
      const look = () => {
        const key = current;
        if (rotates && ++looks === 2)
          queueMicrotask(() => {
            current = CURRENT;
          });
        return key;
      };
      const device = deps(api, {
        current: look,
        epoch: () => toHex(look()),
        onAccept: () => atAccept.push(current)
      });
      if (!rotates) {
        // No rotation: the record is accepted, pin and digest under K₁.
        await device.tombstones.carryOver();
        expect(device.pin()).toBe(3);
        expect(device.accepted()).toBe(await recordDigest(record));
        expect(atAccept).toEqual([REPLACED, REPLACED]);
        continue;
      }
      await expect(device.tombstones.carryOver()).rejects.toBeInstanceOf(
        InvitationTombstonesUnavailable
      );
      // Nothing written once K₂ was current, and nothing kept here.
      for (const key of atAccept) expect(key).toBe(REPLACED);
      expect(device.pin()).toBe(0);
      expect(device.accepted()).toBeNull();
    }
  });

  it('answers nothing when the key changes while it reads its own copy, record or none (#2661 re-check)', async () => {
    // The record (or no record) was read under K₁; the cache moves to K₂
    // while this device's own copy is read, and another device may have
    // sealed a cancellation under K₂ meanwhile. A renewal must not go on
    // with the K₁ answer.
    for (const stored of [
      null,
      await sealedBook(REPLACED, 3, { inv_a: 500 })
    ]) {
      const api = memoryApi({
        revision: stored ? 2 : 0,
        sequence: stored ? 3 : 0,
        record: stored,
        updatedAt: null
      });
      let current = REPLACED;
      const device = deps(api, {
        current: () => current,
        duringLocal: () => {
          current = CURRENT;
        }
      });
      await expect(device.tombstones.cancelled()).rejects.toBeInstanceOf(
        InvitationTombstonesUnavailable
      );
      // Unchanged keys: the same read answers.
      const steady = deps(api);
      expect([...(await steady.tombstones.cancelled())]).toEqual([]);
    }
  });

  it('answers nothing for a record it took as replaced once the key changed during the lookup (#2661 re-check)', async () => {
    // Another device rotated to K₂ and sealed a cancellation under it; this
    // device's copy lacks it, and its own revocation request failed, so
    // the Worker still lists the invitation as pending. A renewal here
    // classifies the record against K₁, still current in this page; the
    // cache moves to K₂ while the history lookup awaits, which then finds
    // K₂. The record is not superseded: it is the new key's own.
    const record = await sealedBook(NEWER, 4, { inv_cancelled: 500 });
    const api = memoryApi({
      revision: 2,
      sequence: 4,
      record,
      updatedAt: null
    });
    let current = REPLACED;
    const device = deps(api, {
      current: () => current,
      knowsNewer: () => current === NEWER,
      duringLookup: () => {
        current = NEWER;
      }
    });
    // Not an empty answer that renews it: the read fails closed.
    await expect(device.tombstones.cancelled()).rejects.toBeInstanceOf(
      InvitationTombstonesUnavailable
    );
    expect(device.pin()).toBe(0);
    expect(api.saves).toBe(0);
    // Read again under K₂: the cancellation is there.
    expect([...(await device.tombstones.cancelled())]).toEqual([
      'inv_cancelled'
    ]);
  });

  it('fails closed on a record under a key this device cannot reach', async () => {
    const api = memoryApi({
      revision: 1,
      sequence: 9,
      record: await sealedBook(NEWER, 9, { inv_x: 1 }),
      updatedAt: null
    });
    await expect(deps(api).tombstones.cancelled()).rejects.toBeInstanceOf(
      InvitationTombstonesUnavailable
    );
  });
});
