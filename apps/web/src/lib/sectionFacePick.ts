import type {
  GeometryBodyRepresentation,
  TopologySelection
} from '@openzcad/shared';
import {
  nearestSectionAxis,
  sectionOffsetRange,
  sectionPlaneGeometry,
  type SectionVector3
} from '@openzcad/viewport/section-plane';
import type { SectionViewSettings } from '@openzcad/viewport/types';
import { faceSketchAttachment } from './faceSketchAttachment';
import { sectionSliderStep, snapSectionOffset } from './sectionAxisRange';

/** The status line while a section pick is armed. */
export const SECTION_PICK_PROMPT =
  'Section: click a flat face or a plane · Esc cancels';

/** Why a pick cannot arm with no body on screen to cut. */
export const SECTION_PICK_NOTHING =
  'Nothing to cut yet · add or show a body first.';

/** The status line for a pick that has no plane to cut on. */
export const SECTION_PICK_REFUSAL = 'Pick a flat face or a plane';

/** Why a pick cannot arm while the hand holds a handle mid-drag. */
export const SECTION_PICK_DRAGGING =
  'Let go of the handle, then pick the section plane.';

/** What decides whether Pick can arm, as App reads it. */
export interface SectionPickState {
  /** A body on screen to cut. */
  cuttable: boolean;
  /** Assemble's viewport, which takes every primary click for its picks. */
  assemble: boolean;
  /** A handle's drag under way (the interaction's `dragging` phase). */
  dragging: boolean;
  /**
   * Something else owns the model's clicks: a tool, a command, Measure, a
   * sketch, a re-pick, a Move or a comment being placed.
   */
  busy: boolean;
}

/**
 * Why Pick cannot arm now, or null. The panel's Pick, the compact tray's and
 * the palette's row all give this reason.
 */
export function sectionPickRefusal(state: SectionPickState): string | null {
  if (!state.cuttable) return SECTION_PICK_NOTHING;
  if (state.assemble) return 'Pick a section plane in Build or View.';
  // Arming stands the extrude's arrow and the face, edge and radius handles
  // down, but not one the hand holds: its drag kept the pointer, changed
  // the preview under the pick and wrote a value on release.
  if (state.dragging) return SECTION_PICK_DRAGGING;
  return state.busy
    ? 'Finish or cancel what is open, then pick the section plane.'
    : null;
}

/**
 * Whether a primitive face's resize holds the pointer, after the viewer
 * reports a drag starting or ending. Only the face's resize counts: every
 * other handle's drag shows as its operation's `dragging` phase, and a
 * Move's as the open Move, so another pointer's drag ending (a radius
 * handle let go with a finger still on a face) cannot clear it. `teardown`:
 * the scene went away under a drag still held, which lets go of it.
 */
export function faceResizeHeld(
  held: boolean,
  dragging: boolean,
  source?: 'move' | 'face' | 'teardown'
): boolean {
  if (source === 'face') return dragging;
  if (source === 'teardown') return false;
  return held;
}

/**
 * The status line's text for an armed pick, or null to leave the line as
 * it is. `miss`: a click that hit nothing, which keeps the pick armed.
 * In the compact View tray the stage stands its own prompt, with Cancel,
 * so arming clears the line rather than say it twice, and a miss leaves
 * the line alone: a tap on nothing took the last tap's refusal down
 * before its dwell.
 */
export function sectionPickStatus(
  compactStage: boolean,
  miss: boolean
): string | null {
  if (!compactStage) return SECTION_PICK_PROMPT;
  return miss ? null : '';
}

type PickedBody = Pick<
  GeometryBodyRepresentation,
  'bodyId' | 'name' | 'topology'
> & { mesh?: { vertices: ArrayLike<number> } };

export type SectionFacePick =
  { ok: true; section: SectionViewSettings } | { ok: false; reason: string };

/**
 * The cut a click on a flat face makes: on the face's own plane, with the
 * face's OUTWARD normal as the plane's, so the clip takes away the outside
 * and keeps the material behind the face. It starts one slider step inside
 * the face, where it cuts the body; at the face itself it would only touch
 * it. A step is a two-hundredth of the whole model's span along the normal,
 * so on a body thinner than two steps there (a plate beside a large part, or
 * one turned oblique to the axes) the cut starts halfway through the picked
 * body instead, off the slider's grid, rather than past its far side.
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
  const depth = bodyDepthBehind(atFace, body);
  const offset =
    depth !== null && depth / 2 < step
      ? Math.max(span.min, -depth / 2)
      : snapSectionOffset(-step, span, step);
  return { ok: true, section: { ...atFace, offset } };
}

/**
 * How far the picked body's mesh reaches behind the face's plane, along the
 * inward normal; null without a mesh to measure (a reference-only mesh) or
 * with none of it behind the face.
 */
function bodyDepthBehind(
  section: SectionViewSettings,
  body: PickedBody
): number | null {
  const vertices = body.mesh?.vertices;
  if (!vertices || vertices.length < 3) return null;
  const range = sectionOffsetRange(
    sectionPlaneGeometry(section),
    meshPoints(vertices)
  );
  return range && range.min < 0 ? -range.min : null;
}

function* meshPoints(vertices: ArrayLike<number>): Iterable<SectionVector3> {
  for (let index = 0; index + 2 < vertices.length; index += 3) {
    yield [vertices[index]!, vertices[index + 1]!, vertices[index + 2]!];
  }
}
