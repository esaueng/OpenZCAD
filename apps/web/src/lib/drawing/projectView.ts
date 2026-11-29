import {
  DRAWING_VIEW_FRAMES,
  type EdgeCurve,
  type EdgeTopology,
  type DrawingViewFrame,
  type DrawingViewOrientation
} from '@openzcad/shared';
import {
  clipBodyToSection,
  clipPolyline,
  type SectionClip
} from './meshSection';

/**
 * D01 view projection with hidden-line removal, in plain TypeScript.
 *
 * Why not the kernel's `projectEdges`: on the pinned build its occlusion test
 * is local — a point is hidden only when a step of `1e-4 · diagonal` toward
 * the camera enters the solid — so an edge behind a separate wall of the same
 * part (the far post of a U seen from the side) reads as visible, one body
 * never hides another, and curved faces get no silhouette (outline) curves,
 * so a cylinder's side view has no sides. Both were measured against the pin;
 * see `test/drawing-projection.test.ts`.
 *
 * What this does instead, from each body's canonical drawing tessellation
 * (the geometry worker's `drawing-tessellation` request: the display
 * tolerance at its nominal deflection, in an order that depends only on the
 * geometry, so a model state always draws the same lines):
 *
 * - **Lines.** Every feature edge's polyline, sampled by the kernel from the
 *   exact curve (seam edges are not physical edges and are left out), plus
 *   silhouette lines of curved faces: display-mesh edges where the surface
 *   turns from facing the camera to facing away, within one face or across a
 *   smooth (tangent) boundary.
 * - **Visibility.** A projected edge segment is split wherever it crosses
 *   the edge of a triangle it passes over, and wherever it passes through a
 *   triangle's plane; between two such cuts the same triangles cover it on
 *   the same side, so each piece is classified once, at its middle:
 *   hidden when a triangle of any body in the view lies in front of it by
 *   more than a depth tolerance. No occluder is too narrow to be found.
 *
 * This is an approximation, and labelled as one: occlusion is tested against
 * the display tessellation (chordal error of its deflection) and silhouettes
 * run through mesh vertices. Exact edge geometry is used wherever an edge
 * exists. Coordinates are in model units in the view plane, u right, v up.
 */

export interface ProjectionBodyInput {
  /** World-space xyz triples. */
  vertices: Float32Array | Float64Array;
  indices: Uint32Array;
  /** Triangle ranges of the body's B-rep faces, when topology is known. */
  faces?: readonly { triangleStart: number; triangleCount: number }[];
  /** World-space xyz polylines of the body's physical edges. */
  edges: readonly (Float32Array | Float64Array | readonly number[])[];
  /**
   * #2439: per entry of `edges`, the exact curve it lies on, as the kernel
   * publishes it (`EdgeTopology.curve`), or null where it would not say. A
   * sheet draws one curve once by it (`projectedCurveClasses`). Absent on an
   * input made without: every hidden edge is then compared on the paper.
   */
  edgeCurves?: readonly (EdgeCurve | null | undefined)[];
  /**
   * D03: indices into `faces` of the faces a section plane cut, which the
   * sheet hatches. Absent on a view that is not a section.
   */
  cutFaces?: readonly number[];
  /**
   * D03 fallback: cut this body by the half-space here, from its
   * tessellation, because the kernel could not cut it exactly. Its normal
   * is the view's direction of sight.
   */
  clip?: SectionClip;
}

export interface ViewProjectionInput {
  orientation: DrawingViewOrientation;
  /** D03 (v81): an auxiliary view's own frame, in place of the orientation's. */
  frame?: DrawingViewFrame;
  hiddenLines: boolean;
  bodies: readonly ProjectionBodyInput[];
}

export interface ViewProjection {
  /** Flat `[u0, v0, u1, v1, …]` polylines in model units. */
  visible: Float64Array[];
  hidden: Float64Array[];
  /**
   * #2073: for each line of `hidden`, the projected line it is a piece of:
   * one physical edge of a body, or one silhouette of a curved face. The
   * numbers only tell the lines of one projection apart. A sheet joins the
   * pieces of one line into a single dashed run whatever the projection did
   * to its shape (`joinHiddenRuns`). Absent on a projection made before
   * this was recorded: each hidden line is then taken as its own.
   */
  hiddenSources?: Uint32Array;
  /**
   * #2439: for each line of `hidden`, the exact curve in space it lies on,
   * as an index into `hiddenCurveShapes`, or -1 when it lies on none the
   * kernel names (a spline, a silhouette). Lines of one curve are the same
   * place on the paper, whatever the scale, and so are lines of two circles,
   * or two straight lines, that project onto one curve; lines of two curves
   * that project apart are
   * two, however close (`projectedCurveClasses`). Absent on a projection made
   * before this was recorded.
   */
  hiddenCurves?: Int32Array;
  /**
   * Per curve `hiddenCurves` names, `HIDDEN_CURVE_STRIDE` numbers: its kind
   * (`HIDDEN_CURVE_LINE` or `HIDDEN_CURVE_CIRCLE`), then, for a circle, its
   * projection `c + a·cos t + b·sin t` in model units as `cu, cv, au, av,
   * bu, bv`; for a line, a point's projection and its direction's, `pu, pv,
   * du, dv, 0, 0`.
   */
  hiddenCurveShapes?: Float64Array;
  /** Extent of everything the view draws, or null for an empty view. */
  bounds: { minU: number; minV: number; maxU: number; maxV: number } | null;
  /**
   * The runs drawn from the bodies' physical edges alone, without the
   * curved-face silhouettes `visible` and `hidden` also hold (D02): an
   * annotation must find its edge drawn as an edge, never stand a
   * silhouette in for a hidden edge it happens to lie on. `visible` here
   * shares its arrays with the field above.
   */
  edgeRuns?: { visible: Float64Array[]; hidden: Float64Array[] };
  /**
   * D03: the cut faces of a section view, as flat `[u0, v0, u1, v1, u2, v2,
   * …]` triangles in model units, for the sheet to hatch. They face the
   * camera and lie in front of everything else the view draws. Absent when
   * the view is not a section.
   */
  hatch?: Float64Array;
  /**
   * D03, main thread only: a section view's cut bodies' edges by model body
   * id, from the geometry worker's section, so dimensions can be placed on
   * them. Attached after projection; never sent to or from a worker.
   */
  sectionEdges?: Readonly<Record<string, readonly EdgeTopology[]>>;
  /**
   * D03, main thread only: why some body of this section was cut from its
   * tessellation instead of exactly by the kernel, when one was.
   */
  sectionApproximate?: string;
}

/**
 * Every buffer a projection holds, each once: `edgeRuns.visible` shares
 * `visible`'s arrays and `edgeRuns.hidden` has its own. The worker
 * transfers exactly these (a buffer listed twice throws), and the sheet
 * counts them against its projection memory budget.
 */
export function projectionBuffers(
  projection: ViewProjection
): ArrayBufferLike[] {
  const buffers = new Set<ArrayBufferLike>();
  for (const line of [
    ...projection.visible,
    ...projection.hidden,
    ...(projection.edgeRuns?.visible ?? []),
    ...(projection.edgeRuns?.hidden ?? []),
    ...(projection.hatch ? [projection.hatch] : []),
    ...(projection.hiddenSources ? [projection.hiddenSources] : []),
    ...(projection.hiddenCurves ? [projection.hiddenCurves] : []),
    ...(projection.hiddenCurveShapes ? [projection.hiddenCurveShapes] : [])
  ])
    buffers.add(line.buffer);
  return [...buffers];
}

/**
 * Cosine of the largest turn between two display triangles still treated as
 * one smooth surface when the body publishes no B-rep faces to say so.
 */
const SAG_FALLBACK_SMOOTH_COS = Math.cos((15 * Math.PI) / 180);
/** Cosine of the largest dihedral still treated as a smooth surface. */
const SMOOTH_DIHEDRAL_COS = Math.cos((50 * Math.PI) / 180);

export interface Triangle {
  u0: number;
  v0: number;
  d0: number;
  u1: number;
  v1: number;
  d1: number;
  u2: number;
  v2: number;
  d2: number;
  area: number;
  /** Depth margin for this triangle: a floor plus its own chordal sag. */
  tol: number;
}

/**
 * The cells of a `size` × `size` grid that segment (x0, y0)→(x1, y1), in cell
 * units, passes through: a supercover DDA walk. At each step it moves into
 * the next cell across whichever boundary it reaches first, and through both
 * neighbours when it passes exactly through a corner, so no clipped corner of
 * a cell is skipped. Returns row-major indices, possibly repeated.
 */
export function gridCellsAlong(
  rawX0: number,
  rawY0: number,
  rawX1: number,
  rawY1: number,
  size: number
): number[] {
  // Projected points lie inside the grid's bounds up to rounding; one on the
  // far boundary would otherwise start the walk a cell off.
  const inside = (value: number) =>
    Math.min(size * (1 - 1e-12), Math.max(0, value));
  const x0 = inside(rawX0);
  const y0 = inside(rawY0);
  const x1 = inside(rawX1);
  const y1 = inside(rawY1);
  const clamp = (value: number) => Math.min(size - 1, Math.max(0, value));
  const out: number[] = [];
  const add = (i: number, j: number) => {
    if (i >= 0 && i < size && j >= 0 && j < size) out.push(j * size + i);
  };
  let i = clamp(Math.floor(x0));
  let j = clamp(Math.floor(y0));
  const iEnd = clamp(Math.floor(x1));
  const jEnd = clamp(Math.floor(y1));
  const dx = x1 - x0;
  const dy = y1 - y0;
  const di = Math.sign(dx);
  const dj = Math.sign(dy);
  const tDeltaX = di === 0 ? Infinity : 1 / Math.abs(dx);
  const tDeltaY = dj === 0 ? Infinity : 1 / Math.abs(dy);
  let tMaxX =
    di > 0
      ? (Math.floor(x0) + 1 - x0) * tDeltaX
      : di < 0
        ? (x0 - Math.floor(x0)) * tDeltaX
        : Infinity;
  let tMaxY =
    dj > 0
      ? (Math.floor(y0) + 1 - y0) * tDeltaY
      : dj < 0
        ? (y0 - Math.floor(y0)) * tDeltaY
        : Infinity;
  add(i, j);
  for (let step = 0; step < 4 * size + 4; step += 1) {
    // The segment ends inside the current cell.
    if (Math.min(tMaxX, tMaxY) > 1) break;
    if (Math.abs(tMaxX - tMaxY) <= 1e-12) {
      // Through a corner: both side cells touch the segment.
      add(i + di, j);
      add(i, j + dj);
      i += di;
      j += dj;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      i += di;
      tMaxX += tDeltaX;
    } else {
      j += dj;
      tMaxY += tDeltaY;
    }
    add(i, j);
  }
  add(iEnd, jEnd);
  return out;
}

/** Maximum retained triangle/cell references in one view's spatial index. */
const MAX_OCCLUSION_GRID_ENTRIES = 4_000_000;

/**
 * The parameter range of segment a→b inside the box, by Liang–Barsky, or
 * null when it misses the box.
 */
function clipToBox(
  au: number,
  av: number,
  bu: number,
  bv: number,
  box: { minU: number; minV: number; maxU: number; maxV: number }
): [number, number] | null {
  const du = bu - au;
  const dv = bv - av;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-du, au - box.minU],
    [du, box.maxU - au],
    [-dv, av - box.minV],
    [dv, box.maxV - av]
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
    } else if (p < 0) t0 = Math.max(t0, q / p);
    else t1 = Math.min(t1, q / p);
  }
  return t0 <= t1 ? [t0, t1] : null;
}

/**
 * One occlusion grid per body, each over that body's own extent. A single
 * grid over the whole view sizes its cells by the view, so compact bodies far
 * apart on the page each fall into one cell, and every segment then tests
 * every triangle of a body. Queries go to the grids whose extent they reach;
 * a segment is clipped to each grid's extent before it walks the cells.
 * Exported for tests.
 */
export class OcclusionIndex {
  private readonly grids: {
    grid: OcclusionGrid;
    minU: number;
    minV: number;
    maxU: number;
    maxV: number;
    margin: number;
  }[] = [];

