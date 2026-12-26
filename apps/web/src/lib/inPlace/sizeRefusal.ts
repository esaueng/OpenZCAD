import {
  convertLength,
  displayLengthName,
  documentDisplayUnits,
  type ProjectDocument
} from '@openzcad/shared';
import { formatShownLength } from '../displayUnits';
import { formatNumber } from '../model';

/**
 * A fillet's or chamfer's refusal as its command bar reads it. The exact
 * kernel's sentence is unit-free and opens with the feature's own name
 * ('Feature "Fillet": Fillet could not be created on 1 selected edge with
 * radius 50. Try a smaller radius: radius 6.25 builds here.'), which the bar
 * titled "Fillet" repeated and left the user to retype the size it named.
 */

/** The size a refused blend names as one that builds, when it names one. */
export interface SmallerSize {
  dimension: 'radius' | 'distance';
  size: number;
}

/**
 * Some `Feature "<name>": ` lead, removed for display only. The name is
 * the user's and can hold quotes and `": ` (`Rough": Chamfer could not be
 * created … with distance 2.`), so this can stop inside it: text it leaves
 * is never given units (`withoutFeatureLead`).
 */
const ANY_FEATURE_LEAD = /^Feature "(?:[^"]|"(?!:\s))*":\s*/u;
/**
 * A size as the adapter quotes it, which is how JavaScript prints a number:
 * plain, or in exponent notation for a very small or large one ("1.5e-9",
 * "1e+21"). Matched whole, so the unit never lands inside the exponent.
 */
const SIZE = String.raw`-?\d+(?:\.\d+)?(?:e[+-]?\d+)?`;
/** A size that already has a document unit after it is left alone. */
const NO_UNIT_YET = String.raw`(?!\s+(?:mm|cm|m|in)\b)`;
const BUILDS_HERE = new RegExp(
  String.raw`Try a smaller (radius|distance): \1 (${SIZE}) builds here\.`,
  'u'
);
/**
 * The adapter's own sentence, from its first word: "Chamfer could not be
 * created on 1 selected edge with distance 0.5." Anchored, so a number in
 * text the user wrote (a feature name the lead above could not strip) is
 * never mistaken for the refused size. A size ends at a space, at the end,
 * or at a full stop that ends the sentence: never at the decimal point of
 * "1.5e-9".
 */
const LEAD = String.raw`^([A-Z][a-z]+ could not be created on (?:the selected closed edge|\d+ selected (?:closed )?edges?) with (radius|distance) )(${SIZE})`;
const ADAPTER_SENTENCE = new RegExp(LEAD, 'u');
/** The refused size, where it has no unit yet. */
const BARE_REFUSED_SIZE = new RegExp(
  String.raw`${LEAD}${NO_UNIT_YET}(?=\s|$|\.(?!\d))`,
  'u'
);
/** The size that builds, where it has no unit yet ("0.985 builds here."). */
const BARE_QUOTED_SIZE = new RegExp(
  String.raw`(: (radius|distance) )(${SIZE}) builds here\.`,
  'u'
);

/** The proved size in a refusal ("radius 6.25 builds here"), if any. */
export function smallerSizeIn(refusal: string): SmallerSize | null {
  const match = BUILDS_HERE.exec(refusal);
  if (!match) return null;
  const size = Number(match[2]);
  return Number.isFinite(size) && size > 0
    ? { dimension: match[1] as SmallerSize['dimension'], size }
    : null;
}

/**
 * A refusal without its `Feature "<name>": ` lead, and whether what is left
 * is the adapter's own text. It is when the lead was removed as the known
 * feature name, exactly, or when there was no lead at all. A lead removed
 * any other way may have stopped inside a name that holds `": `, leaving
 * the user's words in front, so that text is shown but never given units.
 */
export function withoutFeatureLead(
  refusal: string,
  featureName?: string | null
): { text: string; adapterText: boolean } {
  if (featureName != null) {
    const lead = `Feature "${featureName}": `;
    if (refusal.startsWith(lead)) {
      return { text: refusal.slice(lead.length), adapterText: true };
    }
  }
  const text = refusal.replace(ANY_FEATURE_LEAD, '');
  return { text, adapterText: text === refusal };
}

/**
 * A refused Shell's wall limit ("… Use a wall thinner than 14."), where it
 * has no unit yet. Anchored to the end of the product's own sentence
 * (`shellWallFillsSection`), which nothing the user wrote is part of.
 */
