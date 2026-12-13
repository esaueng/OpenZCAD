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
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type Ref
} from 'react';
import { createPortal } from 'react-dom';
import type { SectionPlaneId } from '@openzcad/viewport';
import { useInspectPalettePlacement } from '../../hooks/useInspectPalette';
import type { StageFootClaim } from '../../hooks/useStageFootClaim';
import {
  PALETTE_GAP,
  paletteRoom,
  placePalette,
  placeSectionBar,
  placementAt,
  uprightMeetsCube,
  type InspectPaletteFrame,
  type InspectPalettePlacement,
  type PaletteRect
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
/** How far one arrow key moves the palette, as a share of its room. */
const KEY_STEP = 0.05;

const PLANES: readonly { id: SectionPlaneId; name: string }[] = [
  { id: 'XY', name: 'Top' },
  { id: 'XZ', name: 'Front' },
  { id: 'YZ', name: 'Side' }
];
const PICKED_PLANE = 'picked';

function rectOf(element: Element | null | undefined): PaletteRect | null {
  if (!element || element.getClientRects().length === 0) return null;
  const { left, top, right, bottom } = element.getBoundingClientRect();
  return right > left && bottom > top ? { left, top, right, bottom } : null;
}

/** The foot claims `useStageFootClaim` writes on the viewer area. */
const FOOT_CLAIMS: readonly StageFootClaim[] = [
  '--workspace-tour-claim',
  '--motion-timeline-claim'
];

/**
 * Where the highest claim on the stage's foot starts, in viewport pixels,
 * or null when nothing claims it.
 */
function footClaimTop(area: Element | null): number | null {
  if (!(area instanceof HTMLElement)) return null;
  const claim = Math.max(
    0,
    ...FOOT_CLAIMS.map(
      (property) => parseFloat(area.style.getPropertyValue(property)) || 0
    )
  );
  return claim > 0 ? area.getBoundingClientRect().bottom - claim : null;
}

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
}

