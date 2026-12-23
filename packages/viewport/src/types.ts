/**
 * Viewport-wide value types.
 *
 * These describe what the viewport renders and reports, never what the
 * document holds. The package projects and picks; the app turns the intents
 * below into commands.
 */

import type {
  BoundaryProvenance,
  SketchId,
  SketchPlaneRef
} from '@openzcad/shared';
import type { ViewportCameraState } from './camera/CameraController';
import type { SnapKind, SnapSource } from './snap/SnapEngine';

export type DisplayMode = 'shaded-edges' | 'shaded' | 'wireframe';

export type StandardView =
  'iso' | 'front' | 'back' | 'top' | 'bottom' | 'right' | 'left';

/** A cube-corner diagonal: which side of each world axis the camera sits on. */
export type CubeCorner = readonly [1 | -1, 1 | -1, 1 | -1];

/**
 * What a view request can aim the camera at: a named standard view, or one of
 * the view cube's bevelled corner facets — the eight diagonal isometric
 * directions, which are legion enough that naming each would bloat
 * `StandardView` without any of them being a view the rest of the interface
 * needs to refer to.
 */
export type ViewTarget = StandardView | { corner: CubeCorner };

/**
 * What a view request can ask the camera for: a standard direction, or a
 * saved pose to glide to and then hold exactly, orthographic zoom included.
 */
export type ViewRequestTarget =
  | ViewTarget
  | {
      pose: ViewportCameraState;
      projection: ProjectionMode;
      /**
       * Lands on the pose at once, cancelling any glide, instead of gliding
       * to it. For a pose that is the same view as the one on screen in
       * other numbers (I03: the model was rescaled under the camera), where
       * every frame of a glide would show, report and persist a pose that
       * belongs to neither unit.
       */
      instant?: boolean;
    };

export type ProjectionMode = 'perspective' | 'orthographic';

/**
 * What the pointer is allowed to select.
 *
 * A filter is how you reach an edge on a crowded model without fighting the
 * face in front of it. `any` is the default and picks whatever is nearest;
 * every other value narrows to one kind, so anything else under the pointer
 * is passed straight through rather than competing for the click.
 */
export type SelectionFilter = 'any' | 'body' | 'face' | 'edge' | 'sketch';

export const SELECTION_FILTERS: SelectionFilter[] = [
  'any',
  'body',
  'face',
  'edge',
  'sketch'
];

export const SELECTION_FILTER_LABELS: Record<SelectionFilter, string> = {
  any: 'Any',
  body: 'Body',
  face: 'Face',
  edge: 'Edge',
  sketch: 'Sketch'
};

/**
 * Screen-space projections of the world axes, for the orientation widget.
 * `x`/`y` are screen direction (y already flipped for SVG); `z` is view-space
 * depth toward the camera, which the view cube needs to cull its back faces.
 */
export interface AxisProjection {
  x: { x: number; y: number; z: number };
  y: { x: number; y: number; z: number };
  z: { x: number; y: number; z: number };
}

/** Canonical cutting planes the section view can cycle through. */
export type SectionPlaneId = 'XY' | 'XZ' | 'YZ';

/** A point or direction a section setting stores, as `[x, y, z]`. */
export type SectionVector3 = readonly [number, number, number];

/**
 * What a section plane was taken from. `axis` is a canonical plane through
 * the world origin; `reference` a picked face (a schema-v5 face or a frame),
 * a datum or an offset canonical plane, by the same ref a sketch plane uses;
 * `sketch` the plane a sketch draws on, found through its `planeRef`. The
 * label names the cut in the chip and menus, as the pick showed it.
 */
export type SectionPlaneSource =
  | { kind: 'axis'; plane: SectionPlaneId }
  | { kind: 'reference'; ref: SketchPlaneRef; label: string }
  | { kind: 'sketch'; sketchId: SketchId; label: string };

/**
 * The plane a non-axis source last resolved to, in project units: the cut
 * sits at `origin + offset * normal` with the normal made unit length. Kept
 * so the cut stays where it was when its source can no longer be resolved.
 */
export interface SectionPlaneBasis {
  origin: SectionVector3;
  normal: SectionVector3;
}

