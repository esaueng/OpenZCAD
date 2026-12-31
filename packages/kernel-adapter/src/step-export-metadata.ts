/**
 * What an exported STEP file says about itself and its bodies.
 *
 * The paired writer emits exact geometry under an AP203 product called
 * `remus_solid`, a placeholder header and no presentation. Its options carry
 * the product name, file name and timestamp; everything else is finished
 * here, on its text: the file is restated as AP214 (the protocol that can
 * carry colour), each solid takes its body's name, each body's display
 * colour is written as a surface style, and every real is written in its
 * shortest exact form.
 *
 * Like the unit declaration beside it, every edit matches the writer's one
 * known form of the entity it changes and refuses anything else, so a changed
 * writer fails an export loudly instead of shipping a half-converted file.
 */

import type { WrittenBodyRow } from '@openzcad/document-core';
import type { BodyId, StepProtocol } from '@openzcad/shared';

import type { ExportUnitOptions } from './export-units';
import { appendStepPmi, type StepPmiEntry, type StepPmiPart } from './step-pmi';

/** A STEP export's unit plus the header's file name and time stamp. */
export interface StepExportOptions extends ExportUnitOptions {
  /** The name the file is saved under; the document name when unset. */
  fileName?: string;
  /** ISO 8601 time stamp for the header; the time of export when unset. */
  timestamp?: string;
  /** The application protocol the file states; AP214 when unset. */
  protocol?: StepProtocol;
  /**
   * The user chose these bodies (a selected body), so model PMI on any
   * other body is out of the file's scope and not reported as left out.
   * Unset for a whole-model export, which names PMI on a body that is gone
   * or did not build (#2258).
   */
  bodySelection?: boolean;
  /**
   * #2463: more lines for the header's FILE_DESCRIPTION: the record of the
   * parts the user chose to write using the active configuration in place
   * of a pinned row that cannot be built (`rowSubstitutionLines`).
   */
  description?: readonly string[];
}

/** Why a body was left out of a whole-document STEP. */
export type StepBodySkipReason =
  /** Its history step failed, so it has no geometry to write. */
  | 'failed'
  /** A mesh too large to convert, kept only as a reference. */
  | 'mesh-reference'
  /** The build left it with no solid. */
  | 'empty';

/** A whole-document STEP and how its declared solids map to bodies. */
export interface StepBodiesExport {
  text: string;
  /** Every written body in file order, with the solids it declared. */
  bodies: { bodyId: BodyId; solidCount: number }[];
  /**
   * #2206: each written body's chosen colour, parallel to {@link bodies}
   * (null for the default), resolved as the file colours it: in the
   * body's own row for a part pinned to one. Absent from older producers.
   */
  colors?: (string | null)[];
  /** F02: the row each is written from, in the same order; null: the active. */
  rows?: (WrittenBodyRow | null)[];
  /** Shown bodies that had nothing to write. */
  skipped: { bodyId: BodyId; reason: StepBodySkipReason }[];
  /**
   * One sentence per written body with a shell (outer, or a cavity shell
   * holding more than one void) in separate parts that share no edge,
   * naming the body; empty when none.
   */
  shellWarnings: string[];
  /**
   * #2254, F06: with a failure reader, what the build's failures kept out
   * of the file or mark in it, named (`ExactExportFailures.note`); null
   * for none. Absent without a reader.
   */
  failureNote?: string | null;
}

/** One exported solid's label, in the order the writer receives solids. */
export interface StepSolidLabel {
  /** The body's name. */
  name: string;
  /** The body's display colour, `#rrggbb`. */
  color: string;
}

