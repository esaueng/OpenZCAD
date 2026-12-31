/**
 * The small slice of Markdown an assistant reply actually uses.
 *
 * Models write lists, bold labels and `code` spans whether or not anything asks
 * them to, and a wall of asterisks reads as a bug. This turns a reply into a
 * token tree the panel renders as real elements — never as HTML, so a reply can
 * never inject markup into the workspace.
 *
 * Deliberately not a Markdown implementation: no links, no images, no nesting.
 * Anything it does not recognise stays visible as plain text rather than
 * disappearing.
 */

export interface RichTextSpan {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

export type RichTextBlock =
  | { kind: 'paragraph'; spans: RichTextSpan[] }
  | {
      kind: 'list';
      ordered: boolean;
      items: RichTextSpan[][];
      /** The source number of a numbered list's first item, when not 1. */
      start?: number;
    }
  | { kind: 'code'; text: string }
  | {
      kind: 'table';
      /** One for each column; null where the reply does not say. */
      align: RichTextAlign[];
      header: RichTextSpan[][];
      /** A row may have fewer cells than the header, never more. */
      rows: RichTextSpan[][][];
    };

export type RichTextAlign = 'left' | 'center' | 'right' | null;

const BULLET = /^\s*([-*•])\s+(.*)$/;
const ORDERED = /^\s*(\d{1,3})[.)]\s+(.*)$/;
const FENCE = /^\s*```/;
const RULE_CELL = /^:?-+:?$/;

/**
 * Inline spans for one line.
 *
 * Code wins over emphasis: `**` inside a code span is a literal pair of stars,
 * which matters when the assistant quotes an expression.
 */
export function parseInlineSpans(line: string): RichTextSpan[] {
  const spans: RichTextSpan[] = [];
  let plain = '';

  const flush = () => {
    if (plain) {
      spans.push({ text: plain });
      plain = '';
    }
  };

  let index = 0;
  while (index < line.length) {
    const rest = line.slice(index);

    const code = /^`([^`]+)`/.exec(rest);
    if (code?.[1]) {
      flush();
      spans.push({ text: code[1], code: true });
      index += code[0].length;
      continue;
    }

    const bold = /^\*\*([^*]+)\*\*/.exec(rest);
    if (bold?.[1]) {
      flush();
      spans.push({ text: bold[1], bold: true });
      index += bold[0].length;
      continue;
    }

    // Emphasis only opens after a non-word character and closes before one,
    // as CommonMark's flanking rule has it: parameter names here are
    // snake_case (`plate_length`) and replies do arithmetic (`2*3*4`).
    const opensAfterWord = index > 0 && /\w/.test(line[index - 1]!);
    const italic = opensAfterWord
      ? null
      : /^(?:\*([^*\s](?:[^*]*?[^*\s])?)\*|_([^_\s](?:[^_]*?[^_\s])?)_)(?!\w)/.exec(
          rest
        );
    const italicText = italic?.[1] ?? italic?.[2];
    if (italic && italicText) {
      flush();
      spans.push({ text: italicText, italic: true });
      index += italic[0].length;
      continue;
    }

    plain += line[index];
    index += 1;
  }
  flush();
  return spans.length > 0 ? spans : [{ text: '' }];
}

/**
 * A table line's cells, or null for a line with no pipe to split at.
 *
 * `\|` is a pipe in the text, in a code span too, as GitHub reads it. One
 * pass: the text is a model's, and may be long and odd.
 */
function tableCells(line: string): string[] | null {
  const text = line.trim();
  const cells: string[] = [];
  let cell = '';
  let from = 0;
  let split = false;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '\\') {
      if (text[index + 1] === '|') {
        cell += text.slice(from, index);
        from = index + 1;
      }
      index += 1;
    } else if (text[index] === '|') {
      // The line's opening pipe closes no cell.
      if (index > 0) cells.push((cell + text.slice(from, index)).trim());
      cell = '';
      from = index + 1;
      split = true;
    }
  }
  if (!split) return null;
  // Nor does anything follow its closing one.
  if (from < text.length) cells.push((cell + text.slice(from)).trim());
  return cells;
}

/** The columns a header and the rule under it make, or null for plain text. */
function tableHead(line: string, rule: string | undefined) {
  if (rule === undefined || !rule.includes('-')) return null;
  const marks = tableCells(rule);
  if (!marks?.length || !marks.every((mark) => RULE_CELL.test(mark))) {
    return null;
  }
  const header = tableCells(line);
  if (header?.length !== marks.length) return null;
  const align = marks.map((mark): RichTextAlign => {
    if (mark.endsWith(':')) return mark.startsWith(':') ? 'center' : 'right';
    return mark.startsWith(':') ? 'left' : null;
  });
  return { header, align };
}

