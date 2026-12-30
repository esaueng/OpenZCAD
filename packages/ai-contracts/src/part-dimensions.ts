/**
 * The dimension menu: every measured value of a part that can become a named
 * parameter, grouped, labelled and named by the app.
 *
 * Turning a part into a parametric one takes CAD reasoning (which numbers
 * drive the shape, which equal holes belong together, which face distances
 * would contradict each other) and exact references a language model cannot
 * author. The app does all of it here, so whoever chooses — a person tapping
 * a chip or a small model answering a request — only picks rows from a short
 * list by id. `bind_dimension` carries that choice; `expandDimensionBindings`
 * turns it back into exact edits against the document it is applied to.
 */
import {
  analysedTopology,
  isFeatureSuppressed,
  ownEntry,
  type BodyId,
  type EditAnalysisRequest,
  type FeatureNode,
  type ParamValue,
  type ProjectDocument,
  type SketchConstraint,
  type SketchConstraintData,
  type SketchNode,
  type SketchObjectData,
  type Vector3
} from '@openzcad/shared';
import {
  isValidParameterName,
  listFeaturesInOrder,
  listParameters
} from '@openzcad/document-core';
import {
  collectParameterCandidates,
  constraintObjectIds,
  featureScopeForBodies,
  findSketch,
  literalExpression,
  parameterBase,
  uniqueParameterName,
  type ParameterCandidate
} from './auto-parameterize';
import { createGrowingHolderProposal } from './growing-holder-proposal';
import type {
  CadPatchOperation,
  CadPatchProposal,
  CadSelectionContext
} from './index';

/** What a dimension is about; the groups a user is asked to choose between. */
export type PartDimensionAspect =
  'size' | 'holes' | 'pattern' | 'edges' | 'angle' | 'position' | 'opening';

export const PART_DIMENSION_ASPECTS: readonly PartDimensionAspect[] = [
  'size',
  'holes',
  'pattern',
  'edges',
  'angle',
  'position',
  'opening'
];

/** One row of the menu: one parameter, driving one or several equal features. */
export interface PartDimension {
  /** Short and stable within one menu, e.g. `d3`. */
  id: string;
  /** Finds the same dimension again when the binding is applied. */
  key: string;
  aspect: PartDimensionAspect;
  label: string;
  value: number;
  /** The document unit, `deg`, or `count`. */
  unit: string;
  /** How many equal features this one parameter drives. */
  count: number;
  /** A valid parameter name nothing in the document uses yet. */
  name: string;
  /** Worth a parameter when the user asks for the whole part. */
  recommended: boolean;
  /** On what the user has selected. */
  selected: boolean;
}

export interface PartDimensionMenu {
  dimensions: PartDimension[];
  /** What the menu was built from; a binding carries it to be found again. */
  scope: PartDimensionScope;
  /** False when the part has more dimensions than the menu lists. */
  complete: boolean;
  /** Sketch coordinates left out because no relation protects their shape. */
  skippedRelational: number;
  /**
   * For each picked face or edge, the ids of the rows that drive what it
   * belongs to and nothing else. Empty when nothing can change it by itself.
   */
  alone: string[][];
  /** Picked round faces no row sizes, such as a hole a formula drives. */
  unmeasured: number;
}

export interface PartDimensionScope {
  /** Empty means every live feature of the document. */
  bodyIds: string[];
  analysis: EditAnalysisRequest | null;
}

/** App-supplied: which measured dimension a `bind_dimension` stands for. */
export interface DimensionBindingSource {
  key: string;
  scope: PartDimensionScope;
  label: string;
  value: number;
  unit: string;
  count: number;
}

export interface CadBindDimensionOperation {
  kind: 'bind_dimension';
  /** The menu row, e.g. `d3`. */
  dimension: string;
  name: string;
  /** Null keeps the measured size; otherwise its new value or formula. */
  value: string | null;
  /** Written by the app when it checks the reply, never by the model. */
  source?: DimensionBindingSource;
}

export const MAX_PART_DIMENSIONS = 40;
/** Opens the label of a row for one picked member of an equal group. */
export const ONLY_SELECTED_LABEL = 'Only the selected one';
/** Declarations and edits one transaction may hold. */
export const MAX_EXPANDED_OPERATIONS = 60;
/** A shared parameter with more edits than this is never proposed unasked. */
const MAX_RECOMMENDED_EDITS = 24;

interface Member {
  candidate: ParameterCandidate;
  key: string;
}

interface MeasuredDimension extends Omit<
  PartDimension,
  'id' | 'key' | 'name' | 'selected'
> {
  /** Preferred names, best first; the first free one is used. */
  names: string[];
  members: Member[];
  /** Turns the parameter name into the value a member stores. */
  wrap?: 'half';
  /** Applied by itself: it rebuilds the body the others are measured on. */
  exclusive?: CadPatchProposal;
  /** Faces of the current model this dimension is measured on. */
  faces: ReadonlySet<string>;
  /** The feature or sketch object it sizes, as a face reference names it. */
  maker?: string;
  /** A sketch relation gives other circles the same size. */
  shared?: boolean;
  /** Members with the same non-null key and value share one parameter. */
  group: string | null;
  /** The two planes a face distance runs between. */
  planes?: readonly [string, string];
  rank: number;
}

const faceKey = (bodyId: string, hash: number) => `${bodyId}:${hash}`;

/** Two measurements the exact kernel already treats as the same size. */
function sameValue(left: number, right: number): boolean {
  return (
    Math.abs(left - right) <=
    Math.max(5e-7, Math.max(Math.abs(left), Math.abs(right)) * 5e-7)
  );
}

/** The shortest decimal within measurement noise, so 5.499999999 reads 5.5. */
export function cleanMeasurement(value: number): number {
  const tolerance = Math.max(1e-7, Math.abs(value) * 1e-7);
  for (let digits = 0; digits <= 6; digits += 1) {
    const rounded = Number(value.toFixed(digits));
    if (Math.abs(rounded - value) <= tolerance) return rounded;
  }
  return value;
}

/** Selects, never authorizes: the edits are rebuilt before they are applied. */
function fingerprint(value: unknown): string {
  let first = 2166136261;
  let second = 5381;
  for (const char of JSON.stringify(value)) {
    first = Math.imul(first ^ char.charCodeAt(0), 16777619);
    second = Math.imul(second, 33) ^ char.charCodeAt(0);
  }
  return `${(first >>> 0).toString(36)}-${(second >>> 0).toString(36)}`;
}

const AUTO_NAME =
  /^(?:extrude|cut|revolve|fillet|chamfer|hole|shell|pattern|sketch|draft|thicken|rib|box|cylinder|sphere|cone|torus|transform|move|offset|base|body|feature)[\s_-]*\d*$/i;

const nameStem = (name: string) =>
  name
    .replace(/[\s_-]*\d+$/, '')
    .trim()
    .toLowerCase();

function plural(count: number, noun: string): string {
  return count === 1 ? noun : `${count} equal ${noun}s`;
}

type NamedAxis = 'X' | 'Y' | 'Z';

/** One direction for a line, whichever way its vector was measured. */
function undirected(vector: Vector3): Vector3 {
  const size = Math.hypot(vector.x, vector.y, vector.z) || 1;
  const lead = [vector.x, vector.y, vector.z].find(
    (part) => Math.abs(part) > size * 1e-6
  );
  const scale = (lead !== undefined && lead < 0 ? -1 : 1) / size;
  return { x: vector.x * scale, y: vector.y * scale, z: vector.z * scale };
}

function directionKey(vector: Vector3): string {
  const { x, y, z } = undirected(vector);
  // `+ 0` folds a negative zero into zero.
  return [x, y, z]
    .map((part) => (part + 0).toFixed(5))
    .join(',')
    .replace(/-0\.00000/g, '0.00000');
}

function principalAxis(normal: Vector3): NamedAxis | null {
  if (Math.abs(normal.x) >= 1 - 1e-6) return 'X';
  if (Math.abs(normal.y) >= 1 - 1e-6) return 'Y';
  if (Math.abs(normal.z) >= 1 - 1e-6) return 'Z';
  return null;
}

/**
 * What people call each overall size: a clearly thinnest one is the
 * thickness, Z is otherwise the height, and the longer of what is left is the
 * length.
 */
