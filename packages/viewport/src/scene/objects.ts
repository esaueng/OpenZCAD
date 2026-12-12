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
import { geometryBounds, updateSectionCap } from './sectionCaps';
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
 * How far past the cut the display keeps geometry, as a fraction of a
 * body's scale (its size or distance from the origin, whichever is larger).
 * Display-only: caps, exact sections and every visibility test still use
 * the true plane.
 *
 * The GPU tests each fragment's interpolated float32 position against the
 * plane, so a face lying in the plane (the face a section is picked on, at
 * the slider's end, or any planar face the cut lands on) came out a random
 * speckle of kept and discarded pixels that shimmered as the view moved.
 * Headless Chromium on a 181 mm part needed a keep distance of about
 * 1e-3 mm at a 2 m camera distance and 3e-4 mm at 1 m; 1e-5 of the scale
 * (about 2e-3 mm there) holds such a face whole out to some forty times the
 * part's size, and moves the drawn cut by about a tenth of a pixel at a
 * framed zoom.
 *
 * Each body takes its own scale, never the model's: a body far from the
 * origin or a large one must not widen the keep distance of a small body
 * near the cut, which a shared margin could keep whole although all of it
 * lies past the plane.
 */
export const SECTION_DISPLAY_KEEP_FRACTION = 1e-5;

const sectionScaleBox = new THREE.Box3();

/**
 * The plane the GPU clips a body's displayed geometry with for a cut at
 * `plane`: the same plane moved {@link SECTION_DISPLAY_KEEP_FRACTION} of the
 * scale of `meshes` (the body's own display meshes) onto the cut-away side,
 * so geometry lying in the cut is kept whole rather than clipped pixel by
 * pixel. With no meshes the scale is 1 (a keep distance of 1e-5).
 */
export function sectionDisplayClippingPlane(
  plane: THREE.Plane,
  meshes: readonly ViewerMesh[]
): THREE.Plane {
  let scale = 1;
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;
    const box = sectionScaleBox
      .copy(geometryBounds(mesh.geometry, position))
      .applyMatrix4(mesh.matrixWorld);
    if (box.isEmpty()) continue;
    scale = Math.max(
      scale,
      box.min.length(),
      box.max.length(),
      box.min.distanceTo(box.max)
    );
  }
  const keep = scale * SECTION_DISPLAY_KEEP_FRACTION;
  return new THREE.Plane(
    plane.normal.clone(),
    plane.constant + keep * plane.normal.length()
  );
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
  const clippedObjects: { child: THREE.Object3D; bodyId: string | null }[] = [];
  const meshesByBody = new Map<string | null, ViewerMesh[]>();
  root.updateWorldMatrix(true, true);
  root.traverse((child: THREE.Object3D) => {
    if (child.userData.sectionCap === true) return;
    // Exact section geometry lies in the cutting plane; clipping it would
    // clip it away.
    if (child.userData.exactSection === true) return;
    // So does the display overlap overlay drawn on the cut.
    if (child.userData.sectionOverlap === true) return;
    const bodyId = plane ? findBodyId(child) : null;
    if (isViewerMesh(child)) {
      meshes.push(child);
      const own = meshesByBody.get(bodyId);
      if (own) own.push(child);
      else meshesByBody.set(bodyId, [child]);
    }
    clippedObjects.push({ child, bodyId });
  });
  // The GPU clips each body with the plane moved a hair onto the cut-away
  // side, by that body's own scale, so a face lying in the cut is drawn
  // whole; caps and overlaps below use the true plane. Edges, fills and
  // highlights take their body's plane.
  const planesByBody = new Map<string | null, THREE.Plane[]>();
  const planesFor = (bodyId: string | null): THREE.Plane[] | null => {
    if (!plane) return null;
    let planes = planesByBody.get(bodyId);
    if (!planes) {
      planes = [
        sectionDisplayClippingPlane(plane, meshesByBody.get(bodyId) ?? [])
      ];
      planesByBody.set(bodyId, planes);
    }
    return planes;
  };
  for (const { child, bodyId } of clippedObjects) {
    const planes = planesFor(bodyId);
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
