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
 * How far past the bodies a section plane at their cut-away end is drawn,
 * as a fraction of their bounding diagonal: twice the pull toward the
 * camera that draws edge lines over their faces, so edges lying on that
 * end face are cut away with it rather than left as streaks.
 */
export const SECTION_END_INSET = 2 * FAT_LINE_DEPTH_BIAS_RATIO;

/**
 * How near the bodies' extreme a plane must lie to count as at it: a few
 * float32 steps of the coordinates involved, the precision the display
 * mesh holds them to. Nearer than that, the mesh cannot say which side of
 * the plane its extreme face is on.
 */
const SECTION_END_TOLERANCE = 2 ** -21;

/**
 * The section plane as the viewport draws and picks it, or null for no
 * clipping at all. A plane lying on the bodies' outermost face across it
 * (the slider at either end) had that face lying in it, and the float32
 * clip test kept and dropped it fragment by fragment: striped noise.
 *
 * - At the end where the cut keeps everything, nothing is cut, so nothing
 *   is clipped: null. Every body is drawn whole, however thin.
 * - At the end where the cut takes everything away, all that is left on the
 *   kept side is that face, so the plane is drawn
 *   {@link SECTION_END_INSET} of the bodies' size further out and the face
 *   goes with the rest.
 *
 * Anywhere else it is `plane` itself. Neither end case draws anything the
 * true cut would not keep, beyond the face lying in the plane.
 */
export function sectionRenderPlane(
  plane: THREE.Plane,
  root: THREE.Object3D
): THREE.Plane | null {
  const length = plane.normal.length();
  if (!(length > 0)) return plane;
  const normal = plane.normal.clone().divideScalar(length);
  // The bodies' extent along the normal, from their actual vertices: a
  // turned mesh's bounding box can reach well past its geometry.
  let low = Infinity;
  let high = -Infinity;
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  root.traverse((child) => {
    if (!isViewerMesh(child)) return;
    const positions = child.geometry.getAttribute('position');
    if (!positions) return;
    for (let i = 0; i < positions.count; i++) {
      point.fromBufferAttribute(positions, i).applyMatrix4(child.matrixWorld);
      bounds.expandByPoint(point);
      const along = point.dot(normal);
      if (along < low) low = along;
      if (along > high) high = along;
    }
  });
  if (bounds.isEmpty()) return plane;
  const diagonal = bounds.getSize(new THREE.Vector3()).length();
  // Only coordinates across the plane set its precision; ones along it,
  // however large, and the model's size do not (a millionth of it is a
  // floor for a model whose ends sit at zero).
  const tolerance =
    Math.max(Math.abs(low), Math.abs(high), diagonal * 1e-6) *
    SECTION_END_TOLERANCE;
  // Where the plane crosses the normal: the kept side is n·p >= at.
  const at = -plane.constant / length;
  if (at - low <= tolerance) return null;
  if (high - at <= tolerance) {
    const drawn = plane.clone();
    // Points with negative signed distance are clipped: a smaller constant
    // keeps less, whichever way the plane is flipped.
    drawn.constant -= diagonal * SECTION_END_INSET * length;
    return drawn;
  }
  return plane;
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
  // The section plane as drawn: none at the end that keeps everything, a
  // hair past the bodies at the end that cuts them all away (see
  // `sectionRenderPlane`).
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
    // Not where the drawing cuts nothing: that section lies on the uncut
    // end face.
    drawn !== null && exact !== null && exact.regions.length > 0;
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
