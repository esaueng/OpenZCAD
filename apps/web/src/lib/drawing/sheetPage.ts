import {
  type DrawingViewFrame,
  DRAWING_SCALE_PRESETS,
  DRAWING_VIEW_FRAMES,
  DRAWING_VIEW_ORIENTATIONS,
  drawingPaperMm,
  drawingPaperPerModelUnit,
  drawingFreeSectionLine,
  drawingEffectiveSectionSteps,
  drawingSectionLine,
  drawingViewAlignment,
  drawingViewFrame,
  formatDrawingScale,
  projectToView,
  type DrawingSheet,
  type DrawingView,
  type DrawingViewId,
  type DrawingViewOrientation,
  type UnitSystem,
  drawingViewOrientationLabel
} from '@openzcad/shared';
import {
  HIDDEN_CURVE_CIRCLE,
  HIDDEN_CURVE_STRIDE,
  type ViewProjection
} from './projectView';
import {
  cosmeticThreadStrokes,
  type ViewCosmeticThreads
} from './cosmeticThreads';

/**
 * One sheet laid out on paper: the single page model the on-screen preview,
 * the SVG writer and the PDF writer all draw, so the three cannot disagree.
 *
 * Paper coordinates are millimetres with the origin at the bottom-left corner
 * and y up, the way PDF measures a page. A view's projected (u, v) model
 * coordinates land at `centerMm + (u − cu, v − cv) · scale · mm-per-unit`,
 * where (cu, cv) is the centre of the view's projected extent: `centerMm` is
 * where the middle of the view sits, so a view does not jump when the part is
 * far from the world origin.
 */

export type SheetStrokeKind =
  | 'visible'
  | 'hidden'
  | 'border'
  | 'thin'
  | 'dimension'
  /** D03 section hatching. */
  | 'hatch'
  /** D03 cutting-plane line: thin long-dash-dot across the view. */
  | 'chain'
  /** D03 the cutting-plane line's thick ends. */
  | 'cutting';

export interface SheetStroke {
  kind: SheetStrokeKind;
  /** Flat `[x0, y0, x1, y1, …]` paper millimetres. */
  points: number[];
  closed?: boolean;
  /** Filled rather than outlined (dimension arrowheads); implies closed. */
  filled?: boolean;
  /**
   * #2877: a view's line that bends on the paper: a curved edge or
   * silhouette sampled to the display tolerance (`polylineBendsOnPaper`).
   * Every writer draws it as straight segments; an export that keeps
   * geometry (DXF, SVG) says so (`sheetSampledCurveCount`).
   */
  sampled?: true;
}

/**
 * How far off one straight line, in paper millimetres, a view's line must
 * stray to be a curve: the SVG writes a thousandth of a millimetre, so a
 * smaller bend never reaches a file, and it sits well above the rounding a
 * straight edge's samples carry.
 */
const SAMPLED_BEND_MM = 1e-3;

/** The points of a flat `[x0, y0, …]` line, repeated points dropped. */
function distinctPoints(points: readonly number[]): {
  xs: number[];
  ys: number[];
} {
  const xs: number[] = [];
  const ys: number[] = [];
  for (let i = 0; i + 1 < points.length; i += 2) {
    const x = points[i]!;
    const y = points[i + 1]!;
    const last = xs.length - 1;
    if (last >= 0 && Math.hypot(x - xs[last]!, y - ys[last]!) <= 1e-9) continue;
    xs.push(x);
    ys.push(y);
  }
  return { xs, ys };
}

/**
 * #2877: whether flat `[x0, y0, x1, y1, …]` paper points leave the straight
 * line through them by more than `SAMPLED_BEND_MM`, measured from the line
 * through the first point and the point farthest from it (which a closed
 * curve, first point repeated last, has too). A projected view line is one
 * edge's or one silhouette's: a straight edge projects straight, so a line
 * that bends is a curve written as its chords. The one exception, a mesh
 * section's cut outline across flat faces, whose corners bend it, the
 * projection names (`ViewProjection.visibleStraight`). Linear in the points.
 */
export function polylineBendsOnPaper(points: readonly number[]): boolean {
  const { xs, ys } = distinctPoints(points);
  const count = xs.length;
  if (count < 3) return false;
  let far = 0;
  let farDistance = 0;
  for (let i = 1; i < count; i += 1) {
    const distance = Math.hypot(xs[i]! - xs[0]!, ys[i]! - ys[0]!);
    if (distance > farDistance) {
      farDistance = distance;
      far = i;
    }
  }
  if (farDistance <= SAMPLED_BEND_MM) return false;
  const dx = (xs[far]! - xs[0]!) / farDistance;
  const dy = (ys[far]! - ys[0]!) / farDistance;
  for (let i = 1; i < count; i += 1)
    if (
      Math.abs((xs[i]! - xs[0]!) * dy - (ys[i]! - ys[0]!) * dx) >
      SAMPLED_BEND_MM
    )
      return true;
  return false;
}

/**
 * A view's line as a stroke, marked when it is a sampled curve (#2877):
 * when it bends, unless the projection says it is straight-sided.
 */
function viewStroke(
  kind: 'visible' | 'hidden',
  points: number[],
  closed?: boolean,
  straightSided?: boolean
): SheetStroke {
  return {
    kind,
    points,
    ...(closed ? { closed: true as const } : {}),
    ...(!straightSided && polylineBendsOnPaper(points)
      ? { sampled: true as const }
      : {})
  };
}

export interface SheetText {
  x: number;
  y: number;
  /** Cap-to-baseline size in millimetres. */
  sizeMm: number;
  text: string;
  bold?: boolean;
  /** Which part of the text sits at (x, y); absent is its start. */
  align?: 'middle' | 'end';
  /** Counter-clockwise turn of the baseline about (x, y), in degrees. */
  angleDeg?: number;
}

/**
 * D02 (v92): a picture on the page, its lower-left corner at (x, y) in paper
 * millimetres (y up), stretched to `width` × `height` (the picture's own
 * aspect). The pixels are the reference image's bytes, by checksum: a writer
 * is handed them, the page model never holds them.
 */
export interface SheetImage {
  x: number;
  y: number;
  width: number;
  height: number;
  checksumSha256: string;
  contentType: 'image/png' | 'image/jpeg';
}

export interface SheetPage {
  widthMm: number;
  heightMm: number;
  strokes: SheetStroke[];
  texts: SheetText[];
  /** D02 (v92): pictures, drawn beneath every stroke and text. */
  images?: SheetImage[];
  /**
   * D02 (schema v70): the sheet's own print weights, by stroke kind; absent
   * kinds (and a page without any) use {@link SHEET_STROKE_WIDTH_MM}.
   */
  strokeWidthsMm?: Partial<Record<SheetStrokeKind, number>>;
  /**
   * #2110: the approximate sections whose note found no place by the
   * section clear of the page's other marks. The page still draws each (the
   * sheet on screen goes on saying the section is approximate), over
   * whatever is there; an export of it is refused (`sectionNoteRefusal`).
   * Absent when every note has a place of its own.
   */
  crowdedSectionNotes?: { viewId: DrawingViewId; label: string }[];
  /** Views whose scale note found no clear place on the paper. */
  crowdedScaleNotes?: string[];
  /**
   * #2463: the views this page draws using the active configuration in
   * place of a pinned row that cannot be built, as the export the user
   * chose it for records them: printed on the sheet (`substitutionNote`)
   * and written into the file's metadata by each writer.
   */
  substitution?: readonly string[];
}

/** A page's print weight for `kind`. */
export function sheetStrokeWidthMm(
  page: Pick<SheetPage, 'strokeWidthsMm'>,
  kind: SheetStrokeKind
): number {
  return page.strokeWidthsMm?.[kind] ?? SHEET_STROKE_WIDTH_MM[kind];
}

/** Stroke weights in paper millimetres (ISO 128 0.35/0.25 pair). */
export const SHEET_STROKE_WIDTH_MM: Readonly<Record<SheetStrokeKind, number>> =
  {
    visible: 0.35,
    hidden: 0.25,
    border: 0.5,
    thin: 0.25,
    dimension: 0.25,
    hatch: 0.18,
    chain: 0.25,
    cutting: 0.7
  };
/** Hidden-line dash and gap, in paper millimetres. */
export const SHEET_HIDDEN_DASH_MM: readonly [number, number] = [3, 1.5];
/** ISO 128 long-dash-dot (type 04) for the cutting-plane line, in paper mm. */
export const SHEET_CHAIN_DASH_MM: readonly number[] = [12, 1.5, 0.5, 1.5];

/** Each stroke kind's dash pattern, in paper millimetres; absent is solid. */
export const SHEET_STROKE_DASH_MM: Readonly<
  Partial<Record<SheetStrokeKind, readonly number[]>>
> = { hidden: SHEET_HIDDEN_DASH_MM, chain: SHEET_CHAIN_DASH_MM };

/**
 * The order the preview and both writers draw stroke kinds in, back to
 * front. A page with no strokes of a kind writes nothing for it, so a sheet
 * without sections exports the same bytes as before D03.
 */
export const SHEET_STROKE_ORDER: readonly SheetStrokeKind[] = [
  'border',
  'thin',
  'hatch',
  'hidden',
  'visible',
  'chain',
  'cutting',
  'dimension'
];

export const SHEET_MARGIN_MM = 10;
export const TITLE_BLOCK_HEIGHT_MM = 32;
/** D02 (v94): the shop layout's height: the title and four rows. */
export const SHOP_TITLE_BLOCK_HEIGHT_MM = 52;

/** A sheet's title-block height, by its layout. */
function titleBlockHeight(sheet: Pick<DrawingSheet, 'titleBlockLayout'>) {
  return sheet.titleBlockLayout === 'shop'
    ? SHOP_TITLE_BLOCK_HEIGHT_MM
    : TITLE_BLOCK_HEIGHT_MM;
}
const TITLE_BLOCK_MAX_WIDTH_MM = 170;

/**
 * Advance widths per 1000 em of the base-14 Helvetica and Helvetica-Bold, from
 * the core fonts' metrics, for every character `sheetSafeText` keeps: U+0020–
 * U+007E, then U+00A0–U+00FF (WinAnsi matches Latin-1 there).
 */
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584,
  584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278,
  278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222,
  500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500,
  500, 334, 260, 334, 584, 278, 333, 556, 556, 556, 556, 260, 556, 333, 737,
  370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 556, 537, 278, 333,
  333, 365, 556, 834, 834, 834, 611, 667, 667, 667, 667, 667, 667, 1000, 722,
  667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778,
  584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556,
  889, 500, 556, 556, 556, 556, 278, 278, 278, 278, 556, 556, 556, 556, 556,
  556, 556, 584, 611, 556, 556, 556, 556, 500, 556, 500
];
const HELVETICA_BOLD_WIDTHS = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278,
  278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584,
  584, 611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611,
  833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333,
  278, 333, 584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278,
  556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556,
  500, 389, 280, 389, 584, 278, 333, 556, 556, 556, 556, 280, 556, 333, 737,
  370, 556, 584, 333, 737, 333, 400, 584, 333, 333, 333, 611, 556, 278, 333,
  333, 365, 556, 834, 834, 834, 611, 722, 722, 722, 722, 722, 722, 1000, 722,
  667, 667, 667, 667, 278, 278, 278, 278, 722, 722, 778, 778, 778, 778, 778,
  584, 778, 722, 722, 722, 722, 667, 667, 611, 556, 556, 556, 556, 556, 556,
  889, 556, 556, 556, 556, 556, 278, 278, 278, 278, 611, 611, 611, 611, 611,
  611, 611, 584, 611, 611, 611, 611, 611, 556, 611, 556
];

function glyphWidth(code: number, bold: boolean): number {
  const table = bold ? HELVETICA_BOLD_WIDTHS : HELVETICA_WIDTHS;
  const index =
    code >= 0x20 && code <= 0x7e
      ? code - 0x20
      : code >= 0xa0 && code <= 0xff
        ? code - 0xa0 + 95
        : -1;
  // Anything else is drawn as "?" (see sheetSafeText).
  return table[index] ?? table[0x3f - 0x20]!;
}

/**
 * Characters outside Latin-1 that engineering text often uses, mapped to the
 * Latin-1 stand-in a reader expects instead of "?": U+2300 DIAMETER SIGN
 * prints as Ø (the symbol diameter dimensions already use), typographic
 * dashes and the minus sign as a hyphen, curly quotes as straight ones.
 */
const SHEET_TEXT_STAND_INS: Readonly<Record<string, string>> = {
  '⌀': 'Ø', // diameter sign
  '∅': 'Ø', // empty set, often typed for a diameter
  '‐': '-', // hyphen
  '‑': '-', // non-breaking hyphen
  '‒': '-', // figure dash
  '–': '-', // en dash
  '—': '-', // em dash
  '−': '-', // minus sign
  '‘': "'",
  '’': "'",
  '“': '"',
  '”': '"',
  '…': '...',
  '≤': '<=',
  '≥': '>=',
  '≈': '~',
  '′': "'", // prime: feet, arc minutes
  '″': '"' // double prime: inches, arc seconds
};

function sheetPrintable(code: number): boolean {
  return (code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff);
}

/**
 * Sheet text is drawn in the PDF base-14 Helvetica, which every reader
 * supplies, so nothing is embedded. That font covers WinAnsi only: common
 * engineering symbols become their Latin-1 stand-in and anything else
 * becomes "?" here, before layout, so the preview, SVG and PDF show the
 * same characters.
 */
export function sheetSafeText(text: string): string {
  let out = '';
  for (const char of text.replace(/\s+/g, ' ').trim()) {
    const standIn = SHEET_TEXT_STAND_INS[char];
    if (standIn !== undefined) out += standIn;
    else out += sheetPrintable(char.codePointAt(0)!) ? char : '?';
  }
  return out;
}

/**
 * The distinct characters of `text` a sheet prints as "?", in order of first
 * appearance: what a text editor warns about before the text is placed.
 */
export function sheetUnprintableCharacters(text: string): string[] {
  const found = new Set<string>();
  for (const char of text.replace(/\s+/g, ' ')) {
    if (SHEET_TEXT_STAND_INS[char] !== undefined) continue;
    if (!sheetPrintable(char.codePointAt(0)!)) found.add(char);
  }
  return [...found];
}

export function textWidthMm(
  text: string,
  sizeMm: number,
  bold = false
): number {
  let units = 0;
  for (const char of text) units += glyphWidth(char.codePointAt(0)!, bold);
  // `sizeMm` is cap height; renderers convert it to font size by the same
  // 0.718 factor.
  return (units * (sizeMm / 0.718)) / 1000;
}

/** `text` cut with an ellipsis-free "..." so it fits `widthMm`. */
export function fitText(
  text: string,
  sizeMm: number,
  widthMm: number,
  bold = false
): string {
  if (textWidthMm(text, sizeMm, bold) <= widthMm) return text;
  let cut = text;
  while (cut.length > 0 && textWidthMm(`${cut}...`, sizeMm, bold) > widthMm)
    cut = cut.slice(0, -1);
  return cut.length > 0 ? `${cut.trimEnd()}...` : '';
}

export interface ViewExtent {
  minU: number;
  minV: number;
  maxU: number;
  maxV: number;
}

/** Projected extent of world points (xyz triples) in a view; null when empty. */
export function projectedExtent(
  orientation: DrawingViewOrientation,
  points: Iterable<ArrayLike<number>>,
  /** D03 (v81): an auxiliary view's own frame. */
  own?: DrawingViewFrame
): ViewExtent | null {
  const frame = own ?? DRAWING_VIEW_FRAMES[orientation];
  const extent = {
    minU: Infinity,
    minV: Infinity,
    maxU: -Infinity,
    maxV: -Infinity
  };
  for (const array of points)
    for (let i = 0; i + 2 < array.length; i += 3) {
      const { u, v } = projectToView(frame, {
        x: array[i]!,
        y: array[i + 1]!,
        z: array[i + 2]!
      });
      extent.minU = Math.min(extent.minU, u);
      extent.maxU = Math.max(extent.maxU, u);
      extent.minV = Math.min(extent.minV, v);
      extent.maxV = Math.max(extent.maxV, v);
    }
  return Number.isFinite(extent.minU) ? extent : null;
}

/**
 * Maps a view's model (u, v) to paper millimetres. A detail view (D03,
 * v78) is centred on its circle and drawn at its own scale.
 */
export function viewPageTransform(
  view: Pick<DrawingView, 'centerMm' | 'detail' | 'scale'>,
  extent: ViewExtent,
  sheet: Pick<DrawingSheet, 'scale'>,
  units: UnitSystem
): (u: number, v: number) => [number, number] {
  const detail = view.detail;
  const k = viewPaperPerModelUnit(view, sheet, units);
  const cu = detail ? detail.center.u : (extent.minU + extent.maxU) / 2;
  const cv = detail ? detail.center.v : (extent.minV + extent.maxV) / 2;
  return (u, v) => [
    view.centerMm.x + (u - cu) * k,
    view.centerMm.y + (v - cv) * k
  ];
}

export function effectiveViewScale(
  view: Pick<DrawingView, 'detail' | 'scale'>,
  sheet: Pick<DrawingSheet, 'scale'>
): DrawingSheet['scale'] {
  return view.detail?.scale ?? view.scale ?? sheet.scale;
}

/** The effective ratio's label when it differs from the sheet's ratio. */
export function differingViewScale(
  view: Pick<DrawingView, 'detail' | 'scale'>,
  sheet: Pick<DrawingSheet, 'scale'>
): string | null {
  const scale = effectiveViewScale(view, sheet);
  return scale.numerator * sheet.scale.denominator ===
    sheet.scale.numerator * scale.denominator
    ? null
    : formatDrawingScale(scale);
}

export function viewPaperPerModelUnit(
  view: Pick<DrawingView, 'detail' | 'scale'>,
  sheet: Pick<DrawingSheet, 'scale'>,
  units: UnitSystem
): number {
  return drawingPaperPerModelUnit(effectiveViewScale(view, sheet), units);
}

/** A view's footprint on paper, in millimetres: a detail's is its circle's square. */
export function viewPageBox(
  view: Pick<DrawingView, 'centerMm' | 'detail' | 'scale'>,
  extent: ViewExtent,
  sheet: Pick<DrawingSheet, 'scale'>,
  units: UnitSystem
): { x: number; y: number; width: number; height: number } {
  if (view.detail) {
    const r =
      view.detail.radius * drawingPaperPerModelUnit(view.detail.scale, units);
    return {
      x: view.centerMm.x - r,
      y: view.centerMm.y - r,
      width: 2 * r,
      height: 2 * r
    };
  }
  const k = viewPaperPerModelUnit(view, sheet, units);
  const width = (extent.maxU - extent.minU) * k;
  const height = (extent.maxV - extent.minV) * k;
  return {
    x: view.centerMm.x - width / 2,
    y: view.centerMm.y - height / 2,
    width,
    height
  };
}