export function overallSizeNames(
  extents: Record<NamedAxis, number>
): Record<NamedAxis, string> {
  const axes = (['X', 'Y', 'Z'] as const)
    .slice()
    .sort((left, right) => extents[left] - extents[right]);
  const names = {} as Record<NamedAxis, string>;
  const left = new Set<NamedAxis>(axes);
  const [thinnest, next] = axes as [NamedAxis, NamedAxis, NamedAxis];
  if (extents[thinnest] < extents[next] * 0.25) {
    names[thinnest] = 'thickness';
    left.delete(thinnest);
  }
  if (left.has('Z')) {
    names.Z = 'height';
    left.delete('Z');
  }
  const flat = axes.filter((axis) => left.has(axis)).reverse();
  if (flat[0]) names[flat[0]] = 'length';
  if (flat[1]) names[flat[1]] = 'width';
  return names;
}

interface FieldInfo {
  aspect: PartDimensionAspect;
  /** Read after the feature's name: "Extrude 1: height". */
  label: string;
  name: string;
  unit?: 'deg' | 'count';
  recommended?: boolean;
  /** Equal ones on one part are taken as one design choice. */
  groups?: string;
}

function featureField(feature: FeatureNode, field: string): FieldInfo | null {
  const data = feature.data;
  switch (data.featureKind) {
    case 'primitive': {
      const label = field.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
      return { aspect: 'size', label, name: parameterBase(field) };
    }
    case 'extrude': {
      if (field === 'draftAngleDeg')
        return {
          aspect: 'angle',
          label: 'draft angle',
          name: 'draft_angle',
          unit: 'deg'
        };
      const cut = data.operation === 'cut';
      if (field === 'backDistance')
        return {
          aspect: 'size',
          label: cut ? 'back cut depth' : 'back height',
          name: cut ? 'back_cut_depth' : 'back_height'
        };
      // A derived extent leaves the stored distance dormant.
      if (data.endCondition && data.endCondition !== 'blind') return null;
      return {
        aspect: 'size',
        label: cut ? 'cut depth' : 'extruded height',
        name: cut ? 'cut_depth' : 'height'
      };
    }
    case 'revolve':
      return {
        aspect: 'angle',
        label: 'revolve angle',
        name: 'revolve_angle',
        unit: 'deg',
        recommended: Number(data.angleDeg) !== 360
      };
    case 'shell':
      return {
        aspect: 'size',
        label: 'wall thickness',
        name: 'wall_thickness'
      };
    case 'thicken':
      return { aspect: 'size', label: 'thickness', name: 'thickness' };
    case 'rib':
      return { aspect: 'size', label: 'rib thickness', name: 'rib_thickness' };
    case 'solid-offset':
      return { aspect: 'size', label: 'offset distance', name: 'offset' };
    case 'draft':
      return {
        aspect: 'angle',
        label: 'draft angle',
        name: 'draft_angle',
        unit: 'deg'
      };
    case 'fillet':
      return field === 'endRadius'
        ? { aspect: 'edges', label: 'end radius', name: 'fillet_end_radius' }
        : {
            aspect: 'edges',
            label: 'fillet radius',
            name: 'fillet_radius',
            groups: 'fillet'
          };
    case 'chamfer':
      return field === 'angleDeg'
        ? {
            aspect: 'edges',
            label: 'chamfer angle',
            name: 'chamfer_angle',
            unit: 'deg'
          }
        : field === 'distance2'
          ? { aspect: 'edges', label: 'second size', name: 'chamfer_size_2' }
          : {
              aspect: 'edges',
              label: 'chamfer size',
              name: 'chamfer_size',
              groups: 'chamfer'
            };
    case 'pattern': {
      const circular = data.patternKind === 'circular';
      if (data.patternKind === 'points' || data.patternKind === 'mirror')
        return null;
      if (field === 'count' || field === 'count2')
        return {
          aspect: 'pattern',
          label: field === 'count' ? 'number of copies' : 'second row count',
          name: field === 'count' ? 'copy_count' : 'row_count',
          unit: 'count'
        };
      if (field === 'angleDeg')
        return circular
          ? {
              aspect: 'pattern',
              label: 'pattern angle',
              name: 'pattern_angle',
              unit: 'deg'
            }
          : null;
      return circular
        ? null
        : {
            aspect: 'pattern',
            label: field === 'spacing2' ? 'second spacing' : 'spacing',
            name: field === 'spacing2' ? 'row_spacing' : 'spacing'
          };
    }
    case 'transform': {
      const [group, axis] = field.split('.');
      return {
        aspect: 'position',
        label:
          group === 'rotationDeg'
            ? `rotation about ${axis?.toUpperCase()}`
            : `move along ${axis?.toUpperCase()}`,
        name: group === 'rotationDeg' ? `rotation_${axis}` : `move_${axis}`,
        ...(group === 'rotationDeg' ? { unit: 'deg' as const } : {}),
        recommended: false
      };
    }
    case 'direct-edit':
      switch (field) {
        case 'diameter':
        case 'boreDiameter':
          return { aspect: 'holes', label: 'diameter', name: 'hole_diameter' };
        case 'counterboreDiameter':
          return {
            aspect: 'holes',
            label: 'counterbore diameter',
            name: 'counterbore_diameter'
          };
        case 'sinkDiameter':
          return {
            aspect: 'holes',
            label: 'countersink diameter',
            name: 'countersink_diameter'
          };
        case 'newRadius':
          return {
            aspect: 'edges',
            label: 'fillet radius',
            name: 'fillet_radius'
          };
        case 'radius':
          return { aspect: 'size', label: 'radius', name: 'radius' };
        case 'offset':
          return {
            aspect: 'position',
            label: 'face offset',
            name: 'face_offset',
            recommended: false
          };
        default:
          return { aspect: 'size', label: 'distance', name: 'distance' };
      }
    case 'hole': {
      const fields: Record<string, FieldInfo> = {
        diameter: {
          aspect: 'holes',
          label: 'diameter',
          name: 'hole_diameter'
        },
        depth: { aspect: 'holes', label: 'depth', name: 'hole_depth' },
        counterboreDiameter: {
          aspect: 'holes',
          label: 'counterbore diameter',
          name: 'counterbore_diameter'
        },
        counterboreDepth: {
          aspect: 'holes',
          label: 'counterbore depth',
          name: 'counterbore_depth'
        },
        countersinkDiameter: {
          aspect: 'holes',
          label: 'countersink diameter',
          name: 'countersink_diameter'
        },
        countersinkAngleDeg: {
          aspect: 'holes',
          label: 'countersink angle',
          name: 'countersink_angle',
          unit: 'deg',
          recommended: false
        },
        'position.u': {
          aspect: 'position',
          label: 'position across the face (U)',
          name: 'hole_u',
          recommended: false
        },
        'position.v': {
          aspect: 'position',
          label: 'position up the face (V)',
          name: 'hole_v',
          recommended: false
        }
      };
      const info = fields[field];
      if (!info) return null;
      return info.aspect === 'position'
        ? info
        : { ...info, groups: `hole:${data.style}:${data.depthMode}` };
    }
    default:
      return null;
  }
}

/**
 * Fields the older auto-parameterize recipe never offered. They compile to
 * the validated `update_feature`, which writes any stored field.
 */
function extraFeatureCandidates(feature: FeatureNode): ParameterCandidate[] {
  const data = feature.data;
  const values: Array<[string, ParamValue | undefined]> = [];
  switch (data.featureKind) {
    case 'extrude':
      values.push(
        ['backDistance', data.backDistance],
        ['draftAngleDeg', data.draftAngleDeg]
      );
      break;
    case 'fillet':
      values.push(['endRadius', data.endRadius]);
      break;
    case 'chamfer':
      values.push(['distance2', data.distance2], ['angleDeg', data.angleDeg]);
      break;
    case 'pattern':
      if (data.patternKind === 'grid')
        values.push(['count2', data.count2], ['spacing2', data.spacing2]);
      break;
    case 'thicken':
    case 'rib':
      values.push(['thickness', data.thickness]);
      break;
    case 'draft':
      values.push(['angleDeg', data.angleDeg]);
      break;
    case 'hole': {
      // A standard size drives the bore; the stored diameter is dormant.
      if (!data.standard) values.push(['diameter', data.diameter]);
      if (data.depthMode === 'blind') values.push(['depth', data.depth]);
      if (data.style === 'counterbore')
        values.push(
          ['counterboreDiameter', data.counterboreDiameter],
          ['counterboreDepth', data.counterboreDepth]
        );
      if (data.style === 'countersink')
        values.push(
          ['countersinkDiameter', data.countersinkDiameter],
          ['countersinkAngleDeg', data.countersinkAngleDeg]
        );
      if (!data.points)
        values.push(
          ['position.u', data.position.u],
          ['position.v', data.position.v]
        );
      break;
    }
    default:
      return [];
  }
  const parameters = values.flatMap(([key, value]) => {
    const expression = literalExpression(value);
    return expression === null ||
      (Number(expression) === 0 && !key.startsWith('position.'))
      ? []
      : [{ key, baseName: parameterBase(feature.name, key), expression }];
  });
  if (parameters.length === 0) return [];
  return [
    {
      parameters,
      imported: false,
      bind: (bound) => {
        const patch: Record<string, unknown> = {};
        for (const [key, value] of bound) {
          if (typeof value === 'number') continue;
          if (key.startsWith('position.') && data.featureKind === 'hole')
            patch.position = {
              ...(patch.position ?? data.position),
              [key.slice('position.'.length)]: value
            };
          else patch[key] = value;
        }
        return {
          kind: 'update_feature',
          featureId: feature.featureId,
          data: patch,
          clearData: []
        };
      }
    }
  ];
}

