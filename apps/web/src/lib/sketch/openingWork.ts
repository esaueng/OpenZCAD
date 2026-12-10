/**
 * The sketch work still running, kept per sketch opening (`sketchEntryRef`
 * in App), so Finish Sketch waits only for the opening it closes (#2998).
 *
 * A sketch edit solves before it commits, and its commit rebuilds the
 * features built on the sketch. Finish Sketch waits for both before it
 * reports, because the edit may yet be refused (#2471). The user may leave
 * a sketch and open another while a solve runs: the later opening's Finish
 * must not wait for it, and its result must not be read as the later
 * opening's.
 */
export class SketchOpeningWork {
  /** Solves running, per opening. */
  private readonly solves = new Map<number, number>();
  /** Edits committing (and the fillet's solve), with their opening. */
  private readonly tracked = new Map<Promise<void>, number>();

  /**
   * Counts a solve in `opening` starting (`true`) or ending (`false`).
   * Each handler pairs its `true` with a `false` in `finally`, with the
   * same opening, so an older solve ending never clears a newer one.
   */
  setSolving(solving: boolean, opening: number): void {
    // An unmatched end (0 or below) leaves nothing counted.
    const count = (this.solves.get(opening) ?? 0) + (solving ? 1 : -1);
    if (count > 0) this.solves.set(opening, count);
    else this.solves.delete(opening);
  }

  /** True while any opening has a solve running (the solving bar). */
  anySolving(): boolean {
    return this.solves.size > 0;
  }

  /** Holds `opening`'s Finish until `work` settles. */
  track<T>(work: Promise<T>, opening: number): Promise<T> {
    const settled = work.then(
      () => undefined,
      () => undefined
    );
    this.tracked.set(settled, opening);
    void settled.then(() => this.tracked.delete(settled));
    return work;
  }

  /** True while `opening` has a solve running or an edit committing. */
  busy(opening: number): boolean {
    return (
      (this.solves.get(opening) ?? 0) > 0 || this.inFlight(opening).length > 0
    );
  }

  /**
   * Waits until `opening` has nothing solving or committing, then one task
   * more so the callers' own handlers (their refusal status and error) have
   * run. No cap: every solve ends with its handler's `finally` (re-check of
   * #2934). Work from other openings does not hold it (#2998).
   */
  async settle(opening: number): Promise<void> {
    while (this.busy(opening)) {
      const inFlight = this.inFlight(opening);
      if (inFlight.length > 0) await Promise.all(inFlight);
      else await new Promise<void>((resolve) => setTimeout(resolve, 25));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
  }

  private inFlight(opening: number): Promise<void>[] {
    return [...this.tracked]
      .filter(([, of]) => of === opening)
      .map(([work]) => work);
  }
}

/**
 * `publish` for work begun in sketch opening `opening`: it goes through
 * only while that opening is still the current one. Once the user opened
 * another sketch, or this one again, that opening's Finish no longer waits
 * for the work, so a late result must not replace what the later opening
 * says, its Finish status included (#2998).
 */
export function openingScoped<Args extends unknown[]>(
  currentOpening: () => number,
  opening: number,
  publish: (...args: Args) => void
): (...args: Args) => void {
  return (...args) => {
    if (currentOpening() === opening) publish(...args);
  };
}
