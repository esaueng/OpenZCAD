import {
  splitOtherBodyIds,
  transformStampBodyIds,
  analysedTopology,
  ownEntry,
  isFeatureManuallySuppressed,
  isFeatureRollbackSuppressed,
  isFeatureSuppressed,
  isReadOnlyRecognizedImportedFeature,
  type BodyId,
  type FaceGeometry,
  type FeatureId,
  type FeatureNode,
  type OpposingPlanarFacePair,
  type ParameterNode,
  type ParamValue,
  type ProjectDocument,
  type SketchConstraintData,
  type SketchNode,
  type SketchObjectData,
  type Vector3,
  isInPlaceTransform
} from '@openzcad/shared';
import type {
  CadPatchOperation,
  CadPatchProposal,
  CadSelectionContext
} from './index';
import {
  isSketchDimensionField,
  sketchObjectExposesDimension
} from './sketch-dimensions';

/** Parameter declarations are capped independently of grouped feature binds. */
const MAX_AUTO_PARAMETER_CANDIDATES = 30;
const NUMERIC_LITERAL =
  /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/;
const PARAMETER_NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export interface CandidateParameter {
  key: string;
  baseName: string;
  expression: string;
}

export interface ParameterCandidate {
  parameters: CandidateParameter[];
  imported: boolean;
  /** Lower values rebuild first when several new exact edits share a body. */
  bindOrder?: number;
  /**
   * The edit that writes one value per key. A key left unbound takes its own
   * literal, so one diameter of a counterbore can move while the other stays.
   */
  bind(values: ReadonlyMap<string, ParamValue>): CadPatchOperation;
}

function listFeaturesInOrder(document: ProjectDocument): FeatureNode[] {
  const features = Object.values(document.nodes).filter(
    (node): node is FeatureNode => node.kind === 'feature'
  );
  const byId = new Map(features.map((feature) => [feature.featureId, feature]));
  const ordered = document.featureOrder.flatMap((featureId) => {
    const feature = byId.get(featureId);
    if (feature) {
      byId.delete(featureId);
      return [feature];
    }
    return [];
  });
  return [...ordered, ...byId.values()];
}

export function findSketch(
  document: ProjectDocument,
  sketchId: string
): SketchNode | undefined {
  return Object.values(document.nodes).find(
    (node): node is SketchNode =>
      node.kind === 'sketch' && node.sketchId === sketchId
  );
}

function listParameters(document: ProjectDocument): ParameterNode[] {
  return Object.values(document.nodes).filter(
    (node): node is ParameterNode => node.kind === 'parameter'
  );
}

export function literalExpression(
  value: ParamValue | undefined
): string | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : null;
  }
  if (typeof value !== 'string') {
    return null;
  }
  const expression = value.trim();
  return NUMERIC_LITERAL.test(expression) && Number.isFinite(Number(expression))
    ? expression
    : null;
}

function isZeroLiteral(expression: string): boolean {
  return Math.abs(Number(expression)) <= Number.EPSILON;
}

export function parameterBase(...parts: string[]): string {
  let name = parts
    .map((part) => part.replace(/([a-z0-9])([A-Z])/g, '$1_$2'))
    .join('_')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 72);
  if (!name) {
    name = 'dimension';
  }
  if (/^[0-9]/.test(name)) {
    name = `dimension_${name}`;
  }
  return PARAMETER_NAME.test(name) ? name : `dimension_${name}`;
}

export function uniqueParameterName(base: string, used: Set<string>): string {
  let candidate = base;
  let suffix = 2;
  while (used.has(candidate) || !PARAMETER_NAME.test(candidate)) {
    candidate = `${base}_${suffix}`;
    suffix += 1;
  }
  used.add(candidate);
  return candidate;
}

function selectedBodyIds(selection: CadSelectionContext): BodyId[] {
  return [
    ...new Set([
      ...selection.bodyIds,
      ...selection.topologies.map((topology) => String(topology.bodyId))
    ])
  ] as BodyId[];
}

function sameAxisSpan(
  firstStart: { x: number; y: number; z: number },
  firstEnd: { x: number; y: number; z: number },
  secondStart: { x: number; y: number; z: number },
  secondEnd: { x: number; y: number; z: number }
): boolean {
  const distance = (
    left: { x: number; y: number; z: number },
    right: { x: number; y: number; z: number }
  ) => Math.hypot(left.x - right.x, left.y - right.y, left.z - right.z);
  const scale = Math.max(
    1,
    distance(firstStart, firstEnd),
    distance(secondStart, secondEnd)
  );
  const tolerance = scale * 1e-8;
  const close = (
    left: { x: number; y: number; z: number },
    right: { x: number; y: number; z: number }
  ) => distance(left, right) <= tolerance;
  return (
    (close(firstStart, secondStart) && close(firstEnd, secondEnd)) ||
    (close(firstStart, secondEnd) && close(firstEnd, secondStart))
  );
}

function normalizedAxis(
  start: { x: number; y: number; z: number },
  end: { x: number; y: number; z: number }
): { x: number; y: number; z: number } | null {
  const x = end.x - start.x;
  const y = end.y - start.y;
  const z = end.z - start.z;
  const magnitude = Math.hypot(x, y, z);
  return Number.isFinite(magnitude) && magnitude > 1e-12
    ? { x: x / magnitude, y: y / magnitude, z: z / magnitude }
    : null;
}

