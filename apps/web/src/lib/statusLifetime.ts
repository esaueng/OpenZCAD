/**
 * The status line is a log of what just happened, not a description of the
 * present. A message that stays after its action is over reads as a fresh
 * complaint about whatever the user did next, so informational messages
 * expire; only text that describes a mode the user is still in stays.
 */

/** How long an informational message stays on the bar. */
export const STATUS_LIFETIME_MS = 8000;

/**
 * The same on a touch workspace, where the line stands over the model: long
 * enough for its few words. A warning keeps the full time, and so does a
 * line with a button on it.
 */
export const TOUCH_STATUS_LIFETIME_MS = 4000;

/**
 * How often the bar counts a live message's lifetime. The lifetime is time
 * the page could draw the message, not wall time: opening a project mounts
 * the viewer, whose first frame can hold the main thread for seconds while
 * its shaders compile (a slow GPU, software GL in CI), and a message set
 * around it — "Opened …", a refused shortcut — used to spend its whole
 * lifetime frozen and expire the moment the page could paint again.
 */
export const STATUS_CLOCK_STEP_MS = 250;

/**
 * Adds the time since the last count to a message's lifetime. A gap longer
 * than a late step is the page unable to draw, so it counts as one late step
 * and no more.
 */
export function advanceStatusClock(elapsed: number, gap: number): number {
  return elapsed + Math.min(Math.max(gap, 0), 2 * STATUS_CLOCK_STEP_MS);
}

/**
 * A message younger than this survives a selection change. Pick handlers
 * retire the previous message and then set their own in the same tick, and
 * the order those two land in must not decide whether the new one shows.
 */
export const STATUS_SETTLE_MS = 300;

/** The cards that take Assemble's panel, one at a time. */
export type AssemblyCard = 'joint' | 'motion' | 'gears';

export interface StatusEntry {
  text: string;
  /** A tool-state transition must not wait behind an obsolete message. */
  immediate?: boolean;
  /** Full diagnostic retained for the Activity log, never the compact bar. */
  detail?: string;
  /**
   * `detail` said to whoever typed the value: what the toast's Why? opens
   * where the diagnostic speaks of tokens. The log keeps `detail` itself.
   */
  why?: string;
  /** When the message was set (ms since the epoch); 0 retires it at once. */
  at: number;
  /** Mode text that describes a state the user is still in; never expires. */
  sticky: boolean;
  /**
   * Lane-only: where the user now is (a workspace switch), not something
   * that happened to the model, so the activity log leaves it out.
   */
  unlogged?: boolean;
  /**
   * The outcome's own tone, set where the outcome is known: a success that
   * names a feature ("Duplicated Error Check.") is not a warning for the
   * words in that name. Without it the tone is read from the text.
   */
  tone?: 'ready' | 'warning';
  /**
   * The press did nothing, and nothing was wrong with it ("Nothing to
   * undo."): the dot is grey, not the green of something done.
   */
  neutral?: boolean;
  /**
   * Set by the source that refused what was asked (a refused command, edit,
   * pick or placement), never read from the words: a success naming a
   * feature "No Change" is not a refusal for that name. On the regular
   * stage a refusal stays until closed or replaced, with Why? to read it
   * whole (U13 owner decision 8); a retirement takes it off even when it
   * was set sticky, since it describes an attempt, not a mode.
   */
  refusal?: boolean;
  /**
   * The refusal the tool card on screen shows itself (a direct edit's
   * failed release, drawn on the card): the toast stays muted behind it
   * rather than saying it twice. Any other refusal shows over the card.
   */
  onCard?: boolean;
  /**
   * Set where a command is put away with nothing done ("Box canceled;
   * nothing was added."), never read from the words: "Opened Order
   * canceled." names a project. It is about the command that has gone, so
   * the next one to open takes it off rather than standing under it for the
   * rest of its lifetime.
   */
  commandEnd?: boolean;
  /**
   * Only counts what is selected ("2 bodies selected."), with nothing to do
   * next: the toast stays muted while the pick's own heading is up, which
   * names the pick and its number. A line that says more is a notice.
   */
  selectionCount?: boolean;
  /**
   * The assembly card this is the first step of ("Joint · click the part
   * that moves."): it goes with that card, not eight seconds later.
   */
  cardStep?: AssemblyCard;
}

/** The mark for a message that only says a command was put away. */
export const COMMAND_END = { commandEnd: true } as const;

