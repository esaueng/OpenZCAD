import * as THREE from 'three';
import type { ViewerMesh } from '../pick/meshes';
import {
  CUT_LIGHTNESS_SHIFT,
  SECTION_HATCH,
  withSectionHatch
} from './sectionHatch';

/** Raster-only section geometry, never a document face or a picking target. */
export const SECTION_CAP = 'viewport-section-cap';

/**
 * The raw values of a position attribute when they are its coordinates: a
 * plain, unnormalized float32 `xyz` buffer. Half-float, normalized, other
 * quantized and interleaved attributes return null, so a caller decodes them
 * through the attribute's accessors (`fromBufferAttribute`, `getX`).
 */
export function plainFloat32Positions(
  attribute: THREE.BufferAttribute | THREE.InterleavedBufferAttribute
): Float32Array | null {
  return attribute instanceof THREE.BufferAttribute &&
    !(attribute as { isFloat16BufferAttribute?: boolean })
      .isFloat16BufferAttribute &&
    !attribute.normalized &&
    attribute.itemSize === 3 &&
    attribute.array instanceof Float32Array
    ? attribute.array
    : null;
}

/**
 * The geometry's bounding box, computed again only when its positions have
 * changed since the last cut. A slider drag cuts the same unchanged meshes at
 * every step, and the full pass over each one's vertices was a fifth of a
 * cap's cost.
 */
const boundsComputedFrom = new WeakMap<
  THREE.BufferGeometry,
  {
    position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
    version: number;
    box: THREE.Box3;
  }
>();
export function geometryBounds(
  geometry: THREE.BufferGeometry,
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute
): THREE.Box3 {
  const version = positionVersionOf(position)!;
  const known = boundsComputedFrom.get(geometry);
  if (
    known &&
    known.position === position &&
    known.version === version &&
    geometry.boundingBox === known.box
  ) {
    return known.box;
  }
  geometry.computeBoundingBox();
  const box = geometry.boundingBox!;
  boundsComputedFrom.set(geometry, { position, version, box });
  return box;
}

/**
 * True when every corner of `box` lies strictly on one side of `plane`. The
 * plane's signed distance is linear, so every vertex inside the box is on
 * that side too, and the extreme test at the end of
 * {@link sectionCapGeometry} would return null for this mesh after scanning
 * all of it. The box is the display mesh's own, from its vertices, so it
 * encloses them (unlike a kernel box, which need not enclose the surface).
 */
function planeMissesBox(
  plane: THREE.Plane,
  box: THREE.Box3,
  slack = 0
): boolean {
  const { x: nx, y: ny, z: nz } = plane.normal;
  // The corner nearest each side, per axis.
  const lowX = nx >= 0 ? box.min.x : box.max.x;
  const lowY = ny >= 0 ? box.min.y : box.max.y;
  const lowZ = nz >= 0 ? box.min.z : box.max.z;
  const highX = nx >= 0 ? box.max.x : box.min.x;
  const highY = ny >= 0 ? box.max.y : box.min.y;
  const highZ = nz >= 0 ? box.max.z : box.min.z;
  const lowest = nx * lowX + ny * lowY + nz * lowZ + plane.constant;
  const highest = nx * highX + ny * highY + nz * highZ + plane.constant;
  return lowest > slack || highest < -slack;
}

/**
 * How near the plane a display vertex counts as lying in it, per unit of
 * the mesh's largest coordinate (or the plane's constant, if larger): two
 * float32 steps there, the rounding a vertex on the plane picks up when the
 * kernel's coordinates are stored as float32 (and the plane, carried into
 * the mesh's own frame, picks up in double). Geometry nearer the cut than
 * that cannot be told apart from it and is treated as lying in it; a face a
 * hair past the cut but further than that (a 3 µm sheet at x = 0.003 cut at
 * x = 0, or at x = 10000.003 cut at x = 10000) does not lie in it.
 */
export const SECTION_IN_PLANE_FRACTION = 2 ** -22;

/** How far from `plane` a vertex of a mesh bounded by `box` lies in it. */
function inPlaneTolerance(plane: THREE.Plane, box: THREE.Box3): number {
  const magnitude = box.isEmpty()
    ? 0
    : Math.max(
        Math.abs(box.min.x),
        Math.abs(box.max.x),
        Math.abs(box.min.y),
        Math.abs(box.max.y),
        Math.abs(box.min.z),
        Math.abs(box.max.z)
      );
  return (
    SECTION_IN_PLANE_FRACTION * Math.max(magnitude, Math.abs(plane.constant))
  );
}

