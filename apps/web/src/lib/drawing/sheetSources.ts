import {
  type DrawingViewFrame,
  createDrawingSheetId,
  createDrawingViewId,
  DRAWING_SCALE_PRESETS,
  MAX_DRAWING_SCALE_TERM,
  drawingPaperPerModelUnit,
  type BodyId,
  type DerivedBodyRepresentation,
  type DrawingPaperSize,
  type DrawingProjectionAngle,
  type DrawingScale,
  type DrawingSheet,
  type DrawingView,
  type DrawingViewOrientation,
  type EdgeCurve,
  type EdgeTopology,
  type GeometryBodyRepresentation,
  type UnitSystem
} from '@openzcad/shared';
import { explodedPlacementKey } from '@openzcad/document-core';
import type { ProjectionBodyInput } from './projectView';
import { projectedExtent, sheetViewArea, type ViewExtent } from './sheetPage';

type SourceBody = DerivedBodyRepresentation | GeometryBodyRepresentation;
type SourceBodies = Readonly<Record<string, SourceBody | undefined>>;

/**
 * What keeps exploded views (AS03) from drawing the assembly: the bodies
 * that stand for several shared-source parts, by the names of those parts
 * (`sharedAssemblySourceNames`), and a loop that does not close at the
 * stored joint values (`assemblyExplodedOpenLoop`, AS09 #2893), with the
 * bodies an exploded view would place.
 */
export interface ExplodedViewRefusals {
  shared: ReadonlyMap<BodyId, readonly string[]>;
  openLoop: { message: string; bodyIds: ReadonlySet<BodyId> } | null;
}

export const NO_EXPLODED_VIEW_REFUSALS: ExplodedViewRefusals = {
  shared: new Map(),
  openLoop: null
};

/**
 * Why `view`, drawn exploded, is refused, or null: it draws a body several
 * shared-source parts stand for, or (#2893) any part while a loop does not
 * close, which its tree-solved poses would draw open.
 */
export function explodedViewRefusal(
  view: Pick<DrawingView, 'bodyIds'>,
  refusals: ExplodedViewRefusals
): string | null {
  const names = view.bodyIds.flatMap((id) => refusals.shared.get(id) ?? []);
  if (names.length > 0)
    return `Exploded views cannot show shared-source assembly instances: ${names.join(', ')}.`;
  const open = refusals.openLoop;
  return open && view.bodyIds.some((id) => open.bodyIds.has(id))
    ? open.message
    : null;
}

/** Every body any view of the sheet draws, in first-use order. */
export function sheetBodyIds(sheet: Pick<DrawingSheet, 'views'>): BodyId[] {
  return [...new Set(sheet.views.flatMap((view) => view.bodyIds))];
}

/** The projection input for one body, or null when it has no geometry. */
export function projectionBodyInput(
  body: SourceBody
): ProjectionBodyInput | null {
  if (body.mesh.indices.length === 0) return null;
  const edges = (body.topology?.edges ?? []).filter(
    (edge) => edge.displayRole !== 'seam' && edge.points.length >= 6
  );
  return {
    vertices: body.mesh.vertices,
    indices: body.mesh.indices,
    faces: body.topology?.faces.map((face) => ({
      triangleStart: face.triangleStart,
      triangleCount: face.triangleCount
    })),
    edges: edges.map((edge) => edge.points),
    edgeCurves: edges.map((edge) => edge.curve ?? null)
  };
}

/** Applies a column-major 4×4 rigid matrix to flat xyz triples. */
function placedPoints(
  points: ArrayLike<number>,
  m: readonly number[]
): Float64Array {
  const out = new Float64Array(points.length - (points.length % 3));
  for (let i = 0; i + 2 < points.length; i += 3) {
    const x = points[i]!;
    const y = points[i + 1]!;
    const z = points[i + 2]!;
    out[i] = m[0]! * x + m[4]! * y + m[8]! * z + m[12]!;
    out[i + 1] = m[1]! * x + m[5]! * y + m[9]! * z + m[13]!;
    out[i + 2] = m[2]! * x + m[6]! * y + m[10]! * z + m[14]!;
  }
  return out;
}

