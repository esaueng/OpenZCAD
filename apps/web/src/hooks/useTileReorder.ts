import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react';

/** Travel, in CSS pixels, before a press on a tile becomes a drag. */
const DRAG_THRESHOLD_PX = 6;
/**
 * How long a finger rests on a tile before it lifts for a drag, as a phone's
 * home screen and Files lift an icon. The compact library's hold that picks
 * a row takes the same time, so the two answer one hold together.
 */
export const TOUCH_HOLD_MS = 500;
/**
 * A finger's travel that makes a press before its hold a scroll or a swipe
 * (it never becomes a drag), and after the hold the move that starts one.
 */
const TOUCH_SLOP_PX = 10;
/** How long the click a lifted touch may still make is swallowed. */
const TOUCH_CLICK_MS = 600;
/** Band at a scroller's top and bottom edge that scrolls while dragging. */
const AUTO_SCROLL_EDGE_PX = 56;
const AUTO_SCROLL_MAX_STEP_PX = 18;
const REFLOW_MS = 160;
const REFLOW_EASING = 'cubic-bezier(0.2, 0.8, 0.2, 1)';
const REFLOW_ANIMATION_ID = 'tile-reflow';
/** How long a dropped order waits for the saved one before it lets go. */
const SETTLE_TIMEOUT_MS = 2000;
/** Controls inside a tile keep their own press: they never start a drag. */
const NO_DRAG_SELECTOR =
  'button:not([data-tile-drag]), a, input, select, textarea, [role="menu"]';
const DRAGGING_ROOT_CLASS = 'is-tile-dragging';
/** Set while the tile being dragged was lifted by a held finger. */
const LIFTED_ROOT_CLASS = 'is-tile-lifted';
/** Set while a grid tile's pointer has left its shelf for the column. */
const DRAGGING_OUT_ROOT_CLASS = 'is-tile-dragging-out';
/** Where the dragged tile is held, for its transform-origin. */
const DRAG_ORIGIN_PROPERTY = '--tile-drag-origin';
/** Space a dragged grid tile keeps from its shelf's clipped edges. */
const CLIP_MARGIN_PX = 4;
/** More above it: a folder's tab stands 10px over the tile's box. */
const CLIP_TOP_ROOM_PX = 8;

interface DragSession {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  x: number;
  y: number;
  /** Where the pointer holds the tile, from its top-left corner. */
  grabX: number;
  grabY: number;
  /** The tile's current translation off its laid-out slot. */
  tx: number;
  ty: number;
  active: boolean;
  initial: string[];
  /** The dropped order still waiting on its save when this drag began. */
  seed: string[] | null;
  /** Tiles shown in another group than their stored one at drag start. */
  seedMoved: TileMoves;
  order: string[];
  /** The group the tile started in, and the one it would drop into. */
  initialGroup: string;
  group: string;
  scroller: HTMLElement | null;
  /** The nearest ancestor that clips the tile: a grid tile stays inside it. */
  clip: HTMLElement | null;
  frame: number;
  /** What the tile would be dropped into, and whether its hold has armed. */
  into: { target: string; armed: boolean; timer: number | null } | null;
  /** A finger's press: it lifts after a hold rather than on travel. */
  touch: boolean;
  /** A lifted finger has moved off its spot: the drag proper has begun. */
  travelled: boolean;
}

/**
 * Tiles shown in another group than they are stored in, by id: drops whose
 * saves have not landed yet, and the tile being dragged.
 */
export type TileMoves = ReadonlyMap<string, string>;

const NO_MOVES: TileMoves = new Map();

/**
 * Something a tile can be dropped INTO rather than beside: a folder, or a
 * part that would become a folder with it. `delay` is how long the pointer
 * must rest there before it counts, so a drag passing over a part reorders
 * as before and only a deliberate hold merges.
 */
export interface TileDropTarget {
  target: string;
  delay?: number;
}

/** A tile dropped into another group than its own. */
export interface TileGroupMove {
  id: string;
  group: string;
}

