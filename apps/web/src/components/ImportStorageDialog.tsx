import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { FileInput } from 'lucide-react';
import { useModalFocus } from '../lib/useModalFocus';

/** Where a project made from imported CAD files is kept. */
export type ImportStorage = 'account' | 'device';

export interface ImportStorageDialogProps {
  /** The project the import will make, named after its file. */
  projectName: string;
  onChoose(storage: ImportStorage): void;
  onCancel(): void;
}

/**
 * Asks where a project made from CAD files imported on the Library goes,
 * before anything is created (#2099). Signed in, a new project otherwise
 * lands in the account; a file someone only wants to inspect, or a private
 * draft, must be able to stay on this device without signing out.
 *
 * Neither destination is a default: focus starts on "On this device only",
 * so a reflex Enter sends nothing off the device, and Escape cancels.
 */
export function ImportStorageDialog({
  projectName,
  onChoose,
  onCancel
}: ImportStorageDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const deviceRef = useRef<HTMLButtonElement | null>(null);
  const id = useId();
  useModalFocus(dialogRef, { autoFocus: true, initialFocusRef: deviceRef });

  return createPortal(
    <div className="modal-backdrop confirm-backdrop">
      <div
        ref={dialogRef}
        className="confirm-dialog import-storage-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-body`}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onCancel();
          }
        }}
      >
        <h2 id={`${id}-title`}>
          <FileInput size={16} aria-hidden="true" />
          Where should {projectName} be kept?
        </h2>
        <div id={`${id}-body`} className="confirm-dialog-body">
          <p>
            The import makes a new project. Keep it on this device only, or save
            it to your account to open it on other devices.
          </p>
        </div>
        <div className="confirm-dialog-actions oz-dialog-footer">
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            ref={deviceRef}
            type="button"
            className="secondary"
            onClick={() => onChoose('device')}
          >
            On this device only
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => onChoose('account')}
          >
            Save to my account
          </button>
        </div>
      </div>
    </div>,
    document.body
  );
}
