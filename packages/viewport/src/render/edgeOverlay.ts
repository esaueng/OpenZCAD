import * as THREE from 'three';
import { preparedBodies } from './preparedBody';
import type { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import type {
  EdgeTopology,
  GeometryBodyRepresentation,
  EdgeTopologyReferenceV5,
  SettingsTangentEdges,
  TopologySelection
} from '@openzcad/shared';
import { SELECTION_SEMANTICS } from './semantics';
import {
  EDGE_HOVER_COLOR,
  EDGE_HOVER_WIDTH,
  EDGE_IDLE_COLOR,
  EDGE_IDLE_OPACITY,
  EDGE_IDLE_WIDTH,
  EDGE_SELECTED_COLOR,
  EDGE_SELECTED_WIDTH,
  EDGE_WIREFRAME_COLOR
} from '../pick/edges';
import { shouldRenderTopologyEdge } from '../scene/objects';
import { easeToward, fadeStepMs, hasSettled } from '../motion';
import { boundaryEdgesOfFaces } from '../selection/boundaryEdgesOfFace';
import { FACETED_JOINT_MAX_ANGLE, tangentEdgeIds } from './tangentEdges';
import { createSilhouetteLines, timedSilhouetteCandidates } from './silhouette';
import {
  markPreviewDeformable,
  markPreviewDerived,
  previewVelocities,
  type PreviewDeformation,
  type PreviewVelocity
} from './previewDeformation';
import type { DisplayMode } from '../types';
import {
  createFatLineSegments,
  drawFatLineOncePerPixel,
  FAT_LINE_SELF_OCCLUSION,
  fatLineDepthBiasForExtent,
  type FatLineResolution,
  type FatLineSelfOcclusion,
  SELF_HIDDEN_LINE_STENCIL,
  setFatLineSelfOcclusion,
  VIEWPORT_RENDER_ORDER
} from './scene';

/** Stable topology identity carried by every segment in an idle edge batch. */
export interface EdgeSegmentOwner {
  bodyId: TopologySelection['bodyId'];
  topologyId: string;
  hash: number;
  reference?: EdgeTopologyReferenceV5;
  /** The kernel's `EdgeTopology.adjacentFaceHashes`, when it published them. */
  adjacentFaceHashes?: readonly number[];
}

interface EdgeEntry {
  order: number;
  /** Disjoint xyz/xyz pairs consumed by LineSegmentsGeometry. */
  positions: number[];
}

interface EdgeBatchUserData {
  edgeBatch?: BodyEdgeOverlay;
}

/** One resting batch's segments, and the edge PickService resolves each to. */
interface IdleBatch {
  positions: number[];
  ownership: EdgeSegmentOwner[];
}

export interface BatchedEdgeTarget {
  batch: BodyEdgeOverlay;
  owner: EdgeSegmentOwner;
}

/** A drag preview's move, as the highlight tiers apply it; see `deformHighlights`. */
interface HighlightDeformation {
  readonly velocityAt: PreviewVelocity;
  delta: number;
  /** Each highlighted edge's velocities, measured the first time it draws. */
  readonly velocities: Map<EdgeEntry, Float32Array>;
}

const EMPTY_SEGMENT = [0, 0, 0, 0, 0, 0] as const;
const FACE_BOUNDARY_SELECTED_COLOR = SELECTION_SEMANTICS.selected.boundary;
const FACE_BOUNDARY_SELECTED_WIDTH = SELECTION_SEMANTICS.selected.boundaryWidth;
const BODY_SELECTED_EDGE_WIDTH = SELECTION_SEMANTICS.selected.bodyEdgeWidth;
const HIDDEN_EDGE_OPACITY = 0.34;
/**
 * A translucent body's own hidden resting edges, relative to their ink: the
 * x-ray hidden-edge strength, so behind its own glass an edge reads the way a
 * hidden highlight does (#2018; see `translucentEdges.ts`).
 */
export const SELF_HIDDEN_EDGE_OPACITY = HIDDEN_EDGE_OPACITY;
const TANGENT_EDGE_OPACITY = SELECTION_SEMANTICS.idle.tangentEdgeOpacity;

/**
 * How resting tangent edges draw in the shaded view (Settings › Viewport).
 * `faint` is the shipped look and the default; thumbnails and any overlay
 * nobody restyles keep it.
 */
export type TangentEdgeStyle = SettingsTangentEdges;
export const DEFAULT_TANGENT_EDGE_STYLE: TangentEdgeStyle = 'faint';
function edgeKey(owner: Pick<EdgeSegmentOwner, 'bodyId' | 'topologyId'>) {
  return `${owner.bodyId}:${owner.topologyId}`;
}

/**
 * Whether a resting edge draws in the quiet tangent ink.
 *
 * Either witness is enough. The kernel's G1 verdict (`EdgeTopology.isSmooth`)
 * catches curved pairs whose sampled normals drift past the mesh threshold
 * in `tangentEdgeIds` — a fillet rolling into a cylinder wall drew as a hard
 * black ring across a smooth surface. The mesh keeps the near-tangent creases
 * the kernel calls sharp: where two r2 fillets meet at a box corner the
 * surfaces cross a few degrees apart, and a full-strength line there drew a
 * corner the shading does not show.
 */
export function drawsAsTangent(
  edge: Pick<EdgeTopology, 'topologyId' | 'isSmooth'>,
  meshTangentIds: ReadonlySet<string>
): boolean {
  return edge.isSmooth === true || meshTangentIds.has(edge.topologyId);
}

/** Converts a connected xyz polyline into disjoint xyz/xyz segment pairs. */
function segmentsFromPolyline(points: readonly number[]): number[] {
  const positions: number[] = [];
  const pointCount = Math.floor(points.length / 3);
  for (let pointIndex = 0; pointIndex + 1 < pointCount; pointIndex += 1) {
    const start = pointIndex * 3;
    const end = start + 3;
    positions.push(
      points[start]!,
      points[start + 1]!,
      points[start + 2]!,
      points[end]!,
      points[end + 1]!,
      points[end + 2]!
    );
  }
  return positions;
}

/**
 * Reallocates an overlay's instance buffer to hold `positions`.
 *
 * Capacity only ever ratchets up — `replacePositions` keeps the in-place path
 * for anything that already fits — so an overlay converges on the largest
 * selection or hover run it has actually been asked to draw, instead of being
 * born at the size of the whole body.
 */
function growPositions(line: LineSegments2, positions: readonly number[]) {
  const grown = new Float32Array(positions.length);
  grown.set(positions);
  // Release the old GPU attributes before replacing them. Three caches the
  // first rendered instance capacity on the geometry; setPositions alone
  // leaves that limit behind and truncates a longer edge to the old count.
  // Disposing invalidates that cache while keeping this geometry reusable.
  line.geometry.dispose();
  line.geometry.setPositions(grown);
  line.computeLineDistances();
}

function replacePositions(line: LineSegments2, positions: readonly number[]) {
  let instanceStart = line.geometry.getAttribute('instanceStart');
  if (!(instanceStart instanceof THREE.InterleavedBufferAttribute)) {
    throw new Error('Edge overlay is missing its instance position buffer.');
  }
  if (positions.length > instanceStart.data.array.length) {
    // Used to throw. The six auxiliary batches were therefore allocated at the
    // body's entire idle edge count so this could never happen — six full-size
    // buffers per body, drawing nothing until the user hovers or selects.
    // Measured on a 20k-edge import: 115 MB across seven equal batches, 98 MB
    // of it idle. Growing here is what lets them start empty.
    growPositions(line, positions);
    instanceStart = line.geometry.getAttribute('instanceStart');
    if (!(instanceStart instanceof THREE.InterleavedBufferAttribute)) {
      throw new Error('Edge overlay lost its instance position buffer.');
    }
  }
  const storage = instanceStart.data.array;
  storage.fill(0);
  storage.set(positions);
  instanceStart.data.needsUpdate = true;
  line.geometry.instanceCount = positions.length / 6;
  line.geometry.computeBoundingBox();
  line.geometry.computeBoundingSphere();
  line.visible = positions.length > 0;
}

/**
 * Makes a batch measure only the segments it draws, not its whole buffer.
 *
 * Three measures a fat line over every slot of its instance buffer, so an
 * empty batch's placeholder segment and a refilled batch's zeroed tail both
 * put the world origin inside the body. Fit and every other framing measure a
 * body with `Box3.expandByObject`, which does not skip hidden children, so a
 * small body away from the origin was framed together with the origin: tiny
 * and off-centre (#2394). The geometry's own measuring is replaced, not its
 * result, because a drag preview remeasures every batch it moves, on each
 * move and on cancel. The live segments are the first `instanceCount`; an
 * empty batch has none and reports empty bounds.
 */
function measureLiveSegments(line: LineSegments2) {
  const geometry = line.geometry;
  const point = new THREE.Vector3();
  const forEachLivePoint = (visit: (point: THREE.Vector3) => void) => {
    const start = geometry.getAttribute('instanceStart');
    if (!(start instanceof THREE.InterleavedBufferAttribute)) return;
    const values = start.data.array;
    const stride = start.data.stride;
    const live = Math.min(geometry.instanceCount, start.count);
    for (let segment = 0; segment < live; segment += 1) {
      // Each instance packs its start and end point: xyz xyz.
      for (let end = 0; end < 2; end += 1) {
        visit(point.fromArray(values, segment * stride + end * 3));
      }
    }
  };
  geometry.computeBoundingBox = () => {
    const box = (geometry.boundingBox ??= new THREE.Box3());
    box.makeEmpty();
    forEachLivePoint((live) => box.expandByPoint(live));
  };
  // As three centres it: on the box, reaching the farthest live point.
  geometry.computeBoundingSphere = () => {
    geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    const sphere = (geometry.boundingSphere ??= new THREE.Sphere());
    if (box.isEmpty()) {
      sphere.makeEmpty();
      return;
    }
    box.getCenter(sphere.center);
    let farthest = 0;
    forEachLivePoint((live) => {
      farthest = Math.max(farthest, sphere.center.distanceToSquared(live));
    });
    sphere.radius = Math.sqrt(farthest);
  };
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
}

/** The largest axis span of every sampled edge point. */
function edgePointExtent(edges: readonly { points: readonly number[] }[]) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const edge of edges) {
    for (let index = 0; index < edge.points.length; index += 1) {
      const axis = index % 3;
      const value = edge.points[index]!;
      if (value < min[axis]!) min[axis] = value;
      if (value > max[axis]!) max[axis] = value;
    }
  }
  return Math.max(0, ...[0, 1, 2].map((axis) => max[axis]! - min[axis]!));
}