export interface TileReorderOptions {
  /** The tiles in their stored order; a drag rearranges this list. */
  ids: string[];
  enabled: boolean;
  tileRefs: RefObject<Map<string, HTMLElement>>;
  /**
   * The group a tile belongs to. Tiles sit in one grid per group, each marked
   * `data-tile-group`; a tile dragged onto another group's tile, or onto
   * empty space in its grid, joins that group where it lands.
   */
  groupOf(id: string): string;
  /**
   * Saves a drop. A returned promise holds the drop's preview until it
   * settles, so a later save landing first cannot show an in-between state.
   */
  onCommit(ids: string[], moved?: TileGroupMove): void | Promise<unknown>;
  /**
   * What lies under the pointer that the dragged tile would go into, if
   * anything; null means it is placed beside the tile there instead.
   */
  dropInto?(
    draggedId: string,
    hit: Element,
    pointer: { x: number; y: number }
  ): TileDropTarget | null;
  /** Whether the dragged tile may take a place beside this one. */
  canPlaceBeside?(draggedId: string, targetId: string): boolean;
  /** Saves a drop into a target `dropInto` named. */
  onDropInto?(draggedId: string, target: string): void | Promise<unknown>;
  /**
   * A tile lifted by a held finger has moved off its spot, so the hold is a
   * drag after all: whatever else the hold did (the phone's pick) gives way.
   */
  onTouchDrag?(id: string): void;
  /**
   * The direction tiles run in: across a grid (`x`, the default) a tile lands
   * before or after the one under the pointer by its left and right halves;
   * down a single-column list (`y`), by its top and bottom halves.
   */
  axis?: 'x' | 'y';
}

/**
 * Reorders a grid of tiles by pressing anywhere on one and dragging it.
 *
 * Pointer events rather than HTML drag and drop: native drag cannot start
 * from a button in Firefox, and the whole tile is a button. The dragged tile
 * follows the pointer while the others reflow live into the order it would
 * drop into, each easing from where it was; nothing is saved until the
 * pointer lets go, and Escape puts everything back. A press that never
 * travels past the threshold is an ordinary click, and the click that ends a
 * drag is swallowed so the part does not open. A tile taken into another
 * group (onto a pinned part, say) is reported with the order, as one change.
 *
 * A finger keeps its scroll and its swipes: a touch that moves before
 * {@link TOUCH_HOLD_MS} never drags. Held still that long, the tile lifts
 * under it, and from then on the finger drags it as a mouse would, the page
 * held still under it. A second finger, the system taking the touch
 * (pointercancel) or the app leaving the screen puts everything back.
 */
