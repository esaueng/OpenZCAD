import { RimChoiceActions } from './RimChoiceActions';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertTriangle, Info, X } from 'lucide-react';
import type { SelectionCalloutOperation } from '../lib/selectionCallout';
import { formatNumber } from '../lib/model';
import {
  adviceSizes,
  adviceWithUnit,
  refusalSizeText,
  type RefusalSizeUnit
} from '../lib/inPlace/sizeRefusal';
import { REFUSAL_STATUS_LABELS, refusalSummary } from '../lib/refusalSummary';
import {
  SAVE_REPRODUCTION_HINT,
  SAVE_REPRODUCTION_LABEL
} from '../lib/selectionCalloutView';
import { OWN_ENTER_ATTRIBUTE } from '../lib/exactEntryShortcut';
import { raiseCompactSheet } from './compact/compactSlots';

export interface EditRefusalProps {
  /** The refused operation: its error, title and ways out. */
  operation: SelectionCalloutOperation;
  /**
   * `control`: one line under the value being edited, at the pick. `bar`:
   * the compact "Not built · Why?" in the guidance row, for when no control
   * is open to carry it (a refused drag); its explanation opens upward.
   */
  variant: 'control' | 'bar';
  /**
   * How the refusal's stored-unit sizes are shown: the document (stored and
   * display units), which writes them in the display unit, or a bare unit
   * name ("mm"). The "Use …" size is kept apart from the refused one.
   */
  unitLabel: RefusalSizeUnit;
  /** Puts a size the adapter proved buildable, in stored units, into the value. */
  onTrySize?(size: number): void;
  /** Leaves this pick so another edge or face can be chosen. */
  onPickAnother?(): void;
  /** "Pick another edge": names what is picked again. */
  pickAnotherLabel?: string;
  /** Id for the short line, so the value field can be described by it. */
  lineId?: string;
  /** Whether the explanation is open: the key hints say what Esc does. */
  onOpenChange?(open: boolean): void;
  /**
   * Opens the explanation when it changes to a positive count, including on
   * mount: the top bar's "Edit not applied" asks for the Why it stands for.
   * Zero asks for nothing.
   */
  revealRequest?: number;
}

/**
 * A refused edit, on the control that made it.
 *
 * One line says what happened (the status in words, a short headline, and
 * that the solid is unchanged, or which size the preview left on the stage
 * is) with the remedies that are proved: a size the
 * adapter built, the last value that built. "Why?" opens the cause in place
 * with the rest of the ways out. Only the line is a live region, so opening
 * and closing the explanation announces nothing but itself.
 *
 * Escape closes an open explanation before anything else hears it, which is
 * the first rung of the edit's Escape ladder: explanation, then the edit,
 * then the selection.
 */