  constructor(
    groups: readonly Triangle[][],
    coverTolerance: number,
    entryBudget = MAX_OCCLUSION_GRID_ENTRIES
  ) {
    if (!Number.isSafeInteger(entryBudget) || entryBudget < 0)
      throw new Error('Invalid drawing projection memory budget.');
    // Body-local grids share the view's bound rather than each receiving a
    // fresh allowance. The grid checks each row before retaining its entries.
    let remaining = Math.min(entryBudget, MAX_OCCLUSION_GRID_ENTRIES);
    for (const triangles of groups) {
      if (triangles.length === 0) continue;
      const box = {
        minU: Infinity,
        minV: Infinity,
        maxU: -Infinity,
        maxV: -Infinity
      };
      for (const t of triangles) {
        box.minU = Math.min(box.minU, t.u0, t.u1, t.u2);
        box.maxU = Math.max(box.maxU, t.u0, t.u1, t.u2);
        box.minV = Math.min(box.minV, t.v0, t.v1, t.v2);
        box.maxV = Math.max(box.maxV, t.v0, t.v1, t.v2);
      }
      // Rounding at the extent's edge must not drop a boundary point, and a
      // point within a triangle's footprint slack (see `occluded`) must
      // still reach the grid that tests it.
      let slack = 0;
      for (const t of triangles)
        slack = Math.max(slack, footprintSlack(t, coverTolerance));
      const margin = Math.max(
        Math.max(box.maxU - box.minU, box.maxV - box.minV, 1e-12) * 1e-9,
        slack
      );
      const grid = new OcclusionGrid(triangles, box, coverTolerance, remaining);
      remaining -= grid.entryCount;
      this.grids.push({
        grid,
        ...box,
        margin
      });
    }
  }

  /** The most triangle entries any one cell holds; for tests. */
  get maxCellLoad(): number {
    return Math.max(0, ...this.grids.map(({ grid }) => grid.maxCellLoad));
  }

  occluded(u: number, v: number, depth: number): boolean {
    for (const entry of this.grids)
      if (
        u >= entry.minU - entry.margin &&
        u <= entry.maxU + entry.margin &&
        v >= entry.minV - entry.margin &&
        v <= entry.maxV + entry.margin &&
        entry.grid.occluded(u, v, depth)
      )
        return true;
    return false;
  }

  crossings(
    au: number,
    av: number,
    ad: number,
    bu: number,
    bv: number,
    bd: number
  ): { t: number; depth: boolean; onA?: boolean; onB?: boolean }[] {
    const out: { t: number; depth: boolean; onA?: boolean; onB?: boolean }[] =
      [];
    const du = bu - au;
    const dv = bv - av;
    for (const entry of this.grids) {
      // The part of the segment over this grid's extent.
      const clipped = clipToBox(au, av, bu, bv, {
        minU: entry.minU - entry.margin,
        minV: entry.minV - entry.margin,
        maxU: entry.maxU + entry.margin,
        maxV: entry.maxV + entry.margin
      });
      if (!clipped) continue;
      const [t0, t1] = clipped;
      const at = (t: number) =>
        [au + du * t, av + dv * t, ad + (bd - ad) * t] as const;
      const [cu0, cv0, cd0] = t0 === 0 ? [au, av, ad] : at(t0);
      const [cu1, cv1, cd1] = t1 === 1 ? [bu, bv, bd] : at(t1);
      for (const cut of entry.grid.crossings(cu0, cv0, cd0, cu1, cv1, cd1)) {
        const t = t0 + cut.t * (t1 - t0);
        if (!(t > 0 && t < 1)) continue;
        // Only the segment's own ends say anything about the line's ends.
        out.push({
          t,
          depth: cut.depth,
          ...(cut.onA && t0 === 0 ? { onA: true } : {}),
          ...(cut.onB && t1 === 1 ? { onB: true } : {})
        });
      }
    }
    return out.sort((a, b) => a.t - b.t);
  }
}

/** A cell holding more triangles than this gets a finer grid of its own. */
const CELL_SPLIT_LOAD = 64;
/** How many times a cell may be refined, below the top grid. */
const MAX_GRID_LEVEL = 4;
/**
 * A refinement is kept only when it files its cell's triangles at most this
 * many times over: slivers that cross the whole cell gain nothing from it.
 */
const MAX_REFINED_FILINGS = 4;

/** Cells per side of a grid over `count` triangles. */
function occlusionGridSize(count: number): number {
  return Math.max(8, Math.min(256, Math.ceil(Math.sqrt(count / 2))));
}

/** Which triangles one `crossings` query has collected so far. */
interface QueryMarks {
  /** Per triangle, the last query that collected it. */
  stamp: Uint32Array;
  query: number;
  found: number[];
}

/** The u-range a triangle's footprint covers within a horizontal strip. */
const stripRange = { low: Infinity, high: -Infinity };

function takeEdgeInStrip(
  pu: number,
  pv: number,
  qu: number,
  qv: number,
  bottom: number,
  top: number
): void {
  if (pv >= bottom && pv <= top) {
    stripRange.low = Math.min(stripRange.low, pu);
    stripRange.high = Math.max(stripRange.high, pu);
  }
  if ((pv - bottom) * (qv - bottom) < 0) {
    const u = pu + ((qu - pu) * (bottom - pv)) / (qv - pv);
    stripRange.low = Math.min(stripRange.low, u);
    stripRange.high = Math.max(stripRange.high, u);
  }
  if ((pv - top) * (qv - top) < 0) {
    const u = pu + ((qu - pu) * (top - pv)) / (qv - pv);
    stripRange.low = Math.min(stripRange.low, u);
    stripRange.high = Math.max(stripRange.high, u);
  }
}

/**
 * A uniform grid of triangle indices over a box, refined where it is dense:
 * a cell that holds more than `CELL_SPLIT_LOAD` triangles gets a grid of its
 * own over the cell, so separate solids of one body (a pattern's instances)
 * or any clustered mesh never pile into a few coarse cells. Exported for
 * tests.
 */
export class OcclusionGrid {
  private readonly cells: number[][];
  /** A finer grid for each refined cell. */
  private readonly children: (OcclusionGrid | undefined)[];
  private readonly size: number;
  private readonly minU: number;
  private readonly minV: number;
  private readonly maxU: number;
  private readonly maxV: number;
  private readonly cellU: number;
  private readonly cellV: number;
  private remainingEntries: number;
  /** Scratch for `crossings`, made on the grid it is asked of. */
  private marks?: QueryMarks;
  /**
   * True when filing passed `abandonAbove` entries and stopped part way: a
   * refinement candidate that could never be kept. Its cells are incomplete
   * and it must not be used.
   */
  readonly abandoned: boolean = false;

  constructor(
    private readonly triangles: Triangle[],
    bounds: { minU: number; minV: number; maxU: number; maxV: number },
    /**
     * How far outside a triangle a point still counts as on it, as a
     * fraction of the triangle's largest coordinate: roundoff, not a halo.
     */
    private readonly coverTolerance: number,
    entryBudget = MAX_OCCLUSION_GRID_ENTRIES,
    members?: readonly number[],
    level = 0,
    abandonAbove = Infinity
  ) {
    if (!Number.isSafeInteger(entryBudget) || entryBudget < 0)
      throw new Error('Invalid drawing projection memory budget.');
    // Bound retained triangle/cell references independently of geometric
    // tolerances. A smaller budget supports bounded boundary tests; callers
    // cannot raise the production limit.
    const entryLimit = Math.min(entryBudget, MAX_OCCLUSION_GRID_ENTRIES);
    let entries = 0;
    const indices = members ?? triangles.map((_, index) => index);
    this.size = occlusionGridSize(indices.length);
    this.maxU = bounds.maxU;
    this.maxV = bounds.maxV;
    this.minU = bounds.minU;
    this.minV = bounds.minV;
    this.cellU = Math.max((bounds.maxU - bounds.minU) / this.size, 1e-12);
    this.cellV = Math.max((bounds.maxV - bounds.minV) / this.size, 1e-12);
    this.cells = Array.from({ length: this.size * this.size }, () => []);
    this.children = new Array<OcclusionGrid | undefined>(this.cells.length);
    // Each triangle goes only into the cells it covers, row by row: clip it
    // to the row's strip and take the strip's u-range. Bounding boxes would
    // put a long thin sliver (a fan around a shared vertex) into every cell
    // of its box, which on a dense mesh runs to billions of entries.
    filing: for (const index of indices) {
      const t = triangles[index]!;
      const j0 = this.row(Math.min(t.v0, t.v1, t.v2));
      const j1 = this.row(Math.max(t.v0, t.v1, t.v2));
      for (let j = j0; j <= j1; j += 1) {
        // The strip, widened by a hair so a triangle touching its boundary
        // still lands in both rows.
        const bottom = this.minV + j * this.cellV - this.cellV * 1e-9;
        const top = this.minV + (j + 1) * this.cellV + this.cellV * 1e-9;
        stripRange.low = Infinity;
        stripRange.high = -Infinity;
        takeEdgeInStrip(t.u0, t.v0, t.u1, t.v1, bottom, top);
        takeEdgeInStrip(t.u1, t.v1, t.u2, t.v2, bottom, top);
        takeEdgeInStrip(t.u2, t.v2, t.u0, t.v0, bottom, top);
        if (stripRange.low > stripRange.high) continue;
        const i0 = this.column(stripRange.low);
        const i1 = this.column(stripRange.high);
        const added = i1 - i0 + 1;
        if (added > entryLimit - entries)
          throw new Error(
            'Drawing view exceeds its projection memory budget; show fewer bodies or choose another view.'
          );
        if (entries + added > abandonAbove) {
          this.abandoned = true;
          break filing;
        }
        entries += added;
        for (let i = i0; i <= i1; i += 1)
          this.cells[j * this.size + i]!.push(index);
      }
    }
    this.remainingEntries = entryLimit - entries;
    if (level === 0) this.refine(0);
  }

  /**
   * At least how many entries a grid over `box` would file for `members`:
   * every row strictly between a triangle's first and last holds it.
   */
  private static leastFilings(
    triangles: readonly Triangle[],
    members: readonly number[],
    box: { minV: number; maxV: number }
  ): number {
    const size = occlusionGridSize(members.length);
    const cellV = Math.max((box.maxV - box.minV) / size, 1e-12);
    const row = (v: number) =>
      Math.min(size - 1, Math.max(0, Math.floor((v - box.minV) / cellV)));
    let least = 0;
    for (const index of members) {
      const t = triangles[index]!;
      least += Math.max(
        0,
        row(Math.max(t.v0, t.v1, t.v2)) - row(Math.min(t.v0, t.v1, t.v2)) - 1
      );
    }
    return least;
  }

  /**
   * Gives each dense cell a finer grid of its own, kept only when it spreads
   * the cell's triangles out (half the load or less in its fullest cell)
   * without filing them many times over: a fan of slivers meeting at one
   * point, or slivers crossing the whole cell, gain nothing from it. A
   * candidate that is sure to file too many is never built, and one that
   * files too many stops there: on a side view of a dense part, nearly every
   * cell holds slivers that cross it, and building each candidate in full
   * only to drop it was most of the view's time.
   */
  private refine(level: number): void {
    if (level >= MAX_GRID_LEVEL) return;
    this.cells.forEach((cell, key) => {
      if (cell.length <= CELL_SPLIT_LOAD) return;
      const i = key % this.size;
      const j = Math.floor(key / this.size);
      // Over what the cell's triangles occupy of it: a compact solid far
      // smaller than the cell gets cells of its own size.
      const box = {
        minU: Infinity,
        minV: Infinity,
        maxU: -Infinity,
        maxV: -Infinity
      };
      for (const index of cell) {
        const t = this.triangles[index]!;
        box.minU = Math.min(box.minU, t.u0, t.u1, t.u2);
        box.maxU = Math.max(box.maxU, t.u0, t.u1, t.u2);
        box.minV = Math.min(box.minV, t.v0, t.v1, t.v2);
        box.maxV = Math.max(box.maxV, t.v0, t.v1, t.v2);
      }
      const bounds = {
        minU: Math.max(box.minU, this.minU + i * this.cellU),
        minV: Math.max(box.minV, this.minV + j * this.cellV),
        maxU: Math.min(box.maxU, this.minU + (i + 1) * this.cellU),
        maxV: Math.min(box.maxV, this.minV + (j + 1) * this.cellV)
      };
      const filings = cell.length * MAX_REFINED_FILINGS;
      if (OcclusionGrid.leastFilings(this.triangles, cell, bounds) > filings)
        return;
      const child = new OcclusionGrid(
        this.triangles,
        bounds,
        this.coverTolerance,
        this.remainingEntries,
        cell,
        level + 1,
        filings
      );
      if (
        child.abandoned ||
        child.maxCellLoad > cell.length / 2 ||
        child.entryCount > filings
      )
        return;
      child.refine(level + 1);
      // Parent cells stay allocated: every retained level and sibling shares
      // the same allowance. A candidate is bounded before it files any row.
      this.remainingEntries -= child.entryCount;
      this.children[key] = child;
    });
  }