const BARE_WALL_LIMIT = new RegExp(
  String.raw`^(This wall fills a round section of the body, so no opening is left through it\. Use a wall thinner than )(${SIZE})\.$`,
  'u'
);
/**
 * The wall a refused Shell was built at instead ("… A wall of 13.986 builds
 * with the same openings."), where it has no unit yet. The whole of the
 * product's own sentence (`shellThinnerWallBuilds`), for the same reason.
 */
const BARE_WALL_THAT_BUILDS = new RegExp(
  String.raw`^(Shell cannot build this wall thickness yet\. A wall of )(${SIZE})( builds with the same openings\.)$`,
  'u'
);
/**
 * The wall as thick as a fillet at the opening, where it has no unit yet: the
 * whole of `shellFilletAtOpening`. A lower limit, because a wall a hair
 * thinner is refused again.
 */
const BARE_WALL_AS_THICK_AS_FILLET = new RegExp(
  String.raw`^(This wall is thinner than a fillet or other rounded face that runs smoothly into the open face, which Shell cannot build yet\. A wall of )(${SIZE})( builds with the same openings\.)$`,
  'u'
);

/**
 * A solid offset's inside round limit ("A bore or inside round of radius
 * 2.5 would close at this offset. Enter an offset below 2.5 to keep it."),
 * where it has no unit yet. The whole of the product's own sentence
 * (`solidOffsetCollapse`), for the same reason; both figures are the radius
 * the kernel reported.
 */
const BARE_ROUND_COLLAPSE = new RegExp(
  String.raw`^(A (?:bore or inside round|spherical pocket|rounded groove or inside round) of radius )(${SIZE})( would close at this offset\. Enter an offset below )(${SIZE})( to keep it\.)$`,
  'u'
);

/**
 * A gear's thin-tip or thin-rim advice (`raiseGearWarnings`): "The tooth
 * tips are thin (0.0846124 wide)." or "The rim under the teeth is thin
 * (0.51)." Every gear type (spur, helical, internal, rack, bevel, worm and
 * wheel) raises the same two sentences. Matched whole, since it is the
 * adapter's own text.
 */
const BARE_GEAR_THICKNESS = new RegExp(
  String.raw`^(The (?:tooth tips are|rim under the teeth is) thin \()(${SIZE})((?: wide)?\)\.)$`,
  'u'
);

/**
 * A face move's fillet travel limit ("The fillet of radius 2 beside this
 * face would run off the round wall it meets past 17.5. Try a smaller
 * offset. …"), where it has no unit yet. The whole of the product's own
 * sentence (`blendLeavesWallSentence`), for the same reason. The limit is
 * signed like the move.
 */
const BARE_BLEND_LEAVES_WALL = new RegExp(
  String.raw`^(The fillet of radius )(${SIZE})( beside this face would run off the (?:round )?wall it meets past )(${SIZE})(\. Try a smaller offset\. For more travel, edit or remove the fillet in History\.)$`,
  'u'
);

/**
 * A Path pattern's fit (`pathPatternFitProblem`): "8 copies 25 apart need
 * 175 of path, and the path is 173.664 long …", and the tool's seam
 * warning (`pathPatternFitWarning`): "Copy 9 would land on the original
 * where the path starts: 9 copies 25.708 apart go exactly once round the
 * 205.664 path, …". Their lengths are bare stored-unit figures, matched
 * from the sentence's first word.
 */
const BARE_PATH_FIT = new RegExp(
  String.raw`^(\d+ copies )(${SIZE})( apart need )(${SIZE})( of path, and the path is )(${SIZE})(?= long)`,
  'u'
);
const BARE_PATH_SEAM = new RegExp(
  String.raw`^(Copy \d+ would land on the original where the path starts: \d+ copies )(${SIZE})( apart go exactly once round the )(${SIZE})(?= path,)`,
  'u'
);

/**
 * A Path pattern's fit warning with each length in the display unit, named,
 * when the document shows another unit than it stores (#3208); otherwise,
 * or given a bare unit name, as it is. The reach and the path's length keep
 * the digits that tell them apart (`refusalSizeText`).
 */
