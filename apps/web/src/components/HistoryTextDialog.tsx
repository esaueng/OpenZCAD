import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent
} from 'react';
import { Copy, FileCode2 } from 'lucide-react';
import type { CadPatchProposal } from '@openzcad/ai-contracts';
import {
  compileHistoryEdit,
  printHistory,
  type HistoryEditResult,
  type HistoryTextDiagnostic
} from '@openzcad/scripting';
import type { ProjectDocument } from '@openzcad/shared';
import { useModalFocus } from '../lib/useModalFocus';
import { useKeyboardInset } from '../lib/keyboardInset';
import { historyTextIds } from '../lib/historyTextIds';
import type { PatchSource } from './modelPanels/modelPanelProps';
import {
  historyTextDraftStale,
  useHistoryTextSession,
  type HistoryTextSession
} from './modelPanels/panelViews';

export interface HistoryTextDialogProps {
  document: ProjectDocument;
  /** Why an edit cannot be applied now, or null. */
  editBlocked?: string | null;
  /**
   * Checks the proposal on the exact kernel and commits it as one undo step;
   * resolves false when it was refused (the app says why, and tells
   * `source.refused` an exact check's refusal). Absent, the text
   * is read only.
   */
  onApply?(proposal: CadPatchProposal, source: PatchSource): Promise<boolean>;
  /**
   * The unapplied edit and any Apply in flight, held by the caller so they
   * outlive this dialog closing or remounting (the workspace crossing the
   * phone breakpoint). Absent, the dialog holds its own.
   */
  session?: HistoryTextSession;
  /**
   * Where focus goes on close when the control that opened the dialog is
   * gone (the desktop History panel, unmounted by a switch to the phone
   * layout).
   */
  returnFocus?(): HTMLElement | null;
  onClose(): void;
}

function print(document: ProjectDocument): {
  text: string;
  error: string | null;
} {
  try {
    return { text: printHistory(document), error: null };
  } catch (error) {
    return {
      text: '',
      error:
        error instanceof Error
          ? error.message
          : 'The history could not be printed.'
    };
  }
}

const CHECKING = 'Checking against exact geometry…';

/**
 * L15: the model's feature history as text. A projection of the open
 * document: while the text is unedited it is printed again whenever the
 * document changes, so an edit made in the app shows here at once. An edit
 * here is compiled into the same patch proposal the assistant submits,
 * checked on the exact kernel and committed as one undo step. Loaded on
 * demand with the scripting package, outside the entry bundle.
 */
