import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react';
import { useState, type ComponentProps } from 'react';
import { toUserId, type AppSettings } from '@openzcad/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defaultAppSettings } from '../lib/appSettings';
import { COMPACT_ENTRIES } from '../lib/actions/registry';
import { loadAssistantStatus } from '../lib/assistantStream';
import {
  PROFILE_CONNECTED,
  SAVED_ON_DEVICE,
  SAVED_TO_PROFILE,
  SAVING_TO_PROFILE
} from '../lib/settingsSaveStatus';
import {
  loadSettingsViewState,
  updateSettingsViewState
} from '../lib/settingsViewState';
import { SettingsPage } from './SettingsPage';

vi.mock('../lib/assistantStream', () => ({
  loadAssistantStatus: vi.fn()
}));

/** The window the page is laid out in: an iPhone's unless a test says. */
function sizeWindow(width: number, height: number) {
  (
    window as unknown as {
      happyDOM: { setViewport(size: { width: number; height: number }): void };
    }
  ).happyDOM.setViewport({ width, height });
}

beforeEach(() => {
  sizeWindow(390, 844);
  vi.mocked(loadAssistantStatus).mockImplementation(
    () => new Promise(() => {})
  );
  // Each test starts on the list, with no search left from the last.
  updateSettingsViewState({
    activeSection: 'general',
    query: '',
    sectionRequested: false
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  sizeWindow(1024, 768);
});

function compactProps(
  overrides: Partial<ComponentProps<typeof SettingsPage>> = {}
) {
  return {
    compact: true,
    settings: defaultAppSettings(),
    cloudFunctionsEnabled: true,
    accountState: null,
    authConfig: null,
    authConfigStatus: 'unavailable' as const,
    health: null,
    session: null,
    busy: false,
    message: '',
    onChange: vi.fn(),
    onCloudFunctionsEnabledChange: vi.fn(),
    onSaveCredential: vi.fn(),
    onDeleteCredential: vi.fn(),
    onTestAssistant: vi.fn(),
    onRequestLoginCode: vi.fn(),
    onVerifyLoginCode: vi.fn(),
    onRefreshAuthConfig: vi.fn(),
    onStartDesktopLogin: vi.fn(),
    onDesktopAuthorizationCodeChange: vi.fn(),
    onApproveDesktopLogin: vi.fn(),
    onLogout: vi.fn(),
    onDeleteCloudData: vi.fn(),
    onReset: vi.fn(),
    onApplyViewportDefaults: vi.fn(),
    onExportDiagnostics: vi.fn(),
    onExportInteractionLog: vi.fn(),
    onDismissProjectInvitation: vi.fn(),
    onClose: vi.fn(),
    ...overrides
  };
}

function renderCompact(
  overrides: Partial<ComponentProps<typeof SettingsPage>> = {}
) {
  const props = compactProps(overrides);
  const view = render(<SettingsPage {...props} />);
  return { ...view, props };
}

const page = () => document.querySelector<HTMLElement>('.settings-page')!;

describe('Settings on an iPad: the sections beside the open one', () => {
  beforeEach(() => sizeWindow(820, 1180));

  it('draws both columns, marks the open section and changes it in place', () => {
    const { props } = renderCompact();
    expect(page()).toHaveClass('is-split');
    // The page is Settings whichever section is open; there is no list to go
    // back to, and Close is its one way out.
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Settings'
    );
    expect(
      screen.queryByRole('button', { name: 'Back to all settings' })
    ).toBeNull();
    const sections = within(
      screen.getByRole('complementary', { name: 'Settings sections' })
    );
    const row = (name: string) => sections.getByRole('button', { name });
    expect(row('General')).toHaveAttribute('aria-current', 'page');
    expect(
      screen.getByRole('radiogroup', { name: 'Default units' })
    ).toBeVisible();

    act(() => row('Appearance').focus());
    fireEvent.click(row('Appearance'));
    expect(row('Appearance')).toHaveAttribute('aria-current', 'page');
    expect(row('General')).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();
    // The row is still there, so it keeps the focus.
    expect(row('Appearance')).toHaveFocus();

    // Nothing was pushed: Escape leaves Settings.
    fireEvent.keyDown(page(), { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('is one column on a phone, upright or on its side', () => {
    for (const [width, height] of [
      [390, 844],
      [844, 390]
    ] as const) {
      sizeWindow(width, height);
      const { unmount } = renderCompact();
      expect(page(), `${width} x ${height}`).not.toHaveClass('is-split');
      expect(page()).toHaveClass('is-compact-list');
      unmount();
    }
  });
});

describe('what Settings’ head says of a save', () => {
  const said = () => document.querySelector('.settings-save-message')!;

  it('marks a save that worked as passing, and keeps the rest to be read', () => {
    for (const message of [
      SAVED_ON_DEVICE,
      SAVING_TO_PROFILE,
      SAVED_TO_PROFILE,
      PROFILE_CONNECTED
    ]) {
      const { unmount } = renderCompact({ message });
      expect(said()).toHaveTextContent(message);
      expect(said(), message).toHaveAttribute('data-tone', 'saved');
      unmount();
    }
    renderCompact({ message: 'That code has expired. Send a new one.' });
    expect(said()).not.toHaveAttribute('data-tone');
  });

  it('says each save again, not only the first', () => {
    // Its text and tone are the same from one save to the next, so the
    // finished fade held the line at nothing.
    const { rerender, props } = renderCompact({ message: SAVED_ON_DEVICE });
    const fade = { currentTime: 2_600 };
    said().getAnimations = () => [fade as unknown as Animation];
    rerender(<SettingsPage {...props} />);
    expect(fade.currentTime).toBe(2_600);
    rerender(
      <SettingsPage
        {...props}
        settings={{
          ...props.settings,
          general: { ...props.settings.general, reopenLastProject: false }
        }}
      />
    );
    expect(fade.currentTime).toBe(0);
  });
});

describe('compact Settings', () => {
  it('opens on the list of sections under the search', () => {
    renderCompact();
    expect(page()).toHaveAttribute('data-shell', 'compact');
    expect(page()).toHaveClass('is-compact-list');
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeVisible();
    expect(screen.getByLabelText('Find a setting')).toBeInTheDocument();
    const sections = within(
      screen.getByRole('complementary', { name: 'Settings sections' })
    );
    for (const name of ['General', 'Appearance', 'Advanced']) {
      expect(sections.getByRole('button', { name })).toBeInTheDocument();
    }
  });

  it('pushes a section full-screen with a way back to the list', () => {
    const onChange = vi.fn<(next: AppSettings) => void>();
    const { props } = renderCompact({ onChange });
    fireEvent.click(screen.getByRole('button', { name: 'Appearance' }));
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Appearance'
    );
    // The existing controls, unchanged.
    fireEvent.click(
      within(screen.getByRole('radiogroup', { name: 'Theme' })).getByRole(
        'radio',
        { name: 'Dark' }
      )
    );
    expect(onChange.mock.lastCall?.[0].appearance.theme).toBe('dark');
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all settings' })
    );
    expect(page()).toHaveClass('is-compact-list');
    expect(props.onClose).not.toHaveBeenCalled();
  });

  it('marks no row of the list as selected, before or after a push', () => {
    // A return visit that last stood in Account still opens on the list.
    updateSettingsViewState({
      activeSection: 'account',
      sectionRequested: false
    });
    renderCompact();
    const sections = within(
      screen.getByRole('complementary', { name: 'Settings sections' })
    );
    const marked = () =>
      sections
        .getAllByRole('button')
        .filter(
          (row) =>
            row.classList.contains('active') || row.hasAttribute('aria-current')
        );
    expect(page()).toHaveClass('is-compact-list');
    expect(marked()).toEqual([]);
    fireEvent.click(sections.getByRole('button', { name: 'Controls' }));
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all settings' })
    );
    expect(page()).toHaveClass('is-compact-list');
    expect(marked()).toEqual([]);
  });

  it('moves focus to a pushed section’s heading, and back to its row', () => {
    renderCompact();
    const row = screen.getByRole('button', { name: 'Appearance' });
    row.focus();
    fireEvent.click(row);
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading).toHaveTextContent('Appearance');
    expect(heading).toHaveFocus();
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all settings' })
    );
    expect(page()).toHaveClass('is-compact-list');
    expect(screen.getByRole('button', { name: 'Appearance' })).toHaveFocus();

    // Escape steps back to the same row, and a search result's section
    // takes focus to its heading too.
    fireEvent.click(screen.getByRole('button', { name: 'Viewport' }));
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Viewport' })).toHaveFocus();
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'Theme' }
    });
    fireEvent.click(
      within(screen.getByRole('list', { name: 'Matching settings' })).getByRole(
        'button',
        { name: /^Theme/ }
      )
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Appearance'
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus();
  });

  it('closes with an ×, not an arrow beside a section’s own Back', () => {
    renderCompact();
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    const close = screen.getByRole('button', { name: /^Close settings/ });
    expect(close.querySelector('svg.lucide-x')).not.toBeNull();
    expect(close.querySelector('svg.lucide-arrow-left')).toBeNull();
  });

  it('steps back from a section on Escape before closing', () => {
    const { props } = renderCompact();
    fireEvent.click(screen.getByRole('button', { name: 'Viewport' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(page()).toHaveClass('is-compact-list');
    expect(props.onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('finds a setting by its name and opens its section', () => {
    renderCompact();
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'theme' }
    });
    expect(page()).toHaveClass('is-compact-search');
    const results = within(
      screen.getByRole('list', { name: 'Matching settings' })
    );
    // The results alone: no section's page follows them (iPhone audit #9).
    expect(screen.queryByRole('radiogroup', { name: 'Theme' })).toBeNull();
    expect(document.querySelector('.settings-section')).toBeNull();
    fireEvent.click(results.getByRole('button', { name: /^Theme/ }));
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeVisible();
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByLabelText('Find a setting')).toHaveValue('');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Appearance'
    );
  });

  it('opens a closed group for a result inside it, by name or by its words', () => {
    const fold = () =>
      document.querySelector<HTMLDetailsElement>(
        'details.settings-more[data-fold="3D mouse and key reference"]'
      );
    const search = (query: string) => {
      fireEvent.change(screen.getByLabelText('Find a setting'), {
        target: { value: query }
      });
      return within(screen.getByRole('list', { name: 'Matching settings' }));
    };
    renderCompact();

    // A row by its name.
    fireEvent.click(
      search('Dead zone').getByRole('button', { name: /^Dead zone/ })
    );
    expect(page()).toHaveClass('is-compact-section');
    expect(fold()?.open).toBe(true);

    // The section by the fold's own words: a result with no row title.
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all settings' })
    );
    fold()?.removeAttribute('open');
    fireEvent.click(
      search('space mouse').getByRole('button', { name: /^Controls/ })
    );
    expect(page()).toHaveClass('is-compact-section');
    expect(fold()?.open).toBe(true);
  });

  it('says on a pushed page where saves and preferences stay signed out', () => {
    renderCompact();
    fireEvent.click(screen.getByRole('button', { name: 'Saving' }));
    expect(
      screen.getByText('Saves stay on this device until sign-in.')
    ).toBeVisible();
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all settings' })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(screen.getByText('Preferences stay on this device')).toBeVisible();
  });

  it('says on the pushed Account page that the last preference save failed', () => {
    renderCompact({
      authConfigStatus: 'ready',
      session: {
        userId: toUserId('user_compact_sync'),
        displayName: 'person',
        mode: 'email-code'
      },
      preferencesSave: 'error',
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
    fireEvent.click(screen.getByRole('button', { name: 'Account' }));
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByText('Preference sync failed')).toBeVisible();
    expect(screen.queryByText('Preferences synced')).toBeNull();
  });

  // Account storage and Sign in to share on the project sheet, an
  // invitation or a device-approval link: each stores the section it wants.
  it('opens on the requested Account section, not the list', () => {
    // What openSettingsAt('account') stores.
    updateSettingsViewState({
      open: true,
      activeSection: 'account',
      query: '',
      scrollTop: 0
    });
    renderCompact();
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Account'
    );
  });

  it('opens a return visit on the list, and a reload where it was', () => {
    // What openSettings() stores: no section asked for.
    updateSettingsViewState({ open: true, sectionRequested: false });
    const first = renderCompact();
    expect(page()).toHaveClass('is-compact-list');
    fireEvent.click(screen.getByRole('button', { name: 'Viewport' }));
    expect(loadSettingsViewState()).toMatchObject({
      activeSection: 'viewport',
      sectionRequested: true
    });
    first.unmount();
    // A reload with the section open comes back to it.
    renderCompact();
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Viewport'
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Back to all settings' })
    );
    expect(loadSettingsViewState().sectionRequested).toBeUndefined();
  });

  it('keeps a search result’s section open across a reload', () => {
    const first = renderCompact();
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'reduce motion' }
    });
    fireEvent.click(
      within(screen.getByRole('list', { name: 'Matching settings' })).getByRole(
        'button',
        { name: /^Reduce motion/ }
      )
    );
    expect(page()).toHaveClass('is-compact-section');
    first.unmount();
    renderCompact();
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Appearance'
    );
  });

  it('lists only settings its section draws for this account', () => {
    const search = (query: string) => {
      fireEvent.change(screen.getByLabelText('Find a setting'), {
        target: { value: query }
      });
      return screen.queryByRole('list', { name: 'Matching settings' });
    };
    // Signed out, Account draws no storage meter or membership.
    const signedOut = renderCompact();
    for (const query of ['Storage', 'Membership']) {
      const results = search(query);
      expect(
        results &&
          within(results).queryByRole('button', {
            name: new RegExp(`^${query}`)
          })
      ).toBeFalsy();
    }
    // Its signed-out row is listed.
    expect(
      within(search('Cloud data')!).getByRole('button', {
        name: /^Cloud data/
      })
    ).toBeInTheDocument();
    signedOut.unmount();

    renderCompact({
      session: {
        userId: toUserId('user_compact'),
        displayName: 'person',
        mode: 'email-code'
      }
    });
    expect(
      within(search('Storage')!).getByRole('button', { name: /^Storage/ })
    ).toBeInTheDocument();
    const results = search('Cloud data');
    expect(
      results && within(results).queryByRole('button', { name: /^Cloud data/ })
    ).toBeFalsy();
  });

  // PR #2219 review: a search left in Settings hid the section a
  // device-approval or invitation link opened it on, since compact Settings
  // shows a search's results before any section.
  it('opens a linked section after a search was left and Settings closed', () => {
    const { props, unmount } = renderCompact();
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'appearance' }
    });
    expect(page()).toHaveClass('is-compact-search');
    fireEvent.click(screen.getByRole('button', { name: /^Close settings/ }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    // Closing leaves no search for the next visit.
    expect(loadSettingsViewState().query).toBe('');
    unmount();
    expect(loadSettingsViewState().query).toBe('');
    // What a device-approval or invitation link stores.
    updateSettingsViewState({ open: true, activeSection: 'account' });
    renderCompact();
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Account'
    );
    expect(screen.getByLabelText('Find a setting')).toHaveValue('');
  });

  it('opens a linked section over a search a reload left behind', () => {
    // Settings unmounted with a search, as a reload leaves it.
    const first = renderCompact();
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'appearance' }
    });
    first.unmount();
    expect(loadSettingsViewState().query).toBe('appearance');
    updateSettingsViewState({ open: true, activeSection: 'account' });
    renderCompact();
    expect(page()).toHaveClass('is-compact-section');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
      'Account'
    );
  });

  // PR #2219 review: opened at the regular width and narrowed to compact on
  // its list, a reload came back on a section, because the page-hide save
  // still read the layout Settings had opened in.
  it('saves the list for a reload after a resize to compact', () => {
    updateSettingsViewState({ open: true, sectionRequested: false });
    const props = compactProps({ compact: false });
    const view = render(<SettingsPage {...props} />);
    view.rerender(<SettingsPage {...props} compact />);
    expect(page()).toHaveClass('is-compact-list');
    window.dispatchEvent(new Event('pagehide'));
    expect(loadSettingsViewState().sectionRequested).toBeUndefined();
    view.unmount();
    expect(loadSettingsViewState().sectionRequested).toBeUndefined();
    renderCompact();
    expect(page()).toHaveClass('is-compact-list');
  });

  // PR #2219 review: a refused email code was read twice, by the field's
  // alert and by the header's line, which compact Settings shows.
  it('announces a refused sign-in code once, and keeps it shown', async () => {
    const refused = 'That sign-in code is invalid.';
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
    // The page's status line as App writes it: verifying, then the error,
    // before the promise Settings waits on rejects.
    function Harness() {
      const [message, setMessage] = useState('');
      return (
        <SettingsPage
          {...compactProps({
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
            onVerifyLoginCode: async () => {
              setMessage('Verifying sign-in code…');
              await Promise.resolve();
              setMessage(refused);
              throw new Error(refused);
            }
          })}
          message={message}
        />
      );
    }
    try {
      render(<Harness />);
      fireEvent.change(screen.getByLabelText('Email address'), {
        target: { value: 'person@example.com' }
      });
      await act(async () => {
        fireEvent.click(
          screen.getByRole('button', { name: 'Email me a code' })
        );
      });
      const codeField = await screen.findByLabelText('Email sign-in code');
      fireEvent.change(codeField, { target: { value: '123456' } });
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
      });
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(refused)
      );
      const live = [
        ...document.querySelectorAll<HTMLElement>(
          '[aria-live]:not([aria-live="off"]), [role="alert"], [role="status"], [role="log"]'
        )
      ].filter((element) => element.textContent?.includes(refused));
      expect(live).toHaveLength(1);
      expect(live[0]).toHaveAttribute('role', 'alert');
      expect(live[0]).toBeVisible();
      // The header's line still shows it.
      expect(
        document.querySelector('.settings-head .settings-save-message')
      ).toHaveTextContent(refused);
      // Typing a new code does not read the header's line out again.
      fireEvent.change(codeField, { target: { value: '1' } });
      expect(
        document.querySelector('.settings-head .settings-save-message')
      ).toHaveTextContent(refused);
    } finally {
      script.remove();
      delete (window as Window & { turnstile?: unknown }).turnstile;
    }
  });

  // PR #2219 review: search listed rows the section does not draw now.
  it('finds nothing for a row its section does not draw now', () => {
    const search = (query: string) => {
      fireEvent.change(screen.getByLabelText('Find a setting'), {
        target: { value: query }
      });
      return screen.queryByRole('list', { name: 'Matching settings' });
    };
    // Signed out, Account draws no Membership: no result, not even Account.
    const signedOut = renderCompact();
    expect(search('Membership')).toBeNull();
    expect(screen.getByText(/Clear the search to see all/)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Account' })).toBeNull();
    signedOut.unmount();

    // A personal OpenAI key: no API endpoint, which only a
    // Responses-compatible provider asks for.
    const openai = defaultAppSettings();
    openai.assistant.credentialSource = 'personal';
    openai.assistant.provider = 'openai';
    const withOpenai = renderCompact({ settings: openai });
    const none = search('API endpoint');
    expect(
      none && within(none).queryByRole('button', { name: /^API endpoint/ })
    ).toBeFalsy();
    // Its other personal rows are found.
    expect(
      within(search('Provider')!).getByRole('button', { name: /^Provider/ })
    ).toBeInTheDocument();
    withOpenai.unmount();

    const compatible = defaultAppSettings();
    compatible.assistant.credentialSource = 'personal';
    compatible.assistant.provider = 'responses-compatible';
    renderCompact({ settings: compatible });
    expect(
      within(search('API endpoint')!).getByRole('button', {
        name: /^API endpoint/
      })
    ).toBeInTheDocument();
  });

  it('keeps the live region announced and shown in a section', () => {
    const { rerender, props } = renderCompact();
    fireEvent.click(screen.getByRole('button', { name: 'AI Assistant' }));
    const error = 'The provider refused the API key.';
    rerender(<SettingsPage {...props} message={error} />);
    const region = screen.getByText(error);
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region.closest('[aria-hidden="true"]')).toBeNull();
    expect(region).toBeVisible();
    // The compact stylesheet never takes it off the screen or out of the
    // accessibility tree; it only hides it while empty.
    const css = readFileSync(
      resolve(__dirname, '../styles/components/compact-surfaces.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    const rules = [
      ...css.matchAll(/([^{}]*settings-save-message[^{}]*)\{([^}]*)\}/g)
    ];
    expect(rules.length).toBeGreaterThan(0);
    for (const [, selector, body] of rules) {
      if (selector!.includes(':empty')) continue;
      expect(body).not.toMatch(/display:\s*none|visibility:\s*hidden/);
    }
  });

  // iPhone audit #9: "Grid" lists the grid rows by name, under their
  // sections, and neither Controls (a grid key in its reference) nor any
  // section's page below them.
  it('lists only the settings a search names, without a section page', () => {
    renderCompact();
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'Grid' }
    });
    const results = within(
      screen.getByRole('list', { name: 'Matching settings' })
    );
    expect(
      results
        .getAllByRole('button')
        .map(
          (button) =>
            button.querySelector('.settings-compact-result-title')?.textContent
        )
    ).toEqual([
      'Show construction grid',
      'Show sketch grid',
      'Snap to sketch grid'
    ]);
    expect(results.queryByRole('button', { name: /^Controls/ })).toBeNull();
    expect(document.querySelector('.settings-section')).toBeNull();
    expect(screen.queryByRole('radiogroup', { name: 'Projection' })).toBeNull();
    // A section's own name still finds it.
    fireEvent.change(screen.getByLabelText('Find a setting'), {
      target: { value: 'Controls' }
    });
    expect(
      within(screen.getByRole('list', { name: 'Matching settings' })).getByRole(
        'button',
        { name: /^Controls/ }
      )
    ).toBeInTheDocument();
  });

  describe('Controls on a touch-first phone (iPhone audit #5)', () => {
    const IPHONE =
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
    const IPAD =
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
    const asDevice = (userAgent: string, maxTouchPoints: number) => {
      vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
      Object.defineProperty(navigator, 'maxTouchPoints', {
        configurable: true,
        get: () => maxTouchPoints
      });
    };
    afterEach(() => {
      vi.restoreAllMocks();
      delete (navigator as { maxTouchPoints?: number }).maxTouchPoints;
    });
    const groupTitles = () =>
      [...document.querySelectorAll('.settings-section h3')].map(
        (heading) => heading.textContent
      );
    const rowTitles = () =>
      [...document.querySelectorAll('.setting-row')].map(
        (row) => row.querySelector('strong, h4, .setting-title')?.textContent
      );

    it('leads with touch and leaves the Pencil switch out on an iPhone', () => {
      asDevice(IPHONE, 5);
      renderCompact();
      fireEvent.click(screen.getByRole('button', { name: 'Controls' }));
      expect(groupTitles().slice(0, 2)).toEqual([
        'Touch',
        'Mouse and trackpad'
      ]);
      expect(
        screen.queryByRole('checkbox', { name: 'Only Apple Pencil draws' })
      ).toBeNull();
      const text = document.querySelector('.settings-content')!.textContent;
      expect(text.indexOf('Undo with two fingers')).toBeLessThan(
        text.indexOf('Scroll wheel')
      );
      expect(text.indexOf('Tool names')).toBeLessThan(
        text.indexOf('Middle-button drag')
      );
      expect(rowTitles()).not.toContain('Only Apple Pencil draws');
      // Nor does a search lead to it.
      fireEvent.click(
        screen.getByRole('button', { name: 'Back to all settings' })
      );
      fireEvent.change(screen.getByLabelText('Find a setting'), {
        target: { value: 'Pencil' }
      });
      expect(
        screen.queryByRole('list', { name: 'Matching settings' })
      ).toBeNull();
    });

    it('keeps the Pencil switch for an iPad in the Phone layout', () => {
      asDevice(IPAD, 5);
      renderCompact();
      fireEvent.click(screen.getByRole('button', { name: 'Controls' }));
      expect(groupTitles()[0]).toBe('Touch');
      expect(
        screen.getByRole('checkbox', { name: 'Only Apple Pencil draws' })
      ).toBeInTheDocument();
    });

    it('keeps touch controls and omits Pencil in Full layout on iPhone', () => {
      asDevice(IPHONE, 5);
      renderCompact({ compact: false, initialSection: 'controls' });
      expect(groupTitles()[0]).toBe('Touch');
      expect(
        screen.queryByRole('checkbox', { name: 'Only Apple Pencil draws' })
      ).toBeNull();
    });

    it('folds the key editor on the touch-first page, and a search opens it', async () => {
      Element.prototype.scrollIntoView ??= () => {};
      asDevice(IPHONE, 5);
      renderCompact();
      fireEvent.click(screen.getByRole('button', { name: 'Controls' }));
      const fold = () =>
        document.querySelector<HTMLDetailsElement>(
          '[data-fold="Keyboard shortcuts"]'
        )!;
      expect(fold().open).toBe(false);
      expect(fold().textContent).toContain('Fillet');
      fireEvent.click(
        screen.getByRole('button', { name: 'Back to all settings' })
      );
      fireEvent.change(screen.getByLabelText('Find a setting'), {
        target: { value: 'fillet' }
      });
      fireEvent.click(screen.getAllByRole('button', { name: /^Controls/ })[0]!);
      await waitFor(() => expect(fold().open).toBe(true));
    });

    it('draws no switches for fingers on a desktop without a touch screen', () => {
      asDevice('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 0);
      renderCompact({ compact: false, initialSection: 'controls' });
      expect(groupTitles()[0]).toBe('Navigation');
      expect(rowTitles()).not.toContain('Undo with two fingers');
      expect(rowTitles()).not.toContain('Only Apple Pencil draws');
      expect(document.querySelector('[data-fold="Keyboard shortcuts"]')).toBe(
        null
      );
    });

    it('keeps the desktop page in its navigation order with the switch', () => {
      asDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10);
      renderCompact({ compact: false, initialSection: 'controls' });
      expect(groupTitles()[0]).toBe('Navigation');
      expect(groupTitles()).not.toContain('Touch');
      expect(
        screen.getByRole('checkbox', { name: 'Only Apple Pencil draws' })
      ).toBeInTheDocument();
      const text = document.querySelector('.settings-content')!.textContent;
      expect(text.indexOf('Scroll wheel')).toBeLessThan(
        text.indexOf('Undo with two fingers')
      );
    });
  });

  // iPhone audit #10 and #11, which happy-dom cannot lay out: the rules
  // that make every compact page bounce and its menus hold their text.
  it('keeps every compact page scrollable and its menus tall enough', () => {
    const css = readFileSync(
      resolve(__dirname, '../styles/components/compact-surfaces.css'),
      'utf8'
    ).replace(/\/\*[\s\S]*?\*\//g, '');
    const body = (selector: string) => {
      const at = css.indexOf(`${selector} {`);
      expect(at, selector).toBeGreaterThanOrEqual(0);
      return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
    };
    const scrollers = body(
      ".settings-page[data-shell='compact'] :is(.settings-nav, .settings-content)"
    );
    expect(scrollers).toMatch(/overflow-y:\s*auto/);
    expect(scrollers).toMatch(/overscroll-behavior-y:\s*contain/);
    // The content is always a pixel taller than its scroller, so a short
    // list or page still pulls down and springs back.
    expect(
      body(".settings-page[data-shell='compact'] .settings-nav nav")
    ).toMatch(/min-height:\s*calc\(100% \+ 1px\)/);
    const last = body(
      ".settings-page[data-shell='compact'] .settings-content > :last-child"
    );
    expect(last).toMatch(/min-height:\s*calc\(100% \+ 1px\)/);
    expect(last).toMatch(/align-content:\s*start/);
    // A row lights only for a press, not under a finger starting a scroll:
    // the shared press (pressed.css) holds back on every list row.
    const pressed = readFileSync(
      resolve(__dirname, '../styles/components/pressed.css'),
      'utf8'
    );
    const held = pressed.slice(pressed.indexOf('@media (pointer: coarse)'));
    expect(held).toMatch(
      /\.settings-nav nav button,[^{}]*:active \{\s*transition-delay:\s*\d+ms/
    );
    const select = body(
      ".settings-page[data-shell='compact'] .setting-control select"
    );
    expect(select).toMatch(/height:\s*auto/);
    expect(select).toMatch(/line-height:\s*1\.3/);
  });

  it('leaves the regular page as it was without the compact prop', () => {
    renderCompact({ compact: false });
    expect(page()).not.toHaveAttribute('data-shell');
    expect(page().className).not.toMatch(/is-compact/);
    expect(
      screen.queryByRole('button', { name: 'Back to all settings' })
    ).toBeNull();
  });

  // Slice 10's registry entries in Settings › Advanced, by taps alone.
  for (const [id, label, handler] of [
    ['file-export-diagnostics', 'Export diagnostics', 'onExportDiagnostics'],
    [
      'file-export-interaction-log',
      'Export interaction log',
      'onExportInteractionLog'
    ]
  ] as const) {
    it(`reaches ${id} (${COMPACT_ENTRIES[id]}) by taps`, () => {
      expect(COMPACT_ENTRIES[id]).toBe('settings');
      const { props } = renderCompact({ workspaceOpen: true });
      fireEvent.click(screen.getByRole('button', { name: 'Advanced' }));
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(props[handler]).toHaveBeenCalledTimes(1);
    });
  }
});