function sameKeys(left: ReadonlySet<string>, right: ReadonlySet<string>) {
  return (
    left.size === right.size &&
    [...left].every((candidate) => right.has(candidate))
  );
}

/**
 * One highlight tier: a visible batch, its x-ray twin, and the 0..1 presence
 * of each, which drives its width and opacity.
 *
 * Hover, edge selection, and a selected face's rim are the same tier over
 * different widths. The visible batch is a state change, so it cuts on and
 * off in the frame its keys change; the x-ray twin eases, so a highlight on an
 * edge behind the solid does not flicker through it.
 */
class PresenceTier {
  /** The visible batch: 0 or 1, cut the moment the target changes. */
  private presence = 0;
  /** The x-ray twin, eased toward the same target. */
  private hiddenPresence = 0;
  private target = 0;
  /** Set on a new target; that step is the fade's first (see fadeStepMs). */
  private firstStep = false;
  /** Whether the batch is holding geometry only to finish fading it out. */
  private clearing = false;

  /**
   * @param refreshPositions Repoints the batch at whatever the tier now owns.
   *   Reads `isClearing`, so a tier mid-fade keeps drawing what it is losing.
   * @param onCleared Extra work once the fade-out has finished.
   */
  constructor(
    private readonly visible: LineSegments2,
    private readonly hidden: LineSegments2,
    private readonly activeWidth: number,
    private readonly refreshPositions: () => void,
    private readonly onCleared?: () => void
  ) {}

  get isClearing(): boolean {
    return this.clearing;
  }

  /** True once the batch has something to draw and any presence to draw it at. */
  get drawable(): boolean {
    return this.visible.geometry.instanceCount > 0 && this.presence > 0;
  }

  /**
   * The x-ray twin outlives the visible batch on the way out: it is still
   * fading when the visible line has already cut off.
   */
  get hiddenDrawable(): boolean {
    return this.hidden.geometry.instanceCount > 0 && this.hiddenPresence > 0;
  }

