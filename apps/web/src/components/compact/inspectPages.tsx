import {
  Camera,
  Grid3x3,
  Layers2,
  Maximize2,
  Minus,
  Orbit,
  Plus,
  Rows3,
  ScanEye,
  Spline,
  Triangle
} from 'lucide-react';
import { useContext, useRef, type ReactNode } from 'react';
import {
  VIEW_LABELS,
  type DisplayMode,
  type ProjectionMode,
  type SectionPlaneId,
  type SectionPlaneSelection,
  type SectionViewSettings,
  type StandardView,
  type ViewerSettings
} from '@openzcad/viewport';
import type { SurfaceAnalysisKind } from '@openzcad/shared';
import {
  ANALYSIS_LABELS,
  analysisRuntime,
  useAnalysisRuntime
} from '../../lib/analysis/analysisRuntime';
import { DISPLAY_MODE_LABELS, DISPLAY_MODE_ORDER } from '../../lib/displayMode';
import type { SectionOutlineState } from '../../lib/sectionOutline';
import {
  SavedViewsSection,
  type SavedViewsSectionProps
} from '../SavedViewsSection';
import {
  SectionToolbox,
  sectionCutKey,
  sectionShownRange,
  sectionSliderStep,
  snapSectionOffset
} from '../SectionToolbox';
import { DisplayModeIcon } from '../ViewerRailIcons';
import { CompactAnalysisSlotContext } from './compactSlots';

/**
 * The inspection pages of the touch workspace (U12 slice 7, and the floating
 * inspection palette): Section, Display and Views. View's tray opens them
 * over its row, and the palette opens Display and Section in any 3D mode;
 * both run the handlers View's bar and rail run on the regular stage.
 */

/** The section cut's controls, as View's bar and rail drive them. */
export interface CompactSectionControls {
  /** The cut on screen, or null with the section off. */
  current: SectionViewSettings | null;
  /** The model's extent across a plane, or null with nothing to cut. */
  rangeFor(section: SectionPlaneSelection): { min: number; max: number } | null;
  outline: SectionOutlineState;
  units: string;
  onToggle(): void;
  onPlane(plane: SectionPlaneId): void;
  onOffset(offset: number): void;
  onCommit(offset?: number): void;
  onFlip(): void;
  onExport(): void;
  /** Arms or cancels a pick of a face or plane to cut on. */
  onPick?(): void;
  /** A face pick is armed: the next tap on the model is the plane. */
  picking?: boolean;
  /** The cut's face, datum or sketch no longer resolves: the note. */
  sourceLost?: string | null;
}

/** The display settings View's Display menu changes. */
export interface CompactDisplayControls {
  settings: ViewerSettings;
  projection: ProjectionMode;
  onDisplayMode(mode: DisplayMode): void;
  onToggleXray(): void;
  onToggleProjection(): void;
  onToggleOrbitMode(): void;
  onToggleGrid(): void;
  onFit(): void;
}

/** The standard and saved views. */
export interface CompactViewsControls {
  onView(view: StandardView): void;
  saved?: SavedViewsSectionProps;
}

/** The order the regular View bar keeps its views in. */
const VIEWS: readonly StandardView[] = [
  'front',
  'back',
  'left',
  'right',
  'top',
  'bottom',
  'iso'
];

/** The M09 analyses, in the Display menu's order, with its icons. */
const ANALYSES: readonly {
  kind: SurfaceAnalysisKind;
  icon: typeof Triangle;
}[] = [
  { kind: 'draft', icon: Triangle },
  { kind: 'curvature', icon: Spline },
  { kind: 'zebra', icon: Rows3 },
  { kind: 'thickness', icon: Layers2 }
];

export function SectionPage({ section }: { section: CompactSectionControls }) {
  const { current } = section;
  // Off, the controls stay on the last cut, so its plane or the switch
  // brings it straight back (as on Build's rail).
  const lastCut = useRef<SectionViewSettings | null>(current);
  if (current) lastCut.current = current;
  const cut = current ?? lastCut.current ?? { plane: 'XZ' as const };
  const { plane } = cut;
  const modelRange = section.rangeFor(cut);
  if (!modelRange) {
    return (
      <p className="compact-page-note">
        Nothing to cut yet. Add or show a body first.
      </p>
    );
  }
  const shown = current ??
    lastCut.current ?? {
      plane,
      offset: (modelRange.min + modelRange.max) / 2
    };
  // The slider's span: out to a cut its lost source left outside the model.
  const range = sectionShownRange(
    modelRange,
    shown.offset,
    current !== null && Boolean(section.sourceLost)
  );
  // Five per cent of the model a tap: the slider's own step is two hundred
  // to the model, too fine for a thumb. A tap lands on the slider's grid,
  // the model's: a run-out span's coarser one rounded a tap on a thin model
  // back to where the cut was.
  const step = sectionSliderStep(modelRange);
  const nudgeStep = step * 10;
  const nudge = (direction: 1 | -1) => {
    if (!current) return;
    const next = snapSectionOffset(
      current.offset + direction * nudgeStep,
      range,
      step
    );
    if (next === current.offset) return;
    section.onOffset(next);
    section.onCommit(next);
  };
  return (
    <>
      <SectionToolbox
        inline
        key={sectionCutKey(shown)}
        section={shown}
        range={modelRange}
        active={current !== null}
        outline={section.outline}
        units={section.units}
        onSwitch={section.onToggle}
        onPlane={section.onPlane}
        onOffset={section.onOffset}
        onCommit={section.onCommit}
        onFlip={section.onFlip}
        {...(section.onPick
          ? { onPick: section.onPick, picking: section.picking === true }
          : {})}
        sourceLost={section.sourceLost ?? null}
        onExport={section.onExport}
      />
      <div
        className="compact-stepper-row"
        role="group"
        aria-label="Move the cut"
      >
        <button
          type="button"
          className="compact-round-button"
          aria-label="Move the cut back"
          disabled={!current || current.offset <= range.min}
          onClick={() => nudge(-1)}
        >
          <Minus size={20} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="compact-round-button"
          aria-label="Move the cut forward"
          disabled={!current || current.offset >= range.max}
          onClick={() => nudge(1)}
        >
          <Plus size={20} aria-hidden="true" />
        </button>
      </div>
    </>
  );
}

