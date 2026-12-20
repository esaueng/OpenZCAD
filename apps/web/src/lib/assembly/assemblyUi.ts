import { useSyncExternalStore } from 'react';
import {
  ASSEMBLY_JOINT_DOFS,
  MAX_ASSEMBLY_NAME_LENGTH,
  jointSweepRange,
  type AssemblyDofLimit,
  type AssemblyDofUnit,
  type AssemblyFrameSourceKind,
  type AssemblyJoint,
  type AssemblyJointKind,
  type AssemblyPlayback,
  type AssemblySet,
  type AssemblySolution,
  type AssemblyUnsolvedReason,
  type BodyId,
  type UnitSystem
} from '@openzcad/shared';
import { unitLabel } from '../measurements';

/**
 * Presentation helpers for the Assemble workspace (AS01/AS02/AS06): names,
 * value formatting and the checks the panels show. Pure, apart from the
 * small Animate preference store at the end.
 */

export interface JointKindMeta {
  label: string;
  /** One line under the type picker's tile. */
  hint: string;
}

export const JOINT_KIND_META: Readonly<
  Record<AssemblyJointKind, JointKindMeta>
> = {
  rigid: { label: 'Rigid', hint: 'Locked together' },
  revolute: { label: 'Revolute', hint: 'Turns about an axis' },
  slider: { label: 'Slider', hint: 'Slides along an axis' },
  cylindrical: { label: 'Cylindrical', hint: 'Turns and slides' },
  ball: { label: 'Ball', hint: 'Turns any way' },
  planar: { label: 'Planar', hint: 'Slides on a plane' }
};

/** What each of a joint's free values is called, in its DOF order. */
const DOF_LABELS: Readonly<Record<AssemblyJointKind, readonly string[]>> = {
  rigid: [],
  revolute: ['Angle'],
  slider: ['Distance'],
  cylindrical: ['Angle', 'Distance'],
  ball: ['Turn Z', 'Turn Y', 'Turn X'],
  planar: ['Slide X', 'Slide Y', 'Angle']
};

export function dofLabel(kind: AssemblyJointKind, dof: number): string {
  return DOF_LABELS[kind][dof] ?? `Value ${dof + 1}`;
}

/**
 * The motions a drag in the view can be set to move, in DOF order, for a
 * joint that offers the choice: a ball's three turns (#2379). Null where a
 * drag always moves the joint's first motion.
 */
export function viewDragDofChoices(
  kind: AssemblyJointKind
): readonly number[] | null {
  return kind === 'ball' ? [0, 1, 2] : null;
}

export function dofCountLabel(count: number): string {
  return `${count} DOF`;
}

/**
 * A joint's length values are model coordinates, so they are in the
 * document's unit: an inch project's 5 is 5 in. These are the sizes the
 * Assemble controls start from in each unit — the millimetre figures they
 * always had, rounded to what reads naturally in the others.
 */
export interface AssemblyLengthScale {
  /** A slide's travel when the base's size is not known. */
  travel: number;
  /** What a default slide rounds up to. */
  round: number;
  /** A new length limit's span, and the free slider's reach either way. */
  limit: number;
  /** A length slider's step. */
  step: number;
  /** Decimals a length is shown with. */
  decimals: number;
}

const LENGTH_SCALES: Readonly<Record<UnitSystem, AssemblyLengthScale>> = {
  mm: { travel: 50, round: 5, limit: 100, step: 0.1, decimals: 1 },
  cm: { travel: 5, round: 0.5, limit: 10, step: 0.01, decimals: 2 },
  m: { travel: 0.05, round: 0.005, limit: 0.1, step: 0.0001, decimals: 4 },
  inch: { travel: 2, round: 0.25, limit: 4, step: 0.01, decimals: 2 }
};

export function assemblyLengthScale(
  lengthUnit: UnitSystem = 'mm'
): AssemblyLengthScale {
  return LENGTH_SCALES[lengthUnit] ?? LENGTH_SCALES.mm;
}

