import { useId } from 'react';
import { Sparkles } from 'lucide-react';
import {
  ASSISTANT_OPT_IN_ALLOW,
  ASSISTANT_OPT_IN_CHOICE,
  ASSISTANT_OPT_IN_DECLINE,
  ASSISTANT_OPT_IN_DECLINE_SAVING,
  ASSISTANT_OPT_IN_SENT,
  ASSISTANT_OPT_IN_TITLE,
  ASSISTANT_OPT_IN_ZERO_DATA_RETENTION,
  assistantOptInProvider
} from '../../lib/assistant/dataConsentCopy';

/**
 * The account's one-time question before the built-in assistant's first
 * request: what leaves this device, who receives it, and a plain way to
 * say no. The Worker refuses built-in requests until it is answered yes.
 */
export function AssistantOptIn({
  zeroDataRetention,
  provider,
  model,
  error = null,
  saving = false,
  allowUnavailable = false,
  retryUnavailable = false,
  declineSaving = false,
  onChoose,
  onRetry,
  onReload
}: {
  zeroDataRetention: boolean;
  provider: string;
  model: string;
  /** Why the account's answer could not be read or saved. */
  error?: string | null;
  /** An answer is being saved: neither choice is taken meanwhile. */
  saving?: boolean;
  /**
   * "Use AI" cannot be taken yet: the record it would be based on is
   * unknown or being read again. "Don't use AI" needs no record, and is
   * taken whatever this says.
   */
  allowUnavailable?: boolean;
  /** Try again cannot be taken yet (it would resend a "Use AI"). */
  retryUnavailable?: boolean;
  /** A "Don't use AI" is on its way: the AI is already off here. */
  declineSaving?: boolean;
  onChoose(allowed: boolean): void;
  /** Sends the answer whose save failed again; absent when none did. */
  onRetry?: () => void;
  /**
   * Reads the account's answer again after a failed read, so the choices
   * are never stuck; absent while the last read did not fail.
   */
  onReload?: () => void;
}) {
  const titleId = useId();
  return (
    <section className="assistant-optin" aria-labelledby={titleId}>
      <h3 id={titleId}>
        <Sparkles size={14} aria-hidden="true" />
        {ASSISTANT_OPT_IN_TITLE}
      </h3>
      <p>{ASSISTANT_OPT_IN_SENT}</p>
      <p>
        {zeroDataRetention
          ? ASSISTANT_OPT_IN_ZERO_DATA_RETENTION
          : assistantOptInProvider(provider, model)}
      </p>
      <p>{ASSISTANT_OPT_IN_CHOICE}</p>
      {declineSaving ? (
        <p className="assistant-optin-status" role="status">
          {ASSISTANT_OPT_IN_DECLINE_SAVING}
        </p>
      ) : null}
      {error ? (
        <p className="assistant-optin-error" role="alert">
          {error}
        </p>
      ) : null}
      {onReload ? (
        <div className="assistant-optin-actions">
          <button type="button" className="secondary" onClick={onReload}>
            Reload
          </button>
        </div>
      ) : null}
      {onRetry ? (
        <div className="assistant-optin-actions">
          <button
            type="button"
            className="secondary"
            disabled={saving || retryUnavailable}
            onClick={onRetry}
          >
            Try again
          </button>
        </div>
      ) : null}
      <div className="assistant-optin-actions">
        <button
          type="button"
          className="secondary"
          disabled={saving}
          onClick={() => onChoose(false)}
        >
          {ASSISTANT_OPT_IN_DECLINE}
        </button>
        <button
          type="button"
          className="primary"
          disabled={saving || allowUnavailable}
          onClick={() => onChoose(true)}
        >
          {ASSISTANT_OPT_IN_ALLOW}
        </button>
      </div>
    </section>
  );
}
