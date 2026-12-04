import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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
  SWITCHED_ACCOUNT_TEXT
} from './PostQuantumSettings';
import { testRun } from '../../test/encryptionRun';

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
    ]
  }
} as unknown as AccountView;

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
    readBack: vi.fn(async () => null),
    migrate: vi.fn(async () => undefined as never),
    passkey: vi.fn(async () => ({
      targetId: 'pk-bbbbbbbbbbbbbbbb',
      secret: new Uint8Array(32).fill(7)
    })),
    fingerprintV2: vi.fn(async () => '12345 67890'),
    ...overrides
  };
}

function renderPanel(
  actions: PqSwitchActions | null,
  props: { certified?: boolean; canSwitch?: boolean } = {}
) {
  return render(
    <PostQuantumSettings
      ctx={{} as E2eeContext}
      busy={false}
      run={testRun()}
      account={account}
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
    const lost = () => new TypeError('Failed to fetch');

    async function commitWith(actions: PqSwitchActions) {
      const recovery = await generateRecoveryKey();
      renderPanel(actions);
      fireEvent.click(await screen.findByRole('button', { name: 'Switch…' }));
      await typeKey('Your recovery key', recovery.formatted);
      fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
      fireEvent.click(
        await screen.findByRole('button', { name: 'Switch to post-quantum' })
      );
    }

    it('reads the account back and shows the switch it finds', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>(
        async () => ({ kind: 'ready', account }) as never
      );
      await commitWith(
        stubActions({ commit: vi.fn().mockRejectedValue(lost()), readBack })
      );
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
      expect(readBack).toHaveBeenCalledOnce();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
    });

    it('says the account was not switched when the read-back finds no floor', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>(async () => null);
      await commitWith(
        stubActions({
          commit: vi.fn().mockRejectedValue(
            Object.assign(new Error('Internal error'), {
              name: 'E2eeApiError',
              status: 503
            })
          ),
          readBack
        })
      );
      expect(
        await screen.findByText('Your account was not switched.')
      ).toBeVisible();
      expect(readBack).toHaveBeenCalledOnce();
    });

    it('leaves the outcome unknown when the read-back fails, then refreshes', async () => {
      const readBack = vi
        .fn<PqSwitchActions['readBack']>()
        .mockRejectedValueOnce(lost())
        .mockResolvedValueOnce({ kind: 'ready', account } as never);
      await commitWith(
        stubActions({ commit: vi.fn().mockRejectedValue(lost()), readBack })
      );
      expect(
        await screen.findByText(/Your account may have switched/)
      ).toBeVisible();
      expect(screen.queryByText('Your account was not switched.')).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Prepare again' })
      ).toBeNull();
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
      expect(
        await screen.findByText('Post-quantum protection is on.')
      ).toBeVisible();
      expect(readBack).toHaveBeenCalledTimes(2);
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

    it('treats a 409 from the Worker as a refusal', async () => {
      const readBack = vi.fn<PqSwitchActions['readBack']>();
      await commitWith(
        stubActions({
          commit: vi.fn().mockRejectedValue(
            Object.assign(new Error('The device list changed.'), {
              name: 'E2eeApiError',
              status: 409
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
