/**
 * #2264: the semantic PMI a STEP file carries, counted from its text.
 *
 * The exact reader builds solids and the product structure; it reads no
 * datum, tolerance or dimension and does not report that it skipped them.
 * An import must not let a successful geometry rebuild imply that a file's
 * tolerancing came with it, so the import counts what the file declares
 * here and says plainly that it was left out.
 *
 * Counted per instance, so a complex instance (`( GEOMETRIC_TOLERANCE(...)
 * POSITION_TOLERANCE() ... )`) is one tolerance. Only an instance's own type
 * names count, never a typed value inside its attributes, and text inside
 * strings and comments is never read as an entity. As ISO 10303-21 §5.2
 * and §5.6 require, line breaks and the octets outside the exchange
 * alphabet (control characters, DEL, 0xF5–0xFF) are ignored wherever they
 * fall, inside a keyword or a comment delimiter included; type names are
 * read in any case, and an AP's short names (`FLTTLR`) count as the types
 * they stand for.
 */
import { complexComponents } from './flat-product-names';

/** How much semantic PMI a STEP file declares. */
export interface StepSemanticPmi {
  /** Datum features and datum targets: what a datum is established on. */
  datumFeatures: number;
  /** Geometric tolerances (feature control frames), of every characteristic. */
  geometricTolerances: number;
  /** Semantic size and location dimensions, linear and angular. */
  dimensions: number;
}

type PmiKind = keyof StepSemanticPmi;

/**
 * Every AP242 entity type that is a datum feature or target, a geometric
 * tolerance or a semantic dimension, by name. A type that is both a datum
 * feature and a size counts as a datum feature.
 */
const PMI_TYPES: ReadonlyMap<string, PmiKind> = new Map([
  ...[
    'DATUM_FEATURE',
    'DATUM_TARGET',
    'PLACED_DATUM_TARGET_FEATURE',
    'DIMENSIONAL_SIZE_WITH_DATUM_FEATURE',
    'DIMENSIONAL_LOCATION_WITH_DATUM_FEATURE'
  ].map((type) => [type, 'datumFeatures'] as const),
  ...[
    'GEOMETRIC_TOLERANCE',
    'GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE',
    'GEOMETRIC_TOLERANCE_WITH_DEFINED_AREA_UNIT',
    'GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT',
    'GEOMETRIC_TOLERANCE_WITH_MAXIMUM_TOLERANCE',
    'GEOMETRIC_TOLERANCE_WITH_MODIFIERS',
    'GROUP_GEOMETRIC_TOLERANCE_WITH_DATUM_SYSTEM_REFERENCE',
    'MODIFIED_GEOMETRIC_TOLERANCE',
    'UNEQUALLY_DISPOSED_GEOMETRIC_TOLERANCE',
    'ANGULARITY_TOLERANCE',
    'CIRCULAR_RUNOUT_TOLERANCE',
    'COAXIALITY_TOLERANCE',
    'CONCENTRICITY_TOLERANCE',
    'CYLINDRICITY_TOLERANCE',
    'FLATNESS_TOLERANCE',
    'LINE_PROFILE_TOLERANCE',
    'PARALLELISM_TOLERANCE',
    'PERPENDICULARITY_TOLERANCE',
    'POSITION_TOLERANCE',
    'ROUNDNESS_TOLERANCE',
    'STRAIGHTNESS_TOLERANCE',
    'SURFACE_PROFILE_TOLERANCE',
    'SYMMETRY_TOLERANCE',
    'TOTAL_RUNOUT_TOLERANCE'
  ].map((type) => [type, 'geometricTolerances'] as const),
  ...[
    'DIMENSIONAL_SIZE',
    'DIMENSIONAL_SIZE_WITH_PATH',
    'ANGULAR_SIZE',
    'EXTERNALLY_DEFINED_DIMENSION_DEFINITION',
    'DIMENSIONAL_LOCATION',
    'DIMENSIONAL_LOCATION_WITH_PATH',
    'DIMENSIONAL_LOCATION_WITH_NORMAL_CONSTRAINT',
    'DIRECTED_DIMENSIONAL_LOCATION',
    'ANGULAR_LOCATION'
  ].map((type) => [type, 'dimensions'] as const)
]);

/**
 * The AP short names of those types, as a Part 21 file may encode them
 * (ISO 10303-21 §11.2.1: short names "may be used as the encoding of the
 * entity data type names"). Taken from the short-name table of Open
 * CASCADE's AP214/AP242 reader (`RWStepAP214_ReadWriteModule`); a type that
 * table gives no short name is recognised by its name only.
 */
