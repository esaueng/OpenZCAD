import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  accountKeyCommitment,
  decodeProjectPreferences,
  encodeProjectPreferences,
  fromBase64Url,
  macProjectPreferences,
  toBase64Url
} from '@openzcad/crypto';
import {
  loadProjectPreference,
  memoryPreferencePins,
  PQ_PREFERENCE_KEY_STALE_CODE,
  resealProjectPreference,
  saveProjectPreference,
  type PreferencePinStore,
  type ProjectPreferenceApi
} from './projectPreferences';
import {
  localStoragePqFloorMarkers,
  setPqFloorMarkersForTesting
} from './pqFloorMarker';

// A certified device's signature over each sealed write (#2667 question 4);
// the Worker stub does not verify it.
vi.mock('./accountRecordSigning', () => ({
  AccountRecordSignerUnavailable: class extends Error {},
  signAccountRecordWrite: async () => ({
    statement: 'signed-statement',
    signature: 'signed-signature'
  }),
  signSealedSettingsWrite: async () => ({
    statement: 'signed-statement',
    signature: 'signed-signature'
  })
}));

const USER = 'user_1';

async function stored(
  accountKey: Uint8Array,
  sequence: number,
  encrypt: boolean
) {
  const record = encodeProjectPreferences({
    userId: USER,
    encryptNewProjects: encrypt,
    sequence
  });
  return {
    record: toBase64Url(record),
    recordMac: toBase64Url(await macProjectPreferences(accountKey, record)),
    encryptNewProjects: encrypt,
    sequence,
    updatedAt: '2026-10-25T00:00:00.000Z'
  };
}

describe('a preference record older than another tab’s pin (#869 review)', () => {
  it('is a rollback even when the pin moved after it was read', async () => {
    const accountKey = crypto.getRandomValues(new Uint8Array(32));
    const preference = await stored(accountKey, 3, false);
    const api = {
      load: async () => ({ preference })
    } as unknown as ProjectPreferenceApi;
    // This tab reads pin 2; another tab pins sequence 5 (opted in) before
    // this one's write lands.
    let pinned = 2;
    const pins: PreferencePinStore = {
      read: async () => pinned,
      write: async (_, sequence) => {
        pinned = Math.max(pinned, 5, sequence);
      },
      optedIn: async () => true,
      pinnedValue: async () => null
    };
    const state = await loadProjectPreference({
      userId: USER,
      accountKey,
      api,
      pins
    });
    expect(state).toMatchObject({
      kind: 'refused',
      reason: 'rollback',
      floor: 5
    });
  });

  it('verifies a record that is still the newest after its pin', async () => {
    const accountKey = crypto.getRandomValues(new Uint8Array(32));
    const preference = await stored(accountKey, 3, true);
    let pinned: number | null = 2;
    const state = await loadProjectPreference({
      userId: USER,
      accountKey,
      api: {
        load: async () => ({ preference })
      } as unknown as ProjectPreferenceApi,
      pins: {
        read: async () => pinned,
        write: async (_, sequence) => {
          pinned = Math.max(pinned ?? 0, sequence);
        },
        optedIn: async () => true,
        pinnedValue: async () => null
      }
    });
    expect(state).toEqual({
      kind: 'verified',
      encryptNewProjects: true,
      sequence: 3
    });
  });
});

describe('two preference records at one sequence (#869 review)', () => {
  it('refuses the one this device did not pin as a fork', async () => {
    const accountKey = crypto.getRandomValues(new Uint8Array(32));
    // This device pinned sequence 3 opting in; the account now serves an
    // authentic opt-out another tab wrote at the same sequence.
    const pins = memoryPreferencePins();
    await pins.write(USER, 3, true);
    const preference = await stored(accountKey, 3, false);
    const state = await loadProjectPreference({
      userId: USER,
      accountKey,
      api: {
        load: async () => ({ preference })
      } as unknown as ProjectPreferenceApi,
      pins
    });
    expect(state).toMatchObject({ kind: 'refused', reason: 'rollback' });
    expect(await pins.optedIn(USER)).toBe(true);
  });
});

