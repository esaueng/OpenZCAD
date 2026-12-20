import type { BodyClashVerdict, UnitSystem, Vector3 } from '@openzcad/shared';
import { formatMeasuredQuantity, formatNumber } from '../model';
import { unitLabel } from '../measurements';

export type InterferenceTone = 'interference' | 'unknown' | 'contact' | 'clear';

export interface InterferenceVerdictText {
  tone: InterferenceTone;
  /** Short value beside the pair: "125 mm³", "Touching", "Clear". */
  value: string;
  /** The witness, in words, shown under a picked pair. */
  detail: string;
}

function point(p: Vector3, unit: string): string {
  return `(${formatNumber(p.x)}, ${formatNumber(p.y)}, ${formatNumber(p.z)}) ${unit}`;
}

/**
 * The interior witness, as a claim that holds as printed. The kernel
 * classified exactly this point strictly inside both parts, and nothing
 * carries how far inside, so a rounded copy is no such point: in a 0.0004 mm
 * overlap X = 9.9998 printed as 10, the first part's face (#2293). Where the
 * usual three decimals give back the same number, they are printed alone;
 * otherwise the claim is made of the shortest decimal that reads back as
 * the classified point, with the rounded copy beside it marked as about.
 */
function witness(p: Vector3, unit: string): string {
  const coordinates = [p.x, p.y, p.z];
  const rounded = point(p, unit);
  if (coordinates.every((value) => Number(formatNumber(value)) === value)) {
    return `Inside both at ${rounded}.`;
  }
  const exact = coordinates.map((value) => String(value)).join(', ');
  return `Inside both at (${exact}) ${unit}, about ${rounded}.`;
}

/**
 * AS04 wording for one pair's exact verdict. Every figure says where it came
 * from: an exact intersection, an exact difference, or a certified distance,
 * and an unmeasured value is never shown as zero.
 */
export function describeInterference(
  verdict: BodyClashVerdict,
  units: UnitSystem
): InterferenceVerdictText {
  const length = unitLabel('length', units);
  const volume = unitLabel('volume', units);
  if (verdict.kind === 'interference') {
    const measured =
      verdict.volume === null
        ? null
        : `${formatMeasuredQuantity(verdict.volume)} ${volume}`;
    const value =
      measured === null
        ? 'Overlap'
        : verdict.complete
          ? measured
          : `≥ ${measured}`;
    const parts: string[] = [];
    if (measured !== null) {
      parts.push(
        `${verdict.complete ? '' : 'At least '}${measured} shared, measured by an exact ${
          verdict.proof === 'intersect' ? 'intersection' : 'difference'
        }.`
      );
    } else {
      parts.push(
        'The kernel could not measure the shared volume; a point inside both parts proves they overlap.'
      );
    }
    if (verdict.bounds) {
      const { min, max } = verdict.bounds;
      parts.push(
        `Overlap region ${formatNumber(max.x - min.x)} × ${formatNumber(
          max.y - min.y
        )} × ${formatNumber(max.z - min.z)} ${length}.`
      );
    }
    if (verdict.point) {
      parts.push(witness(verdict.point, length));
    }
    return { tone: 'interference', value, detail: parts.join(' ') };
  }
  if (verdict.kind === 'unknown') {
    return {
      tone: 'unknown',
      value: 'Unknown',
      detail: `Not checked exactly: ${verdict.message.replace(/[.\s]+$/, '')}. This pair is not reported as clear.`
    };
  }
  if (verdict.touching === true) {
    return {
      tone: 'contact',
      value: 'Touching',
      detail: verdict.closest
        ? `The parts meet without overlapping, at ${point(verdict.closest[0], length)}.`
        : 'The parts meet without overlapping.'
    };
  }
  if (verdict.distance !== null) {
    const gap = `${formatNumber(verdict.distance)} ${length}`;
    return {
      tone: 'clear',
      value: `${gap} gap`,
      detail: verdict.closest
        ? `Certified minimum distance ${gap}, between ${point(
            verdict.closest[0],
            length
          )} and ${point(verdict.closest[1], length)}.`
        : `Certified minimum distance ${gap}.`
    };
  }
  return {
    tone: 'clear',
    value: 'Clear',
    detail:
      verdict.atLeast !== null
        ? `No shared volume; at least ${formatNumber(verdict.atLeast)} ${length} apart.`
        : verdict.touching === null
          ? 'No shared volume. Whether the parts touch is not certified on these surfaces.'
          : 'No shared volume.'
  };
}

