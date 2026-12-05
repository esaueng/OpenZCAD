import type { DerivedBodyRepresentation, Vector3 } from '@openzcad/shared';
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
 *   proxy for a cylinder, the box of everything that proxy moved, as the
 *   viewer reports it (the wall, and any rim round or cap moving with it).
 *
 * A point on the cut-away side of `sectionClippingPlane(section)` (the
 * plane the renderer clips with) counts as hidden; a point lying in the
 * plane, within Float32 slack, does not.
 *
 * Approximation, kept cheap on purpose: a drawn triangle that kept some of
 * the committed body's vertices (a top face a Draft trims) is judged by its
 * new vertices only, so a cut that hides only its unchanged corner says
 * nothing. A canonical cut is square to one axis, so a box on its cut-away
 * side holds a point there exactly when one of its corners is: the proxy's
 * box is judged without loss.
 */

type MeshBody = Pick<DerivedBodyRepresentation, 'mesh'>;
type TopologyBody = Pick<DerivedBodyRepresentation, 'mesh' | 'topology'>;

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
 * A committed body's vertices, hashed on a grid fine enough to tell an
 * edit's geometry from a rebuild of the same surface. Each axis has its own
 * cell: four Float32 steps at the largest coordinate the body has along
 * that axis (at least 1e-6), so a rebuild's rounding noise is absorbed
 * while a part placed far out along one axis keeps a fine grid along the
 * others. A move shorter than one cell along an axis is not told apart.
 */
interface VertexIndex {
  cells: [number, number, number];
  keys: Set<string>;
}

/** Four Float32 steps (2^-21) of a coordinate's magnitude. */
const CELL_PER_MAGNITUDE = 2 ** -21;
const vertexIndexes = new WeakMap<ArrayLike<number>, VertexIndex>();

function vertexIndex(vertices: ArrayLike<number>): VertexIndex {
  const known = vertexIndexes.get(vertices);
  if (known) return known;
  const largest = [0, 0, 0];
  for (let at = 0; at < vertices.length; at++) {
    const value = Math.abs(vertices[at]!);
    if (Number.isFinite(value) && value > largest[at % 3]!) {
      largest[at % 3] = value;
    }
  }
  const cells = largest.map((value) =>
    Math.max(1e-6, value * CELL_PER_MAGNITUDE)
  ) as [number, number, number];
  const keys = new Set<string>();
  for (let at = 0; at + 2 < vertices.length; at += 3) {
    keys.add(
      `${Math.floor(vertices[at]! / cells[0])},${Math.floor(
        vertices[at + 1]! / cells[1]
      )},${Math.floor(vertices[at + 2]! / cells[2])}`
    );
  }
  const index = { cells, keys };
  vertexIndexes.set(vertices, index);
  return index;
}

/** Whether a committed body has a vertex within half a cell of the point. */
function indexHas(index: VertexIndex, x: number, y: number, z: number) {
  const [cx, cy, cz] = index.cells;
  const xs = cellsAround(x, cx / 2, cx);
  const ys = cellsAround(y, cy / 2, cy);
  const zs = cellsAround(z, cz / 2, cz);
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

/** A box's eight corners, as points. */
export function boxCorners(box: { min: Vector3; max: Vector3 }): Float64Array {
  const corners = new Float64Array(24);
  let at = 0;
  for (const x of [box.min.x, box.max.x]) {
    for (const y of [box.min.y, box.max.y]) {
      for (const z of [box.min.z, box.max.z]) {
        corners[at++] = x;
        corners[at++] = y;
        corners[at++] = z;
      }
    }
  }
  return corners;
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
 * is the box of what it moved; otherwise the drawn bodies' new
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
  /**
   * The box the viewer's radial proxy draws what it moved into, as it
   * reports it (`onCylinderRadiusProxyShown`); null while it draws none.
   */
  radialProxy?: { min: Vector3; max: Vector3 } | null;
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
  if (proxy) return [...subjects, boxCorners(proxy)];
  return [
    ...subjects,
    changedDrawnPoints(
      input.committed,
      input.drawn.filter((body) => !hidden?.has(body.bodyId)),
      bodyIds
    )
  ];
}
