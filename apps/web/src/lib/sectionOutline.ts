import type { ExactSectionPlane } from '@openzcad/kernel-adapter/exact';
import {
  resolveExportUnits,
  type BodyId,
  type ExportUnits,
  type GeometryBodyRepresentation,
  type ProjectDocument
} from '@openzcad/shared';
import {
  sectionBasisGeometry,
  sectionCutPoint,
  sectionPlaneGeometry,
  type SectionPlaneGeometry
} from '@openzcad/viewport/section-plane';
import type { GeometryWorkerApi } from '../hooks/useGeometryWorker';
import type { MeasurementViewportAnnotation } from './measurements';
import { SAMPLED_CURVES_NOTE, sampledCurvesNote } from './dxfSampledCurves';
import { formatMeasuredQuantity } from './model';
import { sectionName } from './sectionPlaneLabels';
import type {
  ExactSectionRegionDisplay,
  SectionViewSettings
} from '@openzcad/viewport';

type SectionOutlineReport = Awaited<
  ReturnType<GeometryWorkerApi['sectionOutline']>
>;

/**
 * The section view has two geometries behind it. While the plane moves, the
 * viewport clips the display mesh and caps it — an approximation, and the
 * only one fast enough to drag. At rest, the kernel's own section replaces
 * it: section curves, a measured area, and the only form of it that may be
 * exported. That section is exact only where the kernel kept the curves: it
 * cuts round faces into straight chords, and a section holding any is shown
 * and exported as the approximation it is.
 *
 * This module is reached lazily (the viewer bar imports it, the workspace
 * imports it inside the handler that needs it) so the launcher chunk carries
 * none of it.
 */
export type SectionOutlineState =
  | { kind: 'clipping' }
  | { kind: 'computing' }
  | {
      /**
       * The KERNEL's section is on screen. Whether it is exact is
       * `boundary`'s to say, not this tag's.
       */
      kind: 'exact';
      regions: ExactSectionRegionDisplay[];
      /**
       * The cut areas of `regions` (one per solid) added up, in document
       * units squared. It is the area of material only while one solid is
       * cut: solids that overlap in the cut each count the shared patch
       * (#2352), and no exact union of their sections is computed.
       */
      area: number;
      /**
       * `exact` only when every region's outline is the solid's own curves.
       * `approximate` when any holds straight chords across a curve: the
       * outline is then a polygon and `area` a polygon's area. How far off
       * is not known: the adapter certifies no bound, so none is carried.
       * `checking` while the outline is on screen and its curved edges are
       * still being checked ({@link resolveSectionBoundary}): not exact yet,
       * and never shown as exact.
       */
      boundary: 'exact' | 'approximate' | 'checking';
      /** With `checking`: the adapter's token that settles the check. */
      boundaryToken?: string;
      /**
       * Bodies on screen the plane passed by without cutting — counted as
       * BODIES. The kernel reports per solid, and one body can hold several
       * (a multi-solid STEP import does), so a plane that cuts one solid of
       * a body and misses another must not read as a body that is not cut.
       */
      missed: number;
      /**
       * Bodies on screen the plane DOES cut and the kernel could not
       * section exactly — again as BODIES, one entry however many of its
       * solids refused. These are what stops the drawing: the export writes
       * every cut body or none, so one of these makes the section
       * unexportable however many other bodies came out exact. A body with
       * both kinds of refusal counts here, never as `missed`.
       */
      unsectioned: number;
    }
  | { kind: 'refused'; detail: string };

/**
 * What an exact section is a section OF: one document, and the bodies of it
 * that are on screen.
 *
 * The two travel as ONE value because they are one decision and have come
 * apart once already. The viewport draws a preview document's bodies while
 * `doc` stays the live one; a list taken from the viewport and a document
 * taken from the workspace then describe different models, and the adapter
 * has no geometry for half the names it is given. Anything that asks a
 * question about what is on screen takes this, never a document and a list
 * as two arguments.
 *
 * `document` is nullable because the workspace has none before the first
 * project opens; there is nothing to section then and nothing is asked.
 */
export interface SectionSource {
  readonly document: ProjectDocument | null;
  /**
   * The bodies of `document` the viewport is showing. Hiding and isolating
   * are device-local view state the document never sees, so this cannot be
   * derived from `document` — it has to be carried.
   */
  readonly bodyIds: readonly BodyId[];
}

