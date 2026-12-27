import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import {
  MAX_MESH_SOLID_CONVERSION_TRIANGLES,
  sameMeshBuffer,
  type GeometryBodyRepresentation,
  type BodyTopology,
  type FaceGeometry,
  type MeshGeometry
} from '@openzcad/shared';
import { tweenOrientationFor, VIEW_DIRECTIONS } from '../camera/views';
import { keepProgram } from './programRetention';
import { SELECTION_SEMANTICS } from './semantics';
import { COPLANAR_DEPTH_ATTRIBUTE, withCoplanarDepth } from './coplanarBodies';
import { STUDIO_RIG } from './studio';
import { withBodyAmbientOcclusion } from './ambientOcclusion';
import { tangentFacePairs } from './tangentEdges';
import { analyticFaceNormals, analyticShadingKey } from './analyticNormals';

const CAD_CREASE_ANGLE = THREE.MathUtils.degToRad(30);
const DOT_EPSILON = 1e-10;

import {
  preparedBodies,
  releasePreparedBodyGeometry,
  type BodyPreparationInput,
  type ExactSmoothingLayout,
  type PreparedBodyGeometry
} from './preparedBody';

// One layout per installed geometry; topology changes release it with that
// geometry. Mesh-only inputs retain the angle-dependent crease algorithm.
const exactSmoothingLayouts = new WeakMap<
  THREE.BufferGeometry,
  ExactSmoothingLayout & { normalSums: Float64Array }
>();

/** The angle between two corner directions, as THREE.Vector3 computes it. */
function cornerAngleOf(
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number
): number {
  const cx = ay * bz - az * by;
  const cy = az * bx - ax * bz;
  const cz = ax * by - ay * bx;
  return Math.atan2(
    Math.sqrt(cx * cx + cy * cy + cz * cz),
    ax * bx + ay * by + az * bz
  );
}

/**
 * Topology-face boundaries of a mesh smoothed with complete face ranges, as
 * segment endpoint pairs. A body whose exact edge topology is deferred (a
 * live drag preview) outlines these instead of running a dihedral-angle
 * pass, so it shows the same B-rep edges as the committed body, including
 * tangent fillet boundaries.
 */
const topologyBoundaryOutlines = new WeakMap<
  THREE.BufferGeometry,
  Float32Array
>();

type FaceRange = Pick<
  BodyTopology['faces'][number],
  'triangleStart' | 'triangleCount'
>;
let stagedPlate: {
  vertices: Float32Array;
  indices: Uint32Array;
  faces: FaceRange[];
  geometry: THREE.BufferGeometry;
} | null = null;
let stagedTimer: ReturnType<typeof setTimeout> | undefined;
function discardStagedPlate() {
  clearTimeout(stagedTimer);
  stagedPlate?.geometry.dispose();
  stagedPlate = null;
}
export function preparePatternDisplay({
  vertices,
  indices,
  offsets
}: {
  vertices: Float32Array;
  indices: Uint32Array;
  offsets: Uint32Array;
}) {
  const faces = Array.from(offsets.slice(1), (end, i) => ({
    triangleStart: offsets[i]! / 3,
    triangleCount: (end - offsets[i]!) / 3
  }));
  discardStagedPlate();
  const geometry = geometryFromMesh(
    { kind: 'mesh', vertices, indices },
    { faces }
  );
  stagedPlate = {
    vertices,
    indices,
    faces,
    geometry
  };
  stagedTimer = setTimeout(discardStagedPlate, 1500);
}
function takeStagedPlate(mesh: MeshGeometry, topology?: BodyTopology) {
  const x = stagedPlate;
  if (
    !x ||
    x.indices.length !== mesh.indices.length ||
    x.vertices.length !== mesh.vertices.length ||
    x.faces.length !== topology?.faces?.length ||
    !x.faces.every(
      (f, i) =>
        topology.faces[i]!.triangleStart === f.triangleStart &&
        topology.faces[i]!.triangleCount === f.triangleCount
    )
  )
    return null;
  if (
    !sameMeshBuffer(x.indices, mesh.indices) ||
    !sameMeshBuffer(x.vertices, mesh.vertices)
  )
    return null;
  // The plate was smoothed from facets alone; a body whose faces carry exact
  // surface normals is built afresh so it shades as it will on every rebuild.
  if (analyticShadingKey(topology.faces) !== '') return null;
  clearTimeout(stagedTimer);
  stagedPlate = null;
  return x.geometry;
}
/**
 * Builds angle-weighted smoothing groups from triangle adjacency. Adjacent
 * triangles share a render vertex only when their dihedral angle is below the
 * CAD crease threshold, so large planar faces cannot borrow normals from their
 * side walls while cylinders and fillets remain visually smooth.
 *
 * Per-triangle and per-corner values live in typed arrays: a drag preview of
 * a 125k-triangle body rebuilds this on every update, and allocating an
 * object per corner cost over half a second there. The arithmetic and its
 * summation order are those of the former THREE.Vector3 form.
 */