describe('a preference record MAC’d before an account-key rotation', () => {
  type Stored = Awaited<ReturnType<typeof stored>>;

  /** A Worker that keeps the last record and refuses a lower sequence. */
  function server(initial: Stored) {
    let preference = initial;
    const saves: Stored[] = [];
    const api = {
      load: async () => ({ preference }),
      save: async (body: { record: string; recordMac: string }) => {
        const decoded = decodeProjectPreferences(fromBase64Url(body.record));
        if (decoded.sequence <= preference.sequence)
          throw new Error('sequence not above the stored one');
        preference = {
          ...body,
          encryptNewProjects: decoded.encryptNewProjects,
          sequence: decoded.sequence,
          updatedAt: '2026-12-03T00:00:00.000Z'
        };
        saves.push(preference);
        return { preference };
      }
    } as unknown as ProjectPreferenceApi;
    return { api, saves, current: () => preference };
  }

  const load = async (
    accountKey: Uint8Array,
    srv: ReturnType<typeof server>,
    older?: { key: Uint8Array; preFloor: boolean }[],
    pins: PreferencePinStore = memoryPreferencePins()
  ) => {
    const tried: Uint8Array[] = [];
    const state = await loadProjectPreference({
      userId: USER,
      accountKey,
      api: srv.api,
      pins,
      ...(older
        ? {
            olderAccountKeys: async function* () {
              for (const { key, preFloor } of older) {
                const copy = key.slice();
                tried.push(copy);
                yield { key: copy, preFloor };
              }
            }
          }
        : {})
    });
    return { state, tried };
  };

  const key = () => crypto.getRandomValues(new Uint8Array(32));

  it('verifies under the older key the history reaches, zeroes it, and MACs the record under the current key', async () => {
    const [k1, k2, k3] = [key(), key(), key()];
    const srv = server(await stored(k1, 4, false));
    const { state, tried } = await load(k3, srv, [
      { key: k2, preFloor: false },
      { key: k1, preFloor: false }
    ]);
    // A classical account's rotation (a device removal): "off" is trusted.
    expect(state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 5
    });
    expect(tried).toHaveLength(2);
    for (const k of tried) expect(k.every((byte) => byte === 0)).toBe(true);
    expect(srv.saves).toHaveLength(1);
    // Resealed: the current key alone verifies it from now on.
    expect((await load(k3, srv)).state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 5
    });
  });

  it('keeps the verified state when the reseal write fails, and retries on the next load', async () => {
    const [k1, k2] = [key(), key()];
    const srv = server(await stored(k1, 4, true));
    const failing = {
      ...srv,
      api: {
        ...srv.api,
        save: async () => {
          throw new Error('offline');
        }
      } as unknown as ProjectPreferenceApi
    };
    const older = [{ key: k1, preFloor: false }];
    expect((await load(k2, failing, older)).state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: true,
      sequence: 4
    });
    await load(k2, srv, older);
    expect(srv.saves).toHaveLength(1);
  });

  it('after the post-quantum floor, trusts a K₁-only record to say "on" only', async () => {
    const [k1, k2] = [key(), key()];
    const on = server(await stored(k1, 4, true));
    expect(
      (await load(k2, on, [{ key: k1, preFloor: true }])).state
    ).toMatchObject({ kind: 'verified', encryptNewProjects: true });
    expect(on.saves).toHaveLength(1);

    const off = server(await stored(k1, 4, false));
    const pins = memoryPreferencePins();
    const { state } = await load(k2, off, [{ key: k1, preFloor: true }], pins);
    expect(state).toMatchObject({
      kind: 'refused',
      reason: 'unverified',
      encryptByDefault: true,
      floor: 4
    });
    // Neither pinned nor carried over under K₂.
    expect(await pins.read(USER)).toBeNull();
    expect(off.saves).toHaveLength(0);
  });

  it('is still refused when no reachable key verifies it', async () => {
    const [k1, other, k2] = [key(), key(), key()];
    const srv = server(await stored(k1, 4, true));
    expect((await load(k2, srv)).state).toMatchObject({
      kind: 'refused',
      reason: 'unverified'
    });
    expect(
      (await load(k2, srv, [{ key: other, preFloor: false }])).state
    ).toMatchObject({ kind: 'refused', reason: 'unverified' });
    expect(srv.saves).toHaveLength(0);
  });

  it('carries the record over to K₂ at the switch, "off" included', async () => {
    const [k1, k2] = [key(), key()];
    const srv = server(await stored(k1, 4, false));
    const state = await resealProjectPreference(
      {
        userId: USER,
        accountKey: k2,
        api: srv.api,
        pins: memoryPreferencePins()
      },
      k1
    );
    expect(state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 5
    });
    expect((await load(k2, srv)).state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false
    });
  });
});

