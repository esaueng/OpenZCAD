import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TriangleAlert } from 'lucide-react';
import { listFeaturesInOrder } from '@openzcad/document-core';
import {
  rowSubstitutionList,
  type RowSubstitution
} from '@openzcad/kernel-adapter/row-substitution';
import type { FeatureNode, ProjectDocument } from '@openzcad/shared';
import { describeRowHealth } from '../lib/configurationRowHealthWords';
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
  /**
   * The document refused, whose features name a failed row's sketch as the
   * configuration table names it (`describeRowHealth`).
   */
  document?: ProjectDocument | null;
}

/**
 * Why `part`'s row cannot be built, in the configuration table's words
 * less the row's name ("sketch Distance can't be solved — constraints
 * conflict."), or the refusal's own words when the part carries no build
 * failure (a stand-in, or a drawing view, already worded so).
 */
export function rowOverrideReason(
  part: RowSubstitution,
  features: readonly FeatureNode[]
): string {
  if (part.kind !== 'failed' || !part.failure) return part.reason;
  const said = describeRowHealth(features, part.rowName, {
    kind: 'failed',
    failure: { ...part.failure, reason: part.reason }
  });
  const lead = `${part.rowName}: `;
  return said.startsWith(lead) ? said.slice(lead.length) : said;
}

/**
 * The refusal as the dialog says it: for parts whose rows failed to build,
 * each row once with its parts and why, in the configuration table's words;
 * otherwise the export's own refusal.
 */
export function rowOverrideRefusal(
  offer: Pick<RowOverrideOffer, 'refusal' | 'parts'>,
  features: readonly FeatureNode[]
): string {
  if (!offer.parts.some((part) => part.failure)) return offer.refusal;
  const byRow = new Map<string, { names: string[]; part: RowSubstitution }>();
  for (const part of offer.parts) {
    const row = byRow.get(part.rowId) ?? { names: [], part };
    row.names.push(part.componentName);
    byRow.set(part.rowId, row);
  }
  return `Export refused: ${[...byRow.values()]
    .map(({ names, part }) => {
      const subject =
        names.length === 1
          ? `${names[0]} is`
          : `${names.slice(0, -1).join(', ')} and ${names.at(-1)} are`;
      return `${subject} shown in configuration “${part.rowName}”, which ${
        part.kind === 'failed' ? 'cannot be built' : 'cannot be exported'
      }: ${rowOverrideReason(part, features)}`;
    })
    .join(' ')}`;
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

/** Each offer's own key: a new offer is a new dialog, never the last one's. */
const offerKeys = new WeakMap<RowOverrideOffer, number>();
let lastOfferKey = 0;

/**
 * The offer: the refusal and the parts it names, then one unticked choice
 * to export them using the active configuration. Nothing is exported until
 * the box is ticked and the export button pressed; Cancel, the default,
 * leaves the refusal standing. The choice applies to this export only.
 *
 * Each offer is a dialog of its own (keyed by the offer): one that replaces
 * an open offer starts unticked, Cancel focused, whatever the last showed.
 */
export function RowOverrideDialog(props: {
  offer: RowOverrideOffer;
  onClose(): void;
}) {
  let key = offerKeys.get(props.offer);
  if (key === undefined) {
    key = ++lastOfferKey;
    offerKeys.set(props.offer, key);
  }
  return <RowOverrideChoice key={key} {...props} />;
}

function RowOverrideChoice({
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
  const features = offer.document ? listFeaturesInOrder(offer.document) : [];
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
          {rowOverrideRefusal(offer, features)}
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