/** {@link sectionCapGeometry}'s scan, and whether a triangle lay in the cut. */
interface SectionScan {
  cap: THREE.BufferGeometry | null;
  /**
   * Some triangle has all three vertices in the plane (see
   * {@link SECTION_IN_PLANE_FRACTION}): a face lying in the cut, which the
   * GPU's own clipping would draw as a speckle.
   */
  inPlane: boolean;
}

/**
 * Intersect the disposable tessellation, weld its face seams, and triangulate
 * closed contours by nesting depth (outer material, hole, island, ...).
 * Open/branched contours are deliberately not filled: an incomplete display
 * mesh must not invent material. This tolerance only welds display vertices;
 * it never participates in kernel operations or exported geometry.
 */
export function sectionCapGeometry(
  geometry: THREE.BufferGeometry,
  plane: THREE.Plane
): THREE.BufferGeometry | null {
  return scanSection(geometry, plane).cap;
}

/**
 * One pass over the mesh's triangles: the cap, unless `buildCap` is false
 * (only whether a face lies in the plane is wanted), and that flag.
 */
function scanSection(
  geometry: THREE.BufferGeometry,
  plane: THREE.Plane,
  buildCap = true
): SectionScan {
  let inPlane = false;
  const positions = geometry.getAttribute('position');
  if (!positions) return { cap: null, inPlane };
  const bounds = geometryBounds(geometry, positions);
  // A body the plane misses: nothing to cut, without walking its triangles.
  // A face within rounding of the plane, just outside the box, still lies in
  // it.
  const inPlaneLimit = inPlaneTolerance(plane, bounds);
  if (!bounds.isEmpty() && planeMissesBox(plane, bounds, inPlaneLimit)) {
    return { cap: null, inPlane };
  }
  const tolerance = Math.max(
    bounds.getSize(new THREE.Vector3()).length() * 1e-7,
    1e-7
  );
  const normal = plane.normal.clone().normalize();
  const u = new THREE.Vector3(
    Math.abs(normal.x) < 0.9 ? 1 : 0,
    Math.abs(normal.x) < 0.9 ? 0 : 1,
    0
  )
    .cross(normal)
    .normalize();
  const v = normal.clone().cross(u);
  const origin = plane.coplanarPoint(new THREE.Vector3());
  const points: THREE.Vector2[] = [];
  const neighbors: Set<number>[] = [];
  // Welding runs for every crossing of every frame of a slider drag, so the
  // grid is keyed by number (column, then row) and a point is a Vector2 only
  // once it is new. The arithmetic is `sub`, `dot` and `distanceToSquared`
  // written out on the same values in the same order.
  const buckets = new Map<number, Map<number, number[]>>();
  const { x: ox, y: oy, z: oz } = origin;
  const { x: ux, y: uy, z: uz } = u;
  const { x: vx, y: vy, z: vz } = v;
  const toleranceSquared = tolerance * tolerance;
  const weld = (px: number, py: number, pz: number) => {
    const rx = px - ox;
    const ry = py - oy;
    const rz = pz - oz;
    const pu = rx * ux + ry * uy + rz * uz;
    const pv = rx * vx + ry * vy + rz * vz;
    const x = Math.floor(pu / tolerance);
    const y = Math.floor(pv / tolerance);
    for (let dx = -1; dx <= 1; dx++) {
      const column = buckets.get(x + dx);
      if (!column) continue;
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = column.get(y + dy);
        if (!bucket) continue;
        for (const id of bucket) {
          const point = points[id]!;
          const du = point.x - pu;
          const dv = point.y - pv;
          if (du * du + dv * dv <= toleranceSquared) return id;
        }
      }
    }
    const id = points.length;
    points.push(new THREE.Vector2(pu, pv));
    neighbors.push(new Set());
    let column = buckets.get(x);
    if (!column) buckets.set(x, (column = new Map<number, number[]>()));
    const bucket = column.get(y);
    if (bucket) bucket.push(id);
    else column.set(y, [id]);
    return id;
  };
  const index = geometry.index;
  const count = index?.count ?? positions.count;
  const vertices = [
    new THREE.Vector3(),
    new THREE.Vector3(),
    new THREE.Vector3()
  ];
  // A live drag preview re-sections a dense body every frame, so the scan
  // reads plain buffers directly and allocates only for crossing triangles.
  // The arithmetic is `Plane.distanceToPoint` on the same values; every
  // other encoding decodes through the attribute.
  const direct = plainFloat32Positions(positions);
  const indices =
    index &&
    !index.normalized &&
    index.itemSize === 1 &&
    (index.array instanceof Uint32Array || index.array instanceof Uint16Array)
      ? index.array
      : null;
  const { x: nx, y: ny, z: nz } = plane.normal;
  const constant = plane.constant;
  const distances = [0, 0, 0];
  let minimum = Infinity;
  let maximum = -Infinity;
  let inPlaneVertices = 0;
  for (let i = 0; i < count; i += 3) {
    for (let j = 0; j < 3; j++) {
      const vertex = indices
        ? indices[i + j]!
        : index
          ? index.getX(i + j)
          : i + j;
      const point = vertices[j]!;
      if (direct) {
        const offset = vertex * 3;
        point.set(direct[offset]!, direct[offset + 1]!, direct[offset + 2]);
      } else {
        point.fromBufferAttribute(positions, vertex);
      }
      const distance = nx * point.x + ny * point.y + nz * point.z + constant;
      if (distance < minimum) minimum = distance;
      if (distance > maximum) maximum = distance;
      distances[j] = Math.abs(distance) <= tolerance ? 0 : distance;
      if (Math.abs(distance) <= inPlaneLimit) inPlaneVertices++;
    }
    if (inPlaneVertices === 3) {
      inPlane = true;
      // Only the flag was wanted, and it is found.
      if (!buildCap) return { cap: null, inPlane };
    }
    inPlaneVertices = 0;
    if (!buildCap) continue;
    // Wholly on one side (zero counts as below): no contour edge.
    const above = distances[0]! > 0;
    if (above === distances[1]! > 0 && above === distances[2]! > 0) continue;
    const crossings: number[] = [];
    for (let j = 0; j < 3; j++) {
      const k = (j + 1) % 3;
      const a = distances[j]!;
      const b = distances[k]!;
      // Half-open classification avoids double edges when the plane passes
      // through a tessellation vertex/edge. Coplanar triangles add no contour.
      if (a > 0 === b > 0) continue;
      // `Vector3.lerp` written out: from vertex j toward vertex k.
      const from = vertices[j]!;
      const to = vertices[k]!;
      const t = a / (a - b);
      crossings.push(
        weld(
          from.x + (to.x - from.x) * t,
          from.y + (to.y - from.y) * t,
          from.z + (to.z - from.z) * t
        )
      );
    }
    if (crossings.length !== 2) continue;
    const a = crossings[0]!;
    const b = crossings[1]!;
    if (a === b) continue;
    neighbors[a]!.add(b);
    neighbors[b]!.add(a);
  }
  // At a tangent/extreme plane the existing face is already the boundary.
  if (!buildCap || minimum >= -tolerance || maximum <= tolerance) {
    return { cap: null, inPlane };
  }

  const visited = new Set<number>();
  const loops: THREE.Vector2[][] = [];
  for (let start = 0; start < points.length; start++) {
    if (visited.has(start)) continue;
    const component: number[] = [];
    const pending = [start];
    while (pending.length) {
      const id = pending.pop()!;
      if (visited.has(id)) continue;
      visited.add(id);
      component.push(id);
      pending.push(...neighbors[id]!);
    }
    if (component.every((id) => neighbors[id]!.size === 0)) continue;
    if (
      component.length < 3 ||
      component.some((id) => neighbors[id]!.size !== 2)
    ) {
      return { cap: null, inPlane };
    }
    const loop: THREE.Vector2[] = [];
    let previous = -1;
    let current = start;
    do {
      loop.push(points[current]!);
      const next = [...neighbors[current]!].find((id) => id !== previous)!;
      previous = current;
      current = next;
    } while (current !== start);
    if (Math.abs(THREE.ShapeUtils.area(loop)) > tolerance * tolerance)
      loops.push(loop);
  }
  const contains = (loop: THREE.Vector2[], point: THREE.Vector2) => {
    let inside = false;
    for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
      const a = loop[i]!;
      const b = loop[j]!;
      if (
        a.y > point.y !== b.y > point.y &&
        point.x < ((b.x - a.x) * (point.y - a.y)) / (b.y - a.y) + a.x
      )
        inside = !inside;
    }
    return inside;
  };
  const areas = loops.map((loop) => Math.abs(THREE.ShapeUtils.area(loop)));
  // A point strictly outside a loop's box is outside the loop: a model with
  // many separate contours (a stack of parts, a perforated plate) then
  // tests containment only against the loops that could hold it.
  const boxes = loops.map((loop) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const point of loop) {
      if (point.x < minX) minX = point.x;
      if (point.x > maxX) maxX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.y > maxY) maxY = point.y;
    }
    return [minX, minY, maxX, maxY] as const;
  });
  const inBox = (j: number, point: THREE.Vector2) => {
    const box = boxes[j]!;
    return (
      point.x >= box[0] &&
      point.x <= box[2] &&
      point.y >= box[1] &&
      point.y <= box[3]
    );
  };
  const parents = loops.map((loop, i) => {
    let parent = -1;
    for (let j = 0; j < loops.length; j++) {
      if (
        areas[j]! > areas[i]! &&
        (parent < 0 || areas[j]! < areas[parent]!) &&
        inBox(j, loop[0]!) &&
        contains(loops[j]!, loop[0]!)
      )
        parent = j;
    }
    return parent;
  });
  const depths = parents.map((parent) => {
    let depth = 0;
    while (parent >= 0) {
      depth++;
      parent = parents[parent]!;
    }
    return depth;
  });
  const output: number[] = [];
  loops.forEach((loop, i) => {
    if (depths[i]! % 2 !== 0) return;
    const holes = loops.filter((_, j) => parents[j] === i);
    const flat = [loop, ...holes].flat();
    for (const triangle of THREE.ShapeUtils.triangulateShape(loop, holes)) {
      for (const id of triangle) {
        const p = flat[id]!;
        const point = origin
          .clone()
          .addScaledVector(u, p.x)
          .addScaledVector(v, p.y);
        output.push(point.x, point.y, point.z);
      }
    }
  });
  if (!output.length) return { cap: null, inPlane };
  const cap = new THREE.BufferGeometry();
  cap.setAttribute('position', new THREE.Float32BufferAttribute(output, 3));
  cap.computeVertexNormals();
  return { cap, inPlane };
}