/**
 * Display-only cutaway: geometry on the positive side of the chosen plane
 * (above `offset` along its normal) is clipped from rendering. Never a
 * document mutation — the model is untouched, only its rasterization.
 */
export interface SectionViewSettings {
  /**
   * The canonical plane cut on. For a cut on a `source` other than an axis,
   * the axis nearest its normal, so a client that reads only `plane` still
   * shows a cut.
   */
  plane: SectionPlaneId;
  /** Where the plane came from; absent is the `plane` axis. */
  source?: SectionPlaneSource;
  /**
   * The last resolved plane of a non-axis `source`, in project units. The
   * cut is placed on it; absent or degenerate falls back to the `plane` axis.
   */
  basis?: SectionPlaneBasis;
  /** Unreversed face normal last used to orient a followed datum. */
  datumFaceNormal?: SectionVector3;
  /** Plane position along its normal, in model units. */
  offset: number;
  /** Keep the positive side instead; absent preserves the original direction. */
  flipped?: boolean;
}

/**
 * How a rotate drag turns the view: `free` tumbles over the top and bottom
 * views without limit, `turntable` keeps world Z up and stops at them.
 */
export type OrbitMode = 'free' | 'turntable';

export interface ViewerSettings {
  showGrid: boolean;
  displayMode: DisplayMode;
  /**
   * X-ray over the display mode: faces translucent, every edge drawn, and
   * picks go through faces. Absent (older saved views) means off.
   */
  xray?: boolean;
  /** Runtime-only cutaway state; absent means no section is active. */
  sectionView?: SectionViewSettings;
  /** Runtime-only accessibility preference; omitted by older saved views. */
  reducedMotion?: boolean;
  /** Runtime-only navigation preference; omitted by older saved views. */
  zoomToCursor?: boolean;
  /** Runtime-only navigation preference; omitted by older saved views. */
  middleDrag?: 'pan' | 'orbit' | 'zoom';
  /** Runtime-only navigation preference; omitted by older saved views. */
  orbitMode?: OrbitMode;
  /** Runtime-only navigation preference; omitted by older saved views. */
  pointerNavigation?: 'auto' | 'mouse' | 'trackpad';
}

/**
 * Where a selection click landed: the world-space hit point and, for faces,
 * the outward normal. Selection-first editing anchors its drag handle here so
 * the affordance appears under the cursor rather than at the face center.
 */
export interface PickDetail {
  point: { x: number; y: number; z: number };
  normal?: { x: number; y: number; z: number };
  /**
   * The measure snap `point` was locked onto, when one was. Its `source`
   * names the edge point the glyph named, so the pick records that point
   * rather than whatever the bare selection would derive.
   */
  snap?: PickSnap;
  /**
   * The pointer that picked (`'mouse'`, `'touch'`, `'pen'`), when the pick
   * came from one: while a fillet holds edges, a pick on another edge adds
   * it without Shift.
   */
  pointerType?: string;
  /**
   * The pick stepped the depth cycle past the nearest candidate (a repeat
   * click at the same spot: "select other"), so it replaces rather than
   * adds.
   */
  selectsOther?: boolean;
}

/** A snap a pick was locked onto: the kind its glyph named, and its source. */
export interface PickSnap {
  kind: SnapKind;
  source?: SnapSource;
}

/** Pick payload attached to region meshes via userData. */
export interface RegionPickData {
  sketchId: string;
  profileId: string;
  regionFingerprint: number;
  samplePoint: { x: number; y: number };
  centroid: { x: number; y: number };
  boundingBox: {
    min: { x: number; y: number };
    max: { x: number; y: number };
  };
  sourceEntityIds: string[];
  sourceBoundaryLoops?: BoundaryProvenance;
  area: number;
}

/** Sketch profile polyline, already lifted onto its 3D plane. */
export interface SketchOverlay {
  sketchId: string;
  name: string;
  selected: boolean;
  /** Original local coordinates are used to triangulate the selectable region. */
  profile: { x: number; y: number }[];
  normal: { x: number; y: number; z: number };
  points: { x: number; y: number; z: number }[];
}
