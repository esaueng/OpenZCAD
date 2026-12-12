import { describe, expect, it } from 'vitest';
import { convertLength } from '@openzcad/shared';
import {
  blendRefusalText,
  blendSizesWithUnit,
  quotedBlendSizes,
  refusalLimitText,
  refusalSizeText,
  smallerSizeIn,
  withoutFeatureLead
} from './sizeRefusal';

const REFUSAL =
  'Feature "Chamfer": Chamfer could not be created on 1 selected edge with distance 8. Try a smaller distance: distance 2.5 builds here.';

describe('a blend refusal as its command bar reads it', () => {
  it('finds the size that builds, and nothing where none is named', () => {
    expect(smallerSizeIn(REFUSAL)).toEqual({
      dimension: 'distance',
      size: 2.5
    });
    expect(
      smallerSizeIn('Fillet could not be created. Try a smaller radius.')
    ).toBeNull();
  });

  it('drops the feature name and puts the unit after each size', () => {
    expect(blendRefusalText(REFUSAL, 'in', 'Chamfer')).toBe(
      'Chamfer could not be created on 1 selected edge with distance 8 in. Try a smaller distance: distance 2.5 in builds here.'
    );
    expect(blendRefusalText('Feature "Box": Box failed.', null)).toBe(
      'Box failed.'
    );
  });

  // The adapter quotes a size as JavaScript prints it, so a very small or
  // very large one is in exponent notation; the unit goes after the whole
  // number (preview check of f4c7f13 read "1 mm.5e-9").
  it.each([
    ['1.5e-9', 'distance'],
    ['2e-7', 'radius'],
    ['1e+21', 'distance'],
    ['-3.25e+2', 'radius']
  ] as const)('puts the unit after %s whole', (size, dimension) => {
    const refusal = `Feature "Blend": Blend could not be created on 1 selected edge with ${dimension} ${size}. The kernel could not build this edge with its current neighboring faces.`;
    expect(blendRefusalText(refusal, 'mm', 'Blend')).toBe(
      `Blend could not be created on 1 selected edge with ${dimension} ${size} mm. The kernel could not build this edge with its current neighboring faces.`
    );
  });

  it('reads and quotes an exponent size that builds', () => {
    const refusal =
      'Fillet could not be created on 1 selected edge with radius 1e+21. Try a smaller radius: radius 2.5e+20 builds here.';
    expect(smallerSizeIn(refusal)).toEqual({
      dimension: 'radius',
      size: 2.5e20
    });
    expect(blendRefusalText(refusal, 'mm')).toBe(
      'Fillet could not be created on 1 selected edge with radius 1e+21 mm. Try a smaller radius: radius 2.5e+20 mm builds here.'
    );
  });
});

// Review of #2405: units go only into the adapter's own sentence. A feature
// name with a number in it must not take the unit, and a size that has one
// already must not take a second.
describe("a refused Shell's wall that builds", () => {
  const lead = 'Shell cannot build this wall thickness yet. A wall of';
  const tail = 'builds with the same openings.';

  it.each(['13.986', '0.375', '1.5e-9'])('takes the unit after %s', (size) => {
    expect(blendSizesWithUnit(`${lead} ${size} ${tail}`, 'mm')).toBe(
      `${lead} ${size} mm ${tail}`
    );
  });

  it('leaves a wall that already has a unit alone', () => {
    const once = blendSizesWithUnit(`${lead} 13.986 ${tail}`, 'in');
    expect(once).toBe(`${lead} 13.986 in ${tail}`);
    expect(blendSizesWithUnit(once, 'in')).toBe(once);
  });

  it('writes no unit into other text that quotes a wall', () => {
    for (const text of [
      `A wall of 13.986 ${tail}`,
      `Box 2: ${lead} 13.986 ${tail}`,
      `${lead} 13.986 ${tail} And then 3.`
    ]) {
      expect(blendSizesWithUnit(text, 'mm')).toBe(text);
    }
  });
});