export function EditRefusal({
  operation,
  variant,
  unitLabel,
  onTrySize,
  onPickAnother,
  pickAnotherLabel = 'Pick another',
  lineId,
  onOpenChange,
  revealRequest = 0
}: EditRefusalProps) {
  const error = operation.error;
  const ownLineId = useId();
  const cardId = useId();
  const detailId = useId();
  const whyRef = useRef<HTMLButtonElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  // One refusal is one operation's one sentence: any change opens closed.
  const identity = `${operation.title}\u0000${error?.message ?? ''}`;
  const [why, setWhy] = useState({ identity, open: false, details: false });
  if (why.identity !== identity && (why.open || why.details))
    setWhy({ identity, open: false, details: false });
  const open = why.identity === identity && why.open;
  const setOpen = (next: boolean) =>
    setWhy({ identity, open: next, details: false });
  // The kernel's own words, shown in place: "Technical details" used to
  // leave the workspace for Settings › Activity log (QA 2026-11-14 #18).
  const detailsOpen = open && why.details;

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  useEffect(() => {
    onOpenChangeRef.current?.(open);
  }, [open]);
  useEffect(() => () => onOpenChangeRef.current?.(false), []);

  const identityRef = useRef(identity);
  identityRef.current = identity;
  // In the compact sheet a refusal needs the room to be read, as a
  // command's does (`InPlaceCommandBar`): at peek the sheet showed the
  // status line and cut off Why? under it, and an explanation opened there
  // stood below the fold (issue #3309, an imported tee's resize). Outside a
  // sheet the request goes nowhere.
  const refused = Boolean(error);
  useEffect(() => {
    if (refused) raiseCompactSheet(rootRef.current, 'half');
  }, [refused, identity]);
  useEffect(() => {
    if (!open) return;
    raiseCompactSheet(rootRef.current, 'half');
    // After the sheet has had a frame to rise: the explanation, whole, in
    // the sheet's page. On the stage the card opens where it is drawn.
    const frame = requestAnimationFrame(() => {
      const card = cardRef.current;
      if (card?.closest('.compact-sheet'))
        card.scrollIntoView?.({ block: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    if (revealRequest <= 0) return;
    setWhy({ identity: identityRef.current, open: true, details: false });
    whyRef.current?.focus();
  }, [revealRequest]);

  useEffect(() => {
    if (!open) return;
    // Capture, so the explanation closes before the editor (which would
    // cancel the value) or the workspace (which would clear the pick) acts.
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      setWhy((current) => ({ ...current, open: false, details: false }));
      // Focus inside the card would be left on a removed node.
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('.edit-refusal-card'))
        whyRef.current?.focus();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open]);

  if (!error) return null;
  const summary = refusalSummary(error, operation.title);
  const choosingRim = summary.status === 'choice-required';
  const StatusIcon = choosingRim ? Info : AlertTriangle;
  const culprit = error.culprit;
  const id = lineId ?? ownLineId;
  const compact = variant === 'bar';
  const trySize =
    summary.trySize !== undefined && onTrySize ? summary.trySize : undefined;
  const advice =
    error.advice?.kind === 'smaller-size' ? error.advice.reason : null;
  const cause =
    advice !== null && summary.cause === advice
      ? adviceWithUnit(advice, unitLabel)
      : summary.cause;
  const tryLabel =
    trySize === undefined
      ? ''
      : typeof unitLabel === 'string'
        ? `Use ${formatNumber(trySize)} ${unitLabel}`.trim()
        : `Use ${refusalSizeText(String(trySize), unitLabel, advice ? adviceSizes(advice) : [])}`;
  return (
    <div
      ref={rootRef}
      className={`edit-refusal is-${variant}${open ? ' is-open' : ''}`}
      data-status={summary.status}
      // Enter on Why? or Use is that button's. The workspace's key
      // handler read it as the pick's value entry and cancelled the press:
      // in the compact sheet, Enter on Why? opened the keypad instead.
      {...{ [OWN_ENTER_ATTRIBUTE]: '' }}
      // The viewport must never read a press here as a pick or an orbit.
      onPointerDown={(event) => event.stopPropagation()}
    >
      <div className="edit-refusal-row">
        {/* The live region holds the words only; the buttons beside it are
            outside, so pressing one announces nothing but itself. */}
        <span
          id={id}
          className="edit-refusal-line"
          role={choosingRim ? 'status' : 'alert'}
        >
          <StatusIcon size={13} aria-hidden="true" />
          <strong>{REFUSAL_STATUS_LABELS[summary.status]}</strong>
          <span
            className="edit-refusal-headline"
            // The guidance row clips a long one; the whole is its tooltip.
            title={compact ? summary.headline : undefined}
          >
            {summary.headline}
          </span>
          {!compact && (
            <span className="edit-refusal-unchanged">
              {operation.shownSizeLabel ?? 'Solid unchanged'}
            </span>
          )}
        </span>
        {!compact && trySize !== undefined && (
          <button
            type="button"
            className="edit-refusal-action"
            onClick={() => onTrySize!(trySize)}
          >
            {tryLabel}
          </button>
        )}
        {operation.onChooseRim &&
          operation.error?.code === 'ambiguous_rim_chamfer' && (
            <RimChoiceActions
              choose={operation.onChooseRim}
              className="edit-refusal-action"
            />
          )}
        {operation.keepLastValidLabel && (
          <button
            type="button"
            className="edit-refusal-action"
            onClick={operation.onKeepLastValid}
          >
            {operation.keepLastValidLabel}
          </button>
        )}
        <button
          ref={whyRef}
          type="button"
          className="edit-refusal-why"
          aria-expanded={open}
          aria-controls={cardId}
          onClick={() => setOpen(!open)}
        >
          Why?
        </button>
      </div>
      {/* The row keeps its one line: what the stage shows goes under it. */}
      {compact && operation.shownSizeLabel && (
        <p className="edit-refusal-shown" aria-live="polite">
          {operation.shownSizeLabel}
        </p>
      )}
      {open && (
        <div
          ref={cardRef}
          id={cardId}
          className="edit-refusal-card"
          role="group"
          // The line it opens from says the headline; said again here it was
          // the same sentence twice, one over the other.
          aria-label={summary.headline}
        >
          <div className="edit-refusal-card-head">
            <p>{cause}</p>
            <button
              type="button"
              className="edit-refusal-close"
              aria-label="Close explanation"
              onClick={() => {
                setOpen(false);
                whyRef.current?.focus();
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
          {compact && (
            <p className="edit-refusal-unchanged">The solid is unchanged.</p>
          )}
          <div className="edit-refusal-card-actions">
            {compact && trySize !== undefined && (
              <button
                type="button"
                className="edit-refusal-action is-primary"
                onClick={() => onTrySize!(trySize)}
              >
                {tryLabel}
              </button>
            )}
            {culprit && (
              <button
                type="button"
                className="edit-refusal-action is-primary"
                onClick={() => operation.onEditCulprit(culprit.featureId)}
              >
                {`Edit “${culprit.featureName}”`}
              </button>
            )}

            {onPickAnother && summary.pickAnother && (
              <button
                type="button"
                className="edit-refusal-action"
                onClick={onPickAnother}
              >
                {pickAnotherLabel}
              </button>
            )}
            {error.detail && (
              <button
                type="button"
                className="edit-refusal-action is-quiet"
                aria-expanded={detailsOpen}
                aria-controls={detailId}
                onClick={() =>
                  setWhy({ identity, open: true, details: !detailsOpen })
                }
              >
                Technical details
              </button>
            )}
            {error.detail && operation.onSaveReproduction && (
              <button
                type="button"
                className="edit-refusal-action is-quiet"
                title={SAVE_REPRODUCTION_HINT}
                onClick={operation.onSaveReproduction}
              >
                {SAVE_REPRODUCTION_LABEL}
              </button>
            )}
          </div>
          {error.detail && detailsOpen && (
            <div id={detailId} className="edit-refusal-detail">
              <pre>{error.detail}</pre>
              <button
                type="button"
                className="edit-refusal-action is-quiet"
                onClick={operation.onViewDetails}
              >
                Open activity log
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
