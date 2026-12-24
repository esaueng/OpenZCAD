import { useLayoutEffect, type RefObject } from 'react';

/** The least a half sheet stands at, so its page still reads as a sheet. */
export const SHEET_HUG_MIN_PX = 160;

/**
 * The height `sheet` needs to show `body` whole, with what stands over and
 * under it (its head, a keypad docked at its foot). Read from the content's
 * own boxes: the body scrolls, so its `scrollHeight` is never under the
 * height the sheet already gives it.
 */
export function sheetContentHeight(
  sheet: HTMLElement,
  body: HTMLElement
): number {
  const box = body.getBoundingClientRect();
  const style = getComputedStyle(body);
  let bottom = 0;
  for (const child of body.children) {
    const rect = child.getBoundingClientRect();
    if (rect.height > 0) {
      bottom = Math.max(bottom, rect.bottom - box.top + body.scrollTop);
    }
  }
  const content = bottom + (Number.parseFloat(style.paddingBottom) || 0);
  const most = Number.parseFloat(style.maxHeight);
  const foot = sheet.querySelector<HTMLElement>(':scope > .compact-sheet-foot');
  return Math.ceil(
    body.offsetTop +
      (Number.isFinite(most) ? Math.min(content, most) : content) +
      (foot?.offsetHeight ?? 0)
  );
}

/**
 * Publishes the open content's height on the sheet as `--sheet-hug`, which a
 * half sheet stands at when it is under half the stage (compact-shell.css):
 * two controls at half stood over 200 px of blank sheet that hid the model.
 * A length rather than `height: auto`, so the change of height still moves.
 */
export function useSheetHug(
  sheetRef: RefObject<HTMLElement | null>,
  shown: string,
  active: boolean
): void {
  useLayoutEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet || !active || typeof ResizeObserver === 'undefined') return;
    const body = sheet.querySelector<HTMLElement>(
      ':scope > .compact-sheet-body:not([hidden])'
    );
    if (!body) return;
    const foot = sheet.querySelector(':scope > .compact-sheet-foot');
    let said = 0;
    const measure = () => {
      const height = sheetContentHeight(sheet, body);
      if (height === said) return;
      said = height;
      sheet.style.setProperty('--sheet-hug', `${height}px`);
    };
    const sizes = new ResizeObserver(measure);
    const watch = () => {
      sizes.disconnect();
      for (const child of body.children) sizes.observe(child);
      if (foot) sizes.observe(foot);
      measure();
    };
    watch();
    const children = new MutationObserver(watch);
    children.observe(body, { childList: true });
    return () => {
      sizes.disconnect();
      children.disconnect();
      sheet.style.removeProperty('--sheet-hug');
    };
  }, [sheetRef, shown, active]);
}
