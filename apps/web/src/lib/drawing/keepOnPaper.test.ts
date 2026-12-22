import type { DrawingView } from '@openzcad/shared';
import { describe, expect, it } from 'vitest';
import { carriedViewIds, keepViewOnPaper } from './keepOnPaper';

// A3 landscape: 420 × 297 mm.
const sheet = { paper: { size: 'A3', orientation: 'landscape' } } as const;

describe('keepViewOnPaper', () => {
  const from = { x: 100, y: 100 };
  const own = { x: 70, y: 80, width: 60, height: 40 };

  it('leaves a move that stays on the paper as it was asked', () => {
    expect(keepViewOnPaper(sheet, own, [], from, { x: 200, y: 150 })).toEqual({
      centerMm: { x: 200, y: 150 },
      stopped: null
    });
  });

  it('stops the outline, not the centre, at the paper’s edge', () => {
    expect(keepViewOnPaper(sheet, own, [], from, { x: 900, y: 150 })).toEqual({
      centerMm: { x: 390, y: 150 },
      stopped: 'x'
    });
    expect(keepViewOnPaper(sheet, own, [], from, { x: 200, y: -40 })).toEqual({
      centerMm: { x: 200, y: 20 },
      stopped: 'y'
    });
  });

  it('holds the views it carries on the paper too', () => {
    // A Right view 200 mm along: it meets the edge first.
    const right = { x: 280, y: 80, width: 40, height: 40 };
    expect(
      keepViewOnPaper(sheet, own, [right], from, { x: 390, y: 100 }).centerMm
    ).toEqual({ x: 200, y: 100 });
  });

  it('holds only the moved view when they cannot all fit', () => {
    const far = { x: 500, y: 80, width: 40, height: 40 };
    expect(
      keepViewOnPaper(sheet, own, [far], from, { x: 900, y: 100 }).centerMm
    ).toEqual({ x: 390, y: 100 });
  });

  it('never pulls a view already past an edge, and lets it come back', () => {
    const past = { x: 380, y: 80, width: 60, height: 40 };
    const at = { x: 410, y: 100 };
    // Moving it up leaves its X alone; further out is refused.
    expect(keepViewOnPaper(sheet, past, [], at, { x: 410, y: 120 })).toEqual({
      centerMm: { x: 410, y: 120 },
      stopped: null
    });
    expect(keepViewOnPaper(sheet, past, [], at, { x: 500, y: 100 })).toEqual({
      centerMm: { x: 410, y: 100 },
      stopped: 'x'
    });
    expect(
      keepViewOnPaper(sheet, past, [], at, { x: 300, y: 100 }).centerMm
    ).toEqual({ x: 300, y: 100 });
  });

  it('lets a view larger than the paper go where it is put', () => {
    const wide = { x: -200, y: 80, width: 600, height: 40 };
    expect(
      keepViewOnPaper(sheet, wide, [], from, { x: 300, y: 100 }).centerMm
    ).toEqual({ x: 300, y: 100 });
  });
});

describe('carriedViewIds', () => {
  const view = (viewId: string, extra: object = {}) =>
    ({ viewId, ...extra }) as unknown as DrawingView;

  it('names projected views and straight sections, down the chain', () => {
    const views = [
      view('front'),
      view('right', { parentViewId: 'front' }),
      view('a', { section: { sourceViewId: 'right' } }),
      view('free', { section: { sourceViewId: 'front', frame: {} } }),
      view('iso')
    ];
    expect([
      ...carriedViewIds(views, 'front' as DrawingView['viewId'])
    ]).toEqual(['right', 'a']);
    expect(carriedViewIds(views, 'iso' as DrawingView['viewId']).size).toBe(0);
  });
});
