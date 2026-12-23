import { plainRefusal } from './refusalLanguage';
import { readTypedExpression, readTypedNumber } from './typedNumber';

/**
 * Why a typed value was refused, said to the person who typed it. The
 * evaluator's own messages name its tokens ("Unexpected trailing tokens in
 * expression.") and are part of its contract: documents store them and the
 * activity log quotes them. This rewords them where a field shows one, and
 * nowhere else. A message it does not know passes through unchanged.
 */
export function plainExpressionReason(
  message: string,
  /** The parameters there are, to name one spelt in another case. */
  names?: readonly string[]
): string {
  if (/use a point for decimals/.test(message))
    return 'Use a point for decimals inside brackets: 2.5, not 2,5.';
  if (/^Unexpected end of expression/.test(message))
    return 'Finish the expression, for example 4 + 2.';
  const name = /Unknown identifier "([^"]+)"/.exec(message)?.[1];
  if (name !== undefined) {
    // Names are case-sensitive, and a phone keyboard capitalises them.
    const near = names?.find(
      (candidate) =>
        candidate !== name && candidate.toLowerCase() === name.toLowerCase()
    );
    return `No parameter called ${name}.${near ? ` Did you mean ${near}?` : ''}`;
  }
  const call = /Unknown function "([^"]+)"/.exec(message)?.[1];
  if (call !== undefined) return `No function called ${call}.`;
  const char = /^Unexpected character "([^"]+)"/.exec(message)?.[1];
  if (char !== undefined) return `“${char}” cannot be used in a value.`;
  if (/closing parenthesis/.test(message)) return 'Close the bracket.';
  if (/^Unexpected (?:trailing tokens|token)/.test(message))
    return 'This does not read as a value. Use +, −, * or / between numbers.';
  if (/^Expression did not evaluate to a finite number/.test(message))
    return 'This has no result. Check for a division by zero.';
  return message;
}

/**
 * Why `raw` is refused: the number reader's reason when a comma is the
 * trouble (it names both readings), else the evaluator's in plain words.
 */
export function typedValueReason(
  raw: string,
  message: string,
  names?: readonly string[]
): string {
  const reading = readTypedExpression(raw);
  return reading.ok ? plainExpressionReason(message, names) : reading.reason;
}

/** A build refusal that is about a size that is no size. */
const NO_SIZE = /must be (?:positive|greater than zero)/;
/**
 * What a step's own field says of the value it reads, after the field's name:
 * "depth: Parameter value 55 must be at least 56.9.", or the evaluator's words
 * for an expression. None of it is the kernel's text.
 */
function fieldReason(line: string): string | null {
  const own = /^[^:"]+: (.+)$/.exec(line)?.[1];
  if (own === undefined) return null;
  if (/^Parameter value /.test(own)) return own;
  const plain = plainExpressionReason(own);
  return plain === own ? null : plain;
}
/** A build refusal whose picked edge or face the new value took away. */
const LOST_PICK = /\blineage (?:no longer exists|resolves to|is missing)/;

/**
 * Whether the value itself is all that was wrong: a 0, a name that is not
 * there. The model has no defect in it to send anyone a file about. A step
 * the kernel could not build at a sound value is not this, however its
 * refusal is worded.
 */
export function refusedForItsValue(message: string): boolean {
  const own = message.replace(/^Parameter "[^"]*": /, '');
  return /^Feature "[^"]*": /.test(own)
    ? NO_SIZE.test(own) ||
        fieldReason(own.replace(/^Feature "[^"]*": /, '')) !== null
    : plainExpressionReason(own) !== own;
}

/** A boolean the kernel refused, as the adapter words it. */
const BOOLEAN_REFUSED = /^(Union|Subtract|Intersect) refused: /;
const BOOLEAN_VERB: Readonly<Record<string, string>> = {
  Union: 'joined',
  Subtract: 'cut',
  Intersect: 'intersected'
};

/**
 * A step the new value stopped from building. A cut, a join or an
 * intersection says so in one line with its cause, where one is known; the
 * bodies it worked on, how the kernel tried and its codes are the details'.
 * Any other step keeps its own first line: the text under it is the kernel's.
 */
function buildRefusalText(feature: string, body: string): string {
  const line = body.split('\n', 1)[0]!.trim();
  const operation = BOOLEAN_REFUSED.exec(line)?.[1];
  if (operation) {
    // A body's own name may hold any words.
    const said = line.replace(/"[^"]*"/g, '""');
    const cause = /\bbecause ([^.:]+)/.exec(said)?.[1]?.trim();
    return `“${feature}” cannot be ${BOOLEAN_VERB[operation]} at this value${
      cause && !cause.includes('""')
        ? `, because ${cause}`
        : / do not overlap/.test(said)
          ? ', because the bodies no longer overlap'
          : ''
    }.`;
  }
  // The adapter's sentences open with a capital and are written to be read.
  return `Feature "${feature}": ${
    /^\p{Ll}/u.test(line)
      ? (fieldReason(line) ?? plainRefusal(line).message)
      : line
  }`;
}

/**
 * A refused parameter value as its row says it. The row already names the
 * parameter, so its own `Parameter "width":` goes; a refusal from the
 * rebuild says what the value does to the model rather than what the kernel
 * checked. The full text stays in the activity log, which View details opens.
 */
export function parameterRefusalText(
  message: string,
  row: {
    /** The parameter's own name, where it has one yet. */
    name?: string;
    /** What the row calls the parameter. */
    label: string;
    /** What was typed. */
    typed: string;
    /** The parameters there are. */
    names?: readonly string[];
  }
): string {
  const [prefix = '', about] = /^Parameter "([^"]*)": /.exec(message) ?? [];
  const own = message.slice(prefix.length);
  // The value broke another parameter that reads this one: which, stays said.
  if (about !== undefined && row.name !== undefined && about !== row.name)
    return `${prefix}${plainExpressionReason(own, row.names)}`;
  const feature = /^Feature "([^"]*)": /.exec(own)?.[1];
  if (feature === undefined) return plainExpressionReason(own, row.names);
  if (NO_SIZE.test(own)) {
    const typed = readTypedNumber(row.typed);
    return typed.ok && typed.value <= 0
      ? `${row.label} must be more than 0.`
      : `“${feature}” would have no size at this value.`;
  }
  if (LOST_PICK.test(own))
    return `“${feature}” no longer finds what it was picked on at this value.`;
  return buildRefusalText(feature, own.replace(/^Feature "[^"]*": /, ''));
}
