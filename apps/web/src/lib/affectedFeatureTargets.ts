import {
  featureReplacedInputBody,
  listFeaturesInOrder,
  listNodesByKind
} from '@openzcad/document-core';
import {
  transformStampBodyIds,
  ownEntry,
  datumAxisPlaneSources,
  datumAxisPointSources,
  datumPlaneSources,
  datumPointSources,
  datumCsysPlaneSources,
  datumCsysPointSources,
  datumPointDefinitionPlaneSources,
  datumPointDefinitionPointSources,
  featureDatumCsysRefs,
  featureDatumPointRefs,
  type DatumPointSource,
  type FeatureData,
  featureDatumAxisRefs,
  isDatumPlaneRef,
  isFeatureManuallySuppressed,
  isFeatureSuppressed,
  type DatumPlaneSource,
  type BodyId,
  type FeatureId,
  type FeatureKind,
  type FeatureWarning,
  type ProjectDocument,
  type SketchId,
  type SketchNode
} from '@openzcad/shared';
import {
  FeatureBuildError,
  refusingWarningDetail,
  validatedFeatureRejection
} from './featureValidation';
import {
  featureReadsStaleSketch,
  sketchEntitiesFollowing
} from './sketchReadProvenance';

/**
 * Every sketch id named anywhere in `data` (a record's `sketchId`): the
 * only sketches the feature can read, since a reference to a sketch always
 * names it.
 */
function namedSketchIds(data: FeatureData): Set<SketchId> {
  const ids = new Set<SketchId>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(visit);
    else if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      if (typeof record.sketchId === 'string')
        ids.add(record.sketchId as SketchId);
      Object.values(record).forEach(visit);
    }
  };
  visit(data);
  return ids;
}

// Every FeatureKind must be handled in the downstream walk below. The check is
// structural (not behavioral): hole was once missing here, so downstream hole
// failures never gated sketch/extrude/direct-edit commits and edits silently
// dropped holes.
const HANDLED_FEATURE_KINDS: ReadonlySet<FeatureKind> = new Set<FeatureKind>([
  'primitive',
  'sketch',
  'extrude',
  'revolve',
  'loft',
  'sweep',
  'helical-sweep',
  'boolean',
  'split',
  'hole',
  'gear',
  'thread',
  'sheet-metal',
  'standard-part',
  'transform',
  'mirror',
  'shell',
  'solid-offset',
  'rib',
  'wrap',
  'draft',
  'thicken',
  'fillet',
  'chamfer',
  'pattern',
  'direct-edit',
  'imported-step',
  'imported-mesh',
  'datum-plane',
  'datum-axis',
  'datum-point',
  'datum-csys'
]);

function assertAllFeatureKindsHandled(kind: FeatureKind): void {
  if (!HANDLED_FEATURE_KINDS.has(kind)) {
    throw new Error(
      `affectedFeatureTargets: unhandled feature kind "${kind}".`
    );
  }
}

export interface AffectedFeatureTarget {
  featureName: string;
  /** Identifies the feature so a refusal naming it can offer to open it. */
  featureId: FeatureId;
  resultBodyId: BodyId;
  /**
   * A later feature that only replays on the edited one's result. A refusal
   * it raises is about what the edit did to it, not about the user's pick.
   */
  dependent?: true;
}

/**
 * Result features whose exact geometry depends on one edited source feature.
 *
 * Body dependencies are walked forward through history, including in-place
 * transforms/direct edits, sketches attached to an affected face, and what
 * is built from a sketch's linked projection of an affected body. This is
 * intentionally document/history logic: the kernel still rebuilds the whole
 * candidate, while the UI uses this set to reject warnings only from the
 * branch the edit can actually change.
 */