function plural(count: number, one: string, many = `${one}s`) {
  return `${count} ${count === 1 ? one : many}`;
}

/** Sentence case, for a clause that leads the line. */
function capitalize(text: string) {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** "1 pair overlaps", "3 pairs of parts overlap". */
function overlapping(count: number, ofParts = false) {
  const noun = `${count === 1 ? 'pair' : 'pairs'}${ofParts ? ' of parts' : ''}`;
  return `${count} ${noun} ${count === 1 ? 'overlaps' : 'overlap'}`;
}

export interface InterferenceSummaryText {
  /** The section's own line, above the pairs. */
  headline: string;
  /** The workspace status message when the check finishes. */
  status: string;
}

/**
 * AS04 one-line summary of the static check. It checks the saved joint
 * values, the rest position, and says so: a study, a scrub or a sweep's
 * "Show" can pose the view somewhere else, where the parts may well clash
 * (#2154). "No parts overlap" is a claim about every pair, so it is made only
 * when every pair was decided. An undecided pair or a part with no geometry
 * leads the line, ahead of "no overlap found among the other pairs": a toast
 * cut short to one line, or a listener who stops early, keeps what was not
 * decided and never a clearance alone.
 */
export function describeInterferenceSummary(summary: {
  interfering: number;
  unknown: number;
  missing: number;
}): InterferenceSummaryText {
  const unchecked = [
    summary.unknown > 0
      ? `${plural(summary.unknown, 'pair')} could not be checked exactly`
      : '',
    summary.missing > 0
      ? `${plural(summary.missing, 'part')} had no geometry to check`
      : ''
  ]
    .filter(Boolean)
    .join(' and ');
  if (summary.interfering > 0) {
    const rest = unchecked ? `; ${unchecked}` : '';
    return {
      headline: `${overlapping(summary.interfering)} at the rest position${rest}.`,
      status: `Interference: ${overlapping(summary.interfering, true)} at the rest position${rest}.`
    };
  }
  if (unchecked)
    return {
      headline: `${capitalize(unchecked)}; no overlap found among the other pairs at the rest position.`,
      status: `Interference: ${unchecked}; no overlap found among the other pairs at the rest position.`
    };
  return {
    headline: 'No parts overlap at the rest position.',
    status: 'Interference: no parts overlap at the rest position.'
  };
}

/**
 * The section's own line while its result is out of date. It is the live
 * region a screen reader reads, so it leads with that and never repeats the
 * old result's clearance as if it held now.
 */
export const INTERFERENCE_OUTDATED_HEADLINE =
  'Out of date. Check again for the parts as they are now.';
export const SWEEP_OUTDATED_HEADLINE =
  'Out of date. Sweep again for the motion and parts as they are now.';

/**
 * A provisional result (`AssemblyInterferenceReport.provisional`) that is
 * not `unbuilt`: the check ran while a part's geometry was
 * still loading (a text font, an imported file), so that part may have
 * been checked as a stand-in. It is never read out as the model's result,
 * and never taken for the pairs a sweep leaves at rest. Also said of a
 * result posted while the view drew a pinned part from a build that waited
 * on a font or a file, or had still to draw it.
 */
export const INTERFERENCE_PROVISIONAL_HEADLINE =
  'Not final. A part was still loading. Check again for the parts as they are now.';
export const SWEEP_PROVISIONAL_HEADLINE =
  'Not final. A part was still loading. Sweep again for the parts as they are now.';
/** The note under a provisional result, where an out-of-date one says so. */
export const INTERFERENCE_PROVISIONAL_NOTE =
  'Not final: a part was still loading (a font or an imported file), so it may have been checked as a stand-in.';
export const INTERFERENCE_PROVISIONAL_STATUS =
  'Interference: a part was still loading during the check. Check again.';
export const SWEEP_PROVISIONAL_STATUS =
  'Interference through motion: a part was still loading during the check. Sweep again.';

/**
 * A provisional result nothing was loading for (`unbuilt`): a feature failed to build
 * (or built a shape the build refused), so the part it belongs to is what
 * was there before it, or nothing. Checking again changes nothing until
 * the feature builds, so the wording asks for that first.
 */
export const INTERFERENCE_UNBUILT_HEADLINE =
  'Not final. A feature did not build, so a part may be a stand-in. Fix it, then check again.';
export const SWEEP_UNBUILT_HEADLINE =
  'Not final. A feature did not build, so a part may be a stand-in. Fix it, then sweep again.';
export const INTERFERENCE_UNBUILT_NOTE =
  'Not final: a feature did not build, so its part may have been checked as it was before that feature, or not at all.';
export const INTERFERENCE_UNBUILT_STATUS =
  'Interference: a feature did not build, so the result is not final. Fix it, then check again.';
export const SWEEP_UNBUILT_STATUS =
  'Interference through motion: a feature did not build, so the result is not final. Fix it, then sweep again.';

/**
 * What a result that is not final says, or null for a final one. `report`
 * is the check's own word (`provisional`, `unbuilt`). `rows` is the view's
 * (`InterferenceRows.notFinal`), as it stood when the result was posted: a
 * pinned part on screen was not the clean build of the model, so the
 * result, whatever the check built, is not of the parts shown. Anything
 * still loading, on either side, leads: checking again may settle it.
 * `rows` is `loading` only for a row still to land or one that waited on a
 * font or a file, never for a feature that failed for the document's own
 * reasons, so that failure (on either side) asks for a fix and is not
 * told to check again.
 */
export function describeNotFinal(
  kind: 'check' | 'sweep',
  report: { provisional?: true; unbuilt?: true } | null | undefined,
  rows: 'loading' | 'unbuilt' | null = null
): { headline: string; note: string; status: string } | null {
  if (!report?.provisional && !rows) return null;
  const loading =
    rows === 'loading' ||
    (report?.provisional === true && report.unbuilt !== true);
  if (loading)
    return {
      headline:
        kind === 'check'
          ? INTERFERENCE_PROVISIONAL_HEADLINE
          : SWEEP_PROVISIONAL_HEADLINE,
      note: INTERFERENCE_PROVISIONAL_NOTE,
      status:
        kind === 'check'
          ? INTERFERENCE_PROVISIONAL_STATUS
          : SWEEP_PROVISIONAL_STATUS
    };
  return {
    headline:
      kind === 'check' ? INTERFERENCE_UNBUILT_HEADLINE : SWEEP_UNBUILT_HEADLINE,
    note: INTERFERENCE_UNBUILT_NOTE,
    status:
      kind === 'check' ? INTERFERENCE_UNBUILT_STATUS : SWEEP_UNBUILT_STATUS
  };
}

/** Said beside a static result while the view is posed somewhere else. */
export const INTERFERENCE_OTHER_POSITION =
  'The view shows another position, which this check does not cover.';

/**
 * The workspace status when a check returns after its inputs changed. The
 * result is of parts that are no longer what the model holds, so its summary
 * is never posted as if it were current; the panel marks it out of date.
 */
export const INTERFERENCE_OUTDATED_STATUS =
  'Interference: the parts or their positions changed during the check. Check again.';
export const SWEEP_OUTDATED_STATUS =
  'Interference through motion: the parts, their motion or the model changed during the check. Sweep again.';

/** Said under a pair the motion holds in one pose away from its rest pose. */
export const SWEEP_HELD_NOTE =
  'The motion holds these parts in one position, away from where they rest. It was checked once, and the result stands for the whole motion.';

/**
 * The sweep's caption when the motion moves no pair: it held them in one
 * pose, checked once, and sampled no positions along the motion (#3057).
 */
export const SWEEP_HELD_CAPTION =
  'Checked once: the motion holds the parts in one position for its whole length, so that result stands for every position. No positions along the motion were sampled.';

/** Said under a pair the motion leaves at rest, decided by the static check. */
export const SWEEP_REST_NOTE =
  'The motion leaves these parts where they rest. This result is from the check of the rest position above, and stands for the whole motion.';

/**
 * A swept pair's undecided positions, for its details: where (the first few,
 * already formatted) and why, in the check's own words, so a configuration
 * row that could not be built is named with its part (#2388).
 */
export function describeSweepUnknown(
  /** The positions to list. */
  positions: readonly string[],
  /** Whether more positions are undecided than those listed. */
  more: boolean,
  reasons: readonly string[]
): string {
  const where = `Not checked exactly at ${positions.join(', ')}${more ? ', …' : ''}`;
  const why = reasons
    .map((reason) => reason.replace(/[.\s]+$/, ''))
    .filter(Boolean)
    .join('; ');
  return why
    ? `${where}: ${why}. Not reported as clear there.`
    : `${where}; not reported as clear there.`;
}

/**
 * AS04 one-line summary of a sweep. "No overlap at the positions checked"
 * is a claim about every pair of parts at every one of them, so it is made
 * only when each was decided: a pair unknown somewhere (at every position,
 * for a pair the kernel cannot intersect), a part with no geometry, or a
 * pair the motion leaves at rest that no current static check covers
 * (`unchecked`) is counted in the same line, never left to the rows below
 * it (#2183). It leads the line, ahead of "no overlap found among the other
 * pairs", so a toast cut short to one line still says it.
 */
export function describeSweepSummary(
  counts: {
    overlapping: number;
    unknown: number;
    unknownEverywhere: number;
    onlyUnknown: {
      positions: number;
      checked: number;
      once?: 'held' | 'rest';
    } | null;
    missing: number;
    unchecked: number;
  },
  /** Positions checked, refinements included. */
  checked: number,
  /** The motion, as the picker names it. */
  motion: string,
  /**
   * The motion moves no pair: it holds them in one pose, checked once
   * (`AssemblySweepReport.heldOnly`), so no positions were sampled (#3057).
   */
  heldOnly = false
): InterferenceSummaryText {
  const undecided =
    counts.unknown === 0
      ? ''
      : counts.onlyUnknown?.once === 'held'
        ? '1 pair could not be checked exactly where the motion holds it'
        : counts.onlyUnknown?.once === 'rest'
          ? '1 pair could not be checked exactly where the motion leaves it at rest'
          : counts.onlyUnknown
            ? counts.onlyUnknown.positions >= counts.onlyUnknown.checked
              ? `1 pair could not be checked exactly at any of its ${plural(counts.onlyUnknown.checked, 'position')}`
              : `1 pair could not be checked exactly at ${counts.onlyUnknown.positions} of its ${plural(counts.onlyUnknown.checked, 'position')}`
            : `${counts.unknown} pairs could not be checked exactly at ${
                counts.unknownEverywhere === counts.unknown
                  ? 'any position'
                  : 'some positions'
              }`;
  const unchecked = [
    undecided,
    counts.missing > 0
      ? `${plural(counts.missing, 'part')} had no geometry to check`
      : '',
    counts.unchecked > 0
      ? `${plural(counts.unchecked, 'pair')} the motion leaves at rest ${
          counts.unchecked === 1 ? 'was' : 'were'
        } not checked`
      : ''
  ]
    .filter(Boolean)
    .join(' and ');
  if (counts.overlapping > 0) {
    const rest = unchecked ? `; ${unchecked}` : '';
    return {
      headline: `${overlapping(counts.overlapping)} along the motion${rest}.`,
      status: `Interference through motion: ${overlapping(counts.overlapping, true)} along ${motion}${rest}.`
    };
  }
  if (heldOnly) {
    if (unchecked)
      return {
        headline: `${capitalize(unchecked)}; no overlap found among the other pairs where the motion holds them, checked once.`,
        status: `Interference through motion: ${unchecked}; no overlap found among the other pairs where ${motion} holds them, checked once.`
      };
    return {
      headline: 'No overlap where the motion holds the parts, checked once.',
      status: `Interference through motion: no overlap where ${motion} holds the parts, checked once.`
    };
  }
  if (unchecked)
    return {
      headline: `${capitalize(unchecked)}; no overlap found among the other pairs at the ${plural(checked, 'position')} checked.`,
      status: `Interference through motion: ${unchecked}; no overlap found among the other pairs at ${plural(checked, 'position')} checked along ${motion}.`
    };
  return {
    headline: `No overlap at the ${plural(checked, 'position')} checked.`,
    status: `Interference through motion: no overlap at ${plural(checked, 'position')} checked along ${motion}.`
  };
}

/**
 * A part's name in a result, with the configuration row it was checked in
 * when that is not the model's own: "Plate (Wide)" (#2388).
 */
export function checkedPartName(
  name: string,
  configuration: { rowName: string } | undefined
): string {
  return configuration ? `${name} (${configuration.rowName})` : name;
}
