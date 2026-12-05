import { CLOUD_API_ORIGIN, isDesktopApp } from './desktopBridge';
import { isIosShell } from './nativeShell';

/**
 * The privacy policy page (ADR-024, Delivery phases row 0): a static file,
 * `apps/web/public/privacy.html`, which Cloudflare's asset HTML handling
 * serves at this path. It needs no script and no sign-in.
 */
export const PRIVACY_POLICY_PATH = '/privacy';

/**
 * Where a link to the policy points. In a browser the page sits beside the
 * app on the same origin. The desktop app and the iPhone and iPad app have no
 * web origin of their own (the iOS one serves its bundle from
 * `zcad-ipad://app`, which holds no policy page), and the policy that covers
 * them is the hosted service's, so they link there.
 */
export function privacyPolicyHref(): string {
  return isDesktopApp() || isIosShell()
    ? `${CLOUD_API_ORIGIN}${PRIVACY_POLICY_PATH}`
    : PRIVACY_POLICY_PATH;
}
