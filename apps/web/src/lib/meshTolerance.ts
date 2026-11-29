/**
 * #2080: a mesh's measured deviation against the limit it was asked for, as
 * a result of its own beside watertightness. Every value here is in
 * millimetres, the space the export dialog's quality presets and the
 * printability check's measurement are both stated in.
 */

/** A checked mesh over its limit that the user chose to export anyway. */
export interface MeshToleranceOverrun {
  /** The largest measured deviation, mm. */
  measured: number;
  /** The chord deviation the export was asked to stay within, mm. */
  limit: number;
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
  limit
}: MeshToleranceOverrun): string {
  return `Its measured deviation, ${formatDeviationOver(measured, limit)} mm, exceeds the ${limit} mm allowed; you accepted it before exporting.`;
}

/** The activity card's clause for the same mesh. */
export function meshToleranceOverrunClause({
  measured,
  limit
}: MeshToleranceOverrun): string {
  return `deviation ${formatDeviationOver(measured, limit)} mm over the ${limit} mm allowed`;
}
