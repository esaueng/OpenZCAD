import { findFeature, findSketch } from '@openzcad/document-core';
import { FaceAttachmentResolutionError } from '@openzcad/kernel-adapter/face-attachment';
import type { BodyId, ProjectDocument, Vector3 } from '@openzcad/shared';
import { datumPlaneSources, ownEntry } from '@openzcad/shared';
import {
  nearestSectionAxis,
  sectionBasisGeometry,
  type SectionPlaneGeometry
} from '@openzcad/viewport/section-plane';
import type {
  SectionPlaneBasis,
  SectionPlaneSource,
  SectionVector3,
  SectionViewSettings
} from '@openzcad/viewport/types';
import {
  sectionRangeForBodies,
  sectionSliderStep,
  snapSectionOffset,
  type SectionRangeBody
} from './sectionAxisRange';
import {
  datumFaceNormal,
  sectionBodyRanges,
  sketchHistoryName,
  strictPlaneOffset
} from './sectionPlanePick';
import { resolvedSketchPlaneBasis } from './sketch/planeBasis';

/**
 * Where a cut's source is looked up again after a rebuild, each kind in the
 * document the viewport draws it from (as a pick reads it): a face on the
 * bodies on screen, a datum among the drawn datums, a sketch among the
 * outlined sketches. All in the unit of the geometry on screen.
 */
export interface SectionSourceDocuments {
  faces: ProjectDocument | null;
  datums: ProjectDocument | null;
  sketches: ProjectDocument | null;
}

type PlaneSource = Exclude<SectionPlaneSource, { kind: 'axis' }>;

/**
 * Why a source no longer gives a plane: `gone` when what it names was
 * deleted (a face, a datum, a sketch), `unresolved` when it is still there
 * but has no plane now (a datum that failed or is suppressed, a sketch
 * whose plane does not resolve, a face no longer flat, or on a feature
 * still in History that built nothing).
 */
export type SectionSourceLostReason = 'gone' | 'unresolved';

export type SectionSourcePlane =
  | {
      status: 'resolved';
      basis: SectionPlaneBasis;
      /**
       * Resolves through a face, whose normal's sign is read against the
       * frame it was first attached with.
       */
      onFace?: true;
      /** The orientation inherited from a face, before the datum's own edits. */
      datumFaceNormal?: SectionVector3;
    }
  | { status: 'lost'; reason: SectionSourceLostReason };

/**
 * The plane a cut's source stands on now: a face found again by the
 * reference it was picked with (the resolver a sketch on that face uses), a
 * datum's resolved frame, a sketch's plane frame. A fixed frame, or an
 * offset canonical plane, resolves as it is stored or to its offset now.
 */
export function resolveSectionSource(
  source: PlaneSource,
  documents: SectionSourceDocuments
): SectionSourcePlane {
  const lost = (reason: SectionSourceLostReason) =>
    ({ status: 'lost', reason }) as const;
  if (source.kind === 'sketch') {
    const document = documents.sketches;
    const sketch = document && findSketch(document, source.sketchId);
    if (!document || !sketch) return lost('gone');
    const name = sketchHistoryName(document, source.sketchId, sketch.name);
    try {
      return resolved(
        resolvedSketchPlaneBasis(
          document,
          sketch.planeRef,
          strictPlaneOffset(document),
          name
        ),
        sketch.planeRef.type === 'face'
      );
    } catch {
      return lost('unresolved');
    }
  }
  const { ref } = source;
  if (ref.type === 'datum') {
    const document = documents.datums;
    const feature = document && findFeature(document, ref.datumFeatureId);
    if (!document || feature?.data.featureKind !== 'datum-plane') {
      return lost('gone');
    }
    const frame = document.derived.datumFrames?.[ref.datumFeatureId];
    if (!frame) return lost('unresolved');
    const { definition } = feature.data;
    const faceNormal = datumFaceNormal(document, definition, frame);
    const onFace =
      faceNormal !== undefined ||
      datumPlaneSources(definition).some(
        (planeSource) =>
          planeSource.type === 'face' && planeSource.faceReference !== undefined
      );
    return resolved(frame, onFace, faceNormal);
  }
  const document = ref.type === 'face' ? documents.faces : documents.datums;
  if (!document) return lost('gone');
  if (
    ref.type === 'face' &&
    ref.faceReference &&
    !ownEntry(document.derived.bodyRepresentations, ref.bodyId)
  ) {
    // No body: deleted, or its feature failed to build (a cylinder whose
    // height evaluates to 0) and is still in History.
    return lost(
      findFeature(document, ref.faceReference.producingFeatureId)
        ? 'unresolved'
        : 'gone'
    );
  }
  try {
    return resolved(
      resolvedSketchPlaneBasis(
        document,
        ref,
        strictPlaneOffset(document),
        source.label
      ),
      ref.type === 'face'
    );
  } catch (error) {
    return lost(
      error instanceof FaceAttachmentResolutionError &&
        error.reason === 'deleted'
        ? 'gone'
        : 'unresolved'
    );
  }
}