export function pathFitWithUnit(text: string, unit: RefusalSizeUnit): string {
  if (typeof unit === 'string' || documentDisplayUnits(unit) === unit.units)
    return text;
  const fit = BARE_PATH_FIT.exec(text);
  const among = fit ? [fit[4]!, fit[6]!] : [];
  const shown = (size: string) => refusalSizeText(size, unit, among);
  return text
    .replace(
      BARE_PATH_FIT,
      (
        _,
        a: string,
        spacing: string,
        b: string,
        reach: string,
        c: string,
        length: string
      ) => `${a}${shown(spacing)}${b}${shown(reach)}${c}${shown(length)}`
    )
    .replace(
      BARE_PATH_SEAM,
      (_, a: string, spacing: string, b: string, length: string) =>
        `${a}${shown(spacing)}${b}${shown(length)}`
    );
}

/**
 * A gear's thin-tip or thin-rim advice with its amount as `unit` shows it,
 * and any other text as it is. Unlike the other sizes, this one takes the
 * unit even where the feature lead could not be removed as a known name
 * (saved warnings reopened without their record): the sentence is matched
 * from its first character to its last and holds no quote, so no text a
 * feature name left in front of it can match.
 */
export function gearAdviceWithUnit(
  text: string,
  unit: RefusalSizeUnit
): string {
  return text.replace(
    BARE_GEAR_THICKNESS,
    (_, lead: string, size: string, tail: string) =>
      `${lead}${reportedLengthText(size, unit)}${tail}`
  );
}

/**
 * How a refusal's sizes are shown. The adapter quotes them in the
 * document's stored unit. A document writes each in its display unit
 * (`documentDisplayUnits`), converted with `formatShownLength`, so an inch
 * view of a millimetre model reads `0.5 in`, never `12.7 mm`. A bare unit
 * name is put after the size as quoted.
 */
export type RefusalSizeUnit =
  string | Pick<ProjectDocument, 'units' | 'displayUnits'>;

/**
 * `value` as `formatNumber` writes it, with `extra` more digits: the same
 * notation, so a size keeps its magnitude. A very small or large length
 * stays in exponent notation with more significant digits (5.0001e-5);
 * any other gets more decimals (0.50004), without float noise.
 */
function preciseNumberText(value: number, extra: number): string {
  const abs = Math.abs(value);
  if (abs !== 0 && (abs >= 1e7 || abs < 1e-3))
    return value.toExponential(3 + extra);
  const number = Number(value.toFixed(3 + extra));
  return String(Object.is(number, -0) ? 0 : number);
}

/**
 * One quoted stored-unit size as `unit` shows it, with its unit. `among` is
 * every size the same refusal quotes (`quotedBlendSizes`). A size that
 * differs from one of them is given the digits that keep the two apart:
 * a refusal at 12.701 mm whose retry at 12.699 mm builds reads 0.50004 in
 * and 0.49996 in, not "0.5 in" twice, so the size it offers is never one a
 * user could retype and get the refused size back.
 */
export function refusalSizeText(
  size: string,
  unit: RefusalSizeUnit,
  among: readonly string[] = []
): string {
  if (typeof unit === 'string') return `${size} ${unit}`;
  const shown = documentDisplayUnits(unit);
  // Shown in its own unit, the size keeps the adapter's digits.
  if (shown === unit.units) return `${size} ${displayLengthName(shown)}`;
  const value = Number(size);
  const others = among
    .map(Number)
    .filter((other) => Number.isFinite(other) && other !== value);
  const toShown = (stored: number) => convertLength(stored, unit.units, shown);
  const mine = toShown(value);
  // Compared as the numbers they read as, not as text: "0.001 m" and
  // "1.000e-3 m" are different strings for the same figure.
  const apart = (written: (shownValue: number) => string) => {
    const figure = Number(written(mine));
    return others.every((other) => Number(written(toShown(other))) !== figure);
  };
  if (apart(formatNumber)) return formatShownLength(value, unit.units, shown);
  for (let extra = 1; extra <= 14; extra += 1) {
    const written = (shownValue: number) =>
      preciseNumberText(shownValue, extra);
    if (apart(written)) return `${written(mine)} ${displayLengthName(shown)}`;
  }
  // No precision tells them apart in the display unit: the adapter's own
  // stored-unit digits still do, so the sizes never read alike.
  return `${size} ${displayLengthName(unit.units)}`;
}

