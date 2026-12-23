/**
 * The newest click on Project sharing in this browser for one account. Its
 * tabs share it, as their copies of the settings cannot say which of two
 * values is newer, nor whether an "on" was chosen in a tab or found there
 * (ADR-024 amendment 2026-12-22).
 */
export interface SharingClick {
  /** Tells it from every other click. */
  id: number;
  on: boolean;
  /**
   * The account took it, or may have and had it undone since. From then on
   * the switch follows the account.
   */
  settled: boolean;
  /** The revisions named by saves of this browser still unanswered. */
  sent: number[];
  /** Nothing read from the account before this revision is newer. */
  asOf: number;
}

/** `userId` is null for a click made while no account was known here. */
function sharingClickKey(userId: string | null): string {
  return `openzcad-sharing-click:v1:${userId ?? ''}`;
}

/** The click kept for `userId`; anything but a whole, valid one is none. */
export function loadSharingClick(userId: string | null): SharingClick | null {
  try {
    const { id, on, settled, sent, asOf } = JSON.parse(
      window.localStorage.getItem(sharingClickKey(userId)) ?? ''
    ) as Record<keyof SharingClick, unknown>;
    return typeof id === 'number' &&
      typeof on === 'boolean' &&
      typeof settled === 'boolean' &&
      Array.isArray(sent) &&
      sent.every(Number.isSafeInteger) &&
      Number.isSafeInteger(asOf)
      ? { id, on, settled, sent: sent as number[], asOf: asOf as number }
      : null;
  } catch {
    return null;
  }
}

/** Keeps `click` for `userId`, or none; an older one never stays instead. */
export function saveSharingClick(
  userId: string | null,
  click: SharingClick | null
): void {
  const key = sharingClickKey(userId);
  try {
    if (click) {
      window.localStorage.setItem(key, JSON.stringify(click));
      return;
    }
  } catch {
    // Full: there is still room for nothing.
  }
  try {
    window.localStorage.removeItem(key);
  } catch {
    // The autosave notices that it was not kept.
  }
}

/** Where the tabs of this browser keep each account's newest sharing click. */
export interface SharingClickStore {
  load(userId: string | null): SharingClick | null;
  save(userId: string | null, click: SharingClick | null): void;
}

/**
 * Decides Project sharing for the settings autosave (ADR-024 amendment
 * 2026-12-22). A save turns it on, over an account that has it off, only for
 * a click "on" for that account that no answer has settled, and that is
 * stored now or was made in this tab with nothing newer read since. An "off"
 * needs no proof.
 */
export class SharingClicks {
  readonly #store: SharingClickStore | undefined;
  /** The last click made in this tab, and whether storage has it. */
  #own: { userId: string | null; click: SharingClick; kept: boolean } | null =
    null;
  /** Whether storage kept the last click written to it. */
  #kept = true;

  constructor(store: SharingClickStore | undefined) {
    this.#store = store;
  }

  /**
   * The click stored for `userId`. An "on" does not count while storage
   * refuses writes: another tab may have failed to store what undid it.
   */
  #stored(userId: string | null): SharingClick | null {
    const click = this.#store?.load(userId) ?? null;
    return click && (this.#kept || !click.on) ? click : null;
  }

  /** The newest click in this browser for `userId`. */
  #newest(userId: string | null): SharingClick | null {
    const stored = this.#stored(userId);
    const own = this.#own?.userId === userId ? this.#own : null;
    if (own && stored?.id === own.click.id) own.click = stored;
    // Which of the two is newer is unknown when this tab's was not stored.
    return stored && (!own || own.kept || own.click.on)
      ? stored
      : (own?.click ?? null);
  }

  #save(userId: string | null, click: SharingClick): void {
    this.#store?.save(userId, click);
    this.#kept =
      JSON.stringify(this.#store?.load(userId)) === JSON.stringify(click);
    if (this.#own?.click.id === click.id)
      this.#own = { userId, click, kept: this.#kept };
  }

  /** Notes a click made in this tab, over the account as of `revision`. */
  note(userId: string | null, on: boolean, revision: number): void {
    const last = this.#newest(userId);
    const click = {
      id: Math.random(),
      on,
      settled: false,
      // Those may still land.
      sent: last?.sent ?? [],
      asOf: Math.max(last?.asOf ?? 0, revision)
    };
    this.#own = { userId, click, kept: false };
    this.#save(userId, click);
  }

  /** Makes a click from before any account was known here one for `userId`. */
  claim(userId: string): void {
    const click = this.#newest(null);
    if (!click) return;
    const known = this.#newest(userId);
    if (this.#own?.click.id === click.id) this.#own.userId = userId;
    // Beside one already for the account, only an "off" is sure to be safe.
    if (!known || (known.id !== click.id && !click.on))
      this.#save(userId, click);
    this.#store?.save(null, null);
  }

  /**
   * Settles an "on" the account, just read at `revision`, has or may have
   * undone. An "off" is settled by the answer to a save only.
   */
  settle(userId: string, enabled: boolean, revision: number): void {
    const click = this.#newest(userId);
    if (!click || click.settled) return;
    const settled =
      click.on &&
      (enabled
        ? revision >= click.asOf
        : // A save that landed left the revision after the one it named. Past
          // that, "on" may have been saved and been turned off since.
          click.sent.some((named) => revision > named + 1));
    this.#save(userId, {
      ...click,
      settled,
      sent: click.sent.filter((named) => named >= revision),
      asOf: settled ? revision : click.asOf
    });
  }

  /**
   * Whether sharing is on for settings that have it `enabled`: never over an
   * account that has it off (`shared`, as of `revision`) without proof.
   * `shared` is null when the account has no settings.
   */
  follow(
    userId: string | null,
    enabled: boolean,
    shared: boolean | null,
    revision: number
  ): boolean {
    const click = this.#newest(userId);
    if (shared === null) return enabled && click?.on !== false;
    // An account read from before the click was last answered says nothing.
    const known = click !== null && revision >= click.asOf;
    if (shared)
      return (!click || click.settled || click.on) && (known || enabled);
    return (
      enabled &&
      click !== null &&
      click.on &&
      !click.settled &&
      (revision <= click.asOf || this.#stored(userId)?.id === click.id)
    );
  }

  /** Whether the account at `revision` may lack a click made here. */
  holdsBack(userId: string, revision: number): boolean {
    const click = this.#newest(userId);
    return (
      click !== null && (click.asOf > revision || !(click.settled || click.on))
    );
  }

  /**
   * Notes a save naming `named`. The function it returns notes the answer:
   * the revision that save left, null when it was refused, and the sharing
   * it sent.
   */
  sending(
    userId: string | null,
    named: number
  ): (revision: number | null, on?: boolean) => void {
    const click = this.#newest(userId);
    if (click && !click.settled)
      this.#save(userId, { ...click, sent: [...click.sent, named] });
    return (revision, on) => {
      const newest = this.#newest(userId);
      if (!newest) return;
      const { sent } = newest;
      const refused = sent.indexOf(named);
      this.#save(
        userId,
        revision === null
          ? { ...newest, sent: sent.filter((_, index) => index !== refused) }
          : {
              ...newest,
              settled:
                newest.settled || (newest.id === click?.id && newest.on === on),
              sent: sent.filter((other) => other >= revision),
              asOf: revision
            }
      );
    };
  }
}
