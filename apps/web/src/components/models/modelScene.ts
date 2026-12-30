import type { BodyId, GeometryBodyRepresentation } from '@openzcad/shared';
import {
  aimCameraKey,
  createCameraKeyLight,
  createFatLine,
  createFatLineMaterial,
  createObjectForBody,
  createStudioEnvironment,
  createStudioHemisphereLight,
  sameBodyRenderGeometry,
  SELECTION_SEMANTICS,
  STUDIO_RIG,
  syncFatLineResolution,
  VIEWPORT_RENDER_ORDER
} from '@openzcad/viewport';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { createThumbnailCamera, zoomToAssembly } from '../../lib/partThumbnail';
import { reducesMotion } from '../../lib/reducedMotion';
import { currentRenderProfile } from '../viewer/renderProfile';

/** What a library page shows: solids, and where an assembly places them. */
export interface ModelView {
  bodies: readonly GeometryBodyRepresentation[];
  matrices?: Placement;
  /** Dark dots painted on top faces, where the finished part has a dimple. */
  marks?: ReadonlyMap<BodyId, { x: number; y: number; diameter: number }>;
  /** Placements from one end of an assembly's motion to the other. */
  motion?: () => Placement[];
}

type Placement = ReadonlyMap<BodyId, number[]>;

/**
 * How far the model's radius may leave the one the camera was set for. Inside
 * this band a size change is seen as one; past it the camera follows.
 */
const GROWN = 1.12;
const SHRUNK = 0.6;
/** Time constant of the camera following a resized model, in ms. */
const FOLLOW_MS = 70;
/**
 * Two animation frames in a row this far apart, in ms, end animation: a
 * device drawing without a GPU can spend a second on each, and momentum
 * would hold the page for twenty of them after every turn.
 */
const SLOW_FRAME_MS = 120;
/** A hidden line's dash and gap, in proportion to the model's radius. */
const DASH = 0.026;
const GAP = 0.018;

interface Part {
  body: GeometryBodyRepresentation;
  holder: THREE.Group;
  /** The part's outline once more, drawn only where a face is in front. */
  hidden: LineSegments2 | null;
}

/**
 * One canvas, one camera and one set of lights for as long as a model page is
 * open. New solids replace the old ones in place, so the view a visitor
 * turned the model to survives every change of its settings. Draws on demand.
 */
