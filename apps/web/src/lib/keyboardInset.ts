import { useLayoutEffect, type RefObject } from 'react';

/**
 * How far an on-screen keyboard reaches up from the bottom of the layout
 * viewport, in CSS pixels. Browsers that resize only the visual viewport for
 * the keyboard (iOS Safari, Android Chrome since 108) leave `100dvh` and
 * `innerHeight` alone, so a full-height surface would sit behind it. Zero
 * without the Visual Viewport API.
 */
export function keyboardInset(): number {
  const visual = window.visualViewport;
  if (!visual) return 0;
  return Math.max(0, window.innerHeight - visual.height - visual.offsetTop);
}

/**
 * Keeps `--keyboard-inset` on `element` equal to {@link keyboardInset} as the
 * visual viewport changes, calling `onChange` after each update. Returns the
 * cleanup, which stops watching and removes the property.
 */
export function watchKeyboardInset(
  element: HTMLElement,
  onChange?: () => void
): () => void {
  const visual = window.visualViewport;
  const update = () => {
    element.style.setProperty(
      '--keyboard-inset',
      `${Math.round(keyboardInset())}px`
    );
  };
  const onResize = () => {
    update();
    onChange?.();
  };
  update();
  visual?.addEventListener('resize', onResize);
  visual?.addEventListener('scroll', onResize);
  return () => {
    visual?.removeEventListener('resize', onResize);
    visual?.removeEventListener('scroll', onResize);
    element.style.removeProperty('--keyboard-inset');
  };
}

/**
 * Ends a full-height shell at the on-screen keyboard's top. The native app
 * resizes its web view for the keyboard (`WorkspaceViewController`); Safari
 * and an installed web app only shrink the visual viewport and pan the page,
 * which pushed the shell's header offscreen to show a field in its sheet.
 *
 * `--keyboard-inset` on `shell` is the keyboard's whole height, whatever
 * Safari has panned by: the shell sized by it fits above the keyboard, so the
 * pan is undone and the field, now laid out higher, scrolled into view. Zero
 * while the page is pinch-zoomed, which shrinks the visual viewport too.
 */
export function watchShellKeyboard(shell: HTMLElement): () => void {
  return watchWholeKeyboard(shell, () => true).stop;
}

/**
 * The same for a sheet over the regular workspace's stage, whose shell stays
 * as it is: only while the field typed in is the sheet's own. With the
 * keyboard up for another (the search bar at the window's foot), the browser
 * pans to it, and undoing that pan would put it back under the keyboard.
 */
export function watchSheetKeyboard(sheet: HTMLElement): () => void {
  const { update, stop } = watchWholeKeyboard(sheet, () =>
    sheet.contains(sheet.ownerDocument.activeElement)
  );
  // Focus going from a field to one elsewhere leaves the keyboard up, with
  // no change to the viewport to hear of. Focus has left before it arrives.
  let left = 0;
  const onFocusOut = () => {
    cancelAnimationFrame(left);
    left = requestAnimationFrame(update);
  };
  sheet.addEventListener('focusin', update);
  sheet.addEventListener('focusout', onFocusOut);
  return () => {
    cancelAnimationFrame(left);
    sheet.removeEventListener('focusin', update);
    sheet.removeEventListener('focusout', onFocusOut);
    stop();
  };
}

function watchWholeKeyboard(
  shell: HTMLElement,
  typing: () => boolean
): { update(): void; stop(): void } {
  const visual = window.visualViewport;
  if (!visual) return { update: () => undefined, stop: () => undefined };
  let inset = 0;
  const update = () => {
    const zoomed = Math.abs((visual.scale ?? 1) - 1) > 0.01;
    const next =
      zoomed || !typing()
        ? 0
        : Math.max(0, Math.round(window.innerHeight - visual.height));
    if (next !== inset) {
      inset = next;
      shell.style.setProperty('--keyboard-inset', `${inset}px`);
      const field = shell.ownerDocument.activeElement;
      if (inset > 0 && field && shell.contains(field)) {
        field.scrollIntoView?.({ block: 'nearest' });
      }
    }
    if (inset > 0 && (visual.offsetTop > 0 || window.scrollY > 0)) {
      window.scrollTo(0, 0);
    }
  };
  update();
  visual.addEventListener('resize', update);
  visual.addEventListener('scroll', update);
  return {
    update,
    stop: () => {
      visual.removeEventListener('resize', update);
      visual.removeEventListener('scroll', update);
      shell.style.removeProperty('--keyboard-inset');
    }
  };
}

/** {@link watchKeyboardInset} for the mounted element behind `ref`. */
export function useKeyboardInset(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    return watchKeyboardInset(element);
  }, [ref]);
}
