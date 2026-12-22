import { ownEntry } from '@openzcad/shared';
import { COMMAND_ALIASES } from './commandAliases';

/**
 * How the command bar and the Tools drawer find and order commands (U05,
 * research audit ZC-203): typed words match a command's name, its initials
 * ("lp" finds Linear Pattern), its keywords or the other names it is known
 * by ("round" finds Fillet), and a name one slip away when nothing else
 * does ("filet"); an empty search lists what was run
 * recently, then what can run now on the current pick.
 *
 * Recent commands are a device convenience kept beside the other workspace
 * preferences, never in a document: a project would otherwise change each
 * time someone ran a command from the bar.
 */
export const RECENT_COMMANDS_STORAGE_KEY = 'openzcad-recent-commands:v1';
export const MAX_RECENT_COMMANDS = 5;

export interface SearchableCommand {
  id: string;
  label: string;
  group: string;
  keywords?: string[];
  /** A sentence about the command: matched last, and only at a word's start. */
  description?: string;
  /** Non-null: the command cannot run now, and says why. */
  disabledReason?: string | null;
  /** Cross-mode tools appear only in an intentional typed search. */
  modeHint?: string;
  /**
   * The command does not act on the current pick (a body tool while a face
   * is picked). It still runs and still answers a typed search; an empty
   * search leaves it out, and a typed one ranks it below the commands that
   * do act on the pick.
   */
  offPick?: boolean;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

/** The ids run from the bar, most recent first. */
export function loadRecentCommands(
  storage: StorageLike | null = defaultStorage()
): string[] {
  try {
    const raw = storage?.getItem(RECENT_COMMANDS_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed)
      ? parsed
          .filter((id): id is string => typeof id === 'string' && id !== '')
          .slice(0, MAX_RECENT_COMMANDS)
      : [];
  } catch {
    return [];
  }
}

/** Moves `id` to the front, keeps the newest few, and returns the list. */
export function recordRecentCommand(
  id: string,
  storage: StorageLike | null = defaultStorage()
): string[] {
  const next = [
    id,
    ...loadRecentCommands(storage).filter((recent) => recent !== id)
  ].slice(0, MAX_RECENT_COMMANDS);
  try {
    storage?.setItem(RECENT_COMMANDS_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // A full or blocked storage only loses the recency order.
  }
  return next;
}

const WORD_BREAK = /[\s\-–—/:()]+/;

function words(value: string): string[] {
  return value.split(WORD_BREAK).filter(Boolean);
}

function wordStartsWith(value: string, token: string): boolean {
  return words(value).some((word) => word.startsWith(token));
}

/**
 * "lp" is Linear Pattern and "ntsf" Normal To Selected Face: two letters or
 * more that begin the initials of a name of two words or more.
 */
function matchesInitials(label: string, token: string): boolean {
  const labelWords = words(label);
  if (token.length < 2 || labelWords.length < 2) {
    return false;
  }
  return labelWords
    .map((word) => word[0])
    .join('')
    .startsWith(token);
}

/**
 * "log in" typed whole is Account's own alias, not the Activity log that
 * happens to hold both words: a name that begins with the whole query is
 * worth another word start.
 */
function phraseScore(command: SearchableCommand, phrase: string): number {
  return [
    command.label,
    ...(command.keywords ?? []),
    ...(ownEntry(COMMAND_ALIASES, command.id) ?? [])
  ].some((name) => name.toLowerCase().startsWith(phrase))
    ? 3
    : 0;
}

export function tokenScore(command: SearchableCommand, token: string): number {
  const label = command.label.toLowerCase();
  // The whole name: "history" is the panel, before "History as text".
  if (label === token) {
    return 5;
  }
  if (label.startsWith(token)) {
    return 4;
  }
  if (wordStartsWith(label, token) || matchesInitials(label, token)) {
    return 3;
  }
  if (label.includes(token)) {
    return 2;
  }
  // Declared on commands long before anything read them: "laser" never
  // found the DXF outline export its keywords name.
  if (
    [
      ...(command.keywords ?? []),
      ...(ownEntry(COMMAND_ALIASES, command.id) ?? [])
    ].some((name) => {
      const lower = name.toLowerCase();
      return lower.startsWith(token) || wordStartsWith(lower, token);
    })
  ) {
    return 2;
  }
  if (wordStartsWith(command.group.toLowerCase(), token)) return 1;
  return command.description &&
    wordStartsWith(command.description.toLowerCase(), token)
    ? 0.5
    : 0;
}

/**
 * Whether `typed` is `word`, or the start of it, with one slip: a letter
 * missed, doubled, wrong or swapped with its neighbour.
 */
function oneSlipFrom(typed: string, word: string): boolean {
  let at = 0;
  while (at < typed.length && at < word.length && typed[at] === word[at])
    at += 1;
  const rest = typed.slice(at);
  const target = word.slice(at);
  return (
    // Missed, extra, wrong, swapped.
    target.slice(1).startsWith(rest) ||
    target.startsWith(rest.slice(1)) ||
    target.slice(1).startsWith(rest.slice(1)) ||
    (rest.length > 1 &&
      rest[0] === target[1] &&
      rest[1] === target[0] &&
      target.slice(2).startsWith(rest.slice(2)))
  );
}

/** Shorter words are one slip from too many others. */
const MIN_SLIP_LENGTH = 4;

/**
 * From this many letters on, the start of a name may hold the slip too
 * ("exturd" for Extrude); a shorter word must be about as long as the name.
 * Five letters are one slip from the start of half the list: "color" was
 * taken for a coordinate system, "share" for the shaded display.
 */
const MIN_SLIP_START_LENGTH = 6;

/** What a name says in brackets is its state now ("(now Shaded)"). */
const STATE_IN_BRACKETS = /\([^)]*\)/g;

function slipScore(command: SearchableCommand, token: string): number {
  if (token.length < MIN_SLIP_LENGTH) return 0;
  return words(
    command.label.toLowerCase().replace(STATE_IN_BRACKETS, ' ')
  ).some(
    (word) =>
      word.length >= MIN_SLIP_LENGTH - 1 &&
      (token.length >= MIN_SLIP_START_LENGTH ||
        Math.abs(word.length - token.length) <= 1) &&
      oneSlipFrom(token, word)
  )
    ? 0.25
    : 0;
}

export interface CommandSearch<T> {
  commands: T[];
  /**
   * Nothing matched as typed: these are names one slip away. A guess, so
   * the bar says so and leaves the choice to the hand.
   */
  guessed: boolean;
}

/**
 * Typed words: every word must match; the best total wins, and between
 * equals a command for the current pick, then a recent one, then the
 * host's order. When any command matches by name, commands matched only by
 * their group drop out.
 */
export function searchCommands<T extends SearchableCommand>(
  commands: readonly T[],
  query: string,
  recentIds: readonly string[] = []
): CommandSearch<T> {
  const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return { commands: [...commands], guessed: false };
  }
  const recency = (id: string) => {
    const index = recentIds.indexOf(id);
    return index < 0 ? recentIds.length : index;
  };