/** The title block's box on paper: bottom-right, inside the border. */
export function titleBlockBox(
  sheet: Pick<DrawingSheet, 'paper' | 'titleBlockLayout'>
): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const paper = drawingPaperMm(sheet.paper);
  const width = Math.min(
    TITLE_BLOCK_MAX_WIDTH_MM,
    paper.width - 2 * SHEET_MARGIN_MM
  );
  return {
    x: paper.width - SHEET_MARGIN_MM - width,
    y: SHEET_MARGIN_MM,
    width,
    height: titleBlockHeight(sheet)
  };
}

/** The drawable area above the title block, for fitting views. */
export function sheetViewArea(
  sheet: Pick<DrawingSheet, 'paper' | 'titleBlockLayout'>
): {
  x: number;
  y: number;
  width: number;
  height: number;
} {
  const paper = drawingPaperMm(sheet.paper);
  const bottom = SHEET_MARGIN_MM + titleBlockHeight(sheet);
  return {
    x: SHEET_MARGIN_MM,
    y: bottom,
    width: paper.width - 2 * SHEET_MARGIN_MM,
    height: paper.height - SHEET_MARGIN_MM - bottom
  };
}

function rect(x: number, y: number, width: number, height: number): number[] {
  return [x, y, x + width, y, x + width, y + height, x, y + height];
}

/** What a page needs beyond its sheet: the project and the sheet's place. */
export interface SheetPageContext {
  projectName: string;
  units: UnitSystem;
  /**
   * Where the sheet sits in the set, 1-based, for the SHEET cell ("2 / 3").
   * Absent reads as a set of one.
   */
  sheetNumber?: { index: number; count: number };
  /**
   * D02: the DATE cell's automatic value, until the title block sets one:
   * the project's latest saved revision (see {@link titleBlockAutoDate}).
   */
  date?: string;
  /**
   * M01: the cosmetic threads a view draws (see `cosmeticThreads.ts`), read
   * from the model the view was drawn from. Absent draws none.
   */
  cosmeticThreads?: (view: DrawingView) => ViewCosmeticThreads;
  /** #2463: the substitution record to print and keep (`SheetPage`). */
  substitution?: readonly string[];
}

/** #2463: the substitution note's cap height and line pitch. */
const SUBSTITUTION_NOTE_MM = 2.5;
const SUBSTITUTION_NOTE_PITCH_MM = 4;

/**
 * #2463: the substitution record as text on the sheet: inside the border's
 * lower left, beside the title block, each line wrapped to that width and
 * stacked up from the border so the last line sits lowest.
 */
export function substitutionNote(
  sheet: Pick<DrawingSheet, 'paper' | 'titleBlockLayout'>,
  lines: readonly string[]
): SheetText[] {
  const block = titleBlockBox(sheet);
  const x = SHEET_MARGIN_MM + 3;
  const width = Math.max(40, block.x - 3 - x);
  // The heading (the first line) in bold, each line wrapped as it prints.
  const wrapped = lines.flatMap((line, lineIndex) => {
    const bold = lineIndex === 0;
    const out: { text: string; bold: boolean }[] = [];
    let current = '';
    for (const word of sheetSafeText(line).split(' ')) {
      const next = current ? `${current} ${word}` : word;
      if (current && textWidthMm(next, SUBSTITUTION_NOTE_MM, bold) > width) {
        out.push({ text: current, bold });
        current = word;
      } else current = next;
    }
    if (current)
      out.push({
        text: fitText(current, SUBSTITUTION_NOTE_MM, width, bold),
        bold
      });
    return out;
  });
  return wrapped.map(({ text, bold }, index) => ({
    x,
    y:
      SHEET_MARGIN_MM +
      3 +
      (wrapped.length - 1 - index) * SUBSTITUTION_NOTE_PITCH_MM,
    sizeMm: SUBSTITUTION_NOTE_MM,
    text,
    ...(bold ? { bold: true } : {})
  }));
}

/**
 * The date (YYYY-MM-DD) of the project's latest revision, if any, on this
 * computer's calendar. A revision's time is stored in UTC, and its date there
 * printed tomorrow's on a sheet drawn in the evening (review J12).
 */
export function titleBlockAutoDate(
  revisions: readonly { createdAt: string }[]
): string | undefined {
  let latest = -Infinity;
  for (const { createdAt } of revisions) {
    const time = Date.parse(createdAt);
    if (time > latest) latest = time;
  }
  if (latest === -Infinity) return undefined;
  const date = new Date(latest);
  return [
    `${date.getFullYear()}`.padStart(4, '0'),
    `${date.getMonth() + 1}`.padStart(2, '0'),
    `${date.getDate()}`.padStart(2, '0')
  ].join('-');
}

/** The SIZE cell: the paper, short ("A3", "ANSI B"). */
export function titleBlockSizeText(paper: DrawingSheet['paper']): string {
  return paper.size.replace('-', ' ');
}

/**
 * The SHEET cell: "2 / 3 · Details", the sheet's place in the set and its
 * name. It printed the paper size ("A3"), which the border already shows,
 * while neither the name nor the count appeared anywhere (review I63).
 */
export function titleBlockSheetText(
  sheet: Pick<DrawingSheet, 'name'>,
  sheetNumber: SheetPageContext['sheetNumber']
): string {
  const count = Math.max(1, sheetNumber?.count ?? 1);
  const index = Math.min(count, Math.max(1, sheetNumber?.index ?? 1));
  const name = sheet.name.trim();
  return name ? `${index} / ${count} · ${name}` : `${index} / ${count}`;
}

function titleBlock(
  sheet: DrawingSheet,
  context: SheetPageContext
): { strokes: SheetStroke[]; texts: SheetText[] } {
  const box = titleBlockBox(sheet);
  const strokes: SheetStroke[] = [
    {
      kind: 'border',
      points: rect(box.x, box.y, box.width, box.height),
      closed: true
    }
  ];
  const texts: SheetText[] = [];
  const rowHeight = 10;
  const shop = sheet.titleBlockLayout === 'shop';
  const rowCount = shop ? 4 : 2;
  const titleTop = box.y + box.height;
  const titleBottom = titleTop - (box.height - rowCount * rowHeight);
  // A rule under the title and between each row of cells.
  for (let row = 0; row < rowCount; row += 1) {
    const y = titleBottom - row * rowHeight;
    strokes.push({ kind: 'thin', points: [box.x, y, box.x + box.width, y] });
  }
  const block = sheet.titleBlock;
  const title = sheetSafeText(block.title ?? context.projectName);
  texts.push({
    x: box.x + 2,
    y: titleBottom + 3.5,
    sizeMm: 5,
    bold: true,
    text: fitText(title, 5, box.width - 4, true)
  });
  // The units dimensions print in (v70), else the document's.
  const unitLabel = {
    mm: 'Millimeters',
    cm: 'Centimeters',
    m: 'Meters',
    inch: 'Inches'
  }[sheet.format?.units ?? context.units];
  const projection =
    sheet.projectionAngle === 'first' ? 'First angle' : 'Third angle';
  const numbers: [string, string][] = [
    ['DWG NO.', block.drawingNumber ?? ''],
    ['REV', block.revision ?? ''],
    [
      'SCALE · SIZE',
      `${formatDrawingScale(sheet.scale)} · ${titleBlockSizeText(sheet.paper)}`
    ],
    ['SHEET', titleBlockSheetText(sheet, context.sheetNumber)]
  ];
  const date = block.date ?? context.date ?? '';
  // D02 (v94): the shop layout adds the material and finish, who checked
  // and approved it, the company and the general-tolerance note.
  const rows: [string, string][][] =
    sheet.titleBlockLayout === 'shop'
      ? [
          numbers,
          [
            ['MATERIAL', block.material ?? ''],
            ['FINISH', block.finish ?? ''],
            ['UNITS', unitLabel],
            ['PROJECTION', projection]
          ],
          [
            ['DRAWN', block.author ?? ''],
            ['CHECKED', block.checkedBy ?? ''],
            ['APPROVED', block.approvedBy ?? ''],
            ['DATE', date]
          ],
          [
            ['COMPANY', block.company ?? ''],
            ['GENERAL TOLERANCES', block.tolerances ?? '']
          ]
        ]
      : [
          numbers,
          [
            ['DRAWN', block.author ?? ''],
            ['DATE', date],
            ['UNITS', unitLabel],
            ['PROJECTION', projection]
          ]
        ];
  // REV and DATE each hold a full ISO date ("2026-10-28" is about 21.4 mm
  // at 3 mm text). Every paper, A4 portrait included, is wide enough to give
  // the block its full TITLE_BLOCK_MAX_WIDTH_MM, so these widths hold on all.
  const columns = [0.3, 0.18, 0.22, 0.3];
  // The shop layout's last row: the company, and the tolerance note across
  // the rest.
  const twoColumns = [0.3, 0.7];
  rows.forEach((cells, rowIndex) => {
    const top = titleBottom - rowIndex * rowHeight;
    let x = box.x;
    const widths = cells.length === 2 ? twoColumns : columns;
    cells.forEach(([label, value], column) => {
      const width = box.width * widths[column]!;
      if (column > 0)
        strokes.push({ kind: 'thin', points: [x, top, x, top - rowHeight] });
      texts.push({ x: x + 1.5, y: top - 3, sizeMm: 1.8, text: label });
      texts.push({
        x: x + 1.5,
        y: top - 8,
        sizeMm: 3,
        text: fitText(sheetSafeText(value), 3, width - 3)
      });
      x += width;
    });
  });
  return { strokes, texts };
}

export interface ComposedView {
  view: DrawingView;
  projection: ViewProjection;
}

interface PaperRect {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function insideRect(rect: PaperRect, x: number, y: number): boolean {
  return x >= rect.minX && x <= rect.maxX && y >= rect.minY && y <= rect.maxY;
}

/**
 * #2166: the paper as far as a mark may reach and still be on it: the one
 * edge the off-paper checks (`sheetMarksOnPaper`, `sheetBoxOnPaper`) and the
 * page (`composeSheetPage`) both read, so a mark the checks pass is never one
 * the page cuts or drops. It allows the placement tolerance a view's own
 * check does, for a mark laid out flush with the edge whose arithmetic lands
 * a hair past it; the page then draws that hair on the edge
 * (`ontoPaper`), so nothing drawn leaves the paper.
 */
function paperEdge(paper: { width: number; height: number }): PaperRect {
  const e = PLACEMENT_TOLERANCE_MM;
  return {
    minX: -e,
    minY: -e,
    maxX: paper.width + e,
    maxY: paper.height + e
  };
}

/** Whether a box (a picture, say) lies on the paper, by `paperEdge`. */
export function sheetBoxOnPaper(
  box: { x: number; y: number; width: number; height: number },
  paper: { width: number; height: number }
): boolean {
  const edge = paperEdge(paper);
  return (
    insideRect(edge, box.x, box.y) &&
    insideRect(edge, box.x + box.width, box.y + box.height)
  );
}

/**
 * `points` with each one within `paperEdge`'s tolerance of the paper moved
 * onto it; the same array when none is.
 */
function ontoPaper(
  points: number[],
  paper: { width: number; height: number }
): number[] {
  let moved: number[] | null = null;
  for (let i = 0; i < points.length; i += 1) {
    const max = i % 2 === 0 ? paper.width : paper.height;
    const value = points[i]!;
    const on = value < 0 ? 0 : value > max ? max : value;
    if (on === value) continue;
    moved ??= [...points];
    moved[i] = on;
  }
  return moved ?? points;
}

/** Liang–Barsky: the part of a segment inside `rect`, or null. */
function clipSegment(
  rect: PaperRect,
  x0: number,
  y0: number,
  x1: number,
  y1: number
): [number, number, number, number] | null {
  const dx = x1 - x0;
  const dy = y1 - y0;
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [
    [-dx, x0 - rect.minX],
    [dx, rect.maxX - x0],
    [-dy, y0 - rect.minY],
    [dy, rect.maxY - y0]
  ] as const) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const t = q / p;
    if (p < 0) {
      if (t > t1) return null;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return null;
      if (t < t1) t1 = t;
    }
  }
  return [x0 + t0 * dx, y0 + t0 * dy, x0 + t1 * dx, y0 + t1 * dy];
}

/**
 * The parts of a stroke on the paper. Nothing drawn may leave the page — a
 * PDF reader would cut it at the MediaBox, other tools keep it — so a line
 * that runs off is split where it crosses the edge; a filled mark (an
 * arrowhead) is drawn whole or not at all.
 */
function clipStroke(stroke: SheetStroke, rect: PaperRect): SheetStroke[] {
  const { points } = stroke;
  let inside = true;
  for (let i = 0; i + 1 < points.length && inside; i += 2)
    inside = insideRect(rect, points[i]!, points[i + 1]!);
  if (inside) return [stroke];
  if (stroke.filled) return [];
  const path =
    stroke.closed && points.length >= 4
      ? [...points, points[0]!, points[1]!]
      : points;
  const runs: SheetStroke[] = [];
  let run: number[] | null = null;
  for (let i = 0; i + 3 < path.length; i += 2) {
    const clipped = clipSegment(
      rect,
      path[i]!,
      path[i + 1]!,
      path[i + 2]!,
      path[i + 3]!
    );
    if (!clipped) {
      run = null;
      continue;
    }
    const [ax, ay, bx, by] = clipped;
    if (run && run[run.length - 2] === ax && run[run.length - 1] === ay)
      run.push(bx, by);
    else {
      run = [ax, ay, bx, by];
      runs.push({ kind: stroke.kind, points: run });
    }
  }
  return runs;
}

/** Hidden-line ends closer than this on the paper are one point (mm). */
const HIDDEN_JOIN_MM = 1e-3;
/**
 * The most a hidden line may turn where pieces of two different edges are
 * joined into one run, as the cosine of that angle: the display
 * tessellation's angular step (`angularDeflection`, 0.24 rad, 13.75
 * degrees), with room for roundoff. Two edges that carry one smooth curve
 * on (the halves of a circle split at its seam, a line running into the arc
 * tangent to it) turn by no more than a curve's own chords do; two that
 * turn by more meet at a corner. Pieces of one edge are not held to it: a
 * projection may turn a smooth edge's chords as sharply as it likes (a rim
 * seen nearly edge-on).
 */
const HIDDEN_JOIN_MIN_COS = Math.cos(0.24 + 1e-6);

/**
 * The display tessellation's angular step (`angularDeflection`), with room
 * for roundoff: the most one smooth curve's chords turn from one to the next.
 */
const HIDDEN_CURVE_STEP = 0.24 + 1e-6;
/**
 * The least two chords of one curve agree in direction, as a cosine: each
 * may lean its own step from the curve.
 */
const HIDDEN_SAME_LINE_MIN_COS = Math.cos(2 * HIDDEN_CURVE_STEP);
/**
 * How far past a chord's end a point beside it may lie, per unit of its
 * distance from the chord, and still be beside that chord: where one
 * curve's chords meet, the wedge outside their corner belongs to both.
 */
const HIDDEN_SAME_LINE_WEDGE = Math.tan(HIDDEN_CURVE_STEP / 2);
/**
 * How close, on the paper, a hidden line on no curve the kernel names (a
 * spline, a silhouette) must lie to another line to be the same line (mm):
 * the kernel's own error on a curve it approximates, scaled, with room for
 * roundoff. Lines of two named curves are never one, however close; lines
 * of one are always one (#2439).
 */
const HIDDEN_COINCIDENT_MM = 0.01;

/**
 * The cell of the grid the drawn circles are filed in, for a line on no
 * named curve to find (mm): wide enough to reach a circle's chords from a
 * point on the circle however coarse they are, within reason.
 */
const HIDDEN_CELL_MM = 2;
/**
 * The least cell of the grid the drawn hidden segments are filed in (mm):
 * a segment within half the pen of a point is filed in that point's cell or
 * one next to it while a cell is at least as wide as the pen, and a finer
 * grid holds fewer segments to measure in a dense view.
 */
const HIDDEN_NEAR_CELL_MM = 0.5;

/**
 * A grid cell's bucket: a hash of its integer place, kept a small integer so
 * maps of them stay fast. Cells that share one are told apart by their
 * contents, which every lookup measures.
 */
function hiddenHash(cx: number, cy: number): number {
  return (Math.imul(cx, 73856093) ^ Math.imul(cy, 19349663)) & 0x3fffffff;
}

/** The bucket of the grid cell `(x, y)` lies in, for cells `size` across. */
function hiddenCell(x: number, y: number, size: number): number {
  return hiddenHash(Math.floor(x / size), Math.floor(y / size));
}

/**
 * #2439: the exact curves a view's hidden lines lie on, on the paper, as
 * `joinHiddenRuns` takes them: `ViewProjection.hiddenCurves` and
 * `hiddenCurveShapes`, with each circle's centre and axes carried onto the
 * paper.
 */
export interface HiddenCurvesOnPaper {
  /** Per line, its curve in `shapes`, or -1 for none the kernel names. */
  classOf: ArrayLike<number>;
  /**
   * Per curve, `HIDDEN_CURVE_STRIDE` numbers: its kind, then a circle's
   * `cx, cy, ax, ay, bx, by` on the paper, `c + a·cos t + b·sin t`.
   */
  shapes: ArrayLike<number>;
}

/**
 * A projected circle on the paper, `c + a·cos t + b·sin t`, with what
 * `hiddenLinesDrawnOnce` asks of it: the angle `t` a point lies at, seen
 * from the circle's own frame (exact on the curve, and along the chord
 * between two of its points), and the point at an angle.
 */
interface PaperEllipse {
  c: [number, number];
  a: [number, number];
  b: [number, number];
  /** The inverse of `[a b]`, row by row. */
  inverse: [number, number, number, number];
  /** Its semi-axes, larger first. */
  major: number;
  minor: number;
}

function paperEllipse(shapes: ArrayLike<number>, at: number): PaperEllipse {
  const [cx, cy, ax, ay, bx, by] = [1, 2, 3, 4, 5, 6].map(
    (k) => shapes[at + k]!
  ) as [number, number, number, number, number, number];
  const det = ax * by - ay * bx;
  const squares = ax * ax + ay * ay + bx * bx + by * by;
  const major = Math.sqrt(
    (squares + Math.sqrt(Math.max(0, squares * squares - 4 * det * det))) / 2
  );
  return {
    c: [cx, cy],
    a: [ax, ay],
    b: [bx, by],
    inverse:
      det !== 0 ? [by / det, -bx / det, -ay / det, ax / det] : [0, 0, 0, 0],
    major,
    minor: major > 0 ? Math.abs(det) / major : 0
  };
}