/**
 * Geometry the viewport draws that no document built: an approximate
 * stand-in, put up while something is being tried out and drawn in front of
 * the bodies it `replaces` — which are hidden for as long as it is up.
 *
 * The parameter preview is one today. Whatever is added next is one too: to
 * be drawn at all it has to reach the viewport through `ViewportGeometry`,
 * and reaching it through here is what keeps the section honest about it
 * without the section ever learning its name.
 */
export interface ViewportStandIn {
  /** Bodies of the document this is drawn instead of. */
  readonly replaces: readonly BodyId[];
}

/**
 * THE answer to "what is the viewport drawing?" — one value, built once,
 * read by the viewer's own props and by everything that asks a question
 * about what is on screen.
 *
 * It exists because that question was answered twice, independently, and
 * the two answers came apart three times: first when a published preview
 * document replaced the live one, then when a parameter edit nobody had
 * applied hid the live bodies and drew a candidate in their place, then when
 * the Move gizmo posed a body's mesh straight into the scene — each time
 * with the section still describing the document underneath. All three were
 * the same defect. A re-derivation of "what is on screen" is the defect;
 * there is one derivation, and this is it.
 *
 * The first two fields are DECLARED by the workspace: it knows it swapped
 * the document, it knows it put a stand-in up. The third is OBSERVED, by the
 * viewport, from the objects it is about to draw — because the third
 * instance declared nothing, and a fourth mechanism is under no obligation
 * to either.
 */
export interface ViewportGeometry<S extends ViewportStandIn = ViewportStandIn> {
  /**
   * The document whose exact build the viewport draws. Null before the
   * first project opens.
   */
  readonly document: ProjectDocument | null;
  /** The bodies of `document` on screen: consumed and hidden ones dropped. */
  readonly bodies: GeometryBodyRepresentation[];
  /** Every stand-in currently drawn over that build; null or empty when none. */
  readonly standIns: S[] | null;
  /**
   * Bodies the viewport reported it is NOT drawing where the document built
   * them: moved or turned by the Move gizmo, resized by a face drag, hidden
   * under something else — whatever did it.
   *
   * This one is not declared by the mechanism that caused it. The viewer
   * reads it off the body objects it is about to draw (`DrawnBodyReport` in
   * `@openzcad/viewport`) and reports it back, which is why a mechanism that
   * poses a mesh without telling anyone still lands here. Everything above
   * is what the workspace SAYS it is drawing; this is what the frame DID.
   */
  readonly drawnElsewhere: readonly string[];
}

/**
 * Every field of {@link ViewportGeometry} that {@link sectionSourceOf} reads.
 *
 * Adding a field to `ViewportGeometry` without adding it here stops this
 * file compiling, so a new way of putting geometry on screen cannot arrive
 * through this value while the section quietly keeps describing the old one —
 * which is exactly how the first two instances of this defect shipped. The
 * compiler cannot tell whether a new field CHANGES what is drawn, so it
 * insists on being told: read it in `sectionSourceOf`, or name it here with
 * the reason it makes no difference to what a section is a section of.
 */
type SectionReadViewportField =
  'document' | 'bodies' | 'standIns' | 'drawnElsewhere';

/** True only while `sectionSourceOf` reads every field of the value. */
export type SectionReadsEveryViewportField =
  Exclude<keyof ViewportGeometry, SectionReadViewportField> extends never
    ? true
    : false;

/**
 * Fails to typecheck — `Type 'true' is not assignable to type 'false'` — the
 * moment a `ViewportGeometry` field goes unclassified above.
 */
export const sectionReadsEveryViewportField: SectionReadsEveryViewportField = true;

/**
 * What an exact section of this viewport would be a section OF.
 *
 * One rule, deliberately not a list of cases: a section describes the
 * document the viewport is drawing, and while any stand-in is up, or any
 * body of it is drawn somewhere else, the viewport is not drawing that
 * document's geometry. So there is nothing to section exactly, and nothing
 * to export — `document` comes back null and both the section and
 * `writeSectionDxf` fail closed on it.
 *
 * Refusing on `standIns` rather than on the parameter preview by name is
 * half the point; refusing on `drawnElsewhere` — what the viewport reports
 * it actually drew — is the other half, and the half that does not depend on
 * a future mechanism remembering to declare itself.
 */
