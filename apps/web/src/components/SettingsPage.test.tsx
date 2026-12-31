import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState, type ComponentProps } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  defaultAppSettings,
  loadLocalAppSettings,
  saveLocalAppSettings
} from '../lib/appSettings';
import { APP_BUILD, appBuildDetail, appBuildLabel } from '../lib/appBuild';
import {
  KERNEL_BUILD,
  kernelBuildDetail,
  kernelBuildLabel
} from '../lib/kernelBuild';
import {
  BUILT_IN_ASSISTANT_CONSENT_VERSION,
  toUserId,
  type AppSettings,
  type AppSettingsResponse,
  type HealthResponse
} from '@openzcad/shared';
import { openExternalUrl } from '../lib/desktopBridge';
import type * as DesktopBridge from '../lib/desktopBridge';
import { SettingsPage } from './SettingsPage';
import { POINTER_CONTROL_GROUPS } from '../lib/controlReference';
import { api } from '../lib/api';
import { modalHoldsKeyboard, useModalFocus } from '../lib/useModalFocus';
import { updateSettingsViewState } from '../lib/settingsViewState';
import {
  TOOL_NAMES_STORAGE_KEY,
  resetInspectPaletteForTests
} from '../lib/inspectPalette';
import { loadAssistantStatus } from '../lib/assistantStream';
import { resetBuiltInAssistantConsentStore } from '../lib/assistant/builtInAssistantConsent';

vi.mock('../lib/assistantStream', () => ({
  loadAssistantStatus: vi.fn()
}));

// The desktop app opens external links through native code.
vi.mock('../lib/desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<typeof DesktopBridge>()),
  openExternalUrl: vi.fn()
}));

// Account loads storage usage for a signed-in profile; no test reaches a server.
const storageUsage = {
  projectCount: 3,
  documentBytes: 2_048,
  revisionBytes: 1_024,
  revisionCount: 4,
  projectStorageBytes: 3_072,
  documentLimitBytes: 10 * 1_048_576,
  maxRevisionsPerProject: 20,
  artifactBytes: 5 * 1_048_576,
  artifactCount: 2,
  artifactLimitBytes: 100 * 1_048_576,
  trashedProjectCount: 0,
  storageBytes: 3_072 + 5 * 1_048_576,
  storageLimitBytes: 100 * 1_048_576
};

beforeEach(() => {
  vi.spyOn(api, 'storageUsage').mockResolvedValue(storageUsage);
  vi.mocked(loadAssistantStatus).mockImplementation(
    () => new Promise(() => {})
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderSettings(
  health: HealthResponse | null = null,
  overrides: Partial<ComponentProps<typeof SettingsPage>> = {}
) {
  return render(settingsElement(health, overrides));
}

function settingsElement(
  health: HealthResponse | null = null,
  overrides: Partial<ComponentProps<typeof SettingsPage>> = {}
) {
  return (
    <SettingsPage
      settings={defaultAppSettings()}
      cloudFunctionsEnabled={true}
      accountState={null}
      authConfig={null}
      authConfigStatus="unavailable"
      health={health}
      session={null}
      busy={false}
      message=""
      onChange={vi.fn()}
      onCloudFunctionsEnabledChange={vi.fn()}
      onSaveCredential={vi.fn()}
      onDeleteCredential={vi.fn()}
      onTestAssistant={vi.fn()}
      onRequestLoginCode={vi.fn()}
      onVerifyLoginCode={vi.fn()}
      onRefreshAuthConfig={vi.fn()}
      onStartDesktopLogin={vi.fn()}
      onDesktopAuthorizationCodeChange={vi.fn()}
      onApproveDesktopLogin={vi.fn()}
      onLogout={vi.fn()}
      onDeleteCloudData={vi.fn()}
      onReset={vi.fn()}
      onApplyViewportDefaults={vi.fn()}
      onExportDiagnostics={vi.fn()}
      onExportInteractionLog={vi.fn()}
      onDismissProjectInvitation={vi.fn()}
      onClose={vi.fn()}
      {...overrides}
    />
  );
}

describe('device-key sign-out choice', () => {
  const session = {
    userId: toUserId('user_sign_out_keys'),
    displayName: 'person',
    mode: 'email-code' as const
  };

  it('reports an unreadable key store without signing out and permits retry', async () => {
    const store = await import('../lib/e2ee/deviceStore');
    vi.spyOn(store, 'hasStoredDevice')
      .mockRejectedValueOnce(new Error('IndexedDB unavailable'))
      .mockResolvedValue(true);
    const onLogout = vi.fn();
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'account', session, onLogout });
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /could not check/i
    );
    expect(onLogout).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(
      await screen.findByRole('button', { name: 'Remove device keys' })
    ).toBeEnabled();
    expect(onLogout).not.toHaveBeenCalled();
  });

  it('says that saved projects stay readable when the keys are removed', async () => {
    const store = await import('../lib/e2ee/deviceStore');
    vi.spyOn(store, 'hasStoredDevice').mockResolvedValue(true);
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'account', session });
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    const choice = (
      await screen.findByRole('button', { name: 'Remove device keys' })
    ).closest('[role="alert"]')!;
    expect(choice).toHaveTextContent(
      /projects already saved on this device stay on it and can still be opened/i
    );
    expect(choice).toHaveTextContent(/doesn’t delete them/i);
  });

  it('keeps a failed removal visible and retries the explicit choice before logout', async () => {
    const store = await import('../lib/e2ee/deviceStore');
    vi.spyOn(store, 'hasStoredDevice').mockResolvedValue(true);
    let signedOut = false;
    const remove = vi
      .fn()
      .mockRejectedValueOnce(new Error('Deletion aborted'))
      .mockResolvedValue(undefined);
    const onLogout = vi.fn(
      async (choice?: { userId: string; keepDevice?: boolean }) => {
        if (choice?.keepDevice === false) await remove();
        signedOut = true;
      }
    );
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'account', session, onLogout });
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    await user.click(
      await screen.findByRole('button', { name: 'Remove device keys' })
    );
    expect(
      await screen.findByText(/could not complete sign-out/i)
    ).toBeVisible();
    expect(signedOut).toBe(false);
    expect(
      screen.getByRole('button', { name: 'Remove device keys' })
    ).toBeEnabled();
    await user.click(
      screen.getByRole('button', { name: 'Remove device keys' })
    );
    await waitFor(() => expect(signedOut).toBe(true));
    expect(remove).toHaveBeenCalledTimes(2);
    expect(onLogout.mock.calls).toEqual([
      [{ userId: session.userId, keepDevice: false }],
      [{ userId: session.userId, keepDevice: false }]
    ]);
    expect(
      screen.queryByRole('button', { name: 'Remove device keys' })
    ).toBeNull();
  });

  it('withdraws the prompt when another account replaces the one that opened it', async () => {
    const store = await import('../lib/e2ee/deviceStore');
    vi.spyOn(store, 'hasStoredDevice').mockResolvedValue(true);
    const onLogout = vi.fn();
    const other = { ...session, userId: toUserId('user_sign_out_other') };
    const user = userEvent.setup();
    const view = renderSettings(null, {
      initialSection: 'account',
      session,
      onLogout
    });
    await user.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(
      await screen.findByRole('button', { name: 'Remove device keys' })
    ).toBeEnabled();
    const rerender = (current: typeof session) =>
      view.rerender(
        settingsElement(null, {
          initialSection: 'account',
          session: current,
          onLogout
        })
      );
    rerender(other);
    expect(
      screen.queryByRole('button', { name: 'Remove device keys' })
    ).toBeNull();
    // The prompt does not come back for the account that opened it either.
    rerender(session);
    expect(
      screen.queryByRole('button', { name: 'Remove device keys' })
    ).toBeNull();
    expect(onLogout).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'does not sign out a replacement account after a pending device lookup returns %s',
    async (hasDevice) => {
      const store = await import('../lib/e2ee/deviceStore');
      let finish!: (value: boolean) => void;
      const lookup = vi.spyOn(store, 'hasStoredDevice').mockReturnValue(
        new Promise<boolean>((resolve) => {
          finish = resolve;
        })
      );
      const onLogout = vi.fn();
      const user = userEvent.setup();
      const view = renderSettings(null, {
        initialSection: 'account',
        session,
        onLogout
      });
      await user.click(screen.getByRole('button', { name: 'Sign out' }));
      await waitFor(() => expect(lookup).toHaveBeenCalledWith(session.userId));
      view.rerender(
        settingsElement(null, {
          initialSection: 'account',
          session: {
            ...session,
            userId: toUserId('user_sign_out_replacement')
          },
          onLogout
        })
      );
      finish(hasDevice);
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Sign out' })).toBeEnabled()
      );
      expect(onLogout).not.toHaveBeenCalled();
      expect(
        screen.queryByRole('button', { name: 'Remove device keys' })
      ).toBeNull();
    }
  );

  it('binds direct sign-out without device keys to the inspected account', async () => {
    const store = await import('../lib/e2ee/deviceStore');
    vi.spyOn(store, 'hasStoredDevice').mockResolvedValue(false);
    const onLogout = vi.fn();
    renderSettings(null, { initialSection: 'account', session, onLogout });
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Sign out' }));
    await waitFor(() =>
      expect(onLogout).toHaveBeenCalledExactlyOnceWith({
        userId: session.userId
      })
    );
  });

  it.each([true, false])(
    'disables repeated actions while the %s device-key choice completes',
    async (keepDevice) => {
      const store = await import('../lib/e2ee/deviceStore');
      vi.spyOn(store, 'hasStoredDevice').mockResolvedValue(true);
      let finish!: () => void;
      const onLogout = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
      );
      const user = userEvent.setup();
      renderSettings(null, { initialSection: 'account', session, onLogout });
      await user.click(screen.getByRole('button', { name: 'Sign out' }));
      await user.click(
        await screen.findByRole('button', {
          name: keepDevice ? 'Keep unlocked' : 'Remove device keys'
        })
      );
      expect(onLogout).toHaveBeenCalledExactlyOnceWith({
        userId: session.userId,
        keepDevice
      });
      for (const name of [
        'Sign out',
        'Keep unlocked',
        'Remove device keys',
        'Cancel'
      ])
        expect(screen.getByRole('button', { name })).toBeDisabled();
      finish();
      await waitFor(() =>
        expect(
          screen.queryByRole('button', { name: 'Remove device keys' })
        ).toBeNull()
      );
    }
  );
});

/**
 * Settings wired the way App wires it: every change comes back as the new
 * `settings`, so a field sees its own commits as it would in the app.
 */
function renderStatefulSettings(
  overrides: Partial<ComponentProps<typeof SettingsPage>> = {}
) {
  const commits: AppSettings[] = [];
  function Harness() {
    const [settings, setSettings] = useState(defaultAppSettings);
    return (
      <SettingsPage
        settings={settings}
        cloudFunctionsEnabled={true}
        accountState={null}
        authConfig={null}
        authConfigStatus="unavailable"
        health={null}
        session={null}
        busy={false}
        message=""
        onChange={(next) => {
          commits.push(next);
          setSettings(next);
        }}
        onCloudFunctionsEnabledChange={vi.fn()}
        onSaveCredential={vi.fn()}
        onDeleteCredential={vi.fn()}
        onTestAssistant={vi.fn()}
        onRequestLoginCode={vi.fn()}
        onVerifyLoginCode={vi.fn()}
        onRefreshAuthConfig={vi.fn()}
        onStartDesktopLogin={vi.fn()}
        onDesktopAuthorizationCodeChange={vi.fn()}
        onApproveDesktopLogin={vi.fn()}
        onLogout={vi.fn()}
        onDeleteCloudData={vi.fn()}
        onReset={vi.fn()}
        onApplyViewportDefaults={vi.fn()}
        onExportDiagnostics={vi.fn()}
        onExportInteractionLog={vi.fn()}
        onDismissProjectInvitation={vi.fn()}
        onClose={vi.fn()}
        {...overrides}
      />
    );
  }
  render(<Harness />);
  return {
    commits,
    latest: () => commits.at(-1) ?? defaultAppSettings()
  };
}

