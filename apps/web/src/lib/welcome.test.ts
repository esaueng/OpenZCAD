import { afterEach, describe, expect, it } from 'vitest';
import {
  canShowWelcome,
  hasSeenWelcome,
  markWelcomeSeen,
  resetWelcomeSeen,
  shouldOfferWelcome,
  welcomeContextFromPage,
  WELCOME_SEEN_STORAGE_KEY,
  type WelcomeContext
} from './welcome';

const firstVisit: WelcomeContext = {
  desktopApp: false,
  iosShell: false,
  standalone: false,
  hash: '',
  e2eBuild: false,
  e2eRequested: false,
  seen: false
};

afterEach(() => localStorage.removeItem(WELCOME_SEEN_STORAGE_KEY));

describe('shouldOfferWelcome', () => {
  it('offers the card to a first visit in a browser tab', () => {
    expect(shouldOfferWelcome(firstVisit)).toBe(true);
    // An empty fragment (a bare "#") is no link.
    expect(shouldOfferWelcome({ ...firstVisit, hash: '#' })).toBe(true);
  });

  it('keeps it from a device that has seen it, the native shells and an installed app', () => {
    expect(shouldOfferWelcome({ ...firstVisit, seen: true })).toBe(false);
    expect(shouldOfferWelcome({ ...firstVisit, desktopApp: true })).toBe(false);
    expect(shouldOfferWelcome({ ...firstVisit, iosShell: true })).toBe(false);
    expect(shouldOfferWelcome({ ...firstVisit, standalone: true })).toBe(false);
  });

  it('lets an invitation or device-approval link open its own dialog', () => {
    for (const hash of ['#invite=abc', '#approve-device=ABCD-1234']) {
      expect(shouldOfferWelcome({ ...firstVisit, hash })).toBe(false);
    }
  });

  it('stays off in E2E builds unless the page asks for it', () => {
    expect(shouldOfferWelcome({ ...firstVisit, e2eBuild: true })).toBe(false);
    expect(
      shouldOfferWelcome({ ...firstVisit, e2eBuild: true, e2eRequested: true })
    ).toBe(true);
  });
});

describe('canShowWelcome', () => {
  it('lets a seen device or a link replay the card, but never a native shell, an installed app or an unrequested E2E build', () => {
    expect(
      canShowWelcome({ ...firstVisit, seen: true, hash: '#invite=abc' })
    ).toBe(true);
    for (const context of [
      { ...firstVisit, desktopApp: true },
      { ...firstVisit, iosShell: true },
      { ...firstVisit, standalone: true },
      { ...firstVisit, e2eBuild: true }
    ]) {
      expect(canShowWelcome(context)).toBe(false);
    }
  });
});

describe('welcomeContextFromPage', () => {
  it('reads the fragment the page loaded with, not the address bar after a link is taken off it', () => {
    // App's first render scrubs #invite= and #share= before any later hook.
    window.history.replaceState(null, '', '/');
    const context = welcomeContextFromPage(window, false, '#invite=abc');
    expect(context.hash).toBe('#invite=abc');
    expect(shouldOfferWelcome(context)).toBe(false);
  });
});

describe('welcome seen flag', () => {
  it('round-trips through localStorage', () => {
    expect(hasSeenWelcome()).toBe(false);
    markWelcomeSeen();
    expect(hasSeenWelcome()).toBe(true);
    resetWelcomeSeen();
    expect(hasSeenWelcome()).toBe(false);
  });

  it('counts unreadable storage as seen and never throws', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    expect(hasSeenWelcome(blocked)).toBe(true);
    expect(hasSeenWelcome(() => undefined)).toBe(true);
    expect(() => markWelcomeSeen(blocked)).not.toThrow();
    expect(() => resetWelcomeSeen(blocked)).not.toThrow();
  });
});
