import { evaluateFieldExpression } from '@openzcad/document-core';
import {
  millimetresPerUnit,
  ownEntry,
  type UnitSystem
} from '@openzcad/shared';
import { readTypedExpression, typedExpressionText } from './typedNumber';
import { plainExpressionReason } from './valueRefusal';

/**
 * Pure math for the floating numeric keypad: on-screen placement and value
 * evaluation. Kept free of React/DOM so it is unit-testable.
 */

export interface KeypadPoint {
  x: number;
  y: number;
}

export interface KeypadSize {
  width: number;
  height: number;
}

export interface KeypadPlacement {
  x: number;
  y: number;
  /**
   * Which side of the anchor the keypad settled on. `over`: in the place of
   * the value chip it edits. `docked`: at the foot of the stage, because the
   * chip was not on screen to take the place of.
   */
  side: 'below' | 'above' | 'right' | 'left' | 'over' | 'docked';
}

const ANCHOR_GAP = 14;
const VIEWPORT_MARGIN = 8;

/**
 * A docked panel the keypad must clear.
 *
 * Modelled as a full-height band rather than a rectangle, because that is what
 * the panels covering the viewport are: the inspector and the tool palette
 * both run the height of the viewer, so their vertical extent never decides
 * anything.
 */
export interface KeypadExclusion {
  /** Host-relative left edge of the band. */
  x: number;
  width: number;
}

/**
 * The widest gap the excluded bands leave that can hold the keypad. The gaps
 * are what no band covers: the bands are merged first, so neither a band's
 * own interior nor the overlap of two bands (the right lane's inspector and
 * the panel under it share their whole width) ever reads as free room.
 */
function horizontalRange(
  size: KeypadSize,
  viewport: KeypadSize,
  exclusions: readonly KeypadExclusion[]
): { min: number; max: number } {
  const full = {
    min: VIEWPORT_MARGIN,
    max: Math.max(
      viewport.width - size.width - VIEWPORT_MARGIN,
      VIEWPORT_MARGIN
    )
  };
  const bands = exclusions
    .filter((band) => band.width > 0)
    .map((band) => ({ start: band.x, end: band.x + band.width }))
    .sort((a, b) => a.start - b.start);
  const gaps: Array<{ start: number; end: number }> = [];
  let free = 0;
  for (const band of bands) {
    if (band.start > free) {
      gaps.push({ start: free, end: band.start });
    }
    free = Math.max(free, band.end);
  }
  gaps.push({ start: free, end: viewport.width });
  let best = full;
  let bestWidth = -1;
  for (const gap of gaps) {
    const gapStart = Math.max(gap.start, 0) + VIEWPORT_MARGIN;
    const gapEnd = Math.min(gap.end, viewport.width) - VIEWPORT_MARGIN;
    const usable = gapEnd - gapStart;
    // A gap that cannot hold the keypad is not a placement, it is a squeeze.
    if (usable >= size.width && usable > bestWidth) {
      bestWidth = usable;
      best = { min: gapStart, max: gapEnd - size.width };
    }
  }
  return best;
}

/**
 * Places the keypad near its 3D anchor without leaving the viewport or hiding
 * under a docked panel: preferred position is centered below the anchor; it
 * flips above when the bottom would clip, and clamps horizontally into the
 * widest gap the panels leave. When nothing fits, it clamps to the viewport
 * rather than pushing itself off-screen — overlapping a panel is recoverable,
 * being outside the window is not.
 */
export function keypadClampPosition(
  anchor: KeypadPoint,
  size: KeypadSize,
  viewport: KeypadSize,
  exclusions: readonly KeypadExclusion[] = []
): KeypadPlacement {
  const range = horizontalRange(size, viewport, exclusions);
  const x = Math.min(
    Math.max(anchor.x - size.width / 2, range.min),
    Math.max(range.max, range.min)
  );
  const below = anchor.y + ANCHOR_GAP;
  if (below + size.height + VIEWPORT_MARGIN <= viewport.height) {
    return { x, y: below, side: 'below' };
  }
  const above = anchor.y - ANCHOR_GAP - size.height;
  return {
    x,
    y: Math.min(
      Math.max(above, VIEWPORT_MARGIN),
      Math.max(VIEWPORT_MARGIN, viewport.height - size.height - VIEWPORT_MARGIN)
    ),
    side: 'above'
  };
}