describe("a refused Shell's wall limit", () => {
  const sentence =
    'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than';

  it.each(['14', '0.375', '1.5e-9'])('takes the unit after %s', (size) => {
    expect(blendSizesWithUnit(`${sentence} ${size}.`, 'mm')).toBe(
      `${sentence} ${size} mm.`
    );
  });

  it('leaves a limit that already has a unit alone', () => {
    const once = blendSizesWithUnit(`${sentence} 14.`, 'in');
    expect(once).toBe(`${sentence} 14 in.`);
    expect(blendSizesWithUnit(once, 'in')).toBe(once);
  });

  it('writes no unit into other text that ends in a number', () => {
    for (const text of [
      'Use a wall thinner than 14.',
      `Box 2: ${sentence} 14.`,
      `${sentence} 14. And then 3.`
    ]) {
      expect(blendSizesWithUnit(text, 'mm')).toBe(text);
    }
  });
});

describe('a unit only where the adapter quoted a size', () => {
  const SENTENCE =
    'Chamfer could not be created on 1 selected edge with distance 1.5. Try a smaller distance: distance 0.985 builds here.';
  const formatted = (unit: string) =>
    `Chamfer could not be created on 1 selected edge with distance 1.5 ${unit}. Try a smaller distance: distance 0.985 ${unit} builds here.`;

  it('strips a quoted name and writes the unit after the refused size', () => {
    expect(
      blendRefusalText(
        `Feature "Chamfer with distance 2 "Nominal"": ${SENTENCE}`,
        'in',
        'Chamfer with distance 2 "Nominal"'
      )
    ).toBe(formatted('in'));
  });

  it.each(['mm', 'in'])('never writes %s twice', (unit) => {
    expect(blendRefusalText(formatted(unit), unit)).toBe(formatted(unit));
  });

  it('keeps a name with digits and units out of it, in mm', () => {
    expect(
      blendRefusalText(
        `Feature "Edge 4 mm with distance 3 mm": ${SENTENCE}`,
        'mm',
        'Edge 4 mm with distance 3 mm'
      )
    ).toBe(formatted('mm'));
  });

  it('writes no unit into text that does not open with the adapter sentence', () => {
    // A name holding `": ` cannot be told from the lead; the text is left
    // as it is rather than given a unit in the wrong place.
    const unstripped = `Feature "Size": with distance 2": ${SENTENCE}`;
    expect(blendRefusalText(unstripped, 'in')).not.toMatch(/\d in\b/);
    expect(blendRefusalText('Bevel with distance 2 failed.', 'mm')).toBe(
      'Bevel with distance 2 failed.'
    );
  });
});

// Re-check of #2405: a feature name holding `": ` passes for the adapter's
// sentence once a lead is stripped up to it. Units are written only after
// the lead is removed as the known name, exactly; without the name, none.
describe('units only after the lead is removed as the known name', () => {
  const SPOOF =
    'Rough": Chamfer could not be created on 1 selected edge with distance 2.';
  const SENTENCE =
    'Chamfer could not be created on 1 selected edge with distance 1.5. Try a smaller distance: distance 0.985 builds here.';
  const SPOOFED = `Feature "${SPOOF}": ${SENTENCE}`;

  it('removes the lead as the name and writes the unit after the refused size', () => {
    expect(withoutFeatureLead(SPOOFED, SPOOF)).toEqual({
      text: SENTENCE,
      adapterText: true
    });
    expect(blendRefusalText(SPOOFED, 'in', SPOOF)).toBe(
      'Chamfer could not be created on 1 selected edge with distance 1.5 in. Try a smaller distance: distance 0.985 in builds here.'
    );
  });

  it('writes no unit when the name is not known, or is another', () => {
    for (const name of [undefined, null, 'Smooth']) {
      expect(withoutFeatureLead(SPOOFED, name).adapterText).toBe(false);
      expect(blendRefusalText(SPOOFED, 'in', name)).not.toMatch(/\d in\b/);
    }
  });

  it('trusts text that has no lead at all', () => {
    expect(withoutFeatureLead(SENTENCE)).toEqual({
      text: SENTENCE,
      adapterText: true
    });
  });
});

// Re-check of #2405, finding 2: the refused size already had its unit, and
// the size that builds was left bare. Each size is checked on its own.
describe('each size takes the unit on its own', () => {
  it.each(['mm', 'in'])('writes %s after a bare size that builds', (unit) => {
    expect(
      blendSizesWithUnit(
        `Chamfer could not be created on 1 selected edge with distance 1.5 ${unit}. Try a smaller distance: distance 0.985 builds here.`,
        unit
      )
    ).toBe(
      `Chamfer could not be created on 1 selected edge with distance 1.5 ${unit}. Try a smaller distance: distance 0.985 ${unit} builds here.`
    );
  });
});