/**
 * An amount the adapter reports (a gear's thin tip or rim) as `unit` shows
 * it, with its unit. Converted, it reads as `formatNumber` writes any other
 * length (1.024 in), except that an amount its three places would misstate
 * by more than 0.05% gets the digits that state it: a 0.0846 mm tip reads
 * 0.00333 in, not 0.003 in, and a 0.51 mm rim 0.02008 in, not 0.02 in.
 * Shown in its own unit, the adapter's digits stay.
 */
export function reportedLengthText(
  size: string,
  unit: RefusalSizeUnit
): string {
  if (typeof unit === 'string') return `${size} ${unit}`;
  const shown = documentDisplayUnits(unit);
  if (shown === unit.units) return `${size} ${displayLengthName(shown)}`;
  const value = convertLength(Number(size), unit.units, shown);
  const name = displayLengthName(shown);
  const close = (written: string) =>
    Math.abs(Number(written) - value) <= Math.abs(value) * 5e-4;
  const plain = formatNumber(value);
  if (close(plain)) return `${plain} ${name}`;
  for (let extra = 1; extra <= 14; extra += 1) {
    const written = preciseNumberText(value, extra);
    if (close(written)) return `${written} ${name}`;
  }
  return `${size} ${displayLengthName(unit.units)}`;
}

/**
 * A limit in display units, rounded toward the permitted side (below an
 * upper bound or above a lower Total bound). Rounded to the nearest
 * display digit a converted limit can read above it: a 12.69 mm bore is
 * 0.49961 in, which `formatNumber` writes as 0.5 in, and 0.4999 in still
 * closes it. A figure that would round up is given more digits until it
 * does not (0.4996 in). Shown in its own unit, the adapter's digits stay.
 */
export function refusalLimitText(
  size: string,
  unit: RefusalSizeUnit,
  direction: 'upper' | 'lower' = 'upper'
): string {
  if (typeof unit === 'string') return `${size} ${unit}`;
  const shown = documentDisplayUnits(unit);
  if (shown === unit.units) return `${size} ${displayLengthName(shown)}`;
  const limit = convertLength(Number(size), unit.units, shown);
  const written = boundedLimitNumber(limit, direction);
  return written === null
    ? `${size} ${displayLengthName(unit.units)}`
    : `${written} ${displayLengthName(shown)}`;
}

/** A measured limit already in display units, rounded into the permitted range. */
export function boundedLimitNumber(
  limit: number,
  direction: 'upper' | 'lower'
): string | null {
  // Above it by no more than float noise in the conversion is not above it:
  // 4.7675999999999994 mm is 0.0047676 m.
  const under = (written: string) =>
    (direction === 'upper'
      ? Number(written) - limit
      : limit - Number(written)) <=
    Math.abs(limit) * 1e-12;
  const plain = formatNumber(limit);
  if (under(plain)) return plain;
  for (let extra = 1; extra <= 14; extra += 1) {
    const written = preciseNumberText(limit, extra);
    if (under(written)) return written;
  }
  return null;
}

/**
 * The bare sizes a blend refusal's adapter sentence quotes, in order: the
 * refused one and the one that builds. Empty for any other text.
 */
export function quotedBlendSizes(adapterText: string): string[] {
  if (!ADAPTER_SENTENCE.test(adapterText)) return [];
  return [
    BARE_REFUSED_SIZE.exec(adapterText)?.[3],
    BARE_QUOTED_SIZE.exec(adapterText)?.[3]
  ].filter((size): size is string => size !== undefined);
}

/**
 * The document's unit after each size the adapter's blend sentence quotes:
 * the refused one and the one that builds, each on its own, and neither
 * when it already has a unit. Only text that opens with that sentence is
 * changed, so pass the adapter's own text (`withoutFeatureLead`). A refused
 * Shell's wall limit, and the wall it was built at instead, take the unit
 * the same way, as does the thickness a gear's thin-tip or thin-rim advice
 * reports. Given the document, each size is written in its display
 * unit (`RefusalSizeUnit`). A Path pattern's fit takes a unit only where
 * the display unit differs (`pathFitWithUnit`).
 */