function blendCarrier(geometry: FaceGeometry): {
  surfaceClass: 'torus' | 'cylinder';
  center: { x: number; y: number; z: number };
  axis: { x: number; y: number; z: number };
} | null {
  if (
    geometry.surfaceType === 'torus' &&
    geometry.torusCenter &&
    geometry.axis
  ) {
    const origin = { x: 0, y: 0, z: 0 };
    const axis = normalizedAxis(origin, geometry.axis);
    return axis
      ? { surfaceClass: 'torus', center: geometry.torusCenter, axis }
      : null;
  }
  if (
    geometry.surfaceType === 'cylinder' &&
    geometry.axisStart &&
    geometry.axisEnd
  ) {
    const axis = normalizedAxis(geometry.axisStart, geometry.axisEnd);
    return axis
      ? {
          surfaceClass: 'cylinder',
          center: {
            x: (geometry.axisStart.x + geometry.axisEnd.x) / 2,
            y: (geometry.axisStart.y + geometry.axisEnd.y) / 2,
            z: (geometry.axisStart.z + geometry.axisEnd.z) / 2
          },
          axis
        }
      : null;
  }
  return null;
}

/**
 * The input a manually suppressed replacing feature passes through (ADR-017).
 * Keep this structural relation aligned with exact-suppression.ts: it supplies
 * a body, not the suppressed feature's dimensions or topology. Exact preflight
 * remains responsible for whether that input actually builds.
 */
function suppressedScopeSource(feature: FeatureNode): BodyId | null {
  if (
    !isFeatureManuallySuppressed(feature) ||
    isFeatureRollbackSuppressed(feature) ||
    !feature.bodyId
  ) {
    return null;
  }
  const data = feature.data;
  let source: BodyId | null;
  switch (data.featureKind) {
    case 'hole':
    case 'shell':
    case 'solid-offset':
    case 'draft':
    case 'fillet':
    case 'chamfer':
    case 'pattern':
    case 'thread':
    case 'rib':
    case 'custom-feature':
    case 'wrap':
      source = data.targetBodyId;
      break;
    case 'gear':
      // Teeth cut into a body replace it; a new gear has no source.
      source = data.targetBodyId ?? null;
      break;
    case 'extrude':
      source =
        (data.operation ?? 'new-body') === 'new-body'
          ? null
          : (data.targetBodyId ?? null);
      break;
    case 'boolean':
      source =
        data.keepOriginals === 'all' || data.keepOriginals === 'target'
          ? null
          : (data.targetBodyIds[0] ?? null);
      break;
    case 'transform':
    case 'direct-edit':
    case 'mirror':
    case 'thicken':
    case 'split':
    case 'primitive':
    case 'sketch':
    case 'revolve':
    case 'loft':
    case 'sweep':
    case 'helical-sweep':
    case 'sheet-metal':
    case 'standard-part':
    case 'imported-mesh':
    case 'imported-step':
    case 'datum-plane':
    case 'datum-axis':
    case 'datum-point':
    case 'datum-csys':
      return null;
    default:
      data satisfies never;
      return null;
  }
  return source === feature.bodyId ? null : source;
}

/** Walks the canonical history backwards from one or more result bodies. */
export function featureScopeForBodies(
  document: ProjectDocument,
  bodyIds: readonly BodyId[]
): Set<FeatureId> {
  const features = listFeaturesInOrder(document);
  const neededBodies = new Set(bodyIds);
  const neededSketches = new Set<string>();
  const included = new Set<FeatureId>();
  const producerIndices = new Map<BodyId, number>();
  features.forEach((feature, index) => {
    const produced = [feature.bodyId];
    produced.push(...splitOtherBodyIds(feature.data));
    produced.push(...transformStampBodyIds(feature.data));
    for (const bodyId of produced) {
      if (bodyId !== undefined && !producerIndices.has(bodyId))
        producerIndices.set(bodyId, index);
    }
  });

  for (let index = features.length - 1; index >= 0; index -= 1) {
    const feature = features[index]!;
    if (isFeatureSuppressed(feature)) {
      if (feature.bodyId && neededBodies.has(feature.bodyId)) {
        const source = suppressedScopeSource(feature);
        const producerIndex =
          source === null ? undefined : producerIndices.get(source);
        if (
          source !== null &&
          producerIndex !== undefined &&
          producerIndex < index
        )
          neededBodies.add(source);
      }
      // A passed-through result still reaches its input, but the paused
      // feature itself never contributes a parameter candidate.
      continue;
    }
    const data = feature.data;
    // A split owns two bodies: `feature.bodyId` is the positive half and the
    // negative half travels in the data, so either one reaches the split.
    const includedByBody =
      (feature.bodyId !== undefined && neededBodies.has(feature.bodyId)) ||
      ((isInPlaceTransform(data) || data.featureKind === 'direct-edit') &&
        neededBodies.has(data.targetBodyId)) ||
      splitOtherBodyIds(data).some((bodyId) => neededBodies.has(bodyId)) ||
      transformStampBodyIds(data).some((bodyId) => neededBodies.has(bodyId));
    const includedBySketch =
      data.featureKind === 'sketch' && neededSketches.has(data.sketchId);
    if (!includedByBody && !includedBySketch) {
      continue;
    }

    included.add(feature.featureId);
    switch (data.featureKind) {
      case 'sketch':
        break;
      case 'sheet-metal':
        // The blank's sketch and each bend line's sketch.
        neededSketches.add(data.sketchId);
        for (const bend of data.bends) neededSketches.add(bend.line.sketchId);
        break;
      case 'extrude':
        neededSketches.add(data.sketchId);
        if (data.targetBodyId) {
          neededBodies.add(data.targetBodyId);
        }
        // F01: a to-face extent reads the face's body at this position.
        if (data.toFace) {
          neededBodies.add(data.toFace.bodyId);
        }
        // F01 (v172): so does a start face, which sets where it starts.
        if (data.startPlane?.type === 'face') {
          neededBodies.add(data.startPlane.bodyId);
        }
        break;
      case 'revolve':
        neededSketches.add(data.sketchId);
        break;
      case 'loft':
        data.sections.forEach((section) =>
          neededSketches.add(section.sketchId)
        );
        break;
      case 'sweep':
        neededSketches.add(data.profile.sketchId);
        neededSketches.add(data.path.sketchId);
        if (data.guide) neededSketches.add(data.guide.sketchId);
        break;
      case 'helical-sweep':
        neededSketches.add(data.profile.sketchId);
        break;
      case 'rib':
        neededSketches.add(data.profile.sketchId);
        neededBodies.add(data.targetBodyId);
        break;
      case 'wrap':
        neededSketches.add(data.sketchId);
        neededBodies.add(data.targetBodyId);
        break;
      case 'gear':
        if (data.targetBodyId !== undefined)
          neededBodies.add(data.targetBodyId);
        break;
      case 'boolean':
        data.targetBodyIds.forEach((bodyId) => neededBodies.add(bodyId));
        break;
      case 'hole':
      case 'thread':
      case 'split':
      case 'transform':
      case 'mirror':
      case 'shell':
      case 'solid-offset':
      case 'draft':
      case 'thicken':
      case 'fillet':
      case 'chamfer':
      case 'pattern':
      case 'direct-edit':
      case 'custom-feature':
        neededBodies.add(data.targetBodyId);
        break;
      case 'primitive':
      case 'standard-part':
      case 'imported-step':
      case 'imported-mesh':
      case 'datum-plane':
      case 'datum-axis':
      case 'datum-point':
      case 'datum-csys':
        // A datum consumes no body; its own dimensions are not proposed yet.
        break;
      default:
        // A new feature kind must say which bodies and sketches it consumes:
        // falling through silently cuts the walk off at that feature, so a
        // selected body's upstream dimensions never reach the proposal.
        data satisfies never;
    }
  }
  return included;
}

