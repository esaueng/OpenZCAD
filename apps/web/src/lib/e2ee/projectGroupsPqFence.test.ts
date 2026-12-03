/**
 * ADR-024 stage (b): the epoch-wrap fence on the client. Once an account
 * has switched, no epoch key or rejoin PSK is wrapped under a key with a
 * Seal 1 copy, and epoch material is kept until a wrap upload succeeds
 * (open issue 2), across the Worker's retryable stale-key refusal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  fromBase64Url,
  unwrapKey,
  type VerifiedDeviceList
} from '@openzcad/crypto';
import type { E2eeProjectKeyWrap } from '@openzcad/shared';
import { E2eeApiError } from './e2eeApi';
import {
  allowKeySession,
  beginKeySessionTeardown,
  getKeySessionRevision
} from './keySession';
import {
  localStoragePqFloorMarkers,
  setPqFloorMarkersForTesting,
  type PqFloorMarkerStore
} from './pqFloorMarker';
import {
  ProjectGroupError,
  pendingEpochWrapEpochs,
  postOwnEpochKeys,
  requireEpochWrapKey,
  retryPendingEpochWraps,
  type AccountKeyRef,
  type ProjectGroupAccount,
  type ProjectGroupContext
} from './projectGroups';
import { forgetAllProjectKeys } from './unlockedProjectKeys';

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
  allowKeySession(getKeySessionRevision());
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

function listWith(floor: number | null) {
  return {
    userId: USER,
    devices: [{ deviceId: DEVICE }],
    revoked: [],
    ...(floor === null ? {} : { floor: { sequence: floor } })
  } as unknown as VerifiedDeviceList;
}

function account(
  floor: number | null,
  current: typeof K1,
  extra: Partial<ProjectGroupAccount> = {}
): ProjectGroupAccount {
  return {
    userId: USER,
    list: listWith(floor),
    generation: 1,
    currentAccountKey: async () => ref(current),
    openAccountKey: async () => {
      throw new Error('not used');
    },
    ...extra
  };
}

function context(
  groupAccount: ProjectGroupAccount,
  postKeys: (
    projectId: string,
    body: { deviceId: string; keyEpoch: number; wraps: E2eeProjectKeyWrap[] }
  ) => Promise<unknown>
): ProjectGroupContext {
  return {
    api: { postKeys } as unknown as ProjectGroupContext['api'],
    sessions: {} as ProjectGroupContext['sessions'],
    account: groupAccount,
    device: { userId: USER, deviceId: DEVICE } as ProjectGroupContext['device']
  };
}

const material = () => ({
  projectKey: key(0x51),
  rejoinPsk: { epoch: 7, secret: key(0x52) }
});

const stale = () =>
  new E2eeApiError(409, 'Stale account key.', 'E2EE_ACCOUNT_KEY_STALE');

async function opensUnder(wraps: E2eeProjectKeyWrap[], k: typeof K1) {
  const wrap = wraps.find((w) => w.purpose === 'project-key')!;
  expect(wrap.accountKeySequence).toBe(k.keySequence);
  return unwrapKey(key(k.fill), fromBase64Url(wrap.wrapped), {
    purpose: 'project-key',
    userId: USER,
    projectId: PROJECT,
    keyEpoch: 7
  });
}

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

describe('postOwnEpochKeys across the epoch-wrap fence', () => {
  it('reloads and wraps under K₂ when the view still holds K₁', async () => {
    const posted: E2eeProjectKeyWrap[][] = [];
    const ctx = context(
      account(5, K1, { reloadCurrentAccountKey: async () => ref(K2) }),
      async (_projectId, body) => {
        posted.push(body.wraps);
        return { ok: true };
      }
    );
    await postOwnEpochKeys(ctx, PROJECT, 7, material());
    expect(posted).toHaveLength(1);
    expect(await opensUnder(posted[0]!, K2)).toEqual(key(0x51));
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([]);
  });

  it('retries under K₂ after the Worker’s retryable stale refusal', async () => {
    const posted: E2eeProjectKeyWrap[][] = [];
    let refuse = 1;
    const ctx = context(
      account(null, K1, { reloadCurrentAccountKey: async () => ref(K2) }),
      async (_projectId, body) => {
        if (refuse-- > 0) throw stale();
        posted.push(body.wraps);
        return { ok: true };
      }
    );
    await postOwnEpochKeys(ctx, PROJECT, 7, material());
    expect(posted).toHaveLength(1);
    expect(await opensUnder(posted[0]!, K2)).toEqual(key(0x51));
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([]);
  });

  it('keeps the material when the refusal stands, and stores it later', async () => {
    // The Worker refuses K₁ (the fence) and, while this device is pending,
    // K₂ as well; once it has upgraded it takes the K₂ wrap.
    let pending = true;
    const posted: E2eeProjectKeyWrap[][] = [];
    const ctx = context(
      account(null, K1, { reloadCurrentAccountKey: async () => ref(K2) }),
      async (_projectId, body) => {
        const sequence = body.wraps[0]!.accountKeySequence;
        if (sequence < K2.keySequence) throw stale();
        if (pending) {
          throw new E2eeApiError(
            409,
            'Upgrade first.',
            'E2EE_PQ_UPGRADE_REQUIRED'
          );
        }
        posted.push(body.wraps);
        return { ok: true };
      }
    );
    const given = material();
    await expect(
      postOwnEpochKeys(ctx, PROJECT, 7, given)
    ).rejects.toBeInstanceOf(E2eeApiError);
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([7]);
    // The caller's own buffers may be zeroed; the kept copy survives.
    given.projectKey.fill(0);
    given.rejoinPsk.secret.fill(0);
    pending = false;
    expect(await retryPendingEpochWraps(ctx, PROJECT)).toEqual([
      { projectId: PROJECT, keyEpoch: 7 }
    ]);
    expect(await opensUnder(posted.at(-1)!, K2)).toEqual(key(0x51));
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([]);
  });

  it('does not keep material for a refusal that is not the fence', async () => {
    const ctx = context(account(null, K1), async () => {
      throw new E2eeApiError(500, 'Down.', 'E2EE_UNAVAILABLE');
    });
    await expect(
      postOwnEpochKeys(ctx, PROJECT, 7, material())
    ).rejects.toBeInstanceOf(E2eeApiError);
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([]);
  });

  it('drops kept material when the key session ends', async () => {
    const ctx = context(account(null, K1), async () => {
      throw stale();
    });
    await expect(
      postOwnEpochKeys(ctx, PROJECT, 7, material())
    ).rejects.toBeInstanceOf(E2eeApiError);
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([7]);
    beginKeySessionTeardown();
    expect(pendingEpochWrapEpochs(USER, PROJECT)).toEqual([]);
  });
});