  /**
   * Points the tier at content or cuts it off. The x-ray twin keeps the
   * presence already on screen, so moving between edges reads as one
   * highlight travelling rather than a stutter of fades behind the solid.
   */
  retarget(hasContent: boolean) {
    const target = hasContent ? 1 : 0;
    if (target !== this.target) {
      this.firstStep = true;
    }
    this.target = target;
    this.presence = target;
    this.clearing = !hasContent;
    if (hasContent) {
      this.refreshPositions();
    } else if (this.hiddenPresence === 0) {
      // Nothing left to fade out behind the solid, so let go of it now.
      this.finishClearing();
    }
    this.apply();
  }

  /**
   * Width and opacity both follow presence: fading alone leaves a full-width
   * ghost, and growing alone reads as the line thickening rather than
   * lighting up.
   */
  apply() {
    const widthAt = (presence: number) =>
      EDGE_IDLE_WIDTH + (this.activeWidth - EDGE_IDLE_WIDTH) * presence;
    this.visible.material.opacity = this.presence;
    this.visible.material.linewidth = widthAt(this.presence);
    this.hidden.material.opacity = this.hiddenPresence * HIDDEN_EDGE_OPACITY;
    this.hidden.material.linewidth = widthAt(this.hiddenPresence);
  }

  /** A projection being discarded must leave no x-ray fade behind it. */
  reset() {
    this.presence = 0;
    this.hiddenPresence = 0;
    this.target = 0;
    this.firstStep = false;
    this.finishClearing();
    this.apply();
  }

  /**
   * Advances the x-ray twin one frame, the only part of a tier that moves
   * over time. Returns false once there is nothing left to move.
   */
  step(dtMs: number): boolean {
    if (hasSettled(this.hiddenPresence, this.target)) {
      return false;
    }
    this.hiddenPresence = easeToward(
      this.hiddenPresence,
      this.target,
      fadeStepMs(dtMs, this.firstStep)
    );
    this.firstStep = false;
    if (this.hiddenPresence === 0 && this.clearing) {
      this.finishClearing();
    }
    this.apply();
    return true;
  }

  private finishClearing() {
    this.clearing = false;
    this.refreshPositions();
    this.onCleared?.();
  }
}

/**
 * One body's exact edge display.
 *
 * Resting topology edges share two batches, which caps their resting
 * rendering at two draw calls: `idleEdges` for sharp edges and
 * `idleTangentEdges` for tangent ones (see `tangentEdgeIds`), which the shaded
 * view draws quieter because they lie inside what reads as one smooth surface.
 * Hover, committed edge selection, and selected face boundaries use stable
 * normally hidden batches whose geometry attributes are updated in place;
 * changing selection never touches the body's face geometry or materials.
 */
export class BodyEdgeOverlay extends THREE.Group {
  readonly idleEdges: LineSegments2;
  /**
   * Tangent edges: a fillet's rims. When shaded, fainter than `idleEdges` by
   * default; see `setTangentEdgeStyle`.
   */
  readonly idleTangentEdges: LineSegments2;
  readonly hoverEdges: LineSegments2;
  readonly hoverHiddenEdges: LineSegments2;
  readonly selectedEdges: LineSegments2;
  readonly selectedHiddenEdges: LineSegments2;
  readonly selectedFaceBoundaryEdges: LineSegments2;
  readonly selectedFaceBoundaryHiddenEdges: LineSegments2;
  /** Seam-only fallback so an all-seam body still draws in wireframe. */
  readonly seamEdges: LineSegments2 | null;
  /**
   * The outline of its curved faces, which no B-rep edge draws (see
   * `silhouette.ts`). Styled as a resting sharp edge; never picked.
   */
  readonly silhouetteEdges: LineSegments2 | null;
  /** Raycast segment index in `idleEdges` to exact topology identity. */
  readonly ownershipBySegment: readonly EdgeSegmentOwner[];
  /** The same for `idleTangentEdges`. */
  readonly tangentOwnershipBySegment: readonly EdgeSegmentOwner[];

  private readonly bodyId: TopologySelection['bodyId'];
  private readonly topology: GeometryBodyRepresentation['topology'];
  private readonly entriesByKey = new Map<string, EdgeEntry>();
  private selectedKeys = new Set<string>();
  private hoveredKeys = new Set<string>();
  private selectedFaceBoundaryKeys = new Set<string>();
  /**
   * The three highlight tiers. Each cuts — pointing at, picking, or leaving an
   * edge lands in the frame it happens, like every other hover and selection
   * tint — and only their x-ray twins ease (see PresenceTier).
   */
  private readonly hoverTier: PresenceTier;
  private readonly selectedTier: PresenceTier;
  private readonly faceBoundaryTier: PresenceTier;
  private displayMode: DisplayMode = 'shaded-edges';
  private tangentEdgeStyle: TangentEdgeStyle = DEFAULT_TANGENT_EDGE_STYLE;
  private xrayEnabled = true;
  /** The X-ray display: translucent faces, every edge drawn. */
  private xrayView = false;
  private bodySelected = false;
  /** See `fatLineDepthBiasForExtent`: these lines all lie on the body. */
  private readonly depthBias: number;
  /** The running in-place drag preview's move, or null at rest. */
  private deformation: HighlightDeformation | null = null;
  /**
   * The faint twins of the resting batches, in `restingLines` order, built
   * the first time the body is drawn translucent. They share the batches'
   * geometry and draw only the fragments the body's own faces hide.
   */
  private selfHiddenTwins: LineSegments2[] | null = null;
  /**
   * The resting batches' own geometry, as built. The navigation stand-in
   * swaps a batch's geometry for a frame, and a twin first made inside that
   * frame must not keep the stand-in's.
   */
  private readonly restingGeometries: readonly THREE.BufferGeometry[];

