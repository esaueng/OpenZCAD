/**
 * Temporary name recovery for the flat reader (Remus #2141). The pinned
 * Remus StepBuilder::build_all_solids builds every solid B-rep in ascending
 * numeric entity ID order, and the flat arena serializes those roots in that
 * order. Check the full root count before using any declared solid index.
 */

export function afterString(text: string, start: number): number {
  let end = text.indexOf("'", start + 1);
  while (end !== -1 && text[end + 1] === "'") {
    end = text.indexOf("'", end + 2);
  }
  return end === -1 ? text.length : end + 1;
}

/**
 * A DATA section header: edition 2's `DATA`, or edition 3's named
 * `DATA('name',('SCHEMA'))` (ISO 10303-21:2016). No statement of a HEADER,
 * ANCHOR, REFERENCE or SIGNATURE section reads as one.
 */
const DATA_HEADER = /^DATA(?:\s*\(|$)/i;
/**
 * What Part 21 ignores inside a keyword (§5.2, §5.6): control characters,
 * DEL, and the octets 0xF5–0xFF a UTF-8 decoder turns into U+FFFD.
 */
// eslint-disable-next-line no-control-regex
const IGNORED = /[\u0000-\u001f\u007f\ufffd]/g;
// eslint-disable-next-line no-control-regex
const IGNORED_CHAR = /[\u0000-\u001f\u007f\ufffd]/;

/** A statement as a keyword reads: ignored octets dropped, then trimmed. */
const keywordText = (statement: string) =>
  statement.replace(IGNORED, '').trim();

/** The first index from `at` on that Part 21 does not ignore. */
function nextRead(text: string, at: number): number {
  while (at < text.length && IGNORED_CHAR.test(text[at]!)) at += 1;
  return at;
}

/**
 * Where the comment opened at `at` ends (after its `*\/`), -1 when `at`
 * opens none, or past the end when it is never closed. Its
 * delimiters are read across ignored octets, as Part 21 requires (§5.6),
 * so `/` and `*` split by a line break still open or close one.
 */
export function commentEnd(text: string, at: number): number {
  const star = nextRead(text, at + 1);
  if (text[star] !== '*') return -1;
  for (let from = star + 1; ;) {
    const close = text.indexOf('*', from);
    if (close === -1) return text.length + 1;
    const slash = nextRead(text, close + 1);
    if (text[slash] === '/') return slash + 1;
    from = close + 1;
  }
}

/**
 * Scan the statements of every DATA section (edition 3 allows several)
 * without tokenizing or retaining their geometry.
 */
function* dataStatements(text: string): Generator<string> {
  const markers = /['";/<]/g;
  let start = 0;
  let parts: string[] | undefined;
  let inData = false;
  for (let match; (match = markers.exec(text));) {
    const at = match.index;
    switch (match[0]) {
      case "'":
        markers.lastIndex = afterString(text, at);
        break;
      case '<': {
        // An edition 3 resource or anchor name: a URI may hold `;`, `'`, `/*`.
        const end = text.indexOf('>', at + 1);
        if (end === -1) return;
        markers.lastIndex = end + 1;
        break;
      }
      case '"': {
        const end = text.indexOf('"', at + 1);
        if (end === -1) return;
        markers.lastIndex = end + 1;
        break;
      }
      case '/': {
        const end = commentEnd(text, at);
        if (end === -1) break;
        if (end > text.length) return;
        (parts ??= []).push(text.slice(start, at));
        start = markers.lastIndex = end;
        break;
      }
      case ';': {
        const tail = text.slice(start, at);
        const statement = (parts ? [...parts, tail].join(' ') : tail).trim();
        parts = undefined;
        start = at + 1;
        if (!inData) inData = DATA_HEADER.test(keywordText(statement));
        // An entity instance begins with `#`: only another statement, which
        // is rare in a data section, is normalized to look for ENDSEC.
        else if (
          statement[0] !== '#' &&
          /^ENDSEC$/i.test(keywordText(statement))
        ) {
          inData = false;
        } else if (statement) yield statement;
      }
    }
  }
}

/** Split attribute positions while leaving lists and strings intact. */
function slots(text: string): string[] {
  const result: string[] = [];
  const marks = /[',()]/g;
  let depth = 0;
  let start = 0;
  for (let match; (match = marks.exec(text));) {
    if (match[0] === "'") marks.lastIndex = afterString(text, match.index);
    else if (match[0] === '(') depth++;
    else if (match[0] === ')') depth--;
    else if (depth === 0) {
      result.push(text.slice(start, match.index).trim());
      start = marks.lastIndex;
    }
  }
  result.push(text.slice(start).trim());
  return result;
}

function reference(slot: string | undefined): number | undefined {
  if (slot === undefined || !/^#\d+$/.test(slot)) return;
  const id = Number(slot.slice(1));
  if (Number.isSafeInteger(id)) return id;
}

/** Read only top-level partial entities of a complex instance. */
export function complexComponents(text: string): Map<string, string> {
  const components = new Map<string, string>();
  const marks = /['()]|!?[A-Z_][A-Z_0-9]*/gi;
  let depth = 0;
  let name = '';
  let start = 0;
  for (let match; (match = marks.exec(text));) {
    const token = match[0];
    if (token === "'") {
      marks.lastIndex = afterString(text, match.index);
    } else if (token === '(') {
      if (depth++ === 0) start = marks.lastIndex;
    } else if (token === ')') {
      if (--depth === 0) components.set(name, text.slice(start, match.index));
    } else if (depth === 0) {
      name = token.toUpperCase();
    }
  }
  return components;
}

const SOLID_TYPES = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS']);
const REPRESENTATION_TYPES = new Set([
  'REPRESENTATION',
  'SHAPE_REPRESENTATION',
  'ADVANCED_BREP_SHAPE_REPRESENTATION',
  'MANIFOLD_SURFACE_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_SURFACE_SHAPE_REPRESENTATION',
  'GEOMETRICALLY_BOUNDED_WIREFRAME_SHAPE_REPRESENTATION'
]);
const FORMATION_TYPES = new Set([
  'PRODUCT_DEFINITION_FORMATION',
  'PRODUCT_DEFINITION_FORMATION_WITH_SPECIFIED_SOURCE'
]);

export function productLabel(slot: string | undefined): string {
  if (!slot?.startsWith("'") || afterString(slot, 0) !== slot.length) return '';
  // The Unicode forms are emitted by modern AP214/AP242 writers. Leave
  // unsupported Part 21 escape sequences unnamed instead of displaying them.
  let unsupported = false;
  const label = slot
    .slice(1, -1)
    .replaceAll("''", "'")
    .replace(
      /\\\\|\\X\\([\dA-F]{2})|\\X([24])\\([\dA-F]+)\\X0\\|\\/gi,
      (
        escape,
        byte: string | undefined,
        width: string | undefined,
        hex: string | undefined
      ) => {
        if (escape === '\\\\') return '\\';
        if (byte) return String.fromCharCode(parseInt(byte, 16));
        if (width && hex) {
          const size = Number(width) * 2;
          if (hex.length % size === 0) {
            let value = '';
            for (let offset = 0; offset < hex.length; offset += size) {
              const code = parseInt(hex.slice(offset, offset + size), 16);
              if (code > 0x10ffff) break;
              value += String.fromCodePoint(code);
              if (offset + size === hex.length) return value;
            }
          }
        }
        unsupported = true;
        return '';
      }
    );
  return unsupported ? '' : label.trim();
}

interface Link {
  kind: string;
  target: number;
}

/**
 * Names paired with the accepted flat indices. Missing and competing nearest
 * products stay null. A failed root-order check invalidates the whole match.
 */
export function flatStepProductNames(
  text: string,
  declaredSolidCount: number,
  solidIndices: readonly number[]
): (string | null)[] | undefined {
  const roots = new Set<number>();
  const labels = new Map<number, string>();
  const definitions = new Map<number, Link>();
  const owners: [shape: number, representation: number][] = [];
  const mappedItems = new Map<number, number>();
  const representationMaps = new Map<number, number>();
  // Edges point from a potential owner toward the representation or item
  // that can inherit its owner. This lets one breadth-first walk resolve
  // shortest paths, even when many solids share an assembly.
  const descendants = new Map<number, number[]>();
  const connect = (owner: number, item: number) => {
    const children = descendants.get(owner);
    if (children) children.push(item);
    else descendants.set(owner, [item]);
  };
  for (const statement of dataStatements(text)) {
    const entity = /^#(\d+)\s*=\s*(!?[A-Z_][A-Z_0-9]*\s*)?\(([\s\S]*)\)$/i.exec(
      statement
    );
    // The reader accepts more lexical forms (such as controls embedded in
    // identifiers). An unfamiliar entity syntax cannot establish root order.
    if (!entity) return;
    const id = Number(entity[1]);
    if (!Number.isSafeInteger(id)) return;
    const kind = entity[2]?.trim().toUpperCase() ?? '';
    const attributes = entity[3]!;
    const components = kind === '' ? complexComponents(attributes) : undefined;
    if (SOLID_TYPES.has(kind) || components?.has('MANIFOLD_SOLID_BREP')) {
      if (roots.has(id)) return;
      roots.add(id);
      if (roots.size > declaredSolidCount) return;
      continue;
    }
    const representation = REPRESENTATION_TYPES.has(kind)
      ? attributes
      : components?.get('REPRESENTATION');
    if (representation !== undefined) {
      const items = slots(representation)[1];
      if (items?.startsWith('(') && items.endsWith(')')) {
        for (const item of slots(items.slice(1, -1))) {
          const target = reference(item);
          if (target !== undefined) connect(id, target);
        }
      }
      continue;
    }
    const transformed =
      kind === 'REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION' ||
      components?.has('REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION');
    const relationship =
      kind === 'SHAPE_REPRESENTATION_RELATIONSHIP' ||
      components?.has('SHAPE_REPRESENTATION_RELATIONSHIP') ||
      transformed
        ? (components?.get('REPRESENTATION_RELATIONSHIP') ?? attributes)
        : undefined;
    if (relationship !== undefined) {
      const fields = slots(relationship);
      const first = reference(fields[2]);
      const second = reference(fields[3]);
      if (first !== undefined && second !== undefined) {
        // Without a transform the relationship associates two views of the
        // same shape. For a placed occurrence only the child can inherit
        // its parent's owner (Remus's child, parent ordering).
        connect(second, first);
        if (!transformed) connect(first, second);
      }
      continue;
    }
    if (
      kind === 'PRODUCT_DEFINITION_SHAPE' ||
      kind === 'PRODUCT_DEFINITION' ||
      FORMATION_TYPES.has(kind)
    ) {
      const target = reference(slots(attributes)[2]);
      if (target !== undefined) definitions.set(id, { kind, target });
    } else if (kind === 'PRODUCT') {
      labels.set(id, productLabel(slots(attributes)[1]));
    } else if (kind === 'SHAPE_DEFINITION_REPRESENTATION') {
      const fields = slots(attributes);
      const shape = reference(fields[0]);
      const rep = reference(fields[1]);
      if (shape !== undefined && rep !== undefined) owners.push([shape, rep]);
    } else if (kind === 'MAPPED_ITEM' || kind === 'REPRESENTATION_MAP') {
      const target = reference(slots(attributes)[1]);
      if (target !== undefined) {
        (kind === 'MAPPED_ITEM' ? mappedItems : representationMaps).set(
          id,
          target
        );
      }
    }
  }
  if (roots.size !== declaredSolidCount) return;
  const orderedRoots = [...roots].sort((a, b) => a - b);
  if (solidIndices.some((index) => orderedRoots[index] === undefined)) return;
  for (const [item, map] of mappedItems) {
    const representation = representationMaps.get(map);
    if (representation !== undefined) connect(item, representation);
  }

  const nearest = new Map<
    number,
    { distance: number; product: number | null }
  >();
  const queue: number[] = [];
  const discover = (
    entity: number,
    distance: number,
    product: number | null
  ) => {
    const seen = nearest.get(entity);
    if (!seen) {
      nearest.set(entity, { distance, product });
      queue.push(entity);
    } else if (seen.distance === distance && seen.product !== product) {
      seen.product = null;
    }
  };
  // A representation a product definition's shape owns, whose product this
  // reader cannot resolve (a complex or subtyped definition, say), is owned
  // by an unknown product: it must not inherit a placing assembly's name
  // instead. A resolved owner of the same representation still names it,
  // and other definitions (a shape aspect's property) own nothing here.
  const unresolved: number[] = [];
  for (const [shape, representation] of owners) {
    const shapeLink = definitions.get(shape);
    if (shapeLink?.kind !== 'PRODUCT_DEFINITION_SHAPE') continue;
    const definition = definitions.get(shapeLink.target);
    const formation =
      definition?.kind === 'PRODUCT_DEFINITION'
        ? definitions.get(definition.target)
        : undefined;
    if (
      formation &&
      FORMATION_TYPES.has(formation.kind) &&
      labels.has(formation.target)
    ) {
      discover(representation, 0, formation.target);
    } else {
      unresolved.push(representation);
    }
  }
  for (const representation of unresolved)
    if (!nearest.has(representation)) discover(representation, 0, null);
  for (const entity of queue) {
    const { distance, product } = nearest.get(entity)!;
    for (const child of descendants.get(entity) ?? []) {
      discover(child, distance + 1, product);
    }
  }
  return solidIndices.map((index) => {
    const product = nearest.get(orderedRoots[index]!)?.product;
    return product == null ? null : labels.get(product) || null;
  });
}