  /** All retained triangle entries, including parent cells; for tests. */
  get entryCount(): number {
    return this.cells.reduce(
      (sum, cell, key) =>
        sum + cell.length + (this.children[key]?.entryCount ?? 0),
      0
    );
  }

  /** The most triangle entries any one of its finest cells holds; for tests. */
  get maxCellLoad(): number {
    return this.cells.reduce(
      (most, cell, key) =>
        Math.max(most, this.children[key]?.maxCellLoad ?? cell.length),
      0
    );
  }

  /**
   * Adds the triangles of every finest cell segment a→b passes through to
   * `marks.found`, each once, in the order first met.
   */
  private collect(
    au: number,
    av: number,
    bu: number,
    bv: number,
    marks: QueryMarks
  ): void {
    for (const key of this.cellsAlong(au, av, bu, bv)) {
      const child = this.children[key];
      if (!child) {
        for (const index of this.cells[key]!)
          if (marks.stamp[index] !== marks.query) {
            marks.stamp[index] = marks.query;
            marks.found.push(index);
          }
        continue;
      }
      // Only the stretch over that cell walks its finer grid; a hair of
      // margin keeps a segment along the cell's edge.
      const margin = Math.max(this.cellU, this.cellV) * 1e-9;
      const clipped = clipToBox(au, av, bu, bv, {
        minU: child.minU - margin,
        minV: child.minV - margin,
        maxU: child.maxU + margin,
        maxV: child.maxV + margin
      });
      if (!clipped) continue;
      const [t0, t1] = clipped;
      child.collect(
        au + (bu - au) * t0,
        av + (bv - av) * t0,
        au + (bu - au) * t1,
        av + (bv - av) * t1,
        marks
      );
    }
  }

  private column(u: number): number {
    return Math.min(
      this.size - 1,
      Math.max(0, Math.floor((u - this.minU) / this.cellU))
    );
  }

  private row(v: number): number {
    return Math.min(
      this.size - 1,
      Math.max(0, Math.floor((v - this.minV) / this.cellV))
    );
  }

  /**
   * Parameters in (0, 1) where segment a→b crosses the edge of a triangle
   * it passes over (`depth: false`) or a triangle's occlusion threshold
   * (`depth: true`), sorted. A depth cut also says whether the segment's
   * start or end lies on that triangle's plane (`onA`, `onB`): the face the
   * point belongs to, which is what makes a sliver there a corner artifact. Between two of them every point is covered by
   * the same triangles on the same side, so visibility is constant there.
   */
  crossings(
    au: number,
    av: number,
    ad: number,
    bu: number,
    bv: number,
    bd: number
  ): { t: number; depth: boolean; onA?: boolean; onB?: boolean }[] {
    const du = bu - au;
    const dv = bv - av;
    // Every finest cell the segment passes through, by an exact supercover
    // walk: triangles are filed under every cell they cover, so a triangle
    // the segment crosses is in one of these cells.
    // One set of marks per grid tree, reused by every query: a fresh set
    // per segment was a large share of a dense view's time.
    if (!this.marks || this.marks.query === 0xffffffff)
      this.marks = {
        stamp: new Uint32Array(this.triangles.length),
        query: 0,
        found: []
      };
    const marks = this.marks;
    marks.query += 1;
    marks.found.length = 0;
    this.collect(au, av, bu, bv, marks);
    const out: { t: number; depth: boolean; onA?: boolean; onB?: boolean }[] =
      [];
    const edgeCut = (pu: number, pv: number, qu: number, qv: number) => {
      const eu = qu - pu;
      const ev = qv - pv;
      const denom = du * ev - dv * eu;
      if (Math.abs(denom) <= 1e-18) return;
      const s = ((pu - au) * ev - (pv - av) * eu) / denom;
      const r = ((pu - au) * dv - (pv - av) * du) / denom;
      if (s > 0 && s < 1 && r >= 0 && r <= 1) out.push({ t: s, depth: false });
    };
    for (const index of marks.found) {
      const t = this.triangles[index]!;
      edgeCut(t.u0, t.v0, t.u1, t.v1);
      edgeCut(t.u1, t.v1, t.u2, t.v2);
      edgeCut(t.u2, t.v2, t.u0, t.v0);
      // Where the segment's depth meets this triangle's occlusion
      // threshold (an edge piercing a face, two bodies that intersect, or an
      // edge leaving a face it starts on): `occluded` tests
      // `surface < depth - tol`, so its answer flips exactly where
      // plane − depth = −tol. Both are linear along the segment. Slivers
      // this cuts at an edge's own corner are merged away afterwards.
      const plane = (u: number, v: number) => {
        const w0 = ((t.u1 - u) * (t.v2 - v) - (t.u2 - u) * (t.v1 - v)) / t.area;
        const w1 = ((t.u2 - u) * (t.v0 - v) - (t.u0 - u) * (t.v2 - v)) / t.area;
        return w0 * t.d0 + w1 * t.d1 + (1 - w0 - w1) * t.d2;
      };
      const f0 = plane(au, av) - ad + t.tol;
      const f1 = plane(bu, bv) - bd + t.tol;
      if ((f0 < 0 && f1 > 0) || (f0 > 0 && f1 < 0)) {
        const s = f0 / (f0 - f1);
        // Near the plane is not enough: the end must be on this triangle's
        // boundary, as an edge's end vertex is on the faces that meet it.
        // An unrelated occluder whose plane passes by the end bounds a real
        // interval, however short.
        if (s > 0 && s < 1)
          out.push({
            t: s,
            depth: true,
            onA:
              Math.abs(f0 - t.tol) <= t.tol &&
              onTriangleBoundary(t, au, av, ad),
            onB:
              Math.abs(f1 - t.tol) <= t.tol && onTriangleBoundary(t, bu, bv, bd)
          });
      }
    }
    return out.sort((a, b) => a.t - b.t);
  }

  private cellsAlong(au: number, av: number, bu: number, bv: number): number[] {
    return gridCellsAlong(
      (au - this.minU) / this.cellU,
      (av - this.minV) / this.cellV,
      (bu - this.minU) / this.cellU,
      (bv - this.minV) / this.cellV,
      this.size
    );
  }

  /** True when a triangle covers (u, v) in front of `depth`. */
  occluded(u: number, v: number, depth: number): boolean {
    // A triangle the point is within footprint slack of may be filed only in
    // a neighbouring cell. Near the point the triangle's coordinates are the
    // point's, so twice the point's own slack reaches every such cell.
    const reach =
      2 * this.coverTolerance * Math.max(Math.abs(u), Math.abs(v), 1e-300);
    const j0 = this.row(v - reach);
    const j1 = this.row(v + reach);
    const i0 = this.column(u - reach);
    const i1 = this.column(u + reach);
    for (let j = j0; j <= j1; j += 1)
      for (let i = i0; i <= i1; i += 1) {
        const key = j * this.size + i;
        const child = this.children[key];
        if (
          child ? child.occluded(u, v, depth) : this.coveredIn(key, u, v, depth)
        )
          return true;
      }
    return false;
  }

  private coveredIn(key: number, u: number, v: number, depth: number): boolean {
    const cell = this.cells[key]!;
    for (const index of cell) {
      const t = this.triangles[index]!;
      // Barycentric weights against the signed projected area. A sample on a
      // triangle's boundary counts as covered: an exclusive test let samples
      // on the diagonal shared by two triangles of one face slip through as
      // visible. Lines that only coincide with an occluder's outline are
      // reconciled afterwards (`dropCoincidentHidden`).
      const w0 = ((t.u1 - u) * (t.v2 - v) - (t.u2 - u) * (t.v1 - v)) / t.area;
      const w1 = ((t.u2 - u) * (t.v0 - v) - (t.u0 - u) * (t.v2 - v)) / t.area;
      const w2 = 1 - w0 - w1;
      // The slack is a distance — roundoff at the triangle's own coordinates
      // — turned into each weight's units: a weight is the distance to the
      // opposite side over the altitude to it, so a fixed weight slack would
      // reach a long way outside a very tall triangle.
      const slack = footprintSlack(t, this.coverTolerance) / Math.abs(t.area);
      if (
        w0 < -slack * Math.hypot(t.u2 - t.u1, t.v2 - t.v1) ||
        w1 < -slack * Math.hypot(t.u0 - t.u2, t.v0 - t.v2) ||
        w2 < -slack * Math.hypot(t.u1 - t.u0, t.v1 - t.v0)
      )
        continue;
      const surface = w0 * t.d0 + w1 * t.d1 + w2 * t.d2;
      if (surface < depth - t.tol) return true;
    }
    return false;
  }
}

function dot(frame: DrawingViewFrame['x'], x: number, y: number, z: number) {
  return frame.x * x + frame.y * y + frame.z * z;
}

/** Joins unordered segments (pairs of welded vertex ids) into polylines. */
function chainSegments(segments: [number, number][]): number[][] {
  const adjacency = new Map<number, number[]>();
  segments.forEach(([a, b], index) => {
    adjacency.set(a, [...(adjacency.get(a) ?? []), index]);
    adjacency.set(b, [...(adjacency.get(b) ?? []), index]);
  });
  const used = new Set<number>();
  const chains: number[][] = [];
  const walk = (start: number, first: number): number[] => {
    const chain = [start];
    let at = start;
    let segment: number | undefined = first;
    while (segment !== undefined && !used.has(segment)) {
      used.add(segment);
      const [a, b] = segments[segment]!;
      at = a === at ? b : a;
      chain.push(at);
      const next = adjacency.get(at) ?? [];
      // Continue only through a simple (degree-2) vertex.
      segment =
        next.length === 2 ? next.find((entry) => !used.has(entry)) : undefined;
    }
    return chain;
  };
  // Open chains start at their ends; closed loops at any vertex.
  for (const [vertex, list] of adjacency)
    if (list.length !== 2)
      for (const segment of list)
        if (!used.has(segment)) chains.push(walk(vertex, segment));
  segments.forEach((segment, index) => {
    if (!used.has(index)) chains.push(walk(segment[0], index));
  });
  return chains;
}

/**
 * Where a run's point came from: one of the line's two ends (a B-rep edge's
 * end vertex, or a silhouette's), a sample along it, or a visibility cut.
 */
type CutKind = 'end' | 'vertex' | 'edge' | 'depth' | 'corner';

interface Polyline3 {
  points: number[];
}

export interface MeshAnalysis {
  welded: number[];
  positions: number[];
  faceOf: Int32Array;
  /** Unit triangle normals, xyz per triangle (zero for a degenerate one). */
  normals: Float64Array;
  /** Welded edge key → the triangles that share it. */
  edgeTriangles: Map<number, number[]>;
  vertexCount: number;
}

/** Welds a body's display mesh and records its triangles' normals and adjacency. */
function analyzeMesh(
  body: ProjectionBodyInput,
  weldQuantum: number
): MeshAnalysis {
  const { vertices, indices } = body;
  const weld = new Map<string, number>();
  const welded: number[] = [];
  const positions: number[] = [];
  for (let i = 0; i < vertices.length / 3; i += 1) {
    const x = vertices[i * 3]!;
    const y = vertices[i * 3 + 1]!;
    const z = vertices[i * 3 + 2]!;
    const key = `${Math.round(x / weldQuantum)},${Math.round(y / weldQuantum)},${Math.round(z / weldQuantum)}`;
    let id = weld.get(key);
    if (id === undefined) {
      id = positions.length / 3;
      weld.set(key, id);
      positions.push(x, y, z);
    }
    welded.push(id);
  }
  const triangleCount = Math.floor(indices.length / 3);
  const faceOf = new Int32Array(triangleCount).fill(-1);
  body.faces?.forEach((face, faceIndex) => {
    for (let t = 0; t < face.triangleCount; t += 1) {
      const triangle = face.triangleStart + t;
      if (triangle < triangleCount) faceOf[triangle] = faceIndex;
    }
  });
  const normals = new Float64Array(triangleCount * 3);
  for (let t = 0; t < triangleCount; t += 1) {
    const a = welded[indices[t * 3]!]! * 3;
    const b = welded[indices[t * 3 + 1]!]! * 3;
    const c = welded[indices[t * 3 + 2]!]! * 3;
    const ex = positions[b]! - positions[a]!;
    const ey = positions[b + 1]! - positions[a + 1]!;
    const ez = positions[b + 2]! - positions[a + 2]!;
    const fx = positions[c]! - positions[a]!;
    const fy = positions[c + 1]! - positions[a + 1]!;
    const fz = positions[c + 2]! - positions[a + 2]!;
    const nx = ey * fz - ez * fy;
    const ny = ez * fx - ex * fz;
    const nz = ex * fy - ey * fx;
    const length = Math.hypot(nx, ny, nz);
    if (length === 0) continue;
    normals[t * 3] = nx / length;
    normals[t * 3 + 1] = ny / length;
    normals[t * 3 + 2] = nz / length;
  }
  const edgeTriangles = new Map<number, number[]>();
  const vertexCount = positions.length / 3;
  for (let t = 0; t < triangleCount; t += 1) {
    for (let k = 0; k < 3; k += 1) {
      const a = welded[indices[t * 3 + k]!]!;
      const b = welded[indices[t * 3 + ((k + 1) % 3)]!]!;
      if (a === b) continue;
      const key = Math.min(a, b) * vertexCount + Math.max(a, b);
      const list = edgeTriangles.get(key);
      if (list) list.push(t);
      else edgeTriangles.set(key, [t]);
    }
  }
  return { welded, positions, faceOf, normals, edgeTriangles, vertexCount };
}

