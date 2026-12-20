import { operationSelectionKey, type InteractionState } from './machine';

/**
 * Whether a release let go after `refused` holds the card the user sees now,
 * so `refused`'s refusal is reported in the status line rather than on it.
 *
 * `owner` is the newest release made (its record, kept until its own
 * outcome): it holds the card only while the card is on the selection it was
 * made on. A retake does not change it, so an older refusal never fails a
 * drag that took that release back; a release on another face does not hold
 * this one's card, so a refusal on the face picked again still lands there.
 */
export function cardHeldByNewerRelease(
  owner: { interaction: InteractionState } | null,
  refused: { interaction: InteractionState } | null,
  current: InteractionState
): boolean {
  return (
    owner !== null &&
    owner !== refused &&
    operationSelectionKey(owner.interaction) === operationSelectionKey(current)
  );
}
