import type { MeshExportFormat } from './exact-shape-utils';
import { measureMeshDeviation } from './export-units';
import type { RemusKernel } from './remus-runtime';

/**
 * #2858: the precision a mesh file stores each vertex coordinate at, in the
 * unit it is written in, so the mesh check measures the corners the file
 * holds rather than the float32 ones only some formats store.
 *
 * - `float32`: binary STL, binary PLY and glTF narrow every coordinate to
 *   float32. So does the ASCII STL of more than one solid, written from the
 *   float32 grouped tessellation (`writeAsciiStl`).
 * - `six-decimals`: OBJ and 3MF write `{:.6}` (Remus `obj::write_obj`,
 *   `threemf::write_finite_vertices`).
 * - `float64`: the ASCII STL of one solid writes the shortest round-trip
 *   text of each float64 (Remus `stl::write_ascii_vertex`). So does 3MF for
 *   a solid with a facet whose squared area underflows.
 */
export type MeshWrittenPrecision = 'float32' | 'six-decimals' | 'float64';

/**
 * The precisions `format` may write a body's corners at. `file` describes
 * the file the body is written in: how many solids it holds and whether a
 * mesh reference is among its bodies (then ASCII STL writes every body from
 * float32 meshes, as binary STL does). 3MF is both of its encodings: which
 * one a solid gets turns on the writer's own rounding of tiny facet areas,
 * so the check measures each and keeps the worse.
 */
export function meshWrittenPrecision(
  format: MeshExportFormat,
  file: { solidCount: number; referenceMesh: boolean }
): MeshWrittenPrecision[] {
  switch (format) {
    case 'obj':
      return ['six-decimals'];
    case '3mf':
      return ['six-decimals', 'float64'];
    case 'stl-ascii':
      return [
        file.solidCount === 1 && !file.referenceMesh ? 'float64' : 'float32'
      ];
    case 'stl-binary':
    case 'ply':
    case 'glb':
      return ['float32'];
  }
}

/**
 * The distinct precisions a body is stored at across `formats`. Without
 * formats, float32: the coarsest any writer stores.
 */
export function meshWrittenPrecisions(
  formats: readonly MeshExportFormat[] | undefined,
  file: { solidCount: number; referenceMesh: boolean }
): MeshWrittenPrecision[] {
  return [
    ...new Set(
      (formats ?? ['stl-binary']).flatMap((format) =>
        meshWrittenPrecision(format, file)
      )
    )
  ];
}

/**
 * The worst of `measure` over the corners each of `precisions` stores.
 * `float64` gives the same tessellation's float64 corners (see
 * {@link groupedFloat64Positions}). Without them a text precision is
 * bounded instead: its deviation at the float32 corners plus the farthest a
 * written point can sit from its float32 counterpart
 * ({@link float32Slack}), since a distance moves no more than its point.
 */
export function worstWrittenDeviation<R extends { maxDeviation: number }>(
  precisions: readonly MeshWrittenPrecision[],
  float32: Float32Array,
  float64: () => Float64Array | null,
  measure: (positions: ArrayLike<number>) => R
): R {
  const exact = precisions.some((p) => p !== 'float32') ? float64() : null;
  let worst: R | null = null;
  for (const precision of precisions) {
    let result: R;
    if (precision === 'float32') result = measure(float32);
    else if (exact) result = measure(writtenMeshPositions(exact, precision));
    else {
      const bounded = measure(float32);
      result = {
        ...bounded,
        maxDeviation: bounded.maxDeviation + float32Slack(float32, precision)
      };
    }
    if (!worst || result.maxDeviation > worst.maxDeviation) worst = result;
  }
  if (!worst) throw new Error('No mesh precision to measure.');
  return worst;
}

/**
 * An upper bound on the distance between a point of the float32 mesh and
 * the same point as `precision` writes it, when the float64 corners are not
 * at hand. Per coordinate, float32 sits within 2^-24 of the float64 value
 * relative (plus half its smallest subnormal), and six decimals within half
 * a millionth of it (plus the rounding of reading the decimal back); a
 * centroid or edge midpoint moves no more than its corners. Doubled terms
 * and the √3 of three coordinates keep the bound strict.
 */
