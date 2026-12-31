import { useState, type FormEvent } from 'react';
import {
  coerceParamValue,
  evaluateFieldExpression,
  type ExpressionDimension
} from '@openzcad/document-core';
import { resolveSplineGeometry } from '@openzcad/geometry';
import {
  MAX_SKETCH_ARC_SWEEP_DEGREES,
  MAX_SKETCH_POLYGON_SIDES,
  type SketchObjectData,
  type UnitSystem
} from '@openzcad/shared';
import type { SketchConstraintToolKind } from '../lib/interaction/machine';
import { CONSTRAINT_ICONS } from './constraintIcons';
import {
  ChevronRight,
  Construction,
  Copy,
  Link2Off,
  Repeat2,
  Trash2,
  X
} from 'lucide-react';
import { ExprInput } from './ExprInput';
import { lengthFieldLabel } from '../lib/displayUnits';
import { previewExpression } from '../lib/model';
import { useInCompactShell } from './compact/compactSlots';
import { TextObjectFields, type TextAttributes } from './TextObjectFields';
import { Tooltip } from './Tooltip';

/**
 * I01: where a projected entity came from, for its card. A linked one is
 * held where its model edge projects; `state` is what the last exact build
 * found for it (absent while it has not built yet).
 */
export interface SketchEntityProjection {
  mode: 'linked' | 'unlinked';
  /** The feature that made the source edge, when it still exists. */
  sourceName: string | null;
  state?: 'current' | 'moved' | 'broken';
  reason?: string;
  /** True while the next viewport pick replaces this entity's source. */
  repicking?: boolean;
}

/** One constraint the selected entity takes part in. */
export interface EntityConstraintItem {
  constraintId: string;
  /** The tool that makes it, or `pattern` / `offset` for those relations. */
  kind: SketchConstraintToolKind | 'pattern' | 'offset';
  label: string;
  /** Driving dimensions open the keypad; the rest only delete. */
  editable: boolean;
}

/**
 * The composite the selected line is a side of (S04): what it is, which
 * side this is, and its size as one object, which its card resizes.
 */
export interface SketchCompositeSummary {
  compositeId: string;
  kind: 'rectangle' | 'polygon';
  /** The shape's name: "Rectangle", "Center rectangle", "Polygon"… */
  title: string;
  /** 1-based, in the composite's counter-clockwise order. */
  side: number;
  sides: number;
  /** Width and height, or the polygon's circumradius. */
  size: { width: number; height: number } | { circumradius: number };
  /**
   * Sizes a dimension already drives with an expression: the card shows the
   * expression, not the number it measures to.
   */
  expressions?: Partial<Record<'width' | 'height' | 'circumradius', string>>;
  /** What a resize holds still, said on the card. */
  anchor: string;
}

interface SketchEntityEditorProps {
  data: SketchObjectData;
  /** Authored values behind a solved read view; untouched fields keep these. */
  authoredData?: SketchObjectData;
  /** Set when the selected line is a side of a rectangle or polygon. */
  composite?: SketchCompositeSummary | null;
  /**
   * `expressions` holds each field typed as an expression rather than a
   * plain number; those sizes keep driving the shape through a dimension.
   */
  onResizeComposite?(
    size: SketchCompositeSummary['size'],
    expressions: NonNullable<SketchCompositeSummary['expressions']>
  ): void;
  scope: Record<string, number>;
  units?: UnitSystem;
  disabled?: boolean;
  error?: string | null;
  onApply(data: SketchObjectData): void;
  onDelete(): void;
  /** Copies the selection; shown where no keyboard is assumed. */
  onCopy?(): void;
  /** Opens a selected line's length on the keypad, as Dimension does. */
  onLength?(): void;
  /** Explicitly promote a committed legacy rectangle/polygon to line geometry. */
  onConvertToEdges?(): void;
  /** A promoted graph retains shape relations owned by its conversion. */
  promotionSource?: 'rectangle' | 'polygon';
  onReleaseShapeConstraints?(): void;
  /**
   * Turn the entity into construction geometry, or back (one undo step).
   * Absent, the editor has no construction toggle.
   */
  onToggleConstruction?(): void;
  /**
   * How many entities are selected. Above one, the construction toggle
   * applies to all of them and says so.
   */
  selectionCount?: number;
  /** What each of them is, for a card about several. */
  selectionKinds?: readonly SketchObjectData['objectKind'][];
  /**
   * Whether the selected entities are construction: all, none, or `mixed`.
   * Absent reads the primary entity alone.
   */
  selectionConstruction?: boolean | 'mixed';
  onClose(): void;
  /**
   * The constraints section: what the entity is already held by. Adding one
   * starts from the relations rail, which takes this entity as pick 1.
   * Absent or empty, the editor is the plain value form.
   */
  constraints?: EntityConstraintItem[];
  onEditConstraint?(
    constraintId: string,
    anchor: { x: number; y: number }
  ): void;
  onDeleteConstraint?(constraintId: string): void;
  /** I01: set when the entity was projected from a model edge. */
  projection?: SketchEntityProjection | null;
  /** Keep the geometry and drop the link (one undo step). */
  onUnlinkProjection?(): void;
  /** Arm a re-pick: the next model edge picked becomes the source. */
  onRepickProjection?(): void;
}

