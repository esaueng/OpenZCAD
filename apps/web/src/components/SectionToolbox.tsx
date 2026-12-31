import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties
} from 'react';
import {
  ArrowLeftRight,
  Crosshair,
  Download,
  MousePointerClick,
  SquareSplitVertical
} from 'lucide-react';
import type { SectionPlaneId, SectionViewSettings } from '@openzcad/viewport';
import { sectionSourceLabel } from '../lib/sectionPlaneLabels';
import {
  describeSectionOutline,
  type SectionOutlineStatus,
  sectionOutlineExportable,
  type SectionOutlineState
} from '../lib/sectionOutline';
import { Tooltip } from './Tooltip';
import { MoreText } from './MoreText';
import { sectionSliderStep, snapSectionOffset } from '../lib/sectionAxisRange';

// The slider grid lives with the axis range so the workspace can place a
// cut on it without pulling these controls into the entry chunk.
export { sectionSliderStep, snapSectionOffset };
import { formatMeasuredQuantity } from '../lib/model';
import { readTypedNumber } from '../lib/typedNumber';
import { NumberInput } from './forms/NumberInput';
import { useTypedRefusal } from './typedRefusal';

/** Each plane's swatch takes the colour of the axis it cuts across. */
const PLANES = [
  { id: 'XY', name: 'Top', axis: 'z' },
  { id: 'XZ', name: 'Front', axis: 'y' },
  { id: 'YZ', name: 'Right', axis: 'x' }
] as const;

const STATUS_LABELS = {
  clipping: 'Preview',
  computing: 'Computing…',
  exact: 'Exact',
  // The kernel's section with chords where curves belong: not the display
  // preview, and not exact.
  approximate: 'Approximate',
  // The kernel's section on screen, its curved edges still being checked:
  // not yet exact, and never labelled so.
  checking: 'Checking…',
  refused: 'Preview'
} as const;

/**
 * How long the exact section may take before the state says "Computing…".
 * Most cuts come back within a frame or two; announcing those flashed a
 * wider grey label for one frame and back again.
 */
export const SECTION_COMPUTING_LABEL_DELAY_MS = 250;

/**
 * The state the label shows: `kind`, except that while `computing` it keeps
 * the label it had (or `opening`, mounted mid-computation) until the
 * computation has run for
 * {@link SECTION_COMPUTING_LABEL_DELAY_MS}.
 */
function useSettledStateKind<K extends string>(
  kind: K,
  computing: boolean,
  /**
   * Shown when the panel opens on a computation already under way: it has
   * no earlier label of its own to hold.
   */
  opening: K
): K {
  const [shown, setShown] = useState(computing ? opening : kind);
  useEffect(() => {
    if (!computing) {
      setShown(kind);
      return;
    }
    const timer = window.setTimeout(
      () => setShown(kind),
      SECTION_COMPUTING_LABEL_DELAY_MS
    );
    return () => window.clearTimeout(timer);
  }, [kind, computing]);
  return computing ? shown : kind;
}

/** A status's line and notes, as one comparable string. */
function statusText(status: SectionOutlineStatus): string {
  return JSON.stringify({
    headline: status.headline ?? status.detail,
    notes: status.notes ?? []
  });
}

/** Slider ends: enough digits to place the cut, not a float's tail. */
function formatEnd(value: number): string {
  return String(Number(value.toFixed(2)));
}

/**
 * The cut position as the field shows it: twelve significant digits, so a
 * rescaled offset (12.7 mm converted to inches is 0.49999999999999994)
 * reads 0.5. Display only: the stored offset keeps its full precision.
 */
export function formatSectionOffset(value: number): string {
  return String(Number(value.toPrecision(12)));
}

/**
 * Which plane the controls are for, as a React key: a new plane remounts
 * them, so a drag position queued for the last one is dropped. A picked
 * face's plane is its own, whatever axis lies nearest it.
 */
export function sectionCutKey(
  section: Pick<SectionViewSettings, 'plane' | 'source' | 'basis'>
): string {
  const label = sectionSourceLabel(section);
  if (label === null || !section.basis) return section.plane;
  const { origin, normal } = section.basis;
  return `${section.plane}:${label}:${origin.join(',')}:${normal.join(',')}`;
}