function ellipseAngle(e: PaperEllipse, x: number, y: number): number {
  const [px, py] = [x - e.c[0], y - e.c[1]];
  const [i0, i1, i2, i3] = e.inverse;
  return Math.atan2(i2 * px + i3 * py, i0 * px + i1 * py);
}

function ellipsePoint(e: PaperEllipse, t: number): [number, number] {
  const [cos, sin] = [Math.cos(t), Math.sin(t)];
  return [
    e.c[0] + e.a[0] * cos + e.b[0] * sin,
    e.c[1] + e.a[1] * cos + e.b[1] * sin
  ];
}

const TAU = 2 * Math.PI;

/**
 * What one named curve has drawn so far, as merged intervals of a parameter
 * along it: a circle's angle (periodic, within [0, 2π]) or the distance
 * along a straight line on the paper. Ends within `tolerance` of each other
 * are taken as one.
 */
class Coverage {
  private readonly spans: number[] = [];
  constructor(
    private readonly tolerance: number,
    private readonly periodic: boolean
  ) {}

  /**
   * The parts of [from, to] (from ≤ to) not drawn yet, each longer than
   * `tolerance`, in order; then all of it is drawn, spans within that same
   * `tolerance` of each other joined.
   */
  take(
    from: number,
    to: number,
    tolerance = this.tolerance
  ): [number, number][] {
    const gaps = this.missing(from, to, tolerance);
    // Recorded as it was read: what `take` calls missing is exactly what
    // a later `take` at the same tolerance finds drawn.
    if (!this.periodic) this.add(from, to, tolerance);
    else {
      const start = ((from % TAU) + TAU) % TAU;
      const end = start + (to - from);
      if (end <= TAU) this.add(start, end, tolerance);
      else {
        this.add(start, TAU, tolerance);
        this.add(0, end - TAU, tolerance);
      }
    }
    return gaps;
  }

  /** Whether all of a circle is drawn already. */
  full(): boolean {
    const { spans, tolerance } = this;
    return (
      this.periodic &&
      spans.length === 2 &&
      spans[0]! <= tolerance &&
      spans[1]! >= TAU - tolerance
    );
  }

  /** Whether all of [from, to] is drawn. */
  covers(from: number, to: number): boolean {
    return this.missing(from, to).length === 0;
  }

  /** Whether none, all or part of [from, to] is drawn. */
  state(from: number, to: number): 'none' | 'all' | 'part' {
    const gaps = this.missing(from, to);
    if (gaps.length === 0) return 'all';
    return gaps.length === 1 &&
      gaps[0]![0] <= from + this.tolerance &&
      gaps[0]![1] >= to - this.tolerance
      ? 'none'
      : 'part';
  }

  /** The parts of [from, to] not drawn, in order. */
  private missing(
    from: number,
    to: number,
    tolerance = this.tolerance
  ): [number, number][] {
    if (!this.periodic) return this.gaps(from, to, tolerance);
    const start = ((from % TAU) + TAU) % TAU;
    const shift = start - from;
    const end = start + (to - from);
    const gaps =
      end <= TAU
        ? this.gaps(start, end, tolerance)
        : [
            ...this.gaps(start, TAU, tolerance),
            ...this.gaps(0, end - TAU, tolerance).map(
              ([a, b]) => [a + TAU, b + TAU] as [number, number]
            )
          ];
    // Two gaps that meet at 2π are one.
    const joined: [number, number][] = [];
    for (const [a, b] of gaps) {
      const last = joined.at(-1);
      if (last && a - last[1] <= tolerance) last[1] = b;
      else joined.push([a, b]);
    }
    return joined.map(([a, b]) => [a - shift, b - shift]);
  }

  private gaps(
    low: number,
    high: number,
    tolerance: number
  ): [number, number][] {
    const { spans } = this;
    const out: [number, number][] = [];
    let at = low;
    for (let i = 0; i < spans.length && spans[i]! <= high; i += 2) {
      if (spans[i + 1]! < at) continue;
      if (spans[i]! > at + tolerance) out.push([at, spans[i]!]);
      at = Math.max(at, spans[i + 1]!);
    }
    if (at < high - tolerance) out.push([at, high]);
    return out;
  }

  private add(start: number, end: number, tolerance: number): void {
    const { spans } = this;
    let [low, high] = [start, end];
    let at = 0;
    while (at < spans.length && spans[at + 1]! < low - tolerance) at += 2;
    let past = at;
    while (past < spans.length && spans[past]! <= high + tolerance) {
      low = Math.min(low, spans[past]!);
      high = Math.max(high, spans[past + 1]!);
      past += 2;
    }
    spans.splice(at, past - at, low, high);
  }
}

/**
 * A named curve as `hiddenLinesDrawnOnce` draws it: by a parameter along
 * it, the point at a parameter, and how far apart two parameters are taken
 * as one. A circle that shows as an ellipse is drawn by its angle; a circle
 * seen edge-on (a line on the paper, its near and far halves over each
 * other), by the distance along it.
 */
interface CurveOnPaper {
  periodic: boolean;
  tolerance: number;
  at(x: number, y: number): number;
  point(t: number): [number, number];
  /** The ellipse, for a circle drawn by its angle. */
  ellipse?: PaperEllipse;
}

function curveOnPaper(
  shapes: ArrayLike<number>,
  curve: number
): CurveOnPaper | null {
  const at = curve * HIDDEN_CURVE_STRIDE;
  const linear = (
    ox: number,
    oy: number,
    dx: number,
    dy: number
  ): CurveOnPaper | null => {
    const length = Math.hypot(dx, dy);
    if (!(length > 0)) return null;
    const [ux, uy] = [dx / length, dy / length];
    return {
      periodic: false,
      tolerance: HIDDEN_JOIN_MM,
      at: (x, y) => (x - ox) * ux + (y - oy) * uy,
      point: (t) => [ox + ux * t, oy + uy * t]
    };
  };
  if (shapes[at] !== HIDDEN_CURVE_CIRCLE) return null;
  const e = paperEllipse(shapes, at);
  if (!(e.major > 0)) return null;
  if (e.minor <= HIDDEN_COINCIDENT_MM) {
    // Edge-on: along the major axis, through the centre.
    const [xx, xy, yy] = [
      e.a[0] * e.a[0] + e.b[0] * e.b[0],
      e.a[0] * e.a[1] + e.b[0] * e.b[1],
      e.a[1] * e.a[1] + e.b[1] * e.b[1]
    ];
    const angle = Math.atan2(2 * xy, xx - yy) / 2;
    return linear(e.c[0], e.c[1], Math.cos(angle), Math.sin(angle));
  }
  return {
    periodic: true,
    tolerance: HIDDEN_JOIN_MM / e.major,
    at: (x, y) => ellipseAngle(e, x, y),
    point: (t) => ellipsePoint(e, t),
    ellipse: e
  };
}

/**
 * The span of a line along its curve, low to high, when the line runs one
 * way along it (and, round a circle, no more than once); else null.
 */
function spanOf(
  shape: CurveOnPaper,
  line: readonly number[]
): [number, number] | null {
  if (line.length < 4) return null;
  if (shape.ellipse) return sweepOfLine(shape.ellipse, line, shape.tolerance);
  const first = shape.at(line[0]!, line[1]!);
  let at = first;
  let previous = first;
  let way = 0;
  for (let i = 2; i + 1 < line.length; i += 2) {
    const t = shape.at(line[i]!, line[i + 1]!);
    let step = t - previous;
    if (shape.periodic) {
      if (step > Math.PI) step -= TAU;
      else if (step < -Math.PI) step += TAU;
    }
    previous = t;
    if (Math.abs(step) <= shape.tolerance) {
      at += step;
      continue;
    }
    const sign = Math.sign(step);
    if (way !== 0 && sign !== way) return null;
    way = sign;
    at += step;
  }
  if (shape.periodic && Math.abs(at - first) > TAU + shape.tolerance)
    return null;
  return at >= first ? [first, at] : [at, first];
}

/**
 * `spanOf` round a circle: each step's turn read from the cross and dot
 * products of its ends in the circle's own frame, so only the two ends
 * need an angle. Null where it turns back, or by half a turn in one step.
 */
function sweepOfLine(
  e: PaperEllipse,
  line: readonly number[],
  tolerance: number
): [number, number] | null {
  const [i0, i1, i2, i3] = e.inverse;
  const [cx, cy] = e.c;
  let px = i0 * (line[0]! - cx) + i1 * (line[1]! - cy);
  let py = i2 * (line[0]! - cx) + i3 * (line[1]! - cy);
  let way = 0;
  const tolerance2 = tolerance * tolerance;
  for (let i = 2; i + 1 < line.length; i += 2) {
    const ux = line[i]! - cx;
    const uy = line[i + 1]! - cy;
    const qx = i0 * ux + i1 * uy;
    const qy = i2 * ux + i3 * uy;
    const cross = px * qy - py * qx;
    const dot = px * qx + py * qy;
    const scale2 = (px * px + py * py) * (qx * qx + qy * qy);
    px = qx;
    py = qy;
    if (cross * cross <= tolerance2 * scale2) {
      // No turn, or half a turn at once: the angle cannot tell.
      if (dot < 0) return null;
      continue;
    }
    const sign = cross > 0 ? 1 : -1;
    if (way !== 0 && sign !== way) return null;
    way = sign;
  }
  if (way === 0) return null;
  const first = ellipseAngle(e, line[0]!, line[1]!);
  let sweep = ellipseAngle(e, line.at(-2)!, line.at(-1)!) - first;
  // Round the way it turns; back where it began, once round.
  sweep =
    way > 0 ? ((sweep % TAU) + TAU) % TAU : -(((-sweep % TAU) + TAU) % TAU);
  if (Math.abs(sweep) <= tolerance) {
    // Back where it began: once round, if it went anywhere at all.
    if (line.length < 8) return null;
    sweep = way * TAU;
  }
  return sweep >= 0 ? [first, first + sweep] : [first + sweep, first];
}

/**
 * #2439: what a line on a named curve still draws, by unbroken run: a run
 * the drawn parts left shorter than `HIDDEN_JOIN_MM` on the paper is not
 * drawn (a sliver at a drawn part's end), unless it is the whole line.
 * Judged over the run, never chord by chord: a straight run of chords each
 * shorter than that is still drawn whole. Changes `own` in place.
 */
function keepRuns(own: SegmentPart[][]): void {
  const runs: { at: [number, number][]; length: number }[] = [];
  let run: [number, number][] = [];
  let length = 0;
  let previous = -2;
  let open = false;
  own.forEach((segment, s) =>
    segment.forEach((part, k) => {
      if (!(
        run.length > 0 &&
        open &&
        part.whole[0] &&
        k === 0 &&
        s === previous + 1
      )) {
        if (run.length > 0) runs.push({ at: run, length });
        run = [];
        length = 0;
      }
      run.push([s, k]);
      length += Math.hypot(part.bx - part.ax, part.by - part.ay);
      previous = s;
      open = part.whole[1];
    })
  );
  if (run.length > 0) runs.push({ at: run, length });
  const whole =
    runs.length === 1 &&
    runs[0]!.at.length === own.length &&
    own.every((segment) => segment.length === 1) &&
    own[0]![0]!.whole[0] &&
    own.at(-1)![0]!.whole[1];
  if (whole) return;
  const dropped = new Set<string>();
  for (const { at, length: runLength } of runs)
    if (runLength < HIDDEN_JOIN_MM)
      for (const [s, k] of at) dropped.add(`${s}:${k}`);
  if (dropped.size === 0) return;
  own.forEach((segment, s) => {
    own[s] = segment.filter((_, k) => !dropped.has(`${s}:${k}`));
  });
}

/** A drawn piece of a segment: its ends, and whether they are the segment's. */
interface SegmentPart {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  /** Starts at the segment's start, and ends at its end. */
  whole: [boolean, boolean];
}

/**
 * #2073, #2439: a view's hidden lines with each place on the paper drawn
 * once. Two edges often draw one curve — the halves of a circle split at
 * its seam that the hidden-line removal hands over each in pieces, an edge
 * two bodies share, a bore's two rims seen along its axis, a radial
 * port's rim and the saddle it cuts in the
 * bore, seen along the port — and one edge doubles over itself: a rim or
 * that saddle seen from the side, out along its near half and back along
 * its far one. Each pass is sampled at its own points, so no piece of one
 * repeats a piece of the other and both would be drawn, each with its own
 * dashes: the dashes of one fill the gaps of the other and the hidden curve
 * prints solid.
 *
 * What is one curve is decided in space, before the paper's scale
 * (`HiddenCurvesOnPaper`, `projectedCurveClasses`):
 *
 * - Lines of one named curve are drawn once by the parameter they cover on
 *   it (`curveOnPaper`): a circle's angle, or the distance along a circle
 *   seen edge-on. A chord already drawn over part of its
 *   span is cut where the drawn part ends, at the curve's own point there,
 *   so each place on the curve is drawn once and the rest carries on from
 *   the drawn part's end.
 * - Lines of two named curves are never one: concentric rims 15 µm apart on
 *   the paper are two, at any scale, under any pen.
 * - Straight lines in space never come here: the sheet draws each of their
 *   pieces as it is, as main does (`composeSheetPage`). Those strokes
 *   (`straight`) are only filed, never changed: a line on no named curve,
 *   or a circle seen edge-on, that lies on one within `HIDDEN_COINCIDENT_MM`
 *   is a repeat of it.
 * - A line on no named curve (a spline the kernel approximates, a
 *   silhouette) is a repeat where its segment's ends lie within
 *   `HIDDEN_COINCIDENT_MM` of a circle already drawn there, its sweep is
 *   drawn, and it sags from the circle no more than the circle's own chords
 *   do; or where its ends and middle lie within that of a segment already
 *   drawn, and run the same way. One edge doubling over itself is held to
 *   its own chords' allowance instead: a chord's length times the angle the
 *   line turns at its ends, over four (a turn past the tessellation's step
 *   is a corner, not a curve). Never more than half the sheet's hidden pen
 *   (`hiddenPenMm`) apart, so the two print on top of each other. Only the
 *   named lines whose bounds meet such a line's are looked at for it.
 *
 * Beside means abreast of it, not beyond its end (the end being a point
 * `HIDDEN_JOIN_MM` across): a line that carries on from the end of another
 * is not a repeat of it, however short its first piece. Lines on named
 * curves are kept first, then the rest; within each, the longer edge first
 * (the earlier, of two as long; an edge being all the lines of one curve,
 * or of one source, or one line on its own), and along a line the earlier
 * segment. What is left of a line keeps its order, each unbroken stretch a
 * line of its own. The kernel's points are drawn as they are.
 */