/** Whether two triangles meet across a smooth part of one surface. */
function smoothNeighbours(mesh: MeshAnalysis, p: number, q: number): boolean {
  const sameFace = mesh.faceOf[p] !== -1 && mesh.faceOf[p] === mesh.faceOf[q];
  const cosine =
    mesh.normals[p * 3]! * mesh.normals[q * 3]! +
    mesh.normals[p * 3 + 1]! * mesh.normals[q * 3 + 1]! +
    mesh.normals[p * 3 + 2]! * mesh.normals[q * 3 + 2]!;
  return sameFace || cosine >= SMOOTH_DIHEDRAL_COS;
}

/**
 * How far each display triangle may sit from the exact surface it stands
 * for: its width across each smooth neighbouring edge times the angle its
 * normal turns there, over four (the sagitta of a chord is width · angle / 8,
 * doubled for safety). Planar faces have no sag, so a tolerance built from it
 * stays local: a wall a tenth of a millimetre in front of an edge still hides
 * it on a metre-long part.
 */
export function triangleSag(
  body: ProjectionBodyInput,
  mesh: MeshAnalysis = analyzeMesh(body, 1e-9)
): Float64Array {
  const sag = new Float64Array(mesh.faceOf.length);
  const { positions, vertexCount } = mesh;
  for (const [key, list] of mesh.edgeTriangles) {
    if (list.length !== 2) continue;
    const [p, q] = list as [number, number];
    // Sag belongs to one curved surface. Two faces meeting at a crease (a
    // chamfer's 45°) are each exact planes, however shallow the angle: the
    // B-rep face decides, and only a body without faces falls back to a
    // tight angle.
    const known = mesh.faceOf[p] !== -1 && mesh.faceOf[q] !== -1;
    if (known && mesh.faceOf[p] !== mesh.faceOf[q]) continue;
    const cosine =
      mesh.normals[p * 3]! * mesh.normals[q * 3]! +
      mesh.normals[p * 3 + 1]! * mesh.normals[q * 3 + 1]! +
      mesh.normals[p * 3 + 2]! * mesh.normals[q * 3 + 2]!;
    if (!known && cosine < SAG_FALLBACK_SMOOTH_COS) continue;
    const angle = Math.acos(Math.min(1, Math.max(-1, cosine)));
    if (angle === 0) continue;
    const a = Math.floor(key / vertexCount) * 3;
    const b = (key % vertexCount) * 3;
    const shared = Math.hypot(
      positions[b]! - positions[a]!,
      positions[b + 1]! - positions[a + 1]!,
      positions[b + 2]! - positions[a + 2]!
    );
    if (shared === 0) continue;
    for (const t of [p, q]) {
      const i0 = mesh.welded[body.indices[t * 3]!]! * 3;
      const i1 = mesh.welded[body.indices[t * 3 + 1]!]! * 3;
      const i2 = mesh.welded[body.indices[t * 3 + 2]!]! * 3;
      const ex = positions[i1]! - positions[i0]!;
      const ey = positions[i1 + 1]! - positions[i0 + 1]!;
      const ez = positions[i1 + 2]! - positions[i0 + 2]!;
      const fx = positions[i2]! - positions[i0]!;
      const fy = positions[i2 + 1]! - positions[i0 + 1]!;
      const fz = positions[i2 + 2]! - positions[i0 + 2]!;
      const doubleArea = Math.hypot(
        ey * fz - ez * fy,
        ez * fx - ex * fz,
        ex * fy - ey * fx
      );
      const width = doubleArea / shared;
      sag[t] = Math.max(sag[t]!, (width * angle) / 4);
    }
  }
  return sag;
}

/**
 * #2073: the faces a view sees edge-on, one flag per face: those whose
 * projection is a curve, not a region. A wall seen along its axis (a bore, a
 * radial port, the side of an extrusion) has no outline of its own; it draws
 * as its end edges. Its tessellation is only that flat to within its own
 * tolerance, though: where an end is a curve the kernel approximates (the
 * saddle a port cuts in a bore), the small facets along it lean either way,
 * a few degrees and more, and a silhouette read off their normals wanders
 * all over the wall in hundreds of pieces that pile up on the end edges.
 *
 * A face is edge-on when none of its triangles shows more width in the view
 * (its least projected altitude) than the face's tessellation may sit from
 * the surface it stands for (the largest `triangleSag` on the face), and
 * every one of its facets is turned square to the view to within the angle
 * its facets turn from one to the next (the face's facet deviation). That
 * is judged per face, not per facet: a single thin facet says nothing (a
 * fine mesh is made of them), and a face that shows more than its own
 * tolerance anywhere keeps every facet's own facing, so a wall with real
 * draft, or a cylinder tilted enough to show, outlines as before. Width
 * alone is not enough: a short band of a large cylinder seen from the side
 * (R 100, 0.5 long, 30 facets) shows less than its facets' 1.1 mm sag, yet
 * faces the view and has real outlines at its ends (#2439). A planar face
 * has no sag, so it is edge-on only when it shows nothing at all.
 * Triangles of no face are never flagged.
 */
function edgeOnFaces(
  body: ProjectionBodyInput,
  frame: DrawingViewFrame,
  mesh: MeshAnalysis,
  sag: Float64Array
): Uint8Array {
  const faceCount = body.faces?.length ?? 0;
  const edgeOn = new Uint8Array(faceCount);
  if (faceCount === 0) return edgeOn;
  const shown = new Float64Array(faceCount);
  const allowed = new Float64Array(faceCount);
  const seen = new Uint8Array(faceCount);
  /** The most a facet faces the view or away (|cos| to the direction). */
  const facing = new Float64Array(faceCount);
  /** The face's facet deviation: the most its normal turns across an edge. */
  const turn = new Float64Array(faceCount);
  const { positions, welded, normals } = mesh;
  for (const list of mesh.edgeTriangles.values()) {
    if (list.length !== 2) continue;
    const [p, q] = list as [number, number];
    const face = mesh.faceOf[p]!;
    if (face < 0 || mesh.faceOf[q] !== face) continue;
    const cosine =
      normals[p * 3]! * normals[q * 3]! +
      normals[p * 3 + 1]! * normals[q * 3 + 1]! +
      normals[p * 3 + 2]! * normals[q * 3 + 2]!;
    turn[face] = Math.max(
      turn[face]!,
      Math.acos(Math.min(1, Math.max(-1, cosine)))
    );
  }
  const u = [0, 0, 0];
  const v = [0, 0, 0];
  for (let t = 0; t < mesh.faceOf.length; t += 1) {
    const face = mesh.faceOf[t]!;
    if (face < 0) continue;
    seen[face] = 1;
    for (let k = 0; k < 3; k += 1) {
      const i = welded[body.indices[t * 3 + k]!]! * 3;
      const [x, y, z] = [positions[i]!, positions[i + 1]!, positions[i + 2]!];
      u[k] = dot(frame.x, x, y, z);
      v[k] = dot(frame.up, x, y, z);
    }
    const area = Math.abs(
      (u[1]! - u[0]!) * (v[2]! - v[0]!) - (u[2]! - u[0]!) * (v[1]! - v[0]!)
    );
    const longest = Math.max(
      Math.hypot(u[1]! - u[0]!, v[1]! - v[0]!),
      Math.hypot(u[2]! - u[1]!, v[2]! - v[1]!),
      Math.hypot(u[0]! - u[2]!, v[0]! - v[2]!)
    );
    if (longest > 0) shown[face] = Math.max(shown[face]!, area / longest);
    allowed[face] = Math.max(allowed[face]!, sag[t] ?? 0);
    facing[face] = Math.max(
      facing[face]!,
      Math.abs(
        dot(
          frame.direction,
          normals[t * 3]!,
          normals[t * 3 + 1]!,
          normals[t * 3 + 2]!
        )
      )
    );
  }
  for (let face = 0; face < faceCount; face += 1)
    edgeOn[face] =
      seen[face] &&
      shown[face]! <= allowed[face]! &&
      // Square to the view to within the facet deviation (the sine of the
      // angle a normal leans out of the view plane is its cosine to the
      // view direction), with a hair for the arithmetic.
      facing[face]! <= Math.sin(Math.min(turn[face]!, Math.PI / 2)) + 1e-9
        ? 1
        : 0;
  return edgeOn;
}

/**
 * The silhouette polylines of one body's curved surfaces, as world points.
 * Exported for tests.
 */
export function bodySilhouettes(
  body: ProjectionBodyInput,
  frame: DrawingViewFrame,
  weldQuantum: number,
  mesh: MeshAnalysis = analyzeMesh(body, weldQuantum),
  sag: Float64Array = triangleSag(body, mesh)
): Polyline3[] {
  const triangleCount = mesh.faceOf.length;
  const edgeOn = edgeOnFaces(body, frame, mesh, sag);
  const facing = new Int8Array(triangleCount);
  for (let t = 0; t < triangleCount; t += 1) {
    // A facet seen exactly edge-on counts as facing away. A cylinder whose
    // silhouette falls mid-facet then outlines at that facet's front edge,
    // half a facet off the true curve; a wall seen along its axis (all of it
    // edge-on) meets its caps at sharp creases, which are never silhouettes.
    // So does every facet of a face seen edge-on as a whole (`edgeOnFaces`),
    // whichever way its tessellation happens to lean.
    const face = mesh.faceOf[t]!;
    facing[t] =
      !(face >= 0 && edgeOn[face]) &&
      dot(
        frame.direction,
        mesh.normals[t * 3]!,
        mesh.normals[t * 3 + 1]!,
        mesh.normals[t * 3 + 2]!
      ) < -1e-12
        ? 1
        : -1;
  }
  const segments: [number, number][] = [];
  for (const [key, list] of mesh.edgeTriangles) {
    if (list.length !== 2) continue;
    const [p, q] = list as [number, number];
    if (facing[p] === facing[q]) continue;
    // A sharp crease between two faces is a feature edge, drawn already.
    if (!smoothNeighbours(mesh, p, q)) continue;
    segments.push([Math.floor(key / mesh.vertexCount), key % mesh.vertexCount]);
  }
  const { positions } = mesh;
  return chainSegments(segments).map((chain) => ({
    points: chain.flatMap((id) => [
      positions[id * 3]!,
      positions[id * 3 + 1]!,
      positions[id * 3 + 2]!
    ])
  }));
}

/** True when (u, v, d) lies within the triangle's tolerance of one of its sides. */
function onTriangleBoundary(
  t: Triangle,
  u: number,
  v: number,
  d: number
): boolean {
  const corners = [
    [t.u0, t.v0, t.d0],
    [t.u1, t.v1, t.d1],
    [t.u2, t.v2, t.d2]
  ] as const;
  for (let e = 0; e < 3; e += 1) {
    const p = corners[e]!;
    const q = corners[(e + 1) % 3]!;
    const eu = q[0] - p[0];
    const ev = q[1] - p[1];
    const ed = q[2] - p[2];
    const lengthSq = eu * eu + ev * ev + ed * ed;
    const f =
      lengthSq > 0
        ? Math.min(
            1,
            Math.max(
              0,
              ((u - p[0]) * eu + (v - p[1]) * ev + (d - p[2]) * ed) / lengthSq
            )
          )
        : 0;
    if (
      Math.hypot(u - p[0] - eu * f, v - p[1] - ev * f, d - p[2] - ed * f) <=
      t.tol
    )
      return true;
  }
  return false;
}

/**
 * How far outside a triangle a point still counts as on it, as a distance:
 * roundoff at the triangle's own coordinates.
 */
function footprintSlack(t: Triangle, coverTolerance: number): number {
  return (
    coverTolerance *
    Math.max(
      Math.abs(t.u0),
      Math.abs(t.v0),
      Math.abs(t.u1),
      Math.abs(t.v1),
      Math.abs(t.u2),
      Math.abs(t.v2),
      1e-300
    )
  );
}