interface PlanarBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function literalNumber(value: ParamValue | undefined): number | null {
  const expression = literalExpression(value);
  return expression === null ? null : Number(expression);
}

function sketchObjectBox(data: SketchObjectData): PlanarBox | null {
  const around = (
    x: ParamValue,
    y: ParamValue,
    halfWidth: number | null,
    halfHeight: number | null
  ): PlanarBox | null => {
    const [cx, cy] = [literalNumber(x), literalNumber(y)];
    return cx === null || cy === null || halfWidth === null || !halfHeight
      ? null
      : {
          minX: cx - halfWidth,
          minY: cy - halfHeight,
          maxX: cx + halfWidth,
          maxY: cy + halfHeight
        };
  };
  switch (data.objectKind) {
    case 'rectangle': {
      const [width, height] = [
        literalNumber(data.width),
        literalNumber(data.height)
      ];
      return around(
        data.centerX,
        data.centerY,
        width === null ? null : width / 2,
        height === null ? null : height / 2
      );
    }
    case 'circle':
    case 'arc':
    case 'polygon': {
      const radius = literalNumber(data.radius);
      return around(data.centerX, data.centerY, radius, radius);
    }
    case 'line': {
      const values = [data.x1, data.y1, data.x2, data.y2].map(literalNumber);
      if (values.some((value) => value === null)) return null;
      const [x1, y1, x2, y2] = values as [number, number, number, number];
      return {
        minX: Math.min(x1, x2),
        minY: Math.min(y1, y2),
        maxX: Math.max(x1, x2),
        maxY: Math.max(y1, y2)
      };
    }
    default:
      return null;
  }
}

function sketchObjects(document: ProjectDocument, sketch: SketchNode) {
  return sketch.objectIds.flatMap((objectId) => {
    const node = ownEntry(document.nodes, objectId);
    return node?.kind === 'sketch-object'
      ? [{ id: String(objectId), data: node.data }]
      : [];
  });
}

/**
 * Whether a sketch circle cuts material: its sketch is used by a cut, or it
 * lies inside the outline drawn around it.
 */
function circleIsHole(
  document: ProjectDocument,
  sketch: SketchNode,
  objectId: string
): boolean {
  const users = listFeaturesInOrder(document).filter(
    (feature) =>
      feature.data.featureKind === 'extrude' &&
      feature.data.sketchId === sketch.sketchId &&
      !isFeatureSuppressed(feature)
  );
  if (
    users.length > 0 &&
    users.every(
      (feature) =>
        feature.data.featureKind === 'extrude' &&
        feature.data.operation === 'cut'
    )
  )
    return true;
  const objects = sketchObjects(document, sketch).filter(
    (object) => !object.data.construction
  );
  const own = objects.find((object) => object.id === objectId);
  const box = own ? sketchObjectBox(own.data) : null;
  if (!box) return false;
  const others = objects.flatMap((object) => {
    const other = object.id === objectId ? null : sketchObjectBox(object.data);
    return other ? [other] : [];
  });
  if (others.length === 0) return false;
  const outline = others.reduce((all, other) => ({
    minX: Math.min(all.minX, other.minX),
    minY: Math.min(all.minY, other.minY),
    maxX: Math.max(all.maxX, other.maxX),
    maxY: Math.max(all.maxY, other.maxY)
  }));
  return (
    others.some(
      (other) =>
        other.maxX - other.minX > box.maxX - box.minX ||
        other.maxY - other.minY > box.maxY - box.minY
    ) &&
    outline.minX < box.minX &&
    outline.minY < box.minY &&
    outline.maxX > box.maxX &&
    outline.maxY > box.maxY
  );
}

const featureLabel = (feature: FeatureNode, label: string) =>
  `${feature.name}: ${label}`;

function describeFeatureDimension(
  feature: FeatureNode,
  owner: string,
  candidate: ParameterCandidate,
  key: string,
  expression: string
): MeasuredDimension | null {
  const info = featureField(feature, key);
  if (!info) return null;
  const value = Number(expression);
  return {
    aspect: info.aspect,
    label: featureLabel(feature, info.label),
    value,
    unit: info.unit ?? '',
    count: 1,
    names: [
      // A name the user gave the feature says more than its kind does.
      ...(AUTO_NAME.test(feature.name)
        ? []
        : [
            parameterBase(
              feature.name,
              info.name.replace(/^(?:hole|fillet|chamfer)_/, '')
            )
          ]),
      info.name,
      parameterBase(feature.name, info.name)
    ],
    recommended: info.recommended ?? true,
    members: [{ candidate, key }],
    faces: new Set(),
    maker: feature.featureId,
    // One fillet can round many edges.
    shared:
      'edgeHashes' in feature.data && feature.data.edgeHashes.length !== 1,
    group: info.groups
      ? `${owner}|${info.groups}|${key}|${nameStem(feature.name)}`
      : null,
    rank: 0
  };
}

/** Whether a relation repeats this circle's size on others. */
const sharesSize = (sketch: SketchNode, objectId: string): boolean =>
  (sketch.constraints ?? []).some(
    ({ data }) =>
      ['equal', 'pattern'].includes(data.constraintKind) &&
      constraintObjectIds(data).some((id) => String(id) === objectId)
  );

function describeSketchDimension(
  document: ProjectDocument,
  feature: FeatureNode,
  sketch: SketchNode,
  candidate: ParameterCandidate,
  objectId: string,
  field: string,
  expression: string
): MeasuredDimension | null {
  const object = ownEntry(document.nodes, objectId as never);
  if (object?.kind !== 'sketch-object') return null;
  const data = object.data;
  const value = Number(expression);
  const base = {
    value,
    unit: '',
    count: 1,
    recommended: true,
    members: [{ candidate, key: field }],
    faces: new Set<string>(),
    group: null,
    rank: 0
  };
  if (data.construction) return null;
  if (data.objectKind === 'circle' && field === 'radius') {
    const hole = circleIsHole(document, sketch, objectId);
    return {
      ...base,
      aspect: hole ? 'holes' : 'size',
      label: `${feature.name}: ${hole ? 'hole' : 'circle'} diameter`,
      value: value * 2,
      // People size round things by diameter; the sketch stores the radius.
      wrap: 'half',
      names: [
        hole ? 'hole_diameter' : 'diameter',
        parameterBase(feature.name, hole ? 'hole_diameter' : 'diameter')
      ],
      maker: objectId,
      shared: sharesSize(sketch, objectId),
      group: `${sketch.sketchId}|circle|${hole ? 'hole' : 'solid'}`
    };
  }
  const position = ['centerX', 'centerY', 'x', 'y', 'rotation', 'rotationDeg'];
  if (position.includes(field)) {
    return {
      ...base,
      aspect: 'position',
      label: `${feature.name}: ${data.objectKind} ${field.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()}`,
      unit: field.startsWith('rotation') ? 'deg' : '',
      recommended: false,
      names: [parameterBase(feature.name, data.objectKind, field)]
    };
  }
  if (field === 'startParamDeg' || field === 'endParamDeg') return null;
  if (data.objectKind === 'rectangle') {
    const other = literalNumber(field === 'width' ? data.height : data.width);
    const long = other === null ? field === 'width' : value >= other;
    const name = long && value !== other ? 'length' : 'width';
    const chosen = value === other && field === 'width' ? 'length' : name;
    return {
      ...base,
      aspect: 'size',
      label: `${feature.name}: rectangle ${field === 'width' ? 'size across (U)' : 'size up (V)'}`,
      names: [chosen, parameterBase(feature.name, chosen)]
    };
  }
  const label = field.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
  return {
    ...base,
    aspect: 'size',
    label: `${feature.name}: ${data.objectKind} ${label}`,
    unit: field === 'sides' ? 'count' : '',
    names: [
      parameterBase(data.objectKind, field),
      parameterBase(feature.name, data.objectKind, field)
    ]
  };
}

