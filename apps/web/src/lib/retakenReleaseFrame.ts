/**
 * The exact display frame of a release whose handle was taken again while it
 * validated (`useRetakenRelease`), for as long as that retake's drag lasts.
 *
 * With no viewport projection only an exact frame can draw a value, and the
 * retake's own frames move on to the values the hand drags through. When the
 * drag ends without an edit of its own, its set-aside release lands with the
 * handle back at the let-go value, so the solid must be drawn there too:
 * clearing the preview drew the committed solid, and keeping the newest
 * frame drew the dragged one. This keeps the let-go value's frame, from
 * before the retake or from the retake itself, to show again then. It also
 * spares a rebuild when the hand presses, or passes back, at that value.
 *
 * A release let go before its first exact frame landed has none to keep. Its
 * own check is that value's rebuild already, and the geometry worker runs it
 * ahead of anything the retake asks for: a fresh rebuild of the let-go value
 * waited for the check and then for itself. So the hand at that value waits
 * for the check (`awaitCheck`), and the check's geometry becomes the frame
 * (`checked`) the moment it answers, wherever the hand is by then.
 *
 * It follows a previewer's publishes. A cleared preview forgets its frames:
 * the previewer no longer shows anything, so showing one again could leave it
 * standing after the previewer's next clear.
 */
export class RetakenReleaseFrame<TFrame> {
  private readonly valueOf: (frame: TFrame) => number;
  /** The frame the previewer published last, until it published none. */
  private shown: TFrame | null = null;
  private sessions = 0;
  private held: {
    session: number;
    value: number;
    frame: TFrame | null;
    /** What the screen showed for the release when it was taken again. */
    before: TFrame | null;
    /** The set-aside release's check has not answered yet. */
    checking: boolean;
    /** The hand waits at `value` for that check (`awaitCheck`). */
    waiting: boolean;
    /**
     * The retake asked for exact frames (`awaitCheck`). A drag drawn by
     * other means (a viewport projection) is never shown the check's.
     */
    exact: boolean;
  } | null = null;

  constructor(valueOf: (frame: TFrame) => number) {
    this.valueOf = valueOf;
  }

  /** The previewer published `frame`, or cleared its preview (null). */
  published(frame: TFrame | null): void {
    this.shown = frame;
    const held = this.held;
    if (!held) return;
    if (frame === null) {
      held.frame = null;
      held.before = null;
    } else if (this.valueOf(frame) === held.value) held.frame = frame;
  }

  /**
   * A drag took again the release let go at `value`, whose check is still
   * running. The frame on screen is kept when it shows that value. Returns
   * the retake's session, for `checked`.
   */
  begin(value: number): number {
    const shown = this.shown;
    this.sessions += 1;
    this.held = {
      session: this.sessions,
      value,
      frame: shown !== null && this.valueOf(shown) === value ? shown : null,
      before: shown,
      checking: true,
      waiting: false,
      exact: false
    };
    return this.sessions;
  }

  /** Whether the retake under way set aside a release let go at `value`. */
  holds(value: number): boolean {
    return this.held?.value === value;
  }

  /** The frame of the release let go at `value`, while its retake lasts. */
  frameFor(value: number): TFrame | null {
    return this.held?.value === value ? this.held.frame : null;
  }

  /**
   * The hand asks for an exact frame of `value`. True when it waits for the
   * set-aside release's check instead, the rebuild of that value already
   * under way, rather than ask for another. Any other value stops the wait.
   */
  awaitCheck(value: number): boolean {
    const held = this.held;
    if (!held) return false;
    held.exact = true;
    held.waiting = held.value === value && held.frame === null && held.checking;
    return held.waiting;
  }

  /**
   * The set-aside release's check of retake `session` answered: `frame` is
   * its geometry, or null when it built nothing showable. On a retake drawn
   * with exact frames it becomes that value's frame wherever the hand is.
   * Says what the previewer does for the
   * hand, now at `handValue`, when it waits for the check: present the
   * frame, or ask for the value's own rebuild (the check gave nothing).
   * Otherwise nothing: the hand moved on, a frame of that value is already
   * there, or the retake is over.
   */
  checked(
    session: number,
    frame: TFrame | null,
    handValue: number | null
  ): 'present' | 'request' | null {
    const held = this.held;
    if (!held || held.session !== session || !held.checking) return null;
    held.checking = false;
    const waited = held.waiting && handValue === held.value;
    held.waiting = false;
    if (held.frame !== null || !held.exact) return null;
    held.frame = frame;
    if (!waited) return null;
    return frame === null ? 'request' : 'present';
  }

  /**
   * What to show while the release let go at `value` lands as it was, the
   * retake abandoned: its frame, or else what the screen showed for it when
   * it was taken again. Never a frame the retake built for another value,
   * which would stand beside the handle back at the let-go value.
   */
  landing(value: number): TFrame | null {
    const held = this.held;
    if (held?.value !== value) return null;
    return held.frame ?? held.before;
  }

  /** The retake's drag ended. */
  end(): void {
    this.held = null;
  }
}

/**
 * What a release was made under: the selection it edits and the document
 * its check rebuilt from.
 */
export interface ReleaseIdentity {
  selectionKey: string;
  baseProjectId: string;
  baseVersion: number;
}

/** Whether `live` is still what `release` was made under. */
export function isSameRelease(
  release: ReleaseIdentity,
  live: ReleaseIdentity | null
): boolean {
  return (
    live !== null &&
    live.selectionKey === release.selectionKey &&
    live.baseProjectId === release.baseProjectId &&
    live.baseVersion === release.baseVersion
  );
}

/**
 * The candidate a set-aside release's check rebuilt, stamped with that
 * release's own identity, or null once the live one (`live`) is no longer
 * that release's. The live selection can move on before the retake hears of
 * it: a candidate stamped from it would pass the rebuild of one wall for a
 * frame of another.
 */
export function releaseCheckCandidate<TCandidate extends ReleaseIdentity>(
  release: ReleaseIdentity,
  live: ReleaseIdentity | null,
  build: () => Omit<TCandidate, keyof ReleaseIdentity> | null
): TCandidate | null {
  if (!isSameRelease(release, live)) return null;
  const candidate = build();
  return candidate ? ({ ...candidate, ...release } as TCandidate) : null;
}
