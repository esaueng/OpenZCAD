import { useId } from 'react';
import { Sparkles } from 'lucide-react';
import {
  ASSISTANT_OPT_IN_ALLOW,
  ASSISTANT_OPT_IN_CHOICE,
  ASSISTANT_OPT_IN_DECLINE,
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
  onChoose
}: {
  zeroDataRetention: boolean;
  provider: string;
  model: string;
  /** Why the account's answer could not be read or saved. */
  error?: string | null;
  onChoose(allowed: boolean): void;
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
      {error ? (
        <p className="assistant-optin-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="assistant-optin-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => onChoose(false)}
        >
          {ASSISTANT_OPT_IN_DECLINE}
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => onChoose(true)}
        >
          {ASSISTANT_OPT_IN_ALLOW}
        </button>
      </div>
    </section>
  );
}
