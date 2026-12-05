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
  // the same plane named, so it wins too.
  if (
    ghost !== null &&
    ghostPlaneTakesPick(ghost, face) &&
    ghost < plane - Math.max(1e-6, 1e-4 * ghost)
  ) {
    return 'ghost';
  }
  if (datumDistance < sketchDistance) return 'datum';
  if (sketchDistance < Infinity) return 'sketch';
  return 'face';
}
