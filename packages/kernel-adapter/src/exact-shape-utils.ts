/**
 * Shape lifecycle odds and ends shared by the adapter's build, export, and
 * direct-edit paths: serialise/restore copies with verified lineage, solid
 * validation, mesh import, and small formatting/metadata readers.
 */
import type { RemusKernel } from './remus-runtime';
import { remusTranslators } from './remus-runtime';
import type { Vec3 } from '@openzcad/geometry';
import type {
  BodyClashVerdict,
  BodyId,
  FaceGeometry,
  ParamValue,
  ProjectDocument,
  TopologyLineageDiagnostic
} from '@openzcad/shared';
import type {
  EdgeVertexCandidate,
  ExactRevolutionAxisData,
  FaceAttachmentCandidate
} from './face-attachment';
import type { ExactBuildResult, ExactShape } from './exact-types';
import { listNodesByKind, resolveParamValue } from '@openzcad/document-core';
import {
  mergeRemusLineageStates,
  propagateRemusRigidTransformLineage,
  remusHashOnlyLineage,
  type RemusLineageState
} from './remus-lineage';
import { topologyHashOfWitness } from './topology-lineage';
import { topologyCandidatesForSolid } from './exact-lineage-builders';
import { sphereWitnessTieResolver } from './exact-sphere-patches';
import { measureFaceGeometry } from './exact-measure';
import {
  MEASUREMENT_DEFLECTION,
  edgeSampleOf,
  edgeWitnessOf,
  faceWitnessOf
} from './exact-witnesses';
import { GEOMETRY_EPSILON } from './exact-math';
import {
  nativeVertexEvidence,
  type NativeVertexPointEvidence
} from './remus-native-vertices';
import { healPipelineSolid, requireValidSolid } from './kernel-validation';
import { MeshConversionError } from './imported-mesh';
import { transformReferenceMesh } from './mesh-reference';

export /** Sewing gap for imported meshes, relative to the mesh's largest extent. */
const MESH_SEW_TOLERANCE_RATIO = 1e-6;
/** Remus's pinned arena policy: 1000 times its default linear tolerance. */
const MESH_SEW_TOLERANCE_CEILING = 1000 * 1e-7;

export function formatMeasuredVolume(value: number): string {
  const magnitude = Math.abs(value);
  if (magnitude !== 0 && (magnitude < 0.001 || magnitude >= 1_000_000)) {
    return value.toExponential(3);
  }
  return Number(value.toPrecision(7)).toString();
}

/**
 * Per-body display opacity rides body metadata through the derived projection.
 * Anything that is not a finite number (unset, legacy string, NaN) means
 * "fully opaque" and stays absent so opaque bodies keep the fast render path.
 */
export function bodyOpacityFromMetadata(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return undefined;
  }
  const clamped = Math.min(1, Math.max(0, value));
  return clamped >= 1 ? undefined : clamped;
}

export function resolveParametricPoint(
  value: { x: ParamValue; y: ParamValue; z: ParamValue },
  scope: Record<string, number>,
  label: string
): Vec3 {
  return {
    x: resolveParamValue(value.x, scope, `${label} X`),
    y: resolveParamValue(value.y, scope, `${label} Y`),
    z: resolveParamValue(value.z, scope, `${label} Z`)
  };
}

export function validateGeneratedSolid(
  kernel: RemusKernel,
  solid: number,
  label: string,
  /**
   * How the solid's volume is read for the gate; the kernel's fast reading
   * when absent. An exact sweep passes `generatedSolidVolume`, which checks
   * a non-positive reading on toroidal faces before refusing the solid.
   */
  measure: (kernel: RemusKernel, solid: number) => number = (k, handle) =>
    k.volume(handle, MEASUREMENT_DEFLECTION)
): number {
  if (!Number.isSafeInteger(solid) || solid < 0) {
    throw new Error(`${label} produced no solid.`);
  }
  requireValidSolid(
    kernel,
    solid,
    `${label} did not produce a valid closed solid.`
  );
  const volume = measure(kernel, solid);
  if (!Number.isFinite(volume) || volume <= 0) {
    throw new Error(`${label} did not produce a finite positive volume.`);
  }
  return solid;
}

