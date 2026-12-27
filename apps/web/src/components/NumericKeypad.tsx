import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type ReactNode
} from 'react';
import {
  Check,
  ChevronDown,
  Delete,
  Ellipsis,
  LoaderCircle
} from 'lucide-react';
import { createPortal } from 'react-dom';
import type { UnitSystem } from '@openzcad/shared';
import { EXPRESSION_FIELD_PROPS } from '../lib/typedNumber';
import {
  appendKeypadKey,
  convertDimensionInput,
  dimensionModeForInput,
  editControlState,
  evaluateKeypadInput,
  keypadClampPosition,
  keypadDockedPosition,
  keypadInPlacePosition,
  keypadKeptPosition,
  NONZERO_DISTANCE,
  radialSizeError,
  type DimensionMode,
  type EditControlState,
  type KeypadEvaluation,
  type KeypadExclusion,
  type KeypadPlacement,
  type KeypadUnit,
  type PreviewVerdict
} from '../lib/keypad';
import { unitLabel } from '../lib/measurements';
import { watchKeyboardInset } from '../lib/keyboardInset';
import { MODEL_PANEL_OBSTACLES } from '../lib/selectionCalloutView';
import { foldCommandOptions } from '../lib/inPlace/optionsFold';
import { formatNumber } from '../lib/model';
import {
  fieldNumberText,
  isPlainLengthNumber,
  shownLengthText,
  storedNumberText,
  useDisplayUnits
} from '../lib/displayUnits';
import { convertLength } from '@openzcad/shared';
import {
  keypadReturnTarget,
  returnKeypadFocus
} from '../lib/keypadReturnFocus';
import { spokenValueName } from '../lib/inPlace/chipNames';
import type { SelectionCalloutOperation } from '../lib/selectionCallout';
import { useMediaQuery } from '../hooks/useMediaQuery';
import {
  COMPACT_OVERLAY_HOST_PENDING,
  KEYPAD_HANDOFF_ATTRIBUTE,
  useCompactOverlayHost
} from './compact/compactSlots';
import { EditRefusal } from './EditRefusal';
import { useParameterDefinition } from './forms/parameterDefinition';
import {
  undefinedParameterName,
  useDefineParameterPrompt
} from './forms/defineParameterPrompt';

export interface KeypadRequest {
  /** U09: which in-place command value a `command` entry edits. */
  commandValueId?: string;
  /** Which commit path the value feeds (routing is the opener's concern). */
  kind:
    | 'offset'
    | 'edge'
    | 'radius'
    | 'sketch-dimension'
    | 'sketch-edit'
    | 'sketch-fillet'
    /** U09: an in-place command's handle value. */
    | 'command'
    /** U09: a value of the in-place Extrude (`commandValueId` names it). */
    | 'extrude'
    /** U12: an exposed parameter's value, from the compact Tweak sheet. */
    | 'parameter';
  /** Short label over the value field ('Offset', 'Radius', 'Height'). */
  label: string;
  /** Prefill; may be a typed digit captured mid-gesture. */
  initial: string;
  /** Captured first keys continue at the caret; measured prefills select all. */
  selectInitial?: boolean;
  /**
   * I03: an unselected prefill that is a document-unit value rather than
   * typed keys (a refusal's proved size), so it is shown converted into the
   * display unit like a selected one.
   */
  initialIsStored?: boolean;
  /** A count is a plain whole number: no unit chips, no conversion. */
  unitKind: 'length' | 'angle' | 'count';
  /**
   * What a plain number typed here is in, for a value that takes no unit
   * chips: an untyped parameter that is only ever used as a length.
   */
  unitNote?: string;
  /** Zero is no size here (an Extrude's distance): refused as it is typed. */
  nonZero?: boolean;
  /** Radial display/entry notation; committed values are always radii. */
  dimensionMode?: DimensionMode;
  /** Total extent whose entered value normalizes to a signed offset. */
  totalBaseline?: number;
  /** Signed offset before a measured Total was rounded for its prefill. */
  initialOffset?: number;
  /** -1 when the handle's drag subtracts from that total; default +1. */
  totalSense?: 1 | -1;
  /**
   * Original absolute measurement, used to restore exact-entry cancellation.
   */
  baseline?: number;
  /** The expression the value held when entry opened, restored on cancel. */
  baselineRaw?: string;
  /** Client-space anchor for a click-placed editor without a live 3D rig. */
  fixedClientAnchor?: { x: number; y: number };
  /**
   * Where the control stood when Tab stepped here from another value, in
   * client pixels (its top-left corner) with the side it had settled on:
   * the field stays put while its label and value change, rather than
   * jumping from chip to chip under the typing.
   */
  heldAt?: KeypadHold;
}

/** A control's place on the page, handed from one value's entry to the next. */
export interface KeypadHold {
  x: number;
  y: number;
  side: KeypadPlacement['side'] | 'sheet';
  /** The value whose chip it stands over, however many Tabs ago. */
  valueId?: string;
}

/** What Tab leaves behind: the entry to commit, or null to leave the value as it was. */
export type KeypadStepEntry = { value: number; raw: string } | null;

interface NumericKeypadProps {
  request: KeypadRequest;
  units: UnitSystem;
  scope: Record<string, number>;
  /**
   * Imperative anchor sink: the viewport pushes the anchor's screen position
   * (host-relative CSS pixels) every frame; null hides while off-screen. The
   * keypad positions itself without React re-renders.
   */
  anchorRef: MutableRefObject<
    ((point: { x: number; y: number } | null) => void) | null
  >;
  /**
   * Live preview as the value changes; only called with valid values.
   * `raw` is the entry as it would be stored, when it is an expression.
   */
  onPreview(value: number, raw?: string): void;
  /**
   * Why the entry as it stands does not evaluate, or null once it does:
   * a host whose own Done stands beside the keypad holds it meanwhile.
   */
  onEntryError?(error: string | null): void;
  /** Reveals an accepted Extrude hidden behind the section plane. */
  onShowFullModel?(): void;
  /**
   * The stage's section note (SectionHidesEditNotice), drawn in the phone
   * sheet: the sheet covers the guidance row that otherwise carries it, and
   * with the digits and the system keyboard up nothing above the sheet may
   * be on screen at all.
   */
  sectionNote?: ReactNode;
  /**
   * Commit: evaluated value in document units, plus the raw text. `stored`
   * says the value is a stored size committed untouched (a converted or
   * stored prefill, or a refusal's Try), not one read from typed text.
   */
  onCommit(value: number, raw: string, stored?: true): void;
  /** Exact preview refused the current value; entry stays editable. */
  commitDisabled?: boolean;
  commitDisabledReason?: string | null;
  /**
   * The value was refused, not merely being checked: the keypad takes the
   * error colour the notice lane uses. A check in flight stays neutral —
   * it used to wear the same warning amber as a refusal.
   */
  commitRefused?: boolean;
  /**
   * The value is being checked by the exact kernel: the control reads
   * "Checking…" in words and Apply waits, so only a checked value commits.
   */
  checking?: boolean;
  /**
   * The refused operation, when the refusal is one the control can explain:
   * its line, remedies and "Why?" sit under the value. Without it a refusal
   * shows `commitDisabledReason` as plain text.
   */
  refusal?: {
    operation: SelectionCalloutOperation;
    onPickAnother?(): void;
    pickAnotherLabel?: string;
  } | null;
  /**
   * The exact kernel's latest verdict on a previewed value, for a host that
   * checks values as they are typed (an edge, a face offset, a radius).
   * With it the control is Ready only once the value it shows has built.
   * Undefined for a host that does not check (a sketch dimension).
   */
  verdict?: PreviewVerdict | null;
  onDimensionModeChange?(mode: DimensionMode): void;
  /**
   * What the control says, for the key hints read in the guidance row; null
   * once it closes.
   */
  onUiStateChange?(ui: KeypadUiState | null): void;
  /**
   * Tab (1) or Shift+Tab (-1) pressed in the value field of a command with
   * more values to type: the host commits `entry` (null when the field was
   * left as it opened, or emptied) and opens the next value at `at`. Without
   * it Tab moves focus as it does anywhere.
   */
  onStep?(direction: 1 | -1, entry: KeypadStepEntry, at: KeypadHold): void;
  onCancel(): void;
}

/** The control's state, as the guidance row's key hints read it. */
export interface KeypadUiState {
  state: EditControlState;
  /** An explanation (Why?, the unit help) is open: Esc closes it first. */
  explaining: boolean;
}

/** Phone widths: the control is a sheet above the on-screen keyboard. */
const PHONE_QUERY = '(max-width: 560px)';

const METRIC_UNITS: KeypadUnit[] = ['mm', 'cm', 'm'];