/** An altitude below this fraction of the coordinates is roundoff: edge-on. */
const EDGE_ON_ALTITUDE = 1e-12;

/** Four float32 units in the last place, relative to the coordinate. */
const FLOAT32_NOISE = 2 ** -21;

/**
 * How close two mesh vertices must be to count as one: a ten-millionth of
 * the body, but never more than a hundredth of its shortest triangle side,
 * so a long thin body never welds a rim of its own vertices into a point.
 */
export function weldQuantum(
  body: ProjectionBodyInput,
  diagonal: number
): number {
  const { vertices, indices } = body;
  let shortest = Infinity;
  for (let t = 0; t + 2 < indices.length; t += 3)
    for (let k = 0; k < 3; k += 1) {
      const a = indices[t + k]! * 3;
      const b = indices[t + ((k + 1) % 3)]! * 3;
      const length = Math.hypot(
        vertices[b]! - vertices[a]!,
        vertices[b + 1]! - vertices[a + 1]!,
        vertices[b + 2]! - vertices[a + 2]!
      );
      if (length > 0 && length < shortest) shortest = length;
    }
  return Math.min(diagonal * 1e-7, shortest * 1e-2);
}

/** The diagonal of a body's display-mesh bounding box (never zero). */
function bodyDiagonal(body: ProjectionBodyInput): number {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const take = (x: number, y: number, z: number) => {
    const p = [x, y, z];
    for (let k = 0; k < 3; k += 1) {
      min[k] = Math.min(min[k]!, p[k]!);
      max[k] = Math.max(max[k]!, p[k]!);
    }
  };
  for (let i = 0; i + 2 < body.vertices.length; i += 3)
    take(body.vertices[i]!, body.vertices[i + 1]!, body.vertices[i + 2]!);
  for (const edge of body.edges)
    for (let i = 0; i + 2 < edge.length; i += 3)
      take(edge[i]!, edge[i + 1]!, edge[i + 2]!);
  if (!Number.isFinite(min[0]!)) return 1e-9;
  return Math.max(
    Math.hypot(max[0]! - min[0]!, max[1]! - min[1]!, max[2]! - min[2]!),
    1e-9
  );
}

/** Numbers per curve in `ViewProjection.hiddenCurveShapes`. */
export const HIDDEN_CURVE_STRIDE = 7;
/** A straight line in space. */
export const HIDDEN_CURVE_LINE = 0;
/** A circle in space: an ellipse on the paper, or a line seen edge-on. */
export const HIDDEN_CURVE_CIRCLE = 1;

/**
 * How far apart, relative to the model's size, two of the kernel's curves
 * may lie and still be one: its modelling tolerance, with room for float32
 * edge points. The two halves of a circle split at a seam, or the edge two
 * bodies share, agree far closer; two different curves differ by what the
 * design says (a Ø50.00 rim and a Ø50.15 one by 0.075 in radius).
 */
const CURVE_SAME_REL = 1e-6;

/**
 * The cells, at `quantum`, a value tuple must be looked for in: its own, and
 * along each coordinate the next one over where it lies within `tolerance`
 * of that cell's edge, so two tuples within `tolerance` always meet.
 */
function nearCells(
  values: readonly number[],
  quantum: number,
  tolerance: number
): string[] {
  let keys = [''];
  for (const value of values) {
    const scaled = value / quantum;
    const cell = Math.floor(scaled);
    const options = [cell];
    if ((scaled - cell) * quantum <= tolerance) options.push(cell - 1);
    if ((cell + 1 - scaled) * quantum <= tolerance) options.push(cell + 1);
    keys = keys.flatMap((key) => options.map((option) => `${key}${option},`));
  }
  return keys;
}

/** A unit direction, signed so that its largest component is positive. */
function canonicalAxis(
  x: number,
  y: number,
  z: number
): [number, number, number] {
  const length = Math.hypot(x, y, z);
  const [ux, uy, uz] = [x / length, y / length, z / length];
  const [ax, ay, az] = [Math.abs(ux), Math.abs(uy), Math.abs(uz)];
  const lead =
    ax >= ay - 1e-9 && ax >= az - 1e-9 ? ux : ay >= az - 1e-9 ? uy : uz;
  return lead < 0 ? [-ux, -uy, -uz] : [ux, uy, uz];
}

/**
 * Whether both ends `a` (two xyz points, or two uv points for `dims` 2) lie
 * within `tolerance` of the line through the ends `b`.
 */
function endsOnLine(
  a: readonly number[],
  b: readonly number[],
  tolerance: number,
  dims = 3
): boolean {
  const d = Array.from({ length: dims }, (_, i) => b[dims + i]! - b[i]!);
  const length = Math.hypot(...d);
  if (!(length > 0)) return false;
  for (let end = 0; end < 2; end += 1) {
    const q = Array.from(
      { length: dims },
      (_, i) => a[end * dims + i]! - b[i]!
    );
    let along = 0;
    for (let i = 0; i < dims; i += 1) along += (q[i]! * d[i]!) / length;
    let off = 0;
    for (let i = 0; i < dims; i += 1)
      off += (q[i]! - (along * d[i]!) / length) ** 2;
    if (Math.sqrt(off) > tolerance) return false;
  }
  return true;
}

/**
 * #2439: the exact curve in space each of `lines` lies on, one class per
 * curve, and each class's shape in the view. The two halves of a circle
 * split at its seam, or the edge two bodies share, are one class; two
 * circles of different centre, axis or radius, or two lines that are not
 * one line, are two, however close they come on the paper. A circle is one
 * the kernel proves (`EdgeCurve.circle`); a line, an edge the kernel calls
 * `LINE` whose points all lie on the line through its ends. Anything else
 * (a spline, a silhouette, an edge given no curve) is in no class: -1. Two
 * curves are one within `CURVE_SAME_REL` of `size`, the model's extent.
 * Two circles whose projections coincide within that, in model units, are
 * then drawn as one class, and so are two straight lines whose projections
 * lie on one line (`sameProjectedCurves`).
 */
export function projectedCurveClasses(
  lines: readonly {
    points: ArrayLike<number>;
    curve?: EdgeCurve | null;
  }[],
  frame: DrawingViewFrame,
  size: number
): { classOf: Int32Array; shapes: Float64Array } {
  const tolerance = CURVE_SAME_REL * Math.max(1, size);
  const quantum = 1e3 * tolerance;
  const classOf = new Int32Array(lines.length).fill(-1);
  const shapes: number[] = [];
  /** Each class's kind, place and direction, to compare against. */
  const known: number[][] = [];
  /** Each straight class's first edge's ends, in space. */
  const lineEnds = new Map<number, number[]>();
  /** Each straight class's ends on the paper, farthest apart. */
  const spans = new Map<number, number[]>();
  const filed = new Map<string, number[]>();
  const classFor = (
    kind: number,
    place: readonly number[],
    direction: readonly number[],
    shape: readonly number[],
    accept: (id: number) => boolean = () => true
  ): number => {
    for (const cell of nearCells(place, quantum, tolerance))
      for (const id of filed.get(`${kind}:${cell}`) ?? []) {
        const other = known[id]!;
        let same = true;
        for (let i = 0; i < place.length && same; i += 1)
          same = Math.abs(other[i]! - place[i]!) <= tolerance;
        // Directions agree either way round: a sign chosen from their
        // components could part two that differ by a hair.
        let along = 0;
        for (let i = 0; i < direction.length; i += 1)
          along += other[place.length + i]! * direction[i]!;
        same &&= 1 - Math.abs(along) <= (CURVE_SAME_REL * CURVE_SAME_REL) / 2;
        if (same && accept(id)) return id;
      }
    const id = known.length;
    known.push([...place, ...direction]);
    // Filed in its own cell alone: a later curve looks in each it is near.
    const own = `${kind}:${place.map((value) => `${Math.floor(value / quantum)},`).join('')}`;
    const list = filed.get(own);
    if (list) list.push(id);
    else filed.set(own, [id]);
    shapes.push(kind, ...shape);
    return id;
  };
  lines.forEach(({ points, curve }, index) => {
    if (!curve) return;
    if (curve.type === 'CIRCLE' && curve.circle) {
      const { center: c, axis, radius } = curve.circle;
      if (!(radius > 0)) return;
      const [nx, ny, nz] = canonicalAxis(axis.x, axis.y, axis.z);
      if (![nx, ny, nz, c.x, c.y, c.z].every(Number.isFinite)) return;
      // Two directions square to the axis and to each other: the circle is
      // c + r·(e1·cos t + e2·sin t), whichever two they are.
      const [hx, hy, hz] = Math.abs(nx) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      let [e1x, e1y, e1z] = [
        hy * nz - hz * ny,
        hz * nx - hx * nz,
        hx * ny - hy * nx
      ];
      const l1 = Math.hypot(e1x, e1y, e1z);
      [e1x, e1y, e1z] = [e1x / l1, e1y / l1, e1z / l1];
      const [e2x, e2y, e2z] = [
        ny * e1z - nz * e1y,
        nz * e1x - nx * e1z,
        nx * e1y - ny * e1x
      ];
      classOf[index] = classFor(
        HIDDEN_CURVE_CIRCLE,
        [radius, c.x, c.y, c.z],
        [nx, ny, nz],
        [
          dot(frame.x, c.x, c.y, c.z),
          dot(frame.up, c.x, c.y, c.z),
          radius * dot(frame.x, e1x, e1y, e1z),
          radius * dot(frame.up, e1x, e1y, e1z),
          radius * dot(frame.x, e2x, e2y, e2z),
          radius * dot(frame.up, e2x, e2y, e2z)
        ]
      );
      return;
    }
    if (curve.type !== 'LINE') return;
    const count = Math.floor(points.length / 3);
    if (count < 2) return;
    const [px, py, pz] = [points[0]!, points[1]!, points[2]!];
    const last = (count - 1) * 3;
    const [dx, dy, dz] = [
      points[last]! - px,
      points[last + 1]! - py,
      points[last + 2]! - pz
    ];
    if (!(Math.hypot(dx, dy, dz) > tolerance)) return;
    const [ux, uy, uz] = canonicalAxis(dx, dy, dz);
    // Every point on the line through the ends, or it is not one line.
    for (let i = 3; i < last; i += 3) {
      const [qx, qy, qz] = [
        points[i]! - px,
        points[i + 1]! - py,
        points[i + 2]! - pz
      ];
      const along = qx * ux + qy * uy + qz * uz;
      if (
        Math.hypot(qx - along * ux, qy - along * uy, qz - along * uz) >
        tolerance
      )
        return;
    }
    // Filed by its point nearest the origin, and one only where each edge's
    // ends lie within the tolerance of the other's line, measured from the
    // edges themselves: two lines far from the origin that cross it close
    // together are not one for that.
    const foot = px * ux + py * uy + pz * uz;
    const [fx, fy, fz] = [px - foot * ux, py - foot * uy, pz - foot * uz];
    const ends = [
      px,
      py,
      pz,
      points[last]!,
      points[last + 1]!,
      points[last + 2]!
    ];
    const id = classFor(
      HIDDEN_CURVE_LINE,
      [fx, fy, fz],
      [ux, uy, uz],
      [
        dot(frame.x, fx, fy, fz),
        dot(frame.up, fx, fy, fz),
        dot(frame.x, ux, uy, uz),
        dot(frame.up, ux, uy, uz),
        0,
        0
      ],
      (other) => {
        const theirs = lineEnds.get(other)!;
        return (
          endsOnLine(ends, theirs, tolerance) &&
          endsOnLine(theirs, ends, tolerance)
        );
      }
    );
    if (!lineEnds.has(id)) lineEnds.set(id, ends);
    classOf[index] = id;
    // Its ends on the paper, the class's farthest apart kept.
    const [au, av] = [dot(frame.x, px, py, pz), dot(frame.up, px, py, pz)];
    const [bu, bv] = [
      dot(frame.x, ends[3]!, ends[4]!, ends[5]!),
      dot(frame.up, ends[3]!, ends[4]!, ends[5]!)
    ];
    const span = spans.get(id);
    if (!span) spans.set(id, [au, av, bu, bv]);
    else {
      const [du, dv] = [span[2]! - span[0]!, span[3]! - span[1]!];
      const t = (u: number, v: number) =>
        (u - span[0]!) * du + (v - span[1]!) * dv;
      const points2 = [
        [span[0]!, span[1]!],
        [span[2]!, span[3]!],
        [au, av],
        [bu, bv]
      ].sort((m, n) => t(m[0]!, m[1]!) - t(n[0]!, n[1]!));
      spans.set(id, [...points2[0]!, ...points2[3]!]);
    }
  });
  // Two circles that project onto one curve (a bore's two rims seen along
  // its axis) are drawn as one: the later's lines are the earlier's.
  const drawnAs = sameProjectedCurves(shapes, tolerance, spans);
  for (let index = 0; index < classOf.length; index += 1)
    if (classOf[index]! >= 0) classOf[index] = drawnAs[classOf[index]!]!;
  return { classOf, shapes: Float64Array.from(shapes) };
}