/** A relation with its driving value replaced. */
function withConstraintValue(
  data: SketchConstraintData,
  value: ParamValue
): SketchConstraintData {
  switch (data.constraintKind) {
    case 'distance':
    case 'radius':
    case 'offset':
      return { ...data, value };
    case 'angle':
      return { ...data, valueDeg: value };
    case 'pattern':
      return {
        ...data,
        layout:
          data.layout.kind === 'linear'
            ? { ...data.layout, spacing: value }
            : { ...data.layout, stepDeg: value }
      };
    default:
      return data;
  }
}

function constraintValue(data: SketchConstraintData): ParamValue | undefined {
  switch (data.constraintKind) {
    case 'distance':
    case 'radius':
    case 'offset':
      return data.value;
    case 'angle':
      return data.valueDeg;
    case 'pattern':
      return data.layout.kind === 'linear'
        ? data.layout.spacing
        : data.layout.stepDeg;
    default:
      return undefined;
  }
}

function constraintCandidate(
  sketch: SketchNode,
  constraint: SketchConstraint | null,
  data: SketchConstraintData,
  expression: string
): ParameterCandidate {
  return {
    parameters: [{ key: 'value', baseName: 'dimension', expression }],
    imported: false,
    bind: (values) => ({
      kind: 'set_sketch_relation',
      sketchId: sketch.sketchId,
      constraintId: constraint?.constraintId ?? null,
      relation: withConstraintValue(data, values.get('value')!)
    })
  };
}

/** A line's length and heading, when its coordinates are plain numbers. */
function lineSpan(
  data: SketchObjectData | undefined
): { length: number; heading: 'across' | 'up' | 'slanted' } | null {
  if (data?.objectKind !== 'line' || data.projection) return null;
  const values = [data.x1, data.y1, data.x2, data.y2].map(literalNumber);
  if (values.some((value) => value === null)) return null;
  const [x1, y1, x2, y2] = values as [number, number, number, number];
  const length = Math.hypot(x2 - x1, y2 - y1);
  const slack = Math.max(length * 1e-6, 1e-9);
  if (length <= slack) return null;
  return {
    length,
    heading:
      Math.abs(y2 - y1) <= slack
        ? 'across'
        : Math.abs(x2 - x1) <= slack
          ? 'up'
          : 'slanted'
  };
}

/**
 * The sketch's own driving dimensions, plus the two sizes of a drawn
 * rectangle that has none yet. A rectangle is stored as four lines, so
 * without a dimension there is nothing to bind: the binding adds one.
 */
function sketchRelationDimensions(
  document: ProjectDocument,
  feature: FeatureNode,
  sketch: SketchNode
): MeasuredDimension[] {
  const objects = new Map(
    sketchObjects(document, sketch).map((object) => [object.id, object.data])
  );
  const constraints = sketch.constraints ?? [];
  const found: MeasuredDimension[] = [];
  const add = (
    entry: Pick<MeasuredDimension, 'aspect' | 'label' | 'names'> &
      Partial<MeasuredDimension> & {
        constraint: SketchConstraint | null;
        data: SketchConstraintData;
        expression: string;
      }
  ) => {
    const { constraint, data, expression, ...rest } = entry;
    found.push({
      value: Number(expression),
      unit: '',
      count: 1,
      recommended: true,
      faces: new Set(),
      group: null,
      rank: 1,
      members: [
        {
          candidate: constraintCandidate(sketch, constraint, data, expression),
          key: 'value'
        }
      ],
      ...rest
    });
  };
  const sideNames = (
    span: NonNullable<ReturnType<typeof lineSpan>>,
    edgeId: string
  ) => {
    const composite = sketch.composites?.find(
      (item) =>
        item.compositeKind === 'rectangle' &&
        item.edgeIds.some((id) => String(id) === edgeId)
    );
    if (!composite) return null;
    const index = composite.edgeIds.findIndex((id) => String(id) === edgeId);
    const other = lineSpan(
      objects.get(String(composite.edgeIds[(index + 1) % 4]))
    );
    if (!other) return null;
    const longer = sameValue(span.length, other.length)
      ? index % 2 === 0
      : span.length > other.length;
    return longer ? 'length' : 'width';
  };

  for (const constraint of constraints) {
    const expression = literalExpression(constraintValue(constraint.data));
    if (expression === null) continue;
    const data = constraint.data;
    const base = { constraint, data, expression };
    if (data.constraintKind === 'distance') {
      const same = data.a.objectId === data.b.objectId;
      const span = same ? lineSpan(objects.get(String(data.a.objectId))) : null;
      const side = span && sideNames(span, String(data.a.objectId));
      const centres = data.a.point === 'center' && data.b.point === 'center';
      const name =
        side ?? (centres ? 'hole_spacing' : same ? 'length' : 'distance');
      add({
        ...base,
        aspect: centres ? 'position' : 'size',
        label: `${feature.name}: ${
          side
            ? `rectangle ${side}`
            : centres
              ? 'distance between centres'
              : same
                ? 'line length'
                : 'distance dimension'
        }`,
        names: [name, parameterBase(feature.name, name)]
      });
    } else if (data.constraintKind === 'radius') {
      const object = objects.get(String(data.objectId));
      const hole =
        object?.objectKind === 'circle' &&
        circleIsHole(document, sketch, String(data.objectId));
      const measure = data.diameter ? 'diameter' : 'radius';
      const name =
        object?.objectKind === 'arc'
          ? `corner_${measure}`
          : hole
            ? `hole_${measure}`
            : measure;
      add({
        ...base,
        aspect: hole ? 'holes' : 'size',
        label: `${feature.name}: ${hole ? 'hole' : object?.objectKind === 'arc' ? 'arc' : 'circle'} ${measure}`,
        names: [name, parameterBase(feature.name, name)],
        maker: String(data.objectId),
        shared: sharesSize(sketch, String(data.objectId)),
        group: `${sketch.sketchId}|${name}`
      });
    } else if (data.constraintKind === 'angle') {
      add({
        ...base,
        aspect: 'angle',
        label: `${feature.name}: angle dimension`,
        unit: 'deg',
        names: ['angle', parameterBase(feature.name, 'angle')]
      });
    } else if (data.constraintKind === 'offset') {
      add({
        ...base,
        aspect: 'size',
        label: `${feature.name}: offset distance`,
        names: ['offset', parameterBase(feature.name, 'offset')]
      });
    } else if (data.constraintKind === 'pattern') {
      const linear = data.layout.kind === 'linear';
      add({
        ...base,
        aspect: 'pattern',
        label: `${feature.name}: pattern ${linear ? 'spacing' : 'step angle'}`,
        ...(linear ? {} : { unit: 'deg' }),
        names: [
          linear ? 'spacing' : 'step_angle',
          parameterBase(feature.name, linear ? 'spacing' : 'step_angle')
        ]
      });
    }
  }

  for (const composite of sketch.composites ?? []) {
    if (composite.compositeKind !== 'rectangle') continue;
    const members = new Set(
      [...composite.edgeIds, ...(composite.helperIds ?? [])].map(String)
    );
    let anchors = 0;
    const measured = new Set<number>();
    let entangled = false;
    for (const { data } of constraints) {
      const ids = constraintObjectIds(data).map(String);
      if (!ids.some((id) => members.has(id))) continue;
      const own = ids.every((id) => members.has(id));
      if (data.constraintKind === 'distance') {
        const side = composite.edgeIds.findIndex(
          (id) => id === data.a.objectId && id === data.b.objectId
        );
        if (side >= 0) measured.add(side % 2);
        else entangled = true;
      } else if (own && data.constraintKind !== 'lock') {
        // The rectangle's own corners and right angles leave its size free.
        if (
          ![
            'coincident',
            'horizontal',
            'vertical',
            'parallel',
            'perpendicular',
            'midpoint'
          ].includes(data.constraintKind)
        )
          entangled = true;
      } else if (['coincident', 'lock'].includes(data.constraintKind)) {
        anchors += 1;
      } else {
        entangled = true;
      }
    }
    // Held in two places, or tied to other geometry: its size may already be
    // decided, and a second dimension would contradict it on the next change.
    if (entangled || anchors > 1) continue;
    for (const side of [0, 1]) {
      if (measured.has(side)) continue;
      const edgeId = composite.edgeIds[side]!;
      const span = lineSpan(objects.get(String(edgeId)));
      if (!span) continue;
      const name = sideNames(span, String(edgeId));
      if (!name) continue;
      add({
        constraint: null,
        data: {
          constraintKind: 'distance',
          a: { objectId: edgeId, point: 'start' },
          b: { objectId: edgeId, point: 'end' },
          value: 0
        },
        expression: String(cleanMeasurement(span.length)),
        aspect: 'size',
        label: `${feature.name}: rectangle ${name} (adds a driving dimension)`,
        names: [name, parameterBase(feature.name, name)]
      });
    }
  }
  return found;
}