export function faceAttachmentCandidatesForShape(
  kernel: RemusKernel,
  shape: ExactShape
): FaceAttachmentCandidate[] {
  return shape.solids.flatMap((solid) =>
    Array.from(kernel.getSolidFaces(solid), (handle) => {
      const witness = faceWitnessOf(kernel, handle);
      const reference = shape.lineage?.faceReferences.get(handle);
      const geometry = measureFaceGeometry(kernel, handle);
      const plane =
        geometry?.surfaceType.toLowerCase() === 'plane' &&
        geometry.normal !== undefined
          ? {
              center: geometry.center,
              centroid: geometry.centroid ?? null,
              normal: geometry.normal
            }
          : null;
      return {
        kind: 'face' as const,
        currentHash: topologyHashOfWitness('face', witness),
        witnessVersion: 1 as const,
        witness,
        plane,
        revolution: geometry ? revolutionAxisOf(geometry) : null,
        value: handle,
        ...(reference
          ? {
              lineage: {
                source: 'derived' as const,
                identity: {
                  producingFeatureId: reference.producingFeatureId,
                  lineageName: reference.lineageName
                }
              }
            }
          : {})
      };
    })
  );
}

/**
 * R01: the exact axis of a cylindrical face (through the middle of its axial
 * span) or a conical one (through its apex); null for any other carrier.
 */
function revolutionAxisOf(
  geometry: FaceGeometry
): ExactRevolutionAxisData | null {
  const type = geometry.surfaceType.toLowerCase();
  if (type === 'cylinder' && geometry.axisStart && geometry.axisEnd) {
    const { axisStart: start, axisEnd: end } = geometry;
    return {
      kind: 'cylinder',
      point: {
        x: (start.x + end.x) / 2,
        y: (start.y + end.y) / 2,
        z: (start.z + end.z) / 2
      },
      direction: {
        x: end.x - start.x,
        y: end.y - start.y,
        z: end.z - start.z
      }
    };
  }
  if (type === 'cone' && geometry.apex && geometry.axis) {
    return { kind: 'cone', point: geometry.apex, direction: geometry.axis };
  }
  return null;
}

/** Every edge of `shape` with its lineage and exact endpoints (R01 vertices). */
export function edgeVertexCandidatesForShape(
  kernel: RemusKernel,
  shape: ExactShape
): EdgeVertexCandidate[] {
  return shape.solids.flatMap((solid) => {
    const references = shape.nativeVertices?.bySolid.get(solid);
    const members = references?.size
      ? new Set(kernel.getSolidVertices(solid))
      : undefined;
    const native = new Map<number, NativeVertexPointEvidence | undefined>();
    if (members)
      for (const vertex of members)
        native.set(
          vertex,
          nativeVertexEvidence(
            kernel,
            shape.nativeVertices,
            solid,
            vertex,
            members
          )
        );
    return Array.from(kernel.getSolidEdges(solid), (handle) => {
      const witness = edgeWitnessOf(kernel, handle);
      const sample = edgeSampleOf(kernel, handle);
      const reference = shape.lineage?.edgeReferences.get(handle);
      const handles = members
        ? Array.from(kernel.getEdgeVertexHandles(handle))
        : undefined;
      const stale: NativeVertexPointEvidence = {
        status: 'unavailable',
        reason: 'stale-evidence'
      };
      const nativeEndpoints:
        | readonly [
            NativeVertexPointEvidence | undefined,
            NativeVertexPointEvidence | undefined
          ]
        | undefined = handles
        ? handles.length === 2
          ? [
              members!.has(handles[0]!) ? native.get(handles[0]!) : stale,
              members!.has(handles[1]!) ? native.get(handles[1]!) : stale
            ]
          : [stale, stale]
        : undefined;
      return {
        kind: 'edge' as const,
        currentHash: topologyHashOfWitness('edge', witness),
        witnessVersion: 1 as const,
        witness,
        // The kernel handle, for a caller that reads the resolved edge's
        // exact geometry (an R01 datum point's arc centre).
        value: handle,
        endpoints: sample.closed ? null : sample.endpoints,
        ...(nativeEndpoints ? { nativeEndpoints } : {}),
        ...(reference
          ? {
              lineage: {
                source: 'derived' as const,
                identity: {
                  producingFeatureId: reference.producingFeatureId,
                  lineageName: reference.lineageName
                }
              }
            }
          : {})
      };
    });
  });
}