/**
 * #2439: for each class of `shapes` (`HIDDEN_CURVE_STRIDE` numbers each),
 * the first class it is drawn as: a curve whose projection is an earlier
 * one's of its kind, within `tolerance` in model units, is drawn as that
 * one, and every other class as itself.
 *
 * Two circles' projections are one when they share a centre, semi-axes
 * and, unless both are round, the direction of the major axis: their major
 * axis's ends lie within `tolerance` of each other's. So a bore's top and
 * bottom rims seen along its axis are one line, drawn once over the angles
 * either covers, and a Ø50.00 rim and a Ø50.15 one are two, at any scale.
 * Two straight lines' projections are one when each one's ends on the
 * paper (`spans`, the class's farthest apart) lie within `tolerance` of the
 * other's line, measured from the pieces themselves, never from the
 * origin, and either way round: two slot edges, one over the other, are
 * drawn once over the length either covers, and two edges that only meet
 * the same line far off are two. A line seen end-on is left as it is.
 */
export function sameProjectedCurves(
  shapes: readonly number[],
  tolerance: number,
  spans: ReadonlyMap<number, readonly number[]> = new Map()
): number[] {
  const count = Math.floor(shapes.length / HIDDEN_CURVE_STRIDE);
  const drawnAs = Array.from({ length: count }, (_, id) => id);
  const quantum = 1e3 * tolerance;
  /** Each circle's centre, semi-axes and major axis end, by class. */
  const known = new Map<number, number[]>();
  const filed = new Map<string, number[]>();
  // Straight lines: filed under the cells along their spans on the paper,
  // a hundredth of the model across, each looked for in the cells about it.
  const cell = 1e4 * tolerance;
  const lineCells = new Map<string, number[]>();
  const along = (span: readonly number[]): [number, number][] => {
    const length = Math.hypot(span[2]! - span[0]!, span[3]! - span[1]!);
    const steps = Math.min(4096, Math.max(1, Math.ceil(length / (cell / 2))));
    return Array.from({ length: steps + 1 }, (_, k) => [
      Math.floor((span[0]! + ((span[2]! - span[0]!) * k) / steps) / cell),
      Math.floor((span[1]! + ((span[3]! - span[1]!) * k) / steps) / cell)
    ]);
  };
  for (let id = 0; id < count; id += 1) {
    const at = id * HIDDEN_CURVE_STRIDE;
    if (shapes[at] === HIDDEN_CURVE_LINE) {
      const span = spans.get(id);
      if (
        !span ||
        !(Math.hypot(span[2]! - span[0]!, span[3]! - span[1]!) > tolerance)
      )
        continue;
      const cells = along(span);
      let found = -1;
      const tried = new Set<number>();
      for (const [cx, cy] of cells) {
        for (let i = -1; i <= 1 && found < 0; i += 1)
          for (let j = -1; j <= 1 && found < 0; j += 1)
            for (const other of lineCells.get(`${cx + i},${cy + j}`) ?? []) {
              if (tried.has(other)) continue;
              tried.add(other);
              // One line on the paper: each piece's ends within the
              // tolerance of the other's line, measured from the pieces.
              const theirs = spans.get(other)!;
              if (
                endsOnLine(span, theirs, tolerance, 2) &&
                endsOnLine(theirs, span, tolerance, 2)
              ) {
                found = other;
                break;
              }
            }
        if (found >= 0) break;
      }
      if (found >= 0) {
        drawnAs[id] = drawnAs[found]!;
        continue;
      }
      for (const [cx, cy] of cells) {
        const key = `${cx},${cy}`;
        const list = lineCells.get(key);
        if (!list) lineCells.set(key, [id]);
        else if (list.at(-1) !== id) list.push(id);
      }
      continue;
    }
    if (shapes[at] !== HIDDEN_CURVE_CIRCLE) continue;
    const [cu, cv, au, av, bu, bv] = shapes.slice(at + 1, at + 7) as [
      number,
      number,
      number,
      number,
      number,
      number
    ];
    // Semi-axes from [a b]: the square roots of the eigenvalues of
    // a·aᵀ + b·bᵀ, the major one along its leading eigenvector.
    const [xx, xy, yy] = [
      au * au + bu * bu,
      au * av + bu * bv,
      av * av + bv * bv
    ];
    const mean = (xx + yy) / 2;
    const spread = Math.hypot((xx - yy) / 2, xy);
    const major = Math.sqrt(mean + spread);
    const minor = Math.sqrt(Math.max(0, mean - spread));
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    const own = [
      cu,
      cv,
      major,
      minor,
      major * Math.cos(angle),
      major * Math.sin(angle)
    ];
    const place = own.slice(0, 4);
    let found = -1;
    for (const cell of nearCells(place, quantum, tolerance)) {
      for (const other of filed.get(cell) ?? []) {
        const them = known.get(other)!;
        if (!place.every((value, i) => Math.abs(value - them[i]!) <= tolerance))
          continue;
        // Both round, neither has a major axis to agree on; else the
        // ends agree either way round. Asked of both, so the answer does
        // not hang on which came first.
        const round =
          major - minor <= tolerance && them[2]! - them[3]! <= tolerance;
        const [ex, ey] = [own[4]!, own[5]!];
        const [fx, fy] = [them[4]!, them[5]!];
        if (
          round ||
          Math.hypot(ex - fx, ey - fy) <= tolerance ||
          Math.hypot(ex + fx, ey + fy) <= tolerance
        ) {
          found = other;
          break;
        }
      }
      if (found >= 0) break;
    }
    if (found >= 0) {
      drawnAs[id] = found;
      continue;
    }
    known.set(id, own);
    const key = place
      .map((value) => `${Math.floor(value / quantum)},`)
      .join('');
    const list = filed.get(key);
    if (list) list.push(id);
    else filed.set(key, [id]);
  }
  return drawnAs;
}

