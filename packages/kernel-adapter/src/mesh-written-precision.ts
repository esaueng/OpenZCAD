import type { MeshExportFormat } from './exact-shape-utils';
import { measureMeshDeviation } from './export-units';
import { triangleHasArea } from './mesh-export-sanitize';
import { readMeshQuality } from './mesh-quality-read';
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
 * #2926: how a format's writer meshes a solid (Remus at the pinned commit).
 *
 * - `grouped`: the shared-edge-pool tessellation (`tessellateSolidGrouped`):
 *   STL (Remus `stl::write_stl`, or `writeAsciiStl` from
 *   `tessellateSolidGroupedBinary`) and 3MF (`threemf::write_threemf`).
 * - `per-face`: each face meshed on its own (`tessellate::tessellate`, which
 *   `tessellateFace` runs without an angle): OBJ (`obj::write_obj`), PLY
 *   (`ply::write_ply`) and glTF (`gltf::write_glb`). Adjacent faces do not
 *   share boundary samples, so the file can sit farther from the faces than
 *   the grouped mesh does.
 * - `rebuilt`: #2946, with an explicit angle. The writers are handed
 *   mesh-backed solids re-made from the grouped mesh at that angle
 *   (`angularExportSolids`, Remus `importIndexedMesh`), which welds corners
 *   closer than its tolerance and drops the triangles left without area,
 *   and they pass the rest through triangle for triangle
 *   ({@link rebuiltWrittenMesh}).
 */
export type MeshWrittenTessellation = 'grouped' | 'per-face' | 'rebuilt';

/**
 * #2926: a test a triangle passes to be written.
 *
 * - `exact-float64`: Remus's `retain_nondegenerate_triangles`, an exact
 *   nonzero area on the float64 corners, which its STL and 3MF writers apply
 *   ({@link exactTriangleHasArea}).
 * - `float32`, `six-decimals`: the app's own filters on the corners as
 *   stored (`mesh-export-sanitize.ts`, `writeAsciiStl`).
 */
export type MeshWrittenFilter = 'exact-float64' | 'float32' | 'six-decimals';

/** The mesh one format writes for a body: how it is meshed, stored, kept. */
export interface MeshWrittenForm {
  tessellation: MeshWrittenTessellation;
  /** Every precision the corners may be stored at; the check keeps the worst. */
  precisions: MeshWrittenPrecision[];
  /** The filters a triangle passes, all of them, to be written; none: every one. */
  kept: MeshWrittenFilter[];
}

/**
 * The file a body is written in: how many solids it holds and whether a
 * mesh reference is among its bodies (then STL writes every body from
 * float32 meshes in `writeAsciiStl` / `writeBinaryStl`, which keep every
 * triangle).
 */
export interface MeshWrittenFile {
  solidCount: number;
  referenceMesh: boolean;
}

/**
 * #2926: the mesh `format` writes for a body in `file`. 3MF is both of its
 * encodings: which one a solid gets turns on the writer's own rounding of
 * tiny facet areas, so the check measures each and keeps the worse, and
 * counts at six decimals, the encoding every solid without an underflowing
 * facet area gets.
 *
 * Binary STL's count leaves out Remus's float64 filter: a triangle it drops
 * and the float32 sanitizer keeps needs float64-collinear corners that are
 * not collinear at float32, and finding one would cost a second tessellation
 * on every binary check.
 */
export function meshWrittenForm(
  format: MeshExportFormat,
  file: MeshWrittenFile
): MeshWrittenForm {
  switch (format) {
    case 'obj':
      // `obj::write_obj` writes every triangle, degenerate ones included.
      return {
        tessellation: 'per-face',
        precisions: ['six-decimals'],
        kept: []
      };
    case 'ply':
      // `sanitizeBinaryPly` drops the float32 zero-area triangles.
      return {
        tessellation: 'per-face',
        precisions: ['float32'],
        kept: ['float32']
      };
    case 'glb':
      return { tessellation: 'per-face', precisions: ['float32'], kept: [] };
    case '3mf':
      return {
        tessellation: 'grouped',
        precisions: ['six-decimals', 'float64'],
        kept: ['exact-float64', 'six-decimals']
      };
    case 'stl-binary':
      return {
        tessellation: 'grouped',
        precisions: ['float32'],
        kept: file.referenceMesh ? [] : ['float32']
      };
    case 'stl-ascii':
      if (file.referenceMesh)
        // `writeAsciiStl(..., { preserveDegenerate: true })`.
        return { tessellation: 'grouped', precisions: ['float32'], kept: [] };
      return file.solidCount === 1
        ? {
            tessellation: 'grouped',
            precisions: ['float64'],
            kept: ['exact-float64']
          }
        : {
            tessellation: 'grouped',
            precisions: ['float32'],
            kept: ['float32']
          };
  }
}