export interface StepExportMetadata {
  /** The product: what a receiving CAD shows as the part's name. */
  productName: string;
  /** The file name the export is saved under. */
  fileName: string;
  /** When the file was written, ISO 8601. */
  timestamp: string;
  /** One label per solid, in writer order. */
  solids: readonly StepSolidLabel[];
  /** The application protocol the file states; AP214 when unset. */
  protocol?: StepProtocol;
  /**
   * I02: the Objects folders to write as an assembly. Absent, or with no
   * folder and no placed part, the file is one product holding every
   * solid, as before. AS04: a placed assembly part makes it an assembly.
   */
  assembly?: StepExportAssembly;
  /**
   * D07: the model's PMI, written as AP242 semantic PMI when the file is
   * AP242 and one product (no Objects folders). Absent writes none.
   */
  pmi?: readonly StepPmiEntry[];
  /**
   * #2463: more lines for the header's FILE_DESCRIPTION after "OpenZCAD
   * STEP export": what a reader must know of how the file was made (each
   * part written using the active configuration in place of its row).
   */
  description?: readonly string[];
}

/**
 * Whether the file is a product tree (I02 Objects folders, AS04 placed
 * parts), each written body its own part, rather than one product.
 */
function writesStepAssembly(metadata: StepExportMetadata): boolean {
  return Boolean(
    metadata.assembly &&
    (metadata.assembly.folders.length > 0 ||
      metadata.assembly.bodies.some((body) => body.placement))
  );
}

/**
 * D07: the product each solid of `metadata` is written in, by writer order
 * (an index into `names`): the one product of a plain file, or each body's
 * own part in a product tree. Where a frame's datum must be to be in its
 * reference frame.
 */
export function stepPmiPartsOf(metadata: StepExportMetadata): {
  partOf: number[];
  names: string[];
} {
  if (!writesStepAssembly(metadata))
    return {
      partOf: metadata.solids.map(() => 0),
      names: [metadata.productName]
    };
  const partOf: number[] = [];
  const names: string[] = [];
  for (const body of metadata.assembly!.bodies) {
    for (let solid = 0; solid < body.solidCount; solid += 1)
      partOf.push(names.length);
    names.push(body.name);
  }
  return { partOf, names };
}

/** Objects folders as a STEP product tree (I02). */
export interface StepExportAssembly {
  /** Folders, parents before children; `parent` indexes this list. */
  folders: readonly { name: string; parent: number | null }[];
  /**
   * The written bodies in writer order: each takes `solidCount` consecutive
   * solids of {@link StepExportMetadata.solids} and sits in `folder` (an
   * index into `folders`) or at the top level.
   */
  bodies: readonly {
    name: string;
    solidCount: number;
    folder: number | null;
    /**
     * AS04: where the body's part sits in its parent, a rigid column-major
     * 4×4 in the file's length unit (an assembly part's solved pose). The
     * part's geometry stays in its own frame. Absent: the identity.
     */
    placement?: readonly number[];
  }[];
}

/** A STEP real: always a decimal point, never `-0`, exponent as `E`. */
function stepReal(value: number): string {
  // A quarter turn's cosine is 6e-17, not 0: below 1e-12 is written as 0.
  const near = Math.abs(value) < 1e-12 ? 0 : Number(value.toPrecision(15));
  // Rounding the largest finite values up would overflow to Infinity.
  const rounded = Number.isFinite(near) ? near : value;
  const text = String(Object.is(rounded, -0) ? 0 : rounded).toUpperCase();
  if (text.includes('.')) return text;
  const at = text.indexOf('E');
  return at < 0 ? `${text}.` : `${text.slice(0, at)}.${text.slice(at)}`;
}

/**
 * The frame, in a part, that a rigid placement carries onto its parent's
 * frame: the inverse of the placement, `[Rᵀ | −Rᵀt]`, as its origin, axis
 * (local z) and reference direction (local x). ISO 10303-42: an
 * `ITEM_DEFINED_TRANSFORMATION` from this frame to the parent's identity
 * frame places the part by `placement`.
 */
function inversePlacementFrame(m: readonly number[]): {
  origin: number[];
  z: number[];
  x: number[];
} {
  // Column-major: column c is m[4c .. 4c + 2].
  const column = (c: number) => [m[4 * c]!, m[4 * c + 1]!, m[4 * c + 2]!];
  const r = [column(0), column(1), column(2)];
  const t = column(3);
  // Rᵀ's columns are R's rows.
  const row = (i: number) => [r[0]![i]!, r[1]![i]!, r[2]![i]!];
  const dot = (a: number[], b: number[]) =>
    a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  return {
    origin: [0, 1, 2].map((i) => -dot(r[i]!, t)),
    z: row(2),
    x: row(0)
  };
}