function geometryFromMesh(
  mesh: MeshGeometry,
  topology?: {
    faces: ReadonlyArray<FaceRange & { geometry?: FaceGeometry }>;
  },
  onTangentPairs?: (pairs: ReturnType<typeof tangentFacePairs>) => void
): THREE.BufferGeometry {
  const sourcePositions = mesh.vertices;
  const sourceIndices = mesh.indices;
  const triangleCount = Math.floor(sourceIndices.length / 3);
  const cornerCount = triangleCount * 3;
  const topologyFaceByTriangle = new Int32Array(triangleCount);
  topologyFaceByTriangle.fill(-1);
  for (const [topologyFaceIndex, face] of (topology?.faces ?? []).entries()) {
    const start = Math.max(0, Math.floor(face.triangleStart));
    const end = Math.min(
      triangleCount,
      Math.ceil(face.triangleStart + face.triangleCount)
    );
    for (let triangleIndex = start; triangleIndex < end; triangleIndex += 1) {
      topologyFaceByTriangle[triangleIndex] = topologyFaceIndex;
    }
  }

  // Per triangle: its unit normal; per corner: its interior angle.
  const faceNormals = new Float64Array(cornerCount);
  const cornerAngles = new Float64Array(cornerCount);
  // Undirected edges in first-seen order. Each edge is found from its lower
  // vertex's bucket of higher neighbours, which stays a few entries long.
  let vertexCount = 0;
  for (let corner = 0; corner < cornerCount; corner += 1) {
    vertexCount = Math.max(vertexCount, sourceIndices[corner]! + 1);
  }
  const bucketStart = new Uint32Array(vertexCount + 1);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const start = sourceIndices[corner]!;
    const end = sourceIndices[corner - (corner % 3) + ((corner + 1) % 3)]!;
    const bucket = Math.min(start, end) + 1;
    bucketStart[bucket] = bucketStart[bucket]! + 1;
  }
  for (let vertex = 0; vertex < vertexCount; vertex += 1) {
    bucketStart[vertex + 1] = bucketStart[vertex + 1]! + bucketStart[vertex]!;
  }
  const bucketFill = new Uint32Array(vertexCount);
  const bucketHigh = new Uint32Array(cornerCount);
  const bucketSlot = new Uint32Array(cornerCount);
  // Store corner indices so smoothing can join both incident triangles directly.
  // An unmatched or non-manifold edge has no usable second corner.
  const edgeFirstCorner = new Uint32Array(cornerCount);
  const edgeSecondCorner = new Int32Array(cornerCount);
  let edgeCount = 0;

  for (let faceIndex = 0; faceIndex < triangleCount; faceIndex += 1) {
    const offset = faceIndex * 3;
    const i0 = sourceIndices[offset]! * 3;
    const i1 = sourceIndices[offset + 1]! * 3;
    const i2 = sourceIndices[offset + 2]! * 3;
    const p0x = sourcePositions[i0]!;
    const p0y = sourcePositions[i0 + 1]!;
    const p0z = sourcePositions[i0 + 2]!;
    const p1x = sourcePositions[i1]!;
    const p1y = sourcePositions[i1 + 1]!;
    const p1z = sourcePositions[i1 + 2]!;
    const p2x = sourcePositions[i2]!;
    const p2y = sourcePositions[i2 + 1]!;
    const p2z = sourcePositions[i2 + 2]!;
    const ax = p1x - p0x;
    const ay = p1y - p0y;
    const az = p1z - p0z;
    const bx = p2x - p0x;
    const by = p2y - p0y;
    const bz = p2z - p0z;
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const scale = 1 / (Math.sqrt(nx * nx + ny * ny + nz * nz) || 1);
    faceNormals[offset] = nx * scale;
    faceNormals[offset + 1] = ny * scale;
    faceNormals[offset + 2] = nz * scale;
    cornerAngles[offset] = cornerAngleOf(ax, ay, az, bx, by, bz);
    cornerAngles[offset + 1] = cornerAngleOf(
      p2x - p1x,
      p2y - p1y,
      p2z - p1z,
      p0x - p1x,
      p0y - p1y,
      p0z - p1z
    );
    cornerAngles[offset + 2] = cornerAngleOf(
      p0x - p2x,
      p0y - p2y,
      p0z - p2z,
      p1x - p2x,
      p1y - p2y,
      p1z - p2z
    );

    for (let side = 0; side < 3; side += 1) {
      const start = sourceIndices[offset + side]!;
      const end = sourceIndices[offset + ((side + 1) % 3)]!;
      const low = Math.min(start, end);
      const high = Math.max(start, end);
      const bucket = bucketStart[low]!;
      const filled = bucket + bucketFill[low]!;
      let slot = -1;
      for (let entry = bucket; entry < filled; entry += 1) {
        if (bucketHigh[entry] === high) {
          slot = bucketSlot[entry]!;
          break;
        }
      }
      if (slot < 0) {
        slot = edgeCount;
        edgeCount += 1;
        bucketHigh[filled] = high;
        bucketSlot[filled] = slot;
        bucketFill[low] = bucketFill[low]! + 1;
        edgeFirstCorner[slot] = offset + side;
        edgeSecondCorner[slot] = -1;
      } else {
        edgeSecondCorner[slot] =
          edgeSecondCorner[slot] === -1 ? offset + side : -2;
      }
    }
  }

  const parent = new Int32Array(cornerCount);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    parent[corner] = corner;
  }
  const rank = new Uint8Array(cornerCount);
  const find = (cornerIndex: number): number => {
    let root = cornerIndex;
    while (parent[root] !== root) {
      root = parent[root]!;
    }
    let current = cornerIndex;
    while (parent[current] !== current) {
      const next = parent[current]!;
      parent[current] = root;
      current = next;
    }
    return root;
  };
  const union = (left: number, right: number) => {
    let leftRoot = find(left);
    let rightRoot = find(right);
    if (leftRoot === rightRoot) {
      return;
    }
    if (rank[leftRoot]! < rank[rightRoot]!) {
      [leftRoot, rightRoot] = [rightRoot, leftRoot];
    }
    parent[rightRoot] = leftRoot;
    if (rank[leftRoot] === rank[rightRoot]) {
      rank[leftRoot] = rank[leftRoot]! + 1;
    }
  };
  const cornerForVertex = (faceIndex: number, vertexIndex: number) => {
    const offset = faceIndex * 3;
    for (let corner = offset; corner < offset + 3; corner += 1) {
      if (sourceIndices[corner] === vertexIndex) {
        return corner;
      }
    }
    return -1;
  };

  const completeTopology =
    topology !== undefined &&
    triangleCount > 0 &&
    topologyFaceByTriangle.every((face) => face >= 0);
  const boundarySlots: number[] = [];
  const creaseDot = Math.cos(CAD_CREASE_ANGLE);
  // Two topology faces that meet tangentially — the halves of a sphere or a
  // cylinder split at a seam, a fillet rolling into its wall — are one smooth
  // surface. Creasing their shared vertices gave each side its own one-sided
  // normal, and the two disagreed by up to the tessellation's angular
  // deflection: a faint ring around a sphere's equator, a line along every
  // fillet rim. Smooth across them; any genuine crease stays split.
  const isTangentPair =
    topology && topology.faces.length > 1
      ? tangentFacePairs(mesh, topology.faces)
      : null;
  if (isTangentPair) onTangentPairs?.(isTangentPair);
  for (let slot = 0; slot < edgeCount; slot += 1) {
    // Non-manifold edges stay creased; smoothing across more than two incident
    // faces can blend unrelated shells that merely share indexed vertices.
    const secondSide = edgeSecondCorner[slot]!;
    if (secondSide < 0) {
      boundarySlots.push(slot);
      continue;
    }
    const firstSide = edgeFirstCorner[slot]!;
    const first = Math.floor(firstSide / 3);
    const second = Math.floor(secondSide / 3);
    const firstTopologyFace = topologyFaceByTriangle[first]!;
    const secondTopologyFace = topologyFaceByTriangle[second]!;
    const hasTopologyFace = firstTopologyFace >= 0 || secondTopologyFace >= 0;
    const crossesFaces =
      hasTopologyFace && firstTopologyFace !== secondTopologyFace;
    const shouldSmooth = hasTopologyFace
      ? firstTopologyFace >= 0 &&
        (firstTopologyFace === secondTopologyFace ||
          isTangentPair?.(firstTopologyFace, secondTopologyFace) === true)
      : faceNormals[first * 3]! * faceNormals[second * 3]! +
          faceNormals[first * 3 + 1]! * faceNormals[second * 3 + 1]! +
          faceNormals[first * 3 + 2]! * faceNormals[second * 3 + 2]! +
          DOT_EPSILON >=
        creaseDot;
    // A deferred-topology preview still outlines every face boundary,
    // tangent ones included, as the committed body's edges would.
    if (crossesFaces || !shouldSmooth) boundarySlots.push(slot);
    if (!shouldSmooth) continue;
    // A repeated-index triangle contributes both sides of its nonzero edge.
    // If those are its only two incidents, the original corners already coincide.
    if (first === second) continue;
    const firstNext = first * 3 + ((firstSide + 1) % 3);
    const secondNext = second * 3 + ((secondSide + 1) % 3);
    const from = sourceIndices[firstSide]!;
    if (from === sourceIndices[firstNext]) {
      // A zero-length indexed edge joins the first occurrence on either face.
      union(cornerForVertex(first, from), cornerForVertex(second, from));
    } else if (from === sourceIndices[secondSide]) {
      union(firstSide, secondSide);
      union(firstNext, secondNext);
    } else {
      union(firstSide, secondNext);
      union(firstNext, secondSide);
    }
  }

  // Render vertices are numbered by each group's first corner, in corner
  // order, and group normals accumulate in that same order.
  const groupOfCorner = new Int32Array(cornerCount);
  const groupOfRoot = new Int32Array(cornerCount).fill(-1);
  const renderSources: number[] = [];
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const root = find(corner);
    let group = groupOfRoot[root]!;
    if (group < 0) {
      group = renderSources.length;
      groupOfRoot[root] = group;
      renderSources.push(sourceIndices[corner]!);
    }
    groupOfCorner[corner] = group;
  }
  const groupCount = renderSources.length;
  const sums = new Float64Array(groupCount * 3);
  // Exact surface normals where the face's analytic surface defines them;
  // see `analyticFaceNormals` for the sliver strips this keeps out.
  const surfaceNormals =
    completeTopology && topology
      ? analyticFaceNormals(mesh, topology.faces)
      : null;
  const exact = new Float64Array(3);
  for (let corner = 0; corner < cornerCount; corner += 1) {
    const group = groupOfCorner[corner]! * 3;
    const face = (corner - (corner % 3)) | 0;
    const angle = cornerAngles[corner]!;
    const normalAt = surfaceNormals?.[topologyFaceByTriangle[face / 3]!];
    const source = sourceIndices[corner]! * 3;
    if (
      normalAt &&
      normalAt(
        sourcePositions[source]!,
        sourcePositions[source + 1]!,
        sourcePositions[source + 2]!,
        exact
      )
    ) {
      sums[group] = sums[group]! + exact[0]! * angle;
      sums[group + 1] = sums[group + 1]! + exact[1]! * angle;
      sums[group + 2] = sums[group + 2]! + exact[2]! * angle;
      continue;
    }
    sums[group] = sums[group]! + faceNormals[face]! * angle;
    sums[group + 1] = sums[group + 1]! + faceNormals[face + 1]! * angle;
    sums[group + 2] = sums[group + 2]! + faceNormals[face + 2]! * angle;
  }
  const vertices = new Float32Array(groupCount * 3);
  const normals = new Float32Array(groupCount * 3);
  for (let group = 0; group < groupCount; group += 1) {
    const source = renderSources[group]! * 3;
    vertices[group * 3] = sourcePositions[source]!;
    vertices[group * 3 + 1] = sourcePositions[source + 1]!;
    vertices[group * 3 + 2] = sourcePositions[source + 2]!;
    const x = sums[group * 3]!;
    const y = sums[group * 3 + 1]!;
    const z = sums[group * 3 + 2]!;
    const scale = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    normals[group * 3] = x * scale;
    normals[group * 3 + 1] = y * scale;
    normals[group * 3 + 2] = z * scale;
  }
  // The index width THREE chooses for a plain array of the same values.
  const indices =
    groupCount - 1 >= 65535
      ? new Uint32Array(cornerCount)
      : new Uint16Array(cornerCount);
  indices.set(groupOfCorner);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute(
    COPLANAR_DEPTH_ATTRIBUTE,
    new THREE.BufferAttribute(new Float32Array(groupCount), 1)
  );
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  if (completeTopology) {
    const outline = new Float32Array(boundarySlots.length * 6);
    for (let i = 0; i < boundarySlots.length; i += 1) {
      const side = edgeFirstCorner[boundarySlots[i]!]!;
      const first = sourceIndices[side]!;
      const second = sourceIndices[side - (side % 3) + ((side + 1) % 3)]!;
      const start = Math.min(first, second) * 3;
      const end = Math.max(first, second) * 3;
      outline[i * 6] = sourcePositions[start]!;
      outline[i * 6 + 1] = sourcePositions[start + 1]!;
      outline[i * 6 + 2] = sourcePositions[start + 2]!;
      outline[i * 6 + 3] = sourcePositions[end]!;
      outline[i * 6 + 4] = sourcePositions[end + 1]!;
      outline[i * 6 + 5] = sourcePositions[end + 2]!;
    }
    topologyBoundaryOutlines.set(geometry, outline);
  }
  const layoutBytes =
    cornerCount * 4 +
    groupCount * 4 +
    vertices.length * 8 +
    (topology?.faces.length ?? 0) * 16;
  if (topology && completeTopology && layoutBytes <= 1024 * 1024) {
    exactSmoothingLayouts.set(geometry, {
      sourceIndices: Uint32Array.from(sourceIndices),
      sourceVertexCount: sourcePositions.length,
      faceRanges: topology.faces.flatMap((face) => [
        face.triangleStart,
        face.triangleCount
      ]),
      renderSources: Uint32Array.from(renderSources),
      normalSums: new Float64Array(vertices.length)
    });
  }
  return geometry;
}

/** CPU-only preparation, safe to run in a dedicated viewport worker. */
export function prepareBodyGeometry(
  body: Pick<BodyPreparationInput, 'mesh' | 'topology'>,
  onTangentPairs?: (pairs: ReturnType<typeof tangentFacePairs>) => void
): PreparedBodyGeometry {
  const geometry = geometryFromMesh(body.mesh, body.topology, onTangentPairs);
  const layout = exactSmoothingLayouts.get(geometry);
  const result: PreparedBodyGeometry = {
    positions: geometry.getAttribute('position').array as Float32Array,
    normals: geometry.getAttribute('normal').array as Float32Array,
    depth: geometry.getAttribute(COPLANAR_DEPTH_ATTRIBUTE)
      .array as Float32Array,
    indices: geometry.index!.array as Uint16Array | Uint32Array,
    ...(topologyBoundaryOutlines.has(geometry)
      ? { outline: topologyBoundaryOutlines.get(geometry)! }
      : {}),
    ...(layout
      ? {
          layout: {
            sourceIndices: layout.sourceIndices,
            sourceVertexCount: layout.sourceVertexCount,
            faceRanges: layout.faceRanges,
            renderSources: layout.renderSources
          }
        }
      : {})
  };
  geometry.dispose();
  return result;
}

function preparedGeometry(data: PreparedBodyGeometry): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.BufferAttribute(data.positions.slice(), 3)
  );
  geometry.setAttribute(
    'normal',
    new THREE.BufferAttribute(data.normals.slice(), 3)
  );
  geometry.setAttribute(
    COPLANAR_DEPTH_ATTRIBUTE,
    new THREE.BufferAttribute(data.depth.slice(), 1)
  );
  geometry.setIndex(new THREE.BufferAttribute(data.indices.slice(), 1));
  if (data.outline) topologyBoundaryOutlines.set(geometry, data.outline);
  if (data.layout)
    exactSmoothingLayouts.set(geometry, {
      ...data.layout,
      normalSums: new Float64Array(data.positions.length)
    });
  return geometry;
}

/** Viewport size in CSS pixels; fat-line widths are expressed in the same unit. */
export interface FatLineResolution {
  width: number;
  height: number;
}

export interface FatLineOptions {
  color: THREE.ColorRepresentation;
  /** Width in CSS pixels. Screen-space, so it survives camera zoom. */
  linewidth: number;
  opacity?: number;
  depthTest?: boolean;
  /**
   * Overlay lines normally test the solid depth buffer without modifying it.
   * Opt in only for geometry that must occlude later transparent passes.
   */
  depthWrite?: boolean;
  /** Viewport size the shader rasterizes against; keep it in sync on resize. */
  resolution?: FatLineResolution;
  /**
   * World distance the line is drawn toward the camera, for depth only. See
   * `fatLineDepthBiasForExtent`; zero for lines that are not drawn on a solid.
   */
  depthBias?: number;
}

/**
 * How far an edge drawn on a solid is pulled toward the camera, as a fraction
 * of the body's extent.
 *
 * An edge and the faces either side of it are tessellated separately, each
 * within the display chord error (`DISPLAY_LINEAR_DEFLECTION_RATIO`, 2e-4 of
 * the extent). Where a face's chord lies outside the edge's — any curved
 * neighbour, a chamfer cone or a fillet — the edge sits up to twice that
 * behind the face, and the face's one-unit polygon offset is many orders too
 * small to cover it. The depth test then hid stretches of every edge on a
 * curved surface: idle edges read as dashed, and a selected rim lost whole
 * arcs at close zoom. Pulled forward by four times the worst case, they draw
 * whole, while an edge genuinely behind the part — further back than a fifth
 * of a percent of the body — still hides.
 */
export const FAT_LINE_DEPTH_BIAS_RATIO = 2e-3;

export function fatLineDepthBiasForExtent(extent: number): number {
  return Number.isFinite(extent) && extent > 0
    ? extent * FAT_LINE_DEPTH_BIAS_RATIO
    : 0;
}

const DEPTH_BIAS_UNIFORM_ANCHOR = 'uniform vec2 resolution;';
const DEPTH_BIAS_VIEW_ANCHOR =
  'vec4 end = modelViewMatrix * vec4( instanceEnd, 1.0 );';