function featureScope(
  document: ProjectDocument,
  selection: CadSelectionContext
): Set<FeatureId> {
  const bodies = selectedBodyIds(selection);
  if (bodies.length > 0) {
    return featureScopeForBodies(document, bodies);
  }
  if (selection.featureIds.length > 0) {
    return new Set(selection.featureIds);
  }
  return new Set(
    listFeaturesInOrder(document)
      .filter((feature) => !isFeatureSuppressed(feature))
      .map((feature) => feature.featureId)
  );
}

function featureCandidate(
  feature: FeatureNode,
  field: string,
  value: ParamValue | undefined
): ParameterCandidate | null {
  const expression = literalExpression(value);
  if (!expression) {
    return null;
  }
  return {
    parameters: [
      {
        key: field,
        baseName: parameterBase(feature.name, field.replace('.', '_')),
        expression
      }
    ],
    imported: false,
    bind: (parameterNames) => ({
      kind: 'set_feature_dimension',
      featureId: feature.featureId,
      field,
      value: parameterNames.get(field)!
    })
  };
}

/** Every sketch object a relation names, whichever slot names it. */
export function constraintObjectIds(data: SketchConstraintData): string[] {
  switch (data.constraintKind) {
    case 'coincident':
    case 'distance':
      return [data.a.objectId, data.b.objectId];
    case 'horizontal':
    case 'vertical':
    case 'radius':
    case 'lock-entity':
      return [data.objectId];
    case 'parallel':
    case 'perpendicular':
    case 'equal':
    case 'tangent':
    case 'concentric':
    case 'angle':
      return [data.a, data.b];
    case 'midpoint':
      return [data.point.objectId, data.line];
    case 'symmetric':
      return [data.a.objectId, data.b.objectId, data.axis];
    case 'point-on-object':
      return [data.point.objectId, data.objectId];
    case 'lock':
      return [data.point.objectId];
    case 'pattern':
      return [
        data.source,
        ...data.instances.map((instance) => instance.objectId),
        data.layout.kind === 'linear'
          ? data.layout.direction
          : data.layout.pivot.objectId
      ];
    case 'offset':
      return data.pairs.flatMap((pair) => [pair.source, pair.copy]);
    default:
      data satisfies never;
      return [];
  }
}

/**
 * Whether a relation may already decide an object's own field. The solver
 * writes solved numbers back into the object, so a parameter bound to such a
 * field would be fought by the relation or overwritten by the next solve.
 */
function relationGoverns(
  sketch: SketchNode,
  objectId: string,
  field: string
): boolean {
  return (sketch.constraints ?? []).some(({ data }) => {
    if (!constraintObjectIds(data).includes(objectId)) return false;
    // Placing a circle's centre says nothing about its size.
    return field === 'radius'
      ? ![
          'coincident',
          'distance',
          'concentric',
          'midpoint',
          'symmetric',
          'lock'
        ].includes(data.constraintKind)
      : true;
  });
}

function sketchCandidates(
  document: ProjectDocument,
  feature: FeatureNode
): { candidates: ParameterCandidate[]; skippedRelational: number } {
  if (feature.data.featureKind !== 'sketch') {
    return { candidates: [], skippedRelational: 0 };
  }
  const sketch = findSketch(document, feature.data.sketchId);
  if (!sketch) {
    return { candidates: [], skippedRelational: 0 };
  }
  const candidates: ParameterCandidate[] = [];
  let skippedRelational = 0;
  sketch.objectIds.forEach((objectId, index) => {
    const object = ownEntry(document.nodes, objectId);
    if (!object || object.kind !== 'sketch-object') {
      return;
    }
    const data = object.data;
    if (data.projection?.mode === 'linked') return;
    // Independent line/arc coordinate bindings can open a previously closed
    // profile. Leave them literal until the constraint model can preserve the
    // relationship instead of merely preserving today's numeric coincidence.
    if (data.objectKind === 'line' || data.objectKind === 'arc') {
      skippedRelational += Object.keys(data).filter((field) =>
        isSketchDimensionField(data.objectKind, field)
      ).length;
      return;
    }
    for (const field of Object.keys(data)) {
      if (
        !sketchObjectExposesDimension(data, field) ||
        relationGoverns(sketch, objectId, field)
      ) {
        continue;
      }
      const expression = literalExpression(
        data[field as keyof SketchObjectData] as ParamValue | undefined
      );
      if (!expression) {
        continue;
      }
      const positional = ['centerX', 'centerY', 'x', 'y', 'rotation'].includes(
        field
      );
      if (positional && isZeroLiteral(expression)) {
        continue;
      }
      candidates.push({
        parameters: [
          {
            key: field,
            baseName: parameterBase(
              feature.name,
              data.objectKind,
              String(index + 1),
              field
            ),
            expression
          }
        ],
        imported: false,
        bind: (parameterNames) => ({
          kind: 'set_sketch_dimension',
          sketchId: sketch.sketchId,
          objectId,
          field,
          value: parameterNames.get(field)!
        })
      });
    }
  });
  return { candidates, skippedRelational };
}

