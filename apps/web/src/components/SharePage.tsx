import { useEffect, useRef } from 'react';
import { Link2Off, LoaderCircle, RotateCw } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { FailureDetails } from './FailureDetails';
import { useCompactDocument } from '../lib/compactDocument';
import { useModalFocus } from '../lib/useModalFocus';

export type SharePageState =
  | { phase: 'loading' }
  | {
      phase: 'error';
      title: string;
      message: string;
      guidance: string;
      /** The raw failure text, for a Details disclosure. */
      detail?: string;
      /** A transient failure: retrying the same link can succeed. */
      retryable: boolean;
    };

/** A share destination stays visible until it opens or the visitor leaves. */
export function SharePage({
  state,
  onRetry,
  onBack,
  hasProjects = true,
  compact = false,
  onReturnToModel
}: {
  state: SharePageState;
  onRetry?: () => void;
  onBack: () => void;
  /** Someone following a link often has no projects to go back to. */
  hasProjects?: boolean;
  /** The Compact or Tablet layout. */
  compact?: boolean;
  onReturnToModel?: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const page = useRef<HTMLElement>(null);
  // Ahead of the library and the workspace, which mark it themselves.
  useCompactDocument(compact);
  useModalFocus(page, { enabled: Boolean(onReturnToModel) });
  useEffect(() => {
    const previousTitle = document.title;
    document.title = 'Shared model · OpenZCAD';
    return () => {
      document.title = previousTitle;
    };
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [state]);
  const loading = state.phase === 'loading';
  // A link that is gone or malformed stays that way; only offer retry when
  // the same link can still open, and then make it the primary action.
  const canRetry = state.phase === 'error' && state.retryable && onRetry;
  return (
    <main ref={page} className="share-page" aria-label="Shared model">
      <header className="share-page-brand">
        <BrandMark compact />
        <span>OpenZCAD</span>
        <span className="share-page-label">Shared model</span>
      </header>
      <section className="share-page-card" aria-labelledby="share-page-heading">
        <div
          className={`share-page-icon${loading ? '' : ' error'}`}
          aria-hidden="true"
        >
          {loading ? (
            <LoaderCircle size={22} className="spin" />
          ) : (
            <Link2Off size={22} />
          )}
        </div>
        <div role="status" aria-live="polite">
          <h1 id="share-page-heading" ref={heading} tabIndex={-1}>
            {loading ? 'Opening shared model…' : state.title}
          </h1>
          <p className="share-page-message">
            {loading
              ? 'Loading the model and verifying its files.'
              : state.message}
          </p>
        </div>
        {!loading && <p className="share-page-guidance">{state.guidance}</p>}
        {!loading && <FailureDetails detail={state.detail} />}
        <div className="share-page-actions">
          {canRetry ? (
            <button className="primary" type="button" onClick={onRetry}>
              <RotateCw size={16} aria-hidden="true" />
              Try again
            </button>
          ) : null}
          <button
            className={loading || canRetry ? 'secondary' : 'primary'}
            type="button"
            onClick={onBack}
          >
            {hasProjects ? 'Back to projects' : 'Go to OpenZCAD'}
          </button>
          {onReturnToModel && (
            <button
              className="secondary"
              type="button"
              onClick={onReturnToModel}
            >
              Return to previous model
            </button>
          )}
        </div>
      </section>
    </main>
  );
}