/**
 * A row that switches something on or off, with the switch to say which, or
 * runs it once. Each on row a bar of solid accent, a page with the grid and
 * the edges on read as mostly selected.
 */
function OptionRow({
  label,
  icon,
  on,
  onPress
}: {
  label: string;
  icon: ReactNode;
  on?: boolean;
  onPress(): void;
}) {
  return (
    <li>
      <button
        type="button"
        className="compact-menu-row"
        aria-label={label}
        {...(on === undefined ? {} : { role: 'switch', 'aria-checked': on })}
        onClick={onPress}
      >
        <span className="compact-menu-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="compact-menu-label" aria-hidden="true">
          {label}
        </span>
        {on === undefined ? null : (
          <span className="oz-switch" aria-hidden="true" />
        )}
      </button>
    </li>
  );
}

export function DisplayPage({ display }: { display: CompactDisplayControls }) {
  const analysisKind = useAnalysisRuntime((s) => s.request?.kind ?? null);
  const analysisSlot = useContext(CompactAnalysisSlotContext);
  const { settings } = display;
  return (
    <>
      <div
        className="compact-choice-grid is-styles"
        role="group"
        aria-label="Display mode"
      >
        {DISPLAY_MODE_ORDER.map((mode) => (
          <button
            key={mode}
            type="button"
            className="compact-choice"
            aria-pressed={settings.displayMode === mode}
            onClick={() => display.onDisplayMode(mode)}
          >
            <DisplayModeIcon mode={mode} size={20} />
            <span>{DISPLAY_MODE_LABELS[mode]}</span>
          </button>
        ))}
      </div>
      <ul className="compact-menu" aria-label="View options">
        <OptionRow
          label="X-ray"
          icon={<ScanEye size={18} />}
          on={settings.xray === true}
          onPress={display.onToggleXray}
        />
        <OptionRow
          label="Grid"
          icon={<Grid3x3 size={18} />}
          on={settings.showGrid}
          onPress={display.onToggleGrid}
        />
        <OptionRow
          label="Orthographic"
          icon={<Camera size={18} />}
          on={display.projection === 'orthographic'}
          onPress={display.onToggleProjection}
        />
        <OptionRow
          label="Turntable orbit"
          icon={<Orbit size={18} />}
          on={(settings.orbitMode ?? 'free') === 'turntable'}
          onPress={display.onToggleOrbitMode}
        />
      </ul>
      <ul className="compact-menu" aria-label="Analysis">
        {ANALYSES.map(({ kind, icon: Icon }) => (
          <OptionRow
            key={kind}
            label={`${ANALYSIS_LABELS[kind]} analysis`}
            icon={<Icon size={18} />}
            on={analysisKind === kind}
            onPress={() => analysisRuntime.toggle(kind)}
          />
        ))}
      </ul>
      {/* The analysis switched on draws its panel here (ViewerShell). */}
      <div ref={analysisSlot?.setHost} className="compact-analysis-host" />
      {/* Something to do, apart from what stays on or off. The stage's own
          Fit steps aside for a pick's chip. */}
      <ul className="compact-menu" aria-label="View">
        <OptionRow
          label="Fit view"
          icon={<Maximize2 size={18} />}
          onPress={display.onFit}
        />
      </ul>
    </>
  );
}

export function ViewsPage({
  views,
  onChosen
}: {
  views: CompactViewsControls;
  onChosen(): void;
}) {
  return (
    <>
      <div
        className="compact-choice-grid"
        role="group"
        aria-label="Standard views"
      >
        {VIEWS.map((view) => (
          <button
            key={view}
            type="button"
            className={`compact-choice${view === 'iso' ? ' is-wide' : ''}`}
            aria-label={`${VIEW_LABELS[view]} view`}
            onClick={() => {
              views.onView(view);
              onChosen();
            }}
          >
            <span aria-hidden="true">{VIEW_LABELS[view]}</span>
          </button>
        ))}
      </div>
      {views.saved ? (
        <div className="compact-saved-views">
          <SavedViewsSection
            {...views.saved}
            onApply={(view) => {
              views.saved!.onApply(view);
              onChosen();
            }}
          />
        </div>
      ) : null}
    </>
  );
}