export function float32Slack(
  float32: ArrayLike<number>,
  precision: Exclude<MeshWrittenPrecision, 'float32'>
): number {
  let largest = 0;
  for (let i = 0; i < float32.length; i += 1)
    largest = Math.max(largest, Math.abs(float32[i]!));
  const perCoordinate =
    largest * 2 ** -22 + 2 ** -148 + (precision === 'six-decimals' ? 1e-6 : 0);
  return Math.sqrt(3) * perCoordinate;
}

/**
 * The mesh check's deviation of one solid's grouped tessellation from its
 * exact faces (`measureMeshDeviation`), at the corners each of `precisions`
 * stores, worst kept. In the solid's own (export) unit.
 */
export function measureWrittenDeviation(
  kernel: RemusKernel,
  solid: number,
  grouped: {
    positions: Float32Array;
    indices: Uint32Array;
    faceOffsets: Uint32Array;
  },
  precisions: readonly MeshWrittenPrecision[],
  tolerance: { deflection: number; angular: number | null }
): ReturnType<typeof measureMeshDeviation> {
  const faces = kernel.getSolidFaces(solid);
  return worstWrittenDeviation(
    precisions,
    grouped.positions,
    () => groupedFloat64Positions(kernel, solid, grouped, tolerance),
    (positions) =>
      measureMeshDeviation({
        positions,
        indices: grouped.indices,
        faceOffsets: grouped.faceOffsets,
        faces,
        isPlanar: (face) => kernel.getSurfaceType(face) === 'plane',
        distance: (x, y, z, face) =>
          kernel.pointToFaceDistance(x, y, z, face)[0] ?? 0
      })
  );
}

/**
 * The float64 corners of a solid's grouped tessellation, which the float32
 * binary mesh (`grouped`) narrows. Null, so the check keeps the float32
 * corners (the coarsest any writer stores), when the float64 tessellation
 * is not that same mesh.
 */
export function groupedFloat64Positions(
  kernel: {
    tessellateSolidGrouped(
      solid: number,
      deflection: number,
      angular?: number | null
    ): unknown;
  },
  solid: number,
  grouped: { positions: Float32Array; indices: Uint32Array },
  tolerance: { deflection: number; angular: number | null }
): Float64Array | null {
  const raw = kernel.tessellateSolidGrouped(
    solid,
    tolerance.deflection,
    tolerance.angular
  );
  const mesh = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
    positions?: unknown;
    indices?: unknown;
  } | null;
  if (!mesh || !Array.isArray(mesh.positions) || !Array.isArray(mesh.indices))
    return null;
  const positions = Float64Array.from(mesh.positions as number[]);
  const indices = mesh.indices as number[];
  if (
    positions.length !== grouped.positions.length ||
    indices.length !== grouped.indices.length ||
    positions.some((value, i) => Math.fround(value) !== grouped.positions[i]) ||
    indices.some((value, i) => value !== grouped.indices[i])
  )
    return null;
  return positions;
}

const view = new DataView(new ArrayBuffer(8));

/**
 * Rust's `format!("{value:.6}")`, read back as the nearest float64. Both
 * round the exact binary value; on an exact tie (a dyadic value such as
 * 0.0078125) `toFixed` rounds away from zero and Rust to the even digit.
 */
export function sixDecimals(value: number): number {
  const fixed = Number(value.toFixed(6));
  const magnitude = Math.abs(value);
  // Zero keeps its sign: Rust writes -0 as `-0.000000`.
  if (magnitude === 0) return value;
  if (!Number.isFinite(magnitude)) return fixed;
  view.setFloat64(0, magnitude);
  const bits = view.getBigUint64(0);
  const exponent = Number(bits >> 52n);
  const fraction = bits & ((1n << 52n) - 1n);
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n);
  const shift = BigInt((exponent === 0 ? 1 : exponent) - 1075);
  if (shift >= 0n) return fixed;
  // Twice the value in millionths: an odd integer exactly on a tie.
  const doubled = significand * 2_000_000n;
  const unit = 1n << -shift;
  if (doubled % unit !== 0n || ((doubled / unit) & 1n) === 0n) return fixed;
  const below = (doubled / unit - 1n) / 2n;
  const even = (below & 1n) === 0n ? below : below + 1n;
  const digits = even.toString().padStart(7, '0');
  return Number(
    `${value < 0 ? '-' : ''}${digits.slice(0, -6)}.${digits.slice(-6)}`
  );
}

/** The corners `precision` stores for one solid's float64 tessellation. */
export function writtenMeshPositions(
  positions: ArrayLike<number>,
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
  }
}
