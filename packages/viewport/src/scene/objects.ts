import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { DisplayMode, SectionViewSettings, SketchOverlay } from '../types';
import type { EdgeTopology } from '@openzcad/shared';
import {
  sectionPlaneConstant,
  sectionPlaneGeometry,
  type SectionPlaneGeometry
} from '../sectionPlane';
import { findBodyId, isViewerMesh, type ViewerMesh } from '../pick/meshes';
import {
  geometryBounds,
  sectionFaceInPlane,
  updateSectionCap
} from './sectionCaps';
import {
  applySectionOverlapOverlay,
  sectionOverlaps,
  type SectionOverlapPair
} from './sectionOverlap';
import { disposeMaterial } from '../render/programRetention';
import { applyExactSection, type ExactSectionDisplay } from './exactSection';
import {
  EDGE_IDLE_COLOR,
  EDGE_IDLE_OPACITY,
  EDGE_WIREFRAME_COLOR
} from '../pick/edges';

/** Frees an object tree's geometries and materials (see `keepProgram`). */
export function disposeObject(object: THREE.Object3D) {
  object.traverse((child: THREE.Object3D) => {
    const disposable = child as unknown as {
      geometry?: { dispose(): void };
      material?: THREE.Material | THREE.Material[];
    };
    disposable.geometry?.dispose();
    if (Array.isArray(disposable.material)) {
      for (const material of disposable.material) {
        disposeMaterial(material);
      }
    } else if (disposable.material) {
      disposeMaterial(disposable.material);
    }
  });
}

/** CSS2D label elements stay in the DOM unless removed explicitly. */
export function clearGroup(group: THREE.Group) {
  for (const child of [...group.children]) {
    child.traverse((node: THREE.Object3D) => {
      if (node instanceof CSS2DObject) {
        node.element.remove();
      }
    });
    group.remove(child);
    disposeObject(child);
  }
}

/** Smooth B-Rep parameterization seams are topology, not visible part edges. */
export function shouldRenderTopologyEdge(edge: EdgeTopology): boolean {
  return edge.displayRole !== 'seam' && edge.points.length >= 6;
}

export function makeLabel(className: string, text: string): CSS2DObject {
  const element = document.createElement('div');
  element.className = className;
  element.textContent = text;
  return new CSS2DObject(element);
}

/**
 * CAD display modes keep analytic/topological edges separate from the
 * tessellated face mesh. Large mesh references have only source facets, so
 * their wireframe uses the mesh material to draw those facets on demand.
 */
export function applyDisplayMode(
  bodyGroup: THREE.Group,
  mode: DisplayMode,
  xray = false
) {
  const facesVisible = mode !== 'wireframe' || xray;
  bodyGroup.traverse((child: THREE.Object3D) => {
    // M13: a hovered measurement's highlight is drawn as it was made,
    // whatever the mode; it lives only while its row is hovered.
    if (child.userData.measureHighlight === true) return;
    if (child.userData.exactSection === true) {
      // Only the cut SURFACE follows the display mode. The section curves
      // are an outline — the same kind of thing wireframe keeps the body's
      // own edges for, and what the DXF export writes — so hiding them would
      // leave wireframe showing no cut at all while the body edges around it
      // stayed on screen. A THREE.Line is not a THREE.Mesh, which is what
      // tells the fill and the curves apart here.
      if (child instanceof THREE.Mesh) {
        const material = (child as THREE.Mesh).material;
        if (material instanceof THREE.Material) {
          material.visible = facesVisible;
        }
      }
    } else if (isViewerMesh(child) || child.userData.sectionCap === true) {
      const mesh = child as ViewerMesh;
      const facetWireframe = child.userData.meshFacetWireframe === true;
      const visible = facesVisible || facetWireframe;
      if (child.userData.analysisCovered === true) {
        // An M09 analysis overlay stands in for these faces: keep what the
        // mode wants for when it goes, and draw the overlay instead.
        child.userData.analysisFacesVisible = visible;
        mesh.material.visible = false;
      } else {
        mesh.material.visible = visible;
      }
      mesh.material.wireframe = facetWireframe && !facesVisible;
    } else if (child.userData.analysisOverlay === true) {
      // M09: the analysis is drawn as the body's faces, so it shows when
      // they would.
      child.visible = facesVisible;
    } else if (child.userData.ownColourFill === true) {
      // A selected face follows the body's surfaces, including the
      // translucent faces X-ray displays over wireframe.
      child.visible = facesVisible;
      // The fill may have cloned its body's hidden material while in
      // wireframe. Restore both visibility gates when faces return.
      (child as ViewerMesh).material.visible = facesVisible;
    } else if (child instanceof THREE.LineSegments || child instanceof Line2) {
      child.visible = mode !== 'shaded';
      child.userData.displayMode = mode;
      const material = child.material as THREE.Material & {
        color?: THREE.Color;
      };
      if (child.userData.selected !== true && material.color) {
        material.color.setHex(
          mode === 'wireframe' ? EDGE_WIREFRAME_COLOR : EDGE_IDLE_COLOR
        );
        material.opacity = mode === 'wireframe' ? 1 : EDGE_IDLE_OPACITY;
      }
    }
  });
}