const SHORT_NAMES: ReadonlyMap<string, string> = new Map([
  ['DTMFTR', 'DATUM_FEATURE'],
  ['DTMTRG', 'DATUM_TARGET'],
  ['PDT0', 'PLACED_DATUM_TARGET_FEATURE'],
  ['GMTTLR', 'GEOMETRIC_TOLERANCE'],
  ['GTWDR', 'GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE'],
  ['GTWDU', 'GEOMETRIC_TOLERANCE_WITH_DEFINED_UNIT'],
  ['MDGMTL', 'MODIFIED_GEOMETRIC_TOLERANCE'],
  ['ANGTLR', 'ANGULARITY_TOLERANCE'],
  ['CRRNTL', 'CIRCULAR_RUNOUT_TOLERANCE'],
  ['CXLTLR', 'COAXIALITY_TOLERANCE'],
  ['CNCTLR', 'CONCENTRICITY_TOLERANCE'],
  ['CYLTLR', 'CYLINDRICITY_TOLERANCE'],
  ['FLTTLR', 'FLATNESS_TOLERANCE'],
  ['LNP0', 'LINE_PROFILE_TOLERANCE'],
  ['PRLTLR', 'PARALLELISM_TOLERANCE'],
  ['PRPTLR', 'PERPENDICULARITY_TOLERANCE'],
  ['PSTTLR', 'POSITION_TOLERANCE'],
  ['RNDTLR', 'ROUNDNESS_TOLERANCE'],
  ['STRTLR', 'STRAIGHTNESS_TOLERANCE'],
  ['SRPRTL', 'SURFACE_PROFILE_TOLERANCE'],
  ['SYMTLR', 'SYMMETRY_TOLERANCE'],
  ['TTRNTL', 'TOTAL_RUNOUT_TOLERANCE'],
  ['DMNSZ', 'DIMENSIONAL_SIZE'],
  ['DSWP', 'DIMENSIONAL_SIZE_WITH_PATH'],
  ['ANGSZ', 'ANGULAR_SIZE'],
  ['DMNLCT', 'DIMENSIONAL_LOCATION'],
  ['DLWP', 'DIMENSIONAL_LOCATION_WITH_PATH'],
  ['DRDMLC', 'DIRECTED_DIMENSIONAL_LOCATION'],
  ['ANGLCT', 'ANGULAR_LOCATION']
]);

function pmiKind(type: string): PmiKind | undefined {
  return PMI_TYPES.get(SHORT_NAMES.get(type) ?? type);
}

/**
 * A multi-needle byte matcher (Aho–Corasick) over the upper-case spelling
 * of every type and short name above, as a dense automaton over the bytes:
 * `step[state * 256 + byte]` is the next state, with lower-case letters
 * folded and the octets Part 21 ignores (control bytes, DEL and
 * 0xF5–0xFF) leaving the state as it was; `matched[state]` is set once a
 * name has been seen.
 */
function needleAutomaton(needles: readonly string[]) {
  const goto: Map<number, number>[] = [new Map<number, number>()];
  const fail: number[] = [0];
  const ends: boolean[] = [false];
  for (const needle of needles) {
    let state = 0;
    for (const char of needle) {
      const code = char.charCodeAt(0);
      let to = goto[state]!.get(code);
      if (to === undefined) {
        to = goto.length;
        goto.push(new Map());
        fail.push(0);
        ends.push(false);
        goto[state]!.set(code, to);
      }
      state = to;
    }
    ends[state] = true;
  }
  const step = new Int32Array(goto.length * 256);
  const matched = new Uint8Array(goto.length);
  // Breadth first, so a state's fail link is complete before it is read.
  const order = [0];
  for (let at = 0; at < order.length; at += 1) {
    const state = order[at]!;
    matched[state] = ends[state] || matched[fail[state]!]! ? 1 : 0;
    for (let byte = 0; byte < 256; byte += 1) {
      const code = byte >= 0x61 && byte <= 0x7a ? byte - 0x20 : byte;
      const own = goto[state]!.get(code);
      let to: number;
      if (byte < 0x20 || byte === 0x7f || byte >= 0xf5) to = state;
      else if (own !== undefined) {
        to = own;
        if (byte === code) {
          fail[own] = state === 0 ? 0 : step[fail[state]! * 256 + code]!;
          order.push(own);
        }
      } else to = state === 0 ? 0 : step[fail[state]! * 256 + byte]!;
      step[state * 256 + byte] = to;
    }
  }
  return { step, matched };
}

const AUTOMATON = needleAutomaton([...PMI_TYPES.keys(), ...SHORT_NAMES.keys()]);