export class ModelScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly model = new THREE.Group();
  private readonly key = createCameraKeyLight();
  private readonly environment: THREE.Texture | null;
  private readonly camera = createThumbnailCamera(new THREE.Box3());
  private readonly orbit: OrbitControls;
  private readonly observer: ResizeObserver;
  /** The room the model takes, wherever its moving parts go. */
  private readonly bounds = new THREE.Box3();
  private placements: (Placement | undefined)[] = [];
  private parts: Part[] = [];
  /** Replaced solids, off the scene but not yet freed. */
  private retired: THREE.Group[] = [];
  private view: ModelView = { bodies: [] };
  private hiddenLines = false;
  private radius = 1;
  /** The radius the camera's distance was last set for; 0 before the first. */
  private framed = 0;
  /** The distance of the last fit, in proportion to the radius since. */
  private base = 1;
  /** Distance that shows the whole model, whatever the visitor's own zoom. */
  private standoff = 1;
  /** Zoom that fills the stage, before the correction for a tall one. */
  private fill = 1;
  /** Distance the camera is easing to. */
  private goal: number | null = null;
  private request = 0;
  private drawnAt = 0;
  /** The last draw asked for this one: something is animating. */
  private animating = false;
  private slowFrames = 0;
  private still = reducesMotion(undefined);

  /** Throws where WebGL is unavailable. */
  constructor(
    private readonly canvas: HTMLCanvasElement,
    /** Opens on the far side: the open side of a wall mount, say. */
    private readonly reverse: boolean,
    private readonly onDraw: () => void
  ) {
    const profile = currentRenderProfile();
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: profile.antialias,
      alpha: true
    });
    // The catalog card's rig, so its picture and this view agree.
    this.renderer.toneMapping = STUDIO_RIG.toneMapping;
    this.renderer.toneMappingExposure = STUDIO_RIG.toneMappingExposure * 1.08;
    this.environment = profile.environment
      ? createStudioEnvironment(this.renderer)
      : null;
    this.scene.environment = this.environment;
    this.scene.environmentIntensity = STUDIO_RIG.environmentIntensity;
    const sky = createStudioHemisphereLight();
    if (!this.environment)
      sky.intensity = STUDIO_RIG.hemisphereWithoutEnvironment;
    const fixed = new THREE.DirectionalLight(
      '#ffffff',
      STUDIO_RIG.shadowKeyIntensity
    );
    fixed.position.set(80, -100, 140);
    this.scene.add(sky, this.key, fixed, this.model);

    this.orbit = new OrbitControls(this.camera, canvas);
    this.orbit.enablePan = false;
    this.orbit.enableDamping = !this.still;
    this.orbit.dampingFactor = 0.12;
    // A finger moving up or down the page scrolls it; sideways turns the
    // model, and that drag may then go any way. Two fingers zoom.
    canvas.style.touchAction = 'pan-y';
    this.orbit.addEventListener('change', this.invalidate);
    // A visitor's own zoom wins over a camera still following.
    this.orbit.addEventListener('start', this.stopFollowing);
    canvas.addEventListener('webglcontextrestored', this.invalidate);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(canvas);
  }

  /** Draws `view`; `refit` frames it anew along the current direction. */
  show(view: ModelView, refit: boolean) {
    const old = this.parts;
    let changed = refit;
    this.view = view;
    this.parts = view.bodies.map((body) => {
      const same = old.findIndex(
        (part) =>
          part.body === body ||
          (part.body.color === body.color &&
            sameBodyRenderGeometry(part.body, body))
      );
      if (same < 0) changed = true;
      const { holder, hidden } =
        same < 0 ? this.install(body) : old.splice(same, 1)[0]!;
      const matrix = view.matrices?.get(body.bodyId);
      if (matrix) holder.matrix.fromArray(matrix);
      else holder.matrix.identity();
      holder.updateMatrixWorld(true);
      return { body, holder, hidden };
    });
    for (const { holder } of old) {
      this.model.remove(holder);
      this.retired.push(holder);
    }
    this.invalidate();
    // Parts that only move leave the camera alone. Were it to follow them,
    // whatever they move on would seem to slide about instead.
    if (!this.parts.length || !(changed || old.length)) return;

    this.measure();
    const sphere = this.bounds.getBoundingSphere(new THREE.Sphere());
    this.radius = Math.max(sphere.radius, 0.001);
    for (const { hidden } of this.parts)
      if (hidden) {
        hidden.material.dashSize = this.radius * DASH;
        hidden.material.gapSize = this.radius * GAP;
      }
    // Turning always happens about the model's own middle, wherever a change
    // of size has moved it.
    this.camera.position.add(sphere.center).sub(this.orbit.target);
    this.orbit.target.copy(sphere.center);
    if (!this.framed || refit) this.fit(!this.framed);
    else if (
      this.radius > this.framed * GROWN ||
      this.radius < this.framed * SHRUNK
    ) {
      const before = this.standoff;
      this.base *= this.radius / this.framed;
      // A model that changes shape may need more room than its radius says.
      this.standoff = this.base / Math.min(1, this.slack(this.base));
      this.goal =
        ((this.goal ?? this.orbit.getDistance()) * this.standoff) / before;
      this.framed = this.radius;
      this.limitZoom();
    }
  }

  /** Dashes the edges that faces hide, as a drawing does. */
  showHiddenLines(shown: boolean) {
    this.hiddenLines = shown;
    for (const { hidden } of this.parts) if (hidden) hidden.visible = shown;
    this.invalidate();
  }

  /** Back to the angle the model opened at, framed whole. */
  reset() {
    this.fit(true);
    this.invalidate();
  }

  turn(left: number, up: number) {
    this.orbit.rotateLeft(left);
    this.orbit.rotateUp(up);
  }

  dispose() {
    cancelAnimationFrame(this.request);
    this.observer.disconnect();
    this.orbit.dispose();
    this.canvas.removeEventListener('webglcontextrestored', this.invalidate);
    this.retired.push(...this.parts.map((part) => part.holder));
    this.parts = [];
    this.discardRetired();
    this.environment?.dispose();
    this.renderer.dispose();
  }

  private install(body: GeometryBodyRepresentation) {
    const holder = new THREE.Group();
    holder.matrixAutoUpdate = false;
    const resolution = {
      width: this.canvas.clientWidth,
      height: this.canvas.clientHeight
    };
    const { topology } = body;
    const solid = createObjectForBody(
      // The editor outlines a solid with analyzed edges in an overlay this
      // page does not have. Without them its faces are outlined, as a
      // draft's are, so both look the same here.
      topology?.edges.length
        ? { ...body, topology: { ...topology, edges: [] } }
        : body,
      resolution,
      {}
    );
    holder.add(solid);
    const outline = solid.children.find(
      (child) => child instanceof LineSegments2
    );
    const hidden = outline ? this.behind(outline, resolution) : null;
    if (hidden) holder.add(hidden);
    const mark = this.view.marks?.get(body.bodyId);
    if (mark) {
      const { edge: color, edgeWidth: linewidth } = SELECTION_SEMANTICS.idle;
      const circle = new THREE.Path()
        .absarc(0, 0, mark.diameter / 2, 0, 2 * Math.PI)
        .getPoints(64)
        .map(({ x, y }) => new THREE.Vector3(x, y, 0));
      const dot = new THREE.Mesh(
        new THREE.CircleGeometry(mark.diameter / 2, 64),
        new THREE.MeshBasicMaterial({ color })
      );
      // Outlined as a dimple is, so cutting one makes no difference here.
      dot.add(createFatLine(circle, { color, linewidth, resolution }));
      // Clear of the face, so neither shows through the other.
      dot.position.set(mark.x, mark.y, body.bbox.max.z + 0.05);
      holder.add(dot);
    }
    this.model.add(holder);
    return { holder, hidden };
  }

  /** `outline` again, dashed, where the depth buffer hides it. */
  private behind(
    outline: LineSegments2,
    resolution: { width: number; height: number }
  ) {
    const material = createFatLineMaterial({
      color: SELECTION_SEMANTICS.idle.edge,
      linewidth: 1.25,
      opacity: 0.7,
      resolution,
      // The outline's own, so each stretch of an edge is drawn by one of them.
      depthBias: outline.material.uniforms.depthBias!.value as number
    });
    material.depthFunc = THREE.GreaterDepth;
    material.dashed = true;
    const hidden = new LineSegments2(outline.geometry, material);
    hidden.renderOrder = VIEWPORT_RENDER_ORDER.BODY_EDGE - 0.5;
    hidden.visible = this.hiddenLines;
    return hidden;
  }

  /**
   * Frees replaced solids once their successors have been drawn. Every solid
   * uses the same few shader programs, and three.js unlinks one with its last
   * material: freed any earlier, each step of a slider would link them again.
   * Materials marked `keepProgram` are freed too, since three.js holds on to
   * each custom line material until it is disposed.
   */
  private discardRetired() {
    for (const holder of this.retired)
      holder.traverse((node) => {
        const { geometry, material } = node as Partial<THREE.Mesh>;
        geometry?.dispose();
        for (const entry of Array.isArray(material) ? material : [material])
          entry?.dispose();
      });
    this.retired = [];
  }

  /**
   * Goes by the vertices: a box turned with its part takes up to 1.4 times
   * the room the part does.
   */
  private measure() {
    const point = new THREE.Vector3();
    const matrix = new THREE.Matrix4();
    this.placements = this.view.motion?.() ?? [this.view.matrices];
    this.bounds.makeEmpty();
    for (const placement of this.placements)
      for (const { body } of this.parts) {
        const { vertices } = body.mesh;
        const place = placement?.get(body.bodyId);
        if (place) matrix.fromArray(place);
        else matrix.identity();
        for (let i = 0; i < vertices.length; i += 3)
          this.bounds.expandByPoint(
            point.fromArray(vertices, i).applyMatrix4(matrix)
          );
      }
  }

  private fit(home: boolean) {
    const ideal = createThumbnailCamera(this.bounds);
    const { target } = this.orbit;
    const from = (home ? ideal : this.camera).position.clone().sub(target);
    if (home && this.reverse) from.set(-from.x, -from.y, from.z);
    this.base = this.standoff = ideal.position.distanceTo(target);
    from.setLength(this.standoff);
    this.camera.position.copy(target).add(from);
    this.camera.lookAt(target);
    this.framed = this.radius;
    this.goal = null;
    this.fill = 1;
    this.applyZoom();
    this.fill = this.slack(this.standoff);
    this.applyZoom();
    this.limitZoom();
  }

  /**
   * How many times larger an assembly could be drawn from `distance`, along
   * the current direction, and still fit wherever its parts go.
   */
  private slack(distance: number) {
    const camera = this.camera.clone();
    const { target } = this.orbit;
    camera.position.sub(target).setLength(distance).add(target);
    camera.lookAt(target);
    const { zoom } = camera;
    let least = Infinity;
    for (const placement of this.placements) {
      if (!placement) return 1;
      camera.zoom = zoom;
      camera.updateProjectionMatrix();
      zoomToAssembly(camera, this.view.bodies, placement);
      least = Math.min(least, camera.zoom / zoom);
    }
    return least;
  }

  private limitZoom() {
    const distance =
      this.goal ?? this.camera.position.distanceTo(this.orbit.target);
    this.orbit.minDistance = Math.min(
      this.radius * 1.1,
      this.orbit.getDistance()
    );
    this.orbit.maxDistance = Math.max(distance * 2.5, this.orbit.getDistance());
  }

  private applyZoom() {
    this.camera.zoom = Math.min(1, this.camera.aspect) * this.fill;
    this.camera.updateProjectionMatrix();
  }

  private readonly stopFollowing = () => {
    this.goal = null;
  };

  private readonly invalidate = () => {
    if (!this.request) this.request = requestAnimationFrame(this.draw);
  };

  private readonly resize = () => {
    const { clientWidth: width, clientHeight: height } = this.canvas;
    if (!width || !height) return;
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.setSize(width, height, false);
    syncFatLineResolution(this.model, width, height);
    this.camera.aspect = width / height;
    this.applyZoom();
    // Resizing clears the canvas; waiting for a frame would show it empty.
    cancelAnimationFrame(this.request);
    this.draw(performance.now());
  };

  private readonly draw = (now: number) => {
    this.request = 0;
    const gap = Math.max(0, now - this.drawnAt);
    const elapsed = Math.min(50, gap);
    this.drawnAt = now;
    if (!this.parts.length) return;
    const { camera, orbit } = this;
    this.slowFrames =
      this.animating && gap > SLOW_FRAME_MS ? this.slowFrames + 1 : 0;
    if (this.slowFrames > 1) {
      this.still = true;
      orbit.enableDamping = false;
    }
    if (this.goal !== null) {
      const offset = camera.position.clone().sub(orbit.target);
      const distance = offset.length();
      const next = this.still
        ? this.goal
        : distance +
          (this.goal - distance) * (1 - Math.exp(-elapsed / FOLLOW_MS));
      const arrived = Math.abs(next - this.goal) < this.goal * 0.002;
      offset.setLength(arrived ? this.goal : next);
      camera.position.copy(orbit.target).add(offset);
      if (arrived) this.goal = null;
      this.invalidate();
    }
    // Reports a change while a drag's momentum lasts, which draws again.
    orbit.update();
    this.animating = this.request !== 0;
    const distance = orbit.getDistance();
    camera.near = Math.max(distance - this.radius * 2, distance / 1000);
    camera.far = distance + this.radius * 4;
    camera.updateProjectionMatrix();
    aimCameraKey(this.key, camera.quaternion);
    this.renderer.render(this.scene, camera);
    this.discardRetired();
    this.onDraw();
  };
}