export function copyShapeWithVerifiedLineage(
  kernel: RemusKernel,
  shape: ExactShape,
  matrix: Float64Array,
  allowUniformScale = false
): ExactShape {
  if (shape.referenceMesh) {
    return {
      ...shape,
      solids: [],
      referenceMesh: transformReferenceMesh(shape.referenceMesh, matrix)
    };
  }
  const solids: number[] = [];
  if (!shape.lineage) {
    return {
      solids: shape.solids.map((solid) =>
        kernel.copyAndTransformSolid(solid, matrix)
      ),
      lineage: remusHashOnlyLineage(
        'rigid-transform',
        'The source body has no verified topology lineage.'
      )
    };
  }

  const lineages = shape.solids.map((sourceSolid, index) => {
    const resultSolid = kernel.copyAndTransformSolid(sourceSolid, matrix);
    solids.push(resultSolid);
    const sourceFaces = new Set(kernel.getSolidFaces(sourceSolid));
    const sourceEdges = new Set(kernel.getSolidEdges(sourceSolid));
    const source: RemusLineageState = {
      faceReferences: new Map(
        [...shape.lineage!.faceReferences].filter(([handle]) =>
          sourceFaces.has(handle)
        )
      ),
      edgeReferences: new Map(
        [...shape.lineage!.edgeReferences].filter(([handle]) =>
          sourceEdges.has(handle)
        )
      ),
      diagnostics: index === 0 ? [...shape.lineage!.diagnostics] : []
    };
    return propagateRemusRigidTransformLineage(
      source,
      topologyCandidatesForSolid(kernel, resultSolid),
      Array.from(matrix),
      allowUniformScale,
      sphereWitnessTieResolver(kernel, sourceSolid, Array.from(matrix))
    );
  });
  return { solids, lineage: mergeRemusLineageStates(lineages) };
}

export function projectRemusLineageDiagnostic(
  diagnostic: RemusLineageState['diagnostics'][number]
): TopologyLineageDiagnostic {
  const status: TopologyLineageDiagnostic['status'] =
    diagnostic.code === 'hash-only'
      ? 'hash-only'
      : diagnostic.code === 'transform-deleted'
        ? 'deleted'
        : diagnostic.code === 'transform-split'
          ? 'split'
          : diagnostic.code === 'transform-merge'
            ? 'merged'
            : diagnostic.code === 'ambiguous-semantic-role'
              ? 'ambiguous'
              : 'unsupported';
  return {
    kind: diagnostic.topologyKind ?? 'body',
    status,
    topologyId: diagnostic.lineageName,
    message: diagnostic.message
  };
}

/**
 * Bring an imported mesh into the kernel as a body it can actually model with.
 *
 * Remus's STL importer emits one face per triangle and does not share edges
 * between them, so the result fails strict validation and every modeling
 * operation refuses it. Sewing restores the shared-edge topology, and unifying
 * same-domain faces recovers the planar faces a tessellator split up — an
 * imported cube comes back as six faces, not twelve triangles, so a user can
 * select, mirror, shell and offset it like any other body.
 *
 * The repair is topological only: the measured volume and bounds must survive
 * it unchanged. Strict preflight refuses a repair that changes them. A
 * document builder may opt into keeping the original facets with an advisory
 * instead, so a readable STL remains available without altered geometry.
 */