/** Projects the bodies of one view into visible and hidden polylines. */
export function projectView(input: ViewProjectionInput): ViewProjection {
  const frame = input.frame ?? DRAWING_VIEW_FRAMES[input.orientation];
  const project = (x: number, y: number, z: number) =>
    [
      dot(frame.x, x, y, z),
      dot(frame.up, x, y, z),
      dot(frame.direction, x, y, z)
    ] as const;
  // D03: a body the kernel could not cut exactly is cut here, from its
  // tessellation (approximate). Its silhouettes still come from the whole
  // body, clipped like its edges: a cut adds outline, never silhouette.
  const bodies: ProjectionBodyInput[] = input.bodies.map((body) =>
    body.clip ? clipBodyToSection(body, body.clip, frame) : body
  );

  /** Each body's triangles, indexed on their own: see `OcclusionIndex`. */
  const bodyTriangles: Triangle[][] = [];
  const bounds = {
    minU: Infinity,
    minV: Infinity,
    maxU: -Infinity,
    maxV: -Infinity
  };
  // Every scale that only absorbs float noise is the body's own: bodies far
  // apart (along the view or across it) must not coarsen each other.
  const scales = bodies.map(bodyDiagonal);
  const welds = bodies.map((body, bodyIndex) =>
    weldQuantum(body, scales[bodyIndex]!)
  );
  const meshes = bodies.map((body, bodyIndex) =>
    analyzeMesh(body, welds[bodyIndex]!)
  );
  const sags = bodies.map((body, bodyIndex) =>
    triangleSag(body, meshes[bodyIndex])
  );
  bodies.forEach((body, bodyIndex) => {
    const { vertices, indices } = body;
    const sag = sags[bodyIndex]!;
    const triangles: Triangle[] = [];
    bodyTriangles.push(triangles);
    for (let t = 0; t + 2 < indices.length; t += 3) {
      const [u0, v0, d0] = project(
        vertices[indices[t]! * 3]!,
        vertices[indices[t]! * 3 + 1]!,
        vertices[indices[t]! * 3 + 2]!
      );
      const [u1, v1, d1] = project(
        vertices[indices[t + 1]! * 3]!,
        vertices[indices[t + 1]! * 3 + 1]!,
        vertices[indices[t + 1]! * 3 + 2]!
      );
      const [u2, v2, d2] = project(
        vertices[indices[t + 2]! * 3]!,
        vertices[indices[t + 2]! * 3 + 1]!,
        vertices[indices[t + 2]! * 3 + 2]!
      );
      bounds.minU = Math.min(bounds.minU, u0, u1, u2);
      bounds.maxU = Math.max(bounds.maxU, u0, u1, u2);
      bounds.minV = Math.min(bounds.minV, v0, v1, v2);
      bounds.maxV = Math.max(bounds.maxV, v0, v1, v2);
      const area = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
      // Edge-on triangles cover no area and cannot hide anything. Judged by
      // the triangle's smallest altitude against roundoff at its own
      // coordinates, not by its aspect ratio: a face-on plate 10^9 long and
      // 0.01 wide is a real occluder however thin its triangles.
      const longest = Math.sqrt(
        Math.max(
          (u1 - u0) ** 2 + (v1 - v0) ** 2,
          (u2 - u1) ** 2 + (v2 - v1) ** 2,
          (u0 - u2) ** 2 + (v0 - v2) ** 2
        )
      );
      const reach = Math.max(
        Math.abs(u0),
        Math.abs(v0),
        Math.abs(u1),
        Math.abs(v1),
        Math.abs(u2),
        Math.abs(v2)
      );
      if (!(Math.abs(area) > longest * reach * EDGE_ON_ALTITUDE)) continue;
      // The floor absorbs only float noise: display meshes are float32, so
      // a vertex is good to a few units in the last place of its own
      // coordinates. Neither the body's size nor the triangle's sets it: a
      // large plate must still hide an edge a hair behind it. Depth takes
      // the noise of the coordinates along the view direction, plus the
      // in-plane noise times how steeply the face recedes — a face square to
      // the view far along the page is as exact as one at the origin.
      const largest = [0, 0, 0];
      for (let k = 0; k < 3; k += 1)
        for (let c = 0; c < 3; c += 1)
          largest[c] = Math.max(
            largest[c]!,
            Math.abs(vertices[indices[t + k]! * 3 + c]!)
          );
      // Each projected coordinate's noise: the world coordinates' noise,
      // weighted by how much of each that axis takes.
      const noiseAlong = (axis: { x: number; y: number; z: number }) =>
        Math.abs(axis.x) * largest[0]! +
        Math.abs(axis.y) * largest[1]! +
        Math.abs(axis.z) * largest[2]!;
      const depthNoise = noiseAlong(frame.direction);
      const across = Math.max(noiseAlong(frame.x), noiseAlong(frame.up));
      const eu = u1 - u0;
      const ev = v1 - v0;
      const ed = d1 - d0;
      const fu = u2 - u0;
      const fv = v2 - v0;
      const fd = d2 - d0;
      // |∇d| over the page: the in-plane part of the normal over its depth part.
      const slope =
        Math.hypot(ev * fd - ed * fv, ed * fu - eu * fd) / Math.abs(area);
      const floor = (depthNoise + slope * across) * FLOAT32_NOISE;
      triangles.push({
        u0,
        v0,
        d0,
        u1,
        v1,
        d1,
        u2,
        v2,
        d2,
        area,
        tol: Math.max(floor, 1e-12) + sag[t / 3]!
      });
    }
  });

  // Each line keeps its body's scale: a cutoff for degenerate or sliver
  // output must not grow with empty paper between bodies far apart.
  const lines: {
    points: number[];
    scale: number;
    silhouette: boolean;
    curve?: EdgeCurve | null;
  }[] = [];
  bodies.forEach((body, bodyIndex) => {
    const scale = scales[bodyIndex]!;
    const source = input.bodies[bodyIndex]!;
    // A body cut here has edges of its own making: no curve is known.
    const curves = source.clip ? undefined : source.edgeCurves;
    body.edges.forEach((edge, edgeIndex) =>
      lines.push({
        points: Array.from(edge),
        scale,
        silhouette: false,
        curve: curves?.[edgeIndex] ?? null
      })
    );
    if (source.clip) {
      const { normal: n, depth } = source.clip;
      const distance = (p: readonly [number, number, number]) =>
        n.x * p[0] + n.y * p[1] + n.z * p[2] - depth;
      for (const silhouette of bodySilhouettes(
        source,
        frame,
        weldQuantum(source, bodyDiagonal(source))
      ))
        for (const piece of clipPolyline(silhouette.points, distance))
          lines.push({ points: Array.from(piece), scale, silhouette: true });
      return;
    }
    for (const silhouette of bodySilhouettes(
      body,
      frame,
      welds[bodyIndex]!,
      meshes[bodyIndex],
      sags[bodyIndex]
    ))
      lines.push({ points: silhouette.points, scale, silhouette: true });
  });
  for (const { points: line } of lines)
    for (let i = 0; i + 2 < line.length; i += 3) {
      const [u, v] = project(line[i]!, line[i + 1]!, line[i + 2]!);
      bounds.minU = Math.min(bounds.minU, u);
      bounds.maxU = Math.max(bounds.maxU, u);
      bounds.minV = Math.min(bounds.minV, v);
      bounds.maxV = Math.max(bounds.maxV, v);
    }
  const hatch = sectionHatch(bodies, project);
  if (!Number.isFinite(bounds.minU))
    return {
      visible: [],
      hidden: [],
      hiddenSources: new Uint32Array(0),
      hiddenCurves: new Int32Array(0),
      hiddenCurveShapes: new Float64Array(0),
      bounds: null,
      edgeRuns: { visible: [], hidden: [] },
      ...(hatch ? { hatch } : {})
    };

  // Footprint slack: roundoff, at 10^-12 of the coordinates.
  const grid = new OcclusionIndex(bodyTriangles, 1e-12);
  // Thresholds on drawn (projected) lines scale with what is drawn.
  const span = Math.max(
    Math.hypot(bounds.maxU - bounds.minU, bounds.maxV - bounds.minV),
    1e-9
  );
  const hiddenAt = (x: number, y: number, z: number): boolean => {
    const [u, v, d] = project(x, y, z);
    return grid.occluded(u, v, d);
  };

  const visible: Float64Array[] = [];
  const hidden: Float64Array[] = [];
  const edgeVisible: Float64Array[] = [];
  const edgeHidden: Float64Array[] = [];
  /** The entry of `lines` each line of `hidden` is a piece of. */
  const hiddenLine: number[] = [];
  let lineIndex = 0;
  let fromSilhouette = false;
  const emit = (points: number[], isHidden: boolean, scale: number) => {
    if (points.length < 6) return;
    let length = 0;
    for (let i = 3; i < points.length; i += 3)
      length += Math.hypot(
        points[i]! - points[i - 3]!,
        points[i + 1]! - points[i - 2]!,
        points[i + 2]! - points[i - 1]!
      );
    if (length <= scale * 1e-9) return;
    if (isHidden && !input.hiddenLines) return;
    const flat = new Float64Array((points.length / 3) * 2);
    let drawn = 0;
    for (let i = 0, j = 0; i < points.length; i += 3, j += 2) {
      const [u, v] = project(points[i]!, points[i + 1]!, points[i + 2]!);
      flat[j] = u;
      flat[j + 1] = v;
      if (j > 0) drawn += Math.hypot(u - flat[j - 2]!, v - flat[j - 1]!);
    }
    // An edge running along the view direction projects to a point.
    if (drawn <= scale * 1e-9) return;
    (isHidden ? hidden : visible).push(flat);
    if (isHidden) hiddenLine.push(lineIndex);
    if (!fromSilhouette) (isHidden ? edgeHidden : edgeVisible).push(flat);
  };

  // Corner artifacts shorter than this, in projection, take their
  // neighbours' state: where an edge meets a face's plane at its own end,
  // the occlusion tolerance leaves a sliver that is neither clearly in front
  // nor behind, and no drawing wants it. The cutoff is the line's own body's.
  for (const [index, { points: line, scale, silhouette }] of lines.entries()) {
    lineIndex = index;
    fromSilhouette = silhouette;
    const minPiece = scale * 1e-4;
    const count = Math.floor(line.length / 3);
    if (count < 2) continue;
    const point = (index: number, f: number) => [
      line[index * 3]! + (line[index * 3 + 3]! - line[index * 3]!) * f,
      line[index * 3 + 1]! + (line[index * 3 + 4]! - line[index * 3 + 1]!) * f,
      line[index * 3 + 2]! + (line[index * 3 + 5]! - line[index * 3 + 2]!) * f
    ];
    // The line as points with one state per span between them. Visibility
    // changes only where a projected segment crosses an occluding
    // triangle's edge or occlusion threshold, so those cuts split it exactly
    // and each span is classified once, however narrow the occluder.
    const points: number[] = [line[0]!, line[1]!, line[2]!];
    /** What each point is: one of the line's own vertices, or a cut. */
    const kinds: CutKind[] = ['end'];
    const spans: boolean[] = [];
    for (let s = 0; s < count - 1; s += 1) {
      const [au, av, ad] = project(
        line[s * 3]!,
        line[s * 3 + 1]!,
        line[s * 3 + 2]!
      );
      const [bu, bv, bd] = project(
        line[s * 3 + 3]!,
        line[s * 3 + 4]!,
        line[s * 3 + 5]!
      );
      // Cuts closer than float noise collapse into one; the segment's own
      // end always survives, so the line keeps every one of its vertices.
      const cuts: { t: number; kind: CutKind }[] = [
        { t: 0, kind: s === 0 ? 'end' : 'vertex' }
      ];
      // A depth cut is a corner cut only when the line's own end lies on the
      // plane that made it: the face at that end. Any other occluder's
      // threshold bounds a real interval, however short.
      const found: { t: number; kind: CutKind }[] = grid
        .crossings(au, av, ad, bu, bv, bd)
        .map(({ t, depth, onA, onB }) => ({
          t,
          kind: !depth
            ? 'edge'
            : (s === 0 && onA) || (s === count - 2 && onB)
              ? 'corner'
              : 'depth'
        }));
      // Only the line's own two ends are B-rep edge ends; the samples between
      // are just points along a curve.
      found.push({ t: 1, kind: s === count - 2 ? 'end' : 'vertex' });
      for (const cut of found) {
        const last = cuts.at(-1)!;
        if (cut.t - last.t > 1e-12) cuts.push(cut);
        else if (cut.kind === 'vertex' || cut.kind === 'end')
          cuts[cuts.length - 1] = cut;
        // Coincident cuts: a footprint crossing outranks a depth one, and
        // the face at the line's end outranks other triangles of its plane
        // that do not touch the end.
        else if (
          cut.kind === 'edge' &&
          (last.kind === 'depth' || last.kind === 'corner')
        )
          last.kind = 'edge';
        else if (cut.kind === 'corner' && last.kind === 'depth')
          last.kind = 'corner';
      }
      for (let k = 0; k + 1 < cuts.length; k += 1) {
        const t0 = cuts[k]!.t;
        const t1 = cuts[k + 1]!.t;
        const [x, y, z] = point(s, (t0 + t1) / 2);
        spans.push(hiddenAt(x!, y!, z!));
        const [ex, ey, ez] = point(s, t1);
        points.push(ex!, ey!, ez!);
        kinds.push(cuts[k + 1]!.kind);
      }
    }
    if (spans.length === 0) continue;
    // Group spans into pieces of one state, then let each short piece take
    // the state before it (or after it, at the start of the line).
    const spanLength = (index: number) => {
      const [u0, v0] = project(
        points[index * 3]!,
        points[index * 3 + 1]!,
        points[index * 3 + 2]!
      );
      const [u1, v1] = project(
        points[index * 3 + 3]!,
        points[index * 3 + 4]!,
        points[index * 3 + 5]!
      );
      return Math.hypot(u1 - u0, v1 - v0);
    };
    const pieces: {
      from: number;
      to: number;
      hidden: boolean;
      length: number;
    }[] = [];
    spans.forEach((hidden, index) => {
      const last = pieces.at(-1);
      if (last && last.hidden === hidden) {
        last.to = index + 1;
        last.length += spanLength(index);
      } else
        pieces.push({
          from: index,
          to: index + 1,
          hidden,
          length: spanLength(index)
        });
    });
    // Only a corner artifact merges: a short piece between one of the
    // line's two ends and an occlusion-threshold cut, where the edge meets
    // the plane of a face at its own end. A piece beside an interior sample
    // of a curved edge, or bounded by an occluder's footprint, is a real
    // interval, however short.
    if (pieces.length > 1)
      pieces.forEach((piece, index) => {
        if (piece.length >= minPiece) return;
        const ends = [kinds[piece.from], kinds[piece.to]];
        if (!(ends.includes('end') && ends.includes('corner'))) return;
        const neighbour = pieces[index - 1] ?? pieces[index + 1];
        if (neighbour) piece.hidden = neighbour.hidden;
      });
    let start = 0;
    for (let index = 0; index < pieces.length; index += 1) {
      const next = pieces[index + 1];
      if (next && next.hidden === pieces[index]!.hidden) continue;
      const from = pieces[start]!.from;
      const to = pieces[index]!.to;
      // A run keeps its ends and the line's own vertices; cuts merged into
      // its middle are collinear with their neighbours.
      const run: number[] = [];
      for (let p = from; p <= to; p += 1)
        if (
          p === from ||
          p === to ||
          kinds[p] === 'vertex' ||
          kinds[p] === 'end'
        )
          run.push(points[p * 3]!, points[p * 3 + 1]!, points[p * 3 + 2]!);
      emit(run, pieces[index]!.hidden, scale);
      start = index + 1;
    }
  }
  // The edge runs' hidden lines are the same arrays as the edges' entries
  // in `hidden`: each is reconciled with the visible lines once, and the
  // edge runs take copies of its pieces, keeping buffers of their own.
  const reconcile = coincidentHiddenFilter(visible, span * 1e-6);
  const kept = new Map<Float64Array, Float64Array[]>();
  const keptOf = (line: Float64Array) => {
    let pieces = kept.get(line);
    if (!pieces) {
      pieces = reconcile(line);
      kept.set(line, pieces);
    }
    return pieces;
  };
  // Each kept piece of a hidden line is still a piece of that line's edge,
  // and lies on that edge's curve.
  const curves = projectedCurveClasses(lines, frame, Math.max(...scales));
  const keptHidden: Float64Array[] = [];
  const keptSources: number[] = [];
  const keptCurves: number[] = [];
  hidden.forEach((line, index) => {
    for (const piece of keptOf(line)) {
      keptHidden.push(piece);
      keptSources.push(hiddenLine[index]!);
      keptCurves.push(curves.classOf[hiddenLine[index]!]!);
    }
  });
  return {
    visible,
    hidden: keptHidden,
    hiddenSources: Uint32Array.from(keptSources),
    hiddenCurves: Int32Array.from(keptCurves),
    hiddenCurveShapes: curves.shapes,
    bounds,
    edgeRuns: {
      visible: edgeVisible,
      hidden: edgeHidden.flatMap((line) =>
        visible.length === 0
          ? [line]
          : keptOf(line).map((piece) => piece.slice())
      )
    },
    ...(hatch ? { hatch } : {})
  };
}

/** The projected triangles of every body's cut faces, or undefined. */
function sectionHatch(
  bodies: readonly ProjectionBodyInput[],
  project: (
    x: number,
    y: number,
    z: number
  ) => readonly [number, number, number]
): Float64Array | undefined {
  if (!bodies.some((body) => body.cutFaces)) return undefined;
  const out: number[] = [];
  for (const body of bodies) {
    if (!body.cutFaces || !body.faces) continue;
    const { vertices, indices } = body;
    for (const index of body.cutFaces) {
      const face = body.faces[index];
      if (!face) continue;
      const end = (face.triangleStart + face.triangleCount) * 3;
      for (let t = face.triangleStart * 3; t < end; t += 1) {
        const v = indices[t]! * 3;
        const [u, w] = project(
          vertices[v]!,
          vertices[v + 1]!,
          vertices[v + 2]!
        );
        out.push(u, w);
      }
    }
  }
  return new Float64Array(out);
}

/**
 * Hidden lines with the stretches that lie on a visible line removed, within
 * `tolerance` model units. A box's back edges coincide with its front outline
 * in a principal view; drafting draws the visible line and omits the hidden
 * one under it. Each hidden segment loses exactly the intervals that
 * collinear visible segments cover, so a gap in the visible outline of any
 * width keeps its piece of the hidden line.
 */
/** Maximum retained segment/cell references in one view's coincidence index. */
const MAX_SEGMENT_GRID_ENTRIES = 4_000_000;

class SegmentBudgetError extends Error {
  constructor() {
    super(
      'Drawing view exceeds its projection memory budget; show fewer bodies or choose another view.'
    );
  }
}

