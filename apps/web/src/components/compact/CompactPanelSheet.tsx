import {
  AlertTriangle,
  History,
  Layers,
  ListOrdered,
  MessageSquare,
  SlidersHorizontal,
  type LucideIcon
} from 'lucide-react';
import {
  useEffect,
  useRef,
  type KeyboardEvent as ReactKeyboardEvent
} from 'react';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import type { CompactPanels } from './compactSlots';
import { whenSheetSettles } from './CompactTray';
import {
  COMPACT_PANEL_TITLES,
  COMPACT_SIDE_SHEET_MEDIA,
  type CompactPanelId
} from './panelSheet';

/** The regular panels' rail glyphs, and Comments' own. */
export const PANEL_ICONS: Readonly<Record<CompactPanelId, LucideIcon>> = {
  history: ListOrdered,
  bodies: Layers,
  parameters: SlidersHorizontal,
  revisions: History,
  diagnostics: AlertTriangle,
  comments: MessageSquare
};

/**
 * The room a closed side sheet is still to give back, by the slot it asks
 * through: the call that cancels it, before it is asked or once asked. The
 * sheet's page unmounts as it closes, so the next one to stand reads it
 * here. History reopened 80 ms after closing, the give-back of the first
 * ran over the second and the viewer forgot it had slid the model beside
 * it: closed again, the model stayed left, and upright went off the screen
 * (the iPhone 17 Pro Max simulator review).
 */
const owedBack = new WeakMap<object, () => void>();

/**
 * The panel sheet's page (U12 slice 5): a segmented control over the open
 * panel's body. Each segment is an icon with the panel's name as its
 * accessible name; the active one also shows that word. Arrow keys move
 * between segments, as in a tab list.
 */
export function CompactPanelSheet({
  panels,
  stageManaged = false,
  showLabels = false,
  segments = true
}: {
  panels: CompactPanels;
  /** Tablet manages its own fitting even in a phone-sized window. */
  stageManaged?: boolean;
  /**
   * Draw the segmented control. Off where the bottom panel bar already
   * switches panels, so the page is the panel's body alone.
   */
  segments?: boolean;
  showLabels?: boolean;
}) {
  const { open, available, content, onOpen } = panels;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const coveredRef = useRef(panels.onStageCovered);
  coveredRef.current = panels.onStageCovered;
  // Held landscape the sheet rises at the stage's side, over the right of
  // a model framed on the whole stage, and the view cube steps left beside
  // it onto the model (owner design review N11). Once it has risen, ask
  // for the model to be kept clear of it: the viewer slides it into the
  // stage left of the sheet, and only if part of it is covered. Across the
  // foot (upright) the panels leave the camera alone, as they always have.
  // The request belongs to the side sheet standing there: turned upright or
  // closed before the viewer acts on it, it is taken back; turned to
  // landscape with the sheet open, it is asked for then (review of #2712).
  // Once asked, closing it or turning upright asks for the room back: the
  // model stayed left of a sheet that had gone, and upright the narrower
  // stage carried it off the screen (the iPhone simulator review). The
  // viewer gives it back only if it moved the camera for the sheet and the
  // user has left the camera alone since.
  const standing =
    useMediaQuery(COMPACT_SIDE_SHEET_MEDIA) && open !== null && !stageManaged;
  useEffect(() => {
    if (!standing) return;
    // A side sheet standing again takes over the room its predecessor is
    // still to give back: not given over it, nor after it from a stale
    // moment (`owedBack`).
    const asker = coveredRef.current;
    if (asker) {
      owedBack.get(asker)?.();
      owedBack.delete(asker);
    }
    const since = performance.now();
    const sheet = rootRef.current?.closest('.compact-sheet') ?? null;
    let withdraw: (() => void) | undefined;
    let asked = false;
    const stop = whenSheetSettles(rootRef.current, () => {
      asked = true;
      withdraw = coveredRef.current?.({ since });
    });
    return () => {
      stop();
      withdraw?.();
      const ask = coveredRef.current;
      if (!asked || !ask) return;
      // After the sheet has gone or turned: the stage is measured as left.
      let withdrawBack: (() => void) | undefined;
      const stopBack = whenSheetSettles(sheet, () => {
        withdrawBack = ask({ since, giveBack: true });
      });
      owedBack.set(ask, () => {
        stopBack();
        withdrawBack?.();
      });
    };
  }, [standing]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0 || open === null || panels.disabledReason !== null) return;
    event.preventDefault();
    const list = event.currentTarget;
    const at = available.indexOf(open);
    const next =
      available[(at + step + available.length) % available.length] ?? open;
    onOpen(next);
    requestAnimationFrame(() =>
      list.querySelector<HTMLElement>(`[data-panel-segment="${next}"]`)?.focus()
    );
  };
  return (
    <div ref={rootRef} className="compact-panel-sheet">
      {/* Opaque from edge to edge, so the rows scrolled under the tabs do
          not show around them. */}
      {segments ? (
        <div className="compact-segments-bar">
          <div
            className="compact-segments oz-segmented"
            role="tablist"
            aria-label="Panels"
            onKeyDown={onKeyDown}
          >
            {available.map((id) => {
              const Icon = PANEL_ICONS[id];
              const active = id === open;
              return (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  className={`compact-segment oz-segment${active ? ' active' : ''}`}
                  aria-label={COMPACT_PANEL_TITLES[id]}
                  aria-selected={active}
                  disabled={panels.disabledReason !== null}
                  tabIndex={active ? 0 : -1}
                  data-panel-segment={id}
                  onClick={() => {
                    if (!active) onOpen(id);
                  }}
                >
                  <Icon size={20} aria-hidden="true" />
                  {active || showLabels ? (
                    <span className="compact-segment-label" aria-hidden="true">
                      {COMPACT_PANEL_TITLES[id]}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}
      <div
        className="compact-panel-body"
        role="tabpanel"
        aria-label={open ? COMPACT_PANEL_TITLES[open] : undefined}
      >
        {content}
      </div>
    </div>
  );
}