/**
 * The kind of pointer that last pressed anything on the page. A hybrid
 * device (a touch laptop, a tablet with a trackpad) reports a fine primary
 * pointer either way, so the press that opened the control is the better
 * witness of whether a keyboard is at hand.
 */
let lastPointerType: string | null = null;
if (typeof window !== 'undefined') {
  window.addEventListener(
    'pointerdown',
    (event) => {
      lastPointerType = event.pointerType || null;
    },
    { capture: true, passive: true }
  );
}

/**
 * Whether the digit grid opens expanded. A mouse-and-keyboard user types
 * into the field, so with a fine pointer the grid (most of the control, over
 * the model being edited) waits behind its overflow action; a touch opening
 * has no keyboard to type with and opens it. Without `matchMedia` (a test
 * DOM) it opens, as it always did.
 */
function keypadGridOpensExpanded(): boolean {
  if (lastPointerType === 'touch' || lastPointerType === 'pen') return true;
  if (lastPointerType === 'mouse') return false;
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function')
    return true;
  return !window.matchMedia('(pointer: fine)').matches;
}

/** Forgets the last pointer, for tests that switch devices. */
export function resetKeypadPointerForTests(): void {
  lastPointerType = null;
}

/**
 * The chips a length entry offers: the metric three, plus the document's own
 * unit when it is not already one of them.
 *
 * An inch document used to get the metric three and open on `mm`, while the
 * field beside them was prefilled in inches — so committing the prefilled
 * value without editing divided it by 25.4.
 */
function lengthUnitsFor(units: UnitSystem, shown: UnitSystem): KeypadUnit[] {
  const chips = [...METRIC_UNITS];
  for (const unit of [units, shown])
    if (!chips.includes(unit)) chips.push(unit);
  return chips;
}

/** Chips read as a drawing would label them, not as the enum spells them. */
const UNIT_LABELS: Partial<Record<KeypadUnit, string>> = { inch: 'in' };
const PAD_KEYS = [
  ['7', '8', '9', '/'],
  ['4', '5', '6', '*'],
  ['1', '2', '3', '-'],
  ['±', '0', '.', '+']
];

/**
 * Arrow keys move through a radio group's chips and pick the one they land
 * on, as a native radio group does. Only the checked chip is a Tab stop, so
 * Tab crosses each group once instead of stopping on every unit.
 */
function onRadioGroupKeyDown(event: KeyboardEvent<HTMLElement>) {
  const step =
    event.key === 'ArrowRight' || event.key === 'ArrowDown'
      ? 1
      : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
        ? -1
        : 0;
  if (step === 0) {
    return;
  }
  const radios = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      '[role="radio"]:not(:disabled)'
    )
  ];
  const index = radios.findIndex((radio) => radio === event.target);
  if (index < 0) {
    return;
  }
  event.preventDefault();
  const next = radios[(index + step + radios.length) % radios.length]!;
  next.click();
  // After the click: a mode switch hands focus to the value field.
  next.focus();
}

/**
 * Panels floating over the viewport, in host-relative pixels.
 *
 * Read from the DOM rather than passed down: these are siblings laid out by
 * CSS, so their live width — resized, collapsed, or absent — is the only
 * honest source, and it is one measurement taken once per opening.
 */
function dockedPanelBands(host: HTMLElement): KeypadExclusion[] {
  const area = host.closest('.viewer-area');
  if (!area) {
    return [];
  }
  const hostRect = host.getBoundingClientRect();
  // The column on the left, the command card, the inspector and every model
  // panel drawn on the right (each docked column, the unpinned panel, the
  // phone lane), the view and relation rails beside them, and any
  // direct-mode strip; the keypad keeps clear of all of them.
  return [
    ...area.querySelectorAll(
      `.command-float, .inspector-float, ${MODEL_PANEL_OBSTACLES}, .palette-float, .workspace-column-float, .instrument-rail`
    )
  ].flatMap((panel) => {
    const rect = panel.getBoundingClientRect();
    return rect.width > 0
      ? [{ x: rect.left - hostRect.left, width: rect.width }]
      : [];
  });
}

/**
 * The painted box of the value chip the entry was opened from, host-relative,
 * or null when it is not drawn (off screen, not yet laid out).
 *
 * The control takes the chip's place: the value it shows becomes the field
 * that edits it, beside the operation tag, rather than a second card
 * repeating it nearby.
 */
function valueChipBox(
  host: HTMLElement,
  commandValueId: string | undefined
): { left: number; top: number; right: number; bottom: number } | null {
  const chip = valueChipOf(host, commandValueId);
  const rect = chip?.getBoundingClientRect();
  if (!chip || !rect || rect.width <= 0 || rect.height <= 0) return null;
  if (getComputedStyle(chip).visibility === 'hidden') return null;
  const hostRect = host.getBoundingClientRect();
  return {
    left: rect.left - hostRect.left,
    top: rect.top - hostRect.top,
    right: rect.right - hostRect.left,
    bottom: rect.bottom - hostRect.top
  };
}

/** The chip an entry stands in for: its own value's, or the handle's. */
function valueChipOf(
  host: HTMLElement,
  commandValueId: string | undefined
): HTMLElement | null {
  return (
    (commandValueId
      ? host.querySelector<HTMLElement>(
          `[data-testid="command-handle-${commandValueId}"]`
        )
      : null) ??
    host.querySelector<HTMLElement>(
      '[data-testid="direct-manipulation-value"]'
    ) ??
    host.querySelector<HTMLElement>('.handle-value-chip')
  );
}

/** The operation tag the viewport draws beside a handle's value chip. */
const OPERATION_TAG_SELECTOR = '[data-testid="direct-manipulation-mode"]';

/**
 * The operation the handle's tag switches (Fillet/Chamfer on an edge,
 * Total/Offset on a face), or null when the tag only names the value (a
 * radius line's Diameter/Radius) or there is none. The viewport marks a
 * switch with a trailing ▾.
 */
export function operationTagLabel(tag: Element | null): string | null {
  const text = tag?.textContent?.trim() ?? '';
  if (!text.endsWith('▾')) return null;
  const label = text.slice(0, -1).trim();
  return label === '' ? null : label;
}

/**
 * The stage element the control belongs to: where its marker stands when the
 * compact workspace draws the control elsewhere, else the control's parent.
 */
function stageHostOf(
  mark: HTMLElement | null,
  root: HTMLElement | null
): HTMLElement | null {
  return mark?.parentElement ?? root?.parentElement ?? null;
}

/** Placements that leave the pick, and its operation tag, behind. */
function detachedPlacement(side: string | null): boolean {
  return side === 'sheet' || side === 'docked';
}

/**
 * How far down the host the keypad may reach: to the top of the bottom lane
 * (the guidance row and the search bar, where a command's Done stands),
 * which is drawn over the stage and would take the keypad's own clicks.
 */
export function keypadFloor(host: HTMLElement): number {
  const hostTop = host.getBoundingClientRect().top;
  let floor = host.clientHeight;
  const lane = host
    .closest('.viewer-area')
    ?.querySelector<HTMLElement>('.command-bar-lane');
  if (lane) {
    const top = lane.getBoundingClientRect().top - hostTop;
    if (top > 0) floor = Math.min(floor, top);
  }
  // A software keyboard shrinks the visual viewport and leaves the layout
  // viewport (and so the host) as it was. A pinch-zoomed view is the
  // reader's own framing, not an obstruction, so only an unscaled one counts.
  const visual = host.ownerDocument.defaultView?.visualViewport;
  if (visual && Math.abs(visual.scale - 1) < 0.01) {
    const visibleBottom = visual.offsetTop + visual.height - hostTop;
    if (visibleBottom > 0) floor = Math.min(floor, visibleBottom);
  }
  return floor;
}

/**
 * How far up the host the keypad may stand: under the top bar, whose
 * islands (the project's name, the modes, File and Settings) are drawn over
 * the stage's top edge. An iPad on its side with the keyboard up has a
 * stage about 390 px tall, and the keypad clamped into it rose under the
 * bar: the name covered its field and the mode switch its Apply.
 */
export function keypadCeiling(host: HTMLElement): number {
  // The bar is the workspace's sibling in the app shell.
  const bar = host
    .closest('.app-shell')
    ?.querySelector<HTMLElement>(':scope > .topbar');
  if (!bar) return 0;
  const bottom =
    bar.getBoundingClientRect().bottom - host.getBoundingClientRect().top;
  return bottom > 0 ? Math.ceil(bottom) : 0;
}

/**
 * Floating exact-value entry anchored at the point of action — the keyboard
 * companion of every drag handle. One instance serves offsets, radii,
 * extrude heights, and sketch dimensions.
 */
/** A signed move to the hundredth, as the offset chip writes it: "+5", "−19.01". */
function signedHundredths(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  if (rounded === 0) return '0';
  return `${rounded > 0 ? '+' : '−'}${formatNumber(Math.abs(rounded))}`;
}