const AXES = ['X', 'Y', 'Z'] as const;

const AXIS_KEYS = { X: 'x', Y: 'y', Z: 'z' } as const;
/** The outer sides of a part, low end first. */
const SIDES: Record<NamedAxis, readonly [string, string]> = {
  X: ['the -X side', 'the +X side'],
  Y: ['the -Y side', 'the +Y side'],
  Z: ['the bottom', 'the top']
};

/**
 * Names a face distance inside the part by where it sits. "Between two faces"
 * alone cannot be told from another one, by a person or by a model.
 */
function innerDistance(
  box: { min: Vector3; max: Vector3 },
  axis: NamedAxis,
  overallName: string,
  value: number,
  planes: ReadonlyArray<number | undefined>
): { kind: string; label: string } {
  const low = box.min[AXIS_KEYS[axis]];
  const high = box.max[AXIS_KEYS[axis]];
  const near = (at: number) =>
    planes.some(
      (plane) =>
        plane !== undefined &&
        Math.abs(plane - at) <= Math.max(1e-4, (high - low) * 1e-4)
    );
  const side = near(low) ? SIDES[axis][0] : near(high) ? SIDES[axis][1] : null;
  if (value <= (high - low) * 0.2)
    return {
      kind: 'wall_thickness',
      label: side
        ? `Thickness along ${axis} at ${side}`
        : `Thickness along ${axis} of an inner wall`
    };
  return side
    ? {
        kind: `step_${overallName}`,
        label: `Distance along ${axis} from ${side} to a step`
      }
    : {
        kind: `section_${overallName}`,
        label: `Distance along ${axis} between two inner faces`
      };
}

function describeImportedDimension(
  document: ProjectDocument,
  candidate: ParameterCandidate,
  key: string,
  expression: string
): MeasuredDimension | null {
  const probe = candidate.bind(
    new Map(
      candidate.parameters.map((parameter) => [
        parameter.key,
        Number(parameter.expression)
      ])
    )
  );
  if (probe.kind !== 'add_direct_edit') return null;
  const edit = probe.operation;
  const bodyId = String(probe.targetBodyId);
  const body = ownEntry(document.derived.bodyRepresentations, bodyId as BodyId);
  const topology = analysedTopology(body);
  if (!body || !topology) return null;
  const value = cleanMeasurement(Number(expression));
  const faces = new Set([faceKey(bodyId, edit.faceHash)]);
  const recognized = topology.recognizedImportedFeatures?.find(
    (feature) => feature.seedFaceHash === edit.faceHash
  );
  recognized?.participatingFaceHashes.forEach((hash) =>
    faces.add(faceKey(bodyId, hash))
  );
  const region = topology.faces.find((face) => face.hash === edit.faceHash)
    ?.geometry?.blendRegionKey;
  if (region)
    topology.faces.forEach((face) => {
      if (face.geometry?.blendRegionKey === region)
        faces.add(faceKey(bodyId, face.hash));
    });
  const base = {
    value,
    unit: '',
    count: 1,
    recommended: true,
    members: [{ candidate, key }],
    faces,
    rank: 0
  };
  switch (edit.kind) {
    case 'set-face-distance': {
      faces.add(faceKey(bodyId, edit.oppositeFaceHash));
      const pair = topology.opposingPlanarFacePairs?.find(
        (item) =>
          item.faceAHash === edit.faceHash &&
          item.faceBHash === edit.oppositeFaceHash
      );
      if (!pair) return null;
      const axis = principalAxis(pair.normal);
      const extents = Object.fromEntries(
        AXES.map((name) => {
          const part = name.toLowerCase() as 'x' | 'y' | 'z';
          return [name, body.bbox.max[part] - body.bbox.min[part]];
        })
      ) as Record<NamedAxis, number>;
      const overallNames = overallSizeNames(extents);
      const overall =
        axis !== null &&
        Math.abs(extents[axis] - value) <= Math.max(1e-4, value * 1e-4);
      const normal = undirected(pair.normal);
      const plane = (hash: number) => {
        const center = topology.faces.find((face) => face.hash === hash)
          ?.geometry?.center;
        const at = center
          ? (
              center.x * normal.x +
              center.y * normal.y +
              center.z * normal.z
            ).toFixed(4)
          : `face ${hash}`;
        return `${bodyId}|${directionKey(normal)}|${at}`;
      };
      const { kind, label } =
        axis === null
          ? {
              kind: 'section_size',
              label: 'Distance between two parallel faces'
            }
          : overall
            ? {
                kind: overallNames[axis],
                label: `Overall ${overallNames[axis]} along ${axis}`
              }
            : innerDistance(
                body.bbox,
                axis,
                overallNames[axis],
                value,
                [edit.faceHash, edit.oppositeFaceHash].map(
                  (hash) =>
                    topology.faces.find((face) => face.hash === hash)?.geometry
                      ?.center?.[AXIS_KEYS[axis]]
                )
              );
      return {
        ...base,
        aspect: 'size',
        label,
        names: [kind, ...(axis ? [`${kind}_${axis.toLowerCase()}`] : [])],
        group: null,
        planes: [plane(edit.faceHash), plane(edit.oppositeFaceHash)],
        rank: overall ? 2 : 0
      };
    }
    case 'resize-through-hole': {
      const axis = {
        x: edit.sourceAxisEnd.x - edit.sourceAxisStart.x,
        y: edit.sourceAxisEnd.y - edit.sourceAxisStart.y,
        z: edit.sourceAxisEnd.z - edit.sourceAxisStart.z
      };
      return {
        ...base,
        aspect: 'holes',
        label: `Diameter of ${COUNTED} through hole`,
        names: ['hole_diameter'],
        group: `${bodyId}|through|${directionKey(axis)}`
      };
    }
    case 'resize-imported-blind-hole':
      return {
        ...base,
        aspect: 'holes',
        label: `Diameter of ${COUNTED} blind hole`,
        names: ['hole_diameter', 'blind_hole_diameter'],
        group: `${bodyId}|blind|${directionKey(edit.sourceAxisDirection)}`
      };
    case 'resize-imported-counterbore':
      return {
        ...base,
        aspect: 'holes',
        label:
          key === 'boreDiameter'
            ? `Bore diameter of ${COUNTED} counterbored hole`
            : `Counterbore diameter of ${COUNTED} counterbored hole`,
        names:
          key === 'boreDiameter'
            ? ['hole_diameter', 'counterbored_hole_diameter']
            : ['counterbore_diameter'],
        group: `${bodyId}|counterbore|${key}|${directionKey(edit.sourceAxisDirection)}`
      };
    case 'resize-imported-countersink':
      return {
        ...base,
        aspect: 'holes',
        label:
          key === 'boreDiameter'
            ? `Bore diameter of ${COUNTED} countersunk hole`
            : `Countersink diameter of ${COUNTED} countersunk hole`,
        names:
          key === 'boreDiameter'
            ? ['hole_diameter', 'countersunk_hole_diameter']
            : ['countersink_diameter'],
        group: `${bodyId}|countersink|${key}|${directionKey(edit.sourceAxisDirection)}`
      };
    case 'resize-blend':
      return {
        ...base,
        aspect: 'edges',
        label: `Radius of ${COUNTED} rounded edge`,
        names: ['fillet_radius'],
        group: `${bodyId}|blend`
      };
    default:
      return null;
  }
}