function hiddenLinesDrawnOnce(
  given: readonly (readonly number[])[],
  givenSources: ArrayLike<number | undefined> | undefined,
  hiddenPenMm: number,
  givenCurves: HiddenCurvesOnPaper | undefined,
  straight: readonly (readonly number[])[] = []
): {
  lines: readonly (readonly number[])[];
  sources: ArrayLike<number | undefined> | undefined;
} {
  const [lines, sources, curves] = [given, givenSources, givenCurves];
  const sameLineMaxMm = hiddenPenMm / 2;
  const looseMm = Math.min(sameLineMaxMm, HIDDEN_COINCIDENT_MM);
  const nearCell = Math.max(HIDDEN_NEAR_CELL_MM, hiddenPenMm);
  // The curves the lines name, on the paper, made once each.
  const onPaper = new Map<number, CurveOnPaper | null>();
  const curveOf = (curve: number): CurveOnPaper | null => {
    let shape = onPaper.get(curve);
    if (shape === undefined) {
      shape = curveOnPaper(curves!.shapes, curve);
      onPaper.set(curve, shape);
    }
    return shape;
  };
  /** Per line: its curve, or -1 (none, or none drawable on the paper). */
  const named = lines.map((_, index) => {
    const curve = curves?.classOf[index];
    return curve !== undefined && curve >= 0 && curveOf(curve) ? curve : -1;
  });
  const anyLoose = named.some((curve) => curve < 0);
  /** The upright box around a line, grown by `HIDDEN_CELL_MM`. */
  const boxOf = (line: readonly number[]) => {
    let [minX, minY, maxX, maxY] = [Infinity, Infinity, -Infinity, -Infinity];
    for (let i = 0; i + 1 < line.length; i += 2) {
      minX = Math.min(minX, line[i]!);
      maxX = Math.max(maxX, line[i]!);
      minY = Math.min(minY, line[i + 1]!);
      maxY = Math.max(maxY, line[i + 1]!);
    }
    return [
      minX - HIDDEN_CELL_MM,
      minY - HIDDEN_CELL_MM,
      maxX + HIDDEN_CELL_MM,
      maxY + HIDDEN_CELL_MM
    ] as const;
  };
  // Per named line, whether a line on no named curve comes near it: only
  // such a line is looked at, and filed for it to find.
  const nearLoose: boolean[] = lines.map(() => false);
  if (anyLoose) {
    const looseBoxes = lines.flatMap((line, index) =>
      named[index]! < 0 ? [boxOf(line)] : []
    );
    const BOX_CELL_MM = 16;
    const boxCells = new Map<number, number[]>();
    looseBoxes.forEach(([minX, minY, maxX, maxY], id) => {
      for (
        let cx = Math.floor(minX / BOX_CELL_MM);
        cx <= Math.floor(maxX / BOX_CELL_MM);
        cx += 1
      )
        for (
          let cy = Math.floor(minY / BOX_CELL_MM);
          cy <= Math.floor(maxY / BOX_CELL_MM);
          cy += 1
        ) {
          const key = hiddenHash(cx, cy);
          const cell = boxCells.get(key);
          if (cell) cell.push(id);
          else boxCells.set(key, [id]);
        }
    });
    // A named line's box from its curve, not its points: its circle's,
    // which holds any arc of it, or its two ends', for a straight line.
    const namedBox = (index: number, line: readonly number[]) => {
      const e = curveOf(named[index]!)!.ellipse;
      if (e) {
        const rx = Math.hypot(e.a[0], e.b[0]);
        const ry = Math.hypot(e.a[1], e.b[1]);
        return [
          e.c[0] - rx - HIDDEN_CELL_MM,
          e.c[1] - ry - HIDDEN_CELL_MM,
          e.c[0] + rx + HIDDEN_CELL_MM,
          e.c[1] + ry + HIDDEN_CELL_MM
        ] as const;
      }
      return boxOf(line);
    };
    lines.forEach((line, index) => {
      if (named[index]! < 0) return;
      const [minX, minY, maxX, maxY] = namedBox(index, line);
      for (
        let cx = Math.floor(minX / BOX_CELL_MM);
        cx <= Math.floor(maxX / BOX_CELL_MM) && !nearLoose[index];
        cx += 1
      )
        for (
          let cy = Math.floor(minY / BOX_CELL_MM);
          cy <= Math.floor(maxY / BOX_CELL_MM) && !nearLoose[index];
          cy += 1
        )
          for (const id of boxCells.get(hiddenHash(cx, cy)) ?? []) {
            const box = looseBoxes[id]!;
            if (
              box[0] <= maxX &&
              minX <= box[2] &&
              box[1] <= maxY &&
              minY <= box[3]
            ) {
              nearLoose[index] = true;
              break;
            }
          }
    });
  }
  // Units: one per curve, then one per source, then one per line alone.
  const unitOf: number[] = [];
  const unitCurve: number[] = [];
  const linesOf: number[][] = [];
  const unitIds = new Map<number, number>();
  lines.forEach((_, index) => {
    const curve = named[index]!;
    const source = sources?.[index];
    const key =
      curve >= 0
        ? curve * 3
        : source === undefined
          ? index * 3 + 2
          : source * 3 + 1;
    let unit = unitIds.get(key);
    if (unit === undefined) {
      unit = linesOf.length;
      unitIds.set(key, unit);
      unitCurve.push(curve);
      linesOf.push([]);
    }
    unitOf.push(unit);
    linesOf[unit]!.push(index);
  });
  // A unit that can repeat nothing is left as it is: one line of a circle
  // that shows as one passes each place on it once,
  // and no line on no named curve comes near it. Lines of named curves
  // never meet another unit's.
  const active = linesOf.map((list, unit) => {
    const curve = unitCurve[unit]!;
    if (curve < 0) return true;
    // A circle seen edge-on passes each place twice.
    if (
      !curveOf(curve)!.periodic &&
      curves!.shapes[curve * HIDDEN_CURVE_STRIDE] === HIDDEN_CURVE_CIRCLE
    )
      return true;
    return list.length > 1 || list.some((index) => nearLoose[index]);
  });
  if (!active.includes(true)) return { lines, sources };
  // Each line's chords' lengths, and its length, measured when asked.
  const segmentLengths: (number[] | undefined)[] = [];
  const lengthsOf = (index: number): number[] => {
    let own = segmentLengths[index];
    if (!own) {
      const line = lines[index]!;
      own = [];
      for (let i = 2; i + 1 < line.length; i += 2)
        own.push(
          Math.hypot(line[i]! - line[i - 2]!, line[i + 1]! - line[i - 1]!)
        );
      segmentLengths[index] = own;
    }
    return own;
  };
  const lineLengths: number[] = [];
  const lengthOf = (index: number): number => {
    let total = lineLengths[index];
    if (total === undefined) {
      const line = lines[index]!;
      total = 0;
      for (let i = 2; i + 1 < line.length; i += 2) {
        const dx = line[i]! - line[i - 2]!;
        const dy = line[i + 1]! - line[i - 1]!;
        total += Math.sqrt(dx * dx + dy * dy);
      }
      lineLengths[index] = total;
    }
    return total;
  };
  // Named curves never meet each other, so only the units on no named
  // curve are ordered by length.
  const unitLength = linesOf.map((list, unit) =>
    active[unit] && unitCurve[unit]! < 0
      ? list.reduce((sum, index) => sum + lengthOf(index), 0)
      : 0
  );

  /**
   * What each chord of a line on no named curve may sit from the curve it
   * samples: one edge over itself keeps its chords' allowance.
   */
  const allowance = (index: number): number[] => {
    const line = lines[index]!;
    const own = lengthsOf(index);
    const turn: number[] = [0];
    for (let i = 2; i + 3 < line.length; i += 2) {
      const [ax, ay] = [line[i]! - line[i - 2]!, line[i + 1]! - line[i - 1]!];
      const [bx, by] = [line[i + 2]! - line[i]!, line[i + 3]! - line[i + 1]!];
      const angle = Math.abs(Math.atan2(ax * by - ay * bx, ax * bx + ay * by));
      turn.push(angle <= HIDDEN_CURVE_STEP ? angle : 0);
    }
    turn.push(0);
    return own.map(
      (length, s) => (length * Math.max(turn[s]!, turn[s + 1]!)) / 4
    );
  };

  // The segments kept so far that a line on no named curve compares itself
  // with (two ends, an allowance and the unit each), filed under the cells
  // they pass through.
  const kept: number[] = [];
  const cells = new Map<number, number[]>();
  const file = (
    ax: number,
    ay: number,
    bx: number,
    by: number,
    slack: number,
    unit: number
  ) => {
    const id = kept.length;
    kept.push(ax, ay, bx, by, slack, unit);
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(bx - ax, by - ay) / (nearCell / 2))
    );
    for (let k = 0; k <= steps; k += 1) {
      const key = hiddenCell(
        ax + ((bx - ax) * k) / steps,
        ay + ((by - ay) * k) / steps,
        nearCell
      );
      const cell = cells.get(key);
      if (!cell) cells.set(key, [id]);
      else if (cell.at(-1) !== id) cell.push(id);
    }
  };
  /**
   * Whether a kept segment runs through (x, y) the way (dx, dy) does: one
   * of the same unit within both allowances, or of another within
   * `HIDDEN_COINCIDENT_MM`.
   */
  const drawn = (
    x: number,
    y: number,
    dx: number,
    dy: number,
    slack: number,
    unit: number
  ): boolean => {
    const cx = Math.floor(x / nearCell);
    const cy = Math.floor(y / nearCell);
    for (let i = -1; i <= 1; i += 1)
      for (let j = -1; j <= 1; j += 1)
        for (const id of cells.get(hiddenHash(cx + i, cy + j)) ?? []) {
          const same = kept[id + 5] === unit;
          const ax = kept[id]!;
          const ay = kept[id + 1]!;
          const ex = kept[id + 2]! - ax;
          const ey = kept[id + 3]! - ay;
          const length = Math.hypot(ex, ey);
          if (Math.abs(dx * ex + dy * ey) < HIDDEN_SAME_LINE_MIN_COS * length)
            continue;
          const along = ((x - ax) * ex + (y - ay) * ey) / length;
          const off = Math.abs((x - ax) * ey - (y - ay) * ex) / length;
          const reach = same
            ? Math.min(sameLineMaxMm, slack + kept[id + 4]! + HIDDEN_JOIN_MM)
            : looseMm;
          if (
            off <= reach &&
            Math.max(-along, along - length) <=
              HIDDEN_JOIN_MM + off * HIDDEN_SAME_LINE_WEDGE
          )
            return true;
        }
    return false;
  };

  // The straight strokes, drawn as main draws them before anything here:
  // filed (never changed) for a line on no named curve, or a circle seen
  // edge-on, to be found lying on.
  const edgeOn = (curve: number) =>
    curve >= 0 && curveOf(curve)!.periodic === false;
  const straightFiled =
    straight.length > 0 && (anyLoose || named.some((curve) => edgeOn(curve)));
  // Their segments, filed on their own: only `onStraightStrokes` reads
  // them, by what they cover, never by a point or three.
  const straightKept: number[] = [];
  const straightCells = new Map<number, number[]>();
  if (straightFiled)
    for (const stroke of straight)
      for (let i = 2; i + 1 < stroke.length; i += 2) {
        const [ax, ay, bx, by] = [
          stroke[i - 2]!,
          stroke[i - 1]!,
          stroke[i]!,
          stroke[i + 1]!
        ];
        const id = straightKept.length;
        straightKept.push(ax, ay, bx, by);
        const steps = Math.max(
          1,
          Math.ceil(Math.hypot(bx - ax, by - ay) / (nearCell / 2))
        );
        for (let k = 0; k <= steps; k += 1) {
          const key = hiddenCell(
            ax + ((bx - ax) * k) / steps,
            ay + ((by - ay) * k) / steps,
            nearCell
          );
          const cell = straightCells.get(key);
          if (!cell) straightCells.set(key, [id]);
          else if (cell.at(-1) !== id) cell.push(id);
        }
      }
  /**
   * Whether straight strokes drawn already cover all of a segment: the
   * spans along it of those running its way within `HIDDEN_COINCIDENT_MM`
   * of it, joined, leave no gap past `HIDDEN_JOIN_MM`. A segment they
   * cover only in places is not theirs: its other parts would be lost.
   */
  const onStraightStrokes = (
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): boolean => {
    const length = Math.hypot(bx - ax, by - ay);
    if (!(length > 0)) return false;
    const [ux, uy] = [(bx - ax) / length, (by - ay) / length];
    const near = new Set<number>();
    const steps = Math.max(1, Math.ceil(length / (nearCell / 2)));
    for (let k = 0; k <= steps; k += 1) {
      const cx = Math.floor((ax + ((bx - ax) * k) / steps) / nearCell);
      const cy = Math.floor((ay + ((by - ay) * k) / steps) / nearCell);
      for (let i = -1; i <= 1; i += 1)
        for (let j = -1; j <= 1; j += 1)
          for (const id of straightCells.get(hiddenHash(cx + i, cy + j)) ?? [])
            near.add(id);
    }
    const spans: [number, number][] = [];
    for (const id of near) {
      const [px, py, qx, qy] = [
        straightKept[id]!,
        straightKept[id + 1]!,
        straightKept[id + 2]!,
        straightKept[id + 3]!
      ];
      const own = Math.hypot(qx - px, qy - py);
      if (!(own > 0)) continue;
      if (
        Math.abs(((qx - px) * ux + (qy - py) * uy) / own) <
        HIDDEN_SAME_LINE_MIN_COS
      )
        continue;
      // Its ends along the segment and across it.
      const [t0, t1] = [
        (px - ax) * ux + (py - ay) * uy,
        (qx - ax) * ux + (qy - ay) * uy
      ];
      const [o0, o1] = [
        -(px - ax) * uy + (py - ay) * ux,
        -(qx - ax) * uy + (qy - ay) * ux
      ];
      const [low, high] = [
        Math.max(0, Math.min(t0, t1)),
        Math.min(length, Math.max(t0, t1))
      ];
      if (!(high > low)) continue;
      // Across the segment at either end of the part they share.
      const off = (t: number) =>
        t1 === t0
          ? Math.abs(o0)
          : Math.abs(o0 + ((o1 - o0) * (t - t0)) / (t1 - t0));
      if (off(low) > looseMm || off(high) > looseMm) continue;
      spans.push([low, high]);
    }
    // A chord shorter than the join gap would pass on no span at all.
    if (spans.length === 0) return false;
    spans.sort((p, q) => p[0] - q[0]);
    let reached = 0;
    for (const [low, high] of spans) {
      if (low > reached + HIDDEN_JOIN_MM) return false;
      reached = Math.max(reached, high);
    }
    return reached >= length - HIDDEN_JOIN_MM;
  };

  // Per named curve: what it covers, and, for a circle near a line on no
  // named curve, the most its kept chords sag from it, and the cells they
  // pass through.
  const covers = new Map<number, Coverage>();
  const coverSag = new Map<number, number>();
  const circleCells = new Map<number, number[]>();
  const fileCircle = (
    curve: number,
    ax: number,
    ay: number,
    bx: number,
    by: number
  ) => {
    const steps = Math.max(
      1,
      Math.ceil(Math.hypot(bx - ax, by - ay) / (HIDDEN_CELL_MM / 2))
    );
    for (let k = 0; k <= steps; k += 1) {
      const key = hiddenCell(
        ax + ((bx - ax) * k) / steps,
        ay + ((by - ay) * k) / steps,
        HIDDEN_CELL_MM
      );
      const cell = circleCells.get(key);
      if (!cell) circleCells.set(key, [curve]);
      else if (!cell.includes(curve)) cell.push(curve);
    }
  };
  /** The sweep, from its first end, of a chord on a circle. */
  const sweepOf = (
    e: PaperEllipse,
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): [number, number] => {
    const from = ellipseAngle(e, ax, ay);
    let turn = ellipseAngle(e, bx, by) - from;
    if (turn > Math.PI) turn -= TAU;
    else if (turn < -Math.PI) turn += TAU;
    return turn >= 0 ? [from, turn] : [from + turn, -turn];
  };
  /** How far a chord's middle sits from its circle, over its sweep. */
  const sagOn = (
    e: PaperEllipse,
    [from, sweep]: [number, number],
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): number => {
    const [mx, my] = ellipsePoint(e, from + sweep / 2);
    return Math.hypot(mx - (ax + bx) / 2, my - (ay + by) / 2);
  };
  /** Whether a chord on no named curve is a circle's, drawn already. */
  const onDrawnCircle = (
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): boolean => {
    const near = new Set<number>();
    const cx = Math.floor(ax / HIDDEN_CELL_MM);
    const cy = Math.floor(ay / HIDDEN_CELL_MM);
    for (let i = -1; i <= 1; i += 1)
      for (let j = -1; j <= 1; j += 1)
        for (const curve of circleCells.get(hiddenHash(cx + i, cy + j)) ?? [])
          near.add(curve);
    for (const curve of near) {
      const e = curveOf(curve)!.ellipse!;
      const sweep = sweepOf(e, ax, ay, bx, by);
      const [sx, sy] = ellipsePoint(e, ellipseAngle(e, ax, ay));
      const [tx, ty] = ellipsePoint(e, ellipseAngle(e, bx, by));
      if (
        Math.hypot(sx - ax, sy - ay) <= looseMm &&
        Math.hypot(tx - bx, ty - by) <= looseMm &&
        sagOn(e, sweep, ax, ay, bx, by) <=
          coverSag.get(curve)! + HIDDEN_COINCIDENT_MM &&
        covers.get(curve)!.covers(sweep[0], sweep[0] + sweep[1])
      )
        return true;
    }
    return false;
  };

  /**
   * Each source's length, to keep the longer edge of one curve first: what
   * its lines in active units draw.
   */
  const sourceLength = new Map<number, number>();
  lines.forEach((_, index) => {
    const source = sources?.[index];
    const unit = unitOf[index]!;
    if (source === undefined || !active[unit] || linesOf[unit]!.length < 2)
      return;
    sourceLength.set(source, (sourceLength.get(source) ?? 0) + lengthOf(index));
  });
  const edgeLength = (index: number) => {
    const source = sources?.[index];
    return source === undefined ? lengthOf(index) : sourceLength.get(source)!;
  };
  const order = linesOf
    .map((_, unit) => unit)
    .filter((unit) => active[unit])
    .sort(
      (a, b) =>
        Number(unitCurve[b]! >= 0) - Number(unitCurve[a]! >= 0) ||
        unitLength[b]! - unitLength[a]! ||
        a - b
    );
  for (const unit of order) {
    const list = linesOf[unit]!;
    if (list.length > 1)
      list.sort((a, b) => edgeLength(b) - edgeLength(a) || a - b);
  }
  /**
   * Per line changed, what each of its segments still draws: none at all
   * for a line drawn already.
   */
  const parts: (SegmentPart[][] | undefined)[] = lines.map(() => undefined);
  let any = false;
  for (const unit of order)
    for (const index of linesOf[unit]!) {
      const line = lines[index]!;
      const curve = named[index]!;
      const shape = curve >= 0 ? curveOf(curve)! : null;
      let cover: Coverage | undefined;
      if (shape) {
        cover = covers.get(curve);
        if (!cover) {
          cover = new Coverage(shape.tolerance, shape.periodic);
          covers.set(curve, cover);
          coverSag.set(curve, 0);
        }
      }
      const looked = nearLoose[index]!;
      // A line that runs one way along its curve, not near a line on no
      // named curve, is drawn whole or not at all when its whole span is
      // either drawn already or not drawn at all: one look, not one per
      // chord (a bore's second rim over its first).
      const onStraight = straightFiled && shape !== null && !shape.periodic;
      if (shape && !looked && !onStraight && cover!.full()) {
        // All of its circle is drawn: so is every piece of it.
        parts[index] = [];
        any = true;
        continue;
      }
      if (shape && !looked && !onStraight) {
        const span = spanOf(shape, line);
        if (span) {
          const state = cover!.state(span[0], span[1]);
          if (state === 'all') {
            parts[index] = [];
            any = true;
            continue;
          }
          if (state === 'none') {
            cover!.take(span[0], span[1]);
            continue;
          }
        }
      }
      const slacks = shape ? undefined : allowance(index);
      let changed = false;
      const own = lengthsOf(index).map((length, s): SegmentPart[] => {
        const [ax, ay] = [line[s * 2]!, line[s * 2 + 1]!];
        const [bx, by] = [line[s * 2 + 2]!, line[s * 2 + 3]!];
        const whole: SegmentPart = { ax, ay, bx, by, whole: [true, true] };
        if (!(length > 0)) return [whole];
        // A circle seen edge-on that lies on a straight stroke drawn
        // already is that stroke.
        if (onStraight) {
          if (onStraightStrokes(ax, ay, bx, by)) return [];
        }
        if (shape) {
          // Its span on the curve, low to high, and which end is low.
          let low: number;
          let high: number;
          let forward: boolean;
          if (shape.periodic) {
            const start = ellipseAngle(shape.ellipse!, ax, ay);
            let turn = ellipseAngle(shape.ellipse!, bx, by) - start;
            if (turn > Math.PI) turn -= TAU;
            else if (turn < -Math.PI) turn += TAU;
            forward = turn >= 0;
            low = forward ? start : start + turn;
            high = low + Math.abs(turn);
          } else {
            const [ta, tb] = [shape.at(ax, ay), shape.at(bx, by)];
            forward = ta <= tb;
            [low, high] = forward ? [ta, tb] : [tb, ta];
          }
          // Exactly what is missing: what is too short to draw is judged
          // over the whole run it belongs to (`keepRuns`), not chord by
          // chord.
          const gaps = cover!.take(low, high, 0);
          // Where each part ends: the segment's own end, or the curve's
          // point where the drawn part begins or ends.
          const end = (
            t: number,
            isLow: boolean
          ): [number, number, boolean] => {
            const edge = isLow ? low : high;
            if (Math.abs(t - edge) <= shape.tolerance) {
              const ownStart = isLow === forward;
              return ownStart ? [ax, ay, true] : [bx, by, true];
            }
            const [x, y] = shape.point(t);
            return [x, y, false];
          };
          const drawnParts = gaps.map(([a, b]): SegmentPart => {
            const [lx, ly, lowOwn] = end(a, true);
            const [hx, hy, highOwn] = end(b, false);
            return forward
              ? { ax: lx, ay: ly, bx: hx, by: hy, whole: [lowOwn, highOwn] }
              : { ax: hx, ay: hy, bx: lx, by: ly, whole: [highOwn, lowOwn] };
          });
          if (!forward) drawnParts.reverse();
          return drawnParts;
        }
        const [dx, dy] = [(bx - ax) / length, (by - ay) / length];
        const slack = slacks![s]!;
        if (
          (drawn(ax, ay, dx, dy, slack, unit) &&
            drawn((ax + bx) / 2, (ay + by) / 2, dx, dy, slack, unit) &&
            drawn(bx, by, dx, dy, slack, unit)) ||
          (straightFiled && onStraightStrokes(ax, ay, bx, by)) ||
          (circleCells.size > 0 && onDrawnCircle(ax, ay, bx, by))
        ) {
          changed = true;
          return [];
        }
        file(ax, ay, bx, by, slack, unit);
        return [whole];
      });
      if (shape) {
        keepRuns(own);
        changed = own.some(
          (segment) =>
            segment.length !== 1 ||
            !segment[0]!.whole[0] ||
            !segment[0]!.whole[1]
        );
        if (looked)
          for (const segment of own)
            for (const part of segment) {
              if (shape.ellipse) {
                coverSag.set(
                  curve,
                  Math.max(
                    coverSag.get(curve)!,
                    sagOn(
                      shape.ellipse,
                      sweepOf(
                        shape.ellipse,
                        part.ax,
                        part.ay,
                        part.bx,
                        part.by
                      ),
                      part.ax,
                      part.ay,
                      part.bx,
                      part.by
                    )
                  )
                );
                fileCircle(curve, part.ax, part.ay, part.bx, part.by);
              } else file(part.ax, part.ay, part.bx, part.by, 0, unit);
            }
      }
      if (changed) {
        parts[index] = own;
        any = true;
      }
    }
  if (!any) return { lines, sources };

  const outLines: (readonly number[])[] = [];
  const outSources: (number | undefined)[] = [];
  lines.forEach((line, index) => {
    const own = parts[index];
    if (!own) {
      outLines.push(line);
      outSources.push(sources?.[index]);
      return;
    }
    let stretch: number[] = [];
    let open = false;
    const flush = () => {
      if (stretch.length >= 4) {
        outLines.push(stretch);
        outSources.push(sources?.[index]);
      }
      stretch = [];
      open = false;
    };
    for (const segment of own) {
      if (segment.length === 0) flush();
      for (const part of segment) {
        if (!(open && part.whole[0])) {
          flush();
          stretch.push(part.ax, part.ay);
        }
        stretch.push(part.bx, part.by);
        open = part.whole[1];
        if (!open) flush();
      }
    }
    flush();
  });
  return { lines: outLines, sources: sources ? outSources : undefined };
}

