import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ScanCodeDisplay } from './qr';
import { deviceApprovalCodeFromLink } from '../../lib/e2ee/deviceApprovalLink';

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };

/** A 52-symbol Crockford base32 code, as `deviceScanCode` writes it. */
const CODE = '0123456789ABCDEFGHJKMNPQRSTVWXYZ0123456789ABCDEFGHJK';

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as TauriWindow).__TAURI_INTERNALS__;
});

function stubOrigin(origin: string) {
  const url = new URL(origin);
  vi.stubGlobal('location', {
    protocol: url.protocol,
    hostname: url.hostname,
    href: `${origin}/`,
    origin
  });
}

/** The link a phone's camera reads off the new device's QR code. */
function qrLink(): string | null {
  render(<ScanCodeDisplay code={`OZD1:${CODE}`} />);
  return screen
    .getByRole('img', { name: 'Device approval QR code' })
    .getAttribute('data-link');
}

describe('the device approval QR code', () => {
  it('links to the hosted service from the iPhone and iPad app', () => {
    stubOrigin('zcad-ipad://app');
    const link = qrLink();
    expect(link).toBe(`https://zcad.app/#approve-device=${CODE}`);
    expect(deviceApprovalCodeFromLink(link!)).toBe(CODE);
  });

  it('links to the hosted service from the desktop app', () => {
    stubOrigin('tauri://localhost');
    (window as TauriWindow).__TAURI_INTERNALS__ = {};
    expect(qrLink()).toBe(`https://zcad.app/#approve-device=${CODE}`);
  });

  it('links to the page’s own origin in a browser, self-hosted included', () => {
    stubOrigin('https://cad.example.com');
    expect(qrLink()).toBe(`https://cad.example.com/#approve-device=${CODE}`);
  });
});
