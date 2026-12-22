import { useEffect, useId, useRef, useState, type RefObject } from 'react';
import {
  Camera,
  Ellipsis,
  Grid3x3,
  ListPlus,
  Magnet,
  Maximize2,
  Orbit,
  Redo2,
  Ruler,
  Scan,
  SquareSplitVertical,
  Undo2
} from 'lucide-react';
import {
  SavedViewsSection,
  type SavedViewsSectionProps
} from './SavedViewsSection';
import { VIEW_LABELS } from '@openzcad/viewport';
import type {
  DisplayMode,
  ProjectionMode,
  SectionPlaneId,
  StandardView,
  ViewerSettings
} from '@openzcad/viewport';
import { AxisTriadIcon } from './ViewerRailIcons';
import { DisplayModeMenu, isWorkspaceShortcutKey } from './DisplayModeMenu';
import type { SectionOutlineState } from '../lib/sectionOutline';
import {
  SectionToolbox,
  sectionCutKey,
  type SectionOverlapNote
} from './SectionToolbox';
import {
  SECTION_PLANE_LABELS,
  sectionLabel as sectionCutLabel
} from '../lib/sectionPlaneLabels';
import { UNDO_FLOOR_TRIMMED_REASON } from '../lib/toasts';
import { Tooltip } from './Tooltip';
import { labelWithKey, useKeymap, type Keymap } from '../lib/keymap';
import { platformShortcutLabel } from '../lib/platformShortcut';
import { useMediaQuery } from '../hooks/useMediaQuery';
import { useRovingToolbar } from '../hooks/useRovingToolbar';
import {
  isStoredUnit,
  scaledSectionView,
  storedUnitFactor
} from '../lib/storedUnitView';
import type { TouchModifiers } from './viewer/touchNavigation';

/**
 * Where the instrument rail folds to a short set behind "More view tools":
 * a touch phone held upright. The same query as phone-stage.css.
 */
const PHONE_RAIL_QUERY =
  '(pointer: coarse) and (max-width: 520px) and (min-height: 541px)';

/**
 * Every standard view, in reading order down the flyout. Back, left and
 * bottom were previously reachable only by orbiting the cube; only the four
 * with a shortcut ever had a button of their own.
 */
const VIEWS: { id: StandardView; command?: string }[] = [
  { id: 'front', command: 'view-front' },
  { id: 'back', command: 'view-back' },
  { id: 'left', command: 'view-left' },
  { id: 'right', command: 'view-right' },
  { id: 'top', command: 'view-top' },
  { id: 'bottom', command: 'view-bottom' },
  { id: 'iso', command: 'view-iso' }
];

function viewTitle(
  view: { id: StandardView; command?: string },
  keymap: Keymap
): string {
  return labelWithKey(
    `${VIEW_LABELS[view.id]} view`,
    view.command && keymap.label(view.command)
  );
}

/**
 * The instrument rail's stops for the arrow keys: the buttons on the rail
 * itself (and the sketch relations standing beside it). What a button opens
 * (the section controls, the standard views, the point relations) keeps its
 * own tab order.
 */
export const VIEWER_RAIL_STOPS = 'button.rail-button, button.sketch-relation';
export const VIEWER_RAIL_STOPS_EXCEPT =
  '[data-rail-flyout], .sketch-point-relations';