export function importMeshSolid(
  kernel: RemusKernel,
  stlText: string,
  onMeshReference?: (message: string) => void
): number {
  let serialized: Uint8Array;
  try {
    serialized = remusTranslators().importStl(
      new TextEncoder().encode(stlText)
    );
  } catch (error) {
    throw new MeshConversionError(
      error instanceof Error ? error.message : 'Mesh conversion failed.',
      { cause: error }
    );
  }
  const imported = kernel.deserializeSolid(serialized);
  const faces = kernel.getSolidFaces(imported);
  // A document may keep renderable source facets even when they cannot form
  // a modelable shell. File translators still use the strict default during
  // preflight; the feature builder opts in and attributes an advisory.
  const keepReference = (reason: string): number => {
    onMeshReference!(
      'Kept the original mesh as a reference; solid modeling may be unavailable.\n' +
        reason
    );
    return imported;
  };
  if (faces.length < 2) {
    if (faces.length === 1 && onMeshReference) {
      return keepReference('A single triangle cannot form a closed solid.');
    }
    throw new Error(
      'An imported mesh needs at least two triangles to form a body.'
    );
  }
  const bounds = Array.from(kernel.boundingBox(imported));
  const volume = kernel.volume(imported, MEASUREMENT_DEFLECTION);
  const scale = Math.max(
    1,
    bounds[3]! - bounds[0]!,
    bounds[4]! - bounds[1]!,
    bounds[5]! - bounds[2]!
  );

  let sewn: number;
  try {
    sewn = sewImportedMesh(kernel, imported, faces, scale);
  } catch (error) {
    const detail =
      error instanceof Error ? error.message : 'unknown kernel error';
    if (onMeshReference) return keepReference(detail);
    throw new Error(
      `This mesh could not be sewn into a shell the kernel can model with: ${detail}`,
      { cause: error }
    );
  }
  // An unreadable heal payload is an adapter error, not a sewing refusal.
  // Keep its existing fail-closed behavior rather than masking it as a mesh.
  const repaired = unifySewnMesh(kernel, sewn);

  const repairedBounds = Array.from(kernel.boundingBox(repaired));
  const repairedVolume = kernel.volume(repaired, MEASUREMENT_DEFLECTION);
  const linearTolerance = Math.max(GEOMETRY_EPSILON, scale * 1e-6);
  if (
    repairedBounds.length !== bounds.length ||
    repairedBounds.some(
      (coordinate, index) =>
        Math.abs(coordinate - bounds[index]!) > linearTolerance
    ) ||
    Math.abs(repairedVolume - volume) >
      Math.max(linearTolerance ** 3, Math.abs(volume) * 1e-6)
  ) {
    if (onMeshReference) {
      return keepReference(
        'Sewing changed the mesh size; the source was kept.'
      );
    }
    throw new Error(
      'Sewing this mesh changed its size, so the import was refused rather than publishing altered geometry.'
    );
  }
  return repaired;
}

/**
 * Use the relative sewing budget within the native arena's legal ceiling.
 * When it refuses, cap one retry below the shortest source edge: a large STL
 * can contain tiny but valid facets, and a bounds-only tolerance collapses
 * their endpoints. There is deliberately no absolute floor tied to the
 * document's length unit.
 */
function sewImportedMesh(
  kernel: RemusKernel,
  imported: number,
  faces: Uint32Array,
  scale: number
): number {
  // The live sew must remain readable by the same kernel's arena reader.
  // Otherwise an inch-sized mesh works once but its cached replay refuses
  // the raised vertex tolerance. Choose a legal budget before sewing.
  const tolerance = Math.min(
    scale * MESH_SEW_TOLERANCE_RATIO,
    MESH_SEW_TOLERANCE_CEILING
  );
  try {
    return kernel.sewFaces(faces, tolerance);
  } catch (error) {
    let shortest = Infinity;
    for (const edge of kernel.getSolidEdges(imported)) {
      const length = kernel.edgeLength(edge);
      if (length > 0 && Number.isFinite(length)) {
        shortest = Math.min(shortest, length);
      }
    }
    const retryTolerance = shortest / 4;
    if (retryTolerance > 0 && retryTolerance < tolerance) {
      return kernel.sewFaces(faces, retryTolerance);
    }
    throw error;
  }
}

