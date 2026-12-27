import { describe, expect, it } from 'vitest';
import { signInOffered } from './signInAvailability';

const web = { emailCodeEnabled: true, turnstileSiteKey: 'key' } as const;

describe('signInOffered', () => {
  it('stays until the server says there is none', () => {
    expect(signInOffered(null, 'loading', false)).toBe(true);
    expect(signInOffered(null, 'unavailable', false)).toBe(true);
  });

  it('asks each kind of app for its own sign-in', () => {
    const native = {
      ...web,
      emailCodeEnabled: false,
      desktopAuthEnabled: true
    };
    expect(signInOffered(web, 'ready', false)).toBe(true);
    expect(signInOffered(web, 'ready', true)).toBe(false);
    expect(signInOffered(native, 'ready', true)).toBe(true);
    expect(signInOffered(native, 'ready', false)).toBe(false);
  });
});