/**
 * The bodies on screen exactly as `bodies` built them: not covered by a
 * stand-in and not reported drawn elsewhere. Anything placed against a
 * body's own geometry — a measurement label beside its face — may only
 * trust these; for the rest the geometry it would read is not what is drawn.
 */
export function bodiesDrawnAsBuilt(view: ViewportGeometry): Set<BodyId> {
  const replaced = new Set<string>([
    ...(view.standIns ?? []).flatMap((standIn) => standIn.replaces),
    ...view.drawnElsewhere
  ]);
  return new Set(
    view.bodies
      .map((body) => body.bodyId)
      .filter((bodyId) => !replaced.has(bodyId))
  );
}

/**
 * Measurement annotations as this drawing may place them: a label keeps the
 * box of the face it measures only while that face's body is drawn as
 * built. Under a parameter stand-in or a Move pose the box describes
 * geometry that is not on screen, so the label falls back to standing
 * outside the whole model. Unchanged annotations keep their identity.
 *
 * `posed`: the bodies an assembly at rest draws elsewhere, where the
 * annotations already stand (`measurementsAtRest`), so their boxes hold.
 */
export function measurementAnnotationsOnScreen(
  annotations: MeasurementViewportAnnotation[],
  view: ViewportGeometry,
  posed?: { has(bodyId: BodyId): boolean }
): MeasurementViewportAnnotation[] {
  if (!annotations.some((annotation) => annotation.extent)) {
    return annotations;
  }
  const asBuilt = bodiesDrawnAsBuilt(
    posed
      ? {
          ...view,
          drawnElsewhere: view.drawnElsewhere.filter(
            (bodyId) => !posed.has(bodyId as BodyId)
          )
        }
      : view
  );
  const placed = annotations.map((annotation) => {
    if (!annotation.extent || asBuilt.has(annotation.extent.bodyId)) {
      return annotation;
    }
    const { extent: _offScreen, ...rest } = annotation;
    return rest;
  });
  return placed.every((annotation, index) => annotation === annotations[index])
    ? annotations
    : placed;
}

export function sectionSourceOf(view: ViewportGeometry): SectionSource {
  // Destructured, not read field by field, so this reads as what it is: the
  // whole of what the viewport is drawing, every field of it accounted for
  // (see `SectionReadsEveryViewportField`).
  const { document, bodies, standIns, drawnElsewhere } = view;
  // One rule for both channels, because they are one question. A stand-in is
  // the workspace declaring that something else is on screen; `drawnElsewhere`
  // is the viewport reporting that something else is on screen. Either way the
  // document's own geometry is not what the user is looking at, so there is
  // nothing to section exactly and nothing to export.
  const drawingTheDocument = !standIns?.length && drawnElsewhere.length === 0;
  return {
    document: drawingTheDocument ? document : null,
    bodyIds: bodies.map((body) => body.bodyId)
  };
}

/**
 * The section state this drawing may show.
 *
 * An exact section is a section of a document's own geometry. While a
 * stand-in is drawn over that geometry, or a body of it is drawn somewhere
 * else, the viewport is not showing it — so the cut curves would float
 * beside a shape of a different size or in the empty space a moved body has
 * left, the rail would report the old area as exact, and the DXF button
 * would stay lit over a drawing of a model nobody is looking at. All three
 * come down together here, from the same one reading of the same one value
 * that decides what may be sectioned at all.
 */
export function sectionOutlineFor(
  view: ViewportGeometry,
  outline: SectionOutlineState
): SectionOutlineState {
  return sectionSourceOf(view).document ? outline : { kind: 'clipping' };
}

/**
 * One line for the rail: which section is on screen, and what it measures.
 * `approximate` is the kernel's section with chords where curves belong —
 * never reported as `exact`.
 */
export interface SectionOutlineStatus {
  kind: SectionOutlineState['kind'] | 'approximate' | 'checking';
  /** Everything there is to say, in one sentence. */
  detail: string;
  /**
   * The line the panel shows: the measurement alone. Left out, it is
   * `detail`.
   */
  headline?: string;
  /**
   * The rest of `detail`, a sentence each, which the panel keeps one tap
   * away under the headline.
   */
  notes?: readonly string[];
}

