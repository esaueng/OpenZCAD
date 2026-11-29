/*
 * I05 two-point scale: where a click on the shown picture lands in source
 * pixels, and where a picked source pixel is drawn back. Both read the
 * picture's content box, never its border box: a bordered preview mapped by
 * its border box put each pick a border's width off and scaled the image
 * by border box ÷ content box (120.408 mm for 120 mm in #2339), an error
 * that changed with the inspector's width.
 */

/** The border plus padding on each side of an element, in CSS px. */
export interface BoxInsets {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const NO_INSETS: BoxInsets = { left: 0, top: 0, right: 0, bottom: 0 };

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** The element's border and padding as its computed style lays them out. */
export function contentInsetsOf(element: Element): BoxInsets {
  const style = getComputedStyle(element);
  return {
    left: px(style.borderLeftWidth) + px(style.paddingLeft),
    top: px(style.borderTopWidth) + px(style.paddingTop),
    right: px(style.borderRightWidth) + px(style.paddingRight),
    bottom: px(style.borderBottomWidth) + px(style.paddingBottom)
  };
}

/**
 * The source pixel under a click. `box` is the element's border box
 * (`getBoundingClientRect`); the picture fills only its content box. A
 * click on the border clamps to the picture's edge. Null when the content
 * box has no area.
 */
export function picturePointAt(
  box: Pick<DOMRect, 'left' | 'top' | 'width' | 'height'>,
  insets: BoxInsets,
  clientX: number,
  clientY: number,
  pixelWidth: number,
  pixelHeight: number
): { x: number; y: number } | null {
  const width = box.width - insets.left - insets.right;
  const height = box.height - insets.top - insets.bottom;
  if (!(width > 0) || !(height > 0)) return null;
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return {
    x: clamp((clientX - box.left - insets.left) / width) * pixelWidth,
    y: clamp((clientY - box.top - insets.top) / height) * pixelHeight
  };
}

/**
 * CSS `left`/`top` for a marker on a source pixel, positioned in a wrapper
 * whose box is the picture's border box: the inset plus the fraction of
 * the content box, so it stays on that pixel at any shown width.
 */
export function pictureMarkerPosition(
  point: { x: number; y: number },
  insets: BoxInsets,
  pixelWidth: number,
  pixelHeight: number
): { left: string; top: string } {
  const along = (fraction: number, before: number, after: number) =>
    `calc(${before}px + ${fraction * 100}% - ${(before + after) * fraction}px)`;
  return {
    left: along(point.x / pixelWidth, insets.left, insets.right),
    top: along(point.y / pixelHeight, insets.top, insets.bottom)
  };
}
