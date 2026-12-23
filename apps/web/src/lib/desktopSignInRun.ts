/**
 * Signing the desktop app in through the browser, and the browser's side of
 * it: approving a desktop (or one-tap iPhone and iPad) sign-in attempt.
 *
 * These lived inline in `App.tsx`. Only Settings' sign-in and approval
 * actions reach them, and every step needs the account, so they load with
 * the action instead of with the app: the entry chunk stays under its size
 * budget (scripts/report-bundle-sizes.mjs) by moving gesture-only code out,
 * not by raising the budget again. The workspace keeps the busy state, the
 * first message and the failure message, so a chunk that cannot load reads
 * as the stale-chunk or offline notice where a failed sign-in did.
 */
import type { AuthSession } from '@openzcad/shared';
import { api } from './api';
import { iosSignInCallbackUrl } from './appSignInApproval';
import {
  cancelDesktopSignIn,
  pollDesktopSignIn,
  startDesktopSignIn
} from './desktopBridge';
import { errorMessage } from './errors';

/** What the desktop sign-in reports to, and signs in, the workspace. */
export interface DesktopSignInHost {
  setSettingsMessage(message: string): void;
  activateCloudSession(session: AuthSession): Promise<void>;
}

/**
 * Starts a desktop sign-in and polls until the browser authorizes it or the
 * attempt expires. Rejects, having said why, when it fails; an attempt that
 * did not end signed in is cancelled before this settles.
 */
export async function startDesktopLogin(
  host: DesktopSignInHost
): Promise<void> {
  let authorized = false;
  try {
    const started = await startDesktopSignIn();
    const deadline = Date.now() + started.expiresInSeconds * 1_000;
    host.setSettingsMessage(
      `Finish the email sign-in in your browser, then enter desktop code ${started.userCode}. OpenZCAD will reconnect automatically.`
    );
    while (Date.now() < deadline) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 1_000));
      const result = await pollDesktopSignIn();
      if (result.status === 'authorized' && result.session) {
        await host.activateCloudSession(result.session as AuthSession);
        authorized = true;
        return;
      }
    }
    throw new Error('The desktop sign-in attempt expired. Start again.');
  } catch (error) {
    // Said before the cancel below, as the workspace said it.
    host.setSettingsMessage(errorMessage(error, 'Desktop sign-in failed.'));
    throw error;
  } finally {
    if (!authorized) {
      await cancelDesktopSignIn().catch(() => undefined);
    }
  }
}

/** The approval page's attempt, and what it reports back. */
export interface DesktopApprovalHost {
  /** The desktop sign-in attempt in the page's address. */
  attempt: string;
  /** The code the desktop app shows, typed here. */
  code: string;
  /** An iPhone or iPad app's attempt, approved without a code. */
  oneTap: boolean;
  setApproved(approved: true): void;
  setSettingsMessage(message: string): void;
}

/** Approves the attempt; rejects when the server refuses it. */
export async function approveDesktopLogin(
  host: DesktopApprovalHost
): Promise<void> {
  if (host.oneTap) {
    const approval = await api.approveAppLogin(host.attempt);
    const callback = iosSignInCallbackUrl(approval.callbackUrl, host.attempt);
    if (!callback) {
      throw new Error('The server returned an unexpected app sign-in.');
    }
    host.setApproved(true);
    host.setSettingsMessage('Connected. Returning to the OpenZCAD app…');
    // The app's sign-in sheet takes this and closes itself.
    globalThis.location.assign(callback);
    return;
  }
  await api.approveDesktopLogin(host.attempt, host.code);
  host.setApproved(true);
  host.setSettingsMessage(
    'The OpenZCAD app is connected. You can return to it.'
  );
}