/**
 * #2439: a projection's curves (`ViewProjection.hiddenCurveShapes`) carried
 * onto the paper by the view's `toPage`, which moves and scales the view
 * plane and so takes a circle's centre and axes to the paper's.
 */
function curvesOnPage(
  shapes: Float64Array,
  toPage: (u: number, v: number) => [number, number]
): Float64Array {
  const out = new Float64Array(shapes.length);
  for (
    let at = 0;
    at + HIDDEN_CURVE_STRIDE <= shapes.length;
    at += HIDDEN_CURVE_STRIDE
  ) {
    out[at] = shapes[at]!;
    const [cu, cv] = [shapes[at + 1]!, shapes[at + 2]!];
    if (shapes[at] !== HIDDEN_CURVE_CIRCLE) continue;
    const [cx, cy] = toPage(cu, cv);
    const [ax, ay] = toPage(cu + shapes[at + 3]!, cv + shapes[at + 4]!);
    const [bx, by] = toPage(cu + shapes[at + 5]!, cv + shapes[at + 6]!);
    out.set([cx, cy, ax - cx, ay - cy, bx - cx, by - cy], at + 1);
  }
  return out;
}

/**
 * #2073: a view's hidden lines on the paper as the fewest continuous runs:
 * every repeated segment once, and pieces that meet end to end, with
 * nothing else meeting them there, joined into one polyline (closed where
 * it comes back to its start) when they are pieces of one projected edge,
 * or carry straight on from one edge to the next (within
 * `HIDDEN_JOIN_MIN_COS`). Hidden-line removal hands a curved edge over in
 * many short pieces, often more than once (the edge, the face silhouette
 * along it); each drawn alone restarts the dash pattern, so pieces shorter
 * than a dash print solid and a hidden port reads as a visible opening.
 * Joined, the pattern runs on along the curve, as a plotter would draw it.
 *
 * `sources` names the projected edge each line is a piece of
 * (`ViewProjection.hiddenSources`). Pieces of one edge always join, however
 * the projection turned them: the direction says nothing about a curve seen
 * nearly edge-on, whose chords double back at its ends. A line is always
 * one edge's own, so its segments join each other with or without
 * `sources`; lines with none are each taken as an edge of their own.
 *
 * Two edges that only share a corner stay two runs: joined, the dash that
 * ends on one puts its gap over the start of the next, and a short edge
 * after the corner would not print at all. Ends are one point when the
 * distance between them (not each coordinate's) is within `HIDDEN_JOIN_MM`.
 * Pure and order-preserving, so the same lines always give the same runs.
 *
 * Before any of that, what two edges draw in one place is drawn once
 * (`hiddenLinesDrawnOnce`): two samplings of one curve share no piece to
 * be found repeated, and each would carry dashes of its own. `curves`
 * names the exact curve each line lies on (#2439); within half
 * `hiddenPenMm`, the sheet's hidden pen, at most.
 */
export function joinHiddenRuns(
  drawnLines: readonly (readonly number[])[],
  drawnSources?: ArrayLike<number | undefined>,
  hiddenPenMm: number = SHEET_STROKE_WIDTH_MM.hidden,
  curves?: HiddenCurvesOnPaper,
  straight: readonly (readonly number[])[] = []
): { points: number[]; closed: boolean }[] {
  const { lines, sources } = hiddenLinesDrawnOnce(
    drawnLines,
    drawnSources,
    hiddenPenMm,
    curves,
    straight
  );
  const q = HIDDEN_JOIN_MM;
  // Each line as a chain of its own points, a point within `q` of the one
  // before it dropped: a piece of no length is none.
  const chains: (readonly number[])[] = [];
  const chainSource: (number | undefined)[] = [];
  lines.forEach((line, index) => {
    if (line.length < 4) return;
    let whole = true;
    for (let i = 2; i + 1 < line.length && whole; i += 2) {
      const dx = line[i]! - line[i - 2]!;
      const dy = line[i + 1]! - line[i - 1]!;
      whole = dx * dx + dy * dy > q * q;
    }
    const chain = whole ? line : [line[0]!, line[1]!];
    if (!whole) {
      let [lx, ly] = [line[0]!, line[1]!];
      for (let i = 2; i + 1 < line.length; i += 2) {
        const x = line[i]!;
        const y = line[i + 1]!;
        if ((x - lx) * (x - lx) + (y - ly) * (y - ly) > q * q) {
          (chain as number[]).push(x, y);
          lx = x;
          ly = y;
        }
      }
    }
    if (chain.length < 4) return;
    chains.push(chain);
    chainSource.push(sources?.[index]);
  });
  // Their ends welded into points: ends within `q` are one, at the place
  // the first of them has. Filed in cells twice `q` across, an end within
  // `q` of another is in its cell or the next one over towards it.
  const xs: number[] = [];
  const ys: number[] = [];
  const cells = new Map<number, number[]>();
  const size = 2 * q;
  const point = (x: number, y: number): number => {
    const fx = x / size;
    const fy = y / size;
    const cx = Math.floor(fx);
    const cy = Math.floor(fy);
    const nx = fx - cx < 0.5 ? cx - 1 : cx + 1;
    const ny = fy - cy < 0.5 ? cy - 1 : cy + 1;
    for (const key of [
      hiddenHash(cx, cy),
      hiddenHash(nx, cy),
      hiddenHash(cx, ny),
      hiddenHash(nx, ny)
    ])
      for (const id of cells.get(key) ?? [])
        if (Math.hypot(xs[id]! - x, ys[id]! - y) <= q) return id;
    const id = xs.length;
    xs.push(x);
    ys.push(y);
    const key = hiddenHash(cx, cy);
    const cell = cells.get(key);
    if (cell) cell.push(id);
    else cells.set(key, [id]);
    return id;
  };
  // In the order drawn: where ends weld, the earlier one's place is kept.
  const from: number[] = [];
  const to: number[] = [];
  for (const chain of chains) {
    from.push(point(chain[0]!, chain[1]!));
    to.push(point(chain.at(-2)!, chain.at(-1)!));
  }
  /** Per point, the chains that end there (one that closes on it, twice). */
  const incident: number[][] = xs.map(() => []);
  chains.forEach((_, c) => {
    incident[from[c]!]!.push(c);
    incident[to[c]!]!.push(c);
  });
  const used = new Uint8Array(chains.length);
  const other = (c: number, v: number) => (from[c] === v ? to[c]! : from[c]!);
  /** The point next to a chain's end at `v`, along the chain. */
  const besideEnd = (c: number, v: number): [number, number] => {
    const chain = chains[c]!;
    return from[c] === v
      ? [chain[2]!, chain[3]!]
      : [chain.at(-4)!, chain.at(-3)!];
  };
  /** A point where exactly two pieces meet and the line carries on. */
  const joint = (v: number): boolean => {
    const meeting = incident[v]!;
    if (meeting.length !== 2) return false;
    const [first, second] = meeting as [number, number];
    // One edge's own pieces: its shape on the paper is the edge's.
    if (first === second) return true;
    const source = chainSource[first];
    if (source !== undefined && source === chainSource[second]) return true;
    const [ax, ay] = besideEnd(first, v);
    const [bx, by] = besideEnd(second, v);
    const [ux, uy] = [ax - xs[v]!, ay - ys[v]!];
    const [wx, wy] = [bx - xs[v]!, by - ys[v]!];
    // Straight on: the two pieces leave the point in opposite directions.
    return (
      -(ux * wx + uy * wy) >=
      HIDDEN_JOIN_MIN_COS * Math.hypot(ux, uy) * Math.hypot(wx, wy)
    );
  };
  const walk = (start: number, first: number) => {
    let points = [xs[start]!, ys[start]!];
    let at = start;
    let chain = first;
    let closed = false;
    for (;;) {
      used[chain] = 1;
      const own = chains[chain]!;
      const forward = from[chain] === at;
      const n = own.length / 2;
      // Its points between its two ends, in the direction walked.
      if (forward && points.length === 2) {
        points = own.slice(0, -2);
        points[0] = xs[start]!;
        points[1] = ys[start]!;
      } else
        for (let k = 1; k + 1 < n; k += 1) {
          const i = forward ? k : n - 1 - k;
          points.push(own[i * 2]!, own[i * 2 + 1]!);
        }
      at = other(chain, at);
      if (at === start && points.length >= 6) {
        closed = true;
        break;
      }
      points.push(xs[at]!, ys[at]!);
      // Only a plain joint carries on; a branch, a corner or an end stops
      // the run.
      if (at === start || !joint(at)) break;
      const next = incident[at]!;
      const onward = next[0] === chain ? next[1]! : next[0]!;
      if (used[onward]) break;
      chain = onward;
    }
    return { points, closed };
  };
  const runs: { points: number[]; closed: boolean }[] = [];
  // Open runs from their ends (and branch points and corners) first, then
  // the loops left over, each from its first piece in input order.
  for (let c = 0; c < chains.length; c += 1) {
    if (used[c]) continue;
    for (const v of [from[c]!, to[c]!]) {
      if (used[c] || joint(v)) continue;
      runs.push(walk(v, c));
    }
  }
  for (let c = 0; c < chains.length; c += 1)
    if (!used[c]) runs.push(walk(from[c]!, c));
  return runs;
}

/**
 * #2166: whether a mark prints whole: every point of its strokes, and the
 * box of each of its texts (as wide as the writers set it, cap height
 * tall), on the paper. The page drops or cuts what lies past the edge, so a
 * mark that fails this would leave the export without some of it — a
 * dimension's value, or its line — while the sheet still lists it.
 */
export function sheetMarksOnPaper(
  strokes: readonly SheetStroke[],
  texts: readonly SheetText[],
  paper: { width: number; height: number }
): boolean {
  const edge = paperEdge(paper);
  const on = (x: number, y: number) => insideRect(edge, x, y);
  for (const stroke of strokes)
    for (let i = 0; i + 1 < stroke.points.length; i += 2)
      if (!on(stroke.points[i]!, stroke.points[i + 1]!)) return false;
  for (const text of texts)
    for (const [x, y] of textCorners(text)) if (!on(x, y)) return false;
  return true;
}

/**
 * The corners of a text's box on the paper: as wide as the writers set it,
 * cap height tall, turned with it. None for an empty text.
 */
function textCorners(text: SheetText): [number, number][] {
  if (!text.text) return [];
  const width = textWidthMm(text.text, text.sizeMm, text.bold);
  const shift =
    text.align === 'middle' ? width / 2 : text.align === 'end' ? width : 0;
  const radians = ((text.angleDeg ?? 0) * Math.PI) / 180;
  const [cos, sin] = [Math.cos(radians), Math.sin(radians)];
  const x0 = text.x - cos * shift;
  const y0 = text.y - sin * shift;
  return (
    [
      [0, 0],
      [width, 0],
      [0, text.sizeMm],
      [width, text.sizeMm]
    ] as const
  ).map(([along, up]) => [
    x0 + cos * along - sin * up,
    y0 + sin * along + cos * up
  ]);
}

/** The upright box around `points`, or null for none. */
function boundsOf(
  points: readonly (readonly [number, number])[]
): PaperRect | null {
  if (points.length === 0) return null;
  const rect = {
    minX: Infinity,
    minY: Infinity,
    maxX: -Infinity,
    maxY: -Infinity
  };
  for (const [x, y] of points) {
    rect.minX = Math.min(rect.minX, x);
    rect.minY = Math.min(rect.minY, y);
    rect.maxX = Math.max(rect.maxX, x);
    rect.maxY = Math.max(rect.maxY, y);
  }
  return rect;
}

/** Whether two boxes share any area (touching edges do not). */
function rectsOverlap(a: PaperRect, b: PaperRect): boolean {
  return (
    a.minX < b.maxX && b.minX < a.maxX && a.minY < b.maxY && b.minY < a.maxY
  );
}

/**
 * What else a page prints, for a mark still to be placed to keep clear of:
 * boxes (views, texts, pictures, the title block) and lines (dimensions,
 * leaders, cutting lines). `add` takes another box. `sides` gives the left
 * and right sides of every box and line's extent that reaches into the band
 * from `minY` to `maxY`: where a mark beside them may start or end.
 */
interface PageObstacles {
  crosses(rect: PaperRect): boolean;
  add(rect: PaperRect): void;
  sides(minY: number, maxY: number): number[];
}

function pageObstacles(
  boxes: readonly PaperRect[],
  strokes: readonly SheetStroke[]
): PageObstacles {
  const rects = [...boxes];
  const lines = strokes.flatMap((stroke) => {
    const points: [number, number][] = [];
    for (let i = 0; i + 1 < stroke.points.length; i += 2)
      points.push([stroke.points[i]!, stroke.points[i + 1]!]);
    if (stroke.closed && points.length > 2) points.push(points[0]!);
    const bounds = boundsOf(points);
    return bounds ? [{ points, bounds }] : [];
  });
  return {
    add: (rect) => void rects.push(rect),
    sides: (minY, maxY) =>
      [...rects, ...lines.map((line) => line.bounds)].flatMap((box) =>
        box.maxY > minY && box.minY < maxY ? [box.minX, box.maxX] : []
      ),
    crosses: (rect) => {
      if (rects.some((box) => rectsOverlap(box, rect))) return true;
      // A line along the box's edge only touches it.
      const inner = {
        minX: rect.minX + 1e-6,
        minY: rect.minY + 1e-6,
        maxX: rect.maxX - 1e-6,
        maxY: rect.maxY - 1e-6
      };
      return lines.some(({ points, bounds }) => {
        if (
          bounds.minX > inner.maxX ||
          bounds.maxX < inner.minX ||
          bounds.minY > inner.maxY ||
          bounds.maxY < inner.minY
        )
          return false;
        if (points.length === 1)
          return insideRect(inner, points[0]![0], points[0]![1]);
        for (let i = 0; i + 1 < points.length; i += 1)
          if (
            clipSegment(
              inner,
              points[i]![0],
              points[i]![1],
              points[i + 1]![0],
              points[i + 1]![1]
            )
          )
            return true;
        return false;
      });
    }
  };
}

/**
 * The page for a sheet whose views are all projected. Views missing from
 * `views` (stale, refused or still projecting) are simply not drawn; the
 * export path refuses before calling this unless every view is ready.
 */
