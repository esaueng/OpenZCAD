/**
 * What a DXF export says when the file holds a curve as straight segments.
 *
 * DXF R12 has LINE, ARC and CIRCLE but no ellipse or spline, so the
 * exporters write those as sampled polylines and count them
 * (`sampledCurveCount` in the kernel adapter). The geometry can be exact on
 * screen, an exact section or a planar face, and still be chords in the
 * file, so every DXF export that writes one says so in the same words
 * (#2349, #2833): the section, the face outline, the CNC layout and the
 * flat pattern. The flat pattern's SVG draws the same sampled outline as
 * straight path segments, so its save says so too (#2845).
 */
export const SAMPLED_CURVES_NOTE =
  'Curved edges are written as straight segments.';

/** The note, with its leading space, when the export sampled any curve. */
export function sampledCurvesNote(sampledCurves: number | undefined): string {
  return (sampledCurves ?? 0) > 0 ? ` ${SAMPLED_CURVES_NOTE}` : '';
}