function resolved(
  plane: { origin: Vector3; normal: Vector3 },
  onFace = false,
  datumFaceNormal?: SectionVector3
): SectionSourcePlane {
  const { origin, normal } = plane;
  return {
    status: 'resolved',
    basis: {
      origin: [origin.x, origin.y, origin.z],
      normal: [normal.x + 0, normal.y + 0, normal.z + 0]
    },
    ...(onFace ? { onFace: true as const } : {}),
    ...(datumFaceNormal ? { datumFaceNormal } : {})
  };
}

/**
 * What a rebuild does to a cut on a face, datum or sketch:
 * - `unchanged`: the source is on the plane already cut on (the stored
 *   basis is kept as it is, so nothing is rewritten);
 * - `moved`: the source moved, and `section` is the cut on its new plane;
 * - `lost`: the source no longer resolves, and the cut stays on its last
 *   basis. `note` says so; `bodyId` is the body an associative face was
 *   looked for on, when that body is still built.
 *
 * Null for an axis cut or a fixed face frame, which have nothing to
 * follow. `section` and `bodies` are in the unit of `documents`.
 */
export type SectionSourceFollow =
  | { kind: 'unchanged' }
  | { kind: 'moved'; section: SectionViewSettings }
  | {
      kind: 'lost';
      reason: SectionSourceLostReason;
      note: string;
      bodyId?: BodyId;
    };

/**
 * The cut after a rebuild: on its source's plane now, at the same distance
 * from it, on the same side. A plane that moved so far that the cut there
 * misses every body on screen (past them all, or in a gap between two)
 * brings the cut back inside the nearest one, one slider step in from its
 * nearer end. The cut's direction (`flipped`) and its source are kept.
 */
export function followSectionSource(
  section: SectionViewSettings,
  documents: SectionSourceDocuments,
  bodies: readonly SectionRangeBody[]
): SectionSourceFollow | null {
  const { source } = section;
  if (!source || source.kind === 'axis' || isFixedFrame(source)) return null;
  const plane = resolveSectionSource(source, documents);
  if (plane.status === 'lost') {
    const bodyId =
      source.kind === 'reference' &&
      source.ref.type === 'face' &&
      source.ref.faceReference &&
      documents.faces &&
      ownEntry(documents.faces.derived.bodyRepresentations, source.ref.bodyId)
        ? source.ref.bodyId
        : undefined;
    return {
      kind: 'lost',
      reason: plane.reason,
      note: sectionSourceLostNote(source.label, plane.reason),
      ...(bodyId ? { bodyId } : {})
    };
  }
  // For a face-backed datum compare its underlying face directions, so
  // changing Reverse or an authored angle still carries the cut. Older
  // views keep their visible side on the first resolve, which seeds it.
  const { datumFaceNormal: previousFaceNormal, ...kept } = section;
  const faceNormal = plane.datumFaceNormal;
  const onDatum = source.kind === 'reference' && source.ref.type === 'datum';
  const shown = section.basis?.normal;
  const reverse =
    faceNormal && previousFaceNormal
      ? directionsDot(faceNormal, previousFaceNormal) < 0
      : (onDatum ? faceNormal !== undefined : plane.onFace) &&
        shown !== undefined &&
        directionsDot(plane.basis.normal, shown) < 0;
  const basis = reverse
    ? { ...plane.basis, normal: reverseNormal(plane.basis.normal) }
    : plane.basis;
  const nextFaceNormal =
    faceNormal && (reverse ? reverseNormal(faceNormal) : faceNormal);
  const atPlane: SectionViewSettings = {
    ...kept,
    plane: nearestSectionAxis(basis.normal),
    basis,
    ...(nextFaceNormal ? { datumFaceNormal: nextFaceNormal } : {})
  };
  const now = sectionBasisGeometry(atPlane);
  if (!now) {
    return {
      kind: 'lost',
      reason: 'unresolved',
      note: sectionSourceLostNote(source.label, 'unresolved')
    };
  }
  const before = sectionBasisGeometry(section);
  if (before && samePlane(before, now)) {
    const sameFaceNormal =
      previousFaceNormal && nextFaceNormal
        ? directionsDot(previousFaceNormal, nextFaceNormal) >= 1 - 1e-12
        : previousFaceNormal === nextFaceNormal;
    if (sameFaceNormal) return { kind: 'unchanged' };
    // Preserve the old geometry and offset when only the face direction
    // was recorded or changed.
    return {
      kind: 'moved',
      section: {
        ...atPlane,
        plane: section.plane,
        basis: section.basis ?? basis
      }
    };
  }
  return {
    kind: 'moved',
    section: {
      ...atPlane,
      offset: offsetThatCuts(
        section.offset,
        sectionRangeForBodies(atPlane, bodies),
        sectionBodyRanges(atPlane, bodies)
      )
    }
  };
}

