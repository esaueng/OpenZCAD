import {
  AlertTriangle,
  ArrowLeftRight,
  Ellipsis,
  GripVertical,
  Ruler,
  ScanSearch,
  SquareSplitVertical,
  X
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref
} from 'react';
import { createPortal } from 'react-dom';
import type { SectionPlaneId } from '@openzcad/viewport';
import { useInspectPalettePlacement } from '../../hooks/useInspectPalette';
import {
  arrangePalette,
  INSPECT_PALETTE_PLACED_EVENT,
  PALETTE_GAP,
  paletteRoom,
  placeSectionBar,
  placementAt,
  rectsOverlap,
  rowSlot,
  type InspectPaletteFrame,
  type InspectPalettePlacement,
  type PaletteRect,
  type PaletteStage
} from '../../lib/inspectPalette';
import { sectionSourceLabel } from '../../lib/sectionPlaneLabels';
import {
  sectionShownRange,
  sectionSliderStep,
  snapSectionOffset
} from '../SectionToolbox';
import { DisplayModeIcon } from '../ViewerRailIcons';
import type { CompactInspectProps } from './compactSlots';
import type { CompactSectionControls } from './inspectPages';
import {
  TOOL_NAME_ATTRIBUTE,
  TOOL_NAMES_SIDE_ATTRIBUTE,
  type ToolNameSide
} from './ToolNames';

/** A press that moves this far is a drag of the palette, not a tap. */
export const PALETTE_DRAG_SLOP_PX = 4;
const TOUCH_DRAG_SLOP_PX = 10;
/**
 * The narrowest the section bar wraps to beside the palette: its plane,
 * a usable slider and its three buttons over two lines.
 */
const SECTION_BAR_MIN_WIDTH = 232;
/** The section bar's width over a landscape phone's strip of stage. */
const STRIP_SECTION_BAR_WIDTH = 320;
/** A room lower than this is such a strip, not an upright phone's stage. */
const STRIP_ROOM_HEIGHT = 240;
/** How far one arrow key moves the palette, as a share of its room. */
const KEY_STEP = 0.05;

const PLANES: readonly { id: SectionPlaneId; name: string }[] = [
  { id: 'XY', name: 'Top' },
  { id: 'XZ', name: 'Front' },
  { id: 'YZ', name: 'Right' }
];
const PICKED_PLANE = 'picked';

