import { useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** Marks what a rail has put behind its "…" button; target-size.css hides it. */
export const RAIL_OVERFLOW = 'data-rail-overflow';

/**
 * A button inside one of these stands in the rail as a part of it: the
 * wrapper is put away with it, or its place would stay as a gap.
 */
const CELLS =
  '.rail-views-anchor, .view-mode-views-anchor, .sketch-circle-tool, .sketch-point-relations-anchor';

/** The lines between a rail's groups. */
const DIVIDERS =
  '.rail-divider, .command-rail-divider, .sketch-rail-divider, .sketch-relations-divider, .view-mode-divider, .tweak-rail-divider';

/**
 * A rail that fits itself. The relations' rail stands inside the instrument
 * rail, and what is in it is its own to put away.
 */
const FITTED = 'data-rail-fitted';

/** One button the rail has put away, as its "…" menu names it. */
export interface RailOverflowRow {
  /** The button's `data-rail-tool`. */
  tool: string;
  /** Its accessible name, whole: the row answers to the same name. */
  name: string;
  /** The words of that name to draw: without its key and its "now". */
  label: string;
  /** What the name says of the state: "Perspective". */
  now: string | null;
  /** The key it names. */
  shortcut: string | null;
  /** Null for a button that is not a toggle. */
  pressed: boolean | null;
  disabled: boolean;
  /** The rail's own button, whose icon the row draws. */
  button: HTMLButtonElement;
}

/** A row as the rail hands it out: a press on it is a press on the button. */
export interface RailRow extends RailOverflowRow {
  press(): void;
}

export interface RailOverflowOptions {
  /** The rail, from its "…" button up. */
  rail: string;
  /**
   * The tools that may be put away, the first to go first. A button with no
   * `data-rail-tool`, or one not listed, always stays: Undo and Redo.
   */
  order: readonly string[];
  /** The "…" button also opens something of its own, so it always shows. */
  alwaysShown?: boolean;
}

/**
 * Settings of the view, which show in the view itself. One that is on is no
 * tool in use, so it goes in its turn: the grid is on by default, and kept
 * for that it stood where a phone has Fit view.
 */
const VIEW_SETTINGS: ReadonlySet<string> = new Set([
  'grid',
  'projection',
  'orbit'
]);

export function isViewSetting(tool: string | undefined): boolean {
  return tool !== undefined && VIEW_SETTINGS.has(tool);
}

function isOn(button: HTMLElement): boolean {
  return (
    button.getAttribute('aria-pressed') === 'true' ||
    button.getAttribute('aria-expanded') === 'true'
  );
}

/**
 * A button's accessible name in the parts a named row draws. The rails write
 * them all one way: "Toggle grid (G)", "Orthographic projection (P) — now:
 * Perspective".
 */
export function railNameParts(name: string): {
  label: string;
  shortcut: string | null;
  now: string | null;
} {
  const [head = '', now = null] = name.split(/ — now: /);
  const key = /^(.*?) \(([^()]+)\)$/.exec(head);
  return {
    label: key?.[1] ?? head,
    shortcut: key?.[2] ?? null,
    now
  };
}

function cellOf(button: HTMLElement, rail: Element): HTMLElement {
  const cell = button.closest<HTMLElement>(CELLS);
  return cell && rail.contains(cell) ? cell : button;
}

/** What is the rail's own: not a flyout's, nor a rail's that stands in it. */
function ownParts<T extends Element>(rail: Element, selector: string): T[] {
  return Array.from(rail.querySelectorAll<T>(selector)).filter((part) => {
    const inner = part.closest(`[data-rail-flyout], [${FITTED}]`);
    return !inner || inner === rail || !rail.contains(inner);
  });
}

/** The rail's own buttons that may be put away, in the order they stand. */
function railButtons(rail: Element): HTMLButtonElement[] {
  return ownParts(rail, 'button[data-rail-tool]');
}

/** Draw's rail lies flat over the sheet in a small window. */
export function isFlatRail(rail: Element): boolean {
  return getComputedStyle(rail).flexDirection.startsWith('row');
}

/** How far a flat rail's last button runs past the rail's own end. */
function flatOverBy(rail: Element): number {
  const { paddingRight, borderRightWidth } = getComputedStyle(rail);
  const end =
    rail.getBoundingClientRect().right -
    parseFloat(paddingRight || '0') -
    parseFloat(borderRightWidth || '0');
  const reach = ownParts<HTMLElement>(rail, 'button')
    .filter(isDrawn)
    .map((button) => button.getBoundingClientRect().right);
  // Half a pixel of rounding is not a button too many.
  return Math.max(end, ...reach) - end - 0.5;
}

function isDrawn(element: HTMLElement): boolean {
  return typeof element.checkVisibility === 'function'
    ? element.checkVisibility()
    : element.style.display !== 'none';
}

/** Hides a line with nothing left on one side of it, or two in a row. */
function trimDividers(rail: Element) {
  const parts = ownParts<HTMLElement>(rail, `button, ${DIVIDERS}`);
  for (const part of parts) {
    if (part.matches(DIVIDERS)) part.removeAttribute(RAIL_OVERFLOW);
  }
  let open: HTMLElement | null = null;
  let button = false;
  for (const part of parts) {
    if (!isDrawn(part)) continue;
    if (!part.matches(DIVIDERS)) {
      button = true;
      open = null;
    } else if (button) {
      button = false;
      open = part;
    } else {
      part.setAttribute(RAIL_OVERFLOW, '');
    }
  }
  open?.setAttribute(RAIL_OVERFLOW, '');
}

/**
 * Lays the rail out whole, then puts buttons away in `order` until it fits:
 * everything that is off, a tool just switched off last of those; then, only
 * where even that does not make the room (a phone on its side with five
 * panels open), what is on, and last of all what was just switched on.
 * `overBy` says how many pixels past its room the rail stands as it is drawn
 * now.
 */
export function fitRail(
  rail: Element,
  more: HTMLElement,
  {
    order,
    alwaysShown = false,
    held = null,
    opening = false,
    overBy
  }: Pick<RailOverflowOptions, 'order' | 'alwaysShown'> & {
    /** The tool used last: switched off, it stays under the finger there. */
    held?: string | null;
    /** `held` is about to turn on, and needs its place before it does. */
    opening?: boolean;
    overBy(): number;
  }
): RailOverflowRow[] {
  for (const hidden of ownParts(rail, `[${RAIL_OVERFLOW}]`)) {
    hidden.removeAttribute(RAIL_OVERFLOW);
  }
  more.hidden = !alwaysShown;
  let over = overBy();
  if (!(over > 0)) return [];
  more.hidden = false;
  const drawn = railButtons(rail).filter(isDrawn);
  const rank = new Map(order.map((tool, index) => [tool, index]));
  const stays = (button: HTMLElement) => {
    const tool = button.dataset.railTool;
    if (isViewSetting(tool)) return 0;
    if (tool === held) return opening || isOn(button) ? 3 : 1;
    return isOn(button) ? 2 : 0;
  };
  const going = drawn
    .filter((button) => rank.has(button.dataset.railTool!))
    .sort(
      (a, b) =>
        stays(a) - stays(b) ||
        rank.get(a.dataset.railTool!)! - rank.get(b.dataset.railTool!)!
    );
  const away = new Set<HTMLElement>();
  // Each pass reads the layout once: as many as surely have to go, then the
  // rest one at a time.
  over = overBy();
  while (over > 0 && going.length > 0) {
    const pitch = Math.max(1, going[0]!.offsetHeight + 8);
    for (const button of going.splice(
      0,
      Math.max(1, Math.floor(over / pitch))
    )) {
      cellOf(button, rail).setAttribute(RAIL_OVERFLOW, '');
      away.add(button);
    }
    trimDividers(rail);
    over = overBy();
  }
  // A flyout hangs from its button and would go with it. With one place left
  // (a small phone on its side) the button has it, and "…" is back when the
  // flyout closes.
  const host = drawn.find(
    (button) =>
      away.has(button) &&
      cellOf(button, rail) !== button &&
      (button.getAttribute('aria-expanded') === 'true' ||
        (opening && button.dataset.railTool === held))
  );
  if (host) {
    cellOf(host, rail).removeAttribute(RAIL_OVERFLOW);
    away.delete(host);
    more.setAttribute(RAIL_OVERFLOW, '');
    trimDividers(rail);
  }
  // Nothing here to put away (a phone's sketch, where the relations are what
  // fills the rail): no button for an empty menu.
  if (away.size === 0) more.hidden = !alwaysShown;
  return drawn
    .filter((button) => away.has(button))
    .map((button) => {
      const name =
        button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '';
      const pressed = button.getAttribute('aria-pressed');
      return {
        tool: button.dataset.railTool!,
        name,
        ...railNameParts(name),
        pressed: pressed === null ? null : pressed === 'true',
        disabled:
          button.disabled || button.getAttribute('aria-disabled') === 'true',
        button
      };
    });
}

function sameRows(
  a: readonly RailOverflowRow[],
  b: readonly RailOverflowRow[]
): boolean {
  return (
    a.length === b.length &&
    a.every((row, index) => {
      const other = b[index]!;
      return (
        row.button === other.button &&
        row.name === other.name &&
        row.pressed === other.pressed &&
        row.disabled === other.disabled
      );
    })
  );
}

/**
 * Hands the keyboard to the first of these that can take it, as a disabled
 * button cannot, or to the rail itself: Tab then goes on from there and not
 * from the top of the page.
 */
function focusFirst(
  candidates: readonly (HTMLElement | undefined)[],
  rail: HTMLElement
) {
  const next = candidates.find(
    (item) =>
      item &&
      !item.hidden &&
      !item.closest(`[${RAIL_OVERFLOW}]`) &&
      isDrawn(item) &&
      !item.matches(':disabled')
  );
  if (!next && !rail.hasAttribute('tabindex')) {
    rail.tabIndex = -1;
    rail.addEventListener('blur', () => rail.removeAttribute('tabindex'), {
      once: true
    });
  }
  const target = next ?? rail;
  if (document.activeElement !== target) target.focus({ preventScroll: true });
}

/** The button that has the place of "…" while its flyout is open. */
function inPlaceOfMore(
  rail: Element,
  more: HTMLElement
): HTMLButtonElement | undefined {
  return more.hasAttribute(RAIL_OVERFLOW)
    ? railButtons(rail).find(
        (button) =>
          button.getAttribute('aria-expanded') === 'true' &&
          !button.closest(`[${RAIL_OVERFLOW}]`)
      )
    : undefined;
}

/** Gives the keyboard to a rail's "…", or to the button in its place. */
export function focusRailMore(more: HTMLElement) {
  const rail = more.closest<HTMLElement>(`[${FITTED}]`);
  if (rail) {
    focusFirst(
      [
        more,
        inPlaceOfMore(rail, more),
        ...ownParts<HTMLElement>(rail, 'button').reverse()
      ],
      rail
    );
  } else more.focus({ preventScroll: true });
}

/** The state of the rail's buttons, read without a style or layout pass. */
function railState(rail: Element, order: readonly string[]): string {
  return [
    order.join(),
    ...railButtons(rail).map((button) =>
      [
        button.dataset.railTool,
        button.getAttribute('aria-label'),
        isOn(button),
        button.disabled,
        button.getAttribute('aria-disabled')
      ].join('\u001f')
    )
  ].join('\u001e');
}

/**
 * Keeps a rail one column wide at any height (owner, 30 Dec 2026), and one
 * that lies flat in one row at any width: what does not fit is put behind the
 * rail's "…" button, least used first, and the rows this returns name it
 * there. Undo and Redo, and a tool that is on or has its panel open, keep
 * their place; a view setting that is on does not.
 *
 * The rails' buttons come from several components (the viewer bar, the panel
 * buttons, the menus' own), so this reads and marks them in the document, as
 * useRovingToolbar does, rather than asking each to know about the rest. A
 * button put away is still mounted: its row presses it, so a control has one
 * implementation wherever it is drawn. Build's tool rail draws one list of
 * its own and leaves out what does not fit (useRailOverflow in CommandCard);
 * a pick's verbs there are put away here.
 *
 * `roomRef` is an element as tall as the rail may be (`--rail-room`, set in
 * the stylesheet beside the rail's place), so the room is known in one read
 * and its every change is seen.
 */
export function useRailMore(
  moreRef: RefObject<HTMLButtonElement | null>,
  roomRef: RefObject<HTMLElement | null>,
  { rail: railSelector, order, alwaysShown = false }: RailOverflowOptions
): readonly RailRow[] {
  const [rows, setRows] = useState<readonly RailRow[]>([]);
  const orderKey = order.join();
  const orderRef = useRef(order);
  orderRef.current = order;
  useLayoutEffect(() => {
    const more = moreRef.current;
    const room = roomRef.current;
    const rail = more?.closest<HTMLElement>(railSelector);
    if (!more || !room || !rail) return;
    rail.setAttribute(FITTED, '');
    let state = '';
    let height = -1;
    let limit = -1;
    let width = -1;
    let held: string | null = null;
    let opening = false;
    let away: readonly RailOverflowRow[] = [];
    // A tool that turns on or opens something beside itself is back on the
    // rail before it does, so what it opens has a button to stand by.
    const press = (button: HTMLButtonElement) => {
      if (
        !isViewSetting(button.dataset.railTool) &&
        (button.hasAttribute('aria-pressed') ||
          button.hasAttribute('aria-expanded'))
      ) {
        held = button.dataset.railTool ?? null;
        opening = true;
        fit();
      }
      button.click();
      opening = false;
    };
    let first = true;
    const fit = () => {
      const focused = document.activeElement;
      limit = room.offsetHeight;
      const flat = isFlatRail(rail);
      const next = fitRail(rail, more, {
        order: orderRef.current,
        alwaysShown,
        held,
        opening,
        overBy: () =>
          flat
            ? flatOverBy(rail)
            : limit > 0
              ? rail.getBoundingClientRect().height - limit
              : 0
      });
      state = railState(rail, orderRef.current);
      height = rail.offsetHeight;
      width = rail.offsetWidth;
      // The keyboard goes with its button, to the one that now leads to it.
      // Measured without its "…", the rail let go of a focus that was there.
      const row = (focused as HTMLElement | null)?.dataset?.railRow;
      // A row of the open menu, whose own button is back on the rail.
      const cameBack =
        row !== undefined &&
        away.some((item) => item.tool === row) &&
        !next.some((item) => item.tool === row);
      if (
        cameBack ||
        focused === more ||
        next.some((item) => item.button === focused)
      ) {
        focusFirst(
          [
            cameBack
              ? railButtons(rail).find(
                  (button) => button.dataset.railTool === row
                )
              : more,
            inPlaceOfMore(rail, more),
            // Everything fits again: the first tool that came back.
            ...away.map(({ button }) => button),
            ...ownParts<HTMLElement>(rail, 'button').reverse()
          ],
          rail
        );
      }
      away = next;
      const fresh = first;
      first = false;
      setRows((current) =>
        !fresh && sameRows(current, next)
          ? current
          : current.length === 0 && next.length === 0
            ? current
            : next.map((row) => ({ ...row, press: () => press(row.button) }))
      );
    };
    fit();
    const mutations =
      typeof MutationObserver === 'undefined'
        ? null
        : new MutationObserver((records) => {
            const structure = records.some(
              (record) =>
                record.type === 'childList' &&
                !(record.target as Element).closest?.('[data-rail-flyout]')
            );
            if (structure || railState(rail, orderRef.current) !== state) {
              fit();
            }
          });
    mutations?.observe(rail, {
      subtree: true,
      childList: true,
      attributeFilter: [
        'aria-pressed',
        'aria-expanded',
        'aria-disabled',
        'aria-label',
        'disabled'
      ]
    });
    const sizes =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            // Not on what the fit itself changed.
            if (
              room.offsetHeight !== limit ||
              rail.offsetHeight !== height ||
              rail.offsetWidth !== width
            )
              fit();
          });
    sizes?.observe(room);
    sizes?.observe(rail);
    const onClick = (event: MouseEvent) => {
      const button = (event.target as Element | null)?.closest<HTMLElement>(
        'button[data-rail-tool]'
      );
      // A row's own press of the button is not a press on the rail.
      if (!button || !event.isTrusted) return;
      held = button.dataset.railTool ?? null;
    };
    rail.addEventListener('click', onClick, true);
    return () => {
      mutations?.disconnect();
      sizes?.disconnect();
      rail.removeEventListener('click', onClick, true);
      for (const hidden of ownParts(rail, `[${RAIL_OVERFLOW}]`)) {
        hidden.removeAttribute(RAIL_OVERFLOW);
      }
      rail.removeAttribute(FITTED);
    };
  }, [moreRef, roomRef, railSelector, orderKey, alwaysShown]);
  return rows;
}