/**
 * The three.js clipping plane for one section-view setting. Points with
 * negative signed distance are clipped, so the normal points against the
 * plane's: everything beyond `offset` along the plane's normal is cut away.
 */
export function sectionClippingPlane(
  section: SectionViewSettings
): THREE.Plane {
  return sectionClippingPlaneFor(
    sectionPlaneGeometry(section),
    section.offset,
    section.flipped
  );
}

/**
 * {@link sectionClippingPlane} for a plane given as an origin and a unit
 * normal: the cut at `origin + offset * normal`, keeping the side the normal
 * points away from (towards, with `flipped`).
 */
export function sectionClippingPlaneFor(
  geometry: SectionPlaneGeometry,
  offset: number,
  flipped?: boolean
): THREE.Plane {
  const [x, y, z] = geometry.normal;
  // `0 - n` rather than `-n`: an axis plane's other components stay +0, as
  // the planes this replaced were built.
  const plane = new THREE.Plane(
    new THREE.Vector3(0 - x, 0 - y, 0 - z),
    sectionPlaneConstant(geometry, offset)
  );
  return flipped ? plane.negate() : plane;
}

/**
 * How far past the cut the display keeps a body's geometry, per unit of the
 * farther of the camera's distance to the body and the body's own distance
 * from the origin (or its size). Display-only: caps, exact sections and
 * every visibility test still use the true plane.
 *
 * The GPU tests each fragment's interpolated float32 position, in camera
 * space, against the plane, so a face lying in the plane (the face a
 * section is picked on, at the slider's end, or any planar face the cut
 * lands on) came out a random speckle of kept and discarded pixels that
 * shimmered as the view moved. That rounding grows with the camera's
 * distance: headless Chromium on a 181 mm part needed a keep distance of
 * about 3e-4 mm with the camera 1 m away and 1e-3 mm at 2 m, so 2e-6 of
 * the distance (rounded up to a power of two) keeps such a face whole with
 * a margin of two to eight.
 *
 * Neither a margin from the model's size nor one from each body's size
 * alone will do. A model-wide one set by a large or distant body kept a
 * thin body near the cut drawn though all of it lay past the plane; a body's
 * own size left a small body seen from far off speckled again. Sized by the
 * camera, the margin is only ever a fraction of a pixel.
 */
export const SECTION_DISPLAY_KEEP_FRACTION = 2e-6;

/** A body's display clip plane: `cut` moved its keep distance past. */
interface SectionDisplayPlane {
  plane: THREE.Plane;
  cut: THREE.Plane;
  meshes: readonly ViewerMesh[];
}
const sectionDisplayPlanes = new WeakMap<
  THREE.Object3D,
  SectionDisplayPlane[]
>();
const keepSphere = new THREE.Sphere();
const keepCamera = new THREE.Vector3();

/**
 * The most the display keeps past the cut, as a fraction of the height of
 * the view at the body (its far side, in a perspective view): about a quarter to half a pixel on a 1000 to 2000
 * pixel viewport. An orthographic view zooms without moving its camera in,
 * so at a tight zoom the camera's distance alone asked for a keep distance
 * of many pixels and drew a thin body lying wholly past the cut. Past about
 * 400 times an orthographic zoom, where the GPU's rounding itself spans more
 * than this, a face lying in the cut may speckle again; a cut-away body is
 * never drawn.
 */
export const SECTION_DISPLAY_KEEP_VIEW_FRACTION = 2.5e-4;