function rectOf(element: Element | null | undefined): PaletteRect | null {
  if (!element || element.getClientRects().length === 0) return null;
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

/**
 * `element` where it is laid out in the stage layer, whatever a transform
 * draws it as: an iPad's panel slides in from 14px to the side, and measured
 * on the way the palette came to rest under its edge.
 */
function laidOutRect(
  element: HTMLElement | null,
  layer: Element,
  layerRect: DOMRect
): PaletteRect | null {
  const drawn = rectOf(element);
  if (!element || !drawn || element.offsetParent !== layer) return drawn;
  const left = layerRect.left + element.offsetLeft;
  const top = layerRect.top + element.offsetTop;
  return {
    left,
    top,
    right: left + element.offsetWidth,
    bottom: top + element.offsetHeight
  };
}

/** The palette's buttons: its grip, Display, Measure and Section. */
const PALETTE_BUTTONS = 4;

/** The cut's offset as the bar shows it: enough digits, no float tail. */
function formatOffset(value: number): string {
  return String(Number(value.toFixed(2)));
}

export interface InspectPaletteProps {
  inspect: CompactInspectProps;
  /** The iPad's frame, or the phone's: each keeps its own placement. */
  frame: InspectPaletteFrame;
  /** Hidden while the stage is out of use (a full sheet, the search). */
  hidden: boolean;
  /** Measure cannot run in an open sketch: it says why instead. */
  sketchOpen: boolean;
  /** The Display page is the one in view. */
  displayOpen: boolean;
  onDisplay(): void;
  /** Opens the whole Section page: a face or plane pick, DXF export. */
  onSectionPage(): void;
  /** Where the armed pick's prompt goes (the stage's tray row). */
  promptHost: HTMLElement | null;
  /**
   * What stands in the floating row beside it, as one string: laid out
   * again as that changes, since the row keeps its own size.
   */
  row?: string;
}

/**
 * The touch workspace's inspection palette (U12, U13): Display, Measure
 * and Section as icons on a small floating pill, in every 3D mode, so
 * inspecting never means leaving the mode the work is in.
 *
 * - A phone's stands in the floating row between Undo and Fit, off the
 *   model, and folds to one button there while a selection's chip needs the
 *   space; tapped, that opens it above the row.
 * - The dotted grip drags it anywhere on the stage (and back over the row),
 *   kept clear of the safe area, the sheet, the floating row, the guide, the
 *   iPad's rail and the view cube, through turns and narrower windows; a tap
 *   on the grip folds it to one button, which drags the same way and opens
 *   it again (`arrangePalette`).
 * - Where it stands and whether it is folded are this device's, per frame
 *   (`inspectPalette.ts`).
 * - Section opens a bar beside the palette with the cut's plane, its
 *   position, Flip and Off; it moves with the palette. With the palette
 *   folded, the button shows the cut is on.
 * - Names are text beside the icons (`ToolNames`): on demand, or always.
 */
export function InspectPalette({
  inspect,
  frame,
  hidden,
  sketchOpen,
  displayOpen,
  onDisplay,
  onSectionPage,
  promptHost,
  row = ''
}: InspectPaletteProps) {
  const [saved, save] = useInspectPalettePlacement(frame);
  // A phone sketch needs the middle of the canvas for drawing. Start
  // folded and keep any sketch adjustments local to this sketch session.
  const phoneSketch = sketchOpen && frame === 'phone';
  const [sketchPlacement, setSketchPlacement] =
    useState<InspectPalettePlacement | null>(null);
  useEffect(() => {
    if (!sketchOpen) setSketchPlacement(null);
  }, [sketchOpen]);
  const stored = useMemo(
    () =>
      phoneSketch ? (sketchPlacement ?? { ...saved, collapsed: true }) : saved,
    [phoneSketch, sketchPlacement, saved]
  );
  const store = phoneSketch ? setSketchPlacement : save;
  const placementRef = useRef<InspectPalettePlacement>(stored);
  const [chosenFold, setChosenFold] = useState(stored.collapsed);
  // Another tab, or this one's other frame coming back: follow the store.
  useLayoutEffect(() => {
    placementRef.current = stored;
    setChosenFold(stored.collapsed);
    if (stored.collapsed) setRaised(false);
  }, [stored]);
  // Folded because the stage has no room for the rest, not by choice: it
  // opens again by itself with the room (`arrangePalette`).
  const [crampedFold, setCrampedFold] = useState(false);
  // Opened by hand where there was no room for it: open until folded again,
  // or until it has the room.
  const [raised, setRaised] = useState(false);
  const collapsed = chosenFold || crampedFold;
  const [barOpen, setBarOpen] = useState(false);
  const { section, measure, display } = inspect;
  const cutOn = section.current !== null;
  // The bar outlives the fold it asked for: on a stage with room for one of
  // them, the palette is the one that gives way.
  const barShown = barOpen && cutOn && !chosenFold && !hidden;
  // Unless the palette was opened after it: the one asked for last stays.
  const barGivesWay = useRef(false);

  const roomRef = useRef<HTMLDivElement | null>(null);
  const paletteRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const sectionButtonRef = useRef<HTMLButtonElement | null>(null);
  /** The stage as last laid out, with the row across its foot. */
  const stageRef = useRef<{
    stage: PaletteStage;
    row: PaletteRect | null;
    unit: number;
  } | null>(null);
  const lastPlaced = useRef('');

  /** Places the palette (and the bar beside it) for the stage as it is now. */
  const layout = useCallback(() => {
    const palette = paletteRef.current;
    const probe = roomRef.current;
    if (!palette || !probe || palette.hidden) return;
    const layer = probe.offsetParent ?? probe.parentElement;
    const layerRect = layer?.getBoundingClientRect();
    const inset = rectOf(probe);
    if (!layerRect || !inset) return;
    const chrome = palette.closest('.compact-chrome') ?? document;
    const shell = palette.closest('.app-shell') ?? document;
    const controls = chrome.querySelector('.compact-stage-controls');
    const row = rectOf(controls);
    const room = paletteRoom(inset, {
      sheet: laidOutRect(
        chrome.querySelector<HTMLElement>('.compact-sheet:not([hidden])'),
        layer!,
        layerRect
      ),
      controls: row,
      rail: rectOf(chrome.querySelector('.compact-tabs:not(.is-empty)')),
      cube: null
    });
    const stage: PaletteStage = {
      room,
      slot: rowSlot(
        row,
        [...(controls?.children ?? [])].flatMap((item) => rectOf(item) ?? [])
      ),
      cube: rectOf(shell.querySelector('.viewer-rail-stack')),
      guide: rectOf(shell.querySelector('.workspace-tour'))
    };
    const unit =
      (palette.firstElementChild as HTMLElement | null)?.offsetWidth || 44;
    stageRef.current = { stage, row, unit };
    const options = {
      unit,
      tools: PALETTE_BUTTONS,
      frame,
      raised,
      moving: drag.current?.moved === true
    };
    let at = arrangePalette(placementRef.current, options, stage);
    if (raised) {
      // With room for it again it stands in its own place, whole.
      const rest = arrangePalette(
        placementRef.current,
        { ...options, raised: false },
        stage
      );
      if (!rest.folded) {
        at = rest;
        setRaised(false);
      }
    }
    const bar = barRef.current;
    let placedBar: ReturnType<typeof placeSectionBar> | null = null;
    if (bar && !bar.hidden) {
      const besideIt = () => {
        const rect = {
          left: at.left,
          top: at.top,
          right: at.left + at.width,
          bottom: at.top + at.height
        };
        // As wide as the side it stands on allows, wrapping its controls to
        // a second line there, rather than over the palette or off the
        // room. Over the row, the room's whole width.
        const side = at.inRow
          ? 0
          : Math.max(
              at.left - PALETTE_GAP - room.left,
              room.right - (at.left + at.width + PALETTE_GAP)
            );
        const upright = at.orientation === 'vertical';
        // A phone held sideways has a strip of stage with the model in its
        // middle: the bar over the row takes the strip's leading end, where
        // the scale bar was, instead of standing on the cut it moves.
        const strip =
          at.inRow &&
          room.right - room.left > STRIP_SECTION_BAR_WIDTH &&
          room.bottom - room.top < STRIP_ROOM_HEIGHT;
        const width = strip
          ? STRIP_SECTION_BAR_WIDTH
          : (upright || at.folded) && side >= SECTION_BAR_MIN_WIDTH
            ? side
            : room.right - room.left;
        bar.style.maxWidth = `${Math.floor(width)}px`;
        bar.classList.toggle('is-compact', width < 418);
        const anchor = at.folded
          ? null
          : sectionButtonRef.current?.getBoundingClientRect();
        const size = { width: bar.offsetWidth, height: bar.offsetHeight };
        const placed = placeSectionBar(
          // The row is under the room, so a bar beside it is over Undo.
          at.inRow ? { ...rect, left: room.left, right: room.right } : rect,
          anchor
            ? anchor.top + anchor.height / 2
            : (rect.top + rect.bottom) / 2,
          size,
          room,
          stage.cube
        );
        if (strip) placed.left = room.left;
        const placedRect = {
          left: placed.left,
          top: placed.top,
          right: placed.left + size.width,
          bottom: placed.top + size.height
        };
        return {
          placed,
          clear:
            !rectsOverlap(placedRect, rect) &&
            !rectsOverlap(placedRect, stage.cube)
        };
      };
      let beside = besideIt();
      if (!beside.clear && !options.moving) {
        const gives = arrangePalette(
          placementRef.current,
          { ...options, raised: false, crowded: true },
          stage
        );
        if (gives.folded && barGivesWay.current) setBarOpen(false);
        else {
          at = gives;
          setRaised(false);
          beside = besideIt();
        }
      }
      placedBar = beside.placed;
      bar.style.left = `${Math.round(placedBar.left - layerRect.left)}px`;
      bar.style.top = `${Math.round(placedBar.top - layerRect.top)}px`;
      bar.dataset.side = placedBar.side;
    }
    if (palette.dataset.orientation !== at.orientation) {
      palette.dataset.orientation = at.orientation;
      palette.setAttribute('aria-orientation', at.orientation);
    }
    palette.toggleAttribute('data-in-row', at.inRow);
    palette.style.left = `${Math.round(at.left - layerRect.left)}px`;
    palette.style.top = `${Math.round(at.top - layerRect.top)}px`;
    // Drawn whole or folded by React: the next layout follows its render.
    setCrampedFold(at.folded && !placementRef.current.collapsed);
    const onRight = at.left + at.width / 2 > (room.left + room.right) / 2;
    const low = at.top + at.height / 2 > (room.top + room.bottom) / 2;
    const along = at.orientation === 'horizontal';
    let names: ToolNameSide = along
      ? low
        ? 'above'
        : 'below'
      : onRight
        ? 'left'
        : 'right';
    if (placedBar && !at.inRow) {
      // The names stand on the side the bar leaves free.
      if (placedBar.side === 'left') names = 'right';
      else if (placedBar.side === 'right') names = 'left';
      else if (!along) names = onRight ? 'left' : 'right';
      else names = placedBar.side === 'above' ? 'below' : 'above';
    }
    if (palette.getAttribute(TOOL_NAMES_SIDE_ATTRIBUTE) !== names) {
      palette.setAttribute(TOOL_NAMES_SIDE_ATTRIBUTE, names);
    }
    // Somewhere new (a turn, the sheet's spring, a drag): the viewer's
    // value chips are placed clear of the palette, so they move with it.
    const placed = [palette, bar && !bar.hidden ? bar : null]
      .map((element) => {
        const rect = element?.getBoundingClientRect();
        return rect
          ? `${rect.left},${rect.top},${rect.width},${rect.height}`
          : '';
      })
      .join(';');
    if (placed !== lastPlaced.current) {
      lastPlaced.current = placed;
      palette.dispatchEvent(
        new Event(INSPECT_PALETTE_PLACED_EVENT, { bubbles: true })
      );
    }
  }, [frame, raised]);

  // Laid out again whenever what it stands clear of moves: the window
  // turning or narrowing, the sheet's spring, a chip joining the row.
  useLayoutEffect(() => {
    if (hidden) return;
    let frameId: number | null = null;
    const schedule = () => {
      if (frameId === null) {
        frameId = window.requestAnimationFrame(() => {
          frameId = null;
          layout();
        });
      }
    };
    layout();
    const palette = paletteRef.current;
    const chrome = palette?.closest('.compact-chrome');
    const observed = [
      palette,
      barRef.current,
      roomRef.current,
      chrome?.querySelector('.compact-sheet'),
      chrome?.querySelector('.compact-stage-controls'),
      chrome?.querySelector('.compact-tabs')
    ].filter((element): element is Element => element instanceof Element);
    const resize =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(schedule);
    for (const element of observed) resize?.observe(element);
    // The guide's card comes and goes outside this frame, and grows a page
    // at a time.
    const area = palette?.closest('.app-shell')?.querySelector('.viewer-area');
    let guide: Element | null = null;
    const watchGuide = () => {
      const shown = area?.querySelector('.workspace-tour') ?? null;
      if (shown === guide) return;
      if (guide) resize?.unobserve(guide);
      guide = shown;
      if (guide) resize?.observe(guide);
      schedule();
    };
    const guides =
      area && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(watchGuide)
        : null;
    if (area) guides?.observe(area, { childList: true });
    watchGuide();
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      resize?.disconnect();
      guides?.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [hidden, layout, collapsed, barShown, phoneSketch, row]);

  /**
   * The placement for the palette's corner at `left`/`top`, off the row: the
   * size it has there, not the one it is still drawn at (folded or opened
   * this moment, or just out of the row).
   */
  const placedAt = useCallback(
    (left: number, top: number): InspectPalettePlacement | null => {
      const laidOut = stageRef.current;
      if (!laidOut) return null;
      const { docked: _, ...free } = placementRef.current;
      const size = arrangePalette(
        { ...free, x: 0, y: 0 },
        { unit: laidOut.unit, tools: PALETTE_BUTTONS, frame, moving: true },
        laidOut.stage
      );
      return {
        ...free,
        ...placementAt(left, top, size, laidOut.stage.room)
      };
    },
    [frame]
  );

  const persist = useCallback(
    (next: Partial<InspectPalettePlacement>) => {
      const placement = { ...placementRef.current, ...next };
      placementRef.current = placement;
      store(placement);
    },
    [store]
  );

  // Folding or opening keeps the grip where it was, under the finger,
  // rather than the fractions moving a palette of another size.
  const keepCorner = useRef<{ left: number; top: number } | null>(null);
  const choose = (fold: boolean) => {
    if (!placementRef.current.docked) {
      const rect = paletteRef.current?.getBoundingClientRect();
      keepCorner.current = rect ? { left: rect.left, top: rect.top } : null;
    }
    setChosenFold(fold);
    persist({ collapsed: fold });
  };
  const toggleCollapsed = () => {
    if (collapsed) {
      // Opened, whatever the stage has room for: a fold for want of room
      // would leave the button doing nothing.
      setRaised(true);
      setCrampedFold(false);
      barGivesWay.current = true;
      if (chosenFold) choose(false);
    } else if (raised) {
      // Folded back to where it had no room: not a choice to keep.
      setRaised(false);
    } else choose(true);
  };
  useLayoutEffect(() => {
    const corner = keepCorner.current;
    keepCorner.current = null;
    const next = corner && placedAt(corner.left, corner.top);
    if (!next) return;
    persist(next);
    layout();
  }, [chosenFold, layout, persist, placedAt]);

  // The grip, and the folded button: a press that moves drags the palette,
  // one that does not folds or opens it.
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
    moved: boolean;
  } | null>(null);
  const [moving, setMoving] = useState(false);
  // A drag's release can still click the grip: that click is not a tap.
  const dragged = useRef(false);
  const onGripDown = (event: ReactPointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const palette = paletteRef.current;
    if (!palette) return;
    // The grip leads the palette either way up, so out of the row it turns
    // upright under the finger.
    const rect = palette.getBoundingClientRect();
    drag.current = {
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: rect.left,
      top: rect.top,
      moved: false
    };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onGripMove = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      const threshold =
        event.pointerType === 'touch' || event.pointerType === 'pen'
          ? TOUCH_DRAG_SLOP_PX
          : PALETTE_DRAG_SLOP_PX;
      if (Math.hypot(dx, dy) < threshold) return;
      current.moved = true;
      setMoving(true);
    }
    const next = placedAt(current.left + dx, current.top + dy);
    if (!next) return;
    // Carried back over the row, a phone's takes its place in it.
    const row = stageRef.current?.row;
    placementRef.current =
      frame === 'phone' && row && event.clientY >= row.top - PALETTE_GAP
        ? { ...next, x: 1, y: 1, docked: true }
        : next;
    layout();
  };
  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    setMoving(false);
    if (current.moved) {
      dragged.current = true;
      setRaised(false);
      persist({});
      layout();
    }
  };
  const onGripClick = () => {
    if (dragged.current) {
      dragged.current = false;
      return;
    }
    toggleCollapsed();
  };
  const onGripKey = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-KEY_STEP, 0],
      ArrowRight: [KEY_STEP, 0],
      ArrowUp: [0, -KEY_STEP],
      ArrowDown: [0, KEY_STEP]
    };
    const move = step[event.key];
    if (!move) return;
    event.preventDefault();
    event.stopPropagation();
    const { x, y } = placementRef.current;
    persist({
      docked: undefined,
      x: Math.min(1, Math.max(0, x + move[0])),
      y: Math.min(1, Math.max(0, y + move[1]))
    });
    layout();
  };

  // The cut turned off from elsewhere (the status line's Turn off, a key)
  // takes the bar with it; turned on again, the Section button brings it.
  useEffect(() => {
    if (!cutOn) setBarOpen(false);
  }, [cutOn]);

  const onSection = () => {
    if (!cutOn) {
      section.onToggle();
      setBarOpen(true);
    } else setBarOpen((open) => !open);
    barGivesWay.current = false;
  };

  const measureReason = measure.on
    ? null
    : sketchOpen
      ? 'Finish the sketch before measuring.'
      : (measure.disabledReason ?? null);
  const onMeasure = () => {
    if (measureReason) {
      inspect.onReason?.(measureReason);
      return;
    }
    measure.toggle(!measure.on);
  };

  const sectionName = cutOn
    ? `Section, on: ${sectionPlaneName(section)}`
    : 'Section';

  const picking = section.picking === true && Boolean(section.onPick);
  const prompt =
    picking && promptHost
      ? createPortal(
          <div className="compact-section-pick" role="status">
            <span>Tap a face or a plane to cut on</span>
            <button type="button" onClick={section.onPick}>
              Cancel
            </button>
          </div>,
          promptHost
        )
      : null;

  return (
    <>
      <div ref={roomRef} className="inspect-palette-room" aria-hidden="true" />
      <div
        ref={paletteRef}
        className={`inspect-palette${collapsed ? ' is-collapsed' : ''}${
          moving ? ' is-moving' : ''
        }`}
        role="toolbar"
        aria-label="Inspection tools"
        aria-orientation="vertical"
        data-orientation="vertical"
        hidden={hidden}
        {...{ [TOOL_NAMES_SIDE_ATTRIBUTE]: 'left' }}
      >
        <button
          type="button"
          className="inspect-palette-grip"
          aria-label={
            collapsed
              ? cutOn
                ? 'Show inspection tools (section on)'
                : 'Show inspection tools'
              : 'Move or fold inspection tools'
          }
          aria-expanded={!collapsed}
          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onLostPointerCapture={endDrag}
          onClick={onGripClick}
          onKeyDown={onGripKey}
        >
          {collapsed ? (
            <ScanSearch size={20} aria-hidden="true" />
          ) : (
            <GripVertical size={18} aria-hidden="true" />
          )}
          {collapsed && cutOn ? (
            <span className="inspect-palette-badge" aria-hidden="true" />
          ) : null}
        </button>
        {collapsed ? null : (
          <>
            <button
              type="button"
              className="inspect-palette-button"
              aria-label="Display"
              aria-expanded={displayOpen}
              {...{ [TOOL_NAME_ATTRIBUTE]: 'Display' }}
              onClick={onDisplay}
            >
              <DisplayModeIcon mode={display.settings.displayMode} size={20} />
            </button>
            <button
              type="button"
              className="inspect-palette-button"
              aria-label="Measure"
              aria-pressed={measure.on}
              aria-disabled={measureReason !== null}
              title={measureReason ?? undefined}
              {...{ [TOOL_NAME_ATTRIBUTE]: 'Measure' }}
              onClick={onMeasure}
            >
              <Ruler size={20} aria-hidden="true" />
            </button>
            <button
              ref={sectionButtonRef}
              type="button"
              className="inspect-palette-button"
              aria-label={sectionName}
              aria-pressed={cutOn}
              aria-controls={barShown ? 'inspect-section-bar' : undefined}
              {...{ [TOOL_NAME_ATTRIBUTE]: 'Section' }}
              onClick={onSection}
            >
              <SquareSplitVertical size={20} aria-hidden="true" />
            </button>
          </>
        )}
      </div>
      {barShown && section.current ? (
        <SectionBar
          ref={barRef}
          section={section}
          onMore={onSectionPage}
          onClose={() => setBarOpen(false)}
        />
      ) : null}
      {prompt}
    </>
  );
}