/** "°" for a turn; the document's length unit ("mm", "in") for a slide. */
export function unitSymbol(
  unit: AssemblyDofUnit,
  lengthUnit: UnitSystem = 'mm'
): string {
  return unit === 'deg' ? '°' : unitLabel('length', lengthUnit);
}

/** "12.0°", "-4.5 mm", "0.25 in": never "-0.0". */
export function formatAssemblyValue(
  value: number,
  unit: AssemblyDofUnit,
  lengthUnit: UnitSystem = 'mm'
): string {
  const decimals =
    unit === 'deg' ? 1 : assemblyLengthScale(lengthUnit).decimals;
  const scale = 10 ** decimals;
  const rounded = Math.round(value * scale) / scale;
  const text = (Object.is(rounded, -0) ? 0 : rounded).toFixed(decimals);
  return unit === 'deg'
    ? `${text}°`
    : `${text} ${unitSymbol(unit, lengthUnit)}`;
}

/**
 * A position along a sweep's motion as its results show it: a study's
 * seconds to two decimals, a joint's value as {@link formatAssemblyValue}
 * rounds it. A margin beside a shown position is measured from this.
 */
export function roundSweepPosition(
  value: number,
  unit: AssemblyDofUnit | 's',
  lengthUnit: UnitSystem = 'mm'
): number {
  const decimals =
    unit === 's'
      ? 2
      : unit === 'deg'
        ? 1
        : assemblyLengthScale(lengthUnit).decimals;
  const scale = 10 ** decimals;
  return Math.round(value * scale) / scale;
}

/**
 * The most decimals `toFixed` takes, so a tiny span never throws: below
 * 1e-100 a bound rounds up to 1e-100, and a spacing to nearest (zero
 * below 5e-101).
 */
const SWEEP_SPAN_MAX_DECIMALS = 100;

/**
 * `value · 10^decimals` rounded up (toward +∞), exactly, for a finite
 * `value` read as the decimal JavaScript writes for it (0.01 is 0.01, not
 * the binary fraction a hair above it).
 */
function ceilScaled(value: number, decimals: number): bigint {
  const written = String(value);
  const negative = written.startsWith('-');
  const [coefficient = '0', exponent = '0'] = written
    .replace(/^-/, '')
    .split('e');
  const [whole = '0', fraction = ''] = coefficient.split('.');
  const digits = BigInt(whole + fraction);
  const shift = Number(exponent) - fraction.length + decimals;
  if (shift >= 0) {
    const scaled = digits * 10n ** BigInt(shift);
    return negative ? -scaled : scaled;
  }
  const divisor = 10n ** BigInt(-shift);
  const quotient = digits / divisor;
  // Up: a positive remainder adds a step; a negative one is dropped.
  if (negative) return -quotient;
  return digits % divisor > 0n ? quotient + 1n : quotient;
}

/** `steps · 10^-decimals` written out with exactly `decimals` decimals. */
function scaledText(steps: bigint, decimals: number): string {
  const sign = steps < 0n ? '-' : '';
  const digits = (steps < 0n ? -steps : steps)
    .toString()
    .padStart(decimals + 1, '0');
  return decimals > 0
    ? `${sign}${digits.slice(0, -decimals)}.${digits.slice(-decimals)}`
    : `${sign}${digits}`;
}

/**
 * A sweep's spacing or error bound along its motion, in the motion's unit
 * (a study's seconds, a joint's degrees or length): at least the unit's
 * usual decimals (two for seconds), and more where it takes them to show
 * the first nonzero digit, so a positive span never reads as "0 s"
 * (#2314). An error bound (`round: 'up'`) rounds up, never claiming more
 * precision than was found: 1/384 s reads "0.003 s". It is rounded up
 * exactly from the number as written, so no floating-point error takes it
 * below: 0.01 stays 0.01, and 7.000000000000001e-24 goes up to 8e-24.
 */