/** The signed drag value a typed total stands for. */
function offsetFromTotal(
  total: number,
  request: Pick<KeypadRequest, 'totalBaseline' | 'totalSense'>
): number {
  return (total - (request.totalBaseline ?? 0)) * (request.totalSense ?? 1);
}

/**
 * A stable key per overlay host, so a control drawn into a different host is
 * a new control whose placement and focus effects run against its new nodes.
 */
const overlayHostKeys = new WeakMap<HTMLElement, number>();
let nextOverlayHostKey = 1;
function overlayHostKey(host: HTMLElement | null): string {
  if (!host) return 'stage';
  let key = overlayHostKeys.get(host);
  if (key === undefined) {
    key = nextOverlayHostKey++;
    overlayHostKeys.set(host, key);
  }
  return `overlay-${key}`;
}

export function NumericKeypad(props: NumericKeypadProps) {
  // Read on the first render, before the field takes focus: an entry that
  // waits below for the compact host still hands focus back to its opener.
  const [returnTarget] = useState(keypadReturnTarget);
  // The compact workspace (U12) draws the control outside the stage. Its
  // host arrives a render after the compact frame mounts (the chrome loads
  // lazily), so the control waits for it rather than mounting on the stage
  // and moving: a moved control kept effects bound to its old nodes and
  // stayed hidden. Keyed on its host, a control whose host changes is drawn
  // afresh.
  const overlayHost = useCompactOverlayHost();
  if (overlayHost === COMPACT_OVERLAY_HOST_PENDING) return null;
  return (
    <NumericKeypadControl
      key={overlayHostKey(overlayHost)}
      {...props}
      overlayHost={overlayHost}
      returnTarget={returnTarget}
    />
  );
}

