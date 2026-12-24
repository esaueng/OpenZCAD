import {
  expressionIdentifiers,
  getExpressionDimensions,
  getParameterScope,
  listParameters,
  parameterKindsOf,
  rewriteNodeExpressions,
  withParameterKinds,
  type ExpressionFieldDimension
} from '@openzcad/document-core';
import {
  displayLengthName,
  type ParameterKind,
  type ParameterNode,
  type ProjectDocument,
  type UnitSystem
} from '@openzcad/shared';

/** One place that reads parameters: a feature's field, or a parameter. */
interface Use {
  expression: string;
  names: string[];
  /** The parameter whose own expression this is, if it is one. */
  parameter: string | null;
  dimension: ExpressionFieldDimension;
}

/**
 * The untyped parameters that can be labelled with the document's unit:
 * every field reading one takes a length, and reading them all as lengths
 * gives each of those fields one.
 *
 * Checked together rather than one at a time, as `suggestParameterQuantities`
 * does for typing a single one: `width / 2 - inset` takes two lengths, and
 * neither alone is one. Never claimed for a count. `holes * pitch` would be
 * an area if both were lengths, so neither of the two is labelled, and
 * `holes * 12` is a length whichever of the two carries it, so it says
 * nothing of `holes`: a name is only claimed where a count would not do.
 */
export function parametersMeasuringLength(
  document: ProjectDocument
): ReadonlySet<string> {
  const parameters = listParameters(document);
  const untyped = new Set(
    parameters
      .filter((parameter) => !parameter.quantity && !parameter.toggle)
      .map((parameter) => parameter.name)
  );
  if (untyped.size === 0) return untyped;
  const uses: Use[] = [];
  for (const node of Object.values(document.nodes)) {
    const parameter = node.kind === 'parameter' ? node.name : null;
    rewriteNodeExpressions(node, (expression, dimension) => {
      uses.push({
        expression,
        names: expressionIdentifiers(expression).filter((name) =>
          untyped.has(name)
        ),
        parameter,
        dimension
      });
      return expression;
    });
  }
  const { scope } = getParameterScope(document);
  // Read by a field at all, and only by ones that take a length.
  const lengths = new Set<string>();
  for (const use of uses)
    if (use.parameter === null && use.dimension === 'length')
      for (const name of use.names) lengths.add(name);
  for (const use of uses)
    if (use.parameter === null && use.dimension !== 'length')
      for (const name of use.names) lengths.delete(name);
  // Taking one out can break a use the others passed, so until none does.
  for (let settled = false; !settled;) {
    settled = true;
    const kinds: Record<string, ParameterKind> = { ...parameterKindsOf(scope) };
    for (const name of lengths) kinds[name] = 'length';
    const trial = withParameterKinds({ ...scope }, kinds);
    for (const use of uses) {
      const claimed = use.names.filter((name) => lengths.has(name));
      const own = use.parameter !== null && lengths.has(use.parameter);
      if (claimed.length === 0 && !own) continue;
      if (use.parameter !== null && !own) continue;
      if (
        reads(use.expression, trial, document.units) ||
        reads(
          withLengthLiterals(use.expression, document.units),
          trial,
          document.units
        )
      )
        continue;
      for (const name of claimed) lengths.delete(name);
      if (own) lengths.delete(use.parameter!);
      settled = false;
    }
  }
  return new Set(
    [...lengths].filter((name) =>
      uses.some(
        (use) =>
          use.parameter === null &&
          use.names.includes(name) &&
          !countWouldDo(use, name, lengths, scope, document.units)
      )
    )
  );
}

/** A bare number in an expression, and whether it multiplies or divides. */
interface Literal {
  at: number;
  text: string;
  factor: boolean;
}