export default function HistoryTextDialog({
  document,
  editBlocked = null,
  onApply,
  session: heldSession,
  returnFocus,
  onClose
}: HistoryTextDialogProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const textRef = useRef<HTMLTextAreaElement | null>(null);
  const printed = useMemo(() => print(document), [document]);
  // The edit and what it was printed from (null while unedited), and any
  // Apply in flight: held by the caller when given, so a dialog opened
  // again shows an Apply still running instead of taking edits it clears.
  const ownSession = useHistoryTextSession();
  const { draft, setDraft, applying, status, setStatus, startApply } =
    heldSession ?? ownSession;
  const [checked, setChecked] = useState<HistoryEditResult | null>(null);
  useModalFocus(dialogRef, {
    autoFocus: true,
    initialFocusRef: textRef,
    ...(returnFocus ? { returnFocusFallback: returnFocus } : {})
  });
  // An on-screen keyboard shrinks the visual viewport, not 100dvh; the
  // dialog's height subtracts it so the actions stay above the keyboard.
  useKeyboardInset(dialogRef);

  const text = draft?.text ?? printed.text;
  // `text` keeps whole ids; the field draws them short. The names come from
  // what the edit started from, so they do not move while it is typed.
  const baseText = draft?.baseText ?? printed.text;
  const ids = useMemo(() => historyTextIds(baseText), [baseText]);
  const shown = useMemo(() => ids.shorten(text), [ids, text]);
  /** Where an offset in the whole text falls in the text on screen. */
  const shownAt = (offset: number) => ids.shorten(text.slice(0, offset)).length;
  // Pasting a whole id draws it short, and the field would drop the caret at
  // the end of the text.
  const caretRef = useRef<number | null>(null);
  useLayoutEffect(() => {
    const caret = caretRef.current;
    caretRef.current = null;
    if (caret !== null) textRef.current?.setSelectionRange(caret, caret);
  }, [shown]);
  // Written against another document: compiling the whole old text against
  // this one would undo whatever changed since, so it is kept, not applied.
  const stale =
    draft !== null &&
    historyTextDraftStale(draft, document.version, printed.text);
  const editable = Boolean(onApply) && printed.error === null;
  const lineCount = text.split('\n').length - (text.endsWith('\n') ? 1 : 0);

  // A result belongs to the text it checked; any keystroke clears it.
  useEffect(() => setChecked(null), [text]);

  function check(): HistoryEditResult {
    const result = compileHistoryEdit(document, text);
    setChecked(result);
    const errors = result.diagnostics.filter(
      (diagnostic) => diagnostic.severity === 'error'
    ).length;
    setDraft((current) =>
      current?.text === text && Boolean(current.refused) !== errors > 0
        ? { ...current, refused: errors > 0 }
        : current
    );
    setStatus(
      errors > 0
        ? `${errors} problem${errors === 1 ? '' : 's'} to fix before applying.`
        : result.proposal
          ? `${result.summary.length} change${result.summary.length === 1 ? '' : 's'} ready to apply.`
          : 'No changes.'
    );
    return result;
  }

  async function apply() {
    if (!onApply || !draft || stale || applying || editBlocked !== null) {
      return;
    }
    const result = check();
    if (!result.proposal) return;
    const appliedText = draft.text;
    // Marks the draft this Apply checks: its refusal is shown on that draft
    // only, never on one reloaded, edited or opened in another project since.
    const mark = Symbol('history text apply');
    setDraft((held) =>
      held?.text === appliedText ? { ...held, applyMark: mark } : held
    );
    const finish = startApply(appliedText);
    let applied = false;
    let refusal = null as string | null;
    try {
      applied = await onApply(result.proposal, {
        label: 'Edit history text',
        action: 'edit the history text',
        checking: 'Checking the history text against exact geometry…',
        moved:
          'The model changed while the history text was checked. Reload the text and make the edit again.',
        baseVersion: draft.baseVersion,
        refused: (reason) => {
          refusal = reason;
        }
      });
    } finally {
      // Clears the draft only while it is still the text applied, and
      // reports to whichever dialog is open now: this one may have closed.
      finish(
        applied,
        applied
          ? 'Applied as one undo step.'
          : refusal
            ? 'Not applied.'
            : 'Not applied. The status bar says why.'
      );
      // #2141: the exact refusal stays with the text it refused, shown here
      // until that text changes: the status bar's copy expires, and at
      // tablet width it sits inert under this modal.
      if (!applied) {
        setDraft((held) => {
          if (held?.applyMark !== mark) return held;
          const { rebuildRefusal: _previous, applyMark: _mark, ...rest } = held;
          return refusal ? { ...rest, rebuildRefusal: refusal } : rest;
        });
      }
    }
    if (applied) setChecked(null);
  }

  function focusDiagnostic(diagnostic: HistoryTextDiagnostic) {
    const field = textRef.current;
    if (!field) return;
    field.focus();
    field.setSelectionRange(
      shownAt(diagnostic.span.start.offset),
      shownAt(diagnostic.span.end.offset)
    );
  }

  function where(diagnostic: HistoryTextDiagnostic): string {
    const { line, offset } = diagnostic.span.start;
    const at = shownAt(offset);
    return `Line ${line}, column ${at - shown.lastIndexOf('\n', at - 1)}`;
  }

  /** A selection leaves with whole ids, as Copy's text does. */
  function giveSelection(
    field: HTMLTextAreaElement,
    transfer: DataTransfer
  ): boolean {
    const { selectionStart, selectionEnd, value } = field;
    if (selectionStart === selectionEnd) return false;
    transfer.setData(
      'text/plain',
      ids.expand(value.slice(selectionStart, selectionEnd))
    );
    return true;
  }

  function copySelection(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (giveSelection(event.currentTarget, event.clipboardData)) {
      event.preventDefault();
    }
  }

  /**
   * Cut as Copy, then the selection goes. The browser's own cut would put
   * the short ids drawn here on the clipboard, and a step pasted back after
   * an Apply, or into another project, would have lost the ids it had.
   */
  function cutSelection(event: ClipboardEvent<HTMLTextAreaElement>) {
    const field = event.currentTarget;
    if (field.readOnly || !giveSelection(field, event.clipboardData)) return;
    event.preventDefault();
    // The editing command, so the field's own undo brings the cut back.
    if (field.ownerDocument.execCommand?.('delete')) return;
    field.setRangeText('');
    field.dispatchEvent(new Event('input', { bubbles: true }));
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setStatus('Copied');
    } catch {
      setStatus('Copy failed; select the text instead.');
    }
  }

  const diagnostics = checked?.diagnostics ?? [];
  // Once Check found a problem, Apply waits for a Check that passes
  // (#2303), however the draft changed since or the dialog reopened.
  const refused = draft?.refused === true;
  // The exact check's refusal of this very text at its last Apply (#2141).
  const rebuildRefusal = applying ? undefined : draft?.rebuildRefusal;
  // Why Apply is unavailable, shown in the status line: a tooltip alone
  // never shows on a phone.
  const blocked = editable && editBlocked !== null ? editBlocked : null;
  const recheck =
    editable && refused && !status && !applying
      ? 'Check the edit again before applying.'
      : null;
  const shownStatus = [applying ? CHECKING : status, recheck, blocked]
    .filter(Boolean)
    .join(' ');

  return (
    <div className="modal-backdrop">
      <div
        ref={dialogRef}
        className="history-text-dialog oz-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="history-text-dialog-title"
        aria-describedby="history-text-dialog-summary"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="oz-dialog-header">
          <h2 id="history-text-dialog-title">
            <FileCode2 size={16} aria-hidden="true" />
            History as text
          </h2>
          <button
            type="button"
            className="secondary"
            disabled={printed.error !== null}
            onClick={() => void copy()}
          >
            <Copy size={14} aria-hidden="true" />
            Copy
          </button>
        </div>
        <p id="history-text-dialog-summary">
          Every parameter and step of {document.name}, in order.{' '}
          {editable
            ? 'Edit the text, then Check or Apply.'
            : 'Follows the model; read only.'}
        </p>
        {stale && (
          <div className="history-text-stale" role="alert">
            <span>
              The model changed since this draft was started. Copy your text to
              keep it, then reload.
            </span>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setDraft(null);
                setStatus('');
              }}
            >
              Reload text
            </button>
          </div>
        )}
        {printed.error ? (
          <p className="history-text-error" role="alert">
            {printed.error}
          </p>
        ) : (
          <textarea
            ref={textRef}
            className="history-text-body"
            value={shown}
            onCopy={copySelection}
            onCut={cutSelection}
            onDragStart={(event) => {
              giveSelection(event.currentTarget, event.dataTransfer);
            }}
            readOnly={!editable || applying}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            wrap="off"
            aria-label={`History text, ${lineCount} lines`}
            aria-invalid={diagnostics.some(
              (diagnostic) => diagnostic.severity === 'error'
            )}
            onChange={(event) => {
              const next = ids.expand(event.target.value);
              if (ids.shorten(next) !== event.target.value) {
                caretRef.current = ids.shorten(
                  event.target.value.slice(0, event.target.selectionStart)
                ).length;
              }
              setDraft((current) =>
                next === printed.text &&
                (!current ||
                  !historyTextDraftStale(
                    current,
                    document.version,
                    printed.text
                  ))
                  ? null
                  : {
                      text: next,
                      baseVersion: current?.baseVersion ?? document.version,
                      baseText: current?.baseText ?? printed.text,
                      ...(current?.refused ? { refused: true } : {})
                    }
              );
              setStatus('');
            }}
          />
        )}
        {(diagnostics.length > 0 || rebuildRefusal) && (
          <ul className="history-text-diagnostics" aria-label="Problems">
            {rebuildRefusal && (
              <li data-severity="error">
                <span role="alert">
                  Apply refused: {ids.shorten(rebuildRefusal)}
                </span>
              </li>
            )}
            {diagnostics.map((diagnostic, index) => (
              <li key={index} data-severity={diagnostic.severity}>
                <button
                  type="button"
                  onClick={() => focusDiagnostic(diagnostic)}
                >
                  {where(diagnostic)}
                </button>
                <span>
                  {diagnostic.severity === 'warning' ? 'Note: ' : ''}
                  {ids.shorten(diagnostic.message)}
                </span>
              </li>
            ))}
          </ul>
        )}
        {checked?.proposal && checked.summary.length > 0 && (
          <ul className="history-text-changes" aria-label="Changes">
            {checked.summary.map((line, index) => (
              <li key={index}>{ids.shorten(line)}</li>
            ))}
          </ul>
        )}
        <div className="oz-dialog-footer">
          <span className="history-text-status" role="status">
            {shownStatus}
          </span>
          {/* One group, so when it and the status do not fit one row the
              status keeps a row of its own above every button. Apply is the
              answer, so it ends the row. */}
          <div className="history-text-buttons">
            {editable && (
              <button
                type="button"
                className="secondary"
                disabled={draft === null || applying}
                onClick={() => {
                  setDraft(null);
                  setStatus('');
                }}
              >
                Revert
              </button>
            )}
            <button type="button" className="secondary" onClick={onClose}>
              Close
            </button>
            {editable && (
              <>
                <button
                  type="button"
                  className="secondary"
                  disabled={draft === null || applying}
                  onClick={() => check()}
                >
                  Check
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={
                    draft === null ||
                    stale ||
                    applying ||
                    editBlocked !== null ||
                    refused
                  }
                  title={editBlocked ?? undefined}
                  onClick={() => void apply()}
                >
                  Apply
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