// Both native and expanded screen-space edges use this view-space endpoint.
const EDGE_VIEW_BIAS = /* glsl */ `
  uniform float depthBias;
  void biasEdgeEndpoint(inout vec4 endpoint) {
    if (depthBias > 0.0) {
      if (projectionMatrix[2][3] == -1.0) {
        endpoint.xyz *= max(1.0 - depthBias / max(length(endpoint.xyz), 1e-6), 0.5);
      } else {
        endpoint.z += depthBias;
      }
    }
  }
`;

/**
 * LineMaterial's vertex shader with a `depthBias` uniform.
 *
 * Perspective moves each end along its own view ray, which leaves its screen
 * position and pixel width exactly where they were; orthographic moves it
 * along view z, which has the same property there. Only depth changes, so a
 * biased line still lies on its edge to the pixel.
 */
const DEPTH_BIASED_LINE_VERTEX_SHADER = (() => {
  const source = new LineMaterial().vertexShader;
  if (
    !source.includes(DEPTH_BIAS_UNIFORM_ANCHOR) ||
    !source.includes(DEPTH_BIAS_VIEW_ANCHOR)
  ) {
    throw new Error('LineMaterial shader changed: depth bias anchors missing.');
  }
  return source
    .replace(
      DEPTH_BIAS_UNIFORM_ANCHOR,
      `${DEPTH_BIAS_UNIFORM_ANCHOR}\n${EDGE_VIEW_BIAS}`
    )
    .replace(
      DEPTH_BIAS_VIEW_ANCHOR,
      `${DEPTH_BIAS_VIEW_ANCHOR}
      biasEdgeEndpoint(start);
      biasEdgeEndpoint(end);`
    );
})();

const CLIPPING_FRAGMENT_INCLUDE = '#include <clipping_planes_fragment>';
const FRAGMENT_MAIN_ANCHOR = 'void main() {';
const FRAGMENT_OUTPUT_ANCHOR =
  'gl_FragColor = vec4( diffuseColor.rgb, alpha );';

/**
 * How a fat line splits against its translucent body's own faces (#2018);
 * see `translucentEdges.ts`. `Off` is every line that is not a translucent
 * body's resting ink, and every render the prepass was not made for.
 */
export const FAT_LINE_SELF_OCCLUSION = {
  OFF: 0,
  /** Drops the fragments the body's own faces hide. */
  UNHIDDEN: 1,
  /** Keeps only those: the faint twin that draws them. */
  HIDDEN: 2
} as const;
export type FatLineSelfOcclusionMode =
  (typeof FAT_LINE_SELF_OCCLUSION)[keyof typeof FAT_LINE_SELF_OCCLUSION];

/**
 * A translucent body's own front depth, rendered for the frame about to be
 * drawn: which body (`owner`, encoded in red and green) is nearest at each
 * pixel, and its depth. `screen` is 1 / the drawing buffer size.
 */
export interface FatLineSelfOcclusion {
  ownerMap: THREE.Texture;
  depthMap: THREE.Texture;
  screen: THREE.Vector2;
  owner: number;
}

const SELF_OCCLUSION_PARS = /* glsl */ `
uniform float selfOcclusionMode;
uniform float selfOcclusionOwner;
uniform sampler2D selfOcclusionOwnerMap;
uniform sampler2D selfOcclusionDepth;
uniform vec2 selfOcclusionScreen;
`;

// After every derivative the stroke takes: a discard may not precede them.
const SELF_OCCLUSION_APPLY = /* glsl */ `
if ( selfOcclusionMode > 0.5 ) {
  vec2 selfUv = gl_FragCoord.xy * selfOcclusionScreen;
  vec4 selfId = texture2D( selfOcclusionOwnerMap, selfUv );
  float selfOwner = floor( selfId.r * 255.0 + 0.5 ) + 256.0 * floor( selfId.g * 255.0 + 0.5 );
  bool selfHidden = abs( selfOwner - selfOcclusionOwner ) < 0.5 &&
    gl_FragCoord.z > texture2D( selfOcclusionDepth, selfUv ).r;
  if ( selfHidden == ( selfOcclusionMode < 1.5 ) ) discard;
}
`;

/**
 * LineMaterial's fragment shader with a hard section-plane clip.
 *
 * Fat lines turn on `alphaToCoverage` for their round caps, and three.js then
 * clips with its antialiased branch: it fades `diffuseColor.a` across the
 * plane and discards only where that reaches exactly zero. LineMaterial
 * writes its own `alpha`, never `diffuseColor.a`, so the fade is lost, and a
 * short segment seen nearly end-on (a thread's coil, a silhouette piece) has
 * a screen-space gradient wide enough that it is never zero: those pieces
 * of the removed half drew as dotted outlines over a section (#1626). Edges
 * need no soft clip boundary, so the plain discard branch is used.
 */
const HARD_CLIPPED_LINE_FRAGMENT_SHADER = (() => {
  const source = new LineMaterial().fragmentShader;
  if (
    !source.includes(CLIPPING_FRAGMENT_INCLUDE) ||
    !source.includes(FRAGMENT_MAIN_ANCHOR) ||
    !source.includes(FRAGMENT_OUTPUT_ANCHOR)
  ) {
    throw new Error('LineMaterial shader changed: fragment anchors missing.');
  }
  return source
    .replace(
      FRAGMENT_MAIN_ANCHOR,
      `${SELF_OCCLUSION_PARS}\n${FRAGMENT_MAIN_ANCHOR}`
    )
    .replace(
      FRAGMENT_OUTPUT_ANCHOR,
      `${SELF_OCCLUSION_APPLY}\n${FRAGMENT_OUTPUT_ANCHOR}`
    )
    .replace(
      CLIPPING_FRAGMENT_INCLUDE,
      `#ifdef ALPHA_TO_COVERAGE
				#undef ALPHA_TO_COVERAGE
				${CLIPPING_FRAGMENT_INCLUDE}
				#define ALPHA_TO_COVERAGE
			#else
				${CLIPPING_FRAGMENT_INCLUDE}
			#endif`
    );
})();

/** Standard sharp-edge ink on native one-pixel segments during navigation. */
export function nativeEdgeMaterial(
  source: LineMaterial
): THREE.ShaderMaterial | null {
  if (
    source.vertexShader !== DEPTH_BIASED_LINE_VERTEX_SHADER ||
    source.fragmentShader !== HARD_CLIPPED_LINE_FRAGMENT_SHADER
  )
    return null;
  return new THREE.ShaderMaterial({
    uniforms: source.uniforms,
    transparent: source.transparent,
    depthTest: source.depthTest,
    depthWrite: source.depthWrite,
    depthFunc: source.depthFunc,
    toneMapped: source.toneMapped,
    fog: source.fog,
    clipping: source.clipping,
    // vUv=0 is the fully covered center of the original LineMaterial stroke.
    fragmentShader: source.fragmentShader,
    vertexShader: /* glsl */ `
      #include <common>
      #include <fog_pars_vertex>
      #include <logdepthbuf_pars_vertex>
      #include <clipping_planes_pars_vertex>
      varying vec2 vUv;
      ${EDGE_VIEW_BIAS}
      void main() {
        vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
        biasEdgeEndpoint(mvPosition);
        gl_Position = projectionMatrix * mvPosition;
        vUv = vec2(0.0);
        #include <logdepthbuf_vertex>
        #include <clipping_planes_vertex>
        #include <fog_vertex>
      }
    `
  });
}

/**
 * The stencil bit a translucent line uses to draw each pixel once.
 *
 * A LineSegments2 batch is one quad per segment with a round cap at each end,
 * so neighbouring segments overlap at every joint. Opaque, that is invisible;
 * at the x-ray twins' 0.34 opacity each overlap blends twice and the line
 * reads as a string of beads. The first fragment to reach a sample marks this
 * bit and every later one from a marked sample is dropped. Bit 1 belongs to
 * the opaque bodies (`OPAQUE_BODY_STENCIL`); everything that reads it masks
 * this one out, and the stencil buffer is cleared with each frame.
 *
 * Alpha to coverage goes off with it. At a third of full opacity it turns the
 * line body into a sparse coverage mask that, blended at the same alpha on
 * top, all but vanished — measured on the flange's hidden hub rim, only the
 * doubled caps survived, so a hidden edge drew as a row of dots.
 */
export const TRANSLUCENT_LINE_STENCIL = 2;

/**
 * The same, for a translucent body's faint self-hidden edges (#2018). Their
 * own bit: they draw at `BODY_EDGE`, before the highlight tiers' x-ray twins,
 * and a shared bit would let a faint rim drop a hidden selection's samples.
 */
export const SELF_HIDDEN_LINE_STENCIL = 4;

/** Makes a translucent fat line blend once per pixel instead of per segment. */
export function drawFatLineOncePerPixel(
  material: LineMaterial,
  bit: number = TRANSLUCENT_LINE_STENCIL
) {
  material.alphaToCoverage = false;
  material.stencilWrite = true;
  material.stencilRef = bit;
  material.stencilFunc = THREE.NotEqualStencilFunc;
  material.stencilFuncMask = bit;
  material.stencilWriteMask = bit;
  material.stencilZPass = THREE.ReplaceStencilOp;
}

/**
 * Stable CAD viewport hierarchy for coincident display geometry.
 *
 * Model geometry stays untouched: solid faces populate the depth buffer, then
 * depth-aware line overlays resolve same-location representations by policy.
 */
export const VIEWPORT_RENDER_ORDER = {
  /**
   * The stage tier: everything the model sits on or in front of. Opaque
   * bodies draw in three.js's opaque pass, which precedes every transparent
   * object whatever its render order, but a translucent body shares the
   * transparent list with these decorations. At one shared render order that
   * list falls back to object distance, so whichever origin the camera was
   * nearer to drew last: the grid and the ground shadow painted crisply over
   * a translucent housing from some views and not others, and the axes
   * (which drew after the grid) always did. Keeping the whole stage below
   * `BODY_FACE` draws it first, so a translucent body blends over it like
   * glass over a floor.
   */
  BACKDROP: -4,
  GRID: -3,
  /**
   * After the grid: its lines are painted on the floor the shadow falls on,
   * so the shadow darkens them. At a shared order this flipped with the view.
   */
  GROUND_SHADOW: -2,
  /** After the grid, whose translucent fragments would wash over them. */
  WORLD_AXES: -1,
  BODY_FACE: 0,
  /**
   * A selected face's own-colour fill. Under the edges, so the rim that
   * carries the selection and the face's own edges draw over it.
   */
  SELECTED_FACE_FILL: 7,
  BODY_EDGE: 8,
  SKETCH_FILL: 9,
  SKETCH_CURVE: 10,
  HOVER_HIGHLIGHT: 15,
  SELECTED_GEOMETRY: 16,
  ACTIVE_SKETCH: 20
} as const;

/**
 * Shared material for every screen-space polyline in the viewport.
 *
 * WebGL's native line primitive is locked to a single device pixel and picks
 * up almost nothing from the framebuffer's MSAA, so it staircases badly on
 * curves — a sketch circle came out as one hard pixel with no falloff at all.
 * Line2 draws the line as a quad instead, whose long edges MSAA does resolve,
 * which is where the antialiasing actually comes from.
 *
 * `alphaToCoverage` only reaches the shader's rounded endcaps; measured across
 * a body edge it leaves the line body byte-for-byte identical. It is on because
 * the caps are otherwise hard-clipped, not because it smooths the length.
 */
