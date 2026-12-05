import { ghostPlaneTakesPick } from './planePickerRig';

/** What an armed section pick's click lands on (see `sectionPickTarget`). */
export type SectionPickTarget = 'ghost' | 'datum' | 'sketch' | 'face';

/**
 * Which of the planes under one click an armed section pick takes, from
 * each one's distance along the ray (null where the ray meets none).
 * `face` is the nearest face, from the faces-only stack.
 */
export function sectionPickTarget(hits: {
  ghost: number | null;
  face: { kind: string; distance: number } | null;
  sketch: number | null;
  datum: number | null;
}): SectionPickTarget {
  const { ghost, face, sketch, datum } = hits;
  // A profile on the face it was drawn on is level with it: within the
  // pick's depth tolerance the sketch is what was clicked.
  const sketchDistance =
    sketch !== null && (!face || sketch <= face.distance * (1 + 1e-6) + 1e-6)
      ? sketch
      : Infinity;
  // A datum plane only where it stands in front of the model: its hidden
  // part is drawn dashed behind the faces that hide it.
  const datumDistance =
    datum !== null && (!face || datum < face.distance) ? datum : Infinity;
  const plane = Math.min(sketchDistance, datumDistance);
  // A ghost plane wins through faces (see ghostPlaneTakesPick), but not
  // through a sketch's profile or a datum plane in front of it: those are
  // what the click meant. One level with the ghost, on its own plane, is
  // the same plane named, so it wins too. Level means within the ray's
  // float roundoff, a millionth of the distance: a coarser share of it let
  // the camera's distance alone decide a plane a few hundredths of a
  // millimetre behind the ghost.
  if (
    ghost !== null &&
    ghostPlaneTakesPick(ghost, face) &&
    ghost < plane - Math.max(1e-6, 1e-6 * ghost)
  ) {
    return 'ghost';
  }
  if (datumDistance < sketchDistance) return 'datum';
  if (sketchDistance < Infinity) return 'sketch';
  return 'face';
}

/**
 * An extrude's drag handles while a section pick may be armed: none then,
 * since the pick reads the next click on the model, and a drag on a selected
 * profile's arrow (or its command's other handles) changed the extrude's
 * preview under it. App stands the face, edge and radius handles down the
 * same way.
 */
export function extrudeHandlesWhilePicking<Region, Command>(
  handles: { region: Region | null; command: Command | undefined },
  sectionPlanePick: boolean
): { region: Region | null; command: Command | undefined } {
  return sectionPlanePick ? { region: null, command: undefined } : handles;
}