/**
 * The keep distance for a body drawn by `meshes` and seen from `camera`
 * (none: the body's own scale alone): {@link SECTION_DISPLAY_KEEP_FRACTION}
 * of the farthest any of its points lies from the camera or the origin,
 * rounded up to a power of two so a zoom changes it only at each doubling,
 * and never more than {@link SECTION_DISPLAY_KEEP_VIEW_FRACTION} of the
 * view's height at the body.
 */
export function sectionKeepDistance(
  meshes: readonly ViewerMesh[],
  camera: THREE.Camera | null
): number {
  let scale = 1;
  let farthest = 0;
  if (camera) keepCamera.setFromMatrixPosition(camera.matrixWorld);
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;
    const box = geometryBounds(mesh.geometry, position);
    if (box.isEmpty()) continue;
    box.getBoundingSphere(keepSphere).applyMatrix4(mesh.matrixWorld);
    const { center, radius } = keepSphere;
    scale = Math.max(scale, center.length() + radius);
    if (camera) {
      const distance = center.distanceTo(keepCamera);
      scale = Math.max(scale, distance + radius);
      farthest = Math.max(farthest, distance + radius);
    }
  }
  const keep = 2 ** Math.ceil(Math.log2(scale * SECTION_DISPLAY_KEEP_FRACTION));
  const height = camera ? viewHeightAt(camera, farthest) : Infinity;
  return Math.min(keep, height * SECTION_DISPLAY_KEEP_VIEW_FRACTION);
}

/**
 * The height the view spans `distance` from `camera`, Infinity if unknown.
 * A perspective view is measured at the body's far side, as the camera's
 * distance is: a camera inside a large body would otherwise cap the keep
 * distance by the view's height beside the lens, below what float32 can
 * hold, and a face lying in the cut across the body would speckle again.
 */
function viewHeightAt(camera: THREE.Camera, distance: number): number {
  if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
    const ortho = camera as THREE.OrthographicCamera;
    return Math.abs(ortho.top - ortho.bottom) / ortho.zoom;
  }
  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera) {
    const perspective = camera as THREE.PerspectiveCamera;
    if (!(distance > 0)) return Infinity;
    return (
      (2 *
        Math.max(distance, perspective.near) *
        Math.tan(THREE.MathUtils.degToRad(perspective.fov / 2))) /
      perspective.zoom
    );
  }
  return Infinity;
}

function keepPast(display: SectionDisplayPlane, camera: THREE.Camera | null) {
  const { plane, cut, meshes } = display;
  plane.normal.copy(cut.normal);
  plane.constant =
    cut.constant + sectionKeepDistance(meshes, camera) * cut.normal.length();
}

/**
 * Sizes every body's display clip plane under `root` for the frame `camera`
 * is about to draw. three.js reads the planes as it draws, so this runs
 * before each frame (and before any pass, such as ambient occlusion, that
 * draws the bodies with their planes); it allocates nothing.
 */
export function updateSectionDisplayPlanes(
  root: THREE.Object3D,
  camera: THREE.Camera
) {
  const displays = sectionDisplayPlanes.get(root);
  if (!displays) return;
  camera.updateMatrixWorld();
  for (const display of displays) keepPast(display, camera);
}

/**
 * What a section groups an object under to give it a clip plane: its body's
 * id, or for an object under no body, the display mesh it belongs to (itself
 * or its nearest mesh ancestor), so one untagged mesh with a face in the
 * cut does not give its margin to another; null for neither.
 */
type SectionBodyKey = string | THREE.Object3D | null;

function sectionBodyKey(object: THREE.Object3D): SectionBodyKey {
  const bodyId = findBodyId(object);
  if (bodyId) return bodyId;
  for (
    let current: THREE.Object3D | null = object;
    current;
    current = current.parent
  ) {
    if (isViewerMesh(current)) return current;
  }
  return null;
}