export function createFatLineMaterial(options: FatLineOptions): LineMaterial {
  const material = new LineMaterial({
    color: options.color,
    linewidth: options.linewidth,
    transparent: true,
    alphaToCoverage: true,
    opacity: options.opacity ?? 1,
    depthTest: options.depthTest ?? true,
    // Body edges, sketches, and highlights can be coincident. Let the opaque
    // face depth buffer preserve occlusion, but never let one overlay's
    // independently tessellated quad mask another overlay drawn later.
    depthWrite: options.depthWrite ?? false
  });
  // Every fat line carries the uniform, so they all share one program.
  material.vertexShader = DEPTH_BIASED_LINE_VERTEX_SHADER;
  material.fragmentShader = HARD_CLIPPED_LINE_FRAGMENT_SHADER;
  material.uniforms.depthBias = { value: Math.max(options.depthBias ?? 0, 0) };
  material.uniforms.selfOcclusionMode = { value: FAT_LINE_SELF_OCCLUSION.OFF };
  material.uniforms.selfOcclusionOwner = { value: 0 };
  material.uniforms.selfOcclusionOwnerMap = { value: null };
  material.uniforms.selfOcclusionDepth = { value: null };
  material.uniforms.selfOcclusionScreen = { value: new THREE.Vector2(1, 1) };
  material.resolution.set(
    Math.max(options.resolution?.width ?? 1, 1),
    Math.max(options.resolution?.height ?? 1, 1)
  );
  return material;
}

/**
 * Points a fat line's self-occlusion at this frame's prepass, or turns it off
 * (`binding` null or `mode` OFF). Uniform writes only: no recompile, and the
 * navigation stand-in, which shares the uniforms, follows.
 */
export function setFatLineSelfOcclusion(
  material: LineMaterial,
  binding: FatLineSelfOcclusion | null,
  mode: FatLineSelfOcclusionMode
) {
  const uniforms = material.uniforms;
  const active = binding !== null && mode !== FAT_LINE_SELF_OCCLUSION.OFF;
  uniforms.selfOcclusionMode!.value = active
    ? mode
    : FAT_LINE_SELF_OCCLUSION.OFF;
  uniforms.selfOcclusionOwner!.value = active ? binding.owner : 0;
  uniforms.selfOcclusionOwnerMap!.value = active ? binding.ownerMap : null;
  uniforms.selfOcclusionDepth!.value = active ? binding.depthMap : null;
  if (active) {
    (uniforms.selfOcclusionScreen!.value as THREE.Vector2).copy(binding.screen);
  }
}

/**
 * Antialiased polyline through `points`. Closed profiles repeat their first
 * point rather than using LineLoop, which has no fat-line equivalent.
 */
export function createFatLine(
  points: THREE.Vector3[],
  options: FatLineOptions & { closed?: boolean }
): Line2 {
  const vertices =
    options.closed && points.length > 2 ? [...points, points[0]!] : points;
  const geometry = new LineGeometry();
  geometry.setPositions(
    vertices.flatMap((point) => [point.x, point.y, point.z])
  );
  const line = new Line2(geometry, createFatLineMaterial(options));
  line.computeLineDistances();
  return line;
}

/** Antialiased disjoint segments from flat xyz pairs (two points per segment). */
export function createFatLineSegments(
  positions: ArrayLike<number>,
  options: FatLineOptions
): LineSegments2 {
  const geometry = new LineSegmentsGeometry();
  // `setPositions` keeps a Float32Array as-is and copies anything else into
  // one, so `Array.from` here built a whole JS array for three to immediately
  // throw away. Callers holding a typed array now hand it straight over.
  geometry.setPositions(
    positions instanceof Float32Array ? positions : Float32Array.from(positions)
  );
  const segments = new LineSegments2(geometry, createFatLineMaterial(options));
  segments.computeLineDistances();
  return segments;
}

/**
 * Refreshes every fat line under `root` after a resize. Fat-line widths are in
 * CSS pixels, so the shader needs the viewport size; a registry of materials
 * would have to be kept in sync by hand at each creation site, and the body
 * rebuild used to clear one out from under the handle rigs.
 */
export function syncFatLineResolution(
  root: THREE.Object3D,
  width: number,
  height: number
) {
  const safeWidth = Math.max(width, 1);
  const safeHeight = Math.max(height, 1);
  root.traverse((child: THREE.Object3D) => {
    if (child instanceof LineSegments2) {
      child.material.resolution.set(safeWidth, safeHeight);
    }
  });
}

const OPAQUE_BODY_STENCIL = 1;

// Construction decorations stay at the world origin, but must not paint over
// solids that cross the axes or XY plane. Opaque faces mark their visible
// samples before the transparent decoration pass. Read only that bit.
const DECORATION_STENCIL_TEST = {
  stencilWrite: true,
  stencilRef: 0,
  stencilFunc: THREE.EqualStencilFunc,
  stencilFuncMask: OPAQUE_BODY_STENCIL,
  stencilWriteMask: 0
};

/**
 * The material every committed solid is drawn in. Code that needs the body's
 * own material (buffer reuse, the selected-face fill) checks with
 * {@link isBodyMaterial} rather than naming the three.js class, so changing
 * the shading model is one edit here instead of a silent fallback elsewhere:
 * an `instanceof` against the old class would quietly stop matching and send
 * every edit down the full-rebuild path.
 */
export type BodyMaterial = THREE.MeshStandardMaterial;

/** Whether `material` is a committed solid's material ({@link BodyMaterial}). */
export function isBodyMaterial(material: unknown): material is BodyMaterial {
  return material instanceof THREE.MeshStandardMaterial;
}

/**
 * The CAD body material: a satin, non-metallic physically based finish lit by
 * the studio rig (`studio.ts`). Its ambient term comes from the gradient
 * environment, which is what gives tops, walls and undersides their own
 * values; Phong ignored `scene.environment` entirely, which is why every face
 * used to sit in one narrow band (U10). The environment holds no small
 * features, so the reflection crawl across long tessellation triangles that
 * once sent bodies to Phong has nothing sharp to reflect.
 */
export function createBodyMaterial(
  body: GeometryBodyRepresentation
): BodyMaterial {
  const opacity = body.opacity ?? 1;
  const translucent = opacity < 1;
  // Every exact result replaces the body's object, and the old one is
  // disposed before the new one draws: without this each commit, undo or
  // redo relinked the body shader from scratch.
  // The settled ambient occlusion (ambientOcclusion.ts) wraps the coplanar
  // depth hooks; until a viewer computes a frame it does nothing.
  return withBodyAmbientOcclusion(
    withCoplanarDepth(
      keepProgram(
        new THREE.MeshStandardMaterial({
          color: body.color,
          roughness: STUDIO_RIG.material.roughness,
          metalness: STUDIO_RIG.material.metalness,
          // A planar face now carries a gentle gradient, and on 8-bit output a
          // gradient that spans one or two levels shows as a hard contour
          // across the face. Dithering breaks the contour up.
          dithering: true,
          transparent: translucent,
          opacity,
          // Translucent walls must not write depth or back faces and interior
          // features hidden behind them would be culled instead of showing through.
          depthWrite: !translucent,
          stencilWrite: !translucent,
          stencilRef: OPAQUE_BODY_STENCIL,
          stencilWriteMask: OPAQUE_BODY_STENCIL,
          stencilZPass: THREE.ReplaceStencilOp,
          // Push only the disposable face rasterization back by the smallest
          // practical depth-buffer bias. GL line materials ignore polygonOffset;
          // keeping the bias on the faces lets depth-tested edge/sketch overlays
          // sit stably on their exact model plane without moving authoritative
          // geometry.
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
          // Exact kernels emit consistently oriented closed faces. Keep culling on
          // so an orientation regression remains visible instead of being hidden by
          // a double-sided material.
          side: THREE.FrontSide
        })
      )
    )
  );
}

/**
 * Builds the render object for one body: a studio-shaded mesh plus a subtle
 * feature-edge overlay for the classic CAD look. Body vertices are already
 * in world space (the kernel bakes transforms), so no placement is applied.
 *
 * The overlay is a fallback only. Bodies that carry B-rep topology get their
 * edges from the exact curves instead (the viewer draws one fat line per
 * topology edge), and drawing both put two lines along nearly — but not
 * exactly — the same path. A body that arrives without topology, such as one
 * restored from a persisted mesh, has no exact curves to draw, so tessellated
 * feature edges remain its only outline.
 */
export function createObjectForBody(
  body: GeometryBodyRepresentation,
  resolution?: FatLineResolution,
  /**
   * A caller that prepares its own copy (the project thumbnail) passes it
   * here, possibly empty. The viewer's preparation cache is then neither read
   * nor released, so a card drawn mid-open never takes the arrays the
   * viewport is about to install.
   */
  own?: { prepared?: PreparedBodyGeometry }
): THREE.Object3D {
  // Large STL references have source facets and no CAD topology. Use their
  // existing buffers without building smoothing groups or an edge overlay.
  const largeReference =
    body.meshReference === true &&
    body.mesh.indices.length > MAX_MESH_SOLID_CONVERSION_TRIANGLES * 3;
  const prepared = own ? own.prepared : preparedBodies.get(body)?.geometry;
  const geometry = largeReference
    ? new THREE.BufferGeometry()
        .setAttribute(
          'position',
          new THREE.BufferAttribute(body.mesh.vertices, 3)
        )
        .setIndex(new THREE.BufferAttribute(body.mesh.indices, 1))
    : prepared
      ? preparedGeometry(prepared)
      : (takeStagedPlate(body.mesh, body.topology) ??
        geometryFromMesh(body.mesh, body.topology));
  // Positions/normals and coplanar depth are mutable per installed object.
  // Keep their copies isolated, but release the immutable staging arrays.
  if (!own) releasePreparedBodyGeometry(body);
  const material = createBodyMaterial(body);
  const mesh = new THREE.Mesh(geometry, material);
  if (largeReference) {
    material.flatShading = true;
    mesh.userData.meshFacetWireframe = true;
  }
  mesh.name = body.name;
  mesh.renderOrder = VIEWPORT_RENDER_ORDER.BODY_FACE;
  syncBodyShadowCasting(mesh);
  // CAD solids cast onto the ground plane but do not receive the shadow map.
  // Self-shadowing on long tessellation triangles creates false triangular
  // bands across otherwise planar analytic faces.
  mesh.receiveShadow = false;

  if (!largeReference && !body.topology?.edges.length) {
    // A deferred-topology preview outlines its B-rep face boundaries; only a
    // body without face ranges falls back to tessellated feature edges.
    const boundary = topologyBoundaryOutlines.get(geometry);
    const featureEdges = boundary
      ? undefined
      : new THREE.EdgesGeometry(geometry, 24);
    if (!geometry.boundingSphere) geometry.computeBoundingSphere();
    // The resting ink of the topology edge overlay: a drag's preview is drawn through here and its commit through the
    // overlay, so the outline must not change at release. At partial opacity
    // the overlapping caps of neighbouring segments blended twice and the
    // coverage dither broke the line up, and without the depth bias a
    // curved face's chords hid stretches of its rim: preview arcs read as
    // beaded, dashed lines that turned crisp only once applied.
    const edges = createFatLineSegments(
      boundary ?? featureEdges!.getAttribute('position').array,
      {
        color: SELECTION_SEMANTICS.idle.edge,
        linewidth: SELECTION_SEMANTICS.idle.edgeWidth,
        opacity: SELECTION_SEMANTICS.idle.edgeOpacity,
        resolution,
        depthBias: fatLineDepthBiasForExtent(
          2 * (geometry.boundingSphere?.radius ?? 0)
        )
      }
    );
    featureEdges?.dispose();
    topologyBoundaryOutlines.delete(geometry);
    edges.raycast = () => undefined; // selection picks faces, not edge lines
    edges.name = 'body-edge';
    edges.renderOrder = VIEWPORT_RENDER_ORDER.BODY_EDGE;
    mesh.add(edges);
  }
  return mesh;
}

