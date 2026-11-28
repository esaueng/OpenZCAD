import type { BodyRepresentation, Vector3 } from '@openzcad/shared';
import {
  sectionClippingPlane,
  type SectionViewSettings
} from '@openzcad/viewport';
import { FLOAT32_CLIP_SLACK } from './faceOffsetSectionVisibility';

/**
 * Whether an active section view hides part of an edit that is not a plain
 * face offset: the in-place tools that rebuild faces (Draft, Shell, Solid
 * offset, Thicken), a cylinder's radius and a fillet's radius. The note
 * itself is the one `faceOffsetSectionVisibility` names; this reads what
 * is drawn for these edits, as points:
 *
 * - the picked faces where they are on the committed body (a cut that hides
 *   the face being edited hides part of the edit);
 * - what the viewer draws for the preview: the vertices of the drawn
 *   preview bodies that the committed bodies do not have (the geometry the
 *   edit added or moved), or, while the viewer draws its own radial mesh
 *   proxy for a cylinder, the picked wall moved radially to the radius
 *   that proxy shows.
 *
 * A point on the cut-away side of `sectionClippingPlane(section)` (the
 * plane the renderer clips with) counts as hidden; a point lying in the
 * plane, within Float32 slack, does not.
 *
 * Approximation, kept cheap on purpose: a drawn triangle that kept some of
 * the committed body's vertices (a top face a Draft trims) is judged by its
 * new vertices only, so a cut that hides only its unchanged corner says
 * nothing; and a radial proxy that scales the whole part is judged by the
 * picked wall alone, whose rim bounds the caps it scales with it.
 */

type MeshBody = Pick<BodyRepresentation, 'mesh'>;
type TopologyBody = Pick<BodyRepresentation, 'mesh' | 'topology'>;

/** Flat xyz triples. */
export type EditPoints = ArrayLike<number>;

const NO_POINTS = new Float64Array(0);

/** The vertices of one face's triangles in a body's display mesh (xyz). */
export function faceMeshPoints(
  body: TopologyBody,
  topologyId: string
): Float64Array | null {
  const face = body.topology?.faces.find(
    (candidate) => candidate.topologyId === topologyId
  );
  if (!face || face.triangleCount <= 0) return null;
  const { vertices, indices } = body.mesh;
  const start = face.triangleStart * 3;
  const end = (face.triangleStart + face.triangleCount) * 3;
  if (start < 0 || end > indices.length) return null;
  const points = new Float64Array((end - start) * 3);
  for (let index = start; index < end; index++) {
    const vertex = indices[index]! * 3;
    if (vertex + 2 >= vertices.length) return null;
    const at = (index - start) * 3;
    points[at] = vertices[vertex]!;
    points[at + 1] = vertices[vertex + 1]!;
    points[at + 2] = vertices[vertex + 2]!;
  }
  return points;
}

/**
 * A face's points moved radially about an axis by `delta` (positive: away
 * from the axis), as a cylinder's radius proxy draws its wall: each point
 * keeps its place along the axis and its direction from it. A point on the
 * axis stays where it is. Empty when the axis has no length.
 */
export function radiallyMovedPoints(
  points: EditPoints,
  axisStart: Vector3,
  axisEnd: Vector3,
  delta: number
): Float64Array {
  const ax = axisEnd.x - axisStart.x;
  const ay = axisEnd.y - axisStart.y;
  const az = axisEnd.z - axisStart.z;
  const length = Math.hypot(ax, ay, az);
  if (!(length > 0) || !Number.isFinite(delta)) return NO_POINTS;
  const ux = ax / length;
  const uy = ay / length;
  const uz = az / length;
  const moved = new Float64Array(points.length - (points.length % 3));
  for (let at = 0; at + 2 < points.length; at += 3) {
    const px = points[at]!;
    const py = points[at + 1]!;
    const pz = points[at + 2]!;
    const along =
      (px - axisStart.x) * ux +
      (py - axisStart.y) * uy +
      (pz - axisStart.z) * uz;
    const fx = axisStart.x + ux * along;
    const fy = axisStart.y + uy * along;
    const fz = axisStart.z + uz * along;
    const rx = px - fx;
    const ry = py - fy;
    const rz = pz - fz;
    const radius = Math.hypot(rx, ry, rz);
    const scale = radius > 1e-12 ? Math.max(0, radius + delta) / radius : 1;
    moved[at] = fx + rx * scale;
    moved[at + 1] = fy + ry * scale;
    moved[at + 2] = fz + rz * scale;
  }
  return moved;
}

/**
 * A committed body's vertices, hashed on a grid fine enough to tell an
 * edit's geometry from a rebuild of the same surface (the cell is a
 * millionth of the body's size, at least 1e-6).
 */
interface VertexIndex {
  cell: number;
  keys: Set<string>;
}
const vertexIndexes = new WeakMap<ArrayLike<number>, VertexIndex>();

function vertexIndex(vertices: ArrayLike<number>): VertexIndex {
  const known = vertexIndexes.get(vertices);
  if (known) return known;
  let scale = 1;
  for (let at = 0; at < vertices.length; at++) {
    const value = Math.abs(vertices[at]!);
    if (Number.isFinite(value) && value > scale) scale = value;
  }
  const cell = Math.max(1e-6, scale * 1e-6);
  const keys = new Set<string>();
  for (let at = 0; at + 2 < vertices.length; at += 3) {
    keys.add(
      `${Math.floor(vertices[at]! / cell)},${Math.floor(
        vertices[at + 1]! / cell
      )},${Math.floor(vertices[at + 2]! / cell)}`
    );
  }
  const index = { cell, keys };
  vertexIndexes.set(vertices, index);
  return index;
}

