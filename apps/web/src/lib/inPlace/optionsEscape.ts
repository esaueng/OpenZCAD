import { useEffect, type RefObject } from 'react';

/**
 * Escape closes a command's open Options before it cancels the command. The
 * disclosure had no Escape of its own, so the one press meant to put the
 * sheet away dropped the whole command, its picks and its values with it.
 *
 * Heard on the document rather than on the disclosure: a pointer that opened
 * it need not have left focus inside (Safari gives a clicked summary none),
 * and the workspace's own Escape listens on the window, one step further out.
 * A field in the sheet, the keypad or a menu has already spent the press it
 * took for itself by then.
 */
export function useOptionsEscape(
  ref: RefObject<HTMLDetailsElement | null>,
  open: boolean
) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      const details = ref.current;
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        !details?.open ||
        // Behind a dialog (Settings) the press is that dialog's.
        details.closest('[inert]')
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      // Focus in the sheet would be left on something no longer drawn.
      if (details.contains(document.activeElement))
        details.querySelector('summary')?.focus({ preventScroll: true });
      details.open = false;
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [ref, open]);
}