/** A worker message clones unchanged bodies; compare without serializing mesh arrays. */
export function sameBodyProjection(
  previous: GeometryBodyRepresentation,
  next: GeometryBodyRepresentation
): boolean {
  const a = previous.projectionRevision;
  const b = next.projectionRevision;
  if (
    a &&
    b &&
    a.session === b.session &&
    (a.geometry !== b.geometry ||
      a.topology !== b.topology ||
      a.metadata !== b.metadata)
  )
    return false;
  // Revisions may survive a saved document or a caller's immutable copy.
  // Equal tags alone cannot certify a modified projection's payload.
  return equalProjectionValue(previous, next);
}

/** Quantities and recognition metadata do not change smoothing or GPU buffers. */
export function sameBodyRenderGeometry(
  previous: GeometryBodyRepresentation,
  next: GeometryBodyRepresentation
): boolean {
  const a = previous.projectionRevision;
  const b = next.projectionRevision;
  if (a && b && a.session === b.session && a.geometry !== b.geometry)
    return false;
  return (
    previous.meshReference === next.meshReference &&
    equalProjectionValue(previous.mesh, next.mesh) &&
    analyticShadingKey(previous.topology?.faces) ===
      analyticShadingKey(next.topology?.faces) &&
    equalProjectionValue(
      previous.topology?.faces.flatMap((face) => [
        face.triangleStart,
        face.triangleCount
      ]),
      next.topology?.faces.flatMap((face) => [
        face.triangleStart,
        face.triangleCount
      ])
    )
  );
}

/** Optional analysis leaves the geometry used by picking and edge overlays intact. */
export function sameBodyPickingTopology(
  previous: GeometryBodyRepresentation,
  next: GeometryBodyRepresentation
): boolean {
  return (
    equalProjectionValue(previous.topology?.faces, next.topology?.faces) &&
    equalProjectionValue(previous.topology?.edges, next.topology?.edges)
  );
}

/** Keep the viewport's input stable when only quantities/proofs arrive. */
export function reuseRenderBodies(
  previous: readonly GeometryBodyRepresentation[] | undefined,
  next: readonly GeometryBodyRepresentation[]
): readonly GeometryBodyRepresentation[] {
  if (!previous) return next;
  const byId = new Map(previous.map((body) => [body.bodyId, body]));
  const retained = next.map((body) => {
    const before = byId.get(body.bodyId);
    return before &&
      before.name === body.name &&
      before.color === body.color &&
      before.opacity === body.opacity &&
      before.consumed === body.consumed &&
      equalProjectionValue(before.bbox, body.bbox) &&
      sameBodyRenderGeometry(before, body) &&
      sameBodyPickingTopology(before, body)
      ? before
      : body;
  });
  return retained.length === previous.length &&
    retained.every((body, i) => body === previous[i])
    ? previous
    : retained;
}

function equalProjectionValue(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object')
    return false;
  if (ArrayBuffer.isView(left) || ArrayBuffer.isView(right)) {
    return (
      (left instanceof Float32Array || left instanceof Uint32Array) &&
      (right instanceof Float32Array || right instanceof Uint32Array) &&
      sameMeshBuffer(left, right)
    );
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, i) => equalProjectionValue(value, right[i]))
    );
  }
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every(
      (key) => Object.hasOwn(b, key) && equalProjectionValue(a[key], b[key])
    )
  );
}

/**
 * Whether a body casts the ground shadow follows its blending: a translucent
 * body casts none. three.js shadow maps are binary — a 40% housing would
 * otherwise drop the same full, dark footprint as a solid block — and there is
 * no partial shadow to fall back to. `opacity` defaults to the material's;
 * the viewer passes the body's applied opacity instead, so a transient fade
 * (the sketch recede) does not switch the shadow off. Returns true when the
 * flag changed, so the caller can thaw the frozen shadow map, which is not
 * re-rendered on its own.
 */
export function syncBodyShadowCasting(
  mesh: THREE.Mesh,
  opacity: number = Array.isArray(mesh.material)
    ? Math.min(...mesh.material.map((entry) => entry.opacity))
    : mesh.material.opacity
): boolean {
  const casts = opacity >= 1;
  if (mesh.castShadow === casts) return false;
  mesh.castShadow = casts;
  return true;
}

/** Updates body blending without touching geometry or an active drag pose. */
export function updateBodyMaterialOpacity(
  material: THREE.Material,
  opacity: number
): void {
  if (material.transparent !== opacity < 1) material.needsUpdate = true;
  material.opacity = opacity;
  material.transparent = opacity < 1;
  material.depthWrite = opacity >= 1;
  material.stencilWrite = opacity >= 1;
}

/**
 * Reuses an exact body's GPU buffers only when triangle connectivity and face
 * partitions are unchanged. Those define the original smoothing groups;
 * positions and angle-weighted normals are recomputed without rebuilding them.
 * False leaves the object untouched so the caller can replace it normally.
 */
export function updateObjectForBody(
  object: THREE.Object3D,
  body: GeometryBodyRepresentation
): boolean {
  if (
    !(object instanceof THREE.Mesh) ||
    !isBodyMaterial(object.material) ||
    !body.topology?.edges.length
  )
    return false;
  const geometry = object.geometry as THREE.BufferGeometry;
  const layout = exactSmoothingLayouts.get(geometry);
  const source = body.mesh;
  const ranges = body.topology.faces.flatMap((face) => [
    face.triangleStart,
    face.triangleCount
  ]);
  if (
    !layout ||
    source.vertices.length !== layout.sourceVertexCount ||
    source.indices.length !== layout.sourceIndices.length ||
    ranges.length !== layout.faceRanges.length ||
    ranges.some((value, i) => value !== layout.faceRanges[i])
  )
    return false;
  for (let i = 0; i < source.indices.length; i += 1) {
    if (source.indices[i] !== layout.sourceIndices[i]) return false;
  }
  const position = geometry.getAttribute('position') as THREE.BufferAttribute;
  const normal = geometry.getAttribute('normal') as THREE.BufferAttribute;
  const renderIndices = geometry.getIndex()!;
  const sums = layout.normalSums;
  sums.fill(0);
  const vertices = source.vertices;
  for (let i = 0; i < layout.renderSources.length; i += 1) {
    const sourceIndex = layout.renderSources[i]! * 3;
    position.setXYZ(
      i,
      vertices[sourceIndex]!,
      vertices[sourceIndex + 1]!,
      vertices[sourceIndex + 2]!
    );
  }
  const surfaceNormals = analyticFaceNormals(source, body.topology.faces);
  const faceOfTriangle = new Int32Array(source.indices.length / 3).fill(-1);
  body.topology.faces.forEach((face, index) => {
    const end = Math.min(
      faceOfTriangle.length,
      Math.ceil(face.triangleStart + face.triangleCount)
    );
    for (let t = Math.max(0, Math.floor(face.triangleStart)); t < end; t += 1)
      faceOfTriangle[t] = index;
  });
  const exact = new Float64Array(3);
  for (let i = 0; i < source.indices.length; i += 3) {
    const normalAt = surfaceNormals[faceOfTriangle[i / 3]!];
    const a = source.indices[i]! * 3;
    const b = source.indices[i + 1]! * 3;
    const c = source.indices[i + 2]! * 3;
    const ux = vertices[b]! - vertices[a]!;
    const uy = vertices[b + 1]! - vertices[a + 1]!;
    const uz = vertices[b + 2]! - vertices[a + 2]!;
    const vx = vertices[c]! - vertices[a]!;
    const vy = vertices[c + 1]! - vertices[a + 1]!;
    const vz = vertices[c + 2]! - vertices[a + 2]!;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const area = Math.hypot(nx, ny, nz);
    const divisor = area || 1;
    const dot = ux * vx + uy * vy + uz * vz;
    for (let corner = 0; corner < 3; corner += 1) {
      const cornerDot =
        corner === 0
          ? dot
          : corner === 1
            ? ux * ux + uy * uy + uz * uz - dot
            : vx * vx + vy * vy + vz * vz - dot;
      const weight = Math.atan2(area, cornerDot) / divisor;
      const target = renderIndices.getX(i + corner) * 3;
      const at = corner === 0 ? a : corner === 1 ? b : c;
      if (
        normalAt &&
        normalAt(vertices[at]!, vertices[at + 1]!, vertices[at + 2]!, exact)
      ) {
        // The corner angle itself, as a fresh build weights it; `weight`
        // also divides by |n| and vanishes on a zero-area triangle.
        const angle = Math.atan2(area, cornerDot);
        sums[target] = sums[target]! + exact[0]! * angle;
        sums[target + 1] = sums[target + 1]! + exact[1]! * angle;
        sums[target + 2] = sums[target + 2]! + exact[2]! * angle;
        continue;
      }
      sums[target] = sums[target]! + nx * weight;
      sums[target + 1] = sums[target + 1]! + ny * weight;
      sums[target + 2] = sums[target + 2]! + nz * weight;
    }
  }
  for (let i = 0; i < normal.count; i += 1) {
    const x = sums[i * 3]!;
    const y = sums[i * 3 + 1]!;
    const z = sums[i * 3 + 2]!;
    const length = Math.hypot(x, y, z) || 1;
    normal.setXYZ(i, x / length, y / length, z / length);
  }
  position.needsUpdate = true;
  normal.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  // Kernel vertices are already in world space; a completed drag must not
  // apply its disposable radius/move transform a second time.
  object.position.set(0, 0, 0);
  object.quaternion.identity();
  object.scale.set(1, 1, 1);
  object.matrixAutoUpdate = true;
  object.updateMatrix();
  object.matrixWorldNeedsUpdate = true;
  object.name = body.name;
  object.material.color.set(body.color);
  updateBodyMaterialOpacity(object.material, body.opacity ?? 1);
  syncBodyShadowCasting(object as THREE.Mesh, body.opacity ?? 1);
  releasePreparedBodyGeometry(body);
  return true;
}

/**
 * The stage colours a theme repaints: the backdrop gradient, the grid lines
 * and the ground shadow's strength. Everything else in the scene (bodies,
 * edges, axes, handles) reads on either stage.
 */
export interface StagePalette {
  backdropTop: string;
  backdropMiddle: string;
  backdropBottom: string;
  gridMinor: string;
  gridMajor: string;
  /** Opacity of the soft ground shadow under the model. */
  shadowOpacity: number;
}

/** The graphite stage: the scene's colours before any theme is applied. */
export const DARK_STAGE_PALETTE: Readonly<StagePalette> = {
  backdropTop: '#222428',
  backdropMiddle: '#18191c',
  backdropBottom: '#121315',
  gridMinor: '#8f949c',
  gridMajor: '#b8bdc6',
  shadowOpacity: 0.55
};

/**
 * Repaints the stage in place, without rebuilding any material, so a theme
 * change costs one render rather than a shader relink.
 */
export function applyStagePalette(
  stage: {
    scene?: THREE.Scene;
    backdrop?: THREE.Mesh;
    grid?: THREE.Mesh;
    shadowCatcher?: THREE.Mesh;
  },
  palette: Readonly<StagePalette>
): void {
  if (stage.scene?.background instanceof THREE.Color) {
    stage.scene.background.set(palette.backdropBottom);
  }
  if (stage.backdrop) {
    const uniforms = (stage.backdrop.material as THREE.ShaderMaterial).uniforms;
    (uniforms.topColor!.value as THREE.Color).set(palette.backdropTop);
    (uniforms.middleColor!.value as THREE.Color).set(palette.backdropMiddle);
    (uniforms.bottomColor!.value as THREE.Color).set(palette.backdropBottom);
  }
  if (stage.grid) {
    const uniforms = (stage.grid.material as THREE.ShaderMaterial).uniforms;
    (uniforms.minorColor!.value as THREE.Color).set(palette.gridMinor);
    (uniforms.majorColor!.value as THREE.Color).set(palette.gridMajor);
  }
  if (stage.shadowCatcher) {
    (stage.shadowCatcher.material as THREE.ShadowMaterial).opacity =
      palette.shadowOpacity;
  }
}

