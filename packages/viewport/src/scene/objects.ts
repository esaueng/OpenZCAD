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
import { FAT_LINE_DEPTH_BIAS_RATIO } from '../render/scene';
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
 * How far inside the model a section plane at either end of the bodies'
 * extent is drawn, as a fraction of their bounding diagonal: twice the pull
 * toward the camera that draws edge lines over their faces, so edges lying
 * on the end face are cut away with it rather than left as streaks. At
 * 0.4% of the model it is under a pixel at any framing that shows the
 * whole model.
 */
export const SECTION_END_INSET = 2 * FAT_LINE_DEPTH_BIAS_RATIO;

/**
 * The section plane as the viewport draws it. A plane lying on the bodies'
 * outermost face across it (the slider at either end) had that face lying
 * in it: the float32 clip test then kept and dropped it fragment by
 * fragment, and it drew as striped noise. There the plane is drawn
 * {@link SECTION_END_INSET} of the bodies' size further into the cut, so the
 * face is cut away whole and the cap is drawn just inside it. It only ever
 * cuts more, never less, so nothing past the cut is drawn; anywhere else
 * the plane is `plane` itself.
 */
export function sectionRenderPlane(
  plane: THREE.Plane,
  root: THREE.Object3D
): THREE.Plane {
  const length = plane.normal.length();
  if (!(length > 0)) return plane;
  const bounds = new THREE.Box3();
  root.traverse((child) => {
    if (isViewerMesh(child)) bounds.expandByObject(child);
  });
  if (bounds.isEmpty()) return plane;
  const diagonal = bounds.getSize(new THREE.Vector3()).length();
  const normal = plane.normal.clone().divideScalar(length);
  let low = Infinity;
  let high = -Infinity;
  const corner = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    corner.set(
      i & 1 ? bounds.max.x : bounds.min.x,
      i & 2 ? bounds.max.y : bounds.min.y,
      i & 4 ? bounds.max.z : bounds.min.z
    );
    const along = corner.dot(normal);
    low = Math.min(low, along);
    high = Math.max(high, along);
  }
  // Where the plane crosses the normal; its points satisfy n·p = -c.
  const at = -plane.constant / length;
  const tolerance = diagonal * 1e-7;
  if (Math.abs(at - low) > tolerance && Math.abs(at - high) > tolerance) {
    return plane;
  }
  const drawn = plane.clone();
  // Points with negative signed distance are clipped: a smaller constant
  // keeps less, whichever way the plane is flipped.
  drawn.constant -= diagonal * SECTION_END_INSET * length;
  return drawn;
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
  // The section plane as drawn: a hair inside the model at either end of
  // its extent (see `sectionRenderPlane`).
  const drawn = plane ? sectionRenderPlane(plane, root) : null;
  const planes = drawn ? [drawn] : null;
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
    updateSectionCap(mesh, replaced ? null : drawn);
    if (replaced && !bodyColors.has(bodyId)) {
      bodyColors.set(bodyId, mesh.material.color);
      bodyOpacities.set(bodyId, mesh.material);
    }
  }
  applyExactSection(root, showExact ? exact : null, bodyColors, bodyOpacities);
  // M09 first slice: bodies overlapping inside the cut, from the display
  // meshes — display evidence, never an exact clash answer.
  const overlaps = drawn ? sectionOverlaps(meshes, drawn) : null;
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