interface FieldDefinition {
  key: string;
  label: string;
  dimension?: ExpressionDimension;
  /**
   * Shown when the object carries no value for this key. Optional fields —
   * a text object's `rotation` — are absent on every object created before
   * the field existed, and an empty expression input is invalid, which would
   * disable Apply on an object the user had not touched.
   */
  fallback?: string;
  /** One value between pairs: it takes a row, so the pairs keep theirs. */
  alone?: boolean;
}

const FIELDS: Record<
  Exclude<SketchObjectData['objectKind'], 'ellipse' | 'spline'>,
  FieldDefinition[]
> = {
  line: [
    { key: 'x1', label: 'Start X' },
    { key: 'y1', label: 'Start Y' },
    { key: 'x2', label: 'End X' },
    { key: 'y2', label: 'End Y' }
  ],
  rectangle: [
    { key: 'width', label: 'Width' },
    { key: 'height', label: 'Height' },
    { key: 'centerX', label: 'Center X' },
    { key: 'centerY', label: 'Center Y' }
  ],
  circle: [
    { key: 'radius', label: 'Radius', alone: true },
    { key: 'centerX', label: 'Center X' },
    { key: 'centerY', label: 'Center Y' }
  ],
  polygon: [
    { key: 'sides', label: 'Sides', dimension: 'number' },
    { key: 'radius', label: 'Radius' },
    { key: 'centerX', label: 'Center X' },
    { key: 'centerY', label: 'Center Y' }
  ],
  arc: [
    { key: 'radius', label: 'Radius', alone: true },
    { key: 'centerX', label: 'Center X' },
    { key: 'centerY', label: 'Center Y' },
    { key: 'startAngleDeg', label: 'Start angle', dimension: 'angle' },
    { key: 'endAngleDeg', label: 'End angle', dimension: 'angle' }
  ],
  // Only the numeric fields. The string, family and style need a dedicated
  // editor (the text tool's form) rather than an expression input, so this
  // generic editor exposes what it can drive and leaves the rest alone.
  // Position and rotation place the text on the face being sketched; the
  // string, family and style are not expression fields and live in
  // `TextObjectFields` above the grid.
  text: [
    // The stored size is the em size (the layout scales the face by
    // size / unitsPerEm), not the capital height: Open Sans capitals stand
    // 0.714 of it. The label says which, and the unit beside it says it is a
    // document length, not a typographic em (I11).
    { key: 'size', label: 'Em size' },
    { key: 'rotation', label: 'Rotation', fallback: '0', dimension: 'angle' },
    { key: 'x', label: 'X' },
    { key: 'y', label: 'Y' }
  ],
  point: [
    { key: 'x', label: 'X' },
    { key: 'y', label: 'Y' }
  ]
};

const ELLIPSE_FIELDS: FieldDefinition[] = [
  { key: 'radiusX', label: 'Radius X' },
  { key: 'radiusY', label: 'Radius Y' },
  { key: 'centerX', label: 'Center X' },
  { key: 'centerY', label: 'Center Y' },
  { key: 'rotationDeg', label: 'Rotation', dimension: 'angle', alone: true }
];

/**
 * The fields one object shows. Most kinds have a fixed set; an elliptical
 * arc adds its parameter range, and a spline has one X/Y pair per point
 * (`points.<i>.x`), so its card grows with the curve.
 */
function fieldsFor(data: SketchObjectData): FieldDefinition[] {
  if (data.objectKind === 'ellipse') {
    return data.startParamDeg === undefined
      ? ELLIPSE_FIELDS
      : [
          ...ELLIPSE_FIELDS,
          { key: 'startParamDeg', label: 'Start', dimension: 'angle' },
          { key: 'endParamDeg', label: 'End', dimension: 'angle' }
        ];
  }
  if (data.objectKind === 'spline') {
    return data.points.flatMap((_, index) => [
      { key: `points.${index}.x`, label: `Point ${index + 1} X` },
      { key: `points.${index}.y`, label: `Point ${index + 1} Y` }
    ]);
  }
  return FIELDS[data.objectKind];
}

/** The stored value behind one field key, spline point keys included. */
function fieldRaw(
  data: SketchObjectData,
  key: string
): string | number | undefined {
  const point = /^points\.(\d+)\.([xy])$/.exec(key);
  if (point && data.objectKind === 'spline') {
    return data.points[Number(point[1])]?.[point[2] as 'x' | 'y'];
  }
  return (data as unknown as Record<string, string | number>)[key];
}

/**
 * A dragged entity lands on a double — 41.808471716162806 — and the raw
 * string clipped in a 128 px field says nothing an engineer can use. The
 * field shows the document's working precision instead; expressions are
 * shown as written. `rawValues` keeps what the document holds so a field
 * the user never touched is written back unchanged (see `nextData`).
 */
export const SKETCH_FIELD_DECIMALS = 3;