/**
 * Vertical engineering-studio gradient: graphite above, near-black below
 * (or the light theme's pale greys, through applyStagePalette).
 *
 * A CanvasTexture quantises these near-black stops before WebGL sees them.
 * Screen capture then exaggerates the broad flat bands into rectangular codec
 * blocks. Owning the backdrop material lets Three apply its fragment-level
 * dithering after output colour conversion, where it can actually break up
 * those bands without changing the intended gradient.
 */
export function createGradientBackdrop(): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    dithering: true,
    fog: false,
    toneMapped: false,
    uniforms: {
      topColor: { value: new THREE.Color(DARK_STAGE_PALETTE.backdropTop) },
      middleColor: {
        value: new THREE.Color(DARK_STAGE_PALETTE.backdropMiddle)
      },
      bottomColor: {
        value: new THREE.Color(DARK_STAGE_PALETTE.backdropBottom)
      },
      middleStop: { value: 0.45 }
    },
    vertexShader: /* glsl */ `
      varying vec2 viewportUv;

      void main() {
        viewportUv = uv;
        gl_Position = vec4(position.xy, 1.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      #include <common>
      #include <dithering_pars_fragment>

      varying vec2 viewportUv;
      uniform vec3 topColor;
      uniform vec3 middleColor;
      uniform vec3 bottomColor;
      uniform float middleStop;

      void main() {
        float distanceFromTop = 1.0 - viewportUv.y;
        float topMix = clamp(distanceFromTop / middleStop, 0.0, 1.0);
        float bottomMix = clamp(
          (distanceFromTop - middleStop) / (1.0 - middleStop),
          0.0,
          1.0
        );
        vec3 color = distanceFromTop <= middleStop
          ? mix(topColor, middleColor, topMix)
          : mix(middleColor, bottomColor, bottomMix);
        gl_FragColor = vec4(color, 1.0);
        #include <colorspace_fragment>
        #include <dithering_fragment>
      }
    `
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = 'gradient-backdrop';
  mesh.renderOrder = VIEWPORT_RENDER_ORDER.BACKDROP;
  mesh.frustumCulled = false;
  mesh.raycast = () => undefined;
  return mesh;
}

/**
 * Roughly how many minor grid cells span the viewport's height at any zoom.
 * The adaptive grid picks the power-of-ten step closest to this density, so
 * zooming in always reveals a finer subdivision instead of magnifying a fixed
 * 10mm lattice into a handful of giant cells.
 */
const GRID_CELLS_PER_VIEW = 60;

/**
 * Construction-plane grid drawn in a fragment shader: anti-aliased lines with
 * a radial falloff, so the floor reads as an infinite engineering plane
 * instead of a hard-edged helper cage. Lies in the Z-up XY plane, a whisker
 * below z=0 to avoid z-fighting with grounded bottom faces.
 *
 * The lattice is zoom-adaptive. `updateStudioGrid` must run each frame: it
 * recentres the quad under the orbit target, scales it to the fade radius, and
 * feeds the shader a power-of-ten step derived from the visible extent. Four
 * nested decades render at once with weights chosen so a decade rollover is
 * seamless — the tier a line leaves and the tier it joins meet at the same
 * alpha, and line colour is a function of that alpha alone. Derivative-based
 * filtering keeps every resolved line crisp, then removes a tier before its
 * cells collapse into sub-pixel moire in a receding perspective view.
 */