describe('settings number fields', () => {
  /**
   * Bound straight to the setting, every keystroke through an out-of-range
   * value was put back: "12" in a 4–24 field left 10, and "0.5" in linear
   * snap saved 1.5.
   */
  it('accepts a value whose first digit is below the floor', async () => {
    const user = userEvent.setup();
    const { latest } = renderStatefulSettings({ initialSection: 'sketching' });
    const tolerance = screen.getByLabelText('Sketch snap tolerance');

    await user.clear(tolerance);
    await user.type(tolerance, '12');
    expect(tolerance).toHaveValue('12');
    expect(latest().sketching.snapTolerancePx).toBe(12);
    await user.tab();
    expect(tolerance).toHaveValue('12');
    expect(latest().sketching.snapTolerancePx).toBe(12);
  });

  it('types a fractional linear snap without corrupting it', async () => {
    const user = userEvent.setup();
    const { latest } = renderStatefulSettings({ initialSection: 'sketching' });
    const linear = screen.getByLabelText('Linear snap increment');

    await user.clear(linear);
    await user.type(linear, '0.5');
    await user.tab();
    expect(linear).toHaveValue('0.5');
    expect(latest().sketching.linearSnap).toBe(0.5);
  });

  it('takes a decimal comma, and keeps an entry it cannot read with the reason', async () => {
    const user = userEvent.setup();
    const { latest } = renderStatefulSettings({ initialSection: 'sketching' });
    const linear = screen.getByLabelText('Linear snap increment');

    await user.clear(linear);
    await user.type(linear, '2,5');
    await user.tab();
    expect(linear).toHaveValue('2.5');
    expect(latest().sketching.linearSnap).toBe(2.5);

    // 1.234 or 1234: both are in this field's range.
    await user.clear(linear);
    await user.type(linear, '1,234');
    await user.tab();
    expect(linear).toHaveValue('1,234');
    expect(linear).toHaveAttribute('aria-invalid', 'true');
    // Nor is the 1.23 on the way to it kept.
    expect(latest().sketching.linearSnap).toBe(2.5);
    expect(
      screen.getByText('1,234 could mean 1.234 or 1234. Type one of those.')
    ).toHaveAttribute('role', 'status');
  });

  it('clamps an out-of-range tolerance on blur to the value storage keeps', async () => {
    const user = userEvent.setup();
    const { latest } = renderStatefulSettings({ initialSection: 'sketching' });
    const tolerance = screen.getByLabelText('Sketch snap tolerance');

    await user.clear(tolerance);
    await user.type(tolerance, '500');
    // Still being typed: shown as typed, never committed out of range.
    expect(tolerance).toHaveValue('500');
    expect(latest().sketching.snapTolerancePx).toBeLessThanOrEqual(24);
    await user.tab();

    expect(tolerance).toHaveValue('24');
    expect(latest().sketching.snapTolerancePx).toBe(24);
    // What the page shows is what a reload reads back, not the default.
    window.localStorage.clear();
    saveLocalAppSettings(latest());
    expect(loadLocalAppSettings().sketching.snapTolerancePx).toBe(24);
  });

  // I69 (13 November review): 500 became 24 with nothing said, and no field
  // showed its range.
  it('shows each field’s range and says when a value was pulled to a bound', async () => {
    const user = userEvent.setup();
    renderStatefulSettings({ initialSection: 'sketching' });
    const tolerance = screen.getByLabelText('Sketch snap tolerance');
    expect(tolerance).toHaveAccessibleDescription(/^\d+ px – 24 px$/);

    await user.clear(tolerance);
    await user.type(tolerance, '500');
    await user.tab();
    expect(
      screen.getByText('500 px is above the maximum, so it is set to 24 px.')
    ).toHaveAttribute('role', 'status');

    // The next keystroke takes the note away; an in-range value says nothing.
    await user.clear(tolerance);
    await user.type(tolerance, '12');
    await user.tab();
    expect(screen.queryByText(/is above the maximum/)).toBeNull();
    expect(screen.queryByText(/is below the minimum/)).toBeNull();
  });

  it('says when a value was raised to the minimum', async () => {
    const user = userEvent.setup();
    renderStatefulSettings({ initialSection: 'sketching' });
    const linear = screen.getByLabelText('Linear snap increment');
    await user.clear(linear);
    await user.type(linear, '0');
    await user.tab();
    expect(linear).toHaveValue('0.001');
    expect(
      screen.getByText('0 is below the minimum, so it is set to 0.001.')
    ).toBeVisible();
  });

  // I69/I11: the linear snap is in the open project's units, and now says so.
  it('names the linear snap’s unit from the open project', () => {
    renderSettings(null, {
      initialSection: 'sketching',
      documentUnits: 'inch'
    });
    const linear = screen.getByLabelText('Linear snap increment');
    expect(linear.closest('.settings-unit-input')).toHaveTextContent('in');
    expect(linear).toHaveAccessibleDescription('0.001 in – 10,000 in');
    expect(screen.getByText('In this project’s units.')).toBeVisible();
  });

  it('leaves the linear snap unitless from the start screen', () => {
    renderSettings(null, { initialSection: 'sketching' });
    expect(screen.getByText('In each project’s own units.')).toBeVisible();
    expect(
      screen.getByLabelText('Linear snap increment')
    ).toHaveAccessibleDescription('0.001 – 10,000');
  });

  it('does not offer the angular snap no tool reads yet', () => {
    renderSettings(null, { initialSection: 'sketching' });
    expect(screen.queryByLabelText('Angular snap increment')).toBeNull();
  });

  it.each([
    { label: 'Sketch snap tolerance', key: 'snapTolerancePx', value: 4.5 },
    { label: 'Linear snap increment', key: 'linearSnap', value: 2.25 }
  ] as const)(
    'preserves fractional $label through storage',
    async ({ label, key, value }) => {
      const user = userEvent.setup();
      const { latest } = renderStatefulSettings({
        initialSection: 'sketching'
      });
      const field = screen.getByLabelText(label);

      await user.clear(field);
      await user.type(field, String(value));
      expect(latest().sketching[key]).toBe(value);
      await user.tab();
      expect(field).toHaveValue(String(value));
      expect(latest().sketching[key]).toBe(value);
      window.localStorage.clear();
      saveLocalAppSettings(latest());
      expect(loadLocalAppSettings().sketching[key]).toBe(value);
    }
  );

  it('restores the setting when a field is left empty', async () => {
    const user = userEvent.setup();
    const { latest } = renderStatefulSettings({ initialSection: 'sketching' });
    const tolerance = screen.getByLabelText('Sketch snap tolerance');
    const before = latest().sketching.snapTolerancePx;

    await user.clear(tolerance);
    expect(tolerance).toHaveValue('');
    await user.tab();
    expect(tolerance).toHaveValue(String(before));
    expect(latest().sketching.snapTolerancePx).toBe(before);
  });

  it('steps the output budget from the value it holds', () => {
    const personal = defaultAppSettings();
    personal.assistant.credentialSource = 'personal';
    renderSettings(null, { settings: personal, initialSection: 'assistant' });

    // A number input's step grid starts at `min`: a 1024 floor with a 1024
    // step sent the arrow keys from the 32000 default to 32768.
    const budget = screen.getByLabelText('Output budget (tokens)');
    const held = personal.assistant.maxOutputTokens;
    expect(budget).toHaveValue(String(held));
    fireEvent.keyDown(budget, { key: 'ArrowUp' });
    expect(budget).toHaveValue(String(held + 1000));
  });
});

describe('settings layout choice', () => {
  it('names the phone layout plainly, as the iOS app ships it', () => {
    // "Phone (preview)" and "Phone is an early preview." outlived the
    // preview (N13); the choice is still this device's alone.
    renderSettings(null, { initialSection: 'appearance' });
    const layout = screen.getByRole('radiogroup', { name: 'Layout' });
    expect(
      within(layout)
        .getAllByRole('radio')
        .map((radio) => radio.closest('label')?.textContent)
    ).toEqual(['Automatic', 'Phone', 'Tablet', 'Full']);
    expect(screen.getByText('This device only.')).toBeInTheDocument();
    expect(screen.queryByText(/preview/i)).toBeNull();
  });
});

