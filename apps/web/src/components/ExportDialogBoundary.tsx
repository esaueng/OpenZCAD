import { Download } from 'lucide-react';
import { useRef, type ReactNode } from 'react';
import { ErrorBoundary } from './ErrorBoundary';
import { useModalFocus } from '../lib/useModalFocus';

function ExportUnavailable({ onClose }: { onClose(): void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocus(dialogRef, { autoFocus: true });
  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="export-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-unavailable-title"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id="export-unavailable-title">
          <Download size={16} aria-hidden="true" />
          Export unavailable
        </h2>
        <p role="alert">
          The export panel could not load. Save your work before reloading to
          try again.
        </p>
        <div className="oz-dialog-footer">
          <button type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

export function ExportDialogBoundary({
  children,
  onClose
}: {
  children: ReactNode;
  onClose(): void;
}) {
  // A missing deployment chunk must not unmount the document's workspace.
  return (
    <ErrorBoundary
      label="Mesh export"
      fallback={<ExportUnavailable onClose={onClose} />}
    >
      {children}
    </ErrorBoundary>
  );
}