/** The mark for a message that only counts what is selected. */
export const SELECTION_COUNT = { selectionCount: true } as const;

/** What reads as a refusal or a failure in a status with no tone of its own. */
const WARNING_STATUS_PATTERN =
  /fail|error|invalid|unable|denied|cannot|can't|not changed|not applied|no change|refus/i;

/**
 * A status's tone: the outcome's own, where it was set with one, or else
 * read from the text, where a refusal is a warning, not a "ready" dot
 * (design review I77).
 */
export function statusEntryTone(
  entry: Pick<StatusEntry, 'text' | 'tone' | 'refusal'>
): 'ready' | 'warning' {
  return (
    entry.tone ??
    (entry.refusal || WARNING_STATUS_PATTERN.test(entry.text)
      ? 'warning'
      : 'ready')
  );
}

export function statusExpiresAt(entry: {
  at: number;
  sticky: boolean;
}): number | null {
  return entry.sticky ? null : entry.at + STATUS_LIFETIME_MS;
}

/**
 * What opening a command does to the line: a message that only said the last
 * one was put away goes, and any other stays.
 */
export function clearCommandEnd(entry: StatusEntry): StatusEntry {
  return entry.commandEnd && entry.at !== 0 ? { ...entry, at: 0 } : entry;
}

/**
 * What closing an assembly card does, or another taking its place (Make it
 * move's "Pick on the model" opens the joint card): its first step goes with
 * it. `open` is the card now on screen.
 */
export function clearCardStep(
  entry: StatusEntry,
  open: AssemblyCard | null
): StatusEntry {
  return entry.cardStep && entry.cardStep !== open && entry.at !== 0
    ? { ...entry, at: 0 }
    : entry;
}

/**
 * Takes a message off the bar at once, but only while the bar still shows
 * it: one that has turned false (the bodies a notice named as missing are
 * built again) must not stand, while a newer message set since stays. A
 * sticky mode line is never withdrawn this way.
 */
export function withdrawStatus(entry: StatusEntry, text: string): StatusEntry {
  if ((entry.sticky && !entry.refusal) || entry.text !== text || entry.at === 0)
    return entry;
  return { ...entry, at: 0 };
}

/**
 * The entry a write leaves. A refusal stays one when the same words are
 * written again unmarked within the settle window: a validated run publishes
 * its refusal marked, and a caller republishing the failure it was handed
 * (the run's `onFailure`) downgraded it, so it expired with no Why?
 * (re-check of #2546). A different message, or a later one, is its own.
 */
export function nextStatusEntry(
  current: StatusEntry,
  next: StatusEntry
): StatusEntry {
  if (
    next.refusal === undefined &&
    current.refusal &&
    current.text === next.text &&
    current.at !== 0 &&
    next.at - current.at < STATUS_SETTLE_MS
  ) {
    return { ...next, refusal: true };
  }
  return next;
}

/**
 * Whether the stage's toast steps aside for a tool card (or the sketch
 * plane chooser) that says the step itself. A refusal never does, unless
 * it is the very refusal the card shows: a card left holding a failed
 * offset muted a duplicate-name refusal from Parameters, and its Why?
 * (re-check of #2546). A bare count of the selection steps aside for the
 * pick's heading too, which says it.
 */
export function statusMuted(input: {
  cardUp: boolean;
  cardShowsError: boolean;
  /** The pick's heading is up: what is selected, and how many. */
  pickUp: boolean;
  /**
   * The toast has lasting state to show too, a section cut's line or a
   * rebuild's phase. Muting takes those with it, or the count's words from
   * assistive tech, so the count then takes its turn as any message does.
   */
  stateUp: boolean;
  entry: Pick<StatusEntry, 'refusal' | 'onCard' | 'selectionCount'>;
}): boolean {
  if (input.pickUp && !input.stateUp && input.entry.selectionCount) return true;
  if (!input.cardUp) return false;
  if (!input.entry.refusal) return true;
  return Boolean(input.entry.onCard) && input.cardShowsError;
}

export function retireStatus(entry: StatusEntry, now: number): StatusEntry {
  // A refusal set sticky (a face set Offset refused) is the attempt's, not
  // a mode's: a cleared pick or Escape retires it like any other message.
  if ((entry.sticky && !entry.refusal) || now - entry.at < STATUS_SETTLE_MS) {
    return entry;
  }
  return entry.at === 0 ? entry : { ...entry, at: 0 };
}
