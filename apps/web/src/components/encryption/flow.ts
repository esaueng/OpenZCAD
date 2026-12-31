import { parseRecoveryKey, type Bytes } from '@openzcad/crypto';
import {
  EncryptionFlowError,
  type E2eeContext,
  type EncryptionState
} from '../../lib/e2ee/accountKeys';
import { DeviceListPinConflict } from '../../lib/e2ee/deviceStore';
import { E2eeApiError } from '../../lib/e2ee/e2eeApi';
import { PasskeyError } from '../../lib/e2ee/passkeys';
import { saveFile } from '../../lib/saveFile';

export interface RunOptions {
  /** A reload that announces a state change only when it found one. */
  readOnly?: boolean;
  /**
   * The reload behind a page drawn from its last opening: the page's buttons
   * stay live, and any other work cancels it.
   */
  behind?: boolean;
  /**
   * Where a failure is said. Without it the page's alert says it; a dialog
   * passes its own, so the message appears next to what was tried.
   */
  onError?(message: string): void;
}

/** What every encryption flow shares with the page that hosts it. */
export interface Shared {
  ctx: E2eeContext;
  busy: boolean;
  run(
    work: () => Promise<EncryptionState | void>,
    options?: RunOptions
  ): Promise<boolean>;
}

export function messageFor(error: unknown): string {
  if (
    error instanceof EncryptionFlowError ||
    error instanceof E2eeApiError ||
    error instanceof PasskeyError ||
    error instanceof DeviceListPinConflict
  ) {
    return error.message;
  }
  if (error instanceof Error && error.name === 'E2eeError') {
    return `The keys did not verify: ${error.message}`;
  }
  if (
    error instanceof Error &&
    (error.name === 'DeviceRemovalError' ||
      error.name === 'ProjectGroupError' ||
      // ADR-024 stage (b): the post-quantum switch's own refusals (an
      // un-migrated credential, a downgrade) say what to do instead.
      error.name === 'PqSwitchError' ||
      error.name === 'PqDowngradeError' ||
      error.name === 'HistoricalUnlock')
  ) {
    return error.message;
  }
  return 'Encryption keys are unavailable right now. Check your connection and try again.';
}

export const NOT_A_RECOVERY_KEY =
  'That is not a recovery key. Check it for typos: it is 56 letters and digits in groups of four.';

export async function readRecoveryKey(text: string): Promise<Bytes> {
  try {
    return await parseRecoveryKey(text);
  } catch {
    throw new EncryptionFlowError('wrong-recovery-key', NOT_A_RECOVERY_KEY);
  }
}

export function isWrongRecoveryKey(
  error: unknown
): error is EncryptionFlowError {
  return (
    error instanceof EncryptionFlowError && error.code === 'wrong-recovery-key'
  );
}

export function formatDate(value: number | string): string {
  return new Date(value).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

/**
 * Saves a recovery key as a text file the user keeps offline: through the
 * shared saver, whose file outlives the click. WebKit reads it only after,
 * and one withdrawn at once could be the one file that never arrived.
 */
export function downloadRecoveryKey(formatted: string): void {
  const blob = new Blob(
    [
      `OpenZCAD recovery key\n\n${formatted}\n\nKeep this somewhere safe and offline. It opens your encryption keys on any device. OpenZCAD cannot recover it for you.\n`
    ],
    { type: 'text/plain' }
  );
  void saveFile('openzcad-recovery-key.txt', blob);
}