export function formatSweepSpan(
  value: number,
  unit: AssemblyDofUnit | 's',
  lengthUnit: UnitSystem = 'mm',
  round: 'nearest' | 'up' = 'nearest'
): string {
  const base =
    unit === 's'
      ? 2
      : unit === 'deg'
        ? 1
        : assemblyLengthScale(lengthUnit).decimals;
  const decimals =
    value > 0 && Number.isFinite(value)
      ? Math.min(
          SWEEP_SPAN_MAX_DECIMALS,
          Math.max(base, -Math.floor(Math.log10(value)))
        )
      : base;
  let text: string;
  if (round === 'up' && Number.isFinite(value)) {
    text = scaledText(ceilScaled(value, decimals), decimals);
  } else {
    const scale = 10 ** decimals;
    const rounded = Math.round(value * scale) / scale;
    text = (Object.is(rounded, -0) ? 0 : rounded).toFixed(decimals);
  }
  if (unit !== 's')
    return `${text}${unit === 'deg' ? '°' : ` ${unitSymbol(unit, lengthUnit)}`}`;
  // Seconds drop trailing zeros ("0.5 s", "2e-100 s"), in the number's own
  // short form while that keeps every digit (15 significant at most). Text
  // toFixed already wrote in exponent form (1e21 and up) is kept as it is.
  if (text.includes('e')) return `${text} s`;
  const significant = text
    .replace(/^-/, '')
    .replace('.', '')
    .replace(/^0+|0+$/g, '').length;
  return significant <= 15
    ? `${Number(text)} s`
    : `${text.includes('.') ? text.replace(/\.?0+$/, '') : text} s`;
}

/** A joint's current values on one line; a rigid joint has none to show. */
export function jointValueSummary(
  kind: AssemblyJointKind,
  values: readonly number[],
  lengthUnit: UnitSystem = 'mm'
): string {
  const units = ASSEMBLY_JOINT_DOFS[kind];
  if (units.length === 0) return 'Fixed';
  return units
    .map((unit, index) =>
      formatAssemblyValue(values[index] ?? 0, unit, lengthUnit)
    )
    .join(' · ');
}

const ROUND_SOURCES: readonly AssemblyFrameSourceKind[] = [
  'circle',
  'cylinder'
];

/**
 * The joint type the two picks suggest: round onto round turns, flat onto
 * flat locks, a straight edge slides, anything else turns.
 */
export function suggestJointKind(
  moving: AssemblyFrameSourceKind | null | undefined,
  target: AssemblyFrameSourceKind | null | undefined
): AssemblyJointKind {
  if (!moving || !target) return 'revolute';
  if (ROUND_SOURCES.includes(moving) && ROUND_SOURCES.includes(target))
    return 'revolute';
  if (moving === 'plane' && target === 'plane') return 'rigid';
  if (moving === 'line' || target === 'line') return 'slider';
  return 'revolute';
}

export function unsolvedReasonText(reason: AssemblyUnsolvedReason): string {
  if (reason === 'stale-source') return 'A part has a stale source';
  return reason === 'loop'
    ? 'Closes a loop, which is not solved yet'
    : 'Both ends are grounded, so it cannot move';
}

/** The DOF chip in the panel header. */
export function assemblyStatusChip(
  set: AssemblySet,
  solution: AssemblySolution
): { label: string; tone: 'ok' | 'warning' } {
  // Plain words, not degrees of freedom: what the user needs to act on.
  if (set.components.length === 0) return { label: 'Empty', tone: 'ok' };
  if (solution.grounded === 0)
    return { label: 'Nothing fixed', tone: 'warning' };
  if (solution.unsolved.size > 0)
    return {
      label: `${solution.unsolved.size} can’t move`,
      tone: 'warning'
    };
  if (set.joints.length === 0) return { label: 'No joints yet', tone: 'ok' };
  return { label: 'Ready', tone: 'ok' };
}