function fieldText(raw: string | number | undefined, fallback?: string) {
  if (raw === undefined) return fallback ?? '';
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return String(raw);
    const scale = 10 ** SKETCH_FIELD_DECIMALS;
    return String(Math.round(raw * scale) / scale);
  }
  return raw;
}

function initialValues(data: SketchObjectData): Record<string, string> {
  return Object.fromEntries(
    fieldsFor(data).map(({ key, fallback }) => {
      return [key, fieldText(fieldRaw(data, key), fallback)];
    })
  );
}

/** The raw document values behind `initialValues`, keyed the same way. */
function rawValues(data: SketchObjectData): Record<string, string | number> {
  return Object.fromEntries(
    fieldsFor(data).flatMap(({ key }) => {
      const raw = fieldRaw(data, key);
      return raw === undefined ? [] : [[key, raw]];
    })
  );
}

function textAttributes(data: SketchObjectData): TextAttributes | null {
  return data.objectKind === 'text'
    ? {
        text: data.text,
        fontFamily: data.fontFamily,
        fontStyle: data.fontStyle,
        // Absent stays absent: Apply writes `align` only once one is picked.
        ...(data.align ? { align: data.align } : {})
      }
    : null;
}

/**
 * The editor's fields after the stored object changed under them — a drag
 * or a turn on the canvas, an undo, a solve. The newest write wins per
 * field: a field whose stored value changed shows the new one, and every
 * other field keeps what it showed, typed or not. So a handle drag lands in
 * X and Y without discarding a string typed but not yet applied, and the
 * editor stays the one owner of the object's values rather than a draft
 * that the canvas silently replaces.
 */
function rebaseEditorFields(
  previous: SketchObjectData,
  next: SketchObjectData,
  values: Record<string, string>,
  text: TextAttributes | null
): { values: Record<string, string>; text: TextAttributes | null } {
  if (
    previous.objectKind !== next.objectKind ||
    fieldsFor(previous).length !== fieldsFor(next).length
  ) {
    return { values: initialValues(next), text: textAttributes(next) };
  }
  const before = rawValues(previous);
  const after = rawValues(next);
  const shown = initialValues(next);
  const rebasedValues = Object.fromEntries(
    fieldsFor(next).map(({ key }) => [
      key,
      before[key] === after[key] ? (values[key] ?? shown[key]!) : shown[key]!
    ])
  );
  const was = textAttributes(previous);
  const now = textAttributes(next);
  if (!was || !now || !text) {
    return { values: rebasedValues, text: now };
  }
  const rebasedText: TextAttributes = {
    text: was.text === now.text ? text.text : now.text,
    fontFamily:
      was.fontFamily === now.fontFamily ? text.fontFamily : now.fontFamily,
    fontStyle: was.fontStyle === now.fontStyle ? text.fontStyle : now.fontStyle
  };
  const align = was.align === now.align ? text.align : now.align;
  return {
    values: rebasedValues,
    text: align ? { ...rebasedText, align } : rebasedText
  };
}

function nextData(
  data: SketchObjectData,
  values: Record<string, string>,
  text: TextAttributes | null,
  displayedData: SketchObjectData = data
): SketchObjectData {
  const raw = rawValues(data);
  const displayed = initialValues(displayedData);
  // A field still showing the rounded display of its own value keeps the
  // exact value: rounding every untouched coordinate on Apply would nudge
  // geometry the user never meant to change.
  const value = (key: string) =>
    raw[key] !== undefined && values[key] === displayed[key]
      ? raw[key]
      : coerceParamValue(values[key] ?? '');
  const kind = data.objectKind;
  switch (kind) {
    case 'text':
      // Every case spreads `...data` first. The fields this editor exposes
      // are then overwritten, and everything else survives — `construction`
      // on any kind. Rebuilding a fresh object literal instead silently
      // un-marked construction geometry the moment its radius was edited.
      return {
        ...data,
        objectKind: kind,
        ...(text ?? {}),
        size: value('size'),
        rotation: value('rotation'),
        x: value('x'),
        y: value('y')
      };
    case 'point':
      return { ...data, objectKind: kind, x: value('x'), y: value('y') };
    case 'line':
      return {
        ...data,
        objectKind: kind,
        x1: value('x1'),
        y1: value('y1'),
        x2: value('x2'),
        y2: value('y2')
      };
    case 'rectangle':
      return {
        ...data,
        objectKind: kind,
        width: value('width'),
        height: value('height'),
        centerX: value('centerX'),
        centerY: value('centerY')
      };
    case 'circle':
      return {
        ...data,
        objectKind: kind,
        radius: value('radius'),
        centerX: value('centerX'),
        centerY: value('centerY')
      };
    case 'polygon':
      return {
        ...data,
        objectKind: kind,
        sides: value('sides'),
        radius: value('radius'),
        centerX: value('centerX'),
        centerY: value('centerY')
      };
    case 'arc':
      return {
        ...data,
        objectKind: kind,
        radius: value('radius'),
        centerX: value('centerX'),
        centerY: value('centerY'),
        startAngleDeg: value('startAngleDeg'),
        endAngleDeg: value('endAngleDeg')
      };
    case 'ellipse':
      return {
        ...data,
        objectKind: kind,
        radiusX: value('radiusX'),
        radiusY: value('radiusY'),
        centerX: value('centerX'),
        centerY: value('centerY'),
        rotationDeg: value('rotationDeg'),
        ...(data.startParamDeg === undefined
          ? {}
          : {
              startParamDeg: value('startParamDeg'),
              endParamDeg: value('endParamDeg')
            })
      };
    case 'spline':
      return {
        ...data,
        objectKind: kind,
        points: data.points.map((_, index) => ({
          x: value(`points.${index}.x`),
          y: value(`points.${index}.y`)
        }))
      };
  }
}