/**
 * The mesh each of `formats` writes for a body, the first format's first.
 * Without formats, binary STL's: float32, the coarsest any writer stores.
 * With an explicit angle the writers are handed solids re-made from the
 * grouped mesh at that angle (`angularExportSolids`), so every format is
 * measured `rebuilt` (#2946). An STL beside a mesh reference is the one
 * exception: it is written from the grouped mesh at the angle directly
 * (`referenceExportMeshes`), so it stays `grouped`.
 */
export function meshWrittenForms(
  formats: readonly MeshExportFormat[] | undefined,
  file: MeshWrittenFile,
  angular: number | null = null
): MeshWrittenForm[] {
  return (formats ?? ['stl-binary']).map((format) => {
    const form = meshWrittenForm(format, file);
    if (angular === null) return form;
    const direct =
      file.referenceMesh && (format === 'stl-binary' || format === 'stl-ascii');
    return { ...form, tessellation: direct ? 'grouped' : 'rebuilt' };
  });
}

/**
 * The precisions `format` may write a body's corners at. `file` describes
 * the file the body is written in (see {@link meshWrittenForm}).
 */
export function meshWrittenPrecision(
  format: MeshExportFormat,
  file: MeshWrittenFile
): MeshWrittenPrecision[] {
  return meshWrittenForm(format, file).precisions;
}

/**
 * The distinct precisions a body is stored at across `formats`. Without
 * formats, float32: the coarsest any writer stores.
 */
export function meshWrittenPrecisions(
  formats: readonly MeshExportFormat[] | undefined,
  file: MeshWrittenFile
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
 * {@link groupedFloat64Positions}). Without them a text precision cannot be
 * measured, nor bounded from a mesh that may not be the one written, so the
 * check refuses rather than report less than the file holds.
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
    if (precision !== 'float32' && !exact)
      throw new Error(
        'The mesh check could not read this tessellation at the precision the selected format writes.'
      );
    const result = measure(
      exact && precision !== 'float32'
        ? writtenMeshPositions(exact, precision)
        : float32
    );
    if (!worst || result.maxDeviation > worst.maxDeviation) worst = result;
  }
  if (!worst) throw new Error('No mesh precision to measure.');
  return worst;
}

/** A face-grouped triangle mesh: `faceOffsets[i]` starts face `i`'s indices. */
interface FaceGroupedMesh {
  indices: ArrayLike<number>;
  faceOffsets: ArrayLike<number>;
}

/** A mesh's open and over-shared edges, and whether it closes. */
export interface WrittenEdgeQuality {
  boundaryEdges: number;
  nonManifoldEdges: number;
  watertight: boolean;
}

/** What {@link measureWrittenSolid} reports for one solid. */
export interface WrittenSolidMeasure extends WrittenEdgeQuality {
  /** The worst deviation over every form, in the solid's (export) unit. */
  maxDeviation: number;
  sampledTriangles: number;
  totalTriangles: number;
  /** The triangles the first form's file holds for the solid. */
  triangleCount: number;
  /**
   * #2926: each form's own deviation and triangles, and whether its mesh
   * was measured on a stride, in `forms` order.
   */
  forms: { maxDeviation: number; triangleCount: number; sampled: boolean }[];
}

/**
 * #2858, #2926: one solid measured as each of `forms` writes it: its mesh
 * (grouped, per face, or rebuilt) at the corners each stores, worst
 * deviation kept, and the triangles the first form's file keeps, with each
 * form's own. `grouped` is the solid's grouped binary mesh at `tolerance`;
 * the per-face mesh and the grouped float64 corners are made only when a
 * form needs them. A `rebuilt` form measures `tolerance.rebuilt`, which the
 * caller makes from the writers' own rebuild ({@link rebuiltWrittenMesh}),
 * the solids `tolerance.rebuild`.
 *
 * #2991: its edges are the worst of the kernel's (`meshQuality` on the
 * solid, and on each rebuilt solid) and those of the triangles each grouped
 * or rebuilt form keeps, at the corners it stores
 * ({@link writtenEdgeQuality}): narrowing can join corners the kernel keeps
 * apart, and a filter drop the triangles an edge needs.
 */
