import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateRecoveryKey } from '@openzcad/crypto';
import type { AccountView, E2eeContext } from '../../lib/e2ee/accountKeys';
import type {
  PqAccountStatus,
  PqCredential,
  PqSwitchActions,
  PqSwitchPrepareProgress,
  PreparedPqSwitch
} from '../../lib/e2ee/pagePqSwitch';
import {
  FIND_RECOVERY_KEY_TEXT,
  loadPqActions,
  PostQuantumSettings,
  reloadPendingSwitches,
  resetPendingSwitches,
  SWITCHED_ACCOUNT_TEXT
} from './PostQuantumSettings';
import type { LoadedPqActions } from './PostQuantumSettings';
import { RevealTogether } from '../RevealTogether';
import { testRun } from '../../test/encryptionRun';
import {
  lockAccount,
  rememberUnlockedAccount
} from '../../lib/e2ee/unlockedKeys';
import { announceKeySessionChange } from '../../lib/e2ee/keySession';

const account = {
  userId: 'user-1',
  generation: 1,
  unlocked: true,
  deviceStatus: 'certified',
  device: { deviceId: 'dev-laptop' },
  list: {
    unlockTargets: [
      { kind: 'recovery-key', targetId: 'rk-1' },
      { kind: 'passkey', targetId: 'pk-aaaaaaaaaaaaaaaa' },
      { kind: 'passkey', targetId: 'pk-bbbbbbbbbbbbbbbb' }
    ],
    devices: [
      { deviceId: 'dev-laptop', label: 'Laptop' },
      { deviceId: 'dev-tablet', label: 'Tablet' }
    ],
    head: { sequence: 3 }
  }
} as unknown as AccountView;

/** A verified read-back of `account` with the head at `sequence`. */
const readBackAt = (sequence: number, floor = false) =>
  ({
    kind: 'ready',
    account: {
      ...account,
      list: {
        ...account.list,
        head: { sequence },
        ...(floor ? { floor: { sequence } } : {})
      }
    }
  }) as never;

const unswitched: PqAccountStatus = {
  switched: false,
  marked: false,
  floorSequence: null,
  floorEntryHash: null,
  credentials: [],
  devices: []
};

const switched: PqAccountStatus = {
  switched: true,
  marked: true,
  floorSequence: 4,
  floorEntryHash: 'aa'.repeat(32),
  credentials: [
    { targetId: 'rk-1', kind: 'recovery-key', state: 'migrated' },
    { targetId: 'pk-aaaaaaaaaaaaaaaa', kind: 'passkey', state: 'migrated' },
    { targetId: 'pk-bbbbbbbbbbbbbbbb', kind: 'passkey', state: 'pending' },
    { targetId: 'pk-gone', kind: 'passkey', state: 'retired' }
  ],
  devices: [
    { deviceId: 'dev-laptop', postQuantum: true },
    { deviceId: 'dev-tablet', postQuantum: false }
  ]
};

const coverage = (
  projects: PreparedPqSwitch['projects']
): PreparedPqSwitch => ({
  version: 1,
  userId: 'user-1',
  generation: 1,
  preparedAt: 0,
  recovery: { verified: true, targetId: 'rk-1' },
  preSwitchKey: {
    generation: 1,
    keySequence: 1,
    commitment: new Uint8Array(32)
  },
  deviceListHead: {
    identityKeyHash: new Uint8Array(32),
    sequence: 3,
    entryHash: new Uint8Array(32)
  },
  contactsHead: null,
  projects,
  ready: !projects.some((p) => p.outcome === 'gap')
});

const base = { firstKeyEpoch: 0, caughtUpKeyEpoch: 2 };

function stubActions(
  overrides: Partial<PqSwitchActions> = {}
): PqSwitchActions {
  return {
    status: () => unswitched,
    prepare: vi.fn(async () => coverage([])),
    commit: vi.fn(async () => undefined as never),
    readBack: vi.fn(async () => readBackAt(3)),
    migrate: vi.fn(async () => undefined as never),
    passkey: vi.fn(async () => ({
      targetId: 'pk-bbbbbbbbbbbbbbbb',
      secret: new Uint8Array(32).fill(7)
    })),
    fingerprintV2: vi.fn(async () => '12345 67890'),
    ...overrides
  };
}

/** `account` once its list moved past the head the switch extended. */
const movedAccount = {
  ...account,
  list: { ...account.list, head: { sequence: 4 } }
} as unknown as AccountView;

