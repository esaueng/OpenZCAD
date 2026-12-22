/**
 * Compares a replay with its pinned result and says, in the terms of the
 * project, what a mismatch means. Pure: no kernel, no files.
 */
import type { Pin } from './pins';
import type { Landing, ReferenceResult, ReplayResult } from './replay';

/** Relative tolerance on a final body volume, as in the STEP corpus. */
export const VOLUME_RTOL = 1e-6;
/**
 * Whether two landings are one face or edge. This separates entities, it does
 * not grade geometry: a centroid moves by up to about the 0.01 sampling
 * deflection when the kernel tessellates differently, and the area of a
 * freeform face is itself a tessellation estimate. No two faces or edges of a
 * stored project are this alike.
 */
const SIZE_RTOL = 1e-4;
const POINT_TOLERANCE = 0.02;
/** On a datum point, document units: it is computed, not sampled. */
const DATUM_TOLERANCE = 1e-6;

const within = (a: number, b: number, tolerance: number) =>
  Math.abs(a - b) <= tolerance;
/** A list short of a value differs: a cut-down pin must not compare less. */
const allWithin = (a: number[], b: number[], tolerance: number) =>
  a.length === b.length &&
  a.every((value, index) => within(value, b[index]!, tolerance));

function sameLanding(a: Landing, b: Landing): boolean {
  const keys = Object.keys(a.carrier);
  return (
    a.kind === b.kind &&
    a.type === b.type &&
    within(a.size, b.size, SIZE_RTOL * Math.max(a.size, b.size)) &&
    allWithin(a.point, b.point, POINT_TOLERANCE) &&
    keys.length === Object.keys(b.carrier).length &&
    keys.every((key) => {
      const [left, right] = [a.carrier[key], b.carrier[key]].map((value) =>
        value === undefined ? [] : [value].flat()
      ) as [number[], number[]];
      return allWithin(left, right, POINT_TOLERANCE);
    })
  );
}

const describeLanding = ({ kind, type, size, point }: Landing): string =>
  `${type} ${kind} of ${kind === 'face' ? 'area' : 'length'} ${size.toFixed(4)} at (${point
    .map((value) => value.toFixed(3))
    .join(', ')})`;
const describeLandings = (on: Landing[]): string =>
  on.map(describeLanding).join(' and ') || 'nothing';

function referenceProblem(
  expected: ReferenceResult | undefined,
  actual: ReferenceResult | undefined
): string | null {
  if (!expected)
    return `is not pinned; it resolved by ${actual!.how} to ${describeLandings(actual!.on)}`;
  if (!actual) return 'is pinned, but the document no longer stores it';
  if (actual.how.startsWith('lost') && !expected.how.startsWith('lost'))
    return `LOST (${actual.how.slice('lost: '.length)}); it was the ${describeLandings(expected.on)}`;
  const same =
    expected.on.length === actual.on.length &&
    expected.on.every((landing) =>
      actual.on.some((other) => sameLanding(landing, other))
    );
  if (!same)
    return `MOVED to the ${describeLandings(actual.on)}; it was the ${describeLandings(expected.on)}`;
  if (expected.how !== actual.how)
    return `resolves by "${actual.how}", not "${expected.how}"`;
  return null;
}

type PlainHashes = ReplayResult['hashes'][string];

/** Hashes that `hashes` holds more often than `others` does. */
function surplus(hashes: number[], others: number[]): number[] {
  const count = (list: number[], hash: number) =>
    list.filter((other) => other === hash).length;
  return [...new Set(hashes)].filter(
    (hash) => count(hashes, hash) > count(others, hash)
  );
}

/**
 * Both directions fail: a pinned hash that is gone is a lost pick, and a hash
 * the table does not hold is one nothing would notice losing.
 */
function hashProblems(
  body: string,
  expected: PlainHashes | undefined,
  actual: PlainHashes | undefined
): string[] {
  if (!expected) return [`body ${body}: its hashes are not pinned`];
  if (!actual)
    return [`body ${body}: is gone, and with it every hash it was saved with`];
  return (['faces', 'edges'] as const).flatMap((kind) => {
    const now = actual[kind];
    const gone = surplus(expected[kind], now);
    const unpinned = surplus(now, expected[kind]);
    if (gone.length > 0)
      return [
        `body ${body}: ${gone.length} of ${expected[kind].length} ${kind} no longer answer to the hash they were saved with (${gone.join(', ')}), so any pick stored as one of these hashes is lost`
      ];
    return unpinned.length > 0
      ? [
          `body ${body}: ${unpinned.length} of ${now.length} ${kind} answer to a hash that is not pinned (${unpinned.join(', ')})`
        ]
      : [];
  });
}