/** An edge's curve moved rigidly by a column-major 4×4 matrix (#2439). */
function placedCurve(
  curve: EdgeCurve | null | undefined,
  m: readonly number[]
): EdgeCurve | null {
  if (!curve) return null;
  if (!curve.circle) return curve;
  const { center: c, axis: n, radius } = curve.circle;
  return {
    ...curve,
    circle: {
      center: {
        x: m[0]! * c.x + m[4]! * c.y + m[8]! * c.z + m[12]!,
        y: m[1]! * c.x + m[5]! * c.y + m[9]! * c.z + m[13]!,
        z: m[2]! * c.x + m[6]! * c.y + m[10]! * c.z + m[14]!
      },
      axis: {
        x: m[0]! * n.x + m[4]! * n.y + m[8]! * n.z,
        y: m[1]! * n.x + m[5]! * n.y + m[9]! * n.z,
        z: m[2]! * n.x + m[6]! * n.y + m[10]! * n.z
      },
      radius
    }
  };
}

/**
 * AS03 (v114): one body's projection input placed where an exploded view
 * draws it (`assemblyExplodedMatrices`): its mesh, edge polylines and edge
 * curves moved rigidly; face ranges are unchanged.
 */
export function placedProjectionInput(
  input: ProjectionBodyInput,
  matrix: readonly number[]
): ProjectionBodyInput {
  return {
    ...input,
    vertices: placedPoints(input.vertices, matrix),
    edges: input.edges.map((edge) => placedPoints(edge, matrix)),
    ...(input.edgeCurves
      ? {
          edgeCurves: input.edgeCurves.map((curve) =>
            placedCurve(curve, matrix)
          )
        }
      : {})
  };
}

/**
 * AS03 (v114): a body as an exploded view draws it, for the notes and
 * balloons placed on that view: its mesh, box and edge polylines moved
 * rigidly. Exact curve and surface records, which hold model coordinates,
 * are left out: an exploded view carries no dimension that would read them.
 */
export function placedSourceBody<T extends SourceBody>(
  body: T,
  matrix: readonly number[]
): T {
  const vertices = Float32Array.from(placedPoints(body.mesh.vertices, matrix));
  const min = { x: Infinity, y: Infinity, z: Infinity };
  const max = { x: -Infinity, y: -Infinity, z: -Infinity };
  for (let i = 0; i + 2 < vertices.length; i += 3) {
    min.x = Math.min(min.x, vertices[i]!);
    min.y = Math.min(min.y, vertices[i + 1]!);
    min.z = Math.min(min.z, vertices[i + 2]!);
    max.x = Math.max(max.x, vertices[i]!);
    max.y = Math.max(max.y, vertices[i + 1]!);
    max.z = Math.max(max.z, vertices[i + 2]!);
  }
  const { solidBounds: _bounds, ...rest } = body;
  return {
    ...rest,
    mesh: { ...body.mesh, vertices },
    bbox: vertices.length >= 3 ? { min, max } : body.bbox,
    topology: body.topology && {
      faces: body.topology.faces.map(
        ({ geometry: _geometry, ...face }) => face
      ),
      edges: body.topology.edges.map(({ curve: _curve, ...edge }) => ({
        ...edge,
        points: Array.from(placedPoints(edge.points, matrix))
      }))
    }
  } as T;
}

/** One body behind a section plane, from the geometry worker (D03). */
export interface SectionBodyInput extends ProjectionBodyInput {
  /** The cut body's edges, for dimensions on the section. */
  edgeTopology: EdgeTopology[];
  /** Why the kernel could not cut it exactly; it is then cut from its mesh. */
  approximate?: string;
  /** #2900: the kernel measured the cut taking material from it. */
  crossed?: true;
}

