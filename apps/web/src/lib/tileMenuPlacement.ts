/**
 * Where a library tile's menu stands. It used to open upward over its card
 * and was then pushed down until it fitted the shelf, which on the first row
 * put "Move to trash" exactly under the pointer that had just pressed ⋯: a
 * double-click trashed the project. The menu now never covers the control
 * that opened it.
 */
export interface MenuBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface MenuPlacement {
  left: number;
  top: number;
}

/** Between the opener and the menu it opens, in CSS pixels. */
export const TILE_MENU_GAP_PX = 4;

/**
 * Below the opener with the right edges aligned; above it when only that
 * side has room; beside it when neither has. Opened by a right-click
 * (`point`), it stands at the pointer instead, folding back over it at the
 * shelf's right or bottom edge as the system's own menus do.
 */
export function placeTileMenu({
  width,
  height,
  opener,
  bounds,
  point
}: {
  width: number;
  height: number;
  opener: MenuBox;
  /** What the menu must stay inside: the part of the shelf on screen. */
  bounds: MenuBox;
  point?: { x: number; y: number } | null;
}): MenuPlacement {
  const clampLeft = (left: number) =>
    Math.max(bounds.left, Math.min(left, bounds.right - width));
  const clampTop = (top: number) =>
    Math.max(bounds.top, Math.min(top, bounds.bottom - height));
  if (point) {
    return {
      left: clampLeft(
        point.x + width <= bounds.right ? point.x : point.x - width
      ),
      top: clampTop(
        point.y + height <= bounds.bottom ? point.y : point.y - height
      )
    };
  }
  const left = clampLeft(opener.right - width);
  const below = opener.bottom + TILE_MENU_GAP_PX;
  if (below + height <= bounds.bottom) return { left, top: below };
  const above = opener.top - TILE_MENU_GAP_PX - height;
  if (above >= bounds.top) return { left, top: above };
  const before = opener.left - TILE_MENU_GAP_PX - width;
  return {
    left:
      before >= bounds.left
        ? before
        : Math.min(opener.right + TILE_MENU_GAP_PX, bounds.right - width),
    top: clampTop(below)
  };
}