/**
 * What each protocol states in the header and its application context.
 * The two share every entity the export writes — product structure,
 * exact geometry, `STYLED_ITEM` presentation — so the protocol changes
 * these three statements and nothing else. AP242 is stated as edition 1
 * (ISO 10303-242:2014), the long-form schema receivers read as AP242.
 */
const STEP_PROTOCOL_STATEMENTS: Record<
  StepProtocol,
  { schema: string; context: string; protocol: string; year: number }
> = {
  ap214: {
    schema: 'AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }',
    context: 'core data for automotive mechanical design processes',
    protocol: 'automotive_design',
    year: 2000
  },
  ap242: {
    schema:
      'AP242_MANAGED_MODEL_BASED_3D_ENGINEERING_MIM_LF { 1 0 10303 442 1 1 4 }',
    context: 'managed model based 3d engineering',
    protocol: 'ap242_managed_model_based_3d_engineering',
    year: 2014
  }
};

/** The header fields the writer takes itself, as its options JSON. */
export function stepWriterOptions(metadata: StepExportMetadata): string {
  return JSON.stringify({
    productName: metadata.productName,
    fileName: metadata.fileName,
    timestamp: metadata.timestamp
  });
}

/** A Part 21 time stamp: UTC to the second, so no local zone is disclosed. */
export function stepTimestamp(date: Date): string {
  return `${date.toISOString().slice(0, 19)}Z`;
}

/**
 * Quotes `value` as a Part 21 string literal. The header declares edition 2
 * (`'2;1'`), whose strings hold printable ASCII only: an apostrophe and a
 * backslash double, any other character goes in a `\X2\`…`\X0\` run of
 * UTF-16 code units, or a `\X4\`…`\X0\` run for code points beyond the
 * Basic Multilingual Plane — the encoding the paired writer and reader use.
 */
export function stepStringLiteral(value: string): string {
  let out = "'";
  let run: 'ascii' | 'x2' | 'x4' = 'ascii';
  const close = () => {
    if (run !== 'ascii') out += '\\X0\\';
    run = 'ascii';
  };
  for (const character of value) {
    const code = character.codePointAt(0)!;
    if (code >= 0x20 && code <= 0x7e) {
      close();
      out += character === "'" ? "''" : character === '\\' ? '\\\\' : character;
    } else if (code > 0xffff) {
      if (run !== 'x4') {
        close();
        out += '\\X4\\';
        run = 'x4';
      }
      out += code.toString(16).toUpperCase().padStart(8, '0');
    } else {
      if (run !== 'x2') {
        close();
        out += '\\X2\\';
        run = 'x2';
      }
      out += code.toString(16).toUpperCase().padStart(4, '0');
    }
  }
  close();
  return `${out}'`;
}

/** A real in its shortest exact Part 21 form: `26.7`, `0.`, `1.E-7`. */
export function formatStepReal(value: number): string {
  if (!Number.isFinite(value)) {
    throw new Error(`STEP export produced a non-finite number (${value}).`);
  }
  if (value === 0) return '0.';
  const text = String(value);
  const exponent = text.indexOf('e');
  if (exponent < 0) return text.includes('.') ? text : text + '.';
  const mantissa = text.slice(0, exponent);
  const power = text.slice(
    text[exponent + 1] === '+' ? exponent + 2 : exponent + 1
  );
  return (mantissa.includes('.') ? mantissa : mantissa + '.') + 'E' + power;
}

/**
 * Coordinates and direction components smaller than this are rounding
 * residue of a zero (a cosine of π/2 is 6e-17, not 0) and are written as
 * zero. It sits five orders of magnitude under any length tolerance the
 * writer declares, so no position or direction moves measurably.
 */
export const STEP_ZERO_RESIDUE = 1e-12;

// Match whole STEP strings first so digits inside names are never rewritten.
const STRING_OR_REAL =
  /'(?:[^']|'')*'|(?<![\w#.$])[+-]?\d+\.\d*(?:[eE][+-]?\d+)?(?![\w.])/g;
