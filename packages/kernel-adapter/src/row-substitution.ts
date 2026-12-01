/**
 * #2463 (PR 4): an export the user explicitly chose to write with the
 * active configuration in place of a part's pinned row that cannot be
 * built. This module holds what the kernel, the worker and the app share,
 * and no kernel code: the app imports it from lazy chunks only.
 *
 * The choice is never made for the user and never remembered: each export
 * that wants it names the parts (`ActiveRowOverride`), and the kernel
 * substitutes only those of them that would otherwise refuse that export.
 * A part named whose row now builds is written from its row, as always.
 */

/** One part the user chose to export using the active configuration. */
export interface ActiveRowOverride {
  /** The assembly part. */
  componentId: string;
  /** The row it is pinned to; the choice lapses if the pin changed. */
  rowId: string;
}

/**
 * A part an export wrote (or would write) with the active configuration's
 * geometry instead of its pinned row's: named in the refusal that offers the
 * choice, in the dialog that confirms it, and in the file itself.
 */
export interface RowSubstitution {
  componentId: string;
  /** The part's name, as Assemble shows it. */
  componentName: string;
  /** The row the part is pinned to. */
  rowId: string;
  rowName: string;
  /** The configuration whose geometry the file holds instead. */
  activeRowName: string;
  /**
   * That configuration's id (null: a model with no table): what a consent
   * is bound to, so a confirmation after the active row changed asks again.
   */
  activeRowId?: string | null;
  /**
   * `failed`: the row cannot be applied, solved or built. `stand-in`: it
   * built only around a feature that failed in it.
   */
  kind: 'failed' | 'stand-in';
  /** Why the row cannot be exported, in the refusal's words. */
  reason: string;
  /**
   * A failed row's build failure, for the app to say as the configuration
   * table does: the stage it failed at and, for a sketch that could not be
   * solved, the sketch and its solve status.
   */
  failure?: {
    stage: 'apply' | 'solve' | 'build';
    sketchId?: string;
    status?: string;
  };
}

/**
 * An export refused because parts in it are pinned to rows that cannot be
 * built: its message is the refusal as before, and `substitutable` the parts
 * the user may choose to export using the active configuration instead.
 */
export class PinnedRowRefusalError extends Error {
  readonly substitutable: readonly RowSubstitution[];
  constructor(
    message: string,
    substitutable: readonly RowSubstitution[],
    options?: { cause?: unknown }
  ) {
    super(message, options);
    this.name = 'PinnedRowRefusalError';
    this.substitutable = substitutable;
  }
}

/** The parts an error offers to substitute, or none. */
export function substitutableOf(error: unknown): readonly RowSubstitution[] {
  const parts = (error as { substitutable?: unknown } | null)?.substitutable;
  return Array.isArray(parts) ? (parts as RowSubstitution[]) : [];
}

/** The override that substitutes exactly `parts`. */
export function overrideFor(
  parts: readonly RowSubstitution[]
): ActiveRowOverride[] {
  return parts.map(({ componentId, rowId }) => ({ componentId, rowId }));
}

/** What a part's pinned row is, in a file's plain words. */
function rowState(kind: RowSubstitution['kind']): string {
  return kind === 'failed'
    ? 'which cannot be built'
    : 'where a feature failed to rebuild';
}

/**
 * One line a file records for one substituted part, in plain ASCII quotes
 * so every format can carry it: "Boss: pinned to configuration "Large",
 * which cannot be built; exported using the active configuration "Small"."
 */
export function rowSubstitutionLine(part: RowSubstitution): string {
  return `${part.componentName}: pinned to configuration "${part.rowName}", ${rowState(part.kind)}; exported using the active configuration "${part.activeRowName}".`;
}

/** The heading a file's substitution record opens with. */
export const ROW_SUBSTITUTION_HEADING =
  'Configuration substitution: exported using the active configuration in place of a pinned configuration that cannot be built.';

/** The lines a file records: the heading, then one line per part. */
export function rowSubstitutionLines(
  parts: readonly RowSubstitution[]
): string[] {
  return parts.length === 0
    ? []
    : [ROW_SUBSTITUTION_HEADING, ...parts.map(rowSubstitutionLine)];
}

/** The parts, as a sentence: "Boss (Large)", "Boss (Large) and Peg (Wide)". */
export function rowSubstitutionList(parts: readonly RowSubstitution[]): string {
  const said = parts.map((part) => `${part.componentName} (${part.rowName})`);
  return said.length <= 1
    ? (said[0] ?? '')
    : `${said.slice(0, -1).join(', ')} and ${said.at(-1)!}`;
}

/**
 * `text` in printable ASCII, losing nothing: a backslash is written twice,
 * and any other character outside printable ASCII as `\uXXXX` (UTF-16
 * code units, so a character past U+FFFF is two), as JSON escapes it.
 */
export function asciiRecord(text: string): string {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    out +=
      code === 0x5c
        ? '\\\\'
        : code >= 0x20 && code <= 0x7e
          ? text[index]!
          : `\\u${code.toString(16).toUpperCase().padStart(4, '0')}`;
  }
  return out;
}

/**
 * `text` as `asciiRecord` writes it, cut into pieces of at most `width`
 * characters for a format with a line or field limit, losing nothing: the
 * pieces joined are the record exactly. An escape is never split. A piece
 * breaks before a space where it can (that space starts the next piece),
 * and never ends in one, since a reader that pads or trims lines could not
 * tell it from padding: a piece that would hold only spaces writes its
 * last one as its escape.
 */
export function asciiRecordPieces(text: string, width: number): string[] {
  // The longest token, an escape, must fit a piece whole.
  if (!(width >= 6))
    throw new RangeError(
      `A record piece must hold at least 6 characters, not ${width}.`
    );
  const tokens: string[] = [];
  const escaped = asciiRecord(text);
  for (let at = 0; at < escaped.length; ) {
    const length =
      escaped[at] !== '\\' ? 1 : escaped[at + 1] === 'u' ? 6 : 2;
    tokens.push(escaped.slice(at, at + length));
    at += length;
  }
  const pieces: string[] = [];
  let at = 0;
  while (at < tokens.length) {
    let end = at;
    let used = 0;
    while (end < tokens.length && used + tokens[end]!.length <= width) {
      used += tokens[end]!.length;
      end += 1;
    }
    if (end < tokens.length) {
      let space = end - 1;
      while (space > at && tokens[space] !== ' ') space -= 1;
      if (space > at) end = space;
    }
    while (end > at && tokens[end - 1] === ' ') end -= 1;
    if (end === at) {
      // Only spaces fit: all but the last as they are, the last escaped.
      let run = 0;
      while (run + 7 <= width && tokens[at + run + 1] === ' ') run += 1;
      pieces.push(`${' '.repeat(run)}\\u0020`);
      at += run + 1;
      continue;
    }
    pieces.push(tokens.slice(at, end).join(''));
    at = end;
  }
  return pieces;
}