/**
 * Applies (or clears, with `null`) a display-only section plane to every
 * material under `root` — body meshes, their edge overlays, and any
 * highlight geometry parented to them. Closed mesh cross-sections receive
 * disposable caps; holes stay open. Back faces remain visible while sectioning
 * and normal face culling returns as soon as the section is cleared.
 *
 * `exact` replaces those caps with the kernel's own section geometry once it
 * has been computed for this plane position. It carries the display mode the
 * section must be built for, because the display-mode pass does not re-run
 * when a section arrives. The two never appear together on
 * the same body: one is an approximation of the cut drawn from the display
 * mesh, the other is the cross-section the export writes, and a viewport
 * showing both would be showing the same cut twice at two different
 * fidelities. It is per body, because the kernel can section one body of a
 * model and refuse another — and a body with no exact section still needs its
 * cap, or it renders as an open shell.
 *
 * Returns the bodies whose display caps overlap inside the cut (M09's first,
 * display-only slice), and draws that overlap over the cut. It is display
 * evidence from the tessellation, labelled as such wherever it is shown;
 * the exact answer is the kernel clash query.
 *
 * With `overlaps: false` the overlap is left for `applySectionOverlaps` to
 * find once the plane comes to rest: any drawn for an earlier plane is taken
 * down and nothing is returned. On a large model the overlap test costs more
 * than the cut itself, and a slider drag only needs the cut.
 */
export function applySectionPlane(
  root: THREE.Object3D,
  plane: THREE.Plane | null,
  exact: ExactSectionDisplay = null,
  options: { overlaps?: boolean } = {}
): SectionOverlapPair[] {
  const meshes: ViewerMesh[] = [];
  const clippedObjects: { child: THREE.Object3D; body: SectionBodyKey }[] = [];
  const meshesByBody = new Map<SectionBodyKey, ViewerMesh[]>();
  root.updateWorldMatrix(true, true);
  root.traverse((child: THREE.Object3D) => {
    if (child.userData.sectionCap === true) return;
    // Exact section geometry lies in the cutting plane; clipping it would
    // clip it away.
    if (child.userData.exactSection === true) return;
    // So does the display overlap overlay drawn on the cut.
    if (child.userData.sectionOverlap === true) return;
    const body = plane ? sectionBodyKey(child) : null;
    if (isViewerMesh(child)) {
      meshes.push(child);
      const own = meshesByBody.get(body);
      if (own) own.push(child);
      else meshesByBody.set(body, [child]);
    }
    clippedObjects.push({ child, body });
  });
  // Adding/removing children during traverse would skip siblings.
  const showExact =
    plane !== null && exact !== null && exact.regions.length > 0;
  const exactBodyIds = new Set(
    showExact ? exact.regions.map((region) => region.bodyId) : []
  );
  const bodyColors = new Map<string, THREE.Color>();
  const bodyOpacities = new Map<string, Pick<THREE.Material, 'opacity'>>();
  // Caps first: their scan of each mesh also finds a face lying in the cut.
  for (const mesh of meshes) {
    const bodyId = findBodyId(mesh) ?? '';
    const replaced = exactBodyIds.has(bodyId);
    updateSectionCap(mesh, replaced ? null : plane);
    if (replaced && !bodyColors.has(bodyId)) {
      bodyColors.set(bodyId, mesh.material.color);
      bodyOpacities.set(bodyId, mesh.material);
    }
  }
  // A body with a face lying in the cut is clipped with the plane moved a
  // hair onto the cut-away side, so the GPU's float32 rounding draws that
  // face whole rather than as a speckle; its edges, fills and highlights
  // take the same plane. Every other body is clipped at the true plane, as
  // caps, overlaps and exact sections are: a margin there could only draw
  // geometry the cut removes. The margin is sized for the body's own scale
  // until the next frame sizes it for its camera
  // (updateSectionDisplayPlanes).
  const truePlanes = plane ? [plane] : null;
  const planesByBody = new Map<SectionBodyKey, THREE.Plane[] | null>();
  const displays: SectionDisplayPlane[] = [];
  const planesFor = (body: SectionBodyKey): THREE.Plane[] | null => {
    if (!plane) return null;
    let planes = planesByBody.get(body);
    if (planes === undefined) {
      const own = meshesByBody.get(body) ?? [];
      if (own.some((mesh) => sectionFaceInPlane(mesh, plane))) {
        const display: SectionDisplayPlane = {
          plane: new THREE.Plane(),
          cut: plane.clone(),
          meshes: own
        };
        keepPast(display, null);
        displays.push(display);
        planes = [display.plane];
      } else {
        planes = truePlanes;
      }
      planesByBody.set(body, planes);
    }
    return planes;
  };
  for (const { child, body } of clippedObjects) {
    const planes = planesFor(body);
    const materials = (child as THREE.Mesh).material;
    for (const material of Array.isArray(materials)
      ? materials
      : materials
        ? [materials]
        : []) {
      const clipped = plane !== null;
      let changed = (material.clippingPlanes?.length ?? 0) > 0 !== clipped;
      material.clippingPlanes = planes;
      // Keep the frozen ground shadow honest: the cut body's shadow should
      // match what is rendered, not the uncut silhouette.
      changed ||= material.clipShadows !== clipped;
      material.clipShadows = clipped;
      if (isViewerMesh(child) || child.userData.ownColourFill === true) {
        const side = plane ? THREE.DoubleSide : THREE.FrontSide;
        changed ||= material.side !== side;
        material.side = side;
      }
      // Only turning the cut on or off changes a program. three.js reads the
      // plane's position every frame, so a plane that merely moved needs no
      // update; flagging every material on every step of a slider drag made
      // the renderer re-derive each one's program parameters.
      if (changed) material.needsUpdate = true;
    }
  }
  if (plane) sectionDisplayPlanes.set(root, displays);
  else sectionDisplayPlanes.delete(root);
  applyExactSection(root, showExact ? exact : null, bodyColors, bodyOpacities);
  if (options.overlaps === false) {
    applySectionOverlapOverlay(root, meshes, null);
    return [];
  }
  return drawSectionOverlaps(root, meshes, plane);
}