  const rank = (score: typeof tokenScore) =>
    commands.flatMap((command, sourceIndex) => {
      const scores = tokens.map((token) => score(command, token));
      return scores.every((score) => score > 0)
        ? [
            {
              command,
              hasLabelMatch: scores.some((score) => score > 1),
              score: scores.reduce(
                (sum, score) => sum + score,
                tokens.length > 1 ? phraseScore(command, tokens.join(' ')) : 0
              ),
              offPick: command.offPick ? 1 : 0,
              recency: recency(command.id),
              sourceIndex
            }
          ]
        : [];
    });
  // A slip is only looked for when the words as typed found nothing.
  const exact = rank(tokenScore);
  const ranked =
    exact.length > 0
      ? exact
      : rank(
          (command, token) =>
            tokenScore(command, token) || slipScore(command, token)
        );
  const hasLabelMatch = ranked.some((entry) => entry.hasLabelMatch);

  return {
    commands: ranked
      .filter((entry) => !hasLabelMatch || entry.hasLabelMatch)
      .sort(
        (left, right) =>
          right.score - left.score ||
          left.offPick - right.offPick ||
          left.recency - right.recency ||
          left.sourceIndex - right.sourceIndex
      )
      .map(({ command }) => command),
    guessed: exact.length === 0 && ranked.length > 0
  };
}

/** `searchCommands` where a guess is listed like any other match. */
export function rankedCommands<T extends SearchableCommand>(
  commands: readonly T[],
  query: string,
  recentIds: readonly string[] = []
): T[] {
  return searchCommands(commands, query, recentIds).commands;
}

export interface BrowseEntry<T> {
  command: T;
  recent: boolean;
}

/**
 * Nothing typed: the commands run most recently first, then every other
 * command in the host's order — only those that can run now (no
 * `disabledReason`, so the current mode allows them) and act on the
 * current pick. A typed search still reaches the rest and says why one
 * cannot run.
 */
export function browseCommands<T extends SearchableCommand>(
  commands: readonly T[],
  recentIds: readonly string[] = []
): BrowseEntry<T>[] {
  const valid = (command: T) =>
    !command.disabledReason && !command.offPick && !command.modeHint;
  const byId = new Map(commands.map((command) => [command.id, command]));
  const recent = recentIds.flatMap((id) => {
    const command = byId.get(id);
    return command && valid(command) ? [command] : [];
  });
  const recentSet = new Set(recent.map((command) => command.id));
  return [
    ...recent.map((command) => ({ command, recent: true })),
    ...commands
      .filter((command) => valid(command) && !recentSet.has(command.id))
      .map((command) => ({ command, recent: false }))
  ];
}
