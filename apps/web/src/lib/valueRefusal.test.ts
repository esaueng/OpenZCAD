import { describe, expect, it } from 'vitest';
import {
  evaluateExpression,
  type FieldQuantity
} from '@openzcad/document-core';
import { previewExpression } from './model';
import {
  parameterRefusalText,
  refusedForItsValue,
  plainExpressionReason,
  typedValueReason
} from './valueRefusal';

/** The evaluator's own message for `text`, so the wording follows it. */
function thrownBy(text: string): string {
  try {
    evaluateExpression(text, { width: 10 });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`${text} evaluated`);
}

describe('plainExpressionReason', () => {
  it.each([
    ['4 +', 'Finish the expression, for example 4 + 2.'],
    ['height', 'No parameter called height.'],
    ['Width', 'No parameter called Width. Did you mean width?'],
    ['foo(2)', 'No function called foo.'],
    ['2 $ 3', '“$” cannot be used in a value.'],
    ['(2 + 3 4', 'Close the bracket.'],
    ['2 3', 'This does not read as a value. Use +, −, * or / between numbers.'],
    ['1 / 0', 'This has no result. Check for a division by zero.']
  ])('%s', (text, expected) => {
    expect(plainExpressionReason(thrownBy(text), ['width'])).toBe(expected);
  });

  it('passes a message it does not know through', () => {
    expect(plainExpressionReason('Unlock it first.')).toBe('Unlock it first.');
  });
});

describe('typedValueReason', () => {
  it('names both readings of an unclear comma, not the evaluator’s tokens', () => {
    expect(typedValueReason('1,234', 'Unexpected trailing tokens')).toBe(
      '1,234 could mean 1.234 or 1234. Type one of those.'
    );
  });

  it('is what every expression field shows', () => {
    const quantity: FieldQuantity = {
      documentUnits: 'mm',
      dimension: 'length'
    };
    expect(previewExpression('1,234', {}, quantity)).toMatchObject({
      ok: false,
      text: '1,234 could mean 1.234 or 1234. Type one of those.'
    });
  });
});

describe('parameterRefusalText', () => {
  const row = { label: 'Width', typed: '0', names: ['width'] };

  it('drops the name the row already shows', () => {
    expect(
      parameterRefusalText(`Parameter "width": ${thrownBy('4 +')}`, row)
    ).toBe('Finish the expression, for example 4 + 2.');
  });

  it('keeps the name of another parameter the value breaks', () => {
    expect(
      parameterRefusalText(`Parameter "ratio": ${thrownBy('1 / 0')}`, {
        ...row,
        name: 'width'
      })
    ).toBe(
      'Parameter "ratio": This has no result. Check for a division by zero.'
    );
  });

  it('says a size of zero or less is no size', () => {
    const message = 'Feature "Base plate": Box dimensions must be positive.';
    expect(parameterRefusalText(message, row)).toBe(
      'Width must be more than 0.'
    );
    // A wall thicker than the box it is taken from.
    expect(parameterRefusalText(message, { ...row, typed: '90' })).toBe(
      '“Base plate” would have no size at this value.'
    );
  });

  it('keeps the limit a step sets for the value it reads', () => {
    const guarded =
      'Feature "Holder": depth: Parameter value 55 must be at least 56.910504.';
    expect(parameterRefusalText(guarded, row)).toBe(
      'Feature "Holder": Parameter value 55 must be at least 56.910504.'
    );
    expect(refusedForItsValue(guarded)).toBe(true);
    const divided = `Feature "Holder": depth: ${thrownBy('1 / 0')}`;
    expect(parameterRefusalText(divided, row)).toBe(
      'Feature "Holder": This has no result. Check for a division by zero.'
    );
    // The kernel's own text is still put in plain words.
    const kernel = 'Feature "Holder": extrude: exact-only policy refused it';
    expect(parameterRefusalText(kernel, row)).toBe(
      'Feature "Holder": The exact kernel could not build this result.'
    );
    expect(refusedForItsValue(kernel)).toBe(false);
  });

  it('says which feature lost what it was picked on', () => {
    expect(
      parameterRefusalText(
        'Feature "Wall break": The selected edge lineage no longer exists.',
        { ...row, typed: '90' }
      )
    ).toBe('“Wall break” no longer finds what it was picked on at this value.');
  });

  it('leaves a refusal that already reads as a sentence', () => {
    for (const text of [
      'width must be at least 12 mm.',
      'Feature "Shell": The wall is thicker than the body.'
    ])
      expect(parameterRefusalText(text, row)).toBe(text);
  });

  it('says a refused cut or join in one line, with its cause', () => {
    // A hole typed past its plate read three lines of how the kernel tried.
    expect(
      parameterRefusalText(
        'Feature "Mount hole L cut": Subtract refused: "Mount hole L" could not be subtracted from "Base plate" exactly. ' +
          'Nothing was approximated.\nmodel: boolean result failed validation; the approximate fallback was declined.',
        row
      )
    ).toBe('“Mount hole L cut” cannot be cut at this value.');
    expect(
      parameterRefusalText(
        'Feature "Bore": Subtract refused: subtracting "Tool" from "Part: because." would leave nothing, because the tool covers the whole body. Make the tool smaller.',
        row
      )
    ).toBe(
      '“Bore” cannot be cut at this value, because the tool covers the whole body.'
    );
    expect(
      parameterRefusalText(
        'Feature "Rib": Union refused: "Rib" and "Plate" do not overlap.',
        row
      )
    ).toBe(
      '“Rib” cannot be joined at this value, because the bodies no longer overlap.'
    );
  });

  it('keeps a step’s own sentence and drops the kernel’s lines under it', () => {
    expect(
      parameterRefusalText(
        'Feature "Teeth": Copy 1 misses edge 12 of the body.\nkernel: BlendFailed',
        row
      )
    ).toBe('Feature "Teeth": Copy 1 misses edge 12 of the body.');
  });
});

describe('refusedForItsValue', () => {
  it.each([
    'Feature "Box": Box height must be positive.',
    'Unknown identifier "foo" in expression.',
    'Parameter "width": Unknown identifier "foo" in expression.'
  ])('holds for a value that is wrong on its own: %s', (message) => {
    expect(refusedForItsValue(message)).toBe(true);
  });

  // Each of these is reworded for the row, and each is still a build's.
  it.each([
    'Feature "Box": The solid could not be built.\nKernel detail',
    'Feature "Cut": Subtract refused: "A" and "B" do not overlap.',
    'Feature "Fillet": Edge lineage no longer exists.',
    'holder_height must be at least 56.910504 mm.'
  ])('does not hold for a step that would not build: %s', (message) => {
    expect(refusedForItsValue(message)).toBe(false);
  });
});
