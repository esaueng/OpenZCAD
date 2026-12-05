import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { invoke } from '@tauri-apps/api/core';
import { ExternalAnchor } from './ExternalAnchor';
import { privacyPolicyHref } from '../lib/privacyPolicy';
import { SOURCE_REPOSITORY_URL } from './AboutDialog';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };

const HREF = 'https://zcad.app/privacy';

afterEach(() => {
  delete (window as TauriWindow).__TAURI_INTERNALS__;
  vi.mocked(invoke).mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ExternalAnchor', () => {
  it('stays a plain new-tab anchor in a browser', () => {
    render(<ExternalAnchor href={HREF}>Policy</ExternalAnchor>);
    const link = screen.getByRole('link', { name: 'Policy' });
    expect(link).toHaveAttribute('href', HREF);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noreferrer');
    let defaultPrevented: boolean | undefined;
    link.addEventListener('click', (event) => {
      defaultPrevented = event.defaultPrevented;
      // jsdom cannot follow the link; stop it after React has seen the click.
      event.preventDefault();
    });
    fireEvent.click(link);
    expect(defaultPrevented).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
  });

  it('opens the page in the system browser from the desktop app', async () => {
    (window as TauriWindow).__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockResolvedValue(undefined);
    render(<ExternalAnchor href={HREF}>Policy</ExternalAnchor>);
    const link = screen.getByRole('link', { name: 'Policy' });
    // WKWebView would silently drop the new-window request.
    expect(fireEvent.click(link)).toBe(false);
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('open_external_url', { url: HREF })
    );
    expect(invoke).toHaveBeenCalledTimes(1);
  });

  it('reports a refused or failed native open instead of throwing', async () => {
    (window as TauriWindow).__TAURI_INTERNALS__ = {};
    vi.mocked(invoke).mockRejectedValue(
      'That link is not an approved OpenZCAD link.'
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    render(<ExternalAnchor href={HREF}>Policy</ExternalAnchor>);
    fireEvent.click(screen.getByRole('link', { name: 'Policy' }));
    await waitFor(() => expect(error).toHaveBeenCalledTimes(1));
  });
});

/** The exact https links each native shell opens, read from its source. */
function nativeAllowlist(path: string, name: string): string[] {
  const source = readFileSync(resolve(__dirname, path), 'utf8');
  // From the literal's opening `= [` (Rust `= &[`), past the type's brackets.
  const from = source.indexOf(name);
  const start = from + source.slice(from).search(/=\s*&?\[/);
  const list = source
    .slice(start, source.indexOf(']', start))
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    // A commented-out entry is not on the list.
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  return [...list.matchAll(/"([^"]+)"/g)].map((match) => match[1] ?? '');
}

/** Every external page the app links: policy, source and provider policies. */
function appExternalLinks(): string[] {
  // The provider data-policy links moved out of SettingsPage with the
  // assistant connection rows (#1319); scan both so neither can drift.
  const settings = ['SettingsPage.tsx', 'AssistantConnectionSettings.tsx']
    .map((name) => readFileSync(resolve(__dirname, name), 'utf8'))
    .join('\n');
  const providerLinks = [
    ...settings.matchAll(/href: '(https:\/\/[^']+)'/g)
  ].map((match) => match[1] ?? '');
  // OpenRouter's and OpenAI's data policies.
  expect(providerLinks).toHaveLength(2);
  return ['https://zcad.app/privacy', SOURCE_REPOSITORY_URL, ...providerLinks];
}

// Each native shell opens a link only when it is exactly on its list; a link
// the web app shows but the list omits is dropped silently. The iPhone and
// iPad app drops any other target="_blank" request; desktop refuses it.
describe.each([
  {
    shell: 'iPhone and iPad',
    path: '../../../ipad/Sources/ExternalLinks.swift',
    name: 'static let approved',
    enter: () => vi.stubGlobal('location', { protocol: 'zcad-ipad:' })
  },
  {
    shell: 'desktop',
    path: '../../../desktop/src-tauri/src/external_links.rs',
    name: 'APPROVED_EXTERNAL_URLS',
    enter: () => {
      (window as TauriWindow).__TAURI_INTERNALS__ = {};
    }
  }
])('$shell external link allowlist', ({ path, name, enter }) => {
  const approved = nativeAllowlist(path, name);

  it('covers every external link the app shows', () => {
    enter();
    expect(privacyPolicyHref()).toBe('https://zcad.app/privacy');
    for (const url of appExternalLinks()) expect(approved).toContain(url);
  });

  it('lists only https URLs without queries or fragments', () => {
    expect(approved.length).toBeGreaterThan(0);
    for (const url of approved) {
      const parsed = new URL(url);
      expect(parsed.protocol).toBe('https:');
      expect(parsed.search).toBe('');
      expect(parsed.hash).toBe('');
      expect(parsed.href).toBe(url);
    }
  });
});
