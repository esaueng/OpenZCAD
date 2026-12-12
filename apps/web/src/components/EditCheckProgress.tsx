import { useEffect, useRef, useState } from 'react';

/** Shorter checks pass without a card: it would only flash. */
export const EDIT_CHECK_SHOWN_AFTER_MS = 1_500;
/** Past this a check is called slow, and Cancel is offered as the way out. */
export const EDIT_CHECK_SLOW_AFTER_MS = 30_000;

export interface EditCheckReading {
  /** `performance.now()` when the check now running started; null if none. */
  since: number | null;
  /** Releases waiting behind it. */
  queued: number;
}

/**
 * The direct edit being checked against the exact kernel, while the check
 * takes long enough to notice: how long, how many releases wait behind it,
 * what it waits on, and a way out. A check used to run unseen behind an
 * open operation card (which mutes the status line) for as long as the
 * kernel took, a minute on a long history, while later releases were
 * dropped. Nothing of a cancelled edit reaches the model.
 */
export function EditCheckProgress({
  read,
  waitingFor,
  onCancel,
  now = () => performance.now()
}: {
  read(): EditCheckReading;
  /** The live rebuild it waits behind, as the status bar words it. */
  waitingFor?: string | null;
  onCancel(): void;
  now?: () => number;
}) {
  // Read through a ref: the host renders often (a drag), and a timer reset
  // by every render would never tick.
  const source = useRef({ read, now });
  source.current = { read, now };
  const [reading, setReading] = useState(() => ({ ...read(), at: now() }));
  useEffect(() => {
    const timer = window.setInterval(() => {
      const { read, now } = source.current;
      setReading({ ...read(), at: now() });
    }, 500);
    return () => window.clearInterval(timer);
  }, []);
  if (reading.since === null) return null;
  const elapsed = Math.max(0, reading.at - reading.since);
  if (elapsed < EDIT_CHECK_SHOWN_AFTER_MS) return null;
  const slow = elapsed >= EDIT_CHECK_SLOW_AFTER_MS;
  const queued =
    reading.queued > 0
      ? ` ${reading.queued} more ${reading.queued === 1 ? 'edit waits' : 'edits wait'} behind it.`
      : '';
  return (
    <div
      className={`edit-check-progress${slow ? ' is-slow' : ''}`}
      role="region"
      aria-label="Edit check"
    >
      <span role="status">
        {waitingFor
          ? `Checking the edit, after the model finishes rebuilding (${waitingFor}).`
          : 'Checking the edit against the exact model.'}
        {queued}
        {slow
          ? ' This is taking longer than usual; cancel to keep the model as it is.'
          : ''}
      </span>
      {/* Ticking seconds would be read out every second: the status says
          what changes (slow, queued, waiting on a rebuild). */}
      <small aria-hidden="true">{Math.floor(elapsed / 1000)} s</small>
      <button
        type="button"
        onClick={() => {
          // The edit shown may have landed since the last tick: a click
          // then refreshes the card rather than cancel the edit after it.
          const fresh = source.current.read();
          if (fresh.since !== reading.since) {
            setReading({ ...fresh, at: source.current.now() });
            return;
          }
          onCancel();
        }}
      >
        Cancel
      </button>
    </div>
  );
}