/** Whether a committed body has a vertex within half a cell of the point. */
function indexHas(index: VertexIndex, x: number, y: number, z: number) {
  const half = index.cell / 2;
  const xs = cellsAround(x, half, index.cell);
  const ys = cellsAround(y, half, index.cell);
  const zs = cellsAround(z, half, index.cell);
  for (const ix of xs) {
    for (const iy of ys) {
      for (const iz of zs) {
        if (index.keys.has(`${ix},${iy},${iz}`)) return true;
      }
    }
  }
  return false;
}

function cellsAround(value: number, half: number, cell: number): number[] {
  const low = Math.floor((value - half) / cell);
  const high = Math.floor((value + half) / cell);
  return low === high ? [low] : [low, high];
}

/**
 * The vertices the drawn preview has that the committed bodies do not: the
 * geometry the edit adds or moves, as drawn. Only the edit's own bodies
 * are read (`bodyIds`, the picked bodies) and any body the preview draws
 * that the committed model does not have (a result under a new id); a
 * drawn body is compared with every one of the edit's committed bodies.
 * A body still drawn from the committed mesh has nothing new.
 */
export function changedDrawnPoints(
  committed: Readonly<Record<string, MeshBody | undefined>>,
  drawn: readonly (MeshBody & { bodyId: string })[],
  bodyIds: Iterable<string>
): Float64Array {
  const own = new Set(bodyIds);
  const references = [...own].flatMap((bodyId) => {
    const body = committed[bodyId];
    return body ? [body] : [];
  });
  const found: number[] = [];
  for (const body of drawn) {
    if (!own.has(body.bodyId) && committed[body.bodyId]) continue;
    const vertices = body.mesh.vertices;
    if (references.some((reference) => reference.mesh.vertices === vertices)) {
      continue;
    }
    const indexes = references.map((reference) =>
      vertexIndex(reference.mesh.vertices)
    );
    for (let at = 0; at + 2 < vertices.length; at += 3) {
      const x = vertices[at]!;
      const y = vertices[at + 1]!;
      const z = vertices[at + 2]!;
      if (!indexes.some((index) => indexHas(index, x, y, z))) {
        found.push(x, y, z);
      }
    }
  }
  return found.length > 0 ? Float64Array.from(found) : NO_POINTS;
}

/**
 * Whether the section view on screen hides any of the points: true when
 * one lies on the cut-away side of the plane the renderer clips with,
 * beyond the Float32 slack (scaled by the coordinate the cut is measured
 * along, as the face offset's check scales it).
 */
export function sectionHidesEditPoints(
  points: readonly EditPoints[],
  section: SectionViewSettings
): boolean {
  if (!Number.isFinite(section.offset)) return false;
  const { normal, constant } = sectionClippingPlane(section);
  const nx = normal.x;
  const ny = normal.y;
  const nz = normal.z;
  let lowest = Infinity;
  let scale = Math.max(1, Math.abs(section.offset));
  for (const set of points) {
    for (let at = 0; at + 2 < set.length; at += 3) {
      const x = set[at]!;
      const y = set[at + 1]!;
      const z = set[at + 2]!;
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
        continue;
      }
      const distance = nx * x + ny * y + nz * z + constant;
      if (distance < lowest) lowest = distance;
      // Canonical cuts have one unit component: this is the coordinate
      // the cut is measured along.
      const along = Math.abs(nx * x + ny * y + nz * z);
      if (along > scale) scale = along;
    }
  }
  return lowest < -scale * FLOAT32_CLIP_SLACK;
}

/** One picked face of the edit, on the committed body. */
export interface EditSubjectFace {
  bodyId: string;
  topologyId: string;
}

/**
 * What is drawn for one of these edits, as `sectionHidesEditPoints` reads
 * it: the picked faces where they are on the committed bodies, then what
 * the preview draws. The viewer's own radial proxy, while it reports one,
 * moves the picked faces about its axis; otherwise the drawn bodies' new
 * vertices stand for the exact preview frame; with no frame drawn they
 * are the committed bodies and add nothing.
 */
export function drawnEditPoints(input: {
  committed: Readonly<
    Record<string, (TopologyBody & { consumed?: boolean }) | undefined>
  >;
  drawn: readonly (MeshBody & { bodyId: string })[];
  faces: readonly EditSubjectFace[];
  /** Hidden bodies: neither their faces nor their previews are on screen. */
  hiddenBodyIds?: ReadonlySet<string>;
  radialProxy?: {
    delta: number;
    axisStart: Vector3;
    axisEnd: Vector3;
  } | null;
}): EditPoints[] {
  const hidden = input.hiddenBodyIds;
  const subjects: Float64Array[] = [];
  const bodyIds = new Set<string>();
  for (const face of input.faces) {
    if (hidden?.has(face.bodyId)) continue;
    bodyIds.add(face.bodyId);
    const body = input.committed[face.bodyId];
    if (!body || body.consumed) continue;
    const points = faceMeshPoints(body, face.topologyId);
    if (points) subjects.push(points);
  }
  if (bodyIds.size === 0) return [];
  const proxy = input.radialProxy;
  if (proxy && Number.isFinite(proxy.delta) && proxy.delta !== 0) {
    return [
      ...subjects,
      ...subjects.map((points) =>
        radiallyMovedPoints(points, proxy.axisStart, proxy.axisEnd, proxy.delta)
      )
    ];
  }
  return [
    ...subjects,
    changedDrawnPoints(
      input.committed,
      input.drawn.filter((body) => !hidden?.has(body.bodyId)),
      bodyIds
    )
  ];
}