/** What a section view cuts: the same plane draws the same section. */
export function sectionPlaneKey(
  view: Pick<DrawingView, 'orientation' | 'section'>
): string | null {
  if (!view.section) return null;
  // D03 (v91): a free section's plane is named by its normal.
  const frame = view.section.frame;
  // v93: a stepped section's cut includes its steps, and its source: the
  // steps run along an axis the source's orientation sets.
  const steps = view.section.steps?.length
    ? `+${view.section.sourceViewId}:${view.section.steps.map((step) => `${step.at}@${step.depth}`).join(',')}`
    : '';
  return frame
    ? `${frame.direction.x},${frame.direction.y},${frame.direction.z}@${view.section.depth}`
    : `${view.orientation}@${view.section.depth}${steps}`;
}

/** The projection input key of one body cut by a section view's plane. */
export function sectionInputKey(
  view: Pick<DrawingView, 'orientation' | 'section'>,
  bodyId: string
): string {
  return `${bodyId}|section:${sectionPlaneKey(view)}`;
}

/** Two 32-bit FNV-style lanes over the text, as 16 hex digits. */
function hashString(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ code, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x5bd1e995);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * A fingerprint of the model a sheet draws: each source body's persistent
 * face and edge hashes (ADR-011 witnesses, which change with the geometry
 * and are stable across replay — display meshes are not) and its extent.
 * Null while any body is missing or its topology is still pending, so a
 * sheet is never fenced to a half-built model.
 */
export function drawingSourceFingerprint(
  bodies: SourceBodies,
  bodyIds: readonly BodyId[]
): string | null {
  const parts: string[] = [];
  for (const bodyId of [...bodyIds].sort()) {
    const body = bodies[bodyId];
    // A draft display's box is refined a moment later: a fingerprint is
    // stored with the sheet, so it waits for the refined one.
    if (!body?.topology || body.displayQuality === 'draft') return null;
    const faces = body.topology.faces
      .map((face) => face.hash)
      .sort((a, b) => a - b);
    const edges = body.topology.edges
      .filter((edge) => edge.displayRole !== 'seam')
      .map((edge) => edge.hash)
      .sort((a, b) => a - b);
    const box = [
      body.bbox.min.x,
      body.bbox.min.y,
      body.bbox.min.z,
      body.bbox.max.x,
      body.bbox.max.y,
      body.bbox.max.z
    ].map((value) => Math.round(value * 1e4));
    parts.push(
      `${bodyId}|${faces.join(',')}|${edges.join(',')}|${box.join(',')}`
    );
  }
  return `v1:${hashString(parts.join(';'))}`;
}

/**
 * AS03 (v114): a sheet's model fence with its exploded views' placements
 * (`assemblyExplodedMatrices`) appended, or `base` when no view of it is
 * exploded, so every other sheet keeps the fence it was made with.
 */
export function explodedSheetFingerprint(
  base: string,
  sheet: Pick<DrawingSheet, 'views'>,
  matrices: ReadonlyMap<BodyId, readonly number[]>
): string {
  const ids = sheet.views
    .filter((view) => view.exploded)
    .flatMap((view) => view.bodyIds);
  return ids.length === 0
    ? base
    : `${base}|x:${hashString(explodedPlacementKey(matrices, ids))}`;
}

/**
 * #2435: marks what a sheet whose every view is pinned to a row draws of the
 * active build, for a view pinned to the active row. It names the drawing
 * (its projections, tessellations and kept drawings), not what the sheet is
 * fenced to: whichever row is active, such a sheet is current while the rows
 * it draws build as they did, so it is never saved or compared.
 */
export const ACTIVE_DRAW_FENCE = '|a:';

/** A sheet fingerprint without its active-build part (`ACTIVE_DRAW_FENCE`). */
export function withoutActiveDraw(fingerprint: string): string {
  const at = fingerprint.indexOf(ACTIVE_DRAW_FENCE);
  return at < 0 ? fingerprint : fingerprint.slice(0, at);
}

