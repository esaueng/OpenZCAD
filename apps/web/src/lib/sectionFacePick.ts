import type {
  GeometryBodyRepresentation,
  TopologySelection
} from '@openzcad/shared';
import { nearestSectionAxis } from '@openzcad/viewport/section-plane';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { faceSketchAttachment } from './faceSketchAttachment';
import { sectionSliderStep, snapSectionOffset } from './sectionAxisRange';

/** The status line while a section pick is armed. */
export const SECTION_PICK_PROMPT = 'Section: click a flat face · Esc cancels';

/** The status line for a pick that has no plane to cut on. */
export const SECTION_PICK_REFUSAL = 'Pick a flat face or a plane';

type PickedBody = Pick<
  GeometryBodyRepresentation,
  'bodyId' | 'name' | 'topology'
>;

export type SectionFacePick =
  { ok: true; section: SectionViewSettings } | { ok: false; reason: string };

/**
 * The cut a click on a flat face makes: on the face's own plane, with the
 * face's OUTWARD normal as the plane's, so the clip takes away the outside
 * and keeps the material behind the face. It starts one slider step inside
 * the face, where it cuts the body; at the face itself it would only touch
 * it.
 *
 * The face is named by the same reference a sketch on it stores (an
 * associative schema-v5 face, or a fixed frame on a face a rebuild cannot
 * find again), so a later rebuild can resolve the plane anew. The stored
 * `basis` is the plane as picked, and `plane` the canonical axis nearest its
 * normal, for a client that reads only that.
 *
 * Lengths are those of the geometry on screen; `range` is the slider's span
 * along the normal for a cut there (null when it cuts nothing on screen).
 */
export function sectionCutOnFace(
  selection: TopologySelection,
  body: PickedBody | undefined,
  range: (section: SectionViewSettings) => { min: number; max: number } | null
): SectionFacePick {
  const refused = { ok: false, reason: SECTION_PICK_REFUSAL } as const;
  if (selection.kind !== 'face' || !body?.topology) return refused;
  const faces = body.topology.faces;
  const index = faces.findIndex(
    (candidate) =>
      (selection.topologyId !== undefined &&
        candidate.topologyId === selection.topologyId) ||
      (selection.hash !== undefined && candidate.hash === selection.hash)
  );
  const face = index >= 0 ? faces[index] : undefined;
  if (!face) return refused;
  const attachment = faceSketchAttachment({
    bodyId: body.bodyId,
    pickedHash: selection.hash ?? face.hash,
    face
  });
  if (!attachment.ok) return refused;
  const { origin, zAxis } = attachment.planeRef.frame;
  const normal = [zAxis.x, zAxis.y, zAxis.z] as const;
  const atFace: SectionViewSettings = {
    plane: nearestSectionAxis(normal),
    source: {
      kind: 'reference',
      ref: attachment.planeRef,
      label: `Face ${index + 1} · ${body.name}`
    },
    basis: { origin: [origin.x, origin.y, origin.z], normal },
    offset: 0
  };
  const span = range(atFace);
  if (!span) return refused;
  const step = sectionSliderStep(span);
  return {
    ok: true,
    section: { ...atFace, offset: snapSectionOffset(-step, span, step) }
  };
}