/** Joins equal members, so four equal holes are one row and one parameter. */
function grouped(
  dimensions: MeasuredDimension[]
): Array<MeasuredDimension & { parts: MeasuredDimension[] }> {
  const result: Array<MeasuredDimension & { parts: MeasuredDimension[] }> = [];
  for (const dimension of dimensions) {
    const match =
      dimension.group === null
        ? undefined
        : result.find(
            (item) =>
              item.group === dimension.group &&
              sameValue(item.value, dimension.value)
          );
    if (!match) {
      result.push({ ...dimension, parts: [dimension] });
      continue;
    }
    match.members = [...match.members, ...dimension.members];
    match.faces = new Set([...match.faces, ...dimension.faces]);
    match.count += 1;
    match.parts.push(dimension);
  }
  return result;
}

/** Where a label takes its count. Never `#`, which a feature name may hold. */
const COUNTED = '\u0001';

function finishedLabel(label: string, count: number): string {
  if (!label.includes(COUNTED))
    return count > 1
      ? `${label.replace(/^[^:]*: /, '')} of ${count} equal features`.replace(
          /^./,
          (first) => first.toUpperCase()
        )
      : label;
  const [before, noun] = label.split(` ${COUNTED} `) as [string, string];
  return count === 1
    ? `${before} the ${noun}`
    : `${before} ${plural(count, noun)}`;
}

function measuredDimensions(
  document: ProjectDocument,
  scope: PartDimensionScope
): { dimensions: MeasuredDimension[]; skippedRelational: number } {
  if (scope.analysis)
    document = {
      ...document,
      derived: { ...document.derived, editAnalysis: scope.analysis }
    };
  const selection: CadSelectionContext = {
    bodyIds: scope.bodyIds,
    featureIds: [],
    topologies: []
  };
  const { candidates, skippedRelational } = collectParameterCandidates(
    document,
    selection
  );
  const features = listFeaturesInOrder(document);
  const byId = new Map(features.map((feature) => [feature.featureId, feature]));
  const sketchFeature = new Map(
    features.flatMap((feature) =>
      feature.data.featureKind === 'sketch'
        ? [[String(feature.data.sketchId), feature] as const]
        : []
    )
  );
  const live = document.bodyOrder.filter((bodyId) => {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    return body && !body.consumed;
  });
  const bodies = (scope.bodyIds.length > 0 ? scope.bodyIds : live) as BodyId[];
  // Equal fillets of two separate parts are two decisions, not one.
  const ownerOf = new Map<string, string>();
  for (const bodyId of bodies)
    for (const featureId of featureScopeForBodies(document, [bodyId]))
      if (!ownerOf.has(featureId)) ownerOf.set(featureId, String(bodyId));

  const dimensions: MeasuredDimension[] = [];
  const push = (dimension: MeasuredDimension | null) => {
    if (dimension) dimensions.push(dimension);
  };
  for (const candidate of candidates) {
    for (const { key, expression } of candidate.parameters) {
      if (candidate.imported) {
        push(describeImportedDimension(document, candidate, key, expression));
        continue;
      }
      const operation = candidate.bind(new Map([[key, 'x']]));
      if (operation.kind === 'set_feature_dimension') {
        const feature = byId.get(operation.featureId);
        if (feature)
          push(
            describeFeatureDimension(
              feature,
              ownerOf.get(feature.featureId) ?? '',
              candidate,
              key,
              expression
            )
          );
      } else if (operation.kind === 'set_sketch_dimension') {
        const feature = sketchFeature.get(String(operation.sketchId));
        const sketch = findSketch(document, operation.sketchId);
        if (feature && sketch)
          push(
            describeSketchDimension(
              document,
              feature,
              sketch,
              candidate,
              operation.objectId,
              operation.field,
              expression
            )
          );
      }
    }
  }
  for (const feature of features) {
    const inScope =
      ownerOf.has(feature.featureId) ||
      (scope.bodyIds.length === 0 && live.length === 0);
    if (!inScope || isFeatureSuppressed(feature)) continue;
    for (const candidate of extraFeatureCandidates(feature))
      for (const { key, expression } of candidate.parameters)
        push(
          describeFeatureDimension(
            feature,
            ownerOf.get(feature.featureId) ?? '',
            candidate,
            key,
            expression
          )
        );
    if (feature.data.featureKind === 'sketch') {
      const sketch = findSketch(document, feature.data.sketchId);
      if (sketch)
        dimensions.push(...sketchRelationDimensions(document, feature, sketch));
    }
  }
  const opening = createGrowingHolderProposal(document, selection);
  const recipe = opening?.operations[0];
  if (opening && recipe?.kind === 'add_growing_holder_recipe')
    dimensions.push({
      aspect: 'opening',
      label: `Opening width between the two arms${
        recipe.heightParameter ? ' (also makes their height adjustable)' : ''
      }`,
      value: cleanMeasurement(recipe.opening.sourceOpening),
      unit: '',
      count: 1,
      names: [recipe.parameter],
      recommended: false,
      members: [],
      exclusive: opening,
      faces: new Set(),
      group: null,
      rank: 0
    });
  return {
    dimensions: dimensions.map((dimension) => ({
      ...dimension,
      unit: dimension.unit || document.units
    })),
    skippedRelational
  };
}

/**
 * Leaves out a face distance the others already decide: with A–B and B–C
 * bound, a bound A–C could only repeat or contradict them.
 */
function withoutDependentDistances<
  T extends { planes?: MeasuredDimension['planes'] }
>(dimensions: readonly T[]): { independent: T[]; dependent: T[] } {
  const parent = new Map<string, string>();
  const root = (plane: string): string => {
    const next = parent.get(plane);
    return next === undefined || next === plane ? plane : root(next);
  };
  const independent: T[] = [];
  const dependent: T[] = [];
  for (const dimension of dimensions) {
    if (dimension.planes) {
      const [first, second] = dimension.planes.map(root) as [string, string];
      if (first === second) {
        dependent.push(dimension);
        continue;
      }
      parent.set(first, second);
    }
    independent.push(dimension);
  }
  return { independent, dependent };
}

function dimensionKey(dimension: MeasuredDimension): string {
  return fingerprint(
    dimension.exclusive
      ? dimension.exclusive.operations
      : dimension.members.map(({ candidate, key }) => [
          key,
          candidate.bind(
            new Map(
              candidate.parameters.map((parameter) => [
                parameter.key,
                parameter.key === key ? '?' : Number(parameter.expression)
              ])
            )
          )
        ])
  );
}

function menuScope(
  document: ProjectDocument,
  selection: CadSelectionContext
): PartDimensionScope {
  const bodyIds = [
    ...new Set([
      ...selection.bodyIds.map(String),
      ...selection.topologies.map((topology) => String(topology.bodyId))
    ])
  ].filter((bodyId) => {
    const body = ownEntry(
      document.derived.bodyRepresentations,
      bodyId as BodyId
    );
    return body !== undefined && !body.consumed;
  });
  const analysis = document.derived.editAnalysis;
  return {
    bodyIds,
    analysis:
      analysis &&
      (bodyIds.length === 0 || bodyIds.includes(String(analysis.bodyId)))
        ? analysis
        : null
  };
}

function isRepeated(document: ProjectDocument, featureId: string): boolean {
  return listFeaturesInOrder(document).some((feature) => {
    const data = feature.data;
    if (isFeatureSuppressed(feature)) return false;
    if (data.featureKind !== 'pattern' && data.featureKind !== 'mirror')
      return false;
    const copied =
      data.featureKind === 'pattern' && data.sourceFeatureIds
        ? data.sourceFeatureIds
        : [...featureScopeForBodies(document, [data.targetBodyId])];
    return copied.some((id) => String(id) === featureId);
  });
}

/** One picked face or edge, as dimensions can be matched to it. */
interface PickedFace {
  /** Null for an edge, which no dimension is matched to. */
  face: string | null;
  diameter?: number;
  /** What made it: its feature, and what its lineage names. */
  makers: ReadonlySet<string>;
  /** A pattern or mirror copies its feature, so copies change with it. */
  repeated: boolean;
}

