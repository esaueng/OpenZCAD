import { useLayoutEffect } from 'react';

/**
 * Said on the shell when a notice over the stage comes, changes size, comes
 * to rest or goes. A command's value chips keep clear of it, and the viewer
 * draws only when something asks it to.
 */
export const NOTICE_PLACED_EVENT = 'openzcad:notice-placed';

/** Says it for `card`, the notice as drawn, or null while it is not. */
export function useNoticePlaced(card: HTMLElement | null) {
  useLayoutEffect(() => {
    const shell = card?.closest('.app-shell');
    if (!card || !shell) return;
    const say = () => shell.dispatchEvent(new Event(NOTICE_PLACED_EVENT));
    say();
    const sizes =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(say);
    sizes?.observe(card);
    // It fades in, and glides up as another comes: again once it rests.
    const notice = card.closest('.workspace-toast') ?? card;
    const rested = (event: Event) => {
      if (event.target === notice) say();
    };
    notice.addEventListener('transitionend', rested);
    notice.addEventListener('animationend', rested);
    return () => {
      sizes?.disconnect();
      notice.removeEventListener('transitionend', rested);
      notice.removeEventListener('animationend', rested);
      say();
    };
  }, [card]);
}