interface ViewerToolbarProps {
  settings: ViewerSettings;
  projection: ProjectionMode;
  canUndo: boolean;
  /**
   * Undo is spent because older steps were dropped to keep the history within
   * its limits: the button's help says so instead of leaving a bare "Undo".
   */
  undoFloorTrimmed?: boolean;
  /**
   * #2114: the next Undo or Redo is another workspace's entry, which this
   * one cannot step; the spent button names it and where it steps.
   */
  undoElsewhere?: string | null;
  redoElsewhere?: string | null;
  canRedo: boolean;
  /** Slider bounds for the active section plane's axis; null with no bodies. */
  sectionRange: { min: number; max: number } | null;
  onUndo(): void;
  onRedo(): void;
  onToggleGrid(): void;
  onFit(): void;
  onNormalToSketch?(): void;
  /** Measure is switched on: the rail's ruler reads pressed. */
  measuring?: boolean;
  /**
   * Switches Measure on or off — the same workbench View mode's rail opens.
   * Absent, no ruler is drawn.
   */
  onMeasure?(next: boolean): void;
  onView(view: StandardView): void;
  /** The project's saved views, listed under the standard view tiles. */
  savedViews?: SavedViewsSectionProps;
  /** Shows the model in a display mode, from the Display menu. */
  onDisplayMode(mode: DisplayMode): void;
  /** Turns X-ray on or off (Shift+X), from the Display menu. */
  onToggleXray(): void;
  onToggleProjection(): void;
  /**
   * Flips orbiting between Free and Turntable, the account preference
   * `settings.orbitMode` reports. Absent, no orbit button is drawn.
   */
  onToggleOrbitMode?(): void;
  /** Switches the section view on (at the last plane used) or off. */
  onToggleSection(): void;
  /**
   * No body is on screen: Section is greyed and switches nothing on, as a
   * cut with no bounds has no controls to show (I49).
   */
  nothingToSection?: boolean;
  /**
   * Whether the section controls show while the cut is on. Owned by the
   * workspace so hiding them survives this bar remounting (a workspace mode
   * or dock layout change); uncontrolled when omitted.
   */
  sectionPanelOpen?: boolean;
  onSectionPanelOpenChange?(open: boolean): void;
  /** Cuts on another plane; chosen inside the section panel. */
  onSectionPlane(plane: SectionPlaneId): void;
  onSectionOffset(offset: number): void;
  /** The section plane came to rest; the exact section can be computed. */
  onSectionCommit(offset?: number): void;
  onSectionFlip?(): void;
  /**
   * Arms or cancels a pick of a face or plane to cut on (the panel's Pick);
   * absent, the panel offers none.
   */
  onSectionPick?(): void;
  /** A section face pick is armed. */
  sectionPicking?: boolean;
  /** The cut's face, datum or sketch no longer resolves: the panel's note. */
  sectionSourceLost?: string | null;
  /** Writes the exact section as a DXF drawing. */
  onExportSectionDxf(): void;
  /**
   * What the viewport is showing for the active cut, which is two different
   * things: the clipped preview that keeps up with a drag, and the kernel's
   * exact section, which is the geometry the DXF export writes. The user is
   * told which one is on screen, because only one of them is a drawing.
   */
  sectionOutline: SectionOutlineState;
  /**
   * M09: named body pairs whose display caps overlap inside the cut
   * (display evidence, not an exact clash check).
   */
  sectionOverlap?: SectionOverlapNote[];
  /** Document units, for the cut area this reports. */
  units: string;
  /**
   * Toggles that stand in for modifier keys on a touch screen (L02). Shown
   * only for a coarse pointer, and only when the workspace owns them.
   */
  touchModifiers?: TouchModifiers;
  onTouchModifiersChange?(next: TouchModifiers): void;
  /**
   * False inside the instrument rail, which makes one tab stop of this bar
   * and the panel buttons under it; true where the bar stands alone.
   */
  roving?: boolean;
}

export { SECTION_PLANE_LABELS };

/**
 * The touch Multi-select toggle's help. The toggle acts on the model only,
 * as Shift: face, edge and body picks add or remove with Shift alone
 * (ModelViewer's `addsToSelection`). Ctrl and ⌘ reach only sketch entities
 * and profiles there (`togglesSelection`); in Objects they add or remove a
 * body or folder row, as Shift does, while sketch, plane and image rows
 * select alone. The help names exactly that, on wrapping lines: one line
 * ends in an ellipsis at the tooltip's 320 px cap, which on a phone cut it
 * off before the keys.
 */
export const MULTI_SELECT_DESCRIPTION =
  'Taps on the model add or remove picks, as Shift-click does. Ctrl/⌘-click adds only sketch entities and profiles there. In Objects, Shift or Ctrl/⌘ adds body and folder rows.';

/** Cased like the display modes the rail's other "Now:" lines name. */
const ORBIT_MODE_LABELS = {
  free: 'Free',
  turntable: 'Turntable'
} as const;