describe('settings tool names', () => {
  afterEach(() => {
    resetInspectPaletteForTests();
    localStorage.removeItem(TOOL_NAMES_STORAGE_KEY);
  });

  it('shows touch tool names on demand by default, or always, on this device', () => {
    // A device habit beside the touch rows: it never reaches the account.
    const onChange = vi.fn();
    renderSettings(null, { initialSection: 'controls', onChange });
    const names = screen.getByRole('radiogroup', { name: 'Tool names' });
    const radios = within(names).getAllByRole('radio');
    expect(radios.map((radio) => radio.closest('label')?.textContent)).toEqual([
      'On demand',
      'Always show'
    ]);
    expect(radios[0]).toBeChecked();
    fireEvent.click(radios[1]!);
    expect(localStorage.getItem(TOOL_NAMES_STORAGE_KEY)).toBe('always');
    expect(within(names).getAllByRole('radio')[1]).toBeChecked();
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('settings navigation', () => {
  it('lets Appearance break only at its syllable in the phone rail', async () => {
    renderSettings();
    const button = await screen.findByRole('button', { name: 'Appearance' });
    // Shown with a soft hyphen, so a rail narrower than the word breaks it
    // as "Appear-" over "ance" rather than at an arbitrary letter; the
    // button keeps the plain name.
    expect(button.querySelector('span')?.textContent).toBe('Appear­ance');
    expect(button).toHaveAccessibleName('Appearance');
  });

  it('opens on the heading without focusing the active nav item or close button', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const onClose = vi.fn();
    renderSettings(null, { onClose });

    expect(screen.getByRole('heading', { name: 'Settings' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'General' })).not.toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onClose).not.toHaveBeenCalled();
  });

  // The same owner-mounted focus hook and delayed body as App's overlay.
  function SettingsDialog({
    initiallyOpen,
    loaded
  }: {
    initiallyOpen: boolean;
    loaded: boolean;
  }) {
    const [open, setOpen] = useState(initiallyOpen);
    const dialogRef = useRef<HTMLDivElement>(null);
    useModalFocus(dialogRef, { enabled: open, autoFocus: true });
    return (
      <>
        <button type="button" onClick={() => setOpen(true)}>
          Open Settings
        </button>
        {open && (
          <div
            ref={dialogRef}
            role="dialog"
            aria-label="Settings"
            tabIndex={-1}
          >
            {loaded && settingsElement(null, { onClose: () => setOpen(false) })}
          </div>
        )}
      </>
    );
  }

  it.each([
    { initiallyOpen: true, loaded: true },
    { initiallyOpen: true, loaded: false },
    { initiallyOpen: false, loaded: true },
    { initiallyOpen: false, loaded: false }
  ])(
    'keeps modal keyboard navigation on open/restore (restored: $initiallyOpen, ready: $loaded)',
    async ({ initiallyOpen, loaded }) => {
      const user = userEvent.setup();
      window.localStorage.clear();
      if (initiallyOpen) {
        updateSettingsViewState({ open: true, activeSection: 'account' });
      }
      const { rerender } = render(
        <SettingsDialog initiallyOpen={initiallyOpen} loaded={loaded} />
      );
      const opener = screen.getByText('Open Settings');
      if (!initiallyOpen) await user.click(opener);

      expect(opener).toHaveAttribute('inert');
      expect(modalHoldsKeyboard()).toBe(true);
      if (!loaded) {
        expect(screen.getByRole('dialog', { name: 'Settings' })).toHaveFocus();
        rerender(<SettingsDialog initiallyOpen={initiallyOpen} loaded />);
      }

      await waitFor(() =>
        expect(screen.getByRole('heading', { name: 'Settings' })).toHaveFocus()
      );
      const activeSection = screen.getByRole('button', {
        name: initiallyOpen ? 'Account' : 'General'
      });
      expect(activeSection).toHaveAttribute('aria-current', 'page');
      expect(activeSection).not.toHaveFocus();
      await user.keyboard('{Enter}');
      expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();

      await user.tab();
      expect(
        screen.getByRole('textbox', { name: 'Find a setting' })
      ).toHaveFocus();
      await user.tab({ shift: true });
      const navigation = screen.getByRole('navigation');
      const lastSection = within(navigation).getAllByRole('button').at(-1)!;
      expect(lastSection).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(lastSection).toHaveAttribute('aria-current', 'page');
      expect(lastSection).toHaveFocus();

      // Cycling from the first Tab stop still wraps within the dialog.
      const brand = screen.getByRole('button', { name: /OpenZCAD/ });
      brand.focus();
      await user.tab({ shift: true });
      expect(screen.getByRole('dialog')).toContainElement(
        document.activeElement as HTMLElement
      );
      expect(brand).not.toHaveFocus();
      await user.tab();
      expect(brand).toHaveFocus();

      await user.keyboard('{Escape}');
      expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
      expect(modalHoldsKeyboard()).toBe(false);
      expect(opener).not.toHaveAttribute('inert');
      if (!initiallyOpen) expect(opener).toHaveFocus();
    }
  );

  it('clears a search with Escape before Escape closes Settings', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    const onClose = vi.fn();
    renderSettings(null, { onClose });
    const search = screen.getByLabelText('Find a setting');

    await user.type(search, 'snap');
    await user.keyboard('{Escape}');
    expect(search).toHaveValue('');
    expect(onClose).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  it('shows no section while a search matches nothing', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    renderSettings();
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'General'
    );

    await user.type(screen.getByLabelText('Find a setting'), 'zzzz');

    expect(screen.queryByRole('heading', { level: 2 })).toBeNull();
    expect(screen.getByText(/Clear the search to see all/)).toBeVisible();
  });

  it('puts the way back in the head’s corner, outside the scrolling page', () => {
    window.localStorage.clear();
    renderSettings(null, { initialSection: 'viewport' });
    const back = screen.getByRole('button', {
      name: 'Close settings and go back to workspace'
    });
    // Where the library's and the workspace's Settings button sits.
    expect(back.closest('.corner-slot')).not.toBeNull();
    expect(back.closest('.settings-head')).not.toBeNull();
    // The head is not inside the page that scrolls, so neither moves.
    expect(back.closest('.settings-content')).toBeNull();
    expect(back.closest('.settings-nav')).toBeNull();
  });

  it('names the way back after what is behind Settings', () => {
    window.localStorage.clear();
    const view = renderSettings(null, { initialSection: 'viewport' });
    expect(
      screen.getByRole('button', {
        name: 'Close settings and go back to workspace'
      })
    ).toBeVisible();
    expect(
      screen.getByRole('button', { name: 'Apply defaults to current view' })
    ).toBeEnabled();
    view.unmount();

    renderSettings(null, { initialSection: 'viewport', workspaceOpen: false });
    expect(
      screen.getByRole('button', {
        name: 'Close settings and go back to projects'
      })
    ).toBeVisible();
    // No project is open, so there is no view to apply the defaults to.
    expect(
      screen.getByRole('button', { name: 'Apply defaults to current view' })
    ).toBeDisabled();
    expect(screen.getByText(/Open a project to apply/)).toBeVisible();
  });

  it('does not call a profile it could not load connected', () => {
    const session = {
      userId: toUserId('user_footer'),
      displayName: 'person',
      email: 'person@example.com',
      mode: 'email-code' as const
    };
    const view = renderSettings(null, {
      authConfigStatus: 'ready',
      session,
      accountState: null
    });
    expect(screen.getByText('Cloud profile unavailable')).toBeVisible();
    view.unmount();

    renderSettings(null, {
      authConfigStatus: 'ready',
      session,
      accountState: {
        settings: defaultAppSettings(),
        revision: 1,
        synced: true,
        credential: { stored: false, storageAvailable: true },
        effectiveAssistant: {
          configured: false,
          source: 'deployment',
          provider: 'openrouter',
          model: '',
          reasoningEffort: 'provider-default'
        }
      }
    });
    expect(screen.getByText('Cloud profile connected')).toBeVisible();
  });
});

describe('assistant status while a save is on its way', () => {
  const session = {
    userId: toUserId('user_assistant'),
    displayName: 'Assistant user',
    email: 'assistant@example.com',
    mode: 'email-code' as const
  };
  function account(
    saved: AppSettings,
    effectiveAssistant: AppSettingsResponse['effectiveAssistant']
  ): AppSettingsResponse {
    return {
      settings: saved,
      revision: 1,
      synced: true,
      credential: { stored: false, storageAvailable: true },
      effectiveAssistant
    };
  }

  it('never shows the personal model under Built-in before the save answers', () => {
    const saved = defaultAppSettings();
    saved.assistant.enabled = true;
    saved.assistant.credentialSource = 'personal';
    saved.assistant.model = 'openai/gpt-6-luna';
    const shown = structuredClone(saved);
    shown.assistant.credentialSource = 'deployment';
    renderSettings(null, {
      settings: shown,
      initialSection: 'assistant',
      session,
      accountState: account(saved, {
        configured: false,
        source: 'personal',
        provider: 'openrouter',
        model: 'openai/gpt-6-luna',
        reasoningEffort: 'high'
      })
    });

    expect(screen.getByText('Built-in assistant')).toBeVisible();
    expect(screen.getByText('Loading…')).toBeVisible();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
    expect(screen.queryByText(/gpt-6-luna/)).not.toBeInTheDocument();
  });

  it('does not flash Unavailable when the assistant is switched on', () => {
    const saved = defaultAppSettings();
    saved.assistant.enabled = false;
    const shown = structuredClone(saved);
    shown.assistant.enabled = true;
    renderSettings(null, {
      settings: shown,
      initialSection: 'assistant',
      session,
      accountState: account(saved, {
        configured: false,
        source: 'deployment',
        provider: 'openrouter',
        model: 'deployment-model',
        reasoningEffort: 'high'
      })
    });

    expect(screen.getByText('Loading…')).toBeVisible();
    expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
  });

  it('accepts the endpoint the Worker stored for the one typed', () => {
    const saved = defaultAppSettings();
    saved.assistant.enabled = true;
    saved.assistant.credentialSource = 'personal';
    saved.assistant.provider = 'responses-compatible';
    saved.assistant.model = 'endpoint-model';
    saved.assistant.baseUrl = 'https://models.example.com/v1/responses';
    const shown = structuredClone(saved);
    shown.assistant.baseUrl = 'https://Models.Example.com/v1/responses#top';
    renderSettings(null, {
      settings: shown,
      initialSection: 'assistant',
      session,
      accountState: account(saved, {
        configured: true,
        source: 'personal',
        provider: 'responses-compatible',
        model: 'endpoint-model',
        reasoningEffort: 'high'
      })
    });

    expect(screen.queryByText('Checking…')).not.toBeInTheDocument();
    expect(screen.getByText(/Configured · endpoint-model/)).toBeVisible();
  });

  it('checks a personal connection again rather than naming the old model', () => {
    const saved = defaultAppSettings();
    saved.assistant.enabled = true;
    saved.assistant.credentialSource = 'personal';
    saved.assistant.model = 'old-model';
    const shown = structuredClone(saved);
    shown.assistant.model = 'new-model';
    renderSettings(null, {
      settings: shown,
      initialSection: 'assistant',
      session,
      accountState: account(saved, {
        configured: true,
        source: 'personal',
        provider: 'openrouter',
        model: 'old-model',
        reasoningEffort: 'high'
      })
    });

    expect(screen.getByText('Checking…')).toBeVisible();
    expect(screen.queryByText(/old-model/)).not.toBeInTheDocument();
  });
});

describe('assistant data disclosure', () => {
  it('does not promise free access when a restricted deployment denies the account', () => {
    const settings = defaultAppSettings();
    settings.assistant.enabled = true;
    renderSettings(null, {
      settings,
      initialSection: 'assistant',
      session: {
        userId: toUserId('user_restricted'),
        displayName: 'Restricted user',
        email: 'restricted@example.com',
        mode: 'email-code'
      },
      accountState: {
        settings,
        revision: 1,
        synced: true,
        credential: { stored: false, storageAvailable: true },
        effectiveAssistant: {
          configured: false,
          source: 'deployment',
          provider: 'openrouter',
          model: 'minimax/minimax-m3.1-flash:free',
          reasoningEffort: 'high'
        }
      }
    });
    expect(screen.getByText('Unavailable')).toBeVisible();
    expect(
      screen.queryByText(/Free to use, with usage limits/)
    ).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /That provider’s data policy decides whether it keeps them or uses them for training/
      )
    ).toBeVisible();
  });

  it.each(['openai', 'responses-compatible'] as const)(
    'discloses the effective %s deployment provider instead of OpenRouter',
    (provider) => {
      const settings = defaultAppSettings();
      renderSettings(null, {
        initialSection: 'assistant',
        accountState: {
          settings,
          revision: 1,
          synced: true,
          credential: { stored: false, storageAvailable: true },
          effectiveAssistant: {
            configured: true,
            source: 'deployment',
            provider,
            model: 'deployment-model',
            reasoningEffort: 'high'
          }
        }
      });

      expect(screen.queryByText(/OpenRouter/)).not.toBeInTheDocument();
      expect(
        screen.queryByText(/Free to use, with usage limits/)
      ).not.toBeInTheDocument();
      if (provider === 'openai') {
        expect(
          screen.getByText(/OpenAI, which may keep them for safety/)
        ).toHaveTextContent(
          'does not train on them unless this deployment’s operator opts in'
        );
        expect(
          screen.getByRole('link', { name: 'OpenAI API data policies' })
        ).toHaveAttribute(
          'href',
          'https://developers.openai.com/api/docs/guides/your-data'
        );
      } else {
        expect(
          screen.getByText(/this deployment’s AI provider, which may keep them/)
        ).toHaveTextContent('Ask its operator which policies apply.');
        expect(
          screen.queryByRole('link', { name: /data policies/ })
        ).not.toBeInTheDocument();
      }
    }
  );

  it('holds the data notice while loading, without flashing fallback copy', async () => {
    let finishRead!: (
      result: Awaited<ReturnType<typeof loadAssistantStatus>>
    ) => void;
    vi.mocked(loadAssistantStatus).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRead = resolve;
        })
    );
    const { rerender } = renderSettings(null, { initialSection: 'assistant' });
    const signal = vi.mocked(loadAssistantStatus).mock.calls.at(-1)?.[0];
    expect(screen.getByText('Loading…')).toBeVisible();
    expect(
      screen.getByRole('status', { name: 'Loading assistant data policies' })
    ).toBeVisible();
    expect(screen.queryByText(/Ask its operator/)).toBeNull();
    expect(
      screen.queryByText('Status appears when the server is reachable.')
    ).toBeNull();
    expect(screen.queryByText('Not configured')).toBeNull();
    expect(screen.queryByRole('link', { name: /data policies/ })).toBeNull();

    const settings = defaultAppSettings();
    rerender(
      settingsElement(null, {
        initialSection: 'assistant',
        accountState: {
          settings,
          revision: 1,
          synced: true,
          credential: { stored: false, storageAvailable: true },
          effectiveAssistant: {
            configured: false,
            source: 'deployment',
            provider: 'openrouter',
            model: 'openai/gpt-5-luna',
            reasoningEffort: 'high'
          }
        }
      })
    );
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.getByText('Off')).toBeVisible();
    expect(
      screen.getByText('openrouter · openai/gpt-5-luna · high reasoning')
    ).toBeVisible();
    expect(
      screen.getByRole('link', { name: 'OpenRouter data policies' })
    ).toBeVisible();
    expect(screen.queryByText(/Ask its operator/)).toBeNull();
    // One notice and no hidden sizing copy, which left an empty band
    // below the policy when the free-model line was absent.
    expect(
      document.querySelectorAll('.settings-assistant-data .settings-notice')
    ).toHaveLength(1);
    expect(document.querySelector('[data-copy]')).toBeNull();
    expect(signal?.aborted).toBe(true);
    await act(async () => {
      finishRead({
        configured: true,
        provider: 'openai',
        model: 'stale-model',
        reasoningEffort: 'high'
      });
    });
    expect(screen.queryByText(/stale-model/)).toBeNull();
    expect(
      screen.getByRole('link', { name: 'OpenRouter data policies' })
    ).toBeVisible();
  });

  it('keeps the unreachable message and generic policy after the server fails', async () => {
    vi.mocked(loadAssistantStatus).mockRejectedValue(new Error('Offline'));
    renderSettings(null, { initialSection: 'assistant' });
    expect(
      await screen.findByText('Status appears when the server is reachable.')
    ).toBeVisible();
    expect(screen.getByText('Unavailable')).toBeVisible();
    expect(screen.getByText(/Ask its operator/)).toBeVisible();
    expect(screen.queryByText('Loading…')).toBeNull();
    expect(screen.queryByText(/OpenRouter/)).toBeNull();
  });

  it('loads the deployment policy even when no account settings arrive', async () => {
    vi.mocked(loadAssistantStatus).mockResolvedValue({
      configured: false,
      source: 'deployment',
      provider: 'openai',
      model: 'gpt-5-luna',
      reasoningEffort: 'high'
    });
    renderSettings(null, { initialSection: 'assistant' });
    expect(
      await screen.findByRole('link', { name: 'OpenAI API data policies' })
    ).toBeVisible();
    expect(screen.getByText('Off')).toBeVisible();
    expect(screen.queryByText(/Ask its operator/)).toBeNull();
  });

  it.each([
    { enabled: false, configured: false, badge: 'Off' },
    { enabled: false, configured: true, badge: 'Off' },
    { enabled: true, configured: true, badge: 'Configured' },
    { enabled: true, configured: false, badge: 'Unavailable' }
  ])(
    'labels enabled=$enabled and configured=$configured as $badge',
    ({ enabled, configured, badge }) => {
      const settings = defaultAppSettings();
      settings.assistant.enabled = enabled;
      renderSettings(null, {
        settings,
        initialSection: 'assistant',
        accountState: {
          settings,
          revision: 1,
          synced: true,
          credential: { stored: false, storageAvailable: true },
          effectiveAssistant: {
            configured,
            source: 'deployment',
            provider: 'openrouter',
            model: 'deployment-model',
            reasoningEffort: 'high'
          }
        }
      });
      expect(screen.getByText(badge)).toBeVisible();
      expect(screen.queryByText('Not configured')).toBeNull();
    }
  );

  it('shows that the configured built-in model is unavailable for the open encrypted project', async () => {
    const settings = defaultAppSettings();
    settings.assistant.enabled = true;
    vi.mocked(loadAssistantStatus).mockResolvedValue({
      configured: true,
      source: 'deployment',
      provider: 'openrouter',
      model: 'nvidia/nemotron-3.5-super-vl:free',
      reasoningEffort: 'high',
      encryptedProjectUnsupported: true
    });
    renderSettings(null, {
      settings,
      initialSection: 'assistant',
      encryptedProjectOpen: true
    });
    expect(
      await screen.findByText('Unavailable for encrypted projects')
    ).toBeVisible();
    expect(screen.queryByText('Configured')).toBeNull();
  });

  it('explains the free built-in model and data use, then keeps the personal model option', async () => {
    const user = userEvent.setup();
    const settings = defaultAppSettings();
    renderStatefulSettings({
      initialSection: 'assistant',
      accountState: {
        settings,
        revision: 1,
        synced: true,
        credential: { stored: false, storageAvailable: true },
        effectiveAssistant: {
          configured: true,
          source: 'deployment',
          provider: 'openrouter',
          model: 'minimax/minimax-m3.1-flash:free',
          reasoningEffort: 'high'
        }
      }
    });

    expect(screen.getByText(/Free to use, with usage limits/)).toBeVisible();
    expect(
      screen.getByText(
        /That provider’s data policy decides whether it keeps them or uses them for training/
      )
    ).toBeVisible();
    expect(
      screen.getByText(/Your prompts, conversation, model context/)
    ).toHaveTextContent(
      'Free to use, with usage limits. Your prompts, conversation, model context and attachments go to OpenRouter'
    );
    expect(
      screen.getByRole('link', { name: 'OpenRouter data policies' })
    ).toHaveAttribute(
      'href',
      'https://openrouter.ai/docs/guides/privacy/provider-logging'
    );
    await user.click(screen.getByRole('radio', { name: 'Personal token' }));
    expect(screen.getByLabelText('AI provider')).toBeVisible();
    expect(screen.getByLabelText('AI model')).toBeVisible();
    expect(screen.getByLabelText('Personal API token')).toBeVisible();
    expect(
      screen.getByText(/Your provider’s data retention, training policies/)
    ).toBeVisible();
    expect(
      screen.queryByText(/Free to use, with usage limits/)
    ).not.toBeInTheDocument();
  });
});

describe('built-in AI on a zero-data-retention route', () => {
  const zdrStatus = {
    configured: true,
    source: 'deployment' as const,
    provider: 'openrouter' as const,
    model: 'thinkingmachines/inkling-2-mini',
    reasoningEffort: 'high',
    zeroDataRetention: true as const
  };

  it('says what zero data retention covers, and never that the provider may train', () => {
    const settings = defaultAppSettings();
    settings.assistant.enabled = true;
    renderSettings(null, {
      settings,
      initialSection: 'assistant',
      accountState: {
        settings,
        revision: 1,
        synced: true,
        credential: { stored: false, storageAvailable: true },
        effectiveAssistant: zdrStatus
      }
    });
    expect(screen.getByText(/under zero data retention/)).toHaveTextContent(
      'go to the model’s host through OpenRouter, under zero data retention: the host doesn’t store them or the replies, or train on them. OpenRouter processes each request in transit to pass it on.'
    );
    expect(screen.queryByText(/training/)).toBeNull();
    expect(screen.queryByText(/may keep/)).toBeNull();
    expect(
      screen.queryByText(/Don’t send anything confidential/)
    ).not.toBeInTheDocument();
  });

  const optInSession = {
    userId: toUserId('user_opt_in'),
    displayName: 'person',
    mode: 'email-code' as const
  };

  it('changes the one-time opt-in in its own record, never the settings', async () => {
    resetBuiltInAssistantConsentStore();
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue({
      consent: 'unasked',
      version: 0,
      updatedAt: null,
      revision: 0,
      ticket: 'ticket-0'
    });
    let revision = 0;
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockImplementation(async ({ consent }) => {
        // A decline needs no revision: the server bumps whatever it holds.
        revision += 1;
        return {
          consent,
          version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
          updatedAt: 1,
          revision,
          ticket: `ticket-${revision}`
        };
      });
    const user = userEvent.setup();
    const { commits } = renderStatefulSettings({
      initialSection: 'assistant',
      session: optInSession,
      accountState: {
        settings: defaultAppSettings(),
        revision: 1,
        synced: true,
        credential: { stored: false, storageAvailable: true },
        effectiveAssistant: zdrStatus
      }
    });
    const toggle = screen.getByRole('checkbox', {
      name: 'Send requests to the built-in AI'
    });
    expect(await screen.findByText(/Not asked yet/)).toBeVisible();
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(save).toHaveBeenLastCalledWith({
      consent: 'allowed',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      accountId: 'user_opt_in',
      expectedRevision: 0,
      ticket: 'ticket-0'
    });
    await user.click(toggle);
    expect(await screen.findByText(/Not allowed/)).toBeVisible();
    // "Don't use AI" carries no revision; it presents the ticket the page
    // holds, which the server needs only where the account has no record
    // (review round 6).
    expect(save).toHaveBeenLastCalledWith({
      consent: 'declined',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      accountId: 'user_opt_in',
      ticket: 'ticket-1'
    });
    // A whole-settings save never carries the answer: the toggle changed
    // no setting at all.
    expect(commits).toEqual([]);
  });

  // Review round 2, finding 4, as round 5 settles it: an opt-out is off on
  // this device at once, shows Saving… and then the save error, and Try
  // again sends the opt-out again.
  it('turns the switch off at once on an opt-out, shows a failed save, and Try again resends it', async () => {
    resetBuiltInAssistantConsentStore();
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue({
      consent: 'allowed',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
      updatedAt: 1,
      revision: 3,
      ticket: 'ticket-3'
    });
    let finish!: () => void;
    const save = vi
      .spyOn(api, 'saveAssistantDataConsent')
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = () =>
              resolve({
                consent: 'declined',
                version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
                updatedAt: 2,
                revision: 4,
                ticket: 'ticket-4'
              });
          })
      );
    const user = userEvent.setup();
    renderSettings(null, {
      session: optInSession,
      initialSection: 'assistant'
    });
    const toggle = screen.getByRole('checkbox', {
      name: 'Send requests to the built-in AI'
    });
    await waitFor(() => expect(toggle).toBeChecked());
    await user.click(toggle);
    expect(
      await screen.findByText(/stays off on this device and nothing is sent/)
    ).toBeVisible();
    // Off here although the server still holds "allowed".
    expect(toggle).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    // While it saves, neither the switch nor Try again takes another answer.
    await waitFor(() => expect(toggle).toBeDisabled());
    expect(screen.getByText(/Saving “Don’t use AI”…/)).toBeVisible();
    finish();
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(save.mock.calls.map(([body]) => body.consent)).toEqual([
      'declined',
      'declined'
    ]);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  // Review round 4, finding 5: a failed read is never final.
  it('offers Reload after the answer could not be read, and reads it again', async () => {
    resetBuiltInAssistantConsentStore();
    const read = vi
      .spyOn(api, 'getAssistantDataConsent')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        consent: 'allowed',
        version: BUILT_IN_ASSISTANT_CONSENT_VERSION,
        updatedAt: 1,
        revision: 1,
        ticket: 'ticket-1'
      });
    const user = userEvent.setup();
    renderSettings(null, {
      session: optInSession,
      initialSection: 'assistant'
    });
    const toggle = screen.getByRole('checkbox', {
      name: 'Send requests to the built-in AI'
    });
    expect(await screen.findByText(/Couldn’t check/)).toBeVisible();
    expect(toggle).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Reload' }));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(toggle).toBeEnabled();
    expect(read).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('button', { name: 'Reload' })).toBeNull();
  });

  it('asks again when the opt-in copy changes', async () => {
    resetBuiltInAssistantConsentStore();
    vi.spyOn(api, 'getAssistantDataConsent').mockResolvedValue({
      consent: 'allowed',
      version: BUILT_IN_ASSISTANT_CONSENT_VERSION - 1,
      updatedAt: 1,
      revision: 1
    });
    renderSettings(null, {
      session: optInSession,
      initialSection: 'assistant'
    });
    expect(await screen.findByText(/Not asked yet/)).toBeVisible();
    expect(
      screen.getByRole('checkbox', { name: 'Send requests to the built-in AI' })
    ).not.toBeChecked();
  });
});