// Preview check of #2440: an inch view of a millimetre model quoted a
// fillet's sizes in millimetres. The sizes are stored-unit lengths; given
// the document, they are written in its display unit.
describe("a refusal's sizes in the document's display unit", () => {
  const fillet =
    'Fillet could not be created on 1 selected edge with radius 12.7. Try a smaller radius: radius 6.35 builds here.';

  it('converts a millimetre model shown in inches', () => {
    expect(
      blendSizesWithUnit(fillet, { units: 'mm', displayUnits: 'inch' })
    ).toBe(
      'Fillet could not be created on 1 selected edge with radius 0.5 in. Try a smaller radius: radius 0.25 in builds here.'
    );
  });

  it("keeps the adapter's digits when the model is shown in its own unit", () => {
    const text =
      'Fillet could not be created on 1 selected edge with radius 0.5. Try a smaller radius: radius 0.12345 builds here.';
    expect(blendSizesWithUnit(text, { units: 'inch' })).toBe(
      blendSizesWithUnit(text, 'in')
    );
    expect(blendSizesWithUnit(text, { units: 'inch' })).toContain(
      'radius 0.12345 in builds here.'
    );
  });

  it("converts a refused Shell's wall limit", () => {
    expect(
      blendSizesWithUnit(
        'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 25.4.',
        { units: 'mm', displayUnits: 'inch' }
      )
    ).toBe(
      'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 1 in.'
    );
  });

  it('never converts a size twice', () => {
    const once = blendSizesWithUnit(fillet, {
      units: 'mm',
      displayUnits: 'inch'
    });
    expect(
      blendSizesWithUnit(once, { units: 'mm', displayUnits: 'inch' })
    ).toBe(once);
  });

  it('converts through the lead once it is removed as the feature name', () => {
    expect(
      blendRefusalText(
        `Feature "Fillet 1": ${fillet}`,
        { units: 'mm', displayUnits: 'inch' },
        'Fillet 1'
      )
    ).toContain('radius 0.5 in.');
  });
});

// Review of #2466: rounded to the display unit, a refused 12.701 mm and a
// retry at 12.699 mm that builds both read "0.5 in", so the refusal offered
// the size it had just refused.
describe('a refused size and the one that builds stay apart', () => {
  const inch = { units: 'mm', displayUnits: 'inch' } as const;
  const close =
    'Fillet could not be created on 1 selected edge with radius 12.701. Try a smaller radius: radius 12.699 builds here.';

  it('gives both the decimals that tell them apart', () => {
    expect(blendSizesWithUnit(close, inch)).toBe(
      'Fillet could not be created on 1 selected edge with radius 0.50004 in. Try a smaller radius: radius 0.49996 in builds here.'
    );
  });

  it('quotes the sizes it keeps apart', () => {
    expect(quotedBlendSizes(close)).toEqual(['12.701', '12.699']);
    expect(refusalSizeText('12.699', inch, quotedBlendSizes(close))).toBe(
      '0.49996 in'
    );
  });

  it('keeps the usual precision when the sizes already read apart', () => {
    expect(refusalSizeText('6.35', inch, ['12.7', '6.35'])).toBe('0.25 in');
  });
});

// Re-check of #2466: in metres, 0.050001 mm and 0.049999 mm both read
// "5.000e-5 m", and fixed decimals then turned them into "0.0001 m" and
// "0 m". More significant digits keep the notation and the magnitude.
describe('close sizes in exponent notation', () => {
  const metres = { units: 'mm', displayUnits: 'm' } as const;

  it('adds significant digits and keeps exponent notation', () => {
    expect(
      blendSizesWithUnit(
        'Fillet could not be created on 1 selected edge with radius 0.050001. Try a smaller radius: radius 0.049999 builds here.',
        metres
      )
    ).toBe(
      'Fillet could not be created on 1 selected edge with radius 5.0001e-5 m. Try a smaller radius: radius 4.9999e-5 m builds here.'
    );
  });

  it('tells apart sizes a twelve-place figure would merge', () => {
    const among = ['1.2004e-7', '1.2e-7'];
    expect(refusalSizeText('1.2004e-7', metres, among)).toBe('1.2004e-10 m');
    expect(refusalSizeText('1.2e-7', metres, among)).toBe('1.2000e-10 m');
  });
});