/**
 * Merge the same-domain faces of a sewn mesh, or keep the sewn faces.
 *
 * The merge is a nicety: it recovers the six planar faces of a cube from the
 * twelve triangles a mesh file spells it with. The kernel's heal pipeline is
 * transactional — it either returns a result its validators accept or refuses
 * and leaves the input untouched — so a refused merge says nothing about the
 * shell `sewFaces` produced, and that shell stands either way. The caller's
 * volume and bounds oracle is what decides whether it may be published.
 *
 * This used to rethrow whenever the sewn shell validated clean, on the theory
 * that a closed mesh whose unify is refused is a real repair failure. Measured
 * on the pin, that was backwards: a mesh of two disjoint boxes sews into one
 * solid that `validateSolidDetailed` reports with zero errors and the right
 * volume, and its unify is refused — so the good body was thrown away, the
 * import reported success and the rebuild produced nothing. An *open* shell,
 * which the same check calls invalid, was kept. The refusal is about the
 * merge, not about the shell. The sewn shell's own validity therefore decides
 * nothing here and is no longer read.
 *
 * A refusal and an unreadable answer are still two different failures, and
 * {@link healPipelineSolid} is where they part: the kernel refusing throws and
 * reads back as `null`, which keeps the sewn shell; a payload the adapter
 * cannot find a solid handle in raises out of here, through the caller's
 * `sewFaces` guard, and fails the import by name. Degrading that second case
 * into the first would publish the pre-merge handle as if the kernel had
 * chosen it.
 *
 * This is deliberately not the union gate's `unifyFacesChecked`. Measured on
 * the pin, the two agree on a closed box, a faceted cylinder and an open
 * shell (the open shell's merge reports `resultErrors: 2`, so it would be
 * refused either way), but not on two disjoint boxes: the pipeline refuses
 * that merge while the checked unify accepts it, which would turn a
 * two-object file's 24 imported triangles into 12 faces and move every face
 * reference a saved document holds on them. `import-mesh-solid.test.ts`
 * records the disagreement.
 */
function unifySewnMesh(kernel: RemusKernel, sewn: number): number {
  return healPipelineSolid(kernel, sewn, ['unify_same_domain']) ?? sewn;
}

export function bodyName(document: ProjectDocument, bodyId: BodyId): string {
  return (
    listNodesByKind(document, 'body').find(
      (candidate) => candidate.bodyId === bodyId
    )?.name ?? String(bodyId)
  );
}

/**
 * Carry the imported-mesh origin onto a body derived from one. Mirroring,
 * shelling or offsetting a mesh still leaves a facet shell, so the derived
 * body must refuse booleans for the same reason its source does.
 */
export function inheritMeshOrigin(
  result: ExactBuildResult,
  source: BodyId,
  derived: BodyId | undefined
): void {
  if (derived !== undefined && result.meshBodies.has(source)) {
    result.meshBodies.add(derived);
  }
  // A wedge stays a wedge through a transform, mirror, pattern or shell, so
  // the edge-modifier advice below has to travel with it.
  if (derived !== undefined && result.partialRevolveBodies.has(source)) {
    result.partialRevolveBodies.add(derived);
  }
}