/**
 * The touch workspace's inspection palette (U12, U13): Display, Measure
 * and Section as icons on a small floating pill, in every 3D mode, so
 * inspecting never means leaving the mode the work is in.
 *
 * - The dotted grip drags it anywhere on the stage, kept clear of the safe
 *   area, the sheet, the floating row, the iPad's rail and the view cube,
 *   through turns and narrower windows; a tap on the grip
 *   folds it to one button, which drags the same way and opens it again.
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
  promptHost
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
  const [collapsed, setCollapsed] = useState(stored.collapsed);
  // Another tab, or this one's other frame coming back: follow the store.
  useLayoutEffect(() => {
    placementRef.current = stored;
    setCollapsed(stored.collapsed);
  }, [stored]);
  const [barOpen, setBarOpen] = useState(false);
  const { section, measure, display } = inspect;
  const cutOn = section.current !== null;
  const barShown = barOpen && cutOn && !collapsed && !hidden;

  const roomRef = useRef<HTMLDivElement | null>(null);
  const paletteRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const sectionButtonRef = useRef<HTMLButtonElement | null>(null);
  const roomRect = useRef<PaletteRect | null>(null);
  /**
   * Held through a drag: the palette keeps the orientation it was picked up
   * in, so it never changes size, and jumps, under the finger.
   */
  const holdOrientation = useRef(false);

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
    const count = palette.children.length;
    const unit =
      (palette.firstElementChild as HTMLElement | null)?.offsetWidth || 44;
    const room = paletteRoom(inset, {
      sheet: rectOf(chrome.querySelector('.compact-sheet:not([hidden])')),
      controls: rectOf(controls),
      rail: rectOf(chrome.querySelector('.compact-tabs:not(.is-empty)')),
      cube: null,
      footClaimTop: footClaimTop(shell.querySelector('.viewer-area')),
      paletteThickness: unit + 8
    });
    roomRect.current = room;
    // Upright where the stage is tall enough for it; a short stage (a
    // small phone held sideways) lays it along the stage instead.
    const upright = count * unit + (count - 1) * 2 + 8;
    const cube = rectOf(shell.querySelector('.viewer-rail-stack'));
    // On a short portrait phone the cube can push a vertical palette
    // into the middle, leaving nowhere for the cut controls.
    const along =
      count > 1 &&
      (room.bottom - room.top < upright ||
        uprightMeetsCube(
          placementRef.current,
          { width: unit + 8, height: upright },
          room,
          cube
        ) ||
        (barRef.current !== null &&
          cube !== null &&
          room.bottom - cube.bottom - PALETTE_GAP < upright &&
          room.right - room.left < 2 * SECTION_BAR_MIN_WIDTH));
    const held = palette.dataset.orientation;
    const orientation =
      holdOrientation.current && (held === 'horizontal' || held === 'vertical')
        ? held
        : along
          ? 'horizontal'
          : 'vertical';
    if (palette.dataset.orientation !== orientation) {
      palette.dataset.orientation = orientation;
      palette.setAttribute('aria-orientation', orientation);
    }
    const size = { width: palette.offsetWidth, height: palette.offsetHeight };
    const { left, top } = placePalette(placementRef.current, size, room, cube);
    palette.style.left = `${Math.round(left - layerRect.left)}px`;
    palette.style.top = `${Math.round(top - layerRect.top)}px`;
    const onRight = left + size.width / 2 > (room.left + room.right) / 2;
    const low = top + size.height / 2 > (room.top + room.bottom) / 2;
    let names: ToolNameSide = along
      ? low
        ? 'above'
        : 'below'
      : onRight
        ? 'left'
        : 'right';
    const bar = barRef.current;
    if (bar && !bar.hidden) {
      // As wide as the side it stands on allows, wrapping its controls to
      // a second line there, rather than over the palette or off the room.
      const leading = left - PALETTE_GAP - room.left;
      const trailing = room.right - (left + size.width + PALETTE_GAP);
      const side = Math.max(leading, trailing);
      const width =
        !along && side >= SECTION_BAR_MIN_WIDTH ? side : room.right - room.left;
      bar.style.maxWidth = `${Math.floor(width)}px`;
      bar.classList.toggle('is-compact', width < 418);
      const anchor = sectionButtonRef.current?.getBoundingClientRect();
      const placed = placeSectionBar(
        {
          left,
          top,
          right: left + size.width,
          bottom: top + size.height
        },
        anchor ? anchor.top + anchor.height / 2 : top + size.height / 2,
        { width: bar.offsetWidth, height: bar.offsetHeight },
        room,
        cube
      );
      bar.style.left = `${Math.round(placed.left - layerRect.left)}px`;
      bar.style.top = `${Math.round(placed.top - layerRect.top)}px`;
      bar.dataset.side = placed.side;
      // The names stand on the side the bar leaves free.
      if (placed.side === 'left') names = 'right';
      else if (placed.side === 'right') names = 'left';
      else if (placed.side === 'above') names = 'below';
      else names = 'above';
      if (!along && (placed.side === 'above' || placed.side === 'below')) {
        names = onRight ? 'left' : 'right';
      }
    }
    if (palette.getAttribute(TOOL_NAMES_SIDE_ATTRIBUTE) !== names) {
      palette.setAttribute(TOOL_NAMES_SIDE_ATTRIBUTE, names);
    }
  }, []);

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
    // The stage's foot claims are written on the viewer area's style.
    const area = palette?.closest('.app-shell')?.querySelector('.viewer-area');
    const claims =
      area && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(schedule)
        : null;
    if (area) claims?.observe(area, { attributeFilter: ['style'] });
    window.addEventListener('resize', schedule);
    window.visualViewport?.addEventListener('resize', schedule);
    return () => {
      if (frameId !== null) window.cancelAnimationFrame(frameId);
      resize?.disconnect();
      claims?.disconnect();
      window.removeEventListener('resize', schedule);
      window.visualViewport?.removeEventListener('resize', schedule);
    };
  }, [hidden, layout, collapsed, barShown, phoneSketch, frame]);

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
  const toggleCollapsed = () => {
    const next = !collapsed;
    const rect = paletteRef.current?.getBoundingClientRect();
    keepCorner.current = rect ? { left: rect.left, top: rect.top } : null;
    setCollapsed(next);
    persist({ collapsed: next });
  };
  useLayoutEffect(() => {
    const corner = keepCorner.current;
    const palette = paletteRef.current;
    const room = roomRect.current;
    keepCorner.current = null;
    if (!corner || !palette || !room) return;
    const { x, y } = placementAt(
      corner.left,
      corner.top,
      { width: palette.offsetWidth, height: palette.offsetHeight },
      room
    );
    persist({ x, y });
    layout();
  }, [collapsed, layout, persist]);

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
    const palette = paletteRef.current;
    const room = roomRect.current;
    if (!current || current.id !== event.pointerId || !palette || !room) {
      return;
    }
    const dx = event.clientX - current.x;
    const dy = event.clientY - current.y;
    if (!current.moved) {
      const threshold =
        event.pointerType === 'touch' || event.pointerType === 'pen'
          ? TOUCH_DRAG_SLOP_PX
          : PALETTE_DRAG_SLOP_PX;
      if (Math.hypot(dx, dy) < threshold) return;
      current.moved = true;
      holdOrientation.current = true;
      setMoving(true);
    }
    const { x, y } = placementAt(
      current.left + dx,
      current.top + dy,
      { width: palette.offsetWidth, height: palette.offsetHeight },
      room
    );
    placementRef.current = { ...placementRef.current, x, y };
    layout();
  };
  const endDrag = (event: ReactPointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.id !== event.pointerId) return;
    drag.current = null;
    setMoving(false);
    holdOrientation.current = false;
    if (current.moved) {
      dragged.current = true;
      // Let go where the other orientation suits the room (beside the
      // cube, say): it turns about its corner, where the finger left it,
      // rather than its fractions moving a palette of another size.
      const palette = paletteRef.current;
      const before = palette?.dataset.orientation;
      const corner = palette?.getBoundingClientRect();
      layout();
      const room = roomRect.current;
      if (palette && corner && room && palette.dataset.orientation !== before) {
        const { x, y } = placementAt(
          corner.left,
          corner.top,
          { width: palette.offsetWidth, height: palette.offsetHeight },
          room
        );
        placementRef.current = { ...placementRef.current, x, y };
        // Placed in the orientation it just took, not judged again.
        holdOrientation.current = true;
        layout();
        holdOrientation.current = false;
      }
      persist({});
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

/** "Front", "Top", "Side", or a picked face's own label. */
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
        return {
          range: sectionShownRange(
            modelRange,
            current.offset,
            Boolean(section.sourceLost)
          ),
          step: sectionSliderStep(modelRange),
          shown,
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
            className="inspect-section-slider"
            aria-label="Cut position"
            aria-valuetext={slider.text}
            min={slider.range.min}
            max={slider.range.max}
            step={slider.step}
            value={slider.shown}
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
