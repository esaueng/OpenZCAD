import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountView,
  E2eeContext,
  EncryptionState
} from '../lib/e2ee/accountKeys';
import type * as KeysModule from '../lib/e2ee/accountKeys';

const advance = vi.hoisted(() => vi.fn());
const credentialOnly = vi.hoisted(() => vi.fn(() => false));
vi.mock('../lib/e2ee/accountKeys', async (original) => ({
  ...(await original<typeof KeysModule>()),
  advanceApprovalAsNewDevice: advance,
  unlockedByCredentialOnly: credentialOnly
}));
const { EncryptionFlowError, isPqPendingDevice, needsPqCredentialUnlock } =
  await import('../lib/e2ee/accountKeys');
const {
  AWAITING_GRANT_TEXT,
  CREDENTIAL_EACH_TIME_TEXT,
  EnrollPanel,
  PQ_KEYS_LOST_TEXT,
  PQ_PENDING_DEVICE_TEXT,
  statusLine,
  UNLOCK_FRESHNESS_NOTE
} = await import('./EncryptionSettings');

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('device approval polling', () => {
  it.each(['waiting', 'compare'] as const)(
    'reports a contacts conflict while %s and stops retrying',
    async (step) => {
      vi.useFakeTimers();
      const conflict = new EncryptionFlowError(
        'grant-invalid',
        'The contacts lists conflict.'
      );
      advance.mockRejectedValue(conflict);
      const errors: unknown[] = [];
      const run = vi.fn(async (work: () => Promise<EncryptionState | void>) => {
        try {
          await work();
          return true;
        } catch (error) {
          errors.push(error);
          return false;
        }
      });
      const setStep = vi.fn();
      render(
        <EnrollPanel
          account={{ device: { label: 'Phone' } } as unknown as AccountView}
          ctx={{ userId: 'user_alice' } as E2eeContext}
          busy={false}
          run={run}
          setStep={setStep}
          passkey={false}
          onUnlock={vi.fn()}
          step={{
            step,
            approval: {} as never,
            scanCode: 'OZD1:000000',
            code: '123456',
            confirmed: true
          }}
        />
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
      expect(errors).toEqual([conflict]);
      expect(run).toHaveBeenCalledOnce();
      expect(setStep).not.toHaveBeenCalled();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(advance).toHaveBeenCalledOnce();
    }
  );
});

describe('the unlock panel', () => {
  function panel(passkey: boolean) {
    const onUnlock = vi.fn();
    render(
      <EnrollPanel
        account={
          {
            device: { label: 'Laptop' },
            deviceStatus: 'none'
          } as unknown as AccountView
        }
        ctx={{ userId: 'user_alice' } as E2eeContext}
        busy={false}
        run={vi.fn()}
        setStep={vi.fn()}
        passkey={passkey}
        onUnlock={onUnlock}
        step={null}
      />
    );
    return onUnlock;
  }
  const actions = () =>
    screen
      .getAllByRole('button')
      .map((button) => [button.textContent, button.className]);

  it('puts the passkey first when the account has one this browser can use (D3)', () => {
    const onUnlock = panel(true);
    expect(actions()).toEqual([
      ['Unlock with passkey', 'primary'],
      ['Ask for approval', 'secondary'],
      ['Enter recovery key', 'secondary']
    ]);
    // The freshness limit it accepts is still said, once.
    expect(screen.getByText(UNLOCK_FRESHNESS_NOTE)).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Unlock with passkey' })
    );
    expect(onUnlock).toHaveBeenCalledWith('passkey');
  });

  it('keeps approval first without a usable passkey', () => {
    panel(false);
    expect(actions()).toEqual([
      ['Ask for approval', 'primary'],
      ['Enter recovery key', 'secondary']
    ]);
    expect(screen.getByText(/^Recommended\./)).toBeVisible();
  });
});

describe('a pending device after the post-quantum switch', () => {
  // Listed without post-quantum keys in a switched list (ADR-024, Offline
  // and un-upgraded devices): certified, yet K₂ never reaches it by device.
  const pendingAccount = (pq: object | null) =>
    ({
      device: { deviceId: 'dev_laptop', label: 'Laptop' },
      deviceStatus: 'certified',
      unlocked: false,
      historical: null,
      unlockError: 'This device has no post-quantum keys yet.',
      list: {
        floor: { sequence: 4 },
        devices: [{ deviceId: 'dev_laptop', pq }]
      }
    }) as unknown as AccountView;

  function panel(account: AccountView, pqPending: boolean) {
    const onUnlock = vi.fn();
    render(
      <EnrollPanel
        account={account}
        ctx={{ userId: 'user_alice' } as E2eeContext}
        busy={false}
        run={vi.fn()}
        setStep={vi.fn()}
        passkey
        pqPending={pqPending}
        onUnlock={onUnlock}
        step={null}
      />
    );
    return onUnlock;
  }

  it('is pending only while listed without PQ keys in a switched list', () => {
    expect(isPqPendingDevice(pendingAccount(null))).toBe(true);
    expect(isPqPendingDevice(pendingAccount({ mlKemKeyHash: 'x' }))).toBe(
      false
    );
    const classical = pendingAccount(null);
    expect(
      isPqPendingDevice({
        ...classical,
        list: { ...classical.list, floor: null }
      } as unknown as AccountView)
    ).toBe(false);
  });

  it('offers "Unlock with passkey" and the recovery key to upgrade it', () => {
    const onUnlock = panel(pendingAccount(null), true);
    expect(
      screen.getByRole('heading', { name: 'Upgrade this device' })
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Unlock with passkey' })
    );
    expect(onUnlock).toHaveBeenCalledWith('passkey');
    expect(
      screen.getByRole('button', { name: 'Enter recovery key' })
    ).toBeVisible();
  });

  it('shows nothing for a certified device that is not pending', () => {
    panel(pendingAccount({ mlKemKeyHash: 'x' }), false);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says how to upgrade, and the read-only view once a passkey opened it', () => {
    const pending = statusLine(pendingAccount(null), false, true);
    expect(pending.title).toBe('Upgrade this device');
    expect(pending.text).toBe(PQ_PENDING_DEVICE_TEXT);
    const historical = statusLine(
      {
        ...pendingAccount(null),
        historical: { targetId: 'pk_old' }
      } as unknown as AccountView,
      false,
      true
    );
    expect(historical.title).toBe('Older projects only');
  });
});