/**
 * A face picked where no rebuild can find it again (no lineage) keeps the
 * frame it was picked on, in the unit of then. Its cut's own basis is that
 * plane already, rescaled with the cut by a unit conversion; reading the
 * frame again would put it back in the old unit's numbers.
 */
function isFixedFrame(source: PlaneSource): boolean {
  if (source.kind !== 'reference') return false;
  const { ref } = source;
  return ref.type === 'frame' || (ref.type === 'face' && !ref.faceReference);
}

function reverseNormal([x, y, z]: SectionVector3): SectionVector3 {
  return [x === 0 ? 0 : -x, y === 0 ? 0 : -y, z === 0 ? 0 : -z];
}

function directionsDot(u: SectionVector3, v: SectionVector3): number {
  return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
}

/** The section panel's line for a cut whose source no longer resolves. */
export function sectionSourceLostNote(
  label: string,
  reason: SectionSourceLostReason
): string {
  return reason === 'gone'
    ? `${label} is gone · the cut stays where it was.`
    : `${label} did not resolve · the cut stays where it was.`;
}

/**
 * The same plane, within float roundoff: the same unit normal, and each
 * origin at the same distance along it. The origins themselves may differ
 * (a face found again is anchored on its centre now), which moves no cut.
 */
function samePlane(a: SectionPlaneGeometry, b: SectionPlaneGeometry): boolean {
  if (!(directionsDot(a.normal, b.normal) >= 1 - 1e-12)) return false;
  const from = directionsDot(a.normal, a.origin);
  const to = directionsDot(a.normal, b.origin);
  return (
    Math.abs(from - to) <= 1e-9 * Math.max(1, Math.abs(from), Math.abs(to))
  );
}

/**
 * `offset`, or, when it lies outside every body along the new plane (past
 * them all, or in a gap between two), one slider step in from the nearer end
 * of the nearest body, so the cut goes through the model again. `span` is
 * the bodies' span, whose grid the slider snaps to, and `ranges` each body's
 * own (none: nothing on screen with a thickness to cut). An offset at a
 * body's end exactly was put there and stays.
 */
function offsetThatCuts(
  offset: number,
  span: { min: number; max: number } | null,
  ranges: readonly { min: number; max: number }[]
): number {
  if (
    !span ||
    ranges.length === 0 ||
    ranges.some((own) => offset >= own.min && offset <= own.max)
  ) {
    return offset;
  }
  const gap = (own: { min: number; max: number }) =>
    offset < own.min ? own.min - offset : offset - own.max;
  const nearest = ranges.reduce((best, own) =>
    gap(own) < gap(best) ? own : best
  );
  const step = sectionSliderStep(span);
  const inside = offset < nearest.min ? nearest.min + step : nearest.max - step;
  const snapped = snapSectionOffset(inside, span, step);
  if (snapped > nearest.min && snapped < nearest.max) return snapped;
  // Thinner than two steps along the normal: its middle, off the grid.
  return inside > nearest.min && inside < nearest.max
    ? inside
    : (nearest.min + nearest.max) / 2;
}
