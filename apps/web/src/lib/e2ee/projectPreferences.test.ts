import { describe, expect, it } from 'vitest';
import {
  encodeProjectPreferences,
  macProjectPreferences,
  toBase64Url
} from '@openzcad/crypto';
import {
  loadProjectPreference,
  memoryPreferencePins,
  type PreferencePinStore,
  type ProjectPreferenceApi
} from './projectPreferences';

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
  const load = async (
    accountKey: Uint8Array,
    preference: Awaited<ReturnType<typeof stored>>,
    older?: Uint8Array[]
  ) => {
    const tried: Uint8Array[] = [];
    const state = await loadProjectPreference({
      userId: USER,
      accountKey,
      api: {
        load: async () => ({ preference })
      } as unknown as ProjectPreferenceApi,
      pins: memoryPreferencePins(),
      ...(older
        ? {
            olderAccountKeys: async function* () {
              for (const key of older) {
                const copy = key.slice();
                tried.push(copy);
                yield copy;
              }
            }
          }
        : {})
    });
    return { state, tried };
  };

  it('verifies under the older key the history reaches, and zeroes it', async () => {
    const k1 = crypto.getRandomValues(new Uint8Array(32));
    const k2 = crypto.getRandomValues(new Uint8Array(32));
    const k3 = crypto.getRandomValues(new Uint8Array(32));
    const { state, tried } = await load(k3, await stored(k1, 4, true), [
      k2,
      k1
    ]);
    expect(state).toMatchObject({
      kind: 'verified',
      encryptNewProjects: true,
      sequence: 4
    });
    expect(tried).toHaveLength(2);
    for (const key of tried) expect(key.every((byte) => byte === 0)).toBe(true);
  });

  it('is still refused when no reachable key verifies it', async () => {
    const k1 = crypto.getRandomValues(new Uint8Array(32));
    const other = crypto.getRandomValues(new Uint8Array(32));
    const k2 = crypto.getRandomValues(new Uint8Array(32));
    const preference = await stored(k1, 4, true);
    expect((await load(k2, preference)).state).toMatchObject({
      kind: 'refused',
      reason: 'unverified'
    });
    expect((await load(k2, preference, [other])).state).toMatchObject({
      kind: 'refused',
      reason: 'unverified'
    });
  });
});
