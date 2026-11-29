import { CLOUD_API_ORIGIN, isDesktopApp } from './desktopBridge';
import { isIosShell } from './nativeShell';

/**
 * The origin a link meant for someone else is built on: a share link, or
 * the device approval link a phone's camera reads off a QR code.
 *
 * A browser page, hosted or self-hosted, uses its own origin. The desktop
 * app and the iPhone and iPad app run this page from private origins
 * (`tauri://localhost`, `zcad-ipad://app`) that nothing outside the app can
 * open, so their links name the hosted service they call instead
 * (`CLOUD_API_ORIGIN`, the same host as `NativeAPI.origin`).
 */
export function publicAppOrigin(): string {
  if (isDesktopApp() || isIosShell()) return CLOUD_API_ORIGIN;
  return globalThis.location?.origin ?? '';
}