/**
 * The slider's span for a cut: the model's, run out to the cut where a lost
 * source left it outside the model (its face deleted, the bodies left
 * lower), so the thumb stands at the cut rather than pinned at an end. Any
 * other cut keeps the model's span as it is.
 */
export function sectionShownRange(
  range: { min: number; max: number },
  offset: number,
  sourceLost: boolean
): { min: number; max: number } {
  if (!sourceLost || (offset >= range.min && offset <= range.max)) {
    return range;
  }
  return { min: Math.min(range.min, offset), max: Math.max(range.max, offset) };
}

/** Two bodies whose display caps overlap inside the cut, by name. */
export interface SectionOverlapNote {
  a: string;
  b: string;
  /** Overlap area in the cut, model units², from the display meshes. */
  area: number;
}

/**
 * M09 first slice, in words. Always says what it is: display evidence from
 * the meshes on screen, not an exact clash check.
 */
export function describeSectionOverlap(
  overlap: readonly SectionOverlapNote[],
  units: string
): string | null {
  if (overlap.length === 0) return null;
  const listed = overlap
    .slice(0, 3)
    .map(
      (pair) =>
        `${pair.a} and ${pair.b} (about ${formatMeasuredQuantity(pair.area)} ${units}²)`
    );
  const more = overlap.length > 3 ? `, and ${overlap.length - 3} more` : '';
  return `Overlap in this cut: ${listed.join('; ')}${more}. From the screen mesh, not an exact clash check.`;
}

/** The overlap pairs, one line each, for the panel's details. */
export function sectionOverlapLines(
  overlap: readonly SectionOverlapNote[],
  units: string
): string[] {
  return overlap.map(
    (pair) =>
      `${pair.a} and ${pair.b} · about ${formatMeasuredQuantity(pair.area)} ${units}²`
  );
}

interface SectionToolboxProps {
  section: SectionViewSettings;
  range: { min: number; max: number };
  outline: SectionOutlineState;
  /** M09: bodies overlapping inside the cut, from the display meshes. */
  overlap?: readonly SectionOverlapNote[];
  units: string;
  /**
   * False once the header switch has ended the cut: the panel stays up on
   * the last cut, so the switch or a plane brings it straight back.
   */
  active?: boolean;
  /** Turns the cut off or back on; the rail button hides the controls. */
  onSwitch(): void;
  onPlane(plane: SectionPlaneId): void;
  onOffset(offset: number): void;
  onCommit(offset?: number): void;
  onFlip?(): void;
  onExport(): void;
  /**
   * Arms (or, armed, cancels) a pick of a face or plane to cut on. Absent, the
   * panel offers no Pick button.
   */
  onPick?(): void;
  /** A face pick is armed: the next click on the model is the plane. */
  picking?: boolean;
  /**
   * The face, datum or sketch the cut was on no longer resolves: the
   * sentence saying so, shown in place of the state's own, with Re-pick.
   */
  sourceLost?: string | null;
  /**
   * Laid out in its container's flow (the compact sheet's Section page)
   * rather than placed beside its rail button over the stage.
   */
  inline?: boolean;
  /** The id its rail button names in `aria-controls`. */
  id?: string;
}

/**
 * Small live-view controls. The header switch is the only thing in them that
 * ends the cut; the rail button and Escape put them away and leave it on.
 */

/**
 * The stage's `--stage-top` clearance under the workspace toolbar, in
 * pixels. That custom property holds unresolved CSS math
 * (`calc(40px + 10px * 2)`), which `parseFloat` reads as NaN, so the
 * controls fell back to 8 px and opened under the toolbar (#1629). A probe
 * lets layout resolve the length. Adding and removing it dirties the stage's
 * layout and style, so it is read when the stage or its anchors change, not
 * each time the controls' own content does.
 */