describe('after the floor, a record names the key it is MAC’d under (#2618)', () => {
  type Stored = Awaited<ReturnType<typeof stored>>;
  const K2 = { generation: 1, keySequence: 5 };
  const key = () => crypto.getRandomValues(new Uint8Array(32));

  afterEach(() => setPqFloorMarkersForTesting(null));

  function switched() {
    const markers = localStoragePqFloorMarkers(null);
    markers.save({
      userId: USER,
      floorSequence: 5,
      floorEntryHash: 'ab'.repeat(32),
      identityKeyHash: 'ab'.repeat(32),
      identityMlDsaKeyHash: 'ab'.repeat(32)
    });
    setPqFloorMarkersForTesting(markers);
  }

  function server(initial: Stored | null) {
    let preference = initial;
    const saves: ReturnType<typeof decodeProjectPreferences>[] = [];
    const api = {
      load: async () => ({ preference }),
      save: async (body: { record: string; recordMac: string }) => {
        const decoded = decodeProjectPreferences(fromBase64Url(body.record));
        saves.push(decoded);
        preference = {
          ...body,
          encryptNewProjects: decoded.encryptNewProjects,
          sequence: decoded.sequence,
          updatedAt: '2026-12-03T00:00:00.000Z'
        };
        return { preference };
      }
    } as unknown as ProjectPreferenceApi;
    return { api, saves };
  }

  it('carries the record over to K₂ at the switch, naming K₂', async () => {
    switched();
    const [k1, k2] = [key(), key()];
    const srv = server(await stored(k1, 4, false));
    const state = await resealProjectPreference(
      {
        userId: USER,
        accountKey: k2,
        accountKeyId: async () => K2,
        api: srv.api,
        pins: memoryPreferencePins()
      },
      k1
    );
    expect(srv.saves).toEqual([
      {
        userId: USER,
        encryptNewProjects: false,
        sequence: 5,
        accountKey: K2
      }
    ]);
    expect(state).toEqual({
      kind: 'verified',
      encryptNewProjects: false,
      sequence: 5,
      accountKey: K2
    });
  });

  it('refuses to write from a page whose key is not the current one', async () => {
    // A tab still holding K₁ after another tab's switch: nothing is sent.
    switched();
    const srv = server(null);
    await expect(
      saveProjectPreference(
        {
          userId: USER,
          accountKey: key(),
          accountKeyId: async () => null,
          api: srv.api,
          pins: memoryPreferencePins()
        },
        false,
        0
      )
    ).rejects.toMatchObject({ code: PQ_PREFERENCE_KEY_STALE_CODE });
    expect(srv.saves).toEqual([]);
  });

  it('MACs a version 1 record found after the floor again, naming the key', async () => {
    switched();
    const k2 = key();
    const srv = server(await stored(k2, 4, false));
    const state = await loadProjectPreference({
      userId: USER,
      accountKey: k2,
      accountKeyId: async () => K2,
      api: srv.api,
      pins: memoryPreferencePins()
    });
    expect(srv.saves).toHaveLength(1);
    expect(srv.saves[0]?.accountKey).toEqual(K2);
    expect(state).toMatchObject({ kind: 'verified', accountKey: K2 });
    expect(state).not.toHaveProperty('olderKey');
  });

  it('says when only an older key verified it and the reseal failed', async () => {
    switched();
    const [k2, k3] = [key(), key()];
    const failing = {
      load: async () => ({ preference: await stored(k2, 4, false) }),
      save: async () => {
        throw new Error('offline');
      }
    } as unknown as ProjectPreferenceApi;
    const state = await loadProjectPreference({
      userId: USER,
      accountKey: k3,
      accountKeyId: async () => ({ generation: 1, keySequence: 7 }),
      api: failing,
      pins: memoryPreferencePins(),
      olderAccountKeys: async function* () {
        yield { key: k2.slice(), preFloor: false };
      }
    });
    expect(state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: false,
      olderKey: true
    });
  });

  it('signs each write for the account key that MACs it (review of #2701)', async () => {
    const srv = server(null);
    const accountKey = key();
    const signWrite = vi.fn(async () => ({
      statement: 'signed-statement',
      signature: 'signed-signature'
    }));
    await saveProjectPreference(
      {
        userId: USER,
        accountKey,
        api: srv.api,
        pins: memoryPreferencePins(),
        signWrite
      },
      true,
      0
    );
    // The Worker stores it only while its newest list names that key, so
    // a write signed before a rotation cannot land after it.
    expect(signWrite).toHaveBeenCalledOnce();
    const [write] = signWrite.mock.calls[0] as unknown as [
      { record: string; accountKeyCommitment: Uint8Array }
    ];
    expect(write.record).toBe('project-preferences');
    expect([...write.accountKeyCommitment]).toEqual([
      ...(await accountKeyCommitment(accountKey))
    ]);
  });

  it('keeps a classical account’s records version 1', async () => {
    const srv = server(null);
    await saveProjectPreference(
      {
        userId: USER,
        accountKey: key(),
        api: srv.api,
        pins: memoryPreferencePins()
      },
      false,
      0
    );
    expect(srv.saves).toEqual([
      { userId: USER, encryptNewProjects: false, sequence: 1 }
    ]);
  });
});