function pickOf(
  document: ProjectDocument,
  picked: CadSelectionContext['topologies'][number]
): PickedFace {
  if (picked.kind !== 'face' || picked.hash === undefined)
    return { face: null, makers: new Set(), repeated: false };
  const face = ownEntry(
    document.derived.bodyRepresentations,
    picked.bodyId
  )?.topology?.faces.find((item) => item.hash === picked.hash);
  // A pattern's copy names the feature it copies in its lineage.
  const makers = new Set(
    face?.reference
      ? [
          String(face.reference.producingFeatureId),
          ...face.reference.lineageName.split('.')
        ]
      : []
  );
  return {
    face: faceKey(String(picked.bodyId), Number(picked.hash)),
    ...(face?.geometry?.diameter === undefined
      ? {}
      : { diameter: face.geometry.diameter }),
    makers,
    repeated: [...makers].some((id) => isRepeated(document, id))
  };
}

/** Whether a native dimension could be how wide this round face is. */
function measuresRound(
  document: ProjectDocument,
  dimension: MeasuredDimension,
  { diameter }: PickedFace
): boolean {
  if (
    diameter === undefined ||
    dimension.faces.size > 0 ||
    !['holes', 'size'].includes(dimension.aspect) ||
    dimension.unit !== document.units
  )
    return false;
  const named = (word: string) =>
    dimension.names.some((name) => name.includes(word));
  return named('diameter')
    ? sameValue(diameter, dimension.value)
    : named('radius') && sameValue(diameter / 2, dimension.value);
}

export function createPartDimensionMenu(
  document: ProjectDocument,
  selection: CadSelectionContext
): PartDimensionMenu {
  const scope = menuScope(document, selection);
  const measured = measuredDimensions(document, scope);
  const groups = grouped(measured.dimensions);
  const picks = selection.topologies.map((picked) => pickOf(document, picked));
  const onFace = (dimension: MeasuredDimension, { face }: PickedFace) =>
    face !== null && dimension.faces.has(face);
  /** The picked face was made by exactly what this dimension sizes. */
  const traced = (dimension: MeasuredDimension, pick: PickedFace) =>
    dimension.maker !== undefined &&
    pick.makers.has(dimension.maker) &&
    // A hole has a depth too; every face of a fillet is the fillet's.
    (dimension.aspect === 'edges' || measuresRound(document, dimension, pick));
  /** Changing this one dimension changes what was picked and nothing else. */
  const isolates = (dimension: MeasuredDimension, pick: PickedFace) =>
    onFace(dimension, pick) ||
    (traced(dimension, pick) && !dimension.shared && !pick.repeated);
  /** The groups each pick belongs to. */
  const pickedGroups = picks.map((pick) => {
    const own = groups.filter(
      (group) =>
        onFace(group, pick) || group.parts.some((part) => traced(part, pick))
    );
    // Its size alone tells only when nothing says what made it: a hole that a
    // formula drives must not stand for another one of the same size.
    if (own.length > 0 || pick.makers.size > 0) return own;
    const alike = groups.filter((group) =>
      measuresRound(document, group, pick)
    );
    return alike.length === 1 ? alike : [];
  });
  const selected = new Set(pickedGroups.flat());

  const rows: Array<{
    dimension: MeasuredDimension;
    label: string;
    selected: boolean;
    alone: boolean;
  }> = groups.map((dimension) => ({
    dimension,
    label: finishedLabel(dimension.label, dimension.count),
    selected: selected.has(dimension),
    alone: false
  }));
  // One picked hole of four: usually all four are meant, sometimes only it.
  for (const group of groups)
    if (group.count > 1)
      for (const part of group.parts)
        if (picks.some((pick) => isolates(part, pick)))
          rows.push({
            dimension: { ...part, recommended: false },
            label: `${ONLY_SELECTED_LABEL}: ${finishedLabel(part.label, 1).replace(/^./, (first) => first.toLowerCase())}`,
            selected: true,
            alone: true
          });

  rows.sort(
    (left, right) =>
      Number(right.selected) - Number(left.selected) ||
      Number(left.alone) - Number(right.alone) ||
      Number(right.dimension.recommended) -
        Number(left.dimension.recommended) ||
      PART_DIMENSION_ASPECTS.indexOf(left.dimension.aspect) -
        PART_DIMENSION_ASPECTS.indexOf(right.dimension.aspect) ||
      right.dimension.rank - left.dimension.rank ||
      right.dimension.count - left.dimension.count ||
      (left.dimension.aspect === 'size' && left.dimension.faces.size > 0
        ? right.dimension.value - left.dimension.value
        : 0)
  );
  const dependent = new Set(
    withoutDependentDistances(rows.map(({ dimension }) => dimension)).dependent
  );
  const used = new Set(
    listParameters(document).map((parameter) => parameter.name)
  );
  const bodies = new Set(
    rows.flatMap(({ dimension }) =>
      [...dimension.faces].map((face) => face.slice(0, face.lastIndexOf(':')))
    )
  );
  return {
    dimensions: rows
      .slice(0, MAX_PART_DIMENSIONS)
      .map(({ dimension, label, selected }, index) => {
        const free = dimension.names.find(
          (name) => !used.has(name) && isValidParameterName(name)
        );
        const name = uniqueParameterName(
          free ?? dimension.names[0] ?? 'dimension',
          used
        );
        const body =
          bodies.size > 1 && dimension.faces.size > 0
            ? ownEntry(
                document.derived.bodyRepresentations,
                [...dimension.faces][0]!.replace(/:[^:]*$/, '') as BodyId
              )?.name
            : undefined;
        return {
          id: `d${index + 1}`,
          key: dimensionKey(dimension),
          aspect: dimension.aspect,
          label: body ? `${body}: ${label}` : label,
          value: dimension.value,
          unit: dimension.unit,
          count: dimension.count,
          name,
          recommended:
            dimension.recommended &&
            !dependent.has(dimension) &&
            dimension.members.length <= MAX_RECOMMENDED_EDITS,
          selected
        };
      }),
    scope,
    complete: rows.length <= MAX_PART_DIMENSIONS,
    skippedRelational: measured.skippedRelational,
    unmeasured: picks.filter(
      (pick, index) =>
        pick.diameter !== undefined && pickedGroups[index]!.length === 0
    ).length,
    alone: picks.map((pick) =>
      rows
        .slice(0, MAX_PART_DIMENSIONS)
        .flatMap(({ dimension }, index) =>
          dimension.count === 1 && isolates(dimension, pick)
            ? [`d${index + 1}`]
            : []
        )
    )
  };
}

export function dimensionBindingSource(
  menu: Pick<PartDimensionMenu, 'scope'>,
  dimension: PartDimension
): DimensionBindingSource {
  return {
    key: dimension.key,
    scope: menu.scope,
    label: dimension.label,
    value: dimension.value,
    unit: dimension.unit,
    count: dimension.count
  };
}

/**
 * Checks a reply's bindings against the menu it answered and completes them.
 *
 * Small models get the choice right and the bookkeeping wrong: an upper-case
 * id, a name with a space, a name already in use, the same row twice, a
 * separate `set_parameter` for the parameter the binding declares. None of
 * that is ambiguous, so it is put right here instead of costing a retry. The
 * measured source always comes from the menu, never from the reply.
 */
export function checkedDimensionBindings(
  operations: readonly CadPatchOperation[],
  catalog:
    | { dimensions?: PartDimension[]; dimensionScope?: PartDimensionScope }
    | undefined,
  parameters: ReadonlyArray<{ name: string; value: number }>
): CadPatchOperation[] {
  if (!operations.some(isBinding)) return [...operations];
  const menu = catalog?.dimensions ?? [];
  const scope = catalog?.dimensionScope;
  if (!scope || menu.length === 0)
    throw new Error(
      'This part has no measured dimension that can become a parameter.'
    );
  const find = (reference: string) => {
    const id = reference.trim().toLowerCase();
    return (
      menu.find((item) => item.id === id || item.id === `d${id}`) ??
      menu.find((item) => item.name.toLowerCase() === id)
    );
  };
  const existing = new Map(
    parameters.map((parameter) => [parameter.name, parameter.value])
  );
  const declared = new Map(
    operations.flatMap((operation) =>
      operation.kind === 'set_parameter' && !existing.has(operation.name)
        ? [[operation.name, operation.expression] as const]
        : []
    )
  );
  const taken = new Map<string, number | null>();
  const seen = new Set<string>();
  const absorbed = new Set<string>();
  const bindings = operations.filter(isBinding).flatMap((operation) => {
    const dimension = find(operation.dimension);
    if (!dimension)
      throw new Error(
        `There is no dimension "${operation.dimension}" in the list. Use only these ids: ${menu
          .map((item) => item.id)
          .join(', ')}.`
      );
    if (seen.has(dimension.id)) return [];
    seen.add(dimension.id);
    const wanted = operation.name.trim();
    const base = isValidParameterName(wanted)
      ? wanted
      : [wanted ? parameterBase(wanted) : '', dimension.name].find(
          isValidParameterName
        )!;
    let value = operation.value?.trim() || null;
    if (declared.has(base)) {
      // The binding declares its own parameter; a second one would clash.
      value ??= declared.get(base)!.trim();
      absorbed.add(base);
    }
    if (
      value !== null &&
      (value === base ||
        value === wanted ||
        (literalExpression(value) !== null &&
          sameValue(Number(value), dimension.value)))
    )
      value = null;
    const fits = (name: string) => {
      const known = existing.get(name);
      if (known !== undefined)
        return value === null && sameValue(known, dimension.value);
      const shared = taken.get(name);
      if (shared === undefined) return !declared.has(name) || name === base;
      return (
        value === null && shared !== null && sameValue(shared, dimension.value)
      );
    };
    let name = base;
    for (let suffix = 2; !fits(name); suffix += 1) name = `${base}_${suffix}`;
    taken.set(name, value === null ? dimension.value : null);
    return [
      {
        kind: 'bind_dimension' as const,
        dimension: dimension.id,
        name,
        value,
        source: dimensionBindingSource({ scope }, dimension)
      }
    ];
  });
  return [
    ...operations.filter(
      (operation) =>
        !isBinding(operation) &&
        !(operation.kind === 'set_parameter' && absorbed.has(operation.name))
    ),
    ...bindings
  ];
}

