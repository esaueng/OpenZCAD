import { useEffect, useRef, type RefObject } from 'react';

/** What to look for once the control that started the work is drawn anew. */
interface Opener {
  element: HTMLElement;
  name: string | null;
}

const nameOf = (element: HTMLElement) =>
  element.getAttribute('aria-label') ?? element.textContent?.trim() ?? null;

/** Takes the focus if it can: hidden, inert or disabled, it does not. */
function takesFocus(element: HTMLElement | null | undefined): boolean {
  if (!element?.isConnected) return false;
  element.focus({ preventScroll: true });
  return document.activeElement === element;
}

/**
 * Escape ends a tool, a card or a sketch, and with it the control that had
 * the focus. The tray it was started from is drawn anew then, so nothing
 * could give the focus back: it fell to the page, or to the sheet's height
 * slider, whose ring stood round the whole row, cut off by the tabs. It goes
 * to the button that started the work, found again by its name in the tray or
 * on the empty stage, else to the tray's All tools, else its first control.
 *
 * Work begun with nothing in focus (a shortcut, a tap where taps move no
 * focus) gives none back: a ring on a button nobody chose says nothing. Only
 * Escape is answered: held, Enter's repeat would press what it landed on.
 */
export function useEscapeReturn(
  chrome: RefObject<HTMLElement | null>,
  working: boolean
): void {
  const opener = useRef<Opener | null>(null);
  const escaped = useRef(false);
  const workingRef = useRef(working);
  workingRef.current = working;

  useEffect(() => {
    // What had the focus when the work began. A tool picked from a page (All
    // tools) goes through the slider on its way there: it is no opener. Nor
    // is the tool's own row, which takes the focus before it counts as work.
    const onFocus = (event: FocusEvent) => {
      const target = event.target;
      if (workingRef.current || !(target instanceof HTMLElement)) return;
      if (
        target.getAttribute('role') === 'slider' ||
        target.closest('.compact-command-row')
      ) {
        return;
      }
      opener.current = { element: target, name: nameOf(target) };
    };
    // Left for the page while still there, it opened nothing; a control the
    // work took away with it did, and is looked for by its name.
    const onBlur = (event: FocusEvent) => {
      const left = event.target;
      if (workingRef.current || event.relatedTarget) return;
      queueMicrotask(() => {
        if (
          opener.current?.element === left &&
          opener.current.element.isConnected
        ) {
          opener.current = null;
        }
      });
    };
    const onKey = (event: KeyboardEvent) => {
      escaped.current = event.key === 'Escape';
    };
    const onPress = (event: Event) => {
      escaped.current = false;
      if (workingRef.current) return;
      const target = event.target;
      if (
        !(target instanceof Node) ||
        !opener.current?.element.contains(target)
      ) {
        opener.current = null;
      }
    };
    document.addEventListener('focusin', onFocus);
    document.addEventListener('focusout', onBlur);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('pointerdown', onPress, true);
    return () => {
      document.removeEventListener('focusin', onFocus);
      document.removeEventListener('focusout', onBlur);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('pointerdown', onPress, true);
    };
  }, []);

  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  const wasWorking = useRef(working);
  useEffect(() => {
    const ended = wasWorking.current && !working;
    wasWorking.current = working;
    if (!ended || !escaped.current) return;
    const from = opener.current;
    const back = () => {
      if (workingRef.current) return;
      const active = document.activeElement;
      const onSlider = active?.classList.contains('compact-sheet-grabber');
      const lost = !active || active === document.body;
      if (!onSlider && !(lost && from)) return;
      const root = chrome.current?.closest('.app-shell');
      if (!root) return;
      const inTray = [
        ...root.querySelectorAll<HTMLElement>('.compact-tray-slot button')
      ];
      const onStage = root.querySelectorAll<HTMLElement>('.stage-empty button');
      const twin = from?.name
        ? [...onStage, ...inTray].find((item) => nameOf(item) === from.name)
        : null;
      [
        from?.element,
        twin,
        inTray.find((item) => item.classList.contains('compact-tray-all')),
        ...inTray
      ].some(takesFocus);
    };
    // Two frames: the card's own way back first (`useCardFocus`), then the
    // tray and the stage as they are drawn without the work.
    cancelAnimationFrame(frame.current);
    frame.current = requestAnimationFrame(() => {
      frame.current = requestAnimationFrame(back);
    });
  }, [chrome, working]);
}