/**
 * What the card header calls the entity. A spline says how it is built and
 * whether it closes (#2208): a closed one joins its last point back to its
 * first, which the numbered point list alone does not show.
 */
function entityTitle(data: SketchObjectData): string {
  if (data.objectKind !== 'spline') return data.objectKind;
  return `${data.closed === true ? 'closed ' : ''}${data.method} spline`;
}

/** Several picked: "4 lines", or "3 entities" of more than one kind. */
function selectionTitle(
  count: number,
  kinds: readonly SketchObjectData['objectKind'][] = []
): string {
  const [kind] = kinds;
  return kind && kinds.every((other) => other === kind)
    ? `${count} ${kind}s`
    : `${count} entities`;
}

/** A refusal about particular fields, each marked with its own note. */
interface FieldsError {
  message: string;
  fields: Record<string, string>;
}

function geometryError(
  data: SketchObjectData,
  values: Record<string, string>,
  scope: Record<string, number>,
  units: UnitSystem
): string | FieldsError | null {
  const kind = data.objectKind;
  let resolved: Record<string, number>;
  try {
    resolved = Object.fromEntries(
      fieldsFor(data).map(({ key, dimension = 'length' }) => [
        key,
        evaluateFieldExpression(values[key] ?? '', scope, {
          documentUnits: units,
          dimension
        })
      ])
    );
  } catch {
    return null;
  }
  if (Object.values(resolved).some((value) => !Number.isFinite(value))) {
    return 'Values must resolve to finite numbers.';
  }
  if (
    (kind === 'rectangle' && (resolved.width! <= 0 || resolved.height! <= 0)) ||
    ((kind === 'circle' || kind === 'polygon' || kind === 'arc') &&
      resolved.radius! <= 0) ||
    (kind === 'text' && resolved.size! <= 0)
  ) {
    return 'Lengths and radii must be greater than zero.';
  }
  if (
    kind === 'ellipse' &&
    (resolved.radiusX! <= 0 || resolved.radiusY! <= 0)
  ) {
    return 'Ellipse radii must be greater than zero.';
  }
  if (kind === 'ellipse' && data.startParamDeg !== undefined) {
    // The same bounds as a circular arc: a near-full or near-empty sweep
    // is a full ellipse or nothing, either of which has a better form.
    const sweep = resolved.endParamDeg! - resolved.startParamDeg!;
    if (Math.abs(sweep) > MAX_SKETCH_ARC_SWEEP_DEGREES) {
      return `Arc sweep must not exceed ${MAX_SKETCH_ARC_SWEEP_DEGREES} degrees.`;
    }
    const wrapped = Math.abs(sweep % 360);
    if (wrapped < 1 || 360 - wrapped < 1) {
      return 'Arc sweep must be at least 1 degree.';
    }
  }
  if (kind === 'spline') {
    const points = data.points.map((_, index) => ({
      x: resolved[`points.${index}.x`]!,
      y: resolved[`points.${index}.y`]!
    }));
    try {
      resolveSplineGeometry({ ...data, points }, (value) => Number(value));
    } catch (error) {
      // #2208: a closed fit curve runs from its last point back to its
      // first, so those two are neighbours although the form lists them at
      // opposite ends. When that closing step is the only repeat, name both
      // points instead of the generic "twice in a row".
      const last = points.length - 1;
      const repeats = (a: number, b: number) =>
        points[a]!.x === points[b]!.x && points[a]!.y === points[b]!.y;
      // The check runs on the values as shown. An untouched field showing a
      // rounded value (0.0004 as 0) is not claimed to match: only the
      // wording changes here, never whether Apply is allowed.
      const stored = rawValues(data);
      const shown = initialValues(data);
      const exact = (key: string, value: number) => {
        const raw = stored[key];
        return typeof raw === 'number' && values[key] === shown[key]
          ? raw
          : value;
      };
      const exactly = (axis: 'x' | 'y') =>
        exact(`points.0.${axis}`, points[0]![axis]) ===
        exact(`points.${last}.${axis}`, points[last]![axis]);
      if (
        data.closed === true &&
        data.method === 'fit' &&
        last >= 2 &&
        repeats(last, 0) &&
        exactly('x') &&
        exactly('y') &&
        points.every((_, index) => index === 0 || !repeats(index - 1, index))
      ) {
        const firstName = 'Point 1';
        const lastName = `Point ${last + 1}`;
        return {
          message: `${lastName} matches ${firstName}. This spline is closed, so the curve already joins ${lastName} back to ${firstName}: move one of them.`,
          fields: {
            'points.0.x': `Same as ${lastName}`,
            'points.0.y': `Same as ${lastName}`,
            [`points.${last}.x`]: `Same as ${firstName}`,
            [`points.${last}.y`]: `Same as ${firstName}`
          }
        };
      }
      return error instanceof Error ? error.message : 'Invalid spline.';
    }
  }
  if (
    kind === 'polygon' &&
    (!Number.isInteger(resolved.sides) ||
      resolved.sides! < 3 ||
      resolved.sides! > MAX_SKETCH_POLYGON_SIDES)
  ) {
    return `Polygon sides must be an integer from 3 to ${MAX_SKETCH_POLYGON_SIDES}.`;
  }
  if (
    kind === 'line' &&
    Math.hypot(resolved.x2! - resolved.x1!, resolved.y2! - resolved.y1!) < 0.5
  ) {
    return 'Line endpoints must be at least 0.5 units apart.';
  }
  const rawArcSweep =
    kind === 'arc' ? resolved.endAngleDeg! - resolved.startAngleDeg! : null;
  if (
    rawArcSweep !== null &&
    Math.abs(rawArcSweep) > MAX_SKETCH_ARC_SWEEP_DEGREES
  ) {
    return `Arc sweep must not exceed ${MAX_SKETCH_ARC_SWEEP_DEGREES} degrees.`;
  }
  // Exactly one turn forward is a whole circle, which the sketch draws and
  // an exact sweep follows as a closed path (#2332). One turn backwards
  // wraps to no sweep at all, as two equal angles do.
  const fullTurn = rawArcSweep === MAX_SKETCH_ARC_SWEEP_DEGREES;
  const arcSweep = rawArcSweep === null ? null : Math.abs(rawArcSweep % 360);
  if (arcSweep !== null && !fullTurn && (arcSweep < 1 || 360 - arcSweep < 1)) {
    return 'Arc sweep must be at least 1 degree.';
  }
  return null;
}