function nativeCandidates(
  document: ProjectDocument,
  scope: Set<FeatureId>
): { candidates: ParameterCandidate[]; skippedRelational: number } {
  const candidates: ParameterCandidate[] = [];
  let skippedRelational = 0;
  const add = (candidate: ParameterCandidate | null) => {
    if (candidate) {
      candidates.push(candidate);
    }
  };

  for (const feature of listFeaturesInOrder(document)) {
    if (!scope.has(feature.featureId) || isFeatureSuppressed(feature)) {
      continue;
    }
    const data = feature.data;
    switch (data.featureKind) {
      case 'primitive':
        Object.entries(data.dimensions).forEach(([field, value]) =>
          add(featureCandidate(feature, field, value))
        );
        break;
      case 'sketch': {
        const sketch = sketchCandidates(document, feature);
        candidates.push(...sketch.candidates);
        skippedRelational += sketch.skippedRelational;
        break;
      }
      case 'extrude':
        add(featureCandidate(feature, 'distance', data.distance));
        break;
      case 'revolve':
        add(featureCandidate(feature, 'angleDeg', data.angleDeg));
        break;
      case 'transform':
        (['translation', 'rotationDeg'] as const).forEach((group) =>
          (['x', 'y', 'z'] as const).forEach((axis) => {
            const value = data.transform[group][axis];
            const expression = literalExpression(value);
            if (expression && !isZeroLiteral(expression)) {
              add(featureCandidate(feature, `${group}.${axis}`, value));
            }
          })
        );
        break;
      case 'shell':
        add(featureCandidate(feature, 'thickness', data.thickness));
        break;
      case 'solid-offset':
        add(featureCandidate(feature, 'distance', data.distance));
        break;
      case 'helical-sweep':
      case 'draft':
      case 'thicken':
      case 'loft':
      case 'sweep':
        // Manual commands and exact preflight ship first. These feature
        // dimensions are intentionally not proposed until CadPatch can apply
        // each one through the same validated update path.
        break;
      case 'fillet':
        add(featureCandidate(feature, 'radius', data.radius));
        break;
      case 'chamfer':
        add(featureCandidate(feature, 'distance', data.distance));
        break;
      case 'pattern':
        add(featureCandidate(feature, 'count', data.count));
        add(featureCandidate(feature, 'spacing', data.spacing));
        add(featureCandidate(feature, 'angleDeg', data.angleDeg));
        break;
      case 'direct-edit':
        if (data.operation.kind === 'resize-through-hole') {
          add(featureCandidate(feature, 'diameter', data.operation.diameter));
        } else if (data.operation.kind === 'set-face-distance') {
          add(featureCandidate(feature, 'distance', data.operation.distance));
        } else if (data.operation.kind === 'resize-imported-blind-hole') {
          // The kernel refuses a changed depth here, and a changed counterbore
          // depth or countersink angle below: those stay measured only.
          add(featureCandidate(feature, 'diameter', data.operation.diameter));
        } else if (data.operation.kind === 'resize-imported-counterbore') {
          add(
            featureCandidate(
              feature,
              'boreDiameter',
              data.operation.boreDiameter
            )
          );
          add(
            featureCandidate(
              feature,
              'counterboreDiameter',
              data.operation.counterboreDiameter
            )
          );
        } else if (data.operation.kind === 'resize-imported-countersink') {
          add(
            featureCandidate(
              feature,
              'boreDiameter',
              data.operation.boreDiameter
            )
          );
          add(
            featureCandidate(
              feature,
              'sinkDiameter',
              data.operation.sinkDiameter
            )
          );
        } else if (data.operation.kind === 'resize-cylindrical-face') {
          add(featureCandidate(feature, 'radius', data.operation.radius));
        } else if (data.operation.kind === 'resize-blend') {
          add(featureCandidate(feature, 'newRadius', data.operation.newRadius));
        } else if (
          data.operation.kind === 'offset-face' ||
          data.operation.kind === 'offset-faces'
        ) {
          add(featureCandidate(feature, 'offset', data.operation.offset));
        }
        break;
      case 'hole':
      case 'split':
      case 'sheet-metal':
      case 'gear':
      case 'thread':
      case 'standard-part':
      case 'rib':
      case 'custom-feature':
      case 'wrap':
        // In scope so the walk reaches the bodies they consume, but their
        // own dimensions are not proposed yet, like the group above.
        break;
      case 'boolean':
      case 'mirror':
      case 'imported-step':
      case 'imported-mesh':
      case 'datum-plane':
      case 'datum-axis':
      case 'datum-point':
      case 'datum-csys':
        break;
      default:
        data satisfies never;
    }
  }
  return { candidates, skippedRelational };
}

