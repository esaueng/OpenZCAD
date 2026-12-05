import { findFeature, findSketch } from '@openzcad/document-core';
import { FaceAttachmentResolutionError } from '@openzcad/kernel-adapter/face-attachment';
import type { BodyId, ProjectDocument, Vector3 } from '@openzcad/shared';
import { ownEntry } from '@openzcad/shared';
import {
  nearestSectionAxis,
  sectionBasisGeometry,
  type SectionPlaneGeometry
} from '@openzcad/viewport/section-plane';
import type {
  SectionPlaneBasis,
  SectionPlaneSource,
  SectionViewSettings
} from '@openzcad/viewport/types';
import {
  sectionRangeForBodies,
  sectionSliderStep,
  snapSectionOffset,
  type SectionRangeBody
} from './sectionAxisRange';
import { sketchHistoryName, strictPlaneOffset } from './sectionPlanePick';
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
 * whose plane does not resolve, a face no longer flat).
 */
export type SectionSourceLostReason = 'gone' | 'unresolved';

export type SectionSourcePlane =
  | { status: 'resolved'; basis: SectionPlaneBasis }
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
        )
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
    return frame ? resolved(frame) : lost('unresolved');
  }
  const document = ref.type === 'face' ? documents.faces : documents.datums;
  if (!document) return lost('gone');
  if (
    ref.type === 'face' &&
    ref.faceReference &&
    !ownEntry(document.derived.bodyRepresentations, ref.bodyId)
  ) {
    return lost('gone');
  }
  try {
    return resolved(
      resolvedSketchPlaneBasis(
        document,
        ref,
        strictPlaneOffset(document),
        source.label
      )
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

function resolved(plane: {
  origin: Vector3;
  normal: Vector3;
}): SectionSourcePlane {
  const { origin, normal } = plane;
  return {
    status: 'resolved',
    basis: {
      origin: [origin.x, origin.y, origin.z],
      normal: [normal.x, normal.y, normal.z]
    }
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
 * Null for an axis cut, which has nothing to follow. `section` and
 * `bodies` are in the unit of `documents`.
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
 * from it. A plane that moved so far that the cut there misses every body
 * on screen brings the cut back inside them, one slider step in from the
 * nearer end. The cut's direction (`flipped`) and its source are kept.
 */
export function followSectionSource(
  section: SectionViewSettings,
  documents: SectionSourceDocuments,
  bodies: readonly SectionRangeBody[]
): SectionSourceFollow | null {
  const { source } = section;
  if (!source || source.kind === 'axis') return null;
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
  const atPlane: SectionViewSettings = {
    ...section,
    plane: nearestSectionAxis(plane.basis.normal),
    basis: plane.basis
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
  if (before && samePlane(before, now)) return { kind: 'unchanged' };
  return {
    kind: 'moved',
    section: {
      ...atPlane,
      offset: offsetThatCuts(
        section.offset,
        sectionRangeForBodies(atPlane, bodies)
      )
    }
  };
}

/**
 * Which source, in which project, a lost note was written about: a note
 * stays with its source, so a cut picked elsewhere since never shows it.
 */
export function sectionSourceKey(
  projectId: string,
  source: SectionPlaneSource
): string {
  return `${projectId}:${JSON.stringify(source)}`;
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
  const dot = (u: readonly number[], v: readonly number[]) =>
    u[0]! * v[0]! + u[1]! * v[1]! + u[2]! * v[2]!;
  if (!(dot(a.normal, b.normal) >= 1 - 1e-12)) return false;
  const from = dot(a.normal, a.origin);
  const to = dot(a.normal, b.origin);
  return (
    Math.abs(from - to) <= 1e-9 * Math.max(1, Math.abs(from), Math.abs(to))
  );
}

/**
 * `offset`, or, when it lies past either end of the bodies' span along the
 * new plane (null: nothing on screen to span), one slider step in from that
 * end, so the cut goes through the model again. An offset at an end exactly
 * was put there and stays.
 */
function offsetThatCuts(
  offset: number,
  range: { min: number; max: number } | null
): number {
  if (!range || (offset >= range.min && offset <= range.max)) return offset;
  const step = sectionSliderStep(range);
  const inside = offset < range.min ? range.min + step : range.max - step;
  const snapped = snapSectionOffset(inside, range, step);
  if (snapped > range.min && snapped < range.max) return snapped;
  // Thinner than two steps along the normal: its middle, off the grid.
  return inside > range.min && inside < range.max
    ? inside
    : (range.min + range.max) / 2;
}
