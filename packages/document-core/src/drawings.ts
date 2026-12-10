import {
  assertDrawingSet,
  deepClone,
  drawingAnnotationReferences,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  drawingPaperMm,
  drawingViewAlignment,
  projectedViewSide,
  type BodyId,
  type DrawingSheet,
  type DrawingCustomFrame,
  type DrawingDetail,
  type DrawingSheetFormat,
  type DrawingSheetId,
  type DrawingSectionStep,
  type DrawingTitleBlock,
  type DrawingView,
  type DrawingViewId,
  DRAWING_EXPLODED_VIEW_ANNOTATIONS,
  drawingAnnotationToleranceFloorError,
  pinDrawingToleranceUnits,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';
import {
  assertDrawingCustomViewSchema,
  assertDrawingExplodedViewSchema,
  assertDrawingSectionSchema,
  assertDrawingToleranceUnitsSchema,
  assertDrawingViewConfigurationSchema,
  assertDrawingViewScaleSchema,
  hasDrawingToleranceUnits
} from './document-content-schema';

/**
 * D01 drawing commands. Each takes explicit data — the sheet, the view, the
 * placement, the fingerprint — so undo, redo and replay reproduce the same
 * sheet without any geometry. Layout and fingerprints are computed by the
 * caller from the derived projection; nothing here reads it.
 */

export interface DrawingSheetAddInput {
  sheet: DrawingSheet;
}

export interface DrawingSheetUpdateInput {
  sheetId: DrawingSheetId;
  name?: string;
  paper?: DrawingSheet['paper'];
  scale?: DrawingSheet['scale'];
  projectionAngle?: DrawingSheet['projectionAngle'];
  /** Fields set to an empty string fall back to their automatic value. */
  titleBlock?: Partial<Record<keyof DrawingTitleBlock, string>>;
  /** D02 (v94): the title-block layout; null is the compact one. */
  titleBlockLayout?: DrawingSheet['titleBlockLayout'] | null;
  /** Explicit Update: rebinds the sheet to the current model. */
  source?: DrawingSheet['source'];
  /** Explicit body succession; subshape witnesses are retained and rechecked. */
  bodyReplacements?: { from: BodyId; to: BodyId }[];
  /**
   * D02 (schema v70): replaces the sheet's drawing properties whole; null
   * or an empty record clears them back to every default.
   */
  format?: DrawingSheetFormat | null;
  /**
   * v156: the units the sheet printed in before this update, stated on each
   * of its length tolerances and frame amounts that state none (see
   * `pinDrawingToleranceUnits`), so a `format` that changes the printed
   * units converts them rather than reinterpreting them. Absent (every
   * update before v156) states nothing.
   */
  pinToleranceUnits?: UnitSystem;
  /**
   * v156: with no `pinToleranceUnits`, work the pin out from the sheet: a
   * `format` that changes the units the sheet prints in pins the old ones
   * (and one that keeps them pins nothing). `commandFactories` sets it on
   * every format change it builds, so no fresh command can reinterpret a
   * tolerance; an update logged before v156 lacks it and replays exactly
   * as it was recorded.
   */
  derivePinToleranceUnits?: true;
}

export interface DrawingSheetDeleteInput {
  sheetId: DrawingSheetId;
}

export interface DrawingViewAddInput {
  sheetId: DrawingSheetId;
  view: DrawingView;
}

export interface DrawingViewUpdateInput {
  sheetId: DrawingSheetId;
  viewId: DrawingViewId;
  /** Moves the view; a projected view keeps its base's shared axis. */
  centerMm?: { x: number; y: number };
  hiddenLines?: boolean;
  /** Null restores the sheet scale. Details edit their own scale via detail. */
  scale?: DrawingView['scale'] | null;
  bodyIds?: BodyId[];
  /**
   * D01 (v171): turns a custom view to look along another direction. Only a
   * custom view takes one; it must be unit and square.
   */
  customFrame?: DrawingCustomFrame;
  /** D03: moves a section view's cutting plane, in model units. */
  sectionDepth?: number;
  /** D03 (v93): a section's steps; empty removes them. */
  sectionSteps?: DrawingSectionStep[];
  /** D03 (v78): a detail view's circle and scale; omitted fields are kept. */
  detail?: Partial<Pick<DrawingDetail, 'center' | 'radius' | 'scale'>>;
  /**
   * F06 (v89): the configuration row a base view draws, or null for the
   * active row.
   */
  configurationId?: string | null;
  /**
   * AS03 (v114): draw a base view, and the views projected from it, with the
   * assembly exploded, or as modelled again.
   */
  exploded?: boolean;
  /**
   * AS03 (v114), only with `exploded`: the sheet's model fence as the
   * toggled views draw it, so a sheet that was current stays current. The
   * caller computes it, as for an explicit Update.
   */
  source?: DrawingSheet['source'];
}

export interface DrawingViewDeleteInput {
  sheetId: DrawingSheetId;
  viewId: DrawingViewId;
}

export interface DrawingAnnotationAddInput {
  sheetId: DrawingSheetId;
  annotation: DrawingAnnotation;
}

/**
 * Replaces an annotation whole — a move, a text or format edit, or a re-pick
 * of its references — so the command carries everything it sets.
 */
export interface DrawingAnnotationUpdateInput {
  sheetId: DrawingSheetId;
  annotation: DrawingAnnotation;
}

export interface DrawingAnnotationDeleteInput {
  sheetId: DrawingSheetId;
  annotationId: DrawingAnnotationId;
}

function withDrawings(
  document: ProjectDocument,
  edit: (sheets: DrawingSheet[]) => DrawingSheet[]
): ProjectDocument {
  const before = document.drawings?.sheets ?? [];
  const sheets = edit(deepClone(before));
  // An edit that changes nothing (a projected view nudged along the axis it
  // is locked to) returns the same document, which the command manager
  // records as no edit at all: no version, no undo entry, no save.
  if (JSON.stringify(sheets) === JSON.stringify(before)) return document;
  const drawings = sheets.length > 0 ? { sheets } : undefined;
  assertDrawingSet(drawings);
  const { drawings: _previous, ...rest } = document;
  return {
    ...rest,
    // Fresh arrays: the command manager appends this command to the log of
    // the document returned here, and a shared array would write it into
    // the previous document too — undo would then keep the command, and a
    // replay after undo bring the edit back.
    commandLog: [...document.commandLog],
    revisions: [...document.revisions],
    checkpoints: [...document.checkpoints],
    ...(drawings ? { drawings } : {}),
    version: document.version + 1
  };
}

/**
 * Keeps a view's centre on its paper, so some of it — and its handle on the
 * sheet — always stays where it can be picked, moved or deleted.
 */
function onPaper(
  sheet: DrawingSheet,
  center: { x: number; y: number }
): { x: number; y: number } {
  const { width, height } = drawingPaperMm(sheet.paper);
  return {
    x: Math.min(width, Math.max(0, center.x)),
    y: Math.min(height, Math.max(0, center.y))
  };
}

/**
 * The view `view` stays aligned with: the base a projected view folds from,
 * or the source a section view is cut from (D03).
 */
function alignmentBase(
  sheet: DrawingSheet,
  view: DrawingView
): DrawingView | undefined {
  // A free section (v91) is placed freely, like an auxiliary view.
  const id =
    view.parentViewId ??
    (view.section?.frame ? undefined : view.section?.sourceViewId);
  return id ? sheet.views.find((entry) => entry.viewId === id) : undefined;
}

function alignedWith(view: DrawingView, base: DrawingView): boolean {
  return (
    view.parentViewId === base.viewId ||
    (view.section?.sourceViewId === base.viewId && !view.section.frame)
  );
}

function sheetIndex(sheets: DrawingSheet[], sheetId: DrawingSheetId): number {
  const index = sheets.findIndex((sheet) => sheet.sheetId === sheetId);
  if (index < 0) throw new Error(`Drawing sheet ${sheetId} not found.`);
  return index;
}

function assertBodiesExist(document: ProjectDocument, bodyIds: BodyId[]): void {
  const known = new Set(document.bodyOrder);
  const missing = bodyIds.find((id) => !known.has(id));
  if (missing) throw new Error(`Body ${missing} is not in this project.`);
}

export function findDrawingSheet(
  document: ProjectDocument,
  sheetId: DrawingSheetId
): DrawingSheet | undefined {
  return document.drawings?.sheets.find((sheet) => sheet.sheetId === sheetId);
}

export function addDrawingSheet(
  document: ProjectDocument,
  input: DrawingSheetAddInput
): ProjectDocument {
  for (const view of input.sheet.views) {
    if (view.scale !== undefined)
      assertDrawingViewScaleSchema(document.schemaVersion);
    if (view.customFrame !== undefined)
      assertDrawingCustomViewSchema(document.schemaVersion);
    if (view.section !== undefined)
      assertDrawingSectionSchema(document.schemaVersion);
    assertBodiesExist(document, view.bodyIds);
  }
  return withDrawings(document, (sheets) => {
    if (sheets.some((sheet) => sheet.sheetId === input.sheet.sheetId))
      throw new Error(`Drawing sheet ${input.sheet.sheetId} already exists.`);
    return [...sheets, deepClone(input.sheet)];
  });
}

export function updateDrawingSheet(
  document: ProjectDocument,
  input: DrawingSheetUpdateInput
): ProjectDocument {
  // v156: stating tolerance units is refused below v156, before any edit.
  if (input.pinToleranceUnits !== undefined)
    assertDrawingToleranceUnitsSchema(document.schemaVersion);
  return withDrawings(document, (sheets) => {
    const index = sheetIndex(sheets, input.sheetId);
    const sheet = sheets[index]!;
    // Read before the format below replaces the sheet's own.
    const pin = sheetTolerancePin(document, sheet, input);
    if (input.name !== undefined) sheet.name = input.name.trim();
    if (input.paper) sheet.paper = { ...input.paper };
    if (input.scale) sheet.scale = { ...input.scale };
    if (
      input.projectionAngle &&
      input.projectionAngle !== sheet.projectionAngle
    ) {
      sheet.projectionAngle = input.projectionAngle;
      mirrorProjectedViews(sheet);
    }
    if (input.source) sheet.source = { ...input.source };
    if (input.bodyReplacements) {
      if (!input.source)
        throw new Error(
          'Rebinding drawing bodies requires an explicit source Update.'
        );
      const sources = new Set(sheet.views.flatMap((view) => view.bodyIds));
      const replacements = new Map<BodyId, BodyId>();
      for (const { from, to } of input.bodyReplacements) {
        if (!sources.has(from) || replacements.has(from) || from === to) {
          throw new Error('Invalid drawing body replacement.');
        }
        assertBodiesExist(document, [to]);
        replacements.set(from, to);
      }
      for (const view of sheet.views) {
        view.bodyIds = [
          ...new Set(view.bodyIds.map((id) => replacements.get(id) ?? id))
        ];
      }
      for (const annotation of sheet.annotations ?? []) {
        for (const edge of drawingAnnotationReferences(annotation)) {
          edge.bodyId = replacements.get(edge.bodyId) ?? edge.bodyId;
        }
      }
    }
    if (input.titleBlock) {
      const titleBlock: DrawingTitleBlock = { ...sheet.titleBlock };
      for (const [key, value] of Object.entries(input.titleBlock) as [
        keyof DrawingTitleBlock,
        string
      ][]) {
        const text = value.trim();
        if (text) titleBlock[key] = text;
        else delete titleBlock[key];
      }
      sheet.titleBlock = titleBlock;
    }
    if (input.titleBlockLayout !== undefined) {
      if (input.titleBlockLayout === null) delete sheet.titleBlockLayout;
      else sheet.titleBlockLayout = input.titleBlockLayout;
    }
    if (pin !== undefined && sheet.annotations) {
      const annotations = sheet.annotations;
      const pinned = pinDrawingToleranceUnits(annotations, pin);
      // A derived pin that states nothing leaves a v155 document open.
      if (pinned.some((annotation, at) => annotation !== annotations[at])) {
        assertDrawingToleranceUnitsSchema(document.schemaVersion);
        sheet.annotations = pinned;
      }
    }
    if (input.format !== undefined) {
      if (input.format === null || Object.keys(input.format).length === 0)
        delete sheet.format;
      else sheet.format = deepClone(input.format);
    }
    return sheets;
  });
}

/**
 * v156: the units an update pins on the sheet's unstated tolerances: the
 * stated pin, or (`derivePinToleranceUnits`) the units the sheet printed in
 * when its new format prints in others.
 */
function sheetTolerancePin(
  document: ProjectDocument,
  sheet: DrawingSheet,
  input: DrawingSheetUpdateInput
): UnitSystem | undefined {
  if (input.pinToleranceUnits !== undefined) return input.pinToleranceUnits;
  if (!input.derivePinToleranceUnits || input.format === undefined)
    return undefined;
  const before = sheet.format?.units ?? document.units;
  const after = input.format?.units ?? document.units;
  return before === after ? undefined : before;
}

/**
 * First and third angle place each projected view on opposite sides of the
 * base it folds from. Switching convention therefore mirrors every projected
 * view across its base along their shared axis, in the same edit, so the
 * layout never contradicts the projection named in the title block.
 */
function mirrorProjectedViews(sheet: DrawingSheet): void {
  const byId = new Map(sheet.views.map((view) => [view.viewId, view]));
  const before = new Map(
    sheet.views.map((view) => [view.viewId, { ...view.centerMm }])
  );
  const mirror = (view: DrawingView, base: DrawingView) => {
    const alignment = drawingViewAlignment(base.orientation, view.orientation);
    // Across where the base was: a section's source may itself have just
    // been mirrored, and the section keeps its offset from it, flipped.
    const origin = before.get(base.viewId)!;
    const offset = {
      x: view.centerMm.x - origin.x,
      y: view.centerMm.y - origin.y
    };
    const mirrored =
      alignment === 'row'
        ? { x: base.centerMm.x - offset.x, y: base.centerMm.y }
        : alignment === 'column'
          ? { x: base.centerMm.x, y: base.centerMm.y - offset.y }
          : null;
    if (!mirrored) return;
    // Kept on the paper like any other placement, then held on its side of
    // the base.
    view.centerMm = alignedCenter(
      base,
      view,
      onPaper(sheet, mirrored),
      sheet.projectionAngle,
      'clamp'
    );
  };
  // Projected views first (bases never move here), then sections, which
  // may be cut from a projected view that just moved.
  for (const view of sheet.views) {
    const base = view.parentViewId ? byId.get(view.parentViewId) : undefined;
    if (base) mirror(view, base);
  }
  for (const view of sheet.views) {
    const source =
      view.section && !view.section.frame
        ? byId.get(view.section.sourceViewId)
        : undefined;
    if (source) mirror(view, source);
  }
}

export function deleteDrawingSheet(
  document: ProjectDocument,
  input: DrawingSheetDeleteInput
): ProjectDocument {
  return withDrawings(document, (sheets) => {
    sheetIndex(sheets, input.sheetId);
    return sheets.filter((sheet) => sheet.sheetId !== input.sheetId);
  });
}

export function addDrawingView(
  document: ProjectDocument,
  input: DrawingViewAddInput
): ProjectDocument {
  if (input.view.scale !== undefined)
    assertDrawingViewScaleSchema(document.schemaVersion);
  if (input.view.customFrame !== undefined)
    assertDrawingCustomViewSchema(document.schemaVersion);
  if (input.view.section !== undefined)
    assertDrawingSectionSchema(document.schemaVersion);
  assertBodiesExist(document, input.view.bodyIds);
  return withDrawings(document, (sheets) => {
    const sheet = sheets[sheetIndex(sheets, input.sheetId)]!;
    if (sheet.views.some((view) => view.viewId === input.view.viewId))
      throw new Error(`Drawing view ${input.view.viewId} already exists.`);
    const view = deepClone(input.view);
    const parent = alignmentBase(sheet, view);
    // AS03 (v114): a projected view draws the assembly as its base does.
    if (view.parentViewId !== undefined) {
      const base = sheet.views.find(
        (entry) => entry.viewId === view.parentViewId
      );
      if (base?.exploded) view.exploded = true;
      else delete view.exploded;
    }
    view.centerMm = onPaper(sheet, view.centerMm);
    if (parent)
      view.centerMm = onPaper(
        sheet,
        alignedCenter(
          parent,
          view,
          view.centerMm,
          sheet.projectionAngle,
          'mirror'
        )
      );
    sheet.views.push(view);
    return sheets;
  });
}

/**
 * Where `child` lands when asked to sit at `requested`: on the base's row
 * or column, whichever axis the two views share, and on the side of the
 * base the sheet's projection angle gives it. A request on the other side
 * is mirrored across the base when a view is added (`mirror`) and stopped
 * at the base when a view is moved (`clamp`), so no edit can contradict the
 * projection named in the title block.
 */
function alignedCenter(
  base: DrawingView,
  child: DrawingView,
  requested: { x: number; y: number },
  angle: DrawingSheet['projectionAngle'],
  across: 'mirror' | 'clamp'
): { x: number; y: number } {
  const alignment = drawingViewAlignment(base.orientation, child.orientation);
  if (alignment === null) return requested;
  const side = projectedViewSide(base.orientation, child.orientation, angle);
  const settle = (value: number, origin: number) =>
    side * (value - origin) >= 0
      ? value
      : across === 'mirror'
        ? 2 * origin - value
        : origin;
  return alignment === 'row'
    ? { x: settle(requested.x, base.centerMm.x), y: base.centerMm.y }
    : { x: base.centerMm.x, y: settle(requested.y, base.centerMm.y) };
}

export function updateDrawingView(
  document: ProjectDocument,
  input: DrawingViewUpdateInput
): ProjectDocument {
  return withDrawings(document, (sheets) => {
    const sheet = sheets[sheetIndex(sheets, input.sheetId)]!;
    const view = sheet.views.find((entry) => entry.viewId === input.viewId);
    if (!view) throw new Error(`Drawing view ${input.viewId} not found.`);
    // Only bodies the edit adds must exist: a body the model has since
    // deleted stays in the list until the user removes it, and adding a
    // live one beside it must not be refused because of it.
    if (input.bodyIds)
      assertBodiesExist(
        document,
        input.bodyIds.filter((id) => !view.bodyIds.includes(id))
      );
    if (input.hiddenLines !== undefined) view.hiddenLines = input.hiddenLines;
    if (input.scale !== undefined) {
      assertDrawingViewScaleSchema(document.schemaVersion);
      if (view.detail)
        throw new Error('Set the detail scale through its detail properties.');
      if (input.scale === null) delete view.scale;
      else view.scale = deepClone(input.scale);
    }
    if (input.customFrame !== undefined) {
      assertDrawingCustomViewSchema(document.schemaVersion);
      if (!view.customFrame)
        throw new Error(
          `Drawing view ${input.viewId} is not a custom view; add a custom view to look along another direction.`
        );
      view.customFrame = deepClone(input.customFrame);
    }
    if (input.source !== undefined && input.exploded === undefined)
      throw new Error('A view edit rebinds the sheet only when exploding it.');
    if (input.exploded !== undefined) {
      assertDrawingExplodedViewSchema(document.schemaVersion);
      explodeDrawingView(sheet, view, input.exploded);
      if (input.source) sheet.source = { ...input.source };
    }
    if (input.configurationId !== undefined) {
      assertDrawingViewConfigurationSchema(document.schemaVersion);
      if (
        view.parentViewId !== undefined ||
        view.section ||
        view.detail ||
        view.auxiliary
      )
        throw new Error(
          'This view draws its source view’s configuration; choose it there.'
        );
      if (input.configurationId === null) delete view.configurationId;
      else {
        if (
          !document.configurations?.rows.some(
            (row) => row.id === input.configurationId
          )
        )
          throw new Error('That configuration is not in this document.');
        view.configurationId = input.configurationId;
      }
    }
    if (input.detail !== undefined) {
      if (!view.detail)
        throw new Error(`Drawing view ${input.viewId} is not a detail.`);
      view.detail = deepClone({ ...view.detail, ...input.detail });
    }
    // A detail looks as its source does: its bodies follow the source's.
    if (input.bodyIds && (view.detail || view.auxiliary))
      throw new Error(
        `A ${view.detail ? 'detail' : 'auxiliary'} view draws the bodies of its source view.`
      );
    if (input.bodyIds)
      for (const follower of sheet.views)
        if (
          follower.detail?.sourceViewId === view.viewId ||
          follower.auxiliary?.sourceViewId === view.viewId
        )
          follower.bodyIds = [...input.bodyIds];
    if (input.sectionDepth !== undefined) {
      if (!view.section)
        throw new Error(`Drawing view ${input.viewId} is not a section.`);
      view.section = { ...view.section, depth: input.sectionDepth };
    }
    if (input.sectionSteps !== undefined) {
      if (!view.section)
        throw new Error(`Drawing view ${input.viewId} is not a section.`);
      const { steps: _previous, ...rest } = view.section;
      view.section =
        input.sectionSteps.length > 0
          ? { ...rest, steps: input.sectionSteps.map((step) => ({ ...step })) }
          : rest;
    }
    if (input.bodyIds) view.bodyIds = [...input.bodyIds];
    if (input.centerMm) {
      const parent = alignmentBase(sheet, view);
      // On the paper first, then on the base's axis and side; the base is on
      // the paper too, so the aligned centre stays on it.
      const requested = onPaper(sheet, input.centerMm);
      const next = parent
        ? onPaper(
            sheet,
            alignedCenter(
              parent,
              view,
              requested,
              sheet.projectionAngle,
              'clamp'
            )
          )
        : requested;
      const dx = next.x - view.centerMm.x;
      const dy = next.y - view.centerMm.y;
      view.centerMm = next;
      // A base carries its projected and section views along, snapped onto
      // its shared axis, so the views it folds into stay aligned with it;
      // a projected view carries its own sections on in turn.
      const carry = (base: DrawingView, dx: number, dy: number) => {
        for (const child of sheet.views) {
          if (child === view || !alignedWith(child, base)) continue;
          const before = child.centerMm;
          child.centerMm = onPaper(
            sheet,
            alignedCenter(
              base,
              child,
              { x: before.x + dx, y: before.y + dy },
              sheet.projectionAngle,
              'clamp'
            )
          );
          carry(
            child,
            child.centerMm.x - before.x,
            child.centerMm.y - before.y
          );
        }
      };
      carry(view, dx, dy);
    }
    return sheets;
  });
}

/**
 * AS03 (v114): draws `view` and the views projected from it exploded, or as
 * modelled. Refused on a view that is not a base view, one drawing another
 * configuration row, one that sections, details or auxiliary views are
 * taken from, and one carrying annotations other than notes and balloons.
 */
function explodeDrawingView(
  sheet: DrawingSheet,
  view: DrawingView,
  exploded: boolean
): void {
  if (view.parentViewId !== undefined)
    throw new Error(
      'A projected view is drawn exploded with its base view; choose it there.'
    );
  if (view.section || view.detail || view.auxiliary)
    throw new Error(
      'Only a base view and the views projected from it can be drawn exploded.'
    );
  const group = sheet.views.filter(
    (entry) => entry === view || entry.parentViewId === view.viewId
  );
  if (exploded) {
    if (view.configurationId !== undefined)
      throw new Error(
        'This view draws another configuration; an exploded view draws the active one.'
      );
    const ids = new Set(group.map((entry) => entry.viewId));
    if (
      sheet.views.some((entry) => {
        const source =
          entry.section?.sourceViewId ??
          entry.detail?.sourceViewId ??
          entry.auxiliary?.sourceViewId;
        return source !== undefined && ids.has(source);
      })
    )
      throw new Error(
        'Sections, details and auxiliary views are taken from this view; delete them before drawing it exploded.'
      );
    if (
      (sheet.annotations ?? []).some((annotation) => {
        const viewId = (annotation as { viewId?: DrawingViewId }).viewId;
        return (
          viewId !== undefined &&
          ids.has(viewId) &&
          !DRAWING_EXPLODED_VIEW_ANNOTATIONS.includes(annotation.kind)
        );
      })
    )
      throw new Error(
        'An exploded view carries notes and balloons only; delete this view’s dimensions and marks first.'
      );
  }
  for (const entry of group)
    if (exploded) entry.exploded = true;
    else delete entry.exploded;
}

export function deleteDrawingView(
  document: ProjectDocument,
  input: DrawingViewDeleteInput
): ProjectDocument {
  return withDrawings(document, (sheets) => {
    const sheet = sheets[sheetIndex(sheets, input.sheetId)]!;
    if (!sheet.views.some((view) => view.viewId === input.viewId))
      throw new Error(`Drawing view ${input.viewId} not found.`);
    // Its section views go with it: a section line cannot outlive the view
    // it is drawn on. Its dimensions and notes, and theirs, go too: they
    // measure and sit in them.
    const removed = new Set<DrawingViewId>([input.viewId]);
    for (const view of sheet.views)
      if (
        view.section?.sourceViewId === input.viewId ||
        view.detail?.sourceViewId === input.viewId ||
        view.auxiliary?.sourceViewId === input.viewId
      )
        removed.add(view.viewId);
    if (sheet.annotations) {
      const kept = sheet.annotations.filter(
        (annotation) =>
          annotation.viewId === undefined || !removed.has(annotation.viewId)
      );
      if (kept.length > 0) sheet.annotations = kept;
      else delete sheet.annotations;
    }
    // Projected views of a deleted base stay where they are, now free.
    sheet.views = sheet.views
      .filter((view) => !removed.has(view.viewId))
      .map((view) => {
        if (view.parentViewId !== input.viewId) return view;
        const { parentViewId: _base, ...free } = view;
        return free;
      });
    return sheets;
  });
}

/**
 * A new reference must name an edge of a body its view draws: the picker
 * only offers those, and a replayed or hand-made command must not bind a
 * dimension to geometry its view does not show. References an edit keeps
 * unchanged are not checked again — a body later removed from the view
 * leaves them broken, which the sheet shows, rather than refusing the edit.
 */
function assertAnnotationEdgesInView(
  sheet: DrawingSheet,
  annotation: DrawingAnnotation,
  previous?: DrawingAnnotation
): void {
  const edges = drawingAnnotationReferences(annotation);
  if (edges.length === 0) return;
  const view = sheet.views.find((entry) => entry.viewId === annotation.viewId);
  if (!view)
    throw new Error(`Drawing view ${String(annotation.viewId)} not found.`);
  const kept = new Set(
    (previous ? drawingAnnotationReferences(previous) : []).map((edge) =>
      JSON.stringify(edge)
    )
  );
  for (const edge of edges) {
    if (kept.has(JSON.stringify(edge))) continue;
    if (!view.bodyIds.includes(edge.bodyId))
      throw new Error(`Body ${edge.bodyId} is not drawn in that view.`);
  }
}

/**
 * v156: refuses a new edit's tolerance finer than
 * `MIN_DRAWING_TOLERANCE_MM` (see `drawingAnnotationToleranceFloorError`).
 * `commandFactories` checks every fresh annotation add and update; a
 * logged one replays as it was recorded, and loading never checks it, so a
 * document stored before the floor still opens unchanged.
 */
export function assertDrawingAnnotationToleranceFloor(
  document: ProjectDocument,
  input: DrawingAnnotationAddInput | DrawingAnnotationUpdateInput
): void {
  const sheet = document.drawings?.sheets.find(
    (entry) => entry.sheetId === input.sheetId
  );
  if (!sheet) return;
  const previous = sheet.annotations?.find(
    (entry) => entry.annotationId === input.annotation.annotationId
  );
  const error = drawingAnnotationToleranceFloorError(
    input.annotation,
    sheet.format?.units ?? document.units,
    previous
  );
  if (error)
    throw new Error(
      `Drawing annotation ${input.annotation.annotationId}: ${error}`
    );
}

export function addDrawingAnnotation(
  document: ProjectDocument,
  input: DrawingAnnotationAddInput
): ProjectDocument {
  return withDrawings(document, (sheets) => {
    const sheet = sheets[sheetIndex(sheets, input.sheetId)]!;
    const annotations = sheet.annotations ?? [];
    if (
      annotations.some(
        (entry) => entry.annotationId === input.annotation.annotationId
      )
    )
      throw new Error(
        `Drawing annotation ${input.annotation.annotationId} already exists.`
      );
    if (hasDrawingToleranceUnits(input.annotation))
      assertDrawingToleranceUnitsSchema(document.schemaVersion);
    assertAnnotationEdgesInView(sheet, input.annotation);
    sheet.annotations = [...annotations, deepClone(input.annotation)];
    return sheets;
  });
}

export function updateDrawingAnnotation(
  document: ProjectDocument,
  input: DrawingAnnotationUpdateInput
): ProjectDocument {
  return withDrawings(document, (sheets) => {
    const sheet = sheets[sheetIndex(sheets, input.sheetId)]!;
    const annotations = sheet.annotations ?? [];
    const index = annotations.findIndex(
      (entry) => entry.annotationId === input.annotation.annotationId
    );
    if (index < 0)
      throw new Error(
        `Drawing annotation ${input.annotation.annotationId} not found.`
      );
    const previous = annotations[index]!;
    if (previous.viewId !== input.annotation.viewId)
      throw new Error('An annotation cannot move to another view.');
    if (hasDrawingToleranceUnits(input.annotation))
      assertDrawingToleranceUnitsSchema(document.schemaVersion);
    assertAnnotationEdgesInView(sheet, input.annotation, previous);
    annotations[index] = deepClone(input.annotation);
    sheet.annotations = annotations;
    return sheets;
  });
}

export function deleteDrawingAnnotation(
  document: ProjectDocument,
  input: DrawingAnnotationDeleteInput
): ProjectDocument {
  return withDrawings(document, (sheets) => {
    const sheet = sheets[sheetIndex(sheets, input.sheetId)]!;
    const annotations = sheet.annotations ?? [];
    if (!annotations.some((entry) => entry.annotationId === input.annotationId))
      throw new Error(`Drawing annotation ${input.annotationId} not found.`);
    const kept = annotations.filter(
      (entry) => entry.annotationId !== input.annotationId
    );
    if (kept.length > 0) sheet.annotations = kept;
    else delete sheet.annotations;
    return sheets;
  });
}