function stageClearance(panel: HTMLElement, stage: Element | null): number {
  const host = stage instanceof HTMLElement ? stage : panel.parentElement;
  if (!host) return 8;
  const probe = document.createElement('div');
  probe.setAttribute('aria-hidden', 'true');
  probe.style.cssText =
    'position:absolute;top:0;left:0;width:0;height:var(--stage-top, 8px);visibility:hidden;pointer-events:none';
  host.appendChild(probe);
  const clearance = probe.getBoundingClientRect().height;
  probe.remove();
  return Number.isFinite(clearance) && clearance > 0 ? clearance : 8;
}

/**
 * Where the stage's free space starts, in viewport pixels: the stage's top
 * plus its clearance.
 */
function stageTopEdge(
  panel: HTMLElement,
  stage: Element | null,
  clearance: number
): number {
  const host = stage instanceof HTMLElement ? stage : panel.parentElement;
  if (!host) return 8;
  return host.getBoundingClientRect().top + clearance;
}

/** The keys that move the offset slider; their release commits the cut. */
const SLIDER_KEYS = new Set([
  'ArrowRight',
  'ArrowUp',
  'ArrowLeft',
  'ArrowDown',
  'PageUp',
  'PageDown',
  'Home',
  'End'
]);

export function SectionToolbox({
  section,
  range: modelRange,
  outline,
  overlap = [],
  units,
  active = true,
  onSwitch,
  onPlane,
  onOffset,
  onCommit,
  onFlip,
  onExport,
  onPick,
  picking = false,
  sourceLost = null,
  inline = false,
  id
}: SectionToolboxProps) {
  // A cut on a picked face is named by its label, not an axis: the axis
  // stored beside it is only the nearest one, and is never shown pressed.
  const pickedLabel = sectionSourceLabel(section);
  const headingId = useId();
  const positionId = useId();
  const detailId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const [sourceOffset, setSourceOffset] = useState(section.offset);
  const [draft, setDraft] = useState(formatSectionOffset(section.offset));
  const cancelEdit = useRef(false);
  // Set by Enter: the position in the field is confirmed, typed or not.
  const confirmEdit = useRef(false);
  // Set by typing in the field: a value typed back to what it shows is
  // still an edit, and is committed exactly.
  const edited = useRef(false);
  const refusal = useTypedRefusal();
  const pendingSliderOffset = useRef<number | null>(null);
  // A drag reports a position on every pointer move, and each one re-cuts
  // every body on screen. The thumb follows the pointer from this
  // component's own state; the cut follows at most once per frame, and the
  // last position always lands before a commit.
  const [dragOffset, setDragOffset] = useState<number | null>(null);
  const queuedOffset = useRef<number | null>(null);
  const offsetFrame = useRef<number | null>(null);
  const onOffsetRef = useRef(onOffset);
  onOffsetRef.current = onOffset;
  const flushOffset = () => {
    if (offsetFrame.current !== null) {
      cancelAnimationFrame(offsetFrame.current);
      offsetFrame.current = null;
    }
    const offset = queuedOffset.current;
    queuedOffset.current = null;
    if (offset !== null) onOffsetRef.current(offset);
  };
  const queueOffset = (offset: number) => {
    queuedOffset.current = offset;
    setDragOffset(offset);
    offsetFrame.current ??= requestAnimationFrame(() => {
      offsetFrame.current = null;
      flushOffset();
    });
  };
  // Unmounted mid-drag (the panel closed, or a plane button remounted it for
  // another plane): a queued position belongs to a cut that is gone.
  useEffect(
    () => () => {
      if (offsetFrame.current !== null)
        cancelAnimationFrame(offsetFrame.current);
    },
    []
  );
  const shownOffset = dragOffset ?? section.offset;
  // Where the cut stood when the slider's gesture began, held until its
  // release: a lost source's run-out span reaches to the cut, and taken
  // from the cut the gesture moves, the span's end followed the thumb in
  // and pinned it there.
  const [gestureOffset, setGestureOffset] = useState<number | null>(null);
  const holdGesture = () => setGestureOffset((held) => held ?? section.offset);
  // The pointer that holds the slider, or null: a key released mid-drag
  // commits its step, but the drag goes on, and keeps its span until that
  // pointer ends (another pointer's tap does not end it).
  const sliderPointer = useRef<number | null>(null);
  if (sourceOffset !== section.offset) {
    setSourceOffset(section.offset);
    setDraft(formatSectionOffset(section.offset));
    refusal.refuse(null);
  }
  const status = describeSectionOutline(outline, units);
  const overlapText = describeSectionOverlap(overlap, units);
  const exportable = active && sectionOutlineExportable(outline);
  const partial = active && outline.kind === 'exact' && outline.unsectioned > 0;
  const liveStateKind = !active ? 'off' : partial ? 'partial' : status.kind;
  const stateKind = useSettledStateKind(
    liveStateKind,
    liveStateKind === 'computing',
    'clipping'
  );
  // The sentence under the slider waits the same way, so a quick exact
  // section does not swap it out and back either.
  // Settled as one string, so the line and its notes change together.
  const settledText = useSettledStateKind(
    statusText(status),
    liveStateKind === 'computing',
    statusText(describeSectionOutline({ kind: 'clipping' }, units))
  );
  const { headline: detail, notes: detailNotes } = JSON.parse(settledText) as {
    headline: string;
    notes: string[];
  };
  const stateLabel =
    stateKind === 'off'
      ? 'Off'
      : stateKind === 'partial'
        ? 'Partial'
        : STATUS_LABELS[stateKind];
  const range = sectionShownRange(
    modelRange,
    gestureOffset ?? section.offset,
    active && Boolean(sourceLost)
  );
  const span = range.max - range.min;
  // A drag or a key lands on this grid. The element's own step stays "any":
  // a stepped range input would also round a position typed in the field
  // (3.125) to the grid, and a typed cut is exact on purpose. The model's
  // span sets it, also while the slider runs out to a kept cut.
  const step = sectionSliderStep(modelRange);
  const fill =
    span > 0
      ? Math.min(100, Math.max(0, ((shownOffset - range.min) / span) * 100))
      : 50;

  // A pinned column can put the rail near the opposite edge on a phone.
  // Keep its toolbox on screen even when there is no room to its left.
  useLayoutEffect(() => {
    const panel = panelRef.current;
    if (!panel || inline) return;
    let frame: number | null = null;
    // What this effect last wrote. The placement reads the controls where
    // layout put them by taking its own translate back off the box it
    // measures, rather than clearing the style and measuring again: each
    // clear-then-read forced a full style and layout pass, several per
    // placement, and the controls are placed again whenever their content
    // changes size (an overlap note coming and going mid-drag). On a large
    // model that was most of a slider step's main-thread time.
    panel.style.translate = '';
    panel.style.maxHeight = '';
    let shiftX = 0;
    let shiftY = 0;
    let clamped = false;
    let clearance: number | null = null;
    function place() {
      if (!panel) return;
      if (clamped) {
        // The cap changes the controls' height, and with it where a bottom-
        // anchored box starts: measure them at their own height again.
        panel.style.maxHeight = '';
        clamped = false;
      }
      const stage = panel.closest('.viewer-area');
      clearance ??= stageClearance(panel, stage);
      const rail = panel.closest('.instrument-rail')?.getBoundingClientRect();
      const footer = stage
        ?.querySelector('.command-bar-lane')
        ?.getBoundingClientRect();
      const stageTop = stageTopEdge(panel, stage, clearance);
      const right = rail?.left ?? window.innerWidth;
      const bottom = footer?.top ?? window.innerHeight;
      // Below the toolbar and clear of the footer's guidance on a short
      // screen (844 × 390): the controls scroll rather than cover either.
      const room = Math.floor(bottom - 48 - stageTop);
      let measured = panel.getBoundingClientRect();
      if (room > 0 && measured.height > room) {
        panel.style.maxHeight = `${room}px`;
        clamped = true;
        measured = panel.getBoundingClientRect();
      }
      // `translate` moves the painted box after layout, so the box layout
      // gave the controls is the measured one less the last shift.
      const box = {
        x: measured.x - shiftX,
        y: measured.y - shiftY,
        width: measured.width,
        height: measured.height
      };
      const x = Math.max(8, Math.min(box.x, right - box.width - 8));
      // Beside its button the controls hang mid-stage. Where they would also
      // stand across the canvas's middle (a stage narrower than about three
      // of them), they lay over the cut they control (I6), so on a tablet or
      // laptop stage they hang from its top and the model is framed below.
      const canvas = stage
        ?.querySelector('.viewer-host canvas')
        ?.getBoundingClientRect();
      // Not on a phone, whose short stage and own rails place them already.
      const middle =
        canvas && canvas.width > 520 && canvas.height > 600
          ? canvas.left + canvas.width / 2
          : null;
      const across = middle !== null && x < middle && x + box.width > middle;
      const y = across
        ? stageTop
        : Math.max(stageTop, Math.min(box.y, bottom - box.height - 48));
      const nextX = x - box.x;
      const nextY = y - box.y;
      if (nextX !== shiftX || nextY !== shiftY) {
        panel.style.translate = `${nextX}px ${nextY}px`;
        shiftX = nextX;
        shiftY = nextY;
      }
    }
    function schedulePlacement() {
      // The stage, a rail, the window or a dock moved: the clearance may
      // have changed with it (a media query, a class on an ancestor).
      clearance = null;
      place();
      // Resize callbacks can precede the parent's responsive positioning.
      // Measure again after that layout settles, without a permanent loop.
      if (frame !== null) cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        frame = null;
        clearance = null;
        place();
      });
    }
    schedulePlacement();
    const observer = new ResizeObserver((entries) => {
      // Only the controls' own size changed (a line of text came or went):
      // nothing they are placed against moved, so one placement, from the
      // layout this callback already has, is enough.
      if (entries.every((entry) => entry.target === panel)) place();
      else schedulePlacement();
    });
    observer.observe(panel);
    // Dock changes move the anchor without changing the toolbox's own size.
    const stage = panel.closest('.viewer-area');
    if (stage) observer.observe(stage);
    // Compact rails can reflow inside an unchanged stage on a short screen.
    for (const selector of ['.viewer-rail', '.instrument-rail']) {
      const anchor = panel.closest(selector);
      if (anchor) observer.observe(anchor);
    }
    const dockObserver = new MutationObserver(schedulePlacement);
    // Position and responsive CSS variables can change without resizing an
    // ancestor. Observe the anchor chain, excluding our own placement style.
    for (
      let anchor = panel.parentElement;
      anchor;
      anchor = anchor.parentElement
    ) {
      dockObserver.observe(anchor, {
        attributes: true,
        attributeFilter: ['style', 'class']
      });
      if (anchor.classList.contains('workspace')) break;
    }
    window.addEventListener('resize', schedulePlacement);
    window.addEventListener('scroll', schedulePlacement, true);
    return () => {
      if (frame !== null) cancelAnimationFrame(frame);
      observer.disconnect();
      dockObserver.disconnect();
      window.removeEventListener('resize', schedulePlacement);
      window.removeEventListener('scroll', schedulePlacement, true);
    };
  }, [inline]);

  function commitPosition() {
    const confirmed = confirmEdit.current;
    confirmEdit.current = false;
    if (cancelEdit.current) {
      cancelEdit.current = false;
      edited.current = false;
      return;
    }
    // #2351: the plane has not moved, but the exact section it had is gone
    // (hiding or isolating a body drops it) or was refused. A position
    // confirmed in the field is an explicit request for it: cut again, here,
    // on what is on screen now. An exact one already standing, or one on its
    // way, is not asked for twice.
    const sectionGone =
      outline.kind === 'clipping' || outline.kind === 'refused';
    // Left untouched, the field keeps the stored offset: committing its
    // rounded text would nudge the cut by the digits it does not show.
    // Enter still confirms the cut where it is: text typed over itself (a
    // "5" over a selected "5", a paste of what is shown) never changes the
    // field's value, so it never reads as an edit.
    if (!edited.current) {
      if (confirmed && sectionGone) onCommit();
      return;
    }
    // Emptied, the field goes back to where the cut is. One it cannot read
    // stays, with the reason, and the cut stays with it.
    const parsed = draft.trim() === '' ? null : readTypedNumber(draft);
    if (parsed && !parsed.ok) {
      refusal.refuse(parsed.reason);
      return;
    }
    edited.current = false;
    const typed = parsed !== null;
    const next = parsed
      ? Math.min(range.max, Math.max(range.min, parsed.value))
      : section.offset;
    setDraft(formatSectionOffset(next));
    if (next !== section.offset) {
      onOffset(next);
      // Pass the committed value: React has not rendered the new offset yet.
      onCommit(next);
    } else if (typed && sectionGone) {
      onCommit(next);
    }
  }

  /** `keepGesture`: a pointer still holds the slider, so its span stays. */
  function commitSlider({ keepGesture = false } = {}) {
    flushOffset();
    setDragOffset(null);
    if (!keepGesture) setGestureOffset(null);
    const offset = pendingSliderOffset.current;
    if (offset === null) return;
    pendingSliderOffset.current = null;
    onCommit(offset);
  }

  function releaseSliderPointer() {
    sliderPointer.current = null;
    stopWatchingSliderRelease.current?.();
    commitSlider();
  }

  // The holding pointer's release off the slider (dragged out and let go
  // over the page) never reaches the slider's own handlers: watch the
  // window for it, so a missed release cannot leave the span held.
  const stopWatchingSliderRelease = useRef<(() => void) | null>(null);
  // The latest release, not the press's: a rebuild finishing mid-drag
  // hands the panel a new commit, which the release must call.
  const releaseSliderPointerRef = useRef(releaseSliderPointer);
  releaseSliderPointerRef.current = releaseSliderPointer;
  function watchSliderRelease(pointerId: number) {
    stopWatchingSliderRelease.current?.();
    const end = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      stop();
      if (sliderPointer.current === pointerId) {
        releaseSliderPointerRef.current();
      }
    };
    const stop = () => {
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (stopWatchingSliderRelease.current === stop) {
        stopWatchingSliderRelease.current = null;
      }
    };
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    stopWatchingSliderRelease.current = stop;
  }
  useEffect(() => () => stopWatchingSliderRelease.current?.(), []);

  /** A pointer let go: the one that holds the slider ends its gesture. */
  function endSliderPointer(event: { pointerId: number }) {
    const held = sliderPointer.current;
    if (held !== null && held !== event.pointerId) {
      commitSlider({ keepGesture: true });
      return;
    }
    releaseSliderPointer();
  }

  return (
    <div
      ref={panelRef}
      id={id}
      className={`rail-section-panel oz-popover${active ? '' : ' is-off'}${
        inline ? ' is-inline' : ''
      }`}
      {...(inline ? {} : { 'data-rail-flyout': '' })}
      role="group"
      aria-labelledby={headingId}
    >
      <div className="rail-section-heading">
        <SquareSplitVertical
          size={14}
          className="rail-section-glyph"
          aria-hidden="true"
        />
        <strong id={headingId}>Section view</strong>
        <span
          className={`rail-section-state is-${
            stateKind === 'partial' ? 'refused' : stateKind
          }`}
          role="status"
          aria-describedby={detailId}
        >
          <span className="rail-section-state-kind">{stateLabel}</span>
        </span>
        <Tooltip
          label={active ? 'Turn section view off' : 'Turn section view on'}
          description="The section button hides these controls"
        >
          <button
            type="button"
            role="switch"
            className="rail-section-switch oz-switch"
            aria-checked={active}
            aria-label="Section cut"
            onClick={onSwitch}
          />
        </Tooltip>
      </div>
      <div className="rail-section-planes-row">
        <div
          className="rail-section-planes oz-segmented"
          role="group"
          aria-label="Section plane"
        >
          {PLANES.map(({ id, name, axis }) => (
            <button
              key={id}
              type="button"
              className="rail-section-plane oz-segment"
              data-axis={axis}
              aria-label={`${name} (${id} plane)`}
              aria-pressed={
                active && pickedLabel === null && section.plane === id
              }
              onClick={() => {
                // Off, the last cut's plane switches that cut back on. On a
                // picked face, any axis replaces it with that axis.
                if (pickedLabel !== null || section.plane !== id) onPlane(id);
                else if (!active) onSwitch();
              }}
            >
              <span className="rail-section-swatch" aria-hidden="true" />
              <span>{name}</span>
              <small className="oz-segment-detail">{id}</small>
            </button>
          ))}
        </div>
        <Tooltip
          label="Flip cut direction"
          description="Show the other side of the plane"
        >
          <button
            type="button"
            className="rail-section-flip"
            onClick={onFlip}
            disabled={!onFlip || !active}
            aria-label="Flip cut direction"
            aria-pressed={section.flipped === true}
          >
            <ArrowLeftRight size={14} aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      {onPick || pickedLabel !== null ? (
        // What the cut lies on beyond the three axes: Pick arms a face pick,
        // and beside it the prompt while armed, or the picked face's label.
        // A row of its own: beside the axes it squeezed their names.
        <div className="rail-section-source-row">
          {onPick ? (
            <Tooltip
              label={picking ? 'Cancel the pick' : 'Pick a plane'}
              description={
                picking
                  ? 'Esc also cancels'
                  : 'Click a flat face, a datum or origin plane, or a sketch to cut on'
              }
            >
              <button
                type="button"
                className="rail-section-pick"
                aria-label="Pick a face or plane to cut on"
                aria-pressed={picking}
                onClick={onPick}
              >
                <MousePointerClick size={14} aria-hidden="true" />
                <span>Pick</span>
              </button>
            </Tooltip>
          ) : null}
          {/* The compact sheet's stage prompt says this, with Cancel: the
              page, opened again while armed, does not say it twice. */}
          {picking && !inline ? (
            <p className="rail-section-source is-picking" role="status">
              Click a face or a plane · Esc cancels
            </p>
          ) : pickedLabel !== null ? (
            <p className="rail-section-source">
              <span>Cut on</span>
              <strong>{pickedLabel}</strong>
            </p>
          ) : (
            <p className="rail-section-source">a face or a plane to cut on</p>
          )}
        </div>
      ) : null}
      <div className="rail-section-position">
        <label htmlFor={positionId}>Cut position</label>
        <Tooltip
          label="Center cut"
          description="Move the plane to the middle of the model"
        >
          <button
            type="button"
            className="rail-section-icon"
            disabled={!active}
            onClick={() => {
              const center = snapSectionOffset(
                (modelRange.min + modelRange.max) / 2,
                modelRange,
                step
              );
              onOffset(center);
              onCommit(center);
            }}
            aria-label="Center cut"
          >
            <Crosshair size={14} aria-hidden="true" />
          </button>
        </Tooltip>
        <div className="rail-section-value">
          <NumberInput
            {...refusal.inputProps}
            id={positionId}
            min={range.min}
            max={range.max}
            disabled={!active}
            value={draft}
            onText={(text) => {
              edited.current = true;
              refusal.refuse(null);
              setDraft(text);
            }}
            onBlur={commitPosition}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === 'Enter') {
                confirmEdit.current = true;
                event.currentTarget.blur();
              }
              if (event.key === 'Escape') {
                event.preventDefault();
                cancelEdit.current = true;
                refusal.refuse(null);
                setDraft(formatSectionOffset(section.offset));
                event.currentTarget.blur();
              }
            }}
            aria-label="Cut position"
          />
          <span>{units}</span>
        </div>
      </div>
      {refusal.note}
      <div className="rail-section-track">
        <input
          type="range"
          className="rail-section-slider"
          min={range.min}
          max={range.max}
          step="any"
          disabled={!active}
          value={shownOffset}
          style={{ '--section-fill': `${fill}%` } as CSSProperties}
          onPointerDown={(event) => {
            // Only a primary press drags the thumb; another button's press
            // starts no gesture to hold a span for.
            if (event.button !== 0) return;
            if (sliderPointer.current === null) {
              sliderPointer.current = event.pointerId;
              watchSliderRelease(event.pointerId);
            }
            holdGesture();
          }}
          onChange={(event) => {
            holdGesture();
            const offset = snapSectionOffset(
              Number(event.target.value),
              range,
              step
            );
            pendingSliderOffset.current = offset;
            queueOffset(offset);
          }}
          onKeyDown={(event) => {
            const moves: Record<string, number> = {
              ArrowRight: step,
              ArrowUp: step,
              ArrowLeft: -step,
              ArrowDown: -step,
              PageUp: step * 10,
              PageDown: -step * 10
            };
            const ends: Record<string, number> = {
              Home: range.min,
              End: range.max
            };
            const move = moves[event.key];
            const end = ends[event.key];
            if (move === undefined && end === undefined) return;
            event.preventDefault();
            holdGesture();
            // A key goes straight through, after any drag position it follows.
            flushOffset();
            setDragOffset(null);
            const offset =
              end ?? snapSectionOffset(shownOffset + move!, range, step);
            if (offset === shownOffset) return;
            pendingSliderOffset.current = offset;
            onOffset(offset);
          }}
          onPointerUp={endSliderPointer}
          onPointerCancel={endSliderPointer}
          onKeyUp={(event) => {
            // Only the slider's own keys move it, so only their release
            // commits: releasing Shift mid-drag must not end the drag.
            if (SLIDER_KEYS.has(event.key)) {
              commitSlider({ keepGesture: sliderPointer.current !== null });
            }
          }}
          onBlur={releaseSliderPointer}
          aria-label="Section plane offset"
          aria-valuetext={`${formatSectionOffset(shownOffset)} ${units}`}
        />
        <div className="rail-section-ends" aria-hidden="true">
          <span>{formatEnd(range.min)}</span>
          <span>{formatEnd(range.max)}</span>
        </div>
      </div>
      {active && overlapText ? (
        // The pairs and the caveat are a tap away; the line says there is
        // overlap and how much. The whole sentence is the note's name.
        <div
          className="rail-section-overlap"
          role="note"
          aria-label={overlapText}
        >
          <p className="rail-section-overlap-line">
            <span className="rail-section-overlap-swatch" aria-hidden="true" />
            Overlap in this cut · {overlap.length}{' '}
            {overlap.length === 1 ? 'pair' : 'pairs'} · mesh estimate
          </p>
          <MoreText summary="Details" className="rail-section-more">
            <ul>
              {sectionOverlapLines(overlap, units).map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ul>
            <p>From the screen mesh, not an exact clash check.</p>
          </MoreText>
        </div>
      ) : null}
      <div className="rail-section-footer">
        {active && sourceLost ? (
          // The cut stays on its last plane; Re-pick arms the pick that
          // puts it on a face or plane that is there.
          <div className="rail-section-lost">
            <p id={detailId} className="rail-section-state-detail">
              {sourceLost}
            </p>
            {onPick && !picking ? (
              <button
                type="button"
                className="rail-section-repick"
                onClick={onPick}
              >
                <MousePointerClick size={14} aria-hidden="true" />
                Re-pick
              </button>
            ) : null}
          </div>
        ) : (
          <div className="rail-section-state-text">
            <p id={detailId} className="rail-section-state-detail">
              {active
                ? detail
                : 'The cut is off. Switch it on or pick a plane.'}
            </p>
            {active && detailNotes.length > 0 ? (
              <MoreText summary="Details" className="rail-section-more">
                <ul>
                  {detailNotes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              </MoreText>
            ) : null}
          </div>
        )}
        <Tooltip
          label="Export section"
          description={
            !exportable
              ? 'Needs an exact section of every body the plane cuts'
              : status.kind === 'exact'
                ? 'Writes the section as DXF: lines, arcs and circles exact, other curves as straight segments'
                : 'Writes the section as DXF, curved edges as straight segments'
          }
        >
          <button
            type="button"
            className="rail-section-export"
            onClick={onExport}
            disabled={!exportable}
            aria-label="Export the section as DXF"
          >
            <Download size={14} aria-hidden="true" />
            DXF
          </button>
        </Tooltip>
      </div>
    </div>
  );
}
