import { useRef } from 'react';
import { Copy } from 'lucide-react';
import { useModalFocus } from '../lib/useModalFocus';
import { MoreText } from './MoreText';

export type SharedLinkCopyDestination = 'account' | 'device';

/**
 * Where "Make a copy" puts a share link's model (ADR-024 slice 5-11; every
 * link since design review I85) for a signed-in visitor: into their account, which
 * stores it encrypted under their own keys when the account encrypts new
 * projects and without end-to-end encryption otherwise, or on this device
 * only. `accountEncrypts` is null while the account is being asked.
 */
export function SharedLinkCopyDialog({
  withoutHistory = false,
  parameters = false,
  accountEncrypts,
  error,
  onRetry,
  onChoose
}: {
  /** L08: the link shares the finished model only, so the copy holds that. */
  withoutHistory?: boolean;
  /**
   * L08: the link shared the parameters too; the copy still keeps only the
   * solids, as the visitor tweaked them.
   */
  parameters?: boolean;
  accountEncrypts: boolean | null;
  error?: string | null;
  onRetry?(): void;
  onChoose(destination: SharedLinkCopyDestination | null): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, { autoFocus: true });
  return (
    <div className="modal-backdrop">
      <div
        className="shared-copy-dialog oz-dialog"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="shared-link-copy-title"
        aria-describedby="shared-link-copy-account"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onChoose(null);
          }
        }}
      >
        <h2 id="shared-link-copy-title">
          <Copy size={16} aria-hidden="true" />
          Make a copy
        </h2>
        <p>
          {withoutHistory && parameters
            ? 'Your own copy as you tweaked it, as solids only.'
            : withoutHistory
              ? 'Your own copy of the finished model, as solids only.'
              : 'Your own copy, with its parameters and history.'}
        </p>
        <MoreText>
          {withoutHistory
            ? `It holds ${parameters ? 'the model as you tweaked it' : 'the finished model'} as imported solids, without the owner’s features, sketches or parameters. Its history lists one imported solid per body. `
            : ''}
          It opens in Build mode. Later changes the owner makes don&apos;t reach
          it.
        </MoreText>
        <p id="shared-link-copy-account" role={error ? 'alert' : undefined}>
          {error
            ? error
            : accountEncrypts === null
              ? 'Checking your account…'
              : accountEncrypts
                ? 'A copy in your account is end-to-end encrypted under your keys.'
                : 'A copy in your account is stored without end-to-end encryption.'}
        </p>
        {error && onRetry ? (
          <button type="button" className="secondary" onClick={onRetry}>
            Retry account check
          </button>
        ) : null}
        <div className="oz-dialog-footer">
          <button
            type="button"
            className="secondary"
            onClick={() => onChoose(null)}
          >
            Cancel
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => onChoose('device')}
          >
            Keep on this device only
          </button>
          <button
            type="button"
            className="primary"
            disabled={accountEncrypts === null}
            onClick={() => onChoose('account')}
          >
            Copy to your account
          </button>
        </div>
      </div>
    </div>
  );
}