interface CapState {
  geometry: THREE.BufferGeometry;
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute;
  positionVersion: number;
  index: THREE.BufferAttribute | null;
  indexVersion: number;
  plane: THREE.Plane;
  cap: ViewerMesh | null;
  /** A triangle lay in the plane (see `SectionScan.inPlane`). */
  inPlane: boolean;
}
const caps = new WeakMap<ViewerMesh, CapState>();
/** In-plane scans of meshes the cap pass left alone (an exact section's). */
const inPlaneScans = new WeakMap<ViewerMesh, CapState>();

function scanState(
  mesh: ViewerMesh,
  plane: THREE.Plane,
  scan: SectionScan,
  cap: ViewerMesh | null
): CapState {
  const position = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.index;
  return {
    geometry: mesh.geometry,
    position,
    positionVersion: positionVersionOf(position)!,
    index,
    indexVersion: index?.version ?? 0,
    plane,
    cap,
    inPlane: scan.inPlane
  };
}

/**
 * True when some triangle of `mesh` lies in `worldPlane` (a face lying in
 * the cut): read from the last section pass's scan of this geometry at this
 * plane, or scanned now when that pass built no cap for it.
 */
export function sectionFaceInPlane(
  mesh: ViewerMesh,
  worldPlane: THREE.Plane
): boolean {
  const plane = worldPlane
    .clone()
    .applyMatrix4(mesh.matrixWorld.clone().invert());
  const built = caps.get(mesh);
  if (capStateCurrent(built, mesh, plane)) return built.inPlane;
  const scanned = inPlaneScans.get(mesh);
  if (capStateCurrent(scanned, mesh, plane)) return scanned.inPlane;
  // No cap: this mesh's cut is the exact section.
  const scan = scanSection(mesh.geometry, plane, false);
  inPlaneScans.set(mesh, scanState(mesh, plane, scan, null));
  return scan.inPlane;
}