  /**
   * @param body Its `mesh`, when given, is what tells tangent edges from
   *   sharp ones; without it every edge draws sharp.
   */
  constructor(
    body: Pick<GeometryBodyRepresentation, 'bodyId' | 'topology'> &
      Partial<Pick<GeometryBodyRepresentation, 'mesh' | 'source'>>,
    resolution?: FatLineResolution
  ) {
    super();
    this.bodyId = body.bodyId;
    this.topology = body.topology;
    this.name = 'body-edge-overlay';
    this.userData.bodyId = this.bodyId;
    this.depthBias = fatLineDepthBiasForExtent(
      edgePointExtent(body.topology?.edges ?? [])
    );

    // A faceted coil's joints (see FACETED_JOINT_MAX_ANGLE) are measured
    // with its wider angle and drawn like seams: in wireframe only.
    const faceted = facetedSource(body.source);
    const prepared = preparedBodies.get(body as GeometryBodyRepresentation);
    const tangentIds =
      prepared?.tangentIds ??
      (body.mesh && body.topology
        ? tangentEdgeIds(
            body.mesh,
            body.topology,
            faceted ? FACETED_JOINT_MAX_ANGLE : undefined
          )
        : new Set<string>());
    let facetJoints = 0;
    const sharp: IdleBatch = { positions: [], ownership: [] };
    const tangent: IdleBatch = { positions: [], ownership: [] };
    // Seams are construction boundaries, not features, so they stay out of the
    // shaded view. But a sphere and a torus have NOTHING else — every edge they
    // own is a seam — so filtering them out left those bodies drawing nothing
    // at all in wireframe, where the faces are hidden and edges are the only
    // thing left. Kept aside here and shown only when wireframe would
    // otherwise be blank.
    const seamPositions: number[] = [];
    for (const edge of body.topology?.edges ?? []) {
      if (!shouldRenderTopologyEdge(edge)) {
        if (edge.points.length >= 6) {
          seamPositions.push(...segmentsFromPolyline(edge.points));
        }
        continue;
      }
      const owner: EdgeSegmentOwner = {
        bodyId: body.bodyId,
        topologyId: edge.topologyId,
        hash: edge.hash,
        ...(edge.reference ? { reference: edge.reference } : {}),
        ...(edge.adjacentFaceHashes
          ? { adjacentFaceHashes: edge.adjacentFaceHashes }
          : {})
      };
      const positions = segmentsFromPolyline(edge.points);
      if (positions.length === 0) {
        continue;
      }
      if (
        faceted &&
        edge.isSmooth !== true &&
        tangentIds.has(edge.topologyId)
      ) {
        seamPositions.push(...positions);
        facetJoints += 1;
        continue;
      }
      const key = edgeKey(owner);
      this.entriesByKey.set(key, {
        order: this.entriesByKey.get(key)?.order ?? this.entriesByKey.size,
        positions
      });
      const batch = drawsAsTangent(edge, tangentIds) ? tangent : sharp;
      batch.positions.push(...positions);
      const segmentCount = positions.length / 6;
      for (let index = 0; index < segmentCount; index += 1) {
        batch.ownership.push(owner);
      }
    }
    this.ownershipBySegment = sharp.ownership;
    this.tangentOwnershipBySegment = tangent.ownership;

    this.idleEdges = this.createIdleBatch('body-edge', sharp, resolution);
    this.idleTangentEdges = this.createIdleBatch(
      'body-edge-tangent',
      tangent,
      resolution
    );
    // Drawn translucent in the shaded view, where every segment joint would
    // otherwise blend twice and bead the line.
    drawFatLineOncePerPixel(this.idleTangentEdges.material);

    this.hoverEdges = this.createOverlay(
      'body-edge-hover',
      EDGE_HOVER_COLOR,
      EDGE_HOVER_WIDTH,
      VIEWPORT_RENDER_ORDER.HOVER_HIGHLIGHT,
      EMPTY_SEGMENT.length,
      resolution
    );
    this.hoverHiddenEdges = this.createOverlay(
      'body-edge-hover-hidden',
      EDGE_HOVER_COLOR,
      EDGE_HOVER_WIDTH,
      VIEWPORT_RENDER_ORDER.HOVER_HIGHLIGHT - 1,
      EMPTY_SEGMENT.length,
      resolution,
      { depthFunc: THREE.GreaterDepth, opacity: HIDDEN_EDGE_OPACITY }
    );
    this.selectedEdges = this.createOverlay(
      'body-edge-selected',
      EDGE_SELECTED_COLOR,
      EDGE_SELECTED_WIDTH,
      VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY,
      EMPTY_SEGMENT.length,
      resolution
    );
    this.selectedHiddenEdges = this.createOverlay(
      'body-edge-selected-hidden',
      EDGE_SELECTED_COLOR,
      EDGE_SELECTED_WIDTH,
      VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY - 1,
      EMPTY_SEGMENT.length,
      resolution,
      { depthFunc: THREE.GreaterDepth, opacity: HIDDEN_EDGE_OPACITY }
    );
    this.selectedFaceBoundaryEdges = this.createOverlay(
      'body-face-boundary-selected',
      FACE_BOUNDARY_SELECTED_COLOR,
      FACE_BOUNDARY_SELECTED_WIDTH,
      VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY,
      EMPTY_SEGMENT.length,
      resolution
    );
    this.selectedFaceBoundaryHiddenEdges = this.createOverlay(
      'body-face-boundary-selected-hidden',
      FACE_BOUNDARY_SELECTED_COLOR,
      FACE_BOUNDARY_SELECTED_WIDTH,
      VIEWPORT_RENDER_ORDER.SELECTED_GEOMETRY - 1,
      EMPTY_SEGMENT.length,
      resolution,
      { depthFunc: THREE.GreaterDepth, opacity: HIDDEN_EDGE_OPACITY }
    );
    // Only built where it is the difference between a wireframe and an empty
    // patch of grid. It is display-only: not pickable, never selected, and
    // absent from `ownershipBySegment`, so no seam can be mistaken for a
    // feature edge by anything downstream.
    this.seamEdges =
      (this.entriesByKey.size === 0 || facetJoints > 0) &&
      seamPositions.length > 0
        ? createFatLineSegments(seamPositions, {
            color: EDGE_WIREFRAME_COLOR,
            linewidth: EDGE_IDLE_WIDTH,
            opacity: 1,
            resolution,
            depthBias: this.depthBias
          })
        : null;
    if (this.seamEdges) {
      this.seamEdges.name = 'body-edge-seam';
      this.seamEdges.visible = false;
      this.seamEdges.renderOrder = VIEWPORT_RENDER_ORDER.BODY_EDGE;
      this.seamEdges.userData = { bodyId: this.bodyId, edgeOverlay: true };
      this.seamEdges.raycast = () => undefined;
      this.add(this.seamEdges);
    }
    const silhouettes = prepared
      ? prepared.silhouettes
      : body.mesh && body.topology?.faces.length
        ? timedSilhouetteCandidates(body.mesh, body.topology.faces)
        : null;
    this.silhouetteEdges = silhouettes
      ? createSilhouetteLines(silhouettes, {
          color: EDGE_IDLE_COLOR,
          linewidth: EDGE_IDLE_WIDTH,
          opacity: EDGE_IDLE_OPACITY,
          resolution,
          depthBias: this.depthBias
        })
      : null;
    if (this.silhouetteEdges) {
      this.silhouetteEdges.renderOrder = VIEWPORT_RENDER_ORDER.BODY_EDGE;
      this.silhouetteEdges.userData = {
        bodyId: this.bodyId,
        edgeOverlay: true
      };
      this.add(this.silhouetteEdges);
    }
    this.hoverTier = new PresenceTier(
      this.hoverEdges,
      this.hoverHiddenEdges,
      EDGE_HOVER_WIDTH,
      () => this.refreshHoveredPositions()
    );
    this.selectedTier = new PresenceTier(
      this.selectedEdges,
      this.selectedHiddenEdges,
      EDGE_SELECTED_WIDTH,
      () => this.refreshSelectedPositions(),
      // The hover tier excludes selected keys, so an edge losing selection has
      // to be handed back to hover if the pointer is still on it.
      () => this.refreshHoveredPositions()
    );
    this.faceBoundaryTier = new PresenceTier(
      this.selectedFaceBoundaryEdges,
      this.selectedFaceBoundaryHiddenEdges,
      FACE_BOUNDARY_SELECTED_WIDTH,
      () => this.refreshFaceBoundaryPositions()
    );
    this.hoverTier.apply();
    this.selectedTier.apply();
    this.faceBoundaryTier.apply();
    // The highlight batches are refilled from `entriesByKey` whenever their
    // target changes, so a drag preview editing their slots would be undone
    // by the next hover and would rewrite whatever the next target packed
    // there. The preview hands the overlay its move instead.
    for (const line of this.highlightLines()) markPreviewDerived(line);
    markPreviewDeformable(this, {
      beginPreviewDeformation: (velocityAt) => this.deformHighlights(velocityAt)
    });
    this.applyIdleStyle();
    this.restingGeometries = this.restingLines().map((line) => line.geometry);
    this.add(
      this.idleEdges,
      this.idleTangentEdges,
      this.hoverHiddenEdges,
      this.hoverEdges,
      this.selectedHiddenEdges,
      this.selectedEdges,
      this.selectedFaceBoundaryHiddenEdges,
      this.selectedFaceBoundaryEdges
    );
  }