/**
 * The cutting plane behind a section view, in document space. The viewport
 * clips with the negated normal (it throws away the half above the offset);
 * the kernel is asked about the plane itself, which has no near or far side.
 */
export function sectionPlaneSpec(
  section: SectionViewSettings
): ExactSectionPlane {
  return sectionPlaneSpecFor(sectionPlaneGeometry(section), section.offset);
}

/** {@link sectionPlaneSpec} for a plane given as an origin and unit normal. */
export function sectionPlaneSpecFor(
  geometry: SectionPlaneGeometry,
  offset: number
): ExactSectionPlane {
  return {
    origin: sectionCutPoint(geometry, offset),
    normal: geometry.normal
  };
}

/** What the panel says of a cut left lying on the face it was picked from. */
export const SECTION_ON_PICKED_FACE_DETAIL =
  'The cut lies on the picked face · move it into the body.';

/** What a refusal is about, beyond the kernel's report. */
export interface SectionRefusalContext {
  /**
   * The cut sits on the face it was picked from (offset 0): the plane only
   * touches the body there, so the kernel finds nothing to section.
   */
  onPickedFace?: boolean;
}

/**
 * Whether `section` is a cut on a picked face, left at the face itself: its
 * offset is zero, to the roundoff of the face's own coordinates.
 */
export function sectionOnPickedFace(section: SectionViewSettings): boolean {
  const { source } = section;
  if (
    source?.kind !== 'reference' ||
    (source.ref.type !== 'face' && source.ref.type !== 'frame')
  ) {
    return false;
  }
  const geometry = sectionBasisGeometry(section);
  if (!geometry || !Number.isFinite(section.offset)) return false;
  const scale = Math.max(1, ...geometry.origin.map((value) => Math.abs(value)));
  return Math.abs(section.offset) <= 1e-9 * scale;
}

/**
 * The section panel's sentence for a cut with no exact section.
 *
 * The adapter's refusal messages are diagnostics — "the kernel's
 * cross-section area (720.0000) disagrees with the tessellated witness
 * (576.2842) by more than 0.8641" — and the panel read them out to people
 * who cannot act on a witness or a tolerance. The panel says what it means
 * for them instead, and quotes no number that is not exact: the label above
 * already says there is no exact section, and the disabled DXF button says
 * there is no drawing.
 *
 * It still says WHY, in the model's own terms, rather than one sentence for
 * every refusal: the demos' holes, bosses and fillets all stopped the exact
 * cut, and "can only be shown approximately" left no way to tell that a
 * plane moved clear of them would cut exactly.
 */
export function sectionRefusalDetail(
  refusal:
    | (Pick<SectionOutlineReport['refusals'][number], 'reason'> &
        Partial<Pick<SectionOutlineReport['refusals'][number], 'message'>>)
    | undefined,
  context: SectionRefusalContext = {}
): string {
  // A cut left on the face it was picked from only grazes the body: say
  // which way to move it rather than that it misses.
  if (
    context.onPickedFace &&
    (refusal === undefined ||
      refusal.reason === 'plane-misses-body' ||
      refusal.reason === 'empty-section')
  ) {
    return SECTION_ON_PICKED_FACE_DETAIL;
  }
  switch (refusal?.reason) {
    case undefined:
      return 'The section plane does not cut any body.';
    case 'plane-misses-body':
      return 'The section plane does not pass through this body.';
    case 'area-mismatch':
      return 'Area is approximate for this cut.';
    case 'kernel-refused':
      return ROUND_FACE_REFUSAL.test(refusal.message ?? '')
        ? 'Approximate near a hole, boss or fillet. Move the plane off round faces for an exact cut.'
        : 'Exact sectioning failed for this body, so the cut is shown approximately.';
    case 'empty-section':
      return 'The plane only touches this body, so the cut is shown approximately.';
    case 'non-planar-section':
      return 'The cut came back curved, which a flat drawing cannot hold, so it is shown approximately.';
    case 'wire-order-unverified':
      return 'The outline of this cut could not be checked, so it is shown approximately.';
    case 'unknown-body':
      return 'A body on screen is still being rebuilt, so the cut is shown approximately until it is.';
    default:
      return 'This cut can only be shown approximately.';
  }
}

