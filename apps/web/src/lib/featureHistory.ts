import { findSketch, listFeaturesInOrder } from '@openzcad/document-core';
import {
  splitOtherBodyIds,
  transformStampBodyIds,
  datumAxisPlaneSources,
  datumAxisPointSources,
  datumPlaneSources,
  datumCsysPlaneSources,
  datumCsysPointSources,
  datumPointDefinitionPlaneSources,
  datumPointDefinitionPointSources,
  datumPointSources,
  featureDatumAxisRefs,
  featureDatumCsysRefs,
  featureDatumPointRefs,
  featureDatumPlaneRefs,
  isDatumPlaneRef,
  isInPlaceTransform
} from '@openzcad/shared';
import type {
  BodyId,
  DatumPlaneSource,
  FeatureId,
  FeatureNode,
  ProjectDocument,
  SketchId,
  SketchPlaneRef
} from '@openzcad/shared';

/** All result bodies, including in-place edits and the second half of a split. */
export function featureResultBodyIds(feature: FeatureNode): BodyId[] {
  const data = feature.data;
  const primary =
    feature.bodyId ??
    (data.featureKind === 'transform' || data.featureKind === 'direct-edit'
      ? data.targetBodyId
      : undefined);
  return [
    ...new Set([
      ...(primary ? [primary] : []),
      ...splitOtherBodyIds(data),
      ...transformStampBodyIds(data)
    ])
  ];
}

