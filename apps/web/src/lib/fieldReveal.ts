/**
 * Keeps the field being typed into in view when an on-screen keyboard
 * shortens what it scrolls in.
 *
 * The iPad and iPhone app ends its web view at the keyboard's top rather than
 * let WebKit scroll the page up under it, so every panel and dialog shrinks
 * as the keyboard rises. A field low in one then ended below its fold, still
 * focused, and was typed into blind.
 */

/** Room left around a field scrolled into view, in CSS px. */
const REVEAL_MARGIN = 12;

/**
 * Scrolls `scroller` just enough to show `element` whole, if it can, with
 * the name over it. What the scroller pins over its content (a running
 * tool's row, a form's Apply) is its scroll padding, as for the browser's
 * own scrolling: a field behind either was typed into blind.
 */
export function revealInside(scroller: HTMLElement, element: HTMLElement) {
  const box = scroller.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  const style = getComputedStyle(scroller);
  const pinned = (value: string) => Number.parseFloat(value) || 0;
  const top = box.top + pinned(style.scrollPaddingTop) + REVEAL_MARGIN;
  const bottom = box.bottom - pinned(style.scrollPaddingBottom) - REVEAL_MARGIN;
  // The field's name stands over it, in the same block, and comes along
  // where both fit.
  const block = element.closest('label, .field')?.getBoundingClientRect();
  const from =
    block && rect.bottom - block.top <= bottom - top
      ? Math.min(block.top, rect.top)
      : rect.top;
  if (rect.bottom > bottom) {
    scroller.scrollTop += Math.min(rect.bottom - bottom, from - top);
  } else if (from < top) {
    scroller.scrollTop -= Math.min(top - from, bottom - rect.bottom);
  }
}

const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'number',
  'password',
  'tel',
  'url'
]);

/** Whether focus here brings up the keyboard. */
export function isTextField(element: HTMLElement): boolean {
  return (
    element instanceof HTMLTextAreaElement ||
    (element instanceof HTMLInputElement &&
      TEXT_INPUT_TYPES.has(element.type)) ||
    element.isContentEditable
  );
}

/** What `element` scrolls in, nearest first, whether or not it scrolls now. */
function scrollersOf(element: HTMLElement): HTMLElement[] {
  const found: HTMLElement[] = [];
  for (
    let current = element.parentElement;
    current && current !== document.body;
    current = current.parentElement
  ) {
    if (/auto|scroll/.test(getComputedStyle(current).overflowY)) {
      found.push(current);
    }
  }
  return found;
}

/**
 * Watches the focused field's own scrollers rather than the window: WKWebView
 * resized for the keyboard does not reliably report a window resize, and a
 * panel takes its new height only after the page has been laid out again.
 * Only one that got shorter moves; a field scrolled away by hand stays away.
 */
export function installFieldReveal(doc: Document = document): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined;
  let observer: ResizeObserver | null = null;
  const release = () => {
    observer?.disconnect();
    observer = null;
  };
  const onFocusIn = (event: FocusEvent) => {
    release();
    const field = event.target;
    if (!(field instanceof HTMLElement) || !isTextField(field)) return;
    const heights = new Map(
      scrollersOf(field).map((element) => [element, element.clientHeight])
    );
    if (heights.size === 0) return;
    observer = new ResizeObserver(() => {
      let shorter = false;
      for (const [element, height] of heights) {
        const next = element.clientHeight;
        shorter ||= next < height;
        heights.set(element, next);
      }
      if (!shorter) return;
      for (const element of heights.keys()) revealInside(element, field);
    });
    for (const element of heights.keys()) observer.observe(element);
  };
  doc.addEventListener('focusin', onFocusIn);
  doc.addEventListener('focusout', release);
  return () => {
    release();
    doc.removeEventListener('focusin', onFocusIn);
    doc.removeEventListener('focusout', release);
  };
}