  private createIdleBatch(
    name: string,
    batch: IdleBatch,
    resolution?: FatLineResolution
  ) {
    const line = createFatLineSegments(
      batch.positions.length > 0 ? batch.positions : EMPTY_SEGMENT,
      {
        color: EDGE_IDLE_COLOR,
        linewidth: EDGE_IDLE_WIDTH,
        opacity: EDGE_IDLE_OPACITY,
        resolution,
        depthBias: this.depthBias
      }
    );
    // An empty batch is never shown; its placeholder segment is not live.
    if (batch.positions.length === 0) line.geometry.instanceCount = 0;
    measureLiveSegments(line);
    line.name = name;
    line.renderOrder = VIEWPORT_RENDER_ORDER.BODY_EDGE;
    line.visible = batch.positions.length > 0;
    line.userData = {
      bodyId: this.bodyId,
      // `prioritizeVisibleEdgeHit` deliberately recognizes this as an edge;
      // PickService then resolves the individual segment through the batch.
      topologyKind: 'edge',
      edgeBatch: this,
      ownershipBySegment: batch.ownership
    };
    return line;
  }

  private createOverlay(
    name: string,
    color: THREE.ColorRepresentation,
    linewidth: number,
    renderOrder: number,
    positionCapacity: number,
    resolution?: FatLineResolution,
    options: { depthFunc?: THREE.DepthModes; opacity?: number } = {}
  ) {
    const overlay = createFatLineSegments(new Float32Array(positionCapacity), {
      color,
      linewidth,
      opacity: options.opacity ?? 1,
      resolution,
      depthBias: this.depthBias
    });
    if (options.depthFunc !== undefined) {
      overlay.material.depthFunc = options.depthFunc;
      // The x-ray twin is the translucent one; see drawFatLineOncePerPixel.
      drawFatLineOncePerPixel(overlay.material);
    }
    // The buffer starts with one segment and grows on demand, but an overlay
    // starts empty. Without this the batch reports
    // its whole capacity as live instances, and `refreshVisibility` — which
    // reads `instanceCount` for the hover tiers — draws a body's entire edge
    // set as degenerate zero-length segments until the first hover.
    overlay.geometry.instanceCount = 0;
    measureLiveSegments(overlay);
    overlay.name = name;
    overlay.visible = false;
    overlay.renderOrder = renderOrder;
    overlay.userData = { bodyId: this.bodyId, edgeOverlay: true };
    // The resting batch is authoritative for picking. Otherwise one selected
    // edge would appear twice in pickAll and break select-other depth cycling.
    overlay.raycast = () => undefined;
    return overlay;
  }

  /** The edge a raycast hit on one of the idle batches landed on. */
  ownerAtSegment(
    segmentIndex: number | null | undefined,
    batch: THREE.Object3D = this.idleEdges
  ) {
    const ownership =
      batch === this.idleTangentEdges
        ? this.tangentOwnershipBySegment
        : batch === this.idleEdges
          ? this.ownershipBySegment
          : [];
    return typeof segmentIndex === 'number'
      ? (ownership[segmentIndex] ?? null)
      : null;
  }

  /** Updates all committed edge highlights while keeping the batch objects. */
  setSelected(selections: readonly TopologySelection[]) {
    const nextKeys = new Set(
      selections
        .filter(
          (selection) =>
            selection.kind === 'edge' &&
            selection.topologyId !== undefined &&
            selection.bodyId === this.bodyId
        )
        .map((selection) => edgeKey(selection as EdgeSegmentOwner))
        .filter((key) => this.entriesByKey.has(key))
    );
    if (sameKeys(this.selectedKeys, nextKeys)) {
      return false;
    }
    this.selectedKeys = nextKeys;
    this.selectedTier.retarget(nextKeys.size > 0);
    this.refreshHoveredPositions();
    this.refreshVisibility();
    return true;
  }