export function useTileReorder({
  ids,
  enabled,
  tileRefs,
  groupOf,
  onCommit,
  dropInto,
  canPlaceBeside,
  onDropInto,
  onTouchDrag,
  axis = 'x'
}: TileReorderOptions) {
  const [order, setOrder] = useState<string[] | null>(null);
  const [moved, setMoved] = useState<TileMoves>(NO_MOVES);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  // The drop-into target under the pointer: `armed` once its hold elapses.
  const [dropTarget, setDropTarget] = useState<{
    target: string;
    armed: boolean;
  } | null>(null);
  const session = useRef<DragSession | null>(null);
  const settleTimer = useRef<number | null>(null);
  // Drops whose saves are still running; the preview stays until all are in.
  const [savesInFlight, setSavesInFlight] = useState(0);
  // Positions before a reflow, so each moved tile can ease from there.
  const before = useRef<Map<string, DOMRect> | null>(null);
  const latest = useRef({
    ids,
    enabled,
    groupOf,
    onCommit,
    dropInto,
    canPlaceBeside,
    onDropInto,
    onTouchDrag,
    axis,
    order,
    moved
  });
  latest.current = {
    ids,
    enabled,
    groupOf,
    onCommit,
    dropInto,
    canPlaceBeside,
    onDropInto,
    onTouchDrag,
    axis,
    order,
    moved
  };
  const stop = useRef<(() => void) | null>(null);
  /** Puts the drag under way back, saving nothing. */
  const putBack = useRef<(() => void) | null>(null);
  // A shelf that stops taking a drag while one is under way (a search typed
  // on a keyboard, the finger still down) puts it back: its target may no
  // longer be one.
  useEffect(() => {
    if (!enabled) putBack.current?.();
  }, [enabled]);

  const idsKey = ids.join('\n');
  const movedLanded = [...moved].every(([id, group]) => groupOf(id) === group);
  // A dropped order stands in for the stored one until the save lands.
  useEffect(() => {
    if (
      !draggingId &&
      savesInFlight === 0 &&
      order &&
      order.join('\n') === idsKey &&
      movedLanded
    ) {
      clearTimer(settleTimer);
      setOrder(null);
      setMoved(NO_MOVES);
    }
  }, [draggingId, savesInFlight, idsKey, order, movedLanded]);

  useEffect(
    () => () => {
      stop.current?.();
      clearTimer(settleTimer);
    },
    []
  );

  // A lifted tile holds the page still under the finger. The browser takes
  // a touch's scroll on its first move unless a listener that may cancel it
  // was already there when the touch began, so each tile carries one from
  // the start; it cancels nothing until a tile is lifted. On the tiles, not
  // the window: a listener there would make every scroll of the page wait
  // on the main thread. The same listener added again is not added twice.
  useLayoutEffect(() => {
    for (const element of tileRefs.current.values()) {
      element.addEventListener('touchmove', holdPageStill, { passive: false });
    }
  });

  useLayoutEffect(() => {
    const current = session.current;
    if (current?.active) {
      followPointer(
        tileRefs.current.get(current.id),
        current,
        latest.current.axis
      );
    }
    const previous = before.current;
    before.current = null;
    if (!previous || prefersReducedMotion()) {
      return;
    }
    for (const [id, element] of tileRefs.current) {
      if (id === current?.id || typeof element.animate !== 'function') {
        continue;
      }
      const from = previous.get(id);
      if (!from) {
        continue;
      }
      const to = element.getBoundingClientRect();
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (dx !== 0 || dy !== 0) {
        element.animate(
          [{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }],
          {
            id: REFLOW_ANIMATION_ID,
            duration: REFLOW_MS,
            easing: REFLOW_EASING
          }
        );
      }
    }
  }, [order, moved, tileRefs]);

  function snapshot() {
    before.current = new Map(
      [...tileRefs.current].map(([id, element]) => [
        id,
        element.getBoundingClientRect()
      ])
    );
  }

  /** A save that never lands must not pin a dropped order forever. */
  function armSettleTimer() {
    clearTimer(settleTimer);
    settleTimer.current = window.setTimeout(() => {
      settleTimer.current = null;
      setOrder(null);
      setMoved(NO_MOVES);
    }, SETTLE_TIMEOUT_MS);
  }

  function follow(current: DragSession) {
    followPointer(
      tileRefs.current.get(current.id),
      current,
      latest.current.axis
    );
  }

  /**
   * Moves the dragged tile into the slot of the tile under the pointer, or to
   * the end of another group whose empty space it is over.
   */
  function retarget(current: DragSession) {
    // The dragged tile ignores the pointer while it moves, so this finds what
    // lies beneath it.
    const hit = document.elementFromPoint(current.x, current.y);
    const into = hit
      ? (latest.current.dropInto?.(current.id, hit, {
          x: current.x,
          y: current.y
        }) ?? null)
      : null;
    if (into) {
      aimInto(current, into);
      return;
    }
    aimInto(current, null);
    const under = hit?.closest<HTMLElement>('[data-tile-id]');
    // A tile still easing out of the slot it just gave up is hit where it
    // was, not where it is going; taking it would swap straight back. Look
    // again once it settles, in case the pointer has come to rest there.
    const easing = under
      ?.getAnimations?.()
      .find(
        (animation) =>
          animation.id === REFLOW_ANIMATION_ID &&
          animation.playState === 'running'
      );
    if (easing) {
      void easing.finished.then(
        () => {
          if (session.current === current && current.active) {
            retarget(current);
          }
        },
        () => undefined
      );
      return;
    }
    const groupOf = (id: string) =>
      id === current.id
        ? current.group
        : (current.seedMoved.get(id) ?? latest.current.groupOf(id));
    const target = under?.dataset.tileId;
    const next = current.order.filter((id) => id !== current.id);
    let group: string;
    if (target) {
      if (
        target === current.id ||
        latest.current.canPlaceBeside?.(current.id, target) === false
      ) {
        return;
      }
      // Lands before the target over its first half and after it over the
      // second, so resting on a neighbour's near side changes nothing and
      // the drag can reach its middle (where a hold merges) without first
      // pushing it away.
      const to = next.indexOf(target);
      if (to < 0 || !under) {
        return;
      }
      const box = under.getBoundingClientRect();
      const after =
        latest.current.axis === 'y'
          ? current.y > box.top + box.height / 2
          : current.x > box.left + box.width / 2;
      next.splice(after ? to + 1 : to, 0, current.id);
      group = groupOf(target);
    } else {
      const area = hit?.closest<HTMLElement>('[data-tile-group]');
      if (
        !area?.dataset.tileGroup ||
        area.dataset.tileGroup === current.group
      ) {
        return;
      }
      group = area.dataset.tileGroup;
      const last = next.filter((id) => groupOf(id) === group).at(-1);
      // An empty group takes the tile at whichever end of the list it sits.
      const areaFirst = Boolean(
        area.compareDocumentPosition(tileRefs.current.get(current.id)!) &
        Node.DOCUMENT_POSITION_FOLLOWING
      );
      next.splice(
        last ? next.indexOf(last) + 1 : areaFirst ? 0 : next.length,
        0,
        current.id
      );
    }
    if (
      group === current.group &&
      next.join('\n') === current.order.join('\n')
    ) {
      return;
    }
    current.order = next;
    current.group = group;
    snapshot();
    setOrder(next);
    // Every earlier drop still waiting on its save keeps its group too.
    const moves = new Map(current.seedMoved);
    // Back in its stored group counts as no move only if no earlier drop of
    // this tile is still saving: that save would show the in-between group.
    if (
      group === latest.current.groupOf(current.id) &&
      !current.seedMoved.has(current.id)
    ) {
      moves.delete(current.id);
    } else {
      moves.set(current.id, group);
    }
    setMoved(moves);
  }

  /** Points the drag at a drop-into target, arming it after its hold. */
  function aimInto(current: DragSession, into: TileDropTarget | null) {
    if (current.into?.target === into?.target) {
      return;
    }
    if (current.into?.timer != null) {
      window.clearTimeout(current.into.timer);
    }
    if (!into) {
      current.into = null;
      setDropTarget(null);
      return;
    }
    const delay = into.delay ?? 0;
    const aimed: NonNullable<DragSession['into']> = {
      target: into.target,
      armed: delay <= 0,
      timer: null
    };
    if (!aimed.armed) {
      aimed.timer = window.setTimeout(() => {
        aimed.timer = null;
        if (current.into === aimed && session.current === current) {
          aimed.armed = true;
          setDropTarget({ target: aimed.target, armed: true });
        }
      }, delay);
    }
    current.into = aimed;
    setDropTarget({ target: aimed.target, armed: aimed.armed });
  }

  function autoScroll(current: DragSession) {
    current.frame = window.requestAnimationFrame(() => autoScroll(current));
    // A finger held on a tile by the edge only lifts it: the shelf scrolls
    // once it is dragged.
    if (current.touch && !current.travelled) {
      follow(current);
      return;
    }
    const scroller = current.scroller;
    const top = scroller ? scroller.getBoundingClientRect().top : 0;
    const bottom = scroller
      ? scroller.getBoundingClientRect().bottom
      : window.innerHeight;
    const step =
      current.y < top + AUTO_SCROLL_EDGE_PX
        ? -scrollStep(top + AUTO_SCROLL_EDGE_PX - current.y)
        : current.y > bottom - AUTO_SCROLL_EDGE_PX
          ? scrollStep(current.y - (bottom - AUTO_SCROLL_EDGE_PX))
          : 0;
    const target = step === 0 ? null : (scroller ?? document.scrollingElement);
    if (target) {
      const was = target.scrollTop;
      target.scrollTop += step;
      if (target.scrollTop !== was) {
        retarget(current);
      }
    }
    // Every frame, scrolled or not: the tile can change size with the
    // pointer at rest (it grows back on leaving a target), including in an
    // edge band that has nothing left to scroll, and must stay in its shelf.
    follow(current);
  }

  /** Whether the press is taken, as the start of a drag (or its hold). */
  function onPointerDown(
    id: string,
    event: ReactPointerEvent<HTMLElement>
  ): boolean {
    if (
      !latest.current.enabled ||
      session.current ||
      event.button !== 0 ||
      // A finger that comes down beside another is a pinch or a system
      // gesture: it cancels a drag (below) and never starts one, until
      // every finger of that gesture is up.
      (event.pointerType === 'touch' && !event.isPrimary) ||
      !(event.target instanceof Element) ||
      event.target.closest(NO_DRAG_SELECTOR)
    ) {
      return false;
    }
    const tile = tileRefs.current.get(id);
    if (!tile) {
      return false;
    }
    const touched = event.target;
    const box = tile.getBoundingClientRect();
    const pending = latest.current.moved;
    const shownGroup = (tileId: string) =>
      pending.get(tileId) ?? latest.current.groupOf(tileId);
    const current: DragSession = {
      id,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      grabX: event.clientX - box.left,
      grabY: event.clientY - box.top,
      tx: 0,
      ty: 0,
      active: false,
      // A drop whose save has not landed is what the shelf shows, so the
      // next drag starts from it rather than snapping back to the stored
      // order (and undoing the first move when it commits).
      initial: latest.current.order ?? latest.current.ids,
      order: latest.current.order ?? latest.current.ids,
      seed: latest.current.order,
      seedMoved: latest.current.moved,
      initialGroup: shownGroup(id),
      group: shownGroup(id),
      scroller: scrollParent(tile),
      clip: clipParent(tile),
      frame: 0,
      into: null,
      touch: event.pointerType === 'touch',
      travelled: false
    };
    session.current = current;

    const finish = (commit: boolean) => {
      stop.current?.();
      if (!current.active) {
        return;
      }
      const tile = tileRefs.current.get(current.id);
      if (tile) {
        const from = tile.style.translate;
        tile.style.translate = '';
        if (
          from &&
          !prefersReducedMotion() &&
          typeof tile.animate === 'function'
        ) {
          tile.animate([{ translate: from }, { translate: 'none' }], {
            duration: REFLOW_MS,
            easing: REFLOW_EASING
          });
        }
      }
      // The click that ends a drag lands on whatever is under the pointer;
      // it must not open a part. After a finger's drag, a key's click (Enter
      // on a control, `detail` 0) is the user's own.
      // It passes, and leaves the swallow for the finger's click after it.
      const swallow = (click: MouseEvent) => {
        if (click.detail || !current.touch) {
          click.preventDefault();
          click.stopPropagation();
          unswallow();
        }
      };
      window.addEventListener('click', swallow, { capture: true });
      const unswallow = () =>
        window.removeEventListener('click', swallow, { capture: true });
      // A finger's click can come a task or more after its lift; the next
      // press is a new tap, whose click is its own.
      if (current.touch) {
        window.addEventListener('pointerdown', unswallow, {
          capture: true,
          once: true
        });
      }
      window.setTimeout(unswallow, current.touch ? TOUCH_CLICK_MS : 0);
      setDraggingId(null);
      const into = current.into;
      if (into?.timer != null) {
        window.clearTimeout(into.timer);
      }
      current.into = null;
      setDropTarget(null);
      if (commit && into?.armed) {
        // Dropped into a folder (or onto a part to make one): the shelf
        // keeps the order it showed before the drag; the tile leaves it.
        snapshot();
        setOrder(current.seed);
        setMoved(current.seedMoved);
        if (current.seed) {
          armSettleTimer();
        }
        void Promise.resolve(
          latest.current.onDropInto?.(current.id, into.target)
        ).catch(() => undefined);
        return;
      }
      const regrouped = current.group !== current.initialGroup;
      const changed =
        regrouped || current.order.join('\n') !== current.initial.join('\n');
      if (commit && changed) {
        clearTimer(settleTimer);
        setSavesInFlight((count) => count + 1);
        void Promise.resolve(
          latest.current.onCommit(
            current.order,
            regrouped ? { id: current.id, group: current.group } : undefined
          )
        )
          .catch(() => undefined)
          .finally(() => {
            setSavesInFlight((count) => count - 1);
            // Only a preview the shelf never catches up with needs this.
            armSettleTimer();
          });
      } else {
        if (changed) {
          snapshot();
        }
        // Back to what the shelf showed before: the stored order, or a drop
        // still waiting on its save.
        setOrder(current.seed);
        setMoved(current.seedMoved);
        if (current.seed) {
          armSettleTimer();
        }
      }
    };

    const move = (pointer: PointerEvent) => {
      if (pointer.pointerId !== current.pointerId) {
        return;
      }
      current.x = pointer.clientX;
      current.y = pointer.clientY;
      const travel = Math.hypot(
        current.x - current.startX,
        current.y - current.startY
      );
      if (current.touch) {
        if (!current.active) {
          // Moved before the hold: a scroll or a swipe, never a drag.
          if (travel >= TOUCH_SLOP_PX) {
            finish(false);
          }
          return;
        }
        if (!current.travelled) {
          // A lifted tile follows a wobbling finger, but aims at nothing
          // until the drag is a drag: a row's edge may lie a pixel away.
          if (travel < TOUCH_SLOP_PX) {
            follow(current);
            return;
          }
          current.travelled = true;
          latest.current.onTouchDrag?.(current.id);
        }
      } else if (!current.active) {
        if (travel < DRAG_THRESHOLD_PX) {
          return;
        }
        activate();
      }
      follow(current);
      retarget(current);
    };
    /** The tile leaves its slot and follows the pointer. */
    const activate = () => {
      current.active = true;
      // A drop still waiting on its save must not let go of this drag's
      // preview when its fallback fires.
      clearTimer(settleTimer);
      // Captured at the root, so a release outside the window (over the
      // browser's chrome, or another app) still ends the drag. The root,
      // not the tile: the tile ignores the pointer and moves in the DOM.
      try {
        document.documentElement.setPointerCapture(current.pointerId);
      } catch {
        // A pointer already gone ends the drag through pointercancel.
      }
      document.getSelection()?.removeAllRanges();
      document.documentElement.classList.add(DRAGGING_ROOT_CLASS);
      // Shrinking over a drop target, the tile closes in on the pointer.
      // Set on the root, not the tile: moved into another group, the tile
      // is a new element.
      document.documentElement.style.setProperty(
        DRAG_ORIGIN_PROPERTY,
        `${current.grabX}px ${current.grabY}px`
      );
      setDraggingId(current.id);
      setOrder(current.order);
      autoScroll(current);
    };
    /** A finger held still: the tile lifts under it, ready to drag. */
    const lift = () => {
      document.documentElement.classList.add(LIFTED_ROOT_CLASS);
      activate();
    };
    const up = (pointer: PointerEvent) => {
      if (pointer.pointerId === current.pointerId) {
        finish(true);
      }
    };
    const cancel = () => finish(false);
    putBack.current = cancel;
    // Every listener only a finger's press has, taken off at once.
    const touchOff = new AbortController();
    let hold = 0;
    const key = (keyboard: KeyboardEvent) => {
      if (keyboard.key === 'Escape' && current.active) {
        keyboard.preventDefault();
        keyboard.stopPropagation();
        finish(false);
      }
    };

    stop.current = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', key, { capture: true });
      window.removeEventListener('blur', cancel);
      touchOff.abort();
      window.clearTimeout(hold);
      window.cancelAnimationFrame(current.frame);
      if (document.documentElement.hasPointerCapture?.(current.pointerId)) {
        document.documentElement.releasePointerCapture(current.pointerId);
      }
      document.documentElement.classList.remove(
        DRAGGING_ROOT_CLASS,
        DRAGGING_OUT_ROOT_CLASS,
        LIFTED_ROOT_CLASS
      );
      document.documentElement.style.removeProperty(DRAG_ORIGIN_PROPERTY);
      session.current = null;
      stop.current = null;
      putBack.current = null;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', key, { capture: true });
    window.addEventListener('blur', cancel);
    if (current.touch) {
      const { signal } = touchOff;
      const on = { capture: true, signal };
      // A second finger is a pinch or a system gesture, not part of the drag.
      window.addEventListener(
        'pointerdown',
        (pointer) => pointer.pointerId !== current.pointerId && finish(false),
        on
      );
      // A held finger is the drag's, not the browser's menu for the picture.
      window.addEventListener(
        'contextmenu',
        (menu) => menu.preventDefault(),
        on
      );
      document.addEventListener(
        'visibilitychange',
        () => document.hidden && finish(false),
        on
      );
      // A finger's moves all go to the node it first touched, even once that
      // node has left the page: a picture that loaded under the finger
      // during the hold, or the tile itself, taken into another group as a
      // new element. Neither the tile's listener nor the window's sees a
      // move there, so the node carries its own.
      for (const target of [touched, window]) {
        target.addEventListener('touchmove', holdPageStill, {
          passive: false,
          signal
        });
      }
      hold = window.setTimeout(lift, TOUCH_HOLD_MS);
    }
    return true;
  }

  return { order, moved, draggingId, dropTarget, onPointerDown };
}