function positionVersionOf(
  position: THREE.BufferAttribute | THREE.InterleavedBufferAttribute | undefined
) {
  return position instanceof THREE.InterleavedBufferAttribute
    ? position.data.version
    : position?.version;
}

/** True while `state` was built from this mesh's current geometry at `plane`. */
function capStateCurrent(
  state: CapState | undefined,
  mesh: ViewerMesh,
  plane: THREE.Plane
): state is CapState {
  const position = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.index;
  return (
    state !== undefined &&
    state.geometry === mesh.geometry &&
    state.position === position &&
    state.positionVersion === positionVersionOf(position) &&
    state.index === index &&
    state.indexVersion === (index?.version ?? 0) &&
    state.plane.equals(plane)
  );
}

/**
 * The cap geometry the last section pass built for `mesh` at `localPlane`
 * (the plane in the mesh's own frame): `null` when that pass found nothing
 * to fill, `undefined` when no pass has built one for this plane and this
 * geometry. The overlap pass reads it rather than cutting the mesh again.
 */
export function builtSectionCap(
  mesh: ViewerMesh,
  localPlane: THREE.Plane
): THREE.BufferGeometry | null | undefined {
  const state = caps.get(mesh);
  return capStateCurrent(state, mesh, localPlane)
    ? (state.cap?.geometry ?? null)
    : undefined;
}