export function measureWrittenSolid(
  kernel: RemusKernel,
  solid: number,
  grouped: {
    positions: Float32Array;
    indices: Uint32Array;
    faceOffsets: Uint32Array;
  },
  forms: readonly MeshWrittenForm[],
  tolerance: {
    deflection: number;
    angular: number | null;
    rebuilt?: RebuiltWrittenMesh;
    rebuild?: readonly number[];
  }
): WrittenSolidMeasure {
  if (forms.length === 0) throw new Error('No mesh format to measure.');
  const faces = kernel.getSolidFaces(solid);
  const measure = (positions: ArrayLike<number>, mesh: FaceGroupedMesh) =>
    measureMeshDeviation({
      positions,
      indices: mesh.indices,
      faceOffsets: mesh.faceOffsets,
      faces,
      isPlanar: (face) => kernel.getSurfaceType(face) === 'plane',
      distance: (x, y, z, face) =>
        kernel.pointToFaceDistance(x, y, z, face)[0] ?? 0
    });
  let groupedExact: Float64Array | null | undefined;
  const groupedFloat64 = () =>
    groupedExact === undefined
      ? (groupedExact = groupedFloat64Positions(
          kernel,
          solid,
          grouped,
          tolerance
        ))
      : groupedExact;
  let faceMesh: PerFaceMesh | undefined;
  const perFace = () =>
    (faceMesh ??= perFaceTessellation(kernel, faces, tolerance.deflection));
  /** A tessellation's mesh, its float32 corners and its float64 ones. */
  const meshOf = (
    tessellation: MeshWrittenTessellation
  ): {
    mesh: FaceGroupedMesh;
    float32: Float32Array;
    float64: () => Float64Array | null;
  } => {
    switch (tessellation) {
      case 'grouped':
        return {
          mesh: grouped,
          float32: grouped.positions,
          float64: groupedFloat64
        };
      case 'per-face': {
        const mesh = perFace();
        return {
          mesh,
          float32: Float32Array.from(mesh.positions),
          float64: () => mesh.positions
        };
      }
      case 'rebuilt': {
        const mesh = tolerance.rebuilt;
        if (!mesh)
          throw new Error(
            'The mesh check has no rebuilt mesh to measure for this angle.'
          );
        return { mesh, float32: mesh.positions, float64: () => mesh.float64 };
      }
    }
  };
  // Each (tessellation, precision) is measured once, however many forms
  // share it.
  const measured = new Map<string, ReturnType<typeof measureMeshDeviation>>();
  const deviationAt = (
    tessellation: MeshWrittenTessellation,
    precision: MeshWrittenPrecision
  ) => {
    const key = `${tessellation}:${precision}`;
    let result = measured.get(key);
    if (!result) {
      const { mesh, float32, float64 } = meshOf(tessellation);
      result = worstWrittenDeviation([precision], float32, float64, (at) =>
        measure(at, mesh)
      );
      measured.set(key, result);
    }
    return result;
  };
  /** The corners `precision` stores for `tessellation`'s mesh. */
  const storedAt = (
    tessellation: MeshWrittenTessellation,
    precision: MeshWrittenPrecision
  ): ArrayLike<number> => {
    const { float32, float64: readFloat64 } = meshOf(tessellation);
    if (precision === 'float32') return float32;
    // Only a text format needs the float64 corners.
    const float64 = readFloat64();
    if (!float64) throw new Error(UNREADABLE_TESSELLATION);
    return writtenMeshPositions(float64, precision);
  };
  const keptTriangles = new Map<string, number[]>();
  /**
   * The triangles `filters` keep of `tessellation`'s mesh: Remus's exact
   * test, or the app's at a precision the corners are stored at.
   */
  const keptOf = (
    tessellation: MeshWrittenTessellation,
    filters: readonly ('exact-float64' | MeshWrittenPrecision)[]
  ) => {
    const key = `${tessellation}:${filters.join(',')}`;
    let triangles = keptTriangles.get(key);
    if (triangles === undefined) {
      const kept = filters.map((filter) =>
        filter === 'exact-float64'
          ? { exact: true, positions: storedAt(tessellation, 'float64') }
          : { exact: false, positions: storedAt(tessellation, filter) }
      );
      triangles = keptWrittenTriangles(meshOf(tessellation).mesh.indices, kept);
      keptTriangles.set(key, triangles);
    }
    return triangles;
  };
  // #2991: the kernel's edges, on the meshes the writers make of the solid.
  const edges: WrittenEdgeQuality[] = [];
  const kernelEdges = (solid: number, angular?: number | null) => {
    const quality = readMeshQuality(
      kernel.meshQuality(solid, tolerance.deflection, angular)
    );
    return {
      boundaryEdges: quality.boundaryEdges,
      nonManifoldEdges: quality.nonManifoldEdges,
      watertight: quality.isWatertight
    };
  };
  if (forms.some((form) => form.tessellation !== 'rebuilt'))
    edges.push(kernelEdges(solid, tolerance.angular));
  if (tolerance.rebuild) {
    const rebuilt = tolerance.rebuild.map((each) => kernelEdges(each));
    edges.push({
      boundaryEdges: rebuilt.reduce((sum, each) => sum + each.boundaryEdges, 0),
      nonManifoldEdges: rebuilt.reduce(
        (sum, each) => sum + each.nonManifoldEdges,
        0
      ),
      watertight: rebuilt.length > 0 && rebuilt.every((each) => each.watertight)
    });
  }
  const edgesMeasured = new Set<string>();
  let worst: ReturnType<typeof measureMeshDeviation> | null = null;
  const perForm = forms.map((form) => {
    let formWorst: ReturnType<typeof measureMeshDeviation> | null = null;
    for (const precision of form.precisions) {
      const result = deviationAt(form.tessellation, precision);
      if (!formWorst || result.maxDeviation > formWorst.maxDeviation)
        formWorst = result;
    }
    if (!formWorst) throw new Error('No mesh precision to measure.');
    if (!worst || formWorst.maxDeviation > worst.maxDeviation)
      worst = formWorst;
    // #2991: the edges of the triangles the file keeps, at each precision
    // it may store them at, its own filters tested on those corners (3MF's
    // full-precision encoding drops what has no area at full precision).
    // Not of a per-face mesh: each face samples its edges on its own, so
    // at float32 neighbouring faces' corners part by a rounding step and
    // every curved solid would read as open. Its edges stay the kernel's.
    for (const precision of form.tessellation === 'per-face'
      ? []
      : form.precisions) {
      const filters = form.kept.map((filter) =>
        filter === 'exact-float64' ? filter : precision
      );
      const key = `${form.tessellation}:${filters.join(',')}:${precision}`;
      if (edgesMeasured.has(key)) continue;
      edgesMeasured.add(key);
      edges.push(
        writtenEdgeQuality(
          meshOf(form.tessellation).mesh.indices,
          keptOf(form.tessellation, filters),
          storedAt(form.tessellation, precision)
        )
      );
    }
    return {
      maxDeviation: formWorst.maxDeviation,
      // Counted as each format's file keeps them (its writer's and
      // sanitizer's filters).
      triangleCount: keptOf(form.tessellation, form.kept).length,
      sampled: formWorst.sampledTriangles < formWorst.totalTriangles
    };
  });
  const result = worst as ReturnType<typeof measureMeshDeviation> | null;
  if (!result) throw new Error('No mesh precision to measure.');
  return {
    maxDeviation: result.maxDeviation,
    sampledTriangles: result.sampledTriangles,
    totalTriangles: result.totalTriangles,
    // The export's own file, which the dialog lists first.
    triangleCount: perForm[0]!.triangleCount,
    forms: perForm,
    boundaryEdges: Math.max(...edges.map((each) => each.boundaryEdges)),
    nonManifoldEdges: Math.max(...edges.map((each) => each.nonManifoldEdges)),
    watertight: edges.every((each) => each.watertight)
  };
}

