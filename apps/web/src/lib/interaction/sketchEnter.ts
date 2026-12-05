import { controlOwnsEnter, isTypingTarget } from '../exactEntryShortcut';
import { sketchToolKeysSuspended, type InteractionState } from './machine';

export function sketchEnterAction(
  state: InteractionState,
  event: KeyboardEvent,
  valueEntryOpen: boolean
): 'end-chain' | 'finish' | null {
  if (
    state.mode !== 'sketch' ||
    event.key !== 'Enter' ||
    event.defaultPrevented ||
    event.repeat ||
    event.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    valueEntryOpen ||
    sketchToolKeysSuspended(state) ||
    controlOwnsEnter(event.target) ||
    (event.target instanceof HTMLElement &&
      (isTypingTarget(event.target) ||
        event.target.closest(
          'button, a[href], [aria-haspopup], [role="menu"]'
        )))
  ) {
    return null;
  }
  // The viewer handles spline and exact-placement Enter first. A line or
  // arc still drawing ends its chain, keeping the tool ready for a new one.
  return state.session.drawing &&
    (state.session.tool === 'line' || state.session.tool === 'arc')
    ? 'end-chain'
    : 'finish';
}
