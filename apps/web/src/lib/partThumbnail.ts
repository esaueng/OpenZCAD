import * as THREE from 'three';
import type { PlaneBasis } from '@openzcad/geometry';
import type {
  BodyId,
  DerivedBodyRepresentation,
  GeometryBodyRepresentation,
  ProjectDocument
} from '@openzcad/shared';
import { currentRenderProfile } from '../components/viewer/renderProfile';
import {
  createSketchCurve,
  SKETCH_COLOR,
  SKETCH_CURVE_WIDTH
} from '../components/viewer/sketchCurve';
import {
  SELECTION_SEMANTICS,
  STUDIO_RIG,
  VIEW_DIRECTIONS,
  aimCameraKey,
  clearGroup,
  createCameraKeyLight,
  createFatLineSegments,
  createObjectForBody,
  createStudioEnvironment,
  createStudioHemisphereLight,
  keepProgram,
  shouldRenderTopologyEdge
} from '@openzcad/viewport';
import type { PreparedBodyGeometry } from '../../../../packages/viewport/src/render/preparedBody';
import { denseBodyNeedsPreparation } from '../components/viewer/bodyPreparationPolicy';
import {
  BodyPreparationChannel,
  createPreparationWorker
} from '../components/viewer/bodyPreparationChannel';
import { thumbnailSketches } from './thumbnailSketches';
import { preloadDocumentFonts } from './textFonts';

/**
 * Twice the 360×200 card the capture was first drawn for: the shelf's tiles
 * now stretch to fill their row, up to about 350 CSS pixels wide, so on a
 * 2× display a 360-pixel capture was being upscaled two to three times and
 * read as blurred. A capture this size still encodes to tens of kilobytes,
 * far inside MAX_THUMBNAIL_BYTES.
 */
const THUMBNAIL_SCALE = 2;
const THUMBNAIL_WIDTH = 360 * THUMBNAIL_SCALE;
const THUMBNAIL_HEIGHT = 200 * THUMBNAIL_SCALE;
const THUMBNAIL_FOV = 34;
/**
 * How much room the part leaves around itself, as a multiple of the distance
 * that would have it touch the nearer pair of frustum walls. Just over 1 so a
 * tile reads as a part on a card rather than a part pressed against its edges.
 */
const THUMBNAIL_MARGIN = 1.06;

/**
 * Browsers keep WebGL contexts alive for a while after disposal. Rendering the
 * cards serially prevents an expanded parts grid from briefly creating enough
 * contexts to evict the live CAD viewport.
 */
let previewQueue: Promise<void> = Promise.resolve();

/**
 * Runs preview work — including whatever the caller has to read to do it — one
 * job at a time. Loading a project document belongs inside the job rather than
 * around it: filling an expanded shelf's worth of tiles then costs one document
 * held at a time instead of one per tile.
 */
export function queuePartThumbnail<T>(work: () => Promise<T> | T): Promise<T> {
  const result = previewQueue.catch(() => undefined).then(work);
  previewQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

/**
 * Poses the card's camera on the part: the same Z-up frame and the same iso
 * direction the viewport's Fit lands on, so a tile is recognisably the view
 * the part opens in.
 */
export function createThumbnailCamera(
  bounds: THREE.Box3,
  sketchPlane?: PlaneBasis,
  view: keyof typeof VIEW_DIRECTIONS = 'iso'
): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(
    THUMBNAIL_FOV,
    THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT,
    0.05,
    10_000
  );
  // Model space is Z-up, so the card's camera has to be too. Three.js cameras
  // default to Y-up and `lookAt` derives its roll from `up`: left at the
  // default, every tile came out tipped onto a corner, showing the part in an
  // orientation the viewport never puts it in.
  camera.up.set(0, 0, 1);
  if (sketchPlane) camera.up.copy(sketchPlane.v);

  const sphere = bounds.isEmpty()
    ? new THREE.Sphere(new THREE.Vector3(), 1)
    : bounds.getBoundingSphere(new THREE.Sphere());
  const radius = Math.max(sphere.radius, 0.001);
  // Frame the bounding sphere against the narrower of the two fields of view,
  // not the vertical one alone: the card is wider than it is tall, so a part
  // that clears the top and bottom can still run off the sides.
  const verticalFov = THREE.MathUtils.degToRad(camera.fov);
  const horizontalFov =
    2 * Math.atan(Math.tan(verticalFov / 2) * camera.aspect);
  const distance =
    (radius / Math.sin(Math.min(verticalFov, horizontalFov) / 2)) *
    THUMBNAIL_MARGIN;

  camera.position
    .copy(sphere.center)
    .addScaledVector(sketchPlane?.normal ?? VIEW_DIRECTIONS[view], distance);
  // Both planes scale with the part rather than sitting at fixed millimetre
  // distances: a part measured in microns would otherwise fall entirely behind
  // a hard-coded near plane, and the tight ratio this gives buys depth
  // precision that a 1/1000th near plane spends for nothing.
  camera.near = Math.max(distance - radius * 2, distance / 1000);
  camera.far = distance + radius * 4;
  camera.lookAt(sphere.center);
  camera.updateProjectionMatrix();
  return camera;
}