function bareNumbers(expression: string): Literal[] {
  return [
    ...expression.matchAll(/(?<![\w.])(?:\d+(?:\.\d*)?|\.\d+)(?![\w.'"°])/g)
  ].map(({ 0: text, index: at }) => ({
    at,
    text,
    factor:
      /[*/^]$/.test(expression.slice(0, at).trimEnd()) ||
      /^[*/^]/.test(expression.slice(at + text.length).trimStart())
  }));
}

/** An expression with some of its bare numbers written as lengths. */
function withLengths(
  expression: string,
  literals: readonly Literal[],
  units: UnitSystem
): string {
  let text = '';
  let end = 0;
  for (const literal of literals) {
    text += `${expression.slice(end, literal.at)}${literal.text} ${displayLengthName(units)}`;
    end = literal.at + literal.text.length;
  }
  return text + expression.slice(end);
}

/**
 * An expression with the bare numbers that stand among its terms read as
 * lengths: `plate_t + 2` means 2 mm there. A factor stays a number, and so
 * does a 1: `(holes - 1) * 5` counts holes, it does not measure them.
 */
function withLengthLiterals(expression: string, units: UnitSystem): string {
  return withLengths(
    expression,
    bareNumbers(expression).filter(
      (literal) => !literal.factor && Number(literal.text) !== 1
    ),
    units
  );
}

/**
 * Whether a length field reads just as well with `name` a count, its length
 * coming from a bare number or another name: `holes * 12` is 12 mm a hole.
 * Each of those may be a number or a length, but a 1 only counts, and
 * doubling or halving measures nothing: `wall * 2` is two walls.
 */
function countWouldDo(
  use: Use,
  name: string,
  lengths: ReadonlySet<string>,
  scope: Record<string, number>,
  units: UnitSystem
): boolean {
  const others = [...new Set(use.names)].filter(
    (other) => other !== name && lengths.has(other)
  );
  const literals = bareNumbers(use.expression).filter(({ text, factor }) => {
    const value = Number(text);
    return value !== 1 && !(factor && (value === 2 || value === 0.5));
  });
  const choices = others.length + literals.length;
  // Too many readings to go through: no label rather than a guess.
  if (choices > 8) return true;
  const trial = { ...scope };
  for (let reading = 0; reading < 2 ** choices; reading++) {
    const measures = (index: number) => (reading & (1 << index)) !== 0;
    const kinds: Record<string, ParameterKind> = {
      ...parameterKindsOf(scope),
      [name]: 'number'
    };
    others.forEach((other, index) => {
      kinds[other] = measures(index) ? 'length' : 'number';
    });
    const text = withLengths(
      use.expression,
      literals.filter((_, index) => measures(others.length + index)),
      units
    );
    if (lengthPower(text, withParameterKinds(trial, kinds), units) === 1)
      return true;
  }
  return false;
}

/** Whether an expression gives a length (a bare number is one in a field). */
function reads(
  expression: string,
  scope: Record<string, number>,
  documentUnits: UnitSystem
): boolean {
  const power = lengthPower(expression, scope, documentUnits);
  return power === 0 || power === 1;
}

/** The power of length an expression gives, or null where it gives none. */
function lengthPower(
  expression: string,
  scope: Record<string, number>,
  documentUnits: UnitSystem
): number | null {
  try {
    const { length, angle } = getExpressionDimensions(expression, scope, {
      documentUnits
    });
    return angle === 0 ? length : null;
  } catch {
    return null;
  }
}

/** Whether an expression writes a unit of its own: `2 in`, `gap + 5 mm`. */
export function namesOwnUnit(expression: string): boolean {
  return /(?<![\p{L}\p{N}_.])(?:\d+\.?\d*|\.\d+)\s*(?!e[-+]?\d)[\p{L}'"°]/iu.test(
    expression
  );
}

/**
 * What a parameter's stored number is in, to stand muted beside it: the
 * document's unit for a length, whether it was typed as one or only ever
 * used as one (`measuresLength`), "°" for an angle, and nothing where that
 * is a guess.
 */
export function parameterUnit(
  parameter: Pick<ParameterNode, 'quantity' | 'toggle'>,
  units: UnitSystem | undefined,
  measuresLength = false
): string {
  if (parameter.toggle) return '';
  if (parameter.quantity === 'angle') return '°';
  if (!units) return '';
  return parameter.quantity === 'length' ||
    (!parameter.quantity && measuresLength)
    ? displayLengthName(units)
    : '';
}