export function blendSizesWithUnit(
  adapterText: string,
  unit: RefusalSizeUnit
): string {
  if (BARE_WALL_LIMIT.test(adapterText)) {
    return adapterText.replace(
      BARE_WALL_LIMIT,
      (_, lead: string, size: string) =>
        `${lead}${refusalLimitText(size, unit)}.`
    );
  }
  if (BARE_ROUND_COLLAPSE.test(adapterText)) {
    return adapterText.replace(
      BARE_ROUND_COLLAPSE,
      (
        _,
        lead: string,
        radius: string,
        middle: string,
        limit: string,
        tail: string
      ) =>
        // The radius is the limit, so both read as the same safe figure.
        `${lead}${refusalLimitText(radius, unit)}${middle}${refusalLimitText(limit, unit)}${tail}`
    );
  }
  if (BARE_GEAR_THICKNESS.test(adapterText)) {
    return gearAdviceWithUnit(adapterText, unit);
  }
  if (BARE_BLEND_LEAVES_WALL.test(adapterText)) {
    return adapterText.replace(
      BARE_BLEND_LEAVES_WALL,
      (
        _,
        lead: string,
        radius: string,
        middle: string,
        limit: string,
        tail: string
      ) =>
        // The travel is a limit: its magnitude is never shown past the
        // stored one, whichever way the face moves.
        `${lead}${refusalSizeText(radius, unit)}${middle}${
          limit.startsWith('-')
            ? `-${refusalLimitText(limit.slice(1), unit)}`
            : refusalLimitText(limit, unit)
        }${tail}`
    );
  }
  if (BARE_WALL_THAT_BUILDS.test(adapterText)) {
    return adapterText.replace(
      BARE_WALL_THAT_BUILDS,
      (_, lead: string, size: string, tail: string) =>
        `${lead}${refusalSizeText(size, unit)}${tail}`
    );
  }
  if (BARE_WALL_AS_THICK_AS_FILLET.test(adapterText)) {
    return adapterText.replace(
      BARE_WALL_AS_THICK_AS_FILLET,
      (_, lead: string, size: string, tail: string) =>
        `${lead}${refusalLimitText(size, unit, 'lower')}${tail}`
    );
  }
  if (!ADAPTER_SENTENCE.test(adapterText))
    return pathFitWithUnit(adapterText, unit);
  const among = quotedBlendSizes(adapterText);
  return adapterText
    .replace(
      BARE_REFUSED_SIZE,
      (_, lead: string, _dimension: string, size: string) =>
        `${lead}${refusalSizeText(size, unit, among)}`
    )
    .replace(
      BARE_QUOTED_SIZE,
      (_, lead: string, _dimension: string, size: string) =>
        `${lead}${refusalSizeText(size, unit, among)} builds here.`
    );
}

/**
 * The adapter's smaller-size advice (`BlendRefusalAdvice.reason`): "Radius
 * 50 is too large here; radius 6.25 builds." Matched whole, since it is the
 * adapter's own sentence and nothing the user wrote is part of it.
 */
const ADVICE_SENTENCE = new RegExp(
  String.raw`^(Radius|Distance) (${SIZE}) is too large here; (radius|distance) (${SIZE}) builds\.$`,
  'u'
);

/** The refused and proven sizes a smaller-size advice quotes, or empty. */
export function adviceSizes(reason: string): string[] {
  const match = ADVICE_SENTENCE.exec(reason);
  return match ? [match[2]!, match[4]!] : [];
}

/**
 * The smaller-size advice with each size as `unit` shows it, kept apart
 * from each other (`refusalSizeText`). Any other text is left as it is.
 */
export function adviceWithUnit(reason: string, unit: RefusalSizeUnit): string {
  const among = adviceSizes(reason);
  if (among.length === 0) return reason;
  return reason.replace(
    ADVICE_SENTENCE,
    (
      _,
      Dimension: string,
      refused: string,
      dimension: string,
      proven: string
    ) =>
      `${Dimension} ${refusalSizeText(refused, unit, among)} is too large here; ${dimension} ${refusalSizeText(proven, unit, among)} builds.`
  );
}

/**
 * The refusal without the feature name the bar's title already gives, and
 * with the document's unit after every size it quotes. Units are written
 * only into the adapter's own text: pass the refusing feature's name when
 * the caller knows it, or a lead the name may have spoofed leaves the sizes
 * bare.
 */
export function blendRefusalText(
  refusal: string,
  unit: RefusalSizeUnit | null,
  featureName?: string | null
): string {
  const { text, adapterText } = withoutFeatureLead(refusal, featureName);
  return unit && adapterText ? blendSizesWithUnit(text, unit) : text;
}
