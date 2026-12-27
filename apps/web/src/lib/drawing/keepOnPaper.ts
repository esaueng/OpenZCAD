import {
  drawingPaperMm,
  type DrawingSheet,
  type DrawingView
} from '@openzcad/shared';

export interface PageBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * The views a move of `viewId` carries along on its shared axis, as
 * `updateDrawingView` does: those projected from it and its straight
 * sections, and theirs in turn. A free section (v91) stays where it is.
 */
export function carriedViewIds(
  views: readonly DrawingView[],
  viewId: DrawingView['viewId']
): Set<DrawingView['viewId']> {
  const carried = new Set<DrawingView['viewId']>();
  const visit = (base: DrawingView['viewId']) => {
    for (const view of views) {
      if (view.viewId === viewId || carried.has(view.viewId)) continue;
      const follows =
        view.parentViewId === base ||
        (view.section?.sourceViewId === base && !view.section.frame);
      if (!follows) continue;
      carried.add(view.viewId);
      visit(view.viewId);
    }
  };
  visit(viewId);
  return carried;
}

/**
 * Where a moved view's centre may go so that its outline (`own`), and those
 * of the views it carries (`carried`), stay on the paper (J13). The boxes are
 * the page boxes where the views stand now, about the centre `from`. Views
 * that together do not fit across the paper hold only the moved one, and a
 * view already past an edge may stay there but goes no further, so an edit
 * of one coordinate never pulls the other. `stopped` names the axis held
 * back, so the move can say it met the edge.
 */
export function keepViewOnPaper(
  sheet: Pick<DrawingSheet, 'paper'>,
  own: PageBox,
  carried: readonly PageBox[],
  from: { x: number; y: number },
  to: { x: number; y: number }
): { centerMm: { x: number; y: number }; stopped: 'x' | 'y' | null } {
  const paper = drawingPaperMm(sheet.paper);
  const axis = (key: 'x' | 'y', size: 'width' | 'height'): number => {
    const span = (boxes: readonly PageBox[]) => ({
      low: Math.min(...boxes.map((box) => box[key])) - from[key],
      high: Math.max(...boxes.map((box) => box[key] + box[size])) - from[key]
    });
    const page = paper[size];
    const fits = (at: { low: number; high: number }) =>
      at.high - at.low <= page;
    const all = span([own, ...carried]);
    const held = fits(all) ? all : span([own]);
    if (!fits(held)) return to[key];
    return Math.min(
      Math.max(page - held.high, from[key]),
      Math.max(Math.min(-held.low, from[key]), to[key])
    );
  };
  const centerMm = { x: axis('x', 'width'), y: axis('y', 'height') };
  const past = (key: 'x' | 'y') => Math.abs(centerMm[key] - to[key]) > 0.05;
  return { centerMm, stopped: past('x') ? 'x' : past('y') ? 'y' : null };
}
