import { createContext, useContext, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/**
 * The open page's slot in the sheet's head, beside Close (BottomSheet):
 * where a page's one tool stands instead of taking a row of its own above
 * the page's content (History as text, owner design review N10).
 */
export const SheetHeadActionHost = createContext<HTMLElement | null>(null);

/** Draws `children` in the open page's head, beside Close. */
export function SheetHeadAction({ children }: { children: ReactNode }) {
  const host = useContext(SheetHeadActionHost);
  return host ? createPortal(children, host) : null;
}
