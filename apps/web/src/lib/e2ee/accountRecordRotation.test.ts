import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateEncryptionKeyPair } from '@openzcad/crypto';

/**
 * #2618 review: the carry-over of account records to a new account key is
 * durable. A page that closes between the rotation and the carry-over, or
 * a carry-over that fails part way, is finished on a later unlock; and a
 * page about to rotate reads the records first.
 */
const kinds = vi.hoisted(() => ({
  settings: vi.fn(async (..._args: unknown[]) => undefined),
  names: vi.fn(async (..._args: unknown[]) => undefined),
  tombstones: vi.fn(async () => undefined),
  tombstoneDeps: [] as {
    previousKey?: Uint8Array | null;
    currentKey(): Uint8Array | null;
    keyEpoch?(): string | null;
    api?: { tombstones(): Promise<unknown> };
  }[],
  consents: vi.fn(async (..._args: unknown[]) => true),
  agentConsents: vi.fn(async (..._args: unknown[]) => true),
  config: ((): {
    enabled: boolean;
    projectsEnabled: boolean;
    invitationTombstones?: boolean;
  } => ({ enabled: true, projectsEnabled: true }))(),
  configFails: false,
  /** When set, the config read waits on it. */
  configGate: null as Promise<void> | null
}));
vi.mock('../api', () => ({ carryOverAccountSettings: kinds.settings }));
vi.mock('./sealedShareLinkNames', () => ({
  carryOverPageShareLinkNames: kinds.names
}));
vi.mock('./invitationTombstones', () => ({
  sealedInvitationTombstones: (deps: (typeof kinds.tombstoneDeps)[number]) => {
    kinds.tombstoneDeps.push(deps);
    return { carryOver: kinds.tombstones };
  }
}));
vi.mock('./invitationStore', () => ({
  invitationStore: () => ({ cancelledHere: async () => [] })
}));
vi.mock('./e2eeApi', () => ({
  createE2eeApi: () => ({
    config: async () => {
      if (kinds.configGate) await kinds.configGate;
      if (kinds.configFails) throw new Error('offline');
      return { ...kinds.config };
    }
  })
}));
vi.mock('./sealedSettings', () => ({ accountKeyByCommitment: vi.fn() }));
vi.mock('../desktopBridge', () => ({ desktopFetch: vi.fn() }));
vi.mock('./assistantConsent', () => ({
  assistantConsentContext: () => ({}),
  liveAgentConsentContext: () => ({ kind: 'live-agent' }),
  // The assistant's and the live agent's records, each carried on its own.
  resealConsentsAfterRotation: (ctx: { kind?: string }, ...rest: unknown[]) =>
    ctx.kind === 'live-agent'
      ? kinds.agentConsents(ctx, ...rest)
      : kinds.consents(ctx, ...rest)
}));

const USER = 'user_rotation';
let privateKey: CryptoKey;

async function modules() {
  const rotation = await import('./accountRecordRotation');
  const keys = await import('./unlockedKeys');
  return { rotation, keys };
}

const account = (fill: number, commitment: string) => ({
  generation: 1,
  commitment,
  accountKey: new Uint8Array(32).fill(fill),
  encryptionPrivateKey: privateKey
});

const allKinds = () => [
  kinds.settings,
  kinds.names,
  kinds.tombstones,
  kinds.consents,
  kinds.agentConsents
];

beforeEach(async () => {
  privateKey ??= (await generateEncryptionKeyPair(false)).privateKey;
  localStorage.clear();
  vi.resetModules();
  kinds.tombstoneDeps = [];
  kinds.config = { enabled: true, projectsEnabled: true };
  kinds.configFails = false;
  kinds.configGate = null;
  for (const kind of allKinds()) kind.mockClear();
});

afterEach(async () => {
  (await import('./unlockedKeys')).lockAccount(USER);
});