/** A host-relative box: the painted value chip the control stands in for. */
export interface KeypadAvoidRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Places the edit control IN the value chip's place: the value the chip
 * showed becomes the field that edits it, beside the operation tag, rather
 * than a second card repeating it nearby. Its first row (`rowHeight`) is
 * centred on the chip, so the operation tag and the value read as one row.
 * It moves only as far as it must to stay on screen and clear of the docked
 * panels, and it is placed once: the caller freezes it while editing.
 *
 * With no chip to stand in for (orbited away, behind the model, not yet
 * drawn) or a chip under a docked panel, it docks at the foot of the stage,
 * centred in the widest gap the panels leave: an editor that followed its
 * anchor off screen took the typed value with it.
 */
export function keypadInPlacePosition(
  chip: KeypadAvoidRect | null,
  size: KeypadSize,
  viewport: KeypadSize,
  exclusions: readonly KeypadExclusion[] = [],
  rowHeight = size.height
): KeypadPlacement {
  const range = horizontalRange(size, viewport, exclusions);
  const maxY = Math.max(
    VIEWPORT_MARGIN,
    viewport.height - size.height - VIEWPORT_MARGIN
  );
  const occluded =
    chip !== null &&
    exclusions.some((band) => {
      const centre = (chip.left + chip.right) / 2;
      return (
        band.width > 0 && centre >= band.x && centre <= band.x + band.width
      );
    });
  const offScreen =
    chip !== null &&
    (chip.right < 0 ||
      chip.left > viewport.width ||
      chip.bottom < 0 ||
      chip.top > viewport.height);
  if (!chip || occluded || offScreen) {
    return keypadDockedPosition(size, viewport, exclusions);
  }
  const x = Math.min(
    Math.max(chip.left, range.min),
    Math.max(range.max, range.min)
  );
  const y = Math.min(
    Math.max(
      Math.round((chip.top + chip.bottom) / 2 - rowHeight / 2),
      VIEWPORT_MARGIN
    ),
    maxY
  );
  return { x, y, side: 'over' };
}

/**
 * The control kept where it was placed when only its own size changed: a
 * live preview's first value hides the value chip it stands in for (and
 * adds the operation switch the chip's tag carried), and placing it afresh
 * then docked it at the foot of the stage, so Apply jumped from under the
 * finger after the first key. It moves only as far as it must to stay on
 * screen and clear of the docked panels.
 */
export function keypadKeptPosition(
  current: KeypadPlacement,
  size: KeypadSize,
  viewport: KeypadSize,
  exclusions: readonly KeypadExclusion[] = []
): KeypadPlacement {
  const maxY = Math.max(
    VIEWPORT_MARGIN,
    viewport.height - size.height - VIEWPORT_MARGIN
  );
  const y = Math.min(Math.max(current.y, VIEWPORT_MARGIN), maxY);
  // Where it stands still fits (on the stage, off every docked panel): it
  // stays, rather than jumping to the widest gap the panels leave.
  const right = current.x + size.width;
  const fits =
    current.x >= VIEWPORT_MARGIN &&
    right <= viewport.width - VIEWPORT_MARGIN &&
    exclusions.every(
      (band) =>
        band.width <= 0 || right <= band.x || current.x >= band.x + band.width
    );
  if (fits) return { x: current.x, y, side: current.side };
  const range = horizontalRange(size, viewport, exclusions);
  return {
    x: Math.min(Math.max(current.x, range.min), Math.max(range.max, range.min)),
    y,
    side: current.side
  };
}

/**
 * The control docked at the foot of the stage, centred in the widest gap
 * the docked panels leave: where it goes when its pick is not on screen.
 */
export function keypadDockedPosition(
  size: KeypadSize,
  viewport: KeypadSize,
  exclusions: readonly KeypadExclusion[] = []
): KeypadPlacement {
  const range = horizontalRange(size, viewport, exclusions);
  return {
    x: Math.round((range.min + Math.max(range.max, range.min)) / 2),
    y: Math.max(
      VIEWPORT_MARGIN,
      viewport.height - size.height - VIEWPORT_MARGIN
    ),
    side: 'docked'
  };
}

/** Every document unit, plus the one angles use. */
/** `count` is a plain whole-number entry: no conversion, no units allowed. */
export type KeypadUnit = UnitSystem | 'deg' | 'count';

/**
 * Units a value may name for itself, e.g. `25 mm` or `1 in`.
 *
 * A typed suffix beats the selected chip, which is the point: the chips cover
 * the document's own units, and this is how a value in some other unit gets
 * entered without changing them.
 */
