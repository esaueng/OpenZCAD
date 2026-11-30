import * as THREE from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { DisplayMode, SectionViewSettings, SketchOverlay } from '../types';
import type { EdgeTopology } from '@openzcad/shared';
import { findBodyId, isViewerMesh, type ViewerMesh } from '../pick/meshes';
import { updateSectionCap } from './sectionCaps';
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
 * negative signed distance are clipped, so the normal points down the axis:
 * everything above `offset` along the chosen axis is cut away.
 */
export function sectionClippingPlane(
  section: SectionViewSettings
): THREE.Plane {
  const normal =
    section.plane === 'XY'
      ? new THREE.Vector3(0, 0, -1)
      : section.plane === 'XZ'
        ? new THREE.Vector3(0, -1, 0)
        : new THREE.Vector3(-1, 0, 0);
  const plane = new THREE.Plane(normal, section.offset);
  return section.flipped ? plane.negate() : plane;
}

/**
 * How far, at most, the plane the GPU clips with may stand past the section
 * plane, as a fraction of the model's scale. The fragment test runs in
 * float32 view space, where it cannot tell a fragment on the plane from one
 * a hair either side: a face lying in the plane (the bottom face at the
 * slider's low end, a top face at its high end, a step in between) was
 * clipped fragment by fragment, and drew as striped noise.
 */
export const SECTION_CLIP_CLEARANCE = 1e-4;

/**
 * How close to the plane a display vertex must lie to count as on it, in
 * float32 units in the last place of its coordinate ACROSS the plane. A
 * display vertex is stored as float32, so a face built on the plane lands
 * within half a unit of it, and a vertex one unit or more away is a real
 * offset. Coordinates along the plane say nothing about that distance and
 * do not widen it, however far from the origin the model sits.
 */
export const SECTION_COPLANAR_TOLERANCE = 0.75;

/** One float32 unit in the last place of `value`. */
function float32Ulp(value: number): number {
  const magnitude = Math.abs(value);
  if (!(magnitude >= 2 ** -126)) return 2 ** -149;
  return 2 ** (Math.floor(Math.log2(magnitude)) - 23);
}

/**
 * The plane the materials clip with. It is `plane` itself unless a display
 * vertex lies in it; then it moves towards the side the cut takes away, so
 * that face is kept whole rather than clipped by rounding. The move is at
 * most {@link SECTION_CLIP_CLEARANCE} of the model's scale and at most half
 * the way to the nearest vertex beyond the cut, so nothing that lies wholly
 * past the cut is drawn. Caps and the exact section still use `plane`.
 */
export function sectionRenderPlane(
  plane: THREE.Plane,
  root: THREE.Object3D
): THREE.Plane {
  const render = plane.clone();
  const length = render.normal.length();
  if (!(length > 0)) return render;
  const bounds = new THREE.Box3();
  const meshes: ViewerMesh[] = [];
  root.traverse((child) => {
    if (!isViewerMesh(child)) return;
    meshes.push(child);
    bounds.expandByObject(child);
  });
  if (bounds.isEmpty()) return render;
  const scale = Math.max(bounds.getSize(new THREE.Vector3()).length(), 1e-9);
  // A floor for a vertex at the origin, whose own magnitude says nothing.
  const floor = scale * 1e-9;
  let onPlane = false;
  let nearestBeyond = Infinity;
  const normal = render.normal.clone().divideScalar(length);
  const localNormal = new THREE.Vector3();
  const local = new THREE.Vector3();
  const point = new THREE.Vector3();
  for (const mesh of meshes) {
    const positions = mesh.geometry.getAttribute('position');
    if (!positions) continue;
    // The plane's normal in the mesh's own frame, where its float32
    // coordinates were rounded: a direction maps back by the transpose.
    const elements = mesh.matrixWorld.elements;
    localNormal
      .set(
        elements[0] * normal.x +
          elements[1] * normal.y +
          elements[2] * normal.z,
        elements[4] * normal.x +
          elements[5] * normal.y +
          elements[6] * normal.z,
        elements[8] * normal.x +
          elements[9] * normal.y +
          elements[10] * normal.z
      )
      .normalize();
    for (let i = 0; i < positions.count; i++) {
      local.fromBufferAttribute(positions, i);
      point.copy(local).applyMatrix4(mesh.matrixWorld);
      const distance = render.distanceToPoint(point) / length;
      // Only the coordinate across the plane carries the rounding that
      // matters here.
      const across = Math.max(
        Math.abs(local.dot(localNormal)),
        Math.abs(point.dot(normal))
      );
      const tolerance = Math.max(
        SECTION_COPLANAR_TOLERANCE * float32Ulp(across),
        floor
      );
      if (Math.abs(distance) <= tolerance) onPlane = true;
      else if (distance < 0) nearestBeyond = Math.min(nearestBeyond, -distance);
    }
  }
  if (!onPlane) return render;
  const clearance = Math.min(scale * SECTION_CLIP_CLEARANCE, nearestBeyond / 2);
  // Points with negative signed distance are clipped, so a larger constant
  // keeps more: the faces on the plane, whichever way it is flipped.
  render.constant += clearance * length;
  return render;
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
 */
export function applySectionPlane(
  root: THREE.Object3D,
  plane: THREE.Plane | null,
  exact: ExactSectionDisplay = null
): SectionOverlapPair[] {
  root.updateWorldMatrix(true, true);
  const renderPlane = plane ? sectionRenderPlane(plane, root) : null;
  const planes = renderPlane ? [renderPlane] : null;
  const meshes: ViewerMesh[] = [];
  root.traverse((child: THREE.Object3D) => {
    if (child.userData.sectionCap === true) return;
    // Exact section geometry lies in the cutting plane; clipping it would
    // clip it away.
    if (child.userData.exactSection === true) return;
    // So does the display overlap overlay drawn on the cut.
    if (child.userData.sectionOverlap === true) return;
    if (isViewerMesh(child)) meshes.push(child);
    const materials = (child as THREE.Mesh).material;
    for (const material of Array.isArray(materials)
      ? materials
      : materials
        ? [materials]
        : []) {
      material.clippingPlanes = planes;
      // Keep the frozen ground shadow honest: the cut body's shadow should
      // match what is rendered, not the uncut silhouette.
      material.clipShadows = plane !== null;
      if (isViewerMesh(child) || child.userData.ownColourFill === true) {
        material.side = plane ? THREE.DoubleSide : THREE.FrontSide;
      }
      material.needsUpdate = true;
    }
  });
  // Adding/removing children during traverse would skip siblings.
  const showExact =
    plane !== null && exact !== null && exact.regions.length > 0;
  const exactBodyIds = new Set(
    showExact ? exact.regions.map((region) => region.bodyId) : []
  );
  const bodyColors = new Map<string, THREE.Color>();
  const bodyOpacities = new Map<string, Pick<THREE.Material, 'opacity'>>();
  for (const mesh of meshes) {
    const bodyId = findBodyId(mesh) ?? '';
    const replaced = exactBodyIds.has(bodyId);
    updateSectionCap(mesh, replaced ? null : plane);
    if (replaced && !bodyColors.has(bodyId)) {
      bodyColors.set(bodyId, mesh.material.color);
      bodyOpacities.set(bodyId, mesh.material);
    }
  }
  applyExactSection(root, showExact ? exact : null, bodyColors, bodyOpacities);
  // M09 first slice: bodies overlapping inside the cut, from the display
  // meshes — display evidence, never an exact clash answer.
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
