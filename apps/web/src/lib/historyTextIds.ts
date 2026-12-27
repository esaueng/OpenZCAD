/**
 * History as text names every step and parameter by its id, and an id is a
 * 36-character UUID behind a prefix: on a phone the ids filled the editor
 * and no value could be read. The dialog shows each by its shortest unique
 * start (`#b153`) and works on the full text underneath. Only what is
 * drawn changes: the text checked, applied and copied keeps whole ids, which
 * the format promises.
 */
export interface HistoryTextIds {
  /** The text as the dialog draws it. */
  shorten(text: string): string;
  /** The whole text behind what is drawn; an id it does not know stays. */
  expand(text: string): string;
  /** {@link expand} of the part from `start` to `end` of what is drawn. */
  expandPart(text: string, start: number, end: number): string;
}

/**
 * An id as the format writes it, `#` first (`ID_PATTERN` in scripting), or
 * something an id is never in, taken whole so that it is passed over: a text
 * block, a quoted string, an expression. A step named "Bracket #0a1b" keeps
 * its name. One left open while it is typed runs as far as it could. A
 * comment is taken whole so that no quote in it opens one of those.
 */
const TOKEN =
  /"""[\s\S]*?(?:"""|$)|"(?:[^"\\\n]|\\[^\n])*"?|`[^`]*(?:`|$)|\/\/[^\n]*|#[A-Za-z0-9_][A-Za-z0-9_.:-]*/g;
const UUID_ID =
  /^#[A-Za-z][A-Za-z0-9-]*_([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/;
/** Fewer characters read as a word rather than an id. */
const SHORTEST = 4;

/** Each id in the text and where it is. */
function* idsIn(text: string, from = 0): Generator<[id: string, at: number]> {
  for (const { 0: token, index } of text.matchAll(TOKEN)) {
    if (token.startsWith('#')) yield [token, from + index];
    else if (token.startsWith('//')) {
      const words = token.replace(/^\/+/, '');
      yield* idsIn(words, from + index + token.length - words.length);
    }
  }
}

/** The part from `start` to `end`, each id whole within it by its new name. */
function rename(
  text: string,
  names: ReadonlyMap<string, string>,
  start = 0,
  end = text.length
): string {
  let out = '';
  let copied = start;
  for (const [id, at] of idsIn(text)) {
    const name = names.get(id);
    if (!name || at < start || at + id.length > end) continue;
    out += text.slice(copied, at) + name;
    copied = at + id.length;
  }
  return out + text.slice(copied, end);
}

/** Short names for every generated id in `text`, unique among them all. */
export function historyTextIds(text: string): HistoryTextIds {
  const tokens = new Set(Array.from(idsIn(text), ([id]) => id));
  const idOf = new Map<string, string>();
  for (const token of tokens) {
    const uuid = UUID_ID.exec(token)?.[1];
    // One UUID behind two prefixes has no short name of its own.
    if (uuid) idOf.set(uuid, idOf.has(uuid) ? '' : token);
  }
  const shortOf = new Map<string, string>();
  const fullOf = new Map<string, string>();
  const uuids = [...idOf.keys()].sort();
  uuids.forEach((uuid, index) => {
    const token = idOf.get(uuid);
    if (!token) return;
    // Sorted, an id shares its longest start with a neighbour.
    let length = SHORTEST;
    for (const other of [uuids[index - 1], uuids[index + 1]]) {
      while (other?.startsWith(uuid.slice(0, length))) length += 1;
    }
    // Nor a name the text already gives something else, nor one that ends in
    // the dash between groups.
    while (tokens.has(`#${uuid.slice(0, length)}`) || uuid[length - 1] === '-')
      length += 1;
    const short = `#${uuid.slice(0, length)}`;
    shortOf.set(token, short);
    fullOf.set(short, token);
  });
  return {
    shorten: (value) => rename(value, shortOf),
    expand: (value) => rename(value, fullOf),
    // Read from the top: a selection does not say whether it began in quotes.
    expandPart: (value, start, end) => rename(value, fullOf, start, end)
  };
}
