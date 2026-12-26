import { useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Lock } from 'lucide-react';
import {
  LIVE_AGENT_CONSENT_FINALITY,
  LIVE_AGENT_CONSENT_ITEMS,
  LIVE_AGENT_CONSENT_TRANSIT
} from '../../lib/agent/liveAgentConsentCopy';
import { useModalFocus } from '../../lib/useModalFocus';
import { MoreText } from '../MoreText';

/**
 * The question an encrypted project asks before a live agent's first tool
 * call (L21 slice B5, owner decision D3): what the agent's tools return,
 * that it goes to the agent on the user's own computer and on to that
 * agent's model, and that it cannot be recalled. The session does not
 * exist until the user allows it.
 */
export function LiveAgentConsentDialog({
  clientName,
  error,
  onAllow,
  onCancel
}: {
  clientName: string | null;
  error?: string | null;
  onAllow(): Promise<void> | void;
  onCancel(): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const [busy, setBusy] = useState(false);
  useModalFocus(ref, { autoFocus: true });
  const agent = clientName
    ? `the local agent “${clientName}”`
    : 'the local agent';
  return createPortal(
    <div className="modal-backdrop confirm-backdrop" data-live-agent-consent="">
      <div
        ref={ref}
        className="assistant-consent-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) {
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <h2 id={titleId}>
          <Lock size={16} aria-hidden="true" />
          Let a local agent read this encrypted project?
        </h2>
        <p>
          The agent cannot work on encrypted data. Each tool it calls returns
          plaintext to {agent} on your computer. Its answers contain:
        </p>
        <ul className="assistant-consent-list">
          {LIVE_AGENT_CONSENT_ITEMS.map((item) => (
            <li key={item.label}>
              <strong>{item.label}.</strong> {item.detail}
            </li>
          ))}
        </ul>
        <p>{LIVE_AGENT_CONSENT_TRANSIT}</p>
        <p>
          {LIVE_AGENT_CONSENT_FINALITY} This choice is for you, on this project
          only.
        </p>
        <MoreText summary="Details">
          Your choice is remembered: a local agent you connect to this project
          later can read it too, once you approve that connection. It is
          separate from the assistant’s access, which stays as it is. To stop
          local agents, revoke this under Settings › Encryption › Local agent
          access.
        </MoreText>
        {error ? (
          <p className="assistant-consent-error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="assistant-consent-actions oz-dialog-footer">
          <button
            type="button"
            className="secondary"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (!busy) onCancel();
            }}
          >
            Don’t allow
          </button>
          <button
            type="button"
            className="primary"
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              setBusy(true);
              void Promise.resolve(onAllow()).finally(() => setBusy(false));
            }}
          >
            Allow for this project
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