const ENTITY_LINE = /^#(\d+)\s*=\s*([A-Z][A-Z0-9_]*)\(/;
const ENTITY_ID = /^#(\d+)\s*=/;
/** A written entity line: its id and everything after `= `. */
const ENTITY_TEXT = /^#(\d+) = (.*);$/;
const SOLID_ENTITY =
  /^(#\d+) = (MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS)\('(?:[^']|'')*', /;
const SNAPPED_ENTITIES = new Set(['CARTESIAN_POINT', 'DIRECTION']);

/** Rewrites every real outside string literals in one entity line. */
function normalizeRealsInLine(line: string): string {
  if (!line.includes('.')) return line;
  const snap = SNAPPED_ENTITIES.has(ENTITY_LINE.exec(line)?.[2] ?? '');
  return line.replace(STRING_OR_REAL, (literal) => {
    if (literal[0] === "'") return literal;
    const value = Number(literal);
    return formatStepReal(
      snap && Math.abs(value) < STEP_ZERO_RESIDUE ? 0 : value
    );
  });
}

/** Replaces the one line `pattern` matches, or refuses the export. */
function replaceOnly(
  lines: string[],
  pattern: RegExp,
  what: string,
  replace: (match: RegExpExecArray) => string
): RegExpExecArray {
  let found: { index: number; match: RegExpExecArray } | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const match = pattern.exec(lines[index]!);
    if (!match) continue;
    if (found) {
      throw new Error(`The STEP writer wrote ${what} twice; export refused.`);
    }
    found = { index, match };
  }
  if (!found) {
    throw new Error(
      `The STEP writer's ${what} was not in its known form; export refused.`
    );
  }
  lines[found.index] = replace(found.match);
  return found.match;
}

const HEX_COLOR = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;

/** `#rrggbb` as Part 21 `COLOUR_RGB` channels in [0, 1]. */
function colourChannels(color: string): string {
  const match = HEX_COLOR.exec(color);
  if (!match) {
    throw new Error(`Body colour "${color}" is not #rrggbb; export refused.`);
  }
  return match
    .slice(1)
    .map((hex) => formatStepReal(Number.parseInt(hex, 16) / 255))
    .join(',');
}

type StepProductRef = {
  definition: string;
  representation: string;
  frame: string;
  /** Its PRODUCT_DEFINITION_SHAPE, where a part's PMI belongs (D07). */
  shape?: string;
};

/**
 * I02: restates the one-product file as an assembly. The root product keeps
 * the document's name over a placement-only shape; every folder becomes a
 * geometry-free sub-assembly and every body a part whose shape holds its
 * solids, each placed in its parent by an identity
 * `ITEM_DEFINED_TRANSFORMATION` between two distinct frames (schema order:
 * the component's frame, then the assembly's). Geometry, solid names and
 * presentation are untouched, so a reader that ignores products still reads
 * the same solids in the same order.
 */