/** A place on the plane, as opposed to a size: X, Center Y, Point 3 X. */
const isCoordinate = (key: string) =>
  /^(points\.\d+\.)?[xy]\d?$|^center[XY]$/.test(key);

/** A line's length and direction as drawn, or null while neither resolves. */
function lineMeasure(
  data: SketchObjectData,
  scope: Record<string, number>,
  documentUnits: UnitSystem
) {
  if (data.objectKind !== 'line') return null;
  try {
    const [x1, y1, x2, y2] = [data.x1, data.y1, data.x2, data.y2].map((raw) =>
      typeof raw === 'number'
        ? raw
        : evaluateFieldExpression(raw, scope, {
            documentUnits,
            dimension: 'length'
          })
    );
    const [dx, dy] = [x2! - x1!, y2! - y1!];
    return {
      length: fieldText(Math.hypot(dx, dy)),
      angle: fieldText((Math.atan2(dy, dx) * 180) / Math.PI)
    };
  } catch {
    return null;
  }
}

/** Exact-value editor for the entity selected inside an active sketch. */
export function SketchEntityEditor({
  data,
  authoredData,
  scope,
  units = 'mm',
  disabled = false,
  error,
  onApply,
  onDelete,
  onCopy,
  onLength,
  onToggleConstruction,
  selectionCount = 1,
  selectionKinds,
  selectionConstruction,
  onClose,
  constraints,
  onEditConstraint,
  onDeleteConstraint,
  composite,
  onResizeComposite,
  onConvertToEdges,
  promotionSource,
  onReleaseShapeConstraints,
  projection,
  onUnlinkProjection,
  onRepickProjection
}: SketchEntityEditorProps) {
  // A linked projection is where its edge puts it: its values are read, not
  // typed. Unlinking makes it ordinary geometry again.
  const linked = projection?.mode === 'linked';
  const [values, setValues] = useState(() => initialValues(data));
  const [textAttrs, setTextAttrs] = useState<TextAttributes | null>(() =>
    textAttributes(data)
  );
  // The stored object the fields were last reconciled with. When the object
  // changes while this editor is open, the fields rebase onto it here,
  // during render, so no frame shows the stale values.
  const [base, setBase] = useState(data);
  if (base !== data) {
    const rebased = rebaseEditorFields(base, data, values, textAttrs);
    setBase(data);
    setValues(rebased.values);
    setTextAttrs(rebased.text);
  }
  const fields = fieldsFor(data);
  // In the touch sheet the page is this one entity: its sizes first, where
  // it lies folded under them, and what can be done with it in one row.
  const touch = useInCompactShell();
  const measure = touch && !composite ? lineMeasure(data, scope, units) : null;
  const placed = touch ? fields.filter(({ key }) => isCoordinate(key)) : [];
  const sized = touch ? fields.filter(({ key }) => !isCoordinate(key)) : fields;
  const expressionsValid = fields.every(
    ({ key, dimension = 'length' }) =>
      previewExpression(values[key] ?? '', scope, {
        documentUnits: units,
        dimension
      }).ok
  );
  const semanticError = expressionsValid
    ? geometryError(data, values, scope, units)
    : null;
  const valid = expressionsValid && !semanticError;
  const semanticMessage =
    typeof semanticError === 'string' ? semanticError : semanticError?.message;
  const fieldErrors =
    typeof semanticError === 'object' ? semanticError?.fields : undefined;
  const committedValues = initialValues(data);
  const committedText = textAttributes(data);
  // #2209: an editor still showing the stored object has nothing to write.
  // Apply would record an undo step that changes nothing, and the next Undo
  // would only consume it instead of the last real edit.
  const unchanged =
    fields.every(({ key }) => values[key] === committedValues[key]) &&
    textAttrs?.text === committedText?.text &&
    textAttrs?.fontFamily === committedText?.fontFamily &&
    textAttrs?.fontStyle === committedText?.fontStyle &&
    textAttrs?.align === committedText?.align;
  const convertible =
    onConvertToEdges &&
    (data.objectKind === 'rectangle' || data.objectKind === 'polygon');

  function submit(event: FormEvent) {
    event.preventDefault();
    if (valid && !unchanged && !disabled && !linked && !several) {
      const authored =
        authoredData?.objectKind === data.objectKind ? authoredData : data;
      onApply(nextData(authored, values, textAttrs, data));
    }
  }

  // Several picked: the values are one entity's, and typing into them moved
  // that one alone. The card says what is picked and what acts on them all.
  const several = selectionCount > 1;
  const dimensions = constraints?.filter(({ editable }) => editable) ?? [];
  const relations = constraints?.filter(({ editable }) => !editable) ?? [];
  const constraintList = (items: readonly EntityConstraintItem[]) => (
    <ul className="sketch-constraint-list">
      {items.map(({ constraintId, kind, label, editable }) => {
        const Icon = CONSTRAINT_ICONS[kind];
        return (
          <li key={constraintId}>
            <Icon size={12} aria-hidden="true" />
            {editable ? (
              <button
                type="button"
                className="sketch-constraint-edit"
                title={`Edit constraint: ${label}`}
                aria-label={`Edit constraint: ${label}`}
                disabled={disabled}
                onClick={(event) =>
                  onEditConstraint?.(constraintId, {
                    x: event.clientX,
                    y: event.clientY
                  })
                }
              >
                {label}
              </button>
            ) : (
              <span title={label}>{label}</span>
            )}
            <button
              type="button"
              className="row-delete"
              title={`Delete constraint: ${label}`}
              aria-label={`Delete constraint: ${label}`}
              disabled={disabled}
              onClick={() => onDeleteConstraint?.(constraintId)}
            >
              <Trash2 size={12} aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );

  const unitText = units === 'inch' ? 'in' : units;
  const valueInput = ({
    key,
    label,
    dimension = 'length',
    alone
  }: FieldDefinition) => (
    <ExprInput
      key={key}
      className={alone ? 'is-alone' : undefined}
      // Every value says its unit (I11); the field keeps its
      // plain name for assistive tech and the keyboard.
      label={
        dimension === 'length'
          ? lengthFieldLabel(label, units)
          : dimension === 'angle'
            ? `${label} (°)`
            : label
      }
      ariaLabel={dimension === 'number' ? undefined : label}
      value={values[key] ?? ''}
      scope={scope}
      quantity={{ documentUnits: units, dimension }}
      error={fieldErrors?.[key]}
      onChange={(value) =>
        setValues((current) => ({ ...current, [key]: value }))
      }
    />
  );

  // The constraints are a sibling card, not part of the form: the form's
  // label space belongs to its value fields, and a "Radius" tool inside it
  // would answer for the Radius field.
  return (
    <div className="sketch-entity-dock">
      <form
        className="sketch-entity-editor"
        aria-label={`Edit ${data.objectKind}`}
        onSubmit={submit}
      >
        <header>
          <strong>
            {several
              ? selectionTitle(selectionCount, selectionKinds)
              : entityTitle(data)}
          </strong>
          <button
            type="button"
            className="icon-button"
            aria-label="Close entity editor"
            onClick={onClose}
          >
            <X size={14} aria-hidden="true" />
          </button>
        </header>
        <fieldset disabled={disabled} className="sketch-entity-values">
          {textAttrs && !several && (
            <TextObjectFields value={textAttrs} onChange={setTextAttrs} />
          )}
          {promotionSource && (
            <p className="muted">
              This edge belongs to a converted {promotionSource}.{' '}
              {onReleaseShapeConstraints
                ? 'Its shape is held, so conflicting edits are refused.'
                : 'Its conversion shape constraints have been released.'}{' '}
              Undo conversion to restore the parametric shape.
            </p>
          )}
          {!several && (
            <>
              <fieldset disabled={linked} className="sketch-entity-fields">
                {sized.map(valueInput)}
              </fieldset>
              {measure && (
                <div className="sketch-entity-measure">
                  <button
                    type="button"
                    aria-label={`Length ${measure.length} ${unitText}`}
                    disabled={disabled || linked || !onLength}
                    onClick={onLength}
                  >
                    <span>Length</span>
                    <span>
                      {measure.length} {unitText}
                    </span>
                  </button>
                  <p>
                    <span>Angle</span>
                    <span>{measure.angle}°</span>
                  </p>
                </div>
              )}
              {placed.length > 0 && (
                // All a point or a curve through points has: open then.
                <details
                  className="sketch-entity-placed"
                  open={sized.length === 0 && !measure && !composite}
                >
                  <summary>Coordinates</summary>
                  <fieldset disabled={linked} className="sketch-entity-fields">
                    {placed.map(valueInput)}
                  </fieldset>
                </details>
              )}
            </>
          )}
          {!valid && !several && (
            <p className="form-error" role="alert">
              {semanticMessage ??
                'Fix invalid values before applying this edit.'}
            </p>
          )}
          {/* An Apply the document refused reads as an error, beside the
              values it is about, not as body text under the buttons. */}
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <footer>
            {touch ? (
              <button
                type="button"
                className="secondary danger"
                disabled={disabled}
                onClick={onDelete}
              >
                <Trash2 size={13} aria-hidden="true" />
                Delete
              </button>
            ) : (
              <Tooltip label="Delete">
                <button
                  type="button"
                  className="icon-button danger"
                  aria-label="Delete"
                  disabled={disabled}
                  onClick={onDelete}
                >
                  <Trash2 size={14} aria-hidden="true" />
                </button>
              </Tooltip>
            )}
            {touch && onCopy && !several && (
              <button type="button" className="secondary" onClick={onCopy}>
                <Copy size={13} aria-hidden="true" />
                Copy
              </button>
            )}
            {onToggleConstruction && (
              <button
                type="button"
                className="secondary sketch-entity-construction"
                aria-pressed={
                  selectionCount > 1 && selectionConstruction !== undefined
                    ? selectionConstruction
                    : data.construction === true
                }
                title={
                  selectionCount > 1
                    ? `Toggle construction for ${selectionCount} selected entities`
                    : data.construction
                      ? 'Make regular geometry: it bounds profiles again'
                      : 'Make construction geometry: it solves but bounds no profile'
                }
                disabled={disabled}
                onClick={onToggleConstruction}
              >
                <Construction size={13} aria-hidden="true" />
                {selectionCount > 1
                  ? `Construction (${selectionCount})`
                  : 'Construction'}
              </button>
            )}
            {/* Nothing typed, nothing to apply: the row keeps its room for
                the actions until there is. */}
            {several || (touch && unchanged) ? null : (
              <button
                type="submit"
                className="primary"
                disabled={!valid || unchanged || disabled || linked}
              >
                Apply
              </button>
            )}
          </footer>
          {promotionSource && onReleaseShapeConstraints && (
            <>
              <p className="muted">
                Release the shape constraints to edit edges freely. Your own
                constraints stay.
              </p>
              {!unchanged && (
                <p className="muted">
                  Apply or discard field edits before releasing shape
                  constraints.
                </p>
              )}
              <button
                type="button"
                className="secondary"
                disabled={disabled || !valid || !unchanged}
                onClick={onReleaseShapeConstraints}
              >
                Release shape constraints
              </button>
            </>
          )}
          {convertible && !several && (
            <>
              <p className="muted">
                Turn this shape into editable lines. Undo restores it.
              </p>
              {!unchanged && (
                <p className="muted">
                  Apply or discard field edits before converting.
                </p>
              )}
              <button
                type="button"
                className="secondary"
                disabled={disabled || !valid || !unchanged}
                onClick={onConvertToEdges}
              >
                Convert to editable edges
              </button>
            </>
          )}
        </fieldset>
      </form>
      {projection && !several && (
        <section
          className="sketch-entity-constraints sketch-entity-projection"
          aria-label="Projection"
        >
          <span className="eyebrow">Projection</span>
          <p className="muted">
            {projection.mode === 'linked'
              ? `Linked to an edge${projection.sourceName ? ` of ${projection.sourceName}` : ''}: it follows later edits and the solver holds it.`
              : `Independent copy of an edge${projection.sourceName ? ` of ${projection.sourceName}` : ''}: edit it like any sketch geometry.`}
          </p>
          {projection.state === 'broken' && (
            <p className="form-error" role="alert">
              Broken: {projection.reason ?? 'its source edge cannot be found.'}{' '}
              The sketch keeps its last projected position.
            </p>
          )}
          {projection.repicking && (
            <p className="muted" role="status">
              Click the model edge that should replace the source · Esc cancels.
            </p>
          )}
          {linked && (
            <div className="sketch-entity-projection-actions">
              <button
                type="button"
                className="secondary"
                disabled={disabled}
                aria-pressed={projection.repicking === true}
                title="Pick another source edge. Geometry stays until it validates"
                onClick={onRepickProjection}
              >
                <Repeat2 size={13} aria-hidden="true" />
                Re-pick source
              </button>
              <button
                type="button"
                className="secondary"
                disabled={disabled}
                title="Keep a copy that no longer follows the edge"
                onClick={onUnlinkProjection}
              >
                <Link2Off size={13} aria-hidden="true" />
                Unlink
              </button>
            </div>
          )}
        </section>
      )}
      {composite && !several && (
        <SketchCompositeCard
          // A new stored size is a new card: the fields start from it.
          key={`${composite.compositeId}:${JSON.stringify(composite.size)}`}
          composite={composite}
          scope={scope}
          units={units}
          disabled={disabled}
          onResize={(size, expressions) =>
            onResizeComposite?.(size, expressions)
          }
        />
      )}
      {constraints && constraints.length > 0 && !several && (
        <section className="sketch-entity-constraints" aria-label="Constraints">
          {/* A driving dimension is a size to edit, so it stays in sight; the
              relations drawn with the shape (five on a plain rectangle's
              side) are counted, and open when they are wanted. */}
          {dimensions.length > 0 && constraintList(dimensions)}
          {relations.length > 0 && (
            <details>
              <summary>
                <ChevronRight size={12} aria-hidden="true" />
                Constraints · {relations.length}
              </summary>
              {constraintList(relations)}
            </details>
          )}
        </section>
      )}
    </div>
  );
}

const formatSize = (value: number) => String(Math.round(value * 1e6) / 1e6);

/** A size typed as a plain number, as opposed to an expression. */
const PLAIN_SIZE = /^[+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i;

/**
 * The shape the selected side belongs to, resized as one object: every side
 * and helper moves in one edit, solved together, so the shape's relations
 * never see it half-resized. A centre rectangle keeps its centre; the
 * others keep corner 1; a polygon keeps its centre and rotation.
 */
function SketchCompositeCard({
  composite,
  scope,
  units,
  disabled,
  onResize
}: {
  composite: SketchCompositeSummary;
  scope: Record<string, number>;
  units: UnitSystem;
  disabled: boolean;
  onResize(
    size: SketchCompositeSummary['size'],
    expressions: NonNullable<SketchCompositeSummary['expressions']>
  ): void;
}) {
  const fields =
    'circumradius' in composite.size
      ? [{ key: 'circumradius', label: 'Circumradius' }]
      : [
          { key: 'width', label: 'Width' },
          { key: 'height', label: 'Height' }
        ];
  const stored: Record<string, string> = Object.fromEntries(
    Object.entries(composite.size).map(([key, value]) => [
      key,
      composite.expressions?.[key as keyof typeof composite.expressions] ??
        formatSize(value)
    ])
  );
  const [values, setValues] = useState(stored);
  // As the entity's own Apply: nothing typed, nothing to write (#2209).
  const unchanged = fields.every(
    ({ key }) => values[key]?.trim() === stored[key]
  );
  const resolved = fields.map(({ key }) =>
    previewExpression(values[key] ?? '', scope, {
      documentUnits: units,
      dimension: 'length'
    })
  );
  const numbers = resolved.map((preview) =>
    preview.ok ? (preview.value ?? NaN) : NaN
  );
  const valid = numbers.every((value) => Number.isFinite(value) && value > 0);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!valid || unchanged || disabled) return;
    // A plain number moves the shape once, as a drag does; an expression
    // (a parameter, say) keeps driving it.
    const expressions = Object.fromEntries(
      fields.flatMap(({ key }) => {
        const text = (values[key] ?? '').trim();
        return PLAIN_SIZE.test(text) ? [] : [[key, text]];
      })
    );
    onResize(
      'circumradius' in composite.size
        ? { circumradius: numbers[0]! }
        : { width: numbers[0]!, height: numbers[1]! },
      expressions
    );
  }
  return (
    <form
      className="sketch-entity-editor"
      aria-label={`Resize ${composite.title.toLowerCase()}`}
      onSubmit={submit}
    >
      <header>
        <strong>{composite.title}</strong>
        <span className="muted">
          Side {composite.side} of {composite.sides}
        </span>
      </header>
      <fieldset disabled={disabled} className="sketch-entity-values">
        <div className="sketch-entity-fields">
          {fields.map(({ key, label }) => (
            <ExprInput
              key={key}
              // As the entity's own fields: the unit on the label, the
              // plain name for assistive tech.
              label={lengthFieldLabel(label, units)}
              ariaLabel={label}
              value={values[key] ?? ''}
              scope={scope}
              quantity={{ documentUnits: units, dimension: 'length' }}
              onChange={(value) =>
                setValues((current) => ({ ...current, [key]: value }))
              }
            />
          ))}
        </div>
        {!valid && (
          <p className="form-error" role="alert">
            Enter a positive size.
          </p>
        )}
        <footer>
          <span className="muted">{composite.anchor}</span>
          <button
            type="submit"
            className="primary"
            disabled={!valid || unchanged || disabled}
          >
            Apply
          </button>
        </footer>
      </fieldset>
    </form>
  );
}
