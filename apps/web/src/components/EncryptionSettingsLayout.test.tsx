import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateRecoveryKey } from '@openzcad/crypto';
import type { AccountView, EncryptionState } from '../lib/e2ee/accountKeys';
import type * as KeysModule from '../lib/e2ee/accountKeys';

/**
 * Settings › Encryption after the L11 plan of 2026-11-25 (§6): a status
 * line without Refresh, action cards only when something needs doing, one
 * Unlock group, devices with a one-rotation clean-up, People, and Refresh
 * folded under Advanced. The panels with their own tests are stubs here.
 */

const load = vi.hoisted(() => vi.fn());
const removeDevices = vi.hoisted(() =>
  vi.fn<(...args: unknown[]) => Promise<unknown>>()
);
vi.mock('../lib/e2ee/accountKeys', async (original) => ({
  ...(await original<typeof KeysModule>()),
  loadEncryption: load,
  removeDevices
}));
vi.mock('../lib/e2ee/projectRemovalStep', () => ({
  projectRemovalStep: () => ({ prepare: async () => undefined })
}));
vi.mock('./ProjectEncryptionPreference', () => ({
  ProjectEncryptionPreference: () => <div>Encrypt new projects stub</div>
}));
vi.mock('./ExistingProjectEncryption', () => ({
  ExistingProjectEncryption: () => null
}));
vi.mock('./EncryptedInvitations', () => ({
  EncryptedInvitations: () => null
}));
vi.mock('./EncryptedPinReset', () => ({ EncryptedPinRecovery: () => null }));
vi.mock('./AssistantAccessSettings', () => ({
  AssistantAccessSettings: ({ kind }: { kind?: string }) => (
    <div>
      {kind === 'live-agent'
        ? 'Local agent access stub'
        : 'Assistant access stub'}
    </div>
  )
}));
vi.mock('./StopProjectEncryption', () => ({
  StopProjectEncryption: () => null
}));
vi.mock('./EncryptedProjectRecovery', () => ({
  EncryptedProjectRecovery: () => null
}));
/** Whether the page was active when People made its first read. */
const activeForPeople = vi.hoisted(() => [] as (boolean | undefined)[]);
vi.mock('./EncryptionContacts', () => ({
  EncryptionContacts: ({ keys }: { keys: KeysModule.E2eeContext }) => {
    useEffect(() => {
      activeForPeople.push(keys.isCurrent?.());
    }, [keys]);
    return <div>People stub</div>;
  },
  OwnContactCode: () => <div>Your contact code stub</div>
}));
vi.mock('./encryption/ApprovalRequests', () => ({
  ApprovalRequests: ({ whenEmpty }: { whenEmpty?: unknown }) =>
    (whenEmpty as never) ?? null,
  PendingLinkNotice: () => null
}));

const { EncryptionSettings } = await import('./EncryptionSettings');
const { captureAccountKeyRead, lockAccount, rememberUnlockedAccount } =
  await import('../lib/e2ee/unlockedKeys');

afterEach(() => {
  vi.clearAllMocks();
  activeForPeople.length = 0;
  lockAccount('user_layout');
});

const DAY = 86_400_000;
const day = (daysAgo: number) =>
  new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10);

