import {
  findFeature,
  findSketch,
  getParameterScope,
  listFeaturesInOrder
} from '@openzcad/document-core';
import type {
  FeatureId,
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
  SectionViewSettings
} from '@openzcad/viewport/types';
import { snapSectionOffset } from './sectionAxisRange';
import type { SectionFacePick } from './sectionFacePick';
import { resolvedSketchPlaneBasis } from './sketch/planeBasis';
import { sketchValueResolver } from './sketch/valueResolver';

/** The History menu item that cuts on a sketch's or a datum's plane. */
export const SECTION_ON_PLANE_LABEL = 'Section on this plane';

/** Why a plane cut has nothing to cut: no body is on screen. */
export const SECTION_NOTHING_TO_CUT =
  'Nothing to cut yet · add or show a body first.';

type SectionRange = (
  section: SectionViewSettings
) => { min: number; max: number } | null;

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
 * Lengths are those of `document`; `range` is the slider's span along the
 * normal for a cut there, in the same unit (null when it cuts nothing).
 */
export function sectionCutOnDatum(
  document: ProjectDocument,
  featureId: FeatureId,
  range: SectionRange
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
    range
  );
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
  range: SectionRange
): SectionFacePick {
  const sketch = findSketch(document, sketchId);
  if (!sketch) {
    return { ok: false, reason: 'That sketch is no longer in History.' };
  }
  // The History row's name: renaming the step renames the feature.
  const name =
    listFeaturesInOrder(document).find(
      (feature) =>
        feature.data.featureKind === 'sketch' &&
        feature.data.sketchId === sketchId
    )?.name ?? sketch.name;
  let basis: { origin: Vector3; normal: Vector3 };
  try {
    basis = resolvedSketchPlaneBasis(
      document,
      sketch.planeRef,
      sketchValueResolver(getParameterScope(document).scope, document.units),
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
    range
  );
}

/**
 * A cut on a resolved plane, at the plane itself: a datum or a sketch
 * usually sits inside the model, where the plane is the section wanted. One
 * that misses every body on screen (a datum above the part) starts at the
 * middle of the model along its normal instead, on the slider's grid, so the
 * first cut shows something rather than everything or nothing.
 */
function sectionCutOnPlane(
  source: Exclude<SectionPlaneSource, { kind: 'axis' }>,
  plane: { origin: Vector3; normal: Vector3 },
  range: SectionRange
): SectionFacePick {
  const { origin, normal } = plane;
  const atPlane: SectionViewSettings = {
    plane: nearestSectionAxis([normal.x, normal.y, normal.z]),
    source,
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
  const span = range(atPlane);
  if (!span) return { ok: false, reason: SECTION_NOTHING_TO_CUT };
  const offset =
    span.min < 0 && span.max > 0
      ? 0
      : snapSectionOffset((span.min + span.max) / 2, span);
  return { ok: true, section: { ...atPlane, offset } };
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