function importedThroughHoleCandidates(
  document: ProjectDocument,
  selection: CadSelectionContext
): ParameterCandidate[] {
  const selected = selectedBodyIds(selection);
  const targetBodyIds =
    selected.length > 0
      ? selected
      : document.derived.exportableBodyIds.filter(
          (bodyId) =>
            !ownEntry(document.derived.bodyRepresentations, bodyId)?.consumed
        );
  const features = listFeaturesInOrder(document);
  const candidates: ParameterCandidate[] = [];

  for (const bodyId of targetBodyIds) {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    // W01 S3: a body shown before its analysis has no recognized features
    // to offer yet; the exact body brings them.
    if (!body?.topology || body.consumed || body.analysis === 'pending') {
      continue;
    }
    const scope = featureScopeForBodies(document, [bodyId]);
    const imported = features.some(
      (feature) =>
        scope.has(feature.featureId) &&
        feature.data.featureKind === 'imported-step'
    );
    const existingHoleEdits = features.flatMap((feature) => {
      const data = feature.data;
      return scope.has(feature.featureId) &&
        data.featureKind === 'direct-edit' &&
        data.targetBodyId === bodyId &&
        (data.operation.kind === 'resize-through-hole' ||
          data.operation.kind === 'resize-imported-blind-hole' ||
          data.operation.kind === 'resize-imported-counterbore' ||
          data.operation.kind === 'resize-imported-countersink')
        ? [data.operation]
        : [];
    });
    if (!imported) {
      continue;
    }

    const sameImportedHole = (
      openingPoint: { x: number; y: number; z: number },
      axisDirection: { x: number; y: number; z: number }
    ): boolean =>
      existingHoleEdits.some((edit) => {
        if (edit.kind === 'resize-through-hole') {
          return false;
        }
        const scale = Math.max(
          1,
          Math.hypot(openingPoint.x, openingPoint.y, openingPoint.z)
        );
        const pointTolerance = scale * 1e-8;
        const pointDistance = Math.hypot(
          openingPoint.x - edit.sourceOpeningPoint.x,
          openingPoint.y - edit.sourceOpeningPoint.y,
          openingPoint.z - edit.sourceOpeningPoint.z
        );
        const alignment = Math.abs(
          axisDirection.x * edit.sourceAxisDirection.x +
            axisDirection.y * edit.sourceAxisDirection.y +
            axisDirection.z * edit.sourceAxisDirection.z
        );
        return pointDistance <= pointTolerance && alignment >= 1 - 1e-8;
      });
    const recognizedFeatures = body.topology.recognizedImportedFeatures ?? [];
    const claimedFaceHashes = new Set(
      recognizedFeatures
        .filter((recognized) =>
          ['blind-cylindrical-hole', 'counterbore', 'countersink'].includes(
            recognized.kind
          )
        )
        .flatMap((recognized) => recognized.participatingFaceHashes)
    );
    let holeIndex = 0;
    for (const recognized of recognizedFeatures) {
      if (
        recognized.kind !== 'blind-cylindrical-hole' &&
        recognized.kind !== 'counterbore' &&
        recognized.kind !== 'countersink'
      ) {
        continue;
      }
      holeIndex += 1;
      const recognizedIndex = holeIndex;
      const reference = recognized.seedFaceReference;
      if (
        !reference ||
        reference.currentHash !== recognized.seedFaceHash ||
        sameImportedHole(recognized.openingPoint, recognized.axisDirection)
      ) {
        continue;
      }
      const nameBase = [body.name, 'hole', String(recognizedIndex)];
      if (recognized.kind === 'blind-cylindrical-hole') {
        candidates.push({
          parameters: [
            {
              key: 'diameter',
              baseName: parameterBase(...nameBase, 'diameter'),
              expression: String(recognized.diameter)
            }
          ],
          imported: true,
          bind: (parameterNames) => ({
            kind: 'add_direct_edit',
            name: `Parameterize ${body.name} hole ${recognizedIndex}`,
            targetBodyId: bodyId,
            operation: {
              kind: 'resize-imported-blind-hole',
              faceHash: recognized.seedFaceHash,
              faceReference: reference,
              sourceOpeningPoint: recognized.openingPoint,
              sourceAxisDirection: recognized.axisDirection,
              sourceDiameter: recognized.diameter,
              sourceDepth: recognized.depth,
              diameter: parameterNames.get('diameter')!,
              depth: recognized.depth,
              parameterBinding: true
            }
          })
        });
      } else if (recognized.kind === 'counterbore') {
        // The kernel can measure these but cannot yet resize their chamfered
        // entry. Do not create controls that only succeed at the initial value.
        if (recognized.entryChamfered) continue;
        candidates.push({
          parameters: [
            {
              key: 'boreDiameter',
              baseName: parameterBase(...nameBase, 'bore', 'diameter'),
              expression: String(recognized.boreDiameter)
            },
            {
              key: 'counterboreDiameter',
              baseName: parameterBase(...nameBase, 'counterbore', 'diameter'),
              expression: String(recognized.counterboreDiameter)
            }
          ],
          imported: true,
          bind: (parameterNames) => ({
            kind: 'add_direct_edit',
            name: `Parameterize ${body.name} hole ${recognizedIndex}`,
            targetBodyId: bodyId,
            operation: {
              kind: 'resize-imported-counterbore',
              faceHash: recognized.seedFaceHash,
              faceReference: reference,
              sourceOpeningPoint: recognized.openingPoint,
              sourceAxisDirection: recognized.axisDirection,
              sourceBoreDiameter: recognized.boreDiameter,
              sourceCounterboreDiameter: recognized.counterboreDiameter,
              sourceCounterboreDepth: recognized.counterboreDepth,
              sourceTotalDepth: recognized.totalDepth,
              sourceEntryChamfered: recognized.entryChamfered,
              boreDiameter: parameterNames.get('boreDiameter')!,
              counterboreDiameter: parameterNames.get('counterboreDiameter')!,
              counterboreDepth: recognized.counterboreDepth,
              parameterBinding: true
            }
          })
        });
      } else {
        candidates.push({
          parameters: [
            {
              key: 'boreDiameter',
              baseName: parameterBase(...nameBase, 'bore', 'diameter'),
              expression: String(recognized.boreDiameter)
            },
            {
              key: 'sinkDiameter',
              baseName: parameterBase(...nameBase, 'sink', 'diameter'),
              expression: String(recognized.sinkDiameter)
            }
          ],
          imported: true,
          bind: (parameterNames) => ({
            kind: 'add_direct_edit',
            name: `Parameterize ${body.name} hole ${recognizedIndex}`,
            targetBodyId: bodyId,
            operation: {
              kind: 'resize-imported-countersink',
              faceHash: recognized.seedFaceHash,
              faceReference: reference,
              sourceOpeningPoint: recognized.openingPoint,
              sourceAxisDirection: recognized.axisDirection,
              sourceBoreDiameter: recognized.boreDiameter,
              sourceSinkDiameter: recognized.sinkDiameter,
              sourceAngleRadians: recognized.angleRadians,
              sourceCountersinkDepth: recognized.countersinkDepth,
              sourceTotalDepth: recognized.totalDepth,
              boreDiameter: parameterNames.get('boreDiameter')!,
              sinkDiameter: parameterNames.get('sinkDiameter')!,
              angleRadians: recognized.angleRadians,
              parameterBinding: true
            }
          })
        });
      }
    }

    for (const face of body.topology.faces) {
      const geometry = face.geometry;
      const reference = face.reference;
      const diameter = geometry?.diameter;
      const axisStart = geometry?.axisStart;
      const axisEnd = geometry?.axisEnd;
      if (
        geometry?.featureType !== 'through-hole' ||
        diameter === undefined ||
        !axisStart ||
        !axisEnd ||
        !reference ||
        reference.currentHash !== face.hash ||
        claimedFaceHashes.has(face.hash)
      ) {
        continue;
      }
      if (
        existingHoleEdits.some(
          (edit) =>
            edit.kind === 'resize-through-hole' &&
            sameAxisSpan(
              axisStart,
              axisEnd,
              edit.sourceAxisStart,
              edit.sourceAxisEnd
            )
        )
      ) {
        continue;
      }
      holeIndex += 1;
      const recognizedIndex = holeIndex;
      candidates.push({
        parameters: [
          {
            key: 'diameter',
            baseName: parameterBase(
              body.name,
              'hole',
              String(recognizedIndex),
              'diameter'
            ),
            expression: String(diameter)
          }
        ],
        imported: true,
        bind: (parameterNames) => ({
          kind: 'add_direct_edit',
          name: `Parameterize ${body.name} hole ${recognizedIndex}`,
          targetBodyId: bodyId,
          operation: {
            kind: 'resize-through-hole',
            faceHash: face.hash,
            faceReference: reference,
            sourceDiameter: diameter,
            sourceAxisStart: axisStart,
            sourceAxisEnd: axisEnd,
            diameter: parameterNames.get('diameter')!,
            parameterBinding: true
          }
        })
      });
    }
  }
  return candidates;
}