/**
 * A sheet's saved fence in its parts: the model fingerprint, then its
 * exploded views' placements (`|x:`, AS03), the content of the rows its
 * views name (`|r:`, F06) and what its views draw from pinned parts' own
 * rows (`|p:`, #2840), each empty when the sheet was saved without it. A
 * fence saved before a part was added still parses, with no `|p:`. What a
 * fingerprint names of the active build (`|a:`, #2435) is not part of it.
 */
export function sheetFenceParts(fenced: string): {
  base: string;
  exploded: string;
  rows: string;
  parts: string;
} {
  const fingerprint = withoutActiveDraw(fenced);
  const partsAt = fingerprint.indexOf('|p:');
  const rest = partsAt < 0 ? fingerprint : fingerprint.slice(0, partsAt);
  const rowsAt = rest.indexOf('|r:');
  const head = rowsAt < 0 ? rest : rest.slice(0, rowsAt);
  const explodedAt = head.indexOf('|x:');
  return {
    base: explodedAt < 0 ? head : head.slice(0, explodedAt),
    exploded: explodedAt < 0 ? '' : head.slice(explodedAt + 3),
    rows: rowsAt < 0 ? '' : rest.slice(rowsAt + 3),
    parts: partsAt < 0 ? '' : fingerprint.slice(partsAt + 3)
  };
}

/**
 * The fence a sheet was saved with, as its views now read it. Where parts
 * are placed matters only while a view draws them exploded, and a row's
 * content only while a view names a row: a sheet whose last such view went
 * is as current as its model. What its views drew from pinned parts' own
 * rows (#2840) always counts: a view that no longer draws a part from its
 * row draws it otherwise, so the sheet is out of date until an Update.
 */
export function storedSheetFence(
  sheet: Pick<DrawingSheet, 'views' | 'source'>,
  namesRow: boolean
): string {
  const { base, exploded, rows, parts } = sheetFenceParts(
    sheet.source.fingerprint
  );
  return (
    base +
    (exploded && sheet.views.some((view) => view.exploded)
      ? `|x:${exploded}`
      : '') +
    (rows && namesRow ? `|r:${rows}` : '') +
    (parts ? `|p:${parts}` : '')
  );
}

/** Projected extent of the bodies' display meshes in one orientation. */
export function estimateViewExtent(
  bodies: SourceBodies,
  bodyIds: readonly BodyId[],
  orientation: DrawingViewOrientation,
  /** D03 (v81): an auxiliary view's own frame. */
  frame?: DrawingViewFrame
): ViewExtent | null {
  // A draft display mesh is not the model's settled shape; lay out from the
  // refined one.
  if (bodyIds.some((id) => bodies[id]?.displayQuality === 'draft')) return null;
  const meshes = bodyIds
    .map((id) => bodies[id]?.mesh.vertices)
    .filter((vertices): vertices is Float32Array => vertices !== undefined);
  return projectedExtent(orientation, meshes, frame);
}

export function defaultDrawingPaper(units: UnitSystem): {
  size: DrawingPaperSize;
  projectionAngle: DrawingProjectionAngle;
} {
  return units === 'inch'
    ? { size: 'ANSI-B', projectionAngle: 'third' }
    : { size: 'A3', projectionAngle: 'first' };
}

const VIEW_GAP_MM = 15;

/**
 * Where a four-view starter places its views: front base, top and side
 * projected from it on the projection angle's sides, isometric in the free
 * corner. Third angle puts the top above and the right view to the right;
 * first angle puts the top below and the left view to the right.
 */
function starterOrientations(angle: DrawingProjectionAngle): {
  side: DrawingViewOrientation;
  topRow: 'upper' | 'lower';
} {
  return angle === 'third'
    ? { side: 'right', topRow: 'upper' }
    : { side: 'left', topRow: 'lower' };
}

export interface StarterSheetInput {
  name: string;
  bodyIds: BodyId[];
  bodies: SourceBodies;
  units: UnitSystem;
  paper: DrawingSheet['paper'];
  projectionAngle: DrawingProjectionAngle;
  fingerprint: string;
}

/**
 * The largest preset scale at which the starter's two columns and two rows
 * fit the view area with gaps, down to 1:1000. Null when even that does not
 * fit.
 */