export function composeSheetPage(
  sheet: DrawingSheet,
  views: readonly ComposedView[],
  context: SheetPageContext,
  /** D02 dimensions and notes, already laid out on this page. */
  annotations?: {
    strokes: SheetStroke[];
    texts: SheetText[];
    images?: SheetImage[];
  }
): SheetPage {
  const marks = composeSectionMarks(sheet, views, context.units);
  const details = composeDetailMarks(sheet, views, context.units);
  const auxiliaries = composeAuxiliaryMarks(sheet, views, context.units);
  const paper = drawingPaperMm(sheet.paper);
  const strokes: SheetStroke[] = [
    {
      kind: 'border',
      points: rect(
        SHEET_MARGIN_MM,
        SHEET_MARGIN_MM,
        paper.width - 2 * SHEET_MARGIN_MM,
        paper.height - 2 * SHEET_MARGIN_MM
      ),
      closed: true
    }
  ];
  // What two hidden lines may be apart and print as one (#2439).
  const hiddenPenMm =
    sheet.format?.lineWidthsMm?.hidden ?? SHEET_STROKE_WIDTH_MM.hidden;
  for (const { view, projection } of views) {
    if (!projection.bounds) continue;
    const toPage = viewPageTransform(
      view,
      projection.bounds,
      sheet,
      context.units
    );
    if (projection.hatch)
      strokes.push(...hatchStrokes(projection.hatch, toPage));
    // A detail draws only what lies inside its circle (D03, v78).
    const clip = viewClipCircle(view, context.units);
    // Hidden first, so a visible line drawn over a coincident hidden one wins.
    for (const [kind, lines] of [
      ['hidden', projection.hidden],
      ['visible', projection.visible]
    ] as const) {
      const pieces: number[][] = [];
      // The projected edge each piece is of, for the hidden ones, and the
      // curve it lies on (#2439).
      const sources: (number | undefined)[] = [];
      const curveOf: number[] = [];
      const hiddenCurves =
        kind === 'hidden' ? projection.hiddenCurves : undefined;
      // A hidden piece of a straight line in space is drawn as main draws
      // every line: as it is, a stroke of its own (#2439).
      const straight =
        kind === 'hidden' ? projection.hiddenStraight : undefined;
      const straightDrawn: number[][] = [];
      // #2877: per piece of a visible line, whether it is straight-sided.
      const straightSided: boolean[] = [];
      lines.forEach((line, index) => {
        let drawn: number[][];
        if (clip) {
          const page: [number, number][] = [];
          for (let i = 0; i + 1 < line.length; i += 2)
            page.push(toPage(line[i]!, line[i + 1]!));
          drawn = clipPolylineToCircle(page, clip).map((piece) => piece.flat());
        } else {
          // Flat from the start: a dense sheet has hundreds of thousands.
          const flat = new Array<number>(line.length - (line.length % 2));
          for (let i = 0; i + 1 < line.length; i += 2) {
            const [x, y] = toPage(line[i]!, line[i + 1]!);
            flat[i] = x;
            flat[i + 1] = y;
          }
          drawn = [flat];
        }
        for (const piece of drawn) {
          if (straight?.[index]) {
            // The kernel calls it straight: never a sampled curve.
            strokes.push({ kind, points: piece });
            straightDrawn.push(piece);
            continue;
          }
          pieces.push(piece);
          sources.push(projection.hiddenSources?.[index]);
          curveOf.push(hiddenCurves?.[index] ?? -1);
          straightSided.push(
            kind === 'visible' && projection.visibleStraight?.[index] === 1
          );
        }
      });
      // #2073: hidden pieces joined, so the dash runs on along a curve.
      if (kind === 'hidden')
        for (const run of joinHiddenRuns(
          pieces,
          sources,
          hiddenPenMm,
          hiddenCurves && projection.hiddenCurveShapes
            ? {
                classOf: curveOf,
                shapes: curvesOnPage(projection.hiddenCurveShapes, toPage)
              }
            : undefined,
          straightDrawn
        ))
          strokes.push(viewStroke(kind, run.points, run.closed));
      else
        pieces.forEach((points, index) =>
          strokes.push(viewStroke(kind, points, false, straightSided[index]))
        );
    }
    // M01: cosmetic threads, drawn by convention over the view's lines.
    const threads = context.cosmeticThreads?.(view);
    for (const stroke of threads
      ? cosmeticThreadStrokes(
          threads.threads,
          drawingViewFrame(view),
          toPage,
          threads.occluded
        )
      : []) {
      // A view drawn without hidden lines draws no hidden thread either.
      if (stroke.kind === 'hidden' && !view.hiddenLines) continue;
      const page: [number, number][] = [];
      for (let i = 0; i + 1 < stroke.points.length; i += 2)
        page.push([stroke.points[i]!, stroke.points[i + 1]!]);
      for (const piece of clip ? clipPolylineToCircle(page, clip) : [page])
        strokes.push({ kind: stroke.kind, points: piece.flat() });
    }
  }
  const block = titleBlock(sheet, context);
  // #2110: each approximate section's note, placed last: clear of every
  // view, text, line and picture the page prints, of the title block, and
  // of the border's line as it prints, at its pen (#2439).
  const crowded: NonNullable<SheetPage['crowdedSectionNotes']> = [];
  const crowdedScales: string[] = [];
  const scaleNotes = views.flatMap(({ view, projection }) => {
    // A detail's printed caption already states its scale.
    const scale = !view.detail && differingViewScale(view, sheet);
    if (!scale || !projection.bounds) return [];
    const box = viewPageBox(view, projection.bounds, sheet, context.units);
    const name = view.section
      ? sectionCaption(view.section.label)
      : view.auxiliary
        ? auxiliaryCaption(view.auxiliary.label)
        : drawingViewOrientationLabel(view);
    return [
      {
        box,
        name,
        text: `SCALE ${scale}`,
        centerX: view.centerMm.x,
        captionY: box.y - SECTION_CAPTION_GAP_MM,
        below: true
      }
    ];
  });
  const scaleTexts: SheetText[] = [];
  if (marks.notes.length > 0 || scaleNotes.length > 0) {
    const pen =
      (sheet.format?.lineWidthsMm?.border ?? SHEET_STROKE_WIDTH_MM.border) / 2;
    const [left, bottom, right, top] = [
      SHEET_MARGIN_MM,
      SHEET_MARGIN_MM,
      paper.width - SHEET_MARGIN_MM,
      paper.height - SHEET_MARGIN_MM
    ];
    const borderBands = [
      {
        minX: left - pen,
        minY: bottom - pen,
        maxX: right + pen,
        maxY: bottom + pen
      },
      { minX: left - pen, minY: top - pen, maxX: right + pen, maxY: top + pen },
      {
        minX: left - pen,
        minY: bottom - pen,
        maxX: left + pen,
        maxY: top + pen
      },
      {
        minX: right - pen,
        minY: bottom - pen,
        maxX: right + pen,
        maxY: top + pen
      }
    ];
    /** Inside the border's ink, across the page. */
    const frame = { minX: left + pen, maxX: right - pen };
    const boxOf = (box: {
      x: number;
      y: number;
      width: number;
      height: number;
    }) => ({
      minX: box.x,
      minY: box.y,
      maxX: box.x + box.width,
      maxY: box.y + box.height
    });
    const obstacles = pageObstacles(
      [
        ...views.flatMap(({ view, projection }) =>
          projection.bounds
            ? [
                boxOf(
                  viewPageBox(view, projection.bounds, sheet, context.units)
                )
              ]
            : []
        ),
        boxOf(titleBlockBox(sheet)),
        ...borderBands,
        ...(annotations?.images ?? []).map(boxOf),
        ...[
          ...marks.texts,
          ...details.texts,
          ...auxiliaries.texts,
          ...(annotations?.texts ?? [])
        ].flatMap((text) => {
          const box = boundsOf(textCorners(text));
          return box ? [box] : [];
        })
      ],
      [
        ...marks.strokes,
        ...details.strokes,
        ...auxiliaries.strokes,
        ...(annotations?.strokes ?? [])
      ]
    );
    for (const note of marks.notes) {
      const placed = viewNotePlacement(
        note,
        SECTION_APPROXIMATE_NOTE,
        paper,
        frame,
        obstacles
      );
      marks.texts.push({
        x: placed.x,
        y: placed.y,
        sizeMm: SECTION_NOTE_MM,
        text: SECTION_APPROXIMATE_NOTE,
        align: 'middle'
      });
      if (placed.crowded)
        crowded.push({ viewId: note.viewId, label: note.label });
    }
    for (const note of scaleNotes) {
      const placed = viewNotePlacement(
        note,
        note.text,
        paper,
        frame,
        obstacles
      );
      scaleTexts.push({
        x: placed.x,
        y: placed.y,
        sizeMm: SECTION_NOTE_MM,
        text: note.text,
        align: 'middle'
      });
      if (placed.crowded) crowdedScales.push(note.name);
    }
  }
  // Views and annotations can be placed past the paper's edge (a smaller
  // paper, a drag); what lies there is not on the page, so it is not drawn.
  // #2166: by the edge the off-paper check reads (`paperEdge`).
  const onPaper = paperEdge(paper);
  const weights = sheet.format?.lineWidthsMm;
  // D02 (v92): a picture is kept whole while any of it is on the paper (the
  // writers clip to the page); one wholly off it is not drawn. #2166: by the
  // same edge as every other mark, so a picture the off-paper check passes
  // (`sheetBoxOnPaper`) is one the page draws: moved, at its size, by the
  // hair it lies past the edge, as a stroke's points are (`ontoPaper`).
  const images = (annotations?.images ?? []).flatMap((image) => {
    if (
      image.x > onPaper.maxX ||
      image.y > onPaper.maxY ||
      image.x + image.width < onPaper.minX ||
      image.y + image.height < onPaper.minY
    )
      return [];
    if (!sheetBoxOnPaper(image, paper)) return [image];
    const x = Math.max(0, Math.min(image.x, paper.width - image.width));
    const y = Math.max(0, Math.min(image.y, paper.height - image.height));
    return [x === image.x && y === image.y ? image : { ...image, x, y }];
  });
  return {
    widthMm: paper.width,
    heightMm: paper.height,
    ...(weights && Object.keys(weights).length > 0
      ? { strokeWidthsMm: { ...weights } }
      : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(crowded.length > 0 ? { crowdedSectionNotes: crowded } : {}),
    ...(crowdedScales.length > 0 ? { crowdedScaleNotes: crowdedScales } : {}),
    ...(context.substitution?.length
      ? { substitution: context.substitution }
      : {}),
    strokes: [
      ...strokes,
      ...marks.strokes,
      ...details.strokes,
      ...auxiliaries.strokes,
      ...(annotations?.strokes ?? []),
      ...block.strokes
    ]
      .flatMap((stroke) => clipStroke(stroke, onPaper))
      .map((stroke) => {
        const points = ontoPaper(stroke.points, paper);
        return points === stroke.points ? stroke : { ...stroke, points };
      }),
    texts: [
      ...marks.texts,
      ...details.texts,
      ...auxiliaries.texts,
      ...scaleTexts,
      ...(annotations?.texts ?? []),
      ...block.texts,
      ...(context.substitution?.length
        ? substitutionNote(sheet, context.substitution)
        : [])
    ]
      .filter((text) => insideRect(onPaper, text.x, text.y))
      .map((text) => {
        const [x, y] = ontoPaper([text.x, text.y], paper);
        return x === text.x && y === text.y ? text : { ...text, x: x!, y: y! };
      })
  };
}

// ---------------------------------------------------------------------------
// D03 section views

/** Hatch line spacing on the paper, in millimetres (ISO 128-50). */
export const SECTION_HATCH_SPACING_MM = 2.5;
/** How far the cutting-plane line runs past its view's extent. */
const SECTION_LINE_OVERRUN_MM = 4;
/** Length of the cutting-plane line's thick ends. */
const SECTION_END_MM = 6;
/** The section arrows: shaft, head length and half width. */
const SECTION_ARROW_MM = 8;
const SECTION_ARROW_HEAD_MM = 3;
const SECTION_ARROW_HALF_WIDTH_MM = 0.9;
export const SECTION_LABEL_MM = 5;
/**
 * From an arrow's line to the middle of the letter beside it: half the
 * letter, the arrowhead's half width and a millimetre of paper. At 2 mm the
 * arrow ran through the letter and read as struck through it.
 */
const SECTION_LETTER_OFFSET_MM =
  SECTION_LABEL_MM / 2 + SECTION_ARROW_HALF_WIDTH_MM + 1;
/** From a section view's footprint to its caption's far side. */
const SECTION_CAPTION_GAP_MM = 7;

/** The caption printed under a section view: "SECTION A-A". */
export function sectionCaption(label: string): string {
  // WinAnsi's en dash would print as a hyphen anyway (`sheetSafeText`).
  return `SECTION ${label}-${label}`;
}

/**
 * #2110: the note beside the caption of a section cut from the bodies'
 * tessellation rather than exactly. The drawing's recipient has no
 * properties panel, so the printed sheet says so itself.
 */
export const SECTION_APPROXIMATE_NOTE =
  'APPROXIMATE: CUT FROM THE TESSELLATION, NOT DIMENSIONABLE';
const SECTION_NOTE_MM = 2.5;
/** The least paper left around the note: its comma hangs under the line. */
const SECTION_NOTE_INSET_MM = 1;

/** How far from where it reads best a note is still tried, in lines. */
const SECTION_NOTE_ROWS = 8;

/** An approximate section's note, still to be placed on the page. */
interface SectionNoteRequest {
  viewId: DrawingViewId;
  label: string;
  /** The section view's centre across the page, and its footprint. */
  centerX: number;
  box: { y: number; height: number };
  /** Its caption's baseline, and whether that is under the view. */
  captionY: number;
  below: boolean;
}

/**
 * #2110: where a section's approximation note prints (the middle of its
 * baseline), so that all of it is on the paper and none of it over another
 * mark. The page draws no text whose anchor is off the paper and the writers
 * cut the rest at the edge, and a section whose note went missing, or sat
 * unreadable over a neighbouring view or a sheet note, would export as an
 * exact one.
 *
 * Tried in order: beyond the caption, away from the view, where it reads
 * with the caption; in the gap between the caption and the view; beyond the
 * view on its other side; then line by line further out on either side, up
 * to `SECTION_NOTE_ROWS` lines. It is as wide as a small view, so along the
 * caption it is moved in from the left or right side of the border
 * (`frame`) by as much as it would overrun, and no further than the paper's
 * edge where the frame is too narrow for it: across the border's line it
 * would print over it. The first place on the paper that `obstacles` (the
 * border's line among them) leaves clear is taken and added to them, for
 * the next section's note. With none clear along the caption, each of those
 * lines is tried again further along it, from the nearest out: against
 * either side of the frame, and just past either side of every mark in its
 * way, so a neighbouring view does not refuse a note the page has room for
 * beside it (#2439).
 *
 * With none clear the note is `crowded`: it goes where it would have with
 * nothing else on the page, for the sheet on screen to keep saying so, and
 * the export is refused (`sectionNoteRefusal`).
 */
function viewNotePlacement(
  note: Pick<SectionNoteRequest, 'centerX' | 'box' | 'captionY' | 'below'>,
  text: string,
  paper: { width: number; height: number },
  frame: { minX: number; maxX: number },
  obstacles: PageObstacles
): { x: number; y: number; crowded: boolean } {
  const { box, captionY, below } = note;
  const inset = SECTION_NOTE_INSET_MM;
  const caption = SECTION_LABEL_MM * 0.7;
  const candidates = below
    ? [
        captionY - SECTION_NOTE_MM - 1.5,
        captionY + caption + 0.5,
        box.y + box.height + 1.5
      ]
    : [
        captionY + caption + 1.5,
        captionY - SECTION_NOTE_MM - 0.5,
        box.y - SECTION_NOTE_MM - 1.5
      ];
  const top = paper.height - inset - SECTION_NOTE_MM;
  const half = textWidthMm(text, SECTION_NOTE_MM) / 2;
  const within = (low: number, high: number) =>
    Math.min(Math.max(note.centerX, low), Math.max(high, low));
  const wide = frame.maxX - frame.minX >= 2 * (half + inset);
  const x = wide
    ? within(frame.minX + inset + half, frame.maxX - inset - half)
    : within(half + inset, paper.width - half - inset);
  const onPaper = (y: number) => y >= inset && y <= top;
  const rectAt = (at: number, y: number): PaperRect => ({
    minX: at - half,
    minY: y,
    maxX: at + half,
    maxY: y + SECTION_NOTE_MM
  });
  const line = SECTION_NOTE_MM + 1.5;
  const away = below ? -1 : 1;
  const rows = [...candidates];
  for (let k = 1; k <= SECTION_NOTE_ROWS; k += 1)
    rows.push(
      candidates[0]! + away * k * line,
      candidates[2]! - away * k * line
    );
  const clear = rows.find(
    (y) => onPaper(y) && !obstacles.crosses(rectAt(x, y))
  );
  if (clear !== undefined) {
    obstacles.add(rectAt(x, clear));
    return { x, y: clear, crowded: false };
  }
  // Further along each line: where the note's ends meet the frame, or clear
  // a mark in its way, nearest first.
  const [low, high] = wide
    ? [frame.minX + inset + half, frame.maxX - inset - half]
    : [half + inset, paper.width - half - inset];
  for (const y of rows) {
    if (!onPaper(y)) continue;
    const along = [
      low,
      high,
      ...obstacles
        .sides(y - inset, y + SECTION_NOTE_MM + inset)
        .flatMap((side) => [side + inset + half, side - inset - half])
    ]
      .filter((at) => at >= low - 1e-9 && at <= high + 1e-9)
      .sort((a, b) => Math.abs(a - x) - Math.abs(b - x) || a - b);
    const at = along.find(
      (candidate) => !obstacles.crosses(rectAt(candidate, y))
    );
    if (at !== undefined) {
      obstacles.add(rectAt(at, y));
      return { x: at, y, crowded: false };
    }
  }
  const y =
    candidates.find(onPaper) ?? Math.min(Math.max(candidates[0]!, inset), top);
  return { x, y, crowded: true };
}

/**
 * #2110: why a page cannot export: an approximate section's note has no
 * place clear of the page's other marks (`SheetPage.crowdedSectionNotes`),
 * and printed over one of them the section would pass for an exact one.
 * Names each section; null for a page that places every note.
 */
export function sectionNoteRefusal(
  page: Pick<SheetPage, 'crowdedSectionNotes'>
): string | null {
  const names = (page.crowdedSectionNotes ?? []).map(({ label }) =>
    sectionCaption(label).replace('SECTION', 'Section')
  );
  if (names.length === 0) return null;
  const one = names.length === 1;
  const list = one
    ? names[0]!
    : `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}`;
  return `The ${one ? 'note' : 'notes'} that ${list} ${one ? 'is' : 'are'} approximate ${one ? 'has' : 'have'} no clear place by the ${one ? 'section' : 'sections'}: views, annotations or the title block take every one. Move the ${one ? 'section' : 'sections'}, or what is beside ${one ? 'it' : 'them'}, to export.`;
}

/** Export refuses a scale change whose printed label has no clear place. */
export function sheetPrintNoteRefusal(page: SheetPage): string | null {
  const approximation = sectionNoteRefusal(page);
  if (approximation) return approximation;
  return page.crowdedScaleNotes?.length
    ? `No clear place to print the scale for ${page.crowdedScaleNotes.join(', ')}. Move the view or what is beside it to export.`
    : null;
}

/**
 * 45° hatching over a section view's cut faces, on the paper. Lines sit at
 * whole multiples of the spacing measured from the paper's corner, so a view
 * moved by a whole step hatches identically, and each is clipped to the
 * union of the cut triangles: the pieces one line crosses are merged where
 * neighbouring triangles meet, so a face hatches as one run per crossing.
 * The cut faces' curved boundaries are chords of the display tolerance.
 */
export function hatchStrokes(
  triangles: ArrayLike<number>,
  toPage: (u: number, v: number) => [number, number],
  spacing = SECTION_HATCH_SPACING_MM
): SheetStroke[] {
  // s runs across the hatch lines, t along them (direction (1, 1)/√2).
  const lines = new Map<number, [number, number][]>();
  for (let i = 0; i + 5 < triangles.length; i += 6) {
    const corners = [0, 2, 4].map((o) => {
      const [x, y] = toPage(triangles[i + o]!, triangles[i + o + 1]!);
      return [(x - y) / Math.SQRT2, (x + y) / Math.SQRT2] as const;
    });
    const sMin = Math.min(...corners.map(([c]) => c));
    const sMax = Math.max(...corners.map(([c]) => c));
    for (let k = Math.ceil(sMin / spacing); k * spacing <= sMax; k += 1) {
      const s = k * spacing;
      const ts: number[] = [];
      for (let e = 0; e < 3; e += 1) {
        const [s0, t0] = corners[e]!;
        const [s1, t1] = corners[(e + 1) % 3]!;
        if ((s0 - s) * (s1 - s) > 0 || s0 === s1) continue;
        ts.push(t0 + ((t1 - t0) * (s - s0)) / (s1 - s0));
      }
      if (ts.length < 2) continue;
      const low = Math.min(...ts);
      const high = Math.max(...ts);
      if (high - low <= 1e-9) continue;
      let pieces = lines.get(k);
      if (!pieces) lines.set(k, (pieces = []));
      pieces.push([low, high]);
    }
  }
  const strokes: SheetStroke[] = [];
  for (const k of [...lines.keys()].sort((a, b) => a - b)) {
    const s = k * spacing;
    const pieces = lines.get(k)!.sort((a, b) => a[0] - b[0]);
    let [from, to] = pieces[0]!;
    const emit = () => {
      const a = [(s + from) / Math.SQRT2, (from - s) / Math.SQRT2];
      const b = [(s + to) / Math.SQRT2, (to - s) / Math.SQRT2];
      strokes.push({ kind: 'hatch', points: [a[0]!, a[1]!, b[0]!, b[1]!] });
    };
    for (const [low, high] of pieces.slice(1)) {
      if (low <= to + 1e-6) to = Math.max(to, high);
      else {
        emit();
        [from, to] = [low, high];
      }
    }
    emit();
  }
  return strokes;
}

function sectionArrow(
  tail: [number, number],
  sight: [number, number]
): SheetStroke[] {
  const tip: [number, number] = [
    tail[0] + sight[0] * SECTION_ARROW_MM,
    tail[1] + sight[1] * SECTION_ARROW_MM
  ];
  const base: [number, number] = [
    tip[0] - sight[0] * SECTION_ARROW_HEAD_MM,
    tip[1] - sight[1] * SECTION_ARROW_HEAD_MM
  ];
  const w = SECTION_ARROW_HALF_WIDTH_MM;
  return [
    { kind: 'thin', points: [tail[0], tail[1], base[0], base[1]] },
    {
      kind: 'dimension',
      filled: true,
      closed: true,
      points: [
        tip[0],
        tip[1],
        base[0] - sight[1] * w,
        base[1] + sight[0] * w,
        base[0] + sight[1] * w,
        base[1] - sight[0] * w
      ]
    }
  ];
}

/**
 * Where a section view's cutting-plane line lies on its source view, on the
 * paper, with its direction of sight there; null when the source is not
 * drawn yet or the two do not fold.
 */
export function sectionLineOnPage(
  sheet: Pick<DrawingSheet, 'scale'>,
  section: DrawingView,
  source: ComposedView,
  units: UnitSystem
): {
  from: [number, number];
  to: [number, number];
  sight: [number, number];
  /** D03 (v93): a stepped line's corners, from `from` to `to`. */
  points?: [number, number][];
} | null {
  const bounds = source.projection.bounds;
  if (!section.section || !bounds) return null;
  if (section.section.frame) {
    // D03 (v91): a free section's line, at an angle, across the source's
    // footprint and a little past it.
    const { sight, depth } = drawingFreeSectionLine(
      source.view.orientation,
      section.section.frame,
      section.section.depth
    );
    const t: [number, number] = [-sight[1], sight[0]];
    const origin: [number, number] = [sight[0] * depth, sight[1] * depth];
    let low = -Infinity;
    let high = Infinity;
    for (const [axis, min, max] of [
      [0, bounds.minU, bounds.maxU],
      [1, bounds.minV, bounds.maxV]
    ] as const) {
      if (Math.abs(t[axis]) < 1e-12) {
        if (origin[axis] < min || origin[axis] > max) return null;
        continue;
      }
      const a = (min - origin[axis]) / t[axis];
      const b = (max - origin[axis]) / t[axis];
      low = Math.max(low, Math.min(a, b));
      high = Math.min(high, Math.max(a, b));
    }
    if (!(high >= low)) return null;
    const toPage = viewPageTransform(source.view, bounds, sheet, units);
    const from = toPage(origin[0] + t[0] * low, origin[1] + t[1] * low);
    const to = toPage(origin[0] + t[0] * high, origin[1] + t[1] * high);
    const overrun = SECTION_LINE_OVERRUN_MM;
    return {
      from: [from[0] - t[0] * overrun, from[1] - t[1] * overrun],
      to: [to[0] + t[0] * overrun, to[1] + t[1] * overrun],
      sight
    };
  }
  const line = drawingSectionLine(
    source.view.orientation,
    section.orientation,
    section.section.depth
  );
  if (!line) return null;
  const toPage = viewPageTransform(source.view, bounds, sheet, units);
  const overrun = SECTION_LINE_OVERRUN_MM;
  // A step to the depth the line already runs at draws no jog.
  const steps = drawingEffectiveSectionSteps(
    section.section.depth,
    section.section.steps ?? []
  );
  if (steps.length > 0) {
    // D03 (v93): the line runs at each segment's depth and jogs at each
    // step, on the source at ±depth (one sign for every segment).
    const sign = drawingSectionLine(
      source.view.orientation,
      section.orientation,
      1
    )!.at;
    const across = (depth: number) => (depth === 0 ? 0 : sign * depth);
    const horizontal = line.axis === 'horizontal';
    const [low, high] = horizontal
      ? [bounds.minU, bounds.maxU]
      : [bounds.minV, bounds.maxV];
    const model: [number, number][] = [];
    const point = (along: number, at: number): [number, number] =>
      horizontal ? [along, at] : [at, along];
    let depth = section.section.depth;
    model.push(point(low, across(depth)));
    for (const step of steps) {
      model.push(point(step.at, across(depth)));
      depth = step.depth;
      model.push(point(step.at, across(depth)));
    }
    model.push(point(high, across(depth)));
    const points = model.map(([u, v]) => toPage(u, v));
    const unit = horizontal ? [1, 0] : [0, 1];
    points[0] = [
      points[0]![0] - unit[0]! * overrun,
      points[0]![1] - unit[1]! * overrun
    ];
    const last = points.length - 1;
    points[last] = [
      points[last]![0] + unit[0]! * overrun,
      points[last]![1] + unit[1]! * overrun
    ];
    return {
      from: points[0],
      to: points[last],
      sight: line.sight,
      points
    };
  }
  if (line.axis === 'horizontal') {
    const [x0, y] = toPage(bounds.minU, line.at);
    const [x1] = toPage(bounds.maxU, line.at);
    return {
      from: [x0 - overrun, y],
      to: [x1 + overrun, y],
      sight: line.sight
    };
  }
  const [x, y0] = toPage(line.at, bounds.minV);
  const [, y1] = toPage(line.at, bounds.maxV);
  return { from: [x, y0 - overrun], to: [x, y1 + overrun], sight: line.sight };
}

/**
 * The marks every section view puts on the page: its cutting-plane line
 * across the source view (thin chain, thick ends, arrows in the direction
 * of sight and the section's letter at each), and its caption under the
 * section view itself. A mark is drawn once the view it sits on is.
 */
export function composeSectionMarks(
  sheet: Pick<DrawingSheet, 'paper' | 'scale' | 'views'>,
  views: readonly ComposedView[],
  units: UnitSystem
): {
  strokes: SheetStroke[];
  texts: SheetText[];
  /** #2110: the approximate sections' notes, for the page to place. */
  notes: SectionNoteRequest[];
} {
  const strokes: SheetStroke[] = [];
  const texts: SheetText[] = [];
  const notes: SectionNoteRequest[] = [];
  const drawn = new Map(views.map((entry) => [entry.view.viewId, entry]));
  for (const view of sheet.views) {
    if (!view.section) continue;
    const label = view.section.label;
    const source = drawn.get(view.section.sourceViewId);
    const line = source && sectionLineOnPage(sheet, view, source, units);
    if (line) {
      const { from, to, sight } = line;
      const path = line.points ?? [from, to];
      strokes.push({ kind: 'chain', points: path.flat() });
      const direction = (a: [number, number], b: [number, number]) => {
        const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [(b[0] - a[0]) / length, (b[1] - a[1]) / length] as [
          number,
          number
        ];
      };
      const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
      const end = Math.min(SECTION_END_MM, length / 3);
      // D03 (v93): a stepped line is thick where it changes direction too.
      for (let i = 1; i + 1 < path.length; i += 1) {
        const corner = path[i]!;
        for (const neighbour of [path[i - 1]!, path[i + 1]!]) {
          const span = Math.hypot(
            neighbour[0] - corner[0],
            neighbour[1] - corner[1]
          );
          if (span === 0) continue;
          const toward = direction(corner, neighbour);
          const reach = Math.min(end / 2, span / 2);
          strokes.push({
            kind: 'cutting',
            points: [
              corner[0],
              corner[1],
              corner[0] + toward[0] * reach,
              corner[1] + toward[1] * reach
            ]
          });
        }
      }
      for (const [point, inward] of [
        [from, direction(path[0]!, path[1]!)],
        [to, direction(path[path.length - 1]!, path[path.length - 2]!)]
      ] as const) {
        strokes.push({
          kind: 'cutting',
          points: [
            point[0],
            point[1],
            point[0] + inward[0] * end,
            point[1] + inward[1] * end
          ]
        });
        strokes.push(...sectionArrow([point[0], point[1]], sight));
        // The letter beside the arrow, on the side away from the view.
        texts.push({
          x:
            point[0] -
            inward[0] * SECTION_LETTER_OFFSET_MM +
            sight[0] * (SECTION_ARROW_MM * 0.6),
          y:
            point[1] -
            inward[1] * SECTION_LETTER_OFFSET_MM +
            sight[1] * (SECTION_ARROW_MM * 0.6) -
            SECTION_LABEL_MM / 2,
          sizeMm: SECTION_LABEL_MM,
          text: label,
          bold: true,
          align: 'middle'
        });
      }
    }
    const own = drawn.get(view.viewId);
    if (own?.projection.bounds) {
      const box = viewPageBox(view, own.projection.bounds, sheet, units);
      // Above the view (ISO 128-44), unless that is toward its source, below
      // it: the caption never sits between the view and its cutting line.
      const sourceView = sheet.views.find(
        (entry) => entry.viewId === view.section!.sourceViewId
      );
      const below =
        sourceView !== undefined &&
        drawingViewAlignment(sourceView.orientation, view.orientation) ===
          'column' &&
        view.centerMm.y < sourceView.centerMm.y;
      const captionY = below
        ? box.y - SECTION_CAPTION_GAP_MM
        : box.y + box.height + SECTION_CAPTION_GAP_MM - SECTION_LABEL_MM * 0.7;
      texts.push({
        x: view.centerMm.x,
        y: captionY,
        sizeMm: SECTION_LABEL_MM * 0.7,
        text: sectionCaption(label),
        bold: true,
        align: 'middle'
      });
      // #2110: on the caption's far side from the view, so it reads with
      // it, unless that is off the paper or taken: the page places it once
      // everything else it prints is known (`viewNotePlacement`).
      if (own.projection.sectionApproximate)
        notes.push({
          viewId: view.viewId,
          label,
          centerX: view.centerMm.x,
          box,
          captionY,
          below
        });
    }
  }
  return { strokes, texts, notes };
}

/**
 * D03 (v78): a detail view's crop circle on the paper, or null for any other
 * view. What the view draws, picks and points leaders at is cut to it.
 */
export function viewClipCircle(
  view: Pick<DrawingView, 'centerMm' | 'detail' | 'scale'>,
  units: UnitSystem
): { center: [number, number]; radius: number } | null {
  if (!view.detail) return null;
  return {
    center: [view.centerMm.x, view.centerMm.y],
    radius:
      view.detail.radius * drawingPaperPerModelUnit(view.detail.scale, units)
  };
}

/**
 * The parts of a paper polyline inside a circle: each segment cut where it
 * crosses the rim, consecutive inside pieces joined.
 */
export function clipPolylineToCircle(
  points: readonly [number, number][],
  circle: { center: [number, number]; radius: number }
): [number, number][][] {
  const [cx, cy] = circle.center;
  const r2 = circle.radius * circle.radius;
  const inside = (p: readonly [number, number]) =>
    (p[0] - cx) ** 2 + (p[1] - cy) ** 2 <= r2;
  const pieces: [number, number][][] = [];
  let current: [number, number][] = [];
  const close = () => {
    if (current.length >= 2) pieces.push(current);
    current = [];
  };
  for (let i = 0; i + 1 < points.length; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    // Where the segment a + t(b - a) meets the circle.
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const fx = a[0] - cx;
    const fy = a[1] - cy;
    const qa = dx * dx + dy * dy;
    const qb = 2 * (fx * dx + fy * dy);
    const qc = fx * fx + fy * fy - r2;
    if (qa < 1e-18) {
      if (!inside(a)) close();
      continue;
    }
    const disc = qb * qb - 4 * qa * qc;
    if (disc < 0) {
      close();
      continue;
    }
    const root = Math.sqrt(disc);
    const t0 = Math.max(0, (-qb - root) / (2 * qa));
    const t1 = Math.min(1, (-qb + root) / (2 * qa));
    if (t1 - t0 <= 1e-12) {
      close();
      continue;
    }
    const at = (t: number): [number, number] => [a[0] + dx * t, a[1] + dy * t];
    const start = at(t0);
    const last = current[current.length - 1];
    if (
      t0 > 1e-12 ||
      !last ||
      Math.hypot(last[0] - start[0], last[1] - start[1]) > 1e-9
    ) {
      close();
      current.push(start);
    }
    current.push(at(t1));
    if (t1 < 1 - 1e-12) close();
  }
  close();
  return pieces;
}

/** "DETAIL A (2:1)": the detail's caption, under it. */
export function detailCaption(
  label: string,
  scale: DrawingSheet['scale']
): string {
  return `DETAIL ${label} (${formatDrawingScale(scale)})`;
}

/** A circle as a closed paper polyline. */
function circlePoints(center: [number, number], radius: number): number[] {
  const steps = Math.max(36, Math.min(180, Math.ceil(radius * 2)));
  const points: number[] = [];
  for (let i = 0; i < steps; i += 1) {
    const angle = (2 * Math.PI * i) / steps;
    points.push(
      center[0] + radius * Math.cos(angle),
      center[1] + radius * Math.sin(angle)
    );
  }
  return points;
}

/**
 * D03 (v78): each detail's circle on its source view with its letter, the
 * detail's own boundary circle, and its caption beneath it.
 */
export function composeDetailMarks(
  sheet: Pick<DrawingSheet, 'scale' | 'views'>,
  views: readonly ComposedView[],
  units: UnitSystem
): { strokes: SheetStroke[]; texts: SheetText[] } {
  const strokes: SheetStroke[] = [];
  const texts: SheetText[] = [];
  const drawn = new Map(views.map((entry) => [entry.view.viewId, entry]));
  for (const view of sheet.views) {
    const detail = view.detail;
    if (!detail) continue;
    const source = drawn.get(detail.sourceViewId);
    if (source?.projection.bounds) {
      const toPage = viewPageTransform(
        source.view,
        source.projection.bounds,
        sheet,
        units
      );
      const center = toPage(detail.center.u, detail.center.v);
      const radius =
        detail.radius * viewPaperPerModelUnit(source.view, sheet, units);
      strokes.push({
        kind: 'thin',
        closed: true,
        points: circlePoints(center, radius)
      });
      // The letter just outside the circle, up and to the right (45°).
      texts.push({
        x: center[0] + radius * Math.SQRT1_2 + 1.5,
        y: center[1] + radius * Math.SQRT1_2 + 1.5,
        sizeMm: SECTION_LABEL_MM,
        text: detail.label,
        bold: true
      });
    }
    const circle = viewClipCircle(view, units)!;
    strokes.push({
      kind: 'thin',
      closed: true,
      points: circlePoints(circle.center, circle.radius)
    });
    texts.push({
      x: circle.center[0],
      y: circle.center[1] - circle.radius - SECTION_CAPTION_GAP_MM,
      sizeMm: SECTION_LABEL_MM * 0.7,
      text: detailCaption(detail.label, detail.scale),
      bold: true,
      align: 'middle'
    });
  }
  return { strokes, texts };
}

/**
 * D03 (v81): an auxiliary view's direction of sight on its source's paper:
 * a unit (x, y), the way the arrow beside the source points.
 */
export function auxiliarySightOnSource(
  view: Pick<DrawingView, 'auxiliary'> & {
    auxiliary: NonNullable<DrawingView['auxiliary']>;
  },
  source: Pick<DrawingView, 'orientation'>
): [number, number] {
  const frame = DRAWING_VIEW_FRAMES[source.orientation];
  const d = view.auxiliary.direction;
  const u = d.x * frame.x.x + d.y * frame.x.y + d.z * frame.x.z;
  const v = d.x * frame.up.x + d.y * frame.up.y + d.z * frame.up.z;
  const length = Math.hypot(u, v) || 1;
  return [u / length, v / length];
}

/** "VIEW A": an auxiliary view's caption, under it. */
export function auxiliaryCaption(label: string): string {
  return `VIEW ${label}`;
}

/** How far outside its source's footprint the auxiliary arrow starts. */
const AUXILIARY_ARROW_GAP_MM = 6;

/**
 * #2106: the middle, on paper, of the line in `source` an auxiliary view
 * was most likely taken from: a straight run the source draws square to
 * the view's sight (`sight`, on the source's paper), the one nearest the
 * auxiliary view. The view stores only its frame, so the picked edge is
 * found again among the lines that could have made it; null when the
 * source draws none (the arrow then aims at the source's middle).
 */
export function auxiliaryEdgeAnchor(
  source: ComposedView,
  sight: readonly [number, number],
  near: { x: number; y: number },
  sheet: Pick<DrawingSheet, 'scale'>,
  units: UnitSystem
): [number, number] | null {
  const bounds = source.projection.bounds;
  if (!bounds) return null;
  const toPage = viewPageTransform(source.view, bounds, sheet, units);
  let best: [number, number] | null = null;
  let bestDistance = Infinity;
  const consider = (line: Float64Array, from: number, to: number) => {
    const a = toPage(line[from]!, line[from + 1]!);
    const b = toPage(line[to]!, line[to + 1]!);
    const du = b[0] - a[0];
    const dv = b[1] - a[1];
    const length2 = du * du + dv * dv;
    if (length2 < 1e-12) return;
    // Distance from `near` to the run.
    const t = Math.min(
      1,
      Math.max(0, ((near.x - a[0]) * du + (near.y - a[1]) * dv) / length2)
    );
    const distance = Math.hypot(a[0] + t * du - near.x, a[1] + t * dv - near.y);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  };
  // Only lines drawn from straight edges, where the projection says which
  // (a chord of a sampled curve is never the picked edge).
  const { visible, hidden, visibleStraight, hiddenStraight } =
    source.projection;
  const lines = [
    ...visible.filter((_, i) => visibleStraight?.[i] !== 0),
    ...hidden.filter((_, i) => hiddenStraight?.[i] !== 0)
  ];
  for (const line of lines) {
    // Runs of segments square to the sight, so a chain of straight edges
    // gives each its own run.
    let start = -1;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const du = line[i + 2]! - line[i]!;
      const dv = line[i + 3]! - line[i + 1]!;
      const length = Math.hypot(du, dv);
      const square =
        length > 1e-9 &&
        Math.abs(du * sight[0] + dv * sight[1]) <= 1e-6 * length;
      if (square && start < 0) start = i;
      if (!square && start >= 0) {
        consider(line, start, i);
        start = -1;
      }
    }
    if (start >= 0) consider(line, start, line.length - 2);
  }
  return best;
}