/** Cancels a finger's scroll while a tile it lifted is being dragged. */
function holdPageStill(event: Event) {
  if (
    event.cancelable &&
    document.documentElement.classList.contains(LIFTED_ROOT_CLASS)
  ) {
    event.preventDefault();
  }
}

/**
 * Keeps the dragged tile under the pointer, wherever its slot now is.
 *
 * Down a column (`y`) the tile only slides up and down, and never past the
 * list's visible box: a list that scrolls counts a transformed child in its
 * scroll area, so a row pulled past its edge or sideways would grow it and
 * raise scrollbars mid-drag. A grid tile follows the pointer anywhere in
 * its shelf but stops at the shelf's edge: the shelf clips it, and a card
 * cut off there read as broken. The pointer goes on alone to the folders and
 * shelves in the column, which light up under it; the root class says it
 * has left, so the column's targets show only then.
 */
function followPointer(
  tile: HTMLElement | undefined,
  current: DragSession,
  axis: 'x' | 'y'
) {
  if (!tile) {
    return;
  }
  const box = tile.getBoundingClientRect();
  // The drawn box is scaled about the grab point (lifted, or shrunk over a
  // target): undo that to find the slot, or a shrunk tile drifts off the
  // pointer by the part of the grab offset the scale took away.
  const scale = Number.parseFloat(getComputedStyle(tile).scale) || 1;
  const slotLeft = box.left - current.tx - current.grabX * (1 - scale);
  const slotTop = box.top - current.ty - current.grabY * (1 - scale);
  let tx = current.x - current.grabX - slotLeft;
  let ty = current.y - current.grabY - slotTop;
  const list = axis === 'y' ? tile.parentElement : null;
  if (list) {
    tx = 0;
    const top = list.getBoundingClientRect().top + list.clientTop;
    const bottom = top + list.clientHeight;
    ty = Math.max(top - slotTop, Math.min(ty, bottom - box.height - slotTop));
  } else if (current.clip) {
    const edge = current.clip.getBoundingClientRect();
    const left = edge.left + current.clip.clientLeft;
    const top = edge.top + current.clip.clientTop;
    const right = left + current.clip.clientWidth;
    const bottom = top + current.clip.clientHeight;
    // The drawn box (lifted, or shrunk over a target) less the current
    // translation: the same offset holds for the next translation.
    const drawnLeft = box.left - current.tx;
    const drawnTop = box.top - current.ty;
    tx = clampInto(tx, left - drawnLeft, right - box.width - drawnLeft);
    ty = clampInto(
      ty,
      top + CLIP_TOP_ROOM_PX - drawnTop,
      bottom - box.height - drawnTop
    );
    // The column lies to the shelf's left (a strip above it when narrow):
    // only past those edges is the pointer heading for its targets.
    document.documentElement.classList.toggle(
      DRAGGING_OUT_ROOT_CLASS,
      current.x < left || current.y < top
    );
  }
  current.tx = tx;
  current.ty = ty;
  // The translate property, not transform: it applies outside the tile's
  // CSS scale, so a shrunk tile moves the full distance the pointer does.
  tile.style.translate = `${tx}px ${ty}px`;
}