  /** Moves the reusable hover batch to an edge and its smooth continuation. */
  setHovered(
    owner: EdgeSegmentOwner | null,
    topologyIds: readonly string[] = []
  ) {
    const nextKeys = new Set<string>();
    if (owner?.bodyId === this.bodyId) {
      for (const topologyId of [owner.topologyId, ...topologyIds]) {
        const key = edgeKey({ bodyId: this.bodyId, topologyId });
        if (this.entriesByKey.has(key)) {
          nextKeys.add(key);
        }
      }
    }
    if (sameKeys(this.hoveredKeys, nextKeys)) {
      return false;
    }
    this.hoveredKeys = nextKeys;
    this.hoverTier.retarget(nextKeys.size > 0);
    this.refreshVisibility();
    return true;
  }

  /** The topology ids the hover overlay is lighting now, owner first. */
  get hoveredTopologyIds(): string[] {
    const prefix = `${this.bodyId}:`;
    return [...this.hoveredKeys].map((key) =>
      key.startsWith(prefix) ? key.slice(prefix.length) : key
    );
  }

  /** Drops hover immediately when its source geometry is restored/replaced. */
  resetHover() {
    this.hoveredKeys.clear();
    this.hoverTier.reset();
    this.refreshVisibility();
  }

  /**
   * Advances the tiers' x-ray twins by one frame. Returns true while one is
   * still moving, so the render loop knows to keep drawing.
   */
  step(dtMs: number): boolean {
    // Every tier steps: `||` would short-circuit and strand the later ones.
    const hoverMoved = this.hoverTier.step(dtMs);
    const selectedMoved = this.selectedTier.step(dtMs);
    const rimMoved = this.faceBoundaryTier.step(dtMs);
    if (!hoverMoved && !selectedMoved && !rimMoved) {
      return false;
    }
    this.refreshVisibility();
    return true;
  }

  /**
   * Highlights only physical edges that bound the selected exact face, or
   * the outline of several faces lit together (a History row's faces).
   */
  setSelectedFaceBoundary(faceHash: number | readonly number[] | null) {
    const hashes =
      faceHash === null
        ? []
        : typeof faceHash === 'number'
          ? [faceHash]
          : faceHash;
    const nextKeys = new Set(
      hashes.length > 0 && this.topology
        ? boundaryEdgesOfFaces(this.topology, hashes)
            .map((edge) =>
              edgeKey({ bodyId: this.bodyId, topologyId: edge.topologyId })
            )
            .filter((key) => this.entriesByKey.has(key))
        : []
    );
    if (sameKeys(this.selectedFaceBoundaryKeys, nextKeys)) {
      return false;
    }
    this.selectedFaceBoundaryKeys = nextKeys;
    this.faceBoundaryTier.retarget(nextKeys.size > 0);
    this.refreshVisibility();
    return true;
  }

  /**
   * Outlines the whole body when it is a selected body — the input to a
   * union, subtract, intersect or move. The idle batches are restyled in
   * place rather than copied into the selected batch, so a 20k-edge import
   * costs nothing more than six material writes.
   */
  setBodySelected(selected: boolean) {
    if (this.bodySelected === selected) {
      return false;
    }
    this.bodySelected = selected;
    this.applyIdleStyle();
    return true;
  }

  /**
   * Draws the batch with no hover or selection styling — every highlight
   * tier hidden, the idle edges in their unselected style — until the
   * returned restore runs. For a still image of the part; the restore puts
   * back exactly what was there, so nothing retargets or eases.
   */
  suspendHighlights(): () => void {
    const tiers = this.highlightLines();
    const visible = tiers.map((line) => line.visible);
    for (const line of tiers) line.visible = false;
    const idle = this.restingLines().map(({ material }) => ({
      material,
      color: material.color.getHex(),
      linewidth: material.linewidth,
      opacity: material.opacity,
      visible: material.visible
    }));
    const bodySelected = this.bodySelected;
    if (bodySelected) {
      this.bodySelected = false;
      this.applyIdleStyle();
      this.bodySelected = true;
    }
    return () => {
      tiers.forEach((line, index) => {
        line.visible = visible[index]!;
      });
      for (const { material, color, linewidth, opacity, visible } of idle) {
        material.color.setHex(color);
        material.linewidth = linewidth;
        material.opacity = opacity;
        material.visible = visible;
      }
    };
  }

  /** Avoid x-ray ambiguity while sketch mode intentionally recedes solids. */
  setXrayEnabled(enabled: boolean) {
    if (this.xrayEnabled === enabled) {
      return false;
    }
    this.xrayEnabled = enabled;
    this.refreshVisibility();
    return true;
  }

  /**
   * X-ray display. The faces turn translucent and stop writing depth, so
   * every edge — the hidden ones included — passes the depth test and draws;
   * they draw in the wireframe ink at full strength, since a faint face no
   * longer gives the idle slate anything to read against. Edges show even
   * in the Shaded mode: seeing the structure is what X-ray is for.
   */
  setXrayView(enabled: boolean) {
    if (this.xrayView === enabled) {
      return false;
    }
    this.xrayView = enabled;
    this.applyIdleStyle();
    this.refreshVisibility();
    return true;
  }

  /** The hover, selected-edge and face-rim batches with their x-ray twins. */
  private highlightLines(): LineSegments2[] {
    return [
      this.hoverEdges,
      this.hoverHiddenEdges,
      this.selectedEdges,
      this.selectedHiddenEdges,
      this.selectedFaceBoundaryEdges,
      this.selectedFaceBoundaryHiddenEdges
    ];
  }

