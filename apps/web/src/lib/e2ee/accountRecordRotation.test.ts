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
  tombstoneDeps: [] as { previousKey?: Uint8Array | null }[],
  consents: vi.fn(async (..._args: unknown[]) => true),
  config: { enabled: true, projectsEnabled: true },
  /** This device's own evidence of cancelled invitations. */
  tombstonePin: 1
}));
vi.mock('../api', () => ({ carryOverAccountSettings: kinds.settings }));
vi.mock('./sealedShareLinkNames', () => ({
  carryOverPageShareLinkNames: kinds.names
}));
vi.mock('./invitationTombstones', () => ({
  sealedInvitationTombstones: (deps: { previousKey?: Uint8Array | null }) => {
    kinds.tombstoneDeps.push(deps);
    return { carryOver: kinds.tombstones };
  }
}));
vi.mock('./invitationStore', () => ({
  invitationStore: () => ({ cancelledHere: async () => [] })
}));
vi.mock('./invitationTombstonePins', () => ({
  localStorageTombstonePins: () => ({ read: () => kinds.tombstonePin })
}));
vi.mock('./e2eeApi', () => ({
  createE2eeApi: () => ({ config: async () => ({ ...kinds.config }) })
}));
vi.mock('./sealedSettings', () => ({ accountKeyByCommitment: vi.fn() }));
vi.mock('../desktopBridge', () => ({ desktopFetch: vi.fn() }));
vi.mock('./assistantConsent', () => ({
  assistantConsentContext: () => ({}),
  resealConsentsAfterRotation: kinds.consents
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
  kinds.consents
];

beforeEach(async () => {
  privateKey ??= (await generateEncryptionKeyPair(false)).privateKey;
  localStorage.clear();
  vi.resetModules();
  kinds.tombstoneDeps = [];
  kinds.config = { enabled: true, projectsEnabled: true };
  kinds.tombstonePin = 1;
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

  it('asks nothing of routes this account does not have, and still finishes', async () => {
    // Encrypted projects closed: link names, cancelled invitations and
    // consents do not exist, and their routes would answer 501.
    kinds.config = { enabled: true, projectsEnabled: false };
    const { rotation, keys } = await modules();
    const uninstall = rotation.installAccountRecordRotation();
    keys.rememberUnlockedAccount(USER, account(1, 'k1'));
    keys.rememberUnlockedAccount(USER, account(2, 'k2'));
    await vi.waitFor(() => expect(rotation.recordsCarriedTo(USER)).toBe('k2'));
    expect(kinds.settings).toHaveBeenCalledTimes(1);
    for (const kind of [kinds.names, kinds.tombstones, kinds.consents])
      expect(kind).not.toHaveBeenCalled();
    // Open, but this device never saw a cancelled-invitations record nor
    // cancelled one: nothing to vouch for or add, so no request.
    kinds.config = { enabled: true, projectsEnabled: true };
    kinds.tombstonePin = 0;
    expect(await rotation.carryOverAccountRecords(USER)).toBe(true);
    expect(kinds.names).toHaveBeenCalledTimes(1);
    expect(kinds.tombstones).not.toHaveBeenCalled();
    // A route that answers 501 anyway is nothing to carry, not a retry.
    kinds.names.mockRejectedValueOnce(
      Object.assign(new Error('closed'), { status: 501 })
    );
    expect(await rotation.carryOverAccountRecords(USER)).toBe(true);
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