/** Components whose body (and every body made from it) is gone. */
export function missingBodyComponents(
  set: AssemblySet,
  bodyByComponent: ReadonlyMap<string, BodyId | null>
): string[] {
  return set.components
    .filter((c) => bodyByComponent.get(c.id) === null)
    .map((c) => c.id);
}

/** The joint value an Animate sweep drives: the first one with a range. */
export function sweepDof(
  joint: Pick<AssemblyJoint, 'kind' | 'limits'>
): number | null {
  const count = ASSEMBLY_JOINT_DOFS[joint.kind].length;
  for (let dof = 0; dof < count; dof += 1)
    if (jointSweepRange(joint, dof)) return dof;
  return null;
}

/** Why a joint cannot be animated, or null when it can. */
export function sweepUnavailableReason(
  joint: Pick<AssemblyJoint, 'kind' | 'limits'>
): string | null {
  if (ASSEMBLY_JOINT_DOFS[joint.kind].length === 0)
    return 'A rigid joint has no motion to play.';
  if (sweepDof(joint) === null)
    return 'Set limits on this slide to give it a range to play.';
  return null;
}

/** A starting limit for a value that has none: around where it is now. */
export function defaultLimit(
  unit: AssemblyDofUnit,
  value: number,
  lengthUnit: UnitSystem = 'mm'
): AssemblyDofLimit {
  const [min, max] =
    unit === 'deg' ? [-90, 90] : [0, assemblyLengthScale(lengthUnit).limit];
  return { min: Math.min(min, value), max: Math.max(max, value) };
}

/** The slider's travel: the limit, else a turn either way or ±100 mm (4 in). */
export function sliderRange(
  unit: AssemblyDofUnit,
  limit: AssemblyDofLimit | null | undefined,
  value: number,
  lengthUnit: UnitSystem = 'mm'
): AssemblyDofLimit {
  if (limit && limit.max > limit.min) return limit;
  if (unit === 'deg')
    return { min: Math.min(-180, value), max: Math.max(180, value) };
  const reach = assemblyLengthScale(lengthUnit).limit;
  return {
    min: Math.min(-reach, value - reach),
    max: Math.max(reach, value + reach)
  };
}

/** A slider's range input: its own ends and the step it moves in. */
export interface SliderTrack extends AssemblyDofLimit {
  step: number | 'any';
}

/**
 * The range input for a slider travelling `range` in `step`s: its ends
 * widened to whole steps from zero. A browser keeps a range input on the
 * step grid its `min` starts, so a span that is no whole number of steps
 * (a gear pair's −32.398…43 mm) left End a fraction of a step short of the
 * maximum (#2180). On this grid both ends are a step, and
 * {@link sliderTrackValue} maps each back to the exact limit. A span that
 * fits in one step has no step between its ends to show a value at, so it
 * runs between the exact limits without a grid.
 */
export function sliderTrack(
  range: AssemblyDofLimit,
  step: number
): SliderTrack {
  // Whole steps from zero to a limit, rounded outward.
  const stepsTo = (value: number, outward: (steps: number) => number) => {
    const steps = value / step;
    const whole = Math.round(steps);
    // A limit already on the grid (2, 0.3) stays put, not a step out.
    return Math.abs(steps - whole) < 1e-9 ? whole : outward(steps);
  };
  const min = stepsTo(range.min, Math.floor);
  const max = stepsTo(range.max, Math.ceil);
  if (max - min < 2) return { ...range, step: 'any' };
  return { min: onStep(min * step), max: onStep(max * step), step };
}

/**
 * A step's position without float noise (0.30000000000000004 is 0.3), to
 * the 15 digits a double keeps (100000000.9999 m on a 0.1 mm grid).
 */
