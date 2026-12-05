import {
  findFeature,
  findSketch,
  getParameterScope,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type { PlaneBasis } from '@openzcad/geometry';
import { datumPlaneSources } from '@openzcad/shared';
import type {
  DatumPlaneDefinition,
  FeatureId,
  ParamValue,
  PlaneId,
  ProjectDocument,
  SketchId,
  Vector3
} from '@openzcad/shared';
import {
  nearestSectionAxis,
  sectionBasisGeometry
} from '@openzcad/viewport/section-plane';
import type {
  SectionPlaneId,
  SectionPlaneSource,
  SectionVector3,
  SectionViewSettings
} from '@openzcad/viewport/types';
import {
  sectionRangeForBodies,
  snapSectionOffset,
  type SectionRangeBody
} from './sectionAxisRange';
import type { SectionFacePick } from './sectionFacePick';
import { resolvedSketchPlaneBasis } from './sketch/planeBasis';
import { requiredValueResolver } from './sketch/valueResolver';

/** The History menu item that cuts on a sketch's or a datum's plane. */
export const SECTION_ON_PLANE_LABEL = 'Section on this plane';

/** Why a plane cut has nothing to cut: no body is on screen. */
export const SECTION_NOTHING_TO_CUT =
  'Nothing to cut yet · add or show a body first.';

/** The bodies on screen, in the unit of the geometry drawn. */
type DisplayedBodies = readonly SectionRangeBody[];

/**
 * The axis a click on an origin (ghost) plane cuts on: the same cut its
 * axis button makes.
 */
export function sectionAxisOfOriginPlane(plane: PlaneId): SectionPlaneId {
  return plane;
}

/**
 * The cut a datum plane makes: on the plane its exact build resolved, named
 * by the datum's name and by the same ref a sketch on that datum stores, so
 * a later rebuild can find the plane again. Refused while the datum has not
 * resolved (failed, suppressed or still building): there is no plane to
 * stand on, and a guess would cut somewhere the model does not say.
 *
 * Lengths are those of `document`, and `bodies` are the bodies on screen,
 * in the same unit.
 */
export function sectionCutOnDatum(
  document: ProjectDocument,
  featureId: FeatureId,
  bodies: DisplayedBodies
): SectionFacePick {
  const feature = findFeature(document, featureId);
  if (!feature || feature.data.featureKind !== 'datum-plane') {
    return { ok: false, reason: 'That plane is no longer in History.' };
  }
  const frame = document.derived.datumFrames?.[featureId];
  if (!frame) {
    return {
      ok: false,
      reason: `"${feature.name}" has not resolved, so there is no plane to cut on.`
    };
  }
  return sectionCutOnPlane(
    {
      kind: 'reference',
      ref: { type: 'datum', datumFeatureId: featureId },
      label: feature.name
    },
    frame,
    bodies,
    datumFaceNormal(document, feature.data.definition, frame)
  );
}

/** The face direction a datum inherited, before its authored angle or Reverse. */
export function datumFaceNormal(
  document: ProjectDocument,
  definition: DatumPlaneDefinition,
  frame: PlaneBasis
): SectionVector3 | undefined {
  // A midplane takes its normal from source A. B only sets the separation.
  const [source] = datumPlaneSources(definition);
  if (source?.type !== 'face' || !source.faceReference) return undefined;
  const { normal, v } = frame;
  const sign = definition.reverseNormal ? -1 : 1;
  if (definition.kind !== 'edge-angle') {
    return [normal.x * sign, normal.y * sign, normal.z * sign];
  }
  try {
    const angle =
      typeof definition.angleDeg === 'number'
        ? definition.angleDeg
        : strictPlaneOffset(document)(definition.angleDeg);
    const radians = (angle * Math.PI) / 180;
    // Undo the turn about u. A right-handed frame has v = normal × u.
    const cos = Math.cos(radians) * sign;
    const sin = Math.sin(radians) * sign;
    return [
      normal.x * cos + v.x * sin,
      normal.y * cos + v.y * sin,
      normal.z * cos + v.z * sin
    ];
  } catch {
    // If the angle is unavailable, the already-built frame still cuts.
    return undefined;
  }
}

/**
 * The cut a sketch's plane makes: on the frame the sketch draws on (a
 * canonical plane, a datum, or a face re-resolved against the topology now
 * built), with the sketch's own +Z as the normal, named for the sketch as
 * History names it. Refused when that plane does not resolve.
 */
export function sectionCutOnSketch(
  document: ProjectDocument,
  sketchId: SketchId,
  bodies: DisplayedBodies
): SectionFacePick {
  const sketch = findSketch(document, sketchId);
  if (!sketch) {
    return { ok: false, reason: 'That sketch is no longer in History.' };
  }
  const name = sketchHistoryName(document, sketchId, sketch.name);
  let basis: { origin: Vector3; normal: Vector3 };
  try {
    basis = resolvedSketchPlaneBasis(
      document,
      sketch.planeRef,
      strictPlaneOffset(document),
      name
    );
  } catch {
    return {
      ok: false,
      reason: `The plane of "${name}" did not resolve, so there is nothing to cut on.`
    };
  }
  return sectionCutOnPlane(
    { kind: 'sketch', sketchId, label: name },
    basis,
    bodies
  );
}

/** A plane an armed pick or a History row offers to cut on. */
export type SectionPlaneTarget =
  | { kind: 'datum'; featureId: FeatureId }
  | { kind: 'sketch'; sketchId: SketchId };

/**
 * The cut on a datum's or a sketch's plane, each read from the document the
 * viewport draws that kind from: View showing another configuration
 * outlines that row's sketches, where its own values put them, so a sketch
 * is cut where it is seen, never where the active row has it. Null while
 * no project is open.
 */
export function sectionCutOnPlaneTarget(
  target: SectionPlaneTarget,
  drawn: {
    datums: ProjectDocument | null;
    sketches: ProjectDocument | null;
  },
  bodies: DisplayedBodies
): SectionFacePick {
  const document = target.kind === 'datum' ? drawn.datums : drawn.sketches;
  if (!document) return { ok: false, reason: 'Open a project to cut it.' };
  return target.kind === 'datum'
    ? sectionCutOnDatum(document, target.featureId, bodies)
    : sectionCutOnSketch(document, target.sketchId, bodies);
}

/** A sketch's name as its History row shows it: renaming the step renames the feature. */
export function sketchHistoryName(
  document: ProjectDocument,
  sketchId: SketchId,
  fallback: string
): string {
  return (
    listFeaturesInOrder(document).find(
      (feature) =>
        feature.data.featureKind === 'sketch' &&
        feature.data.sketchId === sketchId
    )?.name ?? fallback
  );
}

/**
 * A sketch plane's offset, refused rather than read as 0 when its expression
 * does not evaluate (a parameter it names is gone): the sketch would be cut
 * on a plane it does not stand on.
 */
export function strictPlaneOffset(document: ProjectDocument) {
  const resolve = requiredValueResolver(
    getParameterScope(document).scope,
    document.units
  );
  return (value: ParamValue): number => {
    const offset = resolve(value);
    if (!Number.isFinite(offset)) throw new Error('offset is not finite.');
    return offset;
  };
}

/**
 * A cut on a resolved plane, at the plane itself: a datum or a sketch
 * usually sits inside the model, where the plane is the section wanted. One
 * that cuts no body on screen (a datum above the part, or in the gap between
 * two) starts at the middle of the model along its normal instead, on the
 * slider's grid, so the first cut shows something rather than everything or
 * nothing. Where that middle falls in a gap too, it starts in the middle of
 * the body nearest the plane.
 */
function sectionCutOnPlane(
  source: Exclude<SectionPlaneSource, { kind: 'axis' }>,
  plane: { origin: Vector3; normal: Vector3 },
  bodies: DisplayedBodies,
  datumFaceNormal?: SectionVector3
): SectionFacePick {
  const { origin, normal } = plane;
  const atPlane: SectionViewSettings = {
    plane: nearestSectionAxis([normal.x, normal.y, normal.z]),
    source,
    ...(datumFaceNormal ? { datumFaceNormal } : {}),
    basis: {
      origin: [origin.x, origin.y, origin.z],
      normal: [normal.x, normal.y, normal.z]
    },
    offset: 0
  };
  if (!sectionBasisGeometry(atPlane)) {
    return {
      ok: false,
      reason: `"${source.label}" has no plane to cut on.`
    };
  }
  const span = sectionRangeForBodies(atPlane, bodies);
  if (!span) return { ok: false, reason: SECTION_NOTHING_TO_CUT };
  const ranges = sectionBodyRanges(atPlane, bodies);
  if (ranges.length === 0) return { ok: false, reason: SECTION_NOTHING_TO_CUT };
  const cuts = (offset: number) =>
    ranges.some((own) => own.min < offset && offset < own.max);
  return {
    ok: true,
    section: { ...atPlane, offset: firstCut(ranges, span, cuts) }
  };
}

/**
 * Each body's own range along a cut's normal: the span of them all runs
 * across any gap between them. Bodies flat along the normal (an imported
 * sheet seen edge on) span the model between them, yet none has a
 * thickness a cut could pass through, and none has a range here.
 */
export function sectionBodyRanges(
  section: SectionViewSettings,
  bodies: DisplayedBodies
): { min: number; max: number }[] {
  return bodies.flatMap((body) => {
    const own = sectionRangeForBodies(section, [body]);
    return own ? [own] : [];
  });
}

/** Where {@link sectionCutOnPlane} starts: see there. */
function firstCut(
  ranges: readonly { min: number; max: number }[],
  span: { min: number; max: number },
  cuts: (offset: number) => boolean
): number {
  if (cuts(0)) return 0;
  const middle = snapSectionOffset((span.min + span.max) / 2, span);
  if (cuts(middle)) return middle;
  // The body whose range lies nearest the plane, by the gap between them.
  const gap = (own: { min: number; max: number }) =>
    own.min > 0 ? own.min : -own.max;
  const nearest = ranges.reduce((best, own) =>
    gap(own) < gap(best) ? own : best
  );
  const inside = (nearest.min + nearest.max) / 2;
  const snapped = snapSectionOffset(inside, span);
  // A body thinner than a step keeps its own middle, off the grid.
  return snapped > nearest.min && snapped < nearest.max ? snapped : inside;
}

/**
 * How the History menu shows "Section on this plane" for a pick: enabled
 * when it cuts, otherwise disabled with the reason it would be refused.
 */
export function sectionOnPlaneItemState(pick: SectionFacePick): {
  disabled?: boolean;
  detail?: string;
} {
  return pick.ok ? {} : { disabled: true, detail: pick.reason };
}
