/**
 * Where a surface stands against the compact stage, asked the same way by
 * everything that keeps clear of it: the camera's clear stage
 * (`fitFrame.ts`), the value chips and handles (`ModelViewer`) and the
 * inspection palette (`inspectPalette.ts`). Each had its own test, and they
 * disagreed: a tablet's tray, centred at the stage's foot, passed one of
 * them for a side sheet, and a tap on a face glided the model 300 px left
 * of it.
 */

type Rect = Pick<DOMRectReadOnly, 'left' | 'top' | 'right' | 'bottom'>;

/** The share of the stage's height a sheet beside it takes at least. */
const SIDE_MIN_HEIGHT_FRACTION = 0.6;
/** Beyond this share of its width a tall sheet covers the stage instead. */
const SIDE_MAX_WIDTH_FRACTION = 0.75;

/**
 * The side of `stage` a sheet stands at: most of its height and not most of
 * its width (a phone's sheet held landscape, an iPad's inspector). Null for
 * one along its foot, however far from the edges a centred tray starts, and
 * for one that covers it. The side is where the sheet's middle is: half the
 * screen wide (736 × 414), it starts exactly at the stage's middle.
 */
export function sheetSide(sheet: Rect, stage: Rect): 'left' | 'right' | null {
  const width =
    Math.min(sheet.right, stage.right) - Math.max(sheet.left, stage.left);
  const height =
    Math.min(sheet.bottom, stage.bottom) - Math.max(sheet.top, stage.top);
  if (
    !(width > 0) ||
    height < (stage.bottom - stage.top) * SIDE_MIN_HEIGHT_FRACTION ||
    width > (stage.right - stage.left) * SIDE_MAX_WIDTH_FRACTION
  ) {
    return null;
  }
  return (sheet.left + sheet.right) / 2 >= (stage.left + stage.right) / 2
    ? 'right'
    : 'left';
}