const isBinding = (
  operation: CadPatchOperation
): operation is CadBindDimensionOperation =>
  operation.kind === 'bind_dimension';

/** Rebuilds the exact edits behind every `bind_dimension` of a proposal. */
export function expandDimensionBindings(
  document: ProjectDocument,
  proposal: CadPatchProposal
): CadPatchProposal {
  const bindings = proposal.operations.filter(isBinding);
  if (bindings.length === 0) return proposal;
  const others = proposal.operations.filter(
    (operation) => !isBinding(operation)
  );
  if (
    others.some(
      (operation) =>
        operation.kind !== 'set_parameter' &&
        operation.kind !== 'rename_parameter'
    )
  )
    throw new Error(
      'Turn dimensions into parameters in their own step, separately from other edits.'
    );
  const values = new Map(
    listParameters(document).map((parameter) => [
      parameter.name,
      parameter.value
    ])
  );
  const declaredBy = new Map(
    others.flatMap((operation) =>
      operation.kind === 'set_parameter'
        ? [[operation.name, operation.expression] as const]
        : []
    )
  );
  const measuredByScope = new Map<string, MeasuredDimension[]>();
  const lookup = (scope: PartDimensionScope): MeasuredDimension[] => {
    const id = JSON.stringify(scope);
    let found = measuredByScope.get(id);
    if (!found) {
      const { dimensions } = measuredDimensions(document, scope);
      // A row may stand for one member of a group the user picked.
      found = grouped(dimensions).flatMap((group) =>
        group.count > 1 ? [group, ...group.parts] : [group]
      );
      measuredByScope.set(id, found);
    }
    return found;
  };

  const declarations: CadPatchOperation[] = [];
  const chosen: MeasuredDimension[] = [];
  const claimed = new Set<string>();
  const bound = new Map<
    string,
    { candidate: ParameterCandidate; values: Map<string, ParamValue> }
  >();
  let preserves = true;
  const sharedNames = new Map<string, number>();
  for (const binding of bindings) {
    const source = binding.source;
    const dimension = source
      ? lookup(source.scope).find((item) => dimensionKey(item) === source.key)
      : undefined;
    if (
      !source ||
      !dimension ||
      // Reviewed at one size, so never applied at another.
      !sameValue(source.value, dimension.value)
    )
      throw new Error(
        `The measured dimension "${source?.label ?? binding.dimension}" has changed or is no longer available. Ask again to measure the part as it is now.`
      );
    if (!isValidParameterName(binding.name))
      throw new Error(`"${binding.name}" is not a valid parameter name.`);
    if (dimension.exclusive) {
      if (bindings.length > 1 || others.length > 0 || binding.value !== null)
        throw new Error(
          'The opening rebuilds the whole part, so make it a parameter by itself at its current size.'
        );
      if (values.has(binding.name))
        throw new Error(`Parameter ${binding.name} already exists.`);
      const recipe = dimension.exclusive;
      const operations = recipe.operations.map((operation) =>
        operation.kind === 'add_growing_holder_recipe'
          ? { ...operation, parameter: binding.name }
          : operation
      );
      return {
        ...proposal,
        assumptions: [...proposal.assumptions, ...recipe.assumptions],
        operations,
        preserveGeometry: recipe.preserveGeometry === true
      };
    }
    chosen.push(dimension);
    const own = String(dimension.value);
    const known = values.get(binding.name);
    const shared = sharedNames.get(binding.name);
    if (declaredBy.has(binding.name)) {
      // The same reply already declares it; that value drives the dimension.
      if (Number(declaredBy.get(binding.name)) !== dimension.value)
        preserves = false;
    } else if (shared !== undefined) {
      if (binding.value !== null || !sameValue(shared, dimension.value))
        throw new Error(
          `Parameter ${binding.name} cannot drive two different sizes. Give each its own name.`
        );
    } else if (known !== undefined) {
      if (binding.value !== null || !sameValue(known, dimension.value))
        throw new Error(
          `Parameter ${binding.name} already exists with another value. Choose a different name.`
        );
    } else {
      declarations.push({
        kind: 'set_parameter',
        name: binding.name,
        expression: binding.value ?? own
      });
      if (binding.value !== null) preserves = false;
      else sharedNames.set(binding.name, dimension.value);
    }
    const stored =
      dimension.wrap === 'half' ? `${binding.name} / 2` : binding.name;
    for (const { candidate, key } of dimension.members) {
      // The unbound edit names what is written, whichever menu row led here.
      const target = fingerprint(
        candidate.bind(
          new Map(
            candidate.parameters.map((parameter) => [
              parameter.key,
              candidate.imported ? Number(parameter.expression) : '?'
            ])
          )
        )
      );
      const claim = `${target}|${key}`;
      if (claimed.has(claim))
        throw new Error(
          `"${source.label}" was chosen twice under different names. Give it one parameter.`
        );
      claimed.add(claim);
      const entry = bound.get(target) ?? {
        candidate,
        values: new Map<string, ParamValue>(
          candidate.parameters.map((parameter) => [
            parameter.key,
            Number(parameter.expression)
          ])
        )
      };
      entry.values.set(key, stored);
      bound.set(target, entry);
    }
  }
  const { dependent } = withoutDependentDistances(chosen);
  if (dependent.length > 0)
    throw new Error(
      `These face distances depend on each other: ${dependent
        .map((dimension) => dimension.label)
        .join(', ')} already follows from the others. Leave one of them out.`
    );
  // History lists one step per imported feature, so each says what it drives.
  const steps = new Map<string, number>();
  const named = (
    operation: CadPatchOperation,
    candidate: ParameterCandidate,
    bindingValues: ReadonlyMap<string, ParamValue>
  ): CadPatchOperation => {
    if (!candidate.imported || !('name' in operation)) return operation;
    const drives = [...bindingValues.values()].find(
      (value) => typeof value === 'string'
    );
    if (typeof drives !== 'string') return operation;
    const words = drives.replace(/ \/ 2$/, '').replaceAll('_', ' ');
    const label = words.charAt(0).toUpperCase() + words.slice(1);
    const step = (steps.get(label) ?? 0) + 1;
    steps.set(label, step);
    return { ...operation, name: step === 1 ? label : `${label} (${step})` };
  };
  const edits = [...bound.values()]
    .map((entry, index) => ({ ...entry, index }))
    .sort(
      (left, right) =>
        (left.candidate.bindOrder ?? 0) - (right.candidate.bindOrder ?? 0) ||
        left.index - right.index
    )
    .map(({ candidate, values: bindingValues }) =>
      named(candidate.bind(bindingValues), candidate, bindingValues)
    );
  const operations = [...others, ...declarations, ...edits];
  if (operations.length > MAX_EXPANDED_OPERATIONS)
    throw new Error(
      'That is too many dimensions for one step. Choose fewer and add the rest afterwards.'
    );
  return {
    ...proposal,
    operations,
    preserveGeometry: preserves
  };
}