/**
 * D03 (v81): each auxiliary view's arrow beside its source, pointing along
 * its direction of sight, with its letter at the tail, and its caption
 * under the view. #2106: the arrow lies on the line through the edge the
 * view was taken from (`auxiliaryEdgeAnchor`), starting outside the
 * source's footprint; at the source's middle only when no such edge is
 * drawn.
 */
export function composeAuxiliaryMarks(
  sheet: Pick<DrawingSheet, 'scale' | 'views'>,
  views: readonly ComposedView[],
  units: UnitSystem
): { strokes: SheetStroke[]; texts: SheetText[] } {
  const strokes: SheetStroke[] = [];
  const texts: SheetText[] = [];
  const drawn = new Map(views.map((entry) => [entry.view.viewId, entry]));
  for (const view of sheet.views) {
    const auxiliary = view.auxiliary;
    if (!auxiliary) continue;
    const source = drawn.get(auxiliary.sourceViewId);
    if (source?.projection.bounds) {
      const box = viewPageBox(
        source.view,
        source.projection.bounds,
        sheet,
        units
      );
      const sight = auxiliarySightOnSource({ auxiliary }, source.view);
      const anchor = auxiliaryEdgeAnchor(
        source,
        sight,
        view.centerMm,
        sheet,
        units
      );
      const centre: [number, number] = anchor ?? [
        box.x + box.width / 2,
        box.y + box.height / 2
      ];
      // From outside the footprint, on the side the view is seen from:
      // from the edge, where its line leaves the footprint going back
      // along the sight; from the middle, past the whole footprint.
      const exit = (at: number, low: number, size: number, d: number) =>
        d > 1e-12
          ? (at - low) / d
          : d < -1e-12
            ? (at - low - size) / d
            : Infinity;
      const clear = anchor
        ? Math.max(
            0,
            Math.min(
              exit(centre[0], box.x, box.width, sight[0]),
              exit(centre[1], box.y, box.height, sight[1])
            )
          )
        : Math.abs(sight[0]) * (box.width / 2) +
          Math.abs(sight[1]) * (box.height / 2);
      const reach = clear + AUXILIARY_ARROW_GAP_MM + SECTION_ARROW_MM;
      const tail: [number, number] = [
        centre[0] - sight[0] * reach,
        centre[1] - sight[1] * reach
      ];
      strokes.push(...sectionArrow(tail, sight));
      texts.push({
        x: tail[0] - sight[0] * 3,
        y: tail[1] - sight[1] * 3 - SECTION_LABEL_MM / 2,
        sizeMm: SECTION_LABEL_MM,
        text: auxiliary.label,
        bold: true,
        align: 'middle'
      });
    }
    const own = drawn.get(view.viewId);
    if (own?.projection.bounds) {
      const box = viewPageBox(view, own.projection.bounds, sheet, units);
      texts.push({
        x: view.centerMm.x,
        y: box.y - SECTION_CAPTION_GAP_MM,
        sizeMm: SECTION_LABEL_MM * 0.7,
        text: auxiliaryCaption(auxiliary.label),
        bold: true,
        align: 'middle'
      });
    }
  }
  return { strokes, texts };
}