/** What each orbit mode does, for the button's help. */
const ORBIT_MODE_DETAILS = {
  free: 'tumbles over the top and bottom',
  turntable: 'Z stays up, stops at the top and bottom'
} as const;

const PROJECTION_LABELS: Record<ProjectionMode, string> = {
  perspective: 'Perspective',
  orthographic: 'Orthographic'
};

/**
 * Right-hand utility rail, centred against the viewport edge: fit, grid,
 * projection, and display mode as icons, with the standard views behind a
 * flyout. Navigation stays with the orientation cube above — the rail keeps
 * viewport state — so the two no longer duplicate each other, and the icons
 * carry their own state rather than needing a label beside each row.
 */
/**
 * The classes under which quiet-stage.css hides the rail's section panel:
 * a command card (Measure's workbench among them) or a tool's card owns
 * the right lane. Keep in step with that rule.
 */
const SECTION_LANE_HELD = ':is(.has-command, .inspector-owns-lane)';

/**
 * Whether the right lane the section panel opens into is held by a card,
 * so the panel is hidden however open it is. Read from the viewer area's
 * classes, which are what the stylesheet hides it by; only inside the
 * instrument rail, the one place that rule applies.
 */
function useLaneHeld(anchorRef: RefObject<HTMLElement | null>): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    const anchor = anchorRef.current;
    const viewer = anchor?.closest('.viewer-area');
    if (!anchor || !viewer || !anchor.closest('.instrument-rail')) return;
    const read = () => setHeld(viewer.matches(SECTION_LANE_HELD));
    read();
    const observer = new MutationObserver(read);
    observer.observe(viewer, { attributes: true, attributeFilter: ['class'] });
    return () => {
      observer.disconnect();
      setHeld(false);
    };
  }, [anchorRef]);
  return held;
}