// Re-check of #2466: in metres, a refused 1 mm read "0.001 m" and a proved
// 0.999999 mm "1.000e-3 m": different strings for the same figure, so the
// keep-apart step never ran.
describe('sizes that differ only in notation', () => {
  const metres = { units: 'mm', displayUnits: 'm' } as const;

  it('kept apart by the figure they read as', () => {
    const among = ['1', '0.999999'];
    const refused = refusalSizeText('1', metres, among);
    const proven = refusalSizeText('0.999999', metres, among);
    expect(proven).toBe('9.99999e-4 m');
    expect(Number.parseFloat(refused)).not.toBe(Number.parseFloat(proven));
  });
});

// PR #2502 review: a limit to stay under, converted and rounded to the
// nearest display digit, read above itself. A 12.69 mm bore in an inch view
// said "below 0.5 in", and 0.4999 in still closes it.
describe('a limit to stay under, in the display unit', () => {
  const inches = { units: 'mm', displayUnits: 'inch' } as const;
  const bore = (radius: string) =>
    `A bore or inside round of radius ${radius} would close at this offset. Enter an offset below ${radius} to keep it.`;

  it('never writes a bore limit above the radius', () => {
    expect(blendSizesWithUnit(bore('12.69'), inches)).toBe(
      'A bore or inside round of radius 0.4996 in would close at this offset. Enter an offset below 0.4996 in to keep it.'
    );
  });

  it('gives a fillet travel limit and its radius the unit, signed like the move', () => {
    const wall = (radius: string, limit: string) =>
      `The fillet of radius ${radius} beside this face would run off the round wall it meets past ${limit}. Try a smaller offset. For more travel, edit or remove the fillet in History.`;
    expect(blendSizesWithUnit(wall('2', '17.5'), { units: 'mm' })).toBe(
      wall('2 mm', '17.5 mm')
    );
    // Shown in inches, the travel is never written past the stored one.
    expect(blendSizesWithUnit(wall('2', '12.69'), inches)).toBe(
      wall('0.079 in', '0.4996 in')
    );
    expect(blendSizesWithUnit(wall('2', '-12.69'), inches)).toBe(
      wall('0.079 in', '-0.4996 in')
    );
    const once = blendSizesWithUnit(wall('2', '17.5'), 'mm');
    expect(blendSizesWithUnit(once, 'mm')).toBe(once);
  });

  it('never writes a Shell wall limit above the limit', () => {
    expect(
      blendSizesWithUnit(
        'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 12.69.',
        inches
      )
    ).toBe(
      'This wall fills a round section of the body, so no opening is left through it. Use a wall thinner than 0.4996 in.'
    );
  });

  it('keeps the plain figure where it does not round up', () => {
    expect(refusalLimitText('2.5', inches)).toBe('0.098 in');
    expect(refusalLimitText('25.4', inches)).toBe('1 in');
    expect(refusalLimitText('12.69', { units: 'mm' })).toBe('12.69 mm');
  });

  it.each([
    ['mm', 'inch'],
    ['inch', 'mm'],
    ['mm', 'm']
  ] as const)(
    'holds every %s limit shown in %s at or under the stored one',
    (units, displayUnits) => {
      for (let index = 1; index <= 2_000; index += 1) {
        const stored = index * 0.0137;
        const text = refusalLimitText(String(stored), { units, displayUnits });
        const [written, name] = text.split(' ');
        const limit = convertLength(stored, units, displayUnits);
        expect(name, text).toBe(displayUnits === 'inch' ? 'in' : displayUnits);
        // Within float noise of the conversion, never a display digit over.
        expect(Number(written), text).toBeLessThanOrEqual(limit * (1 + 1e-12));
        expect(Number(written), text).toBeGreaterThan(0);
      }
    }
  );
});