/**
 * M09 first slice: bodies overlapping inside the cut, from the display
 * meshes — display evidence, never an exact clash answer. Drawn over the
 * cut and returned. The section pass for `plane` runs first; this reads the
 * caps it built rather than cutting every mesh again.
 */
export function applySectionOverlaps(
  root: THREE.Object3D,
  plane: THREE.Plane | null
): SectionOverlapPair[] {
  const meshes: ViewerMesh[] = [];
  root.updateWorldMatrix(true, true);
  root.traverse((child: THREE.Object3D) => {
    if (isViewerMesh(child)) meshes.push(child);
  });
  return drawSectionOverlaps(root, meshes, plane);
}

function drawSectionOverlaps(
  root: THREE.Object3D,
  meshes: ViewerMesh[],
  plane: THREE.Plane | null
): SectionOverlapPair[] {
  const overlaps = plane ? sectionOverlaps(meshes, plane) : null;
  applySectionOverlapOverlay(root, meshes, overlaps);
  return (overlaps?.pairs ?? []).map(({ a, b, area }) => ({ a, b, area }));
}

export function sketchCentroid(sketch: SketchOverlay): THREE.Vector3 {
  const centroid = new THREE.Vector3();
  for (const point of sketch.points) {
    centroid.add(new THREE.Vector3(point.x, point.y, point.z));
  }
  return centroid.divideScalar(Math.max(sketch.points.length, 1));
}

/** Draws on top of the model so the drag target is never buried in geometry. */
export function markExtrudeGizmo(object: THREE.Object3D) {
  object.traverse((child) => {
    child.userData.extrudeGizmo = true;
    child.renderOrder = 20;
    const material = (child as THREE.Mesh | THREE.Line).material;
    if (material instanceof THREE.Material) {
      material.depthTest = false;
      material.transparent = true;
    }
  });
}

/** A lightweight live prism; the canonical B-rep is only created on confirm. */
export function createExtrudePreviewGeometry(
  sketch: SketchOverlay,
  distance: number
): THREE.BufferGeometry {
  const count = sketch.points.length;
  const normal = new THREE.Vector3(
    sketch.normal.x,
    sketch.normal.y,
    sketch.normal.z
  );
  const vertices: number[] = [];
  for (const point of sketch.points) {
    vertices.push(point.x, point.y, point.z);
  }
  for (const point of sketch.points) {
    vertices.push(
      point.x + normal.x * distance,
      point.y + normal.y * distance,
      point.z + normal.z * distance
    );
  }

  const localPoints = sketch.profile.map(
    (point) => new THREE.Vector2(point.x, point.y)
  );
  const capTriangles = THREE.ShapeUtils.triangulateShape(localPoints, []);
  const indices: number[] = [];
  for (const triangle of capTriangles) {
    const [a, b, c] = triangle;
    if (a === undefined || b === undefined || c === undefined) {
      continue;
    }
    indices.push(a, c, b, a + count, b + count, c + count);
  }
  for (let index = 0; index < count; index += 1) {
    const next = (index + 1) % count;
    indices.push(index, next, next + count, index, next + count, index + count);
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute(
    'position',
    new THREE.Float32BufferAttribute(vertices, 3)
  );
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}
