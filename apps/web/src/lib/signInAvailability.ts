import type { AuthConfigResponse } from '@openzcad/shared';

/**
 * Whether the library offers "Sign in": false only once the server has said
 * it has no sign-in for this kind of app, so the button never leads to a
 * page that says so. While the answer is on its way, or cannot be had, the
 * button stays: Settings says which and offers a retry. The conditions are
 * the Settings account page's own.
 */
export function signInOffered(
  config: Pick<
    AuthConfigResponse,
    'desktopAuthEnabled' | 'emailCodeEnabled' | 'turnstileSiteKey'
  > | null,
  status: 'loading' | 'ready' | 'unavailable',
  nativeApp: boolean
): boolean {
  if (status !== 'ready' || !config) return true;
  return nativeApp
    ? Boolean(config.desktopAuthEnabled)
    : Boolean(config.emailCodeEnabled && config.turnstileSiteKey);
}