export function affectedFeatureTargets(
  document: ProjectDocument,
  sourceFeatureId: FeatureId,
  options: {
    /**
     * Also walk the branches of a Boolean's or Split's inputs. An edit needs
     * this (it can change which inputs are kept, M11); a failure of the
     * feature as stored does not, since its kept inputs stand on their own.
     */
    inputBranches?: boolean;
    /**
     * Also list each manually suppressed step that hands an affected body on
     * under its own result id (ADR-017). It builds nothing, so an edit has
     * nothing of its own to validate there; a failure upstream of it is
     * still what stands under that id (#2382).
     */
    standIns?: boolean;
  } = {}
): AffectedFeatureTarget[] {
  const features = listFeaturesInOrder(document);
  const sourceIndex = features.findIndex(
    (feature) => feature.featureId === sourceFeatureId
  );
  const source = features[sourceIndex];
  // In-place edits carry no result body on the node; their "result" is the
  // body they rewrite, exactly as the downstream walk below already treats
  // them when they are the dependents rather than the source.
  const sourceBodyId =
    source?.bodyId ??
    (source?.data.featureKind === 'transform' ||
    source?.data.featureKind === 'direct-edit'
      ? source.data.targetBodyId
      : undefined);
  const sourceSketchId =
    source?.data.featureKind === 'sketch' ? source.data.sketchId : undefined;
  // A datum plane builds no body, but every sketch, Split and Mirror on it
  // (and every datum built from it) moves when it does; likewise every
  // revolve, pattern and Move turning about a datum axis.
  const sourceDatumId =
    source?.data.featureKind === 'datum-plane' ||
    source?.data.featureKind === 'datum-axis' ||
    source?.data.featureKind === 'datum-point' ||
    source?.data.featureKind === 'datum-csys'
      ? source.featureId
      : undefined;
  if (
    sourceIndex < 0 ||
    !source ||
    (!sourceBodyId && !sourceSketchId && !sourceDatumId) ||
    isFeatureSuppressed(source)
  ) {
    return [];
  }

  const affectedBodies = new Set<BodyId>(sourceBodyId ? [sourceBodyId] : []);
  // M10: an edit to a linked copy moves every stamp, so each stamp's
  // downstream features are affected as the first copy's are.
  const sourceStamps = transformStampBodyIds(source.data);
  sourceStamps.forEach((bodyId) => affectedBodies.add(bodyId));
  // M11: editing a Boolean or Split can change which of its inputs it keeps,
  // and a later feature on an input that stops being kept loses its body.
  // So an edit walks the inputs' own downstream branches too; the inputs are
  // not targets themselves, since consuming them is the edit's intent.
  if (options.inputBranches && source.data.featureKind === 'boolean') {
    source.data.targetBodyIds.forEach((bodyId) => affectedBodies.add(bodyId));
  } else if (options.inputBranches && source.data.featureKind === 'split') {
    affectedBodies.add(source.data.targetBodyId);
  }
  const affectedSketches = new Set<SketchId>(
    sourceSketchId ? [sourceSketchId] : []
  );
  const affectedDatums = new Set<FeatureId>(
    sourceDatumId ? [sourceDatumId] : []
  );
  // Sketches that hold a linked projection of an affected body's edge, with
  // the entities that follow it. Unlike a sketch on an affected plane, only
  // what reads one of those entities is affected: a profile drawn on its
  // own beside the projection does not move with the body.
  // Keyed by id with the sketch itself, so a later feature reads only the
  // sketches it names, each looked up once: the walk stays linear in the
  // history however many sketches project an affected body (#2445).
  const projectingSketches = new Map<
    SketchId,
    { sketch: SketchNode; following: ReadonlySet<string> }
  >();
  // Every sketch, indexed once per walk rather than found by a scan of the
  // whole document for each sketch feature. The first node of an id wins,
  // as `findSketch` (and so the kernel) reads it.
  const sketches = new Map<SketchId, SketchNode>();
  for (const sketch of listNodesByKind(document, 'sketch')) {
    if (!sketches.has(sketch.sketchId)) sketches.set(sketch.sketchId, sketch);
  }
  const planeAffected = (plane: DatumPlaneSource) =>
    plane.type === 'datum' || plane.type === 'datum-csys'
      ? affectedDatums.has(plane.datumFeatureId)
      : plane.type === 'face' && affectedBodies.has(plane.bodyId);
  // R01 (schema v99): whatever a feature reads by datum-point or
  // coordinate-system reference moves when that datum does.
  const datumRefsAffected = (data: FeatureData) =>
    [...featureDatumPointRefs(data), ...featureDatumCsysRefs(data)].some((id) =>
      affectedDatums.has(id)
    );
  const pointAffected = (point: DatumPointSource) =>
    (point.type === 'edge-vertex' && affectedBodies.has(point.bodyId)) ||
    (point.type === 'datum-point' && affectedDatums.has(point.datumFeatureId));
  const targets: AffectedFeatureTarget[] = sourceBodyId
    ? [
        {
          featureName: source.name,
          featureId: source.featureId,
          resultBodyId: sourceBodyId
        },
        ...sourceStamps.map((resultBodyId) => ({
          featureName: source.name,
          featureId: source.featureId,
          resultBodyId
        }))
      ]
    : [];

  for (const feature of features.slice(sourceIndex + 1)) {
    if (isFeatureSuppressed(feature)) {
      // ADR-017: a manually suppressed step that replaces its input hands
      // that input through under its own result id, so what follows it
      // still builds on the affected body. Read from the build's own table
      // (`featureReplacedInputBody`); a rollback-paused step passes nothing.
      const passed = isFeatureManuallySuppressed(feature)
        ? featureReplacedInputBody(feature)
        : null;
      if (passed !== null && feature.bodyId && affectedBodies.has(passed)) {
        // What follows is validated with the edit, as a dependent: for the
        // failures the edit causes, not one it already had (the commit's
        // `priorModel`).
        affectedBodies.add(feature.bodyId);
        if (options.standIns)
          targets.push({
            featureName: feature.name,
            featureId: feature.featureId,
            resultBodyId: feature.bodyId,
            dependent: true
          });
      }
      continue;
    }
    const data = feature.data;
    let affected = false;

    assertAllFeatureKindsHandled(data.featureKind);
    switch (data.featureKind) {
      case 'sketch': {
        const sketch = sketches.get(data.sketchId);
        const planeRef = sketch?.planeRef;
        if (
          (planeRef?.type === 'face' || planeRef?.type === 'datum') &&
          planeAffected(planeRef as DatumPlaneSource)
        ) {
          affectedSketches.add(data.sketchId);
        } else if (sketch) {
          // A linked projection follows its source body: where that body
          // stands in for a failed step, so does the edge the sketch reads,
          // though the projection itself resolves.
          const following = sketchEntitiesFollowing(
            document,
            sketch,
            (bodyId) => affectedBodies.has(bodyId)
          );
          if (following.size > 0)
            projectingSketches.set(data.sketchId, { sketch, following });
        }
        continue;
      }
      case 'datum-plane': {
        const { definition } = data;
        if (
          datumPlaneSources(definition).some(planeAffected) ||
          datumPointSources(definition).some(pointAffected) ||
          datumRefsAffected(data)
        )
          affectedDatums.add(feature.featureId);
        continue;
      }
      case 'datum-axis': {
        const { definition } = data;
        if (
          datumAxisPlaneSources(definition).some(planeAffected) ||
          datumAxisPointSources(definition).some(pointAffected) ||
          datumRefsAffected(data) ||
          ((definition.kind === 'edge' || definition.kind === 'cylinder') &&
            affectedBodies.has(definition.source.bodyId))
        )
          affectedDatums.add(feature.featureId);
        continue;
      }
      case 'datum-point': {
        const { definition } = data;
        if (
          datumPointDefinitionPlaneSources(definition).some(planeAffected) ||
          datumPointDefinitionPointSources(definition).some(pointAffected) ||
          datumRefsAffected(data) ||
          (definition.kind === 'axis-plane' &&
            affectedDatums.has(definition.axis.datumFeatureId)) ||
          ((definition.kind === 'edge-midpoint' ||
            definition.kind === 'arc-center') &&
            affectedBodies.has(definition.source.bodyId))
        )
          affectedDatums.add(feature.featureId);
        continue;
      }
      case 'datum-csys': {
        const { definition } = data;
        if (
          datumCsysPlaneSources(definition).some(planeAffected) ||
          datumCsysPointSources(definition).some(pointAffected) ||
          datumRefsAffected(data)
        )
          affectedDatums.add(feature.featureId);
        continue;
      }
      case 'sheet-metal':
        // The blank's sketch, and each bend line's (it may be another's).
        affected =
          affectedSketches.has(data.sketchId) ||
          data.bends.some((bend) => affectedSketches.has(bend.line.sketchId));
        break;
      case 'extrude':
        affected =
          affectedSketches.has(data.sketchId) ||
          (data.targetBodyId !== undefined &&
            affectedBodies.has(data.targetBodyId)) ||
          // F01 (v29): a to-face extent reads its face's body here.
          (data.toFace !== undefined && planeAffected(data.toFace)) ||
          // F01 (v131): so does a curved face.
          (data.toSurface !== undefined &&
            affectedBodies.has(data.toSurface.bodyId));
        break;
      case 'revolve':
        affected =
          affectedSketches.has(data.sketchId) ||
          (data.axisRef !== undefined &&
            affectedDatums.has(data.axisRef.datumFeatureId));
        break;
      case 'loft':
        affected = data.sections.some((section) =>
          affectedSketches.has(section.sketchId)
        );
        break;
      case 'sweep':
        affected =
          affectedSketches.has(data.profile.sketchId) ||
          affectedSketches.has(data.path.sketchId) ||
          (data.guide !== undefined &&
            affectedSketches.has(data.guide.sketchId));
        break;
      case 'helical-sweep':
        affected = affectedSketches.has(data.profile.sketchId);
        break;
      case 'boolean':
        affected = data.targetBodyIds.some((bodyId) =>
          affectedBodies.has(bodyId)
        );
        break;
      case 'split':
      case 'mirror':
        affected =
          affectedBodies.has(data.targetBodyId) ||
          (isDatumPlaneRef(data.plane) &&
            affectedDatums.has(data.plane.datumFeatureId));
        break;
      case 'rib':
        affected =
          affectedBodies.has(data.targetBodyId) ||
          affectedSketches.has(data.profile.sketchId);
        break;
      case 'wrap':
        affected =
          affectedBodies.has(data.targetBodyId) ||
          affectedSketches.has(data.sketchId);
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
        affected =
          affectedBodies.has(data.targetBodyId) ||
          featureDatumAxisRefs(data).some((ref) =>
            affectedDatums.has(ref.datumFeatureId)
          ) ||
          datumRefsAffected(data) ||
          // M02: a pattern on sketch points moves with its sketch, and so
          // does an M01 hole drilled at them.
          ((data.featureKind === 'pattern' || data.featureKind === 'hole') &&
            data.points !== undefined &&
            affectedSketches.has(data.points.sketchId)) ||
          // M02: a pattern along a path moves with its sketch's curves.
          (data.featureKind === 'pattern' &&
            data.path !== undefined &&
            affectedSketches.has(data.path.sketchId)) ||
          // M02 (schema v115): a mirror pattern moves with its datum plane.
          (data.featureKind === 'pattern' &&
            data.mirrorPlane !== undefined &&
            isDatumPlaneRef(data.mirrorPlane) &&
            affectedDatums.has(data.mirrorPlane.datumFeatureId));
        break;
      case 'gear':
        affected =
          data.targetBodyId !== undefined &&
          affectedBodies.has(data.targetBodyId);
        break;
      case 'thread':
        affected = affectedBodies.has(data.targetBodyId);
        break;
      case 'standard-part': {
        // M17 (schema v71): a part in a hole moves with the hole, whose
        // result body is affected when the hole is.
        const hole = data.hole
          ? features.find(
              (candidate) => candidate.featureId === data.hole!.featureId
            )
          : undefined;
        affected =
          hole !== undefined &&
          (hole.featureId === source.featureId ||
            (hole.bodyId !== undefined && affectedBodies.has(hole.bodyId)));
        break;
      }
      case 'primitive':
      case 'imported-mesh':
      case 'imported-step':
        break;
    }

    if (!affected && projectingSketches.size > 0) {
      for (const sketchId of namedSketchIds(data)) {
        const projecting = projectingSketches.get(sketchId);
        if (
          projecting &&
          featureReadsStaleSketch(
            document,
            feature,
            projecting.sketch,
            projecting.following
          )
        ) {
          affected = true;
          break;
        }
      }
    }
    if (!affected) {
      continue;
    }
    const resultBodyId =
      feature.bodyId ??
      (data.featureKind === 'transform' || data.featureKind === 'direct-edit'
        ? data.targetBodyId
        : undefined);
    if (!resultBodyId) {
      continue;
    }
    affectedBodies.add(resultBodyId);
    targets.push({
      featureName: feature.name,
      featureId: feature.featureId,
      resultBodyId,
      dependent: true
    });
    // A split's second half is a result body too; downstream features
    // targeting it are just as affected as those on the primary half.
    if (data.featureKind === 'split') {
      affectedBodies.add(data.secondBodyId);
      targets.push({
        featureName: feature.name,
        featureId: feature.featureId,
        resultBodyId: data.secondBodyId,
        dependent: true
      });
    }
    // M10: so are a linked copy's further stamps.
    for (const stampBodyId of transformStampBodyIds(data)) {
      affectedBodies.add(stampBodyId);
      targets.push({
        featureName: feature.name,
        featureId: feature.featureId,
        resultBodyId: stampBodyId,
        dependent: true
      });
    }
  }

  return targets;
}