/**
 * #2946: the mesh the writers write from a solid's rebuild, grouped by the
 * exact face each triangle came from so it is measured against that face,
 * in the solid's own face order (`getSolidFaces`).
 */
export interface RebuiltWrittenMesh {
  /** The float32 corners the rebuilt solids' grouped binary mesh holds. */
  positions: Float32Array;
  /** Their float64 corners. */
  float64: Float64Array;
  indices: Uint32Array;
  /** One group per face of the solid. */
  faceOffsets: Uint32Array;
}

/** A face-grouped mesh with float64 corners (`tessellateSolidGrouped`). */
export interface GroupedFloat64Mesh {
  positions: Float64Array;
  indices: Uint32Array;
  faceOffsets: Uint32Array;
}

const UNTRACED_TRIANGLE =
  'The mesh check could not trace a triangle of the rebuilt mesh to the face it came from.';

const UNREADABLE_TESSELLATION =
  'The mesh check could not read this tessellation at the precision the selected format writes.';

/**
 * A solid's grouped tessellation with its float64 corners, or null when the
 * kernel's answer cannot be read.
 */
export function groupedFloat64Mesh(
  kernel: {
    tessellateSolidGrouped(
      solid: number,
      deflection: number,
      angular?: number | null
    ): unknown;
  },
  solid: number,
  tolerance: { deflection: number; angular: number | null }
): GroupedFloat64Mesh | null {
  const raw = kernel.tessellateSolidGrouped(
    solid,
    tolerance.deflection,
    tolerance.angular
  );
  const mesh = (typeof raw === 'string' ? JSON.parse(raw) : raw) as {
    positions?: unknown;
    indices?: unknown;
    faceOffsets?: unknown;
  } | null;
  if (!mesh || !Array.isArray(mesh.positions) || !Array.isArray(mesh.indices))
    return null;
  return {
    positions: Float64Array.from(mesh.positions as number[]),
    indices: Uint32Array.from(mesh.indices as number[]),
    faceOffsets: Uint32Array.from(
      Array.isArray(mesh.faceOffsets) ? (mesh.faceOffsets as number[]) : []
    )
  };
}