function listProblem(
  what: string,
  expected: string[],
  actual: string[]
): string[] {
  return JSON.stringify(expected) === JSON.stringify(actual)
    ? []
    : [
        `${what}: expected ${expected.length ? expected.join(' | ') : 'none'}, got ${actual.length ? actual.join(' | ') : 'none'}`
      ];
}

const keysOf = (...records: object[]): string[] => [
  ...new Set(records.flatMap((record) => Object.keys(record)))
];

/** One line per difference; empty when the replay matches its pins. */
export function replayProblems(
  expected: ReplayResult,
  actual: ReplayResult
): string[] {
  const problems = [
    ...listProblem('rebuild warnings', expected.warnings, actual.warnings),
    ...listProblem('proposed repairs', expected.repairs, actual.repairs)
  ];
  for (const holder of keysOf(expected.references, actual.references)) {
    const problem = referenceProblem(
      expected.references[holder],
      actual.references[holder]
    );
    if (problem) problems.push(`stored reference ${holder}: ${problem}`);
  }
  for (const body of keysOf(expected.hashes, actual.hashes))
    problems.push(
      ...hashProblems(body, expected.hashes[body], actual.hashes[body])
    );
  for (const body of keysOf(expected.volumes, actual.volumes)) {
    const [from, to] = [expected.volumes[body], actual.volumes[body]];
    if (from === undefined || to === undefined)
      problems.push(`body ${body}: ${to === undefined ? 'is gone' : 'is new'}`);
    else if (!within(from, to, VOLUME_RTOL * Math.abs(from)))
      problems.push(`body ${body}: volume ${to}, was ${from}`);
  }
  const [placed, now] = [expected.datums ?? {}, actual.datums ?? {}];
  for (const datum of keysOf(placed, now)) {
    const [from, to] = [placed[datum], now[datum]];
    if (!from || !to)
      problems.push(`datum ${datum}: ${to ? 'is not pinned' : 'is gone'}`);
    else if (!allWithin(from, to, DATUM_TOLERANCE))
      problems.push(
        `datum ${datum}: MOVED to (${to.join(', ')}); it was at (${from.join(', ')})`
      );
  }
  return problems;
}

const PIN_KEYS = ['document', 'hashOnly', 'kernel', 'saved'];
const HASH_ONLY_KEYS = ['references', 'repairs', 'volumes', 'warnings'];

/**
 * What a table entry lacks or holds beyond its shape. Without this, a field
 * nobody reads could stand in for one that was dropped.
 */
export function pinProblems(pin: Pin): string[] {
  const shape = (what: string, value: object, keys: string[]) =>
    listProblem(
      `${what} fields`,
      [...keys].sort(),
      Object.keys(value)
        .filter((key) => what === 'pin' || key !== 'datums')
        .sort()
    );
  const incomplete = [
    ...shape('pin', pin, PIN_KEYS),
    ...(pin.saved
      ? shape('pin.saved', pin.saved, [...HASH_ONLY_KEYS, 'hashes'])
      : []),
    ...(pin.hashOnly ? shape('pin.hashOnly', pin.hashOnly, HASH_ONLY_KEYS) : [])
  ];
  if (incomplete.length > 0) return incomplete;
  return Object.entries(pin.saved.hashes).flatMap(([body, hashes]) =>
    shape(`pin.saved.hashes ${body}`, hashes, ['edges', 'faces'])
  );
}

/** The failure a person reads in the kernel update's CI run. */
export function failureText(title: string, problems: string[]): string {
  return [
    `Saved project "${title}" no longer rebuilds as it was saved:`,
    ...problems.map((problem) => `  - ${problem}`),
    '',
    'Users have projects like this one. A stored reference that is lost or',
    'lands somewhere else is a COMPATIBILITY BREAK in projects they already',
    'saved, not a stale baseline. Do not re-bless it to turn a kernel update',
    'green: that needs the maintainer\'s decision. See "Golden references" in',
    'test/parity/README.md.'
  ].join('\n');
}