function retireCap(mesh: ViewerMesh, cap: ViewerMesh) {
  mesh.remove(cap);
  cap.geometry.dispose();
  cap.material.dispose();
}

export function updateSectionCap(
  mesh: ViewerMesh,
  worldPlane: THREE.Plane | null
) {
  const previous = caps.get(mesh);
  const plane = worldPlane
    ?.clone()
    .applyMatrix4(mesh.matrixWorld.clone().invert());
  const position = mesh.geometry.getAttribute('position');
  if (!plane || !capStateCurrent(previous, mesh, plane)) {
    caps.delete(mesh);
    if (!plane || !position) {
      if (previous?.cap) retireCap(mesh, previous.cap);
      return;
    }
    const scan = scanSection(mesh.geometry, plane);
    const geometry = scan.cap;
    let cap = previous?.cap ?? null;
    if (cap && (!geometry || cap.material.type !== mesh.material.type)) {
      retireCap(mesh, cap);
      cap = null;
    }
    if (cap && geometry) {
      // Only the geometry moves with the plane. The cap and its hatched
      // material stay: a new material per position released the hatch
      // program with the last old cap, and three.js compiled it again for
      // every step of a slider drag.
      cap.geometry.dispose();
      cap.geometry = geometry;
    } else if (geometry) {
      // Hatched and shaded down like the exact cut (sectionHatch.ts), so the
      // cap reads as the inside of the body rather than more of its outside.
      cap = new THREE.Mesh(geometry, withSectionHatch(mesh.material.clone()));
      cap.name = SECTION_CAP;
      cap.userData.sectionCap = true;
      cap.raycast = () => undefined;
      cap.renderOrder = mesh.renderOrder;
      mesh.add(cap);
    }
    caps.set(mesh, scanState(mesh, plane, scan, cap));
  }
  const cap = caps.get(mesh)?.cap;
  if (cap) {
    cap.castShadow = mesh.castShadow;
    cap.material.copy(mesh.material);
    // `copy` brings the body's userData with it; the cap stays hatched.
    cap.material.userData[SECTION_HATCH] = true;
    cap.material.color.offsetHSL(0, 0, CUT_LIGHTNESS_SHIFT);
    cap.material.clippingPlanes = null;
    cap.material.side = THREE.DoubleSide;
    // An M09 analysis overlay stands in for the body's faces and switches
    // their material off; the cut still shows, as the faces would.
    if (mesh.userData.analysisCovered === true) {
      cap.material.visible = mesh.userData.analysisFacesVisible !== false;
    }
    // Hover animation updates emissive, and X-ray or appearance changes
    // update blending, between section applications.
    cap.onBeforeRender = () => {
      const target = cap.material;
      const source = mesh.material;
      target.color.copy(source.color).offsetHSL(0, 0, CUT_LIGHTNESS_SHIFT);
      target.emissive.copy(source.emissive);
      if (target.transparent !== source.transparent) target.needsUpdate = true;
      target.opacity = source.opacity;
      target.transparent = source.transparent;
      target.depthWrite = source.depthWrite;
      target.stencilWrite = source.stencilWrite;
    };
  }
}