function writeAssembly(
  data: string[],
  entity: (text: string) => string,
  assembly: StepExportAssembly,
  breps: readonly string[],
  representation: RegExpExecArray
): StepPmiPart[] {
  const total = assembly.bodies.reduce((sum, body) => sum + body.solidCount, 0);
  if (total !== breps.length) {
    throw new Error(
      `The STEP assembly names ${total} solids for ${breps.length} written; export refused.`
    );
  }
  const definition = replaceOnly(
    data,
    /^#(\d+) = PRODUCT_DEFINITION\('design', '', #\d+, #(\d+)\);$/,
    'product definition',
    (match) => match[0]
  );
  const productContext = replaceOnly(
    data,
    /^#(\d+) = PRODUCT_CONTEXT\('', #\d+, 'mechanical'\);$/,
    'product context',
    (match) => match[0]
  );
  // ISO 10303-43: the two sides of a transformed relationship have their
  // own contexts. Each new shape takes a copy of the writer's (same units
  // and uncertainty).
  const contextText = data
    .map((line) => ENTITY_TEXT.exec(line))
    .find((match) => match?.[1] === representation[4])?.[2];
  if (!contextText?.includes('GEOMETRIC_REPRESENTATION_CONTEXT')) {
    throw new Error(
      "The STEP writer's representation context was not in its known form; export refused."
    );
  }
  const origin = entity("CARTESIAN_POINT('', (0., 0., 0.))");
  const z = entity("DIRECTION('', (0., 0., 1.))");
  const x = entity("DIRECTION('', (1., 0., 0.))");
  const frame = () => entity(`AXIS2_PLACEMENT_3D('', ${origin}, ${z}, ${x})`);
  // The root keeps the document's product over a placement-only shape.
  const rootFrame = frame();
  const rootShape = replaceOnly(
    data,
    /^(#\d+) = ADVANCED_BREP_SHAPE_REPRESENTATION\(('(?:[^']|'')*'), \((#\d+(?:, #\d+)*)\), (#\d+)\);$/,
    'shape representation',
    (match) =>
      `${match[1]} = SHAPE_REPRESENTATION(${match[2]}, (${rootFrame}), ${match[4]});`
  );
  const root: StepProductRef = {
    definition: `#${definition[1]}`,
    representation: rootShape[1]!,
    frame: rootFrame
  };
  const product = (
    name: string,
    category: 'part' | 'assembly',
    items: readonly string[],
    /** AS04: the part's placement in its parent; absent, the identity. */
    placement?: readonly number[]
  ): StepProductRef => {
    const literal = stepStringLiteral(name);
    const id = entity(
      `PRODUCT(${literal}, ${literal}, '', (#${productContext[1]}))`
    );
    entity(`PRODUCT_RELATED_PRODUCT_CATEGORY('${category}', $, (${id}))`);
    const formation = entity(`PRODUCT_DEFINITION_FORMATION('', '', ${id})`);
    const definitionId = entity(
      `PRODUCT_DEFINITION('design', '', ${formation}, #${definition[2]})`
    );
    const shape = entity(`PRODUCT_DEFINITION_SHAPE('', '', ${definitionId})`);
    const own = placement ? inversePlacementFrame(placement) : null;
    const point = (v: number[]) => `(${v.map(stepReal).join(', ')})`;
    const partFrame = own
      ? entity(
          `AXIS2_PLACEMENT_3D('', ${entity(`CARTESIAN_POINT('', ${point(own.origin)})`)}, ${entity(`DIRECTION('', ${point(own.z)})`)}, ${entity(`DIRECTION('', ${point(own.x)})`)})`
        )
      : frame();
    const kind =
      category === 'part'
        ? 'ADVANCED_BREP_SHAPE_REPRESENTATION'
        : 'SHAPE_REPRESENTATION';
    const context = entity(contextText);
    const shapeRepresentation = entity(
      `${kind}(${literal}, (${[...items, partFrame].join(', ')}), ${context})`
    );
    entity(`SHAPE_DEFINITION_REPRESENTATION(${shape}, ${shapeRepresentation})`);
    return {
      definition: definitionId,
      representation: shapeRepresentation,
      frame: partFrame,
      shape
    };
  };
  let occurrences = 0;
  const place = (
    child: StepProductRef,
    parent: StepProductRef,
    name: string
  ) => {
    occurrences += 1;
    const usage = entity(
      `NEXT_ASSEMBLY_USAGE_OCCURRENCE('${occurrences}', ${stepStringLiteral(name)}, '', ${parent.definition}, ${child.definition}, $)`
    );
    const shape = entity(`PRODUCT_DEFINITION_SHAPE('', '', ${usage})`);
    const transformation = entity(
      `ITEM_DEFINED_TRANSFORMATION('', '', ${child.frame}, ${parent.frame})`
    );
    const relation = entity(
      `( REPRESENTATION_RELATIONSHIP('', '', ${child.representation}, ${parent.representation}) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(${transformation}) SHAPE_REPRESENTATION_RELATIONSHIP() )`
    );
    entity(`CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(${relation}, ${shape})`);
  };
  const folders: StepProductRef[] = [];
  for (const folder of assembly.folders) {
    const made = product(folder.name, 'assembly', []);
    folders.push(made);
    place(
      made,
      folder.parent === null ? root : folders[folder.parent]!,
      folder.name
    );
  }
  let next = 0;
  // D07: each solid's part, where its PMI belongs.
  const parts: StepPmiPart[] = [];
  for (const body of assembly.bodies) {
    const solids = breps.slice(next, next + body.solidCount);
    next += body.solidCount;
    const made = product(body.name, 'part', solids, body.placement);
    place(made, body.folder === null ? root : folders[body.folder]!, body.name);
    for (let solid = 0; solid < body.solidCount; solid += 1)
      parts.push({
        productShape: made.shape!,
        representation: made.representation
      });
  }
  return parts;
}

/**
 * Finishes the writer's STEP text: AP214 (or AP242) product structure, the
 * OpenZCAD header, solid names, surface colours and normalized reals. `step` is the
 * writer's output for exactly `metadata.solids.length` solids, already
 * given `metadata`'s header fields through {@link stepWriterOptions}.
 */
export function finishStepExport(
  step: string,
  metadata: StepExportMetadata
): string {
  const dataStart = step.indexOf('\nDATA;\n');
  const dataEnd = step.lastIndexOf('\nENDSEC;\nEND-ISO-10303-21;');
  if (dataStart < 0 || dataEnd < dataStart) {
    throw new Error(
      'The STEP writer produced no DATA section; export refused.'
    );
  }
  const statements = STEP_PROTOCOL_STATEMENTS[metadata.protocol ?? 'ap214'];
  const header = step.slice(0, dataStart).split('\n');
  replaceOnly(
    header,
    /^FILE_DESCRIPTION\(\('remus STEP export'\), '2;1'\);$/,
    'file description',
    () =>
      `FILE_DESCRIPTION((${[
        'OpenZCAD STEP export',
        ...(metadata.description ?? [])
      ]
        .map(stepStringLiteral)
        .join(', ')}), '2;1');`
  );
  replaceOnly(
    header,
    /^(FILE_NAME\(.*, \(''\), \(''\), )'remus', 'remus', ''\);$/,
    'file name record',
    (match) => `${match[1]}'Remus', 'OpenZCAD', '');`
  );
  replaceOnly(
    header,
    /^FILE_SCHEMA\(\('CONFIG_CONTROL_DESIGN'\)\);$/,
    'schema',
    () => `FILE_SCHEMA(('${statements.schema}'));`
  );

  const data = step
    .slice(dataStart + '\nDATA;\n'.length, dataEnd)
    .split('\n')
    .map(normalizeRealsInLine);
  replaceOnly(
    data,
    /^(#\d+ = APPLICATION_CONTEXT\()'configuration controlled 3D design of mechanical parts and assemblies'\);$/,
    'application context',
    (match) => `${match[1]}'${statements.context}');`
  );
  replaceOnly(
    data,
    /^(#\d+) = MECHANICAL_CONTEXT\(('', #\d+, 'mechanical'\);)$/,
    'product context',
    (match) => `${match[1]} = PRODUCT_CONTEXT(${match[2]}`
  );
  replaceOnly(
    data,
    /^(#\d+ = APPLICATION_PROTOCOL_DEFINITION\('international standard', )'config_control_design', 1994(, #\d+\);)$/,
    'application protocol',
    (match) =>
      `${match[1]}'${statements.protocol}', ${statements.year}${match[2]}`
  );
  const product = replaceOnly(
    data,
    /^#(\d+) = PRODUCT\(.*\);$/,
    'product',
    (match) => match[0]
  );
  const representation = replaceOnly(
    data,
    /^(#\d+ = ADVANCED_BREP_SHAPE_REPRESENTATION\()'remus export'(, \((#\d+(?:, #\d+)*)\), #(\d+)\);)$/,
    'shape representation',
    (match) =>
      `${match[1]}${stepStringLiteral(metadata.productName)}${match[2]}`
  );

  // A solid read from a STEP file keeps the name it was imported with; the
  // body's name, what the user sees, replaces it.
  const breps: string[] = [];
  for (let index = 0; index < data.length; index += 1) {
    const solid = SOLID_ENTITY.exec(data[index]!);
    if (!solid) continue;
    const label = metadata.solids[breps.length];
    if (!label) {
      throw new Error(
        `The STEP writer wrote more than ${metadata.solids.length} solids; export refused.`
      );
    }
    breps.push(solid[1]!);
    data[index] =
      `${solid[1]} = ${solid[2]}(${stepStringLiteral(label.name)}, ${data[index]!.slice(solid[0].length)}`;
  }
  const items = representation[3]!.split(', ');
  if (
    breps.length !== metadata.solids.length ||
    items.join() !== breps.join()
  ) {
    throw new Error(
      `The STEP writer wrote ${breps.length} solids for ${metadata.solids.length} bodies' solids; export refused.`
    );
  }

  // Complex entities (`#1 = ( LENGTH_UNIT() … )`) count too: an inch
  // declaration appends its unit entities with the highest ids. Counted in a
  // loop: a dense B-Rep has more entity lines than `Math.max(...ids)` can
  // take as arguments, which overflowed the call stack (#2085).
  let next = 1;
  for (const line of data) {
    const id = Number(ENTITY_ID.exec(line)?.[1] ?? 0);
    if (id >= next) next = id + 1;
  }
  const appended: string[] = [];
  const entity = (text: string) => {
    const id = `#${next++}`;
    appended.push(`${id} = ${text};`);
    return id;
  };
  entity(`PRODUCT_RELATED_PRODUCT_CATEGORY('part', $, (#${product[1]}))`);
  // One style chain per distinct colour, shared by every solid wearing it.
  const styles = new Map<string, string>();
  const styled = metadata.solids.map((label, index) => {
    const color = label.color.toLowerCase();
    let style = styles.get(color);
    if (!style) {
      const rgb = entity(`COLOUR_RGB('', ${colourChannels(color)})`);
      const fill = entity(`FILL_AREA_STYLE_COLOUR('', ${rgb})`);
      const area = entity(`FILL_AREA_STYLE('', (${fill}))`);
      const surface = entity(`SURFACE_STYLE_FILL_AREA(${area})`);
      const side = entity(`SURFACE_SIDE_STYLE('', (${surface}))`);
      const usage = entity(`SURFACE_STYLE_USAGE(.BOTH., ${side})`);
      style = entity(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`);
      styles.set(color, style);
    }
    return entity(`STYLED_ITEM('', (${style}), ${breps[index]})`);
  });
  entity(
    `MECHANICAL_DESIGN_GEOMETRIC_PRESENTATION_REPRESENTATION('', (${styled.join(', ')}), #${representation[4]})`
  );
  // AS04: placed assembly parts are written as structure too.
  const assembled = writesStepAssembly(metadata);
  // D07: semantic PMI on the shape of the product each solid belongs to:
  // the one product, or (with Objects folders) each body's own part.
  let parts: StepPmiPart[] | null = null;
  if (assembled) {
    parts = writeAssembly(
      data,
      entity,
      metadata.assembly!,
      breps,
      representation
    );
  }
  if (metadata.pmi?.length && metadata.protocol === 'ap242') {
    if (!parts) {
      const shapes = data.filter(
        (line) => ENTITY_LINE.exec(line)?.[2] === 'PRODUCT_DEFINITION_SHAPE'
      );
      if (shapes.length !== 1) {
        throw new Error(
          `The STEP writer wrote ${shapes.length} product shapes for one product; export refused.`
        );
      }
      const part: StepPmiPart = {
        productShape: /^#\d+/.exec(shapes[0]!)![0],
        representation: /^#\d+/.exec(representation[1]!)![0]
      };
      parts = breps.map(() => part);
    }
    appendStepPmi({ data, entity, breps, parts }, metadata.pmi);
  }

  return [
    header.join('\n'),
    'DATA;',
    ...data,
    ...appended,
    'ENDSEC;',
    'END-ISO-10303-21;',
    ''
  ].join('\n');
}