// #2178: a gear's thin-tip and thin-rim advice quoted a bare stored-unit
// number, which an inch view of a millimetre Worm read as inches. Every gear
// type raises these two sentences (`raiseGearWarnings`).
describe("a gear's thin-tip and thin-rim advice", () => {
  const tip = 'The tooth tips are thin (0.0846124 wide).';
  const rim = 'The rim under the teeth is thin (0.51).';

  it('names millimetres in a millimetre view, keeping the digits', () => {
    expect(blendSizesWithUnit(tip, { units: 'mm' })).toBe(
      'The tooth tips are thin (0.0846124 mm wide).'
    );
    expect(blendSizesWithUnit(rim, { units: 'mm', displayUnits: 'mm' })).toBe(
      'The rim under the teeth is thin (0.51 mm).'
    );
  });

  it('converts a millimetre gear shown in inches', () => {
    expect(blendSizesWithUnit(tip, { units: 'mm', displayUnits: 'inch' })).toBe(
      'The tooth tips are thin (0.00333 in wide).'
    );
    expect(blendSizesWithUnit(rim, { units: 'mm', displayUnits: 'inch' })).toBe(
      'The rim under the teeth is thin (0.02008 in).'
    );
  });

  it('converts an inch gear shown in millimetres', () => {
    expect(
      blendSizesWithUnit('The rim under the teeth is thin (0.02).', {
        units: 'inch',
        displayUnits: 'mm'
      })
    ).toBe('The rim under the teeth is thin (0.508 mm).');
  });

  it('writes a bare unit name after the quoted amount', () => {
    expect(blendSizesWithUnit(tip, 'mm')).toBe(
      'The tooth tips are thin (0.0846124 mm wide).'
    );
  });

  it('reads an amount in exponent notation whole', () => {
    expect(
      blendSizesWithUnit('The tooth tips are thin (1.5e-7 wide).', {
        units: 'mm'
      })
    ).toBe('The tooth tips are thin (1.5e-7 mm wide).');
  });

  it('never gives an amount a second unit', () => {
    const once = blendSizesWithUnit(tip, {
      units: 'mm',
      displayUnits: 'inch'
    });
    expect(
      blendSizesWithUnit(once, { units: 'mm', displayUnits: 'inch' })
    ).toBe(once);
  });

  it('converts through the lead once it is removed as the feature name', () => {
    expect(
      blendRefusalText(
        `Feature "Worm": ${rim}`,
        { units: 'mm', displayUnits: 'inch' },
        'Worm'
      )
    ).toBe('The rim under the teeth is thin (0.02008 in).');
  });
});

// #3208: a Path pattern's fit quoted bare stored-unit lengths, which an
// inch view of a millimetre model read as inches.
describe("a Path pattern's fit in the display unit", () => {
  const MM_IN = { units: 'mm', displayUnits: 'inch' } as const;
  // #2141's refusal, as the exact build words it.
  const SHORT =
    '8 copies 25 apart need 175 of path, and the path is 173.664 long all the way round. Lower the count or the spacing.';
  // #2140's seam warning, as the tool words it.
  const SEAM =
    'Copy 9 would land on the original where the path starts: 9 copies 25.708 apart go exactly once round the 205.664 path, and Count includes the original. Use 8 copies, or a spacing of 1/9 of the path for 9.';

  it('writes each length in inches, named', () => {
    expect(blendSizesWithUnit(SHORT, MM_IN)).toBe(
      '8 copies 0.984 in apart need 6.89 in of path, and the path is 6.837 in long all the way round. Lower the count or the spacing.'
    );
    expect(blendSizesWithUnit(SEAM, MM_IN)).toBe(
      'Copy 9 would land on the original where the path starts: 9 copies 1.012 in apart go exactly once round the 8.097 in path, and Count includes the original. Use 8 copies, or a spacing of 1/9 of the path for 9.'
    );
    expect(
      blendRefusalText(
        `Feature "Path pattern": ${SHORT}`,
        MM_IN,
        'Path pattern'
      )
    ).toBe(blendSizesWithUnit(SHORT, MM_IN));
  });

  it('leaves the stored unit as it is', () => {
    for (const text of [SHORT, SEAM]) {
      expect(blendSizesWithUnit(text, { units: 'mm' })).toBe(text);
      expect(
        blendSizesWithUnit(text, { units: 'mm', displayUnits: 'mm' })
      ).toBe(text);
      expect(blendSizesWithUnit(text, 'mm')).toBe(text);
    }
  });

  it('keeps a reach and a length a hair apart told apart', () => {
    const hair = blendSizesWithUnit(
      '9 copies 25.708 apart need 205.664008 of path, and the path is 205.664 long all the way round. Lower the count or the spacing.',
      MM_IN
    );
    const [, need, have] =
      /need ([\d.]+) in of path, and the path is ([\d.]+) in long/.exec(hair) ??
      [];
    expect(Number(need)).toBeGreaterThan(Number(have));
    expect(Number(have)).toBeCloseTo(convertLength(205.664, 'mm', 'inch'), 6);
  });
});
