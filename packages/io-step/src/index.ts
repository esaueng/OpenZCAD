import { boundedName } from '@openzcad/shared';
import { afterString, commentEnd, productLabel } from './flat-product-names';
/**
 * STEP (ISO 10303-21) import-side helpers.
 *
 * Writing STEP is the kernel's job: the exact B-rep kernel emits real analytic
 * surfaces, so there is no JavaScript writer here to emit a faceted
 * approximation alongside it. What this package owns is the cheap textual scan
 * the UI runs on an uploaded file before any kernel is loaded.
 */

export interface ParsedStepMetadata {
  name: string;
  products: string[];
  colors: string[];
}

function stepString(value: string): string {
  return value.replaceAll("'", "''");
}

interface StepHeaderToken {
  kind: 'word' | 'string' | 'punctuation';
  value: string;
  start: number;
  end: number;
}

/** Scan only as far as HEADER's ENDSEC; comments and strings are opaque. */
function* stepHeaderTokens(
  text: string
): Generator<StepHeaderToken, undefined, unknown> {
  let index = 0;
  while (index < text.length) {
    if (/\s/.test(text[index]!)) {
      index++;
      continue;
    }
    if (text.startsWith('/*', index)) {
      const end = text.indexOf('*/', index + 2);
      if (end < 0) throw new Error('STEP header has an unterminated comment.');
      index = end + 2;
      continue;
    }
    const start = index;
    if (text[index] === "'") {
      index++;
      let closed = false;
      while (index < text.length) {
        if (text[index++] !== "'") continue;
        if (text[index] === "'") {
          index++;
          continue;
        }
        closed = true;
        break;
      }
      if (!closed) throw new Error('STEP header has an unterminated string.');
      yield { kind: 'string', value: '', start, end: index };
    } else if (/[A-Za-z_]/.test(text[index]!)) {
      while (index < text.length && /[A-Za-z_0-9]/.test(text[index]!)) index++;
      yield {
        kind: 'word',
        value: text.slice(start, index).toUpperCase(),
        start,
        end: index
      };
    } else {
      index++;
      yield { kind: 'punctuation', value: text[start]!, start, end: index };
    }
  }
}

function stepHeaderFileNameRange(text: string): [number, number] | undefined {
  const tokens = stepHeaderTokens(text);
  let inHeader = false;
  let depth = 0;
  let fileName: [number, number] | undefined;
  for (const token of tokens) {
    if (!inHeader) {
      if (token.kind === 'word' && token.value === 'HEADER') {
        if (tokens.next().value?.value !== ';')
          throw new Error('STEP HEADER is malformed.');
        inHeader = true;
      }
      continue;
    }
    if (depth === 0 && token.kind === 'word' && token.value === 'ENDSEC') {
      if (tokens.next().value?.value !== ';')
        throw new Error('STEP HEADER is incomplete.');
      return fileName;
    }
    if (depth === 0 && token.kind === 'word' && token.value === 'FILE_NAME') {
      if (fileName)
        throw new Error('STEP header has multiple FILE_NAME records.');
      const opening = tokens.next().value;
      const name = tokens.next().value;
      if (opening?.value !== '(' || name?.kind !== 'string') {
        throw new Error('STEP FILE_NAME record is malformed.');
      }
      fileName = [name.start, name.end - 1];
      depth = 1;
      continue;
    }
    if (token.kind === 'punctuation' && token.value === '(') depth++;
    if (token.kind === 'punctuation' && token.value === ')') {
      if (depth === 0)
        throw new Error('STEP header parentheses are malformed.');
      depth--;
    }
  }
  throw new Error('STEP file has no complete HEADER section.');
}

/**
 * Replaces the FILE_NAME path/name field in the Part 21 header before a local
 * import source can be persisted or archived. Headers without FILE_NAME pass
 * through unchanged. Geometry and DATA records are
 * byte-for-byte unchanged apart from the unavoidable re-encoding of text.
 */
export function sanitizeStepHeaderPrivacy(
  text: string,
  safeFileName: string
): string {
  const fileName = stepHeaderFileNameRange(text);
  // A complete header without FILE_NAME has no filename field to sanitize.
  if (!fileName) return text;
  const [quoteStart, quoteEnd] = fileName;
  const baseName = safeFileName.replaceAll('\\', '/').split('/').at(-1) ?? '';
  const safeBaseName = [...baseName]
    .map((character) => {
      const code = character.codePointAt(0) ?? 0;
      return character === '/' ||
        character === '\\' ||
        code <= 0x1f ||
        code === 0x7f
        ? '_'
        : character;
    })
    .join('')
    .slice(0, 240);
  if (!safeBaseName) {
    throw new Error('STEP file name is empty after privacy sanitization.');
  }
  return `${text.slice(0, quoteStart + 1)}${stepString(safeBaseName)}${text.slice(quoteEnd)}`;
}

/**
 * Upper bound on collected labels. The scan feeds UI labels only, and a
 * crafted file could otherwise multiply a small pattern (PRODUCT('x')) into
 * millions of collected strings before the kernel ever sees the bytes.
 */
const MAX_METADATA_MATCHES = 1_000;

/** The index of the next token from `at`, past whitespace and comments. */
function nextToken(text: string, at: number): number {
  for (;;) {
    while (at < text.length && /\s/.test(text[at]!)) at++;
    if (text[at] !== '/') return at;
    const end = commentEnd(text, at);
    if (end === -1) return at;
    at = end;
  }
}