function importedBlendCandidates(
  document: ProjectDocument,
  selection: CadSelectionContext
): ParameterCandidate[] {
  const selected = selectedBodyIds(selection);
  const targetBodyIds =
    selected.length > 0
      ? selected
      : document.derived.exportableBodyIds.filter(
          (bodyId) =>
            !ownEntry(document.derived.bodyRepresentations, bodyId)?.consumed
        );
  const features = listFeaturesInOrder(document);
  const candidates: ParameterCandidate[] = [];

  for (const bodyId of targetBodyIds) {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    // W01 S3: a body shown before its analysis has no recognized features
    // to offer yet; the exact body brings them.
    if (!body?.topology || body.consumed || body.analysis === 'pending') {
      continue;
    }
    const scope = featureScopeForBodies(document, [bodyId]);
    const imported = features.some(
      (feature) =>
        scope.has(feature.featureId) &&
        feature.data.featureKind === 'imported-step'
    );
    if (!imported) {
      continue;
    }
    const existingBlendEdits = features.flatMap((feature) => {
      const data = feature.data;
      return scope.has(feature.featureId) &&
        data.featureKind === 'direct-edit' &&
        data.targetBodyId === bodyId &&
        data.operation.kind === 'resize-blend'
        ? [data.operation]
        : [];
    });
    const regions = new Map<
      string,
      Array<(typeof body.topology.faces)[number]>
    >();
    for (const face of body.topology.faces) {
      const geometry = face.geometry;
      if (
        geometry?.featureType !== 'blend' ||
        geometry.editableDimension !== 'blendRadius' ||
        !geometry.blendRegionKey ||
        geometry.blendRegionFaceCount === undefined ||
        geometry.blendRegionFaceCount <= 0 ||
        geometry.blendRadius === undefined ||
        !Number.isFinite(geometry.blendRadius) ||
        geometry.blendRadius <= 0 ||
        !face.reference ||
        face.reference.currentHash !== face.hash
      ) {
        continue;
      }
      const group = regions.get(geometry.blendRegionKey) ?? [];
      group.push(face);
      regions.set(geometry.blendRegionKey, group);
    }

    let regionIndex = 0;
    for (const faces of regions.values()) {
      faces.sort((left, right) => left.hash - right.hash);
      const radius = faces[0]?.geometry?.blendRadius;
      const faceCount = faces[0]?.geometry?.blendRegionFaceCount;
      if (
        radius === undefined ||
        faceCount === undefined ||
        faces.length > faceCount ||
        faces.some(
          (face) =>
            face.geometry?.blendRegionFaceCount !== faceCount ||
            face.geometry?.blendRadius === undefined ||
            Math.abs(face.geometry.blendRadius - radius) >
              Math.max(radius * 1e-5, 1e-9)
        )
      ) {
        continue;
      }
      const seed = faces.find((face) =>
        face.geometry ? blendCarrier(face.geometry) !== null : false
      );
      const carrier = seed?.geometry ? blendCarrier(seed.geometry) : null;
      if (!seed?.reference || !carrier) {
        continue;
      }
      const alreadyParameterized = existingBlendEdits.some((edit) => {
        if (edit.surfaceClass !== carrier.surfaceClass) {
          return false;
        }
        const recordedAxis = normalizedAxis(
          { x: 0, y: 0, z: 0 },
          edit.recordedAxis
        );
        if (!recordedAxis) {
          return false;
        }
        const tolerance = Math.max(edit.recordedRadius * 1e-5, 1e-6);
        const centerDistance = Math.hypot(
          carrier.center.x - edit.recordedCenter.x,
          carrier.center.y - edit.recordedCenter.y,
          carrier.center.z - edit.recordedCenter.z
        );
        const axisAlignment = Math.abs(
          carrier.axis.x * recordedAxis.x +
            carrier.axis.y * recordedAxis.y +
            carrier.axis.z * recordedAxis.z
        );
        return centerDistance <= tolerance && axisAlignment >= 1 - 1e-6;
      });
      if (alreadyParameterized) {
        continue;
      }
      const reference = seed.reference;
      regionIndex += 1;
      const recognizedIndex = regionIndex;
      candidates.push({
        parameters: [
          {
            key: 'radius',
            baseName: parameterBase(
              body.name,
              'fillet',
              String(recognizedIndex),
              'radius'
            ),
            expression: String(radius)
          }
        ],
        imported: true,
        bind: (parameterNames) => ({
          kind: 'add_direct_edit',
          name: `Parameterize ${body.name} fillet ${recognizedIndex}`,
          targetBodyId: bodyId,
          operation: {
            kind: 'resize-blend',
            faceHash: seed.hash,
            faceReference: reference,
            surfaceClass: carrier.surfaceClass,
            recordedRadius: radius,
            recordedCenter: carrier.center,
            recordedAxis: carrier.axis,
            newRadius: parameterNames.get('radius')!,
            parameterBinding: true
          }
        })
      });
    }
  }
  return candidates;
}