function renderPanel(
  actions: PqSwitchActions | null,
  props: {
    certified?: boolean;
    canSwitch?: boolean;
    account?: AccountView;
  } = {}
) {
  return render(
    <PostQuantumSettings
      ctx={{} as E2eeContext}
      busy={false}
      run={testRun()}
      account={props.account ?? account}
      certified={props.certified ?? true}
      canUsePasskey
      load={async () =>
        actions && { actions, canSwitch: props.canSwitch ?? true }
      }
    />
  );
}

async function typeKey(label: string, value: string) {
  fireEvent.change(await screen.findByLabelText(label), {
    target: { value }
  });
}

describe('Settings › Encryption › Post-quantum protection', () => {
  it('shows nothing while the deployment keeps the switch closed', async () => {
    const load = vi.fn(async () => null);
    const { container } = render(
      <PostQuantumSettings
        ctx={{} as E2eeContext}
        busy={false}
        run={testRun()}
        account={account}
        certified
        canUsePasskey
        load={load}
      />
    );
    await waitFor(() => expect(load).toHaveBeenCalledOnce());
    expect(container).toBeEmptyDOMElement();
  });

  it('is drawn at once when the section is opened again', async () => {
    rememberUnlockedAccount(account.userId, {
      generation: 1,
      commitment: '00',
      accountKey: new Uint8Array(32).fill(7),
      encryptionPrivateKey: {} as CryptoKey
    });
    const bind = (): LoadedPqActions => ({
      actions: stubActions(),
      canSwitch: true,
      rebind: bind
    });
    const open = (load: () => Promise<LoadedPqActions | null>) =>
      render(
        <RevealTogether placeholder={<p>Placeholder</p>}>
          <PostQuantumSettings
            ctx={{} as E2eeContext}
            busy={false}
            run={testRun()}
            account={account}
            certified
            canUsePasskey
            load={load}
          />
        </RevealTogether>
      );
    const first = open(async () => bind());
    await screen.findByRole('button', { name: 'Switch…' });
    first.unmount();
    open(() => new Promise(() => {}));
    expect(screen.getByRole('button', { name: 'Switch…' })).toBeVisible();
    expect(screen.queryByText('Placeholder')).toBeNull();
    lockAccount(account.userId);
  });

  it('offers the switch only to an unlocked, certified device', async () => {
    renderPanel(stubActions(), { certified: false });
    expect(
      await screen.findByRole('button', { name: 'Switch…' })
    ).toBeDisabled();
  });

  it('switches: recovery key, project check, coverage, recovery test, done', async () => {
    const recovery = await generateRecoveryKey();
    let progress!: (p: PqSwitchPrepareProgress) => void;
    let finishPrepare!: (prepared: PreparedPqSwitch) => void;
    const prepare = vi.fn(
      (
        _account: AccountView,
        secret: Uint8Array,
        options: { onProgress(p: PqSwitchPrepareProgress): void }
      ) => {
        expect([...secret]).toEqual([...recovery.secret]);
        progress = options.onProgress;
        return new Promise<PreparedPqSwitch>((resolve) => {
          finishPrepare = resolve;
        });
      }
    );
    let tested: PqCredential | null = null;
    const commit = vi.fn<PqSwitchActions['commit']>(
      async (_account, _prepared, options) => {
        expect(options.acknowledgedNotCovered).toBe(true);
        expect(options.credentials.map((c) => c.kind)).toEqual([
          'recovery-key',
          'passkey'
        ]);
        tested = await options.recoveryTest({
          floorSequence: 4,
          floorEntryHash: 'aa'.repeat(32),
          migratedTargetIds: ['rk-1', 'pk-bbbbbbbbbbbbbbbb'],
          certifiedDeviceIds: ['dev-laptop'],
          pendingDeviceIds: ['dev-tablet'],
          unmigratedTargetIds: ['pk-aaaaaaaaaaaaaaaa']
        });
        return { kind: 'ready', account } as never;
      }
    );
    renderPanel(stubActions({ prepare, commit }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch…' }));
    const dialog = screen.getByRole('dialog', {
      name: 'Switch to post-quantum'
    });
    expect(
      within(dialog).getByText(new RegExp(FIND_RECOVERY_KEY_TEXT))
    ).toBeVisible();
    await typeKey('Your recovery key', recovery.formatted);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Continue' }));

    await waitFor(() => expect(prepare).toHaveBeenCalledOnce());
    act(() =>
      progress({ step: 'project', projectId: 'p-2', index: 1, total: 3 })
    );
    expect(within(dialog).getByRole('status')).toHaveTextContent(
      'Checking project 2 of 3…'
    );
    expect(within(dialog).getByRole('meter')).toHaveAttribute(
      'aria-valuenow',
      '1'
    );
    await act(async () =>
      finishPrepare(
        coverage([
          { ...base, projectId: 'p-1', outcome: 'covered' },
          {
            ...base,
            projectId: 'p-2',
            outcome: 'repaired',
            repairedKeyEpochs: [2]
          },
          {
            ...base,
            projectId: 'p-3',
            outcome: 'not-covered',
            reason: 'newest-epoch-unreached',
            continuation: { kind: 'unchanged-by-switch' },
            missingRanges: [
              {
                reason: 'newest-epoch-unreached',
                keyEpochs: [2],
                continuation: { kind: 'unchanged-by-switch' }
              }
            ],
            reachableThrough: 1,
            missingKeyEpochs: [2],
            repairedKeyEpochs: []
          }
        ])
      )
    );
    expect(
      within(dialog).getByText('2 of 3 projects are ready (1 repaired).')
    ).toBeVisible();
    expect(within(dialog).getByText('p-3')).toBeVisible();
    const switchButton = within(dialog).getByRole('button', {
      name: 'Switch to post-quantum'
    });
    expect(switchButton).toBeDisabled();
    fireEvent.click(within(dialog).getByLabelText('I understand'));
    fireEvent.click(
      within(dialog).getByRole('button', {
        name: 'Add a passkey to this switch'
      })
    );
    expect(
      await within(dialog).findByText(/Upgrading with this switch: Passkey 2/)
    ).toBeVisible();
    fireEvent.click(switchButton);

    await typeKey('Recovery key, again', recovery.formatted);
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Test and switch' })
    );
    expect(
      await within(dialog).findByText('Post-quantum protection is on.')
    ).toBeVisible();
    expect(within(dialog).getByText(SWITCHED_ACCOUNT_TEXT)).toBeVisible();
    expect(tested).toMatchObject({ kind: 'recovery-key' });
    expect([...(tested as unknown as { secret: Uint8Array }).secret]).toEqual([
      ...recovery.secret
    ]);
  });

  it('blocks the commit on a gap and says nothing was switched', async () => {
    const recovery = await generateRecoveryKey();
    const prepare = vi
      .fn<PqSwitchActions['prepare']>()
      .mockResolvedValueOnce(
        coverage([
          {
            ...base,
            projectId: 'p-1',
            outcome: 'gap',
            reason: 'catch-up-failed',
            missingKeyEpochs: [2],
            detail: 'The server did not answer.'
          }
        ])
      )
      .mockRejectedValueOnce(
        Object.assign(new Error('The device list changed. Prepare again.'), {
          name: 'PqSwitchPrepareError',
          code: 'account-changed'
        })
      );
    const commit = vi.fn();
    renderPanel(stubActions({ prepare, commit }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch…' }));
    await typeKey('Your recovery key', recovery.formatted);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText(
        /1 project could not be checked|One project could not be checked/
      )
    ).toBeVisible();
    expect(screen.getByText(/The server did not answer./)).toBeVisible();
    expect(
      screen.queryByRole('button', { name: 'Switch to post-quantum' })
    ).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    expect(
      await screen.findByText('The device list changed. Prepare again.')
    ).toBeVisible();
    expect(screen.getByText('Your account was not switched.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Prepare again' })).toBeEnabled();
    expect(commit).not.toHaveBeenCalled();
  });

  it('says a wrong recovery key under its field and checks no project', async () => {
    const recovery = await generateRecoveryKey();
    const prepare = vi.fn<PqSwitchActions['prepare']>().mockRejectedValue(
      Object.assign(
        new Error('That recovery key does not open this account.'),
        {
          name: 'PqSwitchPrepareError',
          code: 'wrong-recovery-key'
        }
      )
    );
    renderPanel(stubActions({ prepare }));
    fireEvent.click(await screen.findByRole('button', { name: 'Switch…' }));
    await typeKey('Your recovery key', 'not a key');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That is not a recovery key.'
    );
    expect(prepare).not.toHaveBeenCalled();
    await typeKey('Your recovery key', recovery.formatted);
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(
      await screen.findByText('That recovery key does not open this account.')
    ).toBeVisible();
    expect(screen.getByLabelText('Your recovery key')).toHaveAttribute(
      'aria-invalid',
      'true'
    );
  });

  it('shows a switched account as the ADR says, with each credential and device', async () => {
    renderPanel(stubActions({ status: () => switched }));
    expect(await screen.findByText(SWITCHED_ACCOUNT_TEXT)).toBeVisible();
    expect(screen.queryByText(/project.* is post-quantum/i)).toBeNull();
    expect(screen.getByText('Recovery key')).toBeVisible();
    expect(screen.getAllByText('Upgraded')).toHaveLength(2);
    expect(screen.getByText('Removed')).toBeVisible();
    // Passkey 2 is pending, so the pre-switch keys stay.
    expect(screen.getByText('Keys from before the switch')).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Upgrade Passkey 2' })
    ).toBeEnabled();
    expect(screen.getByText('Tablet')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(
      await screen.findByLabelText('Your post-quantum fingerprint')
    ).toHaveTextContent('12345 67890');
  });

  it('upgrades a pending passkey with the recovery key and that passkey', async () => {
    const recovery = await generateRecoveryKey();
    const migrate = vi.fn<PqSwitchActions['migrate']>(
      async () => ({ kind: 'ready', account }) as never
    );
    renderPanel(stubActions({ status: () => switched, migrate }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Upgrade Passkey 2' })
    );
    const dialog = screen.getByRole('dialog', { name: 'Upgrade Passkey 2' });
    await typeKey('Recovery key', recovery.formatted);
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Upgrade with passkey' })
    );
    await waitFor(() => expect(migrate).toHaveBeenCalledOnce());
    const [, migrated, credential] = migrate.mock.calls[0]!;
    expect(migrated.kind).toBe('recovery-key');
    expect(credential).toMatchObject({
      kind: 'passkey',
      targetId: 'pk-bbbbbbbbbbbbbbbb'
    });
    await waitFor(() =>
      expect(
        screen.queryByRole('dialog', { name: 'Upgrade Passkey 2' })
      ).toBeNull()
    );
  });

  it('refuses a different passkey than the one being upgraded', async () => {
    const recovery = await generateRecoveryKey();
    const migrate = vi.fn();
    renderPanel(
      stubActions({
        status: () => switched,
        migrate,
        passkey: async () => ({
          targetId: 'pk-aaaaaaaaaaaaaaaa',
          secret: new Uint8Array(32)
        })
      })
    );
    fireEvent.click(
      await screen.findByRole('button', { name: 'Upgrade Passkey 2' })
    );
    await typeKey('Recovery key', recovery.formatted);
    fireEvent.click(
      screen.getByRole('button', { name: 'Upgrade with passkey' })
    );
    expect(
      await screen.findByText('Choose Passkey 2 when your browser asks.')
    ).toBeVisible();
    expect(migrate).not.toHaveBeenCalled();
  });

  describe('while the rollout is paused', () => {
    it('keeps a switched account’s management, passkey upgrades included', async () => {
      renderPanel(stubActions({ status: () => switched }), {
        canSwitch: false
      });
      expect(await screen.findByText(SWITCHED_ACCOUNT_TEXT)).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'Upgrade Passkey 2' })
      ).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Show' })).toBeEnabled();
    });

    it('offers an unswitched account no switch', async () => {
      const status = vi.fn(() => unswitched);
      const { container } = renderPanel(stubActions({ status }), {
        canSwitch: false
      });
      await waitFor(() => expect(status).toHaveBeenCalled());
      expect(container).toBeEmptyDOMElement();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
    });

    const ctxWith = (config: Record<string, unknown>) =>
      ({ api: { config: async () => config } }) as unknown as E2eeContext;

    it('loads no post-quantum code for an unswitched account', async () => {
      await expect(
        loadPqActions(ctxWith({ enabled: true }), { switched: false })
      ).resolves.toBeNull();
    });

    it('loads the actions, without the switch, for a switched account', async () => {
      const loaded = await loadPqActions(ctxWith({ enabled: true }), {
        switched: true
      });
      expect(loaded?.canSwitch).toBe(false);
      expect(typeof loaded?.actions.migrate).toBe('function');
      await expect(
        loadPqActions(ctxWith({ enabled: true, pqSwitchEnabled: true }), {
          switched: false
        })
      ).resolves.toMatchObject({ canSwitch: true });
    });
  });

  describe('a switch that gets no answer', () => {
    beforeEach(() => resetPendingSwitches());

    /** What `commitPqSwitch` throws once the append may have been stored. */
    const unanswered = (stored = false, cause: unknown = null) =>
      Object.assign(
        new Error('The connection dropped before the server answered.'),
        { name: 'PqSwitchUnanswered', stored, cause }
      );
    const conflict = () =>
      Object.assign(new Error('The device list changed meanwhile.'), {
        name: 'E2eeApiError',
        status: 409,
        code: 'E2EE_DEVICE_LIST_CONFLICT'
      });
    /** The floor a lost append (into `SLOT`) or another device stored. */
    const switchedState = readBackAt(4, true);
    /** No floor, and the head the lost append extends: it may still land. */
    const noFloor = readBackAt(3);
    /** No floor, and another head: the lost append can never land. */
    const moved = readBackAt(4);
    const SLOT = { generation: 1, sequence: 4 };
    const STILL_FINISHING =
      'No switch is stored yet, but it may still be finishing. Refresh in a moment, or try again.';
    /** Where device storage keeps an attempt (`PostQuantumSettings.tsx`). */
    const storedAttemptKey = (id: string) =>
      `openzcad.e2ee.pqPendingSwitch.v2:${encodeURIComponent(account.userId)}:${id}`;
    /** Every attempt device storage holds, by key. */
    const storedAttempts = () =>
      Object.keys(localStorage).filter((key) =>
        key.startsWith('openzcad.e2ee.pqPendingSwitch.v2:')
      );
    /** A commit that sends its append, then fails with `error`. */
    const sendsThen =
      (error: unknown): PqSwitchActions['commit'] =>
      async (_account, _prepared, options) => {
        options.onAppend?.(SLOT);
        throw error;
      };

    async function commitWith(actions: PqSwitchActions) {
      const recovery = await generateRecoveryKey();
      const view = renderPanel(actions);
      fireEvent.click(await screen.findByRole('button', { name: 'Switch…' }));
      await typeKey('Your recovery key', recovery.formatted);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Switch to post-quantum' })
      );
      return view;
    }

    const inDialog = (name: string) =>
      within(screen.getByRole('dialog')).getByRole('button', { name });

    it('reads the account back and shows the switch it finds', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>(
        async () => switchedState
      );
      await commitWith(
        stubActions({ commit: sendsThen(unanswered()), readBack })
      );
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
      expect(readBack).toHaveBeenCalledOnce();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
    });

    it('reads back a failure after the Worker stored the floor', async () => {
      await commitWith(
        stubActions({
          commit: sendsThen(unanswered(true)),
          readBack: async () => switchedState
        })
      );
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
    });

    it('never calls a read-back with no floor "not switched": it offers Refresh and Try again', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>(async () => noFloor);
      await commitWith(
        stubActions({ commit: sendsThen(unanswered()), readBack })
      );
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Prepare again' })
      ).toBeNull();
      expect(inDialog('Refresh')).toBeEnabled();
      expect(inDialog('Try again')).toBeEnabled();
      // Refreshing again, however late, finds no floor and proves nothing.
      fireEvent.click(inDialog('Refresh'));
      await waitFor(() => expect(readBack).toHaveBeenCalledTimes(2));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
    });

    it('settles a switch that landed when Try again is refused for a moved list', async () => {
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockResolvedValueOnce(noFloor)
        .mockResolvedValueOnce(switchedState);
      const commit = vi
        .fn<PqSwitchActions['commit']>()
        .mockImplementationOnce(sendsThen(unanswered()))
        .mockImplementationOnce(sendsThen(conflict()));
      await commitWith(stubActions({ commit, readBack }));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      fireEvent.click(inDialog('Try again'));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Switch to post-quantum' })
      );
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
      expect(commit).toHaveBeenCalledTimes(2);
      expect(readBack).toHaveBeenCalledTimes(2);
    });

    it('reads back when Try again is refused before it sends (a stale view)', async () => {
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockResolvedValueOnce(noFloor)
        .mockResolvedValueOnce(switchedState);
      const commit = vi
        .fn<PqSwitchActions['commit']>()
        .mockImplementationOnce(sendsThen(unanswered()))
        .mockRejectedValueOnce(
          Object.assign(new Error('Your account changed. Prepare again.'), {
            name: 'PqSwitchError',
            code: 'stale-preparation'
          })
        );
      await commitWith(stubActions({ commit, readBack }));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      fireEvent.click(inDialog('Try again'));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Switch to post-quantum' })
      );
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
    });

    it('keeps the outcome unknown after Close and a remount: no new switch until a floor verifies', async () => {
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(noFloor)
        .mockResolvedValueOnce(switchedState);
      const actions = stubActions({
        commit: sendsThen(unanswered()),
        readBack
      });
      const view = await commitWith(actions);
      expect(
        await screen.findByText(
          'Your account could not be checked. Refresh to try again.'
        )
      ).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Try again…' })).toBeEnabled();

      view.unmount();
      renderPanel(actions);
      fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      await waitFor(() => expect(readBack).toHaveBeenCalledTimes(3));
      expect(screen.queryByText(STILL_FINISHING)).toBeNull();
    });

    it('shows a send in flight to a panel opened meanwhile, then its unknown outcome', async () => {
      let fail!: (error: unknown) => void;
      const commit = vi.fn<PqSwitchActions['commit']>(
        (_account, _prepared, options) => {
          options.onAppend?.(SLOT);
          return new Promise((_resolve, reject) => {
            fail = reject;
          });
        }
      );
      const actions = stubActions({ commit, readBack: async () => noFloor });
      const view = await commitWith(actions);
      await waitFor(() => expect(commit).toHaveBeenCalledOnce());
      // Settings closes while the append is in flight, and opens again.
      view.unmount();
      renderPanel(actions);
      expect(await screen.findByText('Switching…')).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
      await act(async () => fail(unanswered()));
      expect(
        await screen.findByRole('button', { name: 'Refresh' })
      ).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
    });

    it('records a lock after the send as unknown and keeps no credential for Try again', async () => {
      await commitWith(
        stubActions({
          commit: sendsThen(
            unanswered(true, new DOMException('Locked', 'AbortError'))
          ),
          readBack: async () => {
            throw new DOMException('Locked', 'AbortError');
          }
        })
      );
      expect(
        await screen.findByText(/The server did not confirm the switch/)
      ).toBeVisible();
      expect(
        within(screen.getByRole('dialog')).queryByRole('button', {
          name: 'Try again'
        })
      ).toBeNull();
      expect(inDialog('Refresh')).toBeEnabled();
    });

    it('settles an unknown outcome as switched from the dialog’s Refresh', async () => {
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(switchedState);
      await commitWith(
        stubActions({ commit: sendsThen(unanswered()), readBack })
      );
      expect(
        await screen.findByText(/The server did not confirm the switch/)
      ).toBeVisible();
      fireEvent.click(inDialog('Refresh'));
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
      expect(readBack).toHaveBeenCalledTimes(2);
    });

    it('settles "not switched" once the head moved past the lost append', async () => {
      await commitWith(
        stubActions({
          commit: sendsThen(unanswered()),
          readBack: async () => moved
        })
      );
      expect(
        await screen.findByText('Your account was not switched.')
      ).toBeVisible();
      expect(screen.getByRole('button', { name: 'Switch…' })).toBeVisible();
    });

    it.each([
      ['a closed rollout (403)', 403],
      ['the macOS host’s own 401', 401]
    ])(
      'keeps it unknown when Try again meets %s and the head has not moved',
      async (_name, status) => {
        const commit = vi
          .fn<PqSwitchActions['commit']>()
          .mockImplementationOnce(sendsThen(unanswered()))
          .mockImplementationOnce(
            sendsThen(
              Object.assign(new Error('Refused'), {
                name: 'E2eeApiError',
                status
              })
            )
          );
        const readBack = vi.fn<PqSwitchActions['readBack']>(
          async () => noFloor
        );
        await commitWith(stubActions({ commit, readBack }));
        expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
        fireEvent.click(inDialog('Try again'));
        fireEvent.click(
          await screen.findByRole('button', { name: 'Switch to post-quantum' })
        );
        await waitFor(() => expect(readBack).toHaveBeenCalledTimes(2));
        // The first append may be stalled past the Worker's checks.
        expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
        expect(screen.queryByText('Your account was not switched.')).toBeNull();
        expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
      }
    );

    it('leaves "sending" as soon as a 409 answers, before its read-back', async () => {
      const actions = stubActions({
        commit: sendsThen(conflict()),
        // A read-back that never finishes.
        readBack: () => new Promise(() => {})
      });
      const view = await commitWith(actions);
      await screen.findByText('Checking your account…');
      view.unmount();
      renderPanel(actions);
      expect(
        await screen.findByRole('button', { name: 'Refresh' })
      ).toBeEnabled();
      expect(screen.queryByText('Switching…')).toBeNull();
    });

    it('keeps a pending switch through a sign-out, until a verified list settles it (#2662 re-check)', async () => {
      const actions = stubActions({
        commit: sendsThen(unanswered()),
        readBack: async () => noFloor
      });
      const view = await commitWith(actions);
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
      // A sign-out does not stop an append already sent.
      act(() => {
        announceKeySessionChange();
      });
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
      // A verified list past its head, with no floor: it can never land.
      view.unmount();
      reloadPendingSwitches();
      renderPanel(actions, { account: movedAccount });
      expect(
        await screen.findByRole('button', { name: 'Switch…' })
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    });

    it('keeps an unanswered switch pending across a reload, so a refused retry is not "not switched" (#2662 re-check)', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>(async () => noFloor);
      const commit = vi
        .fn<PqSwitchActions['commit']>()
        .mockImplementationOnce(sendsThen(unanswered()))
        .mockImplementationOnce(
          sendsThen(
            Object.assign(new Error('Forbidden'), {
              name: 'E2eeApiError',
              status: 403
            })
          )
        );
      const view = await commitWith(stubActions({ commit, readBack }));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      // The page reloads (or another tab opens Settings): the first
      // append may still land.
      view.unmount();
      reloadPendingSwitches();
      renderPanel(stubActions({ commit, readBack }));
      expect(
        await screen.findByRole('button', { name: 'Refresh' })
      ).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
      // A retry from the same classical head is refused: that proves
      // nothing about the first append.
      fireEvent.click(screen.getByRole('button', { name: 'Try again…' }));
      const recovery = await generateRecoveryKey();
      await typeKey('Your recovery key', recovery.formatted);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Switch to post-quantum' })
      );
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
      expect(readBack).toHaveBeenCalledTimes(2);
    });

    it('shows another page’s send in flight as unknown, never as its own (#2662 re-check)', async () => {
      const commit = vi.fn<PqSwitchActions['commit']>(
        (_account, _prepared, options) => {
          options.onAppend?.(SLOT);
          return new Promise(() => undefined);
        }
      );
      const actions = stubActions({ commit, readBack: async () => noFloor });
      const view = await commitWith(actions);
      await waitFor(() => expect(commit).toHaveBeenCalledOnce());
      view.unmount();
      // That page is gone, and its answer with it.
      reloadPendingSwitches();
      renderPanel(actions);
      expect(
        await screen.findByRole('button', { name: 'Refresh' })
      ).toBeEnabled();
      expect(screen.queryByText('Switching…')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Switch…' })).toBeNull();
    });

    it('never lets a stale read-back replace a newer switch’s slot (#2662 re-check)', async () => {
      // Switch A (slot 4) gets no answer and its read-back stalls. The
      // head moves to 4, and switch B (slot 5) is sent and gets no answer
      // either. A's read-back then fails: it must not put A's slot back,
      // or Refresh would find slot 4 closed and say "not switched" while
      // B can still land.
      const SLOT_B = { generation: 1, sequence: 5 };
      let failA!: (error: unknown) => void;
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failA = reject;
            })
        )
        .mockResolvedValue(readBackAt(4));
      const commit = vi
        .fn<PqSwitchActions['commit']>()
        .mockImplementationOnce(sendsThen(unanswered()))
        .mockImplementationOnce(async (_account, _prepared, options) => {
          options.onAppend?.(SLOT_B);
          throw unanswered();
        });
      const actions = stubActions({ commit, readBack });
      const view = await commitWith(actions);
      await waitFor(() => expect(readBack).toHaveBeenCalledOnce());
      // Settings closes with A's read-back still out, and opens again.
      view.unmount();
      renderPanel(actions);
      fireEvent.click(
        await screen.findByRole('button', { name: 'Try again…' })
      );
      const recovery = await generateRecoveryKey();
      await typeKey('Your recovery key', recovery.formatted);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Switch to post-quantum' })
      );
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      // A's read-back fails now, after B was sent.
      await act(async () => failA(new TypeError('Failed to fetch')));
      fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      expect(
        screen.queryByText(
          'Your account was not switched. You can switch again.'
        )
      ).toBeNull();
      expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    });

    it('reads back when a retry is refused after another attempt was sent while it waited (#2662 re-check)', async () => {
      // B was started with nothing pending and waited for the device lock;
      // A sent meanwhile (another tab) and got no answer. B's append is
      // refused: A's may still land.
      const readBack = vi.fn<PqSwitchActions['readBack']>(async () => noFloor);
      let tabA!: () => void;
      const commit = vi.fn<PqSwitchActions['commit']>(
        async (_account, _prepared, options) => {
          await new Promise<void>((resolve) => {
            tabA = resolve;
          });
          options.onAppend?.(SLOT);
          throw Object.assign(new Error('Forbidden'), {
            name: 'E2eeApiError',
            status: 403
          });
        }
      );
      await commitWith(stubActions({ commit, readBack }));
      await waitFor(() => expect(commit).toHaveBeenCalledOnce());
      // Tab A's attempt, as device storage holds it.
      localStorage.setItem(
        storedAttemptKey('tab-a'),
        JSON.stringify({ kind: 'unknown', slot: SLOT, page: 'tab-a' })
      );
      await act(async () => tabA());
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
      expect(readBack).toHaveBeenCalledOnce();
    });

    it('settles only the attempts a read-back found closed (#2662 re-check)', async () => {
      // A's read-back finds A's head gone; B (another tab) extends the new
      // head and may still land.
      const SLOT_B = { generation: 1, sequence: 5 };
      let answerA!: (state: never) => void;
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              answerA = resolve;
            })
        )
        .mockResolvedValue(readBackAt(4));
      await commitWith(
        stubActions({ commit: sendsThen(unanswered()), readBack })
      );
      await waitFor(() => expect(readBack).toHaveBeenCalledOnce());
      localStorage.setItem(
        storedAttemptKey('tab-b'),
        JSON.stringify({ kind: 'unknown', slot: SLOT_B, page: 'tab-b' })
      );
      await act(async () => answerA(readBackAt(4)));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      // A's closed slot is gone; B's is still recorded.
      expect(storedAttempts()).toEqual([storedAttemptKey('tab-b')]);
      fireEvent.click(screen.getByRole('button', { name: 'Close' }));
      // Only B is left: Refresh reads it as still open.
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(await screen.findByText(STILL_FINISHING)).toBeVisible();
      expect(
        screen.queryByText(
          'Your account was not switched. You can switch again.'
        )
      ).toBeNull();
    });

    it('keeps nothing pending for a switch stopped before its request left (#2662 re-check)', async () => {
      // `onAppend` runs before the transport's dispatch check; a session
      // that ends there stops the request before it is sent.
      const readBack = vi.fn<PqSwitchActions['readBack']>();
      await commitWith(
        stubActions({
          commit: sendsThen(new DOMException('Locked', 'AbortError')),
          readBack
        })
      );
      await waitFor(() => expect(storedAttempts()).toEqual([]));
      expect(readBack).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    });

    it('shows the switch another device stored when the list moved', async () => {
      await commitWith(
        stubActions({
          commit: sendsThen(conflict()),
          readBack: async () => switchedState
        })
      );
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
    });

    it('keeps today’s refusal when the list moved and no floor is stored', async () => {
      await commitWith(
        stubActions({
          commit: sendsThen(conflict()),
          readBack: async () => noFloor
        })
      );
      expect(
        await screen.findByText('Your account was not switched.')
      ).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'Prepare again' })
      ).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Switch…' })).toBeVisible();
    });

    it('leaves the outcome unknown when the list moved and the read-back fails', async () => {
      await commitWith(
        stubActions({
          commit: sendsThen(conflict()),
          readBack: async () => {
            throw new TypeError('Failed to fetch');
          }
        })
      );
      expect(
        await screen.findByText(
          'Your account could not be checked. Refresh to try again.'
        )
      ).toBeVisible();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
      expect(inDialog('Try again')).toBeEnabled();
    });

    it('keeps today’s message for a refusal, with no read-back', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>();
      await commitWith(
        stubActions({
          commit: vi.fn().mockRejectedValue(
            Object.assign(new Error('Your account changed. Prepare again.'), {
              name: 'PqSwitchError',
              code: 'stale-preparation'
            })
          ),
          readBack
        })
      );
      expect(
        await screen.findByText('Your account changed. Prepare again.')
      ).toBeVisible();
      expect(screen.getByText('Your account was not switched.')).toBeVisible();
      expect(
        screen.getByRole('button', { name: 'Prepare again' })
      ).toBeEnabled();
      expect(readBack).not.toHaveBeenCalled();
    });

    it('treats a plain 403 from the Worker as a refusal', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>();
      await commitWith(
        stubActions({
          commit: sendsThen(
            Object.assign(new Error('Forbidden'), {
              name: 'E2eeApiError',
              status: 403
            })
          ),
          readBack
        })
      );
      expect(
        await screen.findByText('Your account was not switched.')
      ).toBeVisible();
      expect(readBack).not.toHaveBeenCalled();
    });
  });
});
