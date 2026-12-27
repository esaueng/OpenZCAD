import { describe, expect, it } from 'vitest';
import {
  drawingSheetError,
  type BodyId,
  type DrawingSheet,
  type DrawingSheetId,
  type DrawingView,
  type DrawingViewId
} from '@openzcad/shared';
import type { ComposedView } from '../apps/web/src/lib/drawing/sheetPage';
import {
  sectionLineFromDrag,
  sectionSourceAt,
  sectionSourceRefusal,
  sectionSourceRefusalAt
} from '../apps/web/src/lib/drawing/sectionTool';

/**
 * #2222: the section tool decides at the press whether a view may take a
 * section line, by the rule the sheet validator holds the placed section
 * to. A drag across an auxiliary or detail view used to draw the full
 * section preview and was refused only on placement, with a status that
 * began with the sheet's internal ID.
 */

const sheetId = 'dsht_section_source' as DrawingSheetId;
const bodyId = 'body_1' as BodyId;
const id = (name: string) => `dvw_${name}` as DrawingViewId;
const s = Math.SQRT1_2;

const front: DrawingView = {
  viewId: id('front'),
  orientation: 'front',
  bodyIds: [bodyId],
  centerMm: { x: 100, y: 100 },
  hiddenLines: false
};
/** Seen square to an inclined edge of the front, as the auxiliary tool makes. */
const auxiliary: DrawingView = {
  viewId: id('aux'),
  orientation: 'front',
  bodyIds: [bodyId],
  centerMm: { x: 300, y: 250 },
  hiddenLines: false,
  auxiliary: {
    sourceViewId: id('front'),
    label: 'A',
    direction: { x: s, y: 0, z: -s },
    x: { x: s, y: 0, z: s }
  }
};
const detail: DrawingView = {
  viewId: id('detail'),
  orientation: 'front',
  bodyIds: [bodyId],
  centerMm: { x: 300, y: 60 },
  hiddenLines: false,
  detail: {
    sourceViewId: id('front'),
    label: 'B',
    center: { u: 0, v: 0 },
    radius: 4,
    scale: { numerator: 2, denominator: 1 }
  }
};
const iso: DrawingView = {
  viewId: id('iso'),
  orientation: 'iso',
  bodyIds: [bodyId],
  centerMm: { x: 60, y: 250 },
  hiddenLines: false
};

function sheetOf(views: DrawingView[]): DrawingSheet {
  return {
    sheetId,
    name: 'Sections',
    paper: { size: 'A3', orientation: 'landscape' },
    scale: { numerator: 1, denominator: 1 },
    projectionAngle: 'third',
    titleBlock: {},
    source: { fingerprint: 'test' },
    views
  };
}

const base = [front, auxiliary, detail, iso];

/** Each view drawn as a 20 × 10 model box around its centre. */
function composed(views: readonly DrawingView[]): ComposedView[] {
  return views.map((view) => ({
    view,
    projection: {
      visible: [],
      hidden: [],
      bounds: { minU: -10, maxU: 10, minV: -5, maxV: 5 }
    }
  }));
}

/**
 * A section cut from `source`: aligned (a top view above it, on its side
 * for third angle) or free.
 */
function sectionFrom(source: DrawingView, free: boolean): DrawingView {
  return {
    viewId: id('section'),
    orientation: free ? source.orientation : 'top',
    bodyIds: [bodyId],
    centerMm: free
      ? { x: 360, y: 160 }
      : { x: source.centerMm.x, y: source.centerMm.y + 80 },
    hiddenLines: false,
    section: {
      sourceViewId: source.viewId,
      label: 'C',
      depth: 0,
      ...(free
        ? {
            // In the front's (x, z) page, a 45° line seen along (1, 0, −1).
            frame: {
              direction: { x: s, y: 0, z: -s },
              x: { x: s, y: 0, z: s }
            }
          }
        : {})
    }
  };
}