/**
 * Result features a history reorder can change, earliest in the new order
 * first, so a refusal names the first feature the move breaks.
 *
 * Everything before min(from, to) replays exactly as it did; every feature in
 * the moved span runs against a different input, and so does whatever builds
 * on one of them. Empty when the move is a no-op or touches nothing that
 * builds a body (a lone sketch moved past an unrelated feature).
 */
export function reorderFeatureTargets(
  document: ProjectDocument,
  featureId: FeatureId,
  toIndex: number
): AffectedFeatureTarget[] {
  const features = listFeaturesInOrder(document);
  const from = features.findIndex((feature) => feature.featureId === featureId);
  if (from < 0 || toIndex === from || toIndex < 0 || toIndex >= features.length)
    return [];
  const reordered = [...features];
  reordered.splice(toIndex, 0, ...reordered.splice(from, 1));
  const position = new Map(
    reordered.map((feature, index) => [feature.featureId, index])
  );
  const seen = new Set<string>();
  return features
    .slice(Math.min(from, toIndex), Math.max(from, toIndex) + 1)
    .flatMap((feature) => affectedFeatureTargets(document, feature.featureId))
    .filter(({ featureId: id, resultBodyId }) => {
      const key = `${id}\u0000${resultBodyId}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => position.get(a.featureId)! - position.get(b.featureId)!);
}

/** How a History reorder proceeds; see {@link planReorder}. */
export type ReorderPlan =
  /** Nothing to rebuild, or refused by the order gate: commit as a command. */
  | { kind: 'direct' }
  /** The edit guard refused it; nothing rebuilds and nothing runs. */
  | { kind: 'blocked' }
  /** The current version's exact rebuild has not landed yet. */
  | { kind: 'pending' }
  | { kind: 'validate'; targets: AffectedFeatureTarget[] };

/**
 * Routes a History reorder before anything is rebuilt. A reorder that needs
 * the exact preflight must pass the edit guard first — otherwise a read-only
 * session waits out a rebuild only to be refused at commit — and must wait
 * for the current version's own projection, because the comparison in
 * {@link reorderRefusal} against a stale one blames the move for failures it
 * did not cause.
 */
export function planReorder(
  document: ProjectDocument | null,
  featureId: FeatureId,
  toIndex: number,
  gates: {
    /** The command's own order gate; throws for an illegal order. */
    orderGate(document: ProjectDocument): void;
    canEdit(): boolean;
    geometryReady(document: ProjectDocument): boolean;
  }
): ReorderPlan {
  const targets = document
    ? reorderFeatureTargets(document, featureId, toIndex)
    : [];
  if (!document || targets.length === 0) return { kind: 'direct' };
  try {
    gates.orderGate(document);
  } catch {
    return { kind: 'direct' }; // Reported by the command, as before.
  }
  if (!gates.canEdit()) return { kind: 'blocked' };
  if (!gates.geometryReady(document)) return { kind: 'pending' };
  return { kind: 'validate', targets };
}

/**
 * The first feature from the moved span onward that the reordered rebuild
 * refuses and the current model does not, as a refusal naming it.
 *
 * Every feature is compared with the current model, so a failure the design
 * already has does not block an otherwise valid reorder. Features with no
 * result body — a face-attached sketch nothing builds on yet — are checked
 * by their own warnings; the rest also need every result body to exist.
 */
export function reorderRefusal(
  document: ProjectDocument,
  derived: ProjectDocument['derived'],
  featureId: FeatureId,
  toIndex: number,
  /**
   * Attribution for `document.derived`, which the saved document does not
   * carry. Without it only the candidate's exact failure warning, on a feature
   * no other shares its name with, counts as a prior failure.
   */
  beforeWarnings?: readonly FeatureWarning[]
): FeatureBuildError | null {
  const features = listFeaturesInOrder(document);
  const from = features.findIndex((feature) => feature.featureId === featureId);
  if (from < 0) return null;
  const reordered = [...features];
  reordered.splice(toIndex, 0, ...reordered.splice(from, 1));
  const bodies = new Map<FeatureId, BodyId[]>();
  for (const target of reorderFeatureTargets(document, featureId, toIndex)) {
    bodies.set(target.featureId, [
      ...(bodies.get(target.featureId) ?? []),
      target.resultBodyId
    ]);
  }
  const before = document.derived;
  const named = new Map<string, number>();
  for (const feature of features)
    named.set(feature.name, (named.get(feature.name) ?? 0) + 1);
  // Without typed attribution a saved warning cannot say whether it was a
  // failure or an advisory, so only the exact failure the candidate reports,
  // on a uniquely named feature, counts as one the model already had.
  const candidateFailures = (feature: (typeof features)[number]): string[] =>
    derived.featureWarnings
      ? derived.featureWarnings
          .filter(
            (entry) =>
              entry.featureId === feature.featureId &&
              (entry.kind === 'build-failed' || entry.kind === 'refusal')
          )
          .map((entry) => entry.message)
      : derived.warnings.filter((warning) =>
          warning.startsWith(`Feature "${feature.name}":`)
        );
  const failedBefore = (feature: (typeof features)[number]): boolean =>
    beforeWarnings
      ? Boolean(
          refusingWarningDetail(
            feature.name,
            before?.warnings ?? [],
            beforeWarnings,
            feature.featureId
          )
        )
      : named.get(feature.name) === 1 &&
        candidateFailures(feature).some((message) =>
          (before?.warnings ?? []).includes(message)
        );
  for (const feature of reordered.slice(Math.min(from, toIndex))) {
    if (isFeatureSuppressed(feature)) continue;
    const rejection = validatedFeatureRejection({
      featureName: feature.name,
      featureId: feature.featureId,
      warnings: derived.warnings,
      ...(derived.featureWarnings
        ? { featureWarnings: derived.featureWarnings }
        : {}),
      bodyPresent: (bodies.get(feature.featureId) ?? []).every((bodyId) =>
        Boolean(ownEntry(derived.bodyRepresentations, bodyId))
      ),
      documentMoved: false,
      unit: document
    });
    if (rejection && !failedBefore(feature)) {
      return new FeatureBuildError(
        rejection.message,
        feature.featureId,
        feature.name
      );
    }
  }
  return null;
}

/**
 * The targets an edit of `featureId` must validate: those of the feature as
 * stored in `base`, then any more that the feature as `proposed` adds. An
 * edit that points a Boolean or Split at a different input (or stops keeping
 * one, M11) puts that input's later features at stake, and only the proposed
 * document names the new input. The stored source stays first.
 */
export function editAffectedFeatureTargets(
  base: ProjectDocument,
  proposed: ProjectDocument | null,
  featureId: FeatureId
): AffectedFeatureTarget[] {
  const targets = affectedFeatureTargets(base, featureId, {
    inputBranches: true
  });
  if (!proposed) return targets;
  const key = (target: AffectedFeatureTarget) =>
    `${target.featureId}:${target.resultBodyId}`;
  const seen = new Set(targets.map(key));
  for (const target of affectedFeatureTargets(proposed, featureId, {
    inputBranches: true
  })) {
    if (!seen.has(key(target))) {
      seen.add(key(target));
      targets.push(target);
    }
  }
  return targets;
}