/**
 * #2946: the triangles the writers write for one solid with an explicit
 * angle, from the mesh-backed `rebuilt` solids `angularExportSolids` made of
 * it. Each is meshed as the writers mesh it, and its triangles are traced
 * to the exact face they came from in `source`, the solid's grouped mesh at
 * that angle (the triangles the rebuild was made from, in another order),
 * by their float64 corners.
 *
 * The import welds corners onto nearby ones it keeps: every corner of the
 * rebuilt mesh is a source corner, and a source corner it no longer holds
 * was moved onto the nearest one it does. Each source triangle is traced
 * through that move, so a rebuilt triangle is the source triangle whose
 * moved corners are its own, however many of them the weld moved and
 * whatever the deflection; no distance cutoff decides it.
 *
 * A triangle that traces to no source triangle (a weld this does not
 * reproduce) refuses the check: measured against the nearest face instead,
 * it could read nearer than the face it came from, and report less than
 * the file holds.
 */
export function rebuiltWrittenMesh(
  kernel: Pick<
    RemusKernel,
    'tessellateSolidGrouped' | 'tessellateSolidGroupedBinary'
  >,
  source: GroupedFloat64Mesh,
  faceCount: number,
  rebuilt: readonly number[],
  deflection: number
): RebuiltWrittenMesh {
  const cornerKey = (positions: ArrayLike<number>, vertex: number) =>
    `${positions[vertex * 3]},${positions[vertex * 3 + 1]},${positions[vertex * 3 + 2]}`;
  // Source corners by position, so a corner repeated in the source is one.
  const cornerIds = new Map<string, number>();
  const cornerAt: number[] = [];
  const cornerId = (vertex: number) => {
    const key = cornerKey(source.positions, vertex);
    let id = cornerIds.get(key);
    if (id === undefined) {
      cornerIds.set(key, (id = cornerAt.length));
      cornerAt.push(vertex);
    }
    return id;
  };
  const triangles: { face: number; ids: number[] }[] = [];
  for (let group = 0; group + 1 < source.faceOffsets.length; group += 1) {
    if (group >= faceCount) break;
    for (
      let t = source.faceOffsets[group]!;
      t + 2 < source.faceOffsets[group + 1]!;
      t += 3
    )
      triangles.push({
        face: group,
        ids: [0, 1, 2].map((k) => cornerId(source.indices[t + k]!))
      });
  }
  // The writers mesh a mesh-backed solid at its own triangles: the grouped
  // binary mesh is the float32 one STL writes, and its float64 corners are
  // the ones the text formats write.
  const meshes: {
    positions: Float32Array;
    corners: Float64Array;
    indices: Uint32Array;
  }[] = [];
  for (const solid of rebuilt) {
    const grouped = kernel.tessellateSolidGroupedBinary(solid, deflection);
    try {
      const corners = groupedFloat64Positions(kernel, solid, grouped, {
        deflection,
        angular: null
      });
      if (!corners) throw new Error(UNREADABLE_TESSELLATION);
      meshes.push({
        positions: grouped.positions.slice(),
        corners,
        indices: grouped.indices.slice()
      });
    } finally {
      grouped.free();
    }
  }
  // Each rebuilt corner's source corner, and where the weld moved the rest:
  // onto the nearest kept corner.
  const kept = new Set<number>();
  for (const { corners } of meshes)
    for (let vertex = 0; vertex * 3 < corners.length; vertex += 1) {
      const id = cornerIds.get(cornerKey(corners, vertex));
      if (id !== undefined) kept.add(id);
    }
  const coordinate = (id: number, axis: number) =>
    source.positions[cornerAt[id]! * 3 + axis]!;
  const byX = [...kept].sort((a, b) => coordinate(a, 0) - coordinate(b, 0));
  const nearestKept = (id: number): number | undefined => {
    const x = coordinate(id, 0);
    let low = 0;
    let high = byX.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (coordinate(byX[middle]!, 0) < x) low = middle + 1;
      else high = middle;
    }
    let best: number | undefined;
    let bestSquared = Infinity;
    const consider = (index: number) => {
      const other = byX[index]!;
      const dx = coordinate(other, 0) - x;
      if (dx * dx >= bestSquared) return false;
      const dy = coordinate(other, 1) - coordinate(id, 1);
      const dz = coordinate(other, 2) - coordinate(id, 2);
      const squared = dx * dx + dy * dy + dz * dz;
      if (squared < bestSquared) [best, bestSquared] = [other, squared];
      return true;
    };
    for (let i = low; i < byX.length && consider(i); i += 1);
    for (let i = low - 1; i >= 0 && consider(i); i -= 1);
    return best;
  };
  const moved = new Map<number, number | undefined>();
  const movedTo = (id: number) => {
    if (kept.has(id)) return id;
    if (!moved.has(id)) moved.set(id, nearestKept(id));
    return moved.get(id);
  };
  const sortedKey = (ids: readonly number[]) =>
    [...ids].sort((a, b) => a - b).join(',');
  const faceOfTriangle = new Map<string, number>();
  for (const { face, ids } of triangles) {
    const at = ids.map(movedTo);
    // A triangle the weld left without three corners was dropped.
    if (at.some((id) => id === undefined) || new Set(at).size < 3) continue;
    const key = sortedKey(at as number[]);
    if (!faceOfTriangle.has(key)) faceOfTriangle.set(key, face);
  }
  const float32: number[] = [];
  const float64: number[] = [];
  const buckets: number[][] = Array.from({ length: faceCount }, () => []);
  for (const { positions, corners, indices } of meshes) {
    const offset = float32.length / 3;
    for (const value of positions) float32.push(value);
    for (const value of corners) float64.push(value);
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const vertices = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
      const ids = vertices.map((vertex) =>
        cornerIds.get(cornerKey(corners, vertex))
      );
      const face = ids.every((id) => id !== undefined)
        ? faceOfTriangle.get(sortedKey(ids))
        : undefined;
      if (face === undefined) throw new Error(UNTRACED_TRIANGLE);
      buckets[face]!.push(...vertices.map((vertex) => vertex + offset));
    }
  }
  const faceOffsets = [0];
  for (const bucket of buckets)
    faceOffsets.push(faceOffsets.at(-1)! + bucket.length);
  return {
    positions: Float32Array.from(float32),
    float64: Float64Array.from(float64),
    indices: Uint32Array.from(buckets.flat()),
    faceOffsets: Uint32Array.from(faceOffsets)
  };
}