function dimensionBaseName(normal: Vector3, rank: number): string {
  const axes = [
    ['x', Math.abs(normal.x)],
    ['y', Math.abs(normal.y)],
    ['z', Math.abs(normal.z)]
  ] as const;
  const [axis, alignment] = axes.reduce((best, candidate) =>
    candidate[1] > best[1] ? candidate : best
  );
  if (alignment < 1 - 1e-6) {
    return `thickness_${rank}`;
  }
  return axis === 'x' ? 'width_x' : axis === 'y' ? 'depth_y' : 'height_z';
}

function faceDistancePairKey(first: number, second: number): string {
  return [first, second].sort((left, right) => left - right).join(':');
}

function importedFaceDistanceCandidates(
  document: ProjectDocument,
  selection: CadSelectionContext
): ParameterCandidate[] {
  const selected = selectedBodyIds(selection);
  const targetBodyIds =
    selected.length > 0
      ? selected
      : document.derived.exportableBodyIds.filter(
          (bodyId) =>
            !ownEntry(document.derived.bodyRepresentations, bodyId)?.consumed
        );
  const features = listFeaturesInOrder(document);
  const candidates: ParameterCandidate[] = [];

  for (const bodyId of targetBodyIds) {
    const body = ownEntry(document.derived.bodyRepresentations, bodyId);
    // W01 S3: planar distance proofs arrive with the body's exact analysis.
    const topology = analysedTopology(body);
    if (!body || !topology || body.consumed) {
      continue;
    }
    const scope = featureScopeForBodies(document, [bodyId]);
    if (
      !features.some(
        (feature) =>
          scope.has(feature.featureId) &&
          feature.data.featureKind === 'imported-step'
      )
    ) {
      continue;
    }
    const existingPairs = new Set(
      features.flatMap((feature) => {
        const data = feature.data;
        return scope.has(feature.featureId) &&
          data.featureKind === 'direct-edit' &&
          data.targetBodyId === bodyId &&
          data.operation.kind === 'set-face-distance'
          ? [
              faceDistancePairKey(
                data.operation.faceHash,
                data.operation.oppositeFaceHash
              )
            ]
          : [];
      })
    );
    // Only a proof that backs a coordinated edit claims its faces. Pocket,
    // boss and taper proofs — exact or kernel-recognized — publish knowledge
    // with no replay behind them, so a pocket published for reading must not
    // withdraw the planar-distance proof that measures its depth.
    const claimedFaceHashes = new Set(
      (topology.recognizedImportedFeatures ?? [])
        .filter(
          (feature) =>
            !isReadOnlyRecognizedImportedFeature(feature) &&
            (feature.kind === 'blind-cylindrical-hole' ||
              feature.kind === 'counterbore' ||
              feature.kind === 'countersink')
        )
        .flatMap((feature) => feature.participatingFaceHashes)
    );
    const ranked = [...(topology.opposingPlanarFacePairs ?? [])]
      .filter((pair) => {
        const key = faceDistancePairKey(pair.faceAHash, pair.faceBHash);
        return (
          pair.faceAReference.currentHash === pair.faceAHash &&
          pair.faceBReference.currentHash === pair.faceBHash &&
          Number.isFinite(pair.provenChangedDistance) &&
          Math.abs(pair.provenChangedDistance - pair.distance) >
            Math.max(pair.distance * 1e-6, 1e-9) &&
          !claimedFaceHashes.has(pair.faceAHash) &&
          !claimedFaceHashes.has(pair.faceBHash) &&
          !existingPairs.has(key)
        );
      })
      .sort((left, right) => {
        const score = (pair: OpposingPlanarFacePair) =>
          pair.overlapArea * Math.max(pair.faceAreaA, pair.faceAreaB);
        return (
          score(right) - score(left) ||
          right.distance - left.distance ||
          left.faceAHash - right.faceAHash ||
          left.faceBHash - right.faceBHash
        );
      });

    ranked.forEach((pair, index) => {
      const rank = index + 1;
      candidates.push({
        parameters: [
          {
            key: 'distance',
            baseName: dimensionBaseName(pair.normal, rank),
            expression: String(pair.distance)
          }
        ],
        imported: true,
        bindOrder: -1,
        bind: (parameterNames) => ({
          kind: 'add_direct_edit',
          // The bound name, not the base: a second `depth_y` binds
          // `depth_y_2`, and History should say so.
          name: `Parameterize ${body.name} ${parameterNames.get('distance')!}`,
          targetBodyId: bodyId,
          operation: {
            kind: 'set-face-distance',
            faceHash: pair.faceAHash,
            faceReference: pair.faceAReference,
            oppositeFaceHash: pair.faceBHash,
            oppositeFaceReference: pair.faceBReference,
            sourceDistance: pair.distance,
            moveMode: pair.moveMode,
            distance: parameterNames.get('distance')!,
            parameterBinding: true
          }
        })
      });
    });
  }
  return candidates;
}