describe('settings accessible names', () => {
  it('start each control name with its visible title', async () => {
    const user = userEvent.setup();
    const personal = defaultAppSettings();
    personal.assistant.credentialSource = 'personal';
    renderSettings(null, { settings: personal, initialSection: 'controls' });

    expect(
      screen.getByRole('checkbox', { name: 'Zoom toward the pointer' })
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'AI Assistant' }));
    expect(screen.getByLabelText('Output budget (tokens)')).toBeInTheDocument();
    expect(
      screen.getByLabelText('Request timeout (seconds)')
    ).toBeInTheDocument();
    expect(screen.getByLabelText('Personal API token')).toBeInTheDocument();
  });

  it('shows the token visibility state to sighted users too', async () => {
    const user = userEvent.setup();
    const personal = defaultAppSettings();
    personal.assistant.credentialSource = 'personal';
    renderSettings(null, { settings: personal, initialSection: 'assistant' });

    const reveal = screen.getByRole('button', { name: 'Show token' });
    expect(reveal).toHaveAttribute('title', 'Show token');
    await user.click(reveal);
    const conceal = screen.getByRole('button', { name: 'Hide token' });
    expect(conceal).toHaveAttribute('title', 'Hide token');
  });
});

describe('settings offline mode', () => {
  it('keeps local features available and removes cloud-only surfaces', async () => {
    const user = userEvent.setup();
    const onCloudFunctionsEnabledChange = vi.fn();
    renderSettings(null, {
      cloudFunctionsEnabled: false,
      onCloudFunctionsEnabledChange
    });

    expect(screen.getByText('Offline mode')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'AI Assistant' })).toBeNull();
    expect(
      screen.queryByRole('checkbox', { name: 'AI assistant' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Project sharing' })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Saving' }));
    expect(screen.getByText('Local autosave')).toBeInTheDocument();
    expect(screen.getByText('Always on')).toBeInTheDocument();
    expect(
      screen.getByRole('checkbox', { name: 'Cloud autosave' })
    ).toBeDisabled();
    expect(
      screen.getByRole('spinbutton', {
        name: 'Cloud autosave delay in seconds'
      })
    ).toBeDisabled();

    // Account stays reachable offline, holding only the way back: the cloud
    // switch, never the sign-in, sharing, or storage it would block.
    await user.click(screen.getByRole('button', { name: 'Account' }));
    expect(screen.getByText(/Cloud features are off/)).toBeInTheDocument();
    expect(
      screen.queryByRole('checkbox', { name: 'Project sharing' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'Storage' })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('checkbox', { name: 'Cloud features' }));
    expect(onCloudFunctionsEnabledChange).toHaveBeenCalledWith(true);
  });
});

describe('settings viewport copy', () => {
  it('describes navigation as desktop CAD does, without naming products', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Controls' }));
    expect(screen.getByText('Pan matches desktop CAD.')).toBeInTheDocument();
    expect(
      screen.getByText('Off zooms toward the middle of the view.')
    ).toBeInTheDocument();
  });
});

describe('settings controls section', () => {
  it('opens on one keyboard header, not a banner stacked above it', async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();

    await user.click(screen.getByRole('button', { name: 'Controls' }));

    expect(screen.queryByText('Shortcuts are fixed and context-aware.')).toBe(
      null
    );
    const headers = container.querySelectorAll('.settings-group-head');
    // The remappable keys under one header; the 3D mouse, the keys that
    // keep one meaning everywhere and the pointer fold under one line.
    expect([...headers].map((header) => header.textContent)).toEqual([
      'Navigation',
      expect.stringContaining('Keyboard'),
      expect.stringContaining('3D mouse'),
      'SpaceMouse keys',
      expect.stringContaining('Fixed keys'),
      'Mouse & pointer'
    ]);
    const fold = screen
      .getByText('3D mouse and key reference')
      .closest('details');
    expect(fold).not.toHaveAttribute('open');
    expect(fold).toContainElement(headers[2] as HTMLElement);
    expect(fold).toContainElement(headers[5] as HTMLElement);
    expect(
      screen.getByRole('button', { name: 'Reset all shortcuts' })
    ).toBeDisabled();
    // The banner's guidance lives on beside the one header.
    expect(headers[1]).toHaveTextContent('Pause while you type');
  });
});

describe('settings control reference details', () => {
  it('shows each binding’s explanation from a button, not only a tooltip', async () => {
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'controls' });
    // The reference sits under the section's fold.
    await user.click(screen.getByText('3D mouse and key reference'));

    const pointer = POINTER_CONTROL_GROUPS[0];
    const sample = pointer.items[0];
    const toggle = screen.getByRole('button', {
      name: `Details for ${pointer.title}`
    });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(sample.detail)).toBeNull();

    // Reachable by keyboard: focus it and press Enter.
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText(sample.detail)).toBeVisible();
    // The name does not change with the state.
    expect(toggle).toHaveAccessibleName(`Details for ${pointer.title}`);

    await user.click(toggle);
    expect(screen.queryByText(sample.detail)).toBeNull();
  });
});

describe('settings assistant section', () => {
  it('keeps the master toggle on the AI Assistant page while disabled', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, { onChange });

    expect(
      screen.queryByRole('checkbox', { name: 'AI assistant' })
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'AI Assistant' }));

    const toggle = screen.getByRole('checkbox', { name: 'AI assistant' });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);
    expect(onChange).toHaveBeenCalledOnce();
    expect(onChange.mock.calls[0]?.[0].assistant.enabled).toBe(true);
  });

  function personalAssistantState(
    lastValidatedAt?: string
  ): AppSettingsResponse {
    const settings = defaultAppSettings();
    settings.assistant.enabled = true;
    settings.assistant.credentialSource = 'personal';
    return {
      settings,
      revision: 1,
      synced: true,
      credential: {
        stored: true,
        hint: '••••test',
        updatedAt: '2026-08-30T12:00:00.000Z',
        ...(lastValidatedAt ? { lastValidatedAt } : {}),
        storageAvailable: true
      },
      effectiveAssistant: {
        configured: true,
        source: 'personal',
        provider: 'openrouter',
        model: 'openai/gpt-5.6-sol',
        reasoningEffort: 'high'
      }
    };
  }

  it('disables Off for always-thinking Anthropic models', () => {
    const accountState = personalAssistantState();
    accountState.settings.assistant.provider = 'anthropic';
    accountState.settings.assistant.model = 'claude-opus-5-5';
    renderSettings(null, {
      settings: accountState.settings,
      accountState,
      initialSection: 'assistant'
    });
    expect(screen.getByRole('option', { name: 'Off' })).toBeDisabled();
  });

  it('resets Off when editing the Anthropic model to an unsupported one', async () => {
    const user = userEvent.setup();
    const accountState = personalAssistantState();
    accountState.settings.assistant.provider = 'anthropic';
    accountState.settings.assistant.model = 'claude-sonnet-5-5';
    accountState.settings.assistant.reasoningEffort = 'off';
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, {
      settings: accountState.settings,
      accountState,
      initialSection: 'assistant',
      onChange
    });
    await user.clear(screen.getByRole('textbox', { name: 'AI model' }));
    expect(onChange.mock.calls.at(-1)?.[0].assistant.reasoningEffort).toBe(
      'provider-default'
    );
  });

  it('selects Anthropic with its official endpoint and Claude default', async () => {
    const user = userEvent.setup();
    const accountState = personalAssistantState();
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, {
      settings: accountState.settings,
      accountState,
      initialSection: 'assistant',
      session: {
        userId: toUserId('user_provider_switch'),
        displayName: 'person',
        mode: 'email-code'
      },
      onChange
    });
    await user.type(
      screen.getByLabelText('Personal API token'),
      'test-other-provider-token'
    );
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'AI provider' }),
      'anthropic'
    );
    expect(screen.getByLabelText('Personal API token')).toHaveValue('');
    expect(onChange).toHaveBeenCalledOnce();
    const next = onChange.mock.calls[0]![0];
    expect(next.assistant).toMatchObject({
      provider: 'anthropic',
      model: 'claude-sonnet-5-5',
      baseUrl: ''
    });
    expect(
      screen.queryByRole('textbox', { name: 'AI API endpoint' })
    ).toBeNull();
  });

  it('labels an untested saved credential as configured, not ready', () => {
    const accountState = personalAssistantState();
    renderSettings(null, {
      settings: accountState.settings,
      accountState,
      initialSection: 'assistant',
      session: {
        userId: toUserId('user_ai'),
        displayName: 'person',
        email: 'person@example.com',
        mode: 'email-code'
      }
    });

    expect(screen.getByText(/Configured · openai\/gpt-5.6-sol/)).toHaveClass(
      'settings-state',
      'warning'
    );
    expect(screen.queryByText(/Ready · openai\/gpt-5.6-sol/)).toBeNull();
  });

  it('labels a credential validated only after a completed test', () => {
    const accountState = personalAssistantState('2026-08-30T12:01:00.000Z');
    renderSettings(null, {
      settings: accountState.settings,
      accountState,
      initialSection: 'assistant',
      session: {
        userId: toUserId('user_ai'),
        displayName: 'person',
        email: 'person@example.com',
        mode: 'email-code'
      }
    });

    expect(screen.getByText(/Validated · openai\/gpt-5.6-sol/)).toHaveClass(
      'settings-state',
      'good'
    );
  });
});

