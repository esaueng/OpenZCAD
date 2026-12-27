/**
 * The touch workspace's floating inspection palette (U12, U13): where it
 * stands, whether it is folded to its one button, and whether tool names
 * show on demand or always.
 *
 * Each is a per-device habit, kept in this browser's storage only, as the
 * layout preference is (`layoutPreference.ts`): a phone and an iPad signed in
 * to the same account hold the palette in different places, and none of it
 * reaches the account or the project.
 */

import { sheetSide } from './stageRect';

/** Which touch frame the placement belongs to: each keeps its own. */
export type InspectPaletteFrame = 'phone' | 'tablet';

/**
 * Where the palette stands, as fractions of the room it can move in (0 at
 * the leading or top edge of that room, 1 at the trailing or bottom one),
 * so a turn or a narrower window keeps it on the same side and in reach.
 */
export interface InspectPalettePlacement {
  x: number;
  y: number;
  collapsed: boolean;
  /**
   * In the floating row, between Undo and Fit, rather than at x and y: a
   * phone's place for it until someone drags it onto the stage.
   */
  docked?: true;
}

export type ToolNamesMode = 'on-demand' | 'always';

export const INSPECT_PALETTE_STORAGE_KEY = 'openzcad.inspect-palette:v1';
export const TOOL_NAMES_STORAGE_KEY = 'openzcad.tool-names:v1';

/**
 * Where a palette nobody has moved stands: in a phone's floating row (its
 * x and y are where it opens above the row, and where it was kept before it
 * had a place there), and at an iPad's trailing edge, clear of the centred
 * tray. Upright on a phone it stood on the end of the model at rest, and on
 * the middle of it with any sheet up (the UI review).
 */
export const DEFAULT_INSPECT_PALETTE: Readonly<
  Record<InspectPaletteFrame, InspectPalettePlacement>
> = {
  phone: { x: 1, y: 1, collapsed: false, docked: true },
  tablet: { x: 1, y: 0.8, collapsed: false }
};

type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function defaultStorage(): PreferenceStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** A fraction in [0, 1]; anything else (NaN, a string) is null. */
function fraction(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  return Math.min(1, Math.max(0, value));
}

function placementFrom(
  value: unknown,
  fallback: InspectPalettePlacement
): InspectPalettePlacement {
  if (!value || typeof value !== 'object') return { ...fallback };
  const record = value as Record<string, unknown>;
  const x = fraction(record.x) ?? fallback.x;
  const y = fraction(record.y) ?? fallback.y;
  // Kept before the row had a place for it: one never dragged goes there.
  const docked =
    typeof record.docked === 'boolean'
      ? record.docked
      : fallback.docked === true && x === fallback.x && y === fallback.y;
  return {
    x,
    y,
    collapsed:
      typeof record.collapsed === 'boolean'
        ? record.collapsed
        : fallback.collapsed,
    ...(docked ? { docked: true as const } : {})
  };
}

type StoredPlacements = Record<InspectPaletteFrame, InspectPalettePlacement>;