/** Stored geometric dependencies, including suppressed features and in-place edits. */
export function featureHistory(document: ProjectDocument) {
  const features = listFeaturesInOrder(document);
  const parents = new Map<FeatureId, Set<FeatureId>>();
  const missing = new Map<FeatureId, Set<'body' | 'sketch' | 'datum'>>();
  const bodyOwners = new Map<BodyId, FeatureId>();
  const sketchOwners = new Map<SketchId, FeatureId>();
  const datumOwners = new Set<FeatureId>();
  const built = new Set<FeatureId>();
  for (const feature of features) {
    const inputs = new Set<FeatureId>();
    const missingInputs = new Set<'body' | 'sketch' | 'datum'>();
    const body = (id: BodyId | undefined) => {
      const owner = id && bodyOwners.get(id);
      if (owner) inputs.add(owner);
      else if (id) missingInputs.add('body');
    };
    const sketch = (id: SketchId) => {
      const owner = sketchOwners.get(id);
      if (owner) inputs.add(owner);
      else missingInputs.add('sketch');
    };
    // A datum is a feature: depending on one is depending on its feature.
    const datum = (id: FeatureId) => {
      if (datumOwners.has(id)) inputs.add(id);
      else missingInputs.add('datum');
    };
    const planeSource = (source: DatumPlaneSource | SketchPlaneRef) => {
      if (source.type === 'datum' || source.type === 'datum-csys')
        datum(source.datumFeatureId);
      else if (source.type === 'face') body(source.bodyId);
    };
    // R01 (schema v99): datum points and coordinate systems read by
    // reference, whatever feature holds them.
    for (const id of [
      ...featureDatumPointRefs(feature.data),
      ...featureDatumCsysRefs(feature.data),
      // M10 (schema v168): the datum planes a Move aligns by.
      ...featureDatumPlaneRefs(feature.data)
    ])
      datum(id);
    const data = feature.data;
    switch (data.featureKind) {
      case 'sketch': {
        const plane = findSketch(document, data.sketchId)?.planeRef;
        if (plane) planeSource(plane);
        sketchOwners.set(data.sketchId, feature.featureId);
        break;
      }
      case 'datum-plane':
        datumPlaneSources(data.definition).forEach(planeSource);
        for (const point of datumPointSources(data.definition))
          if (point.type === 'edge-vertex') body(point.bodyId);
        datumOwners.add(feature.featureId);
        break;
      case 'datum-axis':
        datumAxisPlaneSources(data.definition).forEach(planeSource);
        for (const point of datumAxisPointSources(data.definition))
          if (point.type === 'edge-vertex') body(point.bodyId);
        if (
          data.definition.kind === 'edge' ||
          data.definition.kind === 'cylinder'
        )
          body(data.definition.source.bodyId);
        datumOwners.add(feature.featureId);
        break;
      case 'datum-point':
        datumPointDefinitionPlaneSources(data.definition).forEach(planeSource);
        for (const point of datumPointDefinitionPointSources(data.definition))
          if (point.type === 'edge-vertex') body(point.bodyId);
        if (
          data.definition.kind === 'edge-midpoint' ||
          data.definition.kind === 'arc-center'
        )
          body(data.definition.source.bodyId);
        if (data.definition.kind === 'axis-plane')
          datum(data.definition.axis.datumFeatureId);
        datumOwners.add(feature.featureId);
        break;
      case 'datum-csys':
        datumCsysPlaneSources(data.definition).forEach(planeSource);
        for (const point of datumCsysPointSources(data.definition))
          if (point.type === 'edge-vertex') body(point.bodyId);
        datumOwners.add(feature.featureId);
        break;
      case 'sheet-metal':
        sketch(data.sketchId);
        for (const bend of data.bends) sketch(bend.line.sketchId);
        break;
      case 'extrude':
        sketch(data.sketchId);
        body(data.targetBodyId);
        // F01: a to-face extent reads its face's body.
        if (data.toFace) planeSource(data.toFace);
        // F01 (v131): so does a curved one.
        if (data.toSurface) body(data.toSurface.bodyId);
        // F01 (v172): so does a start face (a start datum plane is read
        // through `featureDatumPlaneRefs`).
        if (data.startPlane?.type === 'face') planeSource(data.startPlane);
        break;
      case 'revolve':
        body(data.targetBodyId);
        sketch(data.sketchId);
        if (data.axisRef) datum(data.axisRef.datumFeatureId);
        break;
      case 'loft':
        body(data.targetBodyId);
        data.sections.forEach((section) => sketch(section.sketchId));
        break;
      case 'sweep':
        body(data.targetBodyId);
        sketch(data.profile.sketchId);
        sketch(data.path.sketchId);
        if (data.guide) sketch(data.guide.sketchId);
        break;
      case 'helical-sweep':
        sketch(data.profile.sketchId);
        break;
      case 'boolean':
        data.targetBodyIds.forEach(body);
        break;
      case 'split':
      case 'mirror':
        body(data.targetBodyId);
        if (isDatumPlaneRef(data.plane)) datum(data.plane.datumFeatureId);
        break;
      case 'rib':
        sketch(data.profile.sketchId);
        body(data.targetBodyId);
        break;
      case 'wrap':
        sketch(data.sketchId);
        body(data.targetBodyId);
        break;
      case 'hole':
      case 'transform':
      case 'shell':
      case 'solid-offset':
      case 'draft':
      case 'thicken':
      case 'fillet':
      case 'chamfer':
      case 'pattern':
      case 'direct-edit':
      case 'custom-feature':
        body(data.targetBodyId);
        for (const ref of featureDatumAxisRefs(data)) datum(ref.datumFeatureId);
        // M02: a pattern on sketch points reads its sketch, and so does an
        // M01 hole drilled at them.
        if (
          (data.featureKind === 'pattern' || data.featureKind === 'hole') &&
          data.points
        ) {
          sketch(data.points.sketchId);
        }
        // M02: a pattern along a path reads its sketch too.
        if (data.featureKind === 'pattern' && data.path) {
          sketch(data.path.sketchId);
        }
        // M02: a feature pattern reads each feature it repeats, not only
        // the producer of its target body: a repeated cut made before that
        // producer is a direct input as well (#2397). The set keeps one
        // entry for a cut that both repeats and produces the target. Stored
        // content is not shape-checked on load, so a malformed list is read
        // as none rather than breaking History (review).
        if (
          data.featureKind === 'pattern' &&
          Array.isArray(data.sourceFeatureIds)
        ) {
          for (const source of data.sourceFeatureIds) {
            if (built.has(source)) inputs.add(source);
            else missingInputs.add('body');
          }
        }
        // M02 (schema v115): a mirror pattern's datum plane.
        if (
          data.featureKind === 'pattern' &&
          data.mirrorPlane &&
          isDatumPlaneRef(data.mirrorPlane)
        ) {
          datum(data.mirrorPlane.datumFeatureId);
        }
        break;
      case 'gear':
        if (data.targetBodyId !== undefined) body(data.targetBodyId);
        break;
      case 'thread':
        body(data.targetBodyId);
        break;
      case 'standard-part':
        // M17 (schema v71): a part in a hole stands in its bores.
        if (data.hole) {
          if (built.has(data.hole.featureId)) inputs.add(data.hole.featureId);
          else missingInputs.add('body');
        }
        break;
      case 'primitive':
      case 'imported-mesh':
      case 'imported-step':
        break;
      default:
        // A new feature kind must declare its inputs here; one that falls
        // through silently reads as "nothing depends on it" everywhere the
        // graph is consulted, including the dependent-delete confirmation.
        data satisfies never;
    }
    parents.set(feature.featureId, inputs);
    built.add(feature.featureId);
    missing.set(feature.featureId, missingInputs);
    if (feature.bodyId) bodyOwners.set(feature.bodyId, feature.featureId);
    // An in-place edit republishes its target; a copy (M10) owns only its
    // own body, recorded above, and leaves the source with its producer.
    if (isInPlaceTransform(data) || data.featureKind === 'direct-edit')
      bodyOwners.set(data.targetBodyId, feature.featureId);
    for (const bodyId of splitOtherBodyIds(data))
      bodyOwners.set(bodyId, feature.featureId);
    for (const bodyId of transformStampBodyIds(data))
      bodyOwners.set(bodyId, feature.featureId);
  }
  const downstream = (id: FeatureId): FeatureNode[] => {
    const affected = new Set([id]);
    return features.filter((feature) => {
      if (
        feature.featureId === id ||
        ![...(parents.get(feature.featureId) ?? [])].some((parent) =>
          affected.has(parent)
        )
      )
        return false;
      affected.add(feature.featureId);
      return true;
    });
  };
  return { features, parents, downstream, missing };
}

/**
 * The history steps related to a selection: the selected feature (or every
 * feature that produced or edited a selected body), everything those steps
 * were built from, and everything built on them. Order and suppression are
 * untouched; this only says which rows a "related to selection" view keeps.
 */
export function relatedFeatureIds(
  document: ProjectDocument,
  selection: { featureId?: FeatureId | null; bodyIds?: readonly string[] }
): Set<FeatureId> {
  const { features, parents, downstream } = featureHistory(document);
  const bodies = new Set(selection.bodyIds ?? []);
  const seeds = features.filter(
    (feature) =>
      feature.featureId === selection.featureId ||
      featureResultBodyIds(feature).some((id) => bodies.has(id))
  );
  const related = new Set<FeatureId>();
  const ancestors = (id: FeatureId) => {
    if (related.has(id)) return;
    related.add(id);
    for (const parent of parents.get(id) ?? []) ancestors(parent);
  };
  for (const seed of seeds) {
    ancestors(seed.featureId);
    for (const dependent of downstream(seed.featureId))
      related.add(dependent.featureId);
  }
  return related;
}