describe('carrying account records over to a new account key', () => {
  it('notes the first key without work, then carries over on a rotation in this page', async () => {
    const { rotation, keys } = await modules();
    const uninstall = rotation.installAccountRecordRotation();
    keys.rememberUnlockedAccount(USER, account(1, 'k1'));
    expect(rotation.recordsCarriedTo(USER)).toBe('k1');
    // The same key again: nothing to carry.
    keys.rememberUnlockedAccount(USER, account(1, 'k1'));
    // A removal replaces K₁ with K₂ in this page.
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await vi.waitFor(() => expect(rotation.recordsCarriedTo(USER)).toBe('k2'));
    for (const kind of allKinds()) expect(kind).toHaveBeenCalledTimes(1);
    // Each kind had K₁ to open the records it accepted; zeroed after.
    const previous = kinds.tombstoneDeps[0]!.previousKey!;
    expect(kinds.settings).toHaveBeenCalledWith(USER, previous);
    expect(previous.every((byte) => byte === 0)).toBe(true);
    uninstall();
  });

  it('carries the live agent’s consents apart from the assistant’s (L21 B5)', async () => {
    const { rotation } = await modules();
    kinds.agentConsents.mockResolvedValueOnce(false);
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    // The assistant's still went; only the agent's stay pending.
    expect(kinds.consents).toHaveBeenCalledTimes(1);
    expect(kinds.agentConsents).toHaveBeenCalledTimes(1);
    expect(await rotation.carryOverAccountRecords(USER)).toBe(true);
  });

  it('finishes on a later unlock what a closed page or a failure left undone', async () => {
    const { rotation, keys } = await modules();
    const uninstall = rotation.installAccountRecordRotation();
    keys.rememberUnlockedAccount(USER, account(1, 'k1'));
    // Another device rotated, or this page closed before carrying over:
    // the next unlock here is under K₂ with nothing replaced in the page.
    keys.lockAccount(USER);
    kinds.tombstones.mockRejectedValueOnce(new Error('offline'));
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await vi.waitFor(() => expect(kinds.consents).toHaveBeenCalledTimes(1));
    // One kind failed: not marked, and the others still ran.
    await Promise.resolve();
    expect(rotation.recordsCarriedTo(USER)).toBe('k1');
    expect(kinds.settings).toHaveBeenCalledWith(USER, null);
    // The next unlock tries again, through the history.
    keys.lockAccount(USER);
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await vi.waitFor(() => expect(rotation.recordsCarriedTo(USER)).toBe('k2'));
    expect(kinds.tombstones).toHaveBeenCalledTimes(2);
    // Done: later unlocks under K₂ carry nothing.
    keys.lockAccount(USER);
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await Promise.resolve();
    expect(kinds.settings).toHaveBeenCalledTimes(2);
    uninstall();
  });

  it('asks nothing of a route closed for now, and leaves it pending until it opens (#2618 re-check)', async () => {
    // Encrypted projects closed to this account for now: link names and
    // consents would answer 501. Rows may still be there, and the flag may
    // come back.
    kinds.config = { enabled: true, projectsEnabled: false };
    const { rotation, keys } = await modules();
    const uninstall = rotation.installAccountRecordRotation();
    keys.rememberUnlockedAccount(USER, account(1, 'k1'));
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await vi.waitFor(() => expect(kinds.settings).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(kinds.tombstones).toHaveBeenCalledTimes(1));
    expect(kinds.names).not.toHaveBeenCalled();
    expect(kinds.consents).not.toHaveBeenCalled();
    // Not done: the mark stays on the key the records were carried to.
    await Promise.resolve();
    expect(rotation.recordsCarriedTo(USER)).toBe('k1');
    // A route that answers 501 anyway is not done either: a link-name
    // route, or a cancelled-invitations write while sharing is closed.
    kinds.config = { enabled: true, projectsEnabled: true };
    kinds.names.mockRejectedValueOnce(
      Object.assign(new Error('closed'), { status: 501 })
    );
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    kinds.tombstones.mockRejectedValueOnce(
      Object.assign(new Error('closed'), { status: 501 })
    );
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    // Every route open: a later unlock under K₂ finishes and moves the mark.
    keys.lockAccount(USER);
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await vi.waitFor(() => expect(rotation.recordsCarriedTo(USER)).toBe('k2'));
    uninstall();
  });

  it('waits each kind only on the flag it needs, and takes a deployment without the route as done (#2618 re-check)', async () => {
    const { rotation } = await modules();
    // The config cannot be read: link names and consents wait; settings
    // and cancelled invitations, which need no flag, go ahead.
    kinds.configFails = true;
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    expect(kinds.settings).toHaveBeenCalledTimes(1);
    expect(kinds.tombstones).toHaveBeenCalledTimes(1);
    expect(kinds.names).not.toHaveBeenCalled();
    expect(kinds.consents).not.toHaveBeenCalled();
    // A Worker without the cancelled-invitations route (404) holds no
    // record: nothing to carry, so it does not repeat on every unlock.
    kinds.configFails = false;
    kinds.tombstones.mockRejectedValueOnce(
      Object.assign(new Error('not found'), { status: 404 })
    );
    expect(await rotation.carryOverAccountRecords(USER)).toBe(true);
    // Any other failure is tried again.
    kinds.tombstones.mockRejectedValueOnce(
      Object.assign(new Error('unavailable'), { status: 503 })
    );
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
  });

  it('takes a 404 as "no route" only when the deployment says it has none (#2661 re-check)', async () => {
    const { rotation } = await modules();
    const notFound = () =>
      kinds.tombstones.mockRejectedValueOnce(
        Object.assign(new Error('not found'), { status: 404 })
      );
    // This Worker serves the route (it answers a missing record with
    // `200 record: null`): a 404 from it is a failure, tried again.
    kinds.config = {
      enabled: true,
      projectsEnabled: true,
      invitationTombstones: true
    };
    notFound();
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    // Encrypted projects closed for now changes nothing about the route.
    kinds.config = {
      enabled: true,
      projectsEnabled: false,
      invitationTombstones: true
    };
    notFound();
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    // A Worker from before the config field, whose route answered the
    // read: a 404 on the write is a failure, not a missing route.
    kinds.config = { enabled: true, projectsEnabled: true };
    const { desktopFetch } = await import('../desktopBridge');
    vi.mocked(desktopFetch).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          revision: 1,
          sequence: 1,
          record: null,
          updatedAt: null
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    kinds.tombstones.mockImplementationOnce(async () => {
      await kinds.tombstoneDeps.at(-1)!.api!.tombstones();
      throw Object.assign(new Error('not found'), { status: 404 });
    });
    expect(await rotation.carryOverAccountRecords(USER)).toBe(false);
    // The same Worker without the route: no record to carry.
    notFound();
    expect(await rotation.carryOverAccountRecords(USER)).toBe(true);
  });

  it('reads cancelled invitations before a rotation while the config hangs (#2661 re-check)', async () => {
    // `/api/e2ee/config` hangs past the rotation's wait. Link names and
    // consents wait on it; the cancelled-invitations read, which needs no
    // flag, must not wait behind them, or the rotation commits first.
    vi.useFakeTimers();
    try {
      kinds.configGate = new Promise<void>(() => undefined);
      const { rotation, keys } = await modules();
      const uninstall = rotation.installAccountRecordRotation();
      keys.rememberUnlockedAccount(USER, account(1, 'k1'));
      const before = keys.beforeAccountKeyRotation(USER);
      await vi.advanceTimersByTimeAsync(keys.BEFORE_ROTATION_MS);
      await before;
      expect(kinds.tombstones).toHaveBeenCalledTimes(1);
      expect(kinds.tombstoneDeps[0]!.keyEpoch!()).toBe('k1');
      expect(kinds.settings).toHaveBeenCalledTimes(1);
      expect(kinds.names).not.toHaveBeenCalled();
      expect(kinds.consents).not.toHaveBeenCalled();
      uninstall();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads cancelled invitations before a rotation whatever this device holds of them, and only under the key it replaces (#2618 re-check)', async () => {
    // This device cancelled nothing and never opened the record: another
    // device's cancellation is still the account's, and is read under the
    // key about to be replaced, so it is not lost to "superseded" after.
    const { rotation, keys } = await modules();
    const uninstall = rotation.installAccountRecordRotation();
    keys.rememberUnlockedAccount(USER, account(1, 'k1'));
    let during: { key: Uint8Array | null; epoch: string | null } | null = null;
    kinds.tombstones.mockImplementationOnce(async () => {
      const deps = kinds.tombstoneDeps.at(-1)!;
      expect(deps.keyEpoch!()).toBe('k1');
      expect(deps.currentKey()).toEqual(new Uint8Array(32).fill(1));
      // The rotation's wait ran out and it committed while this read
      // awaited: K₁ is no longer the key it was asked to read under.
      keys.rememberUnlockedAccount(USER, account(2, 'k2'));
      during = { key: deps.currentKey(), epoch: deps.keyEpoch!() };
    });
    await keys.beforeAccountKeyRotation(USER);
    expect(kinds.tombstones).toHaveBeenCalledTimes(1);
    // Nothing reads as current-key content any more: the reader (see
    // invitationTombstonesRotation.test.ts) accepts nothing.
    expect(during).toEqual({ key: null, epoch: null });
    uninstall();
  });

  it('reads the records before a rotation commits', async () => {
    const { rotation, keys } = await modules();
    const uninstall = rotation.installAccountRecordRotation();
    await keys.beforeAccountKeyRotation(USER);
    for (const kind of allKinds()) expect(kind).toHaveBeenCalledTimes(1);
    expect(kinds.settings).toHaveBeenCalledWith(USER, undefined);
    uninstall();
    // Uninstalled: a rotation waits on nothing.
    await keys.beforeAccountKeyRotation(USER);
    expect(kinds.settings).toHaveBeenCalledTimes(1);
  });
});