/**
 * The empty space between separated components can dominate the bounding
 * sphere. Fits the projected assembly itself, keeping a margin on all sides.
 */
export function zoomToAssembly(
  camera: THREE.PerspectiveCamera,
  bodies: readonly GeometryBodyRepresentation[],
  matrices: ReadonlyMap<BodyId, number[]>
): void {
  camera.updateMatrixWorld();
  const clip = new THREE.Matrix4().multiplyMatrices(
    camera.projectionMatrix,
    camera.matrixWorldInverse
  );
  const point = new THREE.Vector3();
  let extent = 0;
  for (const body of bodies) {
    const pose = matrices.get(body.bodyId);
    if (!pose) continue;
    const matrix = clip.clone().multiply(new THREE.Matrix4().fromArray(pose));
    const vertices = body.mesh.vertices;
    for (let i = 0; i < vertices.length; i += 3) {
      point.fromArray(vertices, i).applyMatrix4(matrix);
      extent = Math.max(extent, Math.abs(point.x), Math.abs(point.y));
    }
  }
  if (extent > 0) {
    camera.zoom *= 0.89 / extent;
    camera.updateProjectionMatrix();
  }
}

function hasThumbnailMesh(body: DerivedBodyRepresentation): boolean {
  return (
    !body.consumed &&
    body.mesh.vertices.length >= 9 &&
    body.mesh.indices.length >= 3
  );
}

/**
 * Display geometry prepared off the main thread for the next card, by body.
 * Separate from the viewport's own cache: a card never consumes, and is never
 * handed, the arrays the viewport installs.
 */
const preparedForCard = new WeakMap<
  DerivedBodyRepresentation,
  PreparedBodyGeometry
>();

/**
 * Prepares the dense bodies a card draws in a preparation worker, the same
 * preparation the viewport uses, so the synchronous frame does not build their
 * smoothing on the main thread. Each worker message carries copies of the
 * meshes, never the projection's own arrays. Never rejects: a body left
 * unprepared (no worker, or one that fails) is built in the frame as before.
 */
export function prepareThumbnailBodies(
  bodies: readonly DerivedBodyRepresentation[]
): Promise<void> {
  const dense = bodies.filter(
    (body) =>
      hasThumbnailMesh(body) &&
      denseBodyNeedsPreparation(body) &&
      !preparedForCard.has(body)
  );
  if (dense.length === 0) return Promise.resolve();
  return new Promise((resolve) => {
    let channel: BodyPreparationChannel | undefined;
    const finish = () => {
      channel?.terminate();
      resolve();
    };
    try {
      channel = new BodyPreparationChannel(createPreparationWorker(), finish);
    } catch {
      resolve();
      return;
    }
    const started = channel.start(1, dense, {
      chunk(chunk, prepared) {
        chunk.forEach((body, index) => {
          const geometry = prepared[index]!.geometry;
          if (geometry)
            preparedForCard.set(body as DerivedBodyRepresentation, geometry);
        });
      },
      complete: finish
    });
    if (!started) finish();
  });
}

/** Every drawn topology edge's polyline, as consecutive segment pairs. */
export function thumbnailEdgeSegments(
  body: DerivedBodyRepresentation
): Float32Array {
  const edges = (body.topology?.edges ?? []).filter(
    (edge) => shouldRenderTopologyEdge(edge) && edge.points.length >= 6
  );
  let count = 0;
  for (const edge of edges) count += Math.floor(edge.points.length / 3) - 1;
  const segments = new Float32Array(count * 6);
  let offset = 0;
  for (const { points } of edges) {
    const last = Math.floor(points.length / 3) - 1;
    for (let index = 0; index < last; index += 1) {
      for (let value = 0; value < 6; value += 1)
        segments[offset++] = points[index * 3 + value]!;
    }
  }
  return segments;
}

