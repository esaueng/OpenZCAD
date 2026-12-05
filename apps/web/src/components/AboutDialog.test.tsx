import { render, screen, within } from '@testing-library/react';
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

import { AboutDialog, AboutOverview, aboutHost } from './AboutDialog';
import { APP_BUILD } from '../lib/appBuild';

afterEach(() => {
  host.ios = false;
  host.desktop = false;
});

describe('About OpenZCAD', () => {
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
      within(about).getByRole('link', { name: 'Source code' })
    ).toBeVisible();
    expect(
      within(about).getByRole('link', { name: 'Privacy policy' })
    ).toBeVisible();
    within(about).getByRole('button', { name: 'Show welcome again' }).click();
    expect(onShowWelcomeAgain).toHaveBeenCalledTimes(1);
  });
});