/**
 * The triangles of `indices` that pass every one of `kept`, by the offset
 * of their first index: Remus's exact test on float64 corners (`exact`), or
 * the app's test on the corners as stored. With no filters, every triangle.
 */
export function keptWrittenTriangles(
  indices: ArrayLike<number>,
  kept: readonly { exact: boolean; positions: ArrayLike<number> }[]
): number[] {
  const triangles: number[] = [];
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const [a, b, c] = [indices[t]!, indices[t + 1]!, indices[t + 2]!];
    if (
      kept.every(({ exact, positions }) =>
        exact
          ? exactTriangleHasArea(positions, a, b, c)
          : triangleHasArea(positions, a, b, c)
      )
    )
      triangles.push(t);
  }
  return triangles;
}

/** How many triangles {@link keptWrittenTriangles} keeps. */
export function countWrittenTriangles(
  indices: ArrayLike<number>,
  kept: readonly { exact: boolean; positions: ArrayLike<number> }[]
): number {
  return keptWrittenTriangles(indices, kept).length;
}

/**
 * #2991: the edges of the `triangles` a file keeps (offsets into
 * `indices`), with corners at the same stored `positions` one corner, as a
 * reader of the file sees them: an edge one triangle uses is open
 * (`boundaryEdges`), one more than two use is non-manifold. A triangle two
 * of whose corners are one has no edges of its own to add. No triangles is
 * nothing to print, not a closed mesh.
 */