describe('settings advanced section', () => {
  it('reports the kernel build the app was compiled against', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Advanced' }));

    expect(screen.getByText('Kernel version')).toBeInTheDocument();
    const value = screen.getByTitle(kernelBuildDetail(KERNEL_BUILD));
    expect(value).toHaveTextContent(kernelBuildLabel(KERNEL_BUILD));
    // The abbreviated commit is what the row shows; the full one is the
    // tooltip, so a defect report can carry an unambiguous sha.
    expect(value.textContent).toMatch(/^Remus /);
  });

  it('reports the app version beside the kernel build', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Advanced' }));

    expect(screen.getByText('App version')).toBeInTheDocument();
    const value = screen.getByTitle(appBuildDetail(APP_BUILD));
    expect(value).toHaveTextContent(appBuildLabel(APP_BUILD));
    expect(value.textContent).toMatch(/^OpenZCAD /);
  });

  it('keeps only the two versions and About OpenZCAD in About this build', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole('button', { name: 'Advanced' }));

    expect(screen.getByText('About this build')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'About' })).toHaveAttribute(
      'aria-haspopup',
      'dialog'
    );
    for (const title of [
      'Geometry kernel',
      'Document authority',
      'Exports',
      'Settings schema',
      'Cloud project storage'
    ]) {
      expect(screen.queryByText(title)).toBeNull();
    }
  });

  it('regenerates project thumbnails from the library, with progress', async () => {
    const user = userEvent.setup();
    const onRegenerateThumbnails = vi.fn();
    const view = renderSettings(null, {
      workspaceOpen: false,
      onRegenerateThumbnails
    });
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    await user.click(screen.getByRole('button', { name: 'Regenerate' }));
    expect(onRegenerateThumbnails).toHaveBeenCalledTimes(1);

    view.rerender(
      settingsElement(null, {
        workspaceOpen: false,
        onRegenerateThumbnails,
        thumbnailRegeneration: { done: 3, total: 40 }
      })
    );
    expect(screen.getByRole('button', { name: 'Redrawing…' })).toBeDisabled();
    // A live region: progress, then the result, are announced.
    expect(screen.getByText('Redrawing 3 of 40…')).toHaveAttribute(
      'role',
      'status'
    );

    view.rerender(
      settingsElement(null, {
        workspaceOpen: false,
        onRegenerateThumbnails,
        thumbnailRegenerationNote: 'Redrew 40 project cards.'
      })
    );
    expect(screen.getByText('Redrew 40 project cards.')).toBeInTheDocument();
  });

  it('asks to leave an open project before regenerating thumbnails', async () => {
    const user = userEvent.setup();
    renderSettings(null, {
      workspaceOpen: true,
      onRegenerateThumbnails: vi.fn()
    });
    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    expect(screen.getByRole('button', { name: 'Regenerate' })).toBeDisabled();
    expect(
      screen.getByText('Go back to your projects to run it.')
    ).toBeInTheDocument();
  });

  it('finds Regenerate project thumbnails by searching for thumbnails', async () => {
    const user = userEvent.setup();
    renderSettings(null, {
      workspaceOpen: false,
      onRegenerateThumbnails: vi.fn()
    });
    const field = screen.getByLabelText('Find a setting');
    await user.type(field, 'thumbnails');
    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(
      screen.getByRole('button', { name: 'Regenerate' })
    ).toBeInTheDocument();
    // Settings restores the last search; leave none for the next test.
    await user.clear(field);
  });

  it('turns the frame rate overlay on, off by default', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderSettings(null, { onChange });

    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    const toggle = screen.getByRole('checkbox', {
      name: 'Frame rate overlay'
    });
    expect(toggle).not.toBeChecked();
    await user.click(toggle);

    const next = onChange.mock.calls[0]![0] as AppSettings;
    expect(next.experiments.frameRateOverlay).toBe(true);
    // The neighbouring switch in the same group is carried, not reset.
    expect(next.experiments.directManipulation).toBe(true);
  });

  it('offers the support exports that left the File menu', async () => {
    const user = userEvent.setup();
    const onExportDiagnostics = vi.fn();
    const onExportInteractionLog = vi.fn();
    renderSettings(null, { onExportDiagnostics, onExportInteractionLog });

    await user.click(screen.getByRole('button', { name: 'Advanced' }));
    await user.click(
      screen.getByRole('button', { name: 'Export diagnostics' })
    );
    await user.click(
      screen.getByRole('button', { name: 'Export interaction log' })
    );

    expect(onExportDiagnostics).toHaveBeenCalledOnce();
    expect(onExportInteractionLog).toHaveBeenCalledOnce();
  });

  it('exports diagnostics only with a project open, the log always', async () => {
    // From the start screen there is no project to take a snapshot of; the
    // interaction log is the device's, and needs none.
    const user = userEvent.setup();
    renderSettings(null, { workspaceOpen: false });

    await user.click(screen.getByRole('button', { name: 'Advanced' }));

    expect(
      screen.getByRole('button', { name: 'Export diagnostics' })
    ).toBeDisabled();
    expect(
      screen.getByText(/^Open a project to export a sanitized snapshot/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Export interaction log' })
    ).toBeEnabled();
  });

  it('finds the support exports by searching for troubleshooting', async () => {
    const user = userEvent.setup();
    renderSettings();

    const field = screen.getByLabelText('Find a setting');
    await user.type(field, 'troubleshooting');

    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(
      screen.getByRole('button', { name: 'Export diagnostics' })
    ).toBeInTheDocument();
    // Settings restores the last search; leave none for the next test.
    await user.clear(field);
  });

  it('finds the frame rate overlay by searching for fps', async () => {
    const user = userEvent.setup();
    renderSettings();

    const field = screen.getByLabelText('Find a setting');
    await user.type(field, 'fps');

    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(
      screen.getByRole('checkbox', { name: 'Frame rate overlay' })
    ).toBeInTheDocument();
    // Settings restores the last search; leave none for the next test.
    await user.clear(field);
  });

  it('finds it by searching for the kernel', async () => {
    const user = userEvent.setup();
    renderSettings();

    // Searching jumps to the only matching section, so the row is reachable
    // without knowing it lives under "Advanced".
    await user.type(screen.getByLabelText('Find a setting'), 'kernel version');

    expect(screen.getByRole('button', { name: 'Advanced' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(
      screen.getByText('Kernel version', { selector: '.setting-title' })
    ).toBeInTheDocument();
  });

  /**
   * Production QA UI-04: below 580px the field used to be hidden, so a filter
   * typed in a wider window left the rail on its matches with no way out, and
   * a separate clear button stood in for it. The field now stays at every
   * width (13 November review, I70; settings.spec.ts checks it at 390px), so
   * the field itself is the way out, and the stand-in is gone.
   */
  it('leaves an active filter from the field itself, with no stand-in button', async () => {
    const user = userEvent.setup();
    // Start unfiltered: Settings restores the last search it was left on.
    window.localStorage.clear();
    renderSettings();
    const rail = screen.getByRole('complementary', {
      name: 'Settings sections'
    });
    const sectionsBefore = within(rail).getAllByRole('button').length;

    const field = screen.getByLabelText('Find a setting');
    await user.type(field, 'snap');
    expect(within(rail).getAllByRole('button').length).toBeLessThan(
      sectionsBefore
    );
    expect(
      screen.queryByRole('button', { name: /^Clear the filter/ })
    ).not.toBeInTheDocument();

    await user.clear(field);
    expect(within(rail).getAllByRole('button')).toHaveLength(sectionsBefore);
  });
});

describe('settings desktop account section', () => {
  it('explains browser-only analytics without offering a desktop consent control', () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {}
    });
    try {
      renderSettings(null, { initialSection: 'privacy' });
      expect(
        screen.queryByRole('checkbox', { name: 'Optional usage analytics' })
      ).toBeNull();
      expect(
        screen.getByText(/This desktop app sends no usage events/)
      ).toBeVisible();
    } finally {
      delete (window as Window & { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__;
    }
  });
  // iPhone audit #8: the native apps say where records live as Saving
  // does, on this device, not in a browser or its tab.
  it('says local data and the activity log stay on this device in a native app', () => {
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {}
    });
    try {
      const { unmount } = renderSettings(null, { initialSection: 'privacy' });
      expect(
        screen.getByText('Stays on this device until you empty Trash.')
      ).toBeVisible();
      expect(screen.queryByText(/this browser/)).toBeNull();
      unmount();
      renderSettings(null, { initialSection: 'activity' });
      expect(
        screen.getByText(
          'Kept on this device, never sent. Only recent errors outlast the session.'
        )
      ).toBeVisible();
      expect(screen.queryByText(/this tab|this browser/)).toBeNull();
    } finally {
      delete (window as Window & { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__;
    }
  });

  it('says local data and the activity log stay in this browser on the web', () => {
    const { unmount } = renderSettings(null, { initialSection: 'privacy' });
    expect(
      screen.getByText('Stays in this browser until you empty Trash.')
    ).toBeVisible();
    unmount();
    renderSettings(null, { initialSection: 'activity' });
    expect(
      screen.getByText(
        'Kept in this browser, never sent. Only recent errors outlast the session.'
      )
    ).toBeVisible();
    expect(screen.queryByText(/this tab/)).toBeNull();
  });

  it('turns project sharing off from the account section', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    renderSettings(null, { initialSection: 'account', onChange });

    await user.click(screen.getByRole('checkbox', { name: 'Project sharing' }));

    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ collaboration: { enabled: false } })
    );
  });

  it('offers the secure browser handoff when native auth is ready', async () => {
    const user = userEvent.setup();
    const onStartDesktopLogin = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(window, '__TAURI_INTERNALS__', {
      configurable: true,
      value: {}
    });

    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          desktopAuthEnabled: true
        },
        authConfigStatus: 'ready',
        onStartDesktopLogin
      });

      expect(screen.getByText('Sign in with your browser')).toBeInTheDocument();
      expect(screen.getByText(/macOS stores only/)).toBeInTheDocument();
      await user.click(
        screen.getByRole('button', { name: 'Continue in browser' })
      );
      expect(onStartDesktopLogin).toHaveBeenCalledOnce();
    } finally {
      delete (window as Window & { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__;
    }
  });

  // The refusal stood beside the page's heading, 270px above the form.
  it('says under the email field that no code was sent', async () => {
    const user = userEvent.setup();
    const onRequestLoginCode = vi
      .fn()
      .mockRejectedValue(
        Object.assign(new Error('Authentication required.'), { status: 401 })
      );
    renderSettings(null, {
      initialSection: 'account',
      authConfigStatus: 'ready',
      authConfig: {
        mode: 'email-code',
        emailCodeEnabled: true,
        turnstileSiteKey: 'site-key',
        qaTurnstileBypassEmail: 'qa@esau.bot'
      },
      onRequestLoginCode
    });
    const email = screen.getByLabelText('Email address');
    await user.type(email, 'qa@esau.bot');
    await user.click(screen.getByRole('button', { name: 'Email me a code' }));
    const alert = await screen.findByText(
      'We couldn’t send a code. Try again.'
    );
    expect(alert).toHaveAttribute('role', 'alert');
    expect(email).toHaveAccessibleDescription(alert.textContent);
    await user.type(email, 'x');
    expect(screen.queryByText(/couldn’t send a code/)).toBeNull();
  });

  it('puts the caret in the email field when a Sign in button opened it', () => {
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: query.includes('pointer: fine'),
          media: query,
          addEventListener: () => undefined,
          removeEventListener: () => undefined
        }) as unknown as MediaQueryList
    );
    renderSettings(null, {
      initialSection: 'account',
      signInRequested: true,
      authConfigStatus: 'ready',
      authConfig: {
        mode: 'email-code',
        emailCodeEnabled: true,
        turnstileSiteKey: 'site-key'
      }
    });
    expect(screen.getByLabelText('Email address')).toHaveFocus();
  });

  it('uses the provisioned QA capability only for its email, including resend', async () => {
    const user = userEvent.setup();
    const timeouts = vi.spyOn(window, 'setTimeout');
    const onRequestLoginCode = vi.fn().mockResolvedValue({
      challengeId: 'qa-challenge',
      expiresInSeconds: 600
    });
    const turnstile = {
      render: vi.fn(() => 'widget-qa'),
      remove: vi.fn(),
      reset: vi.fn()
    };
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: turnstile
    });
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);
    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfigStatus: 'ready',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key',
          qaTurnstileBypassEmail: 'qa@esau.bot'
        },
        onRequestLoginCode
      });
      const email = screen.getByLabelText('Email address');
      await user.type(email, 'other@example.com');
      expect(
        screen.getByRole('button', { name: 'Email me a code' })
      ).toBeDisabled();
      expect(
        screen.queryByText('QA security check enabled for this browser.')
      ).not.toBeInTheDocument();
      await user.clear(email);
      await user.type(email, 'QA@ESAU.BOT');
      expect(
        screen.getByText('QA security check enabled for this browser.')
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Email me a code' }));
      expect(onRequestLoginCode).toHaveBeenCalledWith(
        'QA@ESAU.BOT',
        'qa-cookie'
      );
      expect(await screen.findByLabelText('Email sign-in code')).toHaveFocus();
      expect(screen.getByRole('button', { name: 'Sign in' })).toBeDisabled();
      const resendTimer = timeouts.mock.calls.find(
        (call) => call[1] === 30_000
      )?.[0];
      expect(typeof resendTimer).toBe('function');
      await act(async () => {
        if (typeof resendTimer === 'function') resendTimer();
      });
      await user.click(
        screen.getByRole('button', { name: 'Didn’t get the code?' })
      );
      await user.click(screen.getByRole('button', { name: 'Send a new code' }));
      expect(onRequestLoginCode).toHaveBeenCalledTimes(2);
      expect(onRequestLoginCode).toHaveBeenLastCalledWith(
        'QA@ESAU.BOT',
        'qa-cookie'
      );
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  it('restores Turnstile when the server refuses a stale QA capability', async () => {
    const user = userEvent.setup();
    const onRequestLoginCode = vi
      .fn()
      .mockRejectedValue(new Error('The security check expired.'));
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: {
        render: vi.fn(() => 'widget-stale'),
        remove: vi.fn(),
        reset: vi.fn()
      }
    });
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);
    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfigStatus: 'ready',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key',
          qaTurnstileBypassEmail: 'qa@esau.bot'
        },
        onRequestLoginCode
      });
      await user.type(screen.getByLabelText('Email address'), 'qa@esau.bot');
      expect(
        screen.getByText('QA security check enabled for this browser.')
      ).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Email me a code' }));
      await waitFor(() =>
        expect(
          screen.queryByText('QA security check enabled for this browser.')
        ).not.toBeInTheDocument()
      );
      expect(
        screen.getByRole('button', { name: 'Email me a code' })
      ).toBeDisabled();
      expect(screen.getByText('Security check ready.')).toBeInTheDocument();
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  it('keeps all six digits when a copied code is pasted with whitespace', async () => {
    const user = userEvent.setup();
    const onVerifyLoginCode = vi.fn().mockResolvedValue(undefined);
    const turnstile = {
      render: vi.fn(
        (
          _container: HTMLElement,
          options: { callback(token: string): void }
        ) => {
          options.callback('turnstile-token');
          return 'widget-1';
        }
      ),
      remove: vi.fn(),
      reset: vi.fn()
    };
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: turnstile
    });
    // Stands in for the loaded Turnstile script so the widget does not fetch it.
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);

    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key'
        },
        authConfigStatus: 'ready',
        onRequestLoginCode: vi.fn().mockResolvedValue({
          challengeId: 'challenge-1',
          expiresInSeconds: 600
        }),
        onVerifyLoginCode
      });

      await user.type(
        screen.getByLabelText('Email address'),
        'person@example.com'
      );
      await user.click(screen.getByRole('button', { name: 'Email me a code' }));
      const codeField = await screen.findByLabelText('Email sign-in code');
      // A selection copied from the email often carries a leading or
      // trailing space or line break. A length cap on the field cut the
      // pasted text before the digit filter ran and dropped the last digit.
      await user.click(codeField);
      await user.paste(' 730418\n');
      expect(codeField).toHaveValue('730418');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(onVerifyLoginCode).toHaveBeenCalledWith('challenge-1', '730418');
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  it('says a refused sign-in code at the field', async () => {
    // 13 November review I4: the refusal showed only in small mono text
    // beside the Settings title, and the field had no error state.
    const user = userEvent.setup();
    const refused = Object.assign(new Error('That sign-in code is invalid.'), {
      status: 400
    });
    const onVerifyLoginCode = vi.fn().mockRejectedValue(refused);
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: {
        render: vi.fn(
          (
            _container: HTMLElement,
            options: { callback(token: string): void }
          ) => {
            options.callback('turnstile-token');
            return 'widget-1';
          }
        ),
        remove: vi.fn(),
        reset: vi.fn()
      }
    });
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);
    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key'
        },
        authConfigStatus: 'ready',
        onRequestLoginCode: vi.fn().mockResolvedValue({
          challengeId: 'challenge-1',
          expiresInSeconds: 600
        }),
        onVerifyLoginCode
      });
      await user.type(
        screen.getByLabelText('Email address'),
        'person@example.com'
      );
      await user.click(screen.getByRole('button', { name: 'Email me a code' }));
      const codeField = await screen.findByLabelText('Email sign-in code');
      await user.type(codeField, '111111');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(codeField).toHaveAttribute('aria-invalid'));
      expect(codeField).toHaveAccessibleDescription(
        'That sign-in code is invalid.'
      );
      // The refused code is cleared (I81), so the next digit is the edit.
      await user.type(codeField, '1');
      expect(codeField).not.toHaveAttribute('aria-invalid');
      expect(codeField).not.toHaveAccessibleDescription();
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  // Design review I81: no Resend, a placeholder that looked typed, and a
  // wrong code left in the field.
  it('clears a wrong code, uses a neutral placeholder and offers a new code after a wait', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const onVerifyLoginCode = vi
      .fn()
      .mockRejectedValue(new Error('That sign-in code is invalid.'));
    const onRequestLoginCode = vi
      .fn()
      .mockResolvedValueOnce({
        challengeId: 'challenge-1',
        expiresInSeconds: 600
      })
      .mockResolvedValueOnce({
        challengeId: 'challenge-2',
        expiresInSeconds: 600
      });
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: {
        render: vi.fn(
          (
            _container: HTMLElement,
            options: { callback(token: string): void }
          ) => {
            options.callback('turnstile-token');
            return 'widget-1';
          }
        ),
        remove: vi.fn(),
        reset: vi.fn()
      }
    });
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);
    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key'
        },
        authConfigStatus: 'ready',
        onRequestLoginCode,
        onVerifyLoginCode
      });
      await user.type(
        screen.getByLabelText('Email address'),
        'person@example.com'
      );
      await user.click(screen.getByRole('button', { name: 'Email me a code' }));
      const codeField = await screen.findByLabelText('Email sign-in code');
      expect(codeField).toHaveAttribute('placeholder', '6-digit code');
      await user.type(codeField, '123456');
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      await waitFor(() => expect(codeField).toHaveValue(''));
      expect(codeField).toHaveFocus();

      // The resend check stays folded until asked for, so no unanswered
      // "Verify you are human" sits under Sign in.
      expect(
        screen.queryByRole('button', { name: /^Send a new code/ })
      ).toBeNull();
      const more = screen.getByRole('button', {
        name: 'Didn’t get the code?'
      });
      expect(more).toHaveAttribute('aria-expanded', 'false');
      await user.click(more);
      expect(more).toHaveAttribute('aria-expanded', 'true');
      expect(
        screen.getByRole('button', { name: /^Send a new code/ })
      ).toBeDisabled();
      await act(async () => {
        vi.advanceTimersByTime(30_000);
      });
      const resend = await screen.findByRole('button', {
        name: 'Send a new code'
      });
      await waitFor(() => expect(resend).toBeEnabled());
      await user.click(resend);
      expect(onRequestLoginCode).toHaveBeenLastCalledWith(
        'person@example.com',
        'turnstile-token'
      );
      await user.type(
        await screen.findByLabelText('Email sign-in code'),
        '654321'
      );
      await user.click(screen.getByRole('button', { name: 'Sign in' }));
      expect(onVerifyLoginCode).toHaveBeenLastCalledWith(
        'challenge-2',
        '654321'
      );
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
      vi.useRealTimers();
    }
  });

  // Sign-in design review: the email field masked itself as a password
  // field on blur, hiding the address and blocking password-manager fill,
  // and Sign in sat small beside an equal-weight "Use another email".
  it('keeps the sign-in email plain and fillable and makes Sign in the one button', async () => {
    const user = userEvent.setup();
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: {
        render: vi.fn(
          (
            _container: HTMLElement,
            options: { callback(token: string): void }
          ) => {
            options.callback('turnstile-token');
            return 'widget-1';
          }
        ),
        remove: vi.fn(),
        reset: vi.fn()
      }
    });
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);
    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key'
        },
        authConfigStatus: 'ready',
        onRequestLoginCode: vi.fn().mockResolvedValue({
          challengeId: 'challenge-1',
          expiresInSeconds: 600
        }),
        onVerifyLoginCode: vi.fn()
      });
      const email = screen.getByRole('textbox', { name: 'Email address' });
      expect(email).toHaveAttribute('type', 'email');
      expect(email).toHaveAttribute('autocomplete', 'username');
      expect(email).toHaveAttribute('name', 'email');
      await user.type(email, 'person@example.com');
      await user.tab();
      // Blurred, it still shows what was typed.
      expect(email).toHaveAttribute('type', 'email');
      expect(email).toHaveValue('person@example.com');

      await user.click(screen.getByRole('button', { name: 'Email me a code' }));
      const codeField = await screen.findByLabelText('Email sign-in code');
      await waitFor(() => expect(codeField).toHaveFocus());
      const signIn = screen.getByRole('button', { name: 'Sign in' });
      expect(signIn).toHaveClass('primary');
      // A direct child of the controls column, drawn as wide as the field,
      // not one of a pair in a button row.
      expect(signIn.parentElement).toHaveClass('settings-auth-controls');
      const back = screen.getByRole('button', { name: 'Use another email' });
      expect(back).toHaveClass('settings-auth-link');
      expect(back).not.toHaveClass('primary');
      expect(back).not.toHaveClass('secondary');
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  it('links the privacy policy from the email sign-in form', () => {
    Object.defineProperty(window, 'turnstile', {
      configurable: true,
      value: {
        render: vi.fn(() => 'widget-1'),
        remove: vi.fn(),
        reset: vi.fn()
      }
    });
    // Stands in for the loaded Turnstile script so the widget does not fetch it.
    const script = document.createElement('script');
    script.dataset.openzcadTurnstile = 'true';
    document.head.append(script);
    try {
      renderSettings(null, {
        initialSection: 'account',
        authConfig: {
          mode: 'email-code',
          emailCodeEnabled: true,
          turnstileSiteKey: 'site-key'
        },
        authConfigStatus: 'ready'
      });
      const form = screen
        .getByRole('button', { name: 'Email me a code' })
        .closest('form')!;
      const link = within(form).getByRole('link', { name: 'Privacy policy' });
      expect(link).toHaveAttribute('href', '/privacy');
      // A new tab: following it must not drop an unsaved workspace.
      expect(link).toHaveAttribute('target', '_blank');
      expect(link).toHaveAttribute('rel', 'noreferrer');
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  it('requires an explicit approval before connecting the desktop app', async () => {
    const onApproveDesktopLogin = vi.fn().mockResolvedValue(undefined);

    renderSettings(null, {
      initialSection: 'account',
      session: {
        userId: toUserId('user_desktop'),
        displayName: 'person',
        email: 'person@example.com',
        mode: 'email-code'
      },
      desktopAuthorizationAttempt: 'attempt-1234567890',
      desktopAuthorizationCode: '',
      onDesktopAuthorizationCodeChange: vi.fn(),
      onApproveDesktopLogin
    });

    expect(
      screen.getByText(/Enter the 8-character code shown/)
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Continue in OpenZCAD' })
    ).toBeDisabled();
    expect(onApproveDesktopLogin).not.toHaveBeenCalled();
  });

  it('connects the iPhone and iPad app in one tap, without a code', () => {
    const onApproveDesktopLogin = vi.fn().mockResolvedValue(undefined);

    renderSettings(null, {
      initialSection: 'account',
      session: {
        userId: toUserId('user_ios'),
        displayName: 'person',
        email: 'person@example.com',
        mode: 'email-code'
      },
      desktopAuthorizationAttempt: 'attempt-1234567890',
      desktopAuthorizationOneTap: true,
      onDesktopAuthorizationCodeChange: vi.fn(),
      onApproveDesktopLogin
    });

    expect(
      screen.getByText(
        'Connect the OpenZCAD app on this iPhone or iPad to person@example.com.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('App code')).toBeNull();
    // Nothing connects until the person taps.
    expect(onApproveDesktopLogin).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Connect this app' }));
    expect(onApproveDesktopLogin).toHaveBeenCalledTimes(1);
  });
});

describe('settings privacy and data section', () => {
  const session = {
    userId: toUserId('user_privacy'),
    displayName: 'person',
    email: 'person@example.com',
    mode: 'email-code' as const
  };
  const readyHealth: HealthResponse = {
    status: 'ok',
    environment: 'beta',
    time: '2026-08-05T12:00:00.000Z',
    documentStorageAccountingReady: true,
    projectObjectStorageReady: true,
    accountErasureReady: true,
    projectErasureReady: true
  };

  it('links the privacy policy while signed out', () => {
    renderSettings(null, { initialSection: 'privacy' });
    const link = screen.getByRole('link', { name: 'Read the policy' });
    expect(link).toHaveAttribute('href', '/privacy');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    // In a browser the anchor itself opens the new tab; no native call.
    link.addEventListener('click', (event) => event.preventDefault(), {
      once: true
    });
    fireEvent.click(link);
    expect(openExternalUrl).not.toHaveBeenCalled();
    expect(screen.getByText('Privacy policy')).toBeInTheDocument();
  });

  it('opens the hosted privacy policy in the system browser from the desktop app', async () => {
    vi.mocked(openExternalUrl).mockResolvedValue(true);
    (window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ =
      {};
    try {
      renderSettings(null, { initialSection: 'privacy', session });
      const link = screen.getByRole('link', { name: 'Read the policy' });
      expect(link).toHaveAttribute('href', 'https://zcad.app/privacy');
      // WKWebView ignores target="_blank"; the native shell opens the page.
      expect(fireEvent.click(link)).toBe(false);
      await waitFor(() =>
        expect(openExternalUrl).toHaveBeenCalledWith('https://zcad.app/privacy')
      );
    } finally {
      vi.mocked(openExternalUrl).mockReset();
      delete (window as Window & { __TAURI_INTERNALS__?: unknown })
        .__TAURI_INTERNALS__;
    }
  });

  it('finds the privacy policy from the settings search', async () => {
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'general' });
    await user.type(screen.getByLabelText('Find a setting'), 'privacy policy');
    expect(
      await screen.findByRole('link', { name: 'Read the policy' })
    ).toHaveAttribute('href', '/privacy');
  });

  it('starts profile details blurred, reveals them in place and keeps the choice when settings reopen', async () => {
    const user = userEvent.setup();
    const view = renderSettings(null, { initialSection: 'account', session });
    const profileRow = screen
      .getByRole('button', { name: 'Sign out' })
      .closest<HTMLElement>('.setting-row')!;
    const profile = within(profileRow);
    expect(view.container.innerHTML).not.toContain(session.email);
    // The fixture's name is a word the button's own label contains, so the
    // check reads the text a screenshot shows.
    expect(profileRow.textContent).not.toContain(session.displayName);
    // The name and email are their own switches: no separate show button.
    expect(screen.queryByText('Personal information')).toBeNull();
    const [name, email] = profile.getAllByRole('button', {
      name: 'Show personal info'
    });
    expect(name).not.toHaveAttribute('aria-pressed');
    await user.click(email!);
    expect(profile.getByRole('button', { name: session.email })).toBeVisible();
    // One switch: the name shows with the email, as project sharing does.
    const shownName = profile.getByRole('button', {
      name: session.displayName
    });
    expect(shownName).toHaveAttribute('title', 'Hide personal info');
    await user.click(shownName);
    expect(view.container.innerHTML).not.toContain(session.email);
    expect(profileRow.textContent).not.toContain(session.displayName);
    await user.click(
      profile.getAllByRole('button', { name: 'Show personal info' })[0]!
    );
    view.unmount();
    // The switch is session state shared with project sharing, not panel state.
    renderSettings(null, { initialSection: 'account', session });
    expect(
      screen.getByRole('button', { name: session.displayName })
    ).toBeVisible();
    expect(screen.getByRole('button', { name: session.email })).toBeVisible();
  });

  it('keeps all cloud deletion functions together on Privacy & data', async () => {
    const user = userEvent.setup();
    renderSettings(readyHealth, { initialSection: 'privacy', session });
    const scope = screen.getByRole('radiogroup', { name: 'What to delete' });

    // One button, relabelled and re-explained by the chosen scope.
    expect(
      screen.getByRole('button', { name: 'Delete projects' })
    ).toBeEnabled();
    expect(screen.getByText(/Your profile stays/)).toBeVisible();
    await user.click(within(scope).getByText('Profile'));
    expect(
      screen.getByRole('button', { name: 'Delete profile' })
    ).toBeEnabled();
    expect(
      screen.getByText(
        /Projects stay anonymously owned\. Sharing on unencrypted projects is revoked\. Share links stop working; collaborators on encrypted projects keep the access they have\./
      )
    ).toBeVisible();
    await user.click(within(scope).getByText('Everything'));
    expect(
      screen.getByRole('button', { name: 'Delete all data' })
    ).toBeEnabled();
    expect(
      screen.queryByRole('button', { name: 'Delete projects' })
    ).not.toBeInTheDocument();
    // Local data's note is one tap away, under its row's More.
    const localRow = screen
      .getByText('Local project data')
      .closest('.setting-row') as HTMLElement;
    await user.click(within(localRow).getByText('More'));
    expect(screen.getByText(/Cloud deletion never touches it/)).toBeVisible();
  });

  it('keeps the storage meter in range when the account is over its allowance', async () => {
    vi.mocked(api.storageUsage).mockResolvedValue({
      ...storageUsage,
      artifactBytes: 120 * 1_048_576,
      storageBytes: 120 * 1_048_576
    });
    renderSettings(readyHealth, { initialSection: 'account', session });

    const meter = await screen.findByRole('meter', { name: 'Storage used' });
    const limit = String(storageUsage.storageLimitBytes);
    // The bar is full, never past full; the text says by how much.
    expect(meter).toHaveAttribute('aria-valuemax', limit);
    expect(meter).toHaveAttribute('aria-valuenow', limit);
    expect(meter).toHaveAttribute(
      'aria-valuetext',
      '120 MB of 100 MB · over allowance'
    );
    expect(screen.getByText('120 MB of 100 MB · over allowance')).toBeVisible();
  });

  it('keeps the storage figure on return to Account, and never for another account', async () => {
    const view = renderSettings(readyHealth, {
      initialSection: 'account',
      session
    });
    const meter = () => screen.queryByRole('meter', { name: 'Storage used' });
    await waitFor(() => expect(meter()).toBeVisible());

    const nav = screen.getByRole('complementary', {
      name: 'Settings sections'
    });
    fireEvent.click(within(nav).getByRole('button', { name: 'General' }));
    vi.mocked(api.storageUsage).mockReturnValue(new Promise(() => undefined));
    fireEvent.click(within(nav).getByRole('button', { name: 'Account' }));
    // Asked again, with the last figure standing meanwhile.
    expect(api.storageUsage).toHaveBeenCalledTimes(2);
    expect(meter()).toBeVisible();

    view.rerender(
      settingsElement(readyHealth, {
        initialSection: 'account',
        session: { ...session, userId: toUserId('user_someone_else') }
      })
    );
    expect(meter()).toBeNull();
  });

  it('shows one storage row: projects and files in one meter, with the breakdown', async () => {
    renderSettings(readyHealth, { initialSection: 'account', session });

    const meter = await screen.findByRole('meter', { name: 'Storage used' });
    expect(meter).toHaveAttribute(
      'aria-valuenow',
      String(5 * 1_048_576 + 3_072)
    );
    expect(meter).toHaveAttribute('aria-valuetext', '5 MB of 100 MB');
    expect(
      screen.getByText(
        'Projects 3 KB · Imports and exports 5 MB. 3 projects · 4 save states.'
      )
    ).toBeVisible();
    // The two allowances are gone.
    expect(screen.queryByText('Account storage')).not.toBeInTheDocument();
    expect(screen.queryByText('Cloud file storage')).not.toBeInTheDocument();
  });

  it('formats Premium membership limits and account storage readably', async () => {
    vi.mocked(api.storageUsage).mockResolvedValue({
      ...storageUsage,
      projectCount: 129,
      revisionCount: 0,
      documentLimitBytes: 24 * 1024 ** 2,
      maxRevisionsPerProject: 50,
      projectStorageBytes: 0,
      artifactBytes: 24 * 1024 ** 2,
      storageBytes: 24 * 1024 ** 2,
      storageLimitBytes: 100 * 1024 ** 3,
      artifactLimitBytes: 100 * 1024 ** 3
    });
    renderSettings(readyHealth, {
      initialSection: 'account',
      session: {
        ...session,
        entitlements: {
          tier: 'premium',
          projectLimit: 10_000,
          storageLimitBytes: 100 * 1024 ** 3,
          projectStorageLimitBytes: 100 * 1024 ** 3,
          artifactLimitBytes: 100 * 1024 ** 3,
          ai: {
            requestLimit: 500,
            costLimitUnits: 2400,
            windowSeconds: 600,
            concurrencyLimit: 8
          }
        }
      }
    });

    expect(
      screen.getByText(
        '10,000 cloud projects · 100 GB storage · 500 hosted AI requests per 10 minutes'
      )
    ).toBeVisible();
    expect(
      await screen.findByText(
        'Projects 0 B · Imports and exports 24 MB. 129 projects · 0 save states.'
      )
    ).toBeVisible();
    expect(screen.getByRole('meter', { name: 'Storage used' })).toHaveAttribute(
      'aria-valuetext',
      '24 MB of 100 GB'
    );
    expect(screen.getByText('24 MB of 100 GB')).toBeVisible();
  });

  it('names the membership allowance from an older server by its project storage', () => {
    renderSettings(readyHealth, {
      initialSection: 'account',
      session: {
        ...session,
        entitlements: {
          tier: 'free',
          projectLimit: 100,
          projectStorageLimitBytes: 1024 ** 3,
          artifactLimitBytes: 1024 ** 3,
          ai: {
            requestLimit: 6,
            costLimitUnits: 24,
            windowSeconds: 600,
            concurrencyLimit: 2
          }
        }
      }
    });
    expect(
      screen.getByText(
        '100 cloud projects · 1 GB storage · 6 hosted AI requests per 10 minutes'
      )
    ).toBeVisible();
  });

  it('states the monthly assistant credits a current server sends', () => {
    renderSettings(readyHealth, {
      initialSection: 'account',
      session: {
        ...session,
        entitlements: {
          tier: 'free',
          projectLimit: 100,
          storageLimitBytes: 100 * 1024 ** 2,
          projectStorageLimitBytes: 100 * 1024 ** 2,
          artifactLimitBytes: 100 * 1024 ** 2,
          ai: {
            requestLimit: 6,
            costLimitUnits: 24,
            windowSeconds: 600,
            concurrencyLimit: 2,
            monthlyCredits: 25
          }
        }
      }
    });
    expect(
      screen.getByText(
        '100 cloud projects · 100 MB storage · 25 AI credits a month'
      )
    ).toBeVisible();
  });

  it('groups large counts and says trashed projects still count', async () => {
    vi.mocked(api.storageUsage).mockResolvedValue({
      ...storageUsage,
      projectCount: 1_234,
      trashedProjectCount: 21,
      revisionCount: 12_345,
      maxRevisionsPerProject: 1_000
    });
    renderSettings(readyHealth, { initialSection: 'account', session });
    expect(
      await screen.findByText(
        'Projects 3 KB · Imports and exports 5 MB. 1,234 projects · 21 in trash · 12,345 save states.'
      )
    ).toBeVisible();
    // Trashed projects are still stored: the row says so, one click away.
    expect(screen.getByText('Trash counts toward storage')).toBeVisible();
  });

  it('states storage as the quota measures it, against a GB allowance', async () => {
    const gibibyte = 1_073_741_824;
    const projects = Math.round(24.8 * 1_048_576);
    // An older server: no combined figure or limit, only the parts.
    const { storageBytes, storageLimitBytes, ...older } = storageUsage;
    void storageBytes;
    void storageLimitBytes;
    vi.mocked(api.storageUsage).mockResolvedValue({
      ...older,
      // Logical sizes differ from stored ones; the quota counts stored bytes.
      documentBytes: 40 * 1_048_576,
      revisionBytes: 0,
      projectStorageBytes: projects,
      artifactLimitBytes: 25 * gibibyte,
      entitlements: {
        tier: 'premium',
        projectLimit: 10_000,
        projectStorageLimitBytes: 25 * gibibyte,
        artifactLimitBytes: 25 * gibibyte,
        ai: {
          requestLimit: 600,
          costLimitUnits: 2_400,
          windowSeconds: 600,
          concurrencyLimit: 8
        }
      }
    });
    renderSettings(readyHealth, { initialSection: 'account', session });

    // Large allowances read in GB, never as "25600.0 MB".
    const meter = await screen.findByRole('meter', { name: 'Storage used' });
    expect(meter).toHaveAttribute(
      'aria-valuenow',
      String(projects + 5 * 1_048_576)
    );
    expect(meter).toHaveAttribute('aria-valuemax', String(25 * gibibyte));
    expect(screen.getByText('29.8 MB of 25 GB')).toBeVisible();
    expect(
      screen.getByText(/^Projects 24\.8 MB · Imports and exports 5 MB\./)
    ).toBeVisible();
  });

  it('names an account storage overage outright', async () => {
    vi.mocked(api.storageUsage).mockResolvedValue({
      ...storageUsage,
      projectStorageBytes: 2 * 1_073_741_824,
      artifactBytes: 0,
      storageBytes: 2 * 1_073_741_824,
      storageLimitBytes: 1_073_741_824,
      entitlements: {
        tier: 'free',
        projectLimit: 100,
        storageLimitBytes: 1_073_741_824,
        projectStorageLimitBytes: 1_073_741_824,
        artifactLimitBytes: 1_073_741_824,
        ai: {
          requestLimit: 6,
          costLimitUnits: 24,
          windowSeconds: 600,
          concurrencyLimit: 2
        }
      }
    });
    renderSettings(readyHealth, { initialSection: 'account', session });

    expect(
      await screen.findByRole('meter', { name: 'Storage used' })
    ).toHaveAttribute('aria-valuetext', '2 GB of 1 GB · over allowance');
  });

  it('keeps the Account page usable when the storage report omits fields', async () => {
    // Older servers and the e2e stubs send only the document fields.
    vi.mocked(api.storageUsage).mockResolvedValue({
      projectCount: 0,
      documentBytes: 0,
      revisionBytes: 0,
      revisionCount: 0,
      documentLimitBytes: 1_500_000,
      maxRevisionsPerProject: 50
    } as unknown as typeof storageUsage);
    renderSettings(readyHealth, { initialSection: 'account', session });

    expect(
      await screen.findByText(
        'Projects 0 B · Imports and exports 0 B. 0 projects · 0 save states.'
      )
    ).toBeVisible();
    expect(screen.getByRole('heading', { name: 'Storage' })).toBeVisible();
  });

  it('names the diagnostic download for what it downloads', () => {
    renderSettings(readyHealth, { initialSection: 'privacy', session });

    expect(
      screen.getByRole('button', { name: 'Download diagnostic report' })
    ).toBeInTheDocument();
  });

  it('keeps the full analytics disclosure, local operations included', async () => {
    const user = userEvent.setup();
    renderSettings(readyHealth, { initialSection: 'privacy', session });

    await user.click(screen.getByText('What’s collected'));
    expect(
      screen.getByText(
        /Local operations are counted only with this switch on\./
      )
    ).toBeVisible();
    expect(
      screen.getByText(/this expanded scope requires a fresh choice\./)
    ).toBeVisible();
  });

  // I10 (13 November review): one paragraph of jargon became a plain list of
  // what is sent, what never is, and how to stop — every statement kept.
  it('says what analytics send, never send, and how to stop', async () => {
    const user = userEvent.setup();
    renderSettings(readyHealth, { initialSection: 'privacy', session });

    await user.click(screen.getByText('What’s collected'));
    const disclosure = screen.getByText('What’s collected').closest('details')!;
    for (const heading of ['Sent', 'Never sent', 'How to stop']) {
      expect(within(disclosure).getByText(heading)).toBeVisible();
    }
    // Glimpse is named, and said what it is.
    expect(disclosure).toHaveTextContent(
      'Glimpse, the usage-counting service OpenZCAD runs for itself'
    );
    for (const statement of [
      'feature categories, workflow steps and exports',
      'Diagnostic codes',
      'part count, project file size and transfer size',
      'Coarse timings',
      'Model contents or geometry',
      'File names or project names',
      'Anything that identifies you',
      'It is off until you turn it on.',
      'Turn it off here and sending stops at once.',
      'Do Not Track or Global Privacy Control',
      'turning off Cloud features, pauses sending and keeps this choice',
      'kept in this browser only, and separately for each app',
      'cannot be traced back to you or removed',
      'basic server counters measure API activity and reliability'
    ]) {
      expect(disclosure).toHaveTextContent(statement);
    }
    expect(
      within(disclosure).getByRole('link', { name: 'privacy policy' })
    ).toHaveAttribute('href', expect.stringContaining('/privacy'));
    // Wording only: the switch still starts off.
    expect(
      screen.getByRole('checkbox', { name: 'Optional usage analytics' })
    ).not.toBeChecked();
  });

  it('shows storage usage on Account, where the profile that owns it is', async () => {
    renderSettings(readyHealth, { initialSection: 'account', session });

    expect(await screen.findByText(/3 projects/)).toBeInTheDocument();
    expect(screen.getByText(/^5.* of 100/)).toBeInTheDocument();
    expect(api.storageUsage).toHaveBeenCalledTimes(1);
  });

  it('does not duplicate destructive cloud actions on Account or Saving', async () => {
    const user = userEvent.setup();
    renderSettings(readyHealth, { initialSection: 'account', session });

    expect(
      screen.queryByRole('button', { name: 'Delete all data' })
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Saving' }));
    expect(
      screen.queryByRole('button', { name: 'Delete projects' })
    ).not.toBeInTheDocument();
  });

  it('requires the exact email before permanent deletion', async () => {
    const user = userEvent.setup();
    vi.spyOn(api, 'accountDeletionPreview').mockResolvedValue({
      confirmationKind: 'email',
      confirmationText: 'person@example.com',
      projectCount: 2,
      documentBytes: 1_024,
      revisionBytes: 2_048,
      revisionCount: 5,
      collaboratorCount: 1
    });
    const onDeleteCloudData = vi.fn().mockResolvedValue(undefined);
    renderSettings(readyHealth, {
      initialSection: 'privacy',
      session,
      onDeleteCloudData
    });

    await user.click(
      within(
        screen.getByRole('radiogroup', { name: 'What to delete' })
      ).getByText('Everything')
    );
    await user.click(screen.getByRole('button', { name: 'Delete all data' }));
    const dialog = await screen.findByRole('dialog', {
      name: 'Delete all cloud data?'
    });
    const confirm = within(dialog).getByRole('button', {
      name: 'Delete all cloud data'
    });
    expect(confirm).toBeDisabled();
    expect(dialog.innerHTML).not.toContain(session.email);
    const confirmation = within(dialog).getByLabelText('Deletion confirmation');
    // Masked only while it is not being typed in (design review I78): the
    // field shows what is typed while focused and masks again on blur.
    act(() => confirmation.focus());
    expect(confirmation).toHaveAttribute('type', 'text');
    act(() => confirmation.blur());
    expect(confirmation).toHaveAttribute('type', 'password');
    await user.click(
      within(dialog).getByRole('button', { name: 'Show personal info' })
    );
    expect(within(dialog).getByText(session.email)).toBeVisible();
    expect(confirmation).toHaveAttribute('type', 'text');
    await user.click(
      within(dialog).getByRole('button', { name: session.email })
    );
    expect(dialog.innerHTML).not.toContain(session.email);
    expect(confirmation).toHaveAttribute('type', 'password');
    expect(
      within(dialog).getByText(/This device’s projects and settings/)
    ).toBeVisible();

    await user.type(
      within(dialog).getByLabelText('Deletion confirmation'),
      'PERSON@example.com'
    );
    expect(confirm).toBeEnabled();
    await user.click(confirm);

    expect(onDeleteCloudData).toHaveBeenCalledWith(
      'all',
      'PERSON@example.com',
      undefined
    );
  });

  it('fails closed when the erasure migrations are not ready', () => {
    renderSettings(
      {
        ...readyHealth,
        accountErasureReady: false,
        projectErasureReady: false
      },
      { initialSection: 'privacy', session }
    );
    expect(
      screen.getByRole('button', { name: 'Delete projects' })
    ).toBeDisabled();
    expect(
      screen.getByText(/Cloud data deletion isn’t available on this server/)
    ).toBeVisible();
  });

  it('keeps profile deletion available when project object storage is unavailable', async () => {
    const user = userEvent.setup();
    renderSettings(
      {
        ...readyHealth,
        projectObjectStorageReady: false,
        projectErasureReady: false
      },
      { initialSection: 'privacy', session }
    );
    const scope = screen.getByRole('radiogroup', { name: 'What to delete' });
    expect(
      screen.getByRole('button', { name: 'Delete projects' })
    ).toBeDisabled();
    expect(
      screen.getByText(/Profile-only deletion is available/)
    ).toBeVisible();
    await user.click(within(scope).getByText('Everything'));
    expect(
      screen.getByRole('button', { name: 'Delete all data' })
    ).toBeDisabled();
    await user.click(within(scope).getByText('Profile'));
    expect(
      screen.getByRole('button', { name: 'Delete profile' })
    ).toBeEnabled();
    // The notice is about projects, so it leaves with them.
    expect(
      screen.queryByText(/Profile-only deletion is available/)
    ).not.toBeInTheDocument();
  });
});

describe('settings project invitation handoff', () => {
  it('keeps the pending link focused on account sign-in without exposing it', () => {
    renderSettings(null, {
      initialSection: 'account',
      projectInvitationPending: true,
      authConfigStatus: 'unavailable'
    });

    expect(screen.getByText(/Invitation ready/)).toBeInTheDocument();
    expect(screen.queryByText(/invite=/)).toBeNull();
    expect(screen.getByRole('button', { name: 'Not now' })).toBeEnabled();
  });
});

describe('settings page pattern', () => {
  it('shows a short choice whole, as one option per radio', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, { initialSection: 'appearance', onChange });

    const theme = screen.getByRole('radiogroup', { name: 'Theme' });
    const options = within(theme).getAllByRole('radio');
    expect(
      options.map((option) => option.closest('label')?.textContent)
    ).toEqual(['System', 'Light', 'Dark']);
    expect(within(theme).getByRole('radio', { name: 'System' })).toBeChecked();

    await user.click(within(theme).getByRole('radio', { name: 'Light' }));
    expect(onChange.mock.calls[0]?.[0].appearance.theme).toBe('light');
  });

  it('offers small, medium and large library cards, small first', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, { initialSection: 'appearance', onChange });

    const size = screen.getByRole('radiogroup', { name: 'Library card size' });
    expect(
      within(size)
        .getAllByRole('radio')
        .map((option) => option.closest('label')?.textContent)
    ).toEqual(['Small', 'Medium', 'Large']);
    expect(within(size).getByRole('radio', { name: 'Small' })).toBeChecked();
    await user.click(within(size).getByRole('radio', { name: 'Large' }));
    expect(onChange.mock.calls[0]?.[0].appearance.libraryCardSize).toBe(
      'large'
    );
  });

  it('offers Show, Faint and Hide for tangent edges, Faint by default', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, { initialSection: 'viewport', onChange });

    const tangent = screen.getByRole('radiogroup', { name: 'Tangent edges' });
    expect(
      within(tangent)
        .getAllByRole('radio')
        .map((option) => option.closest('label')?.textContent)
    ).toEqual(['Show', 'Faint', 'Hide']);
    expect(within(tangent).getByRole('radio', { name: 'Faint' })).toBeChecked();
    await user.click(within(tangent).getByRole('radio', { name: 'Hide' }));
    expect(onChange.mock.calls[0]?.[0].viewport.tangentEdges).toBe('hide');
  });

  it('offers Free and Turntable orbiting under Controls, Free by default', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<ComponentProps<typeof SettingsPage>['onChange']>();
    renderSettings(null, { initialSection: 'controls', onChange });

    const orbit = screen.getByRole('radiogroup', { name: 'Orbit' });
    expect(
      within(orbit)
        .getAllByRole('radio')
        .map((option) => option.closest('label')?.textContent)
    ).toEqual(['Free', 'Turntable']);
    expect(within(orbit).getByRole('radio', { name: 'Free' })).toBeChecked();
    await user.click(within(orbit).getByRole('radio', { name: 'Turntable' }));
    expect(onChange.mock.calls[0]?.[0].viewport.orbitMode).toBe('turntable');
  });

  it('finds the tangent edge setting by the words people use for it', async () => {
    const user = userEvent.setup();
    window.localStorage.clear();
    renderSettings();
    await user.type(screen.getByLabelText('Find a setting'), 'fillet');
    expect(screen.getByRole('heading', { level: 2 })).toHaveTextContent(
      'Viewport'
    );
    expect(
      screen.getByRole('radiogroup', { name: 'Tangent edges' })
    ).toBeVisible();
  });

  it('names an abbreviated unit in full for assistive technology', () => {
    renderSettings(null, { initialSection: 'general' });
    const units = screen.getByRole('radiogroup', { name: 'Default units' });
    expect(
      within(units).getByRole('radio', { name: 'Millimeters' })
    ).toBeChecked();
    expect(within(units).getByRole('radio', { name: 'Inches' })).toBeVisible();
  });

  /**
   * Settings had grown a paragraph under every row. Each row now carries at
   * most one short line; anything longer belongs behind a disclosure.
   */
  it('keeps every row hint to one short line on every page', async () => {
    const user = userEvent.setup();
    const { container } = renderSettings();
    const nav = screen.getByRole('complementary', {
      name: 'Settings sections'
    });
    const labels = within(nav)
      .getAllByRole('button')
      .map((button) => button.getAttribute('aria-label'))
      .filter((label): label is string => Boolean(label));
    expect(labels.length).toBeGreaterThanOrEqual(10);

    for (const label of labels) {
      await user.click(within(nav).getByRole('button', { name: label }));
      const tooLong = [...container.querySelectorAll('.setting-copy > small')]
        .map((hint) => hint.textContent ?? '')
        .filter((hint) => hint.length === 0 || hint.length > 100);
      expect({ label, tooLong }).toEqual({ label, tooLong: [] });
    }
  });
});