/**
 * Lightweight metadata scan of a STEP file (product names and colors). The
 * geometry itself is imported by the kernel; this only reads the labels needed
 * to describe the file to the user: each PRODUCT's identifier and each
 * COLOUR_RGB's name, decoded from Part 21 string syntax.
 */
export function parseStepMetadata(
  fileName: string,
  text: string
): ParsedStepMetadata {
  return scanMetadata(fileName, text, false);
}

/** Import naming needs only the first usable identifier, often before the geometry. */
export function firstStepProductName(text: string): string | undefined {
  return scanMetadata('', text, true).products[0];
}

/**
 * Check the gap before a prospective keyword. A literal or comment spanning
 * the keyword moves the cursor past it. Search only this gap, so an early
 * product does not cost a scan of the remaining geometry. Empty string
 * arguments are very common on geometry records: use indexOf for those
 * instead of allocating a regex match per vertex.
 */
function skipLiterals(text: string, from: number, to: number): number {
  const gap = text.slice(from, to);
  const special = /["</]/g;
  let at = from;
  let nextSpecial = from - 1;
  let quote = from - 1;
  while (at < to) {
    if (nextSpecial < at) {
      special.lastIndex = at - from;
      nextSpecial = special.test(gap) ? from + special.lastIndex - 1 : to;
    }
    if (quote < at) {
      const index = gap.indexOf("'", at - from);
      quote = index < 0 ? to : from + index;
    }
    if (quote < nextSpecial) {
      at = text[quote + 1] === "'" ? quote + 2 : afterString(text, quote);
    } else if (nextSpecial === to) {
      return to;
    } else if (text[nextSpecial] === '/') {
      const end = commentEnd(text, nextSpecial);
      at = end === -1 ? nextSpecial + 1 : end;
    } else {
      const end = text.indexOf(
        text[nextSpecial] === '"' ? '"' : '>',
        nextSpecial + 1
      );
      if (end === -1) return text.length;
      at = end + 1;
    }
  }
  return at;
}

/**
 * After a quoted or commented keyword, skip neighbouring literals directly.
 * Descriptive records often repeat the same text. Searching for candidates
 * inside each one and then rejecting them would scan every record twice.
 * Bound the lookahead so a single comment cannot slow a long geometry tail.
 */
function skipRepeatedLiterals(text: string, from: number): number {
  // Match only the first letter of a keyword so the caller can resume at it.
  const markers = /['"</]|\b(?:P(?=RODUCT\b)|C(?=OLOUR_RGB\b))/gi;
  const limit = from + 16_384;
  markers.lastIndex = from;
  while (markers.lastIndex < limit && markers.test(text)) {
    const at = markers.lastIndex - 1;
    switch (text[at]) {
      case "'":
        markers.lastIndex = afterString(text, at);
        break;
      case '/': {
        const end = commentEnd(text, at);
        if (end !== -1) markers.lastIndex = end;
        break;
      }
      case '<':
      case '"': {
        const end = text.indexOf(text[at] === '"' ? '"' : '>', at + 1);
        if (end === -1) return text.length;
        markers.lastIndex = end + 1;
        break;
      }
      default:
        return at;
    }
  }
  return markers.lastIndex || text.length;
}

function scanMetadata(
  fileName: string,
  text: string,
  firstOnly: boolean
): ParsedStepMetadata {
  const products: string[] = [];
  const colors: string[] = [];
  // Once there are no more candidate keywords, the remaining geometry
  // never needs tokenizing. Each gap is checked only once.
  const product = /\bPRODUCT\b/gi;
  const colour = /\bCOLOUR_RGB\b/gi;
  const both = /\b(?:PRODUCT|COLOUR_RGB)\b/gi;
  let cursor = 0;
  while (
    products.length < MAX_METADATA_MATCHES ||
    colors.length < MAX_METADATA_MATCHES
  ) {
    const markers =
      firstOnly || colors.length === MAX_METADATA_MATCHES
        ? product
        : products.length === MAX_METADATA_MATCHES
          ? colour
          : both;
    markers.lastIndex = cursor;
    const match = markers.exec(text);
    if (!match) break;
    const at = match.index;
    const token = match[0];
    cursor = skipLiterals(text, cursor, at);
    if (cursor > at) {
      cursor = skipRepeatedLiterals(text, cursor);
      continue;
    }
    cursor = markers.lastIndex;
    // `!PRODUCT` names a user-defined entity, not the AP's PRODUCT.
    if (text[at - 1] === '!') continue;
    const isProduct = token.toUpperCase() === 'PRODUCT';
    const target = isProduct ? products : colors;
    const open = nextToken(text, markers.lastIndex);
    if (text[open] !== '(') continue;
    const quote = nextToken(text, open + 1);
    cursor = quote;
    if (text[quote] !== "'") continue;
    let end = text.indexOf("'", quote + 1);
    while (end !== -1 && text[end + 1] === "'") {
      end = text.indexOf("'", end + 2);
    }
    // An unterminated string runs to the end of the file: nothing follows.
    if (end === -1) break;
    const close = end + 1;
    cursor = close;
    const label = productLabel(text.slice(quote, close));
    if (label) target.push(boundedName(label));
    else if (!isProduct) target.push('unnamed');
    if (firstOnly && products.length) break;
  }
  return { name: fileName, products, colors };
}

export { flatStepProductNames } from './flat-product-names';
export {
  mayHoldStepSemanticPmi,
  stepSemanticPmi,
  stepSemanticPmiNotice,
  type StepSemanticPmi
} from './semantic-pmi';
