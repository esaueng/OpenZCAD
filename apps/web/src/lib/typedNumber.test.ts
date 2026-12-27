import { describe, expect, it } from 'vitest';
import {
  readTypedExpression,
  readTypedNumber,
  typedExpressionText
} from './typedNumber';

const value = (typed: string) => {
  const reading = readTypedNumber(typed);
  return reading.ok ? reading.value : reading.reason;
};

describe('readTypedNumber', () => {
  it.each([
    ['32,5', 32.5],
    ['32.5', 32.5],
    ['0,5', 0.5],
    ['0,125', 0.125],
    [',5', 0.5],
    ['.5', 0.5],
    ['3,', 3],
    ['3.', 3],
    ['-3', -3],
    ['+3', 3],
    ['-2,25', -2.25],
    ['\u22123', -3],
    ['1234,567', 1234.567],
    ['1,234.5', 1234.5],
    ['1.234,5', 1234.5],
    ['1,234,567', 1234567],
    ['1.234.567', 1234567],
    ['1.234.567,89', 1234567.89],
    ['1,234,567.89', 1234567.89],
    [' 7 ', 7],
    ['1e3', 1000],
    ['1,5e3', 1500]
  ])('reads %s', (typed, expected) => {
    expect(value(typed)).toBe(expected);
  });

  it('refuses a comma that could group thousands or start decimals', () => {
    expect(value('1,234')).toBe(
      '1,234 could mean 1.234 or 1234. Type one of those.'
    );
    expect(value('-32,500')).toBe(
      '32,500 could mean 32.500 or 32500. Type one of those.'
    );
  });

  it.each(['1,2,3', '1.2.3', '12,34.5', '1.23,4', '1,,2'])(
    'refuses %s rather than reading part of it',
    (typed) => {
      expect(value(typed)).toBe(`${typed} is not a number.`);
    }
  );

  it.each(['abc', '3 mm', '2+2', 'Infinity', '0x10', '--3'])(
    'refuses %s in a plain number field',
    (typed) => {
      expect(value(typed)).toBe(`“${typed}” is not a number.`);
    }
  );

  it('asks for a number in an empty field', () => {
    expect(value('  ')).toBe('Enter a number.');
  });

  it('reads a grouped count, and refuses a fraction, where only whole numbers fit', () => {
    const whole = (typed: string) => {
      const read = readTypedNumber(typed, { whole: true });
      return read.ok ? read.value : read.reason;
    };
    // Nothing to mistake it for: a picture is not 1.92 pixels wide.
    expect(whole('24')).toBe(24);
    expect(whole('2,5')).toBe('Enter a whole number.');
  });
});

describe('readTypedExpression', () => {
  it.each([
    ['max(1,2)', 'max(1,2)'],
    ['max(1, 2) + 2,5', 'max(1, 2) + 2.5'],
    ['require_one_of(size, 1, 2, 3)', 'require_one_of(size, 1, 2, 3)'],
    ['min(max(1,2),3)', 'min(max(1,2),3)'],
    ['width / 2 + 5', 'width / 2 + 5'],
    ['width - 2,5', 'width - 2.5'],
    ['2,5 mm', '2.5 mm'],
    ['1\' 2,5"', '1\' 2.5"'],
    ['a1 * 1,5', 'a1 * 1.5'],
    ['', '']
  ])('reads %s', (typed, expected) => {
    expect(readTypedExpression(typed)).toEqual({ ok: true, text: expected });
  });

  it.each(['10, 20', '10 ,5', 'width, 5', ','])(
    'says %s is not one value',
    (typed) => {
      expect(readTypedExpression(typed)).toEqual({
        ok: false,
        reason: 'Enter one value here, not a list.'
      });
    }
  );

  it('refuses an ambiguous number inside a longer expression', () => {
    expect(readTypedExpression('width + 1,234').ok).toBe(false);
    expect(typedExpressionText('width + 1,234')).toBe('width + 1,234');
  });
});
