import { useLayoutEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import {
  platformShortcutLabel,
  referenceKeyShown
} from '../lib/platformShortcut';
import {
  liveKeyboardGroups,
  POINTER_CONTROL_GROUPS,
  TOUCH_CONTROL_GROUP,
  type ControlReferenceGroup
} from '../lib/controlReference';
import { useKeymap } from '../lib/keymap';
import { useModalFocus } from '../lib/useModalFocus';
import { tourStepBody, WORKSPACE_TOUR_STEPS } from '../lib/workspaceTour';
import { TOUCH_ONLY_QUERY, useMediaQuery } from '../hooks/useMediaQuery';
import { useTouchFrame } from '../hooks/useWorkspaceShell';

interface ShortcutsOverlayProps {
  onClose(): void;
  onTour?(): void;
  tourDeferred?: boolean;
}

/**
 * "?" control reference.
 *
 * Keyboard only, until now — which left the mouse bindings undiscoverable
 * anywhere in the product. Orbit is Shift+drag and pan is right-drag; neither
 * is guessable, and left-drag on empty space box-selects instead, so a new
 * user who tries the obvious gesture clears their selection rather than
 * turning the model.
 */
function ControlSection({ group }: { group: ControlReferenceGroup }) {
  return (
    <section>
      <h3 className="section-title">{group.title}</h3>
      <dl>
        {group.items.map((item) => (
          <div key={item.id} className="shortcut-row">
            <dt>
              {item.action}
              {item.id === 'move'
                ? ' (Build mode)'
                : item.id === 'measure'
                  ? ' (View / Tweak)'
                  : ''}
            </dt>
            <dd>
              <span className="shortcut-key-sequence">
                {item.keys.length > 0
                  ? item.keys.map((key) => (
                      <kbd key={key}>{referenceKeyShown(key)}</kbd>
                    ))
                  : 'Unassigned'}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

export function ShortcutsOverlay({
  onClose,
  onTour,
  tourDeferred = false
}: ShortcutsOverlayProps) {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);
  const [entered, setEntered] = useState(false);
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      // Only the list's own foot padding left is nothing more to read.
      const foot = parseFloat(getComputedStyle(list).paddingBottom) || 0;
      setMoreBelow(
        list.scrollHeight - list.scrollTop - list.clientHeight > foot + 2
      );
    };
    measure();
    list.addEventListener('scroll', measure, { passive: true });
    // Opening the keys on touch lengthens the list inside a box that keeps
    // its size. A details' toggle does not bubble, so it is caught going down.
    list.addEventListener('toggle', measure, true);
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(list);
    return () => {
      list.removeEventListener('scroll', measure);
      list.removeEventListener('toggle', measure, true);
      observer?.disconnect();
    };
  }, []);
  // The keys as the user has them, remaps included.
  const keymap = useKeymap();
  const touchOnly = useMediaQuery(TOUCH_ONLY_QUERY);
  const frame = useTouchFrame();

  const keySections = [
    ...liveKeyboardGroups(keymap),
    ...POINTER_CONTROL_GROUPS
  ].map((group) => <ControlSection key={group.id} group={group} />);

  // Opened by "?" from the workspace, so nothing inside has focus yet: the
  // list takes it, so the arrows and Page Down scroll at once. On Close, the
  // first control, the ring was the strongest thing on the sheet.
  // The workspace keymap toggles and closes this sheet, so it must still
  // reach the map while the sheet is up.
  useModalFocus(dialogRef, {
    autoFocus: true,
    initialFocusRef: listRef,
    workspaceKeys: true
  });

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        className="shortcuts-card oz-dialog is-framed"
        role="dialog"
        aria-modal="true"
        // Named by its title: it lists pointer controls too, and was
        // announced as "Keyboard shortcuts" under a heading reading Controls.
        aria-labelledby="shortcuts-title"
        data-more={moreBelow || undefined}
        ref={dialogRef}
      >
        <div className="oz-dialog-header">
          <h2 id="shortcuts-title">Help &amp; controls</h2>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
        {/* The scroller takes focus: Close was the only stop, so arrows and
            Page Down could not reach the half of the list below the fold. */}
        <div
          className="shortcuts-grid"
          ref={listRef}
          tabIndex={0}
          // The list fills the sheet, so the focus it opens with needs no
          // ring; one the user moves back to it does.
          data-opened={!entered || undefined}
          onBlur={() => setEntered(true)}
          role="region"
          aria-label="Controls list"
        >
          <section>
            <h3 className="section-title">Modeling guide</h3>
            {/* The guide's own steps, as its button opens them: a separate
                five-step list here launched a four-step tour (13 November
                review I17). */}
            <ol className="shortcuts-guide">
              {WORKSPACE_TOUR_STEPS.map((step) => (
                <li key={step.id}>
                  <strong>{step.title}:</strong>{' '}
                  {tourStepBody(
                    step,
                    (id) => {
                      const chord = keymap.label(id);
                      return chord ? platformShortcutLabel(chord) : undefined;
                    },
                    touchOnly,
                    frame
                  )}
                </li>
              ))}
            </ol>
            {onTour && (
              <button
                type="button"
                className="secondary shortcuts-tour"
                onClick={onTour}
              >
                {tourDeferred
                  ? 'Resume modeling guide after this command'
                  : 'Open modeling guide'}
              </button>
            )}
          </section>
          {touchOnly ? (
            // What a finger does leads; the keys are a press away, for the
            // day a keyboard is paired.
            <>
              <ControlSection group={TOUCH_CONTROL_GROUP} />
              <details className="shortcuts-more">
                <summary>Keyboard and mouse</summary>
                <div className="shortcuts-columns">{keySections}</div>
              </details>
            </>
          ) : (
            <div className="shortcuts-columns">{keySections}</div>
          )}
        </div>
      </div>
    </div>
  );
}