function onStep(value: number): number {
  return Number(value.toPrecision(15)) || 0;
}

/**
 * A value the slider landed on: an end of its track is the exact limit,
 * even one the browser reports a rounding short of it (End on a slide to
 * 0.07000000000000002 mm lands on 0.07).
 */
export function sliderTrackValue(
  landed: number,
  range: AssemblyDofLimit,
  track: SliderTrack
): number {
  const noise = Math.max(
    (track.max - track.min) * 1e-9,
    Math.max(Math.abs(track.min), Math.abs(track.max)) * 1e-14
  );
  // Never as far as half a step: the step beside an end is not the end
  // (199999.9999 m on a 0…200000 m slide).
  const near = track.step === 'any' ? noise : Math.min(noise, track.step / 2);
  if (landed >= track.max - near) return range.max;
  if (landed <= track.min + near) return range.min;
  return Math.min(range.max, Math.max(range.min, landed));
}

/**
 * Where the slider's thumb shows a value. A browser rounds the thumb to the
 * nearest step: a limit between steps would show a step short (123.2° at
 * 123°), and a value within half a step of an end would show at that end,
 * where End (or Home) moves nothing. So a value at a limit sits at that end
 * of the track, and any other at least a step inside it.
 */
export function sliderTrackPosition(
  value: number,
  range: AssemblyDofLimit,
  track: SliderTrack
): number {
  if (value >= range.max) return track.max;
  if (value <= range.min) return track.min;
  if (track.step === 'any') return value;
  return Math.min(
    onStep(track.max - track.step),
    Math.max(onStep(track.min + track.step), value)
  );
}

/** A stored name: trimmed and within the schema's length. */
export function assemblyName(name: string, fallback: string): string {
  const trimmed = name.trim().slice(0, MAX_ASSEMBLY_NAME_LENGTH).trim();
  return trimmed || fallback;
}

/** "Position 1", "Position 2"…: the next unused position name. */
export function nextPositionName(set: AssemblySet | undefined): string {
  const names = new Set((set?.positions ?? []).map((p) => p.name));
  for (let n = 1; ; n += 1)
    if (!names.has(`Position ${n}`)) return `Position ${n}`;
}

// ── Animate preferences ─────────────────────────────────────────────────
//
// How the Inspector's Animate controls play a joint, shared with the
// panel's small play buttons and the Space key so all three play the same
// way. Per session only: a preference, not document content.

export interface AnimatePrefs {
  mode: AssemblyPlayback;
  sweepS: number;
}

export const ANIMATE_MODES: readonly {
  mode: AssemblyPlayback;
  label: string;
}[] = [
  { mode: 'once', label: 'Once' },
  { mode: 'loop', label: 'Loop' },
  { mode: 'ping-pong', label: 'Back and forth' }
];

/** One set of named speeds wherever a sweep's speed is chosen. */
export const ANIMATE_SPEEDS: readonly { sweepS: number; label: string }[] = [
  { sweepS: 3, label: 'Slow · 3 s' },
  { sweepS: 1.5, label: 'Normal · 1.5 s' },
  { sweepS: 0.75, label: 'Fast · 0.75 s' },
  { sweepS: 0.4, label: 'Faster · 0.4 s' }
];

let animatePrefs: AnimatePrefs = { mode: 'ping-pong', sweepS: 1.5 };
const animateListeners = new Set<() => void>();

export function getAnimatePrefs(): AnimatePrefs {
  return animatePrefs;
}

export function setAnimatePrefs(partial: Partial<AnimatePrefs>): void {
  animatePrefs = { ...animatePrefs, ...partial };
  for (const listener of animateListeners) listener();
}

export function useAnimatePrefs(): AnimatePrefs {
  return useSyncExternalStore(
    (listener) => {
      animateListeners.add(listener);
      return () => animateListeners.delete(listener);
    },
    () => animatePrefs,
    () => animatePrefs
  );
}