/**
 * The paired kernel's refusals for a cut through a cylindrical face: along
 * its axis ("cylindrical section parallel to axis requires authoritative cap
 * clipping") or across a band broken by holes ("cylindrical section requires
 * a complete two-rim band without holes"). Holes, bosses and fillets are all
 * cylinders, so these are the ones a part meets most.
 */
const ROUND_FACE_REFUSAL = /\bcylindrical section\b/i;

/**
 * The refusal the panel explains: one that stops the exact section, ahead of
 * a body the plane simply misses, which costs nothing.
 */
function leadingRefusal(
  refusals: SectionOutlineReport['refusals']
): SectionOutlineReport['refusals'][number] | undefined {
  return (
    refusals.find((refusal) => refusal.reason !== 'plane-misses-body') ??
    refusals[0]
  );
}

/** What the viewport should show for one kernel section report. */
export function sectionOutlineFromReport(
  report: SectionOutlineReport,
  context: SectionRefusalContext = {}
): SectionOutlineState {
  if (report.regions.length === 0) {
    return {
      kind: 'refused',
      detail: sectionRefusalDetail(leadingRefusal(report.refusals), context)
    };
  }
  // A plane that simply misses a body is an ordinary section; a body it cuts
  // and the kernel could not section is not. Only the second kind decides
  // whether there is a drawing to export.
  //
  // Both are counted over BODIES, not over the kernel's per-solid outcomes.
  // A body can hold several solids — a multi-solid STEP import is one body
  // in the model tree — so a plane through one solid of such a body with the
  // others clear of it produces a region AND a `plane-misses-body` refusal
  // for the same body. Counting refusals would then tell the user a body is
  // "not cut here" while pointing at its own cross-section.
  const unsectionedBodies = new Set(
    report.refusals
      .filter((refusal) => refusal.reason !== 'plane-misses-body')
      .map((refusal) => refusal.bodyId)
  );
  const cutBodies = new Set(report.regions.map((region) => region.bodyId));
  const missedBodies = new Set(
    report.refusals
      .filter(
        (refusal) =>
          refusal.reason === 'plane-misses-body' &&
          !cutBodies.has(refusal.bodyId) &&
          !unsectionedBodies.has(refusal.bodyId)
      )
      .map((refusal) => refusal.bodyId)
  );
  // Anything but a region that says `exact` is approximate — a report from
  // an adapter that does not say is not taken for one that checked. A region
  // whose check was deferred is not exact YET: the section is `checking`
  // until the check comes back, unless a settled region already makes it
  // approximate, which no check can undo.
  const settledApproximate = report.regions.some(
    (region) => region.boundary !== 'exact' && !region.boundaryPending
  );
  const pending =
    !settledApproximate &&
    report.boundaryCheck !== undefined &&
    report.regions.some((region) => region.boundaryPending);
  const boundary: 'exact' | 'approximate' | 'checking' = pending
    ? 'checking'
    : report.regions.every((region) => region.boundary === 'exact')
      ? 'exact'
      : 'approximate';
  return {
    kind: 'exact',
    regions: report.regions.map((region) => ({
      bodyId: region.bodyId,
      positions: region.positions,
      indices: region.indices,
      loops: region.loops
    })),
    area: report.regions.reduce((total, region) => total + region.area, 0),
    boundary,
    ...(pending ? { boundaryToken: report.boundaryCheck.token } : {}),
    missed: missedBodies.size,
    unsectioned: unsectionedBodies.size
  };
}

/**
 * Whether the DXF export can write this section.
 *
 * `exportSectionDxf` fails closed: any refusal other than the plane missing
 * a body aborts the whole drawing rather than quietly leaving that body's
 * material out of it. So the button that calls it has to be shut in exactly
 * that case — an export button that is live and always fails is worse than
 * no button, and the message it fails with is about a tessellated witness
 * the user has never heard of.
 */
export function sectionOutlineExportable(
  outline: SectionOutlineState
): boolean {
  return outline.kind === 'exact' && outline.unsectioned === 0;
}

