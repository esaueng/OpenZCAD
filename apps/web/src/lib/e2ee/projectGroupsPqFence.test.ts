/**
 * ADR-024 stage (b): the client half of the epoch-wrap fence. Once an
 * account has switched, this browser wraps no epoch key or rejoin PSK
 * under a key with a Seal 1 copy (K₁ or older) or under a historical key,
 * and refuses before anything is uploaded or cached; catch-up settles that
 * refusal like the Worker's (`settleEpochWraps`, the material stays in the
 * MLS session).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fromBase64Url,
  unwrapKey,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type { E2eeProjectKeyWrap } from '@openzcad/shared';
import {
  localStoragePqFloorMarkers,
  setPqFloorMarkersForTesting,
  type PqFloorMarkerStore
} from './pqFloorMarker';
import {
  ProjectGroupError,
  postOwnEpochKeys,
  requireEpochWrapKey,
  type AccountKeyRef,
  type ProjectGroupAccount,
  type ProjectGroupContext
} from './projectGroups';
import {
  forgetAllProjectKeys,
  unlockedProjectKey
} from './unlockedProjectKeys';

const USER = 'user_fence';
const PROJECT = 'proj_fence';
const DEVICE = 'dev_fence';
const HEX = 'ab'.repeat(32);

let markers: PqFloorMarkerStore;

beforeEach(() => {
  markers = localStoragePqFloorMarkers(null);
  setPqFloorMarkersForTesting(markers);
});

afterEach(() => {
  forgetAllProjectKeys();
  setPqFloorMarkersForTesting(null);
  vi.restoreAllMocks();
});

const key = (fill: number) => new Uint8Array(32).fill(fill);
const K1 = { generation: 1, keySequence: 3, fill: 0x11 };
const K2 = { generation: 1, keySequence: 5, fill: 0x22 };
const ref = (k: typeof K1): AccountKeyRef => ({
  key: key(k.fill),
  generation: k.generation,
  keySequence: k.keySequence
});

function account(
  floor: number | null,
  current: typeof K1,
  extra: Partial<ProjectGroupAccount> = {}
): ProjectGroupAccount {
  return {
    userId: USER,
    list: {
      userId: USER,
      devices: [{ deviceId: DEVICE }],
      revoked: [],
      ...(floor === null ? {} : { floor: { sequence: floor } })
    } as unknown as VerifiedDeviceList,
    generation: 1,
    currentAccountKey: async () => ref(current),
    openAccountKey: async () => {
      throw new Error('not used');
    },
    ...extra
  };
}

function context(groupAccount: ProjectGroupAccount) {
  const postKeys = vi.fn(
    async (
      _projectId: string,
      body: { deviceId: string; keyEpoch: number; wraps: E2eeProjectKeyWrap[] }
    ) => ({ wraps: body.wraps })
  );
  const ctx = {
    api: { postKeys } as unknown as ProjectGroupContext['api'],
    sessions: {} as ProjectGroupContext['sessions'],
    account: groupAccount,
    device: { userId: USER, deviceId: DEVICE } as ProjectGroupContext['device']
  } satisfies ProjectGroupContext;
  return { ctx, postKeys };
}

const material = () => ({
  projectKey: key(0x51),
  rejoinPsk: { epoch: 7, secret: key(0x52) }
});

describe('requireEpochWrapKey', () => {
  it('lets every key wrap before the switch', () => {
    expect(() => requireEpochWrapKey(account(null, K1), K1)).not.toThrow();
  });

  it('refuses a key with a Seal 1 copy after the floor', () => {
    expect(() => requireEpochWrapKey(account(5, K1), K1)).toThrow(
      ProjectGroupError
    );
    expect(() => requireEpochWrapKey(account(5, K2), K2)).not.toThrow();
    // An older identity generation's key, whatever its sequence.
    expect(() =>
      requireEpochWrapKey(
        { ...account(5, K2), generation: 2 },
        { generation: 1, keySequence: 9 }
      )
    ).toThrow(ProjectGroupError);
  });

  it('uses the marker for a stale pre-floor view of the list', () => {
    markers.save({
      userId: USER,
      floorSequence: 5,
      floorEntryHash: HEX,
      identityKeyHash: HEX,
      identityMlDsaKeyHash: HEX
    });
    expect(() => requireEpochWrapKey(account(null, K1), K1)).toThrow(
      expect.objectContaining({ code: 'account-key-stale' })
    );
  });

  it('never wraps under a historical account', () => {
    expect(() =>
      requireEpochWrapKey({ ...account(null, K1), historical: true }, K1)
    ).toThrow(expect.objectContaining({ code: 'account-key-stale' }));
  });
});

describe('postOwnEpochKeys at the floor', () => {
  it('refuses a stale view before uploading or caching anything', async () => {
    const { ctx, postKeys } = context(account(5, K1));
    await expect(
      postOwnEpochKeys(ctx, PROJECT, 7, material())
    ).rejects.toMatchObject({ code: 'account-key-stale' });
    expect(postKeys).not.toHaveBeenCalled();
    expect(unlockedProjectKey(USER, PROJECT, 7)).toBeUndefined();
  });

  it('wraps under K₂ and caches the key once the server holds it', async () => {
    const { ctx, postKeys } = context(account(5, K2));
    await postOwnEpochKeys(ctx, PROJECT, 7, material());
    const wraps = postKeys.mock.calls[0]![1].wraps;
    const wrap = wraps.find((w) => w.purpose === 'project-key')!;
    expect(wrap.accountKeySequence).toBe(K2.keySequence);
    expect(
      await unwrapKey(key(K2.fill), fromBase64Url(wrap.wrapped), {
        purpose: 'project-key',
        userId: USER,
        projectId: PROJECT,
        keyEpoch: 7
      })
    ).toEqual(key(0x51));
    expect(unlockedProjectKey(USER, PROJECT, 7)).toEqual(key(0x51));
  });
});