  /**
   * Moves the highlights with an in-place drag preview (see
   * `previewDeformation.ts`). The resting batches are fixed and the preview
   * edits them directly; the highlights are rebuilt from the edges' rest
   * positions on every hover or selection change, so until `restore` each
   * rebuild — and each `apply` — draws them through the same move, and an
   * edge hovered mid-drag lights where its resting line now is.
   */
  private deformHighlights(velocityAt: PreviewVelocity): PreviewDeformation {
    const deformation: HighlightDeformation = {
      velocityAt,
      delta: 0,
      velocities: new Map()
    };
    this.deformation = deformation;
    return {
      // Grows only with the edges actually highlighted during the drag.
      cachedBytes: 0,
      apply: (delta) => {
        if (this.deformation !== deformation || !Number.isFinite(delta)) {
          return;
        }
        deformation.delta = delta;
        this.refreshLiveHighlights();
      },
      restore: () => {
        if (this.deformation !== deformation) return;
        this.deformation = null;
        this.refreshLiveHighlights();
      }
    };
  }

  /**
   * Redraws the tiers that are showing a target. A tier fading out keeps the
   * segments it is losing, so it is left alone.
   */
  private refreshLiveHighlights() {
    if (this.hoveredKeys.size > 0 && !this.hoverTier.isClearing) {
      this.refreshHoveredPositions();
    }
    if (this.selectedKeys.size > 0 && !this.selectedTier.isClearing) {
      this.refreshSelectedPositions();
    }
    if (
      this.selectedFaceBoundaryKeys.size > 0 &&
      !this.faceBoundaryTier.isClearing
    ) {
      this.refreshFaceBoundaryPositions();
    }
    this.refreshVisibility();
  }

  /** An edge's segments where the body is drawn now. */
  private positionsOf(entry: EdgeEntry): readonly number[] {
    const deformation = this.deformation;
    if (!deformation || deformation.delta === 0) return entry.positions;
    let velocity = deformation.velocities.get(entry);
    if (!velocity) {
      velocity = previewVelocities(entry.positions, deformation.velocityAt);
      deformation.velocities.set(entry, velocity);
    }
    const { delta } = deformation;
    return entry.positions.map((value, i) => value + delta * velocity[i]!);
  }

  /** Whether any resting batch draws this frame (the shaded view has none). */
  get restingInkVisible(): boolean {
    for (const line of this.restingLines()) {
      if (line.visible && line.material.visible) return true;
    }
    return false;
  }

