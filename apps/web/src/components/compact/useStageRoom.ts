import { useEffect, useRef, type RefObject } from 'react';
import type { RequestClearStage } from '../../lib/autoCamera';
import { whenSheetSettles, whenWindowTurns } from './CompactTray';

/**
 * Asks the viewer to keep the model in the part of the stage the compact
 * sheet leaves clear, whatever the sheet holds: a panel, a tray's page, an
 * edit form, a running tool's options. Each of those used to ask for
 * itself, or not at all, so History slid the model aside where Fillet's
 * options stood over it, and only the side sheet ever gave the room back:
 * after Section, Parameters or the keypad the model stayed small in the top
 * of the stage (the UI review).
 *
 * `stands` is a sheet up over the stage (at half or full); `asks`, one the
 * model is framed clear of. The room is asked for once the sheet has
 * settled, stamped with when it rose, so a view the user chooses meanwhile
 * wins (review of #2712), and asked back once it has gone: also when it
 * never asked, since a tool's keypad lifts a handle clear on its own. A
 * request not yet acted on is withdrawn as the sheet goes, and room still
 * owed back is dropped as the next sheet rises: given back late, it ran
 * over the new sheet (the iPhone 17 Pro Max simulator review).
 *
 * A sheet stands only as tall as what it holds, so it asks again as that
 * grows: Joints' short page left the model in view, and the card its Add
 * opened there covered the part it said to tap.
 *
 * A screen turned (on an iPad, its window made wider or narrower) asks too,
 * with or without a sheet: the viewer fits again a view that was a fit, and
 * brings back a model the turn cropped or left off the screen.
 */
export function useStageRoom({
  root,
  request,
  stands,
  asks,
  turns,
  tablet
}: {
  /** An element of the compact chrome, whose sheet this is. */
  root: RefObject<HTMLElement | null>;
  request: RequestClearStage | undefined;
  stands: boolean;
  asks: boolean;
  /** Whether a turned screen is looked at: a mode with a model to show. */
  turns: boolean;
  /** An iPad's window also changes width without turning (Split View). */
  tablet: boolean;
}) {
  const owedBack = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!stands || !request) return;
    owedBack.current?.();
    owedBack.current = null;
    const since = performance.now();
    return () => {
      let withdraw: (() => void) | undefined;
      const stop = whenSheetSettles(sheetIn(root.current), () => {
        withdraw = request({ since, giveBack: true });
      });
      owedBack.current = () => {
        stop();
        withdraw?.();
      };
    };
  }, [request, root, stands]);
  useEffect(() => {
    if (!stands || !asks || !request) return;
    const sheet = sheetIn(root.current);
    let withdraw: (() => void) | undefined;
    let stop: (() => void) | undefined;
    // The tallest it has stood, once settled: null until it first has.
    let tallest: number | null = null;
    const ask = () => {
      const since = performance.now();
      stop = whenSheetSettles(sheet, () => {
        stop = undefined;
        const height = heightOf(sheet);
        // Pulled up and let go, it came back to where it was.
        if (tallest !== null && height <= tallest + GROWN_PX) return;
        tallest = height;
        withdraw?.();
        withdraw = request({ since });
      });
    };
    ask();
    const grown = watchHeight(sheet, (height) => {
      if (!stop && tallest !== null && height > tallest + GROWN_PX) ask();
    });
    return () => {
      grown();
      stop?.();
      withdraw?.();
    };
  }, [asks, request, root, stands]);
  useEffect(() => {
    if (!turns || !request) return;
    let withdraw: (() => void) | undefined;
    let stop: (() => void) | undefined;
    const onTurn = () => {
      const since = performance.now();
      stop?.();
      withdraw?.();
      stop = whenSheetSettles(sheetIn(root.current), () => {
        withdraw = request({ since, rescue: true });
      });
    };
    const stopTurns = tablet
      ? whenWidthChanges(onTurn)
      : whenWindowTurns(onTurn);
    return () => {
      stopTurns();
      stop?.();
      withdraw?.();
    };
  }, [request, root, tablet, turns]);
  // Last, so its cleanup runs after the others': the frame gone, nothing is
  // owed to a stage that has gone with it.
  useEffect(
    () => () => {
      owedBack.current?.();
      owedBack.current = null;
    },
    []
  );
}

function sheetIn(chrome: HTMLElement | null): Element | null {
  return chrome?.querySelector('.compact-sheet') ?? null;
}

/** More than a line's reflow: a sheet this much taller covers more model. */
const GROWN_PX = 24;

function heightOf(sheet: Element | null): number {
  return sheet?.getBoundingClientRect().height ?? 0;
}

/** Runs `run` with the sheet's height as it changes. Returns a cancel. */
function watchHeight(
  sheet: Element | null,
  run: (height: number) => void
): () => void {
  if (!sheet || typeof ResizeObserver === 'undefined') return () => {};
  const observer = new ResizeObserver(() => run(heightOf(sheet)));
  observer.observe(sheet);
  return () => observer.disconnect();
}

/** Runs `run` as the window changes width, not as a keyboard shortens it. */
function whenWidthChanges(run: () => void): () => void {
  let last = window.innerWidth;
  const onResize = () => {
    const now = window.innerWidth;
    if (now === last) return;
    last = now;
    run();
  };
  window.addEventListener('resize', onResize);
  return () => window.removeEventListener('resize', onResize);
}
