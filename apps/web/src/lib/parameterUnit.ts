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
 * an area if both were lengths, so neither of the two is labelled.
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
  return lengths;
}

/**
 * An expression with the bare numbers that stand among its terms read as
 * lengths: `plate_t + 2` means 2 mm there. A factor stays a number, and so
 * does a 1: `(holes - 1) * 5` counts holes, it does not measure them.
 */
function withLengthLiterals(expression: string, units: UnitSystem): string {
  return expression.replace(
    /(?<![\w.])(\d+(?:\.\d*)?|\.\d+)(?![\w.'"°])/g,
    (literal, _number: string, at: number) => {
      const before = expression.slice(0, at).trimEnd().at(-1);
      const after = expression.slice(at + literal.length).trimStart()[0];
      const factor = /[*/^]/;
      return Number(literal) === 1 ||
        (before && factor.test(before)) ||
        (after && factor.test(after))
        ? literal
        : `${literal} ${displayLengthName(units)}`;
    }
  );
}

/** Whether an expression gives a length (a bare number is one in a field). */
function reads(
  expression: string,
  scope: Record<string, number>,
  documentUnits: UnitSystem
): boolean {
  try {
    const { length, angle } = getExpressionDimensions(expression, scope, {
      documentUnits
    });
    return angle === 0 && (length === 0 || length === 1);
  } catch {
    return false;
  }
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