function NumericKeypadControl({
  overlayHost,
  returnTarget,
  request,
  units,
  scope,
  anchorRef,
  onPreview,
  onEntryError,
  onShowFullModel,
  sectionNote,
  onCommit,
  commitDisabled = false,
  commitDisabledReason,
  commitRefused = false,
  checking = false,
  verdict,
  refusal = null,
  onDimensionModeChange,
  onUiStateChange,
  onStep,
  onCancel
}: NumericKeypadProps & {
  overlayHost: HTMLElement | null;
  returnTarget: HTMLElement | null;
}) {
  // I03: a length opens in the document's display unit. Every prefill in
  // App.tsx is a value in document units, so a selected plain-number prefill
  // is shown converted; one that is not plain (an expression, or Ø/R
  // notation, whose number the chip would rescale) opens on the document's
  // own unit, as every length did before display units. A prefill that is
  // not selected is what was typed to open the pad, so it is already in
  // the display unit, unless the host says it is a stored value.
  const shown = useDisplayUnits(units);
  const selectedPrefill =
    request.selectInitial !== false || request.initialIsStored === true;
  const convertsPrefill =
    request.unitKind === 'length' &&
    shown !== units &&
    selectedPrefill &&
    isPlainLengthNumber(request.initial);
  // #2304: a selected stored length shown in its own unit drops the float
  // noise of an earlier conversion (`1.5 in` reopens as 38.1, not
  // 38.099999999999994). Untouched, it still commits the stored text; once
  // the field is edited, even back to the same text, it commits as typed.
  const cleansPrefill =
    request.unitKind === 'length' &&
    shown === units &&
    selectedPrefill &&
    storedNumberText(request.initial) !== request.initial;
  const cleanedPrefillKept = useRef(true);
  // Renders once an edit leaves the same text, so Enter reads it as typed.
  const [, setCleanedPrefillEdited] = useState(false);
  const prefill = convertsPrefill
    ? shownLengthText(request.initial, units, shown)
    : cleansPrefill
      ? storedNumberText(request.initial)
      : request.initial;
  const initialEntryUnit: KeypadUnit =
    request.unitKind === 'length'
      ? shown !== units &&
        selectedPrefill &&
        request.initial.trim() !== '' &&
        !convertsPrefill
        ? units
        : shown
      : request.unitKind === 'count'
        ? 'count'
        : 'deg';
  const [value, setValue] = useState(prefill);
  const [dimensionMode, setDimensionMode] = useState(request.dimensionMode);
  const [entryUnit, setEntryUnit] = useState<KeypadUnit>(initialEntryUnit);
  /**
   * The proved size a refusal's Try put in: the text it showed, in the
   * entry unit it was written for, and the stored size itself.
   */
  const tried = useRef<{
    raw: string;
    unit: KeypadUnit;
    stored: number;
  } | null>(null);
  /** Whether the entry is the untouched text a Try put in. */
  const triedEntry = (raw: string, unit: KeypadUnit) =>
    tried.current !== null &&
    raw === tried.current.raw &&
    unit === tried.current.unit;
  /** Whether the entry is a stored size, untouched: a prefill or a Try. */
  const storedEntry = (raw: string, unit: KeypadUnit) =>
    triedEntry(raw, unit) ||
    (raw === prefill &&
      unit === initialEntryUnit &&
      (convertsPrefill || request.initialIsStored === true));
  /**
   * The entry as the document reads it. An untouched converted prefill is
   * the stored value itself, not its rounded display: Enter on it commits
   * exactly what was there. So is an untouched Try: the size that was
   * proved, never its display text read back (12.699 mm shown in inches
   * read back as 12.698999999993399 mm).
   */
  const evaluateEntry = (
    raw: string,
    unit: KeypadUnit,
    mode: typeof dimensionMode
  ): KeypadEvaluation => {
    const result = triedEntry(raw, unit)
      ? evaluateKeypadInput(
          String(tried.current!.stored),
          request.unitKind === 'length' ? units : unit,
          units,
          scope,
          mode
        )
      : (convertsPrefill || (cleansPrefill && cleanedPrefillKept.current)) &&
          raw === prefill &&
          unit === initialEntryUnit
        ? evaluateKeypadInput(request.initial, units, units, scope, mode)
        : evaluateKeypadInput(raw, unit, units, scope, mode);
    // A Diameter or Radius of zero or less is no size: refused at the
    // field, never previewed, and never handed to the commit.
    const sizeError =
      request.dimensionMode && mode && result.ok && result.value !== undefined
        ? radialSizeError(result.value, mode, unitLabel('length', shown))
        : request.nonZero && result.ok && result.value === 0
          ? NONZERO_DISTANCE
          : null;
    return sizeError
      ? {
          ok: false,
          isExpression: result.isExpression,
          error: sizeError,
          refused: true
        }
      : result;
  };
  const label = dimensionMode
    ? dimensionMode === 'diameter'
      ? 'Diameter'
      : 'Radius'
    : request.label;
  const [gridOpen, setGridOpen] = useState(keypadGridOpensExpanded);
  // The unit's help: pinned open by a press, shown while it has focus or
  // the pointer, so a keyboard user reads it by tabbing to the unit.
  const [helpPinned, setHelpPinned] = useState(false);
  const [helpHover, setHelpHover] = useState(false);
  const [explaining, setExplaining] = useState(false);
  // The value last handed to the live preview: only its verdict counts.
  const [previewed, setPreviewed] = useState<number | null>(null);
  // Where the control settled: a phone sheet or a dock at the stage's foot
  // stands away from the pick, so the operation tag comes along with it.
  const [placement, setPlacement] = useState<string | null>(null);
  // What the handle's operation tag switches, mirrored for those placements.
  const [operation, setOperation] = useState<string | null>(null);
  const reasonId = useId();
  const gridId = useId();
  const helpId = useId();
  const stateId = useId();
  const meaningId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const rowRef = useRef<HTMLDivElement | null>(null);
  // The compact workspace (U12) draws the control outside the stage, which
  // is inert while its sheet stands at full, and always as the phone's
  // sheet. A marker stays where it would have stood, so the pick's
  // operation tag and the command bar are still found from the stage.
  const stageMarkRef = useRef<HTMLSpanElement | null>(null);
  const asSheetRef = useRef(overlayHost !== null);
  asSheetRef.current = overlayHost !== null;
  const inputRef = useRef<HTMLInputElement | null>(null);
  // The pad is the touch keyboard: the field keeps focus (Enter, Escape and
  // a hardware keyboard still land on it) without raising the system
  // keyboard over the keys. A deliberate touch on the field itself asks for
  // the system keyboard, which parameter names need.
  const coarsePointer = useMediaQuery('(pointer: coarse)');
  const [systemKeyboard, setSystemKeyboard] = useState(false);
  const raiseSystemKeyboard = useRef(false);
  // A running command's entry (opened by typing, a click or Tab) has no
  // opener to go back to: its bar takes the focus, where Enter is Done.
  const returnsToCommandBar =
    request.kind === 'command' || request.kind === 'sketch-fillet';
  useEffect(() => {
    const stage = stageHostOf(stageMarkRef.current, rootRef.current);
    const area = stage?.closest('.viewer-area') ?? null;
    const shell = stage?.closest('.app-shell') ?? null;
    return () =>
      returnKeypadFocus(
        returnTarget,
        returnsToCommandBar
          ? () =>
              area?.querySelector<HTMLElement>('.in-place-command') ??
              shell?.querySelector<HTMLElement>(
                '.compact-command-row .in-place-command'
              ) ??
              null
          : undefined
      );
  }, [returnTarget, returnsToCommandBar]);
  // A value typed from its chip in the model takes over from the command's
  // open Options, as one pressed inside them does: the sheet stood over the
  // field, with only its tick in sight.
  useLayoutEffect(() => {
    foldCommandOptions(document, KEYPAD_HANDOFF_ATTRIBUTE);
  }, []);
  const selectInitial = useRef(request.selectInitial ?? true);
  const initialPreviewed = useRef(false);
  const untouchedPrefill = useRef(request.selectInitial !== false);
  const evaluation = evaluateEntry(value, entryUnit, dimensionMode);
  const unchangedTotal = (raw: string, unit: KeypadUnit) =>
    request.kind === 'offset' &&
    request.totalBaseline !== undefined &&
    request.initialOffset !== undefined &&
    untouchedPrefill.current &&
    raw === prefill &&
    unit === initialEntryUnit;
  const normalize = (evaluated: number, raw: string, unit: KeypadUnit) =>
    unchangedTotal(raw, unit)
      ? request.initialOffset!
      : offsetFromTotal(evaluated, request);
  const normalizedValue =
    evaluation.value === undefined
      ? undefined
      : normalize(evaluation.value, value, entryUnit);
  const offsetExpression = (raw: string) =>
    request.totalBaseline === undefined
      ? raw
      : (request.totalSense ?? 1) === 1
        ? `(${raw}) - ${request.totalBaseline}`
        : `${request.totalBaseline} - (${raw})`;
  const normalizedRaw =
    evaluation.normalizedRaw === undefined
      ? undefined
      : evaluation.isExpression
        ? offsetExpression(evaluation.normalizedRaw)
        : request.totalBaseline === undefined
          ? evaluation.normalizedRaw
          : String(normalizedValue);

  /** Hands a value to the live preview and waits for its verdict. */
  const preview = (next: number, raw?: string) => {
    setPreviewed(next);
    if (raw !== undefined) onPreview(next, raw);
    else onPreview(next);
  };

  // Imperative anchoring: the viewport's render loop pushes screen points.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) {
      return;
    }
    // Placed once at the first anchor push, then frozen: a control that
    // chases the live preview moves out from under the pointer mid-entry.
    // Losing the anchor (orbited off screen) docks it once, and it stays.
    let positioned = false;
    let docked = false;
    // Drawn as the phone's sheet; left again when the window widens. Whether
    // it is a sheet is the window's width alone: a place handed on by Tab
    // from a value that was in the sheet is no place in the stage, so it is
    // never replayed (the width would then keep the sheet's look while the
    // command bar went back to the foot).
    let sheet = false;
    const heldAt = request.heldAt;
    const held =
      heldAt && heldAt.side !== 'sheet'
        ? { x: heldAt.x, y: heldAt.y, side: heldAt.side }
        : null;
    let lastAnchor: { x: number; y: number } | null = null;
    const phone = () =>
      asSheetRef.current ||
      (typeof window.matchMedia === 'function' &&
        window.matchMedia(PHONE_QUERY).matches);
    // On the regular stage the phone sheet covers the stage's foot, where a
    // running command's bar says why a value was refused; the bar stands
    // above it by the height published here (quiet-stage.css). The compact
    // workspace draws the control in its own sheet and needs none.
    let sheetArea: HTMLElement | null = null;
    const publishSheetHeight = () => {
      if (asSheetRef.current) return;
      const area = root.closest<HTMLElement>('.viewer-area');
      if (!area) return;
      sheetArea = area;
      const covered =
        area.getBoundingClientRect().bottom - root.getBoundingClientRect().top;
      area.style.setProperty(
        '--keypad-sheet-h',
        `${Math.max(0, Math.ceil(covered))}px`
      );
    };
    // The stage's size when the control was last placed: a later resize of
    // the control alone (or of the bar under it, whose guidance shortens
    // once a value is typed) keeps it there (keypadKeptPosition); a resized
    // stage (a turn, the keyboard coming up) places it afresh.
    let placedFor: { width: number; height: number } | null = null;
    let placed: KeypadPlacement | null = null;
    const hostSize = (host: HTMLElement) => {
      const visual = host.ownerDocument.defaultView?.visualViewport;
      return {
        width: host.clientWidth,
        height: Math.min(host.clientHeight, visual?.height ?? Infinity)
      };
    };
    let covered: HTMLElement | null = null;
    const coverChip = (chip: HTMLElement | null) => {
      if (covered === chip) return;
      if (covered) delete covered.dataset.editing;
      if (chip) chip.dataset.editing = '';
      covered = chip;
    };
    // The field is the chip while it stands in its place: the chip under it,
    // moved on by the live preview, showed a letter beside the field. Stepped
    // here by Tab, it still stands over the first value's chip, and its own
    // value's shows what is typed where that value is.
    const standsOver = held ? heldAt?.valueId : request.commandValueId;
    const coverChipUnder = () => {
      const host = root.parentElement;
      coverChip(
        host && placed?.side === 'over' && (!held || standsOver)
          ? valueChipOf(host, standsOver)
          : null
      );
    };
    const place = (placement: KeypadPlacement) => {
      sheetArea?.style.removeProperty('--keypad-sheet-h');
      const host = root.parentElement;
      // Never under the top bar's islands.
      const y = host ? Math.max(placement.y, keypadCeiling(host)) : placement.y;
      root.style.visibility = 'visible';
      root.style.left = `${placement.x}px`;
      root.style.top = `${y}px`;
      root.dataset.placement = placement.side;
      setPlacement(placement.side);
      placed = { ...placement, y };
      coverChipUnder();
      placedFor = host ? hostSize(host) : null;
    };
    const measure = (host: HTMLElement) => {
      root.style.maxHeight = `${Math.max(
        0,
        keypadFloor(host) - keypadCeiling(host) - 16
      )}px`;
      return {
        size: {
          width: root.offsetWidth || 232,
          height: root.offsetHeight || 40
        },
        viewport: { width: host.clientWidth, height: keypadFloor(host) },
        row: rowRef.current?.offsetHeight || root.offsetHeight || 40
      };
    };
    // Where a control placed in the stage stands when nothing has pushed
    // the pick's point: its fixed point, its chip, or the stage's middle.
    const stageAnchor = (host: HTMLElement) => {
      if (request.fixedClientAnchor) {
        const rect = host.getBoundingClientRect();
        return {
          x: request.fixedClientAnchor.x - rect.left,
          y: request.fixedClientAnchor.y - rect.top
        };
      }
      const chip = valueChipBox(host, request.commandValueId);
      return chip
        ? { x: chip.left, y: chip.top }
        : { x: host.clientWidth / 2, y: host.clientHeight / 2 };
    };
    const positionAt = (point: { x: number; y: number } | null) => {
      const host = root.parentElement;
      if (!host) return;
      if (phone()) {
        // A sheet above the on-screen keyboard; CSS lays it out.
        root.style.visibility = 'visible';
        root.style.removeProperty('left');
        root.style.removeProperty('top');
        root.style.removeProperty('max-height');
        root.dataset.placement = 'sheet';
        setPlacement('sheet');
        publishSheetHeight();
        sheet = true;
        positioned = true;
        return;
      }
      if (sheet) {
        // Wider than a phone now (a widened window, a turned tablet): the
        // control leaves the sheet and is placed in the stage afresh, by
        // the pick when it is known, and the bar goes back to the foot.
        sheet = false;
        sheetArea?.style.removeProperty('--keypad-sheet-h');
        positioned = false;
        docked = false;
        point ??= lastAnchor ?? stageAnchor(host);
      }
      if (held) {
        // Stepped here by Tab: it stands where the last value's did.
        if (positioned) return;
        const { size, viewport } = measure(host);
        const rect = host.getBoundingClientRect();
        const within = (value: number, room: number) =>
          Math.min(Math.max(value, 0), Math.max(0, room));
        const left = within(held.x - rect.left, viewport.width - size.width);
        const top = within(held.y - rect.top, viewport.height - size.height);
        place({ x: left, y: top, side: held.side });
        lastAnchor = { x: 0, y: 0 };
        positioned = true;
        return;
      }
      if (!point) {
        // The pick left the screen while the value was being edited. Once a
        // value is typed its live preview stands in the pick's place (a
        // filleted edge is gone from the model it previews), and docking
        // then moved Apply out from under the finger after the first key
        // (the iPad review): only an untouched entry docks.
        if (
          positioned &&
          !docked &&
          !request.fixedClientAnchor &&
          untouchedPrefill.current
        ) {
          const { size, viewport } = measure(host);
          place(keypadDockedPosition(size, viewport, dockedPanelBands(host)));
          docked = true;
        }
        return;
      }
      if (positioned) return;
      lastAnchor = point;
      const { size, viewport, row } = measure(host);
      const bands = dockedPanelBands(host);
      const chip = request.fixedClientAnchor
        ? null
        : valueChipBox(host, request.commandValueId);
      // A handle's value chip is stood in for (or docked from, when it is
      // off screen or under a panel); an editor with no chip to replace,
      // click-placed or not yet drawn, stands by its anchor point.
      place(
        docked
          ? keypadDockedPosition(size, viewport, bands)
          : chip
            ? keypadInPlacePosition(chip, size, viewport, bands, row)
            : keypadClampPosition(point, size, viewport, bands)
      );
      positioned = true;
    };
    anchorRef.current = positionAt;
    const host = root.parentElement;
    if (host && held) {
      positionAt(null);
    } else if (host && request.fixedClientAnchor) {
      const rect = host.getBoundingClientRect();
      positionAt({
        x: request.fixedClientAnchor.x - rect.left,
        y: request.fixedClientAnchor.y - rect.top
      });
    } else if (host) {
      const chip = valueChipBox(host, request.commandValueId);
      if (chip) {
        positionAt({ x: chip.left, y: chip.top });
      } else {
        // Focus cannot land in a hidden input while the rig's first frame is
        // pending: placed provisionally until the rig pushes its anchor.
        positionAt({ x: host.clientWidth / 2, y: host.clientHeight / 2 });
        positioned = false;
      }
    }
    // Preserve a stable position during typing, but re-clamp when the host
    // or the control changes size (rotation, a dock opening, a refusal line).
    const reposition = () => {
      if (!lastAnchor && !phone() && !sheet) return;
      const host = root.parentElement;
      if (host && positioned && placed && placedFor && !sheet && !phone()) {
        const now = hostSize(host);
        if (
          Math.abs(now.width - placedFor.width) <= 1 &&
          Math.abs(now.height - placedFor.height) <= 1
        ) {
          // Only the control changed size (a preview's line, the operation
          // switch, a refusal): it stays where it stands, on screen.
          const { size, viewport } = measure(host);
          place(
            keypadKeptPosition(placed, size, viewport, dockedPanelBands(host))
          );
          return;
        }
      }
      const wasPositioned = positioned;
      positioned = false;
      positionAt(lastAnchor);
      // A centered fallback remains provisional until the rig's first push.
      positioned = wasPositioned;
    };
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(reposition);
    if (root.parentElement) observer?.observe(root.parentElement);
    observer?.observe(root);
    // The bottom lane is the floor (keypadFloor), and a running command's
    // bar in it grows while the value is open: a refused value's sentence,
    // guidance that wraps. A control docked on the bar stayed where the bar
    // had ended, and the grown bar then stood over its row, Apply included
    // (#2271). Watching the lane keeps it above the bar as it grows.
    const lane = root.parentElement
      ?.closest('.viewer-area')
      ?.querySelector<HTMLElement>('.command-bar-lane');
    if (lane) observer?.observe(lane);
    // A value typed here can have the viewport draw another's chip anew, the
    // covered one's included.
    const redrawn = new MutationObserver(coverChipUnder);
    if (host) redrawn.observe(host, { childList: true, subtree: true });
    window.addEventListener('resize', reposition);
    // The phone sheet rides above the on-screen keyboard, which shrinks the
    // visual viewport rather than the layout one; a placed control keeps
    // above it too (keypadFloor reads the visual viewport).
    // The sheet's height is capped by the visible height, not the layout
    // viewport's (70dvh): with the system keyboard up a phone shows ~300 px,
    // and a sheet taller than that hid its value row and the section note
    // above the screen's top. Capped, the digits scroll under them instead.
    const publishVisibleHeight = () => {
      const visual = window.visualViewport;
      if (visual && Math.abs(visual.scale - 1) < 0.01) {
        root.style.setProperty(
          '--keypad-visible-h',
          `${Math.floor(visual.height)}px`
        );
      } else {
        root.style.removeProperty('--keypad-visible-h');
      }
    };
    publishVisibleHeight();
    const stopKeyboardInset = watchKeyboardInset(root, () => {
      publishVisibleHeight();
      reposition();
    });
    return () => {
      observer?.disconnect();
      redrawn.disconnect();
      window.removeEventListener('resize', reposition);
      stopKeyboardInset();
      coverChip(null);
      sheetArea?.style.removeProperty('--keypad-sheet-h');
      anchorRef.current = null;
    };
  }, [
    anchorRef,
    request.fixedClientAnchor,
    request.commandValueId,
    request.heldAt
  ]);

  // The operation tag (Fillet ▾, Total ▾) stays at the pick; a control that
  // stands away from it carries the same switch as its first segment. Only
  // an edge or a face offset has one, and the tag stays its one source: the
  // segment says what it says and presses it, so a switch here is the very
  // switch the tag makes, and it never applies the value.
  const switchable = request.kind === 'edge' || request.kind === 'offset';
  useLayoutEffect(() => {
    const host = stageHostOf(stageMarkRef.current, rootRef.current);
    const tag = switchable
      ? host?.querySelector<HTMLElement>(OPERATION_TAG_SELECTOR)
      : null;
    if (!tag) {
      setOperation(null);
      return;
    }
    const read = () => setOperation(operationTagLabel(tag));
    read();
    const observer =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver(read);
    observer?.observe(tag, {
      childList: true,
      characterData: true,
      subtree: true
    });
    return () => observer?.disconnect();
  }, [switchable]);
  const operationShown =
    operation !== null && detachedPlacement(placement) ? operation : null;
  const switchOperation = () => {
    stageHostOf(stageMarkRef.current, rootRef.current)
      ?.querySelector<HTMLElement>(OPERATION_TAG_SELECTOR)
      ?.click();
  };

  // A value opened to be replaced is selected, so the first key replaces
  // it. In the compact workspace's sheet on a touch screen that selection
  // is held here instead of in the field: a programmatic selection there
  // draws the system's drag handles around the value (WebKit on a phone),
  // which the pad's keys never use. The field marks it (`data-replace`) and
  // the caret waits at the end. The stage's keypad (the regular layout,
  // touch included) keeps the field's own selection.
  const [replacePending, setReplacePending] = useState(
    () => selectInitial.current && coarsePointer && overlayHost !== null
  );
  const replacePendingRef = useRef(replacePending);
  replacePendingRef.current = replacePending;
  const endReplace = () => {
    replacePendingRef.current = false;
    setReplacePending(false);
  };
  useLayoutEffect(() => {
    inputRef.current?.focus();
    const input = inputRef.current;
    if (selectInitial.current && !replacePendingRef.current) input?.select();
    else input?.setSelectionRange(input.value.length, input.value.length);
  }, []);

  useEffect(() => {
    if (selectInitial.current || initialPreviewed.current) return;
    initialPreviewed.current = true;
    if (evaluation.ok && normalizedValue !== undefined) {
      if (evaluation.isExpression && normalizedRaw !== undefined) {
        preview(normalizedValue, normalizedRaw);
      } else {
        preview(normalizedValue);
      }
    }
    // Once, for a captured first key; `preview` is recreated every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [evaluation.ok, evaluation.isExpression, normalizedValue, normalizedRaw]);

  // A new extrude's distance opens at zero, which nobody has entered yet: it
  // cannot be applied, and is not called a mistake until it is typed or tried.
  const [zeroTried, setZeroTried] = useState(false);
  const zeroWaiting =
    evaluation.error === NONZERO_DISTANCE && value === prefill && !zeroTried;
  const entryError =
    evaluation.ok || zeroWaiting ? null : (evaluation.error ?? 'invalid');
  // A name no parameter defines yet is offered for definition in place, as
  // an expression field offers it: "foo is not defined yet · Define foo =
  // [30]". It used to end at the bare "Unknown identifier" error.
  const definition = useParameterDefinition();
  const undefinedName = evaluation.ok
    ? null
    : undefinedParameterName(value, scope, definition, {
        documentUnits: units,
        dimension:
          request.unitKind === 'angle'
            ? 'angle'
            : request.unitKind === 'count'
              ? 'number'
              : 'length'
      });
  const DefinePrompt = useDefineParameterPrompt(
    definition !== null,
    undefinedName !== null
  );
  // The last value the entry evaluated to, offered as the new name's value.
  const [lastValue, setLastValue] = useState(
    evaluation.ok ? evaluation.displayValue : undefined
  );
  if (evaluation.ok && evaluation.displayValue !== lastValue) {
    setLastValue(evaluation.displayValue);
  }
  // The name the entry was missing as the scope last stood.
  const missingName = useRef<string | null>(null);
  useEffect(() => {
    onEntryError?.(entryError);
  }, [entryError, onEntryError]);
  // Closed, it leaves nothing pending.
  useEffect(() => () => onEntryError?.(null), [onEntryError]);

  // The field's selected run, which a key on the pad replaces. The field
  // opens with its value selected: a tap on 5 over a selected 45 is 5, not
  // 455 (the phone review).
  const fieldSelection = () => {
    const input = inputRef.current;
    if (replacePendingRef.current) return { start: 0, end: value.length };
    return input &&
      input.selectionStart !== null &&
      input.selectionEnd !== null &&
      input.value === value
      ? { start: input.selectionStart, end: input.selectionEnd }
      : null;
  };

  // A key replaces the selection and leaves the caret at the end. A value
  // the key left as it was (5 over a selected 5) is not rewritten by React,
  // so its selection is collapsed here, or the next key replaced it: 5 then
  // 0 read 0, not 50.
  const typePadKey = (key: string) => {
    const next = appendKeypadKey(value, key, fieldSelection());
    cleanedPrefillKept.current = false;
    setCleanedPrefillEdited(true);
    endReplace();
    previewIfValid(next);
    const input = inputRef.current;
    if (input && input.value === next) {
      input.setSelectionRange(next.length, next.length);
    }
  };

  const previewIfValid = (next: string, requestedMode = dimensionMode) => {
    if (next !== value) {
      untouchedPrefill.current = false;
      cleanedPrefillKept.current = false;
      setCleanedPrefillEdited(true);
      if (replacePendingRef.current) endReplace();
    }
    const typedMode = dimensionModeForInput(next, scope);
    const nextMode = typedMode ?? requestedMode;
    if (typedMode && typedMode !== dimensionMode) {
      setDimensionMode(typedMode);
      onDimensionModeChange?.(typedMode);
    }
    setValue(next);
    const result = evaluateEntry(next, entryUnit, nextMode);
    if (result.ok && result.value !== undefined) {
      const previewed = normalize(result.value, next, entryUnit);
      if (result.isExpression && result.normalizedRaw !== undefined) {
        preview(previewed, offsetExpression(result.normalizedRaw));
      } else {
        preview(previewed);
      }
    }
    // Keep the value field focused so Enter/Escape always land on the pad.
    // In the compact sheet (U12) the pad scrolls under the tray row: a key
    // tapped below the fold must not scroll the field back into view, the
    // keys out from under the finger.
    inputRef.current?.focus({ preventScroll: asSheetRef.current });
  };

  // Whatever the field itself would write over a held value (a key its
  // `keydown` did not already select the value for, a paste, a drop, an
  // autocorrection, a deletion) replaces it, as it would a selected one: a
  // held value has no selection in the field, so the browser's own edit
  // would land at the caret (45, then a pasted 7, read 457). The edit is
  // taken here instead; an IME's composition, which cannot be cancelled,
  // starts over the field selected.
  const previewIfValidRef = useRef(previewIfValid);
  previewIfValidRef.current = previewIfValid;
  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    const release = () => {
      replacePendingRef.current = false;
      setReplacePending(false);
    };
    const onBeforeInput = (event: InputEvent) => {
      const { inputType } = event;
      const inserts = inputType.startsWith('insert');
      if (!inserts && !inputType.startsWith('delete')) return;
      if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') {
        return;
      }
      // An edit, even one that leaves the same text, is typed (#2304).
      cleanedPrefillKept.current = false;
      setCleanedPrefillEdited(true);
      if (!replacePendingRef.current) return;
      release();
      const text = inserts
        ? (event.data ?? event.dataTransfer?.getData('text/plain') ?? null)
        : '';
      if (
        !event.cancelable ||
        event.isComposing ||
        inputType === 'insertCompositionText' ||
        text === null
      ) {
        input.select();
        return;
      }
      event.preventDefault();
      previewIfValidRef.current(text.replace(/[\r\n]+/g, ''));
    };
    const onCompositionStart = () => {
      if (!replacePendingRef.current) return;
      release();
      input.select();
    };
    input.addEventListener('beforeinput', onBeforeInput);
    input.addEventListener('compositionstart', onCompositionStart);
    return () => {
      input.removeEventListener('beforeinput', onBeforeInput);
      input.removeEventListener('compositionstart', onCompositionStart);
    };
  }, []);

  // The missing name defined (here or anywhere else), the entry evaluates
  // against the new scope: it previews then, so Apply and Enter take it
  // without another keystroke.
  useEffect(() => {
    if (missingName.current !== null && evaluation.ok) previewIfValid(value);
    // Only on a new scope; `previewIfValid` and `value` as they stand then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope]);
  useEffect(() => {
    missingName.current = undefinedName;
  }, [undefinedName]);

  // The state in words, beside the colour. Only the verdict for the value
  // on screen makes it Ready: Enter never commits an earlier value's
  // preview against newer input.
  const state = editControlState({
    entryOk: evaluation.ok,
    previewed,
    verdict,
    hostChecking: checking,
    hostRefused: commitRefused,
    hostDisabled: commitDisabled
  });

  const commitNow = () => {
    if (
      evaluation.ok &&
      normalizedValue !== undefined &&
      normalizedRaw !== undefined
    ) {
      if (unchangedTotal(value, entryUnit) && normalizedValue === 0) onCancel();
      // Said only when it is so, so a typed commit reads as it always did.
      else if (!evaluation.isExpression && storedEntry(value, entryUnit))
        onCommit(normalizedValue, normalizedRaw, true);
      else onCommit(normalizedValue, normalizedRaw);
    }
  };
  // Apply waits for the value on screen to build. Enter while it is still
  // being checked hands the typed value over all the same: the host runs
  // the exact check on that value before anything is applied, so neither
  // path ever commits an earlier value's preview against newer input.
  const commit = () => {
    if (zeroWaiting) setZeroTried(true);
    if (state === 'ready' || (state === 'checking' && !checking)) commitNow();
  };

  /**
   * Tab in the value field of a command with more values: the entry goes to
   * the host with the place this control stands, and the next value opens
   * there. An entry that does not read keeps the field, with its warning.
   */
  const step = (direction: 1 | -1): boolean => {
    const root = rootRef.current;
    if (!onStep || !root) return false;
    const box = root.getBoundingClientRect();
    const at: KeypadHold = {
      x: box.left,
      y: box.top,
      side:
        (root.dataset.placement as KeypadHold['side'] | undefined) ?? 'over',
      // A place in the phone's sheet was never taken up on the stage.
      valueId:
        request.heldAt && request.heldAt.side !== 'sheet'
          ? request.heldAt.valueId
          : request.commandValueId
    };
    const untouched =
      untouchedPrefill.current &&
      // A same-text edit of a cleaned prefill is typed (#2304).
      (!cleansPrefill || cleanedPrefillKept.current) &&
      value === prefill &&
      (request.unitKind !== 'length' || entryUnit === initialEntryUnit);
    if (untouched || value.trim() === '') {
      onStep(direction, null, at);
      return true;
    }
    if (
      (state === 'ready' || (state === 'checking' && !checking)) &&
      evaluation.ok &&
      normalizedValue !== undefined &&
      normalizedRaw !== undefined
    ) {
      onStep(direction, { value: normalizedValue, raw: normalizedRaw }, at);
    }
    return true;
  };

  const switchDimensionMode = (nextMode: DimensionMode) => {
    if (!dimensionMode || nextMode === dimensionMode) {
      return;
    }
    const next = convertDimensionInput(value, dimensionMode, nextMode, scope);
    setDimensionMode(nextMode);
    onDimensionModeChange?.(nextMode);
    previewIfValid(next, nextMode);
  };

  const explained =
    state === 'refused' && refusal?.operation.error ? refusal : null;
  const choosingRim =
    explained?.operation.error?.code === 'ambiguous_rim_chamfer';
  // A refusal the control cannot explain on its own (no operation to name
  // it) is shown as the host's sentence.
  const reasonShown =
    state === 'refused' && !explained && Boolean(commitDisabledReason);
  const helpOpen = helpPinned || helpHover;
  const onUiStateChangeRef = useRef(onUiStateChange);
  onUiStateChangeRef.current = onUiStateChange;
  useEffect(() => {
    onUiStateChangeRef.current?.({
      state,
      explaining: explaining || helpPinned
    });
  }, [state, explaining, helpPinned]);
  useEffect(() => () => onUiStateChangeRef.current?.(null), []);

  const unitText =
    request.unitKind === 'angle'
      ? '°'
      : request.unitKind === 'count'
        ? ''
        : unitLabel('length', shown);
  /** A document-unit length as the readout shows it, in the display unit. */
  const inShown = (length: number) =>
    request.unitKind === 'length'
      ? convertLength(length, units, shown)
      : length;
  // A converted or computed value is shown in the display unit, so a value
  // typed in some other unit is never committed unseen — a plain number
  // under another unit's chip included.
  // The unit itself stands right after the readout, so the readout names
  // it only for assistive tech: it read "= 30 mm mm" on screen.
  const evaluated =
    (evaluation.isExpression ||
      evaluation.typedUnit ||
      (request.unitKind === 'length' && entryUnit !== shown)) &&
    evaluation.ok &&
    evaluation.value !== undefined
      ? `= ${formatNumber(inShown(evaluation.displayValue ?? evaluation.value))}`
      : '';
  // An empty field is waiting for a value, not wrong: Apply waits, but it
  // is not called an error until something unreadable is typed.
  const unreadable = state === 'invalid' && value.trim() !== '' && !zeroWaiting;
  // A face offset's number is either the Total size the face leaves or the
  // signed distance it moves, and the two read nothing alike: typing 5 for
  // a 24 mm body's top face moved it by -19 (QA 2026-11-14 finding #9). The
  // field says which one it takes, and in Total what the face does with it,
  // so a Total of 1e6 is seen to move the face a kilometre. The baseline is
  // the size before this edit, not the dragged preview's size.
  const offsetMeaning =
    request.kind !== 'offset'
      ? null
      : request.totalBaseline === undefined
        ? 'Offset: how far the face moves, + out, − in'
        : `Total: the size this face sets, ${formatNumber(
            Math.round(inShown(request.totalBaseline) * 100) / 100
          )} ${unitText} before this edit${
            evaluation.ok && normalizedValue !== undefined
              ? ` · moves the face ${signedHundredths(inShown(normalizedValue))} ${unitText}`
              : ''
          }`;
  const describedBy =
    [
      explained || reasonShown || unreadable ? reasonId : null,
      state === 'checking' ? stateId : null,
      offsetMeaning === null ? null : meaningId
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  const applyName = `Apply ${label.toLowerCase()}`;
  // In a running tool's tray its Done stands just over the keypad, and
  // finishes the tool. This one takes the value and puts the keypad away, so
  // there it wears that picture rather than a second tick.
  const underDone = overlayHost?.closest('.in-place-command') != null;
  // On a phone it is the pad's own last key, where a thumb ends. With the
  // keys folded, or the system's keyboard up over them, it stands by the
  // value as it does on the stage.
  const commitInPad = overlayHost !== null && gridOpen && !systemKeyboard;
  // Named, not just ticked: a bare checkmark makes the user guess what it
  // applies, and the name is the same one assistive tech reads.
  const commitButton = (
    <button
      type="button"
      className="keypad-commit"
      aria-label={applyName}
      disabled={state !== 'ready'}
      title={
        state === 'ready'
          ? `${applyName} (Enter)`
          : state === 'checking'
            ? 'Checking the value…'
            : applyName
      }
      aria-describedby={describedBy}
      onClick={commit}
    >
      {underDone ? (
        <ChevronDown size={20} aria-hidden="true" />
      ) : (
        <Check size={commitInPad ? 20 : 16} aria-hidden="true" />
      )}
    </button>
  );
  const helpText =
    request.unitKind === 'length'
      ? 'Type units or expressions: 2cm, 1in'
      : 'Type a value or an expression, like 90/4';

  const control = (
    <div
      ref={rootRef}
      className="numeric-keypad"
      data-state={choosingRim ? 'choice-required' : state}
      data-grid={gridOpen ? 'open' : 'closed'}
      data-under-done={underDone ? '' : undefined}
      // The tag at the pick steps aside while the control carries it.
      data-operation={operationShown === null ? undefined : ''}
      role="dialog"
      // The visible label may be a glyph ("⌀", "R"); the names are in words.
      aria-label={`${spokenValueName(label)} value`}
      // The viewport must never see keypad gestures as picks or orbits.
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
        // Enter on a focused chip or key presses that button (a unit, the
        // diameter mode), as Enter does on any button; it used to commit
        // the value instead.
        if (
          event.key === 'Enter' &&
          !(event.target instanceof HTMLButtonElement)
        ) {
          event.preventDefault();
          // A held Enter's auto-repeat commits nothing: the press that
          // started it already acted (it may have been the one that opened
          // this keypad, or confirmed a pick before focus arrived here).
          if (!event.repeat) commit();
        }
        // Tab from the value goes to the command's next value, not to the
        // unit's help and the keypad button, where what was typed next for
        // Depth or Height went nowhere.
        if (
          event.key === 'Tab' &&
          event.target === inputRef.current &&
          !event.ctrlKey &&
          !event.metaKey &&
          !event.altKey &&
          step(event.shiftKey ? -1 : 1)
        ) {
          event.preventDefault();
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          // The Escape ladder: an explanation closes first (the refusal's
          // own card closes itself before this hears it), then the edit is
          // cancelled back to its baseline; the next Escape, with the
          // control gone, clears the selection.
          // Only help opened on purpose holds a rung: help shown because the
          // pointer happens to rest on the unit (the control opens under
          // it) must not swallow the Escape that cancels the edit.
          setHelpHover(false);
          if (helpPinned) {
            setHelpPinned(false);
            inputRef.current?.focus();
            return;
          }
          onCancel();
        }
      }}
    >
      {/* The control: what is edited, its value, its unit, and Apply. It
          stands where the value chip stood, beside the operation tag, so the
          two read as one control. */}
      <div className="keypad-value-row" ref={rowRef}>
        {operationShown !== null && (
          <button
            type="button"
            className="keypad-operation"
            title="Switch operation"
            onClick={switchOperation}
          >
            {operationShown}
            <ChevronDown size={14} aria-hidden="true" />
          </button>
        )}
        <span className="keypad-label">{label}</span>
        <input
          ref={inputRef}
          className="keypad-value"
          aria-label={spokenValueName(label)}
          // Asked for by a touch on the field, the full keyboard (names);
          // while the pad is open on a touch screen, none over its keys;
          // otherwise the digits.
          inputMode={
            systemKeyboard
              ? undefined
              : coarsePointer && gridOpen
                ? 'none'
                : 'decimal'
          }
          data-replace={replacePending || undefined}
          onKeyDown={(event) => {
            // A key that moves the caret lets go of a held value: the
            // caret goes where it says. A key that edits replaces it; a
            // modifier keeps it.
            if (!replacePendingRef.current) return;
            const { nativeEvent } = event;
            // A deletion with a modifier (Option+Backspace's word, Cmd's
            // line, Ctrl's word on Windows) deletes the selection too.
            const deletion =
              event.key === 'Backspace' || event.key === 'Delete';
            if (
              (deletion ||
                (event.key.length === 1 &&
                  !event.ctrlKey &&
                  !event.metaKey &&
                  !event.altKey)) &&
              !nativeEvent.isComposing
            ) {
              // A typed key or a deletion: the value is selected for the
              // moment the key takes, so the browser's own edit replaces it
              // and Cmd/Ctrl+Z brings it back (review on #2710: one written
              // here left no undo step). The selection lasts only until the
              // key lands, so no drag handles are drawn around it. What the
              // field writes without a key (a paste, a drop, an emoji or an
              // autocorrection) is replaced in `beforeinput` above.
              endReplace();
              event.currentTarget.select();
              return;
            }
            if (
              event.key.startsWith('Arrow') ||
              event.key === 'Home' ||
              event.key === 'End' ||
              event.key === 'PageUp' ||
              event.key === 'PageDown'
            ) {
              endReplace();
            }
          }}
          onPointerDown={(event) => {
            // A touch on the field places its own caret.
            if (replacePendingRef.current) endReplace();
            if (
              coarsePointer &&
              !systemKeyboard &&
              event.pointerType !== 'mouse'
            ) {
              raiseSystemKeyboard.current = true;
              setSystemKeyboard(true);
              // On the stage the system keyboard stands in for the pad's
              // keys, which otherwise took the room it leaves: an iPad on
              // its side had the keys clipped and Apply under the mode
              // switch. The pad's toggle brings them back. A phone's sheet
              // rides above the keyboard and keeps its keys for after it.
              if (placement !== 'sheet') setGridOpen(false);
            }
          }}
          onClick={(event) => {
            // WebKit raises the keyboard only for a focus made inside the
            // gesture, and this field was focused before the tap.
            if (!raiseSystemKeyboard.current) return;
            raiseSystemKeyboard.current = false;
            event.currentTarget.blur();
            event.currentTarget.focus();
          }}
          value={value}
          // A handle still at rest opens empty: what it holds shows through.
          {...(request.initial === '' &&
          (request.kind === 'edge' || request.kind === 'offset')
            ? { placeholder: '0' }
            : {})}
          aria-invalid={unreadable || (state === 'refused' && !choosingRim)}
          aria-describedby={describedBy}
          {...EXPRESSION_FIELD_PROPS}
          onChange={(event) => previewIfValid(event.target.value)}
        />
        <span className="keypad-expr-preview" aria-live="polite">
          {state === 'invalid' ? '' : evaluated}
          {state !== 'invalid' && evaluated && unitText ? (
            <span className="visually-hidden"> {unitText}</span>
          ) : null}
        </span>
        {unitText && (
          // The unit is where other units are explained: they are typed,
          // not picked, so the unit itself is the way to learn how.
          <button
            type="button"
            className="keypad-unit-help"
            aria-expanded={helpOpen}
            aria-describedby={helpOpen ? helpId : undefined}
            onClick={() => setHelpPinned((open) => !open)}
            onFocus={() => setHelpHover(true)}
            onBlur={() => setHelpHover(false)}
            onPointerEnter={() => setHelpHover(true)}
            onPointerLeave={() => setHelpHover(false)}
          >
            {unitText}
          </button>
        )}
        {!unitText && request.unitNote ? (
          <span className="keypad-unit-note">{request.unitNote}</span>
        ) : null}
        <button
          type="button"
          className="keypad-grid-toggle"
          aria-label="Keypad"
          title={gridOpen ? 'Hide keypad' : 'Show keypad'}
          aria-expanded={gridOpen}
          aria-controls={gridId}
          onClick={() => {
            setGridOpen((open) => !open);
            inputRef.current?.focus({ preventScroll: asSheetRef.current });
          }}
        >
          <Ellipsis size={15} aria-hidden="true" />
        </button>
        {commitInPad ? null : commitButton}
      </div>
      {placement === 'sheet' && state === 'ready' && onShowFullModel && (
        <div className="keypad-section-recovery">
          <span>Section view hides this change</span>
          <button
            type="button"
            className="in-place-command-cancel"
            onPointerDown={(event) => event.preventDefault()}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault();
            }}
            onKeyUp={(event) => {
              if (event.key === 'Enter') event.currentTarget.click();
            }}
            onClick={() => {
              inputRef.current?.focus({ preventScroll: true });
              onShowFullModel();
            }}
          >
            Show full model
          </button>
        </div>
      )}
      {placement === 'sheet' && overlayHost === null && sectionNote ? (
        <div
          className="keypad-section-note"
          // The press keeps the value focused, so a phone's keyboard stays
          // up, and focus returns to it once the note has gone.
          onPointerDown={(event) => event.preventDefault()}
          onClickCapture={() =>
            requestAnimationFrame(() =>
              inputRef.current?.focus({ preventScroll: true })
            )
          }
        >
          {sectionNote}
        </div>
      ) : null}
      {offsetMeaning !== null && (
        <p className="keypad-meaning" id={meaningId}>
          {offsetMeaning}
        </p>
      )}
      {helpOpen && unitText && (
        <p className="keypad-help" id={helpId} role="note">
          {helpText}
        </p>
      )}
      {unreadable && undefinedName && definition && DefinePrompt ? (
        <div className="keypad-define">
          <DefinePrompt
            // A different name is a different offer, with its own value.
            key={undefinedName}
            name={undefinedName}
            initialValue={
              lastValue === undefined ? '' : formatNumber(lastValue)
            }
            noteId={reasonId}
            definition={definition}
            onDefined={() => {
              const input = inputRef.current;
              if (!input) return;
              input.focus();
              const end = input.value.length;
              input.setSelectionRange(end, end);
            }}
          />
        </div>
      ) : unreadable && evaluation.refused ? (
        // A size refused for what it is, not unreadable: said as a refusal
        // is, so it is announced when it appears.
        <p className="keypad-warning" role="alert" id={reasonId}>
          {entryError}
        </p>
      ) : unreadable ? (
        <p className="keypad-warning" id={reasonId}>
          {entryError === 'invalid' ? 'Not a number or expression' : entryError}
        </p>
      ) : state === 'checking' ? (
        <p className="keypad-state" id={stateId}>
          <LoaderCircle size={12} className="spin" aria-hidden="true" />
          Checking…
        </p>
      ) : explained ? (
        <EditRefusal
          operation={explained.operation}
          variant="control"
          // The refusal's sizes are document-unit lengths: named in the
          // display unit, and typed back in the entry's own at full
          // precision, so the value entered is the size that was proved
          // (three decimals of an inch could round it to one that was not).
          unitLabel={
            request.unitKind === 'length'
              ? { units, displayUnits: shown }
              : unitText
          }
          lineId={reasonId}
          onTrySize={(size) => {
            const raw = fieldNumberText(
              request.unitKind === 'length' &&
                entryUnit !== 'deg' &&
                entryUnit !== 'count'
                ? convertLength(size, units, entryUnit)
                : size
            );
            tried.current = { raw, unit: entryUnit, stored: size };
            previewIfValid(raw);
          }}
          onOpenChange={setExplaining}
          {...(explained.onPickAnother
            ? { onPickAnother: explained.onPickAnother }
            : {})}
          {...(explained.pickAnotherLabel
            ? { pickAnotherLabel: explained.pickAnotherLabel }
            : {})}
        />
      ) : reasonShown ? (
        <p className="keypad-warning" role="alert" id={reasonId}>
          {commitDisabledReason}
        </p>
      ) : null}
      {dimensionMode && (
        <div
          className="keypad-units"
          role="radiogroup"
          aria-label="Radial entry mode"
          onKeyDown={onRadioGroupKeyDown}
        >
          {(['diameter', 'radius'] as DimensionMode[]).map((mode) => (
            <button
              key={mode}
              type="button"
              role="radio"
              aria-checked={dimensionMode === mode}
              tabIndex={dimensionMode === mode ? 0 : -1}
              className={dimensionMode === mode ? 'active' : undefined}
              onClick={() => switchDimensionMode(mode)}
            >
              {mode === 'diameter' ? 'Ø Diameter' : 'R Radius'}
            </button>
          ))}
        </div>
      )}
      {gridOpen && (
        <div className="keypad-pad" id={gridId}>
          {request.unitKind !== 'count' && (
            <div
              className="keypad-units keypad-entry-units"
              role="radiogroup"
              aria-label="Entry unit"
              onKeyDown={onRadioGroupKeyDown}
            >
              {/* Named as the unit typed in, not the document's: the bare
                  mm/cm/m row read as a switch for the whole model. */}
              <span className="keypad-units-label" aria-hidden="true">
                Enter in
              </span>
              {(request.unitKind === 'angle'
                ? (['deg'] as KeypadUnit[])
                : lengthUnitsFor(units, shown)
              ).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  role="radio"
                  aria-checked={entryUnit === unit}
                  tabIndex={entryUnit === unit ? 0 : -1}
                  className={entryUnit === unit ? 'active' : undefined}
                  // Unit chips only rescale plain numbers, not expressions.
                  disabled={evaluation.isExpression}
                  onClick={() => {
                    if (unit !== entryUnit) {
                      untouchedPrefill.current = false;
                    }
                    setEntryUnit(unit);
                    const result = evaluateEntry(value, unit, dimensionMode);
                    if (result.ok && result.value !== undefined) {
                      preview(normalize(result.value, value, unit));
                    }
                  }}
                >
                  {UNIT_LABELS[unit] ?? unit}
                </button>
              ))}
            </div>
          )}
          <div className="keypad-grid">
            {PAD_KEYS.flat().map((key) => (
              <button
                key={key}
                type="button"
                className="keypad-key"
                onClick={() => typePadKey(key)}
              >
                {key === '*' ? '×' : key === '/' ? '÷' : key}
              </button>
            ))}
            <button
              type="button"
              className="keypad-key is-backspace"
              aria-label="Backspace"
              onClick={() => typePadKey('⌫')}
            >
              <Delete size={14} aria-hidden="true" />
            </button>
            {/* What Tab does, for a phone that has none. */}
            {overlayHost && onStep ? (
              <button
                type="button"
                className="keypad-key is-next"
                aria-label="Next value"
                onClick={() => step(1)}
              >
                Next
              </button>
            ) : null}
            {commitInPad ? commitButton : null}
          </div>
        </div>
      )}
    </div>
  );
  return overlayHost ? (
    <>
      <span ref={stageMarkRef} hidden />
      {createPortal(control, overlayHost)}
    </>
  ) : (
    control
  );
}