/** Every literal dimension of the bodies, features or sketches in scope. */
export function collectParameterCandidates(
  document: ProjectDocument,
  selection: CadSelectionContext
): { candidates: ParameterCandidate[]; skippedRelational: number } {
  const native = nativeCandidates(document, featureScope(document, selection));
  return {
    candidates: [
      ...native.candidates,
      ...importedFaceDistanceCandidates(document, selection),
      ...importedThroughHoleCandidates(document, selection),
      ...importedBlendCandidates(document, selection)
    ],
    skippedRelational: native.skippedRelational
  };
}

/**
 * Creates a provider-free assistant proposal from exact document state.
 * Language-model output never supplies topology here: names and bindings are
 * deterministic, and normal assistant preview/Apply still exact-preflights the
 * result as one undoable transaction.
 */
export function createAutoParameterizeProposal(
  document: ProjectDocument,
  selection: CadSelectionContext
): CadPatchProposal | null {
  const native = collectParameterCandidates(document, selection);
  const allCandidates = native.candidates.filter((candidate) => {
    const faces = selection.topologies.filter((item) => item.kind === 'face');
    if (!candidate.imported || faces.length === 0) return true;
    const operation = candidate.bind(
      new Map(
        candidate.parameters.map((parameter) => [parameter.key, parameter.key])
      )
    );
    if (operation.kind !== 'add_direct_edit') return true;
    return faces.some(
      (face) =>
        face.bodyId === operation.targetBodyId &&
        (face.hash === operation.operation.faceHash ||
          (operation.operation.kind === 'set-face-distance' &&
            face.hash === operation.operation.oppositeFaceHash))
    );
  });
  if (allCandidates.length === 0) {
    return null;
  }

  const selected: ParameterCandidate[] = [];
  let selectedParameterCount = 0;
  for (const candidate of allCandidates) {
    if (
      selectedParameterCount + candidate.parameters.length >
      MAX_AUTO_PARAMETER_CANDIDATES
    ) {
      break;
    }
    selected.push(candidate);
    selectedParameterCount += candidate.parameters.length;
  }
  const usedNames = new Set(
    listParameters(document).map((parameter) => parameter.name)
  );
  const named = selected.map((candidate) => ({
    candidate,
    names: new Map(
      candidate.parameters.map((parameter) => [
        parameter.key,
        uniqueParameterName(parameter.baseName, usedNames)
      ])
    )
  }));
  const importedGroups = named.filter(({ candidate }) => candidate.imported);
  const importedCount = importedGroups.reduce(
    (count, { candidate }) => count + candidate.parameters.length,
    0
  );
  const assumptions = [
    'Every literal remains an independent parameter; equal numbers were not coupled without design-intent evidence.',
    'Exact preview must preserve the current body geometry before this proposal can be applied.'
  ];
  if (native.skippedRelational > 0) {
    assumptions.push(
      'Line and arc coordinates remain literal because independent bindings could open a closed profile without a constraint solver.'
    );
  }
  const allParameterCount = allCandidates.reduce(
    (count, candidate) => count + candidate.parameters.length,
    0
  );
  if (allParameterCount > selectedParameterCount) {
    assumptions.push(
      `${allParameterCount - selectedParameterCount} additional literal dimensions remain; run Auto-parameterize again after applying this bounded batch.`
    );
  }
  if (importedCount > 0) {
    assumptions.push(
      `${importedCount} imported dimension${importedCount === 1 ? '' : 's'} across ${importedGroups.length} kernel-proven feature${importedGroups.length === 1 ? '' : 's'} use grouped exact topology; unsupported imported features remain unchanged.`
    );
  }

  return {
    proposalId: `auto_parameterize_v2_${document.version}`,
    summary: `${selectedParameterCount} editable parameter${selectedParameterCount === 1 ? '' : 's'} will replace literal driving values without changing the current exact geometry.`,
    assumptions,
    operations: [
      ...named.flatMap(({ candidate, names }) =>
        candidate.parameters.map((parameter) => ({
          kind: 'set_parameter' as const,
          name: names.get(parameter.key)!,
          expression: parameter.expression
        }))
      ),
      ...named
        .map(({ candidate, names }, index) => ({ candidate, names, index }))
        .sort(
          (left, right) =>
            (left.candidate.bindOrder ?? 0) -
              (right.candidate.bindOrder ?? 0) || left.index - right.index
        )
        .map(({ candidate, names }) => candidate.bind(names))
    ],
    preserveGeometry: true
  };
}
