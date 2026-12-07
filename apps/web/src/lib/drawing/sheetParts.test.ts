import { describe, expect, it } from 'vitest';
import { createProjectDocument } from '@openzcad/document-core';
import {
  toUserId,
  type BodyId,
  type DrawingAnnotation,
  type DrawingAnnotationId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingViewId
} from '@openzcad/shared';
import { drawingsListParts, sheetListsParts } from './sheetParts';

/**
 * #2805: Draw builds each assembly part's own configuration row only while
 * a sheet reads the BOM: a parts list, or a balloon numbered from it.
 */
function sheet(annotations: DrawingAnnotation[]): DrawingSheet {
  return {
    sheetId: 'dsht_one' as DrawingSheetId,
    name: 'Sheet 1',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'first',
    titleBlock: {},
    source: { fingerprint: 'v1:pending' },
    views: [],
    annotations
  };
}

const note: DrawingAnnotation = {
  annotationId: 'dann_note' as DrawingAnnotationId,
  kind: 'note',
  text: 'Deburr',
  placementMm: { x: 10, y: 10 }
};
const list: DrawingAnnotation = {
  annotationId: 'dann_list' as DrawingAnnotationId,
  kind: 'bom-table',
  placementMm: { x: 20, y: 120 }
};
const balloon: DrawingAnnotation = {
  annotationId: 'dann_balloon' as DrawingAnnotationId,
  kind: 'balloon',
  viewId: 'dvw_front' as DrawingViewId,
  leader: { bodyId: 'body_a' as BodyId, hash: 1 },
  componentId: 'c_a',
  placementMm: { x: 60, y: 30 }
};

describe('sheets that read the assembly BOM (#2805)', () => {
  it('names a parts list or a balloon, and nothing else', () => {
    expect(sheetListsParts(sheet([list]))).toBe(true);
    expect(sheetListsParts(sheet([balloon]))).toBe(true);
    expect(sheetListsParts(sheet([note]))).toBe(false);
    expect(sheetListsParts(sheet([]))).toBe(false);
    expect(sheetListsParts(null)).toBe(false);
  });

  it('asks for the rows only while some sheet reads the BOM', () => {
    const document = createProjectDocument('Rig', toUserId('user_parts'));
    expect(drawingsListParts(null)).toBe(false);
    expect(drawingsListParts(document)).toBe(false);
    expect(
      drawingsListParts({
        ...document,
        drawings: { sheets: [sheet([note]), sheet([balloon])] }
      })
    ).toBe(true);
    expect(
      drawingsListParts({ ...document, drawings: { sheets: [sheet([note])] } })
    ).toBe(false);
  });
});
