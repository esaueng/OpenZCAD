import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as NativeShell from '../lib/nativeShell';
import type * as DesktopBridge from '../lib/desktopBridge';

type NativeShellModule = typeof NativeShell;
type DesktopBridgeModule = typeof DesktopBridge;

const host = vi.hoisted(() => ({ ios: false, desktop: false }));

vi.mock('../lib/nativeShell', async (importOriginal) => ({
  ...(await importOriginal<NativeShellModule>()),
  isIosShell: () => host.ios
}));

vi.mock('../lib/desktopBridge', async (importOriginal) => ({
  ...(await importOriginal<DesktopBridgeModule>()),
  isDesktopApp: () => host.desktop
}));

import {
  AboutDialog,
  AboutOverview,
  WelcomeDialog,
  aboutHost
} from './AboutDialog';
import { APP_BUILD } from '../lib/appBuild';

afterEach(() => {
  host.ios = false;
  host.desktop = false;
});

describe('About OpenZCAD', () => {
  it('directs users to the provider disclosure without promising zero retention', () => {
    render(<AboutOverview />);
    expect(
      screen.getByText(/Providers may retain your data or use it for training/)
    ).toHaveTextContent('Settings → AI Assistant');
    expect(screen.queryByText(/keep no data/)).toBeNull();
  });

  it('leads with end-to-end encryption, how to turn it on and its limits', () => {
    render(<AboutDialog onClose={vi.fn()} />);
    const about = screen.getByRole('dialog', { name: 'About OpenZCAD' });
    const encryption = within(about).getByRole('region', {
      name: 'End-to-end encrypted cloud projects'
    });
    // Ahead of every other point.
    expect(
      encryption.compareDocumentPosition(
        within(about).getByText('Exact parametric modeling')
      ) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    // It is off until the account turns it on, and never said to be on.
    expect(encryption).toHaveTextContent(
      'Sign in, then turn it on in Settings → Encryption. Self-hosted servers may not offer it.'
    );
    expect(within(encryption).getAllByRole('listitem')).toHaveLength(3);
    fireEvent.click(
      within(encryption).getByText('What encryption doesn’t cover')
    );
    const limits = within(encryption).getByText(
      /The server still sees sizes, times/
    );
    expect(limits).toHaveTextContent(
      'Anyone who has a full share link can open what it shares.'
    );
    expect(limits).toHaveTextContent(
      'if you lose every device, every passkey and your recovery key'
    );
  });

  // `passkeysAvailable()` is false in both native apps.
  it.each([
    ['iPhone and iPad', { ios: true, desktop: false }],
    ['the Mac app', { ios: false, desktop: true }]
  ])('offers no passkey unlock on %s', (_name, shell) => {
    Object.assign(host, shell);
    render(<AboutOverview />);
    expect(
      screen.getByText('Unlock with a recovery key or another device.')
    ).toBeVisible();
    expect(screen.queryByText(/Unlock with a passkey/)).toBeNull();
  });

  it('offers passkey unlock in a browser', () => {
    render(<AboutOverview />);
    expect(
      screen.getByText(
        'Unlock with a passkey, a recovery key or another device.'
      )
    ).toBeVisible();
  });

  it('names encryption on the welcome and leaves its detail to About', () => {
    render(
      <WelcomeDialog
        onGetStarted={vi.fn()}
        onShowPlans={vi.fn()}
        onClose={vi.fn()}
      />
    );
    const encryption = screen.getByRole('region', {
      name: 'End-to-end encrypted cloud projects'
    });
    expect(encryption).toHaveTextContent('Settings → Encryption');
    expect(within(encryption).queryByRole('list')).toBeNull();
    expect(
      within(encryption).queryByText('What encryption doesn’t cover')
    ).toBeNull();
  });

  // 4 Dec 2026 review: the iPhone app's About said OpenZCAD "runs in your
  // browser" and "saves in this browser".
  it('says where this copy runs and keeps projects', () => {
    host.ios = true;
    expect(aboutHost()).toBe('ios');
    const { unmount } = render(<AboutOverview />);
    expect(screen.getByText(/for iPhone and iPad/)).toBeVisible();
    expect(
      screen.getByText('Projects save on this device, no account needed.')
    ).toBeVisible();
    expect(screen.queryByText(/browser/)).toBeNull();
    unmount();

    host.ios = false;
    render(<AboutOverview />);
    expect(screen.getByText(/runs in your browser/)).toBeVisible();
    expect(
      screen.getByText('Projects save in this browser, no account needed.')
    ).toBeVisible();
  });

  it('names the Mac app as the Mac', () => {
    host.desktop = true;
    expect(aboutHost()).toBe('mac');
    render(<AboutOverview />);
    expect(screen.getByText(/for the Mac/)).toBeVisible();
  });

  it('heads the page with the exact build and lists its links', () => {
    const onShowWelcomeAgain = vi.fn();
    render(
      <AboutDialog onClose={vi.fn()} onShowWelcomeAgain={onShowWelcomeAgain} />
    );
    const about = screen.getByRole('dialog', { name: 'About OpenZCAD' });
    expect(about).toHaveTextContent(`Version ${APP_BUILD.version}`);
    // The lead is said once: under the mark, not again in Overview.
    expect(
      within(about).getAllByText(/open-source parametric CAD/)
    ).toHaveLength(1);
    expect(
      within(about).getByRole('link', { name: 'Website' })
    ).toHaveAttribute('href', 'https://openzcad.com');
    expect(
      within(about).getByRole('link', { name: 'Source code' })
    ).toBeVisible();
    expect(
      within(about).getByRole('link', { name: 'Privacy policy' })
    ).toBeVisible();
    within(about).getByRole('button', { name: 'Show welcome again' }).click();
    expect(onShowWelcomeAgain).toHaveBeenCalledTimes(1);
  });

  it('compares the plans on a card each, saying shared allowances once', () => {
    render(<AboutDialog initialTab="plans" onClose={vi.fn()} />);
    const about = screen.getByRole('dialog', { name: 'About OpenZCAD' });
    expect(about).toHaveTextContent(
      'Both plans include modeling and export on this device and private AI (zero data retention).'
    );
    // An explicit list role: WebKit drops list semantics from a list
    // drawn without markers, so VoiceOver on iPhone and iPad lost it.
    expect(
      within(about).getByRole('list', { name: 'Free and Premium plans' })
    ).toHaveAttribute('role', 'list');
    const free = within(about).getByRole('listitem', { name: 'Free' });
    const premium = within(about).getByRole('listitem', { name: 'Premium' });
    expect(free).toHaveTextContent('Account storage100 MB');
    expect(premium).toHaveTextContent('Account storage1 GB');
    // Shared rows are not repeated on the cards.
    expect(free).not.toHaveTextContent('Private AI');
    expect(
      // A tag: the tab's one filled button could not be pressed.
      within(premium).getByText('Coming soon')
    ).toBeVisible();
    expect(within(premium).queryByRole('button')).toBeNull();
    fireEvent.click(within(about).getByText('How credits work'));
    expect(about).toHaveTextContent('$10 a month or $50 a year');
  });

  // App Store Review Guidelines 3.1.1 and 3.1.3(f): Premium is sold only
  // on the web, so the iPhone and iPad app makes no offer of it. About
  // there is the overview alone, even when a caller asks for Plans.
  it('shows no plans, price or upgrade on iPhone and iPad', () => {
    host.ios = true;
    render(<AboutDialog initialTab="plans" onClose={vi.fn()} />);
    const about = screen.getByRole('dialog', { name: 'About OpenZCAD' });
    expect(within(about).queryByRole('tablist')).toBeNull();
    expect(within(about).queryByRole('tab')).toBeNull();
    expect(about).toHaveTextContent('Exact parametric modeling');
    expect(about).not.toHaveTextContent(/Premium|\$|paid plans/i);
    expect(within(about).queryByRole('button', { name: /Upgrade/ })).toBeNull();
    // The project's own links stay.
    expect(within(about).getByRole('link', { name: 'Website' })).toBeVisible();
  });

  it('leaves See plans off the welcome on iPhone and iPad', () => {
    host.ios = true;
    const { unmount } = render(
      <WelcomeDialog
        onGetStarted={vi.fn()}
        onShowPlans={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.queryByRole('button', { name: 'See plans' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Get started' })).toBeVisible();
    unmount();

    host.ios = false;
    render(
      <WelcomeDialog
        onGetStarted={vi.fn()}
        onShowPlans={vi.fn()}
        onClose={vi.fn()}
      />
    );
    expect(screen.getByRole('button', { name: 'See plans' })).toBeVisible();
  });
});
