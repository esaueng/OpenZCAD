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
}

export type ToolNamesMode = 'on-demand' | 'always';

export const INSPECT_PALETTE_STORAGE_KEY = 'openzcad.inspect-palette:v1';
export const TOOL_NAMES_STORAGE_KEY = 'openzcad.tool-names:v1';

/**
 * Where a palette nobody has moved stands: at the trailing edge, low on a
 * phone (over the Fit button, in the thumb's reach) and a little higher on
 * an iPad, clear of the centred tray.
 */
export const DEFAULT_INSPECT_PALETTE: Readonly<
  Record<InspectPaletteFrame, InspectPalettePlacement>
> = {
  phone: { x: 1, y: 1, collapsed: false },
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
  return {
    x: fraction(record.x) ?? fallback.x,
    y: fraction(record.y) ?? fallback.y,
    collapsed:
      typeof record.collapsed === 'boolean'
        ? record.collapsed
        : fallback.collapsed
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
    [frame]: placementFrom(placement, DEFAULT_INSPECT_PALETTE[frame])
  };
  sessionPlacements = next;
  let stored = false;
  try {
    if (storage) {
      storage.setItem(INSPECT_PALETTE_STORAGE_KEY, JSON.stringify(next));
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
  /**
   * Where the stage's foot claim starts (`useStageFootClaim`): the top of
   * the modeling guide's card or Assemble's timeline, or null with none.
   */
  footClaimTop?: number | null;
  /**
   * The palette's thinnest extent (its depth laid along the foot): a foot
   * claim that leaves less room above it than this is not honoured, since
   * the palette would stand over the claim anyway.
   */
  paletteThickness?: number;
}

/** Gap kept between the palette and whatever it stands beside. */
export const PALETTE_GAP = 8;

/**
 * The room the palette can stand in: `room` (the stage layer, already inset
 * for the safe area) less the sheet, the floating row and a rail.
 *
 * A sheet that stands most of the stage's height is beside it (a phone held
 * landscape, an iPad's inspector), so the room ends at its leading edge;
 * any other sheet is under it, so the room ends at its top. The floating
 * row and the cube are handled the same way by what they cover.
 */
export function paletteRoom(
  room: PaletteRect,
  obstacles: PaletteObstacles
): PaletteRect {
  const { top } = room;
  let { left, right, bottom } = room;
  const height = room.bottom - room.top;
  const { sheet, controls, rail } = obstacles;
  if (sheet && sheet.bottom > sheet.top && sheet.right > sheet.left) {
    const side = sheet.bottom - sheet.top >= height * 0.75;
    if (side) {
      // Which side by the sheet's middle: one starting at the stage's
      // middle (736 px wide its 50vw does), or past an uneven safe-area
      // inset, is still on the trailing side.
      if ((sheet.left + sheet.right) / 2 > (room.left + room.right) / 2) {
        right = Math.min(right, sheet.left - PALETTE_GAP);
      } else {
        left = Math.max(left, sheet.right + PALETTE_GAP);
      }
    } else {
      bottom = Math.min(bottom, sheet.top - PALETTE_GAP);
    }
  }
  if (controls && controls.bottom > controls.top) {
    bottom = Math.min(bottom, controls.top - PALETTE_GAP);
  }
  // A surface claiming the stage's foot (the modeling guide, Assemble's
  // timeline) keeps its controls: the room ends above it, as a floating
  // panel's lane does (quiet-stage.css), so the palette never stands over
  // the guide's Next. Where the gap would not leave a palette laid along
  // the foot room above the claim, the gap gives way first; a claim
  // reaching so high that the palette cannot clear it at all leaves the
  // room as it was.
  const { footClaimTop, paletteThickness = 0 } = obstacles;
  if (
    footClaimTop !== null &&
    footClaimTop !== undefined &&
    footClaimTop < room.bottom &&
    footClaimTop - top >= paletteThickness
  ) {
    bottom = Math.min(
      bottom,
      Math.max(footClaimTop - PALETTE_GAP, top + paletteThickness)
    );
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
 * Whether the view cube leaves no room under an upright palette: it stands
 * within the room, and what is left of the room below it is shorter than
 * the palette. `placePalette` would put an upright palette near it beside
 * it, out in the stage's middle, where a short stage (a phone held
 * landscape) has its model and its handles; laid along the foot instead,
 * it keeps to the room's edge. The room alone decides, not where the
 * palette stands, so a drag never turns it under the finger.
 */
export function cubeCrowdsUpright(
  uprightHeight: number,
  room: PaletteRect,
  cube: PaletteRect | null
): boolean {
  if (!cube) return false;
  const within =
    cube.left < room.right &&
    cube.right > room.left &&
    cube.top < room.bottom &&
    cube.bottom > room.top;
  return within && room.bottom - cube.bottom - PALETTE_GAP < uprightHeight;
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

/**
 * Where the section bar stands beside the palette: level with the Section
 * button on whichever side has room for it (the stage's middle side first),
 * else above or below the palette, always inside `room`.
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
  const above = palette.top - PALETTE_GAP - bar.height;
  const roomAbove = above >= room.top;
  const top = roomAbove ? above : clampTop(palette.bottom + PALETTE_GAP);
  let left = clampLeft(paletteMiddle - bar.width / 2);
  if (cube && overlaps({ left, top, size: bar }, cube)) {
    left = clampLeft(cube.left - PALETTE_GAP - bar.width);
  }
  return { side: roomAbove ? 'above' : 'below', left, top };
}