/** Whether a line opens a block of its own, which ends a table above it. */
function opensBlock(line: string): boolean {
  return FENCE.test(line) || BULLET.test(line) || ORDERED.test(line);
}

/** Reply text as blocks, in order. Blank lines separate paragraphs. */
export function parseRichText(source: string): RichTextBlock[] {
  const blocks: RichTextBlock[] = [];
  const lines = source.replace(/\r\n/g, '\n').split('\n');

  let paragraph: string[] = [];
  let list: { ordered: boolean; items: string[]; start: number } | null = null;
  let fence: string[] | null = null;

  const flushParagraph = () => {
    if (paragraph.length > 0) {
      blocks.push({
        kind: 'paragraph',
        spans: parseInlineSpans(paragraph.join(' ').trim())
      });
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list && list.items.length > 0) {
      blocks.push({
        kind: 'list',
        ordered: list.ordered,
        items: list.items.map((item) => parseInlineSpans(item)),
        ...(list.ordered && list.start !== 1 ? { start: list.start } : {})
      });
    }
    list = null;
  };

  for (let at = 0; at < lines.length; at += 1) {
    const line = lines[at]!;
    if (FENCE.test(line)) {
      if (fence) {
        blocks.push({ kind: 'code', text: fence.join('\n') });
        fence = null;
      } else {
        flushParagraph();
        flushList();
        fence = [];
      }
      continue;
    }
    if (fence) {
      fence.push(line);
      continue;
    }

    // A blank line ends a paragraph but not a list: models write loose lists
    // ("1. A", blank, "2. B"), and closing the list there renumbered every
    // item as "1.". The next line that is not an item closes it instead.
    if (!line.trim()) {
      flushParagraph();
      continue;
    }

    const ordered = ORDERED.exec(line);
    const bullet = BULLET.exec(line);
    const itemText = ordered?.[2] ?? bullet?.[2];
    if (itemText !== undefined) {
      flushParagraph();
      const isOrdered = Boolean(ordered);
      if (list && list.ordered !== isOrdered) {
        flushList();
      }
      list ??= {
        ordered: isOrdered,
        items: [],
        start: ordered ? Number(ordered[1]) : 1
      };
      list.items.push(itemText.trim());
      continue;
    }

    flushList();

    const head = tableHead(line, lines[at + 1]);
    if (head) {
      flushParagraph();
      const columns = head.header.length;
      const rows: RichTextSpan[][][] = [];
      at += 1;
      while (at + 1 < lines.length && !opensBlock(lines[at + 1]!)) {
        const cells = tableCells(lines[at + 1]!);
        if (!cells) break;
        at += 1;
        // Cells past the last column stay in it, pipes and all: dropped, as
        // GitHub drops them, a reply would lose words. A short row stays
        // short: filled in, wide headers over many bare rows would multiply.
        if (cells.length > columns) {
          cells.push(cells.splice(columns - 1).join(' | '));
        }
        // A bare pipe is a row that is still being written.
        if (cells.length > 0) rows.push(cells.map(parseInlineSpans));
      }
      blocks.push({
        kind: 'table',
        align: head.align,
        header: head.header.map(parseInlineSpans),
        rows
      });
      continue;
    }

    paragraph.push(line.trim());
  }

  // An unterminated fence is still content the user should see.
  if (fence) {
    blocks.push({ kind: 'code', text: fence.join('\n') });
  }
  flushParagraph();
  flushList();
  return blocks;
}

/**
 * A reply still being written, without the pipes at its end that may yet be
 * a table: until the rule under it arrives, a header is a line of text.
 *
 * A header with no opening pipe stays, as it may be a sentence that has one;
 * only the rule being written under it is held.
 */
export function withoutTableStart(source: string): string {
  const lines = source.split('\n');
  // A line break alone: the next line has not begun.
  let last = lines.length - 1;
  if (last > 0 && !lines[last]!.trim()) last -= 1;
  const opensWithPipe = (at: number) =>
    at >= 0 && lines[at]!.trimStart().startsWith('|');
  const rule =
    last > 0 &&
    /^[\s|:-]+$/.test(lines[last]!) &&
    tableCells(lines[last - 1]!) !== null;
  if (!rule && !opensWithPipe(last)) return source;
  const block = parseRichText(source).at(-1)?.kind;
  if (block === 'table' || block === 'code') return source;
  return lines
    .slice(0, rule && opensWithPipe(last - 1) ? last - 1 : last)
    .join('\n');
}