/**
 * Draws the card. Synchronous and unqueued so a caller that had to load
 * something first can hold a single queue slot for the whole job; reach for
 * {@link renderPartThumbnail} when the meshes are already to hand.
 */
export function renderThumbnailFrame(
  bodies: DerivedBodyRepresentation[],
  sketchDocument?: ProjectDocument,
  matrices?: ReadonlyMap<BodyId, number[]>,
  inspectionViews?: string[]
): string | null {
  const visibleBodies = bodies.filter(hasThumbnailMesh);
  const sketches =
    visibleBodies.length === 0 && sketchDocument
      ? thumbnailSketches(sketchDocument)
      : [];
  if (visibleBodies.length === 0 && sketches.length === 0) {
    return null;
  }

  const renderer = thumbnailRenderer();
  const scene = new THREE.Scene();
  const bodyGroup = new THREE.Group();

  try {
    scene.add(bodyGroup);
    const resolution = { width: THUMBNAIL_WIDTH, height: THUMBNAIL_HEIGHT };
    if (sketches.length) {
      for (const sketch of sketches) {
        for (const curve of sketch.curves) {
          bodyGroup.add(
            createSketchCurve(curve.points, {
              color: curve.construction ? 0x7b8da3 : SKETCH_COLOR,
              linewidth: SKETCH_CURVE_WIDTH * THUMBNAIL_SCALE,
              opacity: curve.construction ? 0.72 : 1,
              closed: curve.closed,
              resolution
            })
          );
        }
        if (sketch.points.length) {
          bodyGroup.add(
            new THREE.Points(
              new THREE.BufferGeometry().setFromPoints(sketch.points),
              new THREE.PointsMaterial({
                color: SKETCH_COLOR,
                size: 4 * THUMBNAIL_SCALE,
                sizeAttenuation: false,
                toneMapped: false
              })
            )
          );
        }
      }
      const plane = sketches[0]!.basis;
      const normal = new THREE.Vector3().copy(plane.normal);
      const parallel = sketches.every(
        (sketch) => Math.abs(normal.dot(sketch.basis.normal)) > 0.9999
      );
      renderer.render(
        scene,
        createThumbnailCamera(
          new THREE.Box3().setFromObject(bodyGroup),
          parallel ? plane : undefined
        )
      );
      return renderer.domElement.toDataURL('image/webp', 0.86);
    }
    // The viewport's studio rig (viewport/render/studio.ts), so a card shows
    // the part the way the workspace does.
    const environment = thumbnailEnvironment(renderer);
    scene.environment = environment;
    scene.environmentIntensity = STUDIO_RIG.environmentIntensity;
    const sky = createStudioHemisphereLight();
    if (!environment) sky.intensity = STUDIO_RIG.hemisphereWithoutEnvironment;
    scene.add(sky);
    const cameraKey = createCameraKeyLight();
    scene.add(cameraKey);
    const keyLight = new THREE.DirectionalLight(
      '#ffffff',
      STUDIO_RIG.shadowKeyIntensity
    );
    keyLight.position.set(80, -100, 140);
    scene.add(keyLight);

    for (const body of visibleBodies) {
      const object = createObjectForBody(body, resolution, {
        prepared: preparedForCard.get(body)
      });
      preparedForCard.delete(body);
      const segments = thumbnailEdgeSegments(body);
      if (segments.length > 0) {
        // One draw for all of a body's edges: a fat polyline is drawn as its
        // segments anyway, so this is the same ink as a line per edge, without
        // a material and a draw call for each of a large import's edges.
        const lines = createFatLineSegments(segments, {
          // The viewport's idle ink, so a card and the workspace agree.
          color: SELECTION_SEMANTICS.idle.edge,
          // Pixels of the capture, so they scale with it to keep the edge
          // the same weight on the card.
          linewidth: 1.25 * THUMBNAIL_SCALE,
          opacity: SELECTION_SEMANTICS.idle.edgeOpacity,
          resolution
        });
        lines.name = 'thumbnail-edge';
        object.add(lines);
      }
      const matrix = matrices?.get(body.bodyId);
      if (matrix) object.applyMatrix4(new THREE.Matrix4().fromArray(matrix));
      bodyGroup.add(object);
    }

    const bounds = new THREE.Box3();
    for (const object of bodyGroup.children) {
      bounds.expandByObject(object);
    }
    const camera = createThumbnailCamera(bounds);
    if (matrices) zoomToAssembly(camera, visibleBodies, matrices);
    aimCameraKey(cameraKey, camera.quaternion);

    renderer.render(scene, camera);
    const iso = renderer.domElement.toDataURL('image/webp', 0.86);
    // Reuse the prepared geometry, scene and WebGL context for the three
    // additional angles only when the phone requests an inspection.
    if (inspectionViews) {
      for (const view of ['front', 'top', 'right'] as const) {
        const side = createThumbnailCamera(bounds, undefined, view);
        aimCameraKey(cameraKey, side.quaternion);
        renderer.render(scene, side);
        inspectionViews.push(renderer.domElement.toDataURL('image/webp', 0.86));
      }
    }
    return iso;
  } finally {
    // The card's materials are identical from one capture to the next, so
    // their programs stay with the kept renderer instead of relinking.
    bodyGroup.traverse((child) => {
      const material = (child as THREE.Mesh).material;
      for (const entry of Array.isArray(material) ? material : [material]) {
        if (entry) keepProgram(entry);
      }
    });
    clearGroup(bodyGroup);
  }
}

