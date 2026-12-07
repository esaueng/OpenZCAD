import { createContext } from 'react';

/**
 * Brings a History row into view from outside the list (the History
 * details' Show button): the list clears a find filter that hides the row,
 * as Show latest does, then scrolls to it. Null outside a History list.
 */
export const HistoryRevealContext = createContext<
  ((nodeId: string) => void) | null
>(null);