/** Disarms a timeout held in a ref, such as a dropped order's fallback. */
function clearTimer(timer: { current: number | null }) {
  if (timer.current !== null) {
    window.clearTimeout(timer.current);
    timer.current = null;
  }
}

/** Keeps `value` inside the margins, or centred when there is no room. */
function clampInto(value: number, min: number, max: number): number {
  const low = min + CLIP_MARGIN_PX;
  const high = max - CLIP_MARGIN_PX;
  if (low > high) {
    return (min + max) / 2;
  }
  return Math.max(low, Math.min(value, high));
}

function scrollStep(depth: number): number {
  return Math.min(AUTO_SCROLL_MAX_STEP_PX, Math.max(2, Math.ceil(depth / 3)));
}

function scrollParent(element: HTMLElement): HTMLElement | null {
  for (
    let node = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const { overflowY } = getComputedStyle(node);
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight
    ) {
      return node;
    }
  }
  return null;
}

function clipParent(element: HTMLElement): HTMLElement | null {
  for (
    let node = element.parentElement;
    node && node !== document.body;
    node = node.parentElement
  ) {
    const { overflowX, overflowY } = getComputedStyle(node);
    if (overflowX !== 'visible' || overflowY !== 'visible') {
      return node;
    }
  }
  return null;
}

function prefersReducedMotion(): boolean {
  return (
    document.documentElement.dataset.reducedMotion === 'true' ||
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}
