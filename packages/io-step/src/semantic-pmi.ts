/**
 * #2264: the semantic PMI a STEP file carries, counted from its text.
 *
 * The exact reader builds solids and the product structure; it reads no
 * datum, tolerance or dimension and does not report that it skipped them.
 * An import must not let a successful geometry rebuild imply that a file's
 * tolerancing came with it, so the import counts what the file declares
 * here and says plainly that it was left out.
 *
 * Counted per instance, so a complex instance (`( GEOMETRIC_TOLERANCE(...)
 * POSITION_TOLERANCE() ... )`) is one tolerance. Only an instance's own type
 * names count, never a typed value inside its attributes, and text inside
 * strings and comments is never read as an entity.
 */
import { complexComponents, dataStatements } from './flat-product-names';

/** How much semantic PMI a STEP file declares. */
export interface StepSemanticPmi {
  /** Datum features and datum targets: what a datum is established on. */
  datumFeatures: number;
  /** Geometric tolerances (feature control frames), of every characteristic. */
  geometricTolerances: number;
  /** Semantic size and location dimensions, linear and angular. */
  dimensions: number;
}

const DATUM_FEATURE_TYPES = new Set([
  'DATUM_FEATURE',
  'DATUM_TARGET',
  'PLACED_DATUM_TARGET_FEATURE'
]);

/** GEOMETRIC_TOLERANCE and every characteristic subtype of it. */
const TOLERANCE_TYPES = new Set([
  'GEOMETRIC_TOLERANCE',
  'ANGULARITY_TOLERANCE',
  'CIRCULAR_RUNOUT_TOLERANCE',
  'COAXIALITY_TOLERANCE',
  'CONCENTRICITY_TOLERANCE',
  'CYLINDRICITY_TOLERANCE',
  'FLATNESS_TOLERANCE',
  'LINE_PROFILE_TOLERANCE',
  'PARALLELISM_TOLERANCE',
  'PERPENDICULARITY_TOLERANCE',
  'POSITION_TOLERANCE',
  'ROUNDNESS_TOLERANCE',
  'STRAIGHTNESS_TOLERANCE',
  'SURFACE_PROFILE_TOLERANCE',
  'SYMMETRY_TOLERANCE',
  'TOTAL_RUNOUT_TOLERANCE'
]);

const DIMENSION_TYPES = new Set([
  'DIMENSIONAL_SIZE',
  'DIMENSIONAL_SIZE_WITH_PATH',
  'ANGULAR_SIZE',
  'DIMENSIONAL_LOCATION',
  'DIMENSIONAL_LOCATION_WITH_PATH',
  'DIRECTED_DIMENSIONAL_LOCATION',
  'ANGULAR_LOCATION'
]);

/**
 * Words whose absence from a file proves it declares none of the above (each
 * type name holds one), in upper and lower case: Part 21 readers accept
 * either. Narrow enough that the unit entities every file has
 * (`DIMENSIONAL_EXPONENTS`) do not force a decode.
 */
const NEEDLES = [
  'DATUM_FEATURE',
  'DATUM_TARGET',
  '_TOLERANCE',
  'DIMENSIONAL_SIZE',
  'DIMENSIONAL_LOCATION',
  'ANGULAR_SIZE',
  'ANGULAR_LOCATION'
]
  .flatMap((needle) => [needle, needle.toLowerCase()])
  .map((needle) => Array.from(needle, (char) => char.charCodeAt(0)));

function holds(bytes: Uint8Array, needle: readonly number[]): boolean {
  const first = needle[0]!;
  for (
    let at = bytes.indexOf(first);
    at !== -1 && at + needle.length <= bytes.length;
    at = bytes.indexOf(first, at + 1)
  ) {
    let index = 1;
    while (index < needle.length && bytes[at + index] === needle[index])
      index += 1;
    if (index === needle.length) return true;
  }
  return false;
}

/**
 * False when the file certainly declares no semantic PMI, so a large file
 * without any is never decoded to text for {@link stepSemanticPmi}.
 */
export function mayHoldStepSemanticPmi(bytes: Uint8Array): boolean {
  return NEEDLES.some((needle) => holds(bytes, needle));
}

/**
 * The semantic PMI `text` declares, or null when it declares none. A file
 * that is not valid Part 21 is scanned as far as it reads.
 */
export function stepSemanticPmi(text: string): StepSemanticPmi | null {
  const counts: StepSemanticPmi = {
    datumFeatures: 0,
    geometricTolerances: 0,
    dimensions: 0
  };
  for (const statement of dataStatements(text)) {
    const entity = /^#\d+\s*=\s*(!?[A-Z_][A-Z_0-9]*\s*)?\(([\s\S]*)\)$/i.exec(
      statement
    );
    if (!entity) continue;
    const simple = entity[1]?.trim().toUpperCase();
    const types = simple ? [simple] : [...complexComponents(entity[2]!).keys()];
    if (types.some((type) => DATUM_FEATURE_TYPES.has(type)))
      counts.datumFeatures += 1;
    else if (types.some((type) => TOLERANCE_TYPES.has(type)))
      counts.geometricTolerances += 1;
    else if (types.some((type) => DIMENSION_TYPES.has(type)))
      counts.dimensions += 1;
  }
  return counts.datumFeatures + counts.geometricTolerances + counts.dimensions >
    0
    ? counts
    : null;
}

/**
 * The import's sentence for what it left out, or '' when nothing was:
 * " Its semantic PMI was not imported: 4 datum features and 2 geometric
 * tolerances remain only in the stored source."
 */
export function stepSemanticPmiNotice(pmi: StepSemanticPmi | null): string {
  if (!pmi) return '';
  const parts = [
    [pmi.datumFeatures, 'datum feature', 'datum features'],
    [pmi.geometricTolerances, 'geometric tolerance', 'geometric tolerances'],
    [pmi.dimensions, 'dimension', 'dimensions']
  ] as const;
  const named = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (named.length === 0) return '';
  const list =
    named.length === 1
      ? named[0]!
      : `${named.slice(0, -1).join(', ')} and ${named.at(-1)!}`;
  const total = pmi.datumFeatures + pmi.geometricTolerances + pmi.dimensions;
  return ` Its semantic PMI was not imported: ${list} ${total === 1 ? 'remains' : 'remain'} only in the stored source.`;
}