  /**
   * Splits the resting ink against this body's own translucent faces for one
   * frame (see `translucentEdges.ts`): fragments the faces hide move to a
   * faint twin, the rest draw as before. `null` puts every batch back.
   * Uniform and style writes only; nothing is rebuilt or recompiled.
   */
  setSelfOcclusion(binding: FatLineSelfOcclusion | null) {
    const lines = this.restingLines();
    if (binding === null) {
      for (const line of lines) {
        setFatLineSelfOcclusion(
          line.material,
          null,
          FAT_LINE_SELF_OCCLUSION.OFF
        );
      }
      for (const twin of this.selfHiddenTwins ?? []) twin.visible = false;
      return;
    }
    const twins = this.ensureSelfHiddenTwins();
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index]!;
      const twin = twins[index]!;
      const source = line.material;
      const drawn = line.visible && source.visible;
      setFatLineSelfOcclusion(
        source,
        drawn ? binding : null,
        FAT_LINE_SELF_OCCLUSION.UNHIDDEN
      );
      twin.visible = drawn;
      if (!drawn) continue;
      // Restyled each frame it draws, so it follows every idle style change
      // (display mode, tangent style, a selected body's outline) for free.
      const material = twin.material;
      material.color.copy(source.color);
      material.linewidth = source.linewidth;
      material.opacity = source.opacity * SELF_HIDDEN_EDGE_OPACITY;
      material.resolution.copy(source.resolution);
      material.clippingPlanes = source.clippingPlanes;
      setFatLineSelfOcclusion(
        material,
        binding,
        FAT_LINE_SELF_OCCLUSION.HIDDEN
      );
    }
  }

  private ensureSelfHiddenTwins(): LineSegments2[] {
    if (this.selfHiddenTwins) return this.selfHiddenTwins;
    this.selfHiddenTwins = this.restingLines().map((line, index) => {
      const twin = createFatLineSegments(EMPTY_SEGMENT, {
        color: line.material.color,
        linewidth: line.material.linewidth,
        opacity: line.material.opacity * SELF_HIDDEN_EDGE_OPACITY,
        depthBias: this.depthBias
      });
      // Its own one-segment geometry is dropped for the batch's: the twin
      // draws the same segments, including a silhouette's per-view repack.
      twin.geometry.dispose();
      twin.geometry = this.restingGeometries[index] as typeof line.geometry;
      // Translucent, so each pixel blends once (see drawFatLineOncePerPixel),
      // on a bit of its own so it never drops a highlight's x-ray twin.
      drawFatLineOncePerPixel(twin.material, SELF_HIDDEN_LINE_STENCIL);
      twin.name = `${line.name}-self-hidden`;
      twin.renderOrder = line.renderOrder;
      twin.visible = false;
      twin.userData = { bodyId: this.bodyId, edgeOverlay: true };
      // The batch it shadows is what picking resolves.
      twin.raycast = () => undefined;
      this.add(twin);
      return twin;
    });
    return this.selfHiddenTwins;
  }

  private restingLinesCache: readonly LineSegments2[] | null = null;

  /** The batches drawn at rest: sharp, tangent and outline. */
  private restingLines(): readonly LineSegments2[] {
    return (this.restingLinesCache ??= [
      this.idleEdges,
      this.idleTangentEdges,
      ...(this.silhouetteEdges ? [this.silhouetteEdges] : [])
    ]);
  }

  /**
   * How resting tangent edges draw in the shaded view: the sharp ink
   * (`show`), the quiet tangent ink (`faint`), or not at all (`hide`).
   * Restyles the tangent batch in place; nothing is rebuilt.
   */
  setTangentEdgeStyle(style: TangentEdgeStyle) {
    if (this.tangentEdgeStyle === style) {
      return false;
    }
    this.tangentEdgeStyle = style;
    this.applyIdleStyle();
    return true;
  }

  /** Applies CAD display mode without rebuilding any edge batch. */
  setDisplayMode(mode: DisplayMode) {
    this.displayMode = mode;
    for (const line of [
      ...this.restingLines(),
      this.hoverEdges,
      this.hoverHiddenEdges,
      this.selectedEdges,
      this.selectedHiddenEdges,
      this.selectedFaceBoundaryEdges,
      this.selectedFaceBoundaryHiddenEdges
    ]) {
      line.userData.displayMode = mode;
    }
    this.applyIdleStyle();
    this.refreshVisibility();
  }

  /**
   * A tangent edge differs from a sharp one only at rest in the shaded view,
   * and there it follows `tangentEdgeStyle`. Wireframe and X-ray have no
   * shading to carry the smooth surface, so there the edges are all of the
   * structure and draw in one ink; a selected body outlines every edge alike.
   *
   * `hide` turns off the tangent batch's *material*, not the line: the
   * renderer skips it, but the line stays visible to PickService, which
   * walks `Object3D.visible` only. A hidden rim is therefore still hovered
   * and selected — in the hover and selection batches, which draw it.
   */
  private applyIdleStyle() {
    const inked = this.displayMode === 'wireframe' || this.xrayView;
    for (const line of this.restingLines()) {
      const material = line.material;
      material.visible = true;
      if (this.bodySelected) {
        material.color.setHex(EDGE_SELECTED_COLOR);
        material.linewidth = BODY_SELECTED_EDGE_WIDTH;
        material.opacity = 1;
        continue;
      }
      material.color.setHex(inked ? EDGE_WIREFRAME_COLOR : EDGE_IDLE_COLOR);
      material.linewidth = EDGE_IDLE_WIDTH;
      if (inked || line !== this.idleTangentEdges) {
        material.opacity = inked ? 1 : EDGE_IDLE_OPACITY;
        continue;
      }
      material.opacity =
        this.tangentEdgeStyle === 'show'
          ? EDGE_IDLE_OPACITY
          : TANGENT_EDGE_OPACITY;
      material.visible = this.tangentEdgeStyle !== 'hide';
    }
  }

  /** Keeps all three stable fat-line materials correct after a resize. */
  setResolution(resolution: FatLineResolution) {
    for (const line of [
      ...this.restingLines(),
      this.hoverEdges,
      this.hoverHiddenEdges,
      this.selectedEdges,
      this.selectedHiddenEdges,
      this.selectedFaceBoundaryEdges,
      this.selectedFaceBoundaryHiddenEdges,
      ...(this.seamEdges ? [this.seamEdges] : []),
      ...(this.selfHiddenTwins ?? [])
    ]) {
      line.material.resolution.set(
        Math.max(resolution.width, 1),
        Math.max(resolution.height, 1)
      );
    }
  }

  /** Look up just the highlighted edges, packing them in topology order. */
  private highlightPositions(
    keys: ReadonlySet<string>,
    exclude?: ReadonlySet<string>
  ) {
    const entries: EdgeEntry[] = [];
    for (const key of keys) {
      if (!exclude?.has(key)) entries.push(this.entriesByKey.get(key)!);
    }
    if (entries.length === 1) return this.positionsOf(entries[0]!);
    entries.sort((a, b) => a.order - b.order);
    return entries.flatMap((entry) => this.positionsOf(entry));
  }

  private refreshHoveredPositions() {
    const positions = this.hoverTier.isClearing
      ? []
      : this.highlightPositions(this.hoveredKeys, this.selectedKeys);
    replacePositions(this.hoverEdges, positions);
    replacePositions(this.hoverHiddenEdges, positions);
  }

  private refreshSelectedPositions() {
    const positions = this.selectedTier.isClearing
      ? []
      : this.highlightPositions(this.selectedKeys);
    replacePositions(this.selectedEdges, positions);
    replacePositions(this.selectedHiddenEdges, positions);
  }

  private refreshFaceBoundaryPositions() {
    const positions = this.faceBoundaryTier.isClearing
      ? []
      : this.highlightPositions(this.selectedFaceBoundaryKeys);
    replacePositions(this.selectedFaceBoundaryEdges, positions);
    replacePositions(this.selectedFaceBoundaryHiddenEdges, positions);
  }

  private refreshVisibility() {
    const showEdges = this.displayMode !== 'shaded' || this.xrayView;
    // Wireframe only: with the faces shown, a seam reads as a line drawn
    // across a surface for no reason.
    if (this.seamEdges) {
      this.seamEdges.visible = this.displayMode === 'wireframe';
    }
    this.idleEdges.visible = showEdges && this.ownershipBySegment.length > 0;
    this.idleTangentEdges.visible =
      showEdges && this.tangentOwnershipBySegment.length > 0;
    if (this.silhouetteEdges) this.silhouetteEdges.visible = showEdges;
    // Both are gated on presence rather than key count, so a tier's x-ray
    // twin survives its own fade-out, which runs after the keys are gone.
    this.selectedEdges.visible = showEdges && this.selectedTier.drawable;
    this.selectedHiddenEdges.visible =
      this.xrayEnabled && showEdges && this.selectedTier.hiddenDrawable;
    this.hoverEdges.visible = showEdges && this.hoverTier.drawable;
    this.hoverHiddenEdges.visible =
      this.xrayEnabled && showEdges && this.hoverTier.hiddenDrawable;
    // Deliberately not gated on `showEdges`: a selected face keeps its rim even
    // in the shaded view, where it is the only thing marking the selection.
    this.selectedFaceBoundaryEdges.visible = this.faceBoundaryTier.drawable;
    this.selectedFaceBoundaryHiddenEdges.visible =
      this.xrayEnabled && this.faceBoundaryTier.hiddenDrawable;
  }
}

/** Whether a body's source builds curved surfaces from flat facets. */
export function facetedSource(source: string | undefined): boolean {
  return source === 'helical-sweep';
}

export function createBodyEdgeOverlay(
  body: ConstructorParameters<typeof BodyEdgeOverlay>[0],
  resolution?: FatLineResolution
) {
  return new BodyEdgeOverlay(body, resolution);
}

/** Resolves a LineSegments2 raycast hit back to its owning exact edge. */
export function batchedEdgeTarget(
  object: THREE.Object3D,
  segmentIndex: number | null | undefined
): BatchedEdgeTarget | null {
  const batch = (object.userData as EdgeBatchUserData).edgeBatch;
  const owner = batch?.ownerAtSegment(segmentIndex, object);
  return batch && owner ? { batch, owner } : null;
}

export function isSameBatchedEdge(
  left: BatchedEdgeTarget,
  right: BatchedEdgeTarget
) {
  return (
    left.batch === right.batch &&
    left.owner.bodyId === right.owner.bodyId &&
    left.owner.topologyId === right.owner.topologyId
  );
}