describe('section source eligibility (#2222)', () => {
  it('draws the base sheet without error', () => {
    expect(drawingSheetError(sheetOf(base))).toBeNull();
  });

  it('refuses at the press exactly the sources the sheet refuses on placement', () => {
    const views = composed(base);
    const sheet = sheetOf(base);
    for (const source of base) {
      const startable =
        sectionSourceAt(
          sheet,
          views,
          [source.centerMm.x, source.centerMm.y],
          'mm'
        )?.view.viewId === source.viewId;
      expect(startable).toBe(sectionSourceRefusal(source) === null);
      // A view the press accepts takes an aligned and a free section the
      // sheet stores; one it refuses takes neither, for that reason, so no
      // preview is drawn that placement would then throw away.
      for (const free of [false, true]) {
        const error = drawingSheetError(
          sheetOf([...base, sectionFrom(source, free)])
        );
        expect({ view: source.viewId, free, error }).toEqual({
          view: source.viewId,
          free,
          error: startable
            ? null
            : `Drawing sheet ${sheetId} has a section that cannot be cut from its source view.`
        });
      }
    }
    // The front is the one principal source here.
    expect(sectionSourceRefusal(front)).toBeNull();
  });

  it('refuses a press on an auxiliary or detail view with a message naming it', () => {
    const views = composed(base);
    const sheet = sheetOf(base);
    const at = (view: DrawingView): [number, number] => [
      view.centerMm.x,
      view.centerMm.y
    ];
    expect(sectionSourceAt(sheet, views, at(auxiliary), 'mm')).toBeNull();
    expect(sectionSourceAt(sheet, views, at(detail), 'mm')).toBeNull();
    expect(sectionSourceRefusalAt(sheet, views, at(auxiliary), 'mm')).toBe(
      'View A is an auxiliary view; sections are cut only from a front, top or side view. Start the line on one.'
    );
    expect(sectionSourceRefusalAt(sheet, views, at(detail), 'mm')).toBe(
      'Detail B is a detail view; sections are cut only from a front, top or side view. Start the line on one.'
    );
    expect(sectionSourceRefusalAt(sheet, views, at(iso), 'mm')).toBe(
      'The isometric view looks along no model axis; sections are cut only from a front, top or side view. Start the line on one.'
    );
    // Off every view, where to start.
    expect(sectionSourceRefusalAt(sheet, views, [5, 5], 'mm')).toBe(
      'Start the section line inside a front, top or side view.'
    );
    // No refusal carries an internal sheet or view ID.
    for (const view of base) {
      const refusal = sectionSourceRefusalAt(sheet, views, at(view), 'mm');
      expect(refusal).not.toMatch(/dsht_|dvw_/);
    }
  });

  it('names a section, an exploded and a custom view in their refusals', () => {
    const section = sectionFrom(front, false);
    expect(sectionSourceRefusal(section)).toBe(
      'Section C-C is a section view; sections are cut only from a front, top or side view. Start the line on one.'
    );
    expect(sectionSourceRefusal({ ...front, exploded: true })).toBe(
      'The front view is drawn exploded; sections are cut from the assembled parts. Start the line on a view that is not exploded.'
    );
    expect(
      sectionSourceRefusal({
        ...iso,
        customFrame: {
          direction: { x: 0, y: 1, z: 0 },
          x: { x: 1, y: 0, z: 0 }
        }
      })
    ).toBe(
      'A custom view looks along no model axis; sections are cut only from a front, top or side view. Start the line on one.'
    );
  });

  it('still starts a line on a principal view an auxiliary view overlaps', () => {
    const overlapping = { ...auxiliary, centerMm: { ...front.centerMm } };
    const views = composed([overlapping, front]);
    const sheet = sheetOf([front, overlapping]);
    expect(
      sectionSourceAt(sheet, views, [front.centerMm.x, front.centerMm.y], 'mm')
        ?.view.viewId
    ).toBe(front.viewId);
  });

  it('takes a line started just outside a view, from the nearest one', () => {
    const right: DrawingView = {
      ...front,
      viewId: id('right'),
      orientation: 'right',
      centerMm: { x: 130, y: 100 }
    };
    const views = composed([front, right, iso]);
    const sheet = sheetOf([front, right, iso]);
    const at = (x: number, y: number) =>
      sectionSourceAt(sheet, views, [x, y], 'mm')?.view.viewId;
    // The front ends at x 110 and the right view starts at 120.
    expect(at(81, 100)).toBe(front.viewId);
    expect(at(79, 100)).toBeUndefined();
    expect(at(113, 100)).toBe(front.viewId);
    expect(at(118, 100)).toBe(right.viewId);
    // In a view that takes no section, a near one does not stand in for it.
    const crowded = [{ ...iso, centerMm: { x: 85, y: 100 } }, front];
    expect(
      sectionSourceAt(sheetOf(crowded), composed(crowded), [80, 100], 'mm')
    ).toBeNull();

    const drag = (start: [number, number], end: [number, number]) =>
      sectionLineFromDrag(sheet, views[0]!, start, end, 'mm');
    // From beside the view across it: a cut at that height.
    expect(drag([82, 102], [118, 102])).toMatchObject({
      axis: 'horizontal',
      at: 2
    });
    // Along under the view, or past its corner: no cut.
    expect(drag([90, 92], [110, 92])).toBeNull();
    expect(drag([88, 90], [82, 96])).toBeNull();
    expect(drag([88, 92], [96, 100])).toMatchObject({ axis: 'free' });
  });
});