function fittingScale(
  needU: number,
  needV: number,
  area: { width: number; height: number },
  units: UnitSystem
): DrawingScale | null {
  for (const scale of DRAWING_SCALE_PRESETS) {
    const k = drawingPaperPerModelUnit(scale, units);
    if (
      needU * k + 3 * VIEW_GAP_MM <= area.width &&
      needV * k + 3 * VIEW_GAP_MM <= area.height
    )
      return scale;
  }
  return null;
}

/**
 * A new sheet with the four-view starter, scaled to fit its paper. Throws,
 * with a message for the user, when the model is too large to fit at any
 * scale a sheet can hold.
 */
export function createStarterSheet(input: StarterSheetInput): DrawingSheet {
  const { side, topRow } = starterOrientations(input.projectionAngle);
  const extent = (orientation: DrawingViewOrientation) => {
    const box = estimateViewExtent(input.bodies, input.bodyIds, orientation);
    return box
      ? { w: box.maxU - box.minU, h: box.maxV - box.minV }
      : { w: 0, h: 0 };
  };
  const front = extent('front');
  const top = extent('top');
  const sideBox = extent(side);
  const iso = extent('iso');
  const leftColumn = Math.max(front.w, top.w);
  const rightColumn = Math.max(sideBox.w, iso.w);
  const frontRow = Math.max(front.h, sideBox.h);
  const topRowHeight = Math.max(top.h, iso.h);
  const sheetBase = {
    sheetId: createDrawingSheetId(),
    name: input.name,
    paper: input.paper,
    projectionAngle: input.projectionAngle,
    titleBlock: {},
    source: { fingerprint: input.fingerprint }
  };
  const area = sheetViewArea(sheetBase);
  const scale = fittingScale(
    leftColumn + rightColumn,
    frontRow + topRowHeight,
    area,
    input.units
  );
  if (!scale)
    throw new Error(
      `The model is too large for a sheet: its views do not fit ${input.paper.size} paper even at 1:${MAX_DRAWING_SCALE_TERM}.`
    );
  const k = drawingPaperPerModelUnit(scale, input.units);
  const gapU = Math.max(0, (area.width - (leftColumn + rightColumn) * k) / 3);
  const gapV = Math.max(0, (area.height - (frontRow + topRowHeight) * k) / 3);
  const leftX = area.x + gapU + (leftColumn * k) / 2;
  const rightX = area.x + 2 * gapU + leftColumn * k + (rightColumn * k) / 2;
  const lowerRowHeight = topRow === 'upper' ? frontRow : topRowHeight;
  const lowerY = area.y + gapV + (lowerRowHeight * k) / 2;
  const upperY =
    area.y +
    2 * gapV +
    lowerRowHeight * k +
    ((topRow === 'upper' ? topRowHeight : frontRow) * k) / 2;
  const frontY = topRow === 'upper' ? lowerY : upperY;
  const topY = topRow === 'upper' ? upperY : lowerY;
  const frontView: DrawingView = {
    viewId: createDrawingViewId(),
    orientation: 'front',
    bodyIds: [...input.bodyIds],
    centerMm: { x: leftX, y: frontY },
    hiddenLines: true
  };
  const views: DrawingView[] = [
    frontView,
    {
      viewId: createDrawingViewId(),
      orientation: 'top',
      bodyIds: [...input.bodyIds],
      centerMm: { x: leftX, y: topY },
      hiddenLines: true,
      parentViewId: frontView.viewId
    },
    {
      viewId: createDrawingViewId(),
      orientation: side,
      bodyIds: [...input.bodyIds],
      centerMm: { x: rightX, y: frontY },
      hiddenLines: true,
      parentViewId: frontView.viewId
    },
    {
      viewId: createDrawingViewId(),
      orientation: 'iso',
      bodyIds: [...input.bodyIds],
      centerMm: { x: rightX, y: topY },
      // Isometric views conventionally omit hidden lines.
      hiddenLines: false
    }
  ];
  return { ...sheetBase, scale, views };
}