/**
 * The cut area in words. The kernel sections each SOLID, one region apiece,
 * and the area is their sum, so a patch two solids share counts twice
 * whether the solids are two bodies (#2352: three bodies sharing a 2.17 mm²
 * patch read 13.43 mm² "of material" over 9.10 mm² of plane) or two solids
 * of one imported body. Only one solid's section is its material; a sum
 * over several says what it is, true whether or not they overlap. No exact
 * union is computed, so no covered area is claimed.
 */
function sectionAreaText(
  outline: Extract<SectionOutlineState, { kind: 'exact' }>,
  units: string
): string {
  const quantity = `${formatMeasuredQuantity(outline.area)} ${units}²`;
  const solids = outline.regions.length;
  return solids > 1
    ? `${quantity} summed over ${solids} solids (overlapping regions count more than once)`
    : `${quantity} of material`;
}

/** The cut area alone, for the panel's one line. */
function sectionAreaHeadline(
  outline: Extract<SectionOutlineState, { kind: 'exact' }>,
  units: string
): string {
  const quantity = `${formatMeasuredQuantity(outline.area)} ${units}²`;
  const solids = outline.regions.length;
  return solids > 1
    ? `${quantity} over ${solids} solids`
    : `${quantity} of material`;
}

function sentence(text: string): string {
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.…]$/.test(text) ? '' : '.'}`;
}

export function describeSectionOutline(
  outline: SectionOutlineState,
  units: string
): SectionOutlineStatus {
  if (outline.kind === 'exact') {
    const notes: string[] = [];
    if (outline.unsectioned > 0) {
      // Say why the export is shut in the same breath as the count, so the
      // disabled button is never unexplained.
      notes.push(
        `${outline.unsectioned} ${outline.unsectioned === 1 ? 'body has' : 'bodies have'} no exact section, so there is no drawing to export`
      );
    }
    if (outline.missed > 0) {
      notes.push(
        `${outline.missed} ${outline.missed === 1 ? 'body is' : 'bodies are'} not cut here`
      );
    }
    const area = sectionAreaText(outline, units);
    const headline = sectionAreaHeadline(outline, units);
    // The panel's notes: the same facts as `detail`, each its own line.
    const panelNotes = [
      ...(outline.regions.length > 1
        ? ['Overlapping regions count more than once.']
        : []),
      ...notes.map(sentence)
    ];
    if (outline.boundary === 'checking') {
      // Not exact until the check says so: quoted as "about", like an
      // approximate one, and never labelled exact meanwhile.
      return {
        kind: 'checking',
        detail: `${[`About ${area}`, ...notes].join(', ')}. Checking the curved edges…`,
        headline: `About ${headline} · checking curved edges…`,
        notes: panelNotes
      };
    }
    if (outline.boundary !== 'exact') {
      // The number is a polygon's area, so it is never quoted bare: it is
      // "about", and the sentence after it says why. No tolerance follows —
      // none can be certified, and one that understates is worse than none.
      return {
        kind: 'approximate',
        detail: `${[`About ${area}`, ...notes].join(', ')}. Curved edges are cut as straight segments.`,
        headline: `About ${headline}`,
        notes: ['Curved edges are cut as straight segments.', ...panelNotes]
      };
    }
    return {
      kind: 'exact',
      detail: [area, ...notes].join(', '),
      headline,
      notes: panelNotes
    };
  }
  if (outline.kind === 'refused') {
    return { kind: 'refused', detail: outline.detail };
  }
  if (outline.kind === 'computing') {
    return { kind: 'computing', detail: 'Sectioning the exact geometry…' };
  }
  return {
    kind: 'clipping',
    detail:
      'Rough cut from the screen mesh. Release the slider for the exact section.'
  };
}

/**
 * Ask for one exact section of exactly what is on screen, and turn the
 * answer into viewport state.
 *
 * It takes the viewport's geometry, never a `SectionSource` a caller built:
 * a section of anything but what is on screen is the defect this whole file
 * keeps being fixed for, and the way to stop writing it is to leave no call
 * site able to say what is being sectioned.
 *
 * Staleness is the caller's: an exact section belongs to one plane
 * position, one model version and one set of visible bodies, and by the time
 * a large part has been sectioned the user may have moved on from any of
 * them. The caller holds a token across the await and drops an answer that
 * is no longer about what is on screen, and aborts `signal` so a request
 * still queued in the worker is never computed at all.
 */
export async function resolveSectionOutline(
  geometry: Pick<GeometryWorkerApi, 'sectionOutline'>,
  view: ViewportGeometry,
  section: SectionViewSettings,
  signal?: AbortSignal
): Promise<SectionOutlineState> {
  const source = sectionSourceOf(view);
  if (!source.document) {
    return { kind: 'clipping' };
  }
  try {
    return sectionOutlineFromReport(
      await geometry.sectionOutline(
        source.document,
        sectionPlaneSpec(section),
        [...source.bodyIds],
        // The outline first; its curved edges are checked after it is on
        // screen (`resolveSectionBoundary`).
        { ...(signal ? { signal } : {}), deferBoundaryCheck: true }
      ),
      { onPickedFace: sectionOnPickedFace(section) }
    );
  } catch (error) {
    return {
      kind: 'refused',
      detail:
        error instanceof Error ? error.message : 'The exact section failed.'
    };
  }
}

/**
 * The section with its deferred boundary check settled: `exact` only when
 * the adapter checked every region and found each one exact. A check that
 * could not be run (a newer section, a changed model) or did not answer for
 * every region leaves it `approximate` — an unchecked boundary is never
 * reported exact. Any state but a `checking` one is returned as it is.
 */
export function sectionOutlineWithBoundary(
  outline: SectionOutlineState,
  boundaries: readonly ('exact' | 'approximate')[] | null
): SectionOutlineState {
  if (outline.kind !== 'exact' || outline.boundary !== 'checking') {
    return outline;
  }
  const { boundaryToken: _settled, ...rest } = outline;
  const exact =
    boundaries !== null &&
    boundaries.length === outline.regions.length &&
    boundaries.every((boundary) => boundary === 'exact');
  return { ...rest, boundary: exact ? 'exact' : 'approximate' };
}

/**
 * Settle a `checking` section's curved edges on the document it was cut
 * from, once its outline is on screen. Staleness is the caller's, exactly as
 * for {@link resolveSectionOutline}: it holds its token across the await and
 * aborts `signal` when the cut moves on. A failed check answers
 * `approximate`, never `exact`.
 */
export async function resolveSectionBoundary(
  geometry: Pick<GeometryWorkerApi, 'sectionBoundary'>,
  view: ViewportGeometry,
  outline: SectionOutlineState,
  signal?: AbortSignal
): Promise<SectionOutlineState> {
  if (outline.kind !== 'exact' || outline.boundary !== 'checking') {
    return outline;
  }
  const source = sectionSourceOf(view);
  if (!source.document || outline.boundaryToken === undefined) {
    return sectionOutlineWithBoundary(outline, null);
  }
  try {
    return sectionOutlineWithBoundary(
      outline,
      await geometry.sectionBoundary(
        source.document,
        outline.boundaryToken,
        signal ? { signal } : undefined
      )
    );
  } catch {
    return sectionOutlineWithBoundary(outline, null);
  }
}

/** What an exact section request reads and sets in the workspace. */
export interface ExactSectionHost {
  geometry: Pick<GeometryWorkerApi, 'sectionOutline' | 'sectionBoundary'>;
  setSectionOutline(next: SectionOutlineState): void;
  /** The workspace's section token, read as it is after each await. */
  readonly sectionTokenRef: { readonly current: number };
  /** The request still waiting in the worker, if any. */
  readonly sectionRequestAbortRef: { current: AbortController | null };
  /** The token of the request a restored cut made, if one is pending. */
  readonly restoredSectionRequestTokenRef: { readonly current: number | null };
  /** The project whose kept cut is waiting to be restored. */
  readonly pendingSectionRestoreRef: { current: string | null };
}

/**
 * The workspace's exact-section request, once this module has loaded: the
 * outline, then its curved edges, each set only while `token` is still the
 * workspace's and `request` has not been aborted.
 *
 * This lived inline in `App.tsx` after its `import()` of this module; it
 * runs here, loaded at that same point, so the entry chunk stays under its
 * size budget (scripts/report-bundle-sizes.mjs). The workspace still takes
 * the token and swaps the abort controller before the `import()`.
 */
export async function settleExactSection(
  host: ExactSectionHost,
  view: ViewportGeometry,
  section: SectionViewSettings,
  token: number,
  request: AbortController
): Promise<void> {
  if (request.signal.aborted) return;
  if (!sectionSourceOf(view).document) {
    // Nothing on screen has an exact section to ask for — a stand-in is
    // drawn over the model. The clipped preview stays and says so, rather
    // than announcing a section that is not being computed.
    return;
  }
  host.setSectionOutline({ kind: 'computing' });
  const current = () =>
    token === host.sectionTokenRef.current && !request.signal.aborted;
  try {
    const next = await resolveSectionOutline(
      host.geometry,
      view,
      section,
      request.signal
    );
    if (!current()) return;
    if (
      host.restoredSectionRequestTokenRef.current === token &&
      host.pendingSectionRestoreRef.current === view.document?.projectId
    ) {
      host.pendingSectionRestoreRef.current = null;
    }
    host.setSectionOutline(next);
    // The outline is on screen; its curved edges are checked after it,
    // under the same token and signal, and it reads "Checking" until then.
    const settled = await resolveSectionBoundary(
      host.geometry,
      view,
      next,
      request.signal
    );
    if (settled !== next && current()) host.setSectionOutline(settled);
  } finally {
    if (host.sectionRequestAbortRef.current === request) {
      host.sectionRequestAbortRef.current = null;
    }
  }
}

/**
 * Write the kernel's section — never the display caps — as a DXF drawing,
 * narrating both ends of it through `announce` (the status line). A section
 * with chords where curves belong is written as those chords, and the
 * announcement says so; so is an exact curve the file can only hold as
 * chords, as the exporter counts them (#2349).
 *
 * It applies `sectionOutlineExportable` itself rather than trusting a
 * caller to: the exporter refuses a body it cannot section exactly rather
 * than dropping it from the drawing, and that refusal reads as a kernel
 * diagnostic, not as something to put in front of a user. The button is
 * shut in that state; this is the same gate for a call that did not come
 * from the button.
 *
 * Like the section itself it takes the viewport's geometry and derives its
 * source from that, so the drawing is of the model on screen by
 * construction rather than by a caller getting it right.
 */
export async function writeSectionDxf(
  geometry: Pick<GeometryWorkerApi, 'exportModel'>,
  view: ViewportGeometry,
  section: SectionViewSettings,
  outline: SectionOutlineState,
  save: (fileName: string, format: 'dxf', text: string) => Promise<boolean>,
  stem: string,
  announce: (message: string) => void,
  exportUnits: ExportUnits = 'mm'
): Promise<void> {
  const source = sectionSourceOf(view);
  if (!source.document || !sectionOutlineExportable(outline)) {
    return;
  }
  const fileName = `${stem}-section.dxf`;
  announce('Exporting the section as DXF…');
  try {
    // The same document and the same bodies the exact section on screen was
    // cut from. A drawing of a different set from the one the user is
    // looking at is a drawing of something they never saw.
    const result = await geometry.exportModel(
      'dxf',
      source.document,
      [...source.bodyIds],
      {
        section: sectionPlaneSpec(section),
        units: resolveExportUnits(exportUnits, source.document.units)
      }
    );
    if (!('text' in result)) {
      throw new Error('The DXF export returned no text.');
    }
    const saved = await save(fileName, 'dxf', result.text);
    // #2349: an exact section can still hold a curve the file has no entity
    // for (an ellipse, a spline), which the exporter writes as chords and
    // counts. That is said whatever the boundary is: the badge is about the
    // cut, this is about the file.
    const boundary = outline.kind === 'exact' ? outline.boundary : 'exact';
    const curves =
      sampledCurvesNote(result.sampledCurves) ||
      (boundary === 'approximate'
        ? ` ${SAMPLED_CURVES_NOTE}`
        : boundary === 'checking'
          ? ' Curved edges may be written as straight segments.'
          : '');
    announce(
      saved
        ? `Exported the ${sectionName(section)} section to ${fileName}.${curves}`
        : 'DXF export cancelled.'
    );
  } catch (error) {
    announce(
      error instanceof Error ? error.message : 'Section DXF export failed.'
    );
  }
}
