/**
 * The one place typed numbers are read, before a field hands its text on.
 *
 * Every value in a document is written with a point, and the expression
 * grammar keeps the comma for function arguments (`max(1, 2)`). The iOS
 * decimal pad in most of Europe and Latin America offers only a comma, so
 * a field has to take `32,5`. It used to depend on the field: one read
 * 32 out of it and built the wrong size, others dropped it without a word.
 *
 * A comma is only ever read where it can mean one thing. `1,234` is 1.234
 * to half the world and 1234 to the other half, so it is refused with both
 * readings rather than guessed at, whatever the device's region says.
 */

export type TypedReading =
  { ok: true; text: string } | { ok: false; reason: string };

/** A comma pair of digits outside any bracket is a list, not one value. */
const LIST_REASON = 'Enter one value here, not a list.';

const GROUPED_COMMA = /^\d{1,3}(?:,\d{3})+$/;
const GROUPED_POINT = /^\d{1,3}(?:\.\d{3})+$/;

/** Reads one run of digits, points and commas as it was written. */
function readRun(run: string): TypedReading {
  const commas = run.split(',').length - 1;
  const points = run.split('.').length - 1;
  if (commas === 0 && points <= 1) return { ok: true, text: run };
  const lastComma = run.lastIndexOf(',');
  const lastPoint = run.lastIndexOf('.');
  if (commas === 1 && points === 0) {
    const whole = run.slice(0, lastComma);
    const fraction = run.slice(lastComma + 1);
    // Three digits after one comma, and a whole part that could start a
    // grouped number: both readings are ordinary, so neither is taken.
    if (/^[1-9]\d{0,2}$/.test(whole) && /^\d{3}$/.test(fraction)) {
      return {
        ok: false,
        reason: `${run} could mean ${whole}.${fraction} or ${whole}${fraction}. Type one of those.`
      };
    }
    return { ok: true, text: fraction ? `${whole}.${fraction}` : whole };
  }
  // Both marks, or one repeated: the grouping mark repeats or comes first,
  // and only complete groups of three count.
  if (points === 1 && lastPoint > lastComma) {
    const whole = run.slice(0, lastPoint);
    if (GROUPED_COMMA.test(whole))
      return {
        ok: true,
        text: `${whole.replaceAll(',', '')}${run.slice(lastPoint)}`
      };
  } else if (commas === 1 && lastComma > lastPoint) {
    const whole = run.slice(0, lastComma);
    if (GROUPED_POINT.test(whole)) {
      const fraction = run.slice(lastComma + 1);
      return {
        ok: true,
        text: `${whole.replaceAll('.', '')}${fraction ? `.${fraction}` : ''}`
      };
    }
  } else if (points === 0 && GROUPED_COMMA.test(run)) {
    return { ok: true, text: run.replaceAll(',', '') };
  } else if (commas === 0 && GROUPED_POINT.test(run)) {
    return { ok: true, text: run.replaceAll('.', '') };
  }
  return { ok: false, reason: `${run} is not a number.` };
}

/**
 * What was typed into a field that takes a number or an expression, written
 * as the document writes it. Only numbers outside every bracket are read:
 * inside one, a comma separates arguments and stays. Text with nothing to
 * read comes back untouched, so an expression keeps its own wording.
 */
export function readTypedExpression(typed: string): TypedReading {
  // A minus pasted from a formatted readout (U+2212) is still a minus.
  const text = typed.replaceAll('\u2212', '-');
  if (!text.includes(',') && !/\.\d*\./.test(text)) return { ok: true, text };
  let out = '';
  let depth = 0;
  let index = 0;
  while (index < text.length) {
    const char = text[index]!;
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (depth > 0) {
      out += char;
      index += 1;
      continue;
    }
    // A name keeps its digits: `a1` is not a number.
    const name = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(text.slice(index));
    if (name) {
      out += name[0];
      index += name[0].length;
      continue;
    }
    const run = /^[\d.,]+/.exec(text.slice(index))?.[0];
    if (!run) {
      out += char;
      index += 1;
      continue;
    }
    const after = text.slice(index + run.length).trimStart();
    const before = out.trimEnd();
    // "10, 20", ", 5" and "10 ,5": the comma stands between values.
    if (
      !/\d/.test(run) ||
      (run.endsWith(',') && after !== '') ||
      (run.startsWith(',') && /[\p{L}\p{N}_)'"]$/u.test(before))
    ) {
      if (run.includes(',')) return { ok: false, reason: LIST_REASON };
      out += run;
      index += run.length;
      continue;
    }
    const reading = readRun(run);
    if (!reading.ok) return reading;
    out += reading.text;
    index += run.length;
  }
  return { ok: true, text: out };
}

/**
 * The text a field commits. A reading that is refused goes on as typed: the
 * evaluator refuses it too, and {@link readTypedExpression} says why.
 */
export function typedExpressionText(typed: string): string {
  const reading = readTypedExpression(typed);
  return reading.ok ? reading.text : typed;
}

export type TypedNumber =
  { ok: true; value: number } | { ok: false; reason: string };

/** A plain number with a sign, and nothing else around it. */
const PLAIN_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?$/i;

/**
 * What was typed into a field that takes a plain number only. `whole`: a
 * count or a size in pixels, where the comma of `1,920` can only group.
 */
export function readTypedNumber(
  typed: string,
  { whole = false }: { whole?: boolean } = {}
): TypedNumber {
  const reading: TypedReading =
    whole && GROUPED_COMMA.test(typed.trim())
      ? { ok: true, text: typed.replaceAll(',', '') }
      : readTypedExpression(typed);
  if (!reading.ok) return reading;
  const text = reading.text.trim();
  if (text === '') return { ok: false, reason: 'Enter a number.' };
  const value = PLAIN_NUMBER.test(text) ? Number(text) : Number.NaN;
  if (!Number.isFinite(value))
    return { ok: false, reason: `“${typed.trim()}” is not a number.` };
  if (whole && !Number.isInteger(value))
    return { ok: false, reason: 'Enter a whole number.' };
  return { ok: true, value };
}

/**
 * What a text field for numbers and expressions tells the keyboard. iOS
 * capitalises the first letter of a field and corrects words in it, and
 * parameter names are case-sensitive: `width / 2` arrived as `Width / 2`,
 * which names nothing.
 */
export const EXPRESSION_FIELD_PROPS = {
  spellCheck: false,
  autoCapitalize: 'none',
  autoCorrect: 'off',
  autoComplete: 'off',
  enterKeyHint: 'done'
} as const;

/**
 * The keyboard a plain number's field asks for. The decimal pad is the
 * quickest, but an iPhone's has no minus and no way to another keyboard, so
 * a value that may go below zero could not be typed at all. Those fields
 * take the full keyboard, whose number page has one. So does every field
 * that also takes parameter names and sums, whatever its range.
 */
export function numberKeyboard(range: { min?: number }): 'decimal' | 'text' {
  return range.min !== undefined && range.min >= 0 ? 'decimal' : 'text';
}
