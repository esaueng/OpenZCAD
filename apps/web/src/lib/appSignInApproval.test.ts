import { describe, expect, it } from 'vitest';
import {
  iosSignInCallbackUrl,
  oneTapAppApprovalFromSearch
} from './appSignInApproval';

const attempt = '0f8c1f4e-2b0d-4d55-9a54-6f4f2d8c3a10';
const proof = 'A'.repeat(42) + 'b';

describe('one-tap app approval', () => {
  it('is offered only for the iPhone and iPad app', () => {
    expect(
      oneTapAppApprovalFromSearch(`?desktopAuth=${attempt}&nativeApp=ios`)
    ).toBe(true);
    expect(oneTapAppApprovalFromSearch(`?desktopAuth=${attempt}`)).toBe(false);
    expect(
      oneTapAppApprovalFromSearch(`?desktopAuth=${attempt}&nativeApp=macos`)
    ).toBe(false);
  });

  it('hands back only the app callback for this attempt', () => {
    const good = `openzcad-ios-sign-in://approved?attempt=${attempt}&proof=${proof}`;
    expect(iosSignInCallbackUrl(good, attempt)).toBe(good);
    for (const bad of [
      undefined,
      42,
      'not a url',
      `https://zcad.app/?attempt=${attempt}&proof=${proof}`,
      `openzcad-ios-sign-in://elsewhere?attempt=${attempt}&proof=${proof}`,
      `openzcad-ios-sign-in://approved?attempt=other-attempt-123456&proof=${proof}`,
      `openzcad-ios-sign-in://approved?attempt=${attempt}&proof=short`,
      `openzcad-ios-sign-in://approved?attempt=${attempt}&proof=${proof}&next=x`,
      `openzcad-ios-sign-in://approved/path?attempt=${attempt}&proof=${proof}`,
      `openzcad-ios-sign-in://approved?attempt=${attempt}&proof=${proof}#x`
    ]) {
      expect(iosSignInCallbackUrl(bad, attempt)).toBeNull();
    }
  });
});
