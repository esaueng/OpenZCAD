import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TriangleAlert } from 'lucide-react';
import {
  rowSubstitutionList,
  type RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import { useModalFocus } from '../lib/useModalFocus';

/**
 * #2463: an export refused because parts in it are pinned to configuration
 * rows that cannot be built, offered to the user to export once more using
 * the active configuration for exactly those parts. Every export that can
 * refuse this way (STEP, IGES, the mesh formats, a drawing sheet) opens the
 * same offer.
 */
export interface RowOverrideOffer {
  /** The file the export writes: "STEP", "3MF", "PDF". */
  format: string;
  /** The refusal, as the export said it. */
  refusal: string;
  /** The parts the export would write using the active configuration. */
  parts: readonly RowSubstitution[];
  /** Exports once, substituting exactly `parts`. */
  confirm(): void;
}

/**
 * Where each format that can record a substitution records it. Any other
 * (STL, OBJ, glTF, PLY) is not offered one: STL has no metadata at all,
 * only an 80-byte binary header or an ASCII solid name that slicers and
 * converters rewrite, truncate or drop, so the record would not survive
 * where the file goes.
 */
export const ROW_OVERRIDE_RECORDS: Readonly<Record<string, string>> = {
  STEP: 'the STEP header’s file description',
  IGES: 'the IGES start section',
  '3MF': 'the 3MF metadata',
  Drawing:
    'a note on the sheet, and the PDF’s subject, the SVG’s description or a DXF comment,'
};

/** Why `format` is not offered a substitution. */
export function rowOverrideUnsupported(format: string): string {
  return `${format} files have nowhere to record which parts were exported using the active configuration, so this export cannot substitute them. Export 3MF, STEP or IGES to choose that.`;
}

/** "the active configuration for Boss (Large)". */
export function rowOverrideChoiceLabel(
  parts: readonly RowSubstitution[]
): string {
  return `Export using the active configuration for ${rowSubstitutionList(parts)}`;
}

/** Why a part's pinned row cannot be exported, as a short phrase. */
function rowState(part: RowSubstitution): string {
  return part.kind === 'failed'
    ? 'which cannot be built'
    : 'where a feature failed to rebuild';
}

/**
 * The offer: the refusal and the parts it names, then one unticked choice
 * to export them using the active configuration. Nothing is exported until
 * the box is ticked and the export button pressed; Cancel, the default,
 * leaves the refusal standing. The choice applies to this export only.
 */
export function RowOverrideDialog({
  offer,
  onClose
}: {
  offer: RowOverrideOffer;
  onClose(): void;
}) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const cancelRef = useRef<HTMLButtonElement | null>(null);
  const [chosen, setChosen] = useState(false);
  useModalFocus(dialogRef, { autoFocus: true, initialFocusRef: cancelRef });
  const active = offer.parts[0]?.activeRowName ?? 'the active configuration';
  const recordedIn = ROW_OVERRIDE_RECORDS[offer.format];
  // A sheet is drawn with the substitution first, then exported as any
  // format: its views, not parts, are substituted.
  const drawing = offer.format === 'Drawing';
  const unsupported = recordedIn
    ? null
    : rowOverrideUnsupported(offer.format);
  // Over the whole app, wherever it is opened from (a drawing sheet too).
  return createPortal(
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="export-dialog row-override-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="row-override-title"
        aria-describedby="row-override-refusal"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id="row-override-title">
          <TriangleAlert size={16} aria-hidden="true" />
          {offer.format} export refused
        </h2>
        <p id="row-override-refusal" className="export-dialog-scope">
          {offer.refusal}
        </p>
        <section aria-labelledby="row-override-parts">
          <h3 id="row-override-parts">
            {unsupported
              ? 'Pinned to a configuration that cannot be built'
              : `${drawing ? 'Views' : 'Parts'} that would be substituted`}
          </h3>
          <ul>
            {offer.parts.map((part) => (
              <li key={`${part.componentId}@${part.rowId}`}>
                <strong>{part.componentName}</strong>
                <span>
                  pinned to “{part.rowName}”, {rowState(part)}. The file would
                  hold it as in “{part.activeRowName}”.
                </span>
              </li>
            ))}
          </ul>
        </section>
        {unsupported ? (
          <p className="export-dialog-error" role="alert">
            {unsupported}
          </p>
        ) : (
          <>
            <label className="export-dialog-option row-override-choice">
              <input
                type="checkbox"
                checked={chosen}
                onChange={(event) => setChosen(event.target.checked)}
              />
              <span>{rowOverrideChoiceLabel(offer.parts)}</span>
            </label>
            {chosen ? (
              <p className="row-override-confirm" role="status">
                {drawing ? 'The next export only' : 'This export only'}:{' '}
                {rowSubstitutionList(offer.parts)}{' '}
                {offer.parts.length === 1 ? 'is' : 'are'}{' '}
                {drawing ? 'drawn' : 'written'} as in “{active}”, and{' '}
                {recordedIn} names each {drawing ? 'view' : 'part'}, its
                pinned configuration and “{active}”. The export after it asks
                again.
              </p>
            ) : null}
          </>
        )}
        <div className="export-dialog-actions">
          <button ref={cancelRef} type="button" onClick={onClose}>
            {unsupported ? 'Close' : 'Cancel'}
          </button>
          {unsupported ? null : (
            <button
              type="button"
              className="primary"
              disabled={!chosen}
              onClick={() => {
                onClose();
                offer.confirm();
              }}
            >
              {drawing
                ? `Draw with “${active}” for the next export`
                : `Export ${offer.format} using “${active}”`}
            </button>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
}