export function createStudioGrid(): THREE.Mesh {
  const geometry = new THREE.PlaneGeometry(2, 2);
  const material = new THREE.ShaderMaterial({
    ...DECORATION_STENCIL_TEST,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      minorStep: { value: 1 },
      levelFract: { value: 0 },
      minorColor: { value: new THREE.Color(DARK_STAGE_PALETTE.gridMinor) },
      majorColor: { value: new THREE.Color(DARK_STAGE_PALETTE.gridMajor) },
      fadeRadius: { value: 300 },
      fadeCenter: { value: new THREE.Vector2(0, 0) }
    },
    vertexShader: /* glsl */ `
      varying vec2 worldXY;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        worldXY = world.xy;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 worldXY;
      uniform float minorStep;
      uniform float levelFract;
      uniform vec3 minorColor;
      uniform vec3 majorColor;
      uniform float fadeRadius;
      uniform vec2 fadeCenter;

      float gridLine(vec2 p, float step) {
        vec2 coord = p / step;
        vec2 footprint = max(fwidth(coord), vec2(1e-6));
        vec2 distanceToLine = abs(fract(coord - 0.5) - 0.5);
        vec2 coverage = 1.0 - smoothstep(
          vec2(0.0),
          footprint,
          distanceToLine
        );
        // footprint is grid cells per pixel. Fade from four pixels per cell
        // to the two-pixel Nyquist limit; coarser decades remain visible.
        // Filter X and Y independently because one direction foreshortens
        // sooner than the other in an oblique perspective view.
        vec2 resolved = 1.0 - smoothstep(
          vec2(0.25),
          vec2(0.5),
          footprint
        );
        return max(coverage.x * resolved.x, coverage.y * resolved.y);
      }

      void main() {
        float f = levelFract;
        // Four decades with cross-faded weights. At f=1 each tier's weight
        // equals the next-finer tier's weight at f=0, so the step change when
        // the floor increments never moves a line's alpha. Coarser lines
        // always coincide with finer ones, so max() keeps them additive-free.
        float g0 = gridLine(worldXY, minorStep) * (0.30 * (1.0 - f));
        float g1 = gridLine(worldXY, minorStep * 10.0) * mix(0.48, 0.30, f);
        float g2 = gridLine(worldXY, minorStep * 100.0) * mix(0.68, 0.48, f);
        float g3 = gridLine(worldXY, minorStep * 1000.0) * 0.68;
        float lineA = max(max(g0, g1), max(g2, g3));
        float fade = 1.0 - smoothstep(
          fadeRadius * 0.45,
          fadeRadius,
          distance(worldXY, fadeCenter)
        );
        // Colour follows line strength, which is continuous across rollovers,
        // so hue never pops when a decade demotes from major to minor.
        // No in-plane axis strokes here: the fat-line axis gizmo draws the
        // world axes, and the grid rendering over it — transparent meshes
        // sort nearer than the distant line midpoints — would tint and
        // stipple those lines wherever the two coincide.
        vec3 color = mix(minorColor, majorColor, smoothstep(0.30, 0.68, lineA));
        float alpha = lineA;
        if (alpha * fade < 0.004) discard;
        gl_FragColor = vec4(color, alpha * fade);
      }
    `
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.rotation.x = 0; // PlaneGeometry is already XY; grid lives at z≈0.
  mesh.position.z = -0.02;
  mesh.scale.set(300, 300, 1);
  mesh.name = 'studio-grid';
  mesh.renderOrder = VIEWPORT_RENDER_ORDER.GRID;
  mesh.raycast = () => undefined;
  // The quad is repositioned and rescaled per frame; a stale bounding sphere
  // must never cull it out from under the camera.
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Per-frame drive for the adaptive grid: follows the orbit target so the
 * plane never runs out under a pan, and rescales the lattice step with the
 * visible extent so zooming keeps a constant on-screen cell density.
 */
export function updateStudioGrid(
  grid: THREE.Mesh,
  camera: THREE.Camera,
  target: THREE.Vector3
) {
  let viewExtent: number;
  if (camera instanceof THREE.OrthographicCamera) {
    viewExtent = (camera.top - camera.bottom) / Math.max(camera.zoom, 1e-9);
  } else if (camera instanceof THREE.PerspectiveCamera) {
    const distance = Math.max(camera.position.distanceTo(target), 1e-6);
    viewExtent =
      2 * distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  } else {
    return;
  }
  const level = Math.log10(Math.max(viewExtent, 1e-9) / GRID_CELLS_PER_VIEW);
  const levelFloor = Math.floor(level);
  const fadeRadius = viewExtent * 2.5;
  const material = grid.material as THREE.ShaderMaterial;
  material.uniforms.minorStep!.value = Math.pow(10, levelFloor);
  material.uniforms.levelFract!.value = level - levelFloor;
  material.uniforms.fadeRadius!.value = fadeRadius;
  (material.uniforms.fadeCenter!.value as THREE.Vector2).set(
    target.x,
    target.y
  );
  // The z offset shrinks with the view so a deep zoom never reveals a visible
  // gap between the plane and geometry grounded at z=0, while an overview
  // keeps enough separation to avoid z-fighting with grounded bottom faces.
  grid.position.set(
    target.x,
    target.y,
    -THREE.MathUtils.clamp(viewExtent * 2e-4, 1e-5, 0.02)
  );
  grid.scale.set(fadeRadius, fadeRadius, 1);
}

/** The negative half of each axis: present, but quieter than the positive. */
const AXIS_NEGATIVE_OPACITY = 0.4;

/**
 * World axis lines through the origin. THREE.AxesHelper draws native GL lines,
 * which are stuck at one hard device pixel; these are fat lines for the same
 * reason every other viewport polyline is. Picking stays off — the axes are
 * decoration, and Line2 raycasts against a screen-space radius that would
 * make them an easy accidental hit.
 *
 * Each axis is two half-lines from the origin: the positive half bold, the
 * negative half fainter, so the line reads as an infinite axis while its
 * positive direction stays obvious. Every half is a unit segment that
 * `updateAxesGizmo` re-seats per frame on the part of it the camera can see,
 * so on screen each runs past the viewport edge at any zoom or projection.
 */
export function createAxesGizmo(resolution?: FatLineResolution): THREE.Group {
  const group = new THREE.Group();
  group.name = 'axes';
  // Slightly softened primaries: bold enough to anchor the frame on the dark
  // studio background without going neon the way pure #f00/#0f0/#00f do.
  const axes = [
    { direction: new THREE.Vector3(1, 0, 0), color: '#ee4444' },
    { direction: new THREE.Vector3(0, 1, 0), color: '#3fbf5f' },
    { direction: new THREE.Vector3(0, 0, 1), color: '#4477ff' }
  ];
  for (const axis of axes) {
    for (const sign of [1, -1] as const) {
      const direction = axis.direction.clone().multiplyScalar(sign);
      const line = createFatLine([new THREE.Vector3(), direction], {
        color: axis.color,
        linewidth: sign > 0 ? 1.8 : 1.4,
        opacity: sign > 0 ? 0.9 : AXIS_NEGATIVE_OPACITY,
        resolution
      });
      Object.assign(line.material, DECORATION_STENCIL_TEST);
      line.raycast = () => undefined;
      // Draw after the grid plane. Distance sorting puts these quads at their
      // distant midpoints — behind everything — and lets the grid's
      // translucent fragments wash over them. Still under translucent
      // bodies, so an axis running through a housing shows through its wall.
      line.renderOrder = VIEWPORT_RENDER_ORDER.WORLD_AXES;
      line.frustumCulled = false;
      line.userData.axisDirection = direction;
      line.name = `axis-${sign > 0 ? '+' : '-'}${'xyz'[axes.indexOf(axis)]}`;
      group.add(line);
    }
  }
  return group;
}

/** Axis length when nothing constrains it: far past any usable zoom. */
const AXIS_EXTENT_MAX = 100000;

/**
 * How far past the viewport edge, in NDC, each axis is carried: enough that
 * a fat line's square end never shows inside the frame.
 */
const AXIS_SCREEN_MARGIN = 1.25;

const axisFrustum = new THREE.Frustum();
const axisClipMatrix = new THREE.Matrix4();
const axisMarginScale = new THREE.Matrix4().makeScale(
  1 / AXIS_SCREEN_MARGIN,
  1 / AXIS_SCREEN_MARGIN,
  1
);

/**
 * The span of the half-line `origin + t·direction`, t in [0, max], that lies
 * inside `frustum`, or null when none of it does.
 */
function clipRayToFrustum(
  frustum: THREE.Frustum,
  origin: THREE.Vector3,
  direction: THREE.Vector3,
  max: number
): [number, number] | null {
  let low = 0;
  let high = max;
  for (const plane of frustum.planes) {
    const start = plane.distanceToPoint(origin);
    const rate = plane.normal.dot(direction);
    if (Math.abs(rate) < 1e-12) {
      if (start < 0) {
        return null;
      }
      continue;
    }
    const crossing = -start / rate;
    if (rate > 0) {
      low = Math.max(low, crossing);
    } else {
      high = Math.min(high, crossing);
    }
    if (low > high) {
      return null;
    }
  }
  return [low, high];
}

/**
 * Per-frame drive for the axis lines. Each half-line is clipped against the
 * camera's view volume — widened sideways past the viewport edge, pulled in a
 * hair from the near and far planes — and its segment set to exactly that
 * span, so it always runs off screen and never ends inside the frame.
 *
 * Both ends stay inside the volume, which also keeps LineMaterial exact: its
 * near-plane trimming visibly corrupts a segment with an endpoint deep behind
 * the camera, and an endpoint close to the camera plane projects to clip
 * coordinates extreme enough to degenerate the screen-space quad. A half the
 * camera cannot see at all is hidden.
 */
export function updateAxesGizmo(group: THREE.Group, camera: THREE.Camera) {
  axisClipMatrix
    .copy(camera.projectionMatrix)
    .premultiply(axisMarginScale)
    .multiply(camera.matrixWorldInverse);
  axisFrustum.setFromProjectionMatrix(axisClipMatrix);
  const { near, far } = camera as THREE.Camera & {
    near?: number;
    far?: number;
  };
  const depthInset =
    near !== undefined && far !== undefined && far > near
      ? (far - near) * 1e-6
      : 0;
  // Frustum.planes: 4 is far, 5 is near; inset both so neither end lands on
  // a clip plane, where rounding could drop it to the wrong side.
  axisFrustum.planes[4]!.constant -= depthInset;
  axisFrustum.planes[5]!.constant -= depthInset;
  const origin = new THREE.Vector3();
  for (const child of group.children) {
    const direction = child.userData.axisDirection as THREE.Vector3 | undefined;
    if (!direction) {
      continue;
    }
    const span = clipRayToFrustum(
      axisFrustum,
      origin,
      direction,
      AXIS_EXTENT_MAX
    );
    if (span === null || span[1] - span[0] < 1e-9) {
      child.visible = false;
      continue;
    }
    child.visible = true;
    child.position.copy(direction).multiplyScalar(span[0]);
    child.scale.setScalar(span[1] - span[0]);
  }
}

/**
 * Where the shadow key stands from the model: right, front and above. Its
 * distance follows the model (`fitShadowRig`); only the direction is fixed.
 */
export const SHADOW_KEY_DIRECTION = new THREE.Vector3(
  90,
  -100,
  140
).normalize();

/** The catcher's own edge, in world units, before `fitShadowRig` scales it. */
const SHADOW_CATCHER_SIZE = 1400;

/**
 * The smallest frustum half-width, only to keep a degenerate (zero-size)
 * model from collapsing the shadow camera. Not a floor in any unit: geometry
 * is in the document's units, so a 0.3 m part is 0.3 here.
 */
const MIN_SHADOW_EXTENT = 1e-4;

/**
 * The renderer's shadow-map type for the grounding shadow.
 *
 * Desktop keeps three's `PCFShadowMap`, whose soft edge comes from hardware
 * depth comparison: a `sampler2DShadow` over a LINEAR depth texture. In the iOS
 * and iPadOS simulators the entire frustum appeared occluded, leaving a
 * flat dark square under the part (U13). Apple touch devices instead use
 * a `BasicShadowMap` — a NEAREST depth
 * texture read through an ordinary `sampler2D` — and the catcher filters it
 * itself ({@link SOFT_BASIC_GROUND_SHADOW}), so the shadow stays soft.
 */
export function groundShadowMapType(
  depthCompareUnreliable: boolean
): THREE.ShadowMapType {
  return depthCompareUnreliable ? THREE.BasicShadowMap : THREE.PCFShadowMap;
}

/**
 * The PCF filter three's `PCFShadowMap` runs, rebuilt for a plain depth
 * texture. Hardware PCF takes five Vogel-disk taps rotated per pixel by
 * interleaved gradient noise, and the LINEAR compare sampler weights each
 * tap's four nearest depth comparisons bilinearly; this does the same
 * comparisons and weighting in the shader, so the shadow under a part looks
 * the same as on desktop — same radius, pattern and softness.
 *
 * It replaces only the BASIC variant of `getShadow` (three's own is a single
 * hard tap) and compiles to nothing under PCF: the desktop shader is
 * unchanged. three's hard `getShadow` is renamed rather than edited, so the
 * chunk can change around it without this silently matching nothing.
 */
export const SOFT_BASIC_GROUND_SHADOW = {
  before: `#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_BASIC )
#define getShadow ozHardShadow
#endif
`,
  after: `
#if defined( USE_SHADOWMAP ) && defined( SHADOWMAP_TYPE_BASIC )
#undef getShadow
float ozShadowLit( sampler2D shadowMap, vec2 uv, float depth ) {
	float stored = texture2D( shadowMap, uv ).r;
	#ifdef USE_REVERSED_DEPTH_BUFFER
		return step( stored, depth );
	#else
		return step( depth, stored );
	#endif
}
float ozShadowTap( sampler2D shadowMap, vec2 uv, float depth, vec2 size ) {
	vec2 texel = uv * size - 0.5;
	vec2 cell = floor( texel );
	vec2 weight = texel - cell;
	vec2 texelSize = 1.0 / size;
	vec2 origin = ( cell + 0.5 ) * texelSize;
	float a = ozShadowLit( shadowMap, origin, depth );
	float b = ozShadowLit( shadowMap, origin + vec2( texelSize.x, 0.0 ), depth );
	float c = ozShadowLit( shadowMap, origin + vec2( 0.0, texelSize.y ), depth );
	float d = ozShadowLit( shadowMap, origin + texelSize, depth );
	return mix( mix( a, b, weight.x ), mix( c, d, weight.x ), weight.y );
}
float getShadow( sampler2D shadowMap, vec2 shadowMapSize, float shadowIntensity, float shadowBias, float shadowRadius, vec4 shadowCoord ) {
	float shadow = 1.0;
	shadowCoord.xyz /= shadowCoord.w;
	#ifdef USE_REVERSED_DEPTH_BUFFER
		shadowCoord.z -= shadowBias;
	#else
		shadowCoord.z += shadowBias;
	#endif
	bool inFrustum = shadowCoord.x >= 0.0 && shadowCoord.x <= 1.0 && shadowCoord.y >= 0.0 && shadowCoord.y <= 1.0;
	bool frustumTest = inFrustum && shadowCoord.z <= 1.0;
	if ( frustumTest ) {
		float radius = shadowRadius / shadowMapSize.x;
		float phi = fract( 52.9829189 * fract( dot( gl_FragCoord.xy, vec2( 0.06711056, 0.00583715 ) ) ) ) * PI2;
		float lit = 0.0;
		for ( int i = 0; i < 5; i ++ ) {
			float r = sqrt( ( float( i ) + 0.5 ) / 5.0 );
			float theta = float( i ) * 2.399963229728653 + phi;
			lit += ozShadowTap( shadowMap, shadowCoord.xy + vec2( cos( theta ), sin( theta ) ) * r * radius, shadowCoord.z, shadowMapSize );
		}
		shadow = lit * 0.2;
	}
	return mix( 1.0, shadow, shadowIntensity );
}
#endif
`
} as const;

const SHADOW_PARS_ANCHOR = '#include <shadowmap_pars_fragment>';

/** Installs {@link SOFT_BASIC_GROUND_SHADOW} in the catcher's fragment shader. */
function softenBasicGroundShadow(shader: { fragmentShader: string }) {
  if (!shader.fragmentShader.includes(SHADOW_PARS_ANCHOR))
    throw new Error(
      'Shadow catcher shader changed: shadow-map anchor missing.'
    );
  shader.fragmentShader = shader.fragmentShader.replace(
    SHADOW_PARS_ANCHOR,
    `${SOFT_BASIC_GROUND_SHADOW.before}${SHADOW_PARS_ANCHOR}${SOFT_BASIC_GROUND_SHADOW.after}`
  );
}

/** Invisible floor that only receives soft shadows, grounding the model. */
export function createShadowCatcher(): THREE.Mesh {
  const material = new THREE.ShadowMaterial({
    ...DECORATION_STENCIL_TEST,
    color: '#000000',
    opacity: DARK_STAGE_PALETTE.shadowOpacity,
    // An invisible floor must not occlude later transparent geometry.
    depthWrite: false
  });
  // Soft on a BasicShadowMap too (groundShadowMapType); inert under PCF.
  material.onBeforeCompile = softenBasicGroundShadow;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(SHADOW_CATCHER_SIZE, SHADOW_CATCHER_SIZE),
    material
  );
  mesh.position.z = -0.05;
  mesh.receiveShadow = true;
  mesh.renderOrder = VIEWPORT_RENDER_ORDER.GROUND_SHADOW;
  mesh.name = 'shadow-catcher';
  mesh.raycast = () => undefined;
  return mesh;
}

/**
 * Whether the studio floor grid draws this frame. A sketch session's own
 * plane grid replaces it: on the XY plane the two lattices coincide at
 * different steps, so the floor grid's finer decade showed through between
 * the sketch lines as clutter, and on any other plane a second grid at
 * z = 0 only competes with the one being drawn on. Hiding the sketch grid
 * brings the floor grid back.
 */
export function shouldShowStudioGrid(
  showGrid: boolean,
  sketchGridVisible: boolean
): boolean {
  return showGrid && !sketchGridVisible;
}

/**
 * The horizontal shadow catcher grounds oblique views, but looking almost
 * straight down turns it into a large dark duplicate behind the model.
 */
export function shouldShowGroundShadow(
  camera: THREE.Camera,
  showGrid: boolean
): boolean {
  if (!showGrid) {
    return false;
  }
  const direction = camera.getWorldDirection(new THREE.Vector3());
  return Math.abs(direction.z) < 0.92;
}

/**
 * Configures the key light's shadow frustum for a model of `radius` size.
 *
 * Blockiness in the penumbra is a texel-density problem. three's PCF sampler
 * takes only five Vogel-disk taps and rotates the pattern per pixel with
 * interleaved gradient noise, so a wide `radius` spreads those few taps thin
 * and the dither reads as chunky squares once the camera is close enough to
 * magnify shadow texels. The fix is more texels over less world space and a
 * tighter disk, not a wider blur.
 *
 * Every length here is a multiple of the frustum's own extent, never a
 * constant. The scene is in document units, so the millimetre-tuned
 * constants this used to hold (a 40-unit minimum frustum, a near plane at 1,
 * a 0.02 normal bias) left a model in metres a few texels wide, its shadow
 * offset from it by the bias and partly missing. At a 100-unit extent (a
 * ~60 mm part) the ratios reproduce those constants.
 */
export function tuneShadowFrustum(
  light: THREE.DirectionalLight,
  radius: number,
  /** Texels per edge; a touch device asks for fewer (L02). */
  mapSize = 3072
) {
  // 1.6 still clears the cast shadow of a model lit from above and to the side,
  // and covers 1.9x less area than 2.2 did — every texel gets that much finer.
  const extent = Math.max(radius * 1.6, MIN_SHADOW_EXTENT);
  const { camera } = light.shadow;
  camera.left = -extent;
  camera.right = extent;
  camera.top = extent;
  camera.bottom = -extent;
  // Placed by fitShadowRig at least 2 extents from the model's centre; it
  // widens the far plane where the floor a raised part shades lies deeper.
  camera.near = extent * 0.005;
  camera.far = extent * 6;
  camera.updateProjectionMatrix();
  // 3072 rather than 4096: with the tighter frustum this still lands about 2x
  // finer than the old 2048, at roughly half the shadow-texture memory of a
  // 4096 map.
  light.shadow.mapSize.set(mapSize, mapSize);
  // `bias` is in the shadow map's 0–1 depth, which already spans the
  // frustum; `normalBias` is a world length and scales with it.
  light.shadow.bias = -0.0002;
  light.shadow.normalBias = extent * 2e-4;
  light.shadow.radius = 3;
}

/**
 * The world box of every visible mesh that casts the ground shadow under
 * `root`: committed bodies, a move's posed preview, section caps. Empty when
 * nothing casts.
 */
export function shadowCasterBounds(root: THREE.Object3D): THREE.Box3 {
  const box = new THREE.Box3();
  root.traverseVisible((object) => {
    if ((object as THREE.Mesh).isMesh && object.castShadow) {
      box.expandByObject(object);
    }
  });
  return box;
}

/**
 * Fits the grounding shadow to the casters in `box`: the key light's
 * frustum, its distance along {@link SHADOW_KEY_DIRECTION}, and the
 * invisible floor at z = 0 that catches the shadow.
 *
 * The frustum is fitted in the light's own frame to the box's corners and
 * to where their shadows land on the floor: a part raised off the grid
 * throws its shadow further along the light than the part itself reaches,
 * and a frustum fitted to the part alone dropped it. The catcher is centred
 * under that footprint, sized to cover it, and kept just under the grid by
 * a fraction of the model's size rather than a fixed 0.05 units (5 cm in a
 * metre document).
 */
export function fitShadowRig(
  light: THREE.DirectionalLight,
  catcher: THREE.Object3D,
  box: THREE.Box3,
  /** Texels per edge, as `tuneShadowFrustum` takes it. */
  mapSize: number
) {
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const radius = Math.max(size.x, size.y, size.z) / 2;
  tuneShadowFrustum(light, radius, mapSize);
  const { camera } = light.shadow;
  const tuned = camera.right;
  // Outside the box's bounding sphere, whatever its proportions, so no
  // caster ever stands behind the light.
  const distance = 2 * Math.max(tuned, size.length() / 2);
  light.position.copy(center).addScaledVector(SHADOW_KEY_DIRECTION, distance);
  light.target.position.copy(center);
  light.target.updateMatrixWorld();

  // The corners and their shadows on the floor, in the shadow camera's
  // frame: the same look-at three gives it when it renders the map.
  const toLight = new THREE.Matrix4()
    .lookAt(light.position, center, camera.up)
    .setPosition(light.position)
    .invert();
  const points: THREE.Vector3[] = [];
  const footprint = new THREE.Box2();
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        const corner = new THREE.Vector3(x, y, z);
        points.push(corner);
        // Only what stands above the floor throws a shadow onto it.
        const drop = Math.max(z, 0) / SHADOW_KEY_DIRECTION.z;
        const shadow = corner
          .clone()
          .addScaledVector(SHADOW_KEY_DIRECTION, -drop)
          .setZ(0);
        points.push(shadow);
        footprint.expandByPoint(new THREE.Vector2(x, y));
        footprint.expandByPoint(new THREE.Vector2(shadow.x, shadow.y));
      }
    }
  }
  let lateral = 0;
  let deepest = 0;
  for (const point of points) {
    point.applyMatrix4(toLight);
    lateral = Math.max(lateral, Math.abs(point.x), Math.abs(point.y));
    deepest = Math.max(deepest, -point.z);
  }
  // The tuned extent sets the texel density; it grows only where a corner
  // or its shadow would fall outside it.
  const extent = Math.max(tuned, lateral * 1.02);
  camera.left = -extent;
  camera.right = extent;
  camera.top = extent;
  camera.bottom = -extent;
  camera.near = extent * 0.005;
  camera.far = Math.max(extent * 6, deepest * 1.05);
  camera.updateProjectionMatrix();
  light.shadow.normalBias = extent * 2e-4;

  const reach = footprint.getSize(new THREE.Vector2());
  const middle = footprint.getCenter(new THREE.Vector2());
  catcher.position.set(middle.x, middle.y, -extent * 5e-4);
  // Sized to the footprint both ways, never floored at its own 1400 units:
  // each fragment's shadow coordinate is interpolated from the catcher's
  // corners, and corners thousands of extents out (a 1400-unit floor under
  // a 5 cm part) cost that interpolation more float precision than a
  // texel is wide, which detached and broke up a small part's shadow.
  catcher.scale.setScalar(
    Math.max(Math.max(reach.x, reach.y) * 1.5, extent * 4) / SHADOW_CATCHER_SIZE
  );
}