export function writtenEdgeQuality(
  indices: ArrayLike<number>,
  triangles: readonly number[],
  positions: ArrayLike<number>
): WrittenEdgeQuality {
  const corners = new Map<string, number>();
  const corner = (vertex: number) => {
    const key = `${positions[vertex * 3]},${positions[vertex * 3 + 1]},${positions[vertex * 3 + 2]}`;
    let id = corners.get(key);
    if (id === undefined) corners.set(key, (id = corners.size));
    return id;
  };
  const uses = new Map<string, number>();
  for (const t of triangles) {
    const [a, b, c] = [0, 1, 2].map((k) => corner(indices[t + k]!)) as [
      number,
      number,
      number
    ];
    if (a === b || b === c || c === a) continue;
    for (const [p, q] of [
      [a, b],
      [b, c],
      [c, a]
    ] as const) {
      const key = p < q ? `${p},${q}` : `${q},${p}`;
      uses.set(key, (uses.get(key) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of uses.values()) {
    if (count === 1) boundaryEdges += 1;
    else if (count > 2) nonManifoldEdges += 1;
  }
  return {
    boundaryEdges,
    nonManifoldEdges,
    watertight: uses.size > 0 && boundaryEdges === 0 && nonManifoldEdges === 0
  };
}

/**
 * #2991: the binary STL and PLY sanitizers refuse a file left with no
 * triangle (`sanitizeBinaryStl`, `sanitizeBinaryPly`), so the check refuses
 * it too, with their words. Each body's solids add the triangles each form
 * keeps (`WrittenSolidMeasure.forms`) to the file it is written in, named
 * by any value the bodies of one file share; a file no solid was added to
 * is left to the check's own verdict on bodies with nothing to print.
 */
export function writtenFileTally(
  formats: readonly MeshExportFormat[] | undefined
) {
  const names = formats ?? ['stl-binary'];
  const files = new Map<unknown, number[]>();
  return {
    add(
      file: unknown,
      forms: readonly MeshWrittenForm[],
      measured: WrittenSolidMeasure
    ) {
      let counts = files.get(file);
      if (!counts) files.set(file, (counts = names.map(() => 0)));
      forms.forEach((form, index) => {
        // A file beside a mesh reference is written whole (`kept: []`).
        const sanitized =
          (names[index] === 'stl-binary' || names[index] === 'ply') &&
          form.kept.includes('float32');
        counts[index]! += sanitized
          ? (measured.forms[index]?.triangleCount ?? 0)
          : Infinity;
      });
    },
    /** Throws the sanitizer's refusal for a file it leaves empty. */
    check() {
      for (const counts of files.values())
        if (counts.some((count) => count === 0))
          throw new Error(
            'Mesh export tessellated to zero non-degenerate triangles.'
          );
    }
  };
}

/** A solid meshed face by face, float64 corners, in `getSolidFaces` order. */
export interface PerFaceMesh {
  positions: Float64Array;
  indices: Uint32Array;
  faceOffsets: Uint32Array;
}

/**
 * #2926: each of `faces` meshed on its own (`tessellateFace` without an
 * angle runs Remus `tessellate::tessellate`, the default angle), merged in
 * order: the mesh OBJ, PLY and glTF write.
 */
export function perFaceTessellation(
  kernel: Pick<RemusKernel, 'tessellateFace'>,
  faces: ArrayLike<number>,
  deflection: number
): PerFaceMesh {
  const positions: number[] = [];
  const indices: number[] = [];
  const faceOffsets = [0];
  for (let i = 0; i < faces.length; i += 1) {
    const mesh = kernel.tessellateFace(faces[i]!, deflection);
    try {
      const offset = positions.length / 3;
      for (const value of mesh.positions) positions.push(value);
      for (const index of mesh.indices) indices.push(index + offset);
    } finally {
      mesh.free();
    }
    faceOffsets.push(indices.length);
  }
  return {
    positions: Float64Array.from(positions),
    indices: Uint32Array.from(indices),
    faceOffsets: Uint32Array.from(faceOffsets)
  };
}

/** Largest bit span of a triangle's coordinates Remus's exact test holds. */
const EXACT_AREA_MAX_SPAN = 800;

/**
 * Weights of the highest and lowest set bits of a finite nonzero float64,
 * its integer significand without trailing zeros, or null for zero.
 */
function setBits(
  value: number
): { top: number; lo: number; odd: bigint } | null {
  view.setFloat64(0, Math.abs(value));
  const bits = view.getBigUint64(0);
  const exponent = Number(bits >> 52n);
  const fraction = bits & ((1n << 52n) - 1n);
  const significand = exponent === 0 ? fraction : fraction | (1n << 52n);
  if (significand === 0n) return null;
  const unit = exponent === 0 ? -1074 : exponent - 1075;
  let trailing = 0;
  while (((significand >> BigInt(trailing)) & 1n) === 0n) trailing += 1;
  return {
    top: unit + significand.toString(2).length - 1,
    lo: unit + trailing,
    odd: significand >> BigInt(trailing)
  };
}

/**
 * Remus's `retain_nondegenerate_triangles` test (`remus_io`, pinned
 * commit): finite corners whose cross product is exactly nonzero, and
 * whose set bits span at most 800 binades (wider, Remus cannot tell the
 * triangle from a collinear one and drops it). A cross product far above
 * its rounding error answers in float64; the rest are decided exactly on
 * integers.
 */
export function exactTriangleHasArea(
  positions: ArrayLike<number>,
  a: number,
  b: number,
  c: number
): boolean {
  const coords = [a, b, c].flatMap((vertex) => [
    positions[vertex * 3]!,
    positions[vertex * 3 + 1]!,
    positions[vertex * 3 + 2]!
  ]);
  if (!coords.every(Number.isFinite)) return false;
  let largest = 0;
  let smallest = Infinity;
  for (const value of coords) {
    const magnitude = Math.abs(value);
    if (magnitude === 0) continue;
    largest = Math.max(largest, magnitude);
    smallest = Math.min(smallest, magnitude);
  }
  if (largest === 0) return false;
  const u = [0, 1, 2].map((k) => coords[3 + k]! - coords[k]!);
  const v = [0, 1, 2].map((k) => coords[6 + k]! - coords[k]!);
  // A difference of float64s is zero only when they are equal: a corner
  // on another has no area. (Their magnitudes' product may underflow.)
  if (u.every((d) => d === 0) || v.every((d) => d === 0)) return false;
  const scale = Math.max(...u.map(Math.abs)) * Math.max(...v.map(Math.abs));
  const cross = [
    u[1]! * v[2]! - u[2]! * v[1]!,
    u[2]! * v[0]! - u[0]! * v[2]!,
    u[0]! * v[1]! - u[1]! * v[0]!
  ];
  // Fast path. Magnitudes within 2^700 of each other span at most 753
  // binades (each significand adds 52 below its top bit), inside Remus's
  // window. Each computed component is within about 2^-49 · scale of the
  // exact one (rounded differences, products and their difference), plus
  // underflow far below 2^-900: a component above 2^-40 · scale is nonzero.
  if (
    largest / smallest < 2 ** 700 &&
    Number.isFinite(scale) &&
    scale > 2 ** -900 &&
    cross.some(
      (component) =>
        Number.isFinite(component) && Math.abs(component) > scale * 2 ** -40
    )
  )
    return true;
  const ranges = coords.map(setBits);
  let top = -Infinity;
  let lo = Infinity;
  for (const range of ranges) {
    if (!range) continue;
    top = Math.max(top, range.top);
    lo = Math.min(lo, range.lo);
  }
  if (top - lo > EXACT_AREA_MAX_SPAN) return false;
  // Exactly: every coordinate an integer multiple of 2^lo.
  const integer = coords.map((value, i) => {
    const range = ranges[i];
    if (!range) return 0n;
    const magnitude = range.odd << BigInt(range.lo - lo);
    return value < 0 ? -magnitude : magnitude;
  });
  const du = [0, 1, 2].map((k) => integer[3 + k]! - integer[k]!);
  const dv = [0, 1, 2].map((k) => integer[6 + k]! - integer[k]!);
  return (
    du[1]! * dv[2]! !== du[2]! * dv[1]! ||
    du[2]! * dv[0]! !== du[0]! * dv[2]! ||
    du[0]! * dv[1]! !== du[1]! * dv[0]!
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
  const mesh = groupedFloat64Mesh(kernel, solid, tolerance);
  if (!mesh) return null;
  const { positions, indices } = mesh;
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