function readPlacements(storage: PreferenceStorage | null): StoredPlacements {
  let parsed: unknown;
  try {
    const raw = storage?.getItem(INSPECT_PALETTE_STORAGE_KEY);
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  const record =
    parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {};
  return {
    phone: placementFrom(record.phone, DEFAULT_INSPECT_PALETTE.phone),
    tablet: placementFrom(record.tablet, DEFAULT_INSPECT_PALETTE.tablet)
  };
}

const listeners = new Set<() => void>();
/**
 * What this page last set. Storage can refuse the write (full, blocked,
 * private mode), and the palette still stays where it was put this visit.
 */
let sessionPlacements: StoredPlacements | null = null;
let sessionToolNames: ToolNamesMode | null = null;

function notify() {
  for (const listener of [...listeners]) listener();
}

/** The palette's placement for `frame` on this device. */
export function readInspectPalette(
  frame: InspectPaletteFrame,
  storage: PreferenceStorage | null = defaultStorage()
): InspectPalettePlacement {
  return (sessionPlacements ?? readPlacements(storage))[frame];
}

/**
 * Stores `frame`'s placement, leaving the other frame's as it was. Returns
 * whether storage took it; the page keeps the placement either way.
 */
export function writeInspectPalette(
  frame: InspectPaletteFrame,
  placement: InspectPalettePlacement,
  storage: PreferenceStorage | null = defaultStorage()
): boolean {
  const next: StoredPlacements = {
    ...(sessionPlacements ?? readPlacements(storage)),
    [frame]: placementFrom(
      { ...placement, docked: placement.docked === true },
      DEFAULT_INSPECT_PALETTE[frame]
    )
  };
  sessionPlacements = next;
  let stored = false;
  try {
    if (storage) {
      // Off the row is said outright: left out, one dragged to the corner
      // it used to start in would read as never moved.
      const said = ({ docked, ...rest }: InspectPalettePlacement) => ({
        ...rest,
        docked: docked === true
      });
      storage.setItem(
        INSPECT_PALETTE_STORAGE_KEY,
        JSON.stringify({ phone: said(next.phone), tablet: said(next.tablet) })
      );
      stored = true;
    }
  } catch {
    stored = false;
  }
  notify();
  return stored;
}

/** Whether tool names show on demand (the default) or always. */
export function readToolNames(
  storage: PreferenceStorage | null = defaultStorage()
): ToolNamesMode {
  if (sessionToolNames) return sessionToolNames;
  try {
    return storage?.getItem(TOOL_NAMES_STORAGE_KEY) === 'always'
      ? 'always'
      : 'on-demand';
  } catch {
    return 'on-demand';
  }
}

/**
 * Stores the tool-names choice. On demand removes the key, so a device that
 * never chose follows the default.
 */
export function writeToolNames(
  mode: ToolNamesMode,
  storage: PreferenceStorage | null = defaultStorage()
): boolean {
  sessionToolNames = mode;
  let stored = false;
  try {
    if (storage) {
      if (mode === 'always') storage.setItem(TOOL_NAMES_STORAGE_KEY, 'always');
      else storage.removeItem(TOOL_NAMES_STORAGE_KEY);
      stored = true;
    }
  } catch {
    stored = false;
  }
  notify();
  return stored;
}

/**
 * Calls `listener` when a placement or the tool-names choice changes on this
 * page or in another tab. Returns the unsubscribe.
 */
export function subscribeInspectPalette(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (
      event.key !== null &&
      event.key !== INSPECT_PALETTE_STORAGE_KEY &&
      event.key !== TOOL_NAMES_STORAGE_KEY
    ) {
      return;
    }
    // Another tab chose: its stored values win over this page's last ones.
    if (event.key !== TOOL_NAMES_STORAGE_KEY) sessionPlacements = null;
    if (event.key !== INSPECT_PALETTE_STORAGE_KEY) sessionToolNames = null;
    listener();
  };
  if (typeof window !== 'undefined') {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== 'undefined') {
      window.removeEventListener('storage', onStorage);
    }
  };
}

/** Forgets this page's choices; for tests. */
export function resetInspectPaletteForTests(): void {
  sessionPlacements = null;
  sessionToolNames = null;
  listeners.clear();
}

/** A rectangle in viewport pixels. */
export interface PaletteRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** What the palette must stay clear of, besides the room's own edges. */
export interface PaletteObstacles {
  /** The bottom sheet as drawn, or null while it is closed. */
  sheet: PaletteRect | null;
  /** The floating row of Undo, Fit and the chips, or null when empty. */
  controls: PaletteRect | null;
  /** A panel rail standing on the stage (the iPad's), or null. */
  rail: PaletteRect | null;
  /** The view cube and its neighbours, or null. */
  cube: PaletteRect | null;
}

/** The stage as the palette is placed on it (`arrangePalette`). */
export interface PaletteStage {
  room: PaletteRect;
  /** The gap in the floating row it can stand in (`rowSlot`), or null. */
  slot: PaletteRect | null;
  cube: PaletteRect | null;
  /** The modeling guide's card, or null. */
  guide: PaletteRect | null;
}

