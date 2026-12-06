import { describe, expect, it } from 'vitest';
import {
  mayHoldStepSemanticPmi,
  stepSemanticPmi,
  stepSemanticPmiNotice
} from '@openzcad/io-step';

/**
 * #2264: the import reads no semantic PMI, so it counts what a file declares
 * and says it was left out. A hand-written AP242 DATA section: two datum
 * features (one a complex instance), a simple and a complex tolerance, a
 * size and an angular location, and decoys a scan must not count.
 */
const DATA = [
  'ISO-10303-21;',
  'HEADER;',
  "FILE_DESCRIPTION(('DATUM_FEATURE(#1) in a header string'),'2;1');",
  'ENDSEC;',
  'DATA;',
  "#1 = PRODUCT_DEFINITION_SHAPE('', '', #2);",
  "#10 = DATUM_FEATURE('datum feature A', '', #1, .T.);",
  "#11 = ( COMPOSITE_SHAPE_ASPECT() DATUM_FEATURE() SHAPE_ASPECT('B', '', #1, .T.) );",
  "#12 = DATUM('datum A', '', #1, .F., 'A');",
  "#20 = PERPENDICULARITY_TOLERANCE('perpendicularity', '', #30, #10, (#40));",
  "#21 = ( GEOMETRIC_TOLERANCE('position', '', #30, #10) GEOMETRIC_TOLERANCE_WITH_DATUM_REFERENCE((#40)) POSITION_TOLERANCE() );",
  "#22 = DIMENSIONAL_SIZE(#10, 'diameter');",
  "#23 = ANGULAR_LOCATION('', '', #10, #11, .EQUAL.);",
  // Decoys: a typed value inside attributes, a string, a comment.
  '#30 = LENGTH_MEASURE_WITH_UNIT(LENGTH_MEASURE(0.05), #31);',
  "#32 = SHAPE_ASPECT('FLATNESS_TOLERANCE(#1)', '', #1, .F.);",
  '/* #33 = DATUM_FEATURE(#1); */',
  "#40 = DATUM_SYSTEM('A', '', #1, ());",
  'ENDSEC;',
  'END-ISO-10303-21;'
].join('\n');

describe('STEP semantic PMI scan (#2264)', () => {
  it('counts each instance once by its own type', () => {
    expect(stepSemanticPmi(DATA)).toEqual({
      datumFeatures: 2,
      geometricTolerances: 2,
      dimensions: 2
    });
    expect(mayHoldStepSemanticPmi(new TextEncoder().encode(DATA))).toBe(true);
  });

  it('finds none in a file that only names them in strings', () => {
    const plain = [
      'ISO-10303-21;',
      'HEADER;',
      'ENDSEC;',
      'DATA;',
      "#1 = PRODUCT('DATUM_FEATURE(#2)', 'TOLERANCE', '', ());",
      'ENDSEC;',
      'END-ISO-10303-21;'
    ].join('\n');
    expect(stepSemanticPmi(plain)).toBeNull();
    const none = new TextEncoder().encode(
      "DATA;\n#1 = PRODUCT('Bracket', '', '', ());\nENDSEC;"
    );
    expect(mayHoldStepSemanticPmi(none)).toBe(false);
    // Unit entities every inch file has are not PMI and are not decoded.
    const units = new TextEncoder().encode(
      'DATA;\n#6=DIMENSIONAL_EXPONENTS(1.,0.,0.,0.,0.,0.,0.);\nENDSEC;'
    );
    expect(mayHoldStepSemanticPmi(units)).toBe(false);
    // Lower-case entity names are still found.
    expect(
      mayHoldStepSemanticPmi(
        new TextEncoder().encode("#1 = flatness_tolerance('', '', #2, #3);")
      )
    ).toBe(true);
  });

  it('names what was left out, and nothing when there was none', () => {
    expect(
      stepSemanticPmiNotice({
        datumFeatures: 4,
        geometricTolerances: 2,
        dimensions: 0
      })
    ).toBe(
      ' Its semantic PMI was not imported: 4 datum features and 2 geometric tolerances remain only in the stored source.'
    );
    expect(
      stepSemanticPmiNotice({
        datumFeatures: 0,
        geometricTolerances: 1,
        dimensions: 0
      })
    ).toBe(
      ' Its semantic PMI was not imported: 1 geometric tolerance remains only in the stored source.'
    );
    expect(stepSemanticPmiNotice(null)).toBe('');
  });
});