export function decodeText(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

/**
 * Mesh export formats the adapter can produce. `stl` is ASCII for
 * compatibility with consumers that diff or parse the text; `stl-binary` is
 * the same facets at 5–10× smaller; `3mf` is the zipped package modern
 * slicers prefer; `obj` and `glb` serve DCC and web/AR consumers, each as
 * one merged mesh; `ply` is the binary little-endian mesh with vertex
 * normals for mesh and point-cloud tools, one merged mesh like `stl-binary`.
 */
export type MeshExportFormat =
  'stl-ascii' | 'stl-binary' | '3mf' | 'obj' | 'glb' | 'ply';

/** Per-body watertightness verdict from the kernel's welded-mesh counter. */
export interface BodyMeshQuality {
  bodyId: BodyId;
  /** Edges used by exactly one triangle after position welding. */
  boundaryEdges: number;
  /** Edges used by more than two triangles after position welding. */
  nonManifoldEdges: number;
  watertight: boolean;
  /**
   * Triangles the export writes for this body at the checked tolerances.
   * #2926: of several formats, the first one's file.
   */
  triangleCount: number;
  /**
   * Largest measured distance, in millimetres, from those triangles (their
   * vertices as the checked formats store them, and on curved faces their
   * interiors) to the exact faces. #2858: of several formats, the coarsest.
   * #2926: each on the mesh its writer makes (per face for OBJ, PLY, glTF).
   */
  maxDeviation: number;
  /** Triangles measured, and how many there were. */
  sampledTriangles: number;
  totalTriangles: number;
}

/**
 * #2367: two exported bodies that are not proven apart, as the exact clash
 * query (`exact-body-clash.ts`) finds them where the export places them.
 * `overlap` shares material (`volume`, mm³, where the kernel measured all
 * of it);
 * `touching` meets with no shared volume; `unknown` is a pair the kernel
 * could not settle either way, never read as clear.
 */
export interface BodyMeshOverlap {
  a: BodyId;
  b: BodyId;
  kind: 'overlap' | 'touching' | 'unknown';
  volume: number | null;
}

/**
 * #2367: the overlap row of one clash verdict, or null for a pair proven
 * apart. `volumeScale` turns the solids' unit cubed into mm³.
 */
export function bodyMeshOverlap(
  a: BodyId,
  b: BodyId,
  verdict: BodyClashVerdict,
  volumeScale: number
): BodyMeshOverlap | null {
  if (verdict.kind === 'interference') {
    return {
      a,
      b,
      kind: 'overlap',
      // A pair measured in part is a lower bound: no figure, not a short one.
      volume:
        verdict.volume === null || !verdict.complete
          ? null
          : verdict.volume * volumeScale
    };
  }
  if (verdict.kind === 'unknown')
    return { a, b, kind: 'unknown', volume: null };
  return verdict.touching === true
    ? { a, b, kind: 'touching', volume: null }
    : null;
}

export interface MeshQualityReport {
  /** True only when every exported body is individually watertight. */
  watertight: boolean;
  bodies: BodyMeshQuality[];
  /**
   * #2367: pairs of exported bodies that overlap, touch, or could not be
   * told apart, in the frame the files place them in. Watertightness is
   * per body and says nothing of two closed bodies sharing material.
   * Absent from a report that did not look.
   */
  overlaps?: BodyMeshOverlap[];
  /** Triangles across every body. */
  triangleCount: number;
  /** The largest body deviation, millimetres. */
  maxDeviation: number;
  /** True when a large body was measured on a stride, not every triangle. */
  sampled: boolean;
  /**
   * #2926: with `formats` requested, each one's own figures in request
   * order: its worst deviation (mm), the triangles its files hold, and
   * whether its mesh was measured on a stride. The formats write different
   * meshes, so a dialog can tell what a check says of the files selected
   * now from what it said of others.
   */
  formats?: { maxDeviation: number; triangleCount: number; sampled: boolean }[];
}

/**
 * The `meshQuality` binding is typed `any` and returns a JSON string. Parse
 * defensively so a malformed payload reads as a raised error rather than a
 * passing check — this result gates whether an export is called printable.
 */
export function readMeshQuality(raw: unknown): {
  boundaryEdges: number;
  nonManifoldEdges: number;
  isWatertight: boolean;
} {
  let payload: unknown = raw;
  if (typeof raw === 'string') {
    try {
      payload = JSON.parse(raw);
    } catch {
      payload = null;
    }
  }
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('The kernel returned an unreadable mesh-quality result.');
  }
  const record = payload as Record<string, unknown>;
  const { boundaryEdges, nonManifoldEdges, isWatertight } = record;
  if (
    typeof boundaryEdges !== 'number' ||
    !Number.isFinite(boundaryEdges) ||
    typeof nonManifoldEdges !== 'number' ||
    !Number.isFinite(nonManifoldEdges) ||
    typeof isWatertight !== 'boolean'
  ) {
    throw new Error('The kernel returned an unreadable mesh-quality result.');
  }
  return { boundaryEdges, nonManifoldEdges, isWatertight };
}
