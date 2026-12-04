import { CAD_IMPORT_ACCEPT, fileAccept } from '../lib/appleTouch';
import { useRef, type Ref } from 'react';
import { Upload } from 'lucide-react';

/**
 * The file picker behind Import project, without a button of its own: for a
 * menu row that opens it (the compact library's ⋯ sheet).
 */
export function ProjectImportInput({
  ref,
  onImport,
  onImportFiles
}: {
  ref?: Ref<HTMLInputElement>;
  onImport(file: File): void;
  /** As the button's: CAD files as well as a backup, several at once. */
  onImportFiles?(files: File[]): void;
}) {
  return (
    <input
      ref={ref}
      type="file"
      accept={fileAccept(
        onImportFiles ? `.openzcad,${CAD_IMPORT_ACCEPT}` : '.openzcad'
      )}
      multiple={onImportFiles !== undefined}
      aria-label="Import project backup"
      hidden
      onChange={(event) => {
        const files = Array.from(event.currentTarget.files ?? []);
        event.currentTarget.value = '';
        if (files.length === 0) return;
        if (onImportFiles) onImportFiles(files);
        else onImport(files[0]!);
      }}
    />
  );
}

export function ProjectImportButton({
  onImport,
  onImportFiles,
  disabled = false,
  className = 'topbar-menu-item',
  hint,
  title,
  shortLabel
}: {
  onImport(file: File): void;
  /**
   * Takes CAD files as well as a backup, several at once (a .shapr + STEP
   * pair): the start screen makes a project from them. Replaces `onImport`.
   */
  onImportFiles?(files: File[]): void;
  disabled?: boolean;
  className?: string;
  /** A second line under the label, for the menu's format column. */
  hint?: string;
  /** A tooltip, for where the label is clipped down to the icon. */
  title?: string;
  /** A shorter visible label where the context already says "project";
   *  the button keeps its full name for assistive technology. */
  shortLabel?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <button
        type="button"
        className={className}
        disabled={disabled}
        title={title}
        aria-label={shortLabel ? 'Import project' : undefined}
        onClick={() => input.current?.click()}
      >
        <Upload size={14} aria-hidden="true" />
        <span>{shortLabel ?? 'Import project'}</span>
        {hint ? <small>{hint}</small> : null}
      </button>
      <ProjectImportInput
        ref={input}
        onImport={onImport}
        {...(onImportFiles && { onImportFiles })}
      />
    </>
  );
}