describe('a device that cannot open Seal 2 itself (#2619 re-check 1)', () => {
  it('shows the unlock panel for a PQ-certified device whose own unlock failed', () => {
    const account = {
      device: { deviceId: 'dev_mac', label: 'Mac' },
      deviceStatus: 'certified',
      unlocked: false,
      historical: null,
      unlockError: 'This device has no post-quantum keys yet.',
      list: {
        floor: { sequence: 4 },
        devices: [{ deviceId: 'dev_mac', pq: { mlKemKeyHash: 'x' } }]
      }
    } as unknown as AccountView;
    expect(isPqPendingDevice(account)).toBe(false);
    expect(needsPqCredentialUnlock(account)).toBe(true);
    render(
      <EnrollPanel
        account={account}
        ctx={{ userId: 'user_alice' } as E2eeContext}
        busy={false}
        run={vi.fn()}
        setStep={vi.fn()}
        passkey
        pqCredential
        onUnlock={vi.fn()}
        step={null}
      />
    );
    expect(
      screen.getByRole('heading', { name: 'Unlock this device' })
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Enter recovery key' })
    ).toBeVisible();
    expect(needsPqCredentialUnlock({ ...account, unlocked: true })).toBe(false);
  });
});

describe('a device a credential unlocked for this page (#2619 final note)', () => {
  const account = {
    userId: 'user_alice',
    device: { deviceId: 'dev_mac', label: 'Mac' },
    deviceStatus: 'certified',
    unlocked: true,
    historical: null,
    unlockError: null,
    list: { floor: { sequence: 4 }, devices: [{ deviceId: 'dev_mac' }] }
  } as unknown as AccountView;

  it('keeps a quiet hint that the next load asks for the credential again', () => {
    credentialOnly.mockReturnValue(true);
    const line = statusLine(account, false, true);
    expect(line.tone).toBe('good');
    expect(line.text).toContain(CREDENTIAL_EACH_TIME_TEXT);
  });

  it('says nothing more once the device opens its keys itself', () => {
    credentialOnly.mockReturnValue(false);
    const line = statusLine(account, false, true);
    expect(line.tone).toBe('good');
    expect(line.text).not.toContain(CREDENTIAL_EACH_TIME_TEXT);
  });
});

describe('an approval whose grant never reached this device (#2618)', () => {
  const key = new Uint8Array(65).fill(4);
  const account = {
    device: {
      deviceId: 'dev_phone',
      label: 'Phone',
      signingPublicKey: key,
      awaitingGrant: true,
      approval: { id: 'apr_1' }
    },
    deviceStatus: 'pending',
    unlocked: false,
    historical: null,
    unlockError: null,
    list: {
      floor: { sequence: 4 },
      devices: [{ deviceId: 'dev_phone', signingKey: key, pq: {} }]
    }
  } as unknown as AccountView;

  it('says the approval did not finish, and offers to resume it', () => {
    const line = statusLine(account, false, true);
    expect(line.title).toBe('Finish approving this device');
    expect(line.text).toBe(AWAITING_GRANT_TEXT);
    render(
      <EnrollPanel
        account={account}
        ctx={{ userId: 'user_alice' } as E2eeContext}
        busy={false}
        run={vi.fn()}
        setStep={vi.fn()}
        passkey={false}
        onUnlock={vi.fn()}
        step={null}
      />
    );
    expect(
      screen.getByRole('heading', { name: 'Finish approving this device' })
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Resume approval' })
    ).toBeVisible();
  });
});

describe('a device that lost its post-quantum keys (#2618)', () => {
  it('offers a replacement instead of an approval under its old id', () => {
    const onReplace = vi.fn();
    render(
      <EnrollPanel
        account={
          {
            device: { deviceId: 'dev_mac', label: 'Mac' },
            deviceStatus: 'certified',
            unlocked: false,
            historical: null,
            unlockError: 'This device has no post-quantum keys.',
            list: {
              floor: { sequence: 4 },
              devices: [{ deviceId: 'dev_mac', pq: { mlKemKeyHash: 'x' } }]
            }
          } as unknown as AccountView
        }
        ctx={{ userId: 'user_alice' } as E2eeContext}
        busy={false}
        run={vi.fn()}
        setStep={vi.fn()}
        passkey={false}
        pqCredential
        pqKeysLost
        onReplace={onReplace}
        onUnlock={vi.fn()}
        step={null}
      />
    );
    expect(screen.getByText(PQ_KEYS_LOST_TEXT)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Ask for approval' })
    ).toBeNull();
    fireEvent.click(
      screen.getByRole('button', { name: 'Replace this device' })
    );
    expect(onReplace).toHaveBeenCalledOnce();
    // The page-only unlock stays on offer.
    expect(
      screen.getByRole('button', { name: 'Enter recovery key' })
    ).toBeVisible();
  });
});