/**
 * False when the file certainly declares no semantic PMI, so a large file
 * without any is never scanned statement by statement by
 * {@link stepSemanticPmi}. One
 * pass that, like a Part 21 reader, ignores the octets outside the exchange
 * alphabet (a line break inside a keyword) and reads names in any case; a
 * name inside a string or comment is a false alarm, which only costs the
 * full scan.
 */
export function mayHoldStepSemanticPmi(bytes: Uint8Array): boolean {
  const { step, matched } = AUTOMATON;
  let state = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    state = step[state * 256 + bytes[index]!]!;
    if (matched[state]) return true;
  }
  return false;
}

/**
 * An octet Part 21 ignores (§5.2, §5.6): control characters, DEL and
 * 0xF5–0xFF. Read from the bytes, not decoded text: a decoder turns 0xF5–0xFF
 * into U+FFFD, which a file may also carry as a character in a comment.
 */
const ignorable = (byte: number) =>
  byte < 0x20 || byte === 0x7f || byte >= 0xf5;
/** The same octets in a statement decoded one byte per character. */
// eslint-disable-next-line no-control-regex
const IGNORABLE = /[\u0000-\u001f\u007f\u00f5-\u00ff]+/g;
/** One character per byte (0xF5–0xFF stay U+00F5–U+00FF): names are ASCII. */
const BYTEWISE = new TextDecoder('latin1');

const NORMAL = 0;
const STRING = 1;
/** A quote inside a string: the string's end, unless another follows. */
const STRING_QUOTE = 2;
const BINARY = 3;
const COMMENT = 4;
/**
 * An edition 3 resource or anchor name, `<...>`: one token, so the `;`,
 * `'` and `/*` a URI may hold are not delimiters.
 */
const RESOURCE = 5;

/** A keyword octet: a letter (folded to upper case), digit, `_` or `-`. */
const keywordByte = (byte: number) =>
  (byte >= 0x41 && byte <= 0x5a) ||
  (byte >= 0x61 && byte <= 0x7a) ||
  (byte >= 0x30 && byte <= 0x39) ||
  byte === 0x5f ||
  byte === 0x2d;
/** Longer than any section keyword, so a longer word never matches one. */
const KEYWORD_LIMIT = 16;

/**
 * Each statement of every DATA section that may declare PMI, its comments
 * and ignored octets removed. One pass over the bytes that reads delimiters
 * (`'`, `''`, `"`, `<>`, `/*`, `*\/`, `;`) across ignored octets. A statement is
 * decoded only when it names a PMI type outside its strings and comments,
 * so a large file, its header included, is never decoded or copied whole.
 * Statements are decoded a byte per character: type names are ASCII, and
 * what a string or comment says does not matter here.
 *
 * Sections are told apart by each statement's leading keyword, read outside
 * strings and comments. Edition 2 has one `DATA;` section; edition 3 (ISO
 * 10303-21:2016) allows several, each optionally named, as in
 * `DATA('a',('SCHEMA'));`, so every section that opens with `DATA` alone or
 * `DATA(` is read until its `ENDSEC;`, and every other section (HEADER,
 * ANCHOR, REFERENCE, SIGNATURE) is passed over. None of those can open with
 * a statement that reads as a DATA header: an anchor begins with `<`, a
 * reference with `#`, a header entity with its own name, and a signature's
 * Base64 content has no `(` to follow a `DATA` it might begin with.
 */