describe('STEP protocol setting', () => {
  it('saves the protocol File › STEP writes, AP214 until changed', async () => {
    const user = userEvent.setup();
    const { latest } = renderStatefulSettings({ initialSection: 'advanced' });
    const protocol = screen.getByLabelText('STEP protocol');
    expect(protocol).toHaveValue('ap214');
    await user.selectOptions(protocol, 'ap242');
    expect(latest().files.stepProtocol).toBe('ap242');
    expect(protocol).toHaveValue('ap242');
  });
});

describe('settings search inside a closed group', () => {
  // Each search starts clear of the one the last test left behind.
  beforeEach(() => updateSettingsViewState({ query: '' }));
  const fold = (title: string) =>
    document.querySelector<HTMLDetailsElement>(
      `details.settings-more[data-fold="${title}"]`
    );

  it('opens the 3D mouse fold for a row inside it, and scrolls to the row', async () => {
    const scrolled: Element[] = [];
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
      function (this: HTMLElement) {
        scrolled.push(this);
      }
    );
    const user = userEvent.setup();
    renderSettings();

    await user.type(screen.getByLabelText('Find a setting'), 'Dead zone');

    expect(screen.getByRole('button', { name: 'Controls' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(fold('3D mouse and key reference')?.open).toBe(true);
    const row = screen
      .getByText('Dead zone', { selector: '.setting-title' })
      .closest('.setting-row');
    expect(scrolled).toContain(row);
    // Marked for as long as the search stands.
    expect(row).toHaveAttribute('data-found');
    await user.clear(screen.getByLabelText('Find a setting'));
    expect(row).not.toHaveAttribute('data-found');
  });

  it('opens the section that has the setting, not one whose keys name it', async () => {
    // "snap" stayed on the open Controls page, where a few key references
    // say it, with Sketching's snap settings never shown.
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'controls' });
    const search = screen.getByLabelText('Find a setting');
    await user.type(search, 'snap');

    expect(screen.getByRole('button', { name: 'Sketching' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    const found = document.querySelector('[data-found]');
    expect(found?.querySelector('.setting-title')).toHaveTextContent(/snap/i);
    // Its rows are listed under the section, each one press away.
    const nav = screen.getByRole('complementary', {
      name: 'Settings sections'
    });
    const matches = [
      ...nav.querySelectorAll<HTMLButtonElement>('.settings-nav-match')
    ];
    expect(matches.length).toBeGreaterThan(1);
    const last = matches[matches.length - 1]!;
    await user.click(last);
    expect(document.querySelector('[data-found]')?.textContent).toContain(
      last.title
    );

    // The arrows walk the results from the field and back to it.
    search.focus();
    await user.keyboard('{ArrowDown}');
    expect(nav.querySelector('nav button')).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(search).toHaveFocus();
    // Enter goes to the found setting's own control.
    await user.keyboard('{Enter}');
    expect(document.querySelector('[data-found]')).toContainElement(
      document.activeElement as HTMLElement
    );
  });

  it('goes to the found button on Enter without pressing it', async () => {
    // Enter moved the focus onto Sign out during its own keydown, so the
    // same press activated it and ended the session.
    const user = userEvent.setup();
    const onLogout = vi.fn();
    renderSettings(null, {
      onLogout,
      session: {
        userId: toUserId('user_search_enter'),
        displayName: 'person',
        mode: 'email-code'
      }
    });
    await user.type(screen.getByLabelText('Find a setting'), 'sign out{Enter}');
    expect(screen.getByRole('button', { name: 'Sign out' })).toHaveFocus();
    expect(onLogout).not.toHaveBeenCalled();
    expect(
      screen.queryByRole('button', { name: 'Remove device keys' })
    ).toBeNull();
  });

  it('opens the fold for its own words, such as the 3D mouse’s maker', async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.type(screen.getByLabelText('Find a setting'), 'space mouse');

    expect(fold('3D mouse and key reference')?.open).toBe(true);
  });

  it('leaves the fold shut when the match is in plain view', async () => {
    const user = userEvent.setup();
    renderSettings(null, { initialSection: 'general' });

    // A remappable command: the keymap editor above the fold lists it.
    await user.type(screen.getByLabelText('Find a setting'), 'Toggle the grid');

    expect(screen.getByRole('button', { name: 'Controls' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(fold('3D mouse and key reference')?.open).toBe(false);
    expect(
      document.querySelector('[data-keymap-command="view-grid"]')
    ).toHaveAttribute('data-found');
  });

  it('finds a closed group by its own title, and opens it', async () => {
    const user = userEvent.setup();
    const view = renderSettings();
    await user.type(
      screen.getByLabelText('Find a setting'),
      '3D mouse and key reference'
    );
    expect(screen.getByRole('button', { name: 'Controls' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(fold('3D mouse and key reference')?.open).toBe(true);
    view.unmount();

    updateSettingsViewState({ query: '' });
    const settings = defaultAppSettings();
    settings.assistant.credentialSource = 'personal';
    renderSettings(null, { settings });
    await user.type(screen.getByLabelText('Find a setting'), 'Limits');
    // Controls comes first (a key's reference names a joint's limits); the
    // assistant is found beside it, and opens on its Limits.
    await user.click(screen.getByRole('button', { name: 'AI Assistant' }));
    expect(
      screen.getByRole('button', { name: 'AI Assistant' })
    ).toHaveAttribute('aria-current', 'page');
    expect(fold('Limits')?.open).toBe(true);
  });

  it('finds no section for a row the page does not draw now', async () => {
    // The built-in assistant draws no Limits, so its rows find nothing.
    const user = userEvent.setup();
    renderSettings();
    for (const query of ['Output budget', 'Limits']) {
      await user.clear(screen.getByLabelText('Find a setting'));
      await user.type(screen.getByLabelText('Find a setting'), query);
      expect(screen.queryByRole('button', { name: 'AI Assistant' })).toBeNull();
    }
    await user.clear(screen.getByLabelText('Find a setting'));
    await user.type(screen.getByLabelText('Find a setting'), 'Output budget');
    expect(screen.getByText(/Clear the search to see all/)).toBeInTheDocument();
  });

  it('keeps the found row in view after the switch’s scroll restore', async () => {
    // The switch to Controls restores its scroll again once fonts settle;
    // that retry used to land after the reveal and scroll the row away.
    let fontsReady!: () => void;
    const ready = new Promise<void>((resolve) => (fontsReady = resolve));
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { ready }
    });
    vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(
      function (this: HTMLElement) {
        const content = this.closest<HTMLElement>('.settings-content');
        if (content) content.scrollTop = 480;
      }
    );
    try {
      const user = userEvent.setup();
      const { container } = renderSettings(null, { initialSection: 'general' });
      await user.type(screen.getByLabelText('Find a setting'), 'Dead zone');
      const content =
        container.querySelector<HTMLElement>('.settings-content')!;
      expect(fold('3D mouse and key reference')?.open).toBe(true);
      expect(content.scrollTop).toBe(480);

      await act(async () => {
        fontsReady();
        await ready;
      });
      expect(content.scrollTop).toBe(480);
    } finally {
      delete (document as { fonts?: unknown }).fonts;
    }
  });

  it('reopens the group a restored search found, keeping the saved scroll', () => {
    const scrolled = vi
      .spyOn(HTMLElement.prototype, 'scrollIntoView')
      .mockImplementation(() => {});
    // What a reload brings back: the section, its search and its scroll.
    updateSettingsViewState({
      open: true,
      activeSection: 'controls',
      sectionRequested: false
    });
    updateSettingsViewState({ query: 'Dead zone', scrollTop: 240 });

    renderSettings();

    expect(screen.getByRole('button', { name: 'Controls' })).toHaveAttribute(
      'aria-current',
      'page'
    );
    expect(fold('3D mouse and key reference')?.open).toBe(true);
    expect(scrolled).not.toHaveBeenCalled();
  });

  it('opens the assistant’s Limits for a personal key’s output budget', async () => {
    const settings = defaultAppSettings();
    settings.assistant.credentialSource = 'personal';
    const user = userEvent.setup();
    renderSettings(null, { settings });

    await user.type(screen.getByLabelText('Find a setting'), 'Output budget');

    expect(
      screen.getByRole('button', { name: 'AI Assistant' })
    ).toHaveAttribute('aria-current', 'page');
    expect(fold('Limits')?.open).toBe(true);
  });
});

describe('settings saving and account status lines', () => {
  const session = {
    userId: toUserId('user_status_lines'),
    displayName: 'person',
    email: 'person@example.com',
    mode: 'email-code' as const
  };

  it('says saves stay on this device until sign-in', () => {
    const view = renderSettings(null, { initialSection: 'saving' });
    expect(
      screen.getByText('Saves stay on this device until sign-in.')
    ).toBeVisible();
    view.unmount();

    // Signed in, or with cloud features off, there is nothing to wait for.
    renderSettings(null, { initialSection: 'saving', session });
    expect(
      screen.queryByText('Saves stay on this device until sign-in.')
    ).toBeNull();
  });

  it('says where preferences stand from the last save, never synced after a failure', () => {
    const accountState = (synced: boolean): AppSettingsResponse => ({
      settings: defaultAppSettings(),
      revision: 0,
      synced,
      credential: { stored: false, storageAvailable: true },
      effectiveAssistant: {
        configured: false,
        source: 'deployment',
        provider: 'openrouter',
        model: '',
        reasoningEffort: 'provider-default'
      }
    });
    const note = (
      synced: boolean,
      preferencesSave: ComponentProps<typeof SettingsPage>['preferencesSave']
    ) => {
      const view = renderSettings(null, {
        initialSection: 'account',
        authConfigStatus: 'ready',
        session,
        accountState: accountState(synced),
        preferencesSave
      });
      const text = view.container.querySelector(
        '.settings-group-head span'
      )?.textContent;
      view.unmount();
      return text;
    };
    expect(note(true, null)).toBe('Preferences synced');
    expect(note(true, 'saved')).toBe('Preferences synced');
    expect(note(true, 'pending')).toBe('Saving preferences…');
    expect(note(true, 'offline')).toBe('Preference sync paused');
    // The head says the save failed; Profile must not say synced beside it.
    expect(note(true, 'error')).toBe('Preference sync failed');
    // A server without settings storage answers synced: false and refuses
    // every save: never "ready to save", nor synced after its answer.
    expect(note(false, null)).toBe('Preference sync unavailable');
    expect(note(false, 'saved')).toBe('Preference sync unavailable');
    expect(note(false, 'error')).toBe('Preference sync failed');
  });

  it('says preferences stay on this device while signed out', () => {
    renderSettings(null, { initialSection: 'account' });
    expect(screen.getByText('Preferences stay on this device')).toBeVisible();
  });
});
