import { controlOwnsEnter, isTypingTarget } from '../exactEntryShortcut';
import {
  sketchPickArmed,
  sketchToolKeysSuspended,
  type InteractionState
} from './machine';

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
    sketchPickArmed(state) ||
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
  if (!state.session.drawing) return 'finish';
  // The viewer handles spline and exact-placement Enter first. End a line
  // or arc chain, and leave other shapes waiting for their remaining picks.
  return state.session.tool === 'line' || state.session.tool === 'arc'
    ? 'end-chain'
    : null;
}
