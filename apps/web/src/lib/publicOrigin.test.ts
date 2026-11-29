import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_API_ORIGIN } from './desktopBridge';
import { publicAppOrigin } from './publicOrigin';

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as TauriWindow).__TAURI_INTERNALS__;
});

/** The iPhone and iPad app's private origin (ADR-026). */
function enterIosShell() {
  vi.stubGlobal('location', {
    protocol: 'zcad-ipad:',
    hostname: 'app',
    href: 'zcad-ipad://app/',
    origin: 'zcad-ipad://app'
  });
}

/** The desktop app's private origin. */
function enterDesktopApp() {
  vi.stubGlobal('location', {
    protocol: 'tauri:',
    hostname: 'localhost',
    href: 'tauri://localhost/',
    origin: 'tauri://localhost'
  });
  (window as TauriWindow).__TAURI_INTERNALS__ = {};
}

describe('publicAppOrigin', () => {
  it('names the hosted service in the shells, whose own origins nothing outside them opens', () => {
    expect(CLOUD_API_ORIGIN).toBe('https://zcad.app');
    enterIosShell();
    expect(publicAppOrigin()).toBe(CLOUD_API_ORIGIN);
    vi.unstubAllGlobals();
    enterDesktopApp();
    expect(publicAppOrigin()).toBe(CLOUD_API_ORIGIN);
  });

  it('keeps a browser page’s own origin, hosted or self-hosted', () => {
    expect(publicAppOrigin()).toBe(location.origin);
    for (const origin of ['https://beta.zcad.app', 'https://cad.example.com']) {
      vi.stubGlobal('location', {
        protocol: 'https:',
        hostname: new URL(origin).hostname,
        href: `${origin}/`,
        origin
      });
      expect(publicAppOrigin()).toBe(origin);
    }
  });
});