const TYPED_UNITS: Record<string, UnitSystem> = {
  mm: 'mm',
  millimeter: 'mm',
  millimetre: 'mm',
  cm: 'cm',
  centimeter: 'cm',
  centimetre: 'cm',
  m: 'm',
  meter: 'm',
  metre: 'm',
  in: 'inch',
  inch: 'inch',
  '"': 'inch',
  '″': 'inch'
};

export interface TypedUnitValue {
  value: number;
  unit: UnitSystem;
}

/**
 * Splits a plain number from a unit it names for itself. Returns undefined for
 * anything that is not exactly `<number><unit>` — an expression that merely
 * mentions a parameter called `m` must reach the expression evaluator intact.
 */
export function typedUnitValue(raw: string): TypedUnitValue | undefined {
  const match = raw
    .trim()
    .match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z]+|"|″)$/iu);
  if (!match) {
    return undefined;
  }
  const value = Number(match[1]);
  const suffix = match[2] ?? '';
  const unit =
    ownEntry(TYPED_UNITS, suffix.toLowerCase()) ??
    // Plural spellings are common enough to be worth accepting.
    ownEntry(TYPED_UNITS, suffix.toLowerCase().replace(/e?s$/u, ''));
  if (unit === undefined || !Number.isFinite(value)) {
    return undefined;
  }
  return { value, unit };
}
export type DimensionMode = 'diameter' | 'radius';