export function ViewerToolbar({
  settings,
  projection,
  canUndo,
  undoFloorTrimmed = false,
  undoElsewhere = null,
  redoElsewhere = null,
  canRedo,
  sectionRange,
  onUndo,
  onRedo,
  onToggleGrid,
  onFit,
  onNormalToSketch,
  measuring = false,
  onMeasure,
  onView,
  savedViews,
  onDisplayMode,
  onToggleXray,
  onToggleProjection,
  onToggleOrbitMode,
  onToggleSection,
  nothingToSection = false,
  sectionPanelOpen: sectionPanelOpenProp,
  onSectionPanelOpenChange,
  onSectionPlane,
  onSectionOffset,
  onSectionCommit,
  onSectionFlip,
  onSectionPick,
  sectionPicking = false,
  sectionSourceLost = null,
  onExportSectionDxf,
  sectionOutline,
  sectionOverlap,
  units,
  touchModifiers,
  onTouchModifiersChange,
  roving = true
}: ViewerToolbarProps) {
  const keymap = useKeymap();
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const [viewsOpen, setViewsOpen] = useState(false);
  // A phone held upright has no room for the whole rail beside the model: it
  // shows a short set, and this button brings out the rest
  // (phone-stage.css, which reads the button's `aria-expanded`).
  const phoneRail = useMediaQuery(PHONE_RAIL_QUERY);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLButtonElement | null>(null);
  const moreShown = phoneRail && moreOpen;
  useEffect(() => {
    if (!moreShown) {
      return;
    }
    // Put away by a press anywhere off the rail, and by a panel's button:
    // the panel it opens stands where the rest of the rail was drawn. The
    // button's own click, not its press: folding the rail under a finger
    // still down moved another button there, which took the click.
    function onPointerDown(event: PointerEvent) {
      const rail = moreRef.current?.closest('.instrument-rail');
      if (!rail?.contains(event.target as Node)) {
        setMoreOpen(false);
      }
    }
    function onClick(event: MouseEvent) {
      if (
        (event.target as Element | null)?.closest('[data-model-panel-rail]')
      ) {
        setMoreOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') {
        return;
      }
      const rail = moreRef.current?.closest('.instrument-rail');
      // The views flyout takes its own Escape first.
      if (rail?.querySelector('.rail-views-panel')) {
        return;
      }
      // Escape keeps its workspace meaning unless the keyboard is here.
      if (rail?.contains(document.activeElement)) {
        event.stopPropagation();
        moreRef.current?.focus();
      }
      setMoreOpen(false);
    }
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('click', onClick);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('click', onClick);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [moreShown]);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const sectionAnchorRef = useRef<HTMLDivElement | null>(null);
  const sectionTriggerRef = useRef<HTMLButtonElement | null>(null);
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  // One tab stop for the bar where it stands alone (Tweak's layout). Inside
  // the instrument rail the rail owns the stops, the panel buttons under
  // this bar included (ViewerShell).
  useRovingToolbar(toolbarRef, {
    items: VIEWER_RAIL_STOPS,
    except: VIEWER_RAIL_STOPS_EXCEPT,
    orient: '.viewer-rail',
    enabled: roving
  });
  // The cut and its panel are two things: the cut stays on while the panel
  // is hidden (the section button or Escape), so a look from a standard view
  // can still be a sectioned one. Hiding is remembered by the workspace,
  // which opens the panel again whenever the cut is switched on. The panel's
  // switch ends the cut and leaves the panel up, showing the last cut so the
  // switch or a plane brings it straight back. The views flyout only covers
  // the panel (one rail popover at a time) until the section button brings
  // it back, and covering it is not remembered.
  const sectionOn = settings.sectionView !== undefined;
  const [localSectionPanelOpen, setLocalSectionPanelOpen] = useState(true);
  const sectionPanelOpen = sectionPanelOpenProp ?? localSectionPanelOpen;
  const setSectionPanelOpen =
    onSectionPanelOpenChange ?? setLocalSectionPanelOpen;
  const [sectionCovered, setSectionCovered] = useState(false);
  // Held up by the panel's own switch: switched off anywhere else (the
  // palette, a reload), the cut takes its panel with it.
  const [heldOff, setHeldOff] = useState(false);
  const [lastCut, setLastCut] = useState(
    settings.sectionView && sectionRange
      ? { section: settings.sectionView, range: sectionRange, units }
      : null
  );
  if (
    settings.sectionView &&
    sectionRange &&
    (lastCut?.section !== settings.sectionView ||
      lastCut.range.min !== sectionRange.min ||
      lastCut.range.max !== sectionRange.max ||
      lastCut.units !== units)
  ) {
    setLastCut({ section: settings.sectionView, range: sectionRange, units });
  } else if (!settings.sectionView && lastCut && lastCut.units !== units) {
    // I03: the stored unit changed (a conversion, its undo or redo) while
    // the held-off panel shows the last cut: its offset and the model's
    // range along the axis are lengths, rescaled with the model.
    const factor =
      isStoredUnit(lastCut.units) && isStoredUnit(units)
        ? storedUnitFactor(lastCut.units, units)
        : 1;
    setLastCut({
      section: scaledSectionView(lastCut.section, factor),
      range: {
        min: lastCut.range.min * factor,
        max: lastCut.range.max * factor
      },
      units
    });
  }
  const [sectionWasOn, setSectionWasOn] = useState(sectionOn);
  if (sectionWasOn !== sectionOn) {
    setSectionWasOn(sectionOn);
    if (sectionOn) {
      setViewsOpen(false);
      setSectionCovered(false);
      setHeldOff(false);
      if (sectionPanelOpenProp === undefined) setLocalSectionPanelOpen(true);
    }
  }
  // On, the panel drives the live cut and needs the model's current bounds:
  // with no bodies on screen there is nothing to place it against. Only the
  // held-off panel falls back to the last cut, which it shows dimmed.
  const shownCut = sectionOn
    ? settings.sectionView && sectionRange
      ? { section: settings.sectionView, range: sectionRange }
      : null
    : lastCut;
  const sectionPanelShown =
    shownCut !== null &&
    !sectionCovered &&
    (sectionOn ? sectionPanelOpen : heldOff);
  // A command card or a tool's card holding the right lane hides the panel
  // (quiet-stage.css) while the cut stays on. The button says only what is
  // on screen: it announced the controls expanded under Measure while they
  // were display: none (UX-009).
  const laneHeld = useLaneHeld(sectionAnchorRef);
  const sectionControlsShown = sectionPanelShown && !laneHeld;
  const panelId = useId();
  // Named by the Section button's aria-controls, so its help stays hidden
  // while the controls are open beside it (Tooltip's ownFlyoutBoxes).
  const sectionPanelId = useId();
  // X-ray rides over the display mode, so it lives in the Display menu
  // rather than on a button of its own: the rail is sized to centre on the
  // stage (and to fit beside the cube) down to a phone's height, and another
  // 38px lifted it off centre there (I52).
  const sectionLabel = settings.sectionView
    ? sectionCutLabel(settings.sectionView)
    : 'Off';
  const projectionLabel = PROJECTION_LABELS[projection];
  // Saved views from before the preference existed carry none: free.
  const orbitMode = settings.orbitMode ?? 'free';
  const orbitKey = keymap.label('view-orbit-mode');
  // Close on an outside pointer or Escape; Escape hands focus back to the
  // control that opened the flyout, so the rail stays keyboard-navigable.
  useEffect(() => {
    if (!viewsOpen) {
      return;
    }
    function onPointerDown(event: PointerEvent) {
      if (!anchorRef.current?.contains(event.target as Node)) {
        setViewsOpen(false);
      }
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        // A saved view's name field takes its own Escape: it puts the
        // name away and leaves the flyout open.
        if (
          event.target instanceof HTMLInputElement &&
          anchorRef.current?.contains(event.target)
        ) {
          return;
        }
        event.stopPropagation();
        setViewsOpen(false);
        triggerRef.current?.focus();
        return;
      }
      // A shortcut goes on to arm its tool; the flyout steps aside rather
      // than stand over it (I54). A saved view's name field keeps its keys.
      if (isWorkspaceShortcutKey(event)) setViewsOpen(false);
    }
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [viewsOpen]);

  // Escape puts the section panel away while it is what the user is working
  // in — the keyboard is on its button, plane choice or slider, or the last
  // press landed there and nothing else has taken the focus since — and
  // hands focus back to the button. Anywhere else Escape keeps its workspace
  // meaning (cancel the command, clear the pick): the panel stays up for as
  // long as the cut is on, and claiming every Escape would cost a press each
  // time. The press is tracked as well as the focus because Safari does not
  // focus a clicked button.
  const sectionEngagedRef = useRef(false);
  useEffect(() => {
    function onPointerDown(event: PointerEvent) {
      sectionEngagedRef.current = Boolean(
        sectionAnchorRef.current?.contains(event.target as Node)
      );
    }
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, []);
  useEffect(() => {
    if (!sectionControlsShown) {
      return;
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape') {
        return;
      }
      const focused = document.activeElement;
      const inPanel = Boolean(sectionAnchorRef.current?.contains(focused));
      const unfocused = !focused || focused === document.body;
      if (!inPanel && !(sectionEngagedRef.current && unfocused)) {
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      // An armed face pick is what Escape ends first: the panel stays.
      if (sectionPicking && onSectionPick) {
        onSectionPick();
        return;
      }
      if (sectionOn) setSectionPanelOpen(false);
      setHeldOff(false);
      sectionTriggerRef.current?.focus();
    }
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    sectionControlsShown,
    sectionOn,
    setSectionPanelOpen,
    sectionPicking,
    onSectionPick
  ]);

  function selectView(view: StandardView) {
    onView(view);
    setViewsOpen(false);
    // The chosen tile unmounts with the panel; the keyboard returns to the
    // control that opened it, as it does on Escape, rather than to <body>.
    triggerRef.current?.focus();
  }

  function toggleViews() {
    const next = !viewsOpen;
    setViewsOpen(next);
    if (next) {
      setSectionCovered(true);
    }
  }

  /**
   * Switches the cut on with its panel; after that the button shows and
   * hides the panel, like the views flyout's, and never ends the cut. The
   * panel's own switch is what turns it off, so putting the controls away is
   * always safe. A cut left on with no bounds to show its panel against (the
   * last body hidden or deleted) has no switch on screen, so the button
   * turns that one off itself.
   */
  function pressSection(button: HTMLButtonElement) {
    // Safari does not focus a clicked button; Escape reads the focus.
    button.focus();
    if (sectionControlsShown) {
      if (sectionOn) setSectionPanelOpen(false);
      setHeldOff(false);
      return;
    }
    // Nothing on screen to cut: the button says so instead of switching on
    // a cut with no controls and nothing to show (I49).
    if (!sectionOn && nothingToSection) return;
    // Measure's workbench and the section controls share the right lane.
    // Like the views flyout, the one pressed last takes it: asking for the
    // section controls puts Measure away (UX-009). A command card is work
    // in progress and keeps the lane; the tooltip says the controls wait.
    if (laneHeld && measuring) onMeasure?.(false);
    if (!sectionOn || !shownCut) {
      onToggleSection();
      return;
    }
    setSectionPanelOpen(true);
    setSectionCovered(false);
    setViewsOpen(false);
  }

  return (
    // The viewer bar: undo/redo and the viewport toggles. Still `.viewer-rail`
    // in the stylesheets; the name is what people call it.
    <div
      ref={toolbarRef}
      className="viewer-rail"
      role="toolbar"
      aria-label="Viewer bar"
    >
      {/* Two groups: what changes the document, then how it is looked at.
          A roomy window draws each as its own island (quiet-stage.css);
          elsewhere the wrappers are `display: contents` and the hairline
          between them is all that shows. */}
      <div className="rail-group" role="group" aria-label="Edit">
        {/* Greyed by aria, not `disabled`: a disabled button cannot take
            the keyboard, so the arrow keys skipped it and its reason was
            never read out, and Undo dropped the focus the moment the last
            step was undone under it. The press is refused here instead. */}
        <Tooltip
          label="Undo"
          shortcut={keymap.label('edit-undo')}
          {...(!canUndo
            ? {
                description:
                  undoElsewhere ??
                  (undoFloorTrimmed
                    ? UNDO_FLOOR_TRIMMED_REASON
                    : 'Nothing to undo')
              }
            : {})}
        >
          <button
            type="button"
            className="rail-button"
            onClick={() => {
              if (canUndo) onUndo();
            }}
            aria-label="Undo"
            aria-disabled={!canUndo}
          >
            <Undo2 size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip
          label="Redo"
          shortcut={keymap.label('edit-redo')}
          {...(!canRedo
            ? { description: redoElsewhere ?? 'Nothing to redo' }
            : {})}
        >
          <button
            type="button"
            className="rail-button"
            onClick={() => {
              if (canRedo) onRedo();
            }}
            aria-label="Redo"
            aria-disabled={!canRedo}
          >
            <Redo2 size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        {coarsePointer && touchModifiers && onTouchModifiersChange && (
          <>
            <span className="rail-divider" aria-hidden="true" />
            <Tooltip
              label="Multi-select"
              description={MULTI_SELECT_DESCRIPTION}
              multiline
            >
              <button
                type="button"
                className={`rail-button ${touchModifiers.multiSelect ? 'active' : ''}`}
                onClick={() =>
                  onTouchModifiersChange({
                    ...touchModifiers,
                    multiSelect: !touchModifiers.multiSelect
                  })
                }
                aria-label="Multi-select"
                aria-pressed={touchModifiers.multiSelect}
              >
                <ListPlus size={16} aria-hidden="true" />
              </button>
            </Tooltip>
            <Tooltip
              label="Free values"
              description="Drags and sketching ignore snaps and inference, as Shift does"
            >
              <button
                type="button"
                className={`rail-button ${touchModifiers.freeValues ? 'active' : ''}`}
                onClick={() =>
                  onTouchModifiersChange({
                    ...touchModifiers,
                    freeValues: !touchModifiers.freeValues
                  })
                }
                aria-label="Free values"
                aria-pressed={touchModifiers.freeValues}
              >
                <Magnet size={16} aria-hidden="true" />
              </button>
            </Tooltip>
          </>
        )}
      </div>
      <span className="rail-divider rail-group-break" aria-hidden="true" />
      <div className="rail-group" role="group" aria-label="View">
        {onMeasure && (
          // First of the viewport group, as on View mode's rail: a reading
          // tool, so it stands with the instruments rather than among the
          // modeling verbs on the left.
          <Tooltip
            label="Measure"
            description="Inspect geometry, distance, and angle"
          >
            <button
              type="button"
              className={`rail-button ${measuring ? 'active' : ''}`}
              onClick={() => {
                onMeasure(!measuring);
                // Its panel opens where the rest of a phone's rail was
                // drawn; left out, the rail hid Angle and Ø/R (I47).
                setMoreOpen(false);
              }}
              aria-label="Measure"
              aria-pressed={measuring}
            >
              <Ruler size={16} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <Tooltip
          label="Fit view"
          shortcut={keymap.label('view-fit')}
          description="Double-click the viewport to fit"
        >
          <button
            type="button"
            className="rail-button"
            onClick={onFit}
            aria-label={labelWithKey('Fit view', keymap.label('view-fit'))}
          >
            <Maximize2 size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        {onNormalToSketch && (
          <Tooltip
            label="Normal to sketch"
            description="Face the active sketch plane"
          >
            <button
              type="button"
              className="rail-button"
              onClick={onNormalToSketch}
              aria-label="Normal to sketch"
            >
              <Scan size={16} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <Tooltip label="Toggle grid" shortcut={keymap.label('view-grid')}>
          <button
            type="button"
            className={`rail-button ${settings.showGrid ? 'active' : ''}`}
            onClick={onToggleGrid}
            aria-label={labelWithKey('Toggle grid', keymap.label('view-grid'))}
            aria-pressed={settings.showGrid}
          >
            <Grid3x3 size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        <Tooltip
          label="Projection"
          shortcut={keymap.label('view-projection')}
          description={`Now: ${projectionLabel}`}
        >
          <button
            type="button"
            className={`rail-button ${projection === 'orthographic' ? 'active' : ''}`}
            onClick={onToggleProjection}
            aria-label={`${labelWithKey('Orthographic projection', keymap.label('view-projection'))} — now: ${projectionLabel}`}
            aria-pressed={projection === 'orthographic'}
          >
            <Camera size={16} aria-hidden="true" />
          </button>
        </Tooltip>
        {onToggleOrbitMode && (
          <Tooltip
            label="Orbit mode"
            shortcut={orbitKey}
            description={`Now: ${ORBIT_MODE_LABELS[orbitMode]} · ${ORBIT_MODE_DETAILS[orbitMode]}`}
          >
            <button
              type="button"
              className={`rail-button rail-orbit-mode ${orbitMode === 'turntable' ? 'active' : ''}`}
              onClick={onToggleOrbitMode}
              aria-label={`${labelWithKey('Turntable orbit', orbitKey)} — now: ${ORBIT_MODE_LABELS[orbitMode]}`}
              aria-pressed={orbitMode === 'turntable'}
            >
              <Orbit size={16} aria-hidden="true" />
            </button>
          </Tooltip>
        )}
        <div className="rail-views-anchor" ref={sectionAnchorRef}>
          <Tooltip
            label="Section view"
            // Short enough to show whole: the state is the part that matters,
            // and the 320px tooltip cut the old sentence off before it.
            description={`Now: ${sectionLabel} · ${
              !sectionOn
                ? nothingToSection
                  ? 'nothing to cut yet'
                  : 'cuts the display only'
                : !shownCut
                  ? 'click to turn off'
                  : sectionControlsShown
                    ? 'click to hide controls'
                    : laneHeld && !measuring
                      ? 'controls return when the open card closes'
                      : laneHeld
                        ? 'click for controls · closes Measure'
                        : 'click for controls'
            }`}
          >
            <button
              type="button"
              ref={sectionTriggerRef}
              className={`rail-button ${settings.sectionView ? 'active' : ''} ${
                sectionControlsShown ? 'open' : ''
              }`}
              onClick={(event) => pressSection(event.currentTarget)}
              aria-label={`Section view — now: ${sectionLabel}`}
              aria-pressed={sectionOn}
              // Greyed by aria, like Undo: a disabled button cannot take
              // focus or show the tooltip that says why.
              aria-disabled={!sectionOn && nothingToSection ? true : undefined}
              aria-expanded={sectionControlsShown}
              aria-controls={
                sectionControlsShown && shownCut ? sectionPanelId : undefined
              }
            >
              <SquareSplitVertical size={16} aria-hidden="true" />
            </button>
          </Tooltip>
          {sectionPanelShown && shownCut && (
            <SectionToolbox
              key={sectionCutKey(shownCut.section)}
              id={sectionPanelId}
              section={shownCut.section}
              range={shownCut.range}
              active={sectionOn}
              outline={sectionOutline}
              {...(sectionOverlap ? { overlap: sectionOverlap } : {})}
              units={units}
              onSwitch={() => {
                if (sectionOn) setHeldOff(true);
                onToggleSection();
              }}
              onPlane={onSectionPlane}
              onOffset={onSectionOffset}
              onCommit={onSectionCommit}
              onFlip={onSectionFlip}
              {...(onSectionPick
                ? { onPick: onSectionPick, picking: sectionPicking }
                : {})}
              sourceLost={sectionSourceLost}
              onExport={onExportSectionDxf}
            />
          )}
        </div>
        <DisplayModeMenu
          variant="rail"
          settings={settings}
          onDisplayMode={onDisplayMode}
          onToggleXray={onToggleXray}
          onOpenChange={(open) => {
            if (!open) return;
            // Its panel opens where the others do: one at a time.
            setViewsOpen(false);
            setSectionCovered(true);
          }}
        />
        <span className="rail-divider rail-views-break" aria-hidden="true" />
        <div className="rail-views-anchor" ref={anchorRef}>
          <Tooltip label="Standard views">
            <button
              type="button"
              ref={triggerRef}
              className={`rail-button ${viewsOpen ? 'open' : ''}`}
              onClick={toggleViews}
              aria-label="Standard views"
              aria-expanded={viewsOpen}
              aria-controls={viewsOpen ? panelId : undefined}
            >
              <AxisTriadIcon />
            </button>
          </Tooltip>
          {viewsOpen && (
            <div
              className="rail-views-panel oz-popover oz-menu"
              data-rail-flyout=""
              id={panelId}
              role="group"
              aria-label="Standard views"
            >
              {/* The key is on the tile itself: a tooltip below each tile
                covered the next one and, for the views without a key, only
                repeated its name. */}
              {VIEWS.map((view) => (
                <button
                  key={view.id}
                  type="button"
                  className={view.id === 'iso' ? 'rail-view-wide' : undefined}
                  onClick={() => selectView(view.id)}
                  // The visible text is just the view name; the accessible
                  // name keeps the "<View> view (n)" wording used elsewhere.
                  aria-label={viewTitle(view, keymap)}
                >
                  {VIEW_LABELS[view.id]}
                  {view.command && keymap.label(view.command) ? (
                    <kbd aria-hidden="true">
                      {platformShortcutLabel(keymap.label(view.command)!)}
                    </kbd>
                  ) : null}
                </button>
              ))}
              {savedViews && (
                <SavedViewsSection
                  {...savedViews}
                  onApply={(viewId) => {
                    savedViews.onApply(viewId);
                    setViewsOpen(false);
                    triggerRef.current?.focus();
                  }}
                />
              )}
            </div>
          )}
        </div>
      </div>
      {phoneRail && (
        <Tooltip
          label={moreShown ? 'Fewer view tools' : 'More view tools'}
          description={
            moreShown
              ? 'Back to the short rail'
              : 'Measure, grid, section, display and more'
          }
        >
          <button
            type="button"
            ref={moreRef}
            className={`rail-button rail-more-toggle${moreShown ? ' open' : ''}`}
            onClick={() => setMoreOpen((open) => !open)}
            aria-label="More view tools"
            aria-expanded={moreShown}
          >
            <Ellipsis size={16} aria-hidden="true" />
          </button>
        </Tooltip>
      )}
    </div>
  );
}
