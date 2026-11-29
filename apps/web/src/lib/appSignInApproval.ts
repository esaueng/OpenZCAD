/**
 * The approval page's side of the iPhone and iPad app's one-tap sign-in.
 * The app opens `/?desktopAuth=<attempt>&nativeApp=ios` in its private
 * sign-in sheet; after the email sign-in, one tap approves and the page
 * hands the server's one-time proof back to that sheet through the app's
 * callback scheme. No code is typed: the proof reaches only the sheet the
 * app opened, so approving a link someone else sent signs nobody in.
 */

export const IOS_SIGN_IN_CALLBACK_SCHEME = 'openzcad-ios-sign-in:';

/** Whether the approval page was opened by the iPhone and iPad app. */
export function oneTapAppApprovalFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('nativeApp') === 'ios';
}

/**
 * The callback to hand back to the app's sheet, exactly
 * `openzcad-ios-sign-in://approved?attempt=<this attempt>&proof=<proof>`,
 * or null for anything else.
 */
export function iosSignInCallbackUrl(
  value: unknown,
  attemptId: string
): string | null {
  if (typeof value !== 'string') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const keys = [...url.searchParams.keys()];
  if (
    url.protocol !== IOS_SIGN_IN_CALLBACK_SCHEME ||
    url.host !== 'approved' ||
    (url.pathname !== '' && url.pathname !== '/') ||
    url.hash !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    keys.length !== 2 ||
    url.searchParams.get('attempt') !== attemptId ||
    !/^[A-Za-z0-9_-]{43}$/.test(url.searchParams.get('proof') ?? '')
  ) {
    return null;
  }
  return url.toString();
}