const DIMENSION_PREFIX = /^(Ø|⌀|R(?=$|[\s\d.(+-]))\s*/iu;

export interface KeypadEvaluation {
  ok: boolean;
  /** Value converted into document units and normalized to radius when radial. */
  value?: number;
  /** Evaluated display value before radial normalization. */
  displayValue?: number;
  /** Expression/plain value normalized for the document commit path. */
  normalizedRaw?: string;
  /** True when the input is an expression rather than a plain number. */
  isExpression: boolean;
  /** Unit the value named for itself, when it did not use the entry chip. */
  typedUnit?: UnitSystem;
  error?: string;
  /**
   * The entry reads, but as a value the field never takes (a radial size of
   * zero or less): `error` is then a sentence to say as a refusal.
   */
  refused?: boolean;
}

/**
 * Evaluates keypad input. Plain numbers are interpreted in the selected entry
 * unit and converted into document units; expressions evaluate against the
 * parameter scope and are taken to already be in document units (parameters
 * are document-unit values, so scaling them would double-convert).
 */
export function evaluateKeypadInput(
  raw: string,
  entryUnit: KeypadUnit,
  documentUnits: UnitSystem,
  scope: Record<string, number>,
  dimensionMode?: DimensionMode
): KeypadEvaluation {
  // Read once, here: every branch below takes a point as the decimal mark.
  // After Ø or R, which would read as the start of a name.
  const mark =
    entryUnit !== 'count' && dimensionModeForInput(raw, scope)
      ? (raw.trim().match(DIMENSION_PREFIX)?.[0] ?? '')
      : '';
  const reading = readTypedExpression(raw.trim().slice(mark.length));
  if (!reading.ok) {
    return {
      ok: false,
      isExpression: false,
      error: reading.reason,
      refused: true
    };
  }
  return evaluateRead(
    `${mark}${reading.text}`,
    entryUnit,
    documentUnits,
    scope,
    dimensionMode
  );
}

function evaluateRead(
  raw: string,
  entryUnit: KeypadUnit,
  documentUnits: UnitSystem,
  scope: Record<string, number>,
  dimensionMode: DimensionMode | undefined
): KeypadEvaluation {
  // A count has no radial notation: Ø or R is not stripped (and halved),
  // so it reads as the invalid input it is.
  const count = entryUnit === 'count';
  const explicitMode = count ? undefined : dimensionModeForInput(raw, scope);
  const effectiveMode = count ? undefined : (explicitMode ?? dimensionMode);
  const trimmed = count ? raw.trim() : stripDimensionPrefix(raw, scope);
  if (trimmed.length === 0) {
    return { ok: false, isExpression: false, error: 'required' };
  }
  const normalize = (
    displayValue: number,
    isExpression: boolean,
    typedUnit?: UnitSystem
  ) => {
    const value =
      effectiveMode === 'diameter' ? displayValue / 2 : displayValue;
    return {
      ok: true,
      value,
      displayValue,
      normalizedRaw: isExpression
        ? effectiveMode === 'diameter'
          ? `(${trimmed}) / 2`
          : trimmed
        : String(value),
      isExpression,
      ...(typedUnit ? { typedUnit } : {})
    } satisfies KeypadEvaluation;
  };
  const plainNumber = Number(trimmed);
  if (Number.isFinite(plainNumber)) {
    if (entryUnit === 'deg' || entryUnit === 'count') {
      return normalize(plainNumber, false);
    }
    const factor =
      millimetresPerUnit(entryUnit) / millimetresPerUnit(documentUnits);
    return normalize(plainNumber * factor, false);
  }
  // A unit typed into the field wins over the selected chip. Angles have one
  // unit, so a suffix there would only ever contradict it.
  const typed =
    entryUnit === 'deg' || entryUnit === 'count'
      ? undefined
      : typedUnitValue(trimmed);
  if (typed) {
    const factor =
      millimetresPerUnit(typed.unit) / millimetresPerUnit(documentUnits);
    return normalize(typed.value * factor, false, typed.unit);
  }
  try {
    // Unit-suffixed quantities convert into document units here, exactly as
    // the parameter table does; bare scope values already are document units.
    // A length in an angle field (or an angle/area in a length field) is a
    // dimensional refusal, not a value: it previously threw as an unknown
    // identifier, and the audit keeps it refused. Dimensionless legacy
    // expressions (plain parameters, degree-based trig) still pass. The rule
    // is the evaluator's, shared with every typed expression field.
    const value = evaluateFieldExpression(trimmed, scope, {
      documentUnits,
      dimension:
        entryUnit === 'deg'
          ? 'angle'
          : entryUnit === 'count'
            ? 'number'
            : 'length'
    });
    if (!Number.isFinite(value)) {
      return { ok: false, isExpression: true, error: 'not finite' };
    }
    return normalize(value, true);
  } catch (error) {
    return {
      ok: false,
      isExpression: true,
      error: plainExpressionReason(
        error instanceof Error ? error.message : 'Not a number or expression.',
        Object.keys(scope)
      )
    };
  }
}

/** Explicit Ø/R typed into the field wins over the current keypad mode. */
export function dimensionModeForInput(
  raw: string,
  scope: Record<string, number> = {}
): DimensionMode | undefined {
  const input = raw.trim();
  const identifier = input.match(/^[a-z_][a-z0-9_]*/iu)?.[0];
  // A parameter named r or r2 wins over the otherwise ambiguous R shorthand.
  if (identifier && Object.hasOwn(scope, identifier)) return undefined;
  const prefix = input.match(DIMENSION_PREFIX)?.[1]?.toUpperCase();
  return prefix === 'R' ? 'radius' : prefix ? 'diameter' : undefined;
}

function stripDimensionPrefix(
  raw: string,
  scope: Record<string, number>
): string {
  const input = raw.trim();
  return dimensionModeForInput(input, scope)
    ? input.replace(DIMENSION_PREFIX, '').trim()
    : input;
}

/**
 * What an Extrude's distance of zero is told, on the keypad and in the bar:
 * it is no solid, whichever way it was entered.
 */
export const NONZERO_DISTANCE = 'Enter a distance other than 0';

/**
 * The refusal of a radial size that is not a size: a Diameter or Radius of
 * zero or less. A wall's size is measured across it, so −12 is no diameter
 * (and the commit path refused it without a word, after the field had shown
 * it as Ready). The sentence has the shape of a refused command value
 * (`valueRangeSentence`): "Diameter must be more than 0 mm." Null for a size
 * that is more than zero. `value` may be the radius or the diameter, as the
 * sign is the same; `unit` is what follows a number ("mm"), or "".
 */
export function radialSizeError(
  value: number,
  mode: DimensionMode,
  unit: string
): string | null {
  if (value > 0) return null;
  const name = mode === 'diameter' ? 'Diameter' : 'Radius';
  return `${name} must be more than 0${unit ? ` ${unit}` : ''}.`;
}

/** Switch entry notation without changing the radius the field represents. */
export function convertDimensionInput(
  raw: string,
  from: DimensionMode,
  to: DimensionMode,
  scope: Record<string, number> = {}
): string {
  const value = typedExpressionText(stripDimensionPrefix(raw, scope));
  if (!value || from === to) {
    return value;
  }
  const numeric = Number(value);
  if (Number.isFinite(numeric)) {
    return String(to === 'diameter' ? numeric * 2 : numeric / 2);
  }
  return to === 'diameter' ? `2 * (${value})` : `(${value}) / 2`;
}

/**
 * S07: what a radial entry stores in the mode it was made in, from what the
 * keypad committed — always a radius (`value`) and its normalized text
 * (`raw`). A radius keeps a plain number's value and an expression's text.
 * A diameter's plain number is twice the radius (exact: halving and
 * doubling a binary float lose nothing), and its expression is the one
 * typed, without the halving `evaluateKeypadInput` wrapped it in.
 */
export function radialEntryValue(
  mode: DimensionMode,
  value: number,
  raw: string
): number | string {
  const plain = Number.isFinite(Number(raw));
  if (mode === 'radius') return plain ? value : raw;
  if (plain) return value * 2;
  const halved = /^\((.*)\) \/ 2$/su.exec(raw.trim());
  return halved ? halved[1]! : `2 * (${raw})`;
}

/**
 * Keys the on-screen pad may append to the value field. A key replaces a
 * selected run of the value, as typing does (the field opens with its value
 * selected, so the first key starts a new entry), and Backspace deletes it;
 * with no selection a key appends and Backspace takes the last character.
 * ± always flips the whole value's sign.
 */
export function appendKeypadKey(
  current: string,
  key: string,
  selection?: { start: number; end: number } | null
): string {
  if (
    selection &&
    key !== '±' &&
    selection.start >= 0 &&
    selection.end > selection.start &&
    selection.end <= current.length
  ) {
    const before = current.slice(0, selection.start);
    const after = current.slice(selection.end);
    return key === '⌫' ? before + after : before + key + after;
  }
  if (key === '⌫') {
    return current.slice(0, -1);
  }
  if (key === '±') {
    return current.startsWith('-') ? current.slice(1) : `-${current}`;
  }
  return current + key;
}

/**
 * The exact kernel's verdict on one previewed value: `built` (the preview
 * rebuilt it), `refused`, or `unchecked` (the host settled it without a
 * kernel check, such as a zero offset that changes nothing). An entry is
 * only Ready once the verdict for the value it shows has come back.
 */
export interface PreviewVerdict {
  value: number;
  status: 'built' | 'refused' | 'unchecked';
}

/**
 * What the edit control says about its value, in words as well as colour:
 * `ready` (Enter applies it), `checking` (the kernel has not answered for
 * this value yet), `refused` (Not built), `invalid` (the entry does not
 * evaluate).
 */
export type EditControlState = 'ready' | 'checking' | 'refused' | 'invalid';

/** Same value, allowing for the float noise of a unit conversion. */
export function sameEntryValue(a: number, b: number): boolean {
  return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
}

export function editControlState(input: {
  /** The entry evaluates. */
  entryOk: boolean;
  /**
   * The value last handed to the live preview, or null while the entry
   * still shows its untouched prefill (what the model already is).
   */
  previewed: number | null;
  /**
   * The host's latest verdict, or undefined when the host does not check
   * this kind of value (a sketch dimension, a command's own field).
   */
  verdict: PreviewVerdict | null | undefined;
  /** The host is validating a commit already. */
  hostChecking: boolean;
  /** The host's own refused/disabled flags, for a host without verdicts. */
  hostRefused: boolean;
  hostDisabled: boolean;
}): EditControlState {
  if (!input.entryOk) return 'invalid';
  if (input.hostChecking) return 'checking';
  if (input.verdict === undefined) {
    return input.hostRefused
      ? 'refused'
      : input.hostDisabled
        ? 'checking'
        : 'ready';
  }
  if (input.previewed === null) return input.hostRefused ? 'refused' : 'ready';
  // Only the verdict for the value on screen counts: a Ready from an earlier
  // value must never let newer input commit unchecked.
  if (!input.verdict || !sameEntryValue(input.verdict.value, input.previewed))
    return 'checking';
  return input.verdict.status === 'refused' ? 'refused' : 'ready';
}

/**
 * A value handed to a field as text with, when it came from a refusal's
 * proved size, that size in stored units. The stored size is the entry: the
 * text shows it in the display unit, and reading the text back would land
 * a conversion's float noise in the feature (a proved 0.984 mm, shown in
 * inches, read back as 0.9840000000000001 mm). Without one, the text is
 * evaluated as typed.
 */
export function evaluateEntryWithStored(
  text: string,
  entryUnit: KeypadUnit,
  documentUnits: UnitSystem,
  scope: Record<string, number>,
  stored?: number
): KeypadEvaluation {
  if (stored === undefined)
    return evaluateKeypadInput(text, entryUnit, documentUnits, scope);
  const unit =
    entryUnit === 'deg' || entryUnit === 'count' ? entryUnit : documentUnits;
  return evaluateKeypadInput(String(stored), unit, documentUnits, scope);
}