function* dataSectionStatements(bytes: Uint8Array): Generator<string> {
  const { step, matched } = AUTOMATON;
  let mode = NORMAL;
  let inData = false;
  /** The last significant octet in this mode, and where it was. */
  let last = -1;
  let lastAt = -1;
  /** Where the statement's current uncommented stretch begins. */
  let from = 0;
  /** The statement's uncommented stretches, as [from, to) pairs. */
  let stretches: number[] = [];
  /** The name automaton over the statement's own (unquoted) octets. */
  let state = 0;
  let named = false;
  /** The statement's leading keyword, upper case, outside strings and comments. */
  let keyword = '';
  let keywordDone = false;
  /** The first octet after the keyword other than a space, or -1, and where. */
  let next = -1;
  let nextAt = -1;
  for (let at = 0; at < bytes.length; at += 1) {
    const byte = bytes[at]!;
    if (ignorable(byte)) continue;
    if (mode === STRING_QUOTE) {
      if (byte === 0x27) {
        mode = STRING;
        continue;
      }
      mode = NORMAL;
      last = 0x27;
    }
    switch (mode) {
      case NORMAL:
        if (byte === 0x27) mode = STRING;
        else if (byte === 0x22) mode = BINARY;
        else if (byte === 0x3c) mode = RESOURCE;
        else if (byte === 0x2a && last === 0x2f) {
          stretches.push(from, lastAt);
          // The `/` was read before it turned out to open a comment, which
          // separates tokens like a space.
          if (nextAt === lastAt) {
            next = nextAt = -1;
            if (keyword === '') keywordDone = false;
          }
          mode = COMMENT;
          last = -1;
          continue;
        } else if (byte === 0x3b) {
          stretches.push(from, at);
          const header = keyword === 'DATA' && (next === -1 || next === 0x28);
          if (!inData) inData = header;
          else if (keyword === 'ENDSEC' && next === -1) inData = false;
          else if (named) {
            const text: string[] = [];
            for (let edge = 0; edge < stretches.length; edge += 2) {
              text.push(
                BYTEWISE.decode(
                  bytes.subarray(stretches[edge], stretches[edge + 1])
                )
              );
            }
            yield text.join(' ').replace(IGNORABLE, '').trim();
          }
          stretches = [];
          from = at + 1;
          state = 0;
          named = false;
          keyword = '';
          keywordDone = false;
          next = nextAt = -1;
          last = byte;
          lastAt = at;
          break;
        }
        if (!keywordDone) {
          if (keywordByte(byte) && keyword.length < KEYWORD_LIMIT) {
            keyword += String.fromCharCode(byte >= 0x61 ? byte - 0x20 : byte);
          } else if (byte !== 0x20 || keyword !== '') keywordDone = true;
        }
        if (keywordDone && next === -1 && byte !== 0x20) {
          next = byte;
          nextAt = at;
        }
        state = step[state * 256 + byte]!;
        if (matched[state]) named = true;
        last = byte;
        lastAt = at;
        break;
      case STRING:
        if (byte === 0x27) mode = STRING_QUOTE;
        break;
      case BINARY:
        if (byte === 0x22) {
          mode = NORMAL;
          last = byte;
        }
        break;
      case RESOURCE:
        if (byte === 0x3e) {
          mode = NORMAL;
          last = byte;
        }
        break;
      case COMMENT:
        if (byte === 0x2f && last === 0x2a) {
          mode = NORMAL;
          from = at + 1;
          last = -1;
        } else last = byte;
        break;
    }
  }
}

/**
 * The semantic PMI a STEP file declares, or null when it declares none,
 * read from its bytes (a string is read as its UTF-8 encoding). A file that
 * is not valid Part 21 is scanned as far as it reads.
 */
export function stepSemanticPmi(
  source: Uint8Array | string
): StepSemanticPmi | null {
  const bytes =
    typeof source === 'string' ? new TextEncoder().encode(source) : source;
  const counts: StepSemanticPmi = {
    datumFeatures: 0,
    geometricTolerances: 0,
    dimensions: 0
  };
  for (const statement of dataSectionStatements(bytes)) {
    const entity = /^#\d+\s*=\s*(!?[A-Z_][A-Z_0-9]*\s*)?\(([\s\S]*)\)$/i.exec(
      statement
    );
    if (!entity) continue;
    const simple = entity[1]?.trim().toUpperCase();
    const kinds = (
      simple ? [simple] : [...complexComponents(entity[2]!).keys()]
    ).map(pmiKind);
    const kind = (
      ['datumFeatures', 'geometricTolerances', 'dimensions'] as const
    ).find((candidate) => kinds.includes(candidate));
    if (kind) counts[kind] += 1;
  }
  return counts.datumFeatures + counts.geometricTolerances + counts.dimensions >
    0
    ? counts
    : null;
}

/**
 * The import's sentence for what it left out, or '' when nothing was:
 * " Its semantic PMI was not imported: 4 datum features and 2 geometric
 * tolerances remain only in the stored source."
 */
export function stepSemanticPmiNotice(pmi: StepSemanticPmi | null): string {
  if (!pmi) return '';
  const parts = [
    [pmi.datumFeatures, 'datum feature', 'datum features'],
    [pmi.geometricTolerances, 'geometric tolerance', 'geometric tolerances'],
    [pmi.dimensions, 'dimension', 'dimensions']
  ] as const;
  const named = parts
    .filter(([count]) => count > 0)
    .map(([count, one, many]) => `${count} ${count === 1 ? one : many}`);
  if (named.length === 0) return '';
  const list =
    named.length === 1
      ? named[0]!
      : `${named.slice(0, -1).join(', ')} and ${named.at(-1)!}`;
  const total = pmi.datumFeatures + pmi.geometricTolerances + pmi.dimensions;
  return ` Its semantic PMI was not imported: ${list} ${total === 1 ? 'remains' : 'remain'} only in the stored source.`;
}