/** The box around the given segments (offsets into a flat u0 v0 u1 v1 list). */
function segmentsBox(
  segments: readonly number[],
  members: readonly number[]
): { minU: number; minV: number; maxU: number; maxV: number } {
  const box = {
    minU: Infinity,
    minV: Infinity,
    maxU: -Infinity,
    maxV: -Infinity
  };
  for (const s of members) {
    box.minU = Math.min(box.minU, segments[s]!, segments[s + 2]!);
    box.maxU = Math.max(box.maxU, segments[s]!, segments[s + 2]!);
    box.minV = Math.min(box.minV, segments[s + 1]!, segments[s + 3]!);
    box.maxV = Math.max(box.maxV, segments[s + 1]!, segments[s + 3]!);
  }
  return box;
}

/**
 * Line segments filed under the grid cells they cross, refined where dense
 * like `OcclusionGrid`: a cell holding more than `CELL_SPLIT_LOAD` segments
 * gets a finer grid over what it holds. Cells are never smaller than the
 * farthest its segments can count as coincident (`reach`), so a query that
 * takes each crossed cell's neighbours finds every segment that close; a
 * wide view's tolerance never coarsens a cluster of short segments.
 * Exported for tests.
 */
export class SegmentGrid {
  private readonly cells: number[][];
  /** Entries held here and in every kept refinement. */
  private retained = 0;
  private readonly children: (SegmentGrid | undefined)[];
  private readonly size: number;
  private readonly cellU: number;
  private readonly cellV: number;
  /**
   * The farthest any of its segments can count as coincident: each pair is
   * judged within the view tolerance and a millionth of the shorter
   * segment, so short segments reach no further than that however wide the
   * view. Cells are never smaller than this, and a query's neighbouring
   * cells cover it.
   */
  private readonly reach: number;

  constructor(
    private readonly segments: readonly number[],
    members: readonly number[],
    private readonly box: {
      minU: number;
      minV: number;
      maxU: number;
      maxV: number;
    },
    tolerance: number,
    entryBudget = MAX_SEGMENT_GRID_ENTRIES,
    level = 0
  ) {
    if (!Number.isSafeInteger(entryBudget) || entryBudget < 0)
      throw new Error('Invalid drawing projection memory budget.');
    // Retained segment/cell references are bounded like the occlusion
    // index's: long segments crossing many cells, and refined levels, all
    // draw on one allowance.
    const entryLimit = Math.min(entryBudget, MAX_SEGMENT_GRID_ENTRIES);
    let reach = 0;
    for (const s of members)
      reach = Math.max(
        reach,
        Math.min(
          tolerance,
          LOCAL_COINCIDENCE *
            Math.hypot(
              segments[s + 2]! - segments[s]!,
              segments[s + 3]! - segments[s + 1]!
            )
        )
      );
    this.reach = reach;
    this.size = Math.max(
      8,
      Math.min(256, Math.ceil(Math.sqrt(members.length)))
    );
    this.cellU = Math.max((box.maxU - box.minU) / this.size, reach, 1e-12);
    this.cellV = Math.max((box.maxV - box.minV) / this.size, reach, 1e-12);
    this.cells = Array.from({ length: this.size * this.size }, () => []);
    let entries = 0;
    for (const s of members) {
      const keys = new Set(
        this.cellsAlong(
          segments[s]!,
          segments[s + 1]!,
          segments[s + 2]!,
          segments[s + 3]!,
          0
        )
      );
      if (keys.size > entryLimit - entries) throw new SegmentBudgetError();
      entries += keys.size;
      for (const key of keys) this.cells[key]!.push(s);
    }
    this.retained = entries;
    this.children = new Array<SegmentGrid | undefined>(this.cells.length);
    if (level >= MAX_GRID_LEVEL) return;
    this.cells.forEach((cell, key) => {
      if (cell.length <= CELL_SPLIT_LOAD) return;
      const i = key % this.size;
      const j = Math.floor(key / this.size);
      const held = segmentsBox(segments, cell);
      const build = () =>
        new SegmentGrid(
          segments,
          cell,
          {
            minU: Math.max(held.minU, box.minU + i * this.cellU),
            minV: Math.max(held.minV, box.minV + j * this.cellV),
            maxU: Math.min(held.maxU, box.minU + (i + 1) * this.cellU),
            maxV: Math.min(held.maxV, box.minV + (j + 1) * this.cellV)
          },
          tolerance,
          entryLimit - this.retained,
          level + 1
        );
      // A refinement the allowance cannot hold is simply not made: the
      // coarser cell still answers, only more slowly.
      let child: SegmentGrid;
      try {
        child = build();
      } catch (error) {
        if (error instanceof SegmentBudgetError) return;
        throw error;
      }
      if (
        child.maxCellLoad <= cell.length / 2 &&
        child.entryCount <= cell.length * 4
      ) {
        this.children[key] = child;
        this.retained += child.retained;
      }
    });
  }

  /** Every retained entry, refined levels included; for tests. */
  get retainedEntries(): number {
    return this.retained;
  }

  /** How many segment entries the finest cells hold; for tests. */
  get entryCount(): number {
    return this.cells.reduce(
      (sum, cell, key) => sum + (this.children[key]?.entryCount ?? cell.length),
      0
    );
  }

  /** The most segments any one finest cell holds; for tests. */
  get maxCellLoad(): number {
    return this.cells.reduce(
      (most, cell, key) =>
        Math.max(most, this.children[key]?.maxCellLoad ?? cell.length),
      0
    );
  }

  /**
   * The cells segment a→b crosses, after clipping it to the grid's box
   * widened by `reach`: a segment outside the box crosses none, and one
   * partly outside walks only its part over the box.
   */
  private cellsAlong(
    au: number,
    av: number,
    bu: number,
    bv: number,
    reach: number
  ): number[] {
    const margin =
      reach +
      Math.max(
        this.box.maxU - this.box.minU,
        this.box.maxV - this.box.minV,
        1e-12
      ) *
        1e-9;
    const clipped = clipToBox(au, av, bu, bv, {
      minU: this.box.minU - margin,
      minV: this.box.minV - margin,
      maxU: this.box.maxU + margin,
      maxV: this.box.maxV + margin
    });
    if (!clipped) return [];
    const [t0, t1] = clipped;
    const du = bu - au;
    const dv = bv - av;
    return gridCellsAlong(
      (au + du * t0 - this.box.minU) / this.cellU,
      (av + dv * t0 - this.box.minV) / this.cellV,
      (au + du * t1 - this.box.minU) / this.cellU,
      (av + dv * t1 - this.box.minV) / this.cellV,
      this.size
    );
  }

  /** Adds every segment that may lie within the tolerance of a→b. */
  query(
    au: number,
    av: number,
    bu: number,
    bv: number,
    out: Set<number>,
    visited: Set<SegmentGrid>
  ): void {
    if (visited.has(this)) return;
    visited.add(this);
    const clamp = (value: number) =>
      Math.min(this.size - 1, Math.max(0, value));
    const seen = new Set<number>();
    for (const cell of this.cellsAlong(au, av, bu, bv, this.reach)) {
      // The tolerance band can reach one cell further either side.
      const ci = cell % this.size;
      const cj = Math.floor(cell / this.size);
      for (let j = cj - 1; j <= cj + 1; j += 1)
        for (let i = ci - 1; i <= ci + 1; i += 1) {
          const key = clamp(j) * this.size + clamp(i);
          if (seen.has(key)) continue;
          seen.add(key);
          const child = this.children[key];
          if (child) child.query(au, av, bu, bv, out, visited);
          else for (const s of this.cells[key]!) out.add(s);
        }
    }
  }
}

/** Coincidence tolerance per unit length of the lines compared. */
const LOCAL_COINCIDENCE = 1e-6;

export function dropCoincidentHidden(
  hidden: Float64Array[],
  visible: Float64Array[],
  tolerance: number
): Float64Array[] {
  if (hidden.length === 0 || visible.length === 0) return hidden;
  return hidden.flatMap(coincidentHiddenFilter(visible, tolerance));
}

/**
 * `dropCoincidentHidden` for one hidden line at a time, indexing the visible
 * lines once for every line it is asked about.
 */
function coincidentHiddenFilter(
  visible: Float64Array[],
  tolerance: number
): (line: Float64Array) => Float64Array[] {
  if (visible.length === 0) return (line) => [line];
  const segments: number[] = [];
  for (const line of visible)
    for (let i = 2; i + 1 < line.length; i += 2)
      segments.push(line[i - 2]!, line[i - 1]!, line[i]!, line[i + 1]!);
  const members: number[] = [];
  for (let s = 0; s < segments.length; s += 4) members.push(s);
  // Each visible segment is filed under the cells it crosses (an exact
  // walk, like the occlusion grid), not its whole bounding box, in a grid
  // that refines its dense cells: compact bodies far apart keep cells of
  // their own size.
  const grid = new SegmentGrid(
    segments,
    members,
    segmentsBox(segments, members),
    tolerance
  );

  /** The parts of segment p→q no collinear visible segment covers, as [t0, t1]. */
  const uncovered = (
    pu: number,
    pv: number,
    qu: number,
    qv: number
  ): [number, number][] => {
    const du = qu - pu;
    const dv = qv - pv;
    const length = Math.hypot(du, dv);
    // A point is not a line; anything longer is judged by its coverage.
    if (length === 0) return [];
    const candidates = new Set<number>();
    grid.query(pu, pv, qu, qv, candidates, new Set());
    /** Covered intervals, each with its covering segment's own coincidence distance. */
    const covered: [number, number, number][] = [];
    for (const s of candidates) {
      const ends = [
        [segments[s]!, segments[s + 1]!],
        [segments[s + 2]!, segments[s + 3]!]
      ] as const;
      // Collinear: both ends of the visible segment on the hidden one's line.
      const off = ends.map(
        ([u, v]) => Math.abs((u - pu) * dv - (v - pv) * du) / length
      );
      // How close counts as the same line is the compared segments' own
      // business: a view-wide figure would let a unit-sized body's parallel
      // edges merge when another body sits far across the sheet.
      const visibleLength = Math.hypot(
        segments[s + 2]! - segments[s]!,
        segments[s + 3]! - segments[s + 1]!
      );
      // The shorter of the two sets it: a long visible line must not make a
      // short hidden edge beside it look like the same line.
      const near = Math.min(
        tolerance,
        LOCAL_COINCIDENCE * Math.min(length, visibleLength)
      );
      if (off[0]! > near || off[1]! > near) continue;
      const t = ends.map(
        ([u, v]) => ((u - pu) * du + (v - pv) * dv) / (length * length)
      );
      // Exact extent: a hidden piece that only meets a visible one end to
      // end (the same edge turning hidden) loses nothing.
      const t0 = Math.max(0, Math.min(t[0]!, t[1]!));
      const t1 = Math.min(1, Math.max(t[0]!, t[1]!));
      if (t1 > t0) covered.push([t0, t1, near]);
    }
    // Nothing covers it: the whole segment stays, however short.
    if (covered.length === 0) return [[0, 1]];
    covered.sort((a, b) => a[0] - b[0]);
    // Between or beside coverage, a gap no longer than the coincidence
    // distance of the coverage on either side of it is the same line, not a
    // gap: judged by those visible segments, not by the whole hidden one,
    // whose length says nothing about a small opening in its outline.
    const gaps: [number, number][] = [];
    let at = 0;
    let atNear = Infinity;
    for (const [t0, t1, near] of covered) {
      if ((t0 - at) * length > Math.min(atNear, near)) gaps.push([at, t0]);
      if (t1 > at) {
        at = t1;
        atNear = near;
      }
    }
    if ((1 - at) * length > atNear) gaps.push([at, 1]);
    return gaps;
  };

  return (line) => {
    const out: Float64Array[] = [];
    let run: number[] = [];
    const flush = () => {
      if (run.length >= 4) out.push(Float64Array.from(run));
      run = [];
    };
    /** Whether the run reaches the polyline vertex the next segment starts at. */
    let atVertex = false;
    for (let i = 2; i + 1 < line.length; i += 2) {
      const pu = line[i - 2]!;
      const pv = line[i - 1]!;
      const qu = line[i]!;
      const qv = line[i + 1]!;
      const pieces = uncovered(pu, pv, qu, qv);
      for (const [t0, t1] of pieces) {
        const au = pu + (qu - pu) * t0;
        const av = pv + (qv - pv) * t0;
        const bu = pu + (qu - pu) * t1;
        const bv = pv + (qv - pv) * t1;
        // Continue the run only across the vertex both pieces actually
        // share; any covered stretch between them, however short, is a gap.
        if (!(atVertex && t0 === 0)) {
          flush();
          run.push(au, av);
        }
        run.push(bu, bv);
        atVertex = false;
      }
      atVertex = pieces.at(-1)?.[1] === 1;
    }
    flush();
    return out;
  };
}
