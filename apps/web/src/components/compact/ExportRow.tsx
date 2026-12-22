import { useId, type ReactNode } from 'react';

/**
 * A file format on a tray's Export page: its short word, and under it what
 * the file is for, since a bare "STEP" or "DXF" says nothing to someone who
 * does not know the format. The name keeps the verb for assistive tech; the
 * use is its description.
 */
export function ExportRow({
  name,
  word,
  use,
  icon,
  disabled,
  title,
  onExport
}: {
  name: string;
  word: string;
  use: string;
  icon: ReactNode;
  disabled: boolean;
  title?: string;
  onExport(): void;
}) {
  const useNoteId = useId();
  return (
    <li>
      <button
        type="button"
        className="compact-menu-row"
        aria-label={name}
        aria-describedby={useNoteId}
        disabled={disabled}
        title={title}
        onClick={onExport}
      >
        <span className="compact-menu-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="compact-menu-label" aria-hidden="true">
          {word}
        </span>
        <small id={useNoteId} className="compact-menu-detail">
          {use}
        </small>
      </button>
    </li>
  );
}
