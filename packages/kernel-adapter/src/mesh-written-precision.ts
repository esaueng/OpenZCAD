import type { MeshExportFormat } from './exact-shape-utils';

/**
 * #2858: the precision a mesh file stores each vertex coordinate at, in the
 * unit it is written in, so the mesh check measures the corners the file
 * holds rather than the float32 ones only some formats store.
 *
 * - `float32`: binary STL, binary PLY and glTF narrow every coordinate to
 *   float32. So does the ASCII STL of more than one solid, written from the
 *   float32 grouped tessellation (`writeAsciiStl`).
 * - `six-decimals`: OBJ writes `{:.6}` (Remus `obj::write_obj`).
 * - `three-mf`: 3MF writes `{:.6}` too, except that a solid whose mesh has a
 *   triangle with area but a squared area that is not a normal float64 is
 *   written whole at round-trip precision (Remus
 *   `threemf::write_finite_vertices`).
 * - `float64`: the ASCII STL of one solid writes the shortest round-trip
 *   text of each float64 (Remus `stl::write_ascii_vertex`).
 */
export type MeshWrittenPrecision =
  'float32' | 'six-decimals' | 'three-mf' | 'float64';

/**
 * The precision `format` writes a body's corners at. `file` describes the
 * file the body is written in: how many solids it holds and whether a mesh
 * reference is among its bodies (then ASCII STL writes every body from
 * float32 meshes, as binary STL does).
 */
export function meshWrittenPrecision(
  format: MeshExportFormat,
  file: { solidCount: number; referenceMesh: boolean }
): MeshWrittenPrecision {
  switch (format) {
    case 'obj':
      return 'six-decimals';
    case '3mf':
      return 'three-mf';
    case 'stl-ascii':
      return file.solidCount === 1 && !file.referenceMesh
        ? 'float64'
        : 'float32';
    case 'stl-binary':
    case 'ply':
    case 'glb':
      return 'float32';
  }
}

/** Rust's `format!("{value:.6}")`, read back as the nearest float64. */
function sixDecimals(value: number): number {
  // Both round the exact binary value to six decimals; no float64 lies
  // exactly halfway, and from 1e21 up neither has a fractional digit left.
  return Number(value.toFixed(6));
}

/**
 * The corners `precision` stores for one solid's float64 tessellation:
 * `positions` and `indices` as the grouped tessellation returns them.
 */
export function writtenMeshPositions(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  precision: MeshWrittenPrecision
): Float64Array {
  const exact = Float64Array.from(positions);
  switch (precision) {
    case 'float64':
      return exact;
    case 'float32':
      return exact.map(Math.fround);
    case 'six-decimals':
      return exact.map(sixDecimals);
    case 'three-mf':
      return threeMfWritesRoundTrip(exact, indices)
        ? exact
        : exact.map(sixDecimals);
  }
}

/**
 * Whether the 3MF writer switches this solid's mesh to round-trip
 * coordinates: some triangle has area (`triangleHasExactArea`, the filter
 * the writer applies first) while its float64 squared cross product is not
 * a normal number, which six decimals could write as zero.
 */
export function threeMfWritesRoundTrip(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>
): boolean {
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const corner = (k: number) => {
      const vertex = indices[t + k]!;
      return [
        positions[vertex * 3]!,
        positions[vertex * 3 + 1]!,
        positions[vertex * 3 + 2]!
      ] as const;
    };
    const a = corner(0);
    const b = corner(1);
    const c = corner(2);
    const ux = b[0] - a[0];
    const uy = b[1] - a[1];
    const uz = b[2] - a[2];
    const vx = c[0] - a[0];
    const vy = c[1] - a[1];
    const vz = c[2] - a[2];
    const x = uy * vz - uz * vy;
    const y = uz * vx - ux * vz;
    const z = ux * vy - uy * vx;
    const areaSquared = x * x + y * y + z * z;
    if (!isNormal(areaSquared) && triangleHasExactArea(a, b, c)) return true;
  }
  return false;
}

/** Rust's `f64::is_normal`: finite, nonzero and not subnormal. */
function isNormal(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) >= 2 ** -1022;
}

/** The largest set-bit span `triangle_has_area` can decide. */
const MAX_SPAN = 800;

const view = new DataView(new ArrayBuffer(8));

/**
 * A finite, non-negative float64 as an integer significand and the binary
 * exponent of its lowest bit (Remus `set_bit_range`); zero has a zero
 * significand.
 */
function significandOf(value: number): { significand: bigint; unit: number } {
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  return exponent === 0
    ? { significand: fraction, unit: -1074 }
    : { significand: fraction | (1n << 52n), unit: exponent - 1075 };
}

function trailingZeros(value: bigint): number {
  let count = 0;
  while ((value & 1n) === 0n) {
    value >>= 1n;
    count += 1;
  }
  return count;
}

function bitLength(value: bigint): number {
  return value.toString(2).length;
}

/**
 * Remus `triangle_has_area`, exactly: false for a non-finite corner, for
 * coordinates all zero or spanning more than 800 binades, and otherwise
 * whether any of the three projected signed areas is nonzero, computed in
 * exact integer arithmetic.
 */
export function triangleHasExactArea(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number]
): boolean {
  const coords = [a, b, c];
  if (!coords.flat().every(Number.isFinite)) return false;
  let top = -Infinity;
  let lo = Infinity;
  const parts = coords.map((point) =>
    point.map((value) => {
      const part = significandOf(Math.abs(value));
      if (part.significand !== 0n) {
        top = Math.max(top, part.unit + bitLength(part.significand) - 1);
        lo = Math.min(lo, part.unit + trailingZeros(part.significand));
      }
      return { ...part, negative: value < 0 };
    })
  );
  if (lo === Infinity || top - lo > MAX_SPAN) return false;
  // Every coordinate as an exact integer multiple of 2^lo.
  const [p, q, r] = parts.map((point) =>
    point.map(({ significand, unit, negative }) => {
      // Shifting right drops only trailing zeros: `lo` is no higher than
      // this coordinate's lowest set bit.
      const scaled =
        unit >= lo
          ? significand << BigInt(unit - lo)
          : significand >> BigInt(lo - unit);
      return negative ? -scaled : scaled;
    })
  ) as [bigint[], bigint[], bigint[]];
  return (
    [
      [1, 2],
      [2, 0],
      [0, 1]
    ] as const
  ).some(
    ([u, v]) =>
      (p[u]! - r[u]!) * (q[v]! - r[v]!) - (p[v]! - r[v]!) * (q[u]! - r[u]!) !==
      0n
  );
}