/** "Front", "Top", "Right", or a picked face's own label. */
function sectionPlaneName(section: CompactSectionControls): string {
  const current = section.current;
  if (!current) return '';
  return (
    sectionSourceLabel(current) ??
    PLANES.find(({ id }) => id === current.plane)?.name ??
    current.plane
  );
}

/**
 * The cut's own controls, beside the palette and moving with it: the plane,
 * its position, Flip, the whole Section page and Off. Every one runs the
 * handler the Section page runs.
 */
function SectionBar({
  ref,
  section,
  onMore,
  onClose
}: {
  ref: Ref<HTMLDivElement>;
  section: CompactSectionControls;
  onMore(): void;
  onClose(): void;
}) {
  const current = section.current!;
  const picked = sectionSourceLabel(current);
  const modelRange = section.rangeFor(current);
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const queued = useRef<number | null>(null);
  const frame = useRef<number | null>(null);
  const onOffsetRef = useRef(section.onOffset);
  onOffsetRef.current = section.onOffset;
  // The last position sent to the cut, and the one committed: the
  // release's `change` reaches the slider before React's own handler.
  const sent = useRef<number | null>(null);
  const committed = useRef<number | null>(null);
  const flush = () => {
    if (frame.current !== null) {
      window.cancelAnimationFrame(frame.current);
      frame.current = null;
    }
    if (queued.current !== null) {
      sent.current = queued.current;
      onOffsetRef.current(queued.current);
      queued.current = null;
    }
  };
  useEffect(
    () => () => {
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    },
    []
  );
  // A new plane starts the slider from the cut, not from a drag in flight.
  const cutKey = `${current.plane}:${picked ?? ''}`;
  useEffect(() => {
    setDragOffset(null);
    queued.current = null;
  }, [cutKey]);

  const sliderRef = useRef<HTMLInputElement | null>(null);
  const hasRange = modelRange !== null;
  const commitRef = useRef<(value: number) => void>(() => undefined);
  commitRef.current = (value: number) => {
    flush();
    if (sent.current !== value) {
      sent.current = value;
      section.onOffset(value);
    }
    committed.current = value;
    setDragOffset(null);
    section.onCommit(value);
  };
  // `change` comes once, on release (or a key's step): the exact cut then.
  // React's onChange is the native `input`, which comes on every move.
  useEffect(() => {
    const slider = sliderRef.current;
    if (!slider) return;
    const onChange = () => commitRef.current(Number(slider.value));
    slider.addEventListener('change', onChange);
    return () => slider.removeEventListener('change', onChange);
  }, [hasRange]);

  const slider = modelRange
    ? (() => {
        const shown = dragOffset ?? current.offset;
        const range = sectionShownRange(
          modelRange,
          current.offset,
          Boolean(section.sourceLost)
        );
        const span = range.max - range.min;
        return {
          range,
          step: sectionSliderStep(modelRange),
          shown,
          // How much of the track is behind the cut.
          fill:
            span > 0
              ? Math.min(100, Math.max(0, ((shown - range.min) / span) * 100))
              : 50,
          text: `${formatOffset(shown)} ${section.units}`
        };
      })()
    : null;
  return (
    <div
      ref={ref}
      id="inspect-section-bar"
      className="inspect-section-bar"
      role="group"
      aria-label="Section cut"
    >
      <select
        className="inspect-section-plane"
        aria-label="Section plane"
        value={picked !== null ? PICKED_PLANE : current.plane}
        onChange={(event) => {
          const plane = event.currentTarget.value;
          if (plane !== PICKED_PLANE) section.onPlane(plane as SectionPlaneId);
        }}
      >
        {picked !== null ? (
          <option value={PICKED_PLANE} disabled>
            {picked}
          </option>
        ) : null}
        {PLANES.map(({ id, name }) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
      {slider ? (
        <>
          <input
            ref={sliderRef}
            type="range"
            // The Section page's own slider (viewer.css), in the bar.
            className="rail-section-slider inspect-section-slider"
            aria-label="Cut position"
            aria-valuetext={slider.text}
            min={slider.range.min}
            max={slider.range.max}
            step={slider.step}
            value={slider.shown}
            style={{ '--section-fill': `${slider.fill}%` } as CSSProperties}
            onPointerDown={() => {
              committed.current = null;
            }}
            onChange={(event) => {
              const raw = Number(event.currentTarget.value);
              // The release's own event, already committed.
              if (committed.current === raw && frame.current === null) {
                committed.current = null;
                return;
              }
              committed.current = null;
              const value = snapSectionOffset(raw, slider.range, slider.step);
              setDragOffset(value);
              queued.current = value;
              if (frame.current === null) {
                frame.current = window.requestAnimationFrame(() => {
                  frame.current = null;
                  flush();
                });
              }
            }}
          />
          <output className="inspect-section-value mono" aria-hidden="true">
            {slider.text}
          </output>
        </>
      ) : (
        <span className="inspect-section-note">Nothing to cut yet.</span>
      )}
      {section.sourceLost ? (
        <button
          type="button"
          className="inspect-section-button is-warning"
          aria-label={`${section.sourceLost} Open the Section page`}
          title={section.sourceLost}
          onClick={onMore}
        >
          <AlertTriangle size={18} aria-hidden="true" />
        </button>
      ) : null}
      <button
        type="button"
        className="inspect-section-button"
        aria-label="Flip cut direction"
        onClick={section.onFlip}
      >
        <ArrowLeftRight size={18} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="inspect-section-button"
        aria-label="More section options"
        onClick={onMore}
      >
        <Ellipsis size={18} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="inspect-section-button"
        aria-label="Turn section view off"
        onClick={() => {
          section.onToggle();
          onClose();
        }}
      >
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  );
}