let keptRenderer: THREE.WebGLRenderer | null = null;
let keptEnvironment: {
  renderer: THREE.WebGLRenderer;
  texture: THREE.Texture | null;
} | null = null;

/** The studio environment, baked once per kept renderer. */
function thumbnailEnvironment(
  renderer: THREE.WebGLRenderer
): THREE.Texture | null {
  if (keptEnvironment?.renderer !== renderer) {
    keptEnvironment?.texture?.dispose();
    keptEnvironment = {
      renderer,
      texture: currentRenderProfile().environment
        ? createStudioEnvironment(renderer)
        : null
    };
  }
  return keptEnvironment.texture;
}

/**
 * The one renderer every card is drawn with, created on first use and kept.
 * A renderer per card cost a WebGL context and a full set of shader links on
 * every capture — on software GL that blocked the main thread for seconds,
 * and the idle capture lands whenever the user pauses, so it landed in the
 * middle of their next gesture. One context also keeps the count the live
 * viewport competes with at exactly one, where disposed per-card contexts
 * lingered until the browser collected them. A context the browser has
 * since taken away is replaced rather than reused.
 */
function thumbnailRenderer(): THREE.WebGLRenderer {
  if (keptRenderer && !keptRenderer.getContext().isContextLost()) {
    return keptRenderer;
  }
  keptRenderer?.dispose();
  const renderer = new THREE.WebGLRenderer({
    antialias: currentRenderProfile().antialias,
    // The picture carries no ground of its own: the tile's shows through, in
    // either theme. A near-black one baked in stood on the light shelf as a
    // black slab.
    alpha: true,
    powerPreference: 'low-power',
    preserveDrawingBuffer: true
  });
  renderer.setPixelRatio(1);
  renderer.setSize(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, false);
  renderer.setClearColor('#000000', 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = STUDIO_RIG.toneMapping;
  // A touch brighter than the viewport, for a small card.
  renderer.toneMappingExposure = STUDIO_RIG.toneMappingExposure * 1.08;
  keptRenderer = renderer;
  return renderer;
}

/**
 * Builds a disposable image projection from saved derived meshes. The
 * ProjectDocument remains canonical; this result is only a card-sized cache.
 */
export async function renderPartThumbnail(
  bodies: DerivedBodyRepresentation[],
  sketchDocument?: ProjectDocument,
  matrices?: ReadonlyMap<BodyId, number[]>
): Promise<string | null> {
  if (sketchDocument?.sketchOrder.length && !bodies.some(hasThumbnailMesh)) {
    await preloadDocumentFonts(sketchDocument);
  }
  await prepareThumbnailBodies(bodies);
  return queuePartThumbnail(() =>
    renderThumbnailFrame(bodies, sketchDocument, matrices)
  );
}
