/**
 * #2080: a mesh's measured deviation against the limit it was asked for, as
 * a result of its own beside watertightness. Every value here is in
 * millimetres, the space the export dialog's quality presets and the
 * printability check's measurement are both stated in.
 */

import type {
  BodyMeshOverlap,
  MeshQualityReport
} from '@openzcad/kernel-adapter/exact';
import type { UnitSystem } from '@openzcad/shared';

/** A checked mesh over its limit that the user chose to export anyway. */
export interface MeshToleranceOverrun {
  /** The largest measured deviation, mm. */
  measured: number;
  /** The chord deviation the export was asked to stay within, mm. */
  limit: number;
  /**
   * The export unit the user approved the overrun in. The write uses this,
   * not whatever the preference reads by the time the file is built.
   */
  units?: UnitSystem;
  /**
   * Which files measured worst, when a package meshes in more than one
   * unit: "STL (binary) in centimeters".
   */
  where?: string;
}

/** The smallest chord deviation the dialog will mesh at, mm. */
export const MESH_DEFLECTION_MIN = 0.001;

/** How many tighter meshes one Refine tries before it gives up. */
export const MESH_REFINE_ATTEMPTS = 3;

/** A deviation as the dialog shows it: three decimals, or two digits. */
export function formatDeviation(value: number): string {
  if (value === 0) return '0';
  return value >= 0.01 ? value.toFixed(3) : value.toPrecision(2);
}

/**
 * A deviation over its limit, with as many digits as it takes to read as
 * over it: 0.0804 mm against 0.08 mm is "0.0804", not the "0.080" that
 * would have the sentence say 0.080 exceeds 0.08.
 */
export function formatDeviationOver(value: number, limit: number): string {
  const usual = formatDeviation(value);
  if (Number(usual) > limit) return usual;
  for (let digits = 3; digits <= 15; digits += 1) {
    const text =
      value >= 0.01 ? value.toFixed(digits + 1) : value.toPrecision(digits);
    if (Number(text) > limit) return text;
  }
  return String(value);
}

/**
 * Over the limit as measured, not as rounded for display: 0.0804 mm is
 * over 0.08 mm although three decimals show both as 0.080. A deviation that
 * is the limit itself meets it.
 */
export function exceedsTolerance(measured: number, limit: number): boolean {
  return measured > limit;
}

/**
 * The next, tighter chord deviation to mesh at when a mesh made at
 * `meshDeflection` measured `measured` against `limit`. The mesher treats
 * its deflection as a target, not a bound, so the gap is closed by
 * proportion with a margin (never less than a fifth tighter), rounded to
 * three significant digits so the value reads cleanly. Null once the mesh
 * already fits, or no tighter value is left to try.
 */
export function tighterMeshDeflection(
  meshDeflection: number,
  limit: number,
  measured: number
): number | null {
  if (!exceedsTolerance(measured, limit)) return null;
  if (!(meshDeflection > MESH_DEFLECTION_MIN)) return null;
  const factor = Math.min(0.8, (limit / measured) * 0.9);
  const next = Math.max(
    MESH_DEFLECTION_MIN,
    Number((meshDeflection * factor).toPrecision(3))
  );
  return next < meshDeflection ? next : null;
}

/** The export status's sentence on a mesh exported over its limit. */
export function meshToleranceOverrunNote({
  measured,
  limit,
  where
}: MeshToleranceOverrun): string {
  const files = where ? ` (${where})` : '';
  return `Its measured deviation, ${formatDeviationOver(measured, limit)} mm${files}, exceeds the ${limit} mm allowed; you accepted it before exporting.`;
}

/** The activity card's clause for the same mesh. */
export function meshToleranceOverrunClause({
  measured,
  limit,
  where
}: MeshToleranceOverrun): string {
  const files = where ? ` (${where})` : '';
  return `deviation ${formatDeviationOver(measured, limit)} mm${files} over the ${limit} mm allowed`;
}

/** One unit's check of a package's mesh. */
export interface UnitMeshCheck {
  units: UnitSystem;
  result: MeshQualityReport;
}

const OVERLAP_RANK: Record<BodyMeshOverlap['kind'], number> = {
  touching: 0,
  unknown: 1,
  overlap: 2
};

/**
 * #2367: every unit's overlap pairs, each at its gravest: an overlap or an
 * unknown in one unit's check is never hidden behind another unit whose
 * mesh happened to measure worse. Absent only when no check looked.
 */
function mergedOverlaps(
  checks: readonly UnitMeshCheck[]
): BodyMeshOverlap[] | undefined {
  const reported = checks.flatMap((check) =>
    check.result.overlaps ? [check.result.overlaps] : []
  );
  if (reported.length === 0) return undefined;
  const pairs = new Map<string, BodyMeshOverlap>();
  for (const pair of reported.flat()) {
    const key = `${pair.a}\u0000${pair.b}`;
    const known = pairs.get(key);
    if (
      !known ||
      OVERLAP_RANK[pair.kind] > OVERLAP_RANK[known.kind] ||
      (pair.kind === known.kind &&
        known.volume === null &&
        pair.volume !== null)
    )
      pairs.set(key, pair);
  }
  return [...pairs.values()];
}

/**
 * #2080: a package whose files mesh in more than one unit (glTF in
 * millimetres beside an STL in centimetres) is as good as its worst file.
 * The deviation, and the triangles and bodies shown with it, are the worst
 * unit's; a body is watertight only if it is in every unit, and the check is
 * sampled if any unit's was.
 */
export function worstMeshCheck(checks: readonly UnitMeshCheck[]): {
  result: MeshQualityReport;
  worstUnits: UnitSystem;
} {
  if (checks.length === 0) throw new Error('No mesh check to combine.');
  let worst = checks[0]!;
  for (const check of checks) {
    if (check.result.maxDeviation > worst.result.maxDeviation) worst = check;
  }
  const bodies = worst.result.bodies.map((body) => {
    const same = checks.flatMap((check) =>
      check.result.bodies.filter((other) => other.bodyId === body.bodyId)
    );
    return {
      ...body,
      watertight: same.every((other) => other.watertight),
      boundaryEdges: Math.max(...same.map((other) => other.boundaryEdges)),
      nonManifoldEdges: Math.max(...same.map((other) => other.nonManifoldEdges))
    };
  });
  const overlaps = mergedOverlaps(checks);
  return {
    result: {
      ...worst.result,
      bodies,
      ...(overlaps ? { overlaps } : {}),
      watertight: checks.every((check) => check.result.watertight),
      sampled: checks.some((check) => check.result.sampled)
    },
    worstUnits: worst.units
  };
}

/**
 * The unit a mesh export writes, fixed at the click: the one an accepted
 * overrun was measured and approved in, else the preference as it reads at
 * that moment. Read later (after the export's target solves) a change made
 * meanwhile would write a file in a unit nobody checked.
 */
export function clickedMeshExportUnits(
  overLimit: MeshToleranceOverrun | undefined,
  current: UnitSystem
): UnitSystem {
  return overLimit?.units ?? current;
}
