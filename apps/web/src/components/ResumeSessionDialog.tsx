import { useRef } from 'react';
import { History } from 'lucide-react';
import type { ProjectWorkspaceSession } from '@openzcad/shared';
import { useModalFocus } from '../lib/useModalFocus';
import { MoreText } from './MoreText';

export function ResumeSessionDialog({
  session,
  alsoOpen = false,
  onChoose
}: {
  session: ProjectWorkspaceSession;
  alsoOpen?: boolean;
  onChoose(resume: boolean): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useModalFocus(ref, { autoFocus: true });
  return (
    <div className="modal-backdrop">
      <div
        className="save-revision-dialog oz-dialog"
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby="resume-session-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onChoose(false);
          }
        }}
      >
        <h2 id="resume-session-title">
          <History size={16} aria-hidden="true" />
          Resume where you left off?
        </h2>
        <p>
          {session.deviceLabel} · {new Date(session.updatedAt).toLocaleString()}
        </p>
        <p>Brings back your view, selection and panels.</p>
        <MoreText>
          Your latest project and undo history open with either choice.
        </MoreText>
        {alsoOpen && <p>This project is also open in another session.</p>}
        <div className="oz-dialog-footer">
          <button
            type="button"
            className="secondary"
            onClick={() => onChoose(false)}
          >
            Open with default view
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => onChoose(true)}
          >
            Resume session
          </button>
        </div>
      </div>
    </div>
  );
}
