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
import {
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
       * Found again from a face, whose normal's sign the resolver guesses
       * from the frame it was first attached with: a cut on it is turned
       * to face the way it did (see `facing`).
       */
      onFace?: true;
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
    return resolved(
      frame,
      definition.kind === 'offset' &&
        definition.source.type === 'face' &&
        definition.source.faceReference !== undefined
    );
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
  onFace = false
): SectionSourcePlane {
  const { origin, normal } = plane;
  return {
    status: 'resolved',
    basis: {
      origin: [origin.x, origin.y, origin.z],
      normal: [normal.x, normal.y, normal.z]
    },
    ...(onFace ? { onFace: true as const } : {})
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
  // A face resolver can change the sign when the normal crosses the seed's
  // hemisphere. A cut inherits that ambiguity from a picked face, a sketch
  // on it, or a datum offset from it. Keep the cut's side and use the
  // rebuilt plane's origin. Authored frames carry the cut as they turn.
  const basis = plane.onFace
    ? facing(plane.basis, section.basis?.normal)
    : plane.basis;
  const atPlane: SectionViewSettings = {
    ...section,
    plane: nearestSectionAxis(basis.normal),
    basis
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

/**
 * `basis` with its normal turned toward `shown`, the cut's normal on screen,
 * where the two point apart. A face is found with the sense it was picked
 * with: one turned past square to that (a body's rotation edited from 89°
 * to 91°) comes back reversed, and the cut would swap the side it keeps.
 */
function facing(
  basis: SectionPlaneBasis,
  shown: SectionPlaneBasis['normal'] | undefined
): SectionPlaneBasis {
  const [x, y, z] = basis.normal;
  if (!shown || x * shown[0] + y * shown[1] + z * shown[2] >= 0) return basis;
  const reversed = (value: number) => (value === 0 ? 0 : -value);
  return {
    origin: basis.origin,
    normal: [reversed(x), reversed(y), reversed(z)]
  };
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
