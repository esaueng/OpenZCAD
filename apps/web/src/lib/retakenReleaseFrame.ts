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
 * It follows a previewer's publishes. A cleared preview forgets its frame:
 * the previewer no longer shows anything, so showing that frame again could
 * leave it standing after the previewer's next clear.
 */
export class RetakenReleaseFrame<TFrame> {
  private readonly valueOf: (frame: TFrame) => number;
  /** The frame the previewer published last, until it published none. */
  private shown: TFrame | null = null;
  private held: { value: number; frame: TFrame | null } | null = null;

  constructor(valueOf: (frame: TFrame) => number) {
    this.valueOf = valueOf;
  }

  /** The previewer published `frame`, or cleared its preview (null). */
  published(frame: TFrame | null): void {
    this.shown = frame;
    if (!this.held) return;
    if (frame === null) this.held.frame = null;
    else if (this.valueOf(frame) === this.held.value) this.held.frame = frame;
  }

  /**
   * A drag took again the release let go at `value`. The frame on screen is
   * kept when it shows that value.
   */
  begin(value: number): void {
    const shown = this.shown;
    this.held = {
      value,
      frame: shown !== null && this.valueOf(shown) === value ? shown : null
    };
  }

  /** Whether the retake under way set aside a release let go at `value`. */
  holds(value: number): boolean {
    return this.held?.value === value;
  }

  /** The frame of the release let go at `value`, while its retake lasts. */
  frameFor(value: number): TFrame | null {
    return this.held?.value === value ? this.held.frame : null;
  }

  /** The retake's drag ended. */
  end(): void {
    this.held = null;
  }
}