export interface CameraPose {
  position: THREE.Vector3;
  target: THREE.Vector3;
  near: number;
  far: number;
  /**
   * Screen-up to arrive with and hold, instead of world up's projection.
   * Sketch entry sets it so the plane's axes read right and up; any later
   * pose without one, or an orbit, hands the roll back to world up.
   */
  up?: THREE.Vector3;
}

/**
 * A sub-rectangle of the view in normalized device coordinates: -1..1 on
 * each axis, +Y up. Fit uses it for the part of the canvas no floating
 * panel covers (see `clearStageFrame`).
 */
export interface NdcFrame {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** How a fit fills its frame, and the roll it lands with. */
export interface FitStyle {
  /**
   * Keeps the established padding as a lower bound (the default): the
   * model's largest dimension takes at most about half the canvas's height.
   * A touch stage passes false and is filled to its margin instead: half of
   * a phone's canvas held landscape left the part 140 px wide on a screen
   * six times that.
   */
  padded?: boolean;
  /** Screen-up to land with (`CameraPose.up`): a sketch keeps its roll. */
  up?: THREE.Vector3;
}

/**
 * Computes the fit pose without touching the live camera: the Z-up isometric
 * home orientation by default, or — given a direction from the target toward
 * the camera — the same framing seen from where the user already looks, so a
 * fit recentres and backs off without spinning the model. `margin` is the
 * inset on each side in normalized device coordinates, as in
 * `boxFullyInView`; the default leaves the existing padding unchanged
 * whenever it already fits.
 *
 * `frame` frames the objects into that part of the view rather than the whole
 * canvas: the camera keeps its direction but slides sideways, so the model's
 * centre lands on the frame's centre and every corner stays inside it. The
 * returned target is on the new view axis at the model centre's depth, which
 * is where `CameraController.pivotOn` would put the orbit pivot.
 */
export function computeFitPose(
  camera: THREE.PerspectiveCamera,
  objects: THREE.Object3D[],
  viewDirection?: THREE.Vector3,
  margin = 0,
  frame?: NdcFrame,
  { padded = true, up: rolled }: FitStyle = {}
): CameraPose {
  const box = new THREE.Box3();
  for (const object of objects) {
    box.expandByObject(object);
  }
  if (box.isEmpty()) {
    return {
      position: VIEW_DIRECTIONS.iso.clone().multiplyScalar(140),
      target: new THREE.Vector3(0, 0, 0),
      near: 0.1,
      far: 2000
    };
  }
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const halfFov = THREE.MathUtils.degToRad(camera.fov / 2);
  let distance = padded ? (maxDim / 2 / Math.tan(halfFov)) * 2.1 : 0;
  // Without a direction, fit lands on the home orientation: the same iso
  // direction the default camera pose and the ISO view preset use.
  const direction =
    viewDirection && viewDirection.lengthSq() > 1e-12
      ? viewDirection.clone().normalize()
      : VIEW_DIRECTIONS.iso.clone();
  // Fit every corner against both projected spans, including its depth:
  // a corner nearer the camera needs more distance than the centre plane.
  // The basis is the orientation the glide lands on (world up's projection),
  // so the sideways shift below moves the model where the frame says even
  // for a direction parallel to up. Keep the established padding as a lower
  // bound.
  const basis = new THREE.Matrix4().makeRotationFromQuaternion(
    tweenOrientationFor(direction, rolled)
  );
  const right = new THREE.Vector3().setFromMatrixColumn(basis, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(basis, 1);
  const depth = new THREE.Vector3().setFromMatrixColumn(basis, 2);
  const tanVertical = Math.tan(
    THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)
  );
  const tanHorizontal = tanVertical * camera.aspect;
  const centerX = frame ? (frame.minX + frame.maxX) / 2 : 0;
  const centerY = frame ? (frame.minY + frame.maxY) / 2 : 0;
  const limitX = (frame ? (frame.maxX - frame.minX) / 2 : 1) * (1 - margin);
  const limitY = (frame ? (frame.maxY - frame.minY) / 2 : 1) * (1 - margin);
  const offset = new THREE.Vector3();
  let requiredDistance = 0;
  for (let index = 0; index < 8; index += 1) {
    offset
      .set(
        index & 1 ? box.max.x : box.min.x,
        index & 2 ? box.max.y : box.min.y,
        index & 4 ? box.max.z : box.min.z
      )
      .sub(center);
    const along = offset.dot(depth);
    const across = offset.dot(right);
    const above = offset.dot(up);
    // With the camera slid so the centre projects to (centerX, centerY), a
    // corner's offset from the frame centre on screen is
    // (across + centerX·tanH·along) / ((D − along)·tanH), which bounds D
    // linearly. A centred frame reduces this to the symmetric fit.
    requiredDistance = Math.max(
      requiredDistance,
      along +
        Math.max(
          Math.abs(across + centerX * tanHorizontal * along) /
            (tanHorizontal * limitX),
          Math.abs(above + centerY * tanVertical * along) /
            (tanVertical * limitY)
        ),
      // The orthographic mirror of this pose (its frustum is the perspective
      // span at the target) must fit too. A centred frame already implies
      // this; an off-centre one can let a far corner's depth hide it.
      Math.max(
        Math.abs(across) / (tanHorizontal * limitX),
        Math.abs(above) / (tanVertical * limitY)
      )
    );
  }
  // Stay just inside the requested margin despite floating-point projection.
  distance = Math.max(distance, requiredDistance * (1 + 1e-6));
  // Slide the camera and its target together, perpendicular to the view, so
  // the model centre projects onto the frame's centre.
  const target = center
    .clone()
    .addScaledVector(right, -centerX * distance * tanHorizontal)
    .addScaledVector(up, -centerY * distance * tanVertical);
  return {
    position: target.clone().addScaledVector(direction, distance),
    target,
    near: Math.max(distance / 1000, 0.05),
    far: distance * 12 + maxDim * 4,
    ...(rolled ? { up: rolled.clone() } : {})
  };
}

/**
 * Puts the live camera on the home fit of `objects`. `frame` frames them into
 * that part of the view instead of the whole canvas, `margin` and `style`
 * how full (see `computeFitPose`).
 */
export function fitCameraToObjects(
  camera: THREE.PerspectiveCamera,
  controlsTarget: THREE.Vector3,
  objects: THREE.Object3D[],
  frame?: NdcFrame,
  margin = 0,
  style?: FitStyle
) {
  const pose = computeFitPose(camera, objects, undefined, margin, frame, style);
  camera.position.copy(pose.position);
  controlsTarget.copy(pose.target);
  camera.near = pose.near;
  camera.far = pose.far;
  camera.updateProjectionMatrix();
}