export interface PaletteArrangement {
  /** In the floating row, or standing free on the stage. */
  inRow: boolean;
  orientation: 'vertical' | 'horizontal';
  /** Folded to its button here, whatever was chosen: no room for its tools. */
  folded: boolean;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Gap kept between the palette and whatever it stands beside. */
export const PALETTE_GAP = 8;

/**
 * The compact workspace's controls floating over the stage: the palette,
 * its section bar, the row of Undo, Fit and the chips, and the header's.
 * They stand over the canvas but outside the viewer, so the viewer's value
 * chips (a new Box's Width, a face's offset) come out from under them as
 * they do from a panel: under the palette, the Width could be neither read
 * nor tapped (the iPhone audit, 18 Dec 2026). The sheet is measured with
 * the stage (`compactFootSheetRect`).
 */
export const COMPACT_STAGE_OBSTACLES =
  '.inspect-palette:not([hidden]), .inspect-section-bar:not([hidden]), .compact-stage-controls > *, .compact-header > *';

/**
 * Sent (bubbling) from the palette each time it is placed somewhere new: a
 * turn of the phone moves it after the viewer has drawn the frame for the
 * new size, so the viewer draws again to place its chips clear of it.
 */
export const INSPECT_PALETTE_PLACED_EVENT = 'openzcad:inspect-palette-placed';

/**
 * Those controls as measured, in viewport pixels, for the compact shell
 * that holds `canvas`: none in the regular shell, and none under a full
 * sheet, which leaves the stage inert.
 */
export function compactStageObstacleRects(canvas: Element): DOMRect[] {
  const shell = canvas.closest('.app-shell[data-shell="compact"]');
  if (!shell) return [];
  return [...shell.querySelectorAll<HTMLElement>(COMPACT_STAGE_OBSTACLES)]
    .filter((element) => !element.closest('[inert]'))
    .map((element) => element.getBoundingClientRect())
    .filter((rect) => rect.width > 0 && rect.height > 0);
}

/**
 * The room the palette can stand in: `room` (the stage layer, already inset
 * for the safe area) less the sheet, the floating row and a rail.
 *
 * A sheet beside the stage (`sheetSide`: a phone held landscape, an iPad's
 * inspector) ends the room at its leading edge; any other is under it, so
 * the room ends at its top. The floating row and the cube are handled the
 * same way by what they cover.
 */
export function paletteRoom(
  room: PaletteRect,
  obstacles: PaletteObstacles
): PaletteRect {
  const { top } = room;
  let { left, right, bottom } = room;
  const { sheet, controls, rail } = obstacles;
  if (sheet && sheet.bottom > sheet.top && sheet.right > sheet.left) {
    const side = sheetSide(sheet, room);
    if (side === 'right') right = Math.min(right, sheet.left - PALETTE_GAP);
    else if (side === 'left') left = Math.max(left, sheet.right + PALETTE_GAP);
    else bottom = Math.min(bottom, sheet.top - PALETTE_GAP);
  }
  if (controls && controls.bottom > controls.top) {
    bottom = Math.min(bottom, controls.top - PALETTE_GAP);
  }
  // A rail on the stage's leading edge, upright beside the model; the
  // phone's panel bar stands under the stage and leaves the room as it is.
  if (
    rail &&
    rail.bottom - rail.top > rail.right - rail.left &&
    rail.top < room.bottom &&
    rail.right < (room.left + room.right) / 2
  ) {
    left = Math.max(left, rail.right + PALETTE_GAP);
  }
  return { left, top, right, bottom };
}

/**
 * Where the palette's top-left corner goes for a placement, in viewport
 * pixels: the fractions spread across the room it can move in, then kept
 * out from over the cube. A room too small for the palette pins it to the
 * room's leading, top corner rather than running it off the screen.
 */
export function placePalette(
  placement: Pick<InspectPalettePlacement, 'x' | 'y'>,
  size: { width: number; height: number },
  room: PaletteRect,
  cube: PaletteRect | null = null
): { left: number; top: number } {
  const spanX = Math.max(0, room.right - room.left - size.width);
  const spanY = Math.max(0, room.bottom - room.top - size.height);
  let left = room.left + spanX * (fraction(placement.x) ?? 1);
  let top = room.top + spanY * (fraction(placement.y) ?? 1);
  if (cube && overlaps({ left, top, size }, cube)) {
    // Below the cube when the room goes on under it, else beside it.
    const below = cube.bottom + PALETTE_GAP;
    if (below + size.height <= room.bottom) top = below;
    else left = Math.max(room.left, cube.left - PALETTE_GAP - size.width);
  }
  return { left, top };
}

function overlaps(
  at: { left: number; top: number; size: { width: number; height: number } },
  rect: PaletteRect
): boolean {
  return (
    at.left < rect.right &&
    at.left + at.size.width > rect.left &&
    at.top < rect.bottom &&
    at.top + at.size.height > rect.top
  );
}

/**
 * The widest gap along the foot of the floating row (Undo at its start, a
 * chip and Fit at its end), where a phone's palette stands, or null for a
 * row without one. Whatever the row wraps above its foot (the sketch's
 * relations) leaves the gap as it is.
 */
export function rowSlot(
  row: PaletteRect | null,
  items: readonly PaletteRect[]
): PaletteRect | null {
  if (!row) return null;
  const foot = items
    .filter((item) => item.bottom >= row.bottom - 2)
    .sort((a, b) => a.left - b.left);
  if (foot.length === 0) return null;
  const top = Math.min(...foot.map((item) => item.top));
  let widest: PaletteRect | null = null;
  let left = row.left;
  for (const item of [...foot, null]) {
    const right = item ? item.left - PALETTE_GAP : row.right;
    if (right > left && (!widest || right - left > widest.right - widest.left))
      widest = { left, right, top, bottom: row.bottom };
    if (item) left = Math.max(left, item.right + PALETTE_GAP);
  }
  return widest;
}

/** The palette's padding round its buttons, off the row. */
const PALETTE_PAD = 4;
/** The gap between its buttons. */
const PALETTE_BUTTON_GAP = 2;

/** The palette's size for `count` buttons of `unit`, along or upright. */
function paletteSize(
  unit: number,
  count: number,
  along: boolean,
  inRow: boolean
): { width: number; height: number } {
  // The row's own buttons are its height: no padding of its own there.
  const pad = inRow ? 0 : 2 * PALETTE_PAD;
  const long = count * unit + (count - 1) * PALETTE_BUTTON_GAP + pad;
  const short = unit + pad;
  return along
    ? { width: long, height: short }
    : { width: short, height: long };
}

/**
 * Where the palette stands and how, the one answer for every state of the
 * stage: a phone's in the floating row, whole where the gap holds it and
 * folded to its button where a selection's chip leaves it less, and one
 * dragged onto the stage where it was put, upright where the stage is tall
 * enough and along it where it is not.
 *
 * Off the row it never stands over the cube, nor beside it, which on a
 * phone is the middle of the model: with no room under the cube, a phone's
 * goes to the row and an iPad's folds. A drag is the exception (`moving`):
 * it keeps its shape and follows the finger. `crowded` is a stage whose
 * section bar found no place beside the palette as it stands: it gives way
 * the same way. `raised` is the button it folded to for want of room,
 * tapped: it was asked for, so it always opens, along the stage where it
 * has no better place.
 */
export function arrangePalette(
  placement: InspectPalettePlacement,
  {
    unit,
    tools,
    frame,
    raised = false,
    moving = false,
    crowded = false
  }: {
    unit: number;
    /** How many buttons it holds, its grip among them. */
    tools: number;
    frame: InspectPaletteFrame;
    raised?: boolean;
    moving?: boolean;
    crowded?: boolean;
  },
  { room, slot, cube, guide }: PaletteStage
): PaletteArrangement {
  const inRow = (): PaletteArrangement | null => {
    if (!slot) return null;
    const whole = paletteSize(unit, tools, true, true);
    const room = slot.right - slot.left;
    const folded = placement.collapsed || room < whole.width;
    const size = folded ? paletteSize(unit, 1, true, true) : whole;
    if (room < size.width) return null;
    return {
      inRow: true,
      orientation: 'horizontal',
      folded,
      left: slot.right - size.width,
      top: slot.bottom - size.height,
      ...size
    };
  };
  const free = (folded: boolean): PaletteArrangement & { fits: boolean } => {
    const height = room.bottom - room.top;
    const upright = paletteSize(unit, tools, false, false);
    const along = !folded && height < upright.height;
    const size = folded
      ? paletteSize(unit, 1, false, false)
      : along
        ? paletteSize(unit, tools, true, false)
        : upright;
    const at = placePalette(placement, size, room, cube);
    const beside =
      cube !== null &&
      overlaps({ ...placePalette(placement, size, room), size }, cube) &&
      at.top < cube.bottom;
    // The guide's card comes and goes over the stage's foot: the palette
    // steps up over it, or gives way as it does to the cube.
    let hidden = false;
    if (guide && overlaps({ ...at, size }, guide)) {
      const above = guide.top - PALETTE_GAP - size.height;
      if (
        above >= room.top &&
        !(cube && overlaps({ left: at.left, top: above, size }, cube))
      )
        at.top = above;
      else hidden = true;
    }
    return {
      inRow: false,
      orientation: along ? 'horizontal' : 'vertical',
      folded,
      ...at,
      ...size,
      fits:
        !beside &&
        !hidden &&
        height >= size.height &&
        room.right - room.left >= size.width
    };
  };
  if (placement.docked && !raised) {
    const docked = inRow();
    if (docked) return docked;
  }
  const { fits, ...standing } = free(placement.collapsed);
  if (moving || (fits && !crowded)) return standing;
  if (raised && !placement.collapsed) {
    const size = paletteSize(unit, tools, true, false);
    // At the stage's foot, or over the guide's card where the stage goes on
    // above it: its buttons stay clear of the palette.
    const feet = guide ? [room.bottom, guide.top - PALETTE_GAP] : [room.bottom];
    const spots = feet.map((bottom) =>
      placePalette(placement, size, { ...room, bottom }, cube)
    );
    const at =
      spots.find((spot) => !guide || !overlaps({ ...spot, size }, guide)) ??
      spots[0]!;
    return {
      inRow: false,
      orientation: 'horizontal',
      folded: false,
      ...at,
      ...size
    };
  }
  const { fits: _, ...folded } = free(true);
  return (frame === 'phone' ? inRow() : null) ?? folded;
}

/**
 * The placement a drag to `left`/`top` (the palette's corner, in viewport
 * pixels) stands for: fractions of the room, clamped into it.
 */
export function placementAt(
  left: number,
  top: number,
  size: { width: number; height: number },
  room: PaletteRect
): { x: number; y: number } {
  const spanX = room.right - room.left - size.width;
  const spanY = room.bottom - room.top - size.height;
  return {
    x: spanX > 0 ? Math.min(1, Math.max(0, (left - room.left) / spanX)) : 1,
    y: spanY > 0 ? Math.min(1, Math.max(0, (top - room.top) / spanY)) : 1
  };
}

/** Whether two rectangles share any area. */
export function rectsOverlap(a: PaletteRect, b: PaletteRect | null): boolean {
  return (
    b !== null &&
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

/**
 * Where the section bar stands beside the palette: level with the Section
 * button on whichever side has room for it (the stage's middle side first),
 * else above or below the palette, always inside `room`. In a room with
 * space for neither it ends up on the palette, which gives way
 * (`arrangePalette`'s `crowded`).
 */
export function placeSectionBar(
  palette: PaletteRect,
  anchorY: number,
  bar: { width: number; height: number },
  room: PaletteRect,
  cube: PaletteRect | null = null
): { left: number; top: number; side: 'left' | 'right' | 'above' | 'below' } {
  const middle = (room.left + room.right) / 2;
  const paletteMiddle = (palette.left + palette.right) / 2;
  const leftSpace = palette.left - PALETTE_GAP - room.left;
  const rightSpace = room.right - (palette.right + PALETTE_GAP);
  const clampTop = (top: number) =>
    Math.min(
      Math.max(room.top, top),
      Math.max(room.top, room.bottom - bar.height)
    );
  const clampLeft = (left: number) =>
    Math.min(
      Math.max(room.left, left),
      Math.max(room.left, room.right - bar.width)
    );
  const sides: ('left' | 'right')[] =
    paletteMiddle > middle ? ['left', 'right'] : ['right', 'left'];
  for (const side of sides) {
    const space = side === 'left' ? leftSpace : rightSpace;
    if (space >= bar.width) {
      const beside = {
        side,
        left:
          side === 'left'
            ? palette.left - PALETTE_GAP - bar.width
            : palette.right + PALETTE_GAP,
        top: clampTop(anchorY - bar.height / 2)
      };
      if (cube && overlaps({ ...beside, size: bar }, cube)) {
        const below = cube.bottom + PALETTE_GAP;
        if (below + bar.height > room.bottom) continue;
        beside.top = below;
      }
      return beside;
    }
  }
  // A palette in the floating row stands under the room, and held sideways
  // a peeking sheet beside the row starts above it: over the row alone, the
  // bar ran into the sheet (568 × 320).
  const above = Math.min(palette.top - PALETTE_GAP, room.bottom) - bar.height;
  const roomAbove = above >= room.top;
  const top = roomAbove ? above : clampTop(palette.bottom + PALETTE_GAP);
  let left = clampLeft(paletteMiddle - bar.width / 2);
  if (cube && overlaps({ left, top, size: bar }, cube)) {
    left = clampLeft(cube.left - PALETTE_GAP - bar.width);
  }
  return { side: roomAbove ? 'above' : 'below', left, top };
}
