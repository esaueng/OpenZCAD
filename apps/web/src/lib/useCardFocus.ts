import { useLayoutEffect, useRef, type RefObject } from 'react';
import { menuOpenerFor } from './useMenuKeyboard';

export interface CardFocusOptions {
  /** Off while the card is a page of something else that has the focus. */
  enabled?: boolean;
  /**
   * Where focus goes when the card closes with it. Read then, so the opener
   * can be refused: a tool that went on to its next step has no way back.
   */
  onClose?: (opener: HTMLElement | null) => HTMLElement | null;
}

/**
 * The keyboard half of a card that opens over the stage without a backdrop.
 *
 * Opening one from a menu or a key left focus on the page body, so Escape
 * and Tab went to the top of the app rather than to the card that had just
 * appeared. The card's `ref` element takes it (a heading with
 * `tabIndex={-1}`, or its first choice), and gives it back to what had it.
 * Nothing is trapped: the stage behind is still there to be used, and focus
 * that has left the card stays where the user put it.
 */
export function useCardFocus<T extends HTMLElement>({
  enabled = true,
  onClose
}: CardFocusOptions = {}): RefObject<T | null> {
  const ref = useRef<T>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // A layout effect: its cleanup runs while the card is still in the page,
  // which is the last moment that says whether focus is inside it.
  useLayoutEffect(() => {
    const target = ref.current;
    if (!enabled || !target) return;
    const active = document.activeElement;
    const opener =
      menuOpenerFor(active) ??
      (active instanceof HTMLElement && active !== document.body
        ? active
        : null);
    const card = target.closest('[data-card-focus]') ?? target;
    target.focus({ preventScroll: true });
    return () => {
      if (!card.contains(document.activeElement)) return;
      requestAnimationFrame(() => {
        // Whatever replaced the card may have taken focus itself.
        if (document.activeElement && document.activeElement !== document.body)
          return;
        const back = close.current ? close.current(opener) : opener;
        if (back?.isConnected) back.focus({ preventScroll: true });
      });
    };
  }, [enabled]);
  return ref;
}
