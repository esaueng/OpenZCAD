import type {
  DrawingAnnotationId,
  DrawingSheet,
  UnitSystem
} from '@openzcad/shared';
import type {
  AnnotationBodies,
  AnnotationResolution,
  HoleCalloutLookup
} from './annotations';
import {
  drawingAssistantDigest,
  type DrawingAssistantSource
} from './assistantContext';
import { planAutoDimensions } from './autoDimension';
import type { ComposedView } from './sheetPage';

/**
 * The Draw sheet as the workspace hands it to the assistant (D06 slice E).
 * Its digest, the check its proposals must pass and its auto-dimension
 * request read the sheet's hole callouts alike (#3201), as the sheet,
 * Dimension Check and the Auto-dimension button do: reading them in one
 * and not another makes them disagree over a tapped bore's callout.
 */
export function drawingAssistantSource(input: {
  sheet: DrawingSheet;
  /** The drawn views. */
  views: readonly ComposedView[];
  bodies: AnnotationBodies;
  units: UnitSystem;
  /** Every view drawn from the model the sheet is fenced to. */
  ready: boolean;
  holeCallouts?: HoleCalloutLookup;
  /**
   * The sheet's annotations as the sheet shows them broken (#3172), read
   * when the digest is first built; absent, the digest resolves them.
   */
  resolutions?: () => ReadonlyMap<DrawingAnnotationId, AnnotationResolution>;
}): DrawingAssistantSource {
  const { sheet, views, bodies, units, ready, holeCallouts } = input;
  let digest: ReturnType<typeof drawingAssistantDigest> | null = null;
  return {
    sheetId: sheet.sheetId,
    ready,
    bodies,
    units,
    holeCallouts,
    digest: () =>
      (digest ??= drawingAssistantDigest({
        sheet,
        views,
        bodies,
        units,
        ready,
        ...(ready && input.resolutions
          ? { resolutions: input.resolutions() }
          : {}),
        holes: holeCallouts
      })),
    // The assistant's auto-dimension request runs the same generator as the
    // button, on the sheet's own annotations. Absent until every view is
    // drawn.
    ...(ready
      ? {
          autoDimension: () =>
            planAutoDimensions(
              sheet,
              views,
              bodies,
              units,
              undefined,
              holeCallouts
            )
        }
      : {})
  };
}
