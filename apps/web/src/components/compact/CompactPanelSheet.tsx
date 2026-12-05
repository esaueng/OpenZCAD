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
 * The panel sheet's page (U12 slice 5): a segmented control over the open
 * panel's body. Each segment is an icon with the panel's name as its
 * accessible name; the active one also shows that word. Arrow keys move
 * between segments, as in a tab list.
 */
export function CompactPanelSheet({
  panels,
  segments = true
}: {
  panels: CompactPanels;
  /**
   * Draw the segmented control. Off where the bottom panel bar already
   * switches panels, so the page is the panel's body alone.
   */
  segments?: boolean;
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
  useEffect(() => {
    if (
      typeof window.matchMedia !== 'function' ||
      !window.matchMedia(COMPACT_SIDE_SHEET_MEDIA).matches
    ) {
      return;
    }
    return whenSheetSettles(rootRef.current, () => coveredRef.current?.());
  }, []);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step =
      event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (step === 0 || open === null) return;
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
                  tabIndex={active ? 0 : -1}
                  data-panel-segment={id}
                  onClick={() => {
                    if (!active) onOpen(id);
                  }}
                >
                  <Icon size={20} aria-hidden="true" />
                  {active ? (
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