/** How a view's footprint sits on its sheet; null when it is clear. */
export type ViewPlacementIssue =
  /** Nothing of it is on the paper. */
  | 'off-page'
  /** Part of it runs off the paper: that part would not print. */
  | 'partly-off-page'
  /** On the paper, but across the drawing border into the margin. */
  | 'past-border'
  /** Inside the border, but over the title block. */
  | 'over-title-block';

const PLACEMENT_TOLERANCE_MM = 0.01;

export function viewPlacementIssue(
  box: { x: number; y: number; width: number; height: number },
  sheet: Pick<DrawingSheet, 'paper'>
): ViewPlacementIssue | null {
  const paper = drawingPaperMm(sheet.paper);
  const e = PLACEMENT_TOLERANCE_MM;
  const right = box.x + box.width;
  const top = box.y + box.height;
  const within = (minX: number, minY: number, maxX: number, maxY: number) =>
    box.x >= minX - e &&
    box.y >= minY - e &&
    right <= maxX + e &&
    top <= maxY + e;
  if (
    right < -e ||
    top < -e ||
    box.x > paper.width + e ||
    box.y > paper.height + e
  )
    return 'off-page';
  if (!within(0, 0, paper.width, paper.height)) return 'partly-off-page';
  if (
    !within(
      SHEET_MARGIN_MM,
      SHEET_MARGIN_MM,
      paper.width - SHEET_MARGIN_MM,
      paper.height - SHEET_MARGIN_MM
    )
  )
    return 'past-border';
  const block = titleBlockBox(sheet);
  if (
    right > block.x + e &&
    box.x < block.x + block.width - e &&
    top > block.y + e &&
    box.y < block.y + block.height - e
  )
    return 'over-title-block';
  return null;
}

/**
 * #2105: the pairs of views whose footprints cross on the paper and would
 * print one over the other. A detail takes its own circle at its own scale,
 * any other view its box; views that only touch do not count.
 */
export function overlappingViews(
  sheet: Pick<DrawingSheet, 'scale' | 'views'>,
  extents: ReadonlyMap<string, ViewExtent>,
  units: UnitSystem
): [DrawingView, DrawingView][] {
  const e = PLACEMENT_TOLERANCE_MM;
  const placed = sheet.views.flatMap((view) => {
    // A detail's circle needs no projection: it prints while one is pending.
    const extent =
      extents.get(view.viewId) ??
      (view.detail ? { minU: 0, minV: 0, maxU: 0, maxV: 0 } : undefined);
    return extent
      ? [
          {
            view,
            box: viewPageBox(view, extent, sheet, units),
            circle: viewClipCircle(view, units)
          }
        ]
      : [];
  });
  type Placed = (typeof placed)[number];
  const cross = (a: Placed, b: Placed) => {
    const p = a.box;
    const q = b.box;
    if (
      Math.min(p.x + p.width, q.x + q.width) - Math.max(p.x, q.x) <= e ||
      Math.min(p.y + p.height, q.y + q.height) - Math.max(p.y, q.y) <= e
    )
      return false;
    const round = a.circle ?? b.circle;
    if (!round) return true;
    const [cx, cy] = round.center;
    const other = a.circle ? b : a;
    if (other.circle)
      return (
        Math.hypot(cx - other.circle.center[0], cy - other.circle.center[1]) <
        round.radius + other.circle.radius - e
      );
    // The circle against the box: from its centre to the box's nearest point.
    const box = other.box;
    const dx = Math.max(box.x - cx, 0, cx - box.x - box.width);
    const dy = Math.max(box.y - cy, 0, cy - box.y - box.height);
    return Math.hypot(dx, dy) < round.radius - e;
  };
  const pairs: [DrawingView, DrawingView][] = [];
  for (let i = 0; i < placed.length; i += 1)
    for (let j = i + 1; j < placed.length; j += 1)
      if (cross(placed[i]!, placed[j]!))
        pairs.push([placed[i]!.view, placed[j]!.view]);
  return pairs;
}

/** Room kept between a fitted layout and the edges of the view area. */
const FIT_INSET_MM = 5;

/**
 * "Fit views to sheet": the sheet's views laid out again above the title
 * block, as one group. The group is centred in the view area and, only when
 * it does not fit at the sheet's scale, drawn at the largest preset scale at
 * which it does — every centre moves by the same rule, so projected views
 * stay aligned with their base and the layout keeps its arrangement. An
 * explicit scale and centres, never a viewport zoom (drawing-mvp-design.md).
 * Null when the sheet has no view with an extent, or nothing fits.
 */
export function fitViewsToSheet(
  sheet: DrawingSheet,
  extents: ReadonlyMap<string, ViewExtent>,
  units: UnitSystem
): {
  scale: DrawingSheet['scale'];
  centers: {
    viewId: DrawingView['viewId'];
    centerMm: { x: number; y: number };
  }[];
} | null {
  const area = sheetViewArea(sheet);
  const width = area.width - 2 * FIT_INSET_MM;
  const height = area.height - 2 * FIT_INSET_MM;
  const current = drawingPaperPerModelUnit(sheet.scale, units);
  const measure = (scale: DrawingSheet['scale']) => {
    const ratio = drawingPaperPerModelUnit(scale, units) / current;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const view of sheet.views) {
      const extent = extents.get(view.viewId);
      if (!extent) continue;
      const box = viewPageBox(
        {
          ...view,
          centerMm: { x: view.centerMm.x * ratio, y: view.centerMm.y * ratio }
        },
        extent,
        { scale },
        units
      );
      minX = Math.min(minX, box.x);
      minY = Math.min(minY, box.y);
      maxX = Math.max(maxX, box.x + box.width);
      maxY = Math.max(maxY, box.y + box.height);
    }
    if (
      !Number.isFinite(minX) ||
      maxX - minX > width + PLACEMENT_TOLERANCE_MM ||
      maxY - minY > height + PLACEMENT_TOLERANCE_MM
    )
      return null;
    return { scale, ratio, x: (minX + maxX) / 2, y: (minY + maxY) / 2 };
  };
  let fit = measure(sheet.scale);
  if (!fit) {
    for (const scale of DRAWING_SCALE_PRESETS) {
      if (drawingPaperPerModelUnit(scale, units) >= current) continue;
      fit = measure(scale);
      if (fit) break;
    }
  }
  if (!fit) return null;
  const { scale, ratio, x, y } = fit;
  const to = {
    x: area.x + area.width / 2,
    y: area.y + area.height / 2
  };
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    scale,
    centers: sheet.views.map((view) => ({
      viewId: view.viewId,
      centerMm: {
        x: round(to.x + view.centerMm.x * ratio - x),
        y: round(to.y + view.centerMm.y * ratio - y)
      }
    }))
  };
}

/**
 * Views whose own scale keeps a layout from fitting at any sheet scale: laid
 * out by `fit` with one more of them at the sheet's scale each time, the
 * most enlarged first, until it fits. The sheet with those views returned to
 * its scale, the views, and their fit; null when that is not what is wrong.
 */
export function fitAtSheetScale<Fit>(
  sheet: DrawingSheet,
  units: UnitSystem,
  fit: (sheet: DrawingSheet) => Fit | null
): { sheet: DrawingSheet; returned: DrawingView[]; fitted: Fit } | null {
  // A detail's scale is its own: it has no sheet scale to return to.
  const own = sheet.views
    .filter((view) => view.scale !== undefined && !view.detail)
    .sort(
      (a, b) =>
        viewPaperPerModelUnit(b, sheet, units) -
        viewPaperPerModelUnit(a, sheet, units)
    );
  const returned: DrawingView[] = [];
  for (const view of own) {
    returned.push(view);
    const next: DrawingSheet = {
      ...sheet,
      views: sheet.views.map((entry) => {
        if (!returned.includes(entry)) return entry;
        const { scale: _own, ...rest } = entry;
        return rest;
      })
    };
    const fitted = fit(next);
    if (fitted) return { sheet: next, returned, fitted };
  }
  return null;
}

/**
 * The orientation "Add view" offers first: the first standard view the sheet
 * does not show yet, so the default never adds a second Front to a sheet
 * that has one (review I65). Section views do not count; with every
 * orientation shown it falls back to the first.
 */
export function nextViewOrientation(
  sheet: Pick<DrawingSheet, 'views'>
): DrawingViewOrientation {
  const shown = new Set(
    sheet.views
      // v171: a custom view keeps the iso orientation but is not one.
      .filter((view) => view.section === undefined && !view.customFrame)
      .map((view) => view.orientation)
  );
  return (
    DRAWING_VIEW_ORIENTATIONS.find((orientation) => !shown.has(orientation)) ??
    DRAWING_VIEW_ORIENTATIONS[0]!
  );
}

/** Paper kept clear around a view placed in free space. */
const FREE_PLACEMENT_GAP_MM = 10;
/** Spacing of the candidate centres a free placement tries. */
const FREE_PLACEMENT_STEP_MM = 5;

/**
 * Where a view of `size` mm goes when nothing aligns it to a base: the free
 * spot above the title block nearest the middle of the view area, clear of
 * every view already on the sheet by a gap. It was always the middle, on top
 * of the starter's layout (review I65). The middle when the view is larger
 * than the area or no spot is free.
 */
export function freeViewCenter(
  sheet: DrawingSheet,
  extents: ReadonlyMap<string, ViewExtent>,
  units: UnitSystem,
  size: { width: number; height: number }
): { x: number; y: number } {
  const area = sheetViewArea(sheet);
  const centre = { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  const taken = sheet.views.flatMap((view) => {
    const extent = extents.get(view.viewId);
    return extent ? [viewPageBox(view, extent, sheet, units)] : [];
  });
  const halfW = size.width / 2 + FIT_INSET_MM;
  const halfH = size.height / 2 + FIT_INSET_MM;
  const reachX = Math.floor((area.width / 2 - halfW) / FREE_PLACEMENT_STEP_MM);
  const reachY = Math.floor((area.height / 2 - halfH) / FREE_PLACEMENT_STEP_MM);
  if (reachX < 0 || reachY < 0) return centre;
  const clear = (x: number, y: number) =>
    taken.every(
      (box) =>
        x + size.width / 2 + FREE_PLACEMENT_GAP_MM <= box.x ||
        x - size.width / 2 - FREE_PLACEMENT_GAP_MM >= box.x + box.width ||
        y + size.height / 2 + FREE_PLACEMENT_GAP_MM <= box.y ||
        y - size.height / 2 - FREE_PLACEMENT_GAP_MM >= box.y + box.height
    );
  let best: { x: number; y: number; distance: number } | null = null;
  for (let i = -reachX; i <= reachX; i += 1)
    for (let j = -reachY; j <= reachY; j += 1) {
      const x = centre.x + i * FREE_PLACEMENT_STEP_MM;
      const y = centre.y + j * FREE_PLACEMENT_STEP_MM;
      const distance = Math.hypot(x - centre.x, y - centre.y);
      if (best && distance >= best.distance) continue;
      if (clear(x, y)) best = { x, y, distance };
    }
  const round = (value: number) => Math.round(value * 10) / 10;
  return best ? { x: round(best.x), y: round(best.y) } : centre;
}

/** Paper kept between "Auto scale" grid cells and around them. */
const AUTO_SCALE_GAP_MM = 15;
/** View centres closer than this on paper share a row or column. */
const AUTO_SCALE_ALIGN_MM = 0.5;

/**
 * "Auto scale": the sheet's views laid out again as a grid above the title
 * block, at the largest preset scale at which the grid fits. Views whose
 * centres line up keep sharing a row or column, so projected views stay
 * aligned with their base and the arrangement survives — but, unlike "Fit
 * views to sheet", the gaps between views are set afresh, so a layout that
 * overlaps or sprawls after a scale change comes out evenly spaced at the
 * scale that fills the paper. Null when the sheet has no view with an
 * extent, or the grid fits at no preset.
 */
export function autoScaleSheet(
  sheet: DrawingSheet,
  extents: ReadonlyMap<string, ViewExtent>,
  units: UnitSystem
): {
  scale: DrawingSheet['scale'];
  centers: {
    viewId: DrawingView['viewId'];
    centerMm: { x: number; y: number };
  }[];
} | null {
  const placed = sheet.views.filter((view) => extents.has(view.viewId));
  if (placed.length === 0) return null;

  const tracks = (axis: 'x' | 'y') => {
    const order = [...placed].sort(
      (a, b) => a.centerMm[axis] - b.centerMm[axis]
    );
    const index = new Map<DrawingView['viewId'], number>();
    let count = 0;
    let last = -Infinity;
    for (const view of order) {
      if (view.centerMm[axis] - last > AUTO_SCALE_ALIGN_MM) count += 1;
      last = view.centerMm[axis];
      index.set(view.viewId, count - 1);
    }
    return { index, count };
  };
  const columns = tracks('x');
  const rows = tracks('y');
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
  const area = sheetViewArea(sheet);
  const measure = (scale: DrawingSheet['scale']) => {
    const widths = Array<number>(columns.count).fill(0);
    const heights = Array<number>(rows.count).fill(0);
    for (const view of placed) {
      const box = viewPageBox(
        view,
        extents.get(view.viewId)!,
        { scale },
        units
      );
      const col = columns.index.get(view.viewId)!;
      const row = rows.index.get(view.viewId)!;
      widths[col] = Math.max(widths[col]!, box.width);
      heights[row] = Math.max(heights[row]!, box.height);
    }
    return { widths, heights };
  };
  const scale = DRAWING_SCALE_PRESETS.find((candidate) => {
    const { widths, heights } = measure(candidate);
    return (
      sum(widths) + (columns.count + 1) * AUTO_SCALE_GAP_MM <=
        area.width + PLACEMENT_TOLERANCE_MM &&
      sum(heights) + (rows.count + 1) * AUTO_SCALE_GAP_MM <=
        area.height + PLACEMENT_TOLERANCE_MM
    );
  });
  if (!scale) return null;
  const { widths, heights } = measure(scale);
  // Leftover paper is shared evenly between the gaps, as in the starter.
  const trackCenters = (sizes: number[], start: number, span: number) => {
    const gap = (span - sum(sizes)) / (sizes.length + 1);
    let at = start;
    return sizes.map((size) => {
      at += gap;
      const center = at + size / 2;
      at += size;
      return center;
    });
  };
  const xs = trackCenters(widths, area.x, area.width);
  const ys = trackCenters(heights, area.y, area.height);
  const round = (value: number) => Math.round(value * 10) / 10;
  return {
    scale,
    centers: placed.map((view) => ({
      viewId: view.viewId,
      centerMm: {
        x: round(xs[columns.index.get(view.viewId)!]!),
        y: round(ys[rows.index.get(view.viewId)!]!)
      }
    }))
  };
}