function readyAccount(): EncryptionState {
  const device = (deviceId: string, label: string, addedDaysAgo: number) => ({
    deviceId,
    label,
    addedAt: Date.now() - addedDaysAgo * DAY
  });
  const account = {
    userId: 'user_layout',
    generation: 1,
    createdAt: '2026-10-28T00:00:00.000Z',
    fingerprint: '1234',
    device: { deviceId: 'dev_self', label: 'Firefox on macOS' },
    deviceStatus: 'certified',
    unlocked: true,
    unlockError: null,
    approvedDevices: [],
    previous: [],
    wraps: [],
    list: {
      headHash: new Uint8Array(32),
      pin: {
        identityKeyHash: new Uint8Array(32),
        sequence: 1,
        entryHash: new Uint8Array(32)
      },
      unlockTargets: [{ kind: 'recovery-key', targetId: 'rk_1', addedAt: 1 }],
      devices: [
        device('dev_self', 'Firefox on macOS', 100),
        device('dev_phone', 'Safari on iOS', 100),
        device('dev_old1', 'Old Chrome', 200),
        device('dev_old2', 'Old Edge', 200)
      ]
    },
    lastUsed: {
      since: day(120),
      devices: [
        { deviceId: 'dev_self', day: day(0) },
        { deviceId: 'dev_phone', day: day(2) },
        { deviceId: 'dev_old1', day: day(45) },
        { deviceId: 'dev_old2', day: day(90) }
      ]
    }
  } as unknown as AccountView;
  return { kind: 'ready', account };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

describe('Settings › Encryption opened again', () => {
  /** Opens the section once with its keys unlocked, then leaves it. */
  async function openOnce() {
    rememberUnlockedAccount('user_layout', {
      generation: 1,
      commitment: '00',
      accountKey: new Uint8Array(32).fill(7),
      encryptionPrivateKey: {} as CryptoKey
    });
    load.mockResolvedValue(readyAccount());
    const view = render(<EncryptionSettings userId="user_layout" />);
    await screen.findByText('Encryption is on');
    view.unmount();
  }
  const withoutPhone = () => {
    const state = readyAccount() as Extract<EncryptionState, { kind: 'ready' }>;
    const { list } = state.account;
    return {
      kind: 'ready',
      account: {
        ...state.account,
        list: {
          ...list,
          devices: list.devices.filter((d) => d.deviceId !== 'dev_phone')
        }
      }
    } as EncryptionState;
  };

  it('draws the page at once with its buttons live, and still reads it again', async () => {
    await openOnce();
    const answer = deferred<EncryptionState>();
    load.mockReturnValue(answer.promise);
    render(<EncryptionSettings userId="user_layout" />);
    expect(screen.getByText('Encryption is on')).toBeTruthy();
    expect(screen.getByText('Safari on iOS')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add a device' })).toBeEnabled();
    expect(load).toHaveBeenCalledTimes(2);
    // Its cards are there from the start, and may read from the start.
    expect(activeForPeople).toEqual([true, true]);
    // What the read finds replaces what was drawn.
    await act(async () => answer.resolve(withoutPhone()));
    expect(screen.queryByText('Safari on iOS')).toBeNull();
  });

  it('draws nothing from memory once the keys were locked', async () => {
    await openOnce();
    lockAccount('user_layout');
    load.mockReturnValue(deferred<EncryptionState>().promise);
    render(<EncryptionSettings userId="user_layout" />);
    expect(screen.queryByText('Encryption is on')).toBeNull();
  });

  // An answer from before a change, checked against the device list the
  // change left, reads as a fork and locks the keys: the read must stop.
  it('cancels the read behind the page before any other work', async () => {
    await openOnce();
    const answer = deferred<EncryptionState>();
    load.mockReturnValueOnce(answer.promise);
    render(<EncryptionSettings userId="user_layout" />);
    const ctx = load.mock.calls.at(-1)![0] as KeysModule.E2eeContext;
    const reading = captureAccountKeyRead('user_layout', ctx.readScope);
    expect(reading()).toBe(true);
    load.mockResolvedValue(withoutPhone());
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Refresh', hidden: true })
      );
    });
    expect(reading()).toBe(false);
    expect(screen.queryByText('Safari on iOS')).toBeNull();
    await act(async () => answer.resolve(readyAccount()));
    expect(screen.queryByText('Safari on iOS')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add a device' })).toBeEnabled();
  });

  it('reads again when the work that cancelled it brought no newer state', async () => {
    await openOnce();
    load.mockReturnValueOnce(deferred<EncryptionState>().promise);
    render(<EncryptionSettings userId="user_layout" />);
    load.mockRejectedValueOnce(new TypeError('offline'));
    load.mockResolvedValue(withoutPhone());
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Refresh', hidden: true })
      );
    });
    expect(load).toHaveBeenCalledTimes(4);
    expect(screen.queryByText('Safari on iOS')).toBeNull();
  });

  // The dialog signs for the account it was opened with.
  it.each([
    ['is refused', { kind: 'fork', message: 'It went back.' }, false],
    ['is unchanged', null, true]
  ])(
    'when the account %s, answers for a dialog opened meanwhile',
    async (_, refused, stays) => {
      await openOnce();
      const answer = deferred<EncryptionState>();
      load.mockReturnValue(answer.promise);
      render(<EncryptionSettings userId="user_layout" />);
      fireEvent.click(
        screen.getByRole('button', { name: /Remove .*Safari on iOS/ })
      );
      expect(await screen.findByRole('dialog')).toBeTruthy();
      await act(async () =>
        answer.resolve((refused as EncryptionState | null) ?? readyAccount())
      );
      expect(screen.queryByRole('dialog') !== null).toBe(stays);
      expect(screen.queryByText('Device list did not verify') === null).toBe(
        stays
      );
    }
  );

  it('keeps an action’s failure on the page while it reads again', async () => {
    await openOnce();
    load.mockReturnValueOnce(deferred<EncryptionState>().promise);
    render(<EncryptionSettings userId="user_layout" />);
    load.mockRejectedValueOnce(new TypeError('offline'));
    load.mockResolvedValue(readyAccount());
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Refresh', hidden: true })
      );
    });
    expect(load).toHaveBeenCalledTimes(4);
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Encryption keys are unavailable'
    );
  });

  it('says when it could not be read again, with a retry', async () => {
    await openOnce();
    load.mockRejectedValueOnce(new TypeError('offline'));
    render(<EncryptionSettings userId="user_layout" />);
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Encryption keys are unavailable');
    load.mockResolvedValue(readyAccount());
    await act(async () => {
      fireEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Settings › Encryption layout', () => {
  it('keeps the page quiet: status without Refresh, Refresh under Advanced', async () => {
    load.mockResolvedValue(readyAccount());
    render(<EncryptionSettings userId="user_layout" />);
    expect(await screen.findByText('Encryption is on')).toBeTruthy();
    expect(screen.getByText('Unlocked')).toBeTruthy();
    const advanced = screen
      .getByText('Advanced encryption settings')
      .closest('details')!;
    const refresh = screen.getByRole('button', {
      name: 'Refresh',
      hidden: true
    });
    // The only Refresh is the folded one.
    expect(advanced.contains(refresh)).toBe(true);
    expect(advanced.open).toBe(false);
    expect(within(advanced).getByText('Assistant access stub')).toBeTruthy();
    expect(within(advanced).getByText('Local agent access stub')).toBeTruthy();
    expect(within(advanced).getByText('Your contact code stub')).toBeTruthy();
    // One Unlock group: passkeys and the recovery key.
    expect(screen.getByRole('heading', { name: 'Unlock' })).toBeTruthy();
    expect(screen.getByText('Recovery key')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add passkey' })).toBeTruthy();
    expect(screen.getByText('People stub')).toBeTruthy();
    // No permanent "Add a device" paragraph: a button opens the steps.
    expect(screen.queryByText(/choose Ask for approval/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Add a device' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a device' });
    expect(within(dialog).getByText(/Ask for approval/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await act(async () => {
      fireEvent.click(refresh);
    });
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it('removes every unused device with one authorization', async () => {
    const state = readyAccount();
    load.mockResolvedValue(state);
    removeDevices.mockResolvedValue(state);
    render(<EncryptionSettings userId="user_layout" />);
    const notice = (
      await screen.findByText('2 devices haven’t been used in 30 days.')
    ).parentElement!;
    fireEvent.click(
      within(notice).getByRole('button', { name: 'Remove them' })
    );
    const dialog = screen.getByRole('dialog', {
      name: 'Remove 2 unused devices'
    });
    expect(within(dialog).getByText(/Old Chrome, Old Edge\./)).toBeTruthy();
    const recovery = await generateRecoveryKey();
    fireEvent.change(within(dialog).getByLabelText('Recovery key'), {
      target: { value: recovery.formatted }
    });
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Remove devices' })
    );
    await waitFor(() => expect(removeDevices).toHaveBeenCalledOnce());
    const [, account, ids, authorization] = removeDevices.mock
      .calls[0] as unknown[];
    expect((account as AccountView).userId).toBe('user_layout');
    expect(ids).toEqual(['dev_old1', 'dev_old2']);
    expect(authorization).toBeInstanceOf(Uint8Array);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
